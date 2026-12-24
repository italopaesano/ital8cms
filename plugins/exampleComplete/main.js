/**
 * Plugin di Esempio Completo per ital8cms
 *
 * Questo plugin dimostra TUTTE le funzionalità del sistema plugin.
 * Usalo come riferimento per creare i tuoi plugin.
 *
 * @module exampleComplete
 * @version 1.0.0
 * @author ital8cms Team
 */

const fs = require('fs');
const path = require('path');
const ejs = require('ejs');
const loadJson5 = require('../../core/loadJson5');
const getPluginDataFolder = require('../../core/pluginDataFolder');
const { sessionUser } = require('../../core/isAuthenticated');

// Configurazione del plugin
const pluginConfig = loadJson5(path.join(getPluginDataFolder(__dirname), 'pluginConfig.json5'));
const pluginDescription = loadJson5(path.join(__dirname, 'pluginDescription.json5'));
const ital8Conf = loadJson5(path.join(__dirname, '../../ital8Config.json5'));

// Nome del plugin (usato per costruire URL)
const pluginName = pluginDescription.name;

// Variabili interne del plugin
let sharedObjects = {};  // Oggetti ricevuti da altri plugin
let myPluginSys = null;  // Istanza del sistema plugin, ricevuta in loadPlugin()
let pluginData = {       // Dati interni del plugin
  initialized: false,
  counter: 0
};

// ============================================================================
// FUNZIONI DEL CICLO DI VITA
// ============================================================================

/**
 * Funzione chiamata quando il plugin viene caricato
 *
 * Viene eseguita ad ogni avvio del server.
 * Usa questa funzione per:
 * - Inizializzare variabili
 * - Connettersi a servizi esterni
 * - Preparare risorse
 *
 * @param {object} pluginSys - Istanza del sistema plugin
 * @param {string} pathPluginFolder - Percorso assoluto alla cartella del plugin
 */
function loadPlugin(pluginSys, pathPluginFolder) {
  console.log(`[${pluginName}] Plugin caricato da: ${pathPluginFolder}`);
  myPluginSys = pluginSys;

  // Esempio: accedi ad oggetti condivisi da altri plugin.
  //
  // ⚠ IL SECONDO ARGOMENTO. `pluginSys.getSharedObject(provider, callerName)` ha
  // il nome del chiamante OPZIONALE, ma `dbApi` lo pretende: lo spazio dati che
  // restituisce È l'identità di chi lo chiede, e senza nome non saprebbe di chi
  // aprire lo spazio. Le funzioni che non hanno bisogno dell'identità
  // (`getConnectableEngines`, `tableName`) funzionano comunque.
  const dbApi = pluginSys.getSharedObject
    ? pluginSys.getSharedObject('dbApi', pluginName)
    : null;
  if (dbApi) {
    console.log(`[${pluginName}] dbApi disponibile, motore: ${dbApi.getSelectedEngine()}`);
    // Lo spazio si aprirebbe QUI, in loadPlugin, non alla prima query: se il
    // motore attivo non è fra quelli dichiarati in `dbEngines`, openPluginSpace()
    // lancia — e un throw in loadPlugin() è già « incomplete + box [PLUGINS] +
    // boot che prosegue » per il boot graceful. Alla prima richiesta sarebbe un 500.
    //   const db = await dbApi.openPluginSpace()
  }

  pluginData.initialized = true;
  pluginData.loadedAt = new Date().toISOString();
}

/**
 * Funzione chiamata quando il plugin viene installato per la prima volta
 *
 * Viene eseguita quando isInstalled non è 1: la prima volta, e di nuovo dopo un `reset`.
 * Usa questa funzione per:
 * - Creare tabelle nel database
 * - Copiare file di configurazione
 * - Inizializzare dati di default
 *
 * @param {object} pluginSys - Istanza del sistema plugin
 * @param {string} pathPluginFolder - Percorso assoluto alla cartella del plugin
 */
