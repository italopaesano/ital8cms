/**
 * relocatePluginData — moves the live files of the plugins from `plugins/<name>/` to
 * `/data/<name>/`, once, at boot. Only the plugins that declare `usesDataFolder` move.
 * → docs/decisions/plugin-data-folder.it.md
 *
 * ─── WHY IT CANNOT LOSE ANYTHING ─────────────────────────────────────────────
 *  - A plugin lives where its descriptor (`pluginConfig.json5`) is — see
 *    core/pluginDataFolder.js — and the descriptor moves LAST. Until then the plugin is
 *    still in the old place, and an interrupted move is completed by the next boot.
 *  - Everything is checked before touching anything. If one file cannot be moved, none is:
 *    whatever has already moved goes back — also what an earlier, interrupted boot had
 *    moved — and the CMS runs from the old place. A plugin whose files could not be
 *    brought together again does not start: half of its files is worse than none.
 *  - How a single file moves, across disks too, is in core/safeFileMove.js.
 *  - When a file exists in both places, the copy that is not used is set aside, never
 *    deleted. If they are two configurations that somebody changed in different ways,
 *    nobody chooses: that plugin stops and the message says how to choose.
 *  - What is outside the project is copied, not taken: this may be a copy of the real
 *    site, made to try the update without risk.
 *
 * ─── WHAT IT LEAVES BEHIND ───────────────────────────────────────────────────
 *   data/_relocation/<date>/moves.json5   what goes where, written before the first move
 *                          /before/       the configurations as they were
 *                          /discarded/    the copies that were not used
 * Names starting with `_` belong to the CMS: no plugin can have them.
 *
 * It runs only at boot, after the single-instance lock and before the missing
 * configurations are created from their `.default` — or `userAccount.json5` would be
 * born again, empty, in the new place.
 *
 * Temporary: it goes away with the transition (1.0), together with
 * core/legacyPluginDataPaths.js and core/safeFileMove.js.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { isDeepStrictEqual } = require('util');
const loadJson5 = require('./loadJson5');
const removeJson5Key = require('./removeJson5Key');
const saveJson5 = require('./saveJson5');
const setJson5Key = require('./setJson5Key');
const { assertPossible, isPartial, moveAll, sameContent, sameFile } = require('./safeFileMove');
const getPluginDataFolder = require('./pluginDataFolder');
const LEGACY_PATHS = require('./legacyPluginDataPaths');

const { createPrivate, dataFolderOf, isPluginName, usesDataFolder } = getPluginDataFolder;

const DESCRIPTOR = 'pluginConfig.json5';
const DEFAULT_SUFFIX = '.default.json5';
const ARCHIVE = path.join('data', '_relocation');
const JOURNAL = 'moves.json5';

// The boot writes these by itself: two copies that differ only here say the same thing.
const WRITTEN_BY_THE_BOOT = ['schemaVersion', 'isInstalled', 'version'];

// ── Reading folders ──────────────────────────────────────────────────────────

/** Missing means empty; a folder that cannot be READ is not an empty one, and throws. */
function namesIn(folder) {
  try { return fs.readdirSync(folder).filter((name) => !isPartial(name)); } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return [];
    throw err;
  }
}

const isFile = (file) => { try { return fs.statSync(file).isFile(); } catch (_) { return false; } };
const isFolder = (file) => { try { return fs.lstatSync(file).isDirectory(); } catch (_) { return false; } };

// `.gitkeep` is tracked by git: moving it would block `npm run update`.
const STAYS = new Set(['.gitkeep', 'node_modules']);

/** Files in a folder and its subfolders, as relative paths. */
function filesUnder(folder, inside = '') {
  return namesIn(path.join(folder, inside)).filter((name) => !STAYS.has(name)).flatMap((name) => {
    const rel = path.join(inside, name);
    if (isFile(path.join(folder, rel))) return [rel];
    return isFolder(path.join(folder, rel)) ? filesUnder(folder, rel) : [];
  });
}

/** Whether a folder is really outside the project, links followed. `data/` can lead to another disk: what is in there is inside. */
function isOutside(root, folder) {
  const real = (dir) => { try { return fs.realpathSync(dir); } catch (_) { return path.resolve(dir); } };
  return [root, path.join(root, 'data')].every((dir) => {
    const rel = path.relative(real(dir), real(folder));
    return rel.startsWith('..') || path.isAbsolute(rel);
  });
}

// ── Where the files of a plugin are, before and after ────────────────────────

