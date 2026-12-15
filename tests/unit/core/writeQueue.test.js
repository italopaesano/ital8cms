/**
 * core/writeQueue.js — la coda generica, estratta nella fase 2 dello shutdown.
 *
 * PERCHÉ ESISTE IL MODULO: la logica era scritta due volte
 * (`core/json5UpdateQueue.js` per i file `.json5`,
 * `plugins/dbApi/lib/transactionQueue.js` per le connessioni) e la fase 2 ne
 * avrebbe richiesta una terza, per i flush di `analytics`, `rateLimiter`,
 * `sentinel` e `urlRedirect`. La regola del progetto è che a quel punto si
 * promuove invece di ricopiare.
 *
 * PERCHÉ UNA FACTORY: `json5UpdateQueue.pendingQueueCount()` alimenta un veto di
 * riavvio in `idleWatch`, e il suo commento dichiara che non è modificabile nella
 * semantica. Una Map condivisa le farebbe contare anche i flush dei plugin. Con la
 * factory, ogni consumatore ha la propria.
 */

'use strict';

const { createWriteQueue } = require('../../../core/writeQueue');

describe('writeQueue — serializzazione', () => {
  test('il secondo task non parte prima che il primo abbia finito', async () => {
    const q = createWriteQueue();
    const ordine = [];
    const a = q.enqueue('f', async () => {
      ordine.push('a-inizio');
      await new Promise((r) => setTimeout(r, 30));
      ordine.push('a-fine');
    });
    const b = q.enqueue('f', async () => { ordine.push('b'); });
    await Promise.all([a, b]);
    expect(ordine).toEqual(['a-inizio', 'a-fine', 'b']);
  });

  test('chiavi diverse NON si bloccano a vicenda', async () => {
    const q = createWriteQueue();
    const ordine = [];
    const lenta = q.enqueue('uno', async () => {
      await new Promise((r) => setTimeout(r, 30));
      ordine.push('lenta');
    });
    const veloce = q.enqueue('due', async () => { ordine.push('veloce'); });
    await Promise.all([lenta, veloce]);
    expect(ordine).toEqual(['veloce', 'lenta']);
  });

  test('un task che lancia propaga l\'errore E non blocca la coda', async () => {
    // Se la catena ripartisse solo sul successo, un task fallito la lascerebbe
    // ferma e ogni scrittura successiva attenderebbe all'infinito.
    const q = createWriteQueue();
    await expect(q.enqueue('f', async () => { throw new Error('x'); })).rejects.toThrow('x');
    await expect(q.enqueue('f', async () => 'dopo')).resolves.toBe('dopo');
  });

  test('un task che lancia non produce una unhandled rejection', async () => {
    // ⚠ Una rejection non gestita arriverebbe a `processSafetyNet` e farebbe
    // USCIRE il processo: una scrittura fallita non deve spegnere il CMS.
    const q = createWriteQueue();
    const visti = [];
    const onUnhandled = (err) => visti.push(err);
    process.on('unhandledRejection', onUnhandled);
    try {
      await q.enqueue('f', async () => { throw new Error('y'); }).catch(() => {});
      await new Promise((r) => setTimeout(r, 20));
      expect(visti).toEqual([]);
    } finally {
      process.removeListener('unhandledRejection', onUnhandled);
    }
  });

  test('restituisce il valore del task', async () => {
    const q = createWriteQueue();
    await expect(q.enqueue('f', async () => 42)).resolves.toBe(42);
    await expect(q.enqueue('f', () => 'anche sincrono')).resolves.toBe('anche sincrono');
  });
});

