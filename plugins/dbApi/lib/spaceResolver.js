/**
 * spaceResolver — resolves a plugin's `dbPluginSpace` on each engine.
 *
 * PERCHÉ ESISTE (SPEC.it.md §4). Ogni plugin riceve uno spazio dati tutto suo, e
 * dentro quello spazio chiama le proprie tabelle come vuole: `righe`, non
 * `analytics_righe`. I tre motori sanno già fare questa cosa, ma la chiamano in
 * tre modi diversi:
 *
 *   SQLite      un FILE separato          /data/<plugin>/dbApi/<plugin>.db
 *               (`<SQLitePath>/<plugin>/` finché dbApi non è stato spostato)
 *   PostgreSQL  uno SCHEMA                CREATE SCHEMA <plugin>
 *   MariaDB     un DATABASE               CREATE DATABASE <prefisso>_<plugin>
 *               (in MySQL/MariaDB « schema » e « database » sono sinonimi)
 *
 * Questo modulo traduce « il plugin X » nel riferimento concreto per il motore
 * attivo. È la ragione per cui il SQL di un plugin resta identico sui tre motori:
 * l'appartenenza gliela dà la connessione, non un prefisso scritto nelle query.
 *
 * MODULO PURO: nessun I/O, nessuna connessione, nessuno stato. Gira anche
 * OFFLINE — il che è obbligatorio, perché `getWritablePaths()` del plugin deve
 * risolvere il path PRIMA che `loadPlugin()` sia girato (SPEC §4).
 *
 * ⚠ NON è una barriera di sicurezza: un plugin con `getNativeDriver()` può
 * leggere lo spazio degli altri. L'isolamento è ORGANIZZATIVO — evita le
 * collisioni di nome, rende granulari backup e rimozione (SPEC §4).
 */

'use strict';

const path = require('path');
const { dataFolderOf } = require('../../../core/pluginDataFolder');

/** Motori riconosciuti. Elenco CHIUSO: un valore fuori da qui è un errore. */
const ENGINES = Object.freeze(['sqlite', 'postgresql', 'mariadb']);

/**
 * Nome di plugin accettabile come identificatore.
 *
 * Il nome di un plugin finisce in DUE posti pericolosi: un segmento di percorso
 * (SQLite) e un identificatore SQL (PostgreSQL, MariaDB). I plugin del CMS si
 * chiamano come la loro cartella e sono camelCase, ma « viene da una cartella »
 * non è una garanzia: una cartella la crea chiunque sappia scompattare un
 * archivio, e l'installazione da repo Git prende il nome da una terza parte.
 *
 * Quindi: lettere, cifre, underscore; deve cominciare con una lettera. Niente
 * punti (`..`), niente separatori di percorso, niente virgolette, niente spazi.
 */
const SAFE_PLUGIN_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/**
 * Limite di lunghezza per un identificatore, per motore.
 * PostgreSQL: 63 byte. MariaDB/MySQL: 64 caratteri. SQLite: nessun limite utile
 * (è un nome di file), ma teniamo il più stretto per uniformità di diagnosi.
 *
 * SPEC §4 cita questi due numeri fra le ragioni per cui lo spazio nativo batte
 * il prefisso di tabella: con lo spazio il limite si applica al nome del PLUGIN,
 * non alla somma `plugin + tabella`.
 */
const IDENTIFIER_LIMIT = Object.freeze({ postgresql: 63, mariadb: 64, sqlite: 64 });

/**
 * Verifica che un nome di plugin sia utilizzabile come spazio sul motore dato.
 *
 * @param {string} pluginName
 * @param {string} engine - uno di ENGINES
 * @returns {{ok: true} | {ok: false, reason: string}} `reason` è un messaggio
 *   già leggibile: nomina il nome e il motivo, come richiesto dal principio 2 del
 *   Metodo dei presidi.
 */
function validatePluginName(pluginName, engine) {
  if (typeof pluginName !== 'string' || pluginName.length === 0) {
    return { ok: false, reason: 'il nome del plugin è vuoto o non è una stringa' };
  }
  if (!SAFE_PLUGIN_NAME.test(pluginName)) {
    return {
      ok: false,
      reason: `il nome "${pluginName}" non è utilizzabile come spazio dati: `
        + 'sono ammessi lettere, cifre e underscore, e deve cominciare con una lettera',
    };
  }
  const limit = IDENTIFIER_LIMIT[engine];
  if (limit && pluginName.length > limit) {
    return {
      ok: false,
      reason: `il nome "${pluginName}" è lungo ${pluginName.length} caratteri, `
        + `oltre il limite di ${limit} di ${engine}`,
    };
  }
  return { ok: true };
}

