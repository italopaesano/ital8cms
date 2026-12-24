/**
 * relocatePluginData — moves the live files of the plugins from `plugins/<name>/` to
 * `/data/<name>/`, once, at boot. Only the plugins that declare `usesDataFolder` move.
 * → docs/decisions/plugin-data-folder.it.md
 *
 * ─── WHY IT CANNOT LOSE ANYTHING ─────────────────────────────────────────────
 *  - A plugin lives where its descriptor (`pluginConfig.json5`) is — see
 *    core/pluginDataFolder.js — and the descriptor moves LAST. Until then the plugin
 *    is still in the old place, and an interrupted move is completed by the next boot.
 *  - Everything is checked before touching anything. If one file cannot be moved, none
 *    is: whatever was already moved goes back, and the CMS runs from the old place.
 *  - On the same disk a move is a rename. Across disks the original goes away only after
 *    its copy is complete, verified and has its final name.
 *  - When a file exists in both places, the copy that is not used is set aside, never
 *    deleted. If they are two configurations that somebody changed in different ways,
 *    nobody chooses: that plugin stops and the message says how to choose.
 *
 * ─── WHAT IT LEAVES BEHIND ───────────────────────────────────────────────────
 *   data/_relocation/<date>/moves.json5   what went where
 *                          /before/       the configurations as they were
 *                          /discarded/    the copies that were not used
 * Names starting with `_` belong to the CMS: no plugin can have them.
 *
 * It runs only at boot, after the single-instance lock and before the missing
 * configurations are created from their `.default` — or `userAccount.json5` would be
 * born again, empty, in the new place.
 *
 * Temporary: it goes away with the transition (1.0), together with
 * core/legacyPluginDataPaths.js.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { isDeepStrictEqual } = require('util');
const loadJson5 = require('./loadJson5');
const removeJson5Key = require('./removeJson5Key');
const saveJson5 = require('./saveJson5');
const getPluginDataFolder = require('./pluginDataFolder');
const LEGACY_PATHS = require('./legacyPluginDataPaths');

const { dataFolderOf, usesDataFolder } = getPluginDataFolder;

const DESCRIPTOR = 'pluginConfig.json5';
const DEFAULT_SUFFIX = '.default.json5';
const ARCHIVE = path.join('data', '_relocation');
const PRIVATE = 0o700; // password hashes and private settings pass through here

// The boot writes these by itself: two copies that differ only here say the same thing.
const WRITTEN_BY_THE_BOOT = ['schemaVersion', 'isInstalled', 'version'];

// ── What there is to move ────────────────────────────────────────────────────

const isFile = (file) => { try { return fs.statSync(file).isFile(); } catch (_) { return false; } };
const namesIn = (folder) => { try { return fs.readdirSync(folder); } catch (_) { return []; } };

/** Files in a folder and its subfolders, as relative paths. */
function filesUnder(folder, inside = '') {
  return namesIn(path.join(folder, inside)).flatMap((name) => {
    const rel = path.join(inside, name);
    // `.gitkeep` is tracked by git: moving it would block `npm run update`.
    if (name === '.gitkeep' || name === 'node_modules') return [];
    return isFile(path.join(folder, rel)) ? [rel] : filesUnder(folder, rel);
  });
}

/** The old folders of a plugin, with the settings of this installation applied. */
function legacyFolders(root, plugin) {
  const code = path.join(root, 'plugins', plugin);
  const rules = [{ from: 'backups', to: 'backups' }, ...(LEGACY_PATHS[plugin] || [])];
  const custom = rules.some((r) => r.setting) ? customOf(code) : {};

  return rules.flatMap((rule) => {
    const chosen = rule.setting && custom[rule.setting];
    const from = path.resolve(rule.perPlugin ? root : code, typeof chosen === 'string' && chosen ? chosen : rule.from);
    // A folder that exists and cannot be read is not an empty one: its data would be forgotten.
    if (fs.existsSync(from)) fs.accessSync(from, fs.constants.R_OK | fs.constants.X_OK);
    if (!rule.perPlugin) return [{ ...rule, from, to: path.join(dataFolderOf(code), rule.to) }];
    // One folder for each plugin that asked for a database: the data are of that plugin.
    // Any file of the database counts: interrupted after moving `x.db`, its `x.db-wal` —
    // the last rows written — would otherwise be left behind.
    return namesIn(from).filter((name) => namesIn(path.join(from, name)).some((file) => file.startsWith(`${name}.db`)))
      .map((name) => ({ ...rule, from: path.join(from, name), to: path.join(dataFolderOf(path.join(root, 'plugins', name)), rule.to) }));
  });
}

