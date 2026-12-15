/**
 * CENSIMENTO delle connessioni condivise — presidio di CLASSE del rilievo 2
 * (CLAUDE.md → Metodo dei presidi, principio 1).
 *
 * LA CLASSE non è « il driver node:sqlite »: è **ogni driver di dbApi che apre una
 * transazione**. La domanda che la individua — « perché questo driver e non i suoi
 * fratelli? » — ha una risposta precisa: perché SQLite **condivide una sola
 * connessione** fra tutte le chiamate di un plugin, e SQLite non conosce le
 * transazioni annidate. I driver che prendono una connessione **dedicata** dal
 * pool (PostgreSQL, MariaDB) non hanno il problema per costruzione.
 *
 * Quindi l'invariante, e non la grafia:
 *
 *   ogni `transaction()` deve O prendere una connessione dedicata dal pool,
 *   O passare dalla coda di serializzazione. Mai nessuna delle due.
 *
 * COSA DIFENDE: il futuro. Un driver nuovo — SQLite su WASM, un motore aggiunto
 * fra un anno — nasce con la stessa domanda davanti, e questo censimento gli
 * chiede di rispondere. Un test di comportamento sui due driver attuali resterebbe
 * verde mentre il terzo ripete il difetto.
 *
 * ⚠ È un presidio STRUTTURALE: legge i sorgenti. Va ancorato all'invariante e non
 * al nome di una variabile — un presidio inchiodato alla grafia cade su una
 * correzione corretta, ed è già successo in questo progetto.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const DRIVERS_DIR = path.join(__dirname, '..', '..', '..', 'plugins', 'dbApi', 'lib', 'drivers');

/**
 * ESENZIONI DICHIARATE, con la loro ragione.
 *
 * Senza, un censimento degenera in una lista che marcisce o in un test che si
 * finisce per disattivare. Con la ragione scritta accanto, l'esenzione è una
 * decisione leggibile da chi arriva dopo.
 */
const ESENZIONI = Object.freeze({
  // 'nomeFile.js': 'la ragione per cui questo driver è escluso',
});

/** @returns {string[]} i file dei driver */
function elencaDriver() {
  return fs.readdirSync(DRIVERS_DIR).filter((f) => f.endsWith('.js')).sort();
}

/**
 * Classifica come un driver protegge le proprie transazioni.
 *
 * @param {string} sorgente
 * @returns {{strategia: 'pool-dedicato'|'coda'|'nessuna', prove: string[]}}
 */
