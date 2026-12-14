/**
 * dbApi — database access for ital8cms.
 *
 * « Dimmi quale database usi. Io te lo collego, già posizionato nel tuo spazio,
 *   e tu ci parli nella sua lingua. »
 *
 * Tre motori: SQLite (predefinito), PostgreSQL, MariaDB. Specifica completa in
 * SPEC.it.md; uso in README.it.md. Questo file è il cablaggio: la logica vive
 * nei moduli di `lib/`.
 *
 * COSA NON FA, e sono scelte (SPEC §1): non è un ORM, non traduce SQL fra
 * dialetti, non è un query builder, non è obbligatorio, non si usa dentro i
 * `.ejs`, non cambia database una volta scelto, e non controlla lo schema
 * all'avvio.
 *
 * API CONDIVISA (SPEC §5) — `pluginSys.getSharedObject('dbApi')`:
 *   openPluginSpace()        la connessione già posizionata nel proprio spazio
 *   getNativeDriver()        l'handle nativo, per chi vuole scendere al metallo
 *   getConnectableEngines()  i motori a cui ci si può DAVVERO connettere
 *   tableName(nome)          il nome di tabella da usare nel SQL
 *
 * ⚠ `better-sqlite3` NON è in `nodeModuleDependency`, ed è deliberato. Un modulo
 * dichiarato lì rende il plugin `incomplete` quando manca
 * (core/pluginStateResolver.js), e il plugin si fermerebbe proprio nel caso in cui
 * il RIPIEGO su `node:sqlite` deve entrare in azione: il ripiego sarebbe codice
 * morto. La sua assenza è gestita qui, in `engineRegistry`.
 */

'use strict';

const path = require('path');
const loadJson5 = require('../../core/loadJson5');
const logger = require('../../core/logger');

const spaceResolver = require('./lib/spaceResolver');
const engineRegistry = require('./lib/engineRegistry');
const engineGate = require('./lib/engineGate');
const writeTracker = require('./lib/writeTracker');
const schemaMigrations = require('./lib/schemaMigrations');

const LOG_PREFIX = 'dbApi';

/** @type {object|null} Blocco `custom` del pluginConfig vivo. */
let customConfig = null;

/** @type {string|null} Il motore scelto, o null se nessuno è utilizzabile. */
let selectedEngine = null;

/** @type {object|null} Il driver in uso per quel motore. */
let activeDriver = null;

/** @type {string|null} Radice del progetto, per risolvere i path SQLite. */
let projectRoot = null;

/** Connessioni aperte, una per plugin consumatore: `pluginName → connection`. */
const openSpaces = new Map();

/** Se gli handler di chiusura sono già stati montati (non vanno duplicati). */
let shutdownWired = false;

/**
 * Legge il config vivo del plugin.
 * @param {string} folder
 * @returns {object}
 */
function readCustom(folder) {
  try {
    const config = loadJson5(path.join(folder, 'pluginConfig.json5'));
    return (config && config.custom) || {};
  } catch (err) {
    logger.warn(LOG_PREFIX, `pluginConfig.json5 non leggibile: ${err.message}`);
    return {};
  }
}

/**
 * I blocchi di configurazione per-motore, nella forma che `engineRegistry` vuole.
 *
 * Un blocco per motore (decisione del maintainer): più verboso di un `connection`
 * unico, ma rende impossibile confondere le credenziali di due server.
 *
 * @param {object} custom
 * @returns {object}
 */
function engineConfigsFrom(custom) {
  const configs = { sqlite: { SQLitePath: custom.SQLitePath, journalMode: custom.journalMode } };
  if (custom.postgresql) configs.postgresql = custom.postgresql;
  if (custom.mariadb) configs.mariadb = custom.mariadb;
  return configs;
}

/**
 * Monta gli handler di chiusura: le scritture hanno la precedenza (SPEC §7).
 *
 * Se una richiesta di chiusura arriva MENTRE una scrittura è in corso, emette un
 * warning — una volta sola, non a ogni segnale ripetuto — così chi legge i log
 * può collegare un riavvio lento alla sua causa.
 */
