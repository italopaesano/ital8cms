/**
 * drivers/mariadb — MariaDB (and MySQL) through the `mysql2` npm package.
 *
 * LO SPAZIO È UN DATABASE (SPEC.it.md §4). In MySQL/MariaDB « schema » e
 * « database » sono sinonimi: `CREATE SCHEMA` *è* `CREATE DATABASE`. Quindi
 * l'equivalente dello schema di PostgreSQL non è una tabella prefissata, è un
 * database — non è un ripiego, è la stessa cosa con un altro nome.
 *
 * PERCHÉ IL NOME PORTA UN PREFISSO. I database sono globali al server: non c'è un
 * contenitore che li separi, come invece il database fa per gli schemi di
 * PostgreSQL. Senza prefisso, due installazioni di ital8cms sullo stesso server si
 * contenderebbero il nome `analytics`. Il prefisso lo costruisce
 * `spaceResolver`, che conosce anche il limite di 64 caratteri.
 *
 * I SEGNAPOSTO NON VENGONO TOCCATI: MariaDB usa `?`, come SQLite.
 *
 * `mysql2` è puro JavaScript: nessuna build nativa, 11 pacchetti. Serve sia
 * MariaDB sia MySQL — ed è il motivo per cui il nome del motore nel config
 * (`mariadb`) nomina il più probabile dei due, non il driver.
 */

'use strict';

const writeTracker = require('../writeTracker');

const ENGINE = 'mariadb';
const DRIVER_NAME = 'mysql2';

/**
 * @returns {{ok: true, module: object} | {ok: false, reason: string}}
 */
function isAvailable() {
  try {
    // eslint-disable-next-line global-require
    return { ok: true, module: require('mysql2/promise') };
  } catch (err) {
    return {
      ok: false,
      reason: 'il pacchetto "mysql2" non è installato. Per usare MariaDB o MySQL: '
        + '`npm install mysql2` (puro JavaScript, nessuna compilazione).',
    };
  }
}

/**
 * @param {object} connectionConfig
 * @returns {Promise<{ok: true} | {ok: false, reason: string}>}
 */
async function probe(connectionConfig = {}) {
  const available = isAvailable();
  if (!available.ok) return { ok: false, reason: available.reason };

  let conn;
  try {
    conn = await available.module.createConnection(toConnectionConfig(connectionConfig, { withDatabase: false }));
    await conn.query('select 1');
    return { ok: true };
  } catch (err) {
    // ⚠ MAI le credenziali nel messaggio (SPEC §6).
    return {
      ok: false,
      reason: `connessione a ${describeTarget(connectionConfig)} fallita: `
        + `${err.message.split('\n')[0]}`,
    };
  } finally {
    if (conn) { try { await conn.end(); } catch (_) { /* già chiusa */ } }
  }
}

/**
 * Apre lo spazio di un plugin: crea il database se manca e vi si posiziona.
 *
 * @param {{kind: 'database', database: string}} space
 * @param {object} engineConfig - il blocco `mariadb` del config
 * @returns {Promise<object>}
 */
async function openSpace(space, engineConfig = {}) {
  if (!space || space.kind !== 'database') {
    throw new Error(`drivers/mariadb: atteso uno spazio di tipo "database", ricevuto "${space && space.kind}"`);
  }
  const available = isAvailable();
  if (!available.ok) throw new Error(`drivers/mariadb: ${available.reason}`);

  // La creazione del database va fatta su una connessione SENZA database
  // selezionato: non si può entrare in una stanza per costruirla.
  const quoted = quoteIdentifier(space.database);
  let bootstrap;
  try {
    bootstrap = await available.module.createConnection(
      toConnectionConfig(engineConfig, { withDatabase: false })
    );
    await bootstrap.query(`CREATE DATABASE IF NOT EXISTS ${quoted}`);
  } catch (err) {
    // Privilegio mancante: caso DICHIARATO (SPEC §4). Il messaggio nomina il
    // privilegio e l'oggetto, non si ferma a « errore di connessione ».
    const denied = err && (err.code === 'ER_DBACCESS_DENIED_ERROR'
      || err.code === 'ER_ACCESS_DENIED_ERROR'
      || /access denied/i.test(err.message || ''));
    if (denied) {
      throw new Error(
        `drivers/mariadb: manca il privilegio CREATE per creare il database `
        + `"${space.database}" su ${describeTarget(engineConfig)}. `
        + `Chiedi all'amministratore: GRANT ALL PRIVILEGES ON \`${space.database}\`.* `
        + `TO '${engineConfig.user}'@'%'; oppure crea il database a mano. `
        + 'Su hosting condiviso il privilegio è quasi sempre negato: vedi '
        + 'SPEC.it.md §4 → « Il ripiego a prefisso » (previsto, non ancora implementato).'
      );
    }
    throw err;
  } finally {
    if (bootstrap) { try { await bootstrap.end(); } catch (_) { /* già chiusa */ } }
  }

  const pool = available.module.createPool(
    toConnectionConfig({ ...engineConfig, database: space.database }, { withDatabase: true })
  );

  return buildConnection(pool, space);
}

