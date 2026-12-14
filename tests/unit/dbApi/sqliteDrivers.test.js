/**
 * I due driver SQLite, su file VERI (SPEC.it.md §3).
 *
 * Qui non si simula nulla: si apre un database su disco, ci si scrive, si fa una
 * transazione e la si disfa. Un driver è esattamente il punto in cui un test con
 * mock non dice niente — il contratto da verificare è con il motore, non con una
 * nostra idea del motore.
 *
 * ⚠ `better-sqlite3` NON è installato in un'installazione standard di ital8cms
 * (non è in package.json né nel lock). Questi test lo sanno e non lo pretendono:
 * verificano il ripiego quando manca, e il driver vero quando c'è. Il caso che
 * gira in CI è quindi normalmente il RIPIEGO — che è anche quello che non
 * verrebbe mai esercitato altrimenti.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const betterSqlite3 = require('../../../plugins/dbApi/lib/drivers/betterSqlite3');
const nodeSqlite = require('../../../plugins/dbApi/lib/drivers/nodeSqlite');
const writeTracker = require('../../../plugins/dbApi/lib/writeTracker');

/** Cartelle temporanee create dai test, da rimuovere alla fine. */
const temporanee = [];

function spazioTemporaneo(nome) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dbApi-${nome}-`));
  temporanee.push(dir);
  return { kind: 'file', dir, file: path.join(dir, `${nome}.db`) };
}

afterAll(() => {
  for (const dir of temporanee) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* best effort */ }
  }
});

beforeEach(() => { writeTracker._reset(); });

describe('node:sqlite — il driver di ripiego, che c\'è sempre', () => {
  test('è disponibile su questo Node', () => {
    const a = nodeSqlite.isAvailable();
    expect(a.ok).toBe(true);
    expect(typeof a.DatabaseClass).toBe('function');
  });

  test('la sonda risponde', async () => {
    await expect(nodeSqlite.probe()).resolves.toEqual({ ok: true });
  });

  test('CRUD completo su un file vero', async () => {
    const space = spazioTemporaneo('crud');
    const db = await nodeSqlite.openSpace(space);

    await db.exec('CREATE TABLE righe (id INTEGER PRIMARY KEY AUTOINCREMENT, titolo TEXT NOT NULL, pubblicato INTEGER NOT NULL DEFAULT 0)');

    const inserito = await db.run('INSERT INTO righe (titolo, pubblicato) VALUES (?, ?)', ['primo', 1]);
    expect(inserito.changes).toBe(1);
    expect(inserito.lastInsertId).toBe(1);

    await db.run('INSERT INTO righe (titolo, pubblicato) VALUES (?, ?)', ['bozza', 0]);

    const pubblicate = await db.all('SELECT titolo FROM righe WHERE pubblicato = ?', [1]);
    expect(pubblicate).toEqual([{ titolo: 'primo' }]);

    const una = await db.get('SELECT titolo FROM righe WHERE id = ?', [2]);
    expect(una).toEqual({ titolo: 'bozza' });

    const nessuna = await db.get('SELECT titolo FROM righe WHERE id = ?', [999]);
    expect(nessuna).toBeNull();

    const aggiornate = await db.run('UPDATE righe SET pubblicato = ? WHERE id = ?', [1, 2]);
    expect(aggiornate.changes).toBe(1);

    await db.close();
    expect(fs.existsSync(space.file)).toBe(true);
  });

  test('i parametri sono legati per POSIZIONE, non come oggetto nominato', async () => {
    // È LA differenza di node:sqlite da better-sqlite3: un array viene letto come
    // oggetto di parametri NOMINATI, quindi `stmt.all(params)` non lega niente e
    // serve `stmt.all(...params)`. Se lo spread sparisse dal driver, questo test
    // diventerebbe rosso — ed è l'unico punto in cui se ne accorgerebbe qualcuno.
    const space = spazioTemporaneo('bind');
    const db = await nodeSqlite.openSpace(space);
    await db.exec('CREATE TABLE t (a TEXT, b TEXT, c TEXT)');
    await db.run('INSERT INTO t (a, b, c) VALUES (?, ?, ?)', ['uno', 'due', 'tre']);
    expect(await db.get('SELECT * FROM t')).toEqual({ a: 'uno', b: 'due', c: 'tre' });
    await db.close();
  });

  test('la transazione viene disfatta su errore', async () => {
    const space = spazioTemporaneo('trx');
    const db = await nodeSqlite.openSpace(space);
    await db.exec('CREATE TABLE t (v TEXT)');
    await db.run('INSERT INTO t (v) VALUES (?)', ['prima']);

    await expect(db.transaction(async (trx) => {
      await trx.run('INSERT INTO t (v) VALUES (?)', ['dentro']);
      throw new Error('annulla');
    })).rejects.toThrow('annulla');

    expect(await db.all('SELECT v FROM t')).toEqual([{ v: 'prima' }]);
    await db.close();
  });

  test('la transazione riuscita persiste, e restituisce il valore', async () => {
    const space = spazioTemporaneo('trx-ok');
    const db = await nodeSqlite.openSpace(space);
    await db.exec('CREATE TABLE t (v TEXT)');

    const esito = await db.transaction(async (trx) => {
      await trx.run('INSERT INTO t (v) VALUES (?)', ['dentro']);
      return 'valore di ritorno';
    });

    expect(esito).toBe('valore di ritorno');
    expect(await db.all('SELECT v FROM t')).toEqual([{ v: 'dentro' }]);
    await db.close();
  });

  test('le scritture passano dal writeTracker, le letture no', async () => {
    // Il tracker serve allo spegnimento ordinato (SPEC §7): se una `run` non vi
    // passasse, un riavvio potrebbe tagliarla a metà senza che nulla lo segnali.
    const space = spazioTemporaneo('tracker');
    const db = await nodeSqlite.openSpace(space);
    await db.exec('CREATE TABLE t (v TEXT)');

    let durante = -1;
    const scrittura = db.transaction(async (trx) => {
      durante = writeTracker.getInFlight();
      await trx.run('INSERT INTO t (v) VALUES (?)', ['x']);
    });
    await scrittura;
    expect(durante).toBeGreaterThan(0);
    expect(writeTracker.getInFlight()).toBe(0);
    await db.close();
  });

  test('la cartella dello spazio viene creata se manca', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dbApi-mkdir-'));
    temporanee.push(base);
    const space = { kind: 'file', dir: path.join(base, 'a', 'b'), file: path.join(base, 'a', 'b', 'x.db') };
    expect(fs.existsSync(space.dir)).toBe(false);
    const db = await nodeSqlite.openSpace(space);
    expect(fs.existsSync(space.file)).toBe(true);
    await db.close();
  });

  test('rifiuta uno spazio che non è un file, dicendo cosa ha ricevuto', async () => {
    await expect(nodeSqlite.openSpace({ kind: 'schema', schema: 'x' }))
      .rejects.toThrow(/atteso uno spazio di tipo "file", ricevuto "schema"/);
  });

  test('espone l\'handle nativo', async () => {
    const space = spazioTemporaneo('native');
    const db = await nodeSqlite.openSpace(space);
    expect(db.native).toBeTruthy();
    expect(typeof db.native.prepare).toBe('function');
    expect(db.driverName).toBe('node:sqlite');
    await db.close();
  });
});

describe('better-sqlite3 — il driver predefinito, quando c\'è', () => {
  const presente = betterSqlite3.isAvailable().ok;

  test('isAvailable() risponde senza lanciare, in entrambi i casi', () => {
    const a = betterSqlite3.isAvailable();
    expect(typeof a.ok).toBe('boolean');
    if (!a.ok) {
      // Il messaggio deve dire COSA fare, non solo che manca: su una piattaforma
      // scoperta il pacchetto è installato e il `require` fallisce lo stesso.
      expect(a.reason).toMatch(/better-sqlite3/);
      expect(a.reason).toMatch(/README\.it\.md|non è caricabile/);
    }
  });

  const forse = presente ? test : test.skip;

  forse('CRUD completo su un file vero', async () => {
    const space = spazioTemporaneo('bs3');
    const db = await betterSqlite3.openSpace(space);
    await db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)');
    const r = await db.run('INSERT INTO t (v) VALUES (?)', ['x']);
    expect(r.changes).toBe(1);
    expect(await db.get('SELECT v FROM t WHERE id = ?', [1])).toEqual({ v: 'x' });
    await db.close();
  });

  forse('la transazione viene disfatta su errore', async () => {
    const space = spazioTemporaneo('bs3-trx');
    const db = await betterSqlite3.openSpace(space);
    await db.exec('CREATE TABLE t (v TEXT)');
    await expect(db.transaction(async (trx) => {
      await trx.run('INSERT INTO t (v) VALUES (?)', ['dentro']);
      throw new Error('annulla');
    })).rejects.toThrow('annulla');
    expect(await db.all('SELECT v FROM t')).toEqual([]);
    await db.close();
  });
});
