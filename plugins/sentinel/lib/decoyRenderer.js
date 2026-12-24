/**
 * decoyRenderer.js
 *
 * Serve i contenuti fittizi: file preparati che prendono il posto di un errore,
 * per far credere a chi bussa di aver trovato quello che cercava.
 *
 * ─── PERCHE UN DECOY VALE PIU DI UN 404 ───────────────────────────────────────
 * Uno scanner chiede `/wp-login.php`. Un 404 gli dice «non è WordPress» e lui
 * passa oltre: gli è costato zero. Un 403 gli dice «non è WordPress **e c'è un
 * filtro**», cioè gli regala un'informazione. Un decoy gli dice «è WordPress», e
 * lui spende minuti a lanciare exploit contro un sito che PHP non lo esegue
 * nemmeno.
 *
 * Il valore è asimmetrico: a te costa un file statico, a lui costa tempo reale.
 * E soprattutto **avvelena i suoi dati**: molti scanner alimentano database di
 * bersagli, e da qui in poi il tuo sito è catalogato male.
 *
 * ─── FUORI DALLA PIPELINE DI RENDERING, PER DUE RAGIONI ───────────────────────
 * I decoy NON passano da EJS né dai partial del tema.
 *   1. Non si espone il motore di template a un percorso raggiungibile da
 *      traffico ostile.
 *   2. Il markup del tema renderebbe il decoy riconoscibile a colpo d'occhio —
 *      un finto WordPress con l'header del tuo sito non inganna nessuno.
 *
 * ─── DUE CARTELLE, PRECEDENZA A QUELLA DELL'UTENTE ────────────────────────────
 *   decoys/default/  forniti col plugin, VERSIONATI: un aggiornamento li sovrascrive
 *   /data/sentinel/decoys/   i tuoi, MAI toccati (decoys/data/ prima dello spostamento)
 * Per personalizzare un decoy fornito basta copiarlo fra i tuoi con lo stesso
 * nome. È la stessa simmetria di `x.default.json5` ↔ `x.json5`.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const getPluginDataFolder = require('../../../core/pluginDataFolder');

const DECOY_DIR = 'decoys';
const USER_SUBDIR = 'data';
const SHIPPED_SUBDIR = 'default';

/**
 * Tipo di contenuto dedotto dall'estensione del file di decoy.
 *
 * Conta per la credibilità: un finto `.env` servito come `text/html` verrebbe
 * reso dal browser come pagina e non somiglierebbe più a un file di
 * configurazione trafugato.
 */
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

/**
 * Stringa casuale per i segnaposto di riempimento.
 *
 * `Math.random` basta: questi valori servono a far sembrare vive due risposte
 * diverse, non a essere imprevedibili. I token canary — quelli che devono
 * resistere a un tentativo di indovinarli — nascono invece da
 * `crypto.randomBytes` in `canaryRegistry.js`.
 */
function randomString(length) {
  let out = '';
  while (out.length < length) out += Math.random().toString(36).slice(2);
  return out.slice(0, length);
}

/** Escape HTML minimale, per i segnaposto riflessi dentro un decoy HTML. */
function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Escape per una stringa JSON: virgolette, backslash e caratteri di controllo.
 * `JSON.stringify` fa esattamente questo lavoro; si tolgono le virgolette esterne
 * perché il segnaposto sta già dentro le virgolette scritte dall'autore del decoy.
 */
function escapeJsonString(value) {
  return JSON.stringify(String(value)).slice(1, -1);
}

/**
 * Come sopra, ma anche l'apostrofo: JavaScript ammette le stringhe fra apici
 * singoli, e un decoy `.js` può usarli. In JSON `\'` sarebbe invece una sequenza
 * NON valida, ed è il motivo per cui i due escaper restano distinti invece di
 * essere uno solo più severo.
 */
