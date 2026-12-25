/**
 * storageWritabilityCheck.js
 *
 * PREFLIGHT di scrivibilità delle directory dati dichiarate dai plugin.
 *
 * MOTIVAZIONE:
 *   Diversi plugin creano pigramente una propria data dir e vi scrivono a
 *   runtime (analytics → JSONL degli eventi, e in prospettiva rateLimiter,
 *   mailer, media, ...). Se il filesystem non lo permette (root read-only tipo
 *   store Nix, sandbox systemd senza la dir in ReadWritePaths=/StateDirectory=,
 *   permessi/owner errati, disco pieno) il problema emerge solo al primo write,
 *   spesso come un errore oscuro molto dopo l'avvio. Questo modulo lo anticipa
 *   al BOOT con un messaggio chiaro e azionabile.
 *
 * DISCOVERY (plugin-declared):
 *   Ogni plugin può esporre in main.js:
 *     getWritablePaths(pluginSys, pathPluginFolder) → Array<{ path, purpose }>
 *   che risolve i suoi path anche OFFLINE dal config (serve prima di loadPlugin).
 *   I plugin che non dichiarano nulla sono semplicemente saltati.
 *
 * SONDA (effettiva, non basata sui soli permessi):
 *   fs.accessSync(dir, W_OK) sarebbe la via Unix "canonica", ma (a) fallisce con
 *   ENOENT se la dir non esiste ancora — proprio il caso del deploy fresco — e
 *   (b) verifica il permesso, non l'esito reale (ENOSPC, chattr +i, quote, alcuni
 *   FS di rete possono mentire). Un falso "non scrivibile" salterebbe un plugin a
 *   torto. Perciò usiamo la sonda EFFETTIVA (probeWritable): crea la dir
 *   (recursive), scrive un file temporaneo e lo cancella. Non mente (esercita gli
 *   stessi syscall del plugin) e pre-crea la data dir, così il primo uso parte già
 *   liscio. I metadati Unix (code dell'errore, owner/mode dell'antenato esistente,
 *   uid/gid del processo) arricchiscono il messaggio d'errore quando fallisce.
 *
 * AGGANCI (due funzioni, filosofie diverse):
 *   - assertPluginWritableOrThrow(plugin, pluginSys): GATE GRACEFUL usato da
 *     pluginSys durante il CARICAMENTO di ogni plugin (prima di installPlugin/
 *     loadPlugin). Dir non scrivibile → box [STORAGE] + throw → catch graceful:
 *     il plugin è marcato 'incomplete' e SALTATO, ma il boot PROSEGUE (un
 *     essenziale non caricato resta fatale via #enforceEssentialPlugins). Copre
 *     sia la prima installazione sia i plugin già installati la cui dir regredisce.
 *   - adviseWritabilityForPluginsDir(pluginsDir): ADVISORY NON bloccante usato dal
 *     wizard (scripts/init.js) come avviso precoce; introspeziona i plugin senza
 *     caricarli. Non blocca perché il contesto del wizard può differire da quello
 *     del servizio a runtime.
 *
 * Complementa la resilienza fail-soft delle scritture (che a runtime non crasha
 * mai): caricamento = gate graceful, runtime = resiliente.
 */

'use strict';

const fs   = require('fs');
const path = require('path');
const loadJson5 = require('./loadJson5');
const getPluginDataFolder = require('./pluginDataFolder');

const LOG_PREFIX = '[STORAGE]';
const TAG_LINE   = LOG_PREFIX + ' ' + '═'.repeat(58);

/**
 * Sonda EFFETTIVA di scrivibilità: crea la dir (recursive), scrive un file
 * temporaneo e lo cancella. Unico test che non mente e che pre-crea la data dir.
 *
 * @param {string} dir - Path assoluto della directory da verificare
 * @returns {{ok: true} | {ok: false, error: Error}}
 */
function probeWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probeFile = path.join(dir, `.ital8-writecheck-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probeFile, '', 'utf8');
    fs.unlinkSync(probeFile);
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}

/**
 * Risale al primo antenato ESISTENTE di un path (per leggerne owner/mode quando
 * la dir stessa non esiste ancora).
 *
 * @param {string} dir
 * @returns {string} Path dell'antenato esistente (al limite la radice)
 */
function nearestExistingAncestor(dir) {
  let current = path.resolve(dir);
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break; // radice raggiunta
    current = parent;
  }
  return current;
}

/**
 * Righe diagnostiche in stile Unix per un fallimento di sonda: code dell'errore,
 * owner/mode dell'antenato esistente, uid/gid del processo.
 *
 * @param {string} dir
 * @param {Error}  error
 * @returns {string[]}
 */
function describeFailure(dir, error) {
  const code = (error && error.code) ? error.code : 'ERRORE';
  const message = (error && error.message) ? error.message : String(error);
  // I messaggi degli errori fs di Node includono già il code (es. "EEXIST: ...");
  // non lo ripetiamo per evitare "EEXIST: EEXIST: ...".
  const detail = message.startsWith(code) ? message : `${code}: ${message}`;
  const lines = [
    `${LOG_PREFIX}    • ${dir}`,
    `${LOG_PREFIX}        ${detail}`,
  ];

  try {
    const ancestor = nearestExistingAncestor(dir);
    const st = fs.statSync(ancestor);
    const mode = (st.mode & 0o777).toString(8).padStart(3, '0');
    const owner = (typeof st.uid === 'number') ? `uid=${st.uid} gid=${st.gid}` : 'owner n/d';
    const label = (ancestor === path.resolve(dir)) ? 'dir' : 'antenato esistente';
    lines.push(`${LOG_PREFIX}        ${label} ${ancestor} → mode ${mode}, ${owner}`);
  } catch (_) { /* best-effort: la diagnostica non deve mai lanciare */ }

  if (typeof process.getuid === 'function') {
    lines.push(`${LOG_PREFIX}        processo: uid=${process.getuid()} gid=${process.getgid()}`);
  }
  return lines;
}

/**
 * Righe azionabili sui rimedi tipici (condivise da box bloccante e advisory).
 * @returns {string[]}
 */
function remedyLines() {
  return [
    `${LOG_PREFIX}  Rimedi tipici:`,
    `${LOG_PREFIX}    • permessi/owner:   chown -R <utente-servizio> <dir>  |  chmod u+rwx <dir>`,
    `${LOG_PREFIX}    • systemd sandbox:  aggiungi la dir a ReadWritePaths= (o usa StateDirectory=)`,
    `${LOG_PREFIX}    • root read-only:   monta un disco scrivibile su data/, o fanne un collegamento a uno`,
    `${LOG_PREFIX}    • disco pieno:      libera spazio (ENOSPC)`,
  ];
}

/**
 * Compone il box [STORAGE] a partire dai fallimenti (condiviso da preflight
 * bloccante e advisory).
 *
 * @param {string} headerLine - Riga di intestazione (già con LOG_PREFIX)
 * @param {Array<{plugin, dir, purpose, error}>} failures
 * @param {string[]} footerLines - Righe finali (nota + rimedi)
 * @returns {string}
 */
function formatFailuresBox(headerLine, failures, footerLines) {
  const out = ['', TAG_LINE, headerLine, LOG_PREFIX];
  for (const f of failures) {
    const purpose = f.purpose ? ` (${f.purpose})` : '';
    out.push(`${LOG_PREFIX}  ${f.dir.endsWith(f.plugin) ? '' : 'plugin '}${f.plugin}${purpose}:`);
    out.push(...describeFailure(f.dir, f.error));
    out.push(LOG_PREFIX);
  }
  out.push(...footerLines, TAG_LINE, '');
  return out.join('\n');
}

/**
 * Raccoglie e valida le data dir dichiarate da UN plugin via getWritablePaths().
 * Non sonda, non lancia: risolve i path (assoluti, o relativi alla cartella dei file
 * vivi del plugin: core/pluginDataFolder.js)
 * e scarta le voci malformate con un warning. Condivisa dal preflight bloccante
 * e dall'advisory d'installazione.
 *
 * @param {object} plugin    - Oggetto plugin (con pluginName, pathPluginFolder)
 * @param {object} pluginSys - Istanza del sistema plugin
 * @param {(...a:any)=>void} warn
 * @returns {Array<{plugin: string, dir: string, purpose: string}>}
 */
function resolveDeclaredDirs(plugin, pluginSys, warn) {
  if (!plugin || typeof plugin.getWritablePaths !== 'function') return [];

  let entries;
  try {
    entries = plugin.getWritablePaths(pluginSys, plugin.pathPluginFolder);
  } catch (e) {
    warn(`${LOG_PREFIX} ⚠  ${plugin.pluginName}.getWritablePaths() ha lanciato: ${e.message} — dichiarazione ignorata`);
    return [];
  }
  if (!Array.isArray(entries)) return [];

  const dirs = [];
  for (const entry of entries) {
    const rawPath = entry && entry.path;
    if (typeof rawPath !== 'string' || rawPath.trim() === '') {
      warn(`${LOG_PREFIX} ⚠  ${plugin.pluginName}: voce writable-path priva di "path" valido — ignorata`);
      continue;
    }
    const dir = path.isAbsolute(rawPath)
      ? rawPath
      : path.resolve(getPluginDataFolder(plugin.pathPluginFolder) || process.cwd(), rawPath);
    dirs.push({
      plugin: plugin.pluginName,
      dir,
      purpose: (entry && typeof entry.purpose === 'string') ? entry.purpose : '',
    });
  }
  return dirs;
}

/**
 * Sonda un elenco di directory dichiarate e ritorna quelle NON scrivibili.
 * @param {Array<{plugin, dir, purpose}>} declaredDirs
 * @returns {Array<{plugin, dir, purpose, error: Error}>}
 */
function probeFailures(declaredDirs) {
  const failures = [];
  for (const decl of declaredDirs) {
    const result = probeWritable(decl.dir);
    if (!result.ok) failures.push({ ...decl, error: result.error });
  }
  return failures;
}

/**
 * Gate di scrivibilità delle data dir per il caricamento di UN plugin (graceful).
 *
 * Sonda le data dir dichiarate da getWritablePaths() del plugin (i path sono
 * risolti offline dal config, così funziona anche prima di loadPlugin). Se una
 * non è scrivibile: stampa un box [STORAGE] chiaro e LANCIA — in pluginSys il
 * throw è gestito dal catch graceful, che marca il plugin 'incomplete', lo
 * rimuove dagli attivi e NON persiste isInstalled: il plugin è saltato ma il
 * boot PROSEGUE (un essenziale non caricato resta fatale via
 * #enforceEssentialPlugins). Copre sia la prima installazione sia i plugin già
 * installati la cui dir regredisce a non scrivibile. Se tutto è scrivibile, la
 * sonda pre-crea anche le dir mancanti.
 *
 * @param {object} plugin    - Oggetto plugin (con pluginName, pathPluginFolder)
 * @param {object} pluginSys - Istanza del sistema plugin
 * @param {object} [options]
 * @param {(...a:any)=>void} [options.error] - override di console.error (test)
 * @param {(...a:any)=>void} [options.warn]  - override di console.warn (test)
 * @returns {boolean} true se tutto scrivibile (o nulla dichiarato)
 * @throws {Error} con code 'STORAGE_NOT_WRITABLE' se una data dir non è scrivibile
 */
function assertPluginWritableOrThrow(plugin, pluginSys, options = {}) {
  const error = options.error || console.error.bind(console);
  const warn  = options.warn  || console.warn.bind(console);

  const declaredDirs = resolveDeclaredDirs(plugin, pluginSys, warn);
  if (declaredDirs.length === 0) return true;

  const failures = probeFailures(declaredDirs);
  if (failures.length === 0) return true;

  error(formatFailuresBox(
    `${LOG_PREFIX}  🔴  Plugin ${plugin.pluginName} NON caricato — data dir non scrivibile:`,
    failures,
    [
      `${LOG_PREFIX}  Il plugin è saltato (resta 'incomplete', il boot prosegue). Risolvi e riavvia.`,
      LOG_PREFIX,
      ...remedyLines(),
    ],
  ));

  const summary = failures
    .map((f) => `${f.dir} (${(f.error && f.error.code) || 'errore'})`)
    .join('; ');
  const err = new Error(`data dir non scrivibile — installazione annullata: ${summary}`);
  err.code = 'STORAGE_NOT_WRITABLE';
  throw err;
}

/**
 * Righe finali comuni agli avvisi non bloccanti (wizard/offline).
 * @returns {string[]}
 */
function advisoryFooter() {
  return [
    `${LOG_PREFIX}  AVVISO non bloccante: il contesto d'installazione/wizard può differire`,
    `${LOG_PREFIX}  da quello del servizio a runtime. Il controllo autorevole e bloccante`,
    `${LOG_PREFIX}  avviene al boot del server.`,
    LOG_PREFIX,
  ];
}

