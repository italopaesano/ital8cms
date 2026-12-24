/**
 * removePlugin — takes a plugin away, with or without its data.
 * → docs/decisions/plugin-data-folder.it.md, rules 15 and 16. The commands `uninstall`
 *   and `purge` are in bin/ital8cms-cli.js.
 *
 *   inspectRemoval(root, plugin, options)  what would go, and what prevents it
 *   removePlugin(root, plugin, options)    does it
 *   leftoverData(root)                     data whose plugin is not there any more
 *
 * `options.data` tells them apart: `false` is `uninstall`, only the code; `true` is
 * `purge`, the data too. The code of a plugin that comes with the CMS never goes: it is
 * tracked by git, and without it `npm run update` would stop. So `purge` makes such a
 * plugin start again from its defaults.
 *
 * What cannot be had again is never deleted without saying so: code that is not in any
 * repository prevents the removal, and the data are listed before.
 *
 * The CMS must be stopped: a plugin that has been loaded cannot be taken out of the
 * process. For the same reason `uninstallPlugin()` of the plugin is not called.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const loadJson5 = require('./loadJson5');
const getPluginDataFolder = require('./pluginDataFolder');

const { createPrivate, dataFolderOf, usesDataFolder } = getPluginDataFolder;

// Where a folder waits to be deleted. Names starting with `_` belong to the CMS.
const BIN = path.join('data', '_removed');

const codeOf = (root, plugin) => path.join(root, 'plugins', plugin);
const isThere = (file) => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
const isLink = (file) => isThere(file) && fs.lstatSync(file).isSymbolicLink();

/** @returns {string[]} the lines git prints */
const git = (folder, ...args) => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  .split('\n').filter(Boolean);

/** Without git, only a plugin with a repository of its own surely does not come with the CMS. */
function comesWithTheCms(root, plugin) {
  try { return git(root, 'ls-files', '--', `plugins/${plugin}`).length > 0; } catch (_) { return !isThere(path.join(codeOf(root, plugin), '.git')); }
}

// Made by npm: `npm install` brings them back.
const REBUILT = /^"?(node_modules\/|package-lock\.json$)/;

/** What exists only in this copy of the code: files, commits never pushed, stashes. */
function onlyHere(code) {
  // Named, or git would climb from a damaged repository to that of the CMS.
  const own = (...args) => git(code, `--git-dir=${path.join(code, '.git')}`, `--work-tree=${code}`, ...args);
  return [
    ...own('status', '--porcelain', '--ignored', '--untracked-files=all').map((line) => line.slice(3)).filter((file) => !REBUILT.test(file)),
    ...own('log', '--branches', 'HEAD', '--not', '--remotes', '--tags', '--format=commit %h %s'),
    ...own('stash', 'list'),
  ];
}

/** The active plugins that declare they need it. */
function activeDependents(root, plugin) {
  return fs.readdirSync(path.join(root, 'plugins')).filter((name) => {
    try {
      const { active, dependency } = loadJson5(path.join(getPluginDataFolder(codeOf(root, name)), 'pluginConfig.json5'));
      return name !== plugin && Number(active) === 1 && Object.hasOwn(dependency || {}, plugin);
    } catch (_) { return false; } // never started, or unreadable: not running either
  });
}

/** Whether live configurations are still among the code: the next boot will move them. */
function hasConfigsAmongTheCode(code) {
  return fs.readdirSync(code).some((name) => name.endsWith('.default.json5') && isThere(path.join(code, name.replace('.default.json5', '.json5'))));
}

/** Whether, starting again from its defaults, a plugin would be on. */
function startsActive(code) {
  try { return Number(loadJson5(path.join(code, 'pluginConfig.default.json5')).active) === 1; } catch (_) { return false; }
}

function obstaclesToCode(root, plugin, code) {
  if (isLink(code)) return []; // only the link goes
  if (!isThere(path.join(code, '.git'))) {
    return [`il suo codice non viene da un repository: cancellato, non si potrebbe riscaricare. Sposta plugins/${plugin}/ fuori dal progetto`];
  }
  try {
    const lost = onlyHere(code);
    return lost.length === 0 ? [] : [`in plugins/${plugin}/ c'è qualcosa che il suo repository non ha, e andrebbe perso:\n${lost.map((l) => `      ${l}`).join('\n')}`];
  } catch (err) {
    return [`git non sa dire se in plugins/${plugin}/ c'è qualcosa che il suo repository non ha: ${String(err.stderr || err.message).trim()}`];
  }
}

/** What the plugin has on a database server, which is in no folder. */
async function onDatabaseServer(root, plugin, options) {
  const main = path.join(codeOf(root, 'dbApi'), 'main.js');
  return plugin === 'dbApi' || !isThere(main) ? null : require(main).dropPluginSpace(plugin, options);
}

/**
 * Looks, and touches nothing.
 *
 * @param {string} root - The project root.
 * @param {string} plugin
 * @param {{data: boolean}} options
 * @returns {Promise<{code: string|null, data: string|null, database: object|null, obstacles: string[]}>}
 *   `code` and `data`: the folders that would go, `null` if they stay or are not there.
 *   `database`: what would go on the server (see `dropPluginSpace` in plugins/dbApi/main.js).
 *   `obstacles`: why it cannot be done; empty means it can.
 */
