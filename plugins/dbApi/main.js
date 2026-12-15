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
 * API CONDIVISA (SPEC §5) — `pluginSys.getSharedObject('dbApi', 'ilTuoNome')`:
 *   ⚠ il secondo argomento è OPZIONALE per il CMS, OBBLIGATORIO qui (vedi
 *     requireConsumerName in fondo al file)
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
 *
 * ⚠ LIMITE DICHIARATO, trovato in revisione (15/12/2026): QUESTA ATTESA NON
 * TRATTIENE IL PROCESSO. `gracefulShutdown()` di `index.js` chiama
 * `process.exit()` non appena i server HTTP si sono chiusi, e non attende nessun
 * plugin: il nostro handler gira in parallelo e viene troncato. Il gancio che
 * servirebbe — uno shutdown dei plugin coordinato da `pluginSys` — **non esiste
 * nel core**, ed è già un lavoro aperto (`TODO.md` §8, « Cleanup dei plugin allo
 * shutdown »).
 *
 * Il messaggio dice quindi ciò che è vero e non ciò che vorremmo: la prima
 * stesura prometteva un'attesa che il processo non fa, ed era la stessa forma di
 * difetto — una promessa scritta che il codice non mantiene — che questo progetto
 * si porta dietro in più punti.
 *
 * QUANTO GRANDE SIA IL RISCHIO, misurato: su SQLite nessuno. Tutte le operazioni
 * passano dalla coda (`transactionQueue`) e il motore è **sincrono**: una
 * scrittura non cede il controllo, quindi `process.exit()` non può tagliarla a
 * metà. Il rischio è reale solo su PostgreSQL e MariaDB, dove una query è
 * davvero asincrona — e lì il motore ha comunque le proprie transazioni: una
 * scrittura troncata viene disfatta dal server, non lasciata a metà.
 */
