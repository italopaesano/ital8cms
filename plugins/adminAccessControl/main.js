/**
 * PLUGIN: adminAccessControl
 *
 * Sistema di controllo accessi basato su ruoli per pagine e route.
 *
 * Features:
 * - Pattern matching: esatto, wildcard (*, **), regex
 * - Priorità automatica (esatto > regex > wildcard singolo > wildcard ricorsivo)
 * - Regole hardcoded (immutabili) e custom (modificabili via UI)
 * - Validazione completa (sintassi, campi obbligatori, ruoli, regex)
 * - UI admin per gestione regole
 * - Middleware globale per intercettare tutte le richieste
 */

const AccessManager = require('./lib/accessManager');
const RuleValidator = require('./lib/ruleValidator');
const path = require('path');
const loadJson5 = require('../../core/loadJson5');
const getPluginDataFolder = require('../../core/pluginDataFolder');
const { pathWithoutPrefix } = require('../../core/pathZoneResolver');

// Carica configurazione principale per ottenere apiPrefix
const ital8Conf = loadJson5(path.join(__dirname, '../../ital8Config.json5'));

// Variabile di modulo per mantenere riferimenti
let accessManager = null;
let ruleValidator = null;
let pluginSys = null;
let pathPluginFolder = null;

/**
 * The sitemap lists only the pages anybody can read: when the rules change, so does it.
 * Also at boot, for a site where seo is loaded first and did not have the rules yet.
 */
function refreshSitemap() {
  try {
    pluginSys.getSharedObject('seo', 'adminAccessControl')?.regenerate();
  } catch (err) {
    console.warn(`[adminAccessControl] Sitemap not updated with the new rules: ${err.message}`);
  }
}

