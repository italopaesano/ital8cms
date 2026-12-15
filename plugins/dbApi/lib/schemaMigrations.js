/**
 * schemaMigrations — runs a plugin's table-schema migrations.
 *
 * PERCHÉ ESISTE (SPEC.it.md §11). Il CMS ha già una cosa che si chiama
 * migrazione, e NON è questa:
 *
 *   migrations/                      cambia la struttura di un file .json5
 *   migrations/dbSchemaMigrations/   cambia la struttura delle TABELLE  ← questo
 *
 * Il caso concreto: `analytics` v1 crea `hits`; alla v2 gli serve una colonna in
 * più, e l'installazione di chi aggiorna HA GIÀ DATI DENTRO. Serve un ALTER TABLE
 * eseguito una volta sola, registrato, idempotente.
 *
 * TRE DECISIONI PRESE, che questo modulo esegue e non rimette in discussione:
 *
 *   1. Si dichiara in `migrations/dbSchemaMigrations/` dentro il plugin.
 *   2. È RESPONSABILITÀ DEL PLUGIN: gira da `upgradePlugin()`, cioè al cambio di
 *      versione, non da sé.
 *   3. L'AVVIO NON CONTROLLA NULLA. Nessuna verifica dello schema a ogni boot —
 *      sarebbe un'introspezione su N database a ogni avvio. L'ipotesi di un
 *      controllo automatico è in TODO.md §8 come funzionalità successiva.
 *
 * DOVE SI REGISTRA LO STATO, e perché è una deroga dichiarata: in una TABELLA DI
 * SERVIZIO dentro lo spazio del plugin, non in un `.json5`. Lo stato « a che punto
 * è arrivato lo schema » sta nel database: se si ripristina un backup del database
 * senza il file — o il contrario — i due divergono, e la migrazione gira due volte
 * o mai. Tenendolo dentro il database, lo stato viaggia insieme ai dati che
 * descrive, e un backup ripristinato è coerente per costruzione.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const loadJson5 = require('../../../core/loadJson5');

/**
 * Nome della tabella di servizio.
 *
 * ⚠ DA CONFERMARE dal maintainer: è la questione aperta §12.1 di SPEC.it.md.
 * Il nome è in un posto solo apposta, così cambiarlo è una riga.
 */
const STATE_TABLE = 'dbApiSchemaVersion';

/** Sottocartella, dentro `migrations/`, dove un plugin dichiara i suoi step. */
const MIGRATIONS_SUBDIR = path.join('migrations', 'dbSchemaMigrations');

/** Indice degli step, dentro quella sottocartella. */
const INDEX_FILE = 'dbSchemaMigrations.json5';

/**
 * Legge e valida l'indice delle migrazioni di schema di un plugin.
 *
 * Un plugin senza la cartella non è un errore: la stragrande maggioranza dei
 * plugin non tocca il database.
 *
 * @param {string} pluginFolder - path assoluto della cartella del plugin
 * @returns {{found: false} | {found: true, steps: Array, indexPath: string}
 *          |{found: true, error: string, indexPath: string}}
 */
function readIndex(pluginFolder) {
  const indexPath = path.join(pluginFolder, MIGRATIONS_SUBDIR, INDEX_FILE);
  if (!fs.existsSync(indexPath)) return { found: false };

  let parsed;
  try {
    parsed = loadJson5(indexPath);
  } catch (err) {
    return { found: true, indexPath, error: `indice illeggibile: ${err.message}` };
  }

  if (!parsed || !Array.isArray(parsed.steps)) {
    return { found: true, indexPath, error: 'manca la chiave "steps" (array) nell\'indice' };
  }

  // Validazione della FORMA, con messaggi che nominano lo step difettoso: un
  // indice malformato non deve produrre un errore a metà migrazione.
  for (const [i, step] of parsed.steps.entries()) {
    if (!step || typeof step !== 'object') {
      return { found: true, indexPath, error: `lo step #${i} non è un oggetto` };
    }
    if (!Number.isInteger(step.to) || step.to < 1) {
      return { found: true, indexPath, error: `lo step #${i} non ha un "to" intero >= 1` };
    }
    if (!Number.isInteger(step.from) || step.from < 0) {
      return { found: true, indexPath, error: `lo step "to: ${step.to}" non ha un "from" intero >= 0` };
    }
    if (step.to !== step.from + 1) {
      return {
        found: true,
        indexPath,
        error: `lo step "from: ${step.from} → to: ${step.to}" salta una versione: `
          + 'ogni step deve avanzare di uno, così la catena è applicabile a pezzi',
      };
    }
    if (typeof step.reason !== 'string' || step.reason.trim().length === 0) {
      return {
        found: true,
        indexPath,
        error: `lo step "to: ${step.to}" non ha un "reason": è obbligatorio sempre, `
          + 'come per le migrazioni dei config',
      };
    }
    if (typeof step.script !== 'string' || step.script.trim().length === 0) {
      return { found: true, indexPath, error: `lo step "to: ${step.to}" non ha uno "script"` };
    }
  }

  const sorted = [...parsed.steps].sort((a, b) => a.to - b.to);
  return { found: true, indexPath, steps: sorted };
}

