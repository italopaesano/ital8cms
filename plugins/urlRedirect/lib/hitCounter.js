/**
 * hitCounter.js
 *
 * Tracks how many times each redirect rule is used.
 * Stores counters in redirectHitCount.json5 with periodic flush to disk.
 *
 * ⚠ LA CHIUSURA PASSA DA `shutdownPlugin()` DEL PLUGIN (fase 2, v3.71.0), non più
 * da `process.on('SIGTERM')` montato qui dentro. Il contratto dei plugin ha ora
 * una funzione di chiusura che `pluginSys` chiama e **attende**: un flush
 * asincrono funziona davvero, cosa che un handler di segnale non poteva garantire
 * perché `gracefulShutdown()` usciva appena i server erano chiusi.
 *
 * ⚠ E LA SCRITTURA È ASINCRONA. Era `writeFileSync` + `renameSync`: atomica, ma
 * **bloccante** — e questo flush gira anche a regime, a ogni intervallo e, con
 * `hitCounterFlushInterval: 0`, **a ogni redirect**. Ora passa da una coda
 * (`core/writeQueue.js`), che serializza: due flush non possono sovrapporsi, e
 * l'ultimo stato vince senza corse.
 */

const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const { createWriteQueue } = require('../../../core/writeQueue');

const LOG_PREFIX = '[urlRedirect]';

/**
 * Coda di scrittura, per percorso. Istanza propria: non va condivisa con
 * `core/json5UpdateQueue`, il cui `pendingQueueCount()` alimenta un veto di
 * riavvio in `idleWatch` e deve continuare a contare solo ciò che contava.
 */
const writeQueue = createWriteQueue({ normalizeKey: (filePath) => path.resolve(filePath) });

class HitCounter {
  /**
   * @param {string} pluginFolder - Absolute path to the plugin folder
   * @param {object} config - Plugin custom config
   */
  constructor(pluginFolder, config) {
    this.filePath = path.join(pluginFolder, 'redirectHitCount.json5');
    this.flushInterval = config.hitCounterFlushInterval;
    this.enableLogging = config.enableLogging;

    /** @type {Map<string, { hitCount: number, firstHit: string|null, lastHit: string|null }>} */
    this.counters = new Map();

    /** @type {boolean} Track if there are unsaved changes */
    this.dirty = false;

    /**
     * L'ultimo flush ACCODATO, per poterlo attendere.
     *
     * ⚠ PERCHÉ SERVE (fase 2, v3.71.0). Con il flush asincrono, `flush()` che
     * trova `dirty === false` non ha nulla di nuovo da scrivere — ma un flush
     * precedente può essere ancora **in volo**. Ritornando subito, `flushNow()` e
     * `shutdown()` non garantivano niente: misurato, un `recordHit` con intervallo
     * 0 accodava la scrittura e il `flush()` successivo la scavalcava, così chi
     * rileggeva il file trovava lo stato di PRIMA. Ora si restituisce la promessa
     * di quel flush, e l'attesa è reale.
     *
     * @type {Promise<void>}
     */
    this._lastFlush = Promise.resolve();

    /** @type {NodeJS.Timeout|null} */
    this.flushTimer = null;
  }

  /**
   * Initializes the hit counter: loads existing data and starts flush timer.
   */
  init() {
    this._loadFromDisk();
    this._startFlushTimer();
  }

  /**
   * Records a hit for a given redirect "from" pattern.
   *
   * @param {string} fromPattern - The "from" value of the matched rule
   */
  recordHit(fromPattern) {
    const now = new Date().toISOString();
    const existing = this.counters.get(fromPattern);

    if (existing) {
      existing.hitCount++;
      existing.lastHit = now;
    } else {
      this.counters.set(fromPattern, {
        hitCount: 1,
        firstHit: now,
        lastHit: now,
      });
    }

    this.dirty = true;

    // Immediate write if flushInterval is 0.
    // Fire-and-forget: `recordHit` è chiamata dal middleware su ogni richiesta e
    // NON deve attendere il disco. La coda garantisce comunque l'ordine.
    if (this.flushInterval === 0) {
      this.flush().catch(() => { /* già registrato dentro flush() */ });
    }
  }

