// Questo file segue lo standard del progetto ital8cms
'use strict';

/**
 * La web root pubblica (`/www`) parte PULITA.
 *
 * PERCHÉ ESISTE
 * -------------
 * `/www` è la cartella dell'**utente**: chi installa ital8cms ci mette il proprio
 * sito. Il CMS non ci mette nulla — né il wizard né il boot — e `.gitignore`
 * esclude `/www/*` con la sola eccezione di `.gitkeep`, che serve unicamente a
 * far sopravvivere la cartella a un clone (senza, `git` non la crea affatto e il
 * file server punterebbe a una directory inesistente).
 *
 * Fra la **v3.21.0** e la **v3.25.0** qui è vissuta una pagina segnaposto
 * committata (`!/www/index.ejs` in `.gitignore`), che faceva rispondere `GET /`
 * con un 200 su un'installazione pulita. È stata **rimossa**: era un file del
 * *progetto* in casa di chi costruisce il sito, e chi lo sostituiva se lo
 * ritrovava in `git status` come modificato. **Il 404 alla radice, finché non
 * esiste una `index.ejs` propria, è quindi il comportamento voluto.**
 *
 * COSA SI PRESIDIA QUI, E PERCHÉ PROPRIO QUESTO
 * ---------------------------------------------
 * Il rischio è **asimmetrico**, ed è la ragione per cui questo test guarda cosa
 * è **versionato** invece di cosa c'è su disco: un file rimesso in `/www` (una
 * pagina di benvenuto, un `favicon.ico`, un `robots.txt` d'esempio) resterebbe
 * **sulla macchina di chi sviluppa** — quindi ogni altro test continuerebbe a
 * passare — ma finirebbe nel pacchetto e comparirebbe a casa di tutti gli altri.
 * Nessuna suite se ne accorgerebbe. Da qui i tre controlli:
 *
 *   1. `/www` è versionata a **un solo file**, `.gitkeep`.
 *   2. `.gitignore` **ignora davvero** qualunque cosa ci finisca dentro — nomi di
 *      file indice compresi, che sono il caso da cui si ricadrebbe nel difetto.
 *   3. `.gitkeep` è l'**unica** eccezione: nessun altro `!/www/...` in `.gitignore`.
 *
 * LA SECONDA WEB ROOT, E PERCHÉ IL CENSIMENTO NON PUÒ FERMARSI A /www
 * -------------------------------------------------------------------
 * `/www` non è l'unica cartella che il CMS serve come `wwwPath`: le suite ne
 * usano una propria, `tests/www`, e il plugin `seo` **non distingue fra le due**
 * — a ogni boot scrive `sitemap.xml` e `robots.txt` nella `wwwPath` che trova
 * configurata. In `/www` quei due file erano già ignorati; in `tests/www` erano
 * **versionati**, e il costo si è visto due volte:
 *
 *   • ogni esecuzione dei test li riscriveva, sporcando il working tree — tanto
 *     che due test (`dirListing`, `httpVerbs`) si erano scritti a mano uno
 *     snapshot-and-restore per rimediare, mentre il teardown Playwright, terzo
 *     membro della stessa famiglia, non ce l'aveva e lasciava il file modificato;
 *   • la sitemap committata era **stantia**: elencava `/i18n-test`, che l'attuale
 *     `sitemapExclude` di `seo` — un pattern che scarta ogni path contenente
 *     « test » — esclude. Il repository mostrava un output che il codice non
 *     produce più, e niente poteva segnalarlo.
 *
 * Da qui la forma del presidio in coda a questo file: non « /www è pulita », ma
 * **nessun `sitemap.xml` o `robots.txt` del repository è versionato**, censito
 * camminando il disco invece di elencare le web root. Così una terza web root
 * introdotta domani entra nel censimento senza che nessuno debba ricordarsene —
 * e senza dover indovinare come avrà dichiarato la propria `wwwPath`.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const PROJECT_ROOT = path.join(__dirname, '../..');
const WWW_GUARDIANO = 'www/.gitkeep';

// `git check-ignore` esce 0 se il path È ignorato, 1 se non lo è. Lavora sulle
// sole regole di esclusione, quindi risponde anche per file che non esistono su
// disco — che è esattamente ciò che serve per sondare nomi ipotetici.
function isIgnorato(relPath) {
  try {
    execFileSync('git', ['check-ignore', '-q', '--no-index', relPath], { cwd: PROJECT_ROOT });
    return true;
  } catch (e) {
    return false;
  }
}

describe('/www — la web root pubblica parte pulita', () => {
  test('è versionata a UN SOLO file: .gitkeep', () => {
    // Qualsiasi altro file qui sarebbe un file del PROGETTO nella cartella
    // dell'UTENTE: invisibile a chi lo aggiunge (resta sulla sua macchina),
    // presente a casa di chiunque installi.
    const versionati = execFileSync('git', ['ls-files', 'www/'], { cwd: PROJECT_ROOT, encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);

    expect(versionati).toEqual([WWW_GUARDIANO]);
  });

  test('.gitkeep NON è ignorato — è ciò che tiene la cartella nel clone', () => {
    // Senza il guardiano git non crea `/www` affatto, e i tre static server di
    // `index.js` punterebbero a una directory inesistente.
    expect({ file: WWW_GUARDIANO, ignorato: isIgnorato(WWW_GUARDIANO) })
      .toEqual({ file: WWW_GUARDIANO, ignorato: false });
  });

  test('qualunque altro file in /www è ignorato — file indice compresi', () => {
    // I nomi cercati da `indexFiles.wwwPath` sono il caso da cui si ricadrebbe
    // nel difetto: è da lì che una pagina di benvenuto tornerebbe.
    const sonde = [
      'www/index.ejs',      // il nome della segnaposto rimossa
      'www/index.html',
      'www/favicon.ico',
      'www/robots.txt',     // generato a runtime dal plugin seo
      'www/sitemap.xml',    // idem
      'www/pagina/annidata.ejs',
    ];

    const esiti = sonde.map((f) => ({ file: f, ignorato: isIgnorato(f) }));

    expect(esiti).toEqual(sonde.map((f) => ({ file: f, ignorato: true })));
  });

  test('.gitkeep è l\'UNICA eccezione dichiarata per /www in .gitignore', () => {
    // Un secondo `!/www/...` rimetterebbe in gioco un file committato senza che
    // i controlli qui sopra debbano per forza accorgersene (un nome fuori dalle
    // sonde passerebbe): questo lo coglie alla fonte, nella regola.
    const gitignore = fs.readFileSync(path.join(PROJECT_ROOT, '.gitignore'), 'utf8');

    const eccezioni = gitignore
      .split('\n')
      .map((riga) => riga.trim())
      .filter((riga) => /^!\/?www\//.test(riga));

    expect(eccezioni).toEqual(['!/www/.gitkeep']);
  });
});

// ── Gli artefatti di `seo`, censiti sull'INDICE GIT invece che sulle web root ──
// Primo tentativo, scartato: dedurre l'elenco delle web root leggendo le
// occorrenze di `wwwPath: '...'` nei sorgenti dei test. Misurato, non funziona —
// la dichiarazione vera passa per una costante (`wwwPath: TEST_WWW_PATH` in
// dirListing.test.js), quindi la scansione MANCAVA il membro che contava e in
// compenso pescava `dirListing.wwwPath: 'true'` e le stringhe dei commenti.
//
// La derivazione qui sotto guarda direttamente la cosa che conta — i file —
// invece dell'impostazione che li fa nascere: qualunque `sitemap.xml` o
// `robots.txt` del repository, ovunque si trovi. Non ha bisogno di sapere cosa
// sia una web root, e trova da sé la terza che nascesse domani, comunque venga
// dichiarata.
const SEO_ARTIFACT_NAMES = ['sitemap.xml', 'robots.txt'];

// ESENZIONI DICHIARATE — nessuna, oggi, ed è un fatto misurato: su disco esistono
// quattro file (i due di `/www` e i due di `tests/www`) e sono tutti output del
// plugin. Il meccanismo resta perché una fixture scritta a mano con questi nomi è
// legittima (un test del parser di robots.txt, per dire): va aggiunta QUI con la
// sua ragione, così l'esenzione è una decisione leggibile invece di una riga
// tolta dal censimento perché dava fastidio.
const FIXTURE_ESENTI = {
  // 'plugins/<x>/tests/fixtures/robots.txt': 'fixture d\'ingresso, non output del plugin',
};

/** Ogni sitemap.xml / robots.txt del repository, dal disco. */
function findSeoArtifactsOnDisk(dir = PROJECT_ROOT, found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'backups') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) findSeoArtifactsOnDisk(full, found);
    else if (SEO_ARTIFACT_NAMES.includes(entry.name)) found.push(path.relative(PROJECT_ROOT, full));
  }
  return found;
}