function wireShutdown() {
  if (shutdownWired) return;
  shutdownWired = true;

  const handler = async (signal) => {
    const { first, inFlight } = writeTracker.requestShutdown();
    if (first && inFlight > 0) {
      logger.warn(
        LOG_PREFIX,
        `${signal}: attendo ${inFlight} scrittur${inFlight === 1 ? 'a' : 'e'} in corso `
        + 'prima di chiudere — le scritture hanno la precedenza (SPEC.it.md §7)'
      );
    }
    const drained = await writeTracker.drain();
    if (!drained.drained) {
      logger.warn(
        LOG_PREFIX,
        `${signal}: ${drained.remaining} scrittur${drained.remaining === 1 ? 'a' : 'e'} `
        + 'ancora in corso allo scadere dell\'attesa: chiudo comunque'
      );
    }
    await closeAllSpaces();
  };

  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => { handler(signal).catch(() => { /* in chiusura */ }); });
  }
}

/** Chiude tutte le connessioni aperte. Fail-soft: un errore non blocca le altre. */
async function closeAllSpaces() {
  for (const [name, connection] of openSpaces.entries()) {
    try {
      await connection.close();
    } catch (err) {
      logger.warn(LOG_PREFIX, `chiusura dello spazio di "${name}" fallita: ${err.message}`);
    }
  }
  openSpaces.clear();
}

/**
 * Sceglie il motore e verifica che risponda.
 * @param {object} custom
 * @returns {Promise<void>}
 */
async function selectEngine(custom) {
  const requested = custom.selectedEngine || 'sqlite';

  if (!spaceResolver.ENGINES.includes(requested)) {
    logger.warn(
      LOG_PREFIX,
      `custom.selectedEngine vale "${requested}", che non è un motore noto `
      + `(attesi: ${spaceResolver.ENGINES.join(', ')}). Nessun motore attivo.`
    );
    selectedEngine = null;
    return;
  }

  const resolved = engineRegistry.getDriver(requested);
  if (!resolved.ok) {
    // Nessun motore utilizzabile è uno stato LECITO (SPEC §6): il sito funziona,
    // i plugin che hanno bisogno del database restano fermi. Il messaggio deve
    // dire entrambe le cose, altrimenti chi legge pensa a un guasto.
    logger.warn(
      LOG_PREFIX,
      `il motore "${requested}" non è utilizzabile: ${resolved.reason}. `
      + 'Il CMS non richiede alcun database: il sito funziona, e i plugin che ne '
      + 'hanno bisogno resteranno fermi con il loro avviso.'
    );
    selectedEngine = null;
    return;
  }

  const probed = await resolved.driver.probe(engineConfigsFrom(custom)[requested] || {});
  if (!probed.ok) {
    logger.warn(
      LOG_PREFIX,
      `il motore "${requested}" (${resolved.driver.DRIVER_NAME}) non risponde: ${probed.reason}`
    );
    selectedEngine = null;
    return;
  }

  selectedEngine = requested;
  activeDriver = resolved.driver;

  // Il ripiego è silenzioso verso il PLUGIN, visibile a chi AMMINISTRA (SPEC §3).
  if (resolved.fellBack) {
    const rejected = (resolved.rejected || []).map((r) => `${r.driverName}: ${r.reason}`).join(' · ');
    logger.warn(
      LOG_PREFIX,
      `SQLite funziona con il driver di RIPIEGO "${resolved.driver.DRIVER_NAME}". `
      + `Il predefinito non è utilizzabile → ${rejected}`
    );
  } else {
    logger.info(LOG_PREFIX, `motore "${selectedEngine}" attivo con il driver "${resolved.driver.DRIVER_NAME}"`);
  }
}

