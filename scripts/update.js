#!/usr/bin/env node
/**
 * npm run update — aggiorna ital8cms all'ultima release GitHub (strada B: git).
 *
 * Fasi:
 *   PREFLIGHT  git disponibile · è un repo git · nessun update in corso (lock) ·
 *              server sotto supervisor? → STOP + istruzioni · working tree
 *              TRACCIATO pulito? (modifiche locali a file ufficiali → STOP)
 *   DISCOVER   ultima release semver via git (o --tag esplicito) · confronto
 *   CONFIRM    conferma (salvo --yes) · --dry-run mostra il piano ed esce
 *   ── downtime ──
 *   FETCH      git fetch --tags (rete, PRIMA dello stop: un errore qui non ferma il server)
 *   BACKUP     snapshot pre-update (backupEngine)
 *   STOP       ferma il server self-managed (SIGTERM)
 *   BACK       solo verso una versione che non conosce /data/<plugin>/: i file dei
 *              plugin tornano in plugins/, dove quella versione li cerca
 *   APPLY      salva node_modules per il rollback offline · git checkout <tag>
 *   DEPS       npm install (o --clean → npm ci); il postinstall del target
 *              sincronizza le dipendenze di plugin/temi e riallinea i config vivi
 *   SMOKE      node --check index.js + risoluzione dei moduli core
 *   ROLLBACK   su errore in APPLY/DEPS/SMOKE → git checkout <ref-vecchio> +
 *              ripristino di node_modules (offline)
 *   FINALIZE   successo → libera lo spazio del rollback · istruzioni di riavvio
 *              (simmetria: NON riavvia da sé)
 *
 * Flag: --tag <v> · --clean (npm ci) · --dry-run · --yes
 */

'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execFileSync } = require('child_process');
const semver = require('semver');
const updateEngine = require('./lib/updateEngine');
const serverControl = require('./lib/serverControl');
const backupEngine = require('./lib/backupEngine');
const relocatePluginData = require('../core/relocatePluginData');
const { acquireSingleProcessLock, releaseSingleProcessLock } = require('../core/singleProcessLock');
const { parseArgs } = require('./lib/cliArgs');

const projectRoot = process.env.ITAL8CMS_PROJECT_ROOT
  ? path.resolve(process.env.ITAL8CMS_PROJECT_ROOT)
  : path.resolve(__dirname, '..');
const { flags } = parseArgs(process.argv.slice(2), ['tag']);
const LOCK_FILE = path.join(projectRoot, '.update.lock');

// Going back, the first version that starts on the settings of today: the ones before do not
// know the "auto" of the session cookie. And beta.7 has a home page of its own, that git
// would put in the place of the site's.
const OLDEST_WAY_BACK = 'v0.0.1-beta.9';

function ask(q) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(q, (a) => { rl.close(); resolve(String(a).trim()); });
  });
}
const confirm = (q) => ask(q).then((a) => /^y(es)?$/i.test(a) || /^s(i|ì)?$/i.test(a));

function fail(msg) { process.stderr.write(`✗ ${msg}\n`); process.exit(1); }

function releasesPageUrl() {
  const or = updateEngine.ownerRepo(projectRoot);
  return or ? `https://github.com/${or.owner}/${or.repo}/releases` : null;
}

function runNpm(args) {
  execFileSync('npm', [...args, '--no-audit', '--no-fund'], { cwd: projectRoot, stdio: 'inherit' });
}