const codeOf = (root, plugin) => path.join(root, 'plugins', plugin);
const livesInTheOldPlace = (root, plugin) => getPluginDataFolder(codeOf(root, plugin)) === codeOf(root, plugin);

/** The plugins that follow the standard. One whose description cannot be read is not our business: pluginSys reports it. */
function followers(root) {
  return namesIn(path.join(root, 'plugins')).filter((name) => {
    try { return usesDataFolder(codeOf(root, name)); } catch (_) { return false; }
  });
}

const customIn = (folder) => (isFile(path.join(folder, DESCRIPTOR)) && loadJson5(path.join(folder, DESCRIPTOR)).custom) || {};

/**
 * The pairs of folders of a plugin: `{ kind, old, now, owns, database }`. `owns` tells
 * which names, at the first level, belong to it; without it everything inside does,
 * subfolders included. The descriptor comes last. `old` and `now` are the same folder for
 * whoever had already pointed `dataPath` to `/data/<plugin>/`.
 *
 * @param {object} [settings] - `dataPath` and `SQLitePath` to use before those in the files
 */
function placesOf(root, plugin, settings = {}) {
  const code = codeOf(root, plugin);
  const data = dataFolderOf(code);
  const configs = fs.readdirSync(code).filter((n) => n.endsWith(DEFAULT_SUFFIX)).map((n) => n.replace(DEFAULT_SUFFIX, '.json5'));
  const rules = LEGACY_PATHS[plugin] || [];
  // After going back to an old version both descriptors can exist, each with its own
  // `dataPath`: the one in use first.
  const customs = [settings, ...(rules.some((r) => r.setting) ? [getPluginDataFolder(code), code, data].map(customIn) : [])];

  const legacy = rules.flatMap(({ from, setting, to, files, perPlugin }) => {
    const chosen = customs.map((custom) => custom[setting]).filter((value) => typeof value === 'string' && value !== '');
    const folders = new Set([...chosen, from].map((folder) => path.resolve(perPlugin ? root : code, folder)));
    const owns = files && ((name) => files.test(name));
    if (!perPlugin) return [...folders].map((old) => ({ kind: 'data', old, now: path.join(data, to), owns }));

    // One folder for each plugin that asked for a database: the data are of that plugin.
    // Any file of the database counts: interrupted after moving `x.db`, its `x.db-wal` —
    // the last rows written — would otherwise be forgotten.
    const has = (folder, name) => namesIn(folder).some((file) => file.startsWith(`${name}.db`));
    return [...folders].flatMap((folder) => {
      const place = (name) => ({ old: path.join(folder, name), now: path.join(root, 'data', name, to) });
      return [...new Set([...namesIn(folder), ...namesIn(path.join(root, 'data'))])]
        .filter(isPluginName)
        .filter((name) => has(place(name).old, name) || has(place(name).now, name))
        .map((name) => ({ kind: 'data', ...place(name), owns, database: name }));
    });
  });

  return [
    { kind: 'data', old: path.join(code, 'backups'), now: path.join(data, 'backups') },
    ...legacy,
    { kind: 'data', old: path.join(code, 'scripts'), now: data, owns: (name) => name === 'initState.json5' },
    { kind: 'data', old: code, now: data, owns: (name) => name.includes('.backup-v') }, // left by core/migrationRunner.js
    { kind: 'config', old: code, now: data, owns: (name) => configs.includes(name) && name !== DESCRIPTOR },
    { kind: 'config', old: code, now: data, owns: (name) => name === DESCRIPTOR },
  ];
}

/**
 * The files a plugin has on one side, `'old'` or `'now'`, with their place on both.
 * @returns {Array<{plugin: string, kind: 'data'|'config', old: string, now: string, outside: boolean, database?: string}>}
 */
function filesOn(side, root, plugin, settings) {
  const files = placesOf(root, plugin, settings).flatMap(({ kind, old, now, owns, database }) => {
    const folder = { old, now }[side];
    const names = owns ? namesIn(folder).filter((name) => owns(name) && isFile(path.join(folder, name))) : filesUnder(folder);
    const outside = names.length > 0 && isOutside(root, old);
    return names.map((name) => ({ plugin, kind, database, outside, old: path.join(old, name), now: path.join(now, name) }));
  });
  // With two possible old folders, a file of the new place goes back to the first: the one
  // in the settings. If that is the new place itself, the file has nowhere to go.
  return [...new Map(files.map((file) => [file[side], file]).reverse()).values()].reverse().filter(({ old, now }) => old !== now);
}

