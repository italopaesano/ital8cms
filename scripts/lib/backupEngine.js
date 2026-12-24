/**
 * backupEngine — snapshot/restore su filesystem dell'installazione ital8cms.
 *
 * Filosofia (coerente col progetto): nessuna dipendenza npm, solo built-in di
 * Node (fs.cpSync ricorsivo). Uno snapshot è una CARTELLA sotto backups/, non un
 * archivio: zero dipendenze da `tar`, ispezionabile, e restore = copia. Il campo
 * "prezzo" è l'assenza di compressione — accettabile per un CMS file-based, ed è
 * ridotto escludendo node_modules di default.
 *
 * Cosa entra nello snapshot: tutto projectRoot TRANNE:
 *   - node_modules (a ogni livello) — rigenerabile con npm (opz. incluso con withNodeModules)
 *   - backups/ — evita la ricorsione dello snapshot su se stesso
 *   - .git/ — di default incluso (restore-point completo); escludibile con includeGit:false
 *   - *.sock — socket del control plane (runtime)
 *   - .tmp — cartelle temporanee
 *
 * I dati utente e i config vivi (git-ignored: userAccount, media in www/, config
 * .json5 vivi, ecc.) SONO nello snapshot: sono la parte che conta preservare.
 *
 * Struttura di un backup:
 *   backups/backup-DD-MM-YYYY_HH-MM-SS[_label]/
 *     ├── manifest.json   (metadati: versione, sha git, node, cosa include)
 *     └── tree/           (lo snapshot dell'installazione)
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const assertDataReadable = require('../../core/assertDataReadable');

const BACKUP_DIRNAME = 'backups';
const TREE_SUBDIR = 'tree';
const MANIFEST_FILENAME = 'manifest.json';
const BACKUP_PREFIX = 'backup-';

// ── util ─────────────────────────────────────────────────────────────────────

function italianTimestamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function sanitizeLabel(label) {
  return String(label).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 40);
}

function backupRoot(projectRoot) {
  return path.join(projectRoot, BACKUP_DIRNAME);
}

function readCmsVersion(projectRoot) {
  try {
    return JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')).version || null;
  } catch (_) { return null; }
}

function readGitSha(projectRoot) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: projectRoot, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString().trim() || null;
  } catch (_) { return null; }
}

// `verbatimSymlinks`: senza, cpSync riscrive ogni collegamento relativo con il percorso
// assoluto di QUESTA cartella. Ripristinando, `themes/SKILL.md` — l'unico tracciato da git —
// risultava modificato, e da lì `npm run update` si rifiutava di partire.
const AS_THEY_ARE = { recursive: true, force: true, verbatimSymlinks: true };

// `data` fa eccezione: lei, o la cartella di un plugin al suo interno, può essere un
// collegamento a un altro disco, e ci sono gli account. Conta ciò che contengono: si copia
// quello, e si rimette dove il collegamento porta.
const whereItLeads = (dir) => { try { return fs.realpathSync(dir); } catch (_) { return dir; } };

function copyEntry(src, dest, filter) {
  if (path.basename(src) !== 'data') { fs.cpSync(src, dest, { ...AS_THEY_ARE, filter }); return; }
  const to = whereItLeads(dest);
  fs.mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const name of fs.readdirSync(src)) {
    if (name === 'lost+found') continue; // del sistema, se `data` è un disco a sé: non si può leggere
    fs.cpSync(whereItLeads(path.join(src, name)), whereItLeads(path.join(to, name)), { ...AS_THEY_ARE, filter });
  }
}

/** I file che appartengono alla versione installata, così come git li conosce. Senza git, nessuno. */
function officialFiles(projectRoot) {
  const git = (...args) => execFileSync('git', args, { cwd: projectRoot, encoding: 'utf8', maxBuffer: 1e8, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean);
  try {
    const changed = new Set(git('diff', '--name-only', '-z', 'HEAD'));
    return git('ls-files', '-z').filter((file) => !changed.has(file));
  } catch (_) { return []; }
}

/**
 * Filtro profondo per fs.cpSync: esclude node_modules (ovunque), *.sock e .tmp a
 * qualsiasi profondità. (backups/ e .git top-level sono gestiti a monte, saltando
 * l'entry di primo livello, così fs.cpSync non tenta mai di copiarsi dentro.)
 */
function makeDeepFilter(withNodeModules) {
  return (src) => {
    const base = path.basename(src);
    if (!withNodeModules && base === 'node_modules') return false;
    if (base === '.tmp') return false;
    if (base.endsWith('.sock')) return false;
    return true;
  };
}

// Dicono che un processo è al lavoro ADESSO. Dentro uno snapshot — quello di `npm run update`
// si fa a lock già preso — tornerebbero col ripristino, e nessuno li toglierebbe più.
const LOCKS = new Set(['.update.lock', 'ital8cms.lock']);

function isExcludedTopLevel(name, { withNodeModules, includeGit }) {
  if (LOCKS.has(name)) return true;
  if (name === BACKUP_DIRNAME) return true;              // mai copiare i backup dentro un backup
  if (!includeGit && name === '.git') return true;
  if (!withNodeModules && name === 'node_modules') return true;
  if (name === '.tmp') return true;
  if (name.endsWith('.sock')) return true;
  return false;
}

// ── API ──────────────────────────────────────────────────────────────────────

/**
 * Crea uno snapshot dell'installazione.
 * @param {string} projectRoot
 * @param {object} [opts]
 * @param {boolean} [opts.withNodeModules=false] - includi node_modules (snapshot autonomo).
 * @param {boolean} [opts.includeGit=true] - includi .git (restore-point completo).
 * @param {string|null} [opts.label=null] - etichetta aggiunta al nome cartella.
 * @param {string} [opts.reason='manual'] - annotazione nel manifest (manual|pre-update|pre-restore).
 * @returns {{name:string, dir:string, treeDir:string, manifest:object}}
 */
function createBackup(projectRoot, opts = {}) {
  assertDataReadable(projectRoot);
  const withNodeModules = opts.withNodeModules === true;
  const includeGit = opts.includeGit !== false;
  const reason = opts.reason || 'manual';
  const label = opts.label ? sanitizeLabel(opts.label) : null;

  const name = BACKUP_PREFIX + italianTimestamp() + (label ? `_${label}` : '');
  const dir = path.join(backupRoot(projectRoot), name);
  const treeDir = path.join(dir, TREE_SUBDIR);
  // 0700: uno snapshot contiene segreti (certs/, chiavi di sessione, .env, hash
  // password). Limita l'accesso a livello di cartella (i file conservano i loro
  // permessi originali, copiati da fs.cpSync). Best-effort: su FS che ignorano i
  // mode Unix (es. alcuni montaggi) la chmod è innocua.
  fs.mkdirSync(treeDir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(backupRoot(projectRoot), 0o700);
    fs.chmodSync(dir, 0o700);
  } catch (_) { /* best-effort */ }

  const deepFilter = makeDeepFilter(withNodeModules);
  const entries = fs.readdirSync(projectRoot, { withFileTypes: true });
  let fileCount = 0;
  for (const ent of entries) {
    const name2 = ent.name;
    if (isExcludedTopLevel(name2, { withNodeModules, includeGit })) continue;
    try {
      copyEntry(path.join(projectRoot, name2), path.join(treeDir, name2), deepFilter);
    } catch (err) {
      // Uno snapshot a metà è peggio di nessuno: `restore --latest` sceglierebbe quello.
      fs.rmSync(dir, { recursive: true, force: true });
      throw new Error(`${name2}: ${err.message}`, { cause: err });
    }
    fileCount++;
  }

  const manifest = {
    name,
    createdAt: new Date().toISOString(),
    reason,
    label,
    cmsVersion: readCmsVersion(projectRoot),
    gitSha: readGitSha(projectRoot),
    nodeVersion: process.version,
    includesNodeModules: withNodeModules,
    includesGit: includeGit,
    topLevelEntries: fileCount,
  };
  fs.writeFileSync(path.join(dir, MANIFEST_FILENAME), JSON.stringify(manifest, null, 2), 'utf8');

  return { name, dir, treeDir, manifest };
}

/**
 * Elenca i backup presenti, dal più recente al più vecchio.
 * @param {string} projectRoot
 * @returns {Array<{name:string, dir:string, manifest:(object|null), sizeBytes:number, mtime:Date}>}
 */
function listBackups(projectRoot) {
  const root = backupRoot(projectRoot);
  if (!fs.existsSync(root)) return [];
  const out = [];
  for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
    if (!ent.isDirectory() || !ent.name.startsWith(BACKUP_PREFIX)) continue;
    const dir = path.join(root, ent.name);
    let manifest = null;
    try { manifest = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST_FILENAME), 'utf8')); } catch (_) {}
    const stat = fs.statSync(dir);
    out.push({ name: ent.name, dir, manifest, sizeBytes: dirSize(dir), mtime: stat.mtime });
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out;
}