  /**
   * Flushes the in-memory counters to disk (atomic write).
   * Only writes if there are unsaved changes.
   */
  async flush() {
    // Niente di nuovo da scrivere: si attende comunque il flush eventualmente
    // ancora in volo, così questa chiamata è una BARRIERA e non un no-op.
    if (!this.dirty) return this._lastFlush;

    // ⚠ COALESCENZA: la fotografia dello stato si fa DENTRO il turno di coda, non
    // prima di accodare. È l'unica riga che conta, ed è quella che fa la
    // differenza misurata: con `hitCounterFlushInterval: 0` ogni hit accodava una
    // RISCRITTURA INTERA del file — 500 hit su 5 pattern davano **500 riscritture**
    // in 109 ms; fotografando dentro il turno ne basta **1**, in 3 ms. I flush
    // accodati dopo il primo trovano `dirty` già a false ed escono senza scrivere.
    //
    // (Una prima stesura aggiungeva anche un flag `_flushPending` per non accodare
    // nemmeno il task. Rimosso: la MUTAZIONE ha mostrato che toglierlo non cambia
    // il numero di scritture — l'effetto veniva tutto dalla fotografia interna — e
    // codice che nessun presidio difende è debito.)
    this._lastFlush = writeQueue.enqueue(this.filePath, async () => {
      // ⚠ La fotografia si fa QUI, dentro il turno: è ciò che rende possibile la
      // coalescenza. `dirty` si abbassa insieme, così un `recordHit` che arrivi
      // dopo questo punto lo rialza e ottiene il proprio flush.
      if (!this.dirty) return;

      const data = {};
      for (const [key, value] of this.counters) {
        data[key] = value;
      }
      this.dirty = false;

      const jsonContent = '// This file follows the JSON5 standard - comments and trailing commas are supported\n'
        + JSON.stringify(data, null, 2) + '\n';

      try {
        // Scrittura ATOMICA come prima (temp + rename), ma senza bloccare il
        // processo: `fs.promises` invece di `fs.*Sync`.
        const tempPath = this.filePath + '.tmp';
        await fsp.writeFile(tempPath, jsonContent, 'utf8');
        await fsp.rename(tempPath, this.filePath);
      } catch (err) {
        // Fail-soft come prima: un contatore di hit non deve togliere il sito a
        // nessuno.
        //
        // ⚠ E SI RIALZA `dirty`, così il tick successivo RIPROVA — com'era prima
        // della fase 2, quando il flag si abbassava solo DOPO una scrittura
        // riuscita. La prima stesura lo lasciava a false, con la motivazione che
        // « riprovare non aiuterebbe se la causa è il disco pieno »: vera a metà,
        // perché un guasto transitorio (disco che si libera, permessi corretti a
        // caldo) veniva recuperato da sé. E soprattutto incoerente con
        // `rateLimiter/lib/stateStore.js`, che riprova: due comportamenti diversi
        // sulla stessa classe di guasto, senza una ragione che li distingua.
        this.dirty = true;
        console.error(`${LOG_PREFIX} ERROR: Failed to write hit counters to disk: ${err.message}`);
      }
    });
    return this._lastFlush;
  }

  /**
   * Returns a copy of all hit count data.
   * @returns {object}
   */
  getAll() {
    const result = {};
    for (const [key, value] of this.counters) {
      result[key] = { ...value };
    }
    return result;
  }

  /**
   * Clears every counter and persists the empty state.
   *
   * Exposed so that the admin GUI's "reset" goes THROUGH the counter instead of
   * writing redirectHitCount.json5 itself. That file must keep a single writer:
   * the flush timer started by _startFlushTimer() holds the authoritative state
   * in memory, so an outside write would be silently overwritten at the next
   * tick — and a second writer of a file someone else owns is the defect class
   * that tests/unit/core/writerCensus.test.js exists for.
   *
   * @returns {number} How many counters were dropped
   */
  async resetAll() {
    const dropped = this.counters.size;
    this.counters.clear();
    this.dirty = true;
    await this.flush();
    return dropped;
  }