/** The `custom` block of the live descriptor, wherever it is; `{}` when there is none. */
function customOf(code) {
  const descriptor = path.join(getPluginDataFolder(code), DESCRIPTOR);
  return (isFile(descriptor) && loadJson5(descriptor).custom) || {};
}

/**
 * Everything a plugin still has in its old place, the descriptor last.
 *
 * @returns {Array<{plugin: string, kind: 'data'|'config', from: string, to: string}>}
 */
function filesInTheOldPlace(root, plugin) {
  const code = path.join(root, 'plugins', plugin);
  const data = dataFolderOf(code);
  const names = fs.readdirSync(code);
  const configs = names.filter((n) => n.endsWith(DEFAULT_SUFFIX)).map((n) => n.replace(DEFAULT_SUFFIX, '.json5'));
  const file = (kind, from, to) => ({ plugin, kind, from, to });

  return [
    ...legacyFolders(root, plugin).flatMap(({ from, to, files }) => (files ? namesIn(from).filter((n) => files.test(n)) : filesUnder(from))
      .map((name) => file('data', path.join(from, name), path.join(to, name)))),
    file('data', path.join(code, 'scripts', 'initState.json5'), path.join(data, 'initState.json5')),
    ...names.filter((n) => n.includes('.backup-v')).map((n) => file('data', path.join(code, n), path.join(data, n))), // left by core/migrationRunner.js
    ...configs.filter((n) => n !== DESCRIPTOR).map((n) => file('config', path.join(code, n), path.join(data, n))),
    file('config', path.join(code, DESCRIPTOR), path.join(data, DESCRIPTOR)),
  ].filter(({ from, to }) => from !== to && isFile(from));
}

// ── When a file is in both places ────────────────────────────────────────────

function sameContent(a, b) {
  const { size } = fs.statSync(a);
  if (fs.statSync(b).size !== size) return false;
  const [fdA, fdB] = [fs.openSync(a), fs.openSync(b)];
  try {
    const [chunkA, chunkB] = [Buffer.alloc(1 << 20), Buffer.alloc(1 << 20)];
    for (let at = 0; at < size;) {
      const read = Math.min(fs.readSync(fdA, chunkA, 0, chunkA.length, at), fs.readSync(fdB, chunkB, 0, chunkB.length, at));
      if (read === 0 || chunkA.compare(chunkB, 0, read, 0, read) !== 0) return false;
      at += read;
    }
    return true;
  } finally {
    fs.closeSync(fdA);
    fs.closeSync(fdB);
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The values somebody could have chosen, or `null` if the file cannot be read. */
function choicesIn(file, plugin) {
  let values;
  try { values = loadJson5(file); } catch (_) { return null; }
  if (!isObject(values)) return values;
  for (const key of WRITTEN_BY_THE_BOOT) delete values[key];
  for (const { setting } of LEGACY_PATHS[plugin] || []) if (setting && isObject(values.custom)) delete values.custom[setting];
  return values;
}

/** Whether a copy only repeats values of the `.default`: nobody has touched it. */
function repeats(copy, shipped) {
  if (!isObject(copy) || !isObject(shipped)) return isDeepStrictEqual(copy, shipped);
  return Object.keys(copy).every((key) => Object.hasOwn(shipped, key) && repeats(copy[key], shipped[key]));
}

/**
 * What to do with a file (D5 of the implementation plan).
 * @returns {'move'|'finish'|'keep-data'|'keep-plugin'|'conflict'}
 */
function decide(root, { plugin, kind, from, to }) {
  if (!fs.existsSync(to)) return 'move';
  if (sameContent(from, to)) return 'finish'; // a copy across disks, interrupted before its last step
  if (kind === 'data') return 'keep-data';

  const old = choicesIn(from, plugin);
  const current = choicesIn(to, plugin);
  const shipped = choicesIn(path.join(root, 'plugins', plugin, path.basename(from).replace(/\.json5$/, DEFAULT_SUFFIX)), plugin);
  if (old && current && isDeepStrictEqual(old, current)) return 'keep-data';
  if (old && repeats(old, shipped)) return 'keep-data';
  if (current && repeats(current, shipped)) return 'keep-plugin';
  return 'conflict';
}

/** The moves a file needs. `same`: the destination already has this very content. */
function stepsFor({ from, to }, decision, setAside) {
  switch (decision) {
    case 'move': return [{ from, to }];
    case 'finish': return [{ from, to, same: true }];
    case 'keep-data': return [{ from, to: setAside(from) }];
    case 'keep-plugin': return [{ from: to, to: setAside(to) }, { from, to }];
    default: return [];
  }
}

// ── Moving ───────────────────────────────────────────────────────────────────

function moveFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true, mode: PRIVATE });
  fs.rmSync(partialOf(to), { force: true }); // a copy interrupted half way
  if (fs.lstatSync(from).isSymbolicLink()) { // a relative link would point nowhere
    fs.symlinkSync(fs.realpathSync(from), to);
    fs.unlinkSync(from);
    return;
  }
  try {
    fs.renameSync(from, to);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    copyAcrossDisks(from, to);
    fs.unlinkSync(from);
  }
}

