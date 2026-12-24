/**
 * Every configuration an admin page can save, through the REAL service that owns it.
 *
 * The tests of each admin plugin give it a fake service, so they check the wiring written
 * in the test: a reload, or a validation, that disappears from the real service goes
 * unnoticed. It did — seven such mutations survived the whole suite.
 *
 * A census: a service that starts offering a configuration must be added here, or the
 * first test names it.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createCtxMock, runRoute } = require('../../../core/testHelpers');

const ROOT = path.join(__dirname, '..', '..', '..');
const text = (value) => ({ content: typeof value === 'string' ? value : JSON.stringify(value) });

// `change`/`refused` are merged into the shipped `custom` block; `write`/`reject` are whole
// payloads. `inForce` asks the running service, `null` when the service reads it at boot.
const SERVICES = {
  analytics: {
    config: { route: '/save-settings', body: (data) => ({ data }), change: { retentionDays: 77 }, refused: { retentionDays: -1 }, inForce: null },
    descriptor: {
      route: '/save-raw-settings', body: text, inForce: null,
      write: '{ "schemaVersion": 2, "active": 1, "custom": { "retentionDays": 77 } }', reject: '{ "retentionDays": 77 }',
    },
  },
  csrfProtection: {
    canBeOff: true,
    config: { route: '/config', body: text, change: { failureStatus: 419 }, refused: { protectedMethods: 'POST' }, inForce: (api) => api.getConfig().failureStatus === 419 },
  },
  rateLimiter: {
    canBeOff: true,
    rules: {
      route: '/rules', body: text, inForce: (api) => api.getRuleNames().includes('nuova'),
      write: '{ "rules": [{ "name": "nuova", "maxFailures": 2 }] }', reject: '{ "rules": [{ "name": "nuova", "maxFailures": "due" }] }',
    },
    config: { route: '/config', body: text, change: { sweepIntervalSeconds: 0, response: { status: 503 } }, refused: { defaults: { maxFailures: 0 } }, inForce: (api) => api.getConfig().response.status === 503 },
  },
  sentinel: {
    rules: {
      route: '/rules/save', body: text, inForce: (api) => api.getRuleNames().includes('nuova'),
      write: '{ "rules": [{ "name": "nuova", "enabled": true, "category": "test", "action": "monitor", "match": { "path": ["/x"] } }] }',
      reject: '{ "rules": [{ "name": "nuova", "action": "inventata", "match": { "path": ["/x"] } }] }',
    },
  },
  seo: {
    config: { route: '/save-settings', body: (data) => ({ data }), change: { siteName: 'Nuovo' }, refused: { siteUrl: 7 }, inForce: (api) => api.getConfig().siteName === 'Nuovo' },
    pageRules: {
      route: '/save-page-rules', body: text, inForce: (api) => (api.findPageRule('/nuova') || {}).robots === 'noindex',
      write: '{ "/nuova": { "robots": "noindex" } }', reject: '[]',
    },
  },
  urlRedirect: {
    rules: {
      route: '/rules', body: text, inForce: (api) => api.getRedirectRules().some((r) => r.from === '/nuova'),
      write: '{ "redirects": [{ "from": "/nuova", "to": "/altrove", "type": 301 }] }', reject: '{ "redirects": [{ "from": "/nuova" }] }',
    },
    redirects: {
      route: '/rules-form', body: (rules) => ({ rules }), inForce: (api) => api.getRedirectRules().some((r) => r.from === '/nuova'),
      write: [{ from: '/nuova', to: '/altrove', type: 301 }], reject: [{ from: '/nuova', to: '' }],
    },
    config: { route: '/config', body: text, change: { preserveQueryString: false }, refused: { preserveQueryString: 'no' }, inForce: (api) => api.getConfig().preserveQueryString === false },
  },
};

const CASES = Object.entries(SERVICES).flatMap(([service, { canBeOff, ...entries }]) => Object.entries(entries).map(([entry, spec]) => [`${service}: ${entry}`, service, { ...spec, entry }]));
const SWITCHABLE = Object.keys(SERVICES).filter((name) => SERVICES[name].canBeOff);
const adminOf = (service) => `admin${service[0].toUpperCase()}${service.slice(1)}`;

// What the plugins really offer, read from their sources: plugin → entry → file.
const FILES = Object.fromEntries(fs.readdirSync(path.join(ROOT, 'plugins')).map((name) => {
  const main = path.join(ROOT, 'plugins', name, 'main.js');
  const store = /createConfigStore\(\{[\s\S]*?\n\}\);/.exec(fs.existsSync(main) ? fs.readFileSync(main, 'utf8') : '');
  return [name, Object.fromEntries([...(store ? store[0] : '').matchAll(/^\s+(\w+): \{\s*file: '([^']+)'/gm)].map((m) => [m[1], m[2]]))];
}).filter(([, entries]) => Object.keys(entries).length > 0));

let root;
let folder;
let service;
let admin;

/** The real service and its real admin plugin, on a temporary project. */
async function start(name, { custom = {} } = {}) {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8-owner-'));
  folder = path.join(root, 'plugins', name);
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(path.join(root, 'www'));
  fs.copyFileSync(path.join(ROOT, 'ital8Config.default.json5'), path.join(root, 'ital8Config.json5'));

  jest.resetModules();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const loadJson5 = require('../../../core/loadJson5');
  for (const file of fs.readdirSync(path.join(ROOT, 'plugins', name)).filter((f) => f.endsWith('.default.json5'))) {
    fs.copyFileSync(path.join(ROOT, 'plugins', name, file), path.join(folder, file.replace('.default', '')));
  }
  const config = path.join(folder, 'pluginConfig.json5');
  if (Object.keys(custom).length > 0) {
    const live = loadJson5(config);
    fs.writeFileSync(config, JSON.stringify({ ...live, custom: { ...live.custom, ...custom } }));
  }

  service = require(path.join(ROOT, 'plugins', name, 'main.js'));
  await service.loadPlugin({ getSharedObject: () => null, getPlugin: () => null }, folder);

  // The admin plugin keeps 3 copies: a number that is nobody's default.
  const ownFolder = path.join(ROOT, 'plugins', adminOf(name));
  jest.doMock('../../../core/loadJson5', () => Object.assign((file, ...rest) => {
    const data = loadJson5(file, ...rest);
    if (path.basename(path.dirname(file)) !== adminOf(name)) return data;
    return { ...data, custom: { ...data.custom, maxBackupsPerFile: 3 } };
  }, loadJson5));
  admin = require(path.join(ownFolder, 'main.js'));
  const sys = { getSharedObject: (n, caller) => (n === name ? service.getObjectToShareToOthersPlugin(caller) : null), getPlugin: () => null };
  await admin.loadPlugin(sys, ownFolder);
  if (typeof admin.setSharedObject === 'function') admin.setSharedObject(name, sys.getSharedObject(name, adminOf(name)));
}

