/**
 * Censimento dell'IDENTITÀ dei pacchetti bundled: il nome che un plugin o un
 * tema **dichiara** nel proprio descrittore × il nome della **cartella** che lo
 * contiene, e l'unicità di quel nome.
 *
 * ─── IL DIFETTO CHE QUESTO TEST ESISTE PER IMPEDIRE ──────────────────────────
 * `plugins/admin/pluginsInstall.js` questo controllo ce l'ha, e lo fa bene:
 * rifiuta un clone con « Nome plugin incongruente: il repo implica "X" ma
 * pluginDescription.json5 dichiara "Y" ». Ma lo fa **solo per i pacchetti
 * clonati da Git**. I pacchetti **bundled** — quelli che il repository spedisce —
 * non li guarda nessuno.
 *
 * È la forma classica della cucitura scoperta: due rami che fanno la stessa cosa,
 * un controllo presente su uno solo, e nessun test dei due pezzi separati che
 * possa vederlo. Misurato alla scrittura, su 27 plugin e 7 temi:
 *
 *   • `OLD_dbApi`     dichiarava `name: "dbApi"`  → e quindi anche un DUPLICATO,
 *                     perché `plugins/dbApi` dichiara lo stesso nome;
 *   • `exaplePlugin`  dichiarava `name: "examplePlugin"` — il refuso era nella
 *                     CARTELLA, non nel descrittore: il plugin si chiamava in un
 *                     modo per `pluginSys`, che indicizza per nome di cartella, e
 *                     in un altro per sé stesso.
 *
 * Il secondo era registrato come rilievo **C1** in
 * `docs/storia-e-albero-delle-scelte.it.md` — « typo nel nome *del plugin di
 * esempio*, proprio quello che la gente copia » — ed è rimasto aperto per mesi,
 * perché un rilievo scritto in un documento non diventa rosso da solo.
 *
 * ─── PERCHÉ UN CENSIMENTO, E NON DUE TEST SUI DUE CASI ───────────────────────
 * La domanda che individua la classe (CLAUDE.md → *Metodo dei presidi*) è
 * « perché *questi due* e non i loro fratelli? ». La risposta nomina la
 * condizione: perché **ogni** pacchetto bundled dichiara un nome e nessuno lo
 * confronta con la cartella. La classe è « tutti i bundled, plugin **e** temi »,
 * e un censimento diventa rosso anche per il membro NUOVO che nessuno ha ancora
 * classificato. Due test sui due casi trovati sarebbero rimasti verdi per
 * sempre, e sarebbero serviti a niente il giorno del terzo caso.
 *
 * I temi sono inclusi di proposito: hanno lo stesso schema (`themeDescription`
 * con un campo `name`) e **nessuno li aveva mai guardati**. Alla scrittura erano
 * puliti tutti e 7 — ma « puliti oggi » è un fatto, non una garanzia, ed è
 * esattamente ciò che un censimento trasforma in presidio.
 *
 * ─── COME VERIFICARLO PER MUTAZIONE ──────────────────────────────────────────
 * Tre fronti, perché le invarianti verificate sono tre:
 *   • disallineamento: cambia il `name` di un descrittore → il messaggio deve
 *     NOMINARE la cartella, il nome dichiarato e quello atteso;
 *   • duplicazione: fai dichiarare a due cartelle lo stesso nome → entrambe
 *     devono comparire;
 *   • membro nuovo: crea una cartella con un descrittore sbagliato → deve
 *     comparire, non essere saltata in silenzio.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const RADICE = path.join(__dirname, '../..');

/**
 * I due contenitori, col descrittore che ciascuno usa. Sono elencati qui e non
 * dedotti, perché aggiungerne un terzo deve essere una decisione visibile.
 */
const CONTENITORI = [
  { dir: 'plugins', descrittore: 'pluginDescription.json5' },
  { dir: 'themes', descrittore: 'themeDescription.json5' },
];