/**
 * Deletes the database of a plugin and everything in it.
 *
 * @param {{kind: 'database', database: string}} space
 * @param {object} engineConfig
 * @param {{dryRun?: boolean}} [options]
 * @returns {Promise<{name: string, tables: number}|null>} `null` if there is no such database
 */
async function dropSpace(space, engineConfig = {}, { dryRun = false } = {}) {
  const available = isAvailable();
  if (!available.ok) throw new Error(available.reason);
  let conn;
  try {
    conn = await available.module.createConnection(toConnectionConfig(engineConfig, { withDatabase: false }));
    const [rows] = await conn.query(
      'SELECT (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = schema_name) AS tables '
      + 'FROM information_schema.schemata WHERE schema_name = ?', [space.database]
    );
    if (rows.length === 0) return null;
    if (!dryRun) await conn.query(`DROP DATABASE ${quoteIdentifier(space.database)}`);
    return { name: space.database, tables: Number(rows[0].tables) };
  } catch (err) {
    throw new Error(`database "${space.database}" su ${describeTarget(engineConfig)}: ${err.message.split('\n')[0]}`);
  } finally {
    if (conn) { try { await conn.end(); } catch (_) { /* already closed */ } }
  }
}

/**
 * @param {object} pool
 * @param {object} space
 * @returns {object}
 */
function buildConnection(pool, space) {
  const make = (executor, isPool) => ({
    engine: ENGINE,
    driverName: DRIVER_NAME,
    space,

    async all(sql, params = []) {
      const [rows] = await executor.query(sql, params);
      return Array.isArray(rows) ? rows : [];
    },

    async get(sql, params = []) {
      const [rows] = await executor.query(sql, params);
      return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
    },

    async run(sql, params = []) {
      return writeTracker.track(async () => {
        const [info] = await executor.query(sql, params);
        return {
          changes: info && typeof info.affectedRows === 'number' ? info.affectedRows : 0,
          lastInsertId: info && info.insertId ? info.insertId : null,
        };
      });
    },

    async exec(sql) {
      return writeTracker.track(async () => { await executor.query(sql); });
    },

    async transaction(fn) {
      return writeTracker.track(async () => {
        const conn = await pool.getConnection();
        try {
          await conn.beginTransaction();
          const result = await fn(make(conn, false));
          await conn.commit();
          return result;
        } catch (err) {
          try { await conn.rollback(); } catch (_) { /* l'errore vero è err */ }
          throw err;
        } finally {
          conn.release();
        }
      });
    },

    get native() { return executor; },

    async close() { if (isPool) await pool.end(); },
  });

  return make(pool, true);
}

/**
 * Cita un identificatore per MySQL/MariaDB, raddoppiando i backtick.
 * @param {string} name
 * @returns {string}
 */
function quoteIdentifier(name) {
  return '`' + String(name).replace(/`/g, '``') + '`';
}

/**
 * @param {object} c
 * @param {{withDatabase: boolean}} options
 * @returns {object}
 */
function toConnectionConfig(c = {}, { withDatabase } = { withDatabase: true }) {
  const config = {
    host: c.host || 'localhost',
    port: c.port || 3306,
    user: c.user,
    password: c.password,
    connectTimeout: c.connectionTimeoutMillis || 5000,
    // Niente più istruzioni in una query: è la difesa che rende inoffensiva una
    // eventuale iniezione in un punto che avessimo dimenticato di parametrizzare.
    multipleStatements: false,
    // I numeri grandi arrivano come stringa invece di perdere precisione: un BIGINT
    // che diventa float silenziosamente è un difetto che si scopre tardi e male.
    supportBigNumbers: true,
    bigNumberStrings: false,
  };
  if (withDatabase && c.database) config.database = c.database;
  if (c.ssl) config.ssl = c.ssl;
  if (c.poolSize) config.connectionLimit = c.poolSize;
  return config;
}

/** Descrive il bersaglio SENZA credenziali, per i messaggi. */
function describeTarget(c = {}) {
  return `${c.host || 'localhost'}:${c.port || 3306}`;
}

module.exports = { ENGINE, DRIVER_NAME, isAvailable, probe, openSpace, dropSpace, _internals: { quoteIdentifier, toConnectionConfig, describeTarget } };
