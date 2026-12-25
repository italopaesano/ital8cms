/**
 * configStore — how a plugin lets the others read and change ITS configuration.
 *
 * The admin plugins used to open the files of the service they manage. It worked as
 * long as both agreed on where those files are, on who validates them and on who must
 * reload them afterwards — three things only the owner knows. With this module the
 * owner offers them as functions, and nobody else touches its files
 * (docs/decisions/plugin-data-folder.it.md, rule 5).
 *
 * The owner describes its configurations once:
 *
 *   const configStore = createConfigStore({
 *     getFolder: () => dataFolder,
 *     entries: {
 *       rules:  { file: 'redirectMap.json5', validate, afterSave: reloadRules },
 *       config: { file: 'pluginConfig.json5', key: 'custom', validate: validateConfig, afterSave: reloadConfig },
 *     },
 *   });
 *
 * and shares it (`getObjectToShareToOthersPlugin`). Two kinds of entry:
 *   - without `key`: the WHOLE file as text. What the admin writes is written as it
 *     is, comments included;
 *   - with `key`: only that key, replaced surgically by core/editJson5.js. The rest of
 *     the file keeps values and comments.
 *
 * `save()` always follows the same steps, in this order:
 *   conflict → syntax → validation → backup → atomic write → afterSave
 * A rejected value never reaches the disk, and a saved one is always in force: if
 * `afterSave` cannot apply it, the file of before is put back and the save is refused.
 *
 * Saves on the same store are queued: two of them never interleave between reading,
 * backing up and writing. The queue lives in this process, like
 * core/json5UpdateQueue.js.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const JSON5 = require('json5');
const editJson5 = require('./editJson5');
const safeConfigWrite = require('./safeConfigWrite');

const BACKUP_DIR = 'backups';
const DEFAULT_MAX_BACKUPS = 10;

/** ISO modification time, or null if the file is missing or unreadable. */
function mtimeOf(filePath) {
  try { return fs.statSync(filePath).mtime.toISOString(); } catch (_) { return null; }
}

/**
 * @param {object} params
 * @param {() => string} params.getFolder - Folder of the live files, asked every time:
 *   it is known only after `loadPlugin()`.
 * @param {Object<string, {
 *   file: string,
 *   key?: string,
 *   validate: (value: any) => {valid: boolean, errors: string[], warnings: string[]},
 *   afterSave?: () => any,
 * }>} params.entries
 * @returns {{read: Function, validate: Function, save: Function, listBackups: Function}}
 */
