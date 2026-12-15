/**
 * placeholderLeveler — il livellamento dei segnaposto, l'UNICA conversione che
 * dbApi si permette fra dialetti (SPEC.it.md §2).
 *
 * Perché questi test sono stretti: il modulo riscrive SQL. Un errore qui non dà
 * un messaggio, dà una query diversa da quella che il plugin ha scritto — cioè
 * esattamente il « guasto silenzioso » che SPEC §2 dice di voler evitare.
 */

'use strict';

const {
  toNumberedPlaceholders,
  countPlaceholders,
} = require('../../../plugins/dbApi/lib/placeholderLeveler');

describe('placeholderLeveler — conversione di base', () => {
  test('un segnaposto diventa $1', () => {
    expect(toNumberedPlaceholders('SELECT * FROM t WHERE a = ?'))
      .toEqual({ sql: 'SELECT * FROM t WHERE a = $1', count: 1 });
  });

  test('più segnaposto sono numerati in ordine', () => {
    const r = toNumberedPlaceholders('SELECT * FROM t WHERE a = ? AND b = ? OR c = ?');
    expect(r.sql).toBe('SELECT * FROM t WHERE a = $1 AND b = $2 OR c = $3');
    expect(r.count).toBe(3);
  });

  test('uno SQL senza segnaposto non viene toccato', () => {
    const sql = 'SELECT count(*) FROM t';
    expect(toNumberedPlaceholders(sql)).toEqual({ sql, count: 0 });
  });

  test('è idempotente su uno SQL già in forma $n', () => {
    const sql = 'SELECT * FROM t WHERE a = $1';
    expect(toNumberedPlaceholders(sql)).toEqual({ sql, count: 0 });
  });

  test('rifiuta un argomento che non è una stringa', () => {
    expect(() => toNumberedPlaceholders(null)).toThrow(TypeError);
    expect(() => toNumberedPlaceholders(42)).toThrow(/must be a string/);
  });
});

