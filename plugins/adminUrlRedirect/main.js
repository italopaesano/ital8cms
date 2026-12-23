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
 *    regole quando `debugMode` è 0 — che è il default spedito. Ogni rotta che
 *    scrive chiama quindi `reloadRules()` / `reloadConfig()`: senza, la regola
 *    finirebbe su disco mentre il sito continua a servire quelle lette al boot.
 *    Chi sviluppa con `debugMode: 1` non vedrebbe mai il problema.
 *
 * Vedi la convenzione "Twin Admin Plugin" e "The Three Views" in CLAUDE.md.
 */

'use strict';

const path = require('path');
const JSON5 = require('json5');
const loadJson5 = require('../../core/loadJson5');
const getPluginDataFolder = require('../../core/pluginDataFolder');
const editJson5 = require('../../core/editJson5');
const safeConfigWrite = require('../../core/safeConfigWrite');

const pluginName = path.basename(__dirname);

// Config caricata a livello di modulo: serve già pronta in
// getObjectToShareToWebPages(), che pluginSys invoca PRIMA di loadPlugin().
const ownConfig = loadJson5(path.join(getPluginDataFolder(__dirname), 'pluginConfig.json5'));
const custom = ownConfig.custom || {};
const maxBackups = custom.maxBackupsPerFile || 10;
const maxChainHops = custom.maxChainHops || 10;

let myPluginSys = null;
let ownFolder = null; // cartella di questo plugin (per i backup)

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

/** Cartella del plugin di servizio urlRedirect (per leggere/scrivere i suoi .json5). */
function urlRedirectFolder() {
  const p = myPluginSys && myPluginSys.getPlugin('urlRedirect');
  return (p && p.pathPluginFolder) ? getPluginDataFolder(p.pathPluginFolder) : null;
}

/** Cartella backup di questo plugin admin. */
function backupDir() {
  return path.join(getPluginDataFolder(ownFolder || __dirname), 'backups');
}

/** Path del file delle regole del servizio. */
function redirectMapPath() {
  const folder = urlRedirectFolder();
  return folder ? path.join(folder, 'redirectMap.json5') : null;
}

/** Path del descrittore del servizio (per il blocco custom). */
function servicePluginConfigPath() {
  const folder = urlRedirectFolder();
  return folder ? path.join(folder, 'pluginConfig.json5') : null;
}

/**
 * Risponde 409 e ritorna true quando il servizio non è disponibile.
 * Accentra la risposta così ogni rotta la dà identica.
 */
function refuseIfServiceDown(ctx, body) {
  if (getUrlRedirect() && urlRedirectFolder()) return false;
  ctx.status = 409;
  ctx.body = Object.assign({ success: false, enabled: false, error: 'urlRedirect disattivato' }, body || {});
  return true;
}

/**
 * Parsifica una stringa JSON5 arrivata dall'editor.
 * @returns {{ ok: true, value: * }|{ ok: false, error: string }}
 */