/**
 * Crea la tabella di servizio se manca. Idempotente.
 * @param {object} connection - una connessione di dbApi
 */
async function ensureStateTable(connection) {
  // Tipi deliberatamente minimi: INTEGER e TEXT esistono su tutti e tre i motori
  // con la stessa semantica. Un `TIMESTAMP` no — SQLite non ha un tipo data — ed
  // è proprio il genere di divergenza che SPEC §2 descrive.
  await connection.exec(
    `CREATE TABLE IF NOT EXISTS ${STATE_TABLE} (`
    + ' version INTEGER NOT NULL,'
    + ' appliedAt TEXT NOT NULL,'
    + ' stepReason TEXT'
    + ')'
  );
}

/**
 * A che versione è lo schema di questo spazio.
 *
 * @param {object} connection
 * @returns {Promise<number>} 0 se la tabella non esiste o è vuota: uno spazio
 *   nuovo è « alla versione zero », non « in errore ».
 */
async function getCurrentVersion(connection) {
  await ensureStateTable(connection);
  const row = await connection.get(`SELECT MAX(version) AS v FROM ${STATE_TABLE}`);
  if (!row || row.v === null || row.v === undefined) return 0;
  return Number(row.v);
}

/**
 * Registra che una versione è stata raggiunta.
 *
 * ⚠ LA VERSIONE AVANZA SOLO A ESITO RIUSCITO — è una ricevuta, non un contatore
 * di tentativi. Stessa regola delle migrazioni dei config
 * (docs/decisions/config-migrations.it.md).
 *
 * @param {object} connection
 * @param {number} version
 * @param {string} reason
 */
async function recordVersion(connection, version, reason) {
  await connection.run(
    `INSERT INTO ${STATE_TABLE} (version, appliedAt, stepReason) VALUES (?, ?, ?)`,
    [version, new Date().toISOString(), reason || null]
  );
}

/**
 * Applica gli step mancanti.
 *
 * Ogni step è uno script `module.exports = async ({ connection, engine, logger,
 * dryRun }) => {}`: riceve la connessione GIÀ posizionata nello spazio del plugin,
 * e il nome del motore, perché un ALTER TABLE non si scrive uguale sui tre.
 *
 * @param {object} params
 * @param {string} params.pluginName
 * @param {string} params.pluginFolder
 * @param {object} params.connection
 * @param {object} [params.logger]
 * @param {boolean} [params.dryRun=false]
 * @returns {Promise<{applied: number[], from: number, to: number, skipped: boolean, error?: string}>}
 */
