/**
 * spaceResolver — dove sta lo spazio dati di un plugin, sui tre motori
 * (SPEC.it.md §4).
 *
 * Perché questi test contano: il nome di un plugin finisce in DUE posti
 * pericolosi — un segmento di percorso e un identificatore SQL. « Viene da una
 * cartella » non è una garanzia: una cartella la crea chiunque sappia scompattare
 * un archivio, e l'installazione da repo Git prende il nome da una terza parte.
 */

'use strict';

const path = require('path');
const {
  ENGINES,
  IDENTIFIER_LIMIT,
  validatePluginName,
  resolveSpace,
  resolveSqliteRoot,
} = require('../../../plugins/dbApi/lib/spaceResolver');

const ROOT = '/progetto';

describe('spaceResolver — elenco chiuso dei motori', () => {
  test('i motori sono esattamente tre, con i nomi approvati', () => {
    expect(ENGINES).toEqual(['sqlite', 'postgresql', 'mariadb']);
  });

  test('un motore sconosciuto è un errore che nomina quelli attesi', () => {
    expect(() => resolveSpace({ pluginName: 'analytics', engine: 'oracle', projectRoot: ROOT }))
      .toThrow(/motore sconosciuto "oracle".*sqlite, postgresql, mariadb/s);
  });
});

describe('spaceResolver — validazione del nome del plugin', () => {
  test.each(['analytics', 'adminMedia', 'a', 'x_1', 'bootstrapNavbar'])(
    'accetta "%s"',
    (name) => { expect(validatePluginName(name, 'sqlite').ok).toBe(true); }
  );

  test.each([
    ['../fuga', 'path traversal'],
    ['..', 'risalita'],
    ['a/b', 'separatore di percorso'],
    ['a\\b', 'separatore Windows'],
    ['1primo', 'comincia con una cifra'],
    ['con spazio', 'spazio'],
    ['con"virgoletta', 'virgoletta doppia'],
    ['con`backtick', 'backtick'],
    ["con'apice", 'apice'],
    ['con;punto', 'punto e virgola'],
    ['', 'vuoto'],
  ])('rifiuta "%s" (%s)', (name) => {
    expect(validatePluginName(name, 'sqlite').ok).toBe(false);
  });

  test('il rifiuto NOMINA il nome e il motivo', () => {
    const r = validatePluginName('../fuga', 'sqlite');
    expect(r.reason).toContain('../fuga');
    expect(r.reason).toMatch(/lettere, cifre e underscore/);
  });

  test('rifiuta un nome oltre il limite di identificatore, dicendo il limite', () => {
    const lungo = 'a'.repeat(IDENTIFIER_LIMIT.postgresql + 1);
    const r = validatePluginName(lungo, 'postgresql');
    expect(r.ok).toBe(false);
    expect(r.reason).toContain(String(IDENTIFIER_LIMIT.postgresql));
    expect(r.reason).toContain('postgresql');
  });

  test('i limiti sono quelli reali dei motori: 63 PostgreSQL, 64 MariaDB', () => {
    expect(IDENTIFIER_LIMIT.postgresql).toBe(63);
    expect(IDENTIFIER_LIMIT.mariadb).toBe(64);
  });
});

describe('spaceResolver — SQLite: un file per plugin', () => {
  test('il file sta sotto /data/dbApi/<plugin>/<plugin>.db', () => {
    const space = resolveSpace({ pluginName: 'analytics', engine: 'sqlite', projectRoot: ROOT });
    expect(space.kind).toBe('file');
    expect(space.file).toBe(path.join(ROOT, 'data', 'dbApi', 'analytics', 'analytics.db'));
    expect(space.dir).toBe(path.join(ROOT, 'data', 'dbApi', 'analytics'));
  });

  test('SQLitePath del config sposta la radice', () => {
    const space = resolveSpace({
      pluginName: 'seo', engine: 'sqlite', projectRoot: ROOT,
      engineConfig: { SQLitePath: './altrove/db' },
    });
    expect(space.file).toBe(path.join(ROOT, 'altrove', 'db', 'seo', 'seo.db'));
  });

  test('due plugin diversi NON condividono il file', () => {
    const a = resolveSpace({ pluginName: 'analytics', engine: 'sqlite', projectRoot: ROOT });
    const b = resolveSpace({ pluginName: 'seo', engine: 'sqlite', projectRoot: ROOT });
    expect(a.file).not.toBe(b.file);
  });

  test('resolveSqliteRoot dà la cartella che il gate di scrivibilità sonda una volta sola', () => {
    expect(resolveSqliteRoot({ projectRoot: ROOT })).toBe(path.join(ROOT, 'data', 'dbApi'));
  });

  test('il path restituito è sempre ASSOLUTO', () => {
    const space = resolveSpace({
      pluginName: 'x', engine: 'sqlite', projectRoot: ROOT,
      engineConfig: { SQLitePath: 'relativo' },
    });
    expect(path.isAbsolute(space.file)).toBe(true);
  });
});

describe('spaceResolver — PostgreSQL: uno schema per plugin', () => {
  test('lo schema prende il nome del plugin, senza decorazioni', () => {
    expect(resolveSpace({ pluginName: 'analytics', engine: 'postgresql' }))
      .toEqual({ kind: 'schema', schema: 'analytics' });
  });

  test('il camelCase è preservato', () => {
    expect(resolveSpace({ pluginName: 'adminMedia', engine: 'postgresql' }).schema)
      .toBe('adminMedia');
  });
});

describe('spaceResolver — MariaDB: un database per plugin, con prefisso', () => {
  test('il prefisso predefinito è ital8', () => {
    expect(resolveSpace({ pluginName: 'analytics', engine: 'mariadb' }))
      .toEqual({ kind: 'database', database: 'ital8_analytics' });
  });

  test('databasePrefix lo cambia', () => {
    expect(resolveSpace({
      pluginName: 'analytics', engine: 'mariadb',
      engineConfig: { databasePrefix: 'sito2' },
    }).database).toBe('sito2_analytics');
  });

  test('un prefisso che fa sforare il limite è un errore che dice cosa accorciare', () => {
    expect(() => resolveSpace({
      pluginName: 'adminBootstrapNavbar', engine: 'mariadb',
      engineConfig: { databasePrefix: 'x'.repeat(50) },
    })).toThrow(/oltre il limite di 64.*accorcia databasePrefix/s);
  });
});
