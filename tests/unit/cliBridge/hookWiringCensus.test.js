// Questo file segue lo standard del progetto ital8cms
'use strict';

/**
 * CENSIMENTO del cablaggio degli hook del control plane.
 *
 * PERCHÉ ESISTE — un difetto MISURATO, non immaginato
 * ---------------------------------------------------
 * Il cablaggio di un hook del cliBridge ha **tre** punti, in tre file diversi:
 *
 *   1. `index.js`                 passa la funzione a `cliBridge.start(conf, {...})`
 *   2. `core/cliBridge/server.js` la INOLTRA a `makeDispatcher({...})` — e lo fa
 *                                 da un ELENCO ESPLICITO, non con uno spread
 *   3. `core/cliBridge/handlers.js` la usa
 *
 * Aggiungendo il verbo `idle` il punto 2 è stato dimenticato. Il sintomo non
 * somigliava affatto alla causa: il comando rispondeva « hook assente », che si
 * legge come « il plugin non è caricato » — mentre il plugin era caricato, aveva
 * annunciato il proprio verdetto al boot, e la funzione era regolarmente passata
 * da index.js. Il tempo perso non è stato nella correzione, che è una riga, ma
 * nel non sapere dove guardare.
 *
 * PERCHÉ UN CENSIMENTO E NON UN TEST DI COMPORTAMENTO
 * ---------------------------------------------------
 * Un test del verbo `idle` presidia *quel* verbo: oggi è verde, e resterà verde
 * il giorno che qualcuno aggiunge il settimo hook dimenticando la stessa riga.
 * La domanda che individua la classe è « perché questo hook e non i suoi
 * fratelli? » — e la risposta è: nessuna ragione, sono tutti esposti allo stesso
 * errore, perché la lista di inoltro è compilata a mano.
 *
 * Questo censimento diventa rosso quando compare un hook che NESSUNO ha
 * classificato, e lo nomina.
 */

const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = path.resolve(__dirname, '../../..');
const INDEX_PATH = path.join(PROJECT_ROOT, 'index.js');
const SERVER_PATH = path.join(PROJECT_ROOT, 'core', 'cliBridge', 'server.js');

/**
 * Opzioni che `server.js` consuma per sé e che NON devono comparire nell'inoltro
 * al dispatcher. Ogni esenzione porta la sua ragione: senza, questa lista
 * marcisce e il censimento degenera in un elenco che nessuno aggiorna.
 */
const ESENTI_DALL_INOLTRO = {
  // (vuota al momento della scrittura: tutte le opzioni passate da index.js
  // vengono inoltrate. Se un domani un'opzione serve solo al trasporto — un
  // parametro del socket, per esempio — va elencata qui con il perché.)
};

/**
 * Estrae le chiavi di primo livello di un oggetto letterale, partendo da
 * un'ancora e bilanciando le graffe.
 *
 * Ancorato alla STRUTTURA (la graffa che si apre dopo l'ancora) e non alla
 * grafia delle singole righe: un presidio inchiodato al nome di un argomento
 * cade su una correzione corretta, ed è già successo in questo progetto.
 */
function chiaviDellOggettoDopo(sorgente, ancora) {
  const inizio = sorgente.indexOf(ancora);
  if (inizio === -1) {
    throw new Error(
      `ancora non trovata: ${JSON.stringify(ancora)}\n` +
      'Il censimento del cablaggio è ancorato a questa chiamata. Se è stata ' +
      'rinominata o spostata, aggiorna l\'ancora — NON disattivare il test: ' +
      'è l\'unico punto che verifica che gli hook arrivino al dispatcher.'
    );
  }

  const apertura = sorgente.indexOf('{', inizio + ancora.length - 1);
  let profondita = 0;
  let fine = -1;
  for (let i = apertura; i < sorgente.length; i += 1) {
    if (sorgente[i] === '{') profondita += 1;
    else if (sorgente[i] === '}') {
      profondita -= 1;
      if (profondita === 0) { fine = i; break; }
    }
  }
  if (fine === -1) throw new Error(`graffe non bilanciate dopo ${JSON.stringify(ancora)}`);

  const corpo = sorgente.slice(apertura + 1, fine);

  // Solo le chiavi di PRIMO livello: si ignora ciò che sta dentro graffe
  // annidate (il corpo di una funzione, un oggetto di secondo livello).
  const chiavi = [];
  let annidamento = 0;
  for (const riga of corpo.split('\n')) {
    const senzaCommento = riga.replace(/\/\/.*$/, '');
    if (annidamento === 0) {
      // Rientro QUALUNQUE: la chiamata di index.js è a livello di modulo (due
      // spazi), quella di server.js dentro una funzione (quattro). Ancorarsi al
      // numero di spazi faceva fallire il censimento su un cablaggio corretto —
      // l'invariante è la PROFONDITÀ DI ANNIDAMENTO, già contata sopra, non la
      // colonna in cui la chiave capita.
      // Due forme, entrambe valide e entrambe usate in questi due file:
      //   `chiave: valore,`  (esplicita)   e   `chiave,`  (shorthand).
      // Pretendere i due punti produceva un FALSO POSITIVO su `ital8Conf,` e
      // `projectRoot,` di server.js — e un censimento che accusa un cablaggio
      // corretto è un censimento che si finisce per disattivare.
      const esplicita = /^\s+([A-Za-z_$][\w$]*)\s*:/.exec(senzaCommento);
      const shorthand = /^\s+([A-Za-z_$][\w$]*)\s*,\s*$/.exec(senzaCommento);
      if (esplicita) chiavi.push(esplicita[1]);
      else if (shorthand) chiavi.push(shorthand[1]);
    }
    annidamento += (senzaCommento.match(/[{([]/g) || []).length;
    annidamento -= (senzaCommento.match(/[})\]]/g) || []).length;
    if (annidamento < 0) annidamento = 0;
  }
  return chiavi;
}

