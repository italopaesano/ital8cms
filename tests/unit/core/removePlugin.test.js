/**
 * removePlugin: what goes, what stays, and everything that must prevent it.
 *
 * On a small project made of real git repositories, because git is what tells code that
 * can be downloaded again from code that exists only here.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { inspectRemoval, leftoverData, removePlugin } = require('../../../core/removePlugin');

const ENV = { ...process.env, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x', GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_SYSTEM: os.devNull };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

let base;
let root;

const at = (...parts) => path.join(root, ...parts);

function write(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
  }
}

const code = (name, { active = 1, ...config } = {}, description = {}) => ({
  'main.js': 'module.exports = {};\n',
  'pluginDescription.json5': { name, version: '1.0.0', usesDataFolder: true, ...description },
  'pluginConfig.default.json5': { schemaVersion: 1, active, ...config },
});

/** Every file of the project with its content, the inside of the repositories excluded. */
function snapshot(dir = root, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).filter(({ name }) => name !== '.git').flatMap((entry) => {
    const child = path.join(rel, entry.name);
    if (entry.isSymbolicLink()) return [`${child} -> ${fs.readlinkSync(path.join(dir, child))}`];
    return entry.isDirectory() ? snapshot(dir, child) : [`${child}: ${fs.readFileSync(path.join(dir, child))}`];
  }).sort();
}

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8remove-'));
  root = path.join(base, 'site');

  // The CMS: two plugins of its own, one of which is off when it starts from its defaults.
  write(root, { '.gitignore': '/data\n/plugins/contatti\n/plugins/mio\n/plugins/collegato\n' });
  write(at('plugins/delCms'), code('delCms'));
  write(at('plugins/spento'), code('spento', { active: 0 }));
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'cms');

  // A plugin of somebody else, installed as pluginsInstall.js does.
  const origin = path.join(base, 'ital8cms-plugin-contatti');
  write(origin, { ...code('contatti'), '.gitignore': 'node_modules\n' });
  git(origin, 'init', '-q', '--initial-branch=main');
  git(origin, 'add', '-A');
  git(origin, 'commit', '-qm', 'contatti');
  git(root, 'clone', '-q', '--depth', '1', `file://${origin}`, 'plugins/contatti');

  write(root, {
    'ital8Config.json5': { essentialPlugins: ['delCmsEssenziale'], globalFunctionsWhitelist: { __: { plugin: 'altro', required: true } } },
    'www/media/foto.jpg': 'foto',
    'data/contatti/pluginConfig.json5': { active: 1, custom: { a: 'chi@esempio.it' } },
    'data/contatti/messaggi/2026.jsonl': '{"m":1}\n',
    'data/delCms/pluginConfig.json5': { active: 1, custom: { nome: 'scelto' } },
    'data/spento/pluginConfig.json5': { active: 1 },
    'data/_relocation/2026/moves.json5': '{}',
    'data/_relocation/2026/before/plugins/delCms/pluginConfig.json5': '{ "password": "di prima" }',
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(base, { recursive: true, force: true });
});

const UNINSTALL = { data: false };
const PURGE = { data: true };
const without = (...prefixes) => snapshot().filter((line) => !prefixes.some((p) => line.startsWith(p)));

