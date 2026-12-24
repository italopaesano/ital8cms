/**
 * adminRateLimiter — main.js
 *
 * Plugin admin gemello di `rateLimiter`. Fornisce la GUI nel pannello admin per:
 *   - monitorare i blocchi attivi e l'audit log (Vista Dati);
 *   - (Step successivi) gestire le regole e le impostazioni del rate limiter.
 *
 * Tutti i dati e le azioni passano per l'oggetto condiviso di `rateLimiter`
 * (stesso processo): `pluginSys.getSharedObject('rateLimiter')`. Se il servizio è
 * disattivato l'oggetto è `null` e la GUI mostra lo stato "disattivato".
 *
 * Vedi la convenzione "Twin Admin Plugin" e "The Three Views" in CLAUDE.md.
 */

'use strict';

const path = require('path');
const loadJson5 = require('../../core/loadJson5');
const getPluginDataFolder = require('../../core/pluginDataFolder');
const { sendSaveResult } = require('../../core/configStore');

const pluginName = path.basename(__dirname);

// Config caricata a livello di modulo: serve già pronta in getObjectToShareToWebPages(),
// che pluginSys invoca PRIMA di loadPlugin().
const ownConfig = loadJson5(path.join(getPluginDataFolder(__dirname), 'pluginConfig.json5'));
const custom = ownConfig.custom || {};
const maxBackups = custom.maxBackupsPerFile || 10;

let myPluginSys = null;

// Il rate limiter è sensibile: accesso riservato a root (0) e admin (1).
const pluginAccess = {
  requiresAuth: true,
  allowedRoles: [0, 1],
};

/**
 * Ciò che rateLimiter condivide con questo plugin. Spento dalla propria configurazione
 * espone solo `configStore`; assente, è `null`.
 */
function sharedByService() {
  return myPluginSys ? myPluginSys.getSharedObject('rateLimiter', pluginName) : null;
}

/** L'API di rateLimiter (null se il servizio è assente o disattivo). */
function getRateLimiter() {
  const shared = sharedByService();
  return shared && shared.getStats ? shared : null;
}