afterEach(async () => {
  if (service && typeof service.shutdownPlugin === 'function') await service.shutdownPlugin({}, folder, { reason: 'test' });
  service = null;
  jest.restoreAllMocks();
  jest.dontMock('../../../core/loadJson5');
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

const api = () => service.getObjectToShareToOthersPlugin(adminOf(path.basename(folder)));
const customOf = () => require('../../../core/loadJson5')(path.join(folder, 'pluginConfig.json5')).custom;
const files = () => Object.fromEntries(fs.readdirSync(folder).filter((f) => f.endsWith('.json5')).map((f) => [f, fs.readFileSync(path.join(folder, f), 'utf8')]));

/** What the page sends to the route of an entry. */
function save({ route, body }, payload) {
  const target = admin.getRouteArray().find((r) => r.method === 'POST' && r.path === route);
  return runRoute(target, createCtxMock({ method: 'POST', path: route, body: body(payload) }));
}
const good = (spec) => spec.write || { ...customOf(), ...spec.change };
const bad = (spec) => spec.reject || { ...customOf(), ...spec.refused };
const saved = (ctx) => ctx.status === 200 && (ctx.body.success === true || ctx.body.saved === true);

test('every configuration offered by a plugin is tried here', () => {
  const offered = Object.entries(FILES).flatMap(([name, entries]) => Object.keys(entries).map((entry) => `${name}: ${entry}`));
  expect(offered.length).toBeGreaterThan(8);
  expect(offered.sort()).toEqual(CASES.map(([name]) => name).sort());
});

describe.each(CASES)('%s', (_title, name, spec) => {
  test('what is saved is in force at once', async () => {
    await start(name);
    if (spec.inForce) expect(spec.inForce(api())).toBe(false);
    const ctx = await save(spec, good(spec));
    expect({ status: ctx.status, body: ctx.body, saved: saved(ctx) }).toMatchObject({ saved: true });
    if (spec.inForce) expect(spec.inForce(api())).toBe(true);
  });

  test('what the owner does not accept never reaches the file', async () => {
    await start(name);
    const before = files();
    const ctx = await save(spec, bad(spec));
    expect({ status: ctx.status, body: ctx.body, saved: saved(ctx) }).toMatchObject({ status: 400, saved: false });
    expect(files()).toEqual(before);
  });

  test('the copies kept are as many as the admin plugin says', async () => {
    await start(name);
    for (let i = 0; i < 5; i += 1) expect(saved(await save(spec, good(spec)))).toBe(true);
    expect(fs.readdirSync(path.join(folder, 'backups'))).toHaveLength(3);
  });

  test('a copy that could not be made is said, and does not stop the save', async () => {
    await start(name);
    fs.writeFileSync(path.join(folder, 'backups'), 'not a folder');
    const ctx = await save(spec, good(spec));
    expect(saved(ctx)).toBe(true);
    expect(ctx.body.warnings.join('\n')).toMatch(/copia di sicurezza/i);
  });

  test('another file, broken by hand in the meantime, does not switch off what was in force', async () => {
    // seo reloaded BOTH its files after any save: with a typo in the page rules, saving the
    // site name dropped every rule — `noindex` included — and answered « saved ».
    await start(name);
    const mine = good(spec);
    const elsewhere = Object.entries(SERVICES[name]).filter(([entry, other]) => other.write && other.inForce && FILES[name][entry] !== FILES[name][spec.entry]);
    for (const [, other] of elsewhere) expect(saved(await save(other, other.write))).toBe(true);
    for (const [entry] of elsewhere) fs.appendFileSync(path.join(folder, FILES[name][entry]), '\n{ rotto');

    expect(saved(await save(spec, mine))).toBe(true);
    for (const [entry, other] of elsewhere) expect({ entry, inForce: other.inForce(api()) }).toEqual({ entry, inForce: true });
  });
});

describe.each(SWITCHABLE)('%s, switched off by its own configuration', (name) => {
  test('its settings can still be read, and switched on again', async () => {
    await start(name, { custom: { enabled: false } });
    const { config } = SERVICES[name];
    const read = await runRoute(admin.getRouteArray().find((r) => r.method === 'GET' && r.path === config.route), createCtxMock({ path: config.route }));
    expect(JSON.parse(read.body.content).enabled).toBe(false);

    expect(saved(await save(config, { ...customOf(), enabled: true }))).toBe(true);
    expect(customOf().enabled).toBe(true);
  });
});