describe('uninstall and purge', () => {
  test('uninstall takes the code away and nothing else', async () => {
    write(at('plugins/contatti'), { 'node_modules/x/index.js': 'x', 'package-lock.json': '{}' }); // npm brings them back
    const left = without('plugins/contatti/');
    await removePlugin(root, 'contatti', UNINSTALL);
    expect(snapshot()).toEqual(left);
    expect(left.join()).toContain('messaggi');
  });

  test('purge takes the data too, and nothing of anybody else', async () => {
    const left = without('plugins/contatti/', 'data/contatti/');
    await removePlugin(root, 'contatti', PURGE);
    expect(snapshot()).toEqual(left);
    expect(fs.readdirSync(at('data')).sort()).toEqual(['_relocation', 'delCms', 'spento']);
    expect(fs.existsSync(at('data/_relocation/2026/before/plugins/delCms'))).toBe(true);
  });

  test('a plugin that comes with the CMS loses only its data: git sees nothing', async () => {
    // The copies made when its files were moved are data of the plugin too.
    const left = without('data/delCms/', 'data/_relocation/2026/before/plugins/delCms/');
    const { code: gone, copies } = await removePlugin(root, 'delCms', PURGE);
    expect(gone).toBeNull();
    expect(copies).toEqual([at('data/_relocation/2026/before/plugins/delCms')]);
    expect(snapshot()).toEqual(left);
    expect(git(root, 'status', '--porcelain', 'plugins')).toBe('');
  });

  test('a live file published by its repository by mistake, and taken away by the installation, is nothing to lose', async () => {
    const clone = at('plugins/contatti');
    write(clone, { 'pluginConfig.json5': '{}' });
    git(clone, 'add', '-f', 'pluginConfig.json5');
    git(clone, 'commit', '-qm', 'vivo per errore');
    git(clone, 'tag', 'pubblicato');
    fs.rmSync(path.join(clone, 'pluginConfig.json5'));
    expect((await inspectRemoval(root, 'contatti', UNINSTALL)).obstacles).toEqual([]);
  });

  test('a plugin that is a link: the link goes, what it leads to stays', async () => {
    write(path.join(base, 'sviluppo'), code('collegato'));
    fs.symlinkSync('../../sviluppo', at('plugins/collegato'));
    await removePlugin(root, 'collegato', UNINSTALL);
    expect(fs.readdirSync(at('plugins'))).not.toContain('collegato');
    expect(fs.readdirSync(path.join(base, 'sviluppo'))).toContain('main.js');
  });

  test('data left without their plugin are listed, and only purge deletes them', async () => {
    fs.mkdirSync(at('data/lost+found')); // of the system, if data/ is a disk of its own
    expect(leftoverData(root)).toEqual([]);
    await removePlugin(root, 'contatti', UNINSTALL);
    expect(leftoverData(root)).toEqual([{ plugin: 'contatti', files: 2, bytes: expect.any(Number) }]);
    await expect(removePlugin(root, 'contatti', UNINSTALL)).rejects.toThrow(/restano solo i suoi dati.*purge contatti/);
    await removePlugin(root, 'contatti', PURGE);
    expect(leftoverData(root)).toEqual([]);
    expect(fs.existsSync(at('data/contatti'))).toBe(false);
  });
});