module.exports = {
  /**
   * Caricamento plugin
   */
  async loadPlugin(pluginSysParam, pathPluginFolderParam) {
    pluginSys = pluginSysParam;
    pathPluginFolder = pathPluginFolderParam;

    console.log('[adminAccessControl] Loading plugin...');

    // Inizializza AccessManager
    accessManager = new AccessManager(pluginSys, pathPluginFolder);

    // Inizializza RuleValidator
    ruleValidator = new RuleValidator(pluginSys, ital8Conf);

    // Valida configurazione al boot
    const configPath = path.join(getPluginDataFolder(pathPluginFolder), 'accessControl.json5');
    const config = loadJson5(configPath);
    const validation = ruleValidator.validateConfig(config, false);

    if (!validation.valid) {
      console.error('[adminAccessControl] Configuration validation FAILED:');
      validation.errors.forEach(err => console.error(`  - ${err}`));

      // Errore fatale se validazione fallisce
      throw new Error(`adminAccessControl: Configuration validation failed. See errors above.`);
    }

    console.log('[adminAccessControl] ✓ Configuration validated successfully');
    refreshSitemap();
    console.log('[adminAccessControl] ✓ Plugin loaded');
  },

  /**
   * Installazione plugin (prima volta)
   */
  async installPlugin(pluginSys, pathPluginFolder) {
    console.log('[adminAccessControl] Installing plugin...');

    // Nessuna operazione speciale necessaria
    // La configurazione accessControl.json5 è già presente
    // Le regole hardcoded sono già definite

    console.log('[adminAccessControl] ✓ Plugin installed successfully');
  },

  /**
   * Middleware da aggiungere all'applicazione Koa
   * IMPORTANTE: Questo middleware deve essere caricato DOPO session ma PRIMA del router
   * @param {object} app - Koa application instance
   * @returns {array} - Array di middleware functions
   */
  getMiddlewareToAdd(app) {
    const middlewareArray = [];

    // Aggiungi il middleware di access control
    // accessManager è già inizializzato in loadPlugin() che viene chiamato prima
    middlewareArray.push(accessManager.createMiddleware());

    return middlewareArray;
  },

  /**
   * API Endpoints per gestione regole
   */
  getRouteArray() {
    return [
      // GET /api/adminAccessControl/rules - Ottieni tutte le regole
      {
        method: 'GET',
        path: '/rules',
        access: {
          requiresAuth: true,
          allowedRoles: [0, 1] // Solo root e admin
        },
        handler: async (ctx) => {
          try {
            const rules = accessManager.getRulesForUI();
            ctx.body = {
              success: true,
              data: rules
            };
          } catch (err) {
            console.error('[adminAccessControl] Error getting rules', err);
            ctx.status = 500;
            ctx.body = {
              success: false,
              error: 'Failed to load rules'
            };
          }
        }
      },

      // GET /api/adminAccessControl/rules-json - Ottieni JSON5 completo come stringa
      {
        method: 'GET',
        path: '/rules-json',
        access: {
          requiresAuth: true,
          allowedRoles: [0, 1]
        },
        handler: async (ctx) => {
          try {
            const fs = require('fs');
            const configPath = path.join(getPluginDataFolder(pathPluginFolder), 'accessControl.json5');
            const jsonContent = fs.readFileSync(configPath, 'utf8');

            ctx.body = {
              success: true,
              data: jsonContent,
              // For the label of the page: the file is where the core says, not in a fixed place.
              file: path.relative(path.join(pathPluginFolder, '..', '..'), configPath)
            };
          } catch (err) {
            console.error('[adminAccessControl] Error reading JSON', err);
            ctx.status = 500;
            ctx.body = {
              success: false,
              error: 'Failed to read configuration file'
            };
          }
        }
      },

      // POST /api/adminAccessControl/rules - Salva regole modificate
      {
        method: 'POST',
        path: '/rules',
        access: {
          requiresAuth: true,
          allowedRoles: [0, 1]
        },
        handler: async (ctx) => {
          try {
            const { jsonContent } = ctx.request.body;

            if (!jsonContent) {
              ctx.status = 400;
              ctx.body = {
                success: false,
                error: 'Missing jsonContent in request body'
              };
              return;
            }

            // Carica regole hardcoded originali (immutabili)
            const configPath = path.join(getPluginDataFolder(pathPluginFolder), 'accessControl.json5');
            const originalConfig = loadJson5(configPath);
            const originalHardcoded = originalConfig.hardcodedRules;

            // Valida JSON da UI
            const validation = ruleValidator.validateFromUI(jsonContent, originalHardcoded);

            if (!validation.valid) {
              ctx.status = 400;
              ctx.body = {
                success: false,
                errors: validation.errors
              };
              return;
            }

            // Salva regole (passa la stringa JSON5 originale per preservare commenti e formattazione)
            const saveResult = accessManager.saveRules(jsonContent);

            if (!saveResult.success) {
              // `saveRules` rifiuta un ruleset che non supererebbe i controlli del
              // boot, PRIMA di scriverlo (vedi accessManager.validateCandidate):
              // è un errore dell'input, non del server, quindi 400 e non 500. I
              // problemi vanno mostrati, altrimenti l'admin non sa cosa correggere.
              const rejected = Array.isArray(saveResult.problems) && saveResult.problems.length > 0;
              ctx.status = rejected ? 400 : 500;
              ctx.body = {
                success: false,
                error: saveResult.error,
                errors: rejected
                  ? saveResult.problems.map((p) => [p.kind, p.pattern, p.url, p.detail]
                    .filter(Boolean).join(' · '))
                  : undefined
              };
              return;
            }

            refreshSitemap();

            ctx.body = {
              success: true,
              message: 'Rules saved successfully'
            };
          } catch (err) {
            console.error('[adminAccessControl] Error saving rules', err);
            ctx.status = 500;
            ctx.body = {
              success: false,
              error: err.message
            };
          }
        }
      },

      // POST /api/adminAccessControl/test-access - Testa accesso per URL e ruolo
      {
        method: 'POST',
        path: '/test-access',
        access: {
          requiresAuth: true,
          allowedRoles: [0, 1]
        },
        handler: async (ctx) => {
          try {
            const { url, roleIds, anonymous } = ctx.request.body;

            // `anonymous: true` è l'unico modo di provare il visitatore ANONIMO, che
            // dalle fasi 2-3 di path-zones è l'attore centrale della protezione.
            // Prima non era esprimibile: `mockUser = { roleIds }` è truthy anche con
            // `roleIds: []`, quindi un elenco vuoto simulava un utente AUTENTICATO
            // senza ruoli — verdetto e redirect diversi da quelli di un anonimo. E il
            // form della GUI pretendeva almeno un ruolo, quindi il caso più
            // importante non era provabile affatto.
            const asAnonymous = anonymous === true;

            if (!url || (!asAnonymous && !Array.isArray(roleIds))) {
              ctx.status = 400;
              ctx.body = {
                success: false,
                error: 'Missing url, or roleIds (omit them with anonymous: true)'
              };
              return;
            }

            // Simula utente con ruoli specificati, oppure nessun utente.
            const mockUser = asAnonymous ? null : { roleIds };

            // The address may be typed or pasted from the browser: read it as a request.
            const address = pathWithoutPrefix(String(url).split(/[?#]/)[0], ital8Conf.globalPrefix);

            // Testa accesso
            const accessResult = ruleValidator.checkRouteAccess(address, mockUser)
              || accessManager.checkAccess(address, mockUser);

            ctx.body = {
              success: true,
              data: accessResult
            };
          } catch (err) {
            console.error('[adminAccessControl] Error testing access', err);
            ctx.status = 500;
            ctx.body = {
              success: false,
              error: err.message
            };
          }
        }
      }
    ];
  },

  /**
   * Shared with other plugins: the same decision the middleware takes, without
   * its effects. `url` is a logical path (no globalPrefix).
   */
  getObjectToShareToOthersPlugin() {
    return {
      checkAccess: (url, user) => accessManager.checkAccess(url, user),
    };
  },

  /**
   * Oggetti condivisi con template EJS
   * Espone helper per controllo accessi nei template
   */
  getObjectToShareToWebPages() {
    /**
     * Ricava il `ctx` da ciò che il template ha passato.
     *
     * Accetta `passData` (la forma documentata) oppure un `ctx` nudo (la forma
     * che il codice accettava prima, conservata per non rompere chi l'avesse
     * già scritta). Se non arriva nulla di utile LANCIA un errore che dice cosa
     * fare: prima, con `ctx` a `undefined`, si otteneva un
     * `TypeError: Cannot read properties of undefined` dall'interno del
     * template — un messaggio che non nomina né la causa né il rimedio.
     *
     * Perché non si può recuperare da sé: gli oggetti di
     * `getObjectToShareToWebPages()` sono costruiti UNA volta al boot
     * (`index.js:358`) e riusati da tutte le richieste, quindi queste funzioni
     * non possono catturare un `ctx` per-richiesta. Servirebbe uno strato di
     * binding per-richiesta nel sistema plugin, che toccherebbe l'oggetto
     * condiviso di ogni plugin: fuori dalla portata di questa correzione.
     */
    const ctxFrom = (passDataOrCtx) => {
      if (passDataOrCtx && passDataOrCtx.ctx) return passDataOrCtx.ctx;        // passData
      if (passDataOrCtx && (passDataOrCtx.session || passDataOrCtx.path)) return passDataOrCtx; // ctx nudo
      throw new Error(
        '[adminAccessControl] la guardia dei template richiede `passData` come secondo '
        + 'argomento: <% passData.plugin.adminAccessControl.check({ requiresAuth: true }, passData) %>'
      );
    };

    return {
      /**
       * Guardia per i template EJS: se l'accesso è negato REDIRIGE e FERMA il
       * rendering (lancia `AccessDeniedError`, che `index.js` intercetta senza
       * assegnare il corpo).
       *
       * Uso:
       *   <% passData.plugin.adminAccessControl.check({ requiresAuth: true, allowedRoles: [102, 104] }, passData) %>
       *
       * ⚠️ La docstring precedente era sbagliata su DUE punti, ed entrambi
       * rendevano l'esempio inservibile (REVIEW.md → A6): il percorso non era
       * `passData.accessControl` — `pluginSys` indicizza questi oggetti per nome
       * di plugin, quindi è `passData.plugin.adminAccessControl` — e l'esempio
       * ometteva il secondo argomento, senza il quale si otteneva un TypeError.
       */
      check: (requirements, passDataOrCtx) => {
        if (!accessManager) {
          // Fail-closed: senza il gestore non si può affermare che l'accesso sia
          // consentito. Prima qui si faceva `return`, cioè si proseguiva col
          // rendering della pagina protetta.
          throw new Error('[adminAccessControl] AccessManager non inizializzato: accesso non verificabile');
        }
        accessManager.checkInTemplate(ctxFrom(passDataOrCtx), requirements);
      },

      /**
       * Variante che NON redirige e NON lancia: restituisce solo `true`/`false`.
       *
       * Per chi vuole decidere da sé cosa mostrare — un messaggio, un pezzo di
       * pagina in meno, un link diverso — invece di essere rediretto:
       *
       *   <% if (passData.plugin.adminAccessControl.canAccess({ allowedRoles: [0, 1] }, passData)) { %>
       *     <a href="...">Pannello</a>
       *   <% } %>
       *
       * Attenzione: usarla per PROTEGGERE una pagina richiede di fermare il
       * rendering da sé (`<% if (!canAccess(...)) return %>`). Se il tuo scopo è
       * proteggere, `check()` è la funzione giusta.
       */
      canAccess: (requirements, passDataOrCtx) => {
        if (!accessManager) {
          throw new Error('[adminAccessControl] AccessManager non inizializzato: accesso non verificabile');
        }
        return accessManager.evaluateTemplateAccess(ctxFrom(passDataOrCtx), requirements).allowed;
      }
    };
  }
};
