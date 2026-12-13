/**
 * Migrazione exampleComplete v2 → v3
 *
 * Rimuove `dependency.dbApi` dal `pluginConfig.json5` vivo.
 *
 * ─── PERCHÉ SERVE UNO SCRIPT E NON BASTA IL MERGE ─────────────────────────────
 * Il merge additivo del boot sa solo AGGIUNGERE chiavi. Qui la chiave va
 * RIMOSSA: un'operazione che il merge non sa fare, per costruzione.
 *
 * ─── COSA SUCCEDE SE NON SI APPLICA ───────────────────────────────────────────
 * Il config vivo conserva `{ "dbApi": "^1.0.0" }` e il difetto resta dov'era:
 * chi ATTIVA questo plugin per studiarlo — l'unica ragione per cui esiste — lo
 * trova `incomplete` con `reason: dep-missing`, perché `dbApi` spedisce
 * `active: 0` e non è fra i candidati del risolutore. Misurato con
 * `resolvePluginStates` prima della correzione:
 *
 *   con la dipendenza dura:  exampleComplete → incomplete  (dep-missing: dbApi)
 *   senza:                   exampleComplete → installed
 *
 * Un plugin di riferimento che non si carica insegna la cosa sbagliata a
 * chiunque lo apra, e `CLAUDE.md` lo indica proprio come l'esempio completo del
 * sistema plugin.
 *
 * ─── PERCHÉ IL CODICE NON VA TOCCATO ──────────────────────────────────────────
 * `main.js` non ha mai avuto bisogno del vincolo: entrambi gli usi di dbApi sono
 * già guardati — `if (dbApi)` in `loadPlugin()`, e
 * `if (fromPlugin === 'dbApi' && sharedObject.db)` in `setSharedObject()`. Era
 * il descrittore a promettere un requisito che il codice non chiedeva. Questa
 * migrazione allinea la promessa al comportamento, non il contrario.
 *
 * ─── IDEMPOTENZA ──────────────────────────────────────────────────────────────
 * `core/removeJson5Key.js` tratta la chiave assente come **no-op** e non come
 * errore (ritorna `{ changed: false }`). Rieseguire lo step su un vivo già
 * migrato — o appena materializzato dal `.default` a v3 — non rompe nulla: è la
 * proprietà che rende ripartibile una catena interrotta a metà.
 */

'use strict';

const path = require('path');
const removeJson5Key = require('../../../core/removeJson5Key');

/**
 * Contratto del runner: il modulo esporta `migrate(ctx)` — **non** `apply()`.
 * `core/migrationRunner.js` lo verifica e rifiuta lo step altrimenti
 * (« non esporta una funzione migrate() »).
 *
 * @param {object} ctx - contesto costruito da `buildContext()` del runner
 * @param {string} ctx.packageDir - cartella del plugin
 * @param {string} ctx.configPath - percorso del descrittore VIVO
 * @param {object} ctx.logger - logger del core
 * @param {boolean} ctx.dryRun
 * @returns {Promise<void>}
 */
async function migrate(ctx) {
  const { packageDir, configPath, logger, dryRun } = ctx;
  // `configPath` È già il descrittore vivo; si ricompone da packageDir solo come
  // ripiego, per non dipendere da un campo del contesto in un unico punto.
  const livePath = configPath || path.join(packageDir, 'pluginConfig.json5');

  if (dryRun) {
    logger.info('exampleComplete', 'dry-run: rimuoverei dependency.dbApi da pluginConfig.json5');
    return;
  }

  // Path ANNIDATO `['dependency', 'dbApi']`, non la chiave `dependency` intera:
  // quella va conservata (nel `.default` v3 esiste, vuota ma presente), e
  // toglierla farebbe fallire la postcondizione strutturale del runner.
  const esito = await removeJson5Key(livePath, ['dependency', 'dbApi']);

  logger.info(
    'exampleComplete',
    esito.changed
      ? 'dependency.dbApi rimossa dal pluginConfig.json5 vivo'
      : 'dependency.dbApi già assente: no-op (lo step è idempotente)',
  );
}

module.exports = { migrate };
