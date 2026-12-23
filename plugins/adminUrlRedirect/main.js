/**
 * adminUrlRedirect — main.js
 *
 * Plugin admin gemello di `urlRedirect`. Fornisce la GUI nel pannello admin per:
 *   - leggere le statistiche d'uso dei redirect e lo stato delle regole (Vista A);
 *   - modificare redirectMap.json5 e il blocco custom come testo JSON5 (Vista B);
 *   - modificare le regole in un form con riordino (Vista C);
 *   - provare un percorso contro le regole vive, catene di salti comprese.
 *
 * Tutti i dati, la validazione e le azioni passano per l'oggetto condiviso di
 * `urlRedirect` (stesso processo): `pluginSys.getSharedObject('urlRedirect')`.
 * Se il servizio è disattivato l'oggetto è `null` e la GUI mostra lo stato
 * "disattivato" invece di una pagina rotta.
 *
 * ─── DUE COSE CHE QUESTA SEZIONE FA DIVERSAMENTE DAGLI ALTRI TWIN ────────────
 *
 * 1. L'ORDINE DELLE REGOLE È LA SEMANTICA. `urlRedirect` applica la prima regola
 *    che matcha (first-match-wins), quindi spostare una riga cambia il
 *    comportamento del sito. Per questo la Vista C ha il riordino come gesto di
 *    prima classe e non come comodità: in un editor di testo riordinare quaranta
 *    regole a mano è esattamente il lavoro che una GUI deve togliere.
 *
 * 2. SALVARE NON BASTA, BISOGNA RICARICARE. `urlRedirect` mette in cache le
 *    regole quando `debugMode` è 0 — che è il default spedito. Dopo ogni
 *    scrittura servono quindi `reloadRules()` / `reloadConfig()`: senza, la regola
 *    finirebbe su disco mentre il sito continua a servire quelle lette al boot.
 *    Chi sviluppa con `debugMode: 1` non vedrebbe mai il problema. Per questo la
 *    ricarica la fa il proprietario, dentro lo stesso salvataggio: questo plugin
 *    non scrive i file di `urlRedirect`, gli chiede di farlo (`configStore`).
 *
 * Vedi la convenzione "Twin Admin Plugin" e "The Three Views" in CLAUDE.md.
 */

'use strict';

const path = require('path');
const loadJson5 = require('../../core/loadJson5');
const getPluginDataFolder = require('../../core/pluginDataFolder');

const pluginName = path.basename(__dirname);

// Config caricata a livello di modulo: serve già pronta in
// getObjectToShareToWebPages(), che pluginSys invoca PRIMA di loadPlugin().
const ownConfig = loadJson5(path.join(getPluginDataFolder(__dirname), 'pluginConfig.json5'));
const custom = ownConfig.custom || {};
const maxBackups = custom.maxBackupsPerFile || 10;
const maxChainHops = custom.maxChainHops || 10;

let myPluginSys = null;

// I redirect decidono dove va il traffico del sito: accesso riservato a
// root (0) e admin (1), come per le altre configurazioni sensibili.
const pluginAccess = {
  requiresAuth: true,
  allowedRoles: [0, 1],
};

/** Tira l'oggetto condiviso di urlRedirect (null se servizio assente/disattivo). */
function getUrlRedirect() {
  return myPluginSys ? myPluginSys.getSharedObject('urlRedirect') : null;
}

/**
 * Le configurazioni di urlRedirect, offerte da lui: questo plugin non apre i suoi file
 * (docs/decisions/plugin-data-folder.it.md, regola 5). `null` se non è disponibile.
 */
function serviceConfig() {
  const service = getUrlRedirect();
  return (service && service.configStore) || null;
}

/**
 * Salva una configurazione del servizio e risponde: 400 se rifiutata, 500 se la
 * scrittura fallisce. Validazione, copia di sicurezza, scrittura atomica e ricarica
 * le fa il proprietario (core/configStore.js).
 */
