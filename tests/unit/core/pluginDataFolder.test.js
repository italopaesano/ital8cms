/**
 * core/pluginDataFolder — where the live files of a plugin are.
 *
 * The table in the module header is the contract: every row is a test. The rows
 * that matter most are the ones where the flag and the real position disagree,
 * because answering `/data` too early makes the CMS regenerate empty accounts.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const getPluginDataFolder = require('../../../core/pluginDataFolder');
const materializeDirDefaults = require('../../../core/materializeDirDefaults');
const materializeMissingConfigs = require('../../../core/materializeMissingConfigs');
const resetConfigsToDefault = require('../../../core/resetConfigsToDefault');
const reconcileSchemaVersions = require('../../../core/reconcileSchemaVersions');
const { resolveTarget, collectTargets, runMigrations } = require('../../../core/migrationRunner');

let root;
let pluginFolder;
let dataFolder;

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
};
const describePlugin = (extra = {}) => write(path.join(pluginFolder, 'pluginDescription.json5'), { name: 'demo', version: '1.0.0', ...extra });

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8-dataFolder-'));
  pluginFolder = path.join(root, 'plugins', 'demo');
  dataFolder = path.join(root, 'data', 'demo');
  write(path.join(pluginFolder, 'pluginConfig.default.json5'), { schemaVersion: 1, active: 1 });
  write(path.join(pluginFolder, 'accounts.default.json5'), { schemaVersion: 1, users: {} });
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('getPluginDataFolder — the table', () => {
  test('no flag → the plugin folder, wherever the files are', () => {
    describePlugin();
    expect(getPluginDataFolder(pluginFolder)).toBe(pluginFolder);
    write(path.join(dataFolder, 'pluginConfig.json5'), {});
    expect(getPluginDataFolder(pluginFolder)).toBe(pluginFolder);
  });

  test('flag, descriptor only in the old place → still the plugin folder', () => {
    describePlugin({ usesDataFolder: true });
    write(path.join(pluginFolder, 'pluginConfig.json5'), {});
    expect(getPluginDataFolder(pluginFolder)).toBe(pluginFolder);
  });

  test('flag, descriptor in the new place → /data, even if an old copy is left', () => {
    describePlugin({ usesDataFolder: true });
    write(path.join(dataFolder, 'pluginConfig.json5'), {});
    expect(getPluginDataFolder(pluginFolder)).toBe(dataFolder);
    write(path.join(pluginFolder, 'pluginConfig.json5'), {});
    expect(getPluginDataFolder(pluginFolder)).toBe(dataFolder);
  });

  test('a third-party plugin without pluginConfig.default.json5 → its descriptor counts all the same', () => {
    fs.rmSync(path.join(pluginFolder, 'pluginConfig.default.json5'));
    describePlugin({ usesDataFolder: true });
    write(path.join(pluginFolder, 'pluginConfig.json5'), {});
    expect(getPluginDataFolder(pluginFolder)).toBe(pluginFolder);
  });

  test('flag, no descriptor anywhere but other live configs in the old place → not moved yet', () => {
    describePlugin({ usesDataFolder: true });
    write(path.join(pluginFolder, 'accounts.json5'), { users: { real: {} } });
    expect(getPluginDataFolder(pluginFolder)).toBe(pluginFolder);
  });

  test('flag, fresh installation → /data', () => {
    describePlugin({ usesDataFolder: true });
    expect(getPluginDataFolder(pluginFolder)).toBe(dataFolder);
  });
});

describe('getPluginDataFolder — the contract', () => {
  test.each([['1', 1], ['"true"', 'true'], ['false', false], ['null', null]])('usesDataFolder: %s is not the flag', (_label, value) => {
    describePlugin({ usesDataFolder: value });
    expect(getPluginDataFolder.usesDataFolder(pluginFolder)).toBe(false);
    expect(getPluginDataFolder(pluginFolder)).toBe(pluginFolder);
  });

  test('missing description → no flag', () => {
    expect(getPluginDataFolder(pluginFolder)).toBe(pluginFolder);
    expect(getPluginDataFolder.otherFolderOf(pluginFolder)).toBeNull();
  });

  test('unreadable description → throws, never falls back', () => {
    write(path.join(pluginFolder, 'pluginDescription.json5'), '{ "name": ');
    expect(() => getPluginDataFolder(pluginFolder)).toThrow(/pluginDescription\.json5/);
  });

  test.each([[undefined], [null], ['']])('%p is returned as it is', (value) => {
    expect(getPluginDataFolder(value)).toBe(value);
  });

  test('otherFolderOf is the place not in use', () => {
    describePlugin({ usesDataFolder: true });
    expect(getPluginDataFolder.otherFolderOf(pluginFolder)).toBe(pluginFolder);
    write(path.join(pluginFolder, 'pluginConfig.json5'), {});
    expect(getPluginDataFolder.otherFolderOf(pluginFolder)).toBe(dataFolder);
  });

  test('a theme is never a plugin, whatever files it contains', () => {
    // A theme called like a plugin, carrying a pluginDescription.json5 with the flag: its
    // installation would have written — and, failing, deleted — in the plugin's data.
    const theme = path.join(root, 'themes', 'demo');
    write(path.join(theme, 'pluginDescription.json5'), { name: 'demo', usesDataFolder: true });
    write(path.join(dataFolder, 'pluginConfig.json5'), {});
    expect(getPluginDataFolder.usesDataFolder(theme)).toBe(false);
    expect(getPluginDataFolder(theme)).toBe(theme);
    expect(getPluginDataFolder.otherFolderOf(theme)).toBeNull();
  });

  test('ensure creates the folder readable only by its owner', () => {
    describePlugin({ usesDataFolder: true });
    expect(getPluginDataFolder.ensure(pluginFolder)).toBe(dataFolder);
    expect((fs.statSync(dataFolder).mode & 0o777).toString(8)).toBe('700');
  });
});

const mode = (dir) => (fs.statSync(dir).mode & 0o777).toString(8);

test.each([
  ['closed: only its owner', 0o700, '700'],
  ['open to a group chosen on purpose: that group goes all the way in', 0o750, '750'],
  ['still open to everybody, as git or a mount can leave it: nobody has chosen anything', 0o755, '700'],
])('what is born inside data/ — %s', (_, dataMode, expected) => {
  fs.mkdirSync(path.join(root, 'data'));
  fs.chmodSync(path.join(root, 'data'), dataMode);
  getPluginDataFolder.createPrivate(path.join(dataFolder, 'logs/archive'));
  expect([dataFolder, path.join(dataFolder, 'logs'), path.join(dataFolder, 'logs/archive')].map(mode)).toEqual([expected, expected, expected]);
});

// A group of whoever runs the tests that is not the main one: the only kind that a user who
// is not root can give to a folder.
const OTHER_GROUP = process.getgroups?.().find((g) => g !== process.getgid());

(OTHER_GROUP === undefined ? test.skip : test)('what is born inside data/ belongs to the group that was chosen, not to that of the CMS', () => {
  fs.mkdirSync(path.join(root, 'data'));
  fs.chownSync(path.join(root, 'data'), process.getuid(), OTHER_GROUP);
  fs.chmodSync(path.join(root, 'data'), 0o750);
  getPluginDataFolder.createPrivate(path.join(dataFolder, 'logs/archive'));
  const born = [dataFolder, path.join(dataFolder, 'logs'), path.join(dataFolder, 'logs/archive')];
  expect(born.map((dir) => [mode(dir), fs.statSync(dir).gid])).toEqual(born.map(() => ['750', OTHER_GROUP]));
});

test('a group the CMS cannot give: the folder stays closed, and it is said', () => {
  fs.mkdirSync(path.join(root, 'data'));
  fs.chmodSync(path.join(root, 'data'), 0o750);
  jest.spyOn(fs, 'chownSync').mockImplementation(() => { throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }); });
  jest.spyOn(process, 'getuid').mockReturnValue(1000);
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  getPluginDataFolder.createPrivate(dataFolder);
  const said = warn.mock.calls.flat().join('\n');
  jest.restoreAllMocks();
  expect(mode(dataFolder)).toBe('700');
  expect(said).toMatch(/\[STORAGE\].*il gruppo \d+.*EPERM/);
});

test('data/ itself does not take the group of the project', () => {
  fs.chmodSync(root, 0o750);
  getPluginDataFolder.createPrivate(dataFolder);
  expect([path.join(root, 'data'), dataFolder].map(mode)).toEqual(['700', '700']);
});

describe('the config lifecycle follows the flag', () => {
  beforeEach(() => describePlugin({ usesDataFolder: true }));

  test('materialize writes in /data and leaves the code folder alone', async () => {
    const before = fs.readdirSync(pluginFolder).sort();
    const res = await materializeMissingConfigs(path.join(root, 'plugins'));
    expect(res.errors).toEqual([]);
    expect(res.created).toEqual(['demo/accounts.json5', 'demo/pluginConfig.json5']);
    expect(fs.readdirSync(pluginFolder).sort()).toEqual(before);
    expect(fs.readdirSync(dataFolder).sort()).toEqual(['accounts.json5', 'pluginConfig.json5']);
  });

  test('materialize never regenerates what an interrupted move already took away', async () => {
    // The descriptor moves LAST: an interruption leaves it in the old place, with the
    // accounts already in the new one. An empty userAccount.json5 must not be born there.
    write(path.join(pluginFolder, 'pluginConfig.json5'), { schemaVersion: 1 });
    write(path.join(dataFolder, 'accounts.json5'), { users: { real: {} } });
    const res = await materializeDirDefaults(pluginFolder);
    expect(res.created).toEqual([]);
    expect(res.errors).toEqual([{ file: 'accounts.json5', message: expect.stringContaining(dataFolder) }]);
    expect(fs.existsSync(path.join(pluginFolder, 'accounts.json5'))).toBe(false);
  });

  test('materialize never regenerates a config left behind in the old place', async () => {
    write(path.join(dataFolder, 'pluginConfig.json5'), { schemaVersion: 1 });
    write(path.join(pluginFolder, 'accounts.json5'), { users: { real: {} } });
    const res = await materializeDirDefaults(pluginFolder);
    expect(res.created).toEqual([]);
    expect(res.errors).toEqual([{ file: 'accounts.json5', message: expect.stringContaining(pluginFolder) }]);
    expect(fs.existsSync(path.join(dataFolder, 'accounts.json5'))).toBe(false);
  });

  test('the same holds going back to a version without the flag', async () => {
    write(path.join(dataFolder, 'accounts.json5'), { users: { real: {} } });
    describePlugin();
    const res = await materializeDirDefaults(pluginFolder);
    expect(res.errors.map((e) => e.file)).toEqual(['accounts.json5']);
    expect(fs.existsSync(path.join(pluginFolder, 'accounts.json5'))).toBe(false);
  });

  test('reset removes the live files in /data only, liveDir overrides it', async () => {
    await materializeDirDefaults(pluginFolder);
    write(path.join(dataFolder, 'events.jsonl'), '{}\n');
    write(path.join(pluginFolder, 'accounts.json5'), { published: 'by mistake' });

    const onlyPackage = await resetConfigsToDefault(pluginFolder, { liveDir: pluginFolder });
    expect(onlyPackage.removed).toEqual(['accounts.json5']);
    expect(fs.existsSync(path.join(dataFolder, 'accounts.json5'))).toBe(true);

    const res = await resetConfigsToDefault(pluginFolder);
    expect(res.removed).toEqual(['accounts.json5', 'pluginConfig.json5']);
    expect(fs.readdirSync(dataFolder)).toEqual(['events.jsonl']);
  });

  test('schemaVersion drift is reconciled on the file in /data', async () => {
    await materializeDirDefaults(pluginFolder);
    write(path.join(pluginFolder, 'accounts.default.json5'), { schemaVersion: 2, users: {}, added: true });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await reconcileSchemaVersions({ containers: [path.join(root, 'plugins')] });
    warn.mockRestore();
    expect(res.drifted).toEqual([{ label: 'demo/accounts.json5', from: 1, to: 2, added: ['added'] }]);
    expect(fs.readFileSync(path.join(dataFolder, 'accounts.json5'), 'utf8')).toContain('added');
  });

  test('migrations: scripts get the live folder, defaults come from the code', async () => {
    await materializeDirDefaults(pluginFolder);
    write(path.join(pluginFolder, 'pluginConfig.default.json5'), { schemaVersion: 2, active: 1 });
    write(path.join(pluginFolder, 'accounts.default.json5'), { schemaVersion: 2, users: {} });
    write(path.join(pluginFolder, 'migrations', 'migrations.json5'), {
      steps: [{ from: 1, to: 2, title: 't', reason: 'r', doc: 'from-v1-to-v2.md', automatic: true, script: 'from-v1-to-v2.js', touches: ['pluginConfig.json5', 'accounts.json5'] }],
    });
    write(path.join(pluginFolder, 'migrations', 'from-v1-to-v2.md'), '# step');
    write(path.join(pluginFolder, 'migrations', 'from-v1-to-v2.js'),
      "module.exports.migrate = async (ctx) => { require('fs').writeFileSync(require('path').join(ctx.packageDir, 'seen.txt'), ctx.configPath) }");

    const target = resolveTarget(root, 'demo');
    expect(target.packageDir).toBe(dataFolder);
    expect(target.defaultsDir).toBe(pluginFolder);

    const res = await runMigrations(target);
    expect(res.errors).toEqual([]);
    expect(fs.readFileSync(path.join(dataFolder, 'seen.txt'), 'utf8')).toBe(path.join(dataFolder, 'pluginConfig.json5'));
    // The secondary file is aligned too: its default is NOT beside it any more.
    expect(JSON.parse(fs.readFileSync(path.join(dataFolder, 'accounts.json5'), 'utf8')).schemaVersion).toBe(2);
    // The copies taken before the step are beside the live files they protect.
    expect(fs.readdirSync(dataFolder).filter((f) => f.includes('.backup-v1-')).map((f) => f.split('.backup')[0]).sort())
      .toEqual(['accounts.json5', 'pluginConfig.json5']);
    expect(fs.readdirSync(pluginFolder).filter((f) => f.includes('backup-v'))).toEqual([]);
  });

  test('a broken description does not stop the detection for the others', () => {
    write(path.join(root, 'plugins', 'broken', 'pluginDescription.json5'), '{ nope');
    expect(collectTargets(root).map((t) => t.label)).toEqual(expect.arrayContaining(['plugins/demo']));
  });
});