describe('censimento — ogni hook passato al cliBridge arriva al dispatcher', () => {
  const passateDaIndex = chiaviDellOggettoDopo(
    fs.readFileSync(INDEX_PATH, 'utf8'),
    'cliBridge.start(ital8Conf, {'
  );
  const inoltrateDalServer = chiaviDellOggettoDopo(
    fs.readFileSync(SERVER_PATH, 'utf8'),
    'makeDispatcher({'
  );

  test('index.js passa almeno gli hook noti (l\'estrazione funziona)', () => {
    // Se l'estrazione si rompesse, il censimento diventerebbe un test vuoto che
    // passa sempre: questa prova lo impedisce.
    expect(passateDaIndex).toContain('requestRestart');
    expect(passateDaIndex).toContain('testSentinelRequest');
    expect(passateDaIndex).toContain('idleVerdict');
    expect(passateDaIndex.length).toBeGreaterThanOrEqual(10);
  });

  test('NESSUN hook si perde fra index.js e il dispatcher', () => {
    const perse = passateDaIndex.filter(
      (chiave) => !inoltrateDalServer.includes(chiave) && !(chiave in ESENTI_DALL_INOLTRO)
    );

    if (perse.length > 0) {
      throw new Error(
        'hook passati da index.js e MAI inoltrati al dispatcher: ' + perse.join(', ') + '\n' +
        '\n  Un hook che non arriva al dispatcher è morto in silenzio: il comando che lo usa\n' +
        '  risponderà « hook assente », che si legge come « il plugin non è caricato ».\n' +
        '  È già costato una diagnosi sbagliata (vedi l\'intestazione di questo file).\n' +
        '\n  Correzione: aggiungi `' + perse[0] + ': options.' + perse[0] + ',` nella chiamata\n' +
        '  makeDispatcher({...}) di core/cliBridge/server.js.\n' +
        '  Se invece quell\'opzione serve solo al trasporto, dichiarala in\n' +
        '  ESENTI_DALL_INOLTRO con la sua ragione.\n' +
        '\n  passate da index.js:   ' + passateDaIndex.join(', ') +
        '\n  inoltrate dal server:  ' + inoltrateDalServer.join(', ')
      );
    }
  });

  test('ogni comando noto ha un ramo nel dispatcher', () => {
    // Secondo fronte della stessa classe: un comando nell'elenco KNOWN_COMMANDS
    // senza un `case` corrispondente risponderebbe « comando sconosciuto ».
    const { KNOWN_COMMANDS } = require('../../../core/cliBridge/handlers');
    const sorgente = fs.readFileSync(
      path.join(PROJECT_ROOT, 'core', 'cliBridge', 'handlers.js'), 'utf8'
    );
    const senzaRamo = KNOWN_COMMANDS.filter((c) => !sorgente.includes(`case '${c}':`));
    if (senzaRamo.length > 0) {
      throw new Error(
        'comandi dichiarati in KNOWN_COMMANDS ma senza `case` nel dispatcher: ' +
        senzaRamo.join(', ') + '\n  risponderebbero « comando sconosciuto » a chi li invoca.'
      );
    }
  });
});
