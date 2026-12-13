/**
 * nodeVersionCheck — il Node **in esecuzione** × il floor che `package.json`
 * promette in `engines.node`.
 *
 * ─── PERCHÉ ESISTE, DATO CHE npm GIÀ AVVISA ──────────────────────────────────
 * npm avvisa eccome, ed è stato misurato: un `EBADENGINE` viene emesso per il
 * pacchetto radice, per ogni dipendenza e anche per i pacchetti self-contained
 * installati da `deps-sync` (verificato mettendo `node: ">=99.0.0"` in
 * `plugins/adminMedia` e lanciando `deps-sync --postinstall`: il warning arriva
 * verbatim). Questo modulo **non rileva nulla che npm non veda**, e va detto.
 *
 * Quello che aggiunge è di due nature diverse, e solo la seconda si ripaga:
 *
 *   1. In POSTINSTALL — un verdetto solo invece di N warning sparsi, stampato
 *      alla FINE (npm avvisa a metà output, fra centinaia di righe) e con parole
 *      azionabili al posto del formato generico di npm.
 *
 *   2. Al BOOT — qui npm **strutturalmente non può** arrivare. npm controlla il
 *      Node del momento dell'INSTALLAZIONE; il sito gira con il Node di quando
 *      si avvia `node index.js`, che può essere un altro: `nvm`, un'unit systemd
 *      con un `PATH` suo, un container. Il warning di npm è avvenuto settimane
 *      prima ed è fuori dallo scrollback. È il caso che questo modulo esiste per
 *      cogliere.
 *
 * ─── PERCHÉ AVVISA E NON BLOCCA ──────────────────────────────────────────────
 * Il gemello `core/sessionSecurity.js` è **fatale** su una chiave pubblica
 * perché servire un sito con l'autenticazione forgiabile è pericoloso. Qui no:
 * un Node sotto il floor è **non supportato**, non pericoloso. Può girare
 * benissimo. Bloccare l'avvio trasformerebbe un'installazione funzionante in una
 * morta al primo innalzamento del nostro stesso `engines` — e il boot graceful è
 * lo stile di casa (cfr. *Stati dei plugin*). Quindi: box forte, boot che
 * prosegue.
 *
 * Come `sessionSecurity`, questo modulo **non chiama `process.exit()`**:
 * classifica, stampa e ritorna il livello. Cosa farne lo decide il chiamante.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const semver = require('semver');

/** Larghezza del bordo, uguale agli altri box del progetto. */
const BORDO = '══════════════════════════════════════════════════════════';

/**
 * Classifica il Node in esecuzione rispetto al floor dichiarato.
 *
 * Tre livelli, ciascuno un FATTO verificabile — nessuna euristica:
 *   - `ok`          : il Node in esecuzione soddisfa `engines.node`.
 *   - `unsupported` : non lo soddisfa. Fatto, non stima.
 *   - `unknown`     : `engines.node` manca o non è interpretabile da semver.
 *                     Non è un `ok`: è un punto cieco, e tacerlo sarebbe peggio
 *                     che dichiararlo (stessa logica dei range illeggibili nel
 *                     censimento `tests/unit/engineFloorCensus.test.js`).
 *
 * @param {object} [options]
 * @param {string} [options.projectRoot] - radice da cui leggere package.json.
 * @param {string} [options.running] - versione in esecuzione (per i test).
 * @returns {{tier: 'ok'|'unsupported'|'unknown', running: string, range: string|null, floor: string|null, reason: string|null}}
 */
function classifyNodeVersion(options = {}) {
  const projectRoot = options.projectRoot || path.join(__dirname, '..');
  const running = (options.running || process.versions.node || '').replace(/^v/, '');

  let range = null;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
    range = (manifest.engines && manifest.engines.node) || null;
  } catch (err) {
    return { tier: 'unknown', running, range: null, floor: null, reason: `package.json non leggibile: ${err.message}` };
  }

  if (!range) {
    return { tier: 'unknown', running, range: null, floor: null, reason: 'package.json non dichiara engines.node' };
  }
  if (!semver.validRange(range)) {
    return { tier: 'unknown', running, range, floor: null, reason: `engines.node non interpretabile da semver: "${range}"` };
  }
  if (!semver.valid(running)) {
    return { tier: 'unknown', running, range, floor: null, reason: `versione di Node in esecuzione non interpretabile: "${running}"` };
  }

  const min = semver.minVersion(range);
  const floor = min ? min.version : null;

  if (semver.satisfies(running, range)) {
    return { tier: 'ok', running, range, floor, reason: null };
  }
  return {
    tier: 'unsupported',
    running,
    range,
    floor,
    reason: `Node ${running} non soddisfa engines.node "${range}"`,
  };
}