/**
 * Apre (o riusa) lo spazio dati di un plugin.
 *
 * ⚠ COME UN PLUGIN NON SUPPORTATO DIVENTA `incomplete`. `dbApi` non può marcare
 * un altro plugin: lo stato lo calcola `pluginSys`, che non conosce `dbEngines`
 * (è una chiave `custom`). Il meccanismo che funziona con gli strumenti esistenti
 * è questo: il plugin consumatore chiama `openPluginSpace()` dentro il proprio
 * `loadPlugin()`, e qui si LANCIA con un messaggio che nomina la causa. Un throw
 * in `loadPlugin()` è già, per il boot graceful, « plugin incomplete + box
 * [PLUGINS] + il boot prosegue » — esattamente l'esito che SPEC §6 prescrive,
 * senza aggiungere un gancio nuovo al core.
 *
 * @param {string} consumerName
 * @param {string} consumerFolder
 * @returns {Promise<object>}
 */
async function openSpaceFor(consumerName, consumerFolder) {
  if (openSpaces.has(consumerName)) return openSpaces.get(consumerName);

  const declared = readDeclaredEngines(consumerFolder);
  const verdict = engineGate.checkPlugin({ pluginName: consumerName, declared, selectedEngine });
  if (!verdict.ok) throw new Error(verdict.message);

  if (!selectedEngine) {
    throw new Error(
      `[dbApi] "${consumerName}" ha chiesto uno spazio dati, ma nessun motore è `
      + 'utilizzabile in questa installazione'
    );
  }

  const space = spaceResolver.resolveSpace({
    pluginName: consumerName,
    engine: selectedEngine,
    projectRoot,
    engineConfig: engineConfigsFrom(customConfig || {})[selectedEngine] || {},
  });

  const connection = await activeDriver.openSpace(
    space,
    engineConfigsFrom(customConfig || {})[selectedEngine] || {}
  );
  openSpaces.set(consumerName, connection);
  logger.debug(LOG_PREFIX, `spazio aperto per "${consumerName}"`, { engine: selectedEngine, kind: space.kind });
  return connection;
}

/**
 * Legge la dichiarazione `dbEngines` di un plugin dal suo config vivo.
 * @param {string} folder
 * @returns {*} il valore grezzo: la validazione è di `engineGate`
 */
function readDeclaredEngines(folder) {
  if (!folder) return undefined;
  try {
    const config = loadJson5(path.join(folder, 'pluginConfig.json5'));
    return config ? config.dbEngines : undefined;
  } catch (_) {
    return undefined;
  }
}

