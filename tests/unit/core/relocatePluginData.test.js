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
  // It waits for the disk: while others are writing, one second of tests becomes ten.
  jest.spyOn(fs, 'fsyncSync').mockImplementation(() => {});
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
    const root = oldSite({ 'plugins/utenti.json5': USERS }); // `../utenti.json5` means another file from /data
    fs.rmSync(path.join(root, 'plugins/adminUsers/userAccount.json5'));
    fs.symlinkSync('../utenti.json5', path.join(root, 'plugins/adminUsers/userAccount.json5'));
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

      if (otherDisk) expect((await relocateInAnotherProcess(root, { otherDisk })).code).toBe(0);
      else expect((await relocatePluginData(root)).failure).toBeNull();
      const now = filesOf(root);
      const wrong = Object.keys({ ...now, ...MOVED_SITE }).filter((f) => now[f] !== MOVED_SITE[f]);
      if (wrong.length > 0) throw new Error(`killed after operation ${step}, then completed: different from a normal run in ${wrong.join(', ')}`);
    });
    expect(operations).toBeGreaterThan(otherDisk ? 140 : 80); // or the process was not killed at every one
  }, 180000); // hundreds of processes: on a busy machine a minute was not enough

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
    expect([...blocked]).toEqual([['adminUsers', { copies: [{ plugin: OLD, data: NOW }], split: [] }]]);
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

// ── Found by an independent reading: each of these lost data, or locked the users out ──

const LIVES_IN_THE_OLD_PLACE = (root, plugin) => getPluginDataFolder(path.join(root, 'plugins', plugin)) === path.join(root, 'plugins', plugin);

/** Makes `fs[name]` fail for the paths that match, as a disk or the system would. */
function failing(name, matches, code) {
  const original = fs[name];
  return jest.spyOn(fs, name).mockImplementation((...args) => {
    if (matches(...args.map(String))) throw Object.assign(new Error(`${code}: ${args[0]}`), { code });
    return original(...args);
  });
}

/** `/data` on another disk: a rename from one side to the other is refused by the system. */
const onTwoDisks = (root) => {
  const inData = (file) => file.startsWith(path.join(root, 'data'));
  return failing('renameSync', (from, to) => inData(from) !== inData(to), 'EXDEV');
};

describe('the old place and the new one are the same folder', () => {
  // `cp` semantics would delete the only copy: equal content, so « already copied ».
  test('the old data folder is a link to the new one', async () => {
    const root = oldSite();
    fs.mkdirSync(path.join(root, 'data/sentinel'), { recursive: true });
    for (const f of ['sentinel-2026-12-23.jsonl', 'ruleHits.w1.json5']) fs.renameSync(path.join(root, 'plugins/sentinel/data', f), path.join(root, 'data/sentinel', f));
    fs.rmSync(path.join(root, 'plugins/sentinel/data'), { recursive: true });
    fs.symlinkSync('../../data/sentinel', path.join(root, 'plugins/sentinel/data'));
    const { left } = await relocatePluginData(root);
    expect(left).toEqual([]); // they are in the right place, seen from the wrong door
    expect(text(root, 'data/sentinel/sentinel-2026-12-23.jsonl')).toBe('{"e":1}\n');
    expect(text(root, 'data/sentinel/ruleHits.w1.json5')).toBe('{ "hits": 3 }');
  });

  test('the new folder is a link to the plugin', async () => {
    const root = oldSite();
    fs.symlinkSync('../plugins/adminUsers', path.join(root, 'data/adminUsers'));
    await relocatePluginData(root);
    expect(text(root, 'data/adminUsers/userAccount.json5')).toBe(USERS);
  });
});

