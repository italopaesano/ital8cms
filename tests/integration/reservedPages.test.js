/**
 * Who may see a page of the site is decided in one place, the access rules, by whoever makes
 * the site. As shipped nothing under /www asks for a login.
 *
 * Until v4.0.4 a second list did it too, `loggedReservedPrefix` of adminUsers, and the two
 * did not know of each other. As shipped it closed three trial addresses, and `/lib` took
 * away `/libri/` too.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { LIMITED_USER, TrialClient, createTrialSite, expectStarted, removeTrialSite, startTrialSite, stopTrialSites } = require('./trialSite');

jest.setTimeout(120000);

const PAGES = [
  '/lib/', '/libri/', '/libreria.ejs', '/private/', '/reserved/', '/soci/', '/soci/foto.jpg', '/soci/verbali/2026.pdf', '/societa/', '/listino.pdf',
  '/perché no/', '/aperta.ejs',
];
let site;
const inSite = (...parts) => path.join(site.dir, ...parts);

beforeAll(() => { jest.spyOn(console, 'log').mockImplementation(() => {}); });
beforeEach(async () => {
  site = await createTrialSite({ usesDataFolder: true });
  for (const page of PAGES) {
    const file = inSite('www', page.endsWith('/') ? `${page}index.ejs` : page);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'content');
  }
}, 60000);
afterEach(async () => {
  await stopTrialSites();
  removeTrialSite(site);
});
afterAll(() => jest.restoreAllMocks());

/** The pages this client cannot read, each checked for where it sends whoever asks. */
async function closedTo(client) {
  const closed = [];
  for (const page of PAGES) {
    const { status, location } = await client.get(encodeURI(page));
    if (status === 200) continue;
    expect([page, status, location]).toEqual([page, 302, expect.stringMatching(/login\.ejs\?referrerTo=|access-denied/)]);
    closed.push(page);
  }
  return closed;
}

test('as shipped every page is open; a rule closes a folder, a file or a kind of file, at once', async () => {
  expectStarted(await startTrialSite(site));
  const [anybody, root] = [new TrialClient(site), new TrialClient(site)];
  expect(await closedTo(anybody)).toEqual([]);

  expect(await root.login()).toBe(true);
  expect((await root.post('/api/adminUsers/usertUser', { ...LIMITED_USER, roleIds: [3], isNewUser: true })).data).toHaveProperty('success');
  const user = new TrialClient(site);
  expect(await user.login(LIMITED_USER)).toBe(true);

  const { data: { data: before } } = await root.get('/api/adminAccessControl/rules-json');
  const having = async (rules) => {
    const lines = Object.entries(rules).map(([pattern, allowedRoles]) => `${JSON.stringify(pattern)}: { "requiresAuth": true, "allowedRoles": ${JSON.stringify(allowedRoles)} },`).join('\n');
    const { data } = await root.post('/api/adminAccessControl/rules', { jsonContent: before.replace(/"customRules":\s*\{/, `$&\n${lines}`) });
    expect(data).toMatchObject({ success: true });
    return { anybody: await closedTo(anybody), user: await closedTo(user), root: await closedTo(root) };
  };

  const members = ['/soci/', '/soci/foto.jpg', '/soci/verbali/2026.pdf'];
  expect(await having({ '/soci/**': [] })).toEqual({ anybody: members, user: [], root: [] });
  expect(await having({ '/soci/**': [0] })).toEqual({ anybody: members, user: members, root: [] });
  expect(await having({ '/listino.pdf': [] })).toEqual({ anybody: ['/listino.pdf'], user: [], root: [] });
  expect(await having({ 'regex:/soci/.*\\.pdf': [] })).toEqual({ anybody: ['/soci/verbali/2026.pdf'], user: [], root: [] });
  expect(await having({ 'regex:.*\\.pdf': [] })).toEqual({ anybody: ['/soci/verbali/2026.pdf', '/listino.pdf'], user: [], root: [] });
});
