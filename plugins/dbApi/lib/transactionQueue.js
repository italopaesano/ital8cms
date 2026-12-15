/**
 * transactionQueue — serializes every operation on a shared connection.
 *
 * ⚠ NOME DA CONFERMARE: derivato da `core/json5UpdateQueue.js`, di cui è il
 * gemello per le connessioni invece che per i file. Tenuto in un posto solo, così
 * cambiarlo è una riga.
 *
 * PERCHÉ ESISTE — il difetto che chiude, misurato. I due driver SQLite guidano le
 * transazioni a mano (`BEGIN` / `COMMIT` / `ROLLBACK`), perché il
 * `db.transaction()` di `better-sqlite3` pretende una funzione **sincrona** mentre
 * il corpo di una transazione di dbApi è `async`. Ma la connessione è **una sola
 * per plugin**, e SQLite non conosce le transazioni annidate. Conseguenza, con un
 * `await` dentro il corpo:
 *
 *   richiesta A   BEGIN ──────────────────── (await) ──── ROLLBACK
 *   richiesta B              run() → changes: 1  ↑
 *                                     └── finisce DENTRO la transazione di A,
 *                                         e il ROLLBACK di A la annulla.
 *
 * La `run()` di B ha risposto « riuscito » e il suo dato non c'è più: è la forma
 * di guasto che `CLAUDE.md` descrive come « una modifica sparisce in silenzio, con
 * entrambi i chiamanti che leggono riuscito ». Due `transaction()` concorrenti
 * danno invece l'errore rumoroso `cannot start a transaction within a transaction`.
 *
 * PERCHÉ SERIALIZZA **TUTTE** LE OPERAZIONI, letture comprese, e non le sole
 * transazioni. Finché una transazione è aperta, qualunque altra operazione sulla
 * stessa connessione cade dentro di essa: una `run()` viene annullata dal
 * `ROLLBACK` altrui, e una `SELECT` legge dati non ancora confermati. Il costo di
 * coprire tutto è **nullo** nel caso normale, perché SQLite è sincrono e non cede
 * il controllo: la coda si svuota prima che qualcun altro possa entrarci.
 *
 * ⚠ VALE DENTRO UN PROCESSO, come `core/json5UpdateQueue.js` (REVIEW.md → B7).
 * Con `pm2 -i max` ogni processo serializza le proprie operazioni; a coordinare
 * più processi su un file SQLite è il lock del motore, non questa coda. Per
 * PostgreSQL e MariaDB il problema non si pone affatto: i loro driver prendono
 * una connessione **dedicata** dal pool per ogni transazione.
 */

'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');

/**
 * Una coda per connessione. La chiave è l'oggetto connessione stesso, non il suo
 * path: due connessioni allo stesso file sono due sessioni distinte per SQLite, e
 * accomunarle sarebbe una serializzazione più stretta del necessario.
 *
 * `WeakMap` e non `Map`: quando la connessione viene chiusa e dimenticata, la sua
 * coda sparisce con lei. Con una `Map` resterebbe una voce per ogni connessione
 * mai aperta, e non la libererebbe mai — lo stesso ragionamento che
 * `json5UpdateQueue` fa per i path.
 */
const queues = new WeakMap();

/**
 * Quale connessione sta occupando il turno nel contesto asincrono corrente.
 *
 * ⚠ PERCHÉ SERVE, e qual è il guasto che evita. Con la sola coda, un plugin che
 * dentro il corpo di una transazione usa per errore la connessione ESTERNA invece
 * del `trx` ricevuto si blocca: aspetterebbe il turno che la transazione stessa
 * sta occupando. Un blocco è un guasto peggiore del dato perso che la coda
 * corregge — si manifesta come una richiesta che non risponde più, senza un
 * messaggio.
 *
 * `AsyncLocalStorage` propaga il contesto attraverso gli `await`, quindi permette
 * di distinguere i due casi che altrimenti sono indistinguibili: un'altra
 * richiesta (legittima, deve aspettare) e un RIENTRO dall'interno dello stesso
 * turno (un errore di chi scrive il plugin, che va detto).
 */
const activeTurn = new AsyncLocalStorage();

/**
 * Esegue `task` quando la connessione è libera.
 *
 * @template T
 * @param {object} connectionKey - l'handle su cui serializzare (oggetto, non path)
 * @param {() => Promise<T>} task
 * @returns {Promise<T>} ciò che `task` restituisce; un suo errore si propaga
 * @throws {Error} se chiamata dall'interno del turno della STESSA connessione
 */
function enqueue(connectionKey, task) {
  // Rientro: siamo già dentro il turno di questa connessione. Aspettare
  // significherebbe aspettare sé stessi.
  if (activeTurn.getStore() === connectionKey) {
    return Promise.reject(new Error(
      '[dbApi] questa connessione è già impegnata in una transazione aperta dallo '
      + 'stesso flusso.\n'
      + '  Dentro il corpo di una transazione usa la connessione che ricevi:\n'
      + '    await db.transaction(async (trx) => { await trx.run(...) })\n'
      + '  non quella esterna:\n'
      + '    await db.transaction(async (trx) => { await db.run(...) })\n'
      + 'Senza questo controllo la chiamata resterebbe in attesa per sempre, senza '
      + 'un messaggio.'
    ));
  }

  const entry = queues.get(connectionKey) || { tail: Promise.resolve(), pending: 0 };
  entry.pending += 1;
  queues.set(connectionKey, entry);

  // Si riparte sia che il precedente sia riuscito sia che abbia fallito: un task
  // che lancia NON deve bloccare la coda per sempre. Stessa forma, e stessa
  // ragione, di core/json5UpdateQueue.js.
  const run = () => activeTurn.run(connectionKey, task);
  const current = entry.tail.then(run, run);

  // La coda prosegue anche dopo un fallimento, e senza lasciare una rejection non
  // gestita: `current` la propaga al chiamante, `tail` la ingoia di proposito.
  entry.tail = current.then(
    () => { entry.pending -= 1; },
    () => { entry.pending -= 1; }
  );

  return current;
}

/**
 * Quante operazioni risultano in attesa su una connessione. Per diagnostica e
 * per i test: in produzione nessuno deve prendere decisioni su questo numero.
 *
 * @param {object} connectionKey
 * @returns {number}
 */
function pendingOn(connectionKey) {
  const entry = queues.get(connectionKey);
  return entry ? entry.pending : 0;
}

module.exports = { enqueue, pendingOn };
