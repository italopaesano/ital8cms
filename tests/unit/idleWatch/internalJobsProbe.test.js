// Questo file segue lo standard del progetto ital8cms
'use strict';

/**
 * Test per plugins/idleWatch/lib/internalJobsProbe.js — la sonda dei lavori interni.
 *
 * PERCHÉ CONTA
 * ------------
 * È il quarto veto del verdetto, e il solo che guarda FUORI dal traffico: dice
 * se l'installazione sta facendo qualcosa di proprio che un riavvio troncherebbe
 * a metà. Un difetto qui non si vede: la sonda risponderebbe « nessun lavoro in
 * corso » e il riavvio partirebbe durante un self-update.
 *
 * COSA SI FISSA
 * -------------
 *   • che la coda di scrittura sia davvero osservata MENTRE una scrittura è in
 *     corso (non dopo, quando è banalmente vuota);
 *   • che il lock di `scripts/update.js` sia riconosciuto per quello che è;
 *   • che un errore produca `null` — cioè « non lo so », che il resolver
 *     trasforma in un rifiuto che si nomina — e non un allegro « tutto libero ».
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const probeInternalJobs = require('../../../plugins/idleWatch/lib/internalJobsProbe');
const { UPDATE_LOCK_FILENAME } = probeInternalJobs;
const { updateJson5Serialized } = require('../../../core/json5UpdateQueue');

let radiceFinta;

beforeEach(() => {
  radiceFinta = fs.mkdtempSync(path.join(os.tmpdir(), 'idlewatch-probe-'));
});

afterEach(() => {
  fs.rmSync(radiceFinta, { recursive: true, force: true });
});

describe('il lock del self-update', () => {
  test('assente → nessun update in corso', () => {
    expect(probeInternalJobs(radiceFinta)).toEqual({ writeQueueDepth: 0, updateInProgress: false });
  });

  test('presente → update in corso', () => {
    fs.writeFileSync(path.join(radiceFinta, UPDATE_LOCK_FILENAME), String(process.pid));
    const sonda = probeInternalJobs(radiceFinta);
    if (sonda === null || sonda.updateInProgress !== true) {
      throw new Error(
        `con ${UPDATE_LOCK_FILENAME} presente in ${radiceFinta} la sonda deve dichiarare ` +
        `un update in corso. ottenuto: ${JSON.stringify(sonda)}`
      );
    }
  });

  test('il nome del lock è quello che scrive davvero scripts/update.js', () => {
    // Presidio strutturale ancorato all'INVARIANTE (il nome del file), non alla
    // grafia della riga: se update.js cambiasse lock, questo veto diventerebbe
    // cieco in silenzio.
    const sorgente = fs.readFileSync(path.join(__dirname, '../../../scripts/update.js'), 'utf8');
    if (!sorgente.includes(UPDATE_LOCK_FILENAME)) {
      throw new Error(
        `scripts/update.js non menziona più "${UPDATE_LOCK_FILENAME}": il veto « update in ` +
        'corso » di idleWatch è diventato cieco. Allinea UPDATE_LOCK_FILENAME in ' +
        'plugins/idleWatch/lib/internalJobsProbe.js al lock effettivo.'
      );
    }
  });
});

describe('la coda di scrittura dei file JSON5', () => {
  test('è osservata MENTRE una scrittura serializzata è in corso', async () => {
    const file = path.join(radiceFinta, 'dato.json5');
    fs.writeFileSync(file, '// test\n{ "n": 1 }\n', 'utf8');

    let libera;
    const dentroIlMutatore = new Promise((resolve) => {
      // Il mutatore resta appeso: la coda è viva mentre lo osserviamo.
      libera = resolve;
    });
    let mutatoreEntrato;
    const quandoEntra = new Promise((resolve) => { mutatoreEntrato = resolve; });

    const scrittura = updateJson5Serialized(file, async (dati) => {
      mutatoreEntrato();
      await dentroIlMutatore;
      return { ...dati, n: 2 };
    });

    await quandoEntra;
    const sonda = probeInternalJobs(radiceFinta);
    if (sonda === null || !(sonda.writeQueueDepth > 0)) {
      throw new Error(
        'con una scrittura serializzata in corso la sonda deve riportare una coda non ' +
        `vuota. ottenuto: ${JSON.stringify(sonda)} — se è 0, il veto « lavori interni » ` +
        'non vede le scritture e un riavvio può interrompere un ciclo leggi-modifica-scrivi.'
      );
    }

    libera();
    await scrittura;

    // MISURATO, e vale saperlo: `pendingQueueCount()` NON torna a zero nello
    // stesso tick in cui la scrittura si risolve. In `core/json5UpdateQueue.js`
    // la pulizia (`queues.delete`) è agganciata come `.then()` su `entry.tail`,
    // che è a sua volta un `.then()` di `current` — quindi arriva due tick di
    // microtask dopo. Un `setImmediate` li drena tutti.
    //
    // Per idleWatch il ritardo è innocuo perché cade nella direzione PRUDENTE:
    // la sonda dichiara « occupato » per qualche microsecondo in più del vero, e
    // questo può solo RINVIARE un riavvio, mai autorizzarlo in anticipo.
    await new Promise((resolve) => setImmediate(resolve));
    expect(probeInternalJobs(radiceFinta).writeQueueDepth).toBe(0);
  });
});

describe('direzione di fallimento', () => {
  test('un errore produce null (« non lo so »), non un « tutto libero »', () => {
    // `path.join` lancia se la radice non è una stringa: è la via più diretta per
    // far sbagliare la sonda senza montare un filesystem finto.
    const sonda = probeInternalJobs(undefined);
    if (sonda !== null) {
      throw new Error(
        'una sonda in errore deve restituire null, che il resolver legge come ' +
        '`internal_jobs_unknown` e trasforma in un rifiuto che si nomina. Restituendo ' +
        `${JSON.stringify(sonda)} si disattiverebbe un veto di sicurezza per omissione.`
      );
    }
  });
});