async function main() {
  if (flags.help) {
    process.stdout.write('Uso: npm run update -- [--tag <v>] [--clean] [--dry-run] [--yes]\n');
    process.exit(0);
  }

  // ── PREFLIGHT ────────────────────────────────────────────────────────────
  if (!updateEngine.gitAvailable()) fail('git non è disponibile: l\'update usa la strada B (git checkout).');
  if (!updateEngine.isGitRepo(projectRoot)) {
    fail('installazione non-git: la strada B (git checkout) non è applicabile qui.\n  (il deploy da tarball/npm non è ancora supportato dall\'updater).');
  }
  if (fs.existsSync(LOCK_FILE)) {
    fail(`update già in corso? lock presente: ${path.relative(projectRoot, LOCK_FILE)}\n  Se è un residuo di un run interrotto, rimuovilo e riprova.`);
  }

  const status = await serverControl.getStatus(projectRoot).catch(() => ({ running: false, data: null }));
  if (status.running && status.data && status.data.supervisor) {
    process.stderr.write(`\n⚠ Server avviato sotto supervisor (${status.data.supervisor}).\n`);
    process.stderr.write('  L\'updater non ferma un processo supervisionato. Fermalo a mano, poi rilancia:\n');
    process.stderr.write('    sudo systemctl stop <tuo-servizio-ital8cms>   # oppure: pm2 stop <app>\n');
    process.stderr.write('  Ad update finito riavvia con lo stesso supervisor (systemctl start / pm2 start).\n');
    process.exit(1);
  }

  const tree = updateEngine.trackedTreeStatus(projectRoot);
  if (!tree.clean) {
    process.stderr.write('\n⚠ Ci sono modifiche locali a file TRACCIATI (ufficiali):\n');
    for (const f of tree.dirtyFiles.slice(0, 20)) process.stderr.write(`    ${f}\n`);
    process.stderr.write('  `git checkout <tag>` le sovrascriverebbe. Ripristina da un backup\n');
    process.stderr.write('  (npm run restore) o gestisci l\'aggiornamento manualmente. (I file non\n');
    process.stderr.write('  tracciati — dati utente, config vivi, node_modules — non sono un problema.)\n');
    process.exit(1);
  }

  // ── DISCOVER ─────────────────────────────────────────────────────────────
  const disc = updateEngine.discover(projectRoot, { tag: typeof flags.tag === 'string' ? flags.tag : undefined });
  if (disc.skipped && disc.skipped.length) {
    process.stdout.write(`ℹ tag non-semver ignorati nel calcolo della latest: ${disc.skipped.join(', ')}\n`);
  }
  if (!flags.tag) {
    if (!disc.target) fail('nessuna release con tag semver valido trovata sul remote.');
    process.stdout.write(`Versione corrente: ${disc.current || '?'}\n`);
    process.stdout.write(`Ultima release:    ${disc.target.tag} (${disc.target.version})\n`);
    if (!disc.isNewer) {
      process.stdout.write('✓ già aggiornato: nessuna versione più recente disponibile.\n');
      process.exit(0);
    }
  } else {
    process.stdout.write(`Versione corrente: ${disc.current || '?'}\n`);
    process.stdout.write(`Target richiesto:  ${disc.target.tag}${disc.target.version ? ` (${disc.target.version})` : ''}\n`);
    if (disc.exists === false) process.stdout.write('⚠ il tag non risulta tra quelli remoti noti; verrà tentato comunque dopo il fetch.\n');
  }
  const target = disc.target;
  if (target.version && semver.lt(target.version, updateEngine.versionFromTag(OLDEST_WAY_BACK))) {
    fail(`${target.tag} non partirebbe con le configurazioni di oggi: con questo comando si torna fino alla ${OLDEST_WAY_BACK}.\n  Per una versione precedente si ripristina lo snapshot fatto prima di aggiornare (npm run backup-list, npm run restore):\n  docs/self-update.it.md, « Tornare a una versione vecchia ». Nessuna modifica applicata.`);
  }
  const url = releasesPageUrl();
  if (url) process.stdout.write(`Note di release: ${url}/tag/${target.tag}\n`);

  // ── CONFIRM ──────────────────────────────────────────────────────────────
  if (!flags.yes) {
    const ok = await confirm(`\nAggiornare a ${target.tag}? Il server verrà fermato e i file allineati. [y/N] `);
    if (!ok) { process.stdout.write('Aggiornamento annullato.\n'); process.exit(0); }
  }

  if (flags['dry-run']) {
    process.stdout.write('\n[dry-run] piano:\n');
    process.stdout.write(`  1) git fetch --tags\n  2) backup pre-update\n  3) stop server\n`);
    process.stdout.write(`  4) git checkout ${target.tag}\n  5) npm ${flags.clean ? 'ci' : 'install'} (+ postinstall deps-sync)\n`);
    process.stdout.write('  6) smoke test → in caso di errore, rollback automatico\n');
    process.stdout.write('[dry-run] nessuna modifica effettuata.\n');
    process.exit(0);
  }

  // ── EXECUTE ──────────────────────────────────────────────────────────────
  // Lock atomico ('wx' = crea-esclusivo): niente TOCTOU tra il check di preflight
  // e la creazione, così due update concorrenti non partono entrambi.
  try {
    fs.writeFileSync(LOCK_FILE, `${process.pid} ${new Date().toISOString()}\n`, { flag: 'wx' });
  } catch (err) {
    if (err.code === 'EEXIST') fail(`update già in corso? lock presente: ${path.relative(projectRoot, LOCK_FILE)}\n  Se è un residuo di un run interrotto, rimuovilo e riprova.`);
    throw err;
  }
  // Whatever the way out: a lock left behind by a failure would stop the next attempt too.
  process.once('exit', () => { try { fs.rmSync(LOCK_FILE, { force: true }); } catch (_) {} });

  let movedNm = false;
  let nmRollback = null;
  const nmDir = path.join(projectRoot, 'node_modules');

  // FETCH (rete, prima dello stop)
  process.stdout.write('\n⇩ git fetch --tags...\n');
  try { updateEngine.fetchTags(projectRoot); }
  catch (err) { fail(`git fetch fallito (nessuna modifica applicata): ${err.message}`); }
  if (!updateEngine.existsAt(projectRoot, target.tag, 'package.json')) fail(`la versione ${target.tag} non esiste: nessuna modifica applicata.`);

  // BACKUP
  process.stdout.write('⇩ backup pre-update...\n');
  const backup = backupEngine.createBackup(projectRoot, { reason: 'pre-update', label: `to-${target.version || target.tag}` });
  process.stdout.write(`  ✓ ${path.relative(projectRoot, backup.dir)}\n`);
  nmRollback = path.join(backup.dir, 'node_modules-rollback');

  // STOP
  const stop = await serverControl.stopSelfManaged(projectRoot);
  if (stop.wasRunning && !stop.stopped) {
    fail('il server non si è fermato entro il timeout. Fermalo a mano e riprova.');
  }
  if (stop.stopped) process.stdout.write('ℹ server fermato (SIGTERM).\n');

  // BACK — la versione di arrivo non conosce /data/<plugin>/: cercherebbe gli
  // account in plugins/, non li troverebbe e li ricreerebbe vuoti. Se poi
  // l'aggiornamento fallisce e si torna qui, il prossimo avvio li riporta in /data.
  if (!updateEngine.existsAt(projectRoot, target.tag, 'core/pluginDataFolder.js')) {
    process.stdout.write(`⇩ ${target.tag} non conosce /data/<plugin>/: riporto i file dei plugin in plugins/...\n`);
    const lock = acquireSingleProcessLock({ projectRoot });
    if (!lock.acquired) { fail(`il CMS è ancora in esecuzione (PID ${lock.heldBy.pid}): fermalo e riprova. Nessuna modifica applicata.`); }
    try {
      const back = await relocatePluginData.goBack(projectRoot);
      process.stdout.write(`  ✓ ${back.moved} file di ${back.plugins.length} plugin${back.archive ? ` (registro in ${back.archive})` : ''}\n`);
      if (back.discarded.length > 0) process.stdout.write(`  ℹ in plugins/ c'erano ${back.discarded.length} altre versioni di questi file: sono conservate in ${back.archive}/discarded/\n`);
      if (back.left.length > 0) {
        process.stdout.write('  ⚠ la cartella di prima di questi file è fuori dal progetto, dove non si scrive: restano in data/, e la versione vecchia non li vedrà\n');
        for (const file of back.left.slice(0, 15)) process.stdout.write(`      ${file}\n`);
        if (back.left.length > 15) process.stdout.write(`      … e altri ${back.left.length - 15}\n`);
      }
    } catch (err) {
      fail(`i file dei plugin non si possono riportare in plugins/, e senza la versione ${target.tag} partirebbe senza utenti: ${err.message}\n  Nessuna modifica applicata.`);
    } finally {
      releaseSingleProcessLock({ projectRoot });
    }
  }

  // Record rollback ref + move node_modules aside (rollback offline).
  const rollbackRef = updateEngine.currentRef(projectRoot);
  if (fs.existsSync(nmDir)) { fs.renameSync(nmDir, nmRollback); movedNm = true; }

  const rollback = () => {
    process.stderr.write('↩ rollback in corso...\n');
    try { updateEngine.checkout(projectRoot, rollbackRef); } catch (_) {}
    try { fs.rmSync(nmDir, { recursive: true, force: true }); } catch (_) {}
    if (movedNm && fs.existsSync(nmRollback)) { try { fs.renameSync(nmRollback, nmDir); } catch (_) {} }
  };

  // APPLY
  try {
    process.stdout.write(`⇩ git checkout ${target.tag}...\n`);
    updateEngine.checkout(projectRoot, target.tag);
  } catch (err) { rollback(); fail(`git checkout fallito → rollback eseguito. (${err.message})`); }

  // DEPS (il postinstall del target sincronizza plugin/temi + riallinea i vivi)
  try {
    process.stdout.write(`⇩ npm ${flags.clean ? 'ci' : 'install'}...\n`);
    runNpm(flags.clean ? ['ci'] : ['install']);
  } catch (err) { rollback(); fail(`npm ${flags.clean ? 'ci' : 'install'} fallito → rollback eseguito. (${err.message})`); }

  // SMOKE
  try {
    process.stdout.write('⇩ smoke test...\n');
    execFileSync('node', ['--check', 'index.js'], { cwd: projectRoot, stdio: 'pipe' });
    execFileSync('node', ['-e', 'require.resolve("koa");require.resolve("@koa/router");require.resolve("ejs")'], { cwd: projectRoot, stdio: 'pipe' });
  } catch (err) {
    rollback();
    fail(`smoke test fallito (la nuova versione non parte pulita) → rollback eseguito. (${String(err.message).split('\n')[0]})`);
  }

  // SUCCESS — libera lo spazio del node_modules vecchio.
  if (movedNm && fs.existsSync(nmRollback)) fs.rmSync(nmRollback, { recursive: true, force: true });
  process.stdout.write(`\n✓ aggiornato a ${target.tag}.\n`);
  process.stdout.write('  Riavvia con: npm start\n');
  process.exit(0);
}

main().catch((err) => {
  process.stderr.write(`✗ update: ${err.message}\n`);
  process.exit(1);
});