function installPlugin(pluginSys, pathPluginFolder) {
  console.log(`[${pluginName}] Installazione plugin...`);

  // Esempio: la cartella dei dati. Il percorso lo dà il core, non si scrive a mano:
  // vedi docs/decisions/plugin-data-folder.it.md
  const dataFolder = resolveDataDir(pathPluginFolder);
  fs.mkdirSync(dataFolder, { recursive: true });

  // Esempio: crea un file di dati iniziale. Solo se manca: questa funzione può girare di
  // nuovo, dopo un `reset` o una reinstallazione, e i dati di chi usa il plugin restano
  const settingsPath = path.join(dataFolder, 'settings.json');
  if (fs.existsSync(settingsPath)) return;
  const initialData = {
    createdAt: new Date().toISOString(),
    settings: {
      enabled: true,
      maxItems: 100
    }
  };

  fs.writeFileSync(settingsPath, JSON.stringify(initialData, null, 2));

  console.log(`[${pluginName}] Installazione completata`);
}

/**
 * Funzione chiamata quando il plugin viene aggiornato
 *
 * Viene eseguita quando la versione in pluginDescription.json
 * è maggiore della versione in pluginConfig.json.
 *
 * @param {object} pluginSys - Istanza del sistema plugin
 * @param {string} pathPluginFolder - Percorso assoluto alla cartella del plugin
 * @param {string} oldVersion - Versione precedente (es. "1.0.0")
 * @param {string} newVersion - Nuova versione (es. "1.1.0")
 */
function upgradePlugin(pluginSys, pathPluginFolder, oldVersion, newVersion) {
  console.log(`[${pluginName}] Upgrade da ${oldVersion} a ${newVersion}`);

  // Esempio: migrazione basata sulla versione
  const semver = require('semver');

  // Migrazione per versione < 2.0.0
  if (semver.lt(oldVersion, '2.0.0')) {
    console.log(`[${pluginName}] Eseguo migrazione pre-2.0.0`);
    // Qui esegui le migrazioni necessarie
  }

  // Migrazione per versione < 1.5.0
  if (semver.lt(oldVersion, '1.5.0')) {
    console.log(`[${pluginName}] Eseguo migrazione pre-1.5.0`);
    // Aggiungi nuovi campi al database, ecc.
  }

  console.log(`[${pluginName}] Upgrade completato`);
}

/**
 * Disinstallazione
 *
 * Qui si toglie ciò che il plugin ha lasciato FUORI dalle sue due cartelle, per esempio
 * una registrazione presso un servizio esterno. I suoi dati, mai: `/data/<plugin>/`
 * appartiene a chi usa il plugin, e può servirgli a reinstallarlo.
 *
 * ⚠ Oggi il CMS non la chiama. `npm run cli -- uninstall` lavora a CMS fermo, quando
 * nessun plugin è caricato: toglie il codice e lascia i dati, che si cancellano solo con
 * `npm run cli -- purge`.
 *
 * @param {object} pluginSys - Istanza del sistema plugin
 * @param {string} pathPluginFolder - Percorso assoluto alla cartella del plugin
 */
function uninstallPlugin(pluginSys, pathPluginFolder) {
  console.log(`[${pluginName}] Disinstallazione: i dati restano in /data/${pluginName}/`);
}

// ============================================================================
// ROUTE API
// ============================================================================

/**
 * Definisce le route API del plugin
 *
 * Ogni route sarà disponibile a: /api/{pluginName}/{path}
 *
 * The `access` field is MANDATORY: a route without it is not registered at all
 * (warning at boot). It is enforced by the core before the handler runs:
 *   { requiresAuth: false, allowedRoles: [] }      → public
 *   { requiresAuth: true,  allowedRoles: [] }      → any logged-in user
 *   { requiresAuth: true,  allowedRoles: [0, 1] }  → only these roles
 *
 * @returns {Array} Array di oggetti route
 */