// ── What to do with each file ────────────────────────────────────────────────

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The values somebody could have chosen, or `null` if the file cannot be read. */
function choicesIn(file, plugin) {
  let values;
  try { values = loadJson5(file); } catch (_) { return null; }
  if (!isObject(values)) return { version: 0, values };
  const version = Number(values.schemaVersion) || 0;
  for (const key of WRITTEN_BY_THE_BOOT) delete values[key];
  for (const { setting } of LEGACY_PATHS[plugin] || []) if (setting && isObject(values.custom)) delete values.custom[setting];
  return { version, values };
}

/**
 * Whether a copy only repeats the `.default`: nobody has touched it. A copy born from the
 * default of an OLDER version may lack the keys added since; in one of the same version a
 * missing key was taken away by somebody.
 */
function repeats(copy, shipped, mayLackKeys) {
  if (!isObject(copy) || !isObject(shipped)) return isDeepStrictEqual(copy, shipped);
  if (!mayLackKeys && Object.keys(copy).length !== Object.keys(shipped).length) return false;
  return Object.keys(copy).every((key) => Object.hasOwn(shipped, key) && repeats(copy[key], shipped[key], mayLackKeys));
}

/**
 * Two copies of the same file (D5 of the implementation plan).
 * @returns {'finish'|'keep-data'|'keep-plugin'|'conflict'}
 */
function choose(root, { plugin, kind, old, now }) {
  if (sameContent(old, now)) return 'finish'; // a copy across disks, interrupted before its last step
  if (kind === 'data') return 'keep-data';

  const [mine, inUse] = [old, now].map((file) => choicesIn(file, plugin));
  const shipped = choicesIn(path.join(codeOf(root, plugin), path.basename(old).replace(/\.json5$/, DEFAULT_SUFFIX)), plugin);
  const untouched = (copy) => copy && shipped && repeats(copy.values, shipped.values, copy.version < shipped.version);
  if (mine && inUse && isDeepStrictEqual(mine.values, inUse.values)) return 'keep-data';
  if (untouched(mine)) return 'keep-data';
  if (untouched(inUse)) return 'keep-plugin';
  return 'conflict';
}

/**
 * The files of a SQLite database are one thing: a `-wal` beside another `x.db` destroys it.
 * So they go together, unless this is a move that was interrupted half way.
 */
function decideDatabase(root, files) {
  const { plugin, database, old, now } = files[0];
  const [oldMain, main] = [old, now].map((file) => path.join(path.dirname(file), `${database}.db`));
  if (!fs.existsSync(main)) return files.map((file) => (fs.existsSync(file.now) ? 'keep-plugin' : 'move'));

  const interrupted = livesInTheOldPlace(root, plugin) && (!fs.existsSync(oldMain) || sameContent(oldMain, main));
  if (!interrupted) return files.map(() => 'keep-data');
  return files.map((file) => (fs.existsSync(file.now) ? choose(root, file) : 'move'));
}

/**
 * Every file still in the old place, with its decision:
 *   'nothing'      the two places are the same folder, or it is not ours
 *   'copy'         outside the project: the original stays there. Once: nobody writes there
 *                  any more, and what is deleted from `/data` must not come back
 *   'move'         the normal case
 *   'finish'       the new place already has it: only the original has to go
 *   'keep-data'    another copy is in use: this one is set aside
 *   'keep-plugin'  this one goes in use, the other is set aside
 *   'conflict'     nobody can choose but a person
 */
function decisionsFor(root, plugin) {
  const files = filesOn('old', root, plugin);
  const databases = new Map(); // folder → its files
  for (const file of files.filter(({ database }) => database)) {
    const folder = path.dirname(file.old);
    databases.set(folder, [...(databases.get(folder) || []), file]);
  }
  const decided = new Map([...databases.values()].flatMap((group) => decideDatabase(root, group).map((decision, i) => [group[i], decision])));

  // Two old folders can want the same place: the first one has it, that of the settings in
  // use. A database is one place with all its files.
  const taken = new Map(); // place → the folder that has it
  return files.map((file) => {
    const { old, now, outside, database } = file;
    const [place, from] = [database ? path.dirname(now) : now, path.dirname(old)];
    const exists = fs.existsSync(now);
    let decision;
    if (exists && sameFile(old, now)) decision = 'nothing';
    else if (taken.has(place) && taken.get(place) !== from) decision = 'keep-data';
    else if (decided.has(file)) decision = decided.get(file);
    else decision = exists ? choose(root, file) : 'move';
    if (outside && decision !== 'nothing') decision = decision === 'move' && livesInTheOldPlace(root, plugin) ? 'copy' : 'nothing';
    if (decision !== 'nothing' && !taken.has(place)) taken.set(place, from);
    return { ...file, decision };
  });
}