async function inspectRemoval(root, plugin, { data }) {
  const code = codeOf(root, plugin);
  const dataFolder = dataFolderOf(code);
  const obstacles = [];
  const result = { code: null, data: null, database: null, obstacles };

  // As for an installation from a repository: it also keeps out `_relocation` and `..`.
  if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(plugin)) obstacles.push(`"${plugin}" non può essere il nome di un plugin`);
  else if (!isThere(code) && !(data && isThere(dataFolder))) obstacles.push(`non esiste${isThere(dataFolder) ? `: restano solo i suoi dati, in data/${plugin}/. Per cancellarli: npm run cli -- purge ${plugin}` : ''}`);
  if (obstacles.length > 0) return result;

  const { essentialPlugins = [], globalFunctionsWhitelist = {} } = loadJson5(path.join(root, 'ital8Config.json5'));
  if (essentialPlugins.includes(plugin)) obstacles.push('è fra gli essentialPlugins di ital8Config.json5: il CMS non può farne a meno');

  const bundled = isThere(code) && comesWithTheCms(root, plugin);
  if (isThere(code)) {
    if (!bundled) result.code = code;
    else if (!data) obstacles.push(`arriva col CMS: cancellarne i file bloccherebbe gli aggiornamenti. Per non usarlo basta "active": 0 in data/${plugin}/pluginConfig.json5`);

    if (!usesDataFolder(code)) obstacles.push('non segue lo standard /data (usesDataFolder): i suoi dati stanno ancora insieme al codice');
    else if (hasConfigsAmongTheCode(code)) obstacles.push(`non tutti i suoi file sono in data/${plugin}/: avvia il CMS una volta, che li sposta`);

    if (result.code) obstacles.push(...obstaclesToCode(root, plugin, code));
    if (result.code || !startsActive(code)) {
      const dependents = activeDependents(root, plugin);
      if (dependents.length > 0) obstacles.push(`è necessario ad altri plugin attivi: ${dependents.join(', ')}. Prima vanno disattivati`);
      const wanted = Object.entries(globalFunctionsWhitelist).filter(([, f]) => f && f.plugin === plugin && f.required).map(([name]) => `${name}()`);
      if (wanted.length > 0) obstacles.push(`globalFunctionsWhitelist di ital8Config.json5 pretende ${wanted.join(', ')} da questo plugin: senza, il CMS non parte`);
    }
  }

  if (data && isThere(dataFolder)) {
    result.data = dataFolder;
    if (isLink(dataFolder)) obstacles.push(`data/${plugin} è un collegamento a ${fs.readlinkSync(dataFolder)}: quei file vanno cancellati a mano`);
  }
  if (data && obstacles.length === 0) {
    try {
      result.database = await onDatabaseServer(root, plugin, { dryRun: true });
    } catch (err) {
      obstacles.push(`i suoi dati possono essere anche su un database, e non è stato possibile guardare: ${err.message}`);
    }
  }
  return result;
}

/**
 * Away in one step, so that an interruption never leaves half a folder; then really
 * deleted, together with what an earlier interruption had left.
 *
 * @returns {string|null} why something is still in the bin: the plugin is gone anyway
 */
function discard(root, folders) {
  const bin = path.join(root, BIN);
  createPrivate(bin);
  for (const folder of folders) {
    try {
      fs.renameSync(folder, path.join(fs.mkdtempSync(path.join(bin, 'x')), path.basename(folder)));
    } catch (err) {
      if (err.code !== 'EXDEV') throw err;
      fs.rmSync(folder, { recursive: true });
    }
  }
  try {
    fs.rmSync(bin, { recursive: true, force: true });
    return null;
  } catch (err) { return err.message; }
}

/**
 * Removes it, or throws without having touched anything if something prevents it.
 *
 * @param {string} root
 * @param {string} plugin
 * @param {{data: boolean}} options
 * @returns {Promise<object>} what `inspectRemoval` had found, plus `remains`: why
 *   something could not be deleted, and waits in `data/_removed/`
 */
async function removePlugin(root, plugin, options) {
  const found = await inspectRemoval(root, plugin, options);
  if (found.obstacles.length > 0) throw new Error(found.obstacles.join('\n'));

  // The server first: it is the one that can still refuse. Then the code before the data:
  // interrupted in between, what is left is `leftoverData`, and the command can be repeated.
  if (found.database) await onDatabaseServer(root, plugin, {});
  return { ...found, remains: discard(root, [found.code, found.data].filter(Boolean)) };
}

/** The files in a folder, links not followed: `{ files, bytes }`. */
function sizeOf(folder) {
  let [files, bytes] = [0, 0];
  for (const entry of fs.readdirSync(folder, { withFileTypes: true, recursive: true })) {
    if (entry.isDirectory()) continue;
    files += 1;
    bytes += fs.lstatSync(path.join(entry.parentPath, entry.name)).size;
  }
  return { files, bytes };
}

/**
 * The data left by plugins that are not there any more. They are reported, never deleted
 * on their own initiative.
 *
 * @param {string} root
 * @returns {Array<{plugin: string, files: number, bytes: number}>}
 */
function leftoverData(root) {
  const data = path.join(root, 'data');
  if (!isThere(data)) return [];
  return fs.readdirSync(data, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_') && !isThere(codeOf(root, entry.name)))
    .map(({ name }) => ({ plugin: name, ...sizeOf(path.join(data, name)) }));
}

module.exports = { inspectRemoval, leftoverData, removePlugin, sizeOf };