const partialOf = (file) => `${file}.relocating`;

/** The copy takes its final name only when it is complete, verified and on the disk. */
function copyAcrossDisks(from, to) {
  const partial = partialOf(to);
  try {
    const { atime, mtime } = fs.statSync(from);
    fs.copyFileSync(from, partial);
    if (!sameContent(from, partial)) throw new Error(`the copy of ${from} is not identical to the original`);
    fs.utimesSync(partial, atime, mtime);
    const fd = fs.openSync(partial, 'r+');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(partial, to);
  } catch (err) {
    fs.rmSync(partial, { force: true });
    throw err;
  }
}

const doStep = ({ from, to, same }) => (same ? fs.unlinkSync(from) : moveFile(from, to));
const undoStep = ({ from, to, same }) => (same ? fs.copyFileSync(to, from) : moveFile(to, from));

/**
 * Throws if something would stop the moves half way: a folder that cannot be written, a
 * file that cannot be read, no room on the other disk. It really creates the destination
 * folders and really writes in them, because permission bits alone lie (read-only
 * mounts, sandboxes, full disks).
 */
function assertPossible(steps) {
  const needed = new Map(); // bytes to copy, for each folder on another disk
  for (const { from, to, same } of steps) {
    fs.accessSync(path.dirname(from), fs.constants.W_OK | fs.constants.X_OK);
    if (same) continue;
    const folder = path.dirname(to);
    fs.mkdirSync(folder, { recursive: true, mode: PRIVATE });
    if (!needed.has(folder)) {
      const probe = path.join(folder, '.relocate-check'); // always the same name: a retry cleans up after a kill
      fs.writeFileSync(probe, '');
      fs.unlinkSync(probe);
      needed.set(folder, 0);
    }
    const file = fs.statSync(from);
    if (file.dev !== fs.statSync(folder).dev) {
      fs.accessSync(from, fs.constants.R_OK);
      needed.set(folder, needed.get(folder) + file.size);
    }
  }
  const bytes = [...needed.values()].reduce((sum, n) => sum + n, 0);
  if (bytes > 0) {
    const { bavail, bsize } = fs.statfsSync([...needed].find(([, n]) => n > 0)[0]);
    if (bavail * bsize < bytes) throw new Error(`ENOSPC: ${bytes} bytes to copy, ${bavail * bsize} free`);
  }
}

/** Removes what is empty in a folder, then the folder and its parents: never `plugins/<x>`, nor `data`. */
function removeEmptyFolders(root, folder) {
  const removable = (dir) => /^(plugins[\\/][^\\/]+[\\/]|data[\\/])./.test(path.relative(root, dir));
  const empty = (dir) => {
    for (const name of namesIn(dir)) if (fs.lstatSync(path.join(dir, name)).isDirectory()) empty(path.join(dir, name));
    try { fs.rmdirSync(dir); return true; } catch (_) { return false; }
  };
  for (let dir = folder; removable(dir) && empty(dir); dir = path.dirname(dir));
}

/**
 * Does every step or none. A failure half way is undone in reverse order.
 * @throws the original error; `notUndone` lists the files that could not go back.
 */
function moveAll(steps) {
  const done = [];
  try {
    for (const step of steps) {
      doStep(step);
      done.push(step);
    }
  } catch (err) {
    err.notUndone = done.reverse().filter((step) => {
      try { undoStep(step); return false; } catch (_) { return true; }
    }).map(({ to }) => to);
    throw err;
  }
}

// ── The settings that pointed to the old folders ─────────────────────────────