/** The steps of core/safeFileMove.js that carry out a decision. */
function stepsFor({ old, now, decision }, setAside) {
  switch (decision) {
    case 'move': return [{ from: old, to: now }];
    case 'copy': return [{ from: old, to: now, copy: true }];
    case 'finish': return [{ from: old, to: now, same: true }];
    case 'keep-data': return [{ from: old, to: setAside(old) }];
    case 'keep-plugin': return [{ from: now, to: setAside(now) }, { from: old, to: now }];
    default: return [];
  }
}

// ── The archive of a run ─────────────────────────────────────────────────────

/** Where a run leaves its notes and the copies it sets aside. */
function newArchive(root) {
  const folder = path.join(root, ARCHIVE, new Date().toISOString().replace(/[:.]/g, '-'));
  const relative = (file) => path.relative(root, file);
  return {
    folder,
    relative,
    setAside: (file) => path.join(folder, 'discarded', relative(file)),
    writeDown: (files, settings, complete) => {
      createPrivate(folder);
      return saveJson5(path.join(folder, JOURNAL), {
        schemaVersion: 1,
        complete,
        files: files.map(({ old, now, decision }) => ({ from: relative(old), to: relative(now), decision })),
        settings: settings.map(({ plugin, file, key, value }) => ({ plugin, file: relative(file), key: `custom.${key}`, value })),
      });
    },
    /** The configurations as they are: small, unlike the data. */
    copyConfigs: (files) => {
      for (const file of files.filter(({ kind }) => kind === 'config').flatMap(({ old, now }) => [old, now]).filter(isFile)) {
        const copy = path.join(folder, 'before', relative(file));
        createPrivate(path.dirname(copy));
        fs.copyFileSync(file, copy);
      }
    },
  };
}

/** Removes what is empty in a folder, then the folder and its parents: never `plugins/<x>`, nor `data`, nor through a link that leads outside. */
function removeEmptyFolders(root, folder) {
  const removable = (dir) => /^data[\\/]./.test(path.relative(root, dir))
    || (/^plugins[\\/][^\\/]+[\\/]./.test(path.relative(root, dir)) && !isOutside(root, dir));
  const empty = (dir) => {
    for (const name of namesIn(dir)) if (isFolder(path.join(dir, name))) empty(path.join(dir, name));
    try {
      const names = fs.readdirSync(dir);
      if (names.every(isPartial)) for (const name of names) fs.unlinkSync(path.join(dir, name));
      fs.rmdirSync(dir);
      return true;
    } catch (_) { return false; }
  };
  try {
    for (let dir = folder; removable(dir) && empty(dir); dir = path.dirname(dir));
  } catch (_) { /* tidying up is never a reason to fail */ }
}

/** Half a copy that an interruption left, on either side: it may hold password hashes. */
function dropPartials(root, plugin) {
  try {
    for (const folder of new Set(placesOf(root, plugin).flatMap(({ old, now }) => (isOutside(root, old) ? [now] : [old, now])))) {
      if (!isFolder(folder)) continue;
      for (const name of fs.readdirSync(folder).filter(isPartial)) fs.rmSync(path.join(folder, name), { force: true });
    }
  } catch (_) { /* whoever needs these folders right after will say what is wrong with them */ }
}

/** What remains in the old folders of data, inside `plugins/`: the plugin does not recognise it. */
function leftBehind(root, plugin) {
  const code = codeOf(root, plugin);
  // Links followed: a `data/` that leads to `/data/<plugin>/` holds the files in use.
  const inside = (dir) => { try { return fs.realpathSync(dir).startsWith(fs.realpathSync(code) + path.sep); } catch (_) { return false; } };
  const folders = placesOf(root, plugin).map(({ old }) => old).filter((old) => old !== path.join(code, 'scripts') && inside(old));
  const under = (dir) => namesIn(dir).filter((name) => !STAYS.has(name)).flatMap((name) => (isFolder(path.join(dir, name)) ? under(path.join(dir, name)) : [path.join(dir, name)]));
  try { return [...new Set(folders.flatMap(under))]; } catch (err) { return [err.path || code]; }
}