function createConfigStore({ getFolder, entries }) {
  let tail = Promise.resolve();

  function entryOf(name) {
    if (!Object.prototype.hasOwnProperty.call(entries, name)) {
      throw new Error(`configStore: unknown configuration "${name}" (known: ${Object.keys(entries).join(', ')})`);
    }
    return entries[name];
  }

  const fileOf = (entry) => path.join(getFolder(), entry.file);

  /**
   * @param {string} name
   * @returns {{ok: true, content: string, data: any, mtime: string, error?: string}|{ok: false, content: '', error: string, mtime: null}}
   *   `content` is the text of the file, or of the key alone; `data` is the parsed
   *   value. A file that exists but does not parse is still readable as text — it is
   *   the case in which the admin needs the editor most — and `error` says where it is
   *   broken.
   */
  function read(name) {
    const entry = entryOf(name);
    try {
      const filePath = fileOf(entry);
      const text = fs.readFileSync(filePath, 'utf8');
      const mtime = mtimeOf(filePath);
      if (!entry.key) {
        try {
          return { ok: true, content: text, data: JSON5.parse(text), mtime };
        } catch (err) {
          return { ok: true, content: text, data: undefined, mtime, error: `${entry.file}: ${err.message}` };
        }
      }
      const value = JSON5.parse(text)[entry.key];
      return { ok: true, content: JSON.stringify(value === undefined ? {} : value, null, 2), data: value, mtime };
    } catch (err) {
      return { ok: false, content: '', error: `${entry.file}: ${err.message}`, mtime: null };
    }
  }

  // A string is JSON5 text; anything else is already the value (key entries only).
  function parse(entry, payload) {
    if (typeof payload !== 'string') {
      if (entry.key && payload !== undefined) return { ok: true, value: payload };
      return { ok: false, error: 'content (stringa) obbligatorio' };
    }
    try {
      return { ok: true, value: JSON5.parse(payload) };
    } catch (err) {
      return { ok: false, error: `JSON5 non valido: ${err.message}` };
    }
  }

  /**
   * Checks a value without writing it: syntax first, then the owner's validator.
   * @returns {{valid: boolean, errors: string[], warnings: string[]}} plus whatever
   *   else the validator returns.
   */
  function validate(name, payload) {
    const entry = entryOf(name);
    const parsed = parse(entry, payload);
    if (!parsed.ok) return { valid: false, errors: [parsed.error], warnings: [] };
    return entry.validate(parsed.value);
  }

  /** What was written cannot be applied: back to the file, and to the behaviour, of before. */
  async function undo(entry, filePath, before, err) {
    try {
      if (before === null) fs.rmSync(filePath, { force: true });
      else safeConfigWrite.writeAtomic(filePath, before);
    } catch (undoErr) {
      return { ok: false, status: 'write-failed', error: `Il file è stato scritto ma non si può applicare (${err.message}), e non è stato possibile rimettere quello di prima: ${undoErr.message}` };
    }
    try { await entry.afterSave(); } catch (_) { /* it could not be applied before either */ }
    return { ok: false, status: 'not-applied', error: `Non salvato, resta tutto com'era. Non si può applicare: ${err.message}` };
  }

  async function saveNow(name, payload, { maxBackups, knownMtime } = {}) {
    const entry = entryOf(name);
    const filePath = fileOf(entry);

    // First of all: if the file changed under the editor, its text is OLD, and saying
    // that it is valid would only encourage writing it over someone else's change.
    if (typeof knownMtime === 'string' && knownMtime !== '') {
      const currentMtime = mtimeOf(filePath);
      if (currentMtime !== null && currentMtime !== knownMtime) {
        return { ok: false, status: 'conflict', knownMtime, currentMtime,
          error: `il file è cambiato da quando è stato caricato (letto: ${knownMtime}, adesso: ${currentMtime})` };
      }
    }

    if (typeof payload === 'function') {
      const current = read(name);
      if (current.error) return { ok: false, status: 'write-failed', error: current.error };
      payload = payload(current.data === undefined ? {} : current.data);
    }
    const parsed = parse(entry, payload);
    if (!parsed.ok) return { ok: false, status: 'syntax', error: parsed.error };

    const verdict = entry.validate(parsed.value);
    if (!verdict.valid) {
      return { ok: false, status: 'invalid', errors: verdict.errors || [], warnings: verdict.warnings || [] };
    }

    // Fail-soft, and said to whoever saves: refusing an urgent fix because the broken
    // version cannot be archived would be the worst of the two, but the safety net is
    // missing and nobody else would tell.
    const warnings = [...(verdict.warnings || [])];
    let backup = null;
    let backupError = null;
    try {
      backup = safeConfigWrite.backup(filePath, path.join(getFolder(), BACKUP_DIR),
        Number.isFinite(maxBackups) && maxBackups > 0 ? maxBackups : DEFAULT_MAX_BACKUPS);
    } catch (err) {
      backupError = err.message;
      warnings.push(`Copia di sicurezza non riuscita, la versione precedente non è recuperabile: ${err.message}`);
    }

    let droppedComments = [];
    let before;
    try {
      before = fs.existsSync(filePath) ? fs.readFileSync(filePath) : null;
      if (entry.key) droppedComments = (await editJson5(filePath, entry.key, parsed.value)).droppedComments || [];
      else safeConfigWrite.writeAtomic(filePath, payload);
    } catch (err) {
      return { ok: false, status: 'write-failed', error: `Scrittura fallita: ${err.message}` };
    }

    let reloaded;
    try {
      if (entry.afterSave) reloaded = await entry.afterSave();
    } catch (err) {
      return undo(entry, filePath, before, err);
    }

    return { ok: true, status: 'saved', warnings, droppedComments, reloaded, backup, backupError, mtime: mtimeOf(filePath) };
  }

  /**
   * Validates, backs up, writes and reloads.
   *
   * @param {string} name
   * @param {string|any} payload - JSON5 text; for a `key` entry also the value itself, or
   *   a function from the value in the file to the new one. Whoever changes only a part must
   *   use the function: reading first and saving later loses what was saved in between.
   * @param {object} [options]
   * @param {number} [options.maxBackups] - Copies kept for this file (default 10).
   * @param {string} [options.knownMtime] - The `mtime` the caller read. If the file has
   *   changed since, the save is refused. Optional, like `If-Match`.
   * @returns {Promise<{ok: boolean, status: 'saved'|'conflict'|'syntax'|'invalid'|'not-applied'|'write-failed'}>}
   */
  function save(name, payload, options) {
    const run = tail.then(() => saveNow(name, payload, options));
    tail = run.catch(() => {});
    return run;
  }

  /** Copies of an entry's file, newest first. */
  function listBackups(name) {
    const dir = path.join(getFolder(), BACKUP_DIR);
    const prefix = `${entryOf(name).file}.`;
    try {
      return fs.readdirSync(dir)
        .filter((f) => f.startsWith(prefix) && f.endsWith('.bak'))
        .sort().reverse()
        .map((file) => {
          const stat = fs.statSync(path.join(dir, file));
          return { file, size: stat.size, mtime: stat.mtime.toISOString() };
        });
    } catch (_) {
      return [];
    }
  }

  return { read, validate, save, listBackups };
}