function escapeJsString(value) {
  return escapeJsonString(value).replace(/'/g, "\\'");
}

/**
 * Escape per una stringa CSS: si neutralizzano i caratteri che chiudono una
 * stringa o una `url()`, nella forma esadecimale con spazio finale che è quella
 * canonica del linguaggio.
 */
function escapeCssString(value) {
  return String(value).replace(
    /[\\"'()\n\r\f]/g,
    (c) => `\\${c.charCodeAt(0).toString(16).padStart(2, '0')} `,
  );
}

/**
 * Escape dei segnaposto riflessi, per estensione del file di decoy.
 *
 * ─── PERCHE UNA TABELLA E NON UN BOOLEANO ─────────────────────────────────────
 * Qui c'era `isHtml ? escapeHtml : String`, cioè due soli casi: markup, oppure
 * niente. Il commento diceva «si escapa in base al tipo di contenuto», ma il tipo
 * di contenuto era uno solo. I formati strutturati restavano scoperti:
 *
 *   • `.xml` è markup come l'HTML e i browser lo RENDERIZZANO — con XHTML in
 *     namespace ci si esegue script. È il caso con conseguenze vere;
 *   • `.json` e `.js` sono sintassi: una virgoletta nel percorso richiesto rompe
 *     il documento, e un decoy malformato non inganna nessuno — cioè fallisce
 *     nell'unica cosa per cui esiste;
 *   • `.css` ha stringhe e `url()`, entrambe chiudibili.
 *
 * `text/plain` resta senza escape ed è corretto: non c'è alcun contesto in cui
 * iniettare, e in un finto `.env` o in un log finto l'escaping HTML sarebbe
 * rumore visibile che tradisce la finzione.
 *
 * ⚠ Aggiungendo un tipo a CONTENT_TYPES va aggiunta una voce anche qui. C'è un
 * test che lo pretende, così la dimenticanza non passa in silenzio.
 */
const REFLECT_ESCAPERS = {
  '.html': escapeHtml,
  '.htm': escapeHtml,
  '.xml': escapeHtml,          // stesse cinque entità dell'HTML
  '.json': escapeJsonString,
  '.js': escapeJsString,
  '.css': escapeCssString,
  '.txt': (v) => String(v),    // nessun contesto: si riflette com'è
};

/**
 * L'escaper per un'estensione. Sconosciuta → il file è servito come `text/plain`
 * (vedi CONTENT_TYPES), quindi vale la stessa scelta del `.txt`.
 */
function reflectEscaperFor(ext) {
  return REFLECT_ESCAPERS[ext] || REFLECT_ESCAPERS['.txt'];
}

/**
 * The user's own decoys: `/data/sentinel/decoys/`, or `decoys/data/` until the plugin
 * has been moved there.
 *
 * @param {string} pluginFolder
 * @param {string} [dataFolder] - the answer of the core, when the caller already has it
 * @returns {string}
 */
function userDecoysFolder(pluginFolder, dataFolder = getPluginDataFolder(pluginFolder)) {
  return dataFolder === pluginFolder
    ? path.join(pluginFolder, DECOY_DIR, USER_SUBDIR)
    : path.join(dataFolder, DECOY_DIR);
}

/**
 * Risolve il file di decoy, con precedenza alla versione dell'utente.
 *
 * @param {string} pluginFolder
 * @param {string} fileName - nome semplice, già validato al load
 * @param {string} [dataFolder] - vedi `userDecoysFolder`: chi serve traffico la passa,
 *   o ogni richiesta ostile rileggerebbe la descrizione del plugin dal disco
 * @returns {string|null} path assoluto, o null se non esiste da nessuna parte
 */
function resolveDecoyPath(pluginFolder, fileName, dataFolder) {
  // Seconda linea di difesa contro il path traversal: il validatore rifiuta già
  // i nomi con separatori, ma un decoy che legge fuori dalla propria cartella
  // sarebbe una lettura arbitraria di file guidata da un file di configurazione.
  const safe = path.basename(fileName);
  if (safe !== fileName) return null;

  const userPath = path.join(userDecoysFolder(pluginFolder, dataFolder), safe);
  if (fs.existsSync(userPath)) return userPath;

  const shippedPath = path.join(pluginFolder, DECOY_DIR, SHIPPED_SUBDIR, safe);
  if (fs.existsSync(shippedPath)) return shippedPath;

  return null;
}

/**
 * Sostituisce i segnaposto del livello 1.
 *
 * ─── PERCHE NON BASTA UN FILE STATICO ─────────────────────────────────────────
 * Due risposte identiche hanno lo stesso hash, e uno scanner che confronta le
 * risposte si accorge che il "sito" restituisce sempre la stessa pagina per URL
 * diversi. Numeri di versione, timestamp e identificativi che cambiano rendono
 * il decoy indistinguibile da un'applicazione vera.
 *
 * ─── I SEGNAPOSTO RIFLESSI VANNO ESCAPATI ─────────────────────────────────────
 * `{{path}}` e `{{ip}}` inseriscono nel corpo dati scelti da chi ha fatto la
 * richiesta. In un decoy HTML sarebbe una XSS riflessa in piena regola: il
 * bersaglio non sarebbe l'attaccante — che si autoinfetterebbe — ma chiunque
 * riceva da lui un link a quell'URL. L'escaper dipende dal tipo di contenuto e
 * si sceglie da `REFLECT_ESCAPERS`: markup, sintassi strutturata e testo semplice
 * hanno bisogno di tre trattamenti diversi, e il testo semplice di nessuno.
 *
 * ─── IL SEGNAPOSTO `{{canary}}` E DI UN'ALTRA NATURA ──────────────────────────
 * Gli altri segnaposto rendono il decoy credibile. Questo lo trasforma in un
 * SENSORE: inserisce un token che esiste solo in questa risposta, e che quindi
 * nessuno può richiedere se non leggendolo qui. Serve una funzione che lo coni
 * (`mintCanary`), perché il registro dei token non è affare del renderer.
 *
 * Se appare più volte nello stesso file, il token è lo STESSO: due token diversi
 * nella stessa pagina si contraddirebbero — un finto backup nominato in un link e
 * poi in un commento con un identificativo diverso è una pagina che non
 * quadra — e raddoppierebbero le voci di registro per una sola consegna.
 *
 * Senza `mintCanary` il segnaposto rende comunque una stringa della forma giusta,
 * non registrata: la trappola scatta ancora, ma come `unknown`. Fail-soft, mai un
 * `{{canary}}` letterale servito a chi bussa.
 *
 * @param {string} template
 * @param {object} vars
 * @param {Function} escapeReflected - escaper per `{{path}}`/`{{ip}}`, scelto in
 *   base al tipo di contenuto (vedi `reflectEscaperFor`). È un parametro e non un
 *   booleano perché i contesti sono più di due.
 * @param {Function} [mintCanary] - () => string
 * @returns {string}
 */
function renderTemplate(template, vars, escapeReflected, mintCanary) {
  const now = new Date();
  const esc = typeof escapeReflected === 'function' ? escapeReflected : ((v) => String(v));
  let canaryToken = null;

  return template.replace(/\{\{(\w+)(?::([^}]*))?\}\}/g, (match, name, arg) => {
    switch (name) {
      case 'canary': {
        if (canaryToken === null) {
          canaryToken = typeof mintCanary === 'function'
            ? String(mintCanary())
            : randomString(24);
        }
        return canaryToken;
      }
      case 'now':
        return now.toISOString();
      case 'today':
        return now.toISOString().slice(0, 10);
      case 'timestamp':
        return String(Math.floor(now.getTime() / 1000));
      case 'random':
        return randomString(Math.min(Math.max(parseInt(arg, 10) || 16, 1), 128));
      case 'choice': {
        const options = String(arg || '').split('|').filter(Boolean);
        return options.length ? options[Math.floor(Math.random() * options.length)] : '';
      }
      // ── Riflessi: scelti da chi bussa, escapati per il contesto ──
      case 'path':
        return esc(vars.path || '');
      case 'ip':
        return esc(vars.ip || '');
      default:
        return match; // segnaposto sconosciuto: lasciato com'è, non è un errore fatale
    }
  });
}

/**
 * Legge un decoy e ne produce corpo, tipo e header.
 *
 * @param {object} options
 * @param {string} options.pluginFolder
 * @param {string} [options.dataFolder] - vedi `resolveDecoyPath`
 * @param {object} options.spec       - blocco `decoy` della regola
 * @param {object} options.vars       - { path, ip }
 * @param {boolean} [options.useCache]
 * @param {Map} [options.cache]
 * @param {Function} [options.mintCanary] - () => string, per il segnaposto {{canary}}
 * @returns {{ ok: boolean, body: string, type: string, status: number, headers: object }|null}
 */
function renderDecoy(options) {
  const { pluginFolder, dataFolder, spec, vars, useCache, cache, mintCanary } = options;

  const filePath = resolveDecoyPath(pluginFolder, spec.file, dataFolder);
  if (!filePath) return null;

  let template;
  if (useCache && cache && cache.has(filePath)) {
    template = cache.get(filePath);
  } else {
    try {
      template = fs.readFileSync(filePath, 'utf8');
    } catch (_err) {
      return null;
    }
    if (useCache && cache) cache.set(filePath, template);
  }

  const ext = path.extname(filePath).toLowerCase();
  const type = CONTENT_TYPES[ext] || 'text/plain; charset=utf-8';

  return {
    ok: true,
    body: renderTemplate(template, vars || {}, reflectEscaperFor(ext), mintCanary),
    type,
    status: Number.isInteger(spec.status) ? spec.status : 200,
    // Header dichiarati dalla regola: servono alla credibilità. Un finto
    // `phpinfo()` senza `X-Powered-By: PHP/…` è smascherato dal primo scanner
    // che guarda gli header invece del corpo.
    headers: spec.headers && typeof spec.headers === 'object' ? spec.headers : {},
  };
}

module.exports = {
  renderDecoy,
  resolveDecoyPath,
  userDecoysFolder,
  renderTemplate,
  escapeHtml,
  escapeJsonString,
  escapeJsString,
  escapeCssString,
  reflectEscaperFor,
  REFLECT_ESCAPERS,
  CONTENT_TYPES,
  DECOY_DIR,
  USER_SUBDIR,
  SHIPPED_SUBDIR,
};