// ── After a failure ──────────────────────────────────────────────────────────

/** Whether a configuration that the plugin ships with its `.default` is not among its code. */
function lacksConfigs(root, plugin) {
  const code = codeOf(root, plugin);
  return fs.readdirSync(code).some((name) => name.endsWith(DEFAULT_SUFFIX) && !isFile(path.join(code, name.replace(DEFAULT_SUFFIX, '.json5'))));
}

/**
 * Nothing could be moved, so every plugin that still lives in the old place must find all
 * its files there, also those that an earlier, interrupted boot had already moved.
 *
 * @returns {Map<string, string[]>} the plugins whose files could not be brought together
 */
function bringTogether(root, plugins) {
  const split = new Map();
  for (const plugin of plugins) {
    const old = livesInTheOldPlace(root, plugin);
    try {
      // Interrupted after a copy across disks, before its original was gone: as soon as
      // the original changes, the two would look like two versions.
      if (old) {
        for (const file of filesOn('now', root, plugin)) {
          if (!file.outside && isFile(file.old) && !sameFile(file.old, file.now) && sameContent(file.old, file.now)) fs.unlinkSync(file.now);
        }
      }
      const missing = () => filesOn(old ? 'now' : 'old', root, plugin)
        .filter((file) => !file.outside && !fs.existsSync(old ? file.old : file.now) && (old || file.kind === 'config'));
      if (old) {
        const back = missing().map((file) => ({ from: file.now, to: file.old }));
        try {
          assertPossible(back);
          moveAll(back);
        } catch (_) { /* what is still missing is found right below */ }
        for (const { from } of back) removeEmptyFolders(root, path.dirname(from));
      }
      const left = missing().map((file) => (old ? file.now : file.old));
      if (left.length > 0) split.set(plugin, left);
    } catch (err) {
      // Nobody can look into its new folder, and here something is missing: it may be
      // there. Otherwise its own files are wrong, and pluginSys will say it.
      if (old && err.code && lacksConfigs(root, plugin)) split.set(plugin, [err.path || dataFolderOf(codeOf(root, plugin))]);
    }
  }
  return split;
}

/**
 * Started with sudo: new folders take the owner of the one that contains them. If it is
 * not the owner of the files, afterwards the service could not open its own data.
 */
function assertSameOwner(root, steps) {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return;
  for (const { from, to } of steps) {
    const { uid: owner } = fs.statSync(from);
    let folder = path.dirname(to);
    while (!fs.existsSync(folder)) folder = path.dirname(folder);
    const { uid } = fs.statSync(folder);
    if (owner === 0 || owner === uid) continue;
    const top = path.join(root, path.relative(root, folder).split(path.sep)[0]);
    throw new Error(`${path.relative(root, folder) || root} è dell'utente ${uid}, ma i file da spostare sono dell'utente ${owner}, che poi non potrebbe aprirli. Rimedio: chown -R ${owner} ${top}`);
  }
}

// ── The settings that pointed to the old folders ─────────────────────────────

/** `dataPath` and `SQLitePath` of the plugins that have already moved: they do nothing now. */
function retiredSettings(root, plugins) {
  return plugins.filter((plugin) => (LEGACY_PATHS[plugin] || []).some((r) => r.setting) && !livesInTheOldPlace(root, plugin)).flatMap((plugin) => {
    const data = dataFolderOf(codeOf(root, plugin));
    let custom;
    try { custom = customIn(data); } catch (_) { return []; }
    return LEGACY_PATHS[plugin].filter(({ setting }) => setting && setting in custom)
      .map(({ setting }) => ({ plugin, file: path.join(data, DESCRIPTOR), key: setting, value: custom[setting] }));
  });
}

// ── The whole thing ──────────────────────────────────────────────────────────

/**
 * @param {string} root - The project root.
 * @returns {Promise<{moved: number, plugins: string[], discarded: string[], copied: string[], left: string[], settings: object[], archive: string|null, acrossDisks: boolean,
 *   blocked: Map<string, {copies: Array<{plugin: string, data: string}>, split: string[]}>, skipped: Array<{plugin: string, reason: string}>, failure: Error|null}>}
 *   Paths are relative to the root. `blocked`: plugins that must not start, for the two
 *   copies of a configuration or for files divided between the two places. `skipped`:
 *   plugins left where they are. `failure`: why nothing at all was moved. It never throws.
 */