describe('the files of a database are one thing', () => {
  const DB = {
    'plugins/dbApi/pluginDescription.json5': description('dbApi', true),
    'plugins/dbApi/pluginConfig.default.json5': '{ "active": 0, "custom": {} }',
    'plugins/dbApi/pluginConfig.json5': '{ "active": 1, "custom": {} }',
    'data/dbApi/media/media.db': 'vecchio',
    'data/dbApi/media/media.db-wal': 'righe del vecchio',
  };

  test('a different database is already in use: the old -wal is not put beside it', async () => {
    const root = newRoot({ ...DB, 'data/dbApi/pluginConfig.json5': '{ "active": 1, "custom": {} }', 'data/media/dbApi/media.db': 'nuovo' });
    const { discarded } = await relocatePluginData(root);
    expect(fs.readdirSync(path.join(root, 'data/media/dbApi'))).toEqual(['media.db']);
    expect(text(root, 'data/media/dbApi/media.db')).toBe('nuovo');
    expect(Object.fromEntries(discarded.filter((f) => f.includes('media.db')).map((f) => [path.basename(f), text(root, f)]))).toEqual({ 'media.db': 'vecchio', 'media.db-wal': 'righe del vecchio' });
  });

  test('the same database, with dbApi already moved: its old -wal is stale and is set aside', async () => {
    const root = newRoot({ ...DB, 'data/dbApi/pluginConfig.json5': '{ "active": 1, "custom": {} }', 'data/media/dbApi/media.db': 'vecchio' });
    await relocatePluginData(root);
    expect(fs.readdirSync(path.join(root, 'data/media/dbApi'))).toEqual(['media.db']);
  });

  test('a -wal without its database does not survive beside another one', async () => {
    const root = newRoot({ ...DB, 'data/media/dbApi/media.db-wal': 'orfano' });
    await relocatePluginData(root);
    expect(text(root, 'data/media/dbApi/media.db')).toBe('vecchio');
    expect(text(root, 'data/media/dbApi/media.db-wal')).toBe('righe del vecchio');
  });
});

describe('across two disks', () => {
  test('whatever original cannot be removed, no copy is left in /data', async () => {
    let tried = 0;
    for (let nth = 1; ; nth += 1) {
      const root = oldSite();
      const before = filesOf(root);
      const disks = onTwoDisks(root);
      let calls = 0;
      const unlink = failing('unlinkSync', (file) => file.startsWith(path.join(root, 'plugins')) && (calls += 1) === nth, 'EBUSY');
      const { failure } = await relocatePluginData(root);
      disks.mockRestore();
      unlink.mockRestore();
      if (calls < nth) break;
      tried += 1;
      expect({ nth, failure: failure && failure.message.includes('EBUSY'), files: filesOf(root, { archive: true }) }).toEqual({ nth, failure: true, files: before });
      expect(LIVES_IN_THE_OLD_PLACE(root, 'adminUsers')).toBe(true);
    }
    expect(tried).toBeGreaterThan(12);
  }, 60000);

  test('a copy interrupted half way does not take the room of the next attempt', async () => {
    const partial = 'data/rateLimiter/logs/archive/attempts-1.jsonl.relocating';
    const root = oldSite({ [partial]: 'x'.repeat(1000) });
    onTwoDisks(root);
    const stat = fs.statSync;
    jest.spyOn(fs, 'statSync').mockImplementation((file, ...rest) => { // two devices, as the check sees them
      const real = stat(file, ...rest);
      return real && String(file).startsWith(path.join(root, 'data')) ? Object.assign(Object.create(real), { dev: 1, isFile: () => real.isFile() }) : real;
    });
    jest.spyOn(fs, 'statfsSync').mockImplementation(() => ({ bsize: 1, bavail: fs.existsSync(path.join(root, partial)) ? 0 : 1e9 }));
    expect((await relocatePluginData(root)).failure).toBeNull();
  });
});

describe('interrupted, and then the next boot cannot complete it', () => {
  (asRoot ? test.skip : test)('no plugin starts with half of its files: they go back, or it stops', async () => {
    await killAfterEveryOperation({}, async (root, step) => {
      const locked = [path.join(root, 'plugins/rateLimiter/logs'), path.join(root, 'plugins/sentinel/decoys/data')].filter((d) => fs.existsSync(d));
      const survivor = locked.find((d) => fs.readdirSync(d).length > 0 && LIVES_IN_THE_OLD_PLACE(root, path.relative(path.join(root, 'plugins'), d).split(path.sep)[0]));
      if (!survivor) return; // everything that could be locked has already moved
      fs.chmodSync(survivor, 0o500);
      const { blocked, failure } = await relocatePluginData(root);
      fs.chmodSync(survivor, 0o700);

      if (failure) {
        const files = filesOf(root);
        for (const plugin of ['adminUsers', 'rateLimiter', 'sentinel', 'dbApi']) {
          if (blocked.has(plugin)) continue;
          const old = LIVES_IN_THE_OLD_PLACE(root, plugin);
          const holes = Object.entries(OLD_SITE).filter(([from, [, to]]) => from.startsWith(`plugins/${plugin}/`) && files[old ? from : to] === undefined).map(([f]) => f);
          if (holes.length > 0) throw new Error(`killed after operation ${step}: ${plugin} starts without ${holes.join(', ')}`);
        }
      }
      expect((await relocatePluginData(root)).failure).toBeNull();
      const now = filesOf(root);
      const wrong = Object.keys({ ...now, ...MOVED_SITE }).filter((f) => now[f] !== MOVED_SITE[f]);
      if (wrong.length > 0) throw new Error(`killed after operation ${step}, failed, then completed: different in ${wrong.join(', ')}`);
    });
  }, 60000);

  (asRoot ? test.skip : test)('files that cannot go back stop their plugin, and are named', async () => {
    const root = oldSite();
    fs.mkdirSync(path.join(root, 'data/adminUsers'));
    fs.renameSync(path.join(root, 'plugins/adminUsers/userAccount.json5'), path.join(root, 'data/adminUsers/userAccount.json5'));
    for (const d of ['plugins/rateLimiter/logs', 'plugins/adminUsers']) fs.chmodSync(path.join(root, d), 0o500);
    const { blocked } = await relocatePluginData(root);
    for (const d of ['plugins/rateLimiter/logs', 'plugins/adminUsers']) fs.chmodSync(path.join(root, d), 0o700);
    expect([...blocked.keys()]).toEqual(['adminUsers']);
    expect(said.join('\n')).toContain('data/adminUsers/userAccount.json5');
    expect(said.join('\n')).not.toContain('Nulla è cambiato');
  });
});

