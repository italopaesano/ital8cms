/**
 * Preloaded with `node --require` into a REAL server (see trialSite.js): writes down
 * every access to something inside `plugins/` that is not part of the code, and every
 * plugin that opens a file in the data folder of ANOTHER one (`foreign`).
 *
 * `plugins/<name>/` holds only code, so with the standard in force nobody has a reason to
 * look for anything else there. Listing the files afterwards would show who WRITES in the
 * wrong place, but not who READS: a forgotten read finds nothing, falls back to a default
 * and says nothing. Here it leaves a line, with the chain of callers.
 *
 * Environment:
 *   PLUGIN_FILES_SHIPPED  JSON file: the paths that belong to the code, relative to the root
 *   PLUGIN_FILES_LOG      where to append one JSON line per access { op, file, by, foreign }
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');

const ROOT = process.cwd();
const PLUGINS = path.join(ROOT, 'plugins') + path.sep;
const DATA = path.join(ROOT, 'data') + path.sep;
const SHIPPED = new Set(JSON.parse(fs.readFileSync(process.env.PLUGIN_FILES_SHIPPED, 'utf8')));
const append = fs.appendFileSync;
const seen = new Set();

// The two modules whose job is to look in the old place.
const ALLOWED_CALLERS = /^core\/(pluginDataFolder|relocatePluginData)\.js:/;

// Operations whose first argument is a path; the second one too, for those in TWO_PATHS.
const OPERATIONS = [
  'access', 'appendFile', 'chmod', 'copyFile', 'cp', 'exists', 'lstat', 'mkdir', 'open', 'opendir',
  'readFile', 'readdir', 'readlink', 'rename', 'rm', 'rmdir', 'stat', 'symlink', 'truncate',
  'unlink', 'utimes', 'writeFile',
];
const TWO_PATHS = new Set(['copyFile', 'cp', 'rename', 'symlink']);

function projectFrames() {
  const { stackTraceLimit } = Error;
  Error.stackTraceLimit = 40;
  const { stack } = new Error();
  Error.stackTraceLimit = stackTraceLimit;
  return stack.split('\n')
    .map((line) => /\(?((?:file:\/\/)?\/[^()]+):(\d+):\d+\)?$/.exec(line))
    .filter((m) => m && m[1].startsWith(ROOT + path.sep) && m[1] !== __filename && !m[1].includes('/node_modules/'))
    .map((m) => `${path.relative(ROOT, m[1])}:${m[2]}`);
}

/** The plugin that is opening a file, if it is not its owner nor passes through what the owner offers. */
function strangerTo(file, by) {
  const owner = file.split(path.sep)[1];
  const first = by.findIndex((frame) => frame.startsWith('plugins/'));
  if (first < 0 || by.slice(0, first).some((frame) => frame.startsWith('core/configStore.js:'))) return null;
  const plugin = by[first].split('/')[1];
  return plugin === owner ? null : plugin;
}

function note(op, target) {
  if (typeof target !== 'string' && !(target instanceof URL) && !Buffer.isBuffer(target)) return;
  const full = path.resolve(target instanceof URL ? fileURLToPath(target) : String(target));
  const inData = full.startsWith(DATA);
  if (!inData && (!full.startsWith(PLUGINS) || /\/node_modules(\/|$)/.test(full))) return;
  const file = path.relative(ROOT, full);
  if (SHIPPED.has(file)) return;

  const by = projectFrames();
  const foreign = inData ? strangerTo(file, by) : null;
  if (inData ? !foreign : by.length && ALLOWED_CALLERS.test(by[0])) return;
  const line = JSON.stringify({ op, file, by: by.slice(0, 4), foreign });
  if (seen.has(line)) return;
  seen.add(line);
  append(process.env.PLUGIN_FILES_LOG, `${line}\n`);
}

function wrap(owner, name, op) {
  const original = owner[name];
  if (typeof original !== 'function') return;
  // `Object.assign` keeps what hangs from the original (e.g. the promisified `fs.exists`).
  owner[name] = Object.assign(function recorded(...args) {
    note(op, args[0]);
    if (TWO_PATHS.has(op)) note(op, args[1]);
    return original.apply(this, args);
  }, original);
}

for (const op of OPERATIONS) {
  wrap(fs, op, op);
  wrap(fs, `${op}Sync`, op);
  wrap(fs.promises, op, op);
}
for (const op of ['createReadStream', 'createWriteStream', 'watch', 'watchFile']) wrap(fs, op, op);
