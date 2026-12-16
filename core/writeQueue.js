/**
 * writeQueue — serializza task per chiave, una coda indipendente per consumatore.
 *
 * ⚠ NOME DA CONFERMARE. Terzo modulo della famiglia, dopo
 * `core/json5UpdateQueue.js` (per file `.json5`) e
 * `plugins/dbApi/lib/transactionQueue.js` (per connessioni di database).
 *
 * ─── PERCHÉ ESISTE: la terza copia si promuove ───────────────────────────────
 * La logica — una catena di promesse per chiave, che riparte anche dopo un
 * fallimento e si libera quando l'ultimo accodato ha finito — era scritta due
 * volte. La fase 2 dello shutdown dei plugin ne avrebbe richiesta una terza, per
 * i flush periodici di `analytics`, `rateLimiter`, `sentinel` e `urlRedirect`:
 * la regola del progetto è che a quel punto si promuove invece di ricopiare
 * (lo stesso percorso di `core/safeConfigWrite.js`).
 *
 * ─── PERCHÉ UNA FACTORY E NON UNA MAP CONDIVISA ──────────────────────────────
 * Sembrerebbe più semplice tenere **una** Map globale. Non si può, ed è un
 * vincolo misurato: `json5UpdateQueue.pendingQueueCount()` è usata **in
 * produzione** dal plugin `idleWatch` per **vietare un riavvio non presidiato**
 * mentre una scrittura è a metà, e il suo stesso commento dichiara che «non è
 * rimovibile né modificabile nella semantica senza rompere un veto di
 * sicurezza». Una Map condivisa le farebbe contare anche i flush dei plugin:
 * il veto diventerebbe più largo — forse persino più giusto — ma sarebbe un
 * cambiamento di comportamento che nessuno ha chiesto, in un punto di sicurezza.
 *
 * Con la factory ogni consumatore ha la **propria** Map: `json5UpdateQueue`
 * conta quello che contava prima, e i plugin contano i propri.
 *
 * ─── IL LIMITE, DICHIARATO ───────────────────────────────────────────────────
 * Vale **dentro un processo**. Con `pm2 -i max` ogni processo serializza le
 * proprie scritture; a coordinare più processi sullo stesso file non c'è nulla
 * (REVIEW.md → B7). Non è un lock e non pretende di esserlo.
 *
 * @module core/writeQueue
 */

'use strict';

/**
 * Crea una coda indipendente.
 *
 * @param {object} [options]
 * @param {(key: *) => *} [options.normalizeKey] - normalizza la chiave prima di
 *   usarla. Serve ai consumatori che accodano per **percorso**: due chiamanti che
 *   nominano lo stesso file in modi diversi devono finire nella stessa coda,
 *   altrimenti la serializzazione è un'illusione. Di default la chiave è usata
 *   così com'è (adatto a chiavi già canoniche, o a oggetti).
 * @returns {{enqueue: Function, pendingCount: Function, pendingOn: Function}}
 */
function createWriteQueue({ normalizeKey } = {}) {
  /**
   * Una coda per chiave: `{ tail, pending }`.
   *
   * `pending` serve solo a liberare la voce quando l'ultimo accodato ha finito:
   * senza, la Map crescerebbe di un'entry per ogni chiave mai toccata e non la
   * libererebbe mai.
   */
  const queues = new Map();

  const toKey = typeof normalizeKey === 'function' ? normalizeKey : (k) => k;

  /**
   * Esegue `task` quando la chiave è libera, e lascia la coda pulita in ogni caso.
   *
   * @template T
   * @param {*} key
   * @param {() => Promise<T>|T} task
   * @returns {Promise<T>} ciò che `task` restituisce; un suo errore si propaga al
   *   chiamante, ma NON blocca la coda per i successivi.
   */
  function enqueue(key, task) {
    const k = toKey(key);
    const entry = queues.get(k) || { tail: Promise.resolve(), pending: 0 };
    entry.pending += 1;
    queues.set(k, entry);

    // Si parte sia che il precedente sia riuscito sia che abbia fallito: un task
    // che lancia NON deve bloccare la coda per sempre.
    const run = () => task();
    const current = entry.tail.then(run, run);

    // La coda tiene una promessa che non rigetta mai: un rigetto non gestito
    // arriverebbe a `unhandledRejection` → processSafetyNet → uscita del processo.
    entry.tail = current.then(() => {}, () => {});
    entry.tail.then(() => {
      entry.pending -= 1;
      if (entry.pending === 0 && queues.get(k) === entry) queues.delete(k);
    });

    return current;
  }

  /**
   * Su quante chiavi c'è un task in corso adesso.
   * @returns {number}
   */
  function pendingCount() {
    return queues.size;
  }

  /**
   * Quanti task in attesa su UNA chiave. Per diagnostica e per i test.
   * @param {*} key
   * @returns {number}
   */
  function pendingOn(key) {
    const entry = queues.get(toKey(key));
    return entry ? entry.pending : 0;
  }

  return { enqueue, pendingCount, pendingOn };
}

module.exports = { createWriteQueue };
