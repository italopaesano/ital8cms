/**
 * The pages of the panel are the pages of the site: what is listed is what is served, what
 * is saved is what visitors read. Here the site is served from a folder that is not /www.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const setJson5Key = require('../../core/setJson5Key');
const { TrialClient, createTrialSite, expectStarted, removeTrialSite, startTrialSite, stopTrialSites } = require('./trialSite');

jest.setTimeout(120000);

const ROOT = path.join(__dirname, '../..');
let site;
let root;
const inSite = (...parts) => path.join(site.dir, ...parts);

beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  site = await createTrialSite({ usesDataFolder: true });
  await setJson5Key(inSite('ital8Config.json5'), 'wwwPath', '/themes/placeholderExample/www');
  await setJson5Key(inSite('themes/placeholderExample/themeConfig.default.json5'), 'wwwCustomPath', 1); // has no effect
  fs.mkdirSync(inSite('themes/placeholderExample/www'));
  fs.writeFileSync(inSite('themes/placeholderExample/www/servita.ejs'), 'QUESTA È SERVITA');
  fs.mkdirSync(inSite('www'), { recursive: true });
  fs.writeFileSync(inSite('www/dimenticata.ejs'), 'nessuno la vede');
  expectStarted(await startTrialSite(site));
  root = new TrialClient(site);
  expect(await root.login()).toBe(true);
}, 120000);
afterAll(async () => {
  await stopTrialSites();
  removeTrialSite(site);
  jest.restoreAllMocks();
});

const read = async (url) => (await new TrialClient(site).get(url));

test('the panel lists the pages that the site serves, and only those', async () => {
  const { data } = await root.get('/api/admin/pages');
  expect(data.pages.map((page) => page.path)).toEqual(['servita.ejs']);
  expect((await read('/servita.ejs')).text).toBe('QUESTA È SERVITA');
  expect((await read('/dimenticata.ejs')).status).toBe(404);
  expect((await root.get('/api/admin/pages/info')).data.theme.paths.wwwPath).toBe(inSite('themes/placeholderExample/www'));
});

test('a page made from a template is on the site, and its texts stay as they were typed', async () => {
  const { data: info } = await root.get('/api/admin/pages/info');
  const template = info.templates[0].filename;
  const { data: parsed } = await root.get(`/api/admin/pages/parseTemplate?theme=placeholderExample&template=${encodeURIComponent(template)}`);
  const names = parsed.placeholders.filter((p) => !['image', 'number', 'boolean'].includes(p.type)).map((p) => p.name);
  expect(names.length).toBeGreaterThan(1);

  const values = Object.fromEntries(names.map((name, i) => [name, `testo ${i}: costa $100, $& e $1`]));
  const created = await root.post('/api/admin/pages/createFromTemplate', { theme: 'placeholderExample', template, pagePath: 'nuova.ejs', placeholderValues: values });
  expect(created.data).toMatchObject({ success: true });
  const now = async () => (await root.get('/api/admin/pages/parsePage?path=nuova.ejs')).data;
  expect((await now()).currentValues).toMatchObject(values);

  const changed = { [names[0]]: 'solo questo, a 5$' };
  expect((await root.post('/api/admin/pages/updateWithPlaceholders', { pagePath: 'nuova.ejs', placeholderValues: changed })).data).toMatchObject({ success: true });
  expect((await now()).currentValues).toMatchObject({ ...values, ...changed });
  const page = await read('/nuova.ejs');
  expect(page.status).toBe(200);
  expect(page.text).toContain('solo questo, a 5$');

  const broken = await root.post('/api/admin/pages/updateWithPlaceholders', { pagePath: 'nuova.ejs', placeholderValues: { [names[0]]: 'a <%# /PLACEHOLDER %> b' } });
  expect([broken.status, broken.data.success]).toEqual([400, false]);
  expect((await now()).currentValues).toMatchObject({ ...values, ...changed });
});

test('nothing outside that folder is read as a page', async () => {
  for (const outside of ['../../../ital8Config.json5', '../views/head.ejs']) {
    const { status } = await root.get(`/api/admin/pages/parsePage?path=${encodeURIComponent(outside)}`);
    expect([outside, status]).toEqual([outside, 400]);
  }
});

// Whoever writes `www` by hand works on a folder that may not be the one being served.
test('census: the folder of the site is always `wwwPath`', () => {
  const EXEMPT = {
    'core/testHelpers/themeIntegrity.js': 'looks at the www/ of a theme, not at the one of the site',
  };
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && !['node_modules', 'tests', 'data', 'adminWebSections'].includes(entry.name)) walk(full);
      if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
      const file = path.relative(ROOT, full).split(path.sep).join('/');
      fs.readFileSync(full, 'utf8').split('\n').forEach((line, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line) || !/(join|resolve)\([^;]*['"`](\.\.\/)*\/?www(\/[^'"`]*)?['"`]/.test(line)) return;
        if (!EXEMPT[file]) found.push(`${file}:${i + 1}  ${line.trim()}`);
      });
    }
  };
  for (const dir of ['core', 'plugins', 'scripts', 'bin']) walk(path.join(ROOT, dir));
  if (found.length > 0) throw new Error(`These compose the folder of the site by hand, instead of using wwwPath of ital8Config.json5:\n  ${found.join('\n  ')}`);
});
