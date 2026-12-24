/**
 * core/relocatePluginData.js — the one-time move from `plugins/<name>/` to `/data/<name>/`.
 *
 * What is at stake is somebody's users: the tests are about what is still there after
 * everything that can go wrong. The process is killed after EVERY operation on the disk,
 * and every operation is made to fail, one at a time.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const relocatePluginData = require('../../../core/relocatePluginData');
const getPluginDataFolder = require('../../../core/pluginDataFolder');
const loadJson5 = require('../../../core/loadJson5');

const MODULE = path.join(__dirname, '../../../core/relocatePluginData.js');
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;

const roots = [];
let said;

beforeEach(() => {
  said = [];
  for (const level of ['log', 'warn', 'error']) jest.spyOn(console, level).mockImplementation((text) => { said.push(String(text)); });
});

afterEach(() => {
  jest.restoreAllMocks();
  for (const root of roots.splice(0)) {
    fs.chmodSync(root, 0o700);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ── A small old installation ─────────────────────────────────────────────────

const description = (name, usesDataFolder) => JSON.stringify({ name, version: '1.0.0', ...(usesDataFolder && { usesDataFolder }) });
const USERS = '// gli utenti veri\n{ "users": { "italo": { "hashPassword": "$2b$10$x" } } }\n';

// Old place → new place. What maps to itself must not move.
const OLD_SITE = {
  // configurations, with their comments; a state of the wizard; a copy left by a migration
  'plugins/adminUsers/pluginConfig.json5': ['// scelte mie\n{ "schemaVersion": 1, "active": 1, "custom": { "colore": "rosso" } }\n', 'data/adminUsers/pluginConfig.json5'],
  'plugins/adminUsers/userAccount.json5': [USERS, 'data/adminUsers/userAccount.json5'],
  'plugins/adminUsers/scripts/initState.json5': ['{ "initialized": true }', 'data/adminUsers/initState.json5'],
  'plugins/adminUsers/userAccount.json5.backup-v1-2026-11-25': ['{ "users": {} }', 'data/adminUsers/userAccount.json5.backup-v1-2026-11-25'],
  // `backups/`: the same for every plugin
  'plugins/adminUsers/backups/userRole.json5.bak': ['{ "roles": {} }', 'data/adminUsers/backups/userRole.json5.bak'],
  // folders that keep their name
  'plugins/rateLimiter/pluginConfig.json5': ['{ "active": 1 }', 'data/rateLimiter/pluginConfig.json5'],
  'plugins/rateLimiter/state/activeBlocks.json5': ['{ "blocks": 1 }', 'data/rateLimiter/state/activeBlocks.json5'],
  'plugins/rateLimiter/logs/attempts.jsonl': ['{"a":1}\n', 'data/rateLimiter/logs/attempts.jsonl'],
  'plugins/rateLimiter/logs/archive/attempts-1.jsonl': ['{"a":0}\n', 'data/rateLimiter/logs/archive/attempts-1.jsonl'],
  // data that go up one level; what the plugin does not recognise stays
  'plugins/sentinel/pluginConfig.json5': ['{ "active": 1, "custom": {} }', 'data/sentinel/pluginConfig.json5'],
  'plugins/sentinel/data/sentinel-2026-12-23.jsonl': ['{"e":1}\n', 'data/sentinel/sentinel-2026-12-23.jsonl'],
  'plugins/sentinel/data/ruleHits.w1.json5': ['{ "hits": 3 }', 'data/sentinel/ruleHits.w1.json5'],
  'plugins/sentinel/data/appunti.txt': ['miei', 'plugins/sentinel/data/appunti.txt'],
  'plugins/sentinel/decoys/data/.gitkeep': ['', 'plugins/sentinel/decoys/data/.gitkeep'],
  'plugins/sentinel/decoys/data/.env': ['FINTA=1\n', 'data/sentinel/decoys/.env'],
  // databases: of the plugin that asked for them, flag or not
  'plugins/dbApi/pluginConfig.json5': ['{ "active": 1, "custom": {} }', 'data/dbApi/pluginConfig.json5'],
  'data/dbApi/vecchio/vecchio.db': ['SQLite', 'data/vecchio/dbApi/vecchio.db'],
  'data/dbApi/vecchio/vecchio.db-wal': ['wal', 'data/vecchio/dbApi/vecchio.db-wal'],
  // a plugin that does not follow the standard
  'plugins/vecchio/pluginConfig.json5': ['{ "active": 1 }', 'plugins/vecchio/pluginConfig.json5'],
};

const CODE = {
  'plugins/adminUsers/pluginDescription.json5': description('adminUsers', true),
  'plugins/adminUsers/pluginConfig.default.json5': '{ "schemaVersion": 1, "active": 1, "custom": { "colore": "blu" } }',
  'plugins/adminUsers/userAccount.default.json5': '{ "users": {} }',
  'plugins/adminUsers/scripts/init.js': '// codice',
  'plugins/rateLimiter/pluginDescription.json5': description('rateLimiter', true),
  'plugins/rateLimiter/pluginConfig.default.json5': '{ "active": 1 }',
  'plugins/sentinel/pluginDescription.json5': description('sentinel', true),
  'plugins/sentinel/pluginConfig.default.json5': '{ "active": 1, "custom": {} }',
  'plugins/sentinel/decoys/default/wp.html': '<p>fornita</p>',
  'plugins/dbApi/pluginDescription.json5': description('dbApi', true),
  'plugins/dbApi/pluginConfig.default.json5': '{ "active": 0, "custom": {} }',
  'plugins/vecchio/pluginDescription.json5': description('vecchio', false),
  'plugins/vecchio/pluginConfig.default.json5': '{ "active": 1 }',
};

function write(root, files) {
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
}

function newRoot(files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8-relocate-'));
  roots.push(root);
  write(root, files);
  return root;
}

const oldSite = (more = {}) => newRoot({ ...CODE, ...Object.fromEntries(Object.entries(OLD_SITE).map(([f, [content]]) => [f, content])), ...more });

/** Every file of the project with its content; the notes of the relocation only if asked. */
function filesOf(root, { archive = false } = {}) {
  return Object.fromEntries(fs.readdirSync(root, { recursive: true })
    .filter((f) => fs.statSync(path.join(root, f)).isFile() && (archive || !f.startsWith('data/_relocation/')))
    .sort().map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8')]));
}

const MOVED_SITE = { ...CODE, ...Object.fromEntries(Object.values(OLD_SITE).map(([content, to]) => [to, content])) };
const text = (root, file) => fs.readFileSync(path.join(root, file), 'utf8');
const archiveOf = (root) => fs.readdirSync(path.join(root, 'data/_relocation')).map((d) => path.join('data/_relocation', d));

// ── The normal case ──────────────────────────────────────────────────────────

describe('a normal update', () => {
  test('every file arrives, byte by byte, and only the code is left', async () => {
    const root = oldSite();
    const result = await relocatePluginData(root);

    expect(filesOf(root)).toEqual(MOVED_SITE);
    expect(result).toMatchObject({ failure: null, discarded: [], skipped: [] });
    expect(result.moved).toBe(Object.entries(OLD_SITE).filter(([from, [, to]]) => from !== to).length);
    // The plugins are asked where they are from now on.
    expect(getPluginDataFolder(path.join(root, 'plugins/adminUsers'))).toBe(path.join(root, 'data/adminUsers'));
  });

  test('folders left empty disappear; those tracked by git stay', async () => {
    const root = oldSite();
    fs.mkdirSync(path.join(root, 'plugins/rateLimiter/logs/vuota/anche questa'), { recursive: true });
    await relocatePluginData(root);
    expect(fs.existsSync(path.join(root, 'plugins/rateLimiter/logs'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'data/dbApi/vecchio'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'plugins/sentinel/decoys/data/.gitkeep'))).toBe(true);
  });

  test('it leaves the configurations as they were, and a register, readable only by the owner', async () => {
    const root = oldSite();
    const { archive } = await relocatePluginData(root);
    expect(archiveOf(root)).toEqual([archive]);
    expect(text(root, `${archive}/before/plugins/adminUsers/userAccount.json5`)).toBe(USERS);

    const { files } = loadJson5(path.join(root, archive, 'moves.json5'));
    expect(files).toContainEqual({ from: 'plugins/adminUsers/userAccount.json5', to: 'data/adminUsers/userAccount.json5', decision: 'move' });
    // Data can be large: they are not copied.
    expect(fs.existsSync(path.join(root, archive, 'before/plugins/rateLimiter/logs'))).toBe(false);
    for (const dir of ['data/adminUsers', 'data/_relocation', archive]) expect(fs.statSync(path.join(root, dir)).mode & 0o777).toBe(0o700);
  });

  test('the second boot does nothing and says nothing', async () => {
    const root = oldSite();
    await relocatePluginData(root);
    const before = filesOf(root, { archive: true });
    said = [];
    expect(await relocatePluginData(root)).toMatchObject({ moved: 0, archive: null, failure: null });
    expect(filesOf(root, { archive: true })).toEqual(before);
    expect(said).toEqual([]);
  });

  test('without the flag nothing happens, and /data is not created', async () => {
    const root = newRoot({
      'plugins/uno/pluginDescription.json5': description('uno', false),
      'plugins/uno/pluginConfig.default.json5': '{}',
      'plugins/uno/pluginConfig.json5': '{ "a": 1 }',
    });
    await relocatePluginData(root);
    expect(fs.existsSync(path.join(root, 'data'))).toBe(false);
    expect(text(root, 'plugins/uno/pluginConfig.json5')).toBe('{ "a": 1 }');
  });

  test('a configuration that is a relative link keeps pointing to its file', async () => {
    const root = oldSite({ 'altrove/utenti.json5': USERS });
    fs.rmSync(path.join(root, 'plugins/adminUsers/userAccount.json5'));
    fs.symlinkSync('../../altrove/utenti.json5', path.join(root, 'plugins/adminUsers/userAccount.json5'));
    await relocatePluginData(root);
    expect(text(root, 'data/adminUsers/userAccount.json5')).toBe(USERS);
  });
});

// ── What can go wrong ────────────────────────────────────────────────────────

/**
 * Runs the relocation in its own process, that dies right after its `dieAfter`-th
 * operation on the disk. `otherDisk` makes every rename between `plugins/` and `data/`
 * fail with EXDEV, as it does when `/data` is a mounted volume. A copy counts as two
 * operations: the process can die with half of the file written.
 */
function relocateInAnotherProcess(root, { dieAfter = 0, otherDisk = false } = {}) {
  const script = `
    const fs = require('fs');
    let left = ${dieAfter};
    const count = () => { left -= 1; if (left === 0) process.kill(process.pid, 'SIGKILL'); };
    const side = (file) => String(file).startsWith(${JSON.stringify(path.join(root, 'data'))});
    for (const owner of [fs, fs.promises]) for (const name of Object.keys(owner)) {
      if (!/^(rename|unlink|copyFile|mkdir|writeFile|symlink|rmdir|rm|utimes)(Sync)?$/.test(name)) continue;
      const original = owner[name];
      owner[name] = (...args) => {
        if (${otherDisk} && /^rename/.test(name) && side(args[0]) !== side(args[1])) throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
        if (name === 'copyFileSync') {
          const whole = fs.readFileSync(args[0]);
          const fd = fs.openSync(args[1], 'w');
          fs.writeSync(fd, whole, 0, whole.length >> 1);
          fs.closeSync(fd);
          count();
        }
        const result = original.apply(owner, args);
        if (result && typeof result.then === 'function') return result.then((value) => { count(); return value; });
        count();
        return result;
      };
    }
    console.log = console.warn = console.error = () => {};
    require(${JSON.stringify(MODULE)})(${JSON.stringify(root)}).then((r) => process.exit(r.failure ? 3 : 0));
  `;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'ignore', 'inherit'] });
    child.on('close', (code, signal) => resolve({ code, signal }));
  });
}