function getRouteArray() {
  const routeArray = [];

  // -------------------------------------------------------------------------
  // GET - Pagina HTML
  // -------------------------------------------------------------------------
  routeArray.push({
    method: 'GET',
    path: '/demo',
    access: { requiresAuth: false, allowedRoles: [] },
    handler: async (ctx) => {
      // Renderizza una pagina EJS
      const templatePath = path.join(__dirname, 'webPages', 'demo.ejs');

      // Use bootstrap URLs from shared objects (received via setSharedObject)
      const bootstrapUrls = sharedObjects.bootstrap || {};
      const apiBase = `${ital8Conf.globalPrefix}/${ital8Conf.apiPrefix}`;
      const fallbackPrefix = `${apiBase}/bootstrap`;

      // Every POST needs a CSRF token. Pages built on the theme partials get it
      // from the `head` hook; this page is standalone, so it asks for it here.
      // csrfProtection is optional: if it is off, no token is required.
      const csrf = myPluginSys && myPluginSys.getSharedObject('csrfProtection', pluginName);

      const data = {
        title: 'Demo Plugin',
        pluginApiUrl: `${apiBase}/${pluginName}`,
        csrfToken: csrf ? csrf.ensureToken(ctx) : '',
        counter: pluginData.counter,
        loadedAt: pluginData.loadedAt,
        config: pluginConfig.custom,
        bootstrapCssUrl: bootstrapUrls.cssUrl || `${fallbackPrefix}/css/bootstrap.min.css`,
        bootstrapJsUrl: bootstrapUrls.jsUrl || `${fallbackPrefix}/js/bootstrap.bundle.min.js`,
      };

      ctx.body = await ejs.renderFile(templatePath, data);
      ctx.type = 'html';
    }
  });

  // -------------------------------------------------------------------------
  // GET - JSON Response
  // -------------------------------------------------------------------------
  routeArray.push({
    method: 'GET',
    path: '/info',
    access: { requiresAuth: false, allowedRoles: [] },
    handler: async (ctx) => {
      ctx.body = {
        name: pluginName,
        version: pluginDescription.version,
        initialized: pluginData.initialized,
        counter: pluginData.counter,
        config: pluginConfig.custom
      };
      ctx.type = 'json';
    }
  });

  // -------------------------------------------------------------------------
  // GET con Query Parameters
  // -------------------------------------------------------------------------
  routeArray.push({
    method: 'GET',
    path: '/search',
    access: { requiresAuth: false, allowedRoles: [] },
    handler: async (ctx) => {
      // Accedi ai parametri: /api/exampleComplete/search?q=test&limit=10
      const query = ctx.query.q || '';
      const limit = parseInt(ctx.query.limit) || 10;

      ctx.body = {
        query: query,
        limit: limit,
        results: [`Risultato per "${query}"`, `Altro risultato`].slice(0, limit)
      };
      ctx.type = 'json';
    }
  });

  // -------------------------------------------------------------------------
  // POST - Ricevi dati
  // -------------------------------------------------------------------------
  routeArray.push({
    method: 'POST',
    path: '/increment',
    access: { requiresAuth: false, allowedRoles: [] },
    handler: async (ctx) => {
      // Accedi al body della richiesta
      const { amount = 1 } = ctx.request.body;

      // Never trust the body: this route is public and the counter ends up
      // unescaped in the `header` hook. Without this check a string would turn
      // the sum into a concatenation, injecting HTML into every page (XSS).
      if (!Number.isSafeInteger(amount)) {
        ctx.status = 400;
        ctx.body = {
          success: false,
          error: 'amount deve essere un numero intero'
        };
        ctx.type = 'json';
        return;
      }

      pluginData.counter += amount;

      ctx.body = {
        success: true,
        newValue: pluginData.counter
      };
      ctx.type = 'json';
    }
  });

  // -------------------------------------------------------------------------
  // POST con validazione
  // -------------------------------------------------------------------------
  routeArray.push({
    method: 'POST',
    path: '/create',
    access: { requiresAuth: false, allowedRoles: [] },
    handler: async (ctx) => {
      const { name, email } = ctx.request.body;

      // Validazione
      if (!name || !email) {
        ctx.status = 400;
        ctx.body = {
          success: false,
          error: 'Nome e email sono obbligatori'
        };
        ctx.type = 'json';
        return;
      }

      // Validazione email
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) {
        ctx.status = 400;
        ctx.body = {
          success: false,
          error: 'Email non valida'
        };
        ctx.type = 'json';
        return;
      }

      ctx.body = {
        success: true,
        message: `Creato: ${name} (${email})`
      };
      ctx.type = 'json';
    }
  });

  // -------------------------------------------------------------------------
  // Route protetta (richiede autenticazione)
  // -------------------------------------------------------------------------
  routeArray.push({
    method: 'GET',
    path: '/protected',
    access: { requiresAuth: true, allowedRoles: [] }, // any logged-in user
    handler: async (ctx) => {
      // No manual check here: the core already answered 401 to anonymous users
      ctx.body = {
        success: true,
        message: `Benvenuto ${sessionUser(ctx).username}!`,
        secretData: 'Questi sono dati riservati'
      };
      ctx.type = 'json';
    }
  });

  // -------------------------------------------------------------------------
  // Serve file statico
  // -------------------------------------------------------------------------
  routeArray.push({
    method: 'GET',
    path: '/style.css',
    access: { requiresAuth: false, allowedRoles: [] },
    handler: async (ctx) => {
      const cssPath = path.join(__dirname, 'webPages', 'style.css');
      ctx.body = fs.createReadStream(cssPath);
      ctx.type = 'css';
    }
  });

  return routeArray;
}