async function relocatePluginData(root) {
  const result = { moved: 0, plugins: [], discarded: [], copied: [], left: [], settings: [], archive: null, acrossDisks: false, blocked: new Map(), skipped: [], failure: null };
  const archive = newArchive(root);
  const { relative } = archive;
  const plugins = followers(root);

  const files = [];
  const claimed = new Set(); // two plugins whose settings lead to the same folder: the first one has it
  for (const plugin of plugins) {
    try {
      dropPartials(root, plugin);
      const own = decisionsFor(root, plugin).filter(({ old }) => !claimed.has(old));
      for (const { old } of own) claimed.add(old);
      const copies = own.filter(({ decision }) => decision === 'conflict').map(({ old, now }) => ({ plugin: relative(old), data: relative(now) }));
      if (copies.length > 0) result.blocked.set(plugin, { copies, split: [] });
      else files.push(...own.filter(({ decision }) => decision !== 'nothing'));
    } catch (err) {
      // An unreadable descriptor may name a folder of data, and a folder without
      // permissions may be full: this plugin stays where it is, the others move.
      result.skipped.push({ plugin, reason: err.message });
    }
  }

  const steps = files.flatMap((file) => stepsFor(file, archive.setAside));
  if (steps.length > 0) {
    // Before, not after: across disks it can take minutes, and a silent boot gets killed.
    console.log(`[RELOCATE] sposto ${steps.length} file dei plugin in /data/<plugin>/: non interrompere l'avvio`);
    try {
      assertSameOwner(root, steps);
      assertPossible(steps);
      await archive.writeDown(files, [], false);
      archive.copyConfigs(files);
      moveAll(steps);
    } catch (err) {
      result.failure = err;
      // With files that could not go back, the copies are the safety net: they stay.
      if (!err.notUndone || err.notUndone.length === 0) {
        try { fs.rmSync(archive.folder, { recursive: true, force: true }); } catch (_) { /* only notes, of something that did not happen */ }
      }
      for (const { to } of [...steps, { to: archive.folder }]) removeEmptyFolders(root, path.dirname(to));
    }
  }
  if (steps.length > 0 && !result.failure) {
    result.archive = relative(archive.folder);
    result.moved = files.filter(({ decision }) => ['move', 'finish', 'keep-plugin'].includes(decision)).length;
    result.plugins = [...new Set(files.map(({ plugin }) => plugin))];
    result.discarded = steps.filter(({ to }) => to.startsWith(archive.folder + path.sep)).map(({ to }) => relative(to));
    result.copied = files.filter(({ decision }) => decision === 'copy').map(({ old }) => old);
    result.acrossDisks = fs.statSync(path.join(root, 'plugins')).dev !== fs.statSync(path.join(root, 'data')).dev;
    for (const plugin of result.plugins) for (const { old } of placesOf(root, plugin)) removeEmptyFolders(root, old);
    result.left = result.plugins.flatMap((plugin) => leftBehind(root, plugin)).map(relative);
  }
  if (result.failure || result.skipped.length > 0) {
    for (const [plugin, split] of bringTogether(root, plugins)) {
      result.blocked.set(plugin, { copies: [], ...result.blocked.get(plugin), split: split.map(relative) });
    }
  }

  try {
    // The notes first, then the settings go: their value must not exist only in memory.
    result.settings = retiredSettings(root, plugins);
    if (result.archive || result.settings.length > 0) {
      await archive.writeDown(result.archive ? files : [], result.settings, true);
      result.archive = relative(archive.folder);
    }
    for (const { file, key } of result.settings) await removeJson5Key(file, ['custom', key]);
  } catch (err) {
    console.warn(`[RELOCATE] ${err.message}`); // the files are in place: only the notes are missing
  }
  report(result);
  return result;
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
  if (!usesDataFolder(codeOf(root, plugin))) throw new Error(`${plugin} non segue lo standard /data (usesDataFolder): la sua configurazione è quella in plugins/${plugin}/, e non c'è niente da scegliere`);
  const { relative, setAside, writeDown } = newArchive(root);
  const conflicts = decisionsFor(root, plugin).filter(({ decision }) => decision === 'conflict');
  if (conflicts.length === 0) return [];

  const steps = conflicts.map(({ old, now }) => (side === 'data' ? old : now)).map((loser) => ({ from: loser, to: setAside(loser) }));
  assertPossible(steps);
  await writeDown(conflicts.map((file) => ({ ...file, decision: `keep-${side}` })), [], true);
  moveAll(steps);
  return steps.map(({ to }) => relative(to));
}