/**
 * Esenzioni dichiarate — nessuna, e la riga esiste per quando servirà.
 *
 * Una voce va scritta come `{ contenitore, cartella, ragione }`, e la ragione
 * deve dire perché quella cartella può dichiarare un nome diverso senza che il
 * sistema ne soffra. Attenzione: è difficile che ne esista una legittima, visto
 * che `pluginSys` **indicizza per nome di cartella** — un descrittore che dice
 * altro è, per costruzione, un pacchetto che si chiama in due modi. Un'esenzione
 * scritta è una decisione; una tacita è una dimenticanza.
 */
const ESENTI = [];

/** Legge i descrittori di un contenitore. Non lancia: raccoglie e riporta. */
function censisci({ dir, descrittore }) {
  const base = path.join(RADICE, dir);
  const risultato = { dir, descrittore, cartelle: [], ok: [], disallineati: [], illeggibili: [] };
  if (!fs.existsSync(base)) return risultato;

  // `loadJson5` è richiesto qui dentro e non in testa: se il modulo core non
  // fosse caricabile, il fallimento deve parlare del censimento, non di un
  // require anonimo in cima al file.
  const loadJson5 = require(path.join(RADICE, 'core/loadJson5'));

  const esenti = new Set(ESENTI.filter((e) => e.contenitore === dir).map((e) => e.cartella));

  for (const voce of fs.readdirSync(base, { withFileTypes: true })) {
    if (!voce.isDirectory()) continue;
    risultato.cartelle.push(voce.name);
    if (esenti.has(voce.name)) continue;

    const percorso = path.join(base, voce.name, descrittore);
    if (!fs.existsSync(percorso)) {
      risultato.illeggibili.push({ cartella: voce.name, motivo: `${descrittore} assente` });
      continue;
    }
    let descritto;
    try {
      descritto = loadJson5(percorso);
    } catch (err) {
      risultato.illeggibili.push({ cartella: voce.name, motivo: `non parsificabile: ${err.message.split('\n')[0]}` });
      continue;
    }
    const dichiarato = descritto.name;
    if (typeof dichiarato !== 'string' || dichiarato === '') {
      risultato.illeggibili.push({ cartella: voce.name, motivo: 'campo "name" mancante o non stringa' });
      continue;
    }
    if (dichiarato !== voce.name) risultato.disallineati.push({ cartella: voce.name, dichiarato });
    risultato.ok.push({ cartella: voce.name, dichiarato });
  }
  return risultato;
}

const CENSIMENTO = CONTENITORI.map(censisci);

