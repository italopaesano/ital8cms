/**
 * L'append concorrente: che cosa la coda di scrittura garantisce davvero
 * (fase 2 dello shutdown, v3.71.0).
 *
 * ⚠ CORREZIONE DI UNA MIA AFFERMAZIONE SBAGLIATA, messa a verbale perché è la
 * ragione per cui questo file esiste nella forma che ha. La prima stesura
 * giustificava la coda dicendo che senza di essa due append avrebbero prodotto
 * **righe spezzate**. **Non è vero, ed è stata la MUTAZIONE a dirlo**: rimossa la
 * coda, il test restava verde.
 *
 * Il motivo è scritto nel codice da prima di questo intervento, e non l'avevo
 * letto con abbastanza attenzione: `MAX_ATOMIC_WRITE_BYTES = 4096` **è** `PIPE_BUF`
 * di Linux, e sotto quella soglia una `write` in `O_APPEND` è **atomica** — anche
 * asincrona. Il chunking esiste proprio per restare sotto quel tetto. Nessuna riga
 * può spezzarsi, con o senza coda.
 *
 * ─── CHE COSA LA CODA GARANTISCE DAVVERO ────────────────────────────────────
 * Due cose, entrambe verificate qui sotto:
 *
 *   1. **I chunk di uno stesso flush restano CONTIGUI.** Senza coda, un flush che
 *      emette più chunk può vederli intercalati con quelli di un altro: le righe
 *      restano leggibili, ma l'ordine cronologico del file si mescola. Su un
 *      registro che serve a ricostruire un attacco, leggere gli eventi
 *      nell'ordine in cui sono avvenuti ha un valore.
 *   2. **`flush()` è una BARRIERA.** Questo sì era un difetto vero, trovato e
 *      misurato durante la fase 2: `flush()` che non trovava nulla da scrivere
 *      ritornava subito, **scavalcando** un flush già accodato — e `shutdown()`,
 *      che passa di lì, non garantiva nulla.
 *
 * ─── PERCHÉ UN TEST SUL FILE VERO ───────────────────────────────────────────
 * Un mock di `appendFile` non direbbe nulla: la domanda non è « la funzione è
 * stata chiamata », è « che cosa c'è nel file ».
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { SentinelLog } = require('../../lib/sentinelLog');

let dataDir;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-atomicity-'));
});

afterEach(() => {
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

/** Tutte le righe scritte, da tutti i file di log della cartella. */
function righeScritte() {
  const out = [];
  for (const nome of fs.readdirSync(dataDir)) {
    if (!nome.endsWith('.jsonl')) continue;
    const testo = fs.readFileSync(path.join(dataDir, nome), 'utf8');
    for (const riga of testo.split('\n')) {
      if (riga.trim().length > 0) out.push(riga);
    }
  }
  return out;
}

describe('sentinelLog — i chunk di uno stesso flush restano contigui', () => {
  test('due flush concorrenti non si intercalano', async () => {
    const log = new SentinelLog(dataDir, { flushIntervalSeconds: 60 }, {});
    log.init();

    // Eventi abbastanza grandi da superare il tetto atomico e produrre PIÙ chunk
    // per flush: è la condizione in cui l'intercalamento può accadere.
    const grande = 'x'.repeat(300);
    for (let i = 0; i < 60; i++) log.append({ n: i, ruleName: 'php-probe', ua: grande });

    const primo = log.flush();
    // Il secondo gruppo entra mentre il primo è ancora in volo.
    for (let i = 60; i < 120; i++) log.append({ n: i, ruleName: 'php-probe', ua: grande });
    const secondo = log.flush();

    await Promise.all([primo, secondo]);
    await log.shutdown();

    const righe = righeScritte();
    expect(righe.length).toBe(120);

    // Ogni riga resta comunque un JSON valido — e lo sarebbe anche SENZA la coda,
    // perché sotto PIPE_BUF la write in O_APPEND è atomica. Si verifica lo stesso:
    // è la premessa su cui poggia tutto il resto.
    const numeri = righe.map((r) => JSON.parse(r).n);
    expect(new Set(numeri).size).toBe(120);

    // ⚠ L'INVARIANTE CHE LA CODA GARANTISCE: i due gruppi non si mescolano. Il
    // primo flush (0..59) deve stare TUTTO prima del secondo (60..119). Senza
    // coda i chunk si intercalano e questo controllo fallisce.
    const primoGruppo = numeri.slice(0, 60);
    const secondoGruppo = numeri.slice(60);
    const fuoriPosto = primoGruppo.filter((n) => n >= 60).length
      + secondoGruppo.filter((n) => n < 60).length;

    if (fuoriPosto > 0) {
      throw new Error(
        `${fuoriPosto} evento/i fuori posto: i chunk di due flush si sono\n`
        + `INTERCALATI. La coda di scrittura (core/writeQueue.js) deve tenere tutti\n`
        + `i chunk di un flush nello stesso turno, così il file conserva l'ordine\n`
        + `cronologico degli eventi.\n\n`
        + `  ordine letto: ${numeri.slice(0, 12).join(', ')}…\n`
        + `  atteso:       0..59 (primo flush), poi 60..119 (secondo)`
      );
    }
  });

  test('cinque flush concorrenti restano in ordine di flush', async () => {
    const log = new SentinelLog(dataDir, { flushIntervalSeconds: 60 }, {});
    log.init();

    const grande = 'y'.repeat(400);
    const flush = [];
    for (let giro = 0; giro < 5; giro++) {
      for (let i = 0; i < 40; i++) log.append({ n: giro * 40 + i, ruleName: 'scanner', ua: grande });
      flush.push(log.flush());
    }
    await Promise.all(flush);
    await log.shutdown();

    const numeri = righeScritte().map((r) => JSON.parse(r).n);
    expect(numeri.length).toBe(200);
    // Con la coda l'ordine è esattamente quello di accodamento.
    expect(numeri).toEqual(Array.from({ length: 200 }, (_, i) => i));
  });
});

describe('sentinelLog — flush() è una BARRIERA, non un no-op', () => {
  test('con il buffer vuoto attende comunque il flush in volo', async () => {
    // ⚠ IL DIFETTO, trovato durante la fase 2 e misurato: `flush()` che trovava
    // nulla da scrivere ritornava subito, **scavalcando** un flush già accodato.
    // Chi rileggeva il file subito dopo trovava lo stato di PRIMA — e
    // `shutdown()`, che passa di lì, non garantiva nulla.
    const log = new SentinelLog(dataDir, { flushIntervalSeconds: 60 }, {});
    log.init();

    for (let i = 0; i < 20; i++) log.append({ n: i, ruleName: 'php-probe' });

    log.flush();                 // accodato, NON atteso
    await log.flush();           // buffer vuoto: deve attendere quello di prima

    expect(righeScritte().length).toBe(20);
    await log.shutdown();
  });

  test('shutdown() garantisce che tutto sia su disco quando ritorna', async () => {
    const log = new SentinelLog(dataDir, { flushIntervalSeconds: 60 }, {});
    log.init();
    for (let i = 0; i < 30; i++) log.append({ n: i, ruleName: 'php-probe' });

    await log.shutdown();

    // Nessuna attesa aggiuntiva: se shutdown() ritorna, il file c'è.
    expect(righeScritte().length).toBe(30);
  });
});