/** Kills the process after operation 1, 2, 3… until it gets to the end; a few at a time. */
async function killAfterEveryOperation(options, check) {
  let operations = null;
  for (let first = 1; operations === null; first += 8) {
    const outcomes = await Promise.all(Array.from({ length: 8 }, async (_, i) => {
      const root = oldSite();
      const { signal } = await relocateInAnotherProcess(root, { ...options, dieAfter: first + i });
      if (signal === 'SIGKILL') await check(root, first + i);
      return signal;
    }));
    const finished = outcomes.findIndex((signal) => signal !== 'SIGKILL');
    if (finished >= 0) operations = first + finished - 1;
  }
  return operations;
}

describe('interrupted half way', () => {
  test.each([['on the same disk', false], ['with /data on another disk', true]])('%s: whatever the point, the next boot completes it', async (_name, otherDisk) => {
    const operations = await killAfterEveryOperation({ otherDisk }, async (root, step) => {
      const files = filesOf(root);
      // At every moment each file exists, whole, in at least one of the two places.
      const lost = Object.entries(OLD_SITE).filter(([from, [content, to]]) => files[from] !== content && files[to] !== content);
      if (lost.length > 0) throw new Error(`killed after operation ${step}: ${lost.map(([f]) => f).join(', ')} is nowhere`);

      expect((await relocateInAnotherProcess(root, { otherDisk })).code).toBe(0);
      const now = filesOf(root);
      const wrong = Object.keys({ ...now, ...MOVED_SITE }).filter((f) => now[f] !== MOVED_SITE[f]);
      if (wrong.length > 0) throw new Error(`killed after operation ${step}, then completed: different from a normal run in ${wrong.join(', ')}`);
    });
    expect(operations).toBeGreaterThan(otherDisk ? 140 : 80); // or the process was not killed at every one
  }, 60000);

  test('the descriptor is the last file of its plugin to move', async () => {
    const root = oldSite();
    const moves = [];
    const rename = fs.renameSync;
    jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => { moves.push(path.relative(root, from)); rename(from, to); });
    await relocatePluginData(root);
    for (const plugin of ['adminUsers', 'rateLimiter', 'sentinel']) {
      const own = moves.filter((f) => f.startsWith(`plugins/${plugin}/`));
      expect(own.length).toBeGreaterThan(1);
      expect(own.at(-1)).toBe(`plugins/${plugin}/pluginConfig.json5`);
    }
  });
});

