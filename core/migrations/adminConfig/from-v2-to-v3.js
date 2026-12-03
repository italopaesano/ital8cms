/**
 * Migrazione adminConfig v2 → v3
 *
 * Accoda `urlRedirectManagement` a `menuOrder` nel config vivo.
 *
 * ─── PERCHE SERVE UNO SCRIPT E NON BASTA IL MERGE ─────────────────────────────
 * Identico, nella causa, allo step v1 → v2: il merge additivo del boot aggiunge
 * `sections.urlRedirectManagement` da solo (è una chiave nuova, e la traversata
 * ricorsiva la vede), ma `menuOrder` è un **array**, e gli array sono trattati
 * come valori — scelta giusta, perché fonderli vorrebbe dire indovinare la
 * posizione e sovrascrivere un ordine che l'amministratore può aver scelto.
 *
 * `core/admin/adminSystem.js` costruisce il menu iterando `menuOrder` e **non
 * ha fallback** per le sezioni che non vi compaiono: misurato su
 * `getMenuSections()`, una sezione presente in `sections` ma assente da
 * `menuOrder` viene semplicemente saltata. Senza questo script la sezione dei
 * redirect sarebbe raggiungibile scrivendo l'URL a mano e invisibile nel
 * pannello: nessun errore, niente nei log.
 *
 * ─── IDEMPOTENTE E RISPETTOSO DELL'ORDINE ─────────────────────────────────────
 * Se la voce c'è già non fa nulla, e non riordina quelle presenti: chi ha
 * personalizzato l'ordine del proprio menu se lo ritrova intatto, con la voce
 * nuova in coda.
 */

'use strict';

const SECTION_ID = 'urlRedirectManagement';

/**
 * @param {object} ctx - vedi buildContext() in core/migrationRunner.js
 * @param {string} ctx.configPath - path del config VIVO
 * @param {Function} ctx.loadJson5
 * @param {Function} ctx.setJson5Key
 * @param {object} ctx.logger
 * @param {boolean} ctx.dryRun
 */
async function migrate(ctx) {
  const { configPath, loadJson5, setJson5Key, logger, dryRun } = ctx;

  const live = loadJson5(configPath);
  const menuOrder = Array.isArray(live.menuOrder) ? live.menuOrder : [];

  if (menuOrder.includes(SECTION_ID)) {
    logger.info('migrate', `adminConfig: "${SECTION_ID}" già presente in menuOrder, nessuna modifica`);
    return;
  }

  const updated = [...menuOrder, SECTION_ID];

  if (dryRun) {
    logger.info('migrate', `adminConfig (dry-run): "${SECTION_ID}" verrebbe accodato a menuOrder`);
    return;
  }

  // setJson5Key e non saveJson5 dell'oggetto intero: quest'ultimo perderebbe i
  // commenti del config vivo, che in adminConfig spiegano i tipi di sezione.
  await setJson5Key(configPath, 'menuOrder', updated);
  logger.info('migrate', `adminConfig: "${SECTION_ID}" accodato a menuOrder`);
}

module.exports = { migrate };