  /**
   * Drops the counter of a single "from" pattern.
   *
   * This is the orphan case: counters are keyed by the rule's "from" value, so
   * renaming or deleting a rule leaves its history behind under a key no rule
   * claims any more. The GUI lists those separately and this is how it forgets
   * one.
   *
   * @param {string} fromPattern
   * @returns {boolean} true if a counter existed and was dropped
   */
  async forget(fromPattern) {
    if (!this.counters.delete(fromPattern)) return false;
    this.dirty = true;
    await this.flush();
    return true;
  }

  /**
   * Stops the flush timer, performs a final flush, and removes shutdown handlers.
   */
  async shutdown() {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    // ⚠ ATTESO, non lanciato e dimenticato: è il flush finale, e chi lo chiama
    // (`shutdownPlugin` del plugin) deve poter garantire che sia finito prima
    // che il processo esca.
    await this.flush();
  }

  // ── Private Methods ──

  /**
   * Loads existing hit count data from disk.
   * Creates an empty file if it doesn't exist.
   */
  _loadFromDisk() {
    try {
      if (!fs.existsSync(this.filePath)) {
        // Create empty file
        const emptyContent = '// This file follows the JSON5 standard - comments and trailing commas are supported\n{}\n';
        fs.writeFileSync(this.filePath, emptyContent, 'utf8');
        return;
      }

      // Use loadJson5 to support JSON5 format (with fallback to JSON.parse)
      let data;
      try {
        const loadJson5 = require('../../../core/loadJson5');
        data = loadJson5(this.filePath);
      } catch (e) {
        // Fallback: strip comments and parse as JSON
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const stripped = raw.replace(/^\s*\/\/.*$/gm, '').trim();
        data = stripped ? JSON.parse(stripped) : {};
      }

      for (const [key, value] of Object.entries(data)) {
        if (value && typeof value === 'object' && typeof value.hitCount === 'number') {
          this.counters.set(key, {
            hitCount: value.hitCount,
            firstHit: value.firstHit || null,
            lastHit: value.lastHit || null,
          });
        }
      }
    } catch (err) {
      console.warn(`${LOG_PREFIX} WARNING: Could not load hit counters from disk: ${err.message}. Starting with empty counters.`);
    }
  }

  /**
   * Starts the periodic flush timer.
   */
  _startFlushTimer() {
    // flushInterval 0 = immediate writes (no timer needed)
    if (this.flushInterval <= 0) return;

    this.flushTimer = setInterval(() => {
      this.flush().catch(() => { /* già registrato dentro flush() */ });
    }, this.flushInterval * 1000);

    // Allow the process to exit even if the timer is active
    if (this.flushTimer.unref) {
      this.flushTimer.unref();
    }
  }

  /**
   * ⚠ GLI HANDLER DI SEGNALE NON CI SONO PIÙ (fase 2, v3.71.0).
   *
   * Fino alla v3.70.0 questa classe montava da sé `process.on('SIGTERM')` e
   * `process.on('SIGINT')`, perché il contratto dei plugin non aveva una
   * funzione di chiusura e non c'era un altro posto dove metterla. Reggeva solo
   * perché il flush era SINCRONO: un handler sincrono gira tutto d'un fiato prima
   * che il processo esca, mentre uno asincrono sarebbe stato troncato.
   *
   * Ora la chiusura passa da `shutdownPlugin()` del plugin, che `pluginSys`
   * chiama e **attende** — quindi il flush può essere asincrono, come ora è.
   *
   * Conseguenza per i test: `shutdown()` va ancora chiamata da chi crea un
   * contatore, ma non per togliere listener (non ce ne sono più): per fermare il
   * **timer** di flush, che altrimenti tiene vivo il processo.
   */
}

module.exports = HitCounter;