describe('when a move is impossible nothing moves', () => {
  test('whatever operation fails, everything is where it was', async () => {
    const operations = ['renameSync', 'mkdirSync', 'copyFileSync', 'writeFileSync'];
    let tried = 0;
    for (const name of operations) {
      for (let nth = 1; ; nth += 1) {
        const root = oldSite();
        const before = filesOf(root);
        const original = fs[name];
        let calls = 0;
        const spy = jest.spyOn(fs, name).mockImplementation((...args) => {
          calls += 1;
          if (calls === nth) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
          return original(...args);
        });
        const result = await relocatePluginData(root);
        spy.mockRestore();
        if (calls < nth) break; // that operation is not made so many times
        tried += 1;

        if (result.failure) {
          expect({ name, nth, files: filesOf(root, { archive: true }) }).toEqual({ name, nth, files: before });
          expect(result.failure.message).toContain('ENOSPC');
          expect(getPluginDataFolder(path.join(root, 'plugins/adminUsers'))).toBe(path.join(root, 'plugins/adminUsers'));
        } else {
          // Only the register could not be written: the files are all in the new place.
          expect({ name, nth, files: filesOf(root) }).toEqual({ name, nth, files: MOVED_SITE });
        }
      }
    }
    expect(tried).toBeGreaterThan(30);
  });

  (asRoot ? test.skip : test)('a folder without permissions: it says which one, at every boot, and moves everything once fixed', async () => {
    const root = oldSite();
    const before = filesOf(root);
    const locked = path.join(root, 'plugins/rateLimiter/state');
    for (let boot = 0; boot < 2; boot += 1) {
      fs.chmodSync(locked, 0o500);
      said = [];
      const { failure } = await relocatePluginData(root);
      fs.chmodSync(locked, 0o700);
      expect(failure.message).toContain(locked);
      expect(filesOf(root, { archive: true })).toEqual(before);
      expect(said.join('\n')).toMatch(/\[RELOCATE\].*NON SONO STATI SPOSTATI[\s\S]*plugins\/rateLimiter\/state/);
    }
    await relocatePluginData(root);
    expect(filesOf(root)).toEqual(MOVED_SITE);
  });

  test('a copy across disks that comes out different is not trusted: the original stays', async () => {
    const root = oldSite();
    const before = filesOf(root);
    const rename = fs.renameSync;
    const inData = (file) => file.startsWith(path.join(root, 'data'));
    jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (inData(from) !== inData(to)) throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
      rename(from, to);
    });
    const copy = fs.copyFileSync;
    jest.spyOn(fs, 'copyFileSync').mockImplementation((from, to) => {
      copy(from, to);
      if (to.endsWith('attempts.jsonl.relocating')) fs.truncateSync(to, 3); // a failing disk
    });
    const { failure } = await relocatePluginData(root);
    expect(failure.message).toContain('attempts.jsonl');
    expect(filesOf(root, { archive: true })).toEqual(before);
  });

  test('what cannot be put back is named, and the copies stay as a safety net', async () => {
    const root = oldSite();
    const rename = fs.renameSync;
    let calls = 0;
    jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      calls += 1;
      if (calls >= 4) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
      rename(from, to);
    });
    const { failure } = await relocatePluginData(root);
    expect(failure.notUndone.length).toBe(3);
    for (const file of failure.notUndone) expect(said.join('\n')).toContain(file);
    expect(text(root, `${archiveOf(root)[0]}/before/plugins/adminUsers/userAccount.json5`)).toBe(USERS);
  });
});

