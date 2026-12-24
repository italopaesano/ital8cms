const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const backupEngine = require('../../../scripts/lib/backupEngine');

let root;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8-backup-'));
  fs.writeFileSync(path.join(root, 'file.txt'), 'v1', 'utf8');
  fs.mkdirSync(path.join(root, 'sub'));
  fs.writeFileSync(path.join(root, 'sub', 'inner.txt'), 'inner', 'utf8');
  fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'index.js'), '//', 'utf8');
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('backupEngine', () => {
  test('createBackup excludes node_modules by default, keeps content', () => {
    const b = backupEngine.createBackup(root, { includeGit: false, label: 'x' });
    const tree = path.join(b.dir, 'tree');
    expect(fs.existsSync(path.join(tree, 'file.txt'))).toBe(true);
    expect(fs.existsSync(path.join(tree, 'sub', 'inner.txt'))).toBe(true);
    expect(fs.existsSync(path.join(tree, 'node_modules'))).toBe(false);
    expect(b.manifest.includesNodeModules).toBe(false);
  });

  test('withNodeModules includes node_modules', () => {
    const b = backupEngine.createBackup(root, { includeGit: false, withNodeModules: true });
    expect(fs.existsSync(path.join(b.dir, 'tree', 'node_modules', 'pkg', 'index.js'))).toBe(true);
  });

  test('listBackups returns newest first', () => {
    backupEngine.createBackup(root, { includeGit: false, label: 'a' });
    // forza un nome/mtime successivo
    const b2 = backupEngine.createBackup(root, { includeGit: false, label: 'b' });
    const list = backupEngine.listBackups(root);
    expect(list.length).toBe(2);
    expect(list[0].name).toBe(b2.name); // il più recente
  });

  test('restore overlays snapshot back onto the project', async () => {
    const b = backupEngine.createBackup(root, { includeGit: false });
    fs.writeFileSync(path.join(root, 'file.txt'), 'MODIFIED', 'utf8');
    await backupEngine.restoreBackup(root, b.name);
    expect(fs.readFileSync(path.join(root, 'file.txt'), 'utf8')).toBe('v1');
  });

  // The accounts are in there: a snapshot with only the link would have none.
  test('data/ is a link to another disk: the snapshot has what it holds, and the restore puts it back there', async () => {
    const disk = path.join(root, 'node_modules', 'disk2'); // anywhere the snapshot does not look
    fs.mkdirSync(disk);
    fs.writeFileSync(path.join(disk, 'users.json5'), 'v1');
    fs.symlinkSync(disk, path.join(root, 'data'));
    const b = backupEngine.createBackup(root, { includeGit: false });
    fs.writeFileSync(path.join(disk, 'users.json5'), 'lost');
    await backupEngine.restoreBackup(root, b.name);
    expect(fs.readFileSync(path.join(disk, 'users.json5'), 'utf8')).toBe('v1');
    expect(fs.lstatSync(path.join(root, 'data')).isSymbolicLink()).toBe(true);
  });

  test('the same for the folder of one plugin', async () => {
    const disk = path.join(root, 'node_modules', 'disk2');
    fs.mkdirSync(disk);
    fs.writeFileSync(path.join(disk, 'pluginConfig.json5'), 'v1');
    fs.mkdirSync(path.join(root, 'data'));
    fs.symlinkSync(disk, path.join(root, 'data', 'analytics'));
    const b = backupEngine.createBackup(root, { includeGit: false });
    expect(fs.readFileSync(path.join(b.dir, 'tree/data/analytics/pluginConfig.json5'), 'utf8')).toBe('v1');
    fs.rmSync(path.join(disk, 'pluginConfig.json5'));
    await backupEngine.restoreBackup(root, b.name);
    expect(fs.readFileSync(path.join(disk, 'pluginConfig.json5'), 'utf8')).toBe('v1');
  });

  const unlessRoot = process.getuid && process.getuid() === 0 ? test.skip : test;
  const locked = (folder, run) => {
    fs.mkdirSync(path.join(root, folder), { recursive: true });
    fs.chmodSync(path.join(root, folder), 0o000);
    try { return run(); } finally { fs.chmodSync(path.join(root, folder), 0o700); }
  };

  unlessRoot('data/ is a disk of its own: its lost+found does not stop the snapshot', () => {
    fs.mkdirSync(path.join(root, 'data'));
    fs.writeFileSync(path.join(root, 'data', 'x.json5'), 'v1');
    const b = locked('data/lost+found', () => backupEngine.createBackup(root, { includeGit: false }));
    expect(fs.readdirSync(path.join(b.dir, 'tree/data'))).toEqual(['x.json5']);
  });

  unlessRoot('launched by who cannot look into data/: it says so, and makes no snapshot without accounts', () => {
    locked('data/adminUsers', () => {
      expect(() => backupEngine.createBackup(root, { includeGit: false })).toThrow(/non puoi leggere data\/adminUsers\/.*utente che esegue il CMS/);
    });
    expect(backupEngine.listBackups(root)).toEqual([]);
  });

  unlessRoot('a snapshot that stops half way does not stay: --latest would choose it', () => {
    locked('zzz', () => {
      expect(() => backupEngine.createBackup(root, { includeGit: false })).toThrow(/^zzz: /);
    });
    expect(backupEngine.listBackups(root)).toEqual([]);
  });

  test('a database put back is not left beside the last writes of another moment', async () => {
    const space = path.join(root, 'data/seo/dbApi');
    fs.mkdirSync(space, { recursive: true });
    // Some file systems list a folder in the order of creation: the two orders are both here.
    const then = ['seo.db', 'uno.db', 'uno.db-wal', 'due.db-wal', 'due.db'];
    for (const name of then) fs.writeFileSync(path.join(space, name), 'allora');
    const b = backupEngine.createBackup(root, { includeGit: false });
    for (const name of [...then, 'seo.db-wal', 'seo.db-shm']) fs.writeFileSync(path.join(space, name), 'adesso');
    await backupEngine.restoreBackup(root, b.name);
    expect(Object.fromEntries(fs.readdirSync(space).map((f) => [f, fs.readFileSync(path.join(space, f), 'utf8')]))).toEqual(Object.fromEntries(then.map((name) => [name, 'allora'])));
  });

  // One is tracked by git: rewritten, it would look changed and block `npm run update`.
  test('a relative link comes back as it was, not with the path of this folder', async () => {
    fs.symlinkSync('../file.txt', path.join(root, 'sub', 'link.txt'));
    const b = backupEngine.createBackup(root, { includeGit: false });
    expect(fs.readlinkSync(path.join(b.dir, 'tree', 'sub', 'link.txt'))).toBe('../file.txt');
    await backupEngine.restoreBackup(root, b.name);
    expect(fs.readlinkSync(path.join(root, 'sub', 'link.txt'))).toBe('../file.txt');
  });

  test('the code of a newer version goes with it, or git would refuse the next update; what is not code stays', async () => {
    const git = (...args) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    git('init', '-q');
    git('add', 'file.txt', 'sub');
    git('commit', '-qm', 'old');
    git('tag', 'old');
    const b = backupEngine.createBackup(root);
    for (const name of ['new.js', 'changed.js']) fs.writeFileSync(path.join(root, name), 'official');
    git('add', 'new.js', 'changed.js');
    git('commit', '-qm', 'new');
    git('tag', 'new');
    const forward = git('rev-parse', 'HEAD').trim();
    fs.writeFileSync(path.join(root, 'changed.js'), 'by hand');
    fs.writeFileSync(path.join(root, 'mine.txt'), 'mine');

    await backupEngine.restoreBackup(root, b.name);

    expect(['new.js', 'changed.js', 'mine.txt'].map((f) => fs.existsSync(path.join(root, f)))).toEqual([false, true, true]);
    fs.rmSync(path.join(root, 'changed.js'));
    git('checkout', '-q', forward); // nothing in the way
    expect(fs.readFileSync(path.join(root, 'new.js'), 'utf8')).toBe('official');
  });

  test('the locks of who is at work now are not in it, and do not come back', async () => {
    for (const lock of ['.update.lock', 'ital8cms.lock']) fs.writeFileSync(path.join(root, lock), '1');
    const b = backupEngine.createBackup(root, { includeGit: false });
    expect(fs.readdirSync(path.join(b.dir, 'tree')).filter((f) => f.endsWith('.lock'))).toEqual([]);
    fs.rmSync(path.join(root, '.update.lock'));
    fs.writeFileSync(path.join(b.dir, 'tree', '.update.lock'), '1'); // made by an older version
    await backupEngine.restoreBackup(root, b.name);
    expect(fs.existsSync(path.join(root, '.update.lock'))).toBe(false);
  });

  test('the links of an older snapshot, written with the path of this folder, come back relative', async () => {
    const b = backupEngine.createBackup(root, { includeGit: false });
    const links = path.join(b.dir, 'tree', 'sub');
    fs.symlinkSync(path.join(root, 'file.txt'), path.join(links, 'inside.txt'));
    fs.symlinkSync('/altrove/x', path.join(links, 'outside.txt'));
    await backupEngine.restoreBackup(root, b.name);
    expect(['inside.txt', 'outside.txt'].map((f) => fs.readlinkSync(path.join(root, 'sub', f)))).toEqual(['../file.txt', '/altrove/x']);
  });

  // git keeps its packs read-only, and .git is the first folder to be restored: on a cloned
  // installation the restore had never worked.
  test('a read-only file does not stop the restore half way', async () => {
    const pack = path.join(root, '.git', 'objects', 'pack', 'x.pack');
    fs.mkdirSync(path.dirname(pack), { recursive: true });
    fs.writeFileSync(pack, 'pack', { mode: 0o444 });
    const b = backupEngine.createBackup(root);
    fs.writeFileSync(path.join(root, 'file.txt'), 'MODIFIED', 'utf8');
    await backupEngine.restoreBackup(root, b.name);
    expect(fs.readFileSync(path.join(root, 'file.txt'), 'utf8')).toBe('v1');
    expect(fs.readFileSync(pack, 'utf8')).toBe('pack');
  });

  test('restore does not clobber node_modules excluded from the snapshot', async () => {
    const b = backupEngine.createBackup(root, { includeGit: false }); // no node_modules
    fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'index.js'), 'CHANGED', 'utf8');
    await backupEngine.restoreBackup(root, b.name);
    // node_modules non era nello snapshot → l'overlay non lo tocca
    expect(fs.readFileSync(path.join(root, 'node_modules', 'pkg', 'index.js'), 'utf8')).toBe('CHANGED');
  });

  test('prune keeps the N most recent', () => {
    backupEngine.createBackup(root, { includeGit: false, label: 'a' });
    backupEngine.createBackup(root, { includeGit: false, label: 'b' });
    const b3 = backupEngine.createBackup(root, { includeGit: false, label: 'c' });
    const res = backupEngine.pruneBackups(root, 1);
    expect(res.kept).toEqual([b3.name]);
    expect(res.removed.length).toBe(2);
    expect(backupEngine.listBackups(root).length).toBe(1);
  });

  test('delete removes a backup', () => {
    const b = backupEngine.createBackup(root, { includeGit: false });
    backupEngine.deleteBackup(root, b.name);
    expect(backupEngine.listBackups(root).length).toBe(0);
  });

  test('findBackup throws on unknown name', () => {
    expect(() => backupEngine.findBackup(root, 'nope')).toThrow();
  });

  test('excludes *.sock and .tmp at top level and nested', () => {
    fs.writeFileSync(path.join(root, 'ital8cms.sock'), '');
    fs.mkdirSync(path.join(root, '.tmp'));
    fs.writeFileSync(path.join(root, 'sub', 'nested.sock'), '');
    const b = backupEngine.createBackup(root, { includeGit: false });
    const tree = path.join(b.dir, 'tree');
    expect(fs.existsSync(path.join(tree, 'ital8cms.sock'))).toBe(false);
    expect(fs.existsSync(path.join(tree, '.tmp'))).toBe(false);
    expect(fs.existsSync(path.join(tree, 'sub', 'nested.sock'))).toBe(false);
    expect(fs.existsSync(path.join(tree, 'sub', 'inner.txt'))).toBe(true);
  });

  test('.git excluded by default flag but included when includeGit:true', () => {
    fs.mkdirSync(path.join(root, '.git'));
    fs.writeFileSync(path.join(root, '.git', 'config'), '[core]');
    expect(fs.existsSync(path.join(backupEngine.createBackup(root, { includeGit: false }).dir, 'tree', '.git'))).toBe(false);
    expect(fs.existsSync(path.join(backupEngine.createBackup(root, { includeGit: true }).dir, 'tree', '.git', 'config'))).toBe(true);
  });

  test('backup directories are created with 0700 perms', () => {
    const b = backupEngine.createBackup(root, { includeGit: false });
    expect(fs.statSync(b.dir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(b.dir, 'tree')).mode & 0o777).toBe(0o700);
  });

  test('manifest records reason, cmsVersion and nodeVersion', () => {
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '3.2.1' }));
    const b = backupEngine.createBackup(root, { includeGit: false, reason: 'pre-update' });
    expect(b.manifest).toMatchObject({ reason: 'pre-update', cmsVersion: '3.2.1', nodeVersion: process.version });
  });

  test('symlinks are copied as links, not dereferenced', () => {
    fs.symlinkSync(path.join(root, 'file.txt'), path.join(root, 'link.txt'));
    const b = backupEngine.createBackup(root, { includeGit: false });
    expect(fs.lstatSync(path.join(b.dir, 'tree', 'link.txt')).isSymbolicLink()).toBe(true);
  });
});

describe('humanSize', () => {
  test.each([
    [0, '0 B'],
    [512, '512 B'],
    [1024, '1.0 KB'],
    [1536, '1.5 KB'],
    [1048576, '1.0 MB'],
  ])('%d → %s', (bytes, expected) => {
    expect(backupEngine.humanSize(bytes)).toBe(expected);
  });
});
