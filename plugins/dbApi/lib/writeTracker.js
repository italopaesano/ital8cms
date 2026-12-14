/**
 * writeTracker — counts in-flight writes so shutdown can wait for them.
 *
 * PERCHÉ ESISTE (SPEC.it.md §7). « Le scritture hanno la precedenza »: quando
 * arriva una richiesta di riavvio o spegnimento, `dbApi` attende che le scritture
 * in corso siano concluse prima di lasciar procedere. Non si interrompe una
 * transazione a metà.
 *
 * E se la richiesta arriva MENTRE una scrittura è in corso, va emesso un warning
 * nel log che lo dichiari: non è un errore, ma chi legge i log deve poter
 * collegare un riavvio lento alla sua causa.
 *
 * COME FUNZIONA: un contatore e una lista di promesse in attesa. Ogni scrittura
 * si registra con `begin()` e si chiude con `end()`; `drain()` risolve quando il
 * contatore torna a zero.
 *
 * ⚠ VALE DENTRO UN PROCESSO. Con più processi (`pm2 -i max`) ciascuno attende le
 * PROPRIE scritture: è lo stesso limite, dichiarato, di `core/json5UpdateQueue.js`
 * (REVIEW.md → B7). Non è un lock distribuito e non pretende di esserlo.
 */

'use strict';

/** Quante scritture risultano in volo, per diagnostica. */
let inFlight = 0;

/** Risolutori in attesa che il contatore torni a zero. */
let waiters = [];

/** Alza la bandiera una volta sola: il warning non va ripetuto a ogni scrittura. */
let shutdownRequested = false;

/**
 * Registra l'inizio di una scrittura.
 * @returns {() => void} la funzione che ne registra la fine. Va chiamata SEMPRE,
 *   anche in caso di errore: i chiamanti la mettono in un `finally`.
 */
function begin() {
  inFlight += 1;
  let closed = false;
  return function end() {
    // Idempotente: una doppia chiamata non deve far scendere il contatore sotto
    // zero, perché un contatore negativo renderebbe `drain()` immediato e
    // vanificherebbe in silenzio tutta la garanzia.
    if (closed) return;
    closed = true;
    inFlight -= 1;
    if (inFlight <= 0) {
      inFlight = 0;
      const pending = waiters;
      waiters = [];
      for (const resolve of pending) resolve();
    }
  };
}

/**
 * Esegue una funzione contandola come scrittura in volo.
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function track(fn) {
  const end = begin();
  try {
    return await fn();
  } finally {
    end();
  }
}

/**
 * Attende che tutte le scritture in volo siano concluse.
 *
 * @param {object} [options]
 * @param {number} [options.timeoutMs=10000] - oltre questo tempo si smette di
 *   aspettare. Un'attesa senza limite trasformerebbe una scrittura bloccata in un
 *   processo che non si spegne più, e un servizio che non risponde a SIGTERM
 *   viene ucciso dal supervisore: l'attesa infinita produrrebbe proprio
 *   l'interruzione brutale che vuole evitare.
 * @returns {Promise<{drained: boolean, remaining: number}>} `drained: false`
 *   significa che il timeout è scaduto con scritture ancora in volo.
 */
async function drain({ timeoutMs = 10000 } = {}) {
  if (inFlight === 0) return { drained: true, remaining: 0 };

  let timer;
  const timedOut = new Promise((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
  const emptied = new Promise((resolve) => { waiters.push(() => resolve('empty')); });

  const outcome = await Promise.race([emptied, timedOut]);
  clearTimeout(timer);
  return { drained: outcome === 'empty', remaining: inFlight };
}

/**
 * Dichiara che è stata chiesta una chiusura.
 *
 * @returns {{first: boolean, inFlight: number}} `first` è vero solo la prima
 *   volta: serve al chiamante per emettere il warning una volta sola, invece di
 *   riempire il log a ogni segnale ripetuto.
 */
function requestShutdown() {
  const first = !shutdownRequested;
  shutdownRequested = true;
  return { first, inFlight };
}

/** @returns {boolean} se una chiusura è stata chiesta. */
function isShutdownRequested() {
  return shutdownRequested;
}

/** @returns {number} scritture in volo, per diagnostica e per i test. */
function getInFlight() {
  return inFlight;
}

/**
 * Riporta il tracker allo stato iniziale. **Solo per i test**: in produzione il
 * ciclo di vita del processo è il ciclo di vita del tracker.
 */
function _reset() {
  inFlight = 0;
  waiters = [];
  shutdownRequested = false;
}

module.exports = {
  begin, track, drain, requestShutdown, isShutdownRequested, getInFlight, _reset,
};