describe('censimento: identità dei pacchetti bundled (nome dichiarato × cartella)', () => {
  test('il censimento ha davvero qualcosa da esaminare (non è un test vuoto)', () => {
    // Senza questo, una scansione rotta renderebbe verdi tutti gli altri test del
    // file: zero pacchetti esaminati = zero disallineamenti trovati.
    const plugins = CENSIMENTO.find((c) => c.dir === 'plugins');
    const themes = CENSIMENTO.find((c) => c.dir === 'themes');

    expect(plugins.cartelle.length).toBeGreaterThan(20);
    expect(themes.cartelle.length).toBeGreaterThan(3);

    // E che stia leggendo i descrittori veri, non cartelle a caso.
    const attesi = ['adminUsers', 'adminAccessControl', 'admin', 'dbApi'];
    const trovati = plugins.ok.map((p) => p.dichiarato);
    const mancanti = attesi.filter((n) => !trovati.includes(n));
    if (mancanti.length) {
      throw new Error(
        'Il censimento non ha letto il descrittore di pacchetti che DEVONO esserci:\n'
        + `  mancanti:  ${mancanti.join(', ')}\n`
        + `  letti:     ${plugins.ok.length} su ${plugins.cartelle.length} cartelle in plugins/\n`
        + 'La scansione non sta guardando dove crede.',
      );
    }
  });

  for (const { dir } of CONTENITORI) {
    describe(`${dir}/`, () => {
      const c = () => CENSIMENTO.find((x) => x.dir === dir);

      test('ogni pacchetto dichiara il nome della propria cartella', () => {
        const { disallineati, descrittore, cartelle } = c();
        if (disallineati.length === 0) return;

        // Il messaggio porta con sé l'evidenza: un «Expected 0, received 2» qui
        // non direbbe NÉ quali pacchetti NÉ cosa dichiarano.
        const righe = disallineati
          .map((d) => `  • ${dir}/${d.cartella}/${descrittore}\n      dichiara: "${d.dichiarato}"\n      atteso:   "${d.cartella}"`)
          .join('\n');
        throw new Error(
          `${disallineati.length} pacchetto/i bundled dichiara/no un nome diverso da quello della\n`
          + `propria cartella, su ${cartelle.length} esaminate.\n\n`
          + `${righe}\n\n`
          + `Perché conta: \`pluginSys\` indicizza per nome di CARTELLA (è la chiave con cui\n`
          + `le dipendenze fra pacchetti vengono risolte), mentre l'installer da Git e la GUI\n`
          + `admin leggono il nome DICHIARATO. Un pacchetto che li ha diversi si chiama in due\n`
          + `modi, e il difetto non si manifesta finché qualcuno non prova a installarlo o a\n`
          + `dipenderne.\n\n`
          + `Il controllo esiste già per i pacchetti CLONATI da Git\n`
          + `(plugins/admin/pluginsInstall.js → "Nome plugin incongruente"): questo censimento\n`
          + `lo estende ai BUNDLED, che quel ramo non guarda.\n\n`
          + `Correggi la cartella o il descrittore — di solito è la cartella, perché il nome\n`
          + `dichiarato è quello che l'autore intendeva. Se la divergenza è voluta, dichiarala\n`
          + `in ESENTI con la sua ragione.`,
        );
      });

      test('nessun nome dichiarato è usato da due cartelle', () => {
        const { ok, descrittore } = c();
        const perNome = new Map();
        for (const { cartella, dichiarato } of ok) {
          if (!perNome.has(dichiarato)) perNome.set(dichiarato, []);
          perNome.get(dichiarato).push(cartella);
        }
        const duplicati = [...perNome.entries()].filter(([, cartelle]) => cartelle.length > 1);
        if (duplicati.length === 0) return;

        const righe = duplicati.map(([nome, cartelle]) => `  • "${nome}" dichiarato da: ${cartelle.join(', ')}`).join('\n');
        throw new Error(
          `${duplicati.length} nome/i dichiarato/i da più di una cartella in ${dir}/.\n\n`
          + `${righe}\n\n`
          + `Due pacchetti che dichiarano lo stesso nome sono indistinguibili per tutto ciò\n`
          + `che legge il descrittore invece della cartella: la GUI admin, l'installer, i\n`
          + `metadata del menu. Il caso tipico è una copia superata lasciata accanto\n`
          + `all'originale — e allora la correzione non è rinominarla, è toglierla: una copia\n`
          + `morta con un nome nuovo resta una copia morta.\n\n`
          + `Controlla anche il descrittore "${descrittore}" di entrambe prima di decidere\n`
          + `quale sia l'originale.`,
        );
      });

      test('nessun descrittore illeggibile (un punto cieco non è un pass)', () => {
        const { illeggibili, descrittore } = c();
        if (illeggibili.length === 0) return;

        const righe = illeggibili.map((i) => `  • ${dir}/${i.cartella}: ${i.motivo}`).join('\n');
        throw new Error(
          `${illeggibili.length} cartella/e in ${dir}/ di cui il censimento NON ha potuto\n`
          + `verificare l'identità. Non è un pass: è un punto cieco, e va chiuso a mano.\n\n`
          + `${righe}\n\n`
          + `Un "${descrittore}" assente o non parsificabile rende il pacchetto invisibile a\n`
          + `questo controllo — e, a seconda del caso, anche a pluginSys. Se la cartella non è\n`
          + `un pacchetto (per esempio materiale di appoggio), non deve stare qui dentro.`,
        );
      });
    });
  }
});