module.exports = {
  /**
   * @param {object} pluginSys
   * @param {string} pathPluginFolder
   */
  async loadPlugin(pluginSys, pathPluginFolder) {
    projectRoot = path.resolve(pathPluginFolder, '..', '..');
    customConfig = readCustom(pathPluginFolder);
    await selectEngine(customConfig);
    wireShutdown();
  },

  async installPlugin() { /* niente da fare: gli spazi nascono pigramente */ },

  async uninstallPlugin() { await closeAllSpaces(); },

  async upgradePlugin() { /* lo schema di dbApi non ha tabelle proprie */ },

  /**
   * La data dir, sondata UNA volta sola (SPEC §4: non una per plugin consumatore).
   *
   * Risolta OFFLINE dal config, perché il gate gira PRIMA di `loadPlugin()` e il
   * wizard introspeziona i plugin senza caricarli.
   *
   * ⚠ Dichiarata solo quando il motore scelto è SQLite: su PostgreSQL e MariaDB i
   * dati stanno sul server, e pretendere una cartella scrivibile che nessuno usa
   * fermerebbe il plugin per un motivo inventato.
   *
   * @param {object} [pluginSys]
   * @param {string} [pathPluginFolder]
   * @returns {Array<{path: string, purpose: string}>}
   */
  getWritablePaths(pluginSys, pathPluginFolder) {
    const folder = pathPluginFolder || __dirname;
    const custom = customConfig || readCustom(folder);
    const engine = custom.selectedEngine || 'sqlite';
    if (engine !== 'sqlite') return [];
    const root = projectRoot || path.resolve(folder, '..', '..');
    return [{
      path: spaceResolver.resolveSqliteRoot({
        projectRoot: root,
        engineConfig: { SQLitePath: custom.SQLitePath },
      }),
      purpose: 'dbApi: spazi dati SQLite dei plugin (un file per plugin)',
    }];
  },

  /**
   * L'API condivisa (SPEC §5). Chiusa sul nome del plugin che la riceve: è per
   * questo che `openPluginSpace()` non prende argomenti — lo spazio è « il tuo ».
   *
   * @param {string} forPlugin
   * @param {object} pluginSys
   * @returns {object}
   */
  getObjectToShareToOthersPlugin(forPlugin, pluginSys) {
    const consumerFolder = resolveConsumerFolder(forPlugin, pluginSys);

    return {
      /** @returns {Promise<object>} la connessione posizionata nel proprio spazio */
      openPluginSpace: () => openSpaceFor(forPlugin, consumerFolder),

      /** @returns {Promise<object>} l'handle nativo del driver in uso */
      getNativeDriver: async () => (await openSpaceFor(forPlugin, consumerFolder)).native,

      /** @returns {Promise<string[]>} i motori a cui ci si può davvero connettere */
      getConnectableEngines: () => engineRegistry.listConnectableEngines(engineConfigsFrom(customConfig || {})),

      /**
       * Il nome di tabella da usare nel SQL.
       *
       * ⚠ OGGI È UN'IDENTITÀ, e va usata lo stesso. Con lo spazio nativo il nome
       * non cambia; ma se un domani arriverà il ripiego a prefisso (SPEC §4),
       * questa funzione restituirà `analytics_righe` e i plugin che la usano non
       * cambieranno una riga. Chi scrive i nomi a mano andrà riscritto.
       *
       * @param {string} name
       * @returns {string}
       */
      tableName: (name) => {
        if (typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) {
          throw new Error(
            `[dbApi] tableName("${name}"): un nome di tabella deve cominciare con una `
            + 'lettera e contenere solo lettere, cifre e underscore'
          );
        }
        return name;
      },

      /** Il motore attivo, per chi dichiara più motori e deve scegliere la query. */
      getSelectedEngine: () => selectedEngine,

      /**
       * Applica le migrazioni di schema pendenti del plugin chiamante.
       * Da invocare in `upgradePlugin()` (SPEC §11): il plugin è responsabile del
       * proprio schema, e l'avvio non controlla nulla.
       *
       * @param {object} [options]
       * @returns {Promise<object>}
       */
      applySchemaMigrations: async ({ dryRun = false } = {}) => {
        const connection = await openSpaceFor(forPlugin, consumerFolder);
        return schemaMigrations.applyPending({
          pluginName: forPlugin,
          pluginFolder: consumerFolder,
          connection,
          logger,
          dryRun,
        });
      },

      /** A che versione è lo schema di questo spazio. */
      getSchemaVersion: async () => schemaMigrations.getCurrentVersion(
        await openSpaceFor(forPlugin, consumerFolder)
      ),
    };
  },

  /** Nessuna rotta: `dbApi` è un servizio, non una superficie HTTP. */
  getRouteArray() { return []; },

  /** Nessun hook di pagina: deve restituire una Map, non altro. */
  getHooksPage() { return new Map(); },

  /**
   * ⚠ NON si usa dentro i `.ejs` (SPEC §8): i plugin lo usano, i template al più
   * chiamano funzioni che i plugin espongono. Non è una dimenticanza — misurato,
   * attivare `async: true` su EJS farebbe stampare `[object Promise]` al posto di
   * ogni partial incluso, su 257 chiamate in 85 file (TODO.md §8).
   */
  getObjectToShareToWebPages() { return {}; },

  pluginName: path.basename(__dirname),
};

/**
 * Dove sta la cartella del plugin che chiede lo spazio.
 * @param {string} forPlugin
 * @param {object} [pluginSys]
 * @returns {string}
 */
function resolveConsumerFolder(forPlugin, pluginSys) {
  if (pluginSys && typeof pluginSys.getPlugin === 'function') {
    const plugin = pluginSys.getPlugin(forPlugin);
    if (plugin && plugin.pathPluginFolder) return plugin.pathPluginFolder;
  }
  // Ripiego sulla convenzione: i plugin stanno in `plugins/<nome>/`.
  return path.resolve(__dirname, '..', forPlugin);
}
