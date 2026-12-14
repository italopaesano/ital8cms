/**
 * engineGate — checks a plugin's `dbEngines` declaration against the live engine.
 *
 * PERCHÉ ESISTE (SPEC.it.md §6). Un plugin dichiara in `pluginConfig.json5` i
 * motori su cui è TESTATO:
 *
 *   "dbEngines": ["sqlite", "postgresql"]
 *
 * Questo modulo risponde a una domanda sola — « questo plugin può lavorare con il
 * database che questa installazione ha? » — e, quando la risposta è no, produce
 * il MESSAGGIO che lo spiega.
 *
 * I due esiti seguono il comportamento che il CMS ha già: niente di nuovo da
 * inventare. Un plugin che non passa è `incomplete`, i suoi dipendenti cascata, un
 * box al boot riepiloga, e IL BOOT PROSEGUE (boot graceful). Un `essentialPlugin`
 * resta fatale — ma quella decisione non è di questo modulo.
 *
 * MODULO PURO: nessun I/O, nessuna connessione, nessuno stato. Il che lo rende
 * eseguibile anche OFFLINE, come il censimento dei test richiede.
 *
 * ⚠ OGNI messaggio porta con sé l'EVIDENZA — il motore che c'è, quelli che il
 * plugin dichiara, il valore non riconosciuto. È il principio 2 del Metodo dei
 * presidi: « un fallimento che non spiega sé stesso costa più del difetto ».
 */

'use strict';

const { ENGINES } = require('./spaceResolver');

/** Esiti possibili della verifica. Elenco chiuso. */
const VERDICT = Object.freeze({
  OK: 'ok',                         // il plugin può lavorare con questo motore
  ENGINE_NOT_SUPPORTED: 'engine-not-supported',   // dichiara motori, non questo
  NO_DECLARATION: 'no-declaration', // non dichiara nulla: non usa il database
  INVALID_DECLARATION: 'invalid-declaration',     // la dichiarazione è malformata
  UNKNOWN_ENGINE: 'unknown-engine', // dichiara un motore che non esiste
});

/**
 * Valida la FORMA di una dichiarazione `dbEngines`, senza confrontarla con
 * nulla. Separata dal confronto di proposito: il censimento dei test deve poter
 * verificare la forma di OGNI plugin del repository senza che un database esista.
 *
 * @param {*} declared - il valore di `dbEngines` così com'è nel config
 * @returns {{ok: true, engines: string[]}
 *          |{ok: false, verdict: string, message: string}}
 */
function validateDeclaration(declared) {
  if (declared === undefined || declared === null) {
    return { ok: true, engines: [] };   // assente = il plugin non usa il database
  }

  if (!Array.isArray(declared)) {
    return {
      ok: false,
      verdict: VERDICT.INVALID_DECLARATION,
      message: `dbEngines deve essere un array, trovato: ${typeof declared}`,
    };
  }

  if (declared.length === 0) {
    return {
      ok: false,
      verdict: VERDICT.INVALID_DECLARATION,
      message: 'dbEngines è un array vuoto: dichiara almeno un motore, '
        + 'oppure ometti la chiave se il plugin non usa il database',
    };
  }

  const unknown = declared.filter((e) => !ENGINES.includes(e));
  if (unknown.length > 0) {
    return {
      ok: false,
      verdict: VERDICT.UNKNOWN_ENGINE,
      message: `dbEngines contiene ${unknown.length === 1 ? 'un motore' : 'motori'} `
        + `che dbApi non conosce: ${unknown.map((e) => JSON.stringify(e)).join(', ')} `
        + `— i motori supportati sono: ${ENGINES.join(', ')}`,
    };
  }

  const duplicates = declared.filter((e, i) => declared.indexOf(e) !== i);
  if (duplicates.length > 0) {
    return {
      ok: false,
      verdict: VERDICT.INVALID_DECLARATION,
      message: `dbEngines contiene duplicati: ${[...new Set(duplicates)].join(', ')}`,
    };
  }

  return { ok: true, engines: declared };
}

/**
 * Verifica un plugin contro il motore attivo.
 *
 * @param {object} params
 * @param {string} params.pluginName    - per i messaggi
 * @param {*}      params.declared      - il valore di `dbEngines` dal config
 * @param {string|null} params.selectedEngine - il motore configurato, o null se
 *   nessun motore è utilizzabile (che SPEC §6 dichiara stato LECITO)
 * @returns {{verdict: string, ok: boolean, message: string|null, engines: string[]}}
 */
function checkPlugin({ pluginName, declared, selectedEngine }) {
  const form = validateDeclaration(declared);

  if (!form.ok) {
    return {
      verdict: form.verdict,
      ok: false,
      engines: [],
      message: `[dbApi] il plugin "${pluginName}" ha una dichiarazione dbEngines `
        + `non valida: ${form.message}`,
    };
  }

  // Nessuna dichiarazione = il plugin non usa il database. Non è un errore ed è
  // il caso della stragrande maggioranza dei plugin del CMS.
  if (form.engines.length === 0) {
    return { verdict: VERDICT.NO_DECLARATION, ok: true, engines: [], message: null };
  }

  // Nessun motore utilizzabile: stato LECITO (SPEC §6). Il plugin che ha bisogno
  // del database resta fermo, il sito funziona. Il messaggio deve dire ENTRAMBE
  // le cose, altrimenti chi legge pensa a un guasto.
  if (!selectedEngine) {
    return {
      verdict: VERDICT.ENGINE_NOT_SUPPORTED,
      ok: false,
      engines: form.engines,
      message: `[dbApi] il plugin "${pluginName}" richiede un database `
        + `(${form.engines.join(' o ')}), ma nessun motore è utilizzabile in questa `
        + 'installazione. Non è un guasto: il CMS non richiede alcun database. '
        + 'Il plugin resta incomplete finché un motore non è configurato.',
    };
  }

  if (!form.engines.includes(selectedEngine)) {
    return {
      verdict: VERDICT.ENGINE_NOT_SUPPORTED,
      ok: false,
      engines: form.engines,
      message: `[dbApi] il plugin "${pluginName}" non supporta il motore attivo: `
        + `questa installazione usa "${selectedEngine}", il plugin dichiara `
        + `${form.engines.map((e) => `"${e}"`).join(', ')}`,
    };
  }

  return { verdict: VERDICT.OK, ok: true, engines: form.engines, message: null };
}

/**
 * Verifica un insieme di plugin in un colpo solo e separa gli esiti, pronta per
 * il box di boot.
 *
 * @param {Array<{pluginName: string, declared: *}>} plugins
 * @param {string|null} selectedEngine
 * @returns {{passed: string[], blocked: Array<{pluginName, verdict, message}>}}
 */
function checkAll(plugins, selectedEngine) {
  const passed = [];
  const blocked = [];
  for (const { pluginName, declared } of plugins) {
    const result = checkPlugin({ pluginName, declared, selectedEngine });
    if (result.ok) passed.push(pluginName);
    else blocked.push({ pluginName, verdict: result.verdict, message: result.message });
  }
  return { passed, blocked };
}

module.exports = { VERDICT, validateDeclaration, checkPlugin, checkAll };