/** Impagina una riga del box. */
const riga = (testo = '') => (testo ? `[NODE]  ${testo}` : '[NODE]');

/**
 * Box per `unsupported`. Formatta soltanto: non stampa.
 * @returns {string}
 */
function formatUnsupportedBox(verdict, { contesto } = {}) {
  const dove = contesto === 'install'
    ? [
      'Cosa fare:',
      `  • aggiorna Node a una versione che soddisfi "${verdict.range}", poi`,
      '    rilancia `npm install`;',
      '  • e ricorda che questo controllo riguarda il Node con cui stai',
      '    INSTALLANDO. Il sito girerà con quello che avvia `node index.js`,',
      '    che può essere un altro (unit systemd, container, `nvm`): al primo',
      '    avvio un box come questo te lo dirà.',
    ]
    : [
      'Cosa fare:',
      `  • aggiorna Node a una versione che soddisfi "${verdict.range}";`,
      '  • e controlla con QUALE Node parte davvero il servizio: un\'unit',
      '    systemd, un container o un `nvm` possono usare un PATH diverso da',
      '    quello con cui hai installato. npm avvisa all\'INSTALLAZIONE; questo',
      '    box guarda il processo che sta servendo il sito adesso.',
    ];

  return [
    '',
    `[NODE] ${BORDO}`,
    riga(`⚠  Node ${verdict.running} è sotto la versione minima supportata`),
    `[NODE] ${BORDO}`,
    riga(`dichiarato in package.json → engines.node:  "${verdict.range}"`),
    riga(`minimo che ne deriva:                       ${verdict.floor}`),
    riga(`in esecuzione:                              ${verdict.running}`),
    riga(),
    riga('L\'avvio NON viene bloccato: un Node sotto il floor è non supportato,'),
    riga('non pericoloso, e potrebbe girare benissimo. Ma è una versione su cui'),
    riga('il progetto non gira i test — la suite e il CI coprono il floor e le'),
    riga('ultime 22.x/24.x — quindi i difetti che compaiono solo qui non hanno'),
    riga('alcun presidio.'),
    riga(),
    ...dove.map((l) => riga(l)),
    `[NODE] ${BORDO}`,
    '',
  ].join('\n');
}

/**
 * Box per `unknown`: è un difetto del progetto, non dell'utente, e il messaggio
 * lo dice invece di far pensare a una colpa di chi installa.
 * @returns {string}
 */
function formatUnknownBox(verdict) {
  return [
    '',
    `[NODE] ${BORDO}`,
    riga('⚠  Impossibile verificare la versione di Node richiesta'),
    `[NODE] ${BORDO}`,
    riga(verdict.reason),
    riga(`in esecuzione: ${verdict.running || '(sconosciuta)'}`),
    riga(),
    riga('Non è un problema della tua installazione: è il progetto che non'),
    riga('dichiara un `engines.node` utilizzabile. Il controllo è quindi'),
    riga('INATTIVO — dichiarato qui invece di passare in silenzio, perché un'),
    riga('controllo che non può verificare non è un controllo superato.'),
    `[NODE] ${BORDO}`,
    '',
  ].join('\n');
}

/**
 * Classifica, stampa il box se serve, e ritorna il livello.
 *
 * **Non chiama `process.exit()`** — come `sessionSecurity.checkSessionKeys()`.
 * Il chiamante decide: `index.js` prosegue (boot graceful), `deps-sync` esce
 * comunque 0 (contratto del postinstall: non far mai fallire `npm install`).
 *
 * @param {object} [options]
 * @param {'install'|'boot'} [options.contesto='boot'] - cambia solo il consiglio finale.
 * @param {string} [options.projectRoot]
 * @param {string} [options.running]
 * @returns {'ok'|'unsupported'|'unknown'}
 */
function checkNodeVersion(options = {}) {
  const verdict = classifyNodeVersion(options);

  if (verdict.tier === 'unsupported') {
    console.warn(formatUnsupportedBox(verdict, { contesto: options.contesto || 'boot' }));
  } else if (verdict.tier === 'unknown') {
    console.warn(formatUnknownBox(verdict));
  }
  // `ok` non stampa nulla: un boot sano resta silenzioso (come gli altri gate).

  return verdict.tier;
}

module.exports = {
  classifyNodeVersion,
  checkNodeVersion,
  formatUnsupportedBox,
  formatUnknownBox,
};