/**
 * Le configurazioni di rateLimiter, offerte da lui: questo plugin non apre i suoi file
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
      // ── Vista Dati: stato + statistiche + blocchi attivi ──
      {
        method: 'GET',
        path: '/status',
        access: pluginAccess,
        handler: async (ctx) => {
          const rl = getRateLimiter();
          if (!rl) {
            ctx.body = { enabled: false };
            return;
          }
          ctx.body = {
            enabled: true,
            stats: rl.getStats(),
            activeBlocks: rl.getActiveBlocks(),
            ruleNames: rl.getRuleNames(),
          };
        },
      },

      // ── Vista Dati: coda dell'audit log ──
      {
        method: 'GET',
        path: '/attempts',
        access: pluginAccess,
        handler: async (ctx) => {
          const rl = getRateLimiter();
          if (!rl) {
            ctx.body = { enabled: false, attempts: [] };
            return;
          }
          const MAX = 500;
          const reqLimit = parseInt(ctx.query.limit, 10);
          const limit = Number.isFinite(reqLimit) && reqLimit > 0
            ? Math.min(reqLimit, MAX)
            : (custom.auditLimit || 100);

          const filter = {};
          if (limit) filter.limit = limit;
          if (ctx.query.clientId) filter.clientId = String(ctx.query.clientId);
          if (ctx.query.ruleName) filter.ruleName = String(ctx.query.ruleName);
          if (ctx.query.event) filter.event = String(ctx.query.event);

          ctx.body = { enabled: true, attempts: rl.getRecentAttempts(filter) };
        },
      },

      // ── Azione live: sblocca un IP per una regola ──
      {
        method: 'POST',
        path: '/unblock',
        access: pluginAccess,
        handler: async (ctx) => {
          const rl = getRateLimiter();
          if (!rl) {
            ctx.status = 409;
            ctx.body = { success: false, error: 'rateLimiter disattivato' };
            return;
          }
          const { clientId, ruleName } = ctx.request.body || {};
          if (!clientId || !ruleName) {
            ctx.status = 400;
            ctx.body = { success: false, error: 'clientId e ruleName sono obbligatori' };
            return;
          }
          const released = rl.releaseBlock(String(clientId), String(ruleName));
          ctx.body = { success: true, released };
        },
      },

      // ── Azione live: ban manuale di un IP per una regola ──
      {
        method: 'POST',
        path: '/ban',
        access: pluginAccess,
        handler: async (ctx) => {
          const rl = getRateLimiter();
          if (!rl) {
            ctx.status = 409;
            ctx.body = { success: false, error: 'rateLimiter disattivato' };
            return;
          }
          const { clientId, ruleName, seconds, tier } = ctx.request.body || {};
          if (!clientId || !ruleName) {
            ctx.status = 400;
            ctx.body = { success: false, error: 'clientId e ruleName sono obbligatori' };
            return;
          }
          const opts = {};
          const sec = parseInt(seconds, 10);
          if (Number.isFinite(sec) && sec > 0) opts.seconds = sec;
          if (tier === 'short' || tier === 'long') opts.tier = tier;

          const verdict = rl.banClient(String(clientId), String(ruleName), opts);
          ctx.body = { success: true, verdict };
        },
      },

      // ── Regole: carica il contenuto grezzo di protectedRoutes.json5 ──
      {
        method: 'GET',
        path: '/rules',
        access: pluginAccess,
        handler: async (ctx) => {
          const config = serviceConfig();
          if (!config) {
            ctx.status = 409;
            ctx.body = { enabled: false, error: 'rateLimiter non disponibile' };
            return;
          }
          // enabled = servizio attivo. Spento dalla propria configurazione si può comunque
          // salvarla: è l'unico modo di riaccenderlo da queste pagine.
          ctx.body = { enabled: !!getRateLimiter(), content: config.read('rules').content };
        },
      },

      // ── Regole: valida senza salvare ──
      {
        method: 'POST',
        path: '/validate-rules',
        access: pluginAccess,
        handler: async (ctx) => {
          if (!serviceConfig()) {
            ctx.status = 409;
            ctx.body = { valid: false, errors: ['rateLimiter non disponibile'], warnings: [] };
            return;
          }
          const content = editorText(ctx);
          if (content === undefined) ctx.status = 400;
          ctx.body = serviceConfig().validate('rules', content);
        },
      },

      // ── Regole: salva (lo fa il proprietario: valida → copia → scrive → ricarica) ──
      {
        method: 'POST',
        path: '/rules',
        access: pluginAccess,
        handler: async (ctx) => {
          if (!serviceConfig()) {
            ctx.status = 409;
            ctx.body = { success: false, error: 'rateLimiter non disponibile' };
            return;
          }
          sendSaveResult(ctx, await serviceConfig().save('rules', editorText(ctx), { maxBackups }));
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
            ctx.body = { enabled: false, error: 'rateLimiter non disponibile' };
            return;
          }
          // enabled = servizio attivo. Spento dalla propria configurazione si può comunque
          // salvarla: è l'unico modo di riaccenderlo da queste pagine.
          ctx.body = { enabled: !!getRateLimiter(), content: config.read('config').content || '{}' };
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
            ctx.body = { valid: false, errors: ['rateLimiter non disponibile'], warnings: [] };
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
            ctx.body = { success: false, error: 'rateLimiter non disponibile' };
            return;
          }
          sendSaveResult(ctx, await serviceConfig().save('config', editorText(ctx), { maxBackups }));
        },
      },

      // ── Salva e riavvia: richiede un restart pulito (i blocchi persistono) ──
      {
        method: 'POST',
        path: '/restart',
        access: pluginAccess,
        handler: async (ctx) => {
          if (myPluginSys && typeof myPluginSys.requestRestart === 'function') {
            myPluginSys.requestRestart({ reason: 'adminRateLimiter: modifica impostazioni' });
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
