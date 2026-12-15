/**
 * bufferManager.js
 *
 * Buffer in memoria per gli eventi analytics con flush periodico su disco.
 *
 * MOTIVAZIONE:
 *   Scrivere su disco a ogni singola richiesta HTTP sarebbe costoso sotto carico
 *   (ogni visita = una syscall fs.appendFileSync). Il buffer accumula gli eventi
 *   in RAM e li scarica su disco in batch ogni N secondi, riducendo drasticamente
 *   le operazioni I/O.
 *
 * GARANZIE:
 *   - Flush finale garantito alla ricezione di SIGTERM o SIGINT
 *     (graceful shutdown: nessun evento perso in produzione)
 *   - Il timer usa .unref() per non bloccare l'uscita del processo Node.js
 *     se il server viene terminato normalmente senza segnali
 *   - flushIntervalSeconds = 0 → scrittura immediata per ogni evento (debug)
 */

const { writeEvents } = require('./fileManager');

const LOG_PREFIX = '[analytics]';

class BufferManager {
  /**
   * @param {string} dataDir  - Path assoluto alla directory dati
   * @param {object} config   - Blocco custom da pluginConfig.json5
   * @param {string} config.rotationMode           - "none"|"daily"|"weekly"|"monthly"
   * @param {number} config.flushIntervalSeconds   - Secondi tra flush (0 = immediato)
   */
  constructor(dataDir, config) {
    this.dataDir              = dataDir;
    this.rotationMode         = config.rotationMode || 'monthly';
    this.flushIntervalSeconds = config.flushIntervalSeconds ?? 2;

    /** @type {Array<object>} Eventi in attesa di scrittura su disco */
    this.buffer = [];

    /** @type {NodeJS.Timeout|null} */
    this.flushTimer = null;

    /**
     * L'ultimo flush ACCODATO, per poterlo attendere.
     *
     * ⚠ Con il flush asincrono, `flush()` che trova il buffer vuoto non ha nulla
     * di nuovo da scrivere — ma un flush precedente può essere ancora in volo.
     * Ritornando subito, `shutdown()` e `flushNow()` non garantirebbero niente:
     * ora si restituisce la promessa di quel flush, e l'attesa è reale.
     *
     * @type {Promise<void>}
     */
    this._lastFlush = Promise.resolve();

    /** @type {boolean} Evita la registrazione multipla degli handler di shutdown */
    this.shutdownRegistered = false;

    /** @type {Function|null} Riferimento agli handler per poterli rimuovere */
    this._onShutdown = null;
  }

  /**
   * Avvia il flush timer.
   * Deve essere chiamato una volta sola dopo la creazione dell'istanza.
   */
  init() {
    this._startFlushTimer();
    console.log(
      `${LOG_PREFIX} Buffer inizializzato (flush: ${
        this.flushIntervalSeconds <= 0 ? 'immediato' : `ogni ${this.flushIntervalSeconds}s`
      })`
    );
  }

  /**
   * Aggiunge un evento al buffer.
   * Se flushIntervalSeconds è 0, esegue il flush immediatamente.
   *
   * @param {object} event - Evento analytics da bufferare
   */
  push(event) {
    this.buffer.push(event);

    if (this.flushIntervalSeconds <= 0) {
      // Fire-and-forget: `push()` è chiamata dal middleware su ogni richiesta e
      // NON deve attendere il disco. La coda garantisce comunque l'ordine.
      this.flush().catch(() => { /* già registrato in writeEvents */ });
    }
  }

  /**
   * Scrive tutti gli eventi accumulati su disco e svuota il buffer.
   * Operazione idempotente: se il buffer è vuoto non fa nulla.
   */
  async flush() {
    // Niente da scrivere: si attende comunque il flush eventualmente ancora in
    // volo, così questa chiamata è una BARRIERA e non un no-op.
    if (this.buffer.length === 0) return this._lastFlush;

    // Svuota il buffer atomicamente prima di scrivere
    // (evita race condition se push() viene chiamato durante la scrittura)
    const toWrite = this.buffer.splice(0);
    this._lastFlush = writeEvents(this.dataDir, this.rotationMode, toWrite);
    return this._lastFlush;
  }

  /**
   * Termina il buffer in modo pulito:
   *   1. Ferma il timer periodico
   *   2. Esegue un flush finale (nessun evento perso)
   *
   * ⚠ Chiamata da `shutdownPlugin()` del plugin (fase 2, v3.71.0), non più da un
   * `process.on('SIGTERM')` montato qui dentro: `pluginSys.shutdownPlugins()` la
   * ATTENDE, quindi un flush asincrono funziona davvero.
   */
  async shutdown() {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }

    const pending = this.buffer.length;
    // ⚠ ATTESO: è il flush finale, e chi lo chiama (`shutdownPlugin()` del
    // plugin) deve poter garantire che gli eventi siano su disco prima che il
    // processo esca.
    await this.flush();

    if (pending > 0) {
      console.log(`${LOG_PREFIX} Flush finale: ${pending} eventi scritti su disco`);
    }
  }

  /**
   * Restituisce il numero di eventi attualmente in buffer (non ancora su disco).
   * Utile per diagnostica e per lo shared object esposto a adminAnalytics.
   *
   * @returns {number}
   */
  size() {
    return this.buffer.length;
  }

  // ── Metodi privati ──────────────────────────────────────────────────────────

  /**
   * Avvia il timer periodico per il flush automatico.
   * Non avviato se flushIntervalSeconds <= 0 (modalità flush immediato).
   */
  _startFlushTimer() {
    if (this.flushIntervalSeconds <= 0) return;

    this.flushTimer = setInterval(() => {
      // `.catch()`: una unhandled rejection arriverebbe a processSafetyNet e
      // farebbe USCIRE il processo. L'errore è già registrato in writeEvents.
      this.flush().catch(() => {});
    }, this.flushIntervalSeconds * 1000);

    // .unref() permette al processo di terminare normalmente anche con il timer attivo
    if (this.flushTimer.unref) {
      this.flushTimer.unref();
    }
  }

  // ⚠ GLI HANDLER DI SEGNALE NON CI SONO PIÙ (fase 2, v3.71.0). Garantivano che
  // nessun evento andasse perso su SIGTERM (pm2 restart) o SIGINT (Ctrl+C), e
  // funzionavano solo perché il flush era SINCRONO: un handler sincrono gira tutto
  // d'un fiato prima che il processo esca. Ora la chiusura passa da
  // `shutdownPlugin()` del plugin, che `pluginSys` chiama e ATTENDE — quindi la
  // stessa garanzia vale con un flush asincrono, che non blocca il processo a ogni
  // intervallo (qui: ogni 2 secondi di default).
}

module.exports = BufferManager;
