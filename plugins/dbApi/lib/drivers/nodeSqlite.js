/**
 * drivers/nodeSqlite — SQLite through Node's built-in `node:sqlite`.
 *
 * È il **ripiego automatico** del driver SQLite (SPEC.it.md §3): entra in azione
 * quando `better-sqlite3` non è caricabile — piattaforma senza binario pronto
 * (ARM a 32 bit, FreeBSD, x86 a 32 bit) o installazione che non ha i 27 MB.
 *
 * PERCHÉ FUNZIONA SEMPRE: è compilato dentro il binario di Node, non installa
 * nulla, e ogni versione di Node supportata dal progetto lo esegue senza flag
 * (serve la 22.13, e `engines.node` chiede di più).
 *
 * ⚠ DUE DIFFERENZE DA `better-sqlite3`, ed entrambe sono qui dentro apposta —
 * SPEC §3 le chiama « da isolare dentro il driver, non da propagare ai plugin »:
 *
 *   1. I PARAMETRI VANNO PASSATI SPREAD. `node:sqlite` legge un array come un
 *      oggetto di parametri NOMINATI, quindi `stmt.all(params)` non fa quello che
 *      sembra: serve `stmt.all(...params)`.
 *   2. IL NOME DELLA CLASSE CAMBIA CON NODE. È `DatabaseSync` da Node 22.13 a
 *      26.10; da Node 26.11 esiste anche `Database`, e le due sono la stessa
 *      cosa. Qui si prende quella che c'è.
 *
 * Può emettere un `ExperimentalWarning` e la documentazione ufficiale lo
 * marca *release candidate*: è una delle ragioni per cui è il ripiego e non il
 * predefinito.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const writeTracker = require('../writeTracker');
const transactionQueue = require('../transactionQueue');

const ENGINE = 'sqlite';
const DRIVER_NAME = 'node:sqlite';

const RETURNS_ROWS = /^\s*(?:with\b[\s\S]*?\bselect\b|select|pragma|explain|values)/i;

/**
 * Il modulo è disponibile su QUESTO Node?
 * @returns {{ok: true, DatabaseClass: Function} | {ok: false, reason: string}}
 */
function isAvailable() {
  try {
    // eslint-disable-next-line global-require
    const mod = require('node:sqlite');
    // `Database` da Node 26.11, `DatabaseSync` da Node 22.13: la seconda esiste
    // ancora come alias, ma preferire la nuova evita una deprecazione futura.
    const DatabaseClass = mod.Database || mod.DatabaseSync;
    if (typeof DatabaseClass !== 'function') {
      return {
        ok: false,
        reason: 'node:sqlite è caricabile ma non espone né Database né DatabaseSync '
          + `(export visti: ${Object.keys(mod).join(', ')})`,
      };
    }
    return { ok: true, DatabaseClass };
  } catch (err) {
    return {
      ok: false,
      reason: `node:sqlite non è disponibile su questo Node (${process.version}): `
        + `${err.message.split('\n')[0]}. Richiede Node 22.13 o superiore.`,
    };
  }
}

/**
 * @returns {Promise<{ok: true} | {ok: false, reason: string}>}
 */
async function probe() {
  const available = isAvailable();
  if (!available.ok) return { ok: false, reason: available.reason };
  try {
    const db = new available.DatabaseClass(':memory:');
    db.prepare('select 1 as ok').get();
    db.close();
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: `apertura di prova fallita: ${err.message.split('\n')[0]}` };
  }
}

/**
 * @param {{kind: 'file', file: string, dir: string}} space
 * @param {object} [engineConfig]
 * @returns {Promise<object>}
 */
async function openSpace(space, engineConfig = {}) {
  if (!space || space.kind !== 'file') {
    throw new Error(`drivers/nodeSqlite: atteso uno spazio di tipo "file", ricevuto "${space && space.kind}"`);
  }
  const available = isAvailable();
  if (!available.ok) throw new Error(`drivers/nodeSqlite: ${available.reason}`);

  fs.mkdirSync(path.dirname(space.file), { recursive: true });

  const db = new available.DatabaseClass(space.file);
  if (engineConfig.journalMode !== 'off') {
    db.exec(`PRAGMA journal_mode = ${engineConfig.journalMode || 'WAL'}`);
  }
  db.exec('PRAGMA foreign_keys = ON');

  return buildConnection(db, space);
}

/**
 * Avvolge l'handle di node:sqlite nel contratto comune.
 *
 * ⚠ OGNI OPERAZIONE PASSA DALLA CODA: stessa ragione del driver
 * `better-sqlite3` — connessione unica, nessuna transazione annidata, corpo
 * `async`. Vedi `lib/transactionQueue.js` per il difetto che chiude.
 *
 * @param {object} db
 * @param {object} space
 * @param {{serialize?: boolean}} [options]
 * @returns {object}
 */
function buildConnection(db, space, { serialize = true } = {}) {
  const inTurn = serialize ? (fn) => transactionQueue.enqueue(db, fn) : (fn) => fn();

  return {
    engine: ENGINE,
    driverName: DRIVER_NAME,
    space,

    // Lo spread è LA differenza da better-sqlite3: senza, un array verrebbe
    // interpretato come oggetto di parametri nominati e nessun `?` sarebbe legato.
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
          changes: Number(info.changes),
          lastInsertId: info.lastInsertRowid === undefined || info.lastInsertRowid === null
            ? null
            : Number(info.lastInsertRowid),
        };
      }));
    },

    async exec(sql) {
      return inTurn(() => writeTracker.track(async () => { db.exec(sql); }));
    },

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

    get native() { return db; },

    async close() { db.close(); },

    returnsRows(sql) { return RETURNS_ROWS.test(sql); },
  };
}

module.exports = { ENGINE, DRIVER_NAME, isAvailable, probe, openSpace };