// ── The same file in both places ─────────────────────────────────────────────

describe('the same file in both places (D5)', () => {
  const plugin = (own, now) => newRoot({
    'plugins/adminUsers/pluginDescription.json5': description('adminUsers', true),
    'plugins/adminUsers/pluginConfig.default.json5': '{ "schemaVersion": 2, "active": 1, "custom": { "colore": "blu", "nuova": true } }',
    'plugins/adminUsers/pluginConfig.json5': own,
    'data/adminUsers/pluginConfig.json5': now,
  });
  const MINE = '{ "schemaVersion": 2, "active": 1, "custom": { "colore": "rosso", "nuova": true } }';
  const OTHER = '{ "schemaVersion": 2, "active": 1, "custom": { "colore": "verde", "nuova": true } }';
  // What an old version creates from ITS default: fewer keys, and the stamps of the boot.
  const UNTOUCHED = '{ "schemaVersion": 1, "isInstalled": 1, "version": "1.0.0", "active": 1, "custom": { "colore": "blu" } }';
  const NOW = 'data/adminUsers/pluginConfig.json5';
  const OLD = 'plugins/adminUsers/pluginConfig.json5';

  test.each([
    ['equal, but for what the boot writes', MINE.replace('"schemaVersion": 2', '"schemaVersion": 1, "isInstalled": 0, "version": "0.9.0"'), MINE, 'new'],
    ['the old one never touched', UNTOUCHED, MINE, 'new'],
    ['the new one never touched', MINE, UNTOUCHED, 'old'],
    ['neither touched', UNTOUCHED, UNTOUCHED.replace('1.0.0', '1.1.0'), 'new'],
  ])('%s → the other is set aside, not deleted', async (_name, own, now, winner) => {
    const root = plugin(own, now);
    const { discarded, blocked } = await relocatePluginData(root);
    expect(blocked.size).toBe(0);
    expect(text(root, NOW)).toBe(winner === 'new' ? now : own);
    expect(fs.existsSync(path.join(root, OLD))).toBe(false);
    expect(discarded.map((f) => text(root, f))).toEqual([winner === 'new' ? own : now]);
    expect(said.join('\n')).toContain(discarded[0]);
  });

  test('identical → a copy interrupted before its last step: nothing to set aside', async () => {
    const root = plugin(MINE, MINE);
    expect(await relocatePluginData(root)).toMatchObject({ moved: 1, discarded: [] });
    expect(filesOf(root)[OLD]).toBeUndefined();
  });

  test.each([['data', OTHER], ['plugin', MINE]])('both changed → the plugin stops and nothing is touched; keeping "%s" settles it', async (side, kept) => {
    const root = plugin(MINE, OTHER);
    write(root, { 'plugins/adminUsers/scripts/initState.json5': '{}' });
    const before = filesOf(root, { archive: true });

    const { blocked, moved } = await relocatePluginData(root);
    expect([...blocked]).toEqual([['adminUsers', [{ plugin: OLD, data: NOW }]]]);
    expect(moved).toBe(0);
    expect(filesOf(root, { archive: true })).toEqual(before);
    expect(said.join('\n')).toMatch(/npm run cli -- relocate adminUsers --keep data/);

    const setAside = await relocatePluginData.keepCopies(root, 'adminUsers', side);
    expect(setAside.map((f) => text(root, f))).toEqual([side === 'data' ? MINE : OTHER]);
    expect((await relocatePluginData(root)).blocked.size).toBe(0);
    expect(text(root, NOW)).toBe(kept);
    expect(filesOf(root)[OLD]).toBeUndefined();
    expect(text(root, 'data/adminUsers/initState.json5')).toBe('{}');
  });

  test('a copy that cannot be read counts as changed: nobody chooses', async () => {
    const root = plugin('{ rotto', MINE);
    expect((await relocatePluginData(root)).blocked.has('adminUsers')).toBe(true);
  });

  test('one plugin that stops does not stop the others', async () => {
    const root = oldSite({ 'data/adminUsers/userAccount.json5': '{ "users": { "altro": {} } }' });
    const { blocked, failure } = await relocatePluginData(root);
    expect([...blocked.keys()]).toEqual(['adminUsers']);
    expect(failure).toBeNull();
    expect(text(root, 'plugins/adminUsers/userAccount.json5')).toBe(USERS);
    expect(text(root, 'data/rateLimiter/logs/attempts.jsonl')).toBe('{"a":1}\n');
  });

  test('data have no default to compare with: the new ones stay, the old ones are set aside', async () => {
    const root = oldSite({ 'data/rateLimiter/logs/attempts.jsonl': '{"nuovo":1}\n' });
    const { discarded } = await relocatePluginData(root);
    expect(text(root, 'data/rateLimiter/logs/attempts.jsonl')).toBe('{"nuovo":1}\n');
    expect(discarded.map((f) => text(root, f))).toEqual(['{"a":1}\n']);
  });
});

