/**
 * core/jsonlLog.js — a register that only grows. What matters is what is LEFT in the file
 * after something went wrong, so every test here reads it from disk.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createJsonlLog, endBrokenLine } = require('../../../core/jsonlLog');

let dir;
let file;
let warn;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8-jsonl-'));
  file = path.join(dir, 'registro.jsonl');
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const text = () => fs.readFileSync(file, 'utf8');
const ids = (entries) => entries.map(({ n }) => n).join(' ');
/** From `from` to `to`, included. */
const add = (log, from, to = from) => { for (let n = from; n <= to; n += 1) log.append({ n }); };

describe('adding and reading', () => {
  test('one line per entry, read back in the order they were added', () => {
    const log = createJsonlLog(file);
    add(log, 1, 3);
    expect(text()).toBe('{"n":1}\n{"n":2}\n{"n":3}\n');
    expect(ids(log.readAll())).toBe('1 2 3');
    expect(ids(createJsonlLog(file).readAll())).toBe('1 2 3');
  });

  test('an entry with line breaks inside stays on one line', () => {
    const log = createJsonlLog(file);
    const entry = { subject: 'prima\nseconda\r\nterza quarta' };
    log.append(entry);
    expect(text().split('\n')).toHaveLength(2);
    expect(log.readAll()).toEqual([entry]);
  });

  test('a register that does not exist yet is empty, and reading does not create it', () => {
    expect(createJsonlLog(file).readAll()).toEqual([]);
    expect(fs.existsSync(file)).toBe(false);
  });

  test('an entry that cannot be written is an error of the caller, not a silence', () => {
    expect(() => createJsonlLog(path.join(dir, 'manca', 'registro.jsonl')).append({ n: 1 })).toThrow(/ENOENT/);
  });
});

describe('a damaged register loses the damaged line, and nothing else', () => {
  // The defect of the old format: one missing quote among 500 entries, and at the next one
  // the file held ONE.
  test('a line broken by hand is skipped, and stays in the file', () => {
    const log = createJsonlLog(file);
    add(log, 1, 500);
    fs.writeFileSync(file, text().replace('{"n":250}', '{"n:250}'));
    add(log, 501);
    const left = log.readAll();
    expect(left).toHaveLength(500);
    expect(left.at(-1)).toEqual({ n: 501 });
    expect(text()).toContain('{"n:250}');
  });

  test('an entry left half written does not take the next one with it', () => {
    add(createJsonlLog(file), 1, 3);
    fs.writeFileSync(file, text().slice(0, -4)); // the process was stopped in the middle of the third
    const log = createJsonlLog(file);
    add(log, 4, 5);
    expect(ids(log.readAll())).toBe('1 2 4 5');
  });

  test('an entry complete but for its end of line is saved too', () => {
    add(createJsonlLog(file), 1, 2);
    fs.writeFileSync(file, text().slice(0, -1));
    const log = createJsonlLog(file);
    add(log, 3);
    expect(ids(log.readAll())).toBe('1 2 3');
  });
});

describe('endBrokenLine, in both forms', () => {
  describe.each([['async', endBrokenLine], ['sync', endBrokenLine.sync]])('%s', (_name, close) => {
    test.each([
      ['a line left open', '{"n":1}\n{"n":', true, '{"n":1}\n{"n":\n'],
      ['a character left half written', Buffer.from([0x7b, 0xc3]), true, Buffer.from([0x7b, 0xc3, 0x0a])],
      ['a file that ends well', '{"n":1}\n', false, '{"n":1}\n'],
      ['an empty file', '', false, ''],
    ])('%s', async (_case, before, closed, after) => {
      fs.writeFileSync(file, before);
      expect(await close(file)).toBe(closed);
      expect(fs.readFileSync(file)).toEqual(Buffer.from(after));
    });

    test('a file that does not exist is not created', async () => {
      expect(await close(file)).toBe(false);
      expect(fs.existsSync(file)).toBe(false);
    });

    test('any other problem is not hidden', async () => {
      fs.writeFileSync(file, '');
      await expect((async () => close(path.join(file, 'x')))()).rejects.toThrow(/ENOTDIR/);
    });
  });
});