// ============================================================================
// PAGE HOOKS
// ============================================================================

/**
 * Definisce i contenuti da iniettare nelle pagine
 *
 * Sezioni disponibili: head, header, nav, body, main, aside, footer, script
 *
 * @returns {Map} Mappa sezione -> funzione
 */
function getHooksPage() {
  const hookMap = new Map();

  // -------------------------------------------------------------------------
  // HEAD - CSS e meta tag
  // -------------------------------------------------------------------------
  hookMap.set('head', (passData) => {
    return `
      <!-- Stili del plugin ${pluginName} -->
      <style>
        .example-plugin-box {
          padding: 10px;
          margin: 10px 0;
          border: 1px solid #ddd;
          border-radius: 5px;
          background: #f9f9f9;
        }
      </style>
    `;
  });

  // -------------------------------------------------------------------------
  // HEADER - Contenuto nell'header
  // -------------------------------------------------------------------------
  hookMap.set('header', (passData) => {
    // Esempio: mostra un banner se configurato
    if (pluginConfig.custom.showBanner) {
      return `
        <div class="example-plugin-box">
          <strong>Plugin Demo:</strong> Counter = ${pluginData.counter}
        </div>
      `;
    }
    return '';
  });

  // -------------------------------------------------------------------------
  // SCRIPT - JavaScript da caricare
  // -------------------------------------------------------------------------
  hookMap.set('script', (passData) => {
    return `
      <script>
        // JavaScript del plugin ${pluginName}
        console.log('Plugin ${pluginName} caricato');

        // Funzione di esempio
        window.examplePlugin = {
          increment: async function(amount) {
            const response = await fetch('/${passData.apiPrefix}/${pluginName}/increment', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ amount })
            });
            return response.json();
          }
        };
      </script>
    `;
  });

  return hookMap;
}

// ============================================================================
// MIDDLEWARE
// ============================================================================

