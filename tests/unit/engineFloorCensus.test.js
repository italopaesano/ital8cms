/**
 * Censimento: l'`engines.node` di OGNI dipendenza installata × il floor che
 * `package.json` promette agli utenti.
 *
 * ─── IL DIFETTO CHE QUESTO TEST ESISTE PER IMPEDIRE ──────────────────────────
 * La PR dependabot #413 (`inquirer` 14.3.1 → 15.0.0, 2026-12-13) portava un
 * `engines.node` di `^22.22.2 || ^24.15.0 || >=26.0.0`, mentre questo progetto
 * dichiarava `>=22.13.0`. Quel range ammetteva quattro finestre che inquirer 15
 * rifiuta — 22.13–22.22.1, tutta la 23.x, 24.0–24.14, tutta la 25.x — e la
 * macchina di sviluppo girava Node 22.22.0, cioè dentro la prima. (Dalla v3.80.0
 * il progetto dichiara `^24.15.0 || >=26.0.0` e quelle finestre non ci sono più.)
 *
 * **Il CI era verde, per due ragioni indipendenti, entrambe misurate.**
 *
 *   1. La matrice provava `22.x` e `24.x`, che `actions/setup-node` risolve
 *      all'ULTIMA della linea: Node 22.24.0 e 24.24.0, che soddisfano inquirer 15
 *      senza nemmeno emettere il warning. Il floor PROMESSO non veniva eseguito
 *      da nessuno, mai.
 *   2. Anche eseguendolo non sarebbe fallito: senza `engine-strict`, npm emette
 *      `npm warn EBADENGINE` ed esce **0**. Verificato con un pacchetto
 *      usa-e-getta che dichiara `node: ">=99.0.0"`: warning + exit 0 di default,
 *      `npm error code EBADENGINE` + exit 1 solo con `engine-strict=true`.
 *
 * ─── PERCHÉ UN CENSIMENTO E NON UN TEST SU `inquirer` ────────────────────────
 * La domanda che individua la classe (CLAUDE.md → *Metodo dei presidi*) è
 * « perché *inquirer* e non i suoi fratelli? ». La risposta: perché **ogni**
 * dipendenza dichiara `engines.node` e nessuno confrontava quella dichiarazione
 * con la nostra. La classe è « tutte le dipendenze », quindi il presidio le
 * elenca tutte e diventa rosso quando compare un membro NUOVO che alza
 * l'asticella — non solo per il caso trovato.
 *
 * ─── TUTTO IL RANGE, NON SOLO IL MINIMO ──────────────────────────────────────
 * Confrontare solo la versione minima lascia scoperte le finestre in mezzo: con
 * `>=24.15.0` una dipendenza che esclude la 25 passerebbe inosservata. Si chiede
 * quindi che OGNI versione promessa sia accettata (`semver.subset`).
 *
 * ─── COME VERIFICARLO PER MUTAZIONE ──────────────────────────────────────────
 * Due fronti, come prescritto per i censimenti:
 *   • il difetto: abbassare `FLOOR_ATTESO` o alzare l'`engines` di un pacchetto
 *     in `node_modules` → il messaggio deve NOMINARE il pacchetto, il suo range,
 *     il nostro floor e l'albero in cui sta;
 *   • il membro nuovo: aggiungere un pacchetto con `engines.node` incompatibile
 *     → deve comparire nell'elenco, non essere saltato in silenzio.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const semver = require('semver');

const RADICE = path.join(__dirname, '../..');

/**
 * Esenzioni dichiarate — nessuna, per ora, e la riga esiste per quando servirà.
 *
 * Una voce qui è una DECISIONE, non una dimenticanza: va scritta come
 * `{ nome, ragione }`, e la ragione deve dire perché quel pacchetto può esigere
 * più del nostro floor senza che l'installazione ne soffra. Il caso plausibile è
 * uno strumento di solo sviluppo che non viene mai eseguito da chi installa il
 * CMS — ma attenzione: `EBADENGINE` lo segnala comunque durante un `npm ci`,
 * quindi l'esenzione va pesata, non data per scontata.
 */
const ESENTI = [];

/**
 * Gli alberi di `node_modules` da esaminare: la root più ogni pacchetto
 * self-contained del modello ibrido per-plugin (oggi `plugins/adminMedia`).
 *
 * Includerli non è un dettaglio: un albero per-plugin ha un suo lockfile che
 * `npm audit` e `npm ls` di root non leggono — è lo stesso punto cieco che lo
 * step di CI « Audit self-contained plugin/theme dependencies » esiste per
 * chiudere. Un censimento che guardasse solo la root avrebbe lo stesso buco.
 */
function alberiDaEsaminare() {
  const alberi = [];
  const radiceModuli = path.join(RADICE, 'node_modules');
  if (fs.existsSync(radiceModuli)) alberi.push({ etichetta: 'root', dir: radiceModuli });

  for (const contenitore of ['plugins', 'themes']) {
    const base = path.join(RADICE, contenitore);
    if (!fs.existsSync(base)) continue;
    for (const voce of fs.readdirSync(base, { withFileTypes: true })) {
      if (!voce.isDirectory()) continue;
      const moduli = path.join(base, voce.name, 'node_modules');
      if (fs.existsSync(moduli)) {
        alberi.push({ etichetta: `${contenitore}/${voce.name}`, dir: moduli });
      }
    }
  }
  return alberi;
}

/**
 * Elenca i pacchetti di un albero, scendendo nei `node_modules` annidati e
 * trattando gli scope (`@koa/router`) come un livello in più.
 */