/**
 * Answers an HTTP request with what `read()` returned: the text and, if it is broken, where.
 * Without a text there is no `content`, and the page must not offer to save: an empty editor
 * would pass for an empty configuration.
 *
 * @param {object} ctx - Koa context
 * @param {object} result - What `read()` returned
 * @param {object} [extra] - Fields to add
 */
function sendReadResult(ctx, result, extra = {}) {
  if (!result.ok) {
    ctx.status = 500;
    ctx.body = { ...extra, error: result.error };
    return;
  }
  ctx.body = { ...extra, content: result.content, mtime: result.mtime, ...(result.error ? { error: result.error } : {}) };
}

/**
 * Answers an HTTP request with the outcome of a `save()`, in the shape the admin pages
 * expect: 400 for a refused value, 409 for a conflict, 500 if it could not be written or
 * applied. The `mtime` is the one to send with the next save from the same page.
 *
 * @param {object} ctx - Koa context
 * @param {object} result - What `save()` returned
 * @param {object} [extra] - Fields to add when the save succeeded. With `droppedComments`
 *   the page shows the lost comments itself; otherwise they become warnings, which every
 *   page shows.
 */
function sendSaveResult(ctx, result, extra = {}) {
  if (result.ok) {
    const lost = 'droppedComments' in extra ? [] : (result.droppedComments || []).map(({ path: where, text }) => `Commento non conservato (${where}): ${text}`);
    ctx.body = { success: true, mtime: result.mtime, warnings: [...result.warnings, ...lost], ...extra };
    return;
  }
  ctx.status = { conflict: 409, 'write-failed': 500, 'not-applied': 500 }[result.status] || 400;
  ctx.body = result.status === 'invalid'
    ? { success: false, errors: result.errors, warnings: result.warnings }
    : { success: false, error: result.error };
}

module.exports = createConfigStore;
module.exports.sendReadResult = sendReadResult;
module.exports.sendSaveResult = sendSaveResult;