describe('after everything has moved', () => {
  test('a problem while tidying up is not a failure: the copies set aside stay', async () => {
    const root = oldSite({ 'data/rateLimiter/logs/attempts.jsonl': '{"nuovo":1}\n' });
    failing('lstatSync', (file) => file === path.join(root, 'plugins/rateLimiter/logs/archive'), 'EIO');
    const { failure, discarded } = await relocatePluginData(root);
    expect(failure).toBeNull();
    expect(discarded.map((f) => text(root, f))).toEqual(['{"a":1}\n']);
  });

  test('what is left in the old folders is named, not denied', async () => {
    const root = oldSite();
    await relocatePluginData(root);
    expect(said.join('\n')).toContain('plugins/sentinel/data/appunti.txt');
    expect(said.join('\n')).not.toContain('resta solo il codice');
  });

  test('a file whose name is not valid text is named too', async () => {
    const root = oldSite();
    fs.writeFileSync(Buffer.concat([Buffer.from(path.join(root, 'plugins/rateLimiter/logs/perch')), Buffer.from([0xe9]), Buffer.from('.txt')]), 'x');
    const { failure } = await relocatePluginData(root);
    expect(failure).toBeNull();
    expect(text(root, 'data/rateLimiter/logs/attempts.jsonl')).toBe('{"a":1}\n');
    expect(said.join('\n')).toContain('plugins/rateLimiter/logs/perch');
  });
});

describe('what the user had decided', () => {
  const site = (own, now, shipped) => newRoot({
    'plugins/adminUsers/pluginDescription.json5': description('adminUsers', true),
    'plugins/adminUsers/pluginConfig.default.json5': '{ "active": 1 }',
    'plugins/adminUsers/pluginConfig.json5': '{ "active": 1 }',
    'plugins/adminUsers/regole.default.json5': shipped,
    'plugins/adminUsers/regole.json5': own,
    'data/adminUsers/regole.json5': now,
  });

  test('a rule taken away is a choice: nobody puts it back without asking', async () => {
    const shipped = '{ "schemaVersion": 4, "regole": { "a": 1, "b": 2 } }';
    const root = site('{ "schemaVersion": 4, "regole": { "a": 1 } }', '{ "schemaVersion": 4, "regole": { "a": 1, "b": 2, "c": 3 } }', shipped);
    expect((await relocatePluginData(root)).blocked.has('adminUsers')).toBe(true);
  });

  test('data written in a chosen folder after going back to an old version are found', async () => {
    const root = newRoot({
      'plugins/analytics/pluginDescription.json5': description('analytics', true),
      'plugins/analytics/pluginConfig.default.json5': '{ "custom": {} }',
      'plugins/analytics/pluginConfig.json5': '{ "custom": { "dataPath": "./registri" } }',
      'plugins/analytics/registri/analytics-2027-01.jsonl': '{"dopo":1}\n',
      'data/analytics/pluginConfig.json5': '{ "custom": {} }',
    });
    await relocatePluginData(root);
    expect(text(root, 'data/analytics/analytics-2027-01.jsonl')).toBe('{"dopo":1}\n');
  });
});

test('two old folders with a file of the same name: the one of the settings in use wins, the other is set aside', async () => {
  const root = newRoot({
    'plugins/analytics/pluginDescription.json5': description('analytics', true),
    'plugins/analytics/pluginConfig.default.json5': '{ "custom": {} }',
    'plugins/analytics/pluginConfig.json5': '{ "custom": { "dataPath": "./registri" } }',
    'plugins/analytics/registri/analytics-2026-12.jsonl': '{"in uso":1}\n',
    'plugins/analytics/data/analytics-2026-12.jsonl': '{"di prima":1}\n',
  });
  const { discarded } = await relocatePluginData(root);
  expect(text(root, 'data/analytics/analytics-2026-12.jsonl')).toBe('{"in uso":1}\n');
  expect(discarded.map((f) => text(root, f))).toEqual(['{"di prima":1}\n']);
});