/**
 * Definisce i middleware da aggiungere
 *
 * I middleware vengono eseguiti per ogni richiesta.
 *
 * @returns {Function[]} Array di funzioni middleware Koa: index.js le passa
 *   direttamente ad app.use(), quindi NON vanno avvolte in un oggetto { func }
 */
function getMiddlewareToAdd() {
  return [
    async (ctx, next) => {
      // Esempio: aggiungi un header personalizzato
      ctx.set('X-Plugin-Example', 'active');

      // Esempio: logga le richieste al plugin
      if (ctx.url.includes(`${ital8Conf.globalPrefix}/${ital8Conf.apiPrefix}/${pluginName}/`)) {
        console.log(`[${pluginName}] ${ctx.method} ${ctx.url}`);
      }

      await next();
    }
  ];
}

// ============================================================================
// OBJECT SHARING
// ============================================================================

/**
 * Fornisce oggetti da condividere con altri plugin
 *
 * @param {string} forPlugin - Nome del plugin richiedente
 * @param {object} pluginSys - Istanza del sistema plugin
 * @param {string} pathPluginFolder - Percorso del plugin
 * @returns {object} Oggetti da condividere
 */
function getObjectToShareToOthersPlugin(forPlugin, pluginSys, pathPluginFolder) {
  // Puoi personalizzare cosa condividere per ogni plugin
  if (forPlugin === 'admin') {
    // Condividi più funzionalità con il plugin admin
    return {
      getCounter: () => pluginData.counter,
      setCounter: (val) => { pluginData.counter = val; },
      getConfig: () => pluginConfig.custom
    };
  }

  // Per altri plugin, condividi solo funzioni di lettura
  return {
    getCounter: () => pluginData.counter,
    isInitialized: () => pluginData.initialized
  };
}

/**
 * Riceve oggetti condivisi da altri plugin
 *
 * @param {string} fromPlugin - Nome del plugin che condivide
 * @param {object} sharedObject - Oggetto condiviso
 */
function setSharedObject(fromPlugin, sharedObject) {
  sharedObjects[fromPlugin] = sharedObject;
  console.log(`[${pluginName}] Ricevuto oggetto da ${fromPlugin}`);

  // Esempio: usa dbApi.
  //
  // ⚠ `sharedObject.db` NON esiste più. Era l'API del SEGNAPOSTO — un handle
  // better-sqlite3 grezzo e sincrono — e la riscrittura (v3.68.0) l'ha sostituita
  // con `openPluginSpace()`, che restituisce una connessione asincrona già
  // posizionata nello spazio del plugin. Vedi plugins/dbApi/README.it.md.
  if (fromPlugin === 'dbApi' && typeof sharedObject.openPluginSpace === 'function') {
    console.log(`[${pluginName}] dbApi condiviso: spazio dati disponibile su richiesta`);
  }
}

/**
 * Oggetti da condividere con le pagine web (template EJS) - SINTASSI LOCALE
 *
 * Questi oggetti saranno disponibili in passData.plugin.{pluginName}
 *
 * Esempio nei template:
 * <%= passData.plugin.exampleComplete.counter %>
 * <%= passData.plugin.exampleComplete.helpers.formatDate(new Date()) %>
 *
 * @returns {object} Oggetti per le pagine (sempre disponibili)
 */
function getObjectToShareToWebPages() {
  return {
    counter: pluginData.counter,
    config: pluginConfig.custom,
    helpers: {
      formatDate: (date) => new Date(date).toLocaleDateString('it-IT')
    }
  };
}