/**
 * Advisory NON bloccante per il WIZARD / uso OFFLINE (nessun pluginSys, i plugin
 * non sono caricati). Scansiona una directory di plugin, e per ogni plugin
 * ATTIVO (active:1) che espone getWritablePaths(), lo introspeziona in modo
 * difensivo (require in try/catch), risolve le sue data dir dal config e le
 * sonda. Stampa UN box [STORAGE] consolidato di avviso se qualcosa non è
 * scrivibile. Non lancia mai e non blocca.
 *
 * @param {string} pluginsDir - Path assoluto alla cartella plugins/
 * @param {object} [options]
 * @param {(...a:any)=>void} [options.warn] - override di console.warn (test)
 * @returns {boolean} true se tutto scrivibile (o nulla dichiarato), false se ci sono avvisi
 */
function adviseWritabilityForPluginsDir(pluginsDir, options = {}) {
  const warn = options.warn || console.warn.bind(console);

  let entries;
  try {
    entries = fs.readdirSync(pluginsDir, { withFileTypes: true });
  } catch (_) {
    return true; // cartella plugins/ non leggibile → niente da fare
  }

  const failures = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const pluginFolder = path.join(pluginsDir, entry.name);

    // Solo plugin ATTIVI (active:1), come al boot; salta disabilitati/non installati.
    try {
      const cfg = loadJson5(path.join(getPluginDataFolder(pluginFolder), 'pluginConfig.json5'));
      if (!cfg || cfg.active !== 1) continue;
    } catch (_) {
      continue; // config vivo assente → plugin non ancora installato: salta
    }

    const mainPath = path.join(pluginFolder, 'main.js');
    let mod;
    try {
      mod = require(mainPath);
    } catch (_) {
      continue; // require fallito (dep mancante, ecc.) → salta senza rumore
    }
    if (!mod || typeof mod.getWritablePaths !== 'function') continue;

    const pluginObj = {
      pluginName: entry.name,
      pathPluginFolder: pluginFolder,
      getWritablePaths: mod.getWritablePaths,
    };
    failures.push(...probeFailures(resolveDeclaredDirs(pluginObj, null, warn)));
  }

  if (failures.length === 0) return true;

  warn(formatFailuresBox(
    `${LOG_PREFIX}  ⚠  Directory dati non scrivibili nel contesto attuale (setup):`,
    failures,
    [...advisoryFooter(), ...remedyLines()],
  ));
  return false;
}