function dirSize(dir) {
  let total = 0;
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else { try { total += fs.statSync(p).size; } catch (_) {} }
    }
  };
  try { walk(dir); } catch (_) {}
  return total;
}

/**
 * Trova un backup per nome (o accetta già un oggetto della lista).
 * @returns {object} entry della lista
 * @throws se non trovato
 */
function findBackup(projectRoot, name) {
  const all = listBackups(projectRoot);
  const found = all.find((b) => b.name === name);
  if (!found) throw new Error(`backup non trovato: ${name}`);
  return found;
}

/**
 * Elimina un backup.
 * @param {string} projectRoot
 * @param {string} name
 */
function deleteBackup(projectRoot, name) {
  const found = findBackup(projectRoot, name);
  fs.rmSync(found.dir, { recursive: true, force: true });
  return { name, removed: true };
}

/**
 * Mantiene solo gli ultimi `keep` backup, elimina i più vecchi.
 * @param {string} projectRoot
 * @param {number} keep
 * @returns {{removed:string[], kept:string[]}}
 */
function pruneBackups(projectRoot, keep) {
  const all = listBackups(projectRoot); // già ordinati recente→vecchio
  const kept = all.slice(0, Math.max(0, keep));
  const toRemove = all.slice(Math.max(0, keep));
  for (const b of toRemove) fs.rmSync(b.dir, { recursive: true, force: true });
  return { removed: toRemove.map((b) => b.name), kept: kept.map((b) => b.name) };
}

