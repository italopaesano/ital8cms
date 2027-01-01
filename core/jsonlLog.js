/**
 * JSONL LOG — a register that only grows: one JSON object per line, added at the end.
 *
 * WHICH FILES. Those that tell what happened and are never corrected: an installation, an
 * email sent. Adding a line does not read the others, so it cannot lose them: the same
 * registers, kept as one JSON5 object, were read and written back at every entry, and one
 * that could not be read — a missing quote — was taken for empty and written over.
 * Not for data that changes or must disappear (accounts, queues, counters): here the old
 * value would stay, a password hash included, and a damaged last line would bring it back.
 *
 * THE LAST LINE. An interruption can leave it half written, without its end of line, and
 * the next entry would be attached to it: both unreadable. `endBrokenLine()` closes it
 * first. Whoever adds lines to a file calls it, even without the rest of this module
 * (analytics, sentinel, rateLimiter): tests/unit/core/dataLossCensus.test.js checks.
 *
 * It is synchronous: an entry costs a few hundredths of a millisecond, and who calls it
 * does so a few times a day. For a line per request, collect and write in groups as
 * plugins/analytics/lib/fileManager.js does.
 *
 * @module core/jsonlLog
 */

'use strict';

const fs = require('fs');
const loadJson5 = require('./loadJson5');
const { writeAtomic } = require('./safeConfigWrite');

const NEW_LINE = 0x0a;

// ── The last line ────────────────────────────────────────────────────────────

/**
 * Closes the last line of a file, if an interruption left it open. A file that does not
 * exist, or is empty, has nothing to close.
 *
 * @param {string} filePath
 * @returns {Promise<boolean>} whether there was a line to close
 */
async function endBrokenLine(filePath) {
  let file;
  try { file = await fs.promises.open(filePath, 'r'); } catch (error) { return nothingThere(error); }
  let last;
  try {
    const { size } = await file.stat();
    if (size === 0) return false;
    last = (await file.read(Buffer.alloc(1), 0, 1, size - 1)).buffer[0];
  } finally { await file.close(); }
  if (last === NEW_LINE) return false;
  await fs.promises.appendFile(filePath, '\n');
  return true;
}

/** The same, for who writes synchronously. */
endBrokenLine.sync = function endBrokenLineSync(filePath) {
  let fd;
  try { fd = fs.openSync(filePath, 'r'); } catch (error) { return nothingThere(error); }
  const last = Buffer.alloc(1);
  try {
    const { size } = fs.fstatSync(fd);
    if (size === 0) return false;
    fs.readSync(fd, last, 0, 1, size - 1);
  } finally { fs.closeSync(fd); }
  if (last[0] === NEW_LINE) return false;
  fs.appendFileSync(filePath, '\n');
  return true;
};

function nothingThere(error) {
  if (error.code === 'ENOENT') return false;
  throw error;
}

// ── The register ─────────────────────────────────────────────────────────────

/** The lines as they are, readable or not. */
function linesOf(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return fs.readFileSync(filePath, 'utf8').split('\n').filter((line) => line.trim());
}

const textOf = (lines) => lines.map((line) => `${line}\n`).join('');

/**
 * @param {string} filePath - `<name>.jsonl`
 * @param {object} [options]
 * @param {number} [options.maxEntries] - how many of the latest entries to keep. Up to a
 *   tenth more can be in the file: shortening it means writing it again, and doing it at
 *   every entry would give back what the format is for. Without it, no limit
 * @param {string} [options.convertOldBy] - the register used to be `<name>.json5`:
 *   `convertOld()` brings its entries here, ordered by this field, which holds an ISO date
 * @returns {{append: Function, readAll: Function, convertOld: Function}}
 */
function createJsonlLog(filePath, { maxEntries = Infinity, convertOldBy } = {}) {
  const max = Number(maxEntries);
  const latest = (lines) => lines.slice(Math.max(0, lines.length - max));
  const oldPath = filePath.replace(/\.jsonl$/, '.json5');

  let count = null; // lines in the file, known from the first entry on
  let converted = !convertOldBy;

  /** The lines, each with its date. One that has none, or cannot be read, stays after the one before it. */
  function dated(lines) {
    let date = '';
    return lines.map((line) => {
      try { date = String(JSON.parse(line)[convertOldBy] ?? date); } catch (_) { /* the last one known */ }
      return { line, date };
    });
  }

  /**
   * Brings the entries of the old `.json5` here, once per process; the others call it.
   * It never throws: an old file that cannot be read, or not be converted now, stays where
   * it is until the next start.
   */
  function convertOld() {
    if (converted) return;
    converted = true;
    try {
      if (!fs.existsSync(oldPath)) return;
      const { entries } = loadJson5(oldPath);
      if (!Array.isArray(entries)) throw new Error('manca l\'elenco `entries`');
      // Something can be here already, and older or newer: this conversion, interrupted
      // before the old file was removed; an old file that somebody has just corrected; an
      // older version of the CMS, used again for a while. So the dates decide the order.
      const here = linesOf(filePath);
      const known = new Set(here);
      const old = entries.map((entry) => JSON.stringify(entry)).filter((line) => !known.has(line));
      const all = [...dated(here), ...dated(old)].sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1));
      writeAtomic(filePath, textOf(latest(all.map(({ line }) => line))));
      fs.unlinkSync(oldPath);
    } catch (error) {
      console.warn(`[jsonlLog] ${oldPath} non è stato convertito in .jsonl e resta dov'è: le voci nuove `
        + `vanno in ${filePath}. Se è rovinato correggilo: si riprova al prossimo avvio. (${error.message})`);
    }
  }

  /**
   * Adds an entry. Throws if it cannot be written: what a missing entry is worth, only the
   * caller knows.
   *
   * @param {object} entry
   */
  function append(entry) {
    convertOld();
    endBrokenLine.sync(filePath);
    fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`);
    count = count === null ? linesOf(filePath).length : count + 1;
    if (count > max + Math.floor(max / 10)) {
      const kept = latest(linesOf(filePath));
      writeAtomic(filePath, textOf(kept));
      count = kept.length;
    }
  }

  /**
   * The latest entries, the oldest first. A line that cannot be read is skipped, and stays
   * in the file.
   *
   * @returns {Array<object>}
   */
  function readAll() {
    convertOld();
    return latest(linesOf(filePath)).flatMap((line) => {
      try { return [JSON.parse(line)]; } catch (_) { return []; }
    });
  }

  return { append, readAll, convertOld };
}

module.exports = { createJsonlLog, endBrokenLine };