/**
 * Funzioni candidate per uso globale nei template - SINTASSI GLOBALE
 *
 * NUOVO STANDARD (2026-01-04): Funzioni che possono essere registrate globalmente.
 *
 * IMPORTANTE:
 * - Solo funzioni destinate all'uso globale dovrebbero essere qui
 * - Richiedono autorizzazione in ital8Config.json5 (globalFunctionsWhitelist)
 * - Se non autorizzate, rimarranno disponibili solo localmente
 *
 * Esempio configurazione whitelist:
 * {
 *   "globalFunctionsWhitelist": {
 *     "formatDate": {
 *       "plugin": "exampleComplete",
 *       "description": "Format dates for display",
 *       "required": false
 *     }
 *   }
 * }
 *
 * Esempio uso nei template (se autorizzata):
 * <%= formatDate(new Date()) %>  // Sintassi globale
 *
 * @returns {object} Funzioni candidate per uso globale
 */
function getGlobalFunctionsForTemplates() {
  // Esempio: esporta solo formatDate come candidata globale
  // (in questo esempio non è effettivamente in whitelist, quindi rimarrà solo locale)
  return {
    formatDate: (date) => new Date(date).toLocaleDateString('it-IT')
  };
}

/**
 * getWritablePaths() - Dichiara le data dir che il plugin deve poter scrivere.
 *
 * Da implementare SOLO se il plugin scrive dati propri su disco a runtime (log
 * JSONL, file di stato, cache, store JSON per-plugin, ...). Un plugin solo-API o
 * middleware puro NON deve implementarla.
 *
 * COME VIENE USATA: al boot, pluginSys chiama questa funzione mentre carica il
 * plugin e sonda ogni path con una scrittura EFFETTIVA (crea la dir + scrive e
 * cancella un file temporaneo), pre-creando la dir. Se non è scrivibile (FS
 * read-only, sandbox systemd senza ReadWritePaths=, permessi/owner errati, disco
 * pieno) QUESTO plugin viene saltato in modo GRACEFUL (box [STORAGE], il boot
 * prosegue). Vedi core/storageWritabilityCheck.js.
 *
 * DUE REGOLE:
 *  1) Risolvi i path OFFLINE (resolveDataDir, qui sotto): la funzione gira PRIMA
 *     di loadPlugin() e il wizard introspeziona i plugin senza caricarli, quindi
 *     NON affidarti a stato impostato in loadPlugin().
 *  2) Le scritture a runtime devono essere FAIL-SOFT (scrittura atomica temp +
 *     rename, in try/catch che logga e salta — mai lanciare), così un guasto
 *     successivo degrada in silenzio invece di far crashare il server.
 *
 * @param {object} pluginSys        - Sistema plugin (non usato qui)
 * @param {string} pathPluginFolder - Cartella del plugin (per la risoluzione offline)
 * @returns {Array<{path: string, purpose: string}>}
 */
function getWritablePaths(pluginSys, pathPluginFolder) {
  try {
    return [{ path: resolveDataDir(pathPluginFolder || __dirname), purpose: 'exampleComplete data storage' }];
  } catch (_) {
    return [];
  }
}

/**
 * Where this plugin keeps its data: the folder the core assigns to it, or — until
 * the plugin has been moved there — `dataPath` inside its own folder.
 */
function resolveDataDir(pathPluginFolder) {
  const dataFolder = getPluginDataFolder(pathPluginFolder);
  if (dataFolder !== pathPluginFolder) return dataFolder;
  const custom = loadJson5(path.join(dataFolder, 'pluginConfig.json5')).custom || {};
  return path.resolve(pathPluginFolder, custom.dataPath || './data');
}

// ============================================================================
// EXPORT
// ============================================================================

module.exports = {
  // Ciclo di vita
  loadPlugin,
  installPlugin,
  uninstallPlugin,
  upgradePlugin,

  // Route e hooks
  getRouteArray,
  getHooksPage,
  getMiddlewareToAdd,

  // Object sharing
  getObjectToShareToOthersPlugin,
  setSharedObject,
  getObjectToShareToWebPages,
  getGlobalFunctionsForTemplates,  // NUOVO: funzioni candidate per uso globale

  // Data dir scrivibili (solo se il plugin scrive dati propri su disco)
  getWritablePaths,

  // Configurazione (opzionale)
  pluginConfig
};
