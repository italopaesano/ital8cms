/**
 * pluginDataFolder — where the live files of a plugin are.
 *
 * A plugin's folder (`plugins/<name>/`) holds only code. Everything that is born
 * or changes on the spot — live configs, logs, counters, databases — belongs to
 * `/data/<name>/`. This module is the ONLY place that knows how to go from one to
 * the other: nobody builds that path by hand.
 * → docs/decisions/plugin-data-folder.it.md
 *
 * ─── WHERE THE FILES SHOULD BE vs WHERE THEY ARE ────────────────────────────
 * `usesDataFolder: true` in `pluginDescription.json5` says where the files SHOULD
 * be. It is not enough: right after an update the flag is already there while the
 * files are still in the old place, and they stay there if moving them fails.
 * Answering `/data` in that window would make the CMS regenerate an EMPTY
 * `userAccount.json5` there, and nobody could log in any more.
 *
 * So the answer follows the live descriptor (`pluginConfig.json5`), which
 * `core/relocatePluginData.js` moves LAST:
 *
 *   flag      live descriptor             answer
 *   -------   -------------------------   -------------------------------------
 *   missing   anywhere                    plugins/<name>/
 *   true      only in the old place       plugins/<name>/   not moved yet
 *   true      in the new place            /data/<name>/
 *   true      in neither, but other live  plugins/<name>/   not moved yet
 *             configs in the old place
 *   true      in neither, nothing old     /data/<name>/     fresh installation
 *
 * A standalone module, not a `pluginSys` method: 14 plugins read their own config
 * at `require` time, before `pluginSys` can hand them anything; the wizard and the
 * CLI have no `pluginSys` at all.
 *
 * Nothing is cached: the position of the descriptor changes during the boot.
 *
 * API:
 *   getPluginDataFolder(pathPluginFolder)              → where the live files ARE
 *   getPluginDataFolder.usesDataFolder(pathPluginFolder) → does it follow the standard?
 *   getPluginDataFolder.dataFolderOf(pathPluginFolder)   → where they SHOULD be
 *   getPluginDataFolder.otherFolderOf(pathPluginFolder)  → the place NOT in use, or null
 *   getPluginDataFolder.ensure(pathPluginFolder)         → same as the first, creating it
 *   getPluginDataFolder.strayCopyOf(pathPluginFolder, file) → the file, if it is ONLY in the other place
 *   getPluginDataFolder.createPrivate(folder)            → creates a folder only its owner can open
 *   getPluginDataFolder.isPluginName(name)               → is a folder of `/data` one of a plugin?
 *
 * Only a folder inside `plugins/` is a plugin. Themes use the same config modules, and
 * for them every answer is their own folder — also for a theme that ships a
 * `pluginDescription.json5`: believing it, installing a theme named like a plugin would
 * have replaced that plugin's data.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const loadJson5 = require('./loadJson5');

const PLUGINS_ROOT_NAME = 'plugins';
const DATA_ROOT_NAME = 'data';
const DESCRIPTION_FILE = 'pluginDescription.json5';
const LIVE_DESCRIPTOR = 'pluginConfig.json5';
const DEFAULT_SUFFIX = '.default.json5';

// A folder inside `plugins/` that has a description.
function isPlugin(pathPluginFolder) {
  return path.basename(path.dirname(path.resolve(pathPluginFolder))) === PLUGINS_ROOT_NAME
    && fs.existsSync(path.join(pathPluginFolder, DESCRIPTION_FILE));
}

/**
 * Whether the plugin declares that it follows the standard.
 *
 * Only a literal `true` counts. A MISSING description means "no"; an UNREADABLE one
 * throws: falling back to the old place would look for the files where they no longer
 * are.
 *
 * @param {string} pathPluginFolder
 * @returns {boolean}
 * @throws {Error} if `pluginDescription.json5` exists but cannot be parsed.
 */
function usesDataFolder(pathPluginFolder) {
  if (!isPlugin(pathPluginFolder)) return false;
  const description = loadJson5(path.join(pathPluginFolder, DESCRIPTION_FILE));
  return !!description && description.usesDataFolder === true;
}

/**
 * The folder the standard assigns to a plugin, whether or not it is in use yet.
 * The project root is two levels above the plugin folder.
 *
 * @param {string} pathPluginFolder
 * @returns {string} absolute path of `<root>/data/<name>`
 */
function dataFolderOf(pathPluginFolder) {
  const folder = path.resolve(pathPluginFolder);
  return path.join(folder, '..', '..', DATA_ROOT_NAME, path.basename(folder));
}

// Live configs still in the old place: the descriptor, or files that have their
// `.default` beside. (A third-party plugin may not ship `pluginConfig.default.json5`.)
function hasLiveConfigs(pathPluginFolder) {
  let names;
  try { names = fs.readdirSync(pathPluginFolder); } catch (_) { return false; }
  const present = new Set(names);
  return present.has(LIVE_DESCRIPTOR) || names.some((name) => name.endsWith(DEFAULT_SUFFIX)
    && present.has(name.slice(0, -DEFAULT_SUFFIX.length) + '.json5'));
}

