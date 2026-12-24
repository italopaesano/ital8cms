/**
 * adminSeo — the routes that read and save the configuration of seo.
 *
 * Against the REAL seo service on a temporary folder: a mocked validator would accept
 * whatever the test hands it, which is the defect guiConfigRoundTrip exists to prevent.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createCtxMock, runRoute, validateRoute } = require('../../../../core/testHelpers');

const ROOT = path.join(__dirname, '../../../..');
let base;
let seoFolder;
let adminFolder;
let routes;
let seo;

const route = (method, p) => routes.find((r) => r.method === method && r.path === p);
const post = (p, body) => runRoute(route('POST', p), createCtxMock({ method: 'POST', path: p, body }));
const get = (p) => runRoute(route('GET', p), createCtxMock({ path: p }));
const text = (name) => fs.readFileSync(path.join(seoFolder, name), 'utf8');

beforeEach(async () => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8-adminSeo-'));
  seoFolder = path.join(base, 'plugins', 'seo');
  adminFolder = path.join(base, 'plugins', 'adminSeo');
  for (const folder of [seoFolder, adminFolder, path.join(base, 'www')]) fs.mkdirSync(folder, { recursive: true });
  for (const name of ['pluginConfig', 'seoPages']) {
    fs.copyFileSync(path.join(ROOT, 'plugins/seo', `${name}.default.json5`), path.join(seoFolder, `${name}.json5`));
  }
  fs.writeFileSync(path.join(adminFolder, 'pluginConfig.json5'), '{ "custom": { "maxBackupsPerFile": 2 } }');
  fs.writeFileSync(path.join(base, 'ital8Config.json5'), '{ "wwwPath": "/www", "adminPrefix": "admin", "apiPrefix": "api" }');

  jest.resetModules();
  seo = require('../../../seo/main.js');
  await seo.loadPlugin({}, seoFolder);
  const admin = require('../../main.js');
  await admin.loadPlugin({ getSharedObject: (name, caller) => (name === 'seo' ? seo.getObjectToShareToOthersPlugin(caller) : null) }, adminFolder);
  routes = admin.getRouteArray();
});

afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

test('every route is valid', () => {
  for (const r of routes) expect(validateRoute(r)).toEqual([]);
});

test('a file that cannot be read is an error that names it, not an empty form', async () => {
  fs.writeFileSync(path.join(seoFolder, 'pluginConfig.json5'), '{ rotto');
  fs.writeFileSync(path.join(seoFolder, 'seoPages.json5'), '{ rotto');
  expect(await get('/load-settings')).toMatchObject({ status: 500, body: { success: false, error: expect.stringContaining('pluginConfig.json5') } });
  // The rules have a text editor: it opens the broken file, which is where it gets fixed.
  expect((await get('/load-page-rules')).body).toMatchObject({ success: true, raw: '{ rotto', error: expect.stringContaining('seoPages.json5') });
  fs.rmSync(path.join(seoFolder, 'seoPages.json5'));
  expect((await get('/load-page-rules')).status).toBe(500);
  fs.writeFileSync(path.join(seoFolder, 'pluginConfig.json5'), '{ "active": 1 }'); // no `custom`
  expect((await get('/load-settings')).body).toEqual({ success: true, data: {} });
});

test('POST /api/seo/regenerate reads the files again before writing', async () => {
  const regenerate = seo.getRouteArray().find((r) => r.path === '/regenerate');
  fs.writeFileSync(path.join(seoFolder, 'pluginConfig.json5'), text('pluginConfig.json5').replace(/"siteName": "[^"]*"/, '"siteName": "Dal file"'));
  const ctx = await runRoute(regenerate, createCtxMock({ method: 'POST', path: '/regenerate', body: {} }));
  expect(ctx.body).toHaveProperty('sitemap');
  expect(seo.getObjectToShareToOthersPlugin().getConfig().siteName).toBe('Dal file');
});

// It answered « Internal Server Error », with the settings already changed and the rules not.
test('POST /api/seo/regenerate says which file is broken, and keeps everything as it was', async () => {
  const regenerate = seo.getRouteArray().find((r) => r.path === '/regenerate');
  const { getConfig, getSeoPages } = seo.getObjectToShareToOthersPlugin();
  const before = [getConfig(), getSeoPages()];
  fs.writeFileSync(path.join(seoFolder, 'pluginConfig.json5'), text('pluginConfig.json5').replace(/"siteName": "[^"]*"/, '"siteName": "Dal file"'));
  fs.appendFileSync(path.join(seoFolder, 'seoPages.json5'), '\n}');
  const ctx = await runRoute(regenerate, createCtxMock({ method: 'POST', path: '/regenerate', body: {} }));
  expect(ctx).toMatchObject({ status: 500, body: { success: false, error: expect.stringContaining('seoPages.json5') } });
  expect([getConfig(), getSeoPages()]).toEqual(before);
});

test('settings: what is loaded can be saved, applies at once, and the rest of the file stays', async () => {
  const before = text('pluginConfig.json5');
  const { data } = (await get('/load-settings')).body;
  const ctx = await post('/save-settings', { data: { ...data, siteName: 'Nuovo nome' } });
  expect(ctx.body).toMatchObject({ success: true });
  expect(text('pluginConfig.json5')).toContain('Nuovo nome');
  expect(text('pluginConfig.json5').split('\n')[0]).toBe(before.split('\n')[0]);
  // Regenerating from the panel used the settings read at boot.
  expect(seo.getObjectToShareToOthersPlugin().getConfig().siteName).toBe('Nuovo nome');
  // The copy belongs to the owner.
  expect(fs.readdirSync(path.join(seoFolder, 'backups'))).toHaveLength(1);
  expect(fs.readdirSync(adminFolder)).toEqual(['pluginConfig.json5']);
});

test('page rules: the text is written as it is, and applies at once', async () => {
  const content = '// mia nota\n{ "schemaVersion": 1, "/prova.ejs": { "title": "Prova" }, }\n';
  expect((await post('/save-page-rules', { content })).body.success).toBe(true);
  expect(text('seoPages.json5')).toBe(content);
  expect((await get('/load-page-rules')).body.raw).toBe(content);
  expect(seo.getObjectToShareToOthersPlugin().findPageRule('/prova.ejs')).toMatchObject({ title: 'Prova' });
});

test.each([
  ['/save-settings', { data: { siteName: 42 } }],
  ['/save-settings', {}],
  ['/save-page-rules', { content: '{ rotto' }],
  ['/save-page-rules', { content: '{ "/x": 5 }' }],
  ['/save-page-rules', {}],
])('%s refuses %j and writes nothing', async (p, body) => {
  const before = [text('pluginConfig.json5'), text('seoPages.json5')];
  const ctx = await post(p, body);
  expect(ctx.status).toBe(400);
  expect(ctx.body.success).toBe(false);
  expect([text('pluginConfig.json5'), text('seoPages.json5')]).toEqual(before);
});

test('preview works on the configuration in force', async () => {
  const ctx = await post('/preview', { testUrl: '/prova.ejs' });
  expect(ctx.body).toMatchObject({ success: true, preview: { tags: expect.any(Array) } });
});

test('seo not active: every route answers instead of throwing', async () => {
  const admin = require('../../main.js');
  await admin.loadPlugin({ getSharedObject: () => null }, adminFolder);
  for (const p of ['/save-settings', '/save-page-rules', '/validate-settings', '/validate-page-rules', '/preview']) {
    expect((await post(p, { data: {}, content: '{}', testUrl: '/x' })).status).toBe(409);
  }
});
