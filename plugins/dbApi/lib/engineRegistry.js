/**
 * engineRegistry — which engines exist, which one answers, and with which driver.
 *
 * PERCHÉ ESISTE (SPEC.it.md §3). « Quali database sono attivi sulla macchina » è
 * una domanda che ne nasconde TRE, e solo la terza serve a un plugin:
 *
 *   1. il DRIVER è presente          → certo, ma il driver non è il database
 *   2. la PORTA è in ascolto         → quasi niente: può essere un altro servizio
 *   3. la CONNESSIONE è utilizzabile → l'unico fatto su cui si può decidere
 *
 * `getConnectableEngines()` risponde al TERZO livello, ed è per questo che si
 * chiama così: « a cui ci si può connettere », non « attivi » — « attivo » nel CMS
 * significa già un'altra cosa (`active: 1` nel config).
 *
 * E il terzo livello NON è un rilevamento: è una configurazione verificata. Un
 * PostgreSQL non si « scopre », va configurato e poi provato. L'unico motore
 * auto-disponibile è SQLite, perché sta dentro Node.
 *
 * IL RIPIEGO SQLITE VIVE QUI. `better-sqlite3` se è caricabile, altrimenti
 * `node:sqlite`: silenzioso verso il plugin, VISIBILE a chi amministra (SPEC §3).
 */

'use strict';

const { ENGINES } = require('./spaceResolver');

const betterSqlite3 = require('./drivers/betterSqlite3');
const nodeSqlite = require('./drivers/nodeSqlite');
const postgresql = require('./drivers/postgresql');
const mariadb = require('./drivers/mariadb');

/**
 * I driver SQLite in ordine di preferenza: il primo caricabile vince.
 * L'ordine È la decisione di SPEC §3 — predefinito e ripiego — e sta qui, in un
 * posto solo, invece che sparso in condizioni ripetute.
 */
const SQLITE_DRIVERS = Object.freeze([betterSqlite3, nodeSqlite]);

/**
 * Sceglie il driver SQLite da usare su questa macchina.
 *
 * @returns {{ok: true, driver: object, fellBack: boolean, rejected: Array<{driverName, reason}>}
 *          |{ok: false, rejected: Array<{driverName, reason}>}}
 */
function resolveSqliteDriver() {
  const rejected = [];
  for (const driver of SQLITE_DRIVERS) {
    const available = driver.isAvailable();
    if (available.ok) {
      return { ok: true, driver, fellBack: rejected.length > 0, rejected };
    }
    rejected.push({ driverName: driver.DRIVER_NAME, reason: available.reason });
  }
  return { ok: false, rejected };
}

/**
 * Il driver di un motore. Per SQLite applica la scelta con ripiego.
 *
 * @param {string} engine
 * @returns {{ok: true, driver: object, fellBack?: boolean, rejected?: Array}
 *          |{ok: false, reason: string, rejected?: Array}}
 */
function getDriver(engine) {
  if (engine === 'sqlite') {
    const resolved = resolveSqliteDriver();
    if (resolved.ok) return resolved;
    return {
      ok: false,
      rejected: resolved.rejected,
      reason: 'nessun driver SQLite utilizzabile: '
        + resolved.rejected.map((r) => `${r.driverName} (${r.reason})`).join(' · '),
    };
  }

  const driver = engine === 'postgresql' ? postgresql
    : engine === 'mariadb' ? mariadb
      : null;

  if (!driver) {
    return { ok: false, reason: `motore sconosciuto "${engine}" (attesi: ${ENGINES.join(', ')})` };
  }

  const available = driver.isAvailable();
  return available.ok ? { ok: true, driver } : { ok: false, reason: available.reason };
}

/**
 * Prova DAVVERO tutti i motori che la configurazione descrive, e dice quali
 * rispondono. È la funzione approvata come `getConnectableEngines()` (SPEC §5),
 * qui nella sua forma interna.
 *
 * ⚠ Prova solo i motori CONFIGURATI, e SQLite sempre: provare un PostgreSQL di
 * cui non si hanno le credenziali non darebbe un'informazione, darebbe un errore
 * di autenticazione presentato come « non disponibile ».
 *
 * @param {object} engineConfigs - { sqlite: {...}, postgresql: {...}, mariadb: {...} }
 * @returns {Promise<Array<{engine, connectable, driverName, reason, fellBack}>>}
 */
async function probeEngines(engineConfigs = {}) {
  const results = [];

  for (const engine of ENGINES) {
    const configured = Object.prototype.hasOwnProperty.call(engineConfigs, engine)
      && engineConfigs[engine] !== null
      && engineConfigs[engine] !== undefined;

    // SQLite non ha bisogno di configurazione: c'è sempre. Gli altri due senza
    // un blocco di config non sono « non disponibili », sono « non configurati »,
    // ed è una differenza che il messaggio deve conservare.
    if (engine !== 'sqlite' && !configured) {
      results.push({
        engine,
        connectable: false,
        driverName: null,
        fellBack: false,
        reason: `nessuna configurazione per "${engine}": aggiungi il blocco `
          + `custom.${engine} in pluginConfig.json5 con host, user, password e database`,
      });
      continue;
    }

    const resolved = getDriver(engine);
    if (!resolved.ok) {
      results.push({
        engine, connectable: false, driverName: null, fellBack: false, reason: resolved.reason,
      });
      continue;
    }

    const probed = await resolved.driver.probe(engineConfigs[engine] || {});
    results.push({
      engine,
      connectable: probed.ok,
      driverName: resolved.driver.DRIVER_NAME,
      fellBack: Boolean(resolved.fellBack),
      reason: probed.ok ? null : probed.reason,
    });
  }

  return results;
}

/**
 * I soli nomi dei motori utilizzabili — la forma che un plugin consuma.
 *
 * @param {object} engineConfigs
 * @returns {Promise<string[]>}
 */
async function listConnectableEngines(engineConfigs = {}) {
  const probed = await probeEngines(engineConfigs);
  return probed.filter((r) => r.connectable).map((r) => r.engine);
}

module.exports = {
  ENGINES,
  SQLITE_DRIVERS,
  resolveSqliteDriver,
  getDriver,
  probeEngines,
  listConnectableEngines,
};