describe('what prevents it', () => {
  const clone = () => at('plugins/contatti');
  const config = (extra) => write(root, { 'ital8Config.json5': { essentialPlugins: [], globalFunctionsWhitelist: {}, ...extra } });
  const dependent = (name, active, on) => write(root, { [`data/${name}/pluginConfig.json5`]: { active, dependency: { [on]: '^1.0.0' } } });

  // [what, plugin, options, how it comes about, what it must say]
  const CASES = [
    ['it comes with the CMS', 'delCms', UNINSTALL, () => {}, /arriva col CMS.*"active": 0/],
    ['it is essential', 'contatti', UNINSTALL, () => config({ essentialPlugins: ['contatti'] }), /essentialPlugins/],
    ['it is essential, data too', 'delCms', PURGE, () => config({ essentialPlugins: ['delCms'] }), /essentialPlugins/],
    ['it is essential and only its data are left', 'contatti', PURGE, () => { config({ essentialPlugins: ['contatti'] }); fs.rmSync(clone(), { recursive: true }); }, /essentialPlugins/],
    ['another active plugin needs it', 'contatti', UNINSTALL, () => dependent('delCms', 1, 'contatti'), /altri plugin attivi: delCms/],
    ['a plugin needs one that would start again switched off', 'spento', PURGE, () => dependent('delCms', 1, 'spento'), /altri plugin attivi: delCms/],
    ['the panel wants a service from it', 'contatti', UNINSTALL, () => write(root, { 'core/admin/adminConfig.json5': { services: { rubrica: { plugin: 'contatti', required: true }, posta: { plugin: 'contatti', required: false } } } }), /pretende il servizio rubrica da/],
    ['the theme in use needs it', 'contatti', UNINSTALL, () => { config({ activeTheme: 'mio' }); write(root, { 'themes/mio/themeConfig.json5': { pluginDependency: { contatti: '^1.0.0' } } }); }, /necessario al tema in uso: mio/],
    ['the CMS wants a function from it', 'contatti', UNINSTALL, () => config({ globalFunctionsWhitelist: { mappa: { plugin: 'contatti', required: true } } }), /pretende mappa\(\)/],
    ['its data are among its code', 'contatti', UNINSTALL, () => write(clone(), { 'pluginDescription.json5': { name: 'contatti', version: '1.0.0' } }), /non segue lo standard \/data/],
    ['its data have not been moved yet', 'contatti', PURGE, () => fs.renameSync(at('data/contatti/pluginConfig.json5'), path.join(clone(), 'pluginConfig.json5')), /avvia il CMS una volta/],
    ['a second copy of its configuration is still among the code', 'delCms', PURGE, () => write(at('plugins/delCms'), { 'pluginConfig.json5': { active: 1 } }), /avvia il CMS una volta/],
    ['a file that its repository does not have', 'contatti', UNINSTALL, () => write(clone(), { 'cache/miei appunti.txt': 'x' }), /andrebbe perso:\n.*miei appunti\.txt/],
    ['a file ignored by its repository', 'contatti', PURGE, () => { write(clone(), { '.git/info/exclude': 'segreti\n', segreti: 'x' }); }, /andrebbe perso:\n.*segreti/],
    ['code changed by hand', 'contatti', UNINSTALL, () => fs.appendFileSync(path.join(clone(), 'main.js'), '// mia\n'), /andrebbe perso:\n.*main\.js/],
    ['a commit never pushed', 'contatti', UNINSTALL, () => { fs.appendFileSync(path.join(clone(), 'main.js'), '// mia\n'); git(clone(), 'commit', '-qam', 'lavoro mio'); }, /andrebbe perso:\n.*commit \w+ lavoro mio/],
    ['a commit never pushed, on another branch', 'contatti', UNINSTALL, () => { git(clone(), 'checkout', '-qb', 'prova'); git(clone(), 'commit', '-qm', 'di lato', '--allow-empty'); git(clone(), 'checkout', '-q', 'main'); }, /commit \w+ di lato/],
    ['something set aside with git stash', 'contatti', UNINSTALL, () => { fs.appendFileSync(path.join(clone(), 'main.js'), '// mia\n'); git(clone(), 'stash'); }, /stash@\{0\}/],
    ['code that is in no repository', 'mio', UNINSTALL, () => write(at('plugins/mio'), code('mio')), /non viene da un repository/],
    ['a repository that git cannot read', 'contatti', UNINSTALL, () => write(clone(), { '.git/HEAD': 'rotto' }), /git non sa dire/],
    ['a data folder that is a link', 'contatti', PURGE, () => { fs.renameSync(at('data/contatti'), path.join(base, 'altrove')); fs.symlinkSync(path.join(base, 'altrove'), at('data/contatti')); }, /è un collegamento a .*altrove/],
    ['it does not exist', 'inventato', PURGE, () => {}, /^non esiste$/],
    ['a folder of the CMS', '_relocation', PURGE, () => {}, /non può essere il nome di un plugin/],
    ['a path', '../www', PURGE, () => {}, /non può essere il nome di un plugin/],
  ];

  test.each(CASES)('%s', async (_, plugin, options, arrange, message) => {
    arrange();
    const before = snapshot();
    const { obstacles } = await inspectRemoval(root, plugin, options);
    expect(obstacles.join('\n')).toMatch(message);
    await expect(removePlugin(root, plugin, options)).rejects.toThrow(message);
    expect(snapshot()).toEqual(before);
  });

  test('a plugin that is off, or that finds it again at the next boot, does not', async () => {
    dependent('spento', 0, 'contatti');
    dependent('contatti', 1, 'delCms');
    expect((await inspectRemoval(root, 'contatti', UNINSTALL)).obstacles).toEqual([]);
    expect((await inspectRemoval(root, 'delCms', PURGE)).obstacles).toEqual([]);
  });

  test('without git: only a plugin with a repository of its own is known not to come with the CMS', async () => {
    fs.rmSync(at('.git'), { recursive: true });
    expect((await inspectRemoval(root, 'contatti', PURGE)).code).toBe(at('plugins/contatti'));
    expect((await inspectRemoval(root, 'delCms', PURGE)).code).toBeNull();
  });
});

