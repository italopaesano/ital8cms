// Questo file segue lo standard del progetto ital8cms
'use strict';

/**
 * Ogni cartella `backups/` COMMITTATA (cioè con un `.gitkeep` tracciato da
 * git) deve avere il proprio CONTENUTO ignorato da .gitignore.
 *
 * PERCHÉ ESISTE
 * -------------
 * `core/safeConfigWrite.js` scrive i backup (`.bak`) dentro una cartella
 * `backups/` nel plugin admin stesso. Se quella cartella porta un `.gitkeep`
 * committato (per esistere già al clone) ma `.gitignore` non ne ignora il
 * contenuto, OGNI salvataggio dalla GUI fa comparire un file nuovo e mai
 * ignorato in `git status` — per sempre, su qualunque installazione che ha
 * usato quella GUI almeno una volta.
 *
 * Misurata DUE volte, sulla stessa identica classe di difetto:
 * `plugins/adminUrlRedirect/backups/.gitkeep` e
 * `plugins/adminBootstrapNavbar/backups/.gitkeep` — entrambi chiusi con una
 * riga in `.gitignore`. Un test che elenca a mano i due nomi non vedrebbe un
 * terzo plugin che ripete l'errore domani: qui si scorrono TUTTI i `.gitkeep`
 * sotto una cartella `backups/` che git ha davvero in carico, invece di
 * elencarli.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const PROJECT_ROOT = path.join(__dirname, '../..');

// `git check-ignore` esce 0 se il path È ignorato, 1 se non lo è. Con
// `--no-index` lavora sulle sole regole di esclusione, quindi risponde anche
// per file che non esistono su disco — esattamente ciò che serve per sondare
// un nome ipotetico come un futuro file di backup.
function isIgnorato(relPath) {
  try {
    execFileSync('git', ['check-ignore', '-q', '--no-index', relPath], { cwd: PROJECT_ROOT });
    return true;
  } catch (e) {
    return false;
  }
}

const guardiani = execFileSync('git', ['ls-files'], { cwd: PROJECT_ROOT, encoding: 'utf8' })
  .split('\n')
  .filter((riga) => /\/backups\/\.gitkeep$/.test(riga));

describe('ogni backups/.gitkeep committato ha il contenuto ignorato', () => {
  test('il censimento ha trovato almeno un guardiano da verificare', () => {
    // Senza questa guardia, una lista vuota (il guardiano rinominato, la
    // cartella rimossa) farebbe passare `test.each` sotto senza controllare
    // nulla — un censimento che non trova nessuno non è un censimento pulito,
    // è un censimento spento.
    expect(guardiani.length).toBeGreaterThan(0);
  });

  test.each(guardiani)('%s: una scrittura dentro la stessa cartella è ignorata', (guardiano) => {
    const sonda = path.join(path.dirname(guardiano), 'probe.bak');
    expect(isIgnorato(sonda)).toBe(true);
  });

  // Con o senza .gitkeep: dentro ci sono configurazioni vere, sali e chiavi compresi.
  test('la cartella backups/ di ogni plugin è ignorata', () => {
    const plugin = fs.readdirSync(path.join(PROJECT_ROOT, 'plugins'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    expect(plugin.length).toBeGreaterThan(20);
    expect(plugin.filter((nome) => !isIgnorato(`plugins/${nome}/backups/pluginConfig.json5.x.bak`))).toEqual([]);
  });

  // /data può essere un collegamento a un altro disco. Con un file tracciato al suo interno
  // git lo vedrebbe mancante, `npm run update` si rifiuterebbe, e `git checkout` metterebbe
  // al posto del collegamento una cartella vuota: un sito senza utenti.
  test('di /data non è tracciato nulla, ed è ignorata anche se è un collegamento', () => {
    expect(execFileSync('git', ['ls-files', 'data'], { cwd: PROJECT_ROOT, encoding: 'utf8' })).toBe('');
    const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8-dataLink-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: clone });
      fs.copyFileSync(path.join(PROJECT_ROOT, '.gitignore'), path.join(clone, '.gitignore'));
      fs.symlinkSync(os.tmpdir(), path.join(clone, 'data'));
      expect(execFileSync('git', ['status', '--porcelain'], { cwd: clone, encoding: 'utf8' })).toBe('?? .gitignore\n');
    } finally {
      fs.rmSync(clone, { recursive: true, force: true });
    }
  });

  test('il guardiano stesso NON è ignorato — altrimenti git non lo avrebbe tracciato', () => {
    for (const guardiano of guardiani) {
      expect(isIgnorato(guardiano)).toBe(false);
    }
  });
});
