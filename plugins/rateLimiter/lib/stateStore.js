/**
 * stateStore.js
 *
 * Persistenza dello stato "caldo" del motore (contatori e blocchi attivi).
 * Lo stato vive in memoria nel RateLimitEngine; questo modulo lo salva
 * periodicamente su state/activeBlocks.json5 (scrittura atomica temp+rename) e
 * lo ricarica al boot, così i blocchi sopravvivono ai riavvii del server.
 *
 * Segue lo stesso pattern di urlRedirect/lib/hitCounter.js (timer con unref,
 * flush solo se dirty, handler SIGTERM/SIGINT per il flush finale).
 *
 * NOTA: i timestamp nello stato sono in epoch ms (machine-readable). L'audit
 * leggibile dall'uomo è separato (attemptLog.js, con timestamp ISO).
 */

'use strict';

const fs = require('fs');
const path = require('path');
const fsp = require('fs').promises;
const logger = require('../../../core/logger');
const { createWriteQueue } = require('../../../core/writeQueue');
const loadJson5 = require('../../../core/loadJson5');

const LOG_PREFIX = 'rateLimiter';
const JSON5_HEADER = '// This file follows the JSON5 standard - comments and trailing commas are supported\n';

/**
 * Coda di scrittura, per percorso. Istanza propria: non va condivisa con
 * `core/json5UpdateQueue`, il cui `pendingQueueCount()` alimenta un veto di
 * riavvio in `idleWatch` e deve continuare a contare solo ciò che contava.
 */
const writeQueue = createWriteQueue({ normalizeKey: (filePath) => path.resolve(filePath) });

class StateStore {
  /**
   * @param {string} pluginFolder - Path assoluto della cartella del plugin
   * @param {object} engine - Istanza di RateLimitEngine (espone serialize/load/dirty)
   * @param {object} config - custom.state: { flushIntervalSeconds }
   */
  constructor(pluginFolder, engine, config = {}) {
    this.dir = path.join(pluginFolder, 'state');
    this.filePath = path.join(this.dir, 'activeBlocks.json5');
    this.engine = engine;
    this.flushInterval = typeof config.flushIntervalSeconds === 'number' ? config.flushIntervalSeconds : 30;
    /**
     * Normalizzatore dell'identificatore di client, iniettato dal plugin.
     *
     * Serve a RI-CHIAVARE lo stato salvato da una versione precedente: dalla
     * v3.49.0 la chiave degli IPv6 è il prefisso /64, e un blocco scritto su
     * disco con l'indirizzo intero non verrebbe più trovato. Misurato: un blocco
     * ATTIVO risultava rilasciato al primo riavvio dopo l'aggiornamento.
     *
     * Identità se non iniettato: lo store non sa nulla di indirizzi IP, e non
     * deve saperne.
     */
    this.normalizeClientId = typeof config.normalizeClientId === 'function'
      ? config.normalizeClientId
      : (id) => id;
    this.flushTimer = null;

    /**
     * L'ultimo flush ACCODATO, per poterlo attendere.
     *
     * ⚠ Con il flush asincrono, `flush()` che trova `dirty === false` non ha
     * nulla di nuovo da scrivere — ma un flush precedente può essere ancora in
     * volo. Ritornando subito, `shutdown()` non garantirebbe niente: ora si
     * restituisce la promessa di quel flush, e l'attesa è reale.
     *
     * @type {Promise<void>}
     */
    this._lastFlush = Promise.resolve();
  }

