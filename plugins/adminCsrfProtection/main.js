/**
 * adminCsrfProtection — main.js
 *
 * Plugin admin gemello di `csrfProtection`. Fornisce la GUI nel pannello admin:
 *   - Vista Dati: KPI + blocchi CSRF recenti + simulatore di richiesta;
 *   - Editor JSON5: edita il blocco `custom` di pluginConfig.json5 del servizio.
 *
 * Tutti i dati/azioni/validazioni passano per l'oggetto condiviso di
 * `csrfProtection` (stesso processo): `pluginSys.getSharedObject('csrfProtection')`.
 * Se il servizio è disattivato l'oggetto è `null` e la GUI mostra "disattivato".
 *
 * Vedi le convenzioni "Twin Admin Plugin" e "The Three Views" in CLAUDE.md.
 */

'use strict';

const path = require('path');
const loadJson5 = require('../../core/loadJson5');
const getPluginDataFolder = require('../../core/pluginDataFolder');
const { sendReadResult, sendSaveResult } = require('../../core/configStore');

const pluginName = path.basename(__dirname);

// Config caricata a livello di modulo: serve già pronta in getObjectToShareToWebPages(),
// che pluginSys invoca PRIMA di loadPlugin().
const ownConfig = loadJson5(path.join(getPluginDataFolder(__dirname), 'pluginConfig.json5'));
const custom = ownConfig.custom || {};
const maxBackups = custom.maxBackupsPerFile || 10;

let myPluginSys = null;

// Configurazione di sicurezza è sensibile: accesso riservato a root (0) e admin (1).
const pluginAccess = {
  requiresAuth: true,
  allowedRoles: [0, 1],
};

/**
 * Ciò che csrfProtection condivide con questo plugin. Spento dalla propria configurazione
 * espone solo `configStore`; assente, è `null`.
 */
function sharedByService() {
  return myPluginSys ? myPluginSys.getSharedObject('csrfProtection', pluginName) : null;
}

/** L'API di csrfProtection (null se il servizio è assente o disattivo). */
function getCsrf() {
  const shared = sharedByService();
  return shared && shared.getStats ? shared : null;
}

/**
 * Le configurazioni di csrfProtection, offerte da lui: questo plugin non apre i suoi file
 * (docs/decisions/plugin-data-folder.it.md, regola 5).
 */
function serviceConfig() {
  const shared = sharedByService();
  return (shared && shared.configStore) || null;
}

/** L'editor manda testo: qualunque altra cosa è un payload malformato, non un valore. */
function editorText(ctx) {
  const { content } = ctx.request.body || {};
  return typeof content === 'string' ? content : undefined;
}

module.exports = {
  async loadPlugin(pluginSys) {
    myPluginSys = pluginSys;
    console.log(`[${pluginName}] Plugin loaded`);
  },

  // Espone ai template i parametri UI (letti dalla config del plugin).
  getObjectToShareToWebPages() {
    return {
      autoRefreshSeconds: custom.autoRefreshSeconds || 5,
      auditLimit: custom.auditLimit || 100,
    };
  },

  getRouteArray() {
    return [
      // ── Vista Dati: stato + statistiche ──
      {
        method: 'GET',
        path: '/status',
        access: pluginAccess,
        handler: async (ctx) => {
          const csrf = getCsrf();
          if (!csrf) {
            ctx.body = { enabled: false };
            return;
          }
          ctx.body = { enabled: true, stats: csrf.getStats() };
        },
      },

      // ── Vista Dati: blocchi CSRF recenti (audit in memoria) ──
      {
        method: 'GET',
        path: '/recent',
        access: pluginAccess,
        handler: async (ctx) => {
          const csrf = getCsrf();
          if (!csrf) {
            ctx.body = { enabled: false, blocks: [] };
            return;
          }
          const MAX = 500;
          const reqLimit = parseInt(ctx.query.limit, 10);
          const limit = Number.isFinite(reqLimit) && reqLimit > 0
            ? Math.min(reqLimit, MAX)
            : (custom.auditLimit || 100);
          ctx.body = { enabled: true, blocks: csrf.getRecentBlocks(limit) };
        },
      },

      // ── Azione live: CSRF tester (valuta una richiesta sintetica) ──
      {
        method: 'POST',
        path: '/simulate',
        access: pluginAccess,
        handler: async (ctx) => {
          const csrf = getCsrf();
          if (!csrf) {
            ctx.status = 409;
            ctx.body = { success: false, error: 'csrfProtection disattivato' };
            return;
          }
          const body = ctx.request.body || {};
          const verdict = csrf.simulate({
            method: body.method,
            path: body.path,
            siteOrigin: body.siteOrigin,
            requestOrigin: body.requestOrigin,
            tokenProvided: body.tokenProvided === true || body.tokenProvided === 'true',
            // Ambito derivato: nel tester si sceglie a mano, perché non c'è una
            // rotta vera da cui leggerlo. Valore ignoto → simulate lo scarta.
            scope: typeof body.scope === 'string' ? body.scope : undefined,
          });
          ctx.body = { success: true, verdict };
        },
      },

      // ── Impostazioni: carica il blocco custom di pluginConfig.json5 ──
      {
        method: 'GET',
        path: '/config',
        access: pluginAccess,
        handler: async (ctx) => {
          const config = serviceConfig();
          if (!config) {
            ctx.status = 409;
            ctx.body = { enabled: false, error: 'csrfProtection non disponibile' };
            return;
          }
          // enabled = servizio attivo. Spento dalla propria configurazione si può comunque
          // salvarla: è l'unico modo di riaccenderlo da questa pagina.
          sendReadResult(ctx, config.read('config'), { enabled: !!getCsrf() });
        },
      },

      // ── Impostazioni: valida senza salvare ──
      {
        method: 'POST',
        path: '/validate-config',
        access: pluginAccess,
        handler: async (ctx) => {
          if (!serviceConfig()) {
            ctx.status = 409;
            ctx.body = { valid: false, errors: ['csrfProtection non disponibile'], warnings: [] };
            return;
          }
          const content = editorText(ctx);
          if (content === undefined) ctx.status = 400;
          ctx.body = serviceConfig().validate('config', content);
        },
      },

      // ── Impostazioni: salva (lo fa il proprietario: valida → copia → scrive → ricarica) ──
      {
        method: 'POST',
        path: '/config',
        access: pluginAccess,
        handler: async (ctx) => {
          if (!serviceConfig()) {
            ctx.status = 409;
            ctx.body = { success: false, error: 'csrfProtection non disponibile' };
            return;
          }
          sendSaveResult(ctx, await serviceConfig().save('config', editorText(ctx), { maxBackups }));
        },
      },

      // ── Salva e riavvia: per cambi strutturali (es. abilitare il plugin da
      //    spento, che richiede di re-registrare middleware e hook al boot) ──
      {
        method: 'POST',
        path: '/restart',
        access: pluginAccess,
        handler: async (ctx) => {
          if (myPluginSys && typeof myPluginSys.requestRestart === 'function') {
            myPluginSys.requestRestart({ reason: 'adminCsrfProtection: modifica impostazioni' });
            ctx.body = { success: true, restarting: true };
          } else {
            ctx.status = 501;
            ctx.body = { success: false, error: 'restart non supportato in questo ambiente' };
          }
        },
      },
    ];
  },
};
