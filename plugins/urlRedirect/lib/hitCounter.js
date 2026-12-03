/**
 * hitCounter.js
 *
 * Tracks how many times each redirect rule is used.
 * Stores counters in redirectHitCount.json5 with periodic flush to disk.
 * Registers SIGTERM/SIGINT handlers for graceful shutdown flush.
 */

const fs = require('fs');
const path = require('path');

const LOG_PREFIX = '[urlRedirect]';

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

    /** @type {NodeJS.Timeout|null} */
    this.flushTimer = null;

    /** @type {boolean} */
    this.shutdownRegistered = false;
  }

  /**
   * Initializes the hit counter: loads existing data and starts flush timer.
   */
  init() {
    this._loadFromDisk();
    this._startFlushTimer();
    this._registerShutdownHandlers();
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

    // Immediate write if flushInterval is 0
    if (this.flushInterval === 0) {
      this.flush();
    }
  }

  /**
   * Flushes the in-memory counters to disk (atomic write).
   * Only writes if there are unsaved changes.
   */
  flush() {
    if (!this.dirty) return;

    try {
      const data = {};
      for (const [key, value] of this.counters) {
        data[key] = value;
      }

      const jsonContent = '// This file follows the JSON5 standard - comments and trailing commas are supported\n'
        + JSON.stringify(data, null, 2) + '\n';

      const tempPath = this.filePath + '.tmp';
      fs.writeFileSync(tempPath, jsonContent, 'utf8');
      fs.renameSync(tempPath, this.filePath);

      this.dirty = false;
    } catch (err) {
      console.error(`${LOG_PREFIX} ERROR: Failed to write hit counters to disk: ${err.message}`);
    }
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
  resetAll() {
    const dropped = this.counters.size;
    this.counters.clear();
    this.dirty = true;
    this.flush();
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
  forget(fromPattern) {
    if (!this.counters.delete(fromPattern)) return false;
    this.dirty = true;
    this.flush();
    return true;
  }

  /**
   * Stops the flush timer, performs a final flush, and removes shutdown handlers.
   */
  shutdown() {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    this.flush();
    this._removeShutdownHandlers();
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
      this.flush();
    }, this.flushInterval * 1000);

    // Allow the process to exit even if the timer is active
    if (this.flushTimer.unref) {
      this.flushTimer.unref();
    }
  }

  /**
   * Registers process event handlers for graceful shutdown.
   * Ensures counters are flushed before the process exits.
   *
   * The guard flag is PER INSTANCE, not module-level — this doc comment used to
   * claim the opposite, and the mismatch mattered: a module-level flag would
   * mean the second counter never registers a handler and therefore never
   * flushes on exit, silently losing its counts. Each instance needs its own
   * handler, because each has its own file to write.
   *
   * The consequence to know: handlers are removed by shutdown(), so whoever
   * creates a counter owns the job of shutting it down. In production that is
   * trivial — there is exactly one, and reloadConfig() shuts the old one down
   * before replacing it. It bites in TESTS, where many instances are created in
   * one process: Node warns at eleven listeners. A test that calls init() must
   * reach shutdown() too.
   */
  _registerShutdownHandlers() {
    if (this.shutdownRegistered) return;
    this.shutdownRegistered = true;

    // Keep reference for potential cleanup
    this._onShutdown = () => {
      this.shutdown();
    };

    process.on('SIGTERM', this._onShutdown);
    process.on('SIGINT', this._onShutdown);
  }

  /**
   * Removes process shutdown handlers (useful for cleanup in tests).
   */
  _removeShutdownHandlers() {
    if (this._onShutdown) {
      process.removeListener('SIGTERM', this._onShutdown);
      process.removeListener('SIGINT', this._onShutdown);
      this._onShutdown = null;
      this.shutdownRegistered = false;
    }
  }
}

module.exports = HitCounter;