async function applyPending({ pluginName, pluginFolder, connection, logger, dryRun = false }) {
  const index = readIndex(pluginFolder);
  if (!index.found) return { applied: [], from: 0, to: 0, skipped: true };
  if (index.error) {
    return { applied: [], from: 0, to: 0, skipped: true, error: `[dbApi] "${pluginName}": ${index.error} (${index.indexPath})` };
  }

  const current = await getCurrentVersion(connection);
  const pending = index.steps.filter((s) => s.from >= current);

  if (pending.length === 0) return { applied: [], from: current, to: current, skipped: false };

  // La catena deve ATTACCARSI allo stato corrente: se il primo step pendente
  // parte da una versione più avanti di quella installata, manca un pezzo, e
  // applicarlo lo stesso lascerebbe lo schema in uno stato che nessuno descrive.
  if (pending[0].from !== current) {
    return {
      applied: [], from: current, to: current, skipped: false,
      error: `[dbApi] "${pluginName}": lo schema è alla versione ${current}, ma il `
        + `primo step disponibile parte da ${pending[0].from}: manca lo step `
        + `${current} → ${current + 1} in ${index.indexPath}`,
    };
  }

  // ⚠ E DEVE ESSERE CONTINUA, non solo attaccata. Il controllo qui sopra guarda
  // il PRIMO step; un buco in mezzo — per esempio 0→1 e 2→3, senza 1→2 — passava
  // inosservato, e il ciclo applicava 1 e 3 registrando la versione 3: misurato
  // `applied: [1, 3]`, con la v2 mai eseguita e la ricevuta che impedisce di
  // riprovare, perché 3 è « più avanti » di 2. Lo schema finisce in uno stato che
  // nessuno step descrive, e la migrazione mancante non è più applicabile.
  //
  // La validazione dell'indice (readIndex) non basta: lì si verifica che ogni
  // step avanzi di uno al suo interno (`to === from + 1`), non che gli step siano
  // CONSECUTIVI fra loro — due step corretti possono lasciare un buco in mezzo.
  for (let i = 1; i < pending.length; i += 1) {
    if (pending[i].from !== pending[i - 1].to) {
      return {
        applied: [], from: current, to: current, skipped: false,
        error: `[dbApi] "${pluginName}": la catena di migrazione ha un buco — dopo lo `
          + `step ${pending[i - 1].from} → ${pending[i - 1].to} il successivo parte da `
          + `${pending[i].from}, quindi manca lo step ${pending[i - 1].to} → `
          + `${pending[i - 1].to + 1} in ${index.indexPath}. `
          + 'Nessuno step è stato applicato: applicarne una parte lascerebbe lo schema '
          + 'in uno stato che nessuna migrazione descrive, e la ricevuta impedirebbe '
          + 'di riprovare.',
      };
    }
  }

  const applied = [];
  for (const step of pending) {
    const scriptPath = path.join(pluginFolder, MIGRATIONS_SUBDIR, step.script);
    if (!fs.existsSync(scriptPath)) {
      return {
        applied, from: current, to: current + applied.length, skipped: false,
        error: `[dbApi] "${pluginName}": lo step ${step.from} → ${step.to} dichiara `
          + `lo script "${step.script}", che non esiste in ${path.dirname(scriptPath)}`,
      };
    }

    let run;
    try {
      // eslint-disable-next-line global-require, import/no-dynamic-require
      run = require(scriptPath);
    } catch (err) {
      return {
        applied, from: current, to: current + applied.length, skipped: false,
        error: `[dbApi] "${pluginName}": lo script dello step ${step.from} → ${step.to} `
          + `non si carica: ${err.message.split('\n')[0]} (${scriptPath})`,
      };
    }
    if (typeof run !== 'function') {
      return {
        applied, from: current, to: current + applied.length, skipped: false,
        error: `[dbApi] "${pluginName}": lo script dello step ${step.from} → ${step.to} `
          + `deve esportare una funzione, trovato: ${typeof run}`,
      };
    }

    if (dryRun) {
      applied.push(step.to);
      continue;
    }

    // L'intero step in UNA transazione: o lo schema avanza del tutto, o resta
    // dov'era. Su MariaDB il DDL fa commit implicito e la transazione non lo
    // copre — è un limite del motore, non di questo codice, ed è dichiarato nel
    // README perché chi scrive uno step per MariaDB deve saperlo.
    try {
      await connection.transaction(async (trx) => {
        await run({ connection: trx, engine: connection.engine, logger, dryRun: false });
        await recordVersion(trx, step.to, step.reason);
      });
      applied.push(step.to);
    } catch (err) {
      return {
        applied, from: current, to: current + applied.length, skipped: false,
        error: `[dbApi] "${pluginName}": lo step ${step.from} → ${step.to} è fallito `
          + `(${step.reason}): ${err.message.split('\n')[0]}`,
      };
    }
  }

  return { applied, from: current, to: applied.length > 0 ? applied[applied.length - 1] : current, skipped: false };
}

module.exports = {
  STATE_TABLE,
  MIGRATIONS_SUBDIR,
  INDEX_FILE,
  readIndex,
  ensureStateTable,
  getCurrentVersion,
  recordVersion,
  applyPending,
};