describe('data on a database server', () => {
  /** A dbApi that writes down what it is asked. */
  const dbApi = (answer) => write(at('plugins/dbApi'), {
    ...code('dbApi'),
    'main.js': `const fs = require('fs');
      module.exports = { async dropPluginSpace(plugin, options) {
        fs.appendFileSync(${JSON.stringify(path.join(base, 'asked'))}, JSON.stringify([plugin, options, fs.existsSync(${JSON.stringify(at('data/contatti'))})]) + '\\n');
        ${answer}
      } };`,
  });
  const asked = () => fs.readFileSync(path.join(base, 'asked'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

  test('they are shown first, and deleted while everything else is still there', async () => {
    dbApi('return { engine: "postgresql", name: plugin, tables: 3 };');
    expect((await inspectRemoval(root, 'contatti', PURGE)).database).toEqual({ engine: 'postgresql', name: 'contatti', tables: 3 });
    await removePlugin(root, 'contatti', PURGE);
    expect(asked().at(-1)).toEqual(['contatti', {}, true]);
    expect(asked().slice(0, -1).every(([, options]) => options.dryRun === true)).toBe(true);
    expect(fs.existsSync(at('data/contatti'))).toBe(false);
  });

  test('a server that does not answer prevents a purge, not an uninstall', async () => {
    dbApi('throw new Error("connessione rifiutata");');
    const before = snapshot();
    await expect(removePlugin(root, 'contatti', PURGE)).rejects.toThrow(/connessione rifiutata/);
    expect(snapshot()).toEqual(before);
    await removePlugin(root, 'contatti', UNINSTALL);
    expect(fs.existsSync(at('plugins/contatti'))).toBe(false);
  });

  test('a server that refuses at the last moment: nothing has been deleted', async () => {
    dbApi('if (!options.dryRun) throw new Error("permission denied"); return { engine: "postgresql", name: plugin, tables: 3 };');
    const before = snapshot();
    await expect(removePlugin(root, 'contatti', PURGE)).rejects.toThrow(/permission denied/);
    expect(snapshot()).toEqual(before);
  });
});

describe('interrupted, or half refused', () => {
  test('what cannot be deleted is out of the way, and goes with the next removal', async () => {
    const rm = fs.rmSync;
    const stuck = jest.spyOn(fs, 'rmSync').mockImplementation((file, ...rest) => {
      if (String(file).endsWith('_removed')) throw Object.assign(new Error('EACCES: di un altro utente'), { code: 'EACCES' });
      return rm(file, ...rest);
    });
    expect((await removePlugin(root, 'contatti', PURGE)).remains).toContain('EACCES');
    expect(fs.existsSync(at('plugins/contatti')) || fs.existsSync(at('data/contatti'))).toBe(false);
    expect(leftoverData(root)).toEqual([]);
    stuck.mockRestore();
    expect((await removePlugin(root, 'delCms', PURGE)).remains).toBeNull();
    expect(fs.existsSync(at('data/_removed'))).toBe(false);
  });

  test('the data are on a disk mounted there: they go, and the place stays', async () => {
    const rename = fs.renameSync;
    jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (from === at('data/contatti')) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      return rename(from, to);
    });
    await removePlugin(root, 'contatti', PURGE);
    expect(fs.readdirSync(at('data/contatti'))).toEqual([]);
    expect(fs.existsSync(at('plugins/contatti'))).toBe(false);
  });

  test('with /data on another disk the code goes all the same', async () => {
    const rename = fs.renameSync;
    jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(from).startsWith(at('plugins'))) throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
      return rename(from, to);
    });
    await removePlugin(root, 'contatti', PURGE);
    expect(fs.existsSync(at('plugins/contatti')) || fs.existsSync(at('data/contatti'))).toBe(false);
  });
});
