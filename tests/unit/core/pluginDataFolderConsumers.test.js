/**
 * The modules that must ASK where the live files are (core/pluginDataFolder.js), each
 * exercised on a plugin that declares `usesDataFolder`.
 *
 * Without the flag the two folders are the same, so undoing any of these modules left the
 * whole suite green: this file is the only thing that notices. One test per module.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const JSON5 = require('json5');

const CORE = '../../../core';
const LIB = '../../../scripts/lib';

let root;
let plugins;
let code;
let data;

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
};
const read = (...parts) => JSON5.parse(fs.readFileSync(path.join(...parts), 'utf8'));
const logger = { info() {}, success() {}, warning: jest.fn(), error: jest.fn() };

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8-consumers-'));
  plugins = path.join(root, 'plugins');
  code = path.join(plugins, 'demo');
  data = path.join(root, 'data', 'demo');
  write(path.join(code, 'pluginDescription.json5'), { name: 'demo', version: '2.0.0', usesDataFolder: true });
  write(path.join(code, 'pluginConfig.default.json5'), { schemaVersion: 1, active: 1 });
  write(path.join(code, 'main.js'), 'module.exports = { async loadPlugin() {}, getWritablePaths: () => [{ path: "./logs", purpose: "p" }] };');
  write(path.join(data, 'pluginConfig.json5'), { schemaVersion: 1, active: 1 });
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

const codeIsUntouched = () => expect(fs.readdirSync(code).sort()).toEqual(['main.js', 'pluginConfig.default.json5', 'pluginDescription.json5']);

describe('pluginSys', () => {
  const boot = async () => {
    const sys = new (require(`${CORE}/pluginSys`))({}, plugins);
    await sys.initialize();
    return sys;
  };

  test('reads the descriptor in /data and persists isInstalled and version there', async () => {
    const sys = await boot();
    expect(sys.getPluginState('demo')).toMatchObject({ state: 'installed' });
    expect(read(data, 'pluginConfig.json5')).toMatchObject({ isInstalled: 1, version: '2.0.0' });
    codeIsUntouched();
  });

  test('active: 0 in /data switches the plugin off', async () => {
    write(path.join(data, 'pluginConfig.json5'), { active: 0 });
    expect((await boot()).getPluginState('demo')).toMatchObject({ state: 'disabled' });
  });

  test('a plugin with an unmet dependency is marked there too', async () => {
    write(path.join(data, 'pluginConfig.json5'), { active: 1, isInstalled: 1, dependency: { missing: '^1.0.0' } });
    expect((await boot()).getPluginState('demo')).toMatchObject({ state: 'incomplete' });
    expect(read(data, 'pluginConfig.json5').isInstalled).toBe(0);
    codeIsUntouched();
  });

  test.each([[true], [false]])('an unreadable description is said for what it is (config present: %s)', async (present) => {
    // Where the files are cannot be decided. "Not installed, pluginConfig.json5 missing"
    // sent the reader to look for a file that is there.
    write(path.join(code, 'pluginDescription.json5'), '<<<<<<< HEAD\n{ "name": "demo" }');
    if (!present) fs.rmSync(data, { recursive: true });
    const state = (await boot()).getPluginState('demo');
    expect(state).toMatchObject({ state: 'incomplete', reason: 'load-error', detail: expect.stringContaining('pluginDescription.json5') });
  });
});

(process.getuid && process.getuid() === 0 ? test.skip : test)('materializeDirDefaults: where nobody can look there may be the real file, so no empty one is created', async () => {
  write(path.join(code, 'accounts.default.json5'), { users: {} });
  fs.renameSync(path.join(data, 'pluginConfig.json5'), path.join(code, 'pluginConfig.json5')); // not moved yet
  fs.chmodSync(data, 0o000);
  const { created, errors } = await require(`${CORE}/materializeDirDefaults`)(code);
  fs.chmodSync(data, 0o700);
  expect(created).toEqual([]);
  expect(errors).toEqual([{ file: 'accounts.json5', message: expect.stringContaining('EACCES') }]);
});

test('exampleComplete, that authors copy from: installed again, it keeps the data it finds', () => {
  const { installPlugin } = require(`${CORE}/../plugins/exampleComplete/main.js`);
  const settings = path.join(data, 'settings.json');
  installPlugin(null, code);
  expect(JSON.parse(fs.readFileSync(settings, 'utf8')).settings.maxItems).toBe(100);
  write(settings, '{ "di": "chi lo usa" }');
  installPlugin(null, code); // after a reset, for example
  expect(fs.readFileSync(settings, 'utf8')).toBe('{ "di": "chi lo usa" }');
});

test('storageWritabilityCheck: a relative path is relative to the data folder', () => {
  const { adviseWritabilityForPluginsDir, assertPluginWritableOrThrow } = require(`${CORE}/storageWritabilityCheck`);
  expect(adviseWritabilityForPluginsDir(plugins)).toBe(true);
  expect(fs.existsSync(path.join(data, 'logs'))).toBe(true);
  fs.rmSync(path.join(data, 'logs'), { recursive: true });
  assertPluginWritableOrThrow({ ...require(path.join(code, 'main.js')), pluginName: 'demo', pathPluginFolder: code }, null);
  expect(fs.existsSync(path.join(data, 'logs'))).toBe(true);
  codeIsUntouched();
});

test('BackupManager: copies and restores the files in /data', () => {
  const manager = new (require(`${LIB}/backupManager`))(logger, path.join(root, 'backups'), plugins);
  write(path.join(data, 'accounts.json5'), 'prima');
  const copy = manager.backupPluginFiles('demo', [path.join(data, 'accounts.json5')]);
  // Inside the snapshot, not in a `../../` branch outside of it.
  expect(fs.readFileSync(path.join(copy, 'accounts.json5'), 'utf8')).toBe('prima');
  write(path.join(data, 'accounts.json5'), 'dopo');
  manager.restorePlugin('demo');
  expect(fs.readFileSync(path.join(data, 'accounts.json5'), 'utf8')).toBe('prima');
  codeIsUntouched();
});

test('StateManager: the installation state of a plugin is in /data', () => {
  const manager = new (require(`${LIB}/stateManager`))(logger, path.join(root, 'initState.json5'));
  fs.rmSync(data, { recursive: true }); // the wizard runs before the first boot
  manager.writePluginState(code, { initialized: true });
  expect(read(data, 'initState.json5').initialized).toBe(true);
  expect(manager.readPluginState(code).initialized).toBe(true);
  manager.resetPluginState(code);
  expect(manager.hasPluginState(code)).toBe(false);
  codeIsUntouched();
});

test('PluginScanner: `active` comes from the descriptor in /data', () => {
  write(path.join(code, 'scripts', 'init.js'), 'module.exports = {};');
  write(path.join(data, 'pluginConfig.json5'), { active: 1, initDependencies: ['x'] });
  const [found] = new (require(`${LIB}/pluginScanner`))(logger, plugins).scanPlugins();
  expect(found).toMatchObject({ name: 'demo', active: true, dependencies: ['x'] });
});

test('DemoSeeder: the demo files of a plugin land in /data, with a copy of what they replace', async () => {
  write(path.join(code, 'accounts.demo.json5'), 'demo A');
  write(path.join(root, '.demoData', 'plugins', 'demo', 'sub', 'extra.json5'), 'demo B');
  write(path.join(data, 'accounts.json5'), 'vero');
  const seeder = new (require(`${LIB}/demoSeeder`))(logger, { projectRoot: root });
  await seeder.run();
  expect(fs.readFileSync(path.join(data, 'accounts.json5'), 'utf8')).toBe('demo A');
  expect(fs.readFileSync(path.join(data, 'sub', 'extra.json5'), 'utf8')).toBe('demo B');
  expect(fs.readFileSync(path.join(seeder.backupDir, 'data', 'demo', 'accounts.json5'), 'utf8')).toBe('vero');
  expect(fs.existsSync(path.join(code, 'accounts.json5'))).toBe(false);
});

test('pluginDepsReconciler: realigns the descriptor in /data, without moving it', async () => {
  const { reconcile } = require(`${LIB}/pluginDepsReconciler`);
  write(path.join(data, 'pluginConfig.json5'), { active: 1, nodeModuleDependency: { old: '^1.0.0' } });
  const report = await reconcile(root);
  expect(report.realigned).toEqual([{ container: 'plugins', name: 'demo', to: {} }]);
  expect(read(data, 'pluginConfig.json5').nodeModuleDependency).toEqual({});
  codeIsUntouched();
});

describe('the wizard that creates the root user (plugins/adminUsers/scripts/init.js)', () => {
  const init = require('../../../plugins/adminUsers/scripts/init');
  const answers = { username: 'nuovo', email: 'n@example.com', password: 'Nuovopass1' };
  const run = () => init.run(answers, { pathPluginFolder: code, logger });

  test('writes and backs up the accounts in /data', async () => {
    fs.rmSync(data, { recursive: true });
    expect(init.getFilesToBackup(code)).toEqual([path.join(data, 'userAccount.json5'), path.join(data, 'userRole.json5')]);
    expect((await run()).success).toBe(true);
    expect(Object.keys(read(data, 'userAccount.json5').users)).toEqual(['nuovo']);
    codeIsUntouched();
  });

  test('refuses while the real accounts are in the other place: a second file would hide them', async () => {
    // An interrupted move: descriptor still in the old place, accounts already in /data.
    fs.renameSync(path.join(data, 'pluginConfig.json5'), path.join(code, 'pluginConfig.json5'));
    write(path.join(data, 'userAccount.json5'), { users: { capo: {} } });
    const res = await run();
    expect(res.success).toBe(false);
    expect(res.message).toContain(data);
    expect(fs.existsSync(path.join(code, 'userAccount.json5'))).toBe(false);
  });
});