/**
 * Risolve il riferimento allo spazio di un plugin.
 *
 * @param {object} params
 * @param {string} params.pluginName  - nome del plugin proprietario
 * @param {string} params.engine      - uno di ENGINES
 * @param {string} [params.projectRoot] - radice del progetto (per SQLite)
 * @param {object} [params.engineConfig] - blocco di config del motore attivo
 * @returns {{kind: 'file', file: string, dir: string}
 *          |{kind: 'schema', schema: string}
 *          |{kind: 'database', database: string}}
 * @throws {Error} se il motore è sconosciuto o il nome non è utilizzabile —
 *   con un messaggio che nomina la causa, mai un fallimento muto.
 */
function resolveSpace({ pluginName, engine, projectRoot, engineConfig }) {
  if (!ENGINES.includes(engine)) {
    throw new Error(
      `spaceResolver: motore sconosciuto "${engine}" `
      + `(attesi: ${ENGINES.join(', ')})`
    );
  }

  const check = validatePluginName(pluginName, engine);
  if (!check.ok) throw new Error(`spaceResolver: ${check.reason}`);

  if (engine === 'sqlite') {
    const dir = resolveSqliteSpaceDir({ pluginName, projectRoot, engineConfig });
    return { kind: 'file', dir, file: path.join(dir, `${pluginName}.db`) };
  }

  if (engine === 'postgresql') {
    // Lo schema prende il nome del plugin, senza decorazioni: il database è già
    // dedicato a questa installazione, quindi non c'è nulla da cui distinguersi.
    return { kind: 'schema', schema: pluginName };
  }

  // MariaDB: lo spazio è un DATABASE, e i database sono globali al server — non
  // c'è un contenitore che li separi, come invece fa il database per gli schemi
  // di PostgreSQL. Un prefisso è quindi NECESSARIO, non ornamentale: senza, due
  // installazioni di ital8cms sullo stesso server si contenderebbero il nome
  // `analytics`. Il prefisso è configurabile perché è l'utente a sapere quante
  // installazioni ha su quel server.
  const prefix = (engineConfig && engineConfig.databasePrefix) || 'ital8';
  const database = `${prefix}_${pluginName}`;
  if (database.length > IDENTIFIER_LIMIT.mariadb) {
    throw new Error(
      `spaceResolver: il nome di database "${database}" è lungo ${database.length} `
      + `caratteri, oltre il limite di ${IDENTIFIER_LIMIT.mariadb} di mariadb — `
      + 'accorcia databasePrefix nella configurazione del motore'
    );
  }
  return { kind: 'database', database };
}

/**
 * Cartella che ospita il file SQLite di un plugin.
 *
 * Lo spazio sta nella cartella dati del plugin CONSUMATORE, in una sottocartella
 * col nome di chi la scrive: `/data/<plugin>/dbApi/`. I dati sono del plugin, e
 * rimuovere dbApi non li cancella (docs/decisions/plugin-data-folder.it.md, regola
 * 6). Vale anche per un consumatore che non dichiara `usesDataFolder`: l'alternativa
 * sarebbe un database nella cartella del suo codice.
 *
 * `insidePluginFolder` è falso solo finché dbApi stesso non è stato spostato: fino
 * ad allora vale il posto di prima, `<SQLitePath>/<plugin>/`.
 *
 * @param {object} params
 * @param {string} params.pluginName
 * @param {string} [params.projectRoot]
 * @param {object} [params.engineConfig]
 * @returns {string} path ASSOLUTO
 */
function resolveSqliteSpaceDir({ pluginName, projectRoot, engineConfig }) {
  const root = projectRoot || process.cwd();
  if (engineConfig && engineConfig.insidePluginFolder) return path.join(dataFolderOf(path.join(root, 'plugins', pluginName)), 'dbApi');
  const configured = (engineConfig && engineConfig.SQLitePath) || './data/dbApi';
  const base = path.resolve(root, configured);
  return path.join(base, pluginName);
}

/**
 * La cartella RADICE degli spazi SQLite — quella che il gate di scrivibilità
 * sonda UNA volta sola (SPEC §4: « il gate di scrivibilità si sonda UNA volta
 * sola », non una per plugin consumatore).
 *
 * @param {object} params
 * @param {string} [params.projectRoot]
 * @param {object} [params.engineConfig]
 * @returns {string} path ASSOLUTO
 */
function resolveSqliteRoot({ projectRoot, engineConfig } = {}) {
  const root = projectRoot || process.cwd();
  if (engineConfig && engineConfig.insidePluginFolder) return path.dirname(dataFolderOf(path.join(root, 'plugins', 'dbApi')));
  const configured = (engineConfig && engineConfig.SQLitePath) || './data/dbApi';
  return path.resolve(root, configured);
}

module.exports = {
  ENGINES,
  IDENTIFIER_LIMIT,
  validatePluginName,
  resolveSpace,
  resolveSqliteRoot,
  _internals: { SAFE_PLUGIN_NAME, resolveSqliteSpaceDir },
};