function pacchettiDi(dir, etichetta, acc = []) {
  let voci;
  try { voci = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }

  for (const voce of voci) {
    if (!voce.isDirectory() && !voce.isSymbolicLink()) continue;
    if (voce.name === '.bin' || voce.name === '.package-lock.json') continue;
    const p = path.join(dir, voce.name);

    // Uno scope non è un pacchetto: è una cartella che ne contiene.
    if (voce.name.startsWith('@')) { pacchettiDi(p, etichetta, acc); continue; }

    let manifest = null;
    try { manifest = JSON.parse(fs.readFileSync(path.join(p, 'package.json'), 'utf8')); } catch { /* non è un pacchetto */ }
    if (manifest && manifest.name) {
      acc.push({
        nome: manifest.name,
        versione: manifest.version || '?',
        engines: (manifest.engines && manifest.engines.node) || null,
        albero: etichetta,
      });
    }

    const annidati = path.join(p, 'node_modules');
    if (fs.existsSync(annidati)) pacchettiDi(annidati, etichetta, acc);
  }
  return acc;
}

/** Il floor promesso: la versione minima che `engines.node` ammette. */
function floorDichiarato() {
  const range = JSON.parse(fs.readFileSync(path.join(RADICE, 'package.json'), 'utf8')).engines.node;
  const min = semver.minVersion(range);
  if (!min) throw new Error(`engines.node del progetto non interpretabile: ${range}`);
  return { range, floor: min.version };
}

const { range: RANGE_NOSTRO, floor: FLOOR } = floorDichiarato();
const PACCHETTI = alberiDaEsaminare().flatMap(({ etichetta, dir }) => pacchettiDi(dir, etichetta));
const CON_ENGINES = PACCHETTI.filter((p) => p.engines !== null && !ESENTI.some((e) => e.nome === p.nome));

describe('censimento: engines.node delle dipendenze × il floor promesso dal progetto', () => {
  test('il censimento ha davvero qualcosa da esaminare (non è un test vuoto)', () => {
    // Senza questo, una scansione rotta renderebbe verdi tutti gli altri test
    // del file: zero pacchetti esaminati = zero violazioni trovate.
    expect(PACCHETTI.length).toBeGreaterThan(200);
    expect(CON_ENGINES.length).toBeGreaterThan(50);

    // E che si stia leggendo l'albero vero, non una cartella qualsiasi.
    const attesi = ['koa', 'ejs', 'semver'];
    const mancanti = attesi.filter((n) => !PACCHETTI.some((p) => p.nome === n));
    if (mancanti.length) {
      throw new Error(
        'Il censimento non ha trovato dipendenze che DEVONO esserci — la scansione\n'
        + `non sta leggendo l'albero giusto.\n`
        + `  mancanti:  ${mancanti.join(', ')}\n`
        + `  esaminati: ${PACCHETTI.length} pacchetti in ${alberiDaEsaminare().map((a) => a.etichetta).join(', ')}`,
      );
    }
  });

  test('il floor del progetto è una versione interpretabile', () => {
    expect(semver.valid(FLOOR)).toBeTruthy();
    expect(semver.satisfies(FLOOR, RANGE_NOSTRO)).toBe(true);
  });

  test('ogni dipendenza accetta tutte le versioni di Node che promettiamo agli utenti', () => {
    const colpevoli = [];
    const illeggibili = [];

    for (const p of CON_ENGINES) {
      if (!semver.validRange(p.engines)) { illeggibili.push(p); continue; }
      if (!semver.subset(RANGE_NOSTRO, p.engines)) colpevoli.push(p);
    }

    if (colpevoli.length) {
      // Il messaggio porta con sé l'evidenza: pacchetto, versione, range
      // richiesto, albero, e il nostro floor. Un «Expected 0, received 3» qui
      // sarebbe inutilizzabile (CLAUDE.md → il fallimento deve spiegarsi).
      const righe = colpevoli
        .sort((a, b) => a.nome.localeCompare(b.nome))
        .map((p) => `  • ${p.nome}@${p.versione}  [${p.albero}]\n      esige: ${p.engines}`)
        .join('\n');
      throw new Error(
        `${colpevoli.length} dipendenza/e non accetta/no tutte le versioni di Node che il\n`
        + `progetto promette. Su quelle l'installazione emette "npm warn EBADENGINE"\n`
        + `e PROSEGUE (exit 0): il difetto non si manifesta finché l'utente non incappa\n`
        + `in un'API mancante.\n\n`
        + `  versioni promesse: ${RANGE_NOSTRO}   (package.json → engines.node, minimo ${FLOOR})\n\n`
        + `${righe}\n\n`
        + `Due uscite possibili, entrambe deliberate:\n`
        + `  a) restringere "engines.node" in package.json — è una restrizione VISIBILE\n`
        + `     all'utente, quindi una decisione di progetto e non un bump di routine;\n`
        + `  b) non adottare quella versione della dipendenza, e registrare la ragione\n`
        + `     in TODO.md (come per inquirer 15, PR #413).\n`
        + `Se invece il pacchetto può legittimamente esigere di più, dichiaralo in\n`
        + `ESENTI con la sua ragione: un'esenzione scritta è una decisione, una\n`
        + `tacita è una dimenticanza.`,
      );
    }

    if (illeggibili.length) {
      const righe = illeggibili.map((p) => `  • ${p.nome}@${p.versione} [${p.albero}] → "${p.engines}"`).join('\n');
      throw new Error(
        `${illeggibili.length} pacchetto/i dichiara/no un engines.node che semver non sa\n`
        + `interpretare, quindi il censimento NON ha potuto verificarlo. Non è un pass:\n`
        + `è un punto cieco, e va chiuso a mano.\n\n${righe}`,
      );
    }
  });
});