/** `dataPath` and `SQLitePath` of the plugins that have already moved: they do nothing now. */
function retiredSettings(root, plugins) {
  return plugins.flatMap((plugin) => {
    const code = path.join(root, 'plugins', plugin);
    const folder = getPluginDataFolder(code);
    if (folder === code || !(LEGACY_PATHS[plugin] || []).some((r) => r.setting)) return [];
    const custom = customOf(code);
    return LEGACY_PATHS[plugin].filter(({ setting }) => setting && setting in custom)
      .map(({ setting }) => ({ plugin, file: path.join(folder, DESCRIPTOR), key: setting, value: custom[setting] }));
  });
}

// ── The whole thing ──────────────────────────────────────────────────────────

/** Where a run leaves its notes and the copies it sets aside. */
function newArchive(root) {
  const folder = path.join(root, ARCHIVE, new Date().toISOString().replace(/[:.]/g, '-'));
  return { folder, setAside: (file) => path.join(folder, 'discarded', path.relative(root, file)) };
}

/** The plugins that follow the standard. One whose description cannot be read is not our business: pluginSys reports it. */
function followers(root) {
  return namesIn(path.join(root, 'plugins')).filter((name) => {
    try { return usesDataFolder(path.join(root, 'plugins', name)); } catch (_) { return false; }
  });
}

/**
 * @param {string} root - The project root.
 * @returns {Promise<{moved: number, plugins: string[], discarded: string[], settings: object[], archive: string|null,
 *   blocked: Map<string, Array<{plugin: string, data: string}>>, skipped: Array<{plugin: string, reason: string}>, failure: Error|null}>}
 *   Paths are relative to the root. `blocked`: plugins that must not start, with the two
 *   copies of each file. `skipped`: plugins left where they are. `failure`: why nothing
 *   at all was moved. It never throws.
 */
async function relocatePluginData(root) {
  const result = { moved: 0, plugins: [], discarded: [], settings: [], archive: null, blocked: new Map(), skipped: [], failure: null };
  const relative = (file) => path.relative(root, file);
  const { folder: archive, setAside } = newArchive(root);
  const plugins = followers(root);

  const files = [];
  for (const plugin of plugins) {
    try {
      const own = filesInTheOldPlace(root, plugin).map((file) => ({ ...file, decision: decide(root, file) }));
      const conflicts = own.filter(({ decision }) => decision === 'conflict');
      if (conflicts.length > 0) result.blocked.set(plugin, conflicts.map(({ from, to }) => ({ plugin: relative(from), data: relative(to) })));
      else files.push(...own);
    } catch (err) {
      // An unreadable descriptor may name a folder of data, and a folder without
      // permissions may be full: this plugin stays where it is, the others move.
      result.skipped.push({ plugin, reason: err.message });
    }
  }

  const steps = files.flatMap((file) => stepsFor(file, file.decision, setAside));
  if (steps.length > 0) {
    try {
      assertPossible(steps);
      for (const file of files.filter(({ kind }) => kind === 'config').flatMap(({ from, to }) => [from, to]).filter(isFile)) {
        const copy = path.join(archive, 'before', relative(file));
        fs.mkdirSync(path.dirname(copy), { recursive: true, mode: PRIVATE });
        fs.copyFileSync(file, copy);
      }
      moveAll(steps);
      result.moved = files.filter(({ decision }) => decision !== 'keep-data').length;
      result.plugins = [...new Set(files.map(({ plugin }) => plugin))];
      result.discarded = steps.filter(({ to }) => to.startsWith(archive)).map(({ to }) => relative(to));
      for (const plugin of result.plugins) for (const { from } of legacyFolders(root, plugin)) removeEmptyFolders(root, from);
      for (const { from } of steps) removeEmptyFolders(root, path.dirname(from));
    } catch (err) {
      result.failure = err;
      // With files that could not go back, the copies are the safety net: they stay.
      if (!err.notUndone || err.notUndone.length === 0) fs.rmSync(archive, { recursive: true, force: true });
      for (const { to } of [...steps, { to: archive }]) removeEmptyFolders(root, path.dirname(to));
    }
  }

  try {
    result.settings = retiredSettings(root, plugins);
    await writeDown(root, archive, result, files);
  } catch (err) {
    console.warn(`[RELOCATE] ${err.message}`); // the files are in place: only the notes are missing
  }
  report(result);
  return result;
}

