/**
 * adminAnalytics — the routes that read and save the settings of analytics, against the
 * REAL analytics service on a temporary folder.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const JSON5 = require('json5');
const { createCtxMock, runRoute } = require('../../../../core/testHelpers');

const ROOT = path.join(__dirname, '../../../..');
let base;
let folder;
let routes;
let admin;

const route = (method, p) => routes.find((r) => r.method === method && r.path === p);
const post = (p, body) => runRoute(route('POST', p), createCtxMock({ method: 'POST', path: p, body }));
const get = (p) => runRoute(route('GET', p), createCtxMock({ path: p }));
const text = () => fs.readFileSync(path.join(folder, 'pluginConfig.json5'), 'utf8');

beforeEach(async () => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8-adminAnalytics-'));
  folder = path.join(base, 'plugins', 'analytics');
  const adminFolder = path.join(base, 'plugins', 'adminAnalytics');
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(adminFolder, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'plugins/analytics/pluginConfig.default.json5'), path.join(folder, 'pluginConfig.json5'));
  fs.writeFileSync(path.join(adminFolder, 'pluginConfig.json5'), '{ "custom": {} }');
  fs.writeFileSync(path.join(base, 'ital8Config.json5'), '{}');

  jest.resetModules();
  const analytics = require('../../../analytics/main.js');
  await analytics.loadPlugin({}, folder);
  admin = require('../../main.js');
  admin.setSharedObject('analytics', analytics.getObjectToShareToOthersPlugin());
  await admin.loadPlugin({}, adminFolder);
  routes = admin.getRouteArray();
});

afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

test('the form saves its fields and nothing else: comments, weight and unknown keys stay', async () => {
  fs.writeFileSync(path.join(folder, 'pluginConfig.json5'), text().replace('"custom": {', '"custom": {\n    // nota mia\n    "chiaveMia": 7,'));
  const { data, raw } = (await get('/load-settings')).body;
  expect(raw).toBe(text());

  const ctx = await post('/save-settings', { data: { ...data, retentionDays: 33, intruso: true } });
  expect(ctx.body).toMatchObject({ success: true });
  const saved = JSON5.parse(text());
  expect(saved.custom).toMatchObject({ retentionDays: 33, chiaveMia: 7 });
  expect(saved.custom).not.toHaveProperty('intruso');
  expect(saved.weight).toBe(JSON5.parse(raw).weight);
  expect(text()).toContain('// nota mia');
  expect(fs.readdirSync(path.join(folder, 'backups'))).toHaveLength(1);
});

test('the text editor writes the file as it is', async () => {
  const content = `${text()}\n// in fondo\n`;
  expect((await post('/save-raw-settings', { content })).body.success).toBe(true);
  expect(text()).toBe(content);
});

test('the text editor refuses the custom block alone: it would replace the whole descriptor', async () => {
  const before = text();
  const ctx = await post('/save-raw-settings', { content: '{ "retentionDays": 1 }' });
  expect(ctx.status).toBe(400);
  expect(ctx.body.errors.join()).toMatch(/custom/);
  expect(text()).toBe(before);
});

test.each([
  ['/save-settings', { data: { retentionDays: -1 } }],
  ['/save-settings', {}],
  ['/save-raw-settings', { content: '{ rotto' }],
  ['/save-raw-settings', {}],
])('%s refuses %j and writes nothing', async (p, body) => {
  const before = text();
  const ctx = await post(p, body);
  expect(ctx.status).toBe(400);
  expect(ctx.body.success).toBe(false);
  expect(text()).toBe(before);
});

test('storage info comes from the owner', async () => {
  const ctx = await get('/storage-info');
  expect(ctx.body).toMatchObject({ success: true, fileCount: expect.any(Number), dataDir: expect.any(String) });
});

test('analytics not active: the routes answer instead of throwing', async () => {
  admin.setSharedObject('analytics', null);
  expect((await get('/load-settings')).status).toBe(409);
  expect((await post('/save-settings', { data: {} })).status).toBe(409);
  expect((await get('/storage-info')).body.success).toBe(false);
});