async function saveAndReply(ctx, name, payload, extra) {
  const esito = await serviceConfig().save(name, payload, { maxBackups });
  if (esito.ok) {
    ctx.body = { success: true, warnings: esito.warnings, ...extra(esito) };
    return;
  }
  ctx.status = esito.status === 'write-failed' ? 500 : 400;
  ctx.body = esito.status === 'invalid'
    ? { success: false, errors: esito.errors, warnings: esito.warnings }
    : { success: false, error: esito.error };
}

/**
 * Risponde 409 e ritorna true quando il servizio non è disponibile.
 * Accentra la risposta così ogni rotta la dà identica.
 */
function refuseIfServiceDown(ctx, body) {
  if (serviceConfig()) return false;
  ctx.status = 409;
  ctx.body = Object.assign({ success: false, enabled: false, error: 'urlRedirect disattivato' }, body || {});
  return true;
}

/** L'editor manda testo: qualunque altra cosa è un payload malformato, non un valore. */
function asText(content) {
  return typeof content === 'string' ? content : undefined;
}

/**
 * Normalizza una regola che arriva dal form strutturato.
 *
 * Il form manda stringhe (è HTML), ma `type` nel file è un NUMERO: 301 e "301"
 * non sono la stessa cosa per il validatore del servizio, che su una stringa
 * emetterebbe un warning e poi normalizzerebbe a 301 — trasformando in silenzio
 * un 302 scelto a mano in un redirect permanente, che i browser mettono in
 * cache. La conversione va fatta qui, una volta, prima della validazione.
 */
function normalizeFormRule(raw) {
  const rule = {
    from: typeof raw.from === 'string' ? raw.from.trim() : raw.from,
    to: typeof raw.to === 'string' ? raw.to.trim() : raw.to,
  };
  const parsedType = parseInt(raw.type, 10);
  rule.type = (parsedType === 301 || parsedType === 302) ? parsedType : 301;
  return rule;
}