describe('placeholderLeveler — ciò che NON è un segnaposto', () => {
  test('un ? dentro una stringa con apici resta intatto', () => {
    const r = toNumberedPlaceholders("SELECT * FROM t WHERE a = 'c\u00e8 un ? qui' AND b = ?");
    expect(r.count).toBe(1);
    expect(r.sql).toBe("SELECT * FROM t WHERE a = 'c\u00e8 un ? qui' AND b = $1");
  });

  test('il BACKSLASH non è un escape: è SQL standard, non MySQL', () => {
    // In SQL standard l'apice si raddoppia (''), il backslash NON ha significato.
    // MySQL/MariaDB lo accettano come escape (finché NO_BACKSLASH_ESCAPES è
    // disattivo), ma il leveler gira SOLO sul percorso PostgreSQL — il driver
    // mariadb non lo invoca, perché MariaDB usa già `?`. Il comportamento è quindi
    // corretto per il solo motore che lo attraversa, ed è fissato qui per
    // iscritto: con `\'` la stringa si CHIUDE, e ciò che segue è codice.
    const r = toNumberedPlaceholders("SELECT 'a\\' AS s, ? AS p");
    expect(r.count).toBe(1);
  });

  test("l'escape per raddoppio ('') non chiude la stringa troppo presto", () => {
    const r = toNumberedPlaceholders("SELECT 'l''ora: ? ' AS s, ? AS p");
    expect(r.count).toBe(1);
    expect(r.sql).toBe("SELECT 'l''ora: ? ' AS s, $1 AS p");
  });

  test('un ? dentro un identificatore citato resta intatto', () => {
    const r = toNumberedPlaceholders('SELECT "col?onna" FROM t WHERE a = ?');
    expect(r.sql).toBe('SELECT "col?onna" FROM t WHERE a = $1');
    expect(r.count).toBe(1);
  });

  test('un ? dentro un identificatore con backtick resta intatto', () => {
    const r = toNumberedPlaceholders('SELECT `col?` FROM t WHERE a = ?');
    expect(r.sql).toBe('SELECT `col?` FROM t WHERE a = $1');
  });

  test('un ? in un commento di riga resta intatto', () => {
    const r = toNumberedPlaceholders('SELECT 1 -- davvero? sì\nWHERE a = ?');
    expect(r.sql).toBe('SELECT 1 -- davvero? sì\nWHERE a = $1');
    expect(r.count).toBe(1);
  });

  test('un ? in un commento di blocco resta intatto', () => {
    const r = toNumberedPlaceholders('SELECT 1 /* e questo? */ WHERE a = ?');
    expect(r.sql).toBe('SELECT 1 /* e questo? */ WHERE a = $1');
    expect(r.count).toBe(1);
  });

  test('un commento di blocco mai chiuso consuma fino alla fine', () => {
    const r = toNumberedPlaceholders('SELECT 1 /* aperto ? e mai chiuso');
    expect(r.count).toBe(0);
  });

  test('gli operatori JSON di PostgreSQL che contengono ? non sono segnaposto', () => {
    // ?| ?& ?-| ?# ?- esistono in PostgreSQL per JSONB e geometrie: convertirli
    // produrrebbe SQL sintatticamente valido e semanticamente diverso.
    expect(toNumberedPlaceholders("SELECT * FROM t WHERE dati ?| array['a','b']").count).toBe(0);
    expect(toNumberedPlaceholders("SELECT * FROM t WHERE dati ?& array['a']").count).toBe(0);
    expect(toNumberedPlaceholders('SELECT * FROM t WHERE a ?-| b').count).toBe(0);
    expect(toNumberedPlaceholders('SELECT * FROM t WHERE a ?# b').count).toBe(0);
  });

  test("l'operatore di esistenza ? da solo È un segnaposto", () => {
    // `dati ? 'chiave'` in PostgreSQL è l'esistenza di chiave JSONB, e qui viene
    // convertito. È un LIMITE DICHIARATO: chi usa quell'operatore passa da
    // getNativeDriver(), che non attraversa il leveler. Il test lo fissa per
    // iscritto, così il comportamento non cambia per distrazione.
    expect(toNumberedPlaceholders("SELECT * FROM t WHERE dati ? 'chiave'").count).toBe(1);
  });

  test('`?||` è un segnaposto seguito da concatenazione — rilievo 8 della revisione', () => {
    // ⚠ IL DIFETTO: `?||'x'` veniva letto come l'operatore JSONB `?|`, quindi il
    // segnaposto non era convertito né contato, e PostgreSQL rifiutava la query con
    // un errore di conteggio dei parametri. Rumoroso, ma su una query corretta.
    // Il discriminante è il carattere successivo: `?|` seguito da un altro `|` è
    // `?` + `||`.
    expect(toNumberedPlaceholders("SELECT ?||'x'")).toEqual({ sql: "SELECT $1||'x'", count: 1 });
    expect(toNumberedPlaceholders("SELECT ? || ' x'")).toEqual({ sql: "SELECT $1 || ' x'", count: 1 });
    expect(toNumberedPlaceholders('SELECT a || ? || b')).toMatchObject({ count: 1 });
  });

  test("l'ordine degli operatori è dal più lungo al più corto", () => {
    // Il riconoscimento è greedy: `?-|` va provato prima di `?-`, altrimenti il
    // secondo corrisponde e la barra resta fuori. La prima stesura aveva un ordine
    // solo parzialmente corretto.
    expect(toNumberedPlaceholders('SELECT * FROM t WHERE a ?-| b').count).toBe(0);
    expect(toNumberedPlaceholders('SELECT * FROM t WHERE a ?- b').count).toBe(0);
  });

  test('un cast :: non viene spezzato', () => {
    const r = toNumberedPlaceholders('SELECT a::text FROM t WHERE b = ?');
    expect(r.sql).toBe('SELECT a::text FROM t WHERE b = $1');
  });
});

describe('placeholderLeveler — countPlaceholders', () => {
  test('conta senza convertire, con la stessa logica', () => {
    const sql = "SELECT * FROM t WHERE a = ? AND b = 'x?y' AND c = ?";
    expect(countPlaceholders(sql)).toBe(2);
    expect(countPlaceholders(sql)).toBe(toNumberedPlaceholders(sql).count);
  });
});