// ── The way back ─────────────────────────────────────────────────────────────

/** The last value of the settings that were taken away from a plugin, from the registers. */
function recordedSettings(root, plugin) {
  const settings = {};
  for (const run of namesIn(path.join(root, ARCHIVE)).sort()) {
    let entries;
    try { entries = loadJson5(path.join(root, ARCHIVE, run, JOURNAL)).settings || []; } catch (_) { continue; }
    for (const entry of entries.filter((e) => e.plugin === plugin)) settings[entry.key.replace(/^custom\./, '')] = { value: entry.value, run };
  }
  return settings;
}

/**
 * Puts back in the descriptor what had been taken away. If nobody has touched the file
 * since, it becomes again exactly what it was.
 */
async function restoreSettings(root, plugin, settings) {
  const file = path.join(dataFolderOf(codeOf(root, plugin)), DESCRIPTOR);
  for (const [key, { value, run }] of Object.entries(settings)) {
    const original = path.join(root, ARCHIVE, run, 'before', path.relative(root, path.join(codeOf(root, plugin), DESCRIPTOR)));
    if (isFile(original)) {
      const trial = `${original}.trial`;
      fs.copyFileSync(original, trial);
      await removeJson5Key(trial, ['custom', key]);
      const untouched = sameContent(trial, file);
      fs.unlinkSync(trial);
      if (untouched) {
        fs.copyFileSync(original, `${file}.tmp`);
        fs.renameSync(`${file}.tmp`, file);
        continue;
      }
    }
    await setJson5Key(file, ['custom', key], value);
  }
}

/**
 * For whoever returns to a version that does not know `/data` (`npm run update -- --tag
 * <old>`): the files go back to where that version looks for them, or it would create
 * empty accounts. The CMS must be stopped.
 *
 * It throws if it is not possible, and then everything is where it was. What the old
 * version has no place for — it did not exist — stays in `/data`.
 *
 * @param {string} root
 * @param {string[]} [plugins] - default: all those that follow the standard
 * @returns {Promise<{moved: number, plugins: string[], discarded: string[], left: string[], archive: string|null}>}
 *   `discarded`: copies that were in the old place, and are not the ones in use.
 *   `left`: files that stay in `/data`, because their old folder is outside the project
 */
async function goBack(root, plugins = followers(root)) {
  const archive = newArchive(root);
  const { relative } = archive;
  // A boot interrupted half way: these plugins still live in the old place, but some of
  // their files had already left it.
  const split = bringTogether(root, plugins.filter((plugin) => livesInTheOldPlace(root, plugin)));
  if (split.size > 0) throw new Error(`questi file non si possono riunire agli altri del loro plugin: ${[...split.values()].flat().map(relative).join(', ')}`);

  const moving = plugins.filter((plugin) => !livesInTheOldPlace(root, plugin));
  const settings = new Map(moving.map((plugin) => [plugin, recordedSettings(root, plugin)]));
  const valuesOf = (plugin) => Object.fromEntries(Object.entries(settings.get(plugin)).map(([key, { value }]) => [key, value]));

  const all = moving.flatMap((plugin) => filesOn('now', root, plugin, valuesOf(plugin))).filter(({ old, now }) => !(fs.existsSync(old) && sameFile(old, now)));
  const left = all.filter(({ outside }) => outside).map(({ now }) => relative(now));
  const files = all.filter(({ outside }) => !outside).map((file) => ({ ...file, decision: 'back' }));
  if (files.length === 0) return { moved: 0, plugins: [], discarded: [], left, archive: null };

  const steps = files.flatMap(({ old, now }) => [...(fs.existsSync(old) ? [{ from: old, to: archive.setAside(old) }] : []), { from: now, to: old }]);
  assertPossible(steps);
  await archive.writeDown(files, [], false);
  archive.copyConfigs(files);
  // First the settings: interrupted here, the next boot takes them away again.
  for (const plugin of moving) if (isFile(path.join(dataFolderOf(codeOf(root, plugin)), DESCRIPTOR))) await restoreSettings(root, plugin, settings.get(plugin));
  moveAll(steps);
  for (const { from } of steps) removeEmptyFolders(root, path.dirname(from));
  await archive.writeDown(files, [], true);
  return {
    moved: files.length,
    plugins: [...new Set(files.map(({ plugin }) => plugin))],
    discarded: steps.filter(({ to }) => to.startsWith(archive.folder + path.sep)).map(({ to }) => relative(to)),
    left,
    archive: relative(archive.folder),
  };
}

