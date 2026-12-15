/**
 * drivers/betterSqlite3 — SQLite through the `better-sqlite3` npm package.
 *
 * È il driver SQLite **predefinito** (SPEC.it.md §3). La ragione per cui lo è
 * cambiata nel dicembre 2026: la compilazione non serve più. Il pacchetto npm
 * porta otto binari N-API già pronti (linux/darwin/win32 × x64/arm64, più Linux
 * musl) e non ha script di installazione — misurato: 1,3 secondi.
 *
 * NON copre: ARM a 32 bit, FreeBSD, x86 a 32 bit. E su quelle piattaforme
 * l'installazione RIESCE COMUNQUE, in silenzio: il guasto arriva alla prima
 * `require`. È per questo che `isAvailable()` non si limita a guardare se il
 * pacchetto è installato — prova a caricarlo davvero — e per questo esiste il
 * driver di ripiego `nodeSqlite`.
 *
 * SINCRONO SOTTO, ASINCRONO SOPRA. `better-sqlite3` è sincrono per natura.
 * L'API che i plugin vedono è `async` lo stesso (SPEC §5): altrimenti cambiando
 * motore cambierebbe la firma di ogni chiamata di ogni plugin.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const writeTracker = require('../writeTracker');
const transactionQueue = require('../transactionQueue');

const ENGINE = 'sqlite';
const DRIVER_NAME = 'better-sqlite3';

/** Riconosce le istruzioni che restituiscono righe. */
const RETURNS_ROWS = /^\s*(?:with\b[\s\S]*?\bselect\b|select|pragma|explain|values)/i;

/**
 * Il modulo è caricabile su QUESTA macchina?
 *
 * Non basta `require.resolve`: su una piattaforma scoperta il pacchetto è
 * installato e risolvibile, ed è il `require` a fallire con MODULE_NOT_FOUND
 * perché cerca un binario che nessuno script ha costruito. Quindi si carica.
 *
 * @returns {{ok: true, module: Function} | {ok: false, reason: string}}
 */
function isAvailable() {
  try {
    // eslint-disable-next-line global-require
    const mod = require('better-sqlite3');
    return { ok: true, module: mod };
  } catch (err) {
    const isMissing = err && (err.code === 'MODULE_NOT_FOUND' || err.code === 'ERR_MODULE_NOT_FOUND');
    const reason = isMissing
      ? `il pacchetto "better-sqlite3" non è caricabile (${err.message.split('\n')[0]}). `
        + 'Se è installato, la piattaforma potrebbe non avere un binario pronto '
        + '(ARM a 32 bit, FreeBSD, x86 a 32 bit): vedi README.it.md → ricompilare.'
      : `il caricamento di "better-sqlite3" è fallito: ${err.message.split('\n')[0]}`;
    return { ok: false, reason };
  }
}

/**
 * Verifica che si possa davvero aprire un database con questo driver.
 * Per SQLite « connettersi » significa poter scrivere su disco, quindi la sonda
 * usa un database in memoria: la scrivibilità del disco è verificata altrove, dal
 * gate di `getWritablePaths()` (SPEC §4), e duplicarla qui darebbe due messaggi
 * diversi per lo stesso guasto.
 *
 * @returns {Promise<{ok: true} | {ok: false, reason: string}>}
 */
async function probe() {
  const available = isAvailable();
  if (!available.ok) return { ok: false, reason: available.reason };
  try {
    const db = new available.module(':memory:');
    db.prepare('select 1 as ok').get();
    db.close();
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: `apertura di prova fallita: ${err.message.split('\n')[0]}` };
  }
}

/**
 * Apre lo spazio dati di un plugin.
 *
 * @param {{kind: 'file', file: string, dir: string}} space - da spaceResolver
 * @param {object} [engineConfig]
 * @returns {Promise<object>} una connessione conforme al contratto comune
 */