  init() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
    } catch (err) {
      logger.warn(LOG_PREFIX, `Impossibile creare la directory di stato: ${err.message}`);
    }
    this._loadFromDisk();
    this._startFlushTimer();
  }

  /**
   * Scrive lo stato su disco (atomico) se ci sono modifiche.
   *
   * ⚠ ASINCRONA dalla fase 2 (v3.71.0). Era `writeFileSync` + `renameSync`:
   * atomica ma **bloccante**, e questo flush gira anche a regime, a ogni
   * intervallo. Ora passa da una coda, che serializza: due flush non possono
   * sovrapporsi. Se non c'è nulla di nuovo, si attende comunque il flush
   * eventualmente in volo — questa chiamata è una BARRIERA, non un no-op.
   *
   * @returns {Promise<void>}
   */
  async flush() {
    if (!this.engine.dirty) return this._lastFlush;

    // Lo stato si fotografa PRIMA di entrare in coda, e `dirty` si abbassa qui:
    // una richiesta che arrivasse nel mezzo deve poter rialzare il flag per il
    // flush successivo. Abbassandolo dopo la scrittura, quella andrebbe persa.
    const content = JSON5_HEADER + JSON.stringify(this.engine.serialize(), null, 2) + '\n';
    this.engine.dirty = false;

    this._lastFlush = writeQueue.enqueue(this.filePath, async () => {
      try {
        const tempPath = this.filePath + '.tmp';
        await fsp.writeFile(tempPath, content, 'utf8');
        await fsp.rename(tempPath, this.filePath);
      } catch (err) {
        logger.error(LOG_PREFIX, `Salvataggio stato fallito: ${err.message}`);
        // ⚠ SI RIALZA `dirty`, così il tick successivo RIPROVA. Prima della fase 2
        // il flag si abbassava solo DOPO una scrittura riuscita, quindi un guasto
        // transitorio (disco pieno che si libera, permessi corretti a caldo) veniva
        // recuperato da sé. Abbassandolo prima e non rialzandolo, quel recupero era
        // sparito — e qui in gioco c'è lo stato dei BLOCCHI ATTIVI: perderlo
        // significa che un attaccante bloccato riparte libero al riavvio.
        //
        // Non si ripristina il contenuto fotografato: quello corrente è più
        // aggiornato, e sarà serializzato di nuovo al prossimo flush.
        this.engine.dirty = true;
      }
    });
    return this._lastFlush;
  }

  /**
   * Ferma il timer ed esegue il flush finale, ATTENDENDOLO.
   *
   * ⚠ Chiamata da `shutdownPlugin()` del plugin (fase 2, v3.71.0), non più da un
   * `process.on('SIGTERM')` montato qui dentro: `pluginSys.shutdownPlugins()` la
   * attende, quindi un flush asincrono funziona davvero.
   *
   * @returns {Promise<void>}
   */
  async shutdown() {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flush();
  }

  // ── Private ──

  _loadFromDisk() {
    try {
      if (!fs.existsSync(this.filePath)) {
        fs.writeFileSync(this.filePath, JSON5_HEADER + '{}\n', 'utf8');
        return;
      }
      const data = loadJson5(this.filePath);
      this.engine.load(this._rekey(data));
      // load() non deve marcare dirty: lo stato appena letto coincide col disco
      this.engine.dirty = false;
    } catch (err) {
      logger.warn(LOG_PREFIX, `Impossibile caricare lo stato dal disco: ${err.message}. Avvio con stato vuoto.`);
    }
  }

  /**
   * Riscrive le chiavi dello stato letto da disco con la normalizzazione
   * corrente, fondendo le voci che collassano sulla stessa chiave.
   *
   * La fusione tiene il blocco **più restrittivo** (il `blockedUntil` più
   * lontano) e il conteggio dei fallimenti più alto: due indirizzi della stessa
   * /64 che prima avevano contatori separati diventano un contatore solo, e
   * scartare il più severo regalerebbe all'attaccante la differenza.
   *
   * @param {object} data - stato come letto dal disco
   * @returns {object} stato con le chiavi correnti
   */
  _rekey(data) {
    if (!data || typeof data !== 'object') return data;

    const out = {};
    let riscritte = 0;

    for (const [key, entry] of Object.entries(data)) {
      const sep = key.lastIndexOf('|');
      if (sep <= 0 || !entry || typeof entry !== 'object') { out[key] = entry; continue; }

      const clientId = key.slice(0, sep);
      const ruleName = key.slice(sep + 1);
      const nuovoId = this.normalizeClientId(clientId);
      const nuovaKey = `${nuovoId}|${ruleName}`;
      if (nuovaKey !== key) riscritte += 1;

      const esistente = out[nuovaKey];
      const voce = { ...entry, clientId: nuovoId };

      out[nuovaKey] = !esistente ? voce : {
        ...voce,
        failureCount: Math.max(esistente.failureCount || 0, voce.failureCount || 0),
        shortBlockCount: Math.max(esistente.shortBlockCount || 0, voce.shortBlockCount || 0),
        blockedUntil: Math.max(esistente.blockedUntil || 0, voce.blockedUntil || 0),
        lastFailureAt: Math.max(esistente.lastFailureAt || 0, voce.lastFailureAt || 0),
        tier: (esistente.blockedUntil || 0) >= (voce.blockedUntil || 0) ? esistente.tier : voce.tier,
      };
    }

    if (riscritte > 0) {
      logger.info(LOG_PREFIX, `stato: ${riscritte} chiavi riscritte con la normalizzazione corrente`);
    }
    return out;
  }

  _startFlushTimer() {
    if (this.flushInterval <= 0) {
      return; // 0 = scrittura immediata gestita altrove (qui nessun timer)
    }
    // `.catch()`: il flush è asincrono e il timer non lo attende. L'errore è già
    // registrato dentro flush(), qui si impedisce solo una unhandled rejection —
    // che arriverebbe a processSafetyNet e farebbe USCIRE il processo.
    this.flushTimer = setInterval(
      () => { this.flush().catch(() => {}); },
      this.flushInterval * 1000
    );
    if (this.flushTimer.unref) {
      this.flushTimer.unref();
    }
  }

  // ⚠ GLI HANDLER DI SEGNALE NON CI SONO PIÙ (fase 2, v3.71.0). La chiusura passa
  // da `shutdownPlugin()` del plugin, che `pluginSys` chiama e ATTENDE — quindi il
  // flush finale può essere asincrono, come ora è. Prima reggeva solo perché era
  // sincrono: un handler sincrono gira tutto d'un fiato prima che il processo esca.
}

module.exports = StateStore;
