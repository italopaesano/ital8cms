/**
 * drivers/postgresql — PostgreSQL through the `pg` npm package.
 *
 * LO SPAZIO È UNO SCHEMA (SPEC.it.md §4). `CREATE SCHEMA IF NOT EXISTS <plugin>`
 * alla presa in carico, poi `SET search_path` sulla connessione: da quel momento
 * il plugin scrive `FROM righe` e finisce nel suo schema senza saperlo.
 *
 * I SEGNAPOSTO VENGONO LIVELLATI QUI. PostgreSQL usa `$1, $2`, gli altri due `?`.
 * È l'unica differenza puramente grafica fra i tre dialetti, ed è l'unica
 * conversione che `dbApi` si permette (SPEC §2): il plugin scrive sempre `?`.
 *
 * `pg` è puro JavaScript: nessuna build nativa, 14 pacchetti.
 */

'use strict';

const writeTracker = require('../writeTracker');
const { toNumberedPlaceholders } = require('../placeholderLeveler');

const ENGINE = 'postgresql';
const DRIVER_NAME = 'pg';

/**
 * @returns {{ok: true, module: object} | {ok: false, reason: string}}
 */
function isAvailable() {
  try {
    // eslint-disable-next-line global-require
    return { ok: true, module: require('pg') };
  } catch (err) {
    return {
      ok: false,
      reason: 'il pacchetto "pg" non è installato. Per usare PostgreSQL: '
        + '`npm install pg` (puro JavaScript, nessuna compilazione).',
    };
  }
}

/**
 * Prova una connessione REALE con le credenziali configurate, ed esegue una
 * query banale. È il terzo dei tre livelli di « utilizzabile » che SPEC §3
 * distingue: il driver installato e la porta aperta non dicono nulla sui
 * permessi.
 *
 * @param {object} connectionConfig
 * @returns {Promise<{ok: true} | {ok: false, reason: string}>}
 */
async function probe(connectionConfig = {}) {
  const available = isAvailable();
  if (!available.ok) return { ok: false, reason: available.reason };

  const { Client } = available.module;
  const client = new Client(toClientConfig(connectionConfig));
  try {
    await client.connect();
    await client.query('select 1');
    return { ok: true };
  } catch (err) {
    // ⚠ MAI le credenziali nel messaggio (SPEC §6): host e porta sì, perché
    // servono a capire DOVE si è provato; password mai.
    return {
      ok: false,
      reason: `connessione a ${describeTarget(connectionConfig)} fallita: `
        + `${err.message.split('\n')[0]}`,
    };
  } finally {
    try { await client.end(); } catch (_) { /* già chiusa */ }
  }
}

/**
 * Apre lo spazio di un plugin: crea lo schema se manca e vi si posiziona.
 *
 * @param {{kind: 'schema', schema: string}} space
 * @param {object} engineConfig - il blocco `postgresql` del config
 * @returns {Promise<object>}
 */
async function openSpace(space, engineConfig = {}) {
  if (!space || space.kind !== 'schema') {
    throw new Error(`drivers/postgresql: atteso uno spazio di tipo "schema", ricevuto "${space && space.kind}"`);
  }
  const available = isAvailable();
  if (!available.ok) throw new Error(`drivers/postgresql: ${available.reason}`);

  const { Pool } = available.module;
  const pool = new Pool(toClientConfig(engineConfig));

  // Lo schema è un IDENTIFICATORE, non un parametro: non può essere legato con
  // un segnaposto. È sicuro perché `spaceResolver.validatePluginName()` lo ha già
  // ristretto a [A-Za-z][A-Za-z0-9_]*, ma lo si cita lo stesso — difesa in
  // profondità, e un identificatore citato è anche il solo modo di conservare le
  // maiuscole di un nome camelCase come `adminMedia`.
  const quoted = quoteIdentifier(space.schema);

  // Ogni connessione del pool deve nascere posizionata: il pool ne apre di nuove
  // quando serve, e una connessione senza search_path scriverebbe in `public`.
  // ⚠ PRIMA di ogni query, anche di quella che crea lo schema: il pool tiene e riusa la
  // connessione che l'ha eseguita. Registrato dopo, quella restava in `public`, e le
  // tabelle di due plugin finivano nello stesso posto (misurato). Posizionarsi su uno
  // schema che non esiste ancora è lecito.
  pool.on('connect', (client) => {
    client.query(`SET search_path TO ${quoted}`).catch(() => { /* fail-soft: la query successiva darà l'errore vero */ });
  });

  try {
    await pool.query(`CREATE SCHEMA IF NOT EXISTS ${quoted}`);
  } catch (err) {
    // Il privilegio mancante è un caso DICHIARATO (SPEC §4): il messaggio deve
    // nominare il privilegio, non limitarsi a « errore di connessione ».
    if (err && (err.code === '42501' || /permission denied/i.test(err.message))) {
      await pool.end();
      throw new Error(
        `drivers/postgresql: manca il privilegio CREATE sul database `
        + `"${engineConfig.database || '(predefinito)'}" per creare lo schema `
        + `"${space.schema}". Chiedi all'amministratore del database: `
        + `GRANT CREATE ON DATABASE "${engineConfig.database}" TO "${engineConfig.user}"; `
        + 'oppure crea lo schema a mano.'
      );
    }
    await pool.end();
    throw err;
  }

  return buildConnection(pool, space, quoted);
}