describe('a folder outside the project', () => {
  test('is copied, not emptied: this may be a copy of the real site', async () => {
    const elsewhere = newRoot({ 'analytics-2026-12.jsonl': '{"produzione":1}\n' });
    const root = newRoot({
      'plugins/analytics/pluginDescription.json5': description('analytics', true),
      'plugins/analytics/pluginConfig.default.json5': '{ "custom": {} }',
      'plugins/analytics/pluginConfig.json5': JSON.stringify({ custom: { dataPath: elsewhere } }),
    });
    for (let boot = 0; boot < 2; boot += 1) {
      await relocatePluginData(root);
      expect(text(elsewhere, 'analytics-2026-12.jsonl')).toBe('{"produzione":1}\n');
      expect(text(root, 'data/analytics/analytics-2026-12.jsonl')).toBe('{"produzione":1}\n');
      fs.appendFileSync(path.join(elsewhere, 'analytics-2026-12.jsonl'), '');
    }
    expect(said.join('\n')).toContain(elsewhere);
  });
});

test('started with sudo, the new folders belong to who owns /data, not to root', async () => {
  const root = oldSite();
  const { uid, gid } = fs.statSync(path.join(root, 'data'));
  jest.spyOn(process, 'getuid').mockReturnValue(0);
  const owned = new Map();
  jest.spyOn(fs, 'chownSync').mockImplementation((file, u, g) => { owned.set(path.relative(root, String(file)), [u, g]); });
  await relocatePluginData(root);
  for (const folder of ['data/adminUsers', 'data/rateLimiter', 'data/rateLimiter/logs/archive', 'data/_relocation']) expect({ folder, owner: owned.get(folder) }).toEqual({ folder, owner: [uid, gid] });
});

test('a link to a file that moves too follows it', async () => {
  const root = oldSite();
  fs.symlinkSync(path.join(root, 'plugins/rateLimiter/logs/attempts.jsonl'), path.join(root, 'plugins/rateLimiter/logs/ultimo.jsonl'));
  const { failure } = await relocatePluginData(root);
  expect(failure).toBeNull();
  expect(text(root, 'data/rateLimiter/logs/ultimo.jsonl')).toBe('{"a":1}\n');
});

(asRoot ? test.skip : test)('a subfolder that cannot be read is not an empty one', async () => {
  const root = oldSite();
  const closed = path.join(root, 'plugins/rateLimiter/logs/archive');
  fs.chmodSync(closed, 0o000);
  const { skipped } = await relocatePluginData(root);
  fs.chmodSync(closed, 0o700);
  expect(skipped).toEqual([{ plugin: 'rateLimiter', reason: expect.stringContaining('archive') }]);
  expect(text(root, 'plugins/rateLimiter/logs/attempts.jsonl')).toBe('{"a":1}\n');
});

test('the register is written before the first move, so an interrupted run has one too', async () => {
  const root = oldSite();
  failing('renameSync', (from) => from.startsWith(path.join(root, 'plugins')), 'EIO');
  const saved = [];
  const mkdir = fs.mkdirSync;
  jest.spyOn(fs, 'mkdirSync').mockImplementation((...args) => mkdir(...args));
  const access = fs.accessSync;
  jest.spyOn(fs, 'accessSync').mockImplementation((...args) => access(...args));
  // Seen from outside: when the first rename is attempted, the plan is already on the disk.
  const spy = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (String(from).startsWith(path.join(root, 'plugins')) && saved.length === 0) saved.push(...archiveOf(root).map((d) => loadJson5(path.join(root, d, 'moves.json5'))));
    return spy(from, to);
  };
  try { await relocatePluginData(root); } finally { fs.renameSync = spy; }
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ complete: false });
  expect(saved[0].files.length).toBeGreaterThan(12);
});

// ── The way back ─────────────────────────────────────────────────────────────

