/**
 * adminSentinel against the REAL sentinel, on a temporary project.
 *
 * It exists for one defect that no mock could see: the shipped sentinelRules.json5 uses
 * path placeholders (`{{api}}/…`), the engine resolved them before validating and the
 * admin panel did not — so saving the shipped file, or any single rule of it from the
 * form, was always refused.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createCtxMock, runRoute } = require('../../../../core/testHelpers');

const ROOT = path.join(__dirname, '../../../..');
let base;
let code;   // where the plugin is
let folder; // where its files are
let service;
let admin;

const route = (method, p) => admin.getRouteArray().find((r) => r.method === method && r.path === p);
const post = (p, body) => runRoute(route('POST', p), createCtxMock({ method: 'POST', path: p, body }));
const get = (p) => runRoute(route('GET', p), createCtxMock({ path: p }));
const rulesText = () => fs.readFileSync(path.join(folder, 'sentinelRules.json5'), 'utf8');

async function start({ enabled = true } = {}) {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8-adminSentinel-'));
  code = path.join(base, 'plugins', 'sentinel');
  folder = path.join(base, 'data', 'sentinel');
  for (const dir of [code, folder]) fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'plugins/sentinel/pluginDescription.json5'), path.join(code, 'pluginDescription.json5'));
  for (const name of ['pluginConfig', 'sentinelRules']) {
    fs.copyFileSync(path.join(ROOT, 'plugins/sentinel', `${name}.default.json5`), path.join(folder, `${name}.json5`));
  }
  if (!enabled) {
    const file = path.join(folder, 'pluginConfig.json5');
    fs.writeFileSync(file, '{ "active": 1, "custom": { "enabled": false } }');
  }
  fs.copyFileSync(path.join(ROOT, 'ital8Config.default.json5'), path.join(base, 'ital8Config.json5'));

  jest.resetModules();
  service = require('../../../sentinel/main.js');
  admin = require('../../main.js');
  await service.loadPlugin({ getSharedObject: () => null }, code);
  await admin.loadPlugin({ getSharedObject: (name, caller) => service.getObjectToShareToOthersPlugin(caller) });
}

afterEach(async () => {
  await service.shutdownPlugin({}, code, { reason: 'test' });
  fs.rmSync(base, { recursive: true, force: true });
});

test('the shipped rules, placeholders included, can be saved from the editor', async () => {
  await start();
  const { content, mtime } = (await get('/rules/raw')).body;
  expect(content).toContain('{{api}}');

  const ctx = await post('/rules/save', { content: `${content}\n// nota\n`, knownMtime: mtime });
  expect(ctx.body).toMatchObject({ ok: true, saved: true });
  // What the admin typed, not what the placeholders become.
  expect(rulesText()).toBe(`${content}\n// nota\n`);
  // The copy belongs to the owner, and the editor lists it.
  expect((await get('/rules/raw')).body.backups).toEqual([expect.objectContaining({ file: expect.stringMatching(/^sentinelRules\.json5\./) })]);
});

test('a single rule can be saved from the form', async () => {
  await start();
  const { rules } = (await get('/rules/source')).body;
  const rule = rules.find((r) => JSON.stringify(r).includes('{{api}}'));
  const ctx = await post('/rules/fields', { ruleName: rule.name, rule: { ...rule, description: 'cambiata dal form' } });
  expect(ctx.body).toMatchObject({ ok: true });
  expect(rulesText()).toContain('cambiata dal form');
  expect(rulesText()).toContain('{{api}}');
});

test('an unknown placeholder is refused and named', async () => {
  await start();
  const before = rulesText();
  const ctx = await post('/rules/save', { content: '{ rules: [{ name: "x", action: "monitor", match: { path: ["{{inventata}}/a"] } }] }' });
  expect(ctx.status).toBe(400);
  expect(ctx.body.errors.join(' ')).toContain('{{inventata}}');
  expect(rulesText()).toBe(before);
});

/** What sentinel had written in its folder, one event. */
const writeEvent = () => fs.writeFileSync(path.join(folder, `sentinel-${new Date().toLocaleDateString('sv')}.jsonl`),
  `${JSON.stringify({ timestamp: new Date().toISOString(), path: '/wp-login.php', method: 'GET', ruleName: 'wp-probe' })}\n`);

test('the panel reads the events from the folder where sentinel writes them', async () => {
  await start();
  writeEvent();
  expect((await get('/events')).body.events).toEqual([expect.objectContaining({ path: '/wp-login.php' })]);
});

test('switched off by its own config: the history stays readable, the rules do not, nobody else sees it', async () => {
  await start({ enabled: false });
  expect(service.getObjectToShareToOthersPlugin('rateLimiter')).toBeNull();
  expect(Object.keys(service.getObjectToShareToOthersPlugin('adminSentinel')).sort()).toEqual(['configStore', 'dataReader']);
  writeEvent();
  expect((await get('/events')).body).toMatchObject({ enabled: false, events: [expect.objectContaining({ path: '/wp-login.php' })] });
  expect((await get('/rules/raw')).body).toMatchObject({ enabled: false, content: '' });
  expect((await get('/status')).body.enabled).toBe(false);
  expect((await post('/rules/save', { content: '{ rules: [] }' })).status).toBe(503);
});
