/**
 * writeTracker — « le scritture hanno la precedenza » (SPEC.it.md §7).
 *
 * La garanzia da difendere è una sola: `drain()` non deve risolvere finché una
 * scrittura è in volo. Tutto il resto — il contatore, il warning una volta sola,
 * il timeout — esiste per non trasformare quella garanzia in un processo che non
 * si spegne più.
 */

'use strict';

const writeTracker = require('../../../plugins/dbApi/lib/writeTracker');

beforeEach(() => { writeTracker._reset(); });

describe('writeTracker — contatore', () => {
  test('parte da zero', () => {
    expect(writeTracker.getInFlight()).toBe(0);
  });

  test('begin alza, end abbassa', () => {
    const end = writeTracker.begin();
    expect(writeTracker.getInFlight()).toBe(1);
    end();
    expect(writeTracker.getInFlight()).toBe(0);
  });

  test('una doppia chiamata a end NON porta il contatore sotto zero', () => {
    // Un contatore negativo renderebbe drain() immediato e vanificherebbe in
    // silenzio tutta la garanzia: è il difetto peggiore possibile qui.
    const end = writeTracker.begin();
    end();
    end();
    end();
    expect(writeTracker.getInFlight()).toBe(0);
  });

  test('track conta la funzione e la scala anche se LANCIA', () => {
    expect.assertions(3);
    const p = writeTracker.track(async () => {
      expect(writeTracker.getInFlight()).toBe(1);
      throw new Error('guasto');
    });
    return p.catch((err) => {
      expect(err.message).toBe('guasto');
      expect(writeTracker.getInFlight()).toBe(0);
    });
  });
});

describe('writeTracker — drain', () => {
  test('senza scritture in volo risolve subito', async () => {
    await expect(writeTracker.drain()).resolves.toEqual({ drained: true, remaining: 0 });
  });

  test('ATTENDE una scrittura in volo', async () => {
    let concluso = false;
    const scrittura = writeTracker.track(async () => {
      await new Promise((r) => setTimeout(r, 40));
      concluso = true;
    });

    const esito = await writeTracker.drain({ timeoutMs: 2000 });
    expect(esito.drained).toBe(true);
    expect(concluso).toBe(true);   // la garanzia: non ha risolto prima
    await scrittura;
  });

  test('attende TUTTE le scritture, non solo la prima', async () => {
    const ordine = [];
    const a = writeTracker.track(async () => { await new Promise((r) => setTimeout(r, 15)); ordine.push('a'); });
    const b = writeTracker.track(async () => { await new Promise((r) => setTimeout(r, 45)); ordine.push('b'); });
    expect(writeTracker.getInFlight()).toBe(2);

    await writeTracker.drain({ timeoutMs: 2000 });
    expect(ordine).toEqual(['a', 'b']);
    await Promise.all([a, b]);
  });

  test('il timeout dichiara che NON ha svuotato, e quante ne restano', async () => {
    // Un'attesa senza limite trasformerebbe una scrittura bloccata in un processo
    // che non risponde a SIGTERM — e un servizio che non risponde viene ucciso dal
    // supervisore, producendo proprio l'interruzione brutale da evitare.
    const end = writeTracker.begin();
    const esito = await writeTracker.drain({ timeoutMs: 30 });
    expect(esito).toEqual({ drained: false, remaining: 1 });
    end();
  });
});

describe('writeTracker — richiesta di chiusura', () => {
  test('la prima richiesta è marcata first, le successive no', () => {
    expect(writeTracker.isShutdownRequested()).toBe(false);
    expect(writeTracker.requestShutdown().first).toBe(true);
    expect(writeTracker.requestShutdown().first).toBe(false);
    expect(writeTracker.isShutdownRequested()).toBe(true);
  });

  test('riporta quante scritture erano in volo al momento della richiesta', () => {
    const end = writeTracker.begin();
    expect(writeTracker.requestShutdown().inFlight).toBe(1);
    end();
  });
});
