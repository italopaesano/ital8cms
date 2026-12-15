/**
 * CONCORRENZA sulla connessione condivisa — il presidio del difetto peggiore
 * trovato in revisione (14/12/2026).
 *
 * IL DIFETTO, misurato prima della correzione. I driver SQLite guidano le
 * transazioni a mano perché il `db.transaction()` di `better-sqlite3` pretende una
 * funzione sincrona, mentre il corpo di una transazione di dbApi è `async`. Ma la
 * connessione è **una sola per plugin**, e SQLite non conosce le transazioni
 * annidate:
 *
 *   richiesta A   BEGIN ──────────── (await) ──── ROLLBACK
 *   richiesta B          run() → changes: 1  ↑
 *                              └── finiva DENTRO la transazione di A, e il
 *                                  ROLLBACK di A la annullava.
 *
 * La `run()` di B rispondeva « riuscito » e il suo dato spariva: la forma di
 * guasto che CLAUDE.md descrive come « una modifica sparisce in silenzio, con
 * entrambi i chiamanti che leggono riuscito ».
 *
 * PERCHÉ UN TEST DI COMPORTAMENTO E NON UN CENSIMENTO. La classe esiste — « ogni
 * punto che apre una transazione su una connessione condivisa » — ed è presidiata
 * separatamente in `sharedConnectionCensus.test.js`. Questo file verifica
 * l'INVARIANTE osservabile, che un censimento strutturale non può vedere: il dato
 * scritto da un chiamante sopravvive al rollback di un altro.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const nodeSqlite = require('../../../plugins/dbApi/lib/drivers/nodeSqlite');
const betterSqlite3 = require('../../../plugins/dbApi/lib/drivers/betterSqlite3');
const transactionQueue = require('../../../plugins/dbApi/lib/transactionQueue');
const writeTracker = require('../../../plugins/dbApi/lib/writeTracker');

const temporanee = [];

async function dbTemporaneo(driver, nome) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dbApi-conc-${nome}-`));
  temporanee.push(dir);
  const db = await driver.openSpace({ kind: 'file', dir, file: path.join(dir, `${nome}.db`) });
  await db.exec('CREATE TABLE righe (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)');
  return db;
}

afterAll(() => {
  for (const dir of temporanee) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* best effort */ }
  }
});

beforeEach(() => { writeTracker._reset(); });

/** I driver da provare: better-sqlite3 solo se installato. */
const driver = [['node:sqlite', nodeSqlite]];
if (betterSqlite3.isAvailable().ok) driver.push(['better-sqlite3', betterSqlite3]);

