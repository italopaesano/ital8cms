/**
 * dbApi — migrazione del descrittore, v2 → v3.
 *
 * ─── COSA FA ──────────────────────────────────────────────────────────────────
 * Rimuove `nodeModuleDependency.better-sqlite3` dal `pluginConfig.json5` vivo.
 *
 * ─── PERCHÉ SERVE UNO SCRIPT, e non basta il merge additivo ───────────────────
 * Il merge additivo del boot sa solo AGGIUNGERE chiavi: qui il lavoro è
 * l'opposto, la chiave va RIMOSSA. Senza questo step un'installazione esistente
 * conserva `"better-sqlite3": "^9.2.2"` nel proprio descrittore vivo, e il
 * difetto resta esattamente dov'era.
 *
 * ─── IL DIFETTO CHE CHIUDE, misurato ──────────────────────────────────────────
 * Un modulo dichiarato in `nodeModuleDependency` rende il plugin `incomplete`
 * quando manca (`core/pluginStateResolver.js:41`). `better-sqlite3` non è
 * installato in un'installazione standard — è di proposito: la riscrittura lo ha
 * reso OPZIONALE, con `node:sqlite` come ripiego automatico. Lasciando la chiave
 * nel vivo, dbApi si ferma proprio nel caso in cui il ripiego deve entrare in
 * azione: il ripiego diventa codice morto, e chi AGGIORNA si ritrova un plugin
 * che non parte dove un'installazione nuova parte benissimo.
 *
 * È il caso che nessun test locale vede, perché i test girano su config
 * materializzati dal `.default` — cioè già nella forma nuova.
 *
 * ─── IDEMPOTENZA ──────────────────────────────────────────────────────────────
 * `core/removeJson5Key.js` tratta la chiave assente come **no-op** e non come
 * errore (`{ changed: false }`). Rieseguire lo step su un vivo già migrato — o
 * appena materializzato dal `.default` a v3 — non rompe nulla: è la proprietà che
 * rende ripartibile una catena interrotta a metà.
 */

'use strict';

const path = require('path');
const removeJson5Key = require('../../../core/removeJson5Key');

/**
 * Contratto del runner: il modulo esporta `migrate(ctx)` — **non** `apply()`.
 * `core/migrationRunner.js` lo verifica e rifiuta lo step altrimenti.
 *
 * @param {object} ctx
 * @param {string} ctx.packageDir - cartella del plugin
 * @param {string} ctx.configPath - percorso del descrittore VIVO
 * @param {object} ctx.logger
 * @param {boolean} ctx.dryRun
 * @returns {Promise<void>}
 */
async function migrate(ctx) {
  const { packageDir, configPath, logger, dryRun } = ctx;
  const livePath = configPath || path.join(packageDir, 'pluginConfig.json5');

  if (dryRun) {
    logger.info('dbApi', 'dry-run: rimuoverei nodeModuleDependency.better-sqlite3 da pluginConfig.json5');
    return;
  }

  // Path ANNIDATO, non la chiave `nodeModuleDependency` intera: quella va
  // conservata (nel `.default` v3 esiste, vuota ma presente), e toglierla farebbe
  // fallire la postcondizione strutturale del runner.
  const esito = await removeJson5Key(livePath, ['nodeModuleDependency', 'better-sqlite3']);

  logger.info(
    'dbApi',
    esito.changed
      ? 'nodeModuleDependency.better-sqlite3 rimossa dal pluginConfig.json5 vivo: '
        + 'il ripiego su node:sqlite può ora entrare in azione'
      : 'nodeModuleDependency.better-sqlite3 già assente: no-op (lo step è idempotente)'
  );
}

module.exports = { migrate };