function classificaProtezione(sorgente) {
  const prove = [];

  // Strategia A — connessione DEDICATA dal pool: la transazione gira su una
  // sessione tutta sua, quindi nessun'altra operazione può caderci dentro.
  const dedicata = /\b(?:pool\.connect\(\)|pool\.getConnection\(\))/.test(sorgente);
  if (dedicata) prove.push('la transazione prende una connessione dedicata dal pool');

  // Strategia B — SERIALIZZAZIONE: le operazioni sulla connessione condivisa
  // passano una per volta. Si riconosce dal fatto che la coda è importata E che
  // il corpo della transazione vi passa.
  const importaCoda = /require\(['"]\.\.\/transactionQueue['"]\)/.test(sorgente);
  const transazioneInCoda = /async transaction\(fn\)\s*\{\s*return inTurn\(/.test(sorgente);
  if (importaCoda && transazioneInCoda) prove.push('le operazioni passano dalla coda di serializzazione');

  if (dedicata) return { strategia: 'pool-dedicato', prove };
  if (importaCoda && transazioneInCoda) return { strategia: 'coda', prove };
  return { strategia: 'nessuna', prove };
}

describe('censimento: ogni driver che apre transazioni le protegge', () => {
  const driver = elencaDriver();

  test('il censimento trova dei driver da censire', () => {
    // La guardia della guardia: se la scansione si rompesse (cartella spostata,
    // filtro sbagliato), tutti i test sotto passerebbero su un insieme VUOTO — un
    // presidio che non guarda niente e si dichiara verde.
    expect(driver.length).toBeGreaterThanOrEqual(4);
    expect(driver).toEqual(expect.arrayContaining(['betterSqlite3.js', 'nodeSqlite.js', 'postgresql.js', 'mariadb.js']));
  });

  test.each(driver)('%s — protegge le proprie transazioni', (nomeFile) => {
    if (Object.prototype.hasOwnProperty.call(ESENZIONI, nomeFile)) return;

    const percorso = path.join(DRIVERS_DIR, nomeFile);
    const sorgente = fs.readFileSync(percorso, 'utf8');

    // Un driver che non apre transazioni non ha nulla da proteggere.
    if (!/async transaction\(/.test(sorgente)) return;

    const { strategia, prove } = classificaProtezione(sorgente);

    if (strategia === 'nessuna') {
      // ⚠ L'ERRORE PORTA CON SÉ L'EVIDENZA (principio 2): il file, l'invariante,
      // le due uscite possibili. Un `expect(ok).toBe(true)` manderebbe a leggere
      // quattro driver a mano.
      throw new Error(
        `Il driver "${nomeFile}" apre transazioni senza proteggerle.\n`
        + `  file: plugins/dbApi/lib/drivers/${nomeFile}\n`
        + `\n`
        + `  L'INVARIANTE: una transazione guidata a mano (BEGIN/COMMIT/ROLLBACK)\n`
        + `  con corpo async deve essere isolata, altrimenti un'altra operazione\n`
        + `  sulla stessa connessione cade DENTRO la transazione — una scrittura\n`
        + `  viene annullata dal ROLLBACK altrui dopo aver risposto "riuscito".\n`
        + `\n`
        + `  LE DUE USCITE POSSIBILI:\n`
        + `    a) prendere una connessione DEDICATA dal pool\n`
        + `       (pool.connect() su pg, pool.getConnection() su mysql2)\n`
        + `    b) far passare le operazioni dalla CODA di serializzazione\n`
        + `       (require('../transactionQueue') + "return inTurn(" in transaction)\n`
        + `\n`
        + `  Se questo driver è un caso particolare, aggiungilo a ESENZIONI in\n`
        + `  questo file CON LA SUA RAGIONE.`
      );
    }

    expect(prove.length).toBeGreaterThan(0);
  });

  test('i due driver SQLite serializzano, i due motori-server usano il pool', () => {
    // Fissa per iscritto la classificazione attesa: se un driver cambiasse
    // strategia, qui si vedrebbe — e andrebbe capito perché, non allineato.
    const atteso = {
      'betterSqlite3.js': 'coda',
      'nodeSqlite.js': 'coda',
      'postgresql.js': 'pool-dedicato',
      'mariadb.js': 'pool-dedicato',
    };
    for (const [nomeFile, strategiaAttesa] of Object.entries(atteso)) {
      const sorgente = fs.readFileSync(path.join(DRIVERS_DIR, nomeFile), 'utf8');
      expect({ nomeFile, strategia: classificaProtezione(sorgente).strategia })
        .toEqual({ nomeFile, strategia: strategiaAttesa });
    }
  });

  test('ogni esenzione ha una ragione scritta e nomina un file che esiste', () => {
    for (const [nomeFile, ragione] of Object.entries(ESENZIONI)) {
      expect(driver).toContain(nomeFile);
      expect(typeof ragione).toBe('string');
      expect(ragione.trim().length).toBeGreaterThan(10);
    }
  });
});

describe('censimento: la connessione interna alla transazione non rientra in coda', () => {
  test.each(['betterSqlite3.js', 'nodeSqlite.js'])(
    '%s passa serialize: false al corpo della transazione',
    (nomeFile) => {
      // ⚠ Senza questo, il corpo aspetterebbe il turno che la transazione stessa
      // occupa: un blocco che si manifesta come richiesta che non risponde più,
      // non come errore. È il difetto che la prima stesura della correzione ha
      // introdotto, e che i test hanno colto come timeout.
      const sorgente = fs.readFileSync(path.join(DRIVERS_DIR, nomeFile), 'utf8');
      expect(sorgente).toMatch(/buildConnection\(db, space, \{ serialize: false \}\)/);
    }
  );
});