async function openSpace(space, engineConfig = {}) {
  if (!space || space.kind !== 'file') {
    throw new Error(`drivers/betterSqlite3: atteso uno spazio di tipo "file", ricevuto "${space && space.kind}"`);
  }
  const available = isAvailable();
  if (!available.ok) throw new Error(`drivers/betterSqlite3: ${available.reason}`);

  // Creazione PIGRA della cartella: SPEC §4. La scrivibilità è già stata sondata
  // al boot, quindi qui un fallimento è un guasto vero e va propagato.
  fs.mkdirSync(path.dirname(space.file), { recursive: true });

  const Database = available.module;
  const db = new Database(space.file);

  // WAL: lettori e scrittore non si bloccano a vicenda. È la ragione per cui
  // SPEC §4 cita la concorrenza fra i vantaggi dei file separati — con WAL il
  // vantaggio è reale anche dentro un singolo spazio.
  if (engineConfig.journalMode !== 'off') {
    db.pragma(`journal_mode = ${engineConfig.journalMode || 'WAL'}`);
  }
  db.pragma('foreign_keys = ON');

  return buildConnection(db, space);
}

/**
 * Avvolge l'handle di better-sqlite3 nel contratto comune.
 *
 * ⚠ OGNI OPERAZIONE PASSA DALLA CODA (`transactionQueue`), e non solo le
 * transazioni. La connessione è **una sola per plugin** e SQLite non conosce le
 * transazioni annidate: finché una transazione è aperta in attesa del suo corpo
 * `async`, qualunque altra operazione sulla stessa connessione cade dentro di
 * essa — una `run()` viene annullata dal `ROLLBACK` altrui dopo aver risposto
 * « riuscito », e una `SELECT` legge dati non confermati.
 *
 * @param {object} db
 * @param {object} space
 * @param {{serialize?: boolean}} [options] - `serialize: false` per la
 *   connessione passata al corpo di una transazione: è GIÀ dentro il turno della
 *   coda, e rimetterla in fila la farebbe aspettare sé stessa (blocco).
 * @returns {object}
 */
function buildConnection(db, space, { serialize = true } = {}) {
  /** Esegue `fn` nel turno della connessione, o subito se già dentro un turno. */
  const inTurn = serialize ? (fn) => transactionQueue.enqueue(db, fn) : (fn) => fn();

  return {
    engine: ENGINE,
    driverName: DRIVER_NAME,
    space,

    async all(sql, params = []) {
      return inTurn(async () => db.prepare(sql).all(...params));
    },

    async get(sql, params = []) {
      return inTurn(async () => {
        const row = db.prepare(sql).get(...params);
        return row === undefined ? null : row;
      });
    },

    async run(sql, params = []) {
      return inTurn(() => writeTracker.track(async () => {
        const info = db.prepare(sql).run(...params);
        return {
          changes: info.changes,
          lastInsertId: info.lastInsertRowid === undefined ? null : info.lastInsertRowid,
        };
      }));
    },

    async exec(sql) {
      return inTurn(() => writeTracker.track(async () => { db.exec(sql); }));
    },

    /**
     * Transazione. `better-sqlite3` ha `db.transaction()`, ma richiede una
     * funzione SINCRONA: qui il corpo è `async` per contratto, quindi la
     * transazione si guida a mano con BEGIN/COMMIT/ROLLBACK — ed è esattamente
     * per questo che serve la coda.
     *
     * ⚠ Il corpo riceve una connessione con `serialize: false`: è già nel turno.
     */
    async transaction(fn) {
      return inTurn(() => writeTracker.track(async () => {
        db.exec('BEGIN');
        try {
          const result = await fn(buildConnection(db, space, { serialize: false }));
          db.exec('COMMIT');
          return result;
        } catch (err) {
          try { db.exec('ROLLBACK'); } catch (_) { /* già chiusa: l'errore vero è err */ }
          throw err;
        }
      }));
    },

    /** L'handle nativo — `getNativeDriver()` di SPEC §5. */
    get native() { return db; },

    async close() { db.close(); },

    /** Lo SQL che un plugin scrive passa di qui senza modifiche: SQLite usa `?`. */
    returnsRows(sql) { return RETURNS_ROWS.test(sql); },
  };
}

module.exports = { ENGINE, DRIVER_NAME, isAvailable, probe, openSpace };