describe('maxEntries', () => {
  test('the file never holds more than a tenth over the limit, and reading gives the limit', () => {
    const log = createJsonlLog(file, { maxEntries: 20 });
    for (let n = 1; n <= 100; n += 1) {
      add(log, n);
      expect(text().trim().split('\n').length).toBeLessThanOrEqual(22);
      expect(log.readAll().at(-1)).toEqual({ n });
    }
    expect(ids(log.readAll())).toBe(Array.from({ length: 20 }, (_, i) => 81 + i).join(' '));
  });

  test('it counts the entries that were already in the file', () => {
    add(createJsonlLog(file), 1, 50);
    add(createJsonlLog(file, { maxEntries: 10 }), 51);
    expect(text().trim().split('\n')).toHaveLength(10);
  });

  // What the format is for: most entries must cost one line, not the whole file.
  test('the file is written again once every tenth of the limit, not at every entry', () => {
    const log = createJsonlLog(file, { maxEntries: 100 });
    add(log, 1, 100);
    const rename = jest.spyOn(fs, 'renameSync');
    add(log, 101, 200);
    expect(rename.mock.calls.length).toBeLessThanOrEqual(10);
    expect(rename.mock.calls.length).toBeGreaterThan(0);
  });

  // It may come from a configuration, written by a person.
  test.each([[0, ''], ['3', '8 9 10'], [undefined, '1 2 3 4 5 6 7 8 9 10']])('maxEntries: %p', (maxEntries, expected) => {
    const log = createJsonlLog(file, { maxEntries });
    add(log, 1, 10);
    expect(ids(log.readAll())).toBe(expected);
    if (maxEntries === 0) expect(text()).toBe('');
  });
});

describe('the register used to be .json5', () => {
  const old = () => path.join(dir, 'registro.json5');
  const HEADER = '// This file follows the JSON5 standard - comments and trailing commas are supported\n';
  /** An entry of the day `n`. */
  const day = (n) => ({ n, at: `2026-12-${String(n).padStart(2, '0')}T10:00:00.000Z` });
  const writeOld = (...days) => fs.writeFileSync(old(), HEADER + JSON.stringify({ entries: days.map(day) }, null, 2));
  const addDays = (log, ...days) => days.forEach((n) => log.append(day(n)));
  const converting = (more = {}) => createJsonlLog(file, { convertOldBy: 'at', ...more });

  // The registers of the installations had the newest at the end, that of the emails on top.
  test.each([[[1, 2, 3]], [[3, 2, 1]]])('its entries come here, the oldest first, and the old file goes away (%p)', (days) => {
    writeOld(...days);
    converting().convertOld();
    expect(text()).toBe([1, 2, 3].map((n) => `${JSON.stringify(day(n))}\n`).join(''));
    expect(fs.existsSync(old())).toBe(false);
  });

  test.each(['append', 'readAll'])('%s() does it by itself: no entry can get in before the old ones', (method) => {
    writeOld(1, 2);
    const log = converting();
    if (method === 'append') addDays(log, 3); else log.readAll();
    expect(ids(log.readAll())).toBe(method === 'append' ? '1 2 3' : '1 2');
  });

  test('interrupted before the old file was removed: nothing is repeated', () => {
    writeOld(1, 2);
    const unlink = jest.spyOn(fs, 'unlinkSync').mockImplementation(() => { throw new Error('interrotto'); });
    converting().convertOld();
    unlink.mockRestore();
    expect(fs.existsSync(old())).toBe(true);
    const log = converting();
    addDays(log, 3);
    expect(text().trim().split('\n')).toHaveLength(3);
    expect(ids(log.readAll())).toBe('1 2 3');
    expect(fs.existsSync(old())).toBe(false);
  });

  test('an older version of the CMS was used for a while: its entries go among those here, by date', () => {
    addDays(createJsonlLog(file), 1, 2, 5);
    writeOld(4, 3);
    expect(ids(converting().readAll())).toBe('1 2 3 4 5');
  });

  test('a line that cannot be read keeps its place, and is not lost', () => {
    addDays(createJsonlLog(file), 1, 2, 5);
    fs.writeFileSync(file, text().replace('{"n":2', '{"n:2'));
    writeOld(3);
    expect(ids(converting().readAll())).toBe('1 3 5');
    expect(text().split('\n')[1]).toMatch(/^\{"n:2/);
  });

  test('the limit keeps the latest, wherever they come from', () => {
    addDays(createJsonlLog(file), 6);
    writeOld(1, 2, 3, 4, 5);
    converting({ maxEntries: 2 }).convertOld();
    expect(ids(converting().readAll())).toBe('5 6');
  });

  test.each([
    ['a missing quote', '{ "entries": [{ "n": 1 }, { "n: 2 }] }'],
    ['no `entries`', '{ "voci": [{ "n": 1 }] }'],
    ['an empty file', ''],
  ])('unreadable (%s): it stays as it is, the new entries are kept, and the log says where', (_case, content) => {
    fs.writeFileSync(old(), content);
    const log = converting();
    add(log, 9);
    add(log, 10);
    expect(fs.readFileSync(old(), 'utf8')).toBe(content);
    expect(ids(log.readAll())).toBe('9 10');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain(old());
  });

  test('corrected by hand, it is converted at the next start', () => {
    fs.writeFileSync(old(), '{ "entries": [{ "n: 1 }] }');
    addDays(converting(), 9);
    writeOld(1);
    expect(ids(converting().readAll())).toBe('1 9');
    expect(fs.existsSync(old())).toBe(false);
  });

  test('without the option a .json5 with the same name is somebody else\'s', () => {
    writeOld(1);
    add(createJsonlLog(file), 2);
    expect(fs.existsSync(old())).toBe(true);
    expect(text()).toBe('{"n":2}\n');
  });
});