/** The journal first, then the settings go: their value must not exist only in memory. */
async function writeDown(root, archive, result, files) {
  const relative = (file) => path.relative(root, file);
  const { settings } = result;
  const moved = result.failure ? [] : files;
  if (moved.length === 0 && settings.length === 0) return;

  fs.mkdirSync(archive, { recursive: true, mode: PRIVATE });
  result.archive = relative(archive);
  await saveJson5(path.join(archive, 'moves.json5'), {
    schemaVersion: 1,
    files: moved.map(({ from, to, decision }) => ({ from: relative(from), to: relative(to), decision })),
    settings: settings.map(({ plugin, file, key, value }) => ({ plugin, file: relative(file), key: `custom.${key}`, value })),
  });
  for (const { file, key } of settings) await removeJson5Key(file, ['custom', key]);
}

/**
 * Settles the conflicts of a plugin the way a person asked: the copies that lose are set
 * aside, and the next boot completes the move. The CMS must be stopped.
 *
 * @param {string} root
 * @param {string} plugin
 * @param {'data'|'plugin'} side - whose copy stays: the one in `/data/` or in `plugins/`
 * @returns {Promise<string[]>} the copies set aside, relative to the root; empty if there was no conflict
 */
async function keepCopies(root, plugin, side) {
  const relative = (file) => path.relative(root, file);
  const { folder, setAside } = newArchive(root);
  const steps = filesInTheOldPlace(root, plugin).filter((file) => decide(root, file) === 'conflict')
    .map(({ from, to }) => (side === 'data' ? from : to)).map((loser) => ({ from: loser, to: setAside(loser) }));
  if (steps.length === 0) return [];

  assertPossible(steps);
  moveAll(steps);
  await saveJson5(path.join(folder, 'moves.json5'), {
    schemaVersion: 1,
    files: steps.map(({ from, to }) => ({ from: relative(from), to: relative(to), decision: `keep-${side}` })),
    settings: [],
  });
  return steps.map(({ to }) => relative(to));
}

// ── What it says ─────────────────────────────────────────────────────────────

function box(print, lines) {
  const line = `[RELOCATE] ${'═'.repeat(58)}`;
  print(['', line, ...lines.map((l) => `[RELOCATE]  ${l}`.trimEnd()), line, ''].join('\n'));
}

function report({ moved, plugins, discarded, settings, archive, blocked, skipped, failure }) {
  if (failure) {
    box(console.warn, [
      '⚠  I FILE DEI PLUGIN NON SONO STATI SPOSTATI in /data/<plugin>/',
      '',
      `Motivo: ${failure.message}`,
      ...(failure.notUndone && failure.notUndone.length > 0
        ? ['Questi sono rimasti nel posto nuovo e non è stato possibile riportarli indietro:', ...failure.notUndone.map((f) => `  • ${f}`)]
        : ['Nulla è cambiato: il CMS funziona con i file dove stavano.']),
      '',
      'Rimedi tipici: permessi (chown/chmod), spazio su disco, ReadWritePaths= di systemd.',
      'Si riprova da solo a ogni avvio.',
    ]);
  } else if (moved > 0 || discarded.length > 0) {
    box(console.log, [
      `📦  ${moved} file di ${plugins.length} plugin spostati in /data/<plugin>/`,
      '',
      'In plugins/ resta solo il codice. Nessun file è stato cancellato.',
      `Registro, e configurazioni com'erano: ${archive}/`,
      ...(discarded.length > 0 ? ['Copie doppie, non usate e conservate:', ...discarded.map((f) => `  • ${f}`)] : []),
      ...(settings.length > 0 ? ['Impostazioni che non servono più, tolte:', ...settings.map(({ plugin, key, value }) => `  • ${plugin}: ${key} (era ${JSON.stringify(value)})`)] : []),
    ]);
  }
  for (const { plugin, reason } of skipped) console.warn(`[RELOCATE] "${plugin}" resta in plugins/: ${reason}`);

  for (const [plugin, copies] of blocked) {
    box(console.error, [
      `🔴  "${plugin}" È FERMO: due copie diverse della sua configurazione`,
      '',
      ...copies.flatMap(({ plugin: old, data }) => [`  • ${old}`, `    ${data}`]),
      '',
      'Sono state modificate entrambe, quindi il CMS non sceglie da solo.',
      'Decidi quale tenere; l\'altra viene conservata in data/_relocation/:',
      `  npm run cli -- relocate ${plugin} --keep data      (quella in /data/)`,
      `  npm run cli -- relocate ${plugin} --keep plugin    (quella in plugins/)`,
    ]);
  }
}

module.exports = relocatePluginData;
module.exports.keepCopies = keepCopies;
