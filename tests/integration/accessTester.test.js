/**
 * The tester of the access rules, in the panel, is what an administrator trusts before
 * leaving a page on the internet. So it must say what really happens: here every route of
 * every plugin and every page is asked to the tester AND to the site, as three visitors.
 *
 * Until v4.0.4 it answered from the rules also for `/api/…`, where rules have no effect:
 * a rule on `/api/bootstrap/**` was accepted, the tester said « denied », and anybody got
 * the file.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const loadJson5 = require('../../core/loadJson5');
const setJson5Key = require('../../core/setJson5Key');
const { LIMITED_USER, ROOT_USER, TrialClient, createTrialSite, everyAddress, expectStarted, removeTrialSite, startTrialSite, stopTrialSites } = require('./trialSite');

jest.setTimeout(180000);

const LOGIN = { requiresAuth: true, allowedRoles: [] };
const ROOT = { requiresAuth: true, allowedRoles: [0] };

let site;
let rulesFile;
beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  site = await createTrialSite({ usesDataFolder: true });
  rulesFile = path.join(site.dir, 'data/adminAccessControl/accessControl.json5');
  fs.mkdirSync(path.join(site.dir, 'www/area'), { recursive: true });
  fs.writeFileSync(path.join(site.dir, 'www/area/index.ejs'), 'area');
  fs.writeFileSync(path.join(site.dir, 'www/index.ejs'), 'home');
}, 120000);
afterEach(stopTrialSites);
afterAll(() => {
  removeTrialSite(site);
  jest.restoreAllMocks();
});

/** What the site does: did the visitor get past the access control? */
async function getsIn(visitor, address) {
  const { status, location } = await visitor.get(address);
  if (status === 401 || status === 403) return false;
  return !(status >= 300 && status < 400 && /login\.ejs|access-denied\.ejs/.test(location || ''));
}

test('the tester says what the site does, on every route and every page', async () => {
  expectStarted(await startTrialSite(site));
  const root = new TrialClient(site);
  expect(await root.login()).toBe(true);
  await root.post('/api/adminUsers/usertUser', { ...LIMITED_USER, roleIds: [2], isNewUser: true });
  const editor = new TrialClient(site);
  expect(await editor.login(LIMITED_USER)).toBe(true);

  const save = async (customRules) => {
    const { hardcodedRules, defaultPolicy, customRules: shipped } = loadJson5(rulesFile);
    return root.post('/api/adminAccessControl/rules', { jsonContent: JSON.stringify({ hardcodedRules, defaultPolicy, customRules: { ...shipped, ...customRules } }) });
  };
  expect((await save({ '/area/index.ejs': LOGIN, '/perch%C3%A9/**': ROOT })).data).toMatchObject({ success: true });

  const addresses = [...everyAddress(site), '/', '/area/', '/%61rea/', '/area/index.ejs?a=1', '/perché/x', '/API/bootstrap/css/bootstrap.min.css']
    .filter((address) => !/\/(restart|logout)$/.test(address));
  expect(addresses.length).toBeGreaterThan(80);

  const visitors = [[new TrialClient(site), { anonymous: true }], [editor, { roleIds: [2] }], [root, { roleIds: [0] }]];
  const lies = [];
  for (const address of addresses) {
    for (const [visitor, who] of visitors) {
      const { data } = await root.post('/api/adminAccessControl/test-access', { url: address, ...who });
      const real = await getsIn(visitor, address);
      if (data.data.allowed !== real) lies.push(`${address} as ${JSON.stringify(who)}: the tester says ${data.data.allowed} (${data.data.reason}), the site ${real}`);
    }
  }
  if (lies.length > 0) throw new Error(`the tester is wrong ${lies.length} times:\n  ${lies.slice(0, 20).join('\n  ')}`);
});

test('a rule that would protect nothing is refused, saying why, and the file stays as it was', async () => {
  expectStarted(await startTrialSite(site));
  const root = new TrialClient(site);
  await root.login();
  const before = fs.readFileSync(rulesFile, 'utf8');
  const current = loadJson5(rulesFile);
  for (const pattern of ['/api/bootstrap/**', '{{api}}/analytics/*', 'regex:^/api/x/\\d+$']) {
    const { status, data } = await root.post('/api/adminAccessControl/rules', { jsonContent: JSON.stringify({ ...current, customRules: { ...current.customRules, [pattern]: ROOT } }) });
    expect([pattern, status, data.success]).toEqual([pattern, 400, false]);
    expect(data.errors.join()).toContain('would protect nothing');
  }
  expect(fs.readFileSync(rulesFile, 'utf8')).toBe(before);
});

// Refusing it at boot too would switch off a site that has always run with it.
test('a site that already has such a rule starts, and says it', async () => {
  await setJson5Key(rulesFile, ['customRules', '/api/bootstrap/**'], ROOT);
  const run = await startTrialSite(site);
  expectStarted(run);
  expect(run.output()).toContain('customRules["/api/bootstrap/**"]');
  await stopTrialSites();
  await setJson5Key(rulesFile, 'customRules', Object.fromEntries(Object.entries(loadJson5(rulesFile).customRules).filter(([pattern]) => !pattern.startsWith('/api'))));
});

// « Everything behind the login » is the rule one writes first. It was accepted, and at the
// next start the site did not come up any more.
test('a rule on the whole site: it is saved, the site starts again, one can still log in', async () => {
  expectStarted(await startTrialSite(site));
  const root = new TrialClient(site);
  await root.login();
  const current = loadJson5(rulesFile);
  const { data } = await root.post('/api/adminAccessControl/rules', { jsonContent: JSON.stringify({ ...current, customRules: { ...current.customRules, '/**': LOGIN } }) });
  expect(data).toMatchObject({ success: true });
  await stopTrialSites();

  expectStarted(await startTrialSite(site));
  const visitor = new TrialClient(site);
  expect(await getsIn(visitor, '/')).toBe(false);
  expect((await visitor.get('/pluginPages/adminUsers/login.ejs')).status).toBe(200);
  expect((await visitor.get('/api/bootstrap/css/bootstrap.min.css')).status).toBe(200); // or the login page would have no style
  expect(await visitor.login(ROOT_USER)).toBe(true);
  expect(await getsIn(visitor, '/')).toBe(true);
});