/**
 * Before a snapshot of the project is put back over it. For every plugin the snapshot has
 * the files on one side; those on the OTHER side, of another moment, would be found next
 * to them by the following boot: two copies that somebody changed, and a CMS that does
 * not start. They are set aside.
 *
 * @param {string} root
 * @param {string} snapshot - its folder, with the structure of the project
 * @returns {Promise<string[]>} what was set aside, relative to the root
 */
async function makeRoomFor(root, snapshot) {
  const archive = newArchive(root);
  const files = namesIn(path.join(snapshot, 'plugins')).filter((plugin) => isFolder(codeOf(root, plugin))).flatMap((plugin) => {
    if (isFile(path.join(snapshot, 'data', plugin, DESCRIPTOR))) return filesOn('old', root, plugin).map((file) => ({ ...file, loser: file.old }));
    if (isFile(path.join(snapshot, 'plugins', plugin, DESCRIPTOR))) return filesOn('now', root, plugin).map((file) => ({ ...file, loser: file.now }));
    return [];
  }).filter(({ outside }) => !outside);
  if (files.length === 0) return [];

  const steps = files.map(({ loser }) => ({ from: loser, to: archive.setAside(loser) }));
  assertPossible(steps);
  await archive.writeDown(files.map((file) => ({ ...file, decision: 'restore' })), [], true);
  moveAll(steps);
  for (const { from } of steps) removeEmptyFolders(root, path.dirname(from));
  return steps.map(({ to }) => archive.relative(to));
}

// ── What it says ─────────────────────────────────────────────────────────────

function box(print, lines) {
  const line = `[RELOCATE] ${'═'.repeat(58)}`;
  print(['', line, ...lines.map((l) => `[RELOCATE]  ${l}`.trimEnd()), line, ''].join('\n'));
}

const list = (title, items) => (items.length > 0 ? [title, ...items.map((item) => `  • ${item}`)] : []);

function report({ moved, plugins, discarded, copied, left, settings, archive, acrossDisks, blocked, skipped, failure }) {
  if (failure) {
    const stuck = failure.notUndone || [];
    box(console.warn, [
      '⚠  I FILE DEI PLUGIN NON SONO STATI SPOSTATI in /data/<plugin>/',
      '',
      `Motivo: ${failure.message}`,
      ...list('Questi sono rimasti nel posto nuovo, e non è stato possibile riportarli indietro:', stuck),
      ...(stuck.length === 0 && blocked.size === 0 ? ['Nulla è cambiato: il CMS funziona con i file dove stavano.'] : []),
      '',
      'Rimedi tipici: permessi (chown/chmod), spazio su disco, ReadWritePaths= di systemd.',
      'Si riprova da solo a ogni avvio.',
    ]);
  } else if (plugins.length > 0) {
    box(console.log, [
      `📦  ${moved} file di ${plugins.length} plugin spostati in /data/<plugin>/`,
      '',
      `Registro, e configurazioni com'erano: ${archive}/`,
      ...(acrossDisks ? ['⚠  data/ è su un altro disco rispetto a plugins/. In un container dev\'essere un', '   volume, o questi file spariscono insieme a lui.'] : []),
      ...list('Copie doppie, non usate e conservate:', discarded),
      ...list('Copiati da cartelle fuori dal progetto, dove gli originali restano:', copied),
      ...list('Rimasti dove erano, perché il plugin non li riconosce:', left),
      ...list('Impostazioni che non servono più, tolte:', settings.map(({ plugin, key, value }) => `${plugin}: ${key} (era ${JSON.stringify(value)})`)),
    ]);
  }
  for (const { plugin, reason } of skipped) console.warn(`[RELOCATE] "${plugin}" resta in plugins/: ${reason}`);

  for (const [plugin, { copies, split }] of blocked) {
    if (copies.length > 0) {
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
    if (split.length > 0) {
      box(console.error, [
        `🔴  "${plugin}" È FERMO: i suoi file sono divisi fra plugins/ e /data/`,
        '',
        ...list('Questi non è stato possibile riunirli agli altri:', split),
        '',
        'Uno spostamento si è interrotto e non si riesce a completarlo né ad annullarlo.',
        'Non è andato perso nulla: risolvi il problema indicato sopra e riavvia.',
      ]);
    }
  }
}

module.exports = relocatePluginData;
module.exports.keepCopies = keepCopies;
module.exports.goBack = goBack;
module.exports.makeRoomFor = makeRoomFor;