/**
 * Where the live files of a plugin are right now (see the table above).
 *
 * @param {string} pathPluginFolder - The plugin's CODE folder, `plugins/<name>`.
 * @returns {string} The folder to read and write live files in. An argument that
 *   is not a string is returned as it is: callers that receive no folder keep
 *   failing — or falling back — exactly where they did.
 */
function getPluginDataFolder(pathPluginFolder) {
  if (typeof pathPluginFolder !== 'string' || pathPluginFolder === '') return pathPluginFolder;
  if (!usesDataFolder(pathPluginFolder)) return pathPluginFolder;

  const dataFolder = dataFolderOf(pathPluginFolder);
  if (fs.existsSync(path.join(dataFolder, LIVE_DESCRIPTOR))) return dataFolder;
  return hasLiveConfigs(pathPluginFolder) ? pathPluginFolder : dataFolder;
}

/**
 * The place a plugin is NOT using: the data folder while it still lives in the old
 * place (or has no flag), its code folder once it has moved.
 *
 * It exists for one rule: a live config is never regenerated from its `.default`
 * while a copy of it exists in the other place. It holds in both directions, so
 * also when a plugin goes back to a version without the flag.
 *
 * @param {string} pathPluginFolder
 * @returns {string|null} `null` for a folder that is not a plugin (a theme).
 */
function otherFolderOf(pathPluginFolder) {
  if (!isPlugin(pathPluginFolder)) return null;
  const dataFolder = dataFolderOf(pathPluginFolder);
  return getPluginDataFolder(pathPluginFolder) === dataFolder ? pathPluginFolder : dataFolder;
}

/**
 * A live file that is missing from the place in use and exists in the other one: what an
 * interrupted move leaves behind. Whoever is about to CREATE a live file asks first,
 * because a second copy would hide the real one.
 *
 * @param {string} pathPluginFolder
 * @param {string} fileName - Relative to the data folder, e.g. `userAccount.json5`
 * @returns {string|null} The path of the stray copy, or `null`.
 * @throws {Error} if nobody can look there: « I cannot tell » is not « there is none ».
 */
function strayCopyOf(pathPluginFolder, fileName) {
  const other = otherFolderOf(pathPluginFolder);
  if (!other || fs.existsSync(path.join(getPluginDataFolder(pathPluginFolder), fileName))) return null;
  const copy = path.join(other, fileName);
  return fs.statSync(copy, { throwIfNoEntry: false }) ? copy : null;
}

/**
 * Creates a folder, and the missing ones above it, that only its owner can open: password
 * hashes and private settings go there. An existing folder is left as it is.
 *
 * Two things come from the folder that contains them. The owner, when the CMS is started
 * with `sudo`: it would leave folders of root, that the service could not even enter
 * afterwards. And the group, if `data/` is open to one and closed to everybody else:
 * somebody chose it, for the backups for example, and it must be able to go all the way.
 * Only root, or who belongs to that group, can give it a folder: if it is not possible the
 * folder stays closed, and it is said.
 *
 * @param {string} folder
 */
function createPrivate(folder) {
  const first = fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!first) return;
  const { mode, uid, gid } = fs.statSync(path.dirname(first));
  const chosenGroup = path.basename(first) !== DATA_ROOT_NAME && (mode & 0o007) === 0 ? mode & 0o070 : 0;
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  if (!chosenGroup && !asRoot) return;
  for (let dir = path.resolve(folder); dir.length >= path.resolve(first).length; dir = path.dirname(dir)) {
    try {
      fs.chownSync(dir, asRoot ? uid : fs.statSync(dir).uid, gid);
      if (chosenGroup) fs.chmodSync(dir, 0o700 | chosenGroup); // after: changing the group may clear the bits
    } catch (err) {
      if (asRoot) throw err;
      console.warn(`[STORAGE] ⚠  ${dir}: il gruppo ${gid}, che può leggere ${path.dirname(first)}, qui non può entrare. L'utente che esegue il CMS non ne fa parte: ${err.message}`);
    }
  }
}

/**
 * Whether a name in `/data` can be that of a plugin. Those starting with `_` belong to the
 * CMS, and others may belong to the system: `lost+found`, if `/data` is a disk of its own.
 *
 * @param {string} name
 * @returns {boolean}
 */
const isPluginName = (name) => /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name);

/**
 * Like `getPluginDataFolder`, and the folder exists when it returns.
 *
 * @param {string} pathPluginFolder
 * @returns {string}
 */
function ensure(pathPluginFolder) {
  const folder = getPluginDataFolder(pathPluginFolder);
  createPrivate(folder);
  return folder;
}

module.exports = getPluginDataFolder;
module.exports.usesDataFolder = usesDataFolder;
module.exports.dataFolderOf = dataFolderOf;
module.exports.otherFolderOf = otherFolderOf;
module.exports.strayCopyOf = strayCopyOf;
module.exports.ensure = ensure;
module.exports.createPrivate = createPrivate;
module.exports.isPluginName = isPluginName;
