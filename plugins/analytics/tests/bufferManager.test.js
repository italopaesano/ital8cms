/**
 * bufferManager — gli invarianti del flush asincrono (fase 2 dello shutdown).
 *
 * ⚠ QUESTO FILE NON ESISTEVA. `analytics` aveva test per `fileManager` ma non per
 * il buffer, ed è un buco **preesistente** alla fase 2: la classe che scrive su
 * disco a ogni intervallo non aveva alcun presidio proprio.
 *
 * Il buco è emerso rispondendo alla domanda « tutti i difetti corretti hanno il
 * loro test di salvaguardia? ». La risposta era **no**, e l'ha dimostrato la
 * MUTAZIONE: togliendo la barriera da `flush()`, i 25 test di `analytics`
 * restavano verdi.
 *
 * Gli invarianti qui sotto valgono identici per tutti e quattro i plugin migrati
 * — `analytics`, `rateLimiter`, `sentinel`, `urlRedirect` — ed erano presidiati a
 * macchia di leopardo.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const BufferManager = require('../lib/bufferManager');

let dataDir;
const creati = [];

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an-buffer-'));
  creati.push(dataDir);
});

afterAll(() => {
  for (const d of creati) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* best effort */ }
  }
});

/** Le righe JSONL scritte, da tutti i file della cartella. */
function righeScritte() {
  const out = [];
  for (const nome of fs.readdirSync(dataDir)) {
    if (!nome.endsWith('.jsonl')) continue;
    for (const riga of fs.readFileSync(path.join(dataDir, nome), 'utf8').split('\n')) {
      if (riga.trim()) out.push(JSON.parse(riga));
    }
  }
  return out;
}

describe('bufferManager — flush asincrono', () => {
  test('flush() ATTENDE davvero la scrittura', async () => {
    const bm = new BufferManager(dataDir, { flushIntervalSeconds: 60, rotationMode: 'monthly' });
    bm.init();
    for (let i = 0; i < 5; i++) bm.push({ n: i, path: '/p' + i });

    await bm.flush();

    // Nessuna attesa aggiuntiva: se flush() ritorna, i byte ci sono.
    expect(righeScritte().length).toBe(5);
    await bm.shutdown();
  });

  test('flush() è una BARRIERA: col buffer vuoto attende il flush in volo', async () => {
    // ⚠ L'INVARIANTE CHE MANCAVA. `flush()` che trova il buffer vuoto non ha nulla
    // di nuovo da scrivere — ma un flush precedente può essere ancora in volo.
    // Ritornando subito, `shutdown()` e `flushNow()` non garantiscono niente, e
    // chi rilegge i file (la dashboard di adminAnalytics) trova lo stato di PRIMA.
    const bm = new BufferManager(dataDir, { flushIntervalSeconds: 60, rotationMode: 'monthly' });
    bm.init();
    for (let i = 0; i < 8; i++) bm.push({ n: i });

    bm.flush();            // accodato, NON atteso
    await bm.flush();      // buffer vuoto: deve attendere quello di prima

    expect(righeScritte().length).toBe(8);
    await bm.shutdown();
  });

  test('shutdown() garantisce che tutto sia su disco quando ritorna', async () => {
    const bm = new BufferManager(dataDir, { flushIntervalSeconds: 60, rotationMode: 'monthly' });
    bm.init();
    for (let i = 0; i < 12; i++) bm.push({ n: i });

    await bm.shutdown();

    expect(righeScritte().length).toBe(12);
  });

  test('shutdown() ferma il timer di flush', async () => {
    // Un timer vivo dopo la chiusura può scrivere DOPO il flush finale, e quella
    // scrittura nessuno l'attende.
    const bm = new BufferManager(dataDir, { flushIntervalSeconds: 1, rotationMode: 'monthly' });
    bm.init();
    expect(bm.flushTimer).not.toBeNull();

    await bm.shutdown();
    expect(bm.flushTimer).toBeNull();
  });

  test('con intervallo 0 ogni evento finisce su disco, senza perderne', async () => {
    const bm = new BufferManager(dataDir, { flushIntervalSeconds: 0, rotationMode: 'monthly' });
    bm.init();
    for (let i = 0; i < 30; i++) bm.push({ n: i });

    await bm.flush();   // barriera: attende anche i flush fire-and-forget di push()

    const numeri = righeScritte().map((e) => e.n).sort((a, b) => a - b);
    expect(numeri).toEqual(Array.from({ length: 30 }, (_, i) => i));
    await bm.shutdown();
  });

  test('il buffer si svuota anche quando la scrittura fallisce', async () => {
    // Fail-soft DICHIARATO, e diverso da `rateLimiter`/`urlRedirect`, che invece
    // riprovano: qui gli eventi si perdono e la memoria no. Un buffer che ricresce
    // a ogni tentativo fallito farebbe cadere il processo proprio mentre il disco
    // è già in difficoltà. La differenza è una scelta, ed è presidiata qui.
    const bm = new BufferManager(dataDir, { flushIntervalSeconds: 60, rotationMode: 'monthly' });
    bm.init();
    for (let i = 0; i < 5; i++) bm.push({ n: i });

    const vero = fs.promises.appendFile;
    fs.promises.appendFile = async () => { throw new Error('EROFS'); };
    const err = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await bm.flush();
    } finally {
      fs.promises.appendFile = vero;
      err.mockRestore();
    }

    expect(bm.size()).toBe(0);
    await bm.shutdown();
  });
});