/**
 * Ripristina un backup facendo OVERLAY dello snapshot su projectRoot: i file
 * dello snapshot sovrascrivono quelli correnti; ciò che non è nello snapshot
 * (es. node_modules se escluso) resta intatto. NON rimuove i file creati dopo il
 * backup (overlay, non mirror) — scelta prudente per non cancellare dati nuovi.
 *
 * Con un'eccezione: i file di un plugin che lo snapshot ha in `plugins/` e il progetto in
 * `/data/<plugin>/`, o viceversa. Ripristinare li lascerebbe nei due posti, di due momenti
 * diversi, e il CMS non partirebbe: quelli di adesso vengono messi da parte.
 *
 * E una seconda: il codice che la versione dello snapshot non ha. Non è di chi usa il sito, sta
 * in git, e lasciandolo `npm run update` si rifiuterebbe di riscriverlo.
 *
 * @param {string} projectRoot
 * @param {string} name
 * @returns {Promise<{name:string, restored:string[], setAside:string[], manifest:(object|null)}>}
 */
async function restoreBackup(projectRoot, name) {
  assertDataReadable(projectRoot);
  const found = findBackup(projectRoot, name);
  const treeDir = path.join(found.dir, TREE_SUBDIR);
  if (!fs.existsSync(treeDir)) throw new Error(`snapshot corrotto (manca tree/): ${name}`);

  // Caricato qui e non in testa: ha bisogno di `node_modules`, e questo script deve
  // funzionare anche quando è proprio quella cartella a essere rotta.
  let setAside = [];
  try {
    setAside = await require('../../core/relocatePluginData').makeRoomFor(projectRoot, treeDir);
  } catch (err) {
    process.stderr.write(`⚠ i file dei plugin non sono stati confrontati con quelli dello snapshot: ${String(err.message).split('\n')[0]}\n`);
  }

  // `cpSync` riscrive DENTRO il file che trova: su uno di sola lettura — git tiene così i
  // suoi pack — si fermava con EACCES, e .git è la prima voce. Su un'installazione clonata
  // il ripristino non è mai riuscito. Si toglie il file prima di copiare il nuovo.
  const replace = (src, dest) => {
    const there = fs.lstatSync(dest, { throwIfNoEntry: false });
    if (there && !there.isDirectory()) fs.rmSync(dest, { force: true });
    // Gli snapshot fatti fino alla v3 hanno i collegamenti col percorso assoluto di questa
    // cartella: uno è tracciato da git, e bloccherebbe l'aggiornamento successivo.
    const target = fs.lstatSync(src).isSymbolicLink() ? fs.readlinkSync(src) : '';
    if (path.isAbsolute(target) && !path.relative(projectRoot, target).startsWith('..')) {
      fs.symlinkSync(path.relative(path.dirname(dest), target), dest);
      return false;
    }
    // Le ultime scritture di un database SQLite stanno in file accanto. Quelli di adesso,
    // applicati al database di allora, lo rovinerebbero.
    if (dest.endsWith('.db')) for (const beside of ['-wal', '-shm', '-journal']) if (!fs.existsSync(src + beside)) fs.rmSync(dest + beside, { force: true });
    return true;
  };

  const hasGit = fs.existsSync(path.join(treeDir, '.git'));
  const before = hasGit ? officialFiles(projectRoot) : [];

  const restored = [];
  for (const ent of fs.readdirSync(treeDir, { withFileTypes: true })) {
    if (LOCKS.has(ent.name)) continue;
    copyEntry(path.join(treeDir, ent.name), path.join(projectRoot, ent.name), replace);
    restored.push(ent.name);
  }

  const now = new Set(before.length > 0 ? officialFiles(projectRoot) : []);
  if (now.size > 0) for (const file of before) if (!now.has(file) && !fs.lstatSync(path.join(treeDir, file), { throwIfNoEntry: false })) fs.rmSync(path.join(projectRoot, file), { force: true });
  return { name, restored, setAside, manifest: found.manifest };
}

function humanSize(bytes) {
  if (!Number.isFinite(bytes)) return '?';
  const units = ['B', 'KB', 'MB', 'GB'];
  let n = bytes, i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

module.exports = {
  BACKUP_DIRNAME,
  BACKUP_PREFIX,
  TREE_SUBDIR,
  MANIFEST_FILENAME,
  createBackup,
  listBackups,
  findBackup,
  deleteBackup,
  pruneBackups,
  restoreBackup,
  humanSize,
};