/** A link to a disk that is not mounted is the usual reason, and « no such file » does not say it. */
function whereItWasLeading(dir, error) {
  let target;
  try { target = fs.readlinkSync(dir); } catch (_) { return error; }
  return Object.assign(new Error(`è un collegamento a ${target}, che non si raggiunge: il disco è montato?`), { code: error.code });
}

/**
 * `/data` at boot: it holds password hashes, so the other users of the machine must not
 * open it; and it is where every plugin writes, so whoever runs the CMS must be able to.
 *
 * Neither stops the boot. A site that is only read works all the same, and a mounted
 * volume may not allow to change permissions: both are said, and the person decides.
 * A plugin that is useless without its folder says so itself, with getWritablePaths().
 *
 * A folder open to everybody is one that nobody has thought about — git creates it 755 —
 * and is closed to the group too, because on many systems everybody is in the same one. A
 * folder already closed to the others stays as it is: its group was chosen on purpose, for
 * the backups for example.
 *
 * @param {string} projectRoot
 * @param {object} [options]
 * @param {(...a:any)=>void} [options.warn] - override di console.warn (test)
 * @returns {boolean} whether everything is in order
 */
function checkDataFolder(projectRoot, options = {}) {
  const warn = options.warn || console.warn.bind(console);
  const root = path.join(projectRoot, 'data');
  let closed = true;

  try {
    getPluginDataFolder.createPrivate(root);
    if (process.platform !== 'win32' && (fs.statSync(root).mode & 0o007) !== 0) fs.chmodSync(root, 0o700);
  } catch (err) {
    closed = false;
    warn(`${LOG_PREFIX} ⚠  ${root} può essere letta dagli altri utenti della macchina, e contiene gli hash delle password: ${err.message}`);
  }

  const describe = (dir) => ({ plugin: path.relative(projectRoot, dir), dir, purpose: '' });
  const folders = [];
  const unreachable = [];
  let names = [];
  try { names = fs.readdirSync(root).filter(getPluginDataFolder.isPluginName); } catch (_) { /* the probe below says it */ }
  for (const dir of names.map((name) => path.join(root, name))) {
    // One by one: a folder that is not there must not hide the others.
    try {
      if (fs.statSync(dir).isDirectory()) folders.push(dir);
    } catch (error) {
      unreachable.push({ ...describe(dir), error: whereItWasLeading(dir, error) });
    }
  }
  const failures = [...unreachable, ...probeFailures([root, ...folders].map(describe))];
  if (failures.length > 0) {
    warn(formatFailuresBox(
      `${LOG_PREFIX}  ⚠  Cartelle dei dati non scrivibili: il CMS parte, ma ciò che cambia non si salva`,
      failures,
      remedyLines(),
    ));
  }
  return closed && failures.length === 0;
}

module.exports = {
  assertPluginWritableOrThrow,
  checkDataFolder,
  adviseWritabilityForPluginsDir,
  probeWritable,
};