describe('artefatti generati da `seo` — censimento su tutto il repository', () => {
  const onDisk = findSeoArtifactsOnDisk().filter((f) => !(f in FIXTURE_ESENTI));

  test('il censimento ha davvero trovato gli artefatti (anti-vacuità)', () => {
    // Se la scansione si rompesse e tornasse vuota, i due test sotto sarebbero
    // verdi senza aver guardato niente. Le attese sono le due web root che
    // esistono oggi: una terza le supera, zero le fa fallire.
    const attesi = ['www/sitemap.xml', 'tests/www/sitemap.xml'];
    const mancanti = attesi.filter((f) => !onDisk.includes(f));

    if (mancanti.length > 0) {
      throw new Error(
        'La scansione del repository non ha trovato artefatti che dovrebbero esserci.\n' +
        `  trovati:  ${JSON.stringify(onDisk)}\n` +
        `  mancanti: ${JSON.stringify(mancanti)}\n` +
        '  Sono generati dal plugin `seo` al boot: se non ci sono, o il server non è\n' +
        '  mai stato avviato in questo clone, oppure findSeoArtifactsOnDisk() non\n' +
        '  cammina più dove dovrebbe. Un censimento che non trova nessun membro è\n' +
        '  verde e cieco.'
      );
    }
  });

  test('nessuno di essi è sotto controllo di versione', () => {
    // È il difetto reale: in `tests/www` erano TRACCIATI, quindi ogni boot dei
    // test li riscriveva e la copia nel repository invecchiava senza testimoni —
    // la sitemap committata elencava una pagina che `sitemapExclude` scarta.
    const tracciati = onDisk.filter((f) =>
      execFileSync('git', ['ls-files', '--', f], { cwd: PROJECT_ROOT, encoding: 'utf8' }).trim() !== ''
    );

    if (tracciati.length > 0) {
      throw new Error(
        'Artefatti del plugin `seo` sotto controllo di versione:\n' +
        tracciati.map((f) => `  • ${f}`).join('\n') +
        '\n\n`seo` li rigenera a ogni boot nella wwwPath configurata: tracciarli fa\n' +
        'sporcare il working tree a ogni esecuzione dei test, e lascia nel repository\n' +
        'un output che invecchia in silenzio.\n' +
        'Correzione: `git rm --cached <file>` + una regola in .gitignore.\n' +
        'Se invece è una fixture scritta a mano, dichiarala in FIXTURE_ESENTI con la\n' +
        'sua ragione.'
      );
    }
  });

  test('e .gitignore li ignora davvero', () => {
    // Toglierli dall'indice non basta: senza la regola, il primo `git add -A`
    // dopo un'esecuzione dei test li rimette dentro.
    const nonIgnorati = onDisk.filter((f) => !isIgnorato(f));

    if (nonIgnorati.length > 0) {
      throw new Error(
        'Artefatti di `seo` NON ignorati da .gitignore:\n' +
        nonIgnorati.map((f) => `  • ${f}`).join('\n') +
        '\n\nUn `git add -A` dopo i test li riporterebbe sotto controllo di versione.\n' +
        'Serve una regola esplicita per la web root che li contiene.'
      );
    }
  });
});