// ── The settings that pointed somewhere ──────────────────────────────────────

describe('dataPath and SQLitePath (D6, T7)', () => {
  const analytics = (custom, more = {}) => newRoot({
    'plugins/analytics/pluginDescription.json5': description('analytics', true),
    'plugins/analytics/pluginConfig.default.json5': '{ "custom": {} }',
    'plugins/analytics/pluginConfig.json5': `// nota mia\n{\n  "custom": {\n${custom}    // resta\n    "retentionDays": 9,\n  },\n}\n`,
    ...more,
  });

  test('from a folder chosen by the user only the files of the plugin move; the setting goes, its value is written down', async () => {
    const root = analytics('    "dataPath": "../../registri",\n', {
      'registri/analytics-2026-12.jsonl': '{"v":1}\n',
      'registri/analytics.jsonl': '{"v":2}\n',
      'registri/fatture.txt': 'mie',
    });
    const { archive, settings } = await relocatePluginData(root);
    expect(text(root, 'data/analytics/analytics-2026-12.jsonl')).toBe('{"v":1}\n');
    expect(text(root, 'data/analytics/analytics.jsonl')).toBe('{"v":2}\n');
    expect(fs.readdirSync(path.join(root, 'registri'))).toEqual(['fatture.txt']);

    expect(text(root, 'data/analytics/pluginConfig.json5')).toBe('// nota mia\n{\n  "custom": {\n    // resta\n    "retentionDays": 9,\n  },\n}\n');
    expect(settings).toMatchObject([{ plugin: 'analytics', key: 'dataPath', value: '../../registri' }]);
    expect(loadJson5(path.join(root, archive, 'moves.json5')).settings).toEqual([{ plugin: 'analytics', file: 'data/analytics/pluginConfig.json5', key: 'custom.dataPath', value: '../../registri' }]);
    expect(said.join('\n')).toContain('../../registri');
  });

  test('interrupted before the setting was removed → the next boot removes it', async () => {
    const root = analytics('    "dataPath": "./data",\n');
    fs.mkdirSync(path.join(root, 'data/analytics'), { recursive: true });
    fs.renameSync(path.join(root, 'plugins/analytics/pluginConfig.json5'), path.join(root, 'data/analytics/pluginConfig.json5'));
    await relocatePluginData(root);
    expect(loadJson5(path.join(root, 'data/analytics/pluginConfig.json5')).custom).toEqual({ retentionDays: 9 });
  });

  (asRoot ? test.skip : test)('a chosen folder that cannot be read is not an empty one: that plugin stays, the others move', async () => {
    const root = analytics('    "dataPath": "../../registri",\n', { 'registri/analytics.jsonl': '{"v":2}\n', ...CODE, 'plugins/adminUsers/userAccount.json5': USERS });
    fs.chmodSync(path.join(root, 'registri'), 0o000);
    const { skipped } = await relocatePluginData(root);
    fs.chmodSync(path.join(root, 'registri'), 0o700);
    expect(skipped).toEqual([{ plugin: 'analytics', reason: expect.stringContaining('registri') }]);
    expect(said.join('\n')).toContain('"analytics" resta in plugins/');
    expect(loadJson5(path.join(root, 'plugins/analytics/pluginConfig.json5')).custom.dataPath).toBe('../../registri');
    expect(text(root, 'data/adminUsers/userAccount.json5')).toBe(USERS);
  });

  test('databases in a folder chosen by the user', async () => {
    const root = newRoot({
      'plugins/dbApi/pluginDescription.json5': description('dbApi', true),
      'plugins/dbApi/pluginConfig.default.json5': '{ "custom": {} }',
      'plugins/dbApi/pluginConfig.json5': '{ "custom": { "SQLitePath": "./archivi" } }',
      'archivi/media/media.db': 'SQLite',
      'archivi/media/media.db-shm': 'shm',
      'archivi/foto/gita.jpg': 'non mio',
    });
    await relocatePluginData(root);
    expect(filesOf(root)).toMatchObject({ 'data/media/dbApi/media.db': 'SQLite', 'data/media/dbApi/media.db-shm': 'shm', 'archivi/foto/gita.jpg': 'non mio' });
  });
});

test('a plugin whose description cannot be read is left alone: pluginSys reports it', async () => {
  const root = oldSite({ 'plugins/adminUsers/pluginDescription.json5': '{ rotto' });
  const { failure, blocked } = await relocatePluginData(root);
  expect(failure).toBeNull();
  expect(blocked.size).toBe(0);
  expect(text(root, 'plugins/adminUsers/userAccount.json5')).toBe(USERS);
  expect(text(root, 'data/rateLimiter/pluginConfig.json5')).toBe('{ "active": 1 }');
});
