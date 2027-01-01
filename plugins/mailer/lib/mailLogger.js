'use strict';

const path = require('path');
const { createJsonlLog } = require('../../../core/jsonlLog');

/**
 * MailLogger — Log persistente degli invii email
 *
 * Mantiene uno storico degli invii in mailerLog.jsonl, una riga per invio.
 * Il numero massimo di entry è configurabile (maxEntries): il file può averne fino a un
 * decimo in più, prima di essere accorciato (core/jsonlLog.js).
 *
 * Formato entry:
 * {
 *   id:         string,   // ID univoco (stesso della coda)
 *   timestamp:  string,   // ISO 8601
 *   to:         string[], // Destinatari
 *   subject:    string,
 *   transport:  string,   // "smtp" | "fake"
 *   status:     string,   // "sent" | "failed" | "dead"
 *   attempts:   number,   // Tentativi totali
 *   durationMs: number|null,
 *   error:      string|null,
 * }
 */
class MailLogger {
  /**
   * @param {string} dataFolder - Cartella dei file vivi del plugin
   * @param {object} logConfig    - { enabled: boolean, maxEntries: number }
   */
  constructor(dataFolder, logConfig) {
    this._config = logConfig;
    this._log = createJsonlLog(path.join(dataFolder, 'mailerLog.jsonl'), {
      maxEntries: logConfig.maxEntries,
      convertOldBy: 'timestamp',
    });
    if (logConfig.enabled) this._log.convertOld();
  }

  /**
   * Aggiunge un'entry al log e persiste su disco
   * @param {object} entry
   * @param {string}   entry.id
   * @param {string[]} entry.to
   * @param {string}   entry.subject
   * @param {string}   entry.transport
   * @param {string}   entry.status      - "sent" | "failed" | "dead"
   * @param {number}   entry.attempts
   * @param {number}   [entry.durationMs]
   * @param {string}   [entry.error]
   */
  log(entry) {
    if (!this._config.enabled) return;

    const logEntry = {
      id:         entry.id,
      timestamp:  new Date().toISOString(),
      to:         Array.isArray(entry.to) ? entry.to : [entry.to],
      subject:    entry.subject,
      transport:  entry.transport,
      status:     entry.status,
      attempts:   entry.attempts,
      durationMs: entry.durationMs || null,
      error:      entry.error      || null,
    };

    try {
      this._log.append(logEntry);
    } catch (err) {
      console.warn('[mailer/mailLogger] Impossibile scrivere mailerLog.jsonl:', err.message);
    }
  }

  /**
   * Restituisce le entry del log, la più recente per prima (per adminMailer)
   * @returns {Array}
   */
  getEntries() {
    if (!this._config.enabled) return [];
    try {
      return this._log.readAll().reverse();
    } catch (err) {
      console.warn('[mailer/mailLogger] Impossibile leggere mailerLog.jsonl:', err.message);
      return [];
    }
  }
}

module.exports = MailLogger;