describe('back to a version that does not know /data', () => {
  const { goBack, makeRoomFor } = relocatePluginData;
  const WITH_SETTING = { 'plugins/sentinel/pluginConfig.json5': '// mia\n{ "active": 1, "custom": {\n    "dataPath": "./data", // dove\n    "mode": "enforce" } }\n' };

  test('there and back: every file is what it was, where it was', async () => {
    const root = oldSite(WITH_SETTING);
    const before = filesOf(root);
    const { moved } = await relocatePluginData(root);
    expect(loadJson5(path.join(root, 'data/sentinel/pluginConfig.json5')).custom).toEqual({ mode: 'enforce' });

    expect(await goBack(root)).toMatchObject({ moved, archive: expect.any(String) });
    expect(filesOf(root)).toEqual(before);
    expect(LIVES_IN_THE_OLD_PLACE(root, 'adminUsers')).toBe(true);
    expect(fs.existsSync(path.join(root, 'data/adminUsers'))).toBe(false);
    // And forward again, as if nothing had happened.
    await relocatePluginData(root);
    expect(text(root, 'data/adminUsers/userAccount.json5')).toBe(USERS);
  });

  test('what was born in the meantime goes back too; the setting returns even if the file has changed', async () => {
    const root = oldSite(WITH_SETTING);
    await relocatePluginData(root);
    write(root, { 'data/sentinel/sentinel-2027-01-02.jsonl': '{"e":2}\n', 'data/adminUsers/sconosciuto.txt': '?' });
    fs.writeFileSync(path.join(root, 'data/sentinel/pluginConfig.json5'), '{ "active": 1, "custom": { "mode": "monitor" } }');
    await goBack(root);
    expect(text(root, 'plugins/sentinel/data/sentinel-2027-01-02.jsonl')).toBe('{"e":2}\n');
    expect(loadJson5(path.join(root, 'plugins/sentinel/pluginConfig.json5')).custom).toEqual({ mode: 'monitor', dataPath: './data' });
    // The old version has no place for it: it stays, it is not lost.
    expect(text(root, 'data/adminUsers/sconosciuto.txt')).toBe('?');
  });

  test('a chosen folder gets its data back; one outside the project is not touched', async () => {
    for (const outside of [false, true]) {
      const elsewhere = outside ? newRoot({ 'analytics-2026-12.jsonl': '{"v":1}\n' }) : './registri';
      const root = newRoot({
        'plugins/analytics/pluginDescription.json5': description('analytics', true),
        'plugins/analytics/pluginConfig.default.json5': '{ "custom": {} }',
        'plugins/analytics/pluginConfig.json5': JSON.stringify({ custom: { dataPath: elsewhere } }),
        ...(!outside && { 'plugins/analytics/registri/analytics-2026-12.jsonl': '{"v":1}\n' }),
      });
      await relocatePluginData(root);
      fs.writeFileSync(path.join(root, 'data/analytics/analytics-2026-12.jsonl'), '{"v":2}\n');
      await goBack(root);
      expect(loadJson5(path.join(root, 'plugins/analytics/pluginConfig.json5')).custom.dataPath).toBe(elsewhere);
      if (outside) {
        expect(text(elsewhere, 'analytics-2026-12.jsonl')).toBe('{"v":1}\n');
        expect(text(root, 'data/analytics/analytics-2026-12.jsonl')).toBe('{"v":2}\n');
      } else expect(text(root, 'plugins/analytics/registri/analytics-2026-12.jsonl')).toBe('{"v":2}\n');
    }
  });

  (asRoot ? test.skip : test)('if it is not possible it throws, and everything stays in /data', async () => {
    const root = oldSite();
    await relocatePluginData(root);
    const before = filesOf(root);
    fs.chmodSync(path.join(root, 'plugins/adminUsers'), 0o500);
    await expect(goBack(root)).rejects.toThrow('plugins/adminUsers');
    fs.chmodSync(path.join(root, 'plugins/adminUsers'), 0o700);
    expect(filesOf(root)).toEqual(before);
  });

  test('a snapshot taken before the move, put back after it: only one copy of the accounts', async () => {
    const root = oldSite();
    const snapshot = oldSite();
    await relocatePluginData(root);
    fs.writeFileSync(path.join(root, 'data/adminUsers/userAccount.json5'), '{ "users": { "dopo": {} } }');

    const setAside = await makeRoomFor(root, snapshot);
    fs.cpSync(snapshot, root, { recursive: true });
    expect(setAside.map((f) => text(root, f))).toContain('{ "users": { "dopo": {} } }');
    const { blocked } = await relocatePluginData(root);
    expect(blocked.size).toBe(0);
    expect(text(root, 'data/adminUsers/userAccount.json5')).toBe(USERS);
  });

  test('and the other way round', async () => {
    const root = oldSite();
    const snapshot = oldSite();
    await relocatePluginData(snapshot);
    fs.writeFileSync(path.join(root, 'plugins/adminUsers/userAccount.json5'), '{ "users": { "dopo": {} } }');

    await makeRoomFor(root, snapshot);
    fs.cpSync(snapshot, root, { recursive: true });
    expect((await relocatePluginData(root)).blocked.size).toBe(0);
    expect(text(root, 'data/adminUsers/userAccount.json5')).toBe(USERS);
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

// ── Second independent reading ───────────────────────────────────────────────

describe('second independent reading', () => {
  const unlessRoot = asRoot ? test.skip : test;
  const ACCOUNTS = 'plugins/adminUsers/userAccount.json5';
  const LOG = 'data/analytics/analytics-2026-12.jsonl';
  const pluginWith = (name, custom) => ({
    [`plugins/${name}/pluginDescription.json5`]: description(name, true),
    [`plugins/${name}/pluginConfig.default.json5`]: '{ "custom": {} }',
    [`plugins/${name}/pluginConfig.json5`]: JSON.stringify({ custom }),
  });
  /** An interrupted boot: this file had already moved. */
  const interruptedAfter = (root, file) => {
    fs.mkdirSync(path.join(root, 'data/adminUsers'), { recursive: true });
    fs.renameSync(path.join(root, 'plugins/adminUsers', file), path.join(root, 'data/adminUsers', file));
    return root;
  };
  const locked = async (root, folder, mode, run = () => relocatePluginData(root)) => {
    fs.chmodSync(path.join(root, folder), mode);
    try { return await run(); } finally { fs.chmodSync(path.join(root, folder), 0o700); }
  };
  const failedBoot = (root) => locked(root, 'plugins/rateLimiter/logs', 0o500);

  test('a -wal from a second old folder is not put beside the database in use', async () => {
    const root = newRoot({ ...pluginWith('dbApi', { SQLitePath: './archivi' }), 'archivi/media/media.db': 'in uso', 'data/dbApi/media/media.db': 'di prima', 'data/dbApi/media/media.db-wal': 'righe di prima' });
    await relocatePluginData(root);
    expect(fs.readdirSync(path.join(root, 'data/media/dbApi'))).toEqual(['media.db']);
  });

  test('back to the old version after an interrupted boot: the accounts go back too', async () => {
    const root = interruptedAfter(oldSite(), 'userAccount.json5');
    await relocatePluginData.goBack(root);
    expect(filesOf(root)[ACCOUNTS]).toBe(USERS);
  });

  unlessRoot('the accounts are in a folder that cannot be read: the plugin does not start without them', async () => {
    const { blocked } = await locked(interruptedAfter(oldSite(), 'userAccount.json5'), 'data/adminUsers', 0o000);
    expect(blocked.has('adminUsers')).toBe(true);
  });

  unlessRoot('dataPath is already /data/<plugin>: a failed boot, or the way back, do not take the data away', async () => {
    const root = oldSite({ ...pluginWith('analytics', { dataPath: '../../data/analytics' }), [LOG]: '{"v":1}\n' });
    await failedBoot(root);
    expect(filesOf(root)[LOG]).toBe('{"v":1}\n');
    await relocatePluginData(root);
    await relocatePluginData.goBack(root);
    expect(filesOf(root)[LOG]).toBe('{"v":1}\n');
  });

  unlessRoot('data/_relocation cannot be opened: a failure, not an exception', async () => {
    const root = oldSite();
    fs.mkdirSync(path.join(root, 'data/_relocation'));
    const { failure } = await locked(root, 'data/_relocation', 0o000);
    expect(failure.code).toBe('EACCES');
  });

  unlessRoot('a copy whose original had not gone yet does not become a second version', async () => {
    const root = oldSite({ 'data/adminUsers/userAccount.json5': USERS });
    await failedBoot(root);
    fs.writeFileSync(path.join(root, ACCOUNTS), '{ "users": { "maria": {} } }');
    expect((await relocatePluginData(root)).blocked.size).toBe(0);
    expect(text(root, 'data/adminUsers/userAccount.json5')).toContain('maria');
  });

  test('from outside the project a file is copied once: what goes away stays away, what changes stays', async () => {
    const elsewhere = newRoot({ 'analytics-2026-11.jsonl': 'nov', 'analytics-2026-12.jsonl': 'dic' });
    fs.mkdirSync(path.join(elsewhere, 'vuota'));
    const root = newRoot(pluginWith('analytics', {}));
    fs.symlinkSync(elsewhere, path.join(root, 'plugins/analytics/data'));
    await relocatePluginData(root);
    fs.rmSync(path.join(root, 'data/analytics/analytics-2026-11.jsonl'));
    fs.appendFileSync(path.join(root, LOG), ' e oltre');
    await relocatePluginData(root);
    expect(filesOf(root)).toMatchObject({ [LOG]: 'dic e oltre' });
    expect(filesOf(root)['data/analytics/analytics-2026-11.jsonl']).toBeUndefined();
    expect(fs.readdirSync(elsewhere)).toContain('vuota');
  });

  test('no room on the other disk: known before copying anything', async () => {
    const root = oldSite();
    onTwoDisks(root);
    const stat = fs.statSync;
    jest.spyOn(fs, 'statSync').mockImplementation((file, ...rest) => (String(file).startsWith(path.join(root, 'data')) ? Object.assign(Object.create(stat(file, ...rest)), { dev: 1 }) : stat(file, ...rest)));
    jest.spyOn(fs, 'statfsSync').mockReturnValue({ bsize: 1, bavail: 3 });
    const copies = jest.spyOn(fs, 'copyFileSync');
    expect((await relocatePluginData(root)).failure.message).toContain('ENOSPC');
    expect(copies).not.toHaveBeenCalled();
  });

  unlessRoot('interrupted, then its plugin is skipped: it does not start without its files', async () => {
    const root = interruptedAfter(oldSite(), 'userAccount.json5');
    const { skipped, blocked } = await locked(root, 'plugins/adminUsers/backups', 0o000);
    expect(skipped).toMatchObject([{ plugin: 'adminUsers' }]);
    expect(blocked.has('adminUsers') || filesOf(root)[ACCOUNTS] === USERS).toBe(true);
  });

  unlessRoot('it lives in /data, its accounts are still in plugins/, and the boot fails: it does not start without them', async () => {
    const { blocked } = await failedBoot(interruptedAfter(oldSite(), 'pluginConfig.json5'));
    expect(blocked.get('adminUsers').split).toEqual([ACCOUNTS]);
  });

  unlessRoot('a failed boot never writes outside the project', async () => {
    const elsewhere = newRoot({ 'analytics-2026-12.jsonl': 'dic' });
    await failedBoot(oldSite({ ...pluginWith('analytics', { dataPath: elsewhere }), 'data/analytics/analytics-2026-11.jsonl': 'nov' }));
    expect(fs.readdirSync(elsewhere)).toEqual(['analytics-2026-12.jsonl']);
  });

  test('with sudo, across two disks, a file keeps its owner', async () => {
    const root = oldSite();
    onTwoDisks(root);
    jest.spyOn(process, 'getuid').mockReturnValue(0);
    const chown = jest.spyOn(fs, 'chownSync').mockImplementation(() => {});
    await relocatePluginData(root);
    expect(chown.mock.calls.map(([file]) => path.relative(root, file))).toContain('data/adminUsers/userAccount.json5.relocating');
  });

  test('half of a copy is not a file to move', async () => {
    const root = oldSite({ 'plugins/rateLimiter/logs/attempts.jsonl.relocating': '{"a' });
    await relocatePluginData(root);
    expect(Object.keys(filesOf(root)).filter((f) => /^data.*relocating$/.test(f))).toEqual([]);
  });

  unlessRoot('with sudo, and data/ of another user: nothing goes where its owner could not open it', async () => {
    const root = oldSite();
    const data = path.join(root, 'data');
    const stat = fs.statSync;
    jest.spyOn(process, 'getuid').mockReturnValue(0);
    jest.spyOn(fs, 'chownSync').mockImplementation(() => {});
    jest.spyOn(fs, 'statSync').mockImplementation((file, ...rest) => (String(file) === data ? Object.assign(Object.create(stat(file, ...rest)), { uid: 0 }) : stat(file, ...rest)));
    const before = filesOf(root);
    const { failure } = await relocatePluginData(root);
    expect(failure.message).toContain(`chown -R ${stat(root).uid} ${data}`);
    expect(filesOf(root)).toEqual(before);
  });

  test('half a copy, on either side, does not stay around: it may hold the accounts', async () => {
    const root = oldSite({ 'plugins/adminUsers/userAccount.json5.relocating': USERS, 'data/adminUsers/userRole.json5.relocating': '{' });
    await relocatePluginData(root);
    expect(Object.keys(filesOf(root)).filter((f) => f.endsWith('.relocating'))).toEqual([]);
  });

  test('two plugins whose settings lead to the same folder: the files go with the first, and the boot goes on', async () => {
    const root = newRoot({
      ...pluginWith('analytics', { dataPath: '../../comune' }), ...pluginWith('sentinel', { dataPath: '../../comune' }),
      'comune/analytics-2026-12.jsonl': 'dic', 'comune/sentinel-2026-12-23.jsonl': 's',
    });
    expect((await relocatePluginData(root)).failure).toBeNull();
    expect(filesOf(root)).toMatchObject({ [LOG]: 'dic', 'data/sentinel/sentinel-2026-12-23.jsonl': 's' });

    const shared = newRoot({ ...pluginWith('adminAnalytics', {}), 'plugins/adminAnalytics/backups/analytics-2026-12.jsonl': 'dic', ...pluginWith('analytics', { dataPath: '../adminAnalytics/backups' }) });
    expect((await relocatePluginData(shared)).failure).toBeNull();
    expect(Object.values(filesOf(shared)).filter((content) => content === 'dic')).toHaveLength(1);
  });

  test('back from two copies of a configuration: the one in use goes back, and it says where the other is', async () => {
    const root = newRoot({ ...pluginWith('seo', { titolo: 'di ieri' }), 'data/seo/pluginConfig.json5': '{ "custom": { "titolo": "in uso" } }' });
    const { discarded } = await relocatePluginData.goBack(root);
    expect(text(root, 'plugins/seo/pluginConfig.json5')).toContain('in uso');
    expect(discarded).toHaveLength(1);
    expect(text(root, discarded[0])).toContain('di ieri');
  });

  test('data/ is a link to another disk: the databases in it are moved, not copied, and go back', async () => {
    const root = newRoot({ ...pluginWith('dbApi', {}), ...pluginWith('media', {}) });
    const disk = newRoot({ 'dbApi/media/media.db': 'righe' });
    fs.symlinkSync(disk, path.join(root, 'data'));
    expect((await relocatePluginData(root)).copied).toEqual([]);
    expect(filesOf(disk)).toMatchObject({ 'media/dbApi/media.db': 'righe' });
    expect(filesOf(disk)['dbApi/media/media.db']).toBeUndefined();
    await relocatePluginData.goBack(root);
    expect(filesOf(disk)).toMatchObject({ 'dbApi/media/media.db': 'righe' });
  });

  unlessRoot('data/ is a disk of its own, with its lost+found: nobody looks into it', async () => {
    const root = newRoot({ ...pluginWith('dbApi', {}), 'data/dbApi/media/media.db': 'righe' });
    fs.mkdirSync(path.join(root, 'data/lost+found'));
    const { skipped, failure } = await locked(root, 'data/lost+found', 0o000);
    expect({ skipped, failure }).toEqual({ skipped: [], failure: null });
    expect(filesOf(root)).toMatchObject({ 'data/media/dbApi/media.db': 'righe' });
  });

  test('the way back does not write outside the project, and says which files stay in /data', async () => {
    const elsewhere = newRoot({ 'analytics-2026-11.jsonl': 'nov' });
    const root = newRoot(pluginWith('analytics', { dataPath: elsewhere }));
    await relocatePluginData(root);
    fs.writeFileSync(path.join(root, LOG), 'dic');
    expect((await relocatePluginData.goBack(root)).left.sort()).toEqual(['data/analytics/analytics-2026-11.jsonl', LOG]);
    expect(filesOf(elsewhere)).toEqual({ 'analytics-2026-11.jsonl': 'nov' });
  });

  test('across two disks it says that /data must be a volume, in a container', async () => {
    const root = oldSite();
    onTwoDisks(root);
    const stat = fs.statSync;
    jest.spyOn(fs, 'statSync').mockImplementation((file, ...rest) => (String(file) === path.join(root, 'data') ? Object.assign(Object.create(stat(file, ...rest)), { dev: 1 }) : stat(file, ...rest)));
    await relocatePluginData(root);
    expect(said.join('\n')).toContain('su un altro disco');
    said.length = 0;
    jest.restoreAllMocks();
    for (const level of ['log', 'warn', 'error']) jest.spyOn(console, level).mockImplementation((line) => { said.push(String(line)); });
    await relocatePluginData(oldSite());
    expect(said.join('\n')).not.toContain('su un altro disco');
  });

  test('a plugin that does not follow the standard has nothing to choose', async () => {
    const root = newRoot({ ...pluginWith('vecchio', {}), 'plugins/vecchio/pluginDescription.json5': description('vecchio', false), 'data/vecchio/pluginConfig.json5': '{ "active": 1 }' });
    const before = filesOf(root);
    await expect(relocatePluginData.keepCopies(root, 'vecchio', 'data')).rejects.toThrow(/usesDataFolder/);
    expect(filesOf(root)).toEqual(before);
  });

  test('putting back a snapshot takes nothing away from outside the project', async () => {
    const elsewhere = newRoot({ 'analytics-2026-12.jsonl': 'dic' });
    const snapshot = newRoot({ ...pluginWith('analytics', {}), 'data/analytics/pluginConfig.json5': '{}' });
    await relocatePluginData.makeRoomFor(newRoot(pluginWith('analytics', { dataPath: elsewhere })), snapshot);
    expect(fs.readdirSync(elsewhere)).toEqual(['analytics-2026-12.jsonl']);
  });
});