function parseEditorPayload(content) {
  if (typeof content !== 'string') {
    return { ok: false, error: 'content (stringa) obbligatorio' };
  }
  try {
    return { ok: true, value: JSON5.parse(content) };
  } catch (e) {
    return { ok: false, error: 'JSON5 non valido: ' + e.message };
  }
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
  async loadPlugin(pluginSys, pathPluginFolder) {
    myPluginSys = pluginSys;
    ownFolder = pathPluginFolder;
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
          const file = redirectMapPath();
          if (!file) {
            ctx.status = 409;
            ctx.body = { enabled: false, error: 'urlRedirect non disponibile' };
            return;
          }
          let content = '';
          try {
            content = safeConfigWrite.readRaw(file);
          } catch (e) {
            content = '';
          }
          ctx.body = { enabled: !!getUrlRedirect(), content };
        },
      },

      {
        method: 'POST',
        path: '/validate-rules',
        access: pluginAccess,
        handler: async (ctx) => {
          if (refuseIfServiceDown(ctx, { valid: false, errors: ['urlRedirect disattivato'], warnings: [] })) return;

          const parsed = parseEditorPayload((ctx.request.body || {}).content);
          if (!parsed.ok) {
            ctx.body = { valid: false, errors: [parsed.error], warnings: [] };
            return;
          }
          ctx.body = getUrlRedirect().validateRules(parsed.value);
        },
      },

      {
        method: 'POST',
        path: '/rules',
        access: pluginAccess,
        handler: async (ctx) => {
          if (refuseIfServiceDown(ctx)) return;

          const parsed = parseEditorPayload((ctx.request.body || {}).content);
          if (!parsed.ok) {
            ctx.status = 400;
            ctx.body = { success: false, error: parsed.error };
            return;
          }

          const ur = getUrlRedirect();
          const esito = ur.validateRules(parsed.value);
          if (!esito.valid) {
            ctx.status = 400;
            ctx.body = { success: false, errors: esito.errors, warnings: esito.warnings };
            return;
          }

          const file = redirectMapPath();
          try {
            safeConfigWrite.backup(file, backupDir(), maxBackups);
            safeConfigWrite.writeAtomic(file, (ctx.request.body || {}).content);
            // Senza questo il file è nuovo e il sito serve ancora le regole vecchie.
            const ruleCount = ur.reloadRules();
            ctx.body = { success: true, warnings: esito.warnings, ruleCount };
          } catch (e) {
            ctx.status = 500;
            ctx.body = { success: false, error: 'Scrittura fallita: ' + e.message };
          }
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

          const normalizzate = rules.map(normalizeFormRule);

          // Si valida la stessa struttura che il file avrà, non il payload del
          // form: è l'invariante che guiConfigRoundTrip presidia — ciò che una
          // GUI salva deve essere ciò che la stessa GUI potrà ricaricare.
          const ur = getUrlRedirect();
          const esito = ur.validateRules({ redirects: normalizzate });
          if (!esito.valid) {
            ctx.status = 400;
            ctx.body = { success: false, errors: esito.errors, warnings: esito.warnings };
            return;
          }

          const file = redirectMapPath();
          try {
            safeConfigWrite.backup(file, backupDir(), maxBackups);

            // editJson5 sostituisce SOLO la chiave "redirects": l'intestazione
            // del file — una ventina di righe che documentano i tipi di pattern
            // — e `schemaVersion` sopravvivono. I commenti INTERNI all'array
            // non sempre si possono preservare, e `droppedComments` dice quali
            // sono andati persi: li rimandiamo alla GUI perché li mostri,
            // invece di tacere una perdita.
            const risultato = await editJson5(file, 'redirects', normalizzate);
            const ruleCount = ur.reloadRules();

            ctx.body = {
              success: true,
              warnings: esito.warnings,
              ruleCount,
              droppedComments: risultato.droppedComments || [],
            };
          } catch (e) {
            ctx.status = 500;
            ctx.body = { success: false, error: 'Scrittura fallita: ' + e.message };
          }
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
          const file = servicePluginConfigPath();
          if (!file) {
            ctx.status = 409;
            ctx.body = { enabled: false, error: 'urlRedirect non disponibile' };
            return;
          }
          let content = '{}';
          try {
            content = JSON.stringify(loadJson5(file).custom || {}, null, 2);
          } catch (e) {
            content = '{}';
          }
          ctx.body = { enabled: !!getUrlRedirect(), content };
        },
      },

      {
        method: 'POST',
        path: '/validate-config',
        access: pluginAccess,
        handler: async (ctx) => {
          if (refuseIfServiceDown(ctx, { valid: false, errors: ['urlRedirect disattivato'], warnings: [] })) return;

          const parsed = parseEditorPayload((ctx.request.body || {}).content);
          if (!parsed.ok) {
            ctx.body = { valid: false, errors: [parsed.error], warnings: [] };
            return;
          }
          ctx.body = getUrlRedirect().validateConfig(parsed.value);
        },
      },

      {
        method: 'POST',
        path: '/config',
        access: pluginAccess,
        handler: async (ctx) => {
          if (refuseIfServiceDown(ctx)) return;

          const parsed = parseEditorPayload((ctx.request.body || {}).content);
          if (!parsed.ok) {
            ctx.status = 400;
            ctx.body = { success: false, error: parsed.error };
            return;
          }

          const ur = getUrlRedirect();
          const esito = ur.validateConfig(parsed.value);
          if (!esito.valid) {
            ctx.status = 400;
            ctx.body = { success: false, errors: esito.errors, warnings: esito.warnings };
            return;
          }

          const file = servicePluginConfigPath();
          try {
            // editJson5 sostituisce SOLO il blocco "custom", preservando il
            // resto del file (active/isInstalled/weight/dependency e i loro
            // commenti).
            safeConfigWrite.backup(file, backupDir(), maxBackups);
            await editJson5(file, 'custom', parsed.value);
            const stato = await ur.reloadConfig();   // async dalla fase 2 (v3.71.0)
            ctx.body = { success: true, warnings: esito.warnings, ...stato };
          } catch (e) {
            ctx.status = 500;
            ctx.body = { success: false, error: 'Scrittura fallita: ' + e.message };
          }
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