module.exports = {
  async loadPlugin(pluginSys) {
    myPluginSys = pluginSys;
    console.log(`[${pluginName}] Plugin loaded`);
  },

  // Espone ai template i parametri UI (letti dalla config del plugin).
  getObjectToShareToWebPages() {
    return {
      autoRefreshSeconds: custom.autoRefreshSeconds || 10,
      maxChainHops,
    };
  },

  getRouteArray() {
    return [

      // ──────────────────────────────────────────────────────────────────────
      // Vista A — dati: statistiche, stato delle regole, contatori orfani
      // ──────────────────────────────────────────────────────────────────────
      {
        method: 'GET',
        path: '/status',
        access: pluginAccess,
        handler: async (ctx) => {
          const ur = getUrlRedirect();
          if (!ur) {
            ctx.body = { enabled: false };
            return;
          }

          const rules = ur.getRulesWithStatus();
          const hits = ur.getHitCounts();

          // Un contatore è ORFANO quando la sua chiave non corrisponde più al
          // "from" di nessuna regola: i contatori sono chiavati sul pattern, e
          // rinominare o cancellare una regola lascia indietro la sua storia.
          // Mostrarli invece di nasconderli è una scelta: quei numeri sono
          // l'unica traccia del traffico che la regola ha raccolto.
          const patternsAttuali = new Set(rules.map((r) => r.from));
          const orfani = Object.entries(hits)
            .filter(([from]) => !patternsAttuali.has(from))
            .map(([from, stat]) => ({ from, ...stat }));

          const conStatistiche = rules.map((r) => ({
            ...r,
            hitCount: hits[r.from] ? hits[r.from].hitCount : 0,
            firstHit: hits[r.from] ? hits[r.from].firstHit : null,
            lastHit: hits[r.from] ? hits[r.from].lastHit : null,
          }));

          const conteggi = { exact: 0, wildcard: 0, regex: 0, inert: 0 };
          for (const r of rules) {
            if (r.from.startsWith('regex:')) conteggi.regex++;
            else if (r.from.includes('*')) conteggi.wildcard++;
            else conteggi.exact++;
            if (r.inert) conteggi.inert++;
          }

          ctx.body = {
            enabled: true,
            config: ur.getConfig(),
            counts: conteggi,
            totalHits: Object.values(hits).reduce((s, v) => s + (v.hitCount || 0), 0),
            rules: conStatistiche,
            orphanCounters: orfani,
          };
        },
      },

      // ──────────────────────────────────────────────────────────────────────
      // Vista B — editor JSON5: redirectMap.json5
      // ──────────────────────────────────────────────────────────────────────
      {
        method: 'GET',
        path: '/rules',
        access: pluginAccess,
        handler: async (ctx) => {
          const config = serviceConfig();
          if (!config) {
            ctx.status = 409;
            ctx.body = { enabled: false, error: 'urlRedirect non disponibile' };
            return;
          }
          ctx.body = { enabled: true, content: config.read('rules').content };
        },
      },

      {
        method: 'POST',
        path: '/validate-rules',
        access: pluginAccess,
        handler: async (ctx) => {
          if (refuseIfServiceDown(ctx, { valid: false, errors: ['urlRedirect disattivato'], warnings: [] })) return;

          ctx.body = serviceConfig().validate('rules', (ctx.request.body || {}).content);
        },
      },

      {
        method: 'POST',
        path: '/rules',
        access: pluginAccess,
        handler: async (ctx) => {
          if (refuseIfServiceDown(ctx)) return;
          await saveAndReply(ctx, 'rules', (ctx.request.body || {}).content, (esito) => ({ ruleCount: esito.reloaded }));
        },
      },

      // ──────────────────────────────────────────────────────────────────────
      // Vista C — form strutturato: scrive la sola chiave "redirects"
      // ──────────────────────────────────────────────────────────────────────
      {
        method: 'POST',
        path: '/rules-form',
        access: pluginAccess,
        handler: async (ctx) => {
          if (refuseIfServiceDown(ctx)) return;

          const { rules } = ctx.request.body || {};
          if (!Array.isArray(rules)) {
            ctx.status = 400;
            ctx.body = { success: false, error: 'rules (array) obbligatorio' };
            return;
          }
          // normalizeFormRule legge raw.from/raw.to: un elemento null/undefined
          // (payload malformato, non qualcosa che il form di questa pagina può
          // produrre da solo) ci farebbe lanciare un TypeError non gestito prima
          // di arrivare alla validazione vera. Si rifiuta con lo stesso 400 delle
          // altre validazioni di questo file, invece di un 500 generico.
          if (rules.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) {
            ctx.status = 400;
            ctx.body = { success: false, error: 'ogni elemento di rules deve essere un oggetto { from, to, type? }' };
            return;
          }

          // Il proprietario valida la stessa struttura che il file avrà, e sostituisce
          // la sola chiave "redirects": l'intestazione del file — una ventina di righe
          // che documentano i tipi di pattern — e `schemaVersion` sopravvivono. I
          // commenti INTERNI all'array non sempre si possono preservare:
          // `droppedComments` dice quali, e la GUI li mostra.
          await saveAndReply(ctx, 'redirects', rules.map(normalizeFormRule), (esito) => ({
            ruleCount: esito.reloaded,
            droppedComments: esito.droppedComments,
          }));
        },
      },

      // ──────────────────────────────────────────────────────────────────────
      // Impostazioni — il blocco custom di pluginConfig.json5
      // ──────────────────────────────────────────────────────────────────────
      {
        method: 'GET',
        path: '/config',
        access: pluginAccess,
        handler: async (ctx) => {
          const config = serviceConfig();
          if (!config) {
            ctx.status = 409;
            ctx.body = { enabled: false, error: 'urlRedirect non disponibile' };
            return;
          }
          ctx.body = { enabled: true, content: config.read('config').content || '{}' };
        },
      },

      {
        method: 'POST',
        path: '/validate-config',
        access: pluginAccess,
        handler: async (ctx) => {
          if (refuseIfServiceDown(ctx, { valid: false, errors: ['urlRedirect disattivato'], warnings: [] })) return;

          ctx.body = serviceConfig().validate('config', asText((ctx.request.body || {}).content));
        },
      },

      {
        method: 'POST',
        path: '/config',
        access: pluginAccess,
        handler: async (ctx) => {
          if (refuseIfServiceDown(ctx)) return;
          await saveAndReply(ctx, 'config', asText((ctx.request.body || {}).content), (esito) => esito.reloaded);
        },
      },

      // ──────────────────────────────────────────────────────────────────────
      // Tester — « cosa farebbe il sito con questo percorso? »
      // ──────────────────────────────────────────────────────────────────────
      {
        method: 'POST',
        path: '/test',
        access: pluginAccess,
        handler: async (ctx) => {
          if (refuseIfServiceDown(ctx, { matched: false })) return;

          const { urlPath, queryString } = ctx.request.body || {};
          if (typeof urlPath !== 'string' || !urlPath.length) {
            ctx.status = 400;
            ctx.body = { success: false, error: 'urlPath (stringa) obbligatorio' };
            return;
          }

          // Il tester non tocca i contatori e non logga: provare un percorso
          // non deve inquinare le statistiche che la Vista A mostra.
          //
          // maxChainHops vive nella config di QUESTO plugin (è un limite del
          // tester, non del servizio), quindi va passato esplicitamente: senza,
          // testPath() cammina sempre col default di followRedirects() (10),
          // e l'impostazione documentata in README.it.md resta un numero che
          // non arriva mai a nulla.
          ctx.body = {
            success: true,
            ...getUrlRedirect().testPath(urlPath, queryString, maxChainHops),
          };
        },
      },

      // ──────────────────────────────────────────────────────────────────────
      // Azioni sui contatori — instradate nel servizio, che li possiede
      // ──────────────────────────────────────────────────────────────────────
      {
        method: 'POST',
        path: '/reset-counters',
        access: pluginAccess,
        handler: async (ctx) => {
          if (refuseIfServiceDown(ctx)) return;
          // Il file redirectHitCount.json5 NON viene scritto da qui: lo scrive
          // HitCounter, che ne è l'unico proprietario e ha un timer di flush
          // attivo. Una scrittura da fuori verrebbe sovrascritta al tick
          // successivo.
          const ur = getUrlRedirect();
          // `dropped: 0` è ambiguo da solo: può voler dire "nessun contatore da
          // azzerare" o "il contatore è spento, quindi non esiste nulla da
          // azzerare". `hitCounterEnabled` scioglie l'ambiguità per la GUI,
          // invece di lasciarle dedurre la causa da un numero.
          // `await`: async dalla fase 2 (v3.71.0)
          ctx.body = { success: true, dropped: await ur.resetHitCounts(), hitCounterEnabled: ur.getConfig().enableHitCounter };
        },
      },

      {
        method: 'POST',
        path: '/forget-counter',
        access: pluginAccess,
        handler: async (ctx) => {
          if (refuseIfServiceDown(ctx)) return;

          const { from } = ctx.request.body || {};
          if (typeof from !== 'string' || !from.length) {
            ctx.status = 400;
            ctx.body = { success: false, error: 'from (stringa) obbligatorio' };
            return;
          }
          const ur = getUrlRedirect();
          // `await`: async dalla fase 2 (v3.71.0)
          ctx.body = { success: true, forgotten: await ur.forgetHitCount(from), hitCounterEnabled: ur.getConfig().enableHitCounter };
        },
      },
    ];
  },
};