function wireShutdown() {
  if (shutdownWired) return;
  shutdownWired = true;

  const handler = async (signal) => {
    const { first, inFlight } = writeTracker.requestShutdown();
    if (first && inFlight > 0) {
      logger.warn(
        LOG_PREFIX,
        `${signal}: ${inFlight} scrittur${inFlight === 1 ? 'a' : 'e'} in corso. `
        + 'Attendo, ma il core può uscire prima: gracefulShutdown() di index.js non '
        + 'attende i plugin (TODO.md §8). Su SQLite non è un rischio — le scritture '
        + 'sono sincrone e non si interrompono a metà.'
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
  // ⚠ La Map contiene PROMESSE di connessione (vedi openSpaceFor), non
  // connessioni: vanno attese prima di chiuderle. Chiudere senza attendere
  // lascerebbe aperta proprio la connessione che si sta aprendo in quel momento.
  for (const [name, apertura] of openSpaces.entries()) {
    try {
      const connection = await apertura;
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
  // ⚠ SI MEMOIZZA LA PROMESSA, NON IL VALORE. Scrivere nella Map dopo l'`await`
  // lasciava una finestra fra il controllo e la scrittura: due aperture
  // concorrenti dello stesso spazio — due middleware, due richieste al boot —
  // superavano entrambe il controllo, aprivano DUE connessioni, e la Map ne
  // conservava una sola. L'altra restava aperta e irraggiungibile: su SQLite un
  // descrittore di file in più, su PostgreSQL e MariaDB un intero Pool che nessuno
  // chiuderà mai.
  const esistente = openSpaces.get(consumerName);
  if (esistente) return esistente;

  const apertura = openSpaceUncached(consumerName, consumerFolder);
  openSpaces.set(consumerName, apertura);

  try {
    return await apertura;
  } catch (err) {
    // Un'apertura fallita NON va memoizzata: resterebbe a rifiutare per sempre
    // anche dopo che la causa è stata rimossa (il driver installato, il server
    // riavviato, il privilegio concesso).
    if (openSpaces.get(consumerName) === apertura) openSpaces.delete(consumerName);
    throw err;
  }
}

/**
 * L'apertura vera e propria, senza memoizzazione.
 *
 * @param {string} consumerName
 * @param {string} consumerFolder
 * @returns {Promise<object>}
 */
async function openSpaceUncached(consumerName, consumerFolder) {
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
    // ⚠ La cartella si risolve PIGRAMENTE, non qui: `forPlugin` può essere
    // indefinito (vedi requireConsumerName), e risolverlo subito farebbe lanciare
    // la creazione stessa dell'oggetto condiviso — cioè al boot, dentro il push
    // automatico, invece che al primo uso che ha davvero bisogno dell'identità.
    const consumer = () => {
      const nome = requireConsumerName(forPlugin);
      return { nome, cartella: resolveConsumerFolder(nome, pluginSys) };
    };

    return {
      /** @returns {Promise<object>} la connessione posizionata nel proprio spazio */
      // `async` anche dove il corpo è breve: il contratto promette una Promise, e
      // un `throw` sincrono da qui sfuggirebbe a `openPluginSpace().catch(...)`.
      openPluginSpace: async () => {
        const { nome, cartella } = consumer();
        return openSpaceFor(nome, cartella);
      },

      /** @returns {Promise<object>} l'handle nativo del driver in uso */
      getNativeDriver: async () => {
        const { nome, cartella } = consumer();
        return (await openSpaceFor(nome, cartella)).native;
      },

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
        const { nome, cartella } = consumer();
        const connection = await openSpaceFor(nome, cartella);
        return schemaMigrations.applyPending({
          pluginName: nome,
          pluginFolder: cartella,
          connection,
          logger,
          dryRun,
        });
      },

      /** A che versione è lo schema di questo spazio. */
      getSchemaVersion: async () => {
        const { nome, cartella } = consumer();
        return schemaMigrations.getCurrentVersion(await openSpaceFor(nome, cartella));
      },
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
 *
 * ⚠ Chiamata SOLO dopo `requireConsumerName()`: senza quella guardia un
 * `forPlugin` indefinito arrivava a `path.resolve(__dirname, '..', undefined)`,
 * che lancia `TypeError: paths[2] must be of type string` — un errore che non
 * nomina nemmeno dbApi, su un consumatore che muore dentro `loadPlugin()`.
 *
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

/**
 * Pretende il nome del plugin chiamante, e se manca lo DICE.
 *
 * ⚠ IL CASO CHE QUESTA FUNZIONE COPRE, e che era il difetto peggiore della prima
 * stesura. `pluginSys.getSharedObject(provider, callerName)` ha il secondo
 * argomento **opzionale** (`core/pluginSys.js:1195`): chi scrive
 * `getSharedObject('dbApi')` — la forma più naturale, e quella che la
 * documentazione di dbApi mostrava — fa arrivare qui `forPlugin: undefined`.
 *
 * `dbApi` però non può servire uno spazio dati senza sapere **di chi è**: lo
 * spazio È l'identità del chiamante. Quindi l'argomento non è opzionale per noi,
 * e l'unica cosa onesta è pretenderlo con un messaggio che dica la forma giusta.
 *
 * NON si lancia alla creazione dell'oggetto condiviso, ma al primo uso che ha
 * bisogno dell'identità: così `getConnectableEngines()` e `tableName()` — che
 * non ne hanno bisogno — restano utilizzabili anche senza nome.
 *
 * @param {*} forPlugin
 * @returns {string}
 * @throws {Error} con la forma corretta da usare
 */
function requireConsumerName(forPlugin) {
  if (typeof forPlugin === 'string' && forPlugin.length > 0) return forPlugin;
  throw new Error(
    '[dbApi] manca il nome del plugin chiamante: dbApi non può servire uno spazio '
    + 'dati senza sapere di chi è.\n'
    + "  usa:   pluginSys.getSharedObject('dbApi', 'ilTuoNomePlugin')\n"
    + "  non:   pluginSys.getSharedObject('dbApi')\n"
    + 'Il secondo argomento è opzionale per il CMS, obbligatorio per dbApi. '
    + 'Vedi README.it.md → « Usarlo da un plugin ».'
  );
}
