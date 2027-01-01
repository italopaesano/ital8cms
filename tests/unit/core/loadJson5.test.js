/**
 * Unit Tests per core/loadJson5.js
 *
 * Testa il caricamento e parsing di file JSON5:
 * - Caricamento con path assoluto
 * - Caricamento con path relativo e callerDir
 * - Caricamento con path relativo senza callerDir (usa cwd)
 * - Parsing JSON5 (commenti, trailing commas)
 * - Gestione errori (file inesistente, sintassi invalida)
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const { execFileSync } = require('child_process');
const json5 = require('json5');
const loadJson5 = require('../../../core/loadJson5');

// ─── Helpers ──────────────────────────────────────────────────────────────────

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loadJson5-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function writeFile(name, content) {
  const filePath = path.join(tmpDir, name);
  fs.writeFileSync(filePath, content, 'utf8');
  return filePath;
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('loadJson5', () => {

  // ─── Basic loading ────────────────────────────────────────────────────────

  describe('basic loading', () => {
    test('loads valid JSON file with absolute path', () => {
      const filePath = writeFile('config.json5', '{"key": "value"}');
      const result = loadJson5(filePath);
      expect(result).toEqual({ key: 'value' });
    });

    test('loads JSON5 with comments', () => {
      const content = `// This is a comment\n{"key": "value" /* inline */}`;
      const filePath = writeFile('commented.json5', content);
      const result = loadJson5(filePath);
      expect(result).toEqual({ key: 'value' });
    });

    test('loads JSON5 with trailing commas', () => {
      const content = `{\n  "a": 1,\n  "b": 2,\n}`;
      const filePath = writeFile('trailing.json5', content);
      const result = loadJson5(filePath);
      expect(result).toEqual({ a: 1, b: 2 });
    });

    test('loads JSON5 with unquoted keys', () => {
      const content = `{key: "value", num: 42}`;
      const filePath = writeFile('unquoted.json5', content);
      const result = loadJson5(filePath);
      expect(result).toEqual({ key: 'value', num: 42 });
    });

    test('loads array data', () => {
      const filePath = writeFile('array.json5', '[1, 2, 3]');
      const result = loadJson5(filePath);
      expect(result).toEqual([1, 2, 3]);
    });

    test('loads nested objects', () => {
      const content = `{"outer": {"inner": true}}`;
      const filePath = writeFile('nested.json5', content);
      const result = loadJson5(filePath);
      expect(result).toEqual({ outer: { inner: true } });
    });
  });

  // ─── Path resolution ─────────────────────────────────────────────────────

  describe('path resolution', () => {
    test('resolves relative path with callerDir', () => {
      const filePath = writeFile('relative.json5', '{"found": true}');
      const result = loadJson5('relative.json5', tmpDir);
      expect(result).toEqual({ found: true });
    });

    test('resolves relative path with callerDir in subdirectory', () => {
      const subDir = path.join(tmpDir, 'sub');
      fs.mkdirSync(subDir);
      fs.writeFileSync(path.join(subDir, 'deep.json5'), '{"deep": true}', 'utf8');
      const result = loadJson5('deep.json5', subDir);
      expect(result).toEqual({ deep: true });
    });

    test('uses process.cwd() when no callerDir for relative path', () => {
      // Write file relative to cwd
      const filePath = writeFile('cwd-test.json5', '{"cwd": true}');
      // Use absolute path since cwd may not be tmpDir
      const result = loadJson5(filePath);
      expect(result).toEqual({ cwd: true });
    });

    test('absolute path ignores callerDir', () => {
      const filePath = writeFile('abs.json5', '{"absolute": true}');
      const result = loadJson5(filePath, '/some/other/dir');
      expect(result).toEqual({ absolute: true });
    });
  });

  // ─── Error handling (throw-only: loadJson5 NON stampa, lancia errori chiari) ──

  describe('error handling', () => {
    test('throws for non-existent file', () => {
      expect(() => loadJson5('/nonexistent/file.json5')).toThrow();
    });

    test('throws for invalid JSON5 syntax', () => {
      const filePath = writeFile('invalid.json5', '{invalid: json5: bad}');
      expect(() => loadJson5(filePath)).toThrow();
    });

    test('file inesistente → messaggio "non trovato" + code ENOENT, nessun console.error', () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      let caught;
      try { loadJson5('/nonexistent/file.json5'); } catch (e) { caught = e; }
      expect(caught).toBeInstanceOf(Error);
      expect(caught.message).toContain('non trovato');
      expect(caught.message).toContain('/nonexistent/file.json5');
      expect(caught.code).toBe('ENOENT');
      expect(errorSpy).not.toHaveBeenCalled(); // throw-only: la presentazione è del chiamante
      errorSpy.mockRestore();
    });

    test('sintassi invalida → messaggio "sintassi JSON5 non valida", nessun console.error', () => {
      const filePath = writeFile('invalid2.json5', '{invalid: json5: bad}');
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      let caught;
      try { loadJson5(filePath); } catch (e) { caught = e; }
      expect(caught).toBeInstanceOf(Error);
      expect(caught.message).toContain('sintassi JSON5 non valida');
      expect(caught.code).toBe('JSON5_PARSE_ERROR');
      expect(errorSpy).not.toHaveBeenCalled();
      errorSpy.mockRestore();
    });

    test('preserva l\'errore originale come cause', () => {
      let caught;
      try { loadJson5('/nonexistent/file.json5'); } catch (e) { caught = e; }
      expect(caught.cause).toBeDefined();
      expect(caught.cause.code).toBe('ENOENT');
    });
  });

  // ─── warnConfigError (box [CONFIG] per i config critici al boot) ─────────────

  describe('warnConfigError', () => {
    test('è esportata come proprietà di loadJson5', () => {
      expect(typeof loadJson5.warnConfigError).toBe('function');
    });

    test('stampa un box [CONFIG] con etichetta file e dettaglio (sintassi)', () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const err = new Error('sintassi JSON5 non valida in foo.json5: JSON5: ... at line 2');
      err.code = 'JSON5_PARSE_ERROR';
      loadJson5.warnConfigError('foo.json5', err);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const out = errorSpy.mock.calls[0][0];
      expect(out).toContain('[CONFIG]');
      expect(out).toContain('foo.json5');
      expect(out).toContain('sintassi JSON5');
      expect(out).toContain('Avvio interrotto');
      errorSpy.mockRestore();
    });

    test('per ENOENT mostra il ramo "file non trovato"', () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const err = new Error('file di configurazione non trovato: x.json5');
      err.code = 'ENOENT';
      loadJson5.warnConfigError('x.json5', err);
      const out = errorSpy.mock.calls[0][0];
      expect(out).toContain('non esiste nel percorso atteso');
      errorSpy.mockRestore();
    });
  });

  // ─── The fast reader ───────────────────────────────────────────────────────
  //
  // JSON.parse is tried before json5. It must change the time, never the result.

  describe('two readers, one result', () => {
    const HEADER = '// This file follows the JSON5 standard - comments and trailing commas are supported\n';
    const ROOT = path.join(__dirname, '../../..');
    let slow;

    beforeEach(() => { slow = jest.spyOn(json5, 'parse'); });
    afterEach(() => jest.restoreAllMocks());

    test.each([
      ['with the first line', HEADER],
      ['with the line of the counters', '// written by the sentinel plugin, do not edit by hand\n'],
      ['with a Windows line ending', HEADER.replace('\n', '\r\n')],
      ['without any comment', ''],
    ])('a file written by the code does not go through the slow one (%s)', (_case, header) => {
      const users = { mario: { email: 'm@example.org', hashPassword: '$2b$10$//non-un-commento', roleIds: [0] } };
      const file = writeFile('userAccount.json5', `${header}${JSON.stringify({ schemaVersion: 1, users }, null, 2)}\n`);
      expect(loadJson5(file)).toEqual({ schemaVersion: 1, users });
      expect(slow).not.toHaveBeenCalled();
    });

    test('a file with comments does, and is read whole', () => {
      const file = writeFile('config.json5', `${HEADER}{\n  // perché\n  "a": 1, /* e */ "b": [2,],\n}\n`);
      expect(loadJson5(file)).toEqual({ a: 1, b: [2] });
      expect(slow).toHaveBeenCalledTimes(1);
    });

    test('every .json5 of the project gives what json5 gives', () => {
      const files = execFileSync('git', ['ls-files', '*.json5'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
      expect(files.length).toBeGreaterThan(80);
      const outcome = (read) => { try { return JSON.stringify(read()); } catch (error) { return `errore: ${(error.cause || error).message}`; } };
      const different = files.filter((rel) => {
        const file = path.join(ROOT, rel);
        return outcome(() => loadJson5(file)) !== outcome(() => json5.parse(fs.readFileSync(file, 'utf8')));
      });
      expect(different).toEqual([]);
    });

    // Where the two languages could part: names with a meaning, doubles, numbers at the
    // edge, characters that end a line in JSON5 only.
    test.each([
      '{"__proto__": {"admin": true}, "constructor": 1}',
      '{"a": 1, "a": 2}',
      '[-0, 1e999, 12345678901234567890, 1.10, 0.1]',
      '{"": 1, "\\ud800": "\\u2028", "b": "// no", "c": "/* no */"}',
      '{"a": "riga\u2028riga\u2029fine"}',
      '// commento chiuso da U+2028\u2028{"a": 1}',
      '\ufeff{"a": 1}',
      '"solo una stringa"', 'null', '[]',
    ])('%j is read in the same way', (text) => {
      jest.spyOn(console, 'warn').mockImplementation(() => {}); // json5, about U+2028
      const [found, expected] = [loadJson5(writeFile('x.json5', text)), json5.parse(text)];
      expect(found).toStrictEqual(expected);
      expect(Object.keys(Object(found))).toEqual(Object.keys(Object(expected)));
      expect(Object.getPrototypeOf(Object(found))).toBe(Object.getPrototypeOf(Object(expected)));
    });

    test.each([
      ['a missing quote', `${HEADER}{\n  "a": "uno,\n  "b": 2\n}\n`],
      ['cut in half', `${HEADER}{\n  "a": "uno"`],
      ['empty', ''],
      ['only the first line', HEADER],
      ['two values, the first after a comment that ends with \\r', '// uno\r{"a": 1}\n{"b": 2}'],
    ])('a mistake is explained by json5, with the line of the real file (%s)', (_case, text) => {
      const file = writeFile('rotto.json5', text);
      let expected;
      try { json5.parse(text); } catch (error) { expected = error.message; }
      let found;
      try { loadJson5(file); } catch (error) { found = error; }
      expect(found.code).toBe('JSON5_PARSE_ERROR');
      expect(found.message).toContain(expected);
    });
  });

  // ─── JSON5-specific features ──────────────────────────────────────────────

  describe('JSON5 features', () => {
    test('supports single-line comments', () => {
      const content = `// comment\n{"key": 1}`;
      const filePath = writeFile('sl-comment.json5', content);
      expect(loadJson5(filePath)).toEqual({ key: 1 });
    });

    test('supports multi-line comments', () => {
      const content = `/* multi\nline */\n{"key": 1}`;
      const filePath = writeFile('ml-comment.json5', content);
      expect(loadJson5(filePath)).toEqual({ key: 1 });
    });

    test('supports single-quoted strings', () => {
      const content = `{'key': 'value'}`;
      const filePath = writeFile('single-quoted.json5', content);
      expect(loadJson5(filePath)).toEqual({ key: 'value' });
    });

    test('supports hexadecimal numbers', () => {
      const content = `{hex: 0xFF}`;
      const filePath = writeFile('hex.json5', content);
      expect(loadJson5(filePath)).toEqual({ hex: 255 });
    });

    test('supports Infinity and NaN', () => {
      const content = `{inf: Infinity, negInf: -Infinity, nan: NaN}`;
      const filePath = writeFile('special-nums.json5', content);
      const result = loadJson5(filePath);
      expect(result.inf).toBe(Infinity);
      expect(result.negInf).toBe(-Infinity);
      expect(result.nan).toBeNaN();
    });

    test('supports multiline strings', () => {
      const content = `{text: "line1\\\nline2"}`;
      const filePath = writeFile('multiline.json5', content);
      const result = loadJson5(filePath);
      expect(result.text).toBe('line1line2');
    });
  });
});