/**
 * Deletes the schema of a plugin and everything in it. CASCADE because without it a schema
 * that is not empty cannot go; it also takes the views built on it by others.
 *
 * @param {{kind: 'schema', schema: string}} space
 * @param {object} engineConfig
 * @param {{dryRun?: boolean}} [options]
 * @returns {Promise<{name: string, tables: number}|null>} `null` if there is no such schema
 */
async function dropSpace(space, engineConfig = {}, { dryRun = false } = {}) {
  const available = isAvailable();
  if (!available.ok) throw new Error(available.reason);
  const client = new available.module.Client(toClientConfig(engineConfig));
  try {
    await client.connect();
    const { rows } = await client.query(
      'SELECT (SELECT count(*)::int FROM pg_catalog.pg_tables WHERE schemaname = nspname) AS tables '
      + 'FROM pg_catalog.pg_namespace WHERE nspname = $1', [space.schema]
    );
    if (rows.length === 0) return null;
    if (!dryRun) await client.query(`DROP SCHEMA ${quoteIdentifier(space.schema)} CASCADE`);
    return { name: space.schema, tables: rows[0].tables };
  } catch (err) {
    throw new Error(`schema "${space.schema}" su ${describeTarget(engineConfig)}: ${err.message.split('\n')[0]}`);
  } finally {
    try { await client.end(); } catch (_) { /* never opened */ }
  }
}

/**
 * @param {object} pool
 * @param {object} space
 * @param {string} quotedSchema
 * @returns {object}
 */
function buildConnection(pool, space, quotedSchema) {
  /**
   * Esegue una query livellando i segnaposto.
   * @param {object} executor - pool o client (dentro una transazione)
   */
  const query = async (executor, sql, params = []) => {
    const leveled = toNumberedPlaceholders(sql);
    if (leveled.count !== params.length) {
      throw new Error(
        `drivers/postgresql: la query ha ${leveled.count} segnaposto ma sono stati `
        + `passati ${params.length} parametri — SQL: ${sql.slice(0, 120)}`
      );
    }
    return executor.query(leveled.sql, params);
  };

  const make = (executor) => ({
    engine: ENGINE,
    driverName: DRIVER_NAME,
    space,

    async all(sql, params = []) { return (await query(executor, sql, params)).rows; },
    async get(sql, params = []) {
      const res = await query(executor, sql, params);
      return res.rows.length > 0 ? res.rows[0] : null;
    },

    async run(sql, params = []) {
      return writeTracker.track(async () => {
        const res = await query(executor, sql, params);
        return {
          changes: res.rowCount === null ? 0 : res.rowCount,
          // PostgreSQL non ha un « last insert id »: si ottiene con RETURNING,
          // che è esplicito e sotto il controllo di chi scrive la query. Dire
          // `null` è più onesto che inventare un valore.
          lastInsertId: null,
        };
      });
    },

    async exec(sql) {
      // `exec` è DDL o più istruzioni: niente parametri, niente livellamento —
      // un `?` dentro un corpo di funzione non va toccato.
      return writeTracker.track(async () => { await executor.query(sql); });
    },

    async transaction(fn) {
      return writeTracker.track(async () => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          // `search_path` è per-sessione: il client del pool lo ha già da
          // `on('connect')`, ma lo si riafferma perché una sessione riusata può
          // averlo cambiato.
          await client.query(`SET search_path TO ${quotedSchema}`);
          const result = await fn(make(client));
          await client.query('COMMIT');
          return result;
        } catch (err) {
          try { await client.query('ROLLBACK'); } catch (_) { /* l'errore vero è err */ }
          throw err;
        } finally {
          client.release();
        }
      });
    },

    get native() { return executor; },

    async close() { if (executor === pool) await pool.end(); },
  });

  return make(pool);
}

/**
 * Cita un identificatore SQL per PostgreSQL, raddoppiando le virgolette.
 * @param {string} name
 * @returns {string}
 */
function quoteIdentifier(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

/**
 * Traduce il blocco di config nella forma che `pg` si aspetta.
 * @param {object} c
 * @returns {object}
 */
function toClientConfig(c = {}) {
  return {
    host: c.host || 'localhost',
    port: c.port || 5432,
    user: c.user,
    password: c.password,
    database: c.database,
    ssl: c.ssl || false,
    connectionTimeoutMillis: c.connectionTimeoutMillis || 5000,
    max: c.poolSize || 4,
  };
}

/** Descrive il bersaglio SENZA credenziali, per i messaggi. */
function describeTarget(c = {}) {
  return `${c.host || 'localhost'}:${c.port || 5432}/${c.database || '(nessun database)'}`;
}

module.exports = { ENGINE, DRIVER_NAME, isAvailable, probe, openSpace, dropSpace, _internals: { quoteIdentifier, toClientConfig, describeTarget } };