describe.each(driver)('%s — concorrenza sulla connessione condivisa', (nomeDriver, drv) => {
  test('una scrittura concorrente NON viene annullata dal rollback altrui', async () => {
    // ⚠ È L'INVARIANTE CHE CONTA. Prima della coda, `esito.changes` valeva 1 e la
    // riga spariva: il chiamante leggeva « riuscito » su un dato che non c'era più.
    //
    // La concorrenza è quella REALE — due flussi che partono insieme, come due
    // richieste HTTP — non una chiamata annidata nel corpo della transazione: quella
    // è un errore di chi scrive il plugin, ed è presidiata più sotto.
    const db = await dbTemporaneo(drv, 'rollback');

    const transazioneCheFallisce = db.transaction(async (trx) => {
      await trx.run('INSERT INTO righe (v) VALUES (?)', ['dentro-la-transazione']);
      await new Promise((r) => setTimeout(r, 40));   // cede il controllo
      throw new Error('annulla');
    });

    // Parte mentre la transazione è aperta: senza la coda finirebbe dentro di essa.
    await new Promise((r) => setTimeout(r, 10));
    const scritturaAltrui = db.run('INSERT INTO righe (v) VALUES (?)', ['di-un-altro']);

    await expect(transazioneCheFallisce).rejects.toThrow('annulla');
    await expect(scritturaAltrui).resolves.toMatchObject({ changes: 1 });

    const sopravvissute = await db.all('SELECT v FROM righe ORDER BY id');
    // Il dato dell'altro chiamante deve esserci, e quello della transazione no.
    expect(sopravvissute.map((r) => r.v)).toEqual(['di-un-altro']);
    await db.close();
  });

  test('usare la connessione ESTERNA dentro una transazione è un errore che si spiega', async () => {
    // ⚠ Senza il rilevamento del rientro questa chiamata resterebbe in attesa per
    // sempre: aspetterebbe il turno che la transazione stessa sta occupando. Un
    // blocco è un guasto peggiore del dato perso, perché non dà un messaggio — si
    // manifesta come una richiesta che non risponde più.
    const db = await dbTemporaneo(drv, 'rientro');

    await expect(db.transaction(async (trx) => {
      await trx.run('INSERT INTO righe (v) VALUES (?)', ['corretta']);
      await db.run('INSERT INTO righe (v) VALUES (?)', ['sbagliata']);   // ← l'errore
    })).rejects.toThrow(/già impegnata in una transazione/);

    await db.close();
  }, 5000);

  test('due transazioni concorrenti non si annidano', async () => {
    // Prima della coda: `cannot start a transaction within a transaction`.
    const db = await dbTemporaneo(drv, 'annidate');

    const uno = db.transaction(async (trx) => {
      await trx.run('INSERT INTO righe (v) VALUES (?)', ['uno']);
      await new Promise((r) => setTimeout(r, 20));
      return 'uno';
    });
    const due = db.transaction(async (trx) => {
      await trx.run('INSERT INTO righe (v) VALUES (?)', ['due']);
      return 'due';
    });

    await expect(Promise.all([uno, due])).resolves.toEqual(['uno', 'due']);
    const righe = await db.all('SELECT v FROM righe ORDER BY id');
    expect(righe.map((r) => r.v).sort()).toEqual(['due', 'uno']);
    await db.close();
  });

  test('una transazione che fallisce NON blocca la coda per sempre', async () => {
    // Se la coda ripartisse solo sul successo, un corpo che lancia la lascerebbe
    // ferma e ogni operazione successiva attenderebbe all'infinito.
    const db = await dbTemporaneo(drv, 'sbloccata');

    await expect(db.transaction(async () => { throw new Error('esplode'); }))
      .rejects.toThrow('esplode');

    await expect(db.run('INSERT INTO righe (v) VALUES (?)', ['dopo']))
      .resolves.toMatchObject({ changes: 1 });
    await db.close();
  });

  test('le letture concorrenti non vedono dati non confermati', async () => {
    // Una SELECT di un ALTRO flusso, mentre una transazione è aperta, leggerebbe
    // righe che il rollback sta per cancellare: una lettura sporca dentro lo stesso
    // processo. Con la coda, la lettura attende il proprio turno e vede lo stato
    // dopo il rollback.
    const db = await dbTemporaneo(drv, 'dirty');

    const transazione = db.transaction(async (trx) => {
      await trx.run('INSERT INTO righe (v) VALUES (?)', ['provvisoria']);
      await new Promise((r) => setTimeout(r, 40));
      throw new Error('annulla');
    });

    await new Promise((r) => setTimeout(r, 10));
    const lettura = db.all('SELECT v FROM righe');

    await expect(transazione).rejects.toThrow('annulla');
    await expect(lettura).resolves.toEqual([]);
    await db.close();
  });

  test('la connessione DENTRO la transazione non rientra in coda', async () => {
    // Se il corpo ricevesse una connessione serializzata, aspetterebbe il turno
    // che la transazione stessa sta occupando: un blocco che si manifesta come
    // test in timeout, non come errore.
    const db = await dbTemporaneo(drv, 'noblocco');
    const esito = await db.transaction(async (trx) => {
      await trx.run('INSERT INTO righe (v) VALUES (?)', ['a']);
      await trx.run('INSERT INTO righe (v) VALUES (?)', ['b']);
      return (await trx.all('SELECT v FROM righe')).length;
    });
    expect(esito).toBe(2);
    await db.close();
  }, 5000);

  test('le operazioni in sequenza restano ordinate', async () => {
    const db = await dbTemporaneo(drv, 'ordine');
    await Promise.all([
      db.run('INSERT INTO righe (v) VALUES (?)', ['1']),
      db.run('INSERT INTO righe (v) VALUES (?)', ['2']),
      db.run('INSERT INTO righe (v) VALUES (?)', ['3']),
    ]);
    const righe = await db.all('SELECT v FROM righe ORDER BY id');
    expect(righe.map((r) => r.v)).toEqual(['1', '2', '3']);
    await db.close();
  });
});

describe('transactionQueue — la coda in sé', () => {
  test('serializza: il secondo task non parte prima che il primo finisca', async () => {
    const chiave = {};
    const ordine = [];
    const a = transactionQueue.enqueue(chiave, async () => {
      ordine.push('a-inizio');
      await new Promise((r) => setTimeout(r, 30));
      ordine.push('a-fine');
    });
    const b = transactionQueue.enqueue(chiave, async () => { ordine.push('b'); });
    await Promise.all([a, b]);
    expect(ordine).toEqual(['a-inizio', 'a-fine', 'b']);
  });

  test('chiavi diverse NON si bloccano a vicenda', async () => {
    // Due connessioni allo stesso file sono due sessioni distinte per SQLite:
    // accomunarle sarebbe una serializzazione più stretta del necessario.
    const ordine = [];
    const a = transactionQueue.enqueue({}, async () => {
      await new Promise((r) => setTimeout(r, 30));
      ordine.push('lenta');
    });
    const b = transactionQueue.enqueue({}, async () => { ordine.push('veloce'); });
    await Promise.all([a, b]);
    expect(ordine).toEqual(['veloce', 'lenta']);
  });

  test('un task che lancia propaga l\'errore E lascia la coda utilizzabile', async () => {
    const chiave = {};
    await expect(transactionQueue.enqueue(chiave, async () => { throw new Error('x'); }))
      .rejects.toThrow('x');
    await expect(transactionQueue.enqueue(chiave, async () => 'dopo')).resolves.toBe('dopo');
  });

  test('pendingOn torna a zero quando la coda si svuota', async () => {
    const chiave = {};
    const p = transactionQueue.enqueue(chiave, async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(transactionQueue.pendingOn(chiave)).toBe(1);
    await p;
    expect(transactionQueue.pendingOn(chiave)).toBe(0);
  });

  test('una connessione mai vista non ha coda', () => {
    expect(transactionQueue.pendingOn({})).toBe(0);
  });
});