describe('writeQueue — normalizzazione delle chiavi', () => {
  test('senza normalizeKey la chiave è usata com\'è', async () => {
    const q = createWriteQueue();
    const ordine = [];
    await Promise.all([
      q.enqueue('./a', async () => { await new Promise((r) => setTimeout(r, 20)); ordine.push('primo'); }),
      q.enqueue('a', async () => { ordine.push('secondo'); }),
    ]);
    // Chiavi DIVERSE senza normalizzazione: il secondo non aspetta.
    expect(ordine).toEqual(['secondo', 'primo']);
  });

  test('con normalizeKey due nomi dello stesso file finiscono nella STESSA coda', async () => {
    // ⚠ È l'invariante che rende vera la serializzazione per i file: due chiamanti
    // che nominano lo stesso file in modi diversi devono accodarsi, altrimenti la
    // serializzazione è un'illusione.
    const path = require('path');
    const q = createWriteQueue({ normalizeKey: (p) => path.resolve(p) });
    const ordine = [];
    await Promise.all([
      q.enqueue('/tmp/x/../x/f', async () => { await new Promise((r) => setTimeout(r, 20)); ordine.push('primo'); }),
      q.enqueue('/tmp/x/f', async () => { ordine.push('secondo'); }),
    ]);
    expect(ordine).toEqual(['primo', 'secondo']);
  });
});

describe('writeQueue — la Map non cresce senza fine', () => {
  test('pendingCount torna a zero quando le code si svuotano', async () => {
    const q = createWriteQueue();
    const p = q.enqueue('f', async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(q.pendingCount()).toBe(1);
    await p;

    // ⚠ UN TICK DOPO, non nello stesso: la pulizia della Map vive in un `.then()`
    // sulla coda, che è un microtask SUCCESSIVO alla risoluzione del task. È il
    // comportamento ereditato da `core/json5UpdateQueue.js` — il cui test fa la
    // stessa attesa — e va saputo da chi legge `pendingCount()` subito dopo un
    // `await`: il numero è ancora quello di prima per un istante.
    await new Promise((r) => setTimeout(r, 20));
    expect(q.pendingCount()).toBe(0);
  });

  test('cento chiavi diverse non lasciano cento voci', async () => {
    // Senza la pulizia, la Map crescerebbe di un'entry per ogni chiave mai
    // toccata e non la libererebbe mai.
    const q = createWriteQueue();
    await Promise.all(
      Array.from({ length: 100 }, (_, i) => q.enqueue(`f${i}`, async () => {}))
    );
    await new Promise((r) => setTimeout(r, 20));   // la pulizia è un microtask dopo
    expect(q.pendingCount()).toBe(0);
  });

  test('pendingOn conta i task in attesa su UNA chiave', async () => {
    const q = createWriteQueue();
    const a = q.enqueue('f', async () => { await new Promise((r) => setTimeout(r, 20)); });
    const b = q.enqueue('f', async () => {});
    expect(q.pendingOn('f')).toBe(2);
    expect(q.pendingOn('altro')).toBe(0);
    await Promise.all([a, b]);
    await new Promise((r) => setTimeout(r, 20));   // la pulizia è un microtask dopo
    expect(q.pendingOn('f')).toBe(0);
  });
});

describe('writeQueue — istanze indipendenti', () => {
  test('due code NON condividono lo stato', async () => {
    // ⚠ È la ragione per cui questo modulo è una FACTORY e non una Map globale:
    // `json5UpdateQueue.pendingQueueCount()` alimenta un veto di riavvio in
    // `idleWatch` e deve continuare a contare solo i file .json5, non i flush dei
    // plugin. Se le istanze condividessero lo stato, quel veto cambierebbe
    // semantica senza che nessuno l'abbia chiesto.
    const a = createWriteQueue();
    const b = createWriteQueue();
    const p = a.enqueue('f', async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(a.pendingCount()).toBe(1);
    expect(b.pendingCount()).toBe(0);
    await p;
  });

  test('la stessa chiave in due code non si blocca', async () => {
    const a = createWriteQueue();
    const b = createWriteQueue();
    const ordine = [];
    await Promise.all([
      a.enqueue('f', async () => { await new Promise((r) => setTimeout(r, 20)); ordine.push('a'); }),
      b.enqueue('f', async () => { ordine.push('b'); }),
    ]);
    expect(ordine).toEqual(['b', 'a']);
  });
});
