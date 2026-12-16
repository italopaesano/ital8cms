/**
 * `shutdownPlugin()` ferma i propri timer — l'invariante che mancava.
 *
 * ⚠ IL BUCO, trovato per MUTAZIONE rispondendo alla domanda « tutti i difetti
 * corretti hanno il loro test? ». La risposta era **no**: togliendo lo stop dei
 * timer da `shutdownPlugin()`, i 1066 test di `sentinel` restavano verdi.
 *
 * ─── PERCHÉ L'INVARIANTE CONTA ──────────────────────────────────────────────
 * `sweepTimer` e `censusSaveTimer` girano per conto loro. Lasciarli vivi mentre
 * si salva significa che possono modificare lo stato **dopo** il salvataggio
 * finale — e quella modifica andrebbe persa, con l'aggravante di risultare
 * « salvata ». Non dà errore: dà un dato che non c'è più.
 *
 * ─── PERCHÉ UN TEST STRUTTURALE ─────────────────────────────────────────────
 * I timer sono variabili di modulo, non raggiungibili da fuori senza avviare
 * l'intero plugin (che richiede config, data dir, e un'app Koa). Qui si verifica
 * l'INVARIANTE sul codice: ogni timer che il plugin crea con `setInterval` viene
 * fermato nel percorso di chiusura. Ancorato al gesto (`setInterval` su una
 * variabile di modulo), non al nome del timer — un timer nuovo lo eredita.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const MAIN = path.join(__dirname, '..', '..', 'main.js');

/** Il sorgente senza commenti: si guarda il codice, non la prosa. */
function codice() {
  return fs.readFileSync(MAIN, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, (b) => b.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((r) => r.replace(/\/\/.*$/, ''))
    .join('\n');
}

describe('sentinel — la chiusura ferma tutti i timer che il plugin crea', () => {
  test('ogni timer di modulo assegnato con setInterval viene fermato', () => {
    const sorgente = codice();

    // I timer: `<nome> = setInterval(` su una variabile dichiarata a livello di
    // modulo (`let <nome> = null;`).
    const creati = new Set();
    for (const m of sorgente.matchAll(/^\s*(\w+)\s*=\s*setInterval\s*\(/gm)) creati.add(m[1]);

    // La guardia della guardia: se la scansione non trovasse nulla, il test
    // passerebbe su un insieme vuoto dichiarandosi verde.
    expect(creati.size).toBeGreaterThan(0);

    // Ogni timer dev'essere dichiarato a livello di modulo e fermato con
    // clearInterval da qualche parte nel file.
    const nonFermati = [];
    for (const nome of creati) {
      const dichiarato = new RegExp(`^let\\s+${nome}\\s*=`, 'm').test(sorgente);
      const fermato = new RegExp(`clearInterval\\s*\\(\\s*${nome}\\s*\\)`).test(sorgente);
      if (dichiarato && !fermato) nonFermati.push(nome);
    }

    if (nonFermati.length > 0) {
      throw new Error(
        `${nonFermati.length} timer creato/i e mai fermato/i: ${nonFermati.join(', ')}.\n`
        + `  file: plugins/sentinel/main.js\n\n`
        + `  Un timer vivo durante la chiusura può modificare lo stato DOPO il\n`
        + `  salvataggio finale, e quella modifica va persa risultando « salvata ».\n`
        + `  Va fermato in persistAll(), che è il corpo di shutdownPlugin().`
      );
    }
  });

  test('i timer vengono fermati nel percorso di CHIUSURA, non altrove', () => {
    // Un `clearInterval` che stia solo in `reloadConfig()` non protegge lo
    // spegnimento: l'invariante è che la chiusura li fermi.
    const sorgente = codice();
    const inizio = sorgente.indexOf('async function persistAll');
    expect(inizio).toBeGreaterThan(-1);

    let g = 0;
    const p0 = sorgente.indexOf('{', inizio);
    let p1 = p0;
    for (; p1 < sorgente.length; p1 += 1) {
      if (sorgente[p1] === '{') g += 1;
      else if (sorgente[p1] === '}') { g -= 1; if (g === 0) break; }
    }
    const corpo = sorgente.slice(p0, p1 + 1);

    // Guardia: il corpo estratto dev'essere plausibile.
    expect(corpo.length).toBeGreaterThan(200);

    for (const nome of ['sweepTimer', 'censusSaveTimer']) {
      expect(corpo).toMatch(new RegExp(`clearInterval\\s*\\(\\s*${nome}\\s*\\)`));
    }
  });

  test('persistAll() attende la chiusura del log, non solo il suo flush', () => {
    // ⚠ `SentinelLog.shutdown()` era rimasta SENZA CHIAMANTI mentre il suo JSDoc
    // dichiarava di essere chiamata dal plugin: una promessa scritta che il codice
    // non manteneva. `shutdown()` ferma anche il timer di flush del log, cosa che
    // `flush()` da sola non fa.
    const sorgente = codice();
    expect(sorgente).toMatch(/await\s+sentinelLog\.shutdown\(\)/);
  });
});
