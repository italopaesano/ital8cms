/**
 * CENSIMENTO: ogni valore interpolato in HTML dai plugin, lato server, è
 * escapato oppure ESENTATO PER ISCRITTO × REVIEW-2026-12 → A1.
 *
 * ─── PERCHÉ UN CENSIMENTO E NON UN TEST ──────────────────────────────────────
 * La correzione di A1 ha chiuso il campo `icon` di `bootstrapNavbar`. Un test di
 * comportamento su quel campo sarebbe rimasto **verde** davanti al fratello che
 * questo censimento ha trovato alla prima esecuzione:
 * `plugins/adminBootstrapNavbar/main.js` contiene un **secondo renderer**
 * indipendente — quello dell'anteprima — con tre interpolazioni grezze di `icon`
 * tutte sue, che rendono dentro il pannello admin, cioè nel browser di un
 * `root`. Esattamente la forma che la revisione descrive in sezione G: « una
 * correzione raggiunge il punto in cui il difetto è stato trovato ».
 *
 * La domanda che individua la classe è « perché *questo* campo e non i suoi
 * fratelli? ». La risposta: ogni punto in cui un plugin costruisce HTML con un
 * template literal e ci interpola un valore che non ha attraversato un escaper.
 *
 * ─── COSA PRETENDE, E COSA NON PUÒ SAPERE ────────────────────────────────────
 * Questo presidio legge i **sorgenti**, non li esegue, quindi non sa seguire un
 * valore attraverso un'assegnazione: `${attrs.className}` è sicuro perché
 * `attrs.className` è stato costruito con `escapeHtml` trenta righe prima, e
 * nessuna analisi testuale può dimostrarlo.
 *
 * Per questo NON pretende « ogni interpolazione contiene un escaper ». Pretende
 * che ogni interpolazione sia **classificata**: o l'escaper è visibile
 * nell'espressione, o l'espressione sta nel registro ESENZIONI con la sua
 * ragione. Un'interpolazione NUOVA e non classificata rende il test rosso e
 * viene nominata.
 *
 * È il punto che `CLAUDE.md` chiama « esenzioni dichiarate »: senza la ragione
 * scritta accanto, un censimento degenera in una lista che marcisce.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const RADICE = path.join(__dirname, '../../..');

// ─── Cosa conta come escaper ────────────────────────────────────────────────
//
// `JSON.stringify` è qui perché il JSON-LD di `seo` lo usa come base e poi
// escapa a parte i caratteri `<>&` (structuredData.js): la coppia è la forma
// corretta, e il commento in quel file spiega perché il solo stringify non
// basterebbe.
const ESCAPERS = /\b(escapeHtml|escapeAttr|escapeXml|safeIconMarkup|validateIconMarkup|serializeJsonLd|encodeURIComponent|encodeURI|JSON\.stringify)\s*\(/;

/**
 * ESENZIONI DICHIARATE — chiave: `<file relativo>  ::  <espressione>`.
 *
 * Ogni voce è una DECISIONE, non una dimenticanza. Chi aggiunge una riga qui
 * deve poter rispondere a « perché questo valore non può portare un `<` ».
 */
const ESENZIONI = {
  // ── Valori derivati da un escaper, in un'assegnazione che lo scanner non segue
  'plugins/bootstrapNavbar/lib/navbarRenderer.js  ::  leftItems': 'HTML già composto da renderItems(), i cui campi sono escapati uno per uno',
  'plugins/bootstrapNavbar/lib/navbarRenderer.js  ::  rightItems': 'idem',
  'plugins/bootstrapNavbar/lib/navbarRenderer.js  ::  subItemsHtml': 'HTML già composto da renderDropdownSubItem()',
  'plugins/bootstrapNavbar/lib/navbarRenderer.js  ::  positionClass': 'ternario fra due stringhe letterali',
  'plugins/bootstrapNavbar/lib/navbarRenderer.js  ::  offcanvasPosition': 'ternario fra due stringhe letterali',
  'plugins/adminBootstrapNavbar/main.js  ::  leftHtml': 'HTML già composto da renderPreviewItems()',
  'plugins/adminBootstrapNavbar/main.js  ::  rightHtml': 'idem',
  'plugins/adminBootstrapNavbar/main.js  ::  subItems': 'HTML già composto nello stesso map, campi escapati uno per uno',
  'plugins/adminBootstrapNavbar/main.js  ::  positionClass': 'ternario fra due stringhe letterali',
  'plugins/adminBootstrapNavbar/main.js  ::  indicatorClass': 'da getVisibilityIndicator(), che restituisce classi letterali',
  'plugins/adminBootstrapNavbar/main.js  ::  indicatorBadge': 'idem: markup di badge costruito con etichette letterali',
  'plugins/adminBootstrapNavbar/main.js  ::  subIndicator.class': 'idem',
  'plugins/adminBootstrapNavbar/main.js  ::  subIndicator.badge': 'idem',
  // « Sono numeri » era la ragione scritta qui, ed era falsa: vengono dal file della
  // navbar. Provato con valori ostili in tests/unit/adminBootstrapNavbar/hostileNavbar.test.js.
  'plugins/adminBootstrapNavbar/main.js  ::  roles': 'escapato dove è costruito, poche righe sopra',
  'plugins/media/lib/pictureRenderer.js  ::  attrs.className': 'costruito con escapeHtml(options.className) alla riga 69',
  'plugins/media/lib/pictureRenderer.js  ::  attrs.loading': 'ternario fra "lazy" ed "eager", stringhe letterali',
  'plugins/media/lib/pictureRenderer.js  ::  imgSrcset': 'costruito da srcsetFor(), che escapa ogni URL',
  'plugins/media/lib/pictureRenderer.js  ::  srcsetFor(byFormat[fmt])': 'srcsetFor() escapa ogni URL che compone',
  'plugins/media/lib/pictureRenderer.js  ::  dims': 'width/height numerici, da un manifest generato dal plugin',
  'plugins/media/lib/pictureRenderer.js  ::  MIME_BY_FORMAT[fmt]': 'lettura di una tabella costante del modulo',
  'plugins/seo/lib/sitemapGenerator.js  ::  entry.priority': 'numero, normalizzato dal generatore prima di arrivare qui',

  // ── Valori di configurazione, scritti da chi già controlla il server
  'plugins/admin/pluginsInstall.js  ::  repoPrefix': 'prefisso di repo da ital8Config, scrivibile solo dal ruolo [0,1]',
  'plugins/admin/themesInstall.js  ::  repoPrefix': 'idem',
  'plugins/adminUsers/main.js  ::  ital8Conf.pluginPagesPrefix': 'chiave di ital8Config.json5, non input utente',
  'plugins/bootstrap/main.js  ::  ital8Conf.apiPrefix': 'idem',
  'plugins/adminUsers/main.js  ::  ital8Conf.globalPrefix': 'idem',
  'plugins/bootstrap/main.js  ::  ital8Conf.globalPrefix': 'idem',
  'plugins/exampleComplete/main.js  ::  passData.apiPrefix': 'idem: index.js lo compone da globalPrefix e apiPrefix',
  'plugins/exampleComplete/main.js  ::  pluginData.counter': 'contatore numerico del plugin di esempio (la premessa è verificata in fondo al file)',

  // ── Nomi che vengono dal filesystem o dal codice, non da una richiesta
  'plugins/bootstrap/main.js  ::  pluginName': 'nome della cartella del plugin (path.basename(__dirname))',
  'plugins/exampleComplete/main.js  ::  pluginName': 'idem',
  'plugins/adminBootstrapNavbar/lib/navbarTemplates.js  ::  navbarName': 'nome file validato da resolveAndValidateFilePath() prima di arrivare qui',

  // ── Composizioni locali di markup già classificato
  'plugins/adminBootstrapNavbar/main.js  ::  rightHtml ? `<hr class="my-2"><ul class="navbar-nav flex-column">${rightHtml}</ul>` : \'\'':
    'ternario attorno a rightHtml, già esentato sopra',
  'plugins/bootstrapNavbar/lib/navbarRenderer.js  ::  rightItems ? `<hr class="my-2"> <ul class="navbar-nav flex-column"> ${rightItems} </ul>` : \'\'':
    'ternario attorno a rightItems, già esentato sopra',
  'plugins/adminUsers/main.js  ::  message': 'variabile locale composta poche righe sopra, con lo username escapato',
};

/**
 * ESENZIONE DI AMBITO: il codice che gira nel BROWSER.
 *
 * I file sotto `adminWebSections/` sono JavaScript lato client: costruiscono
 * HTML con `innerHTML` a partire da dati che le API hanno **già** escapato
 * (LIVELLO 1 della difesa XSS del progetto), e usano a loro volta
 * l'`escapeHtml.js` del tema admin (LIVELLO 2). Sono una superficie reale, ma
 * una superficie DIVERSA, con un suo presidio: mescolarli qui darebbe un
 * censimento di 184 voci in cui le 84 che contano non si vedono più.
 *
 * ⚠️ Se qualcuno sposta logica di rendering server-side dentro
 * `adminWebSections/`, questo censimento smette di guardarla. È il limite
 * dichiarato di questa riga.
 */
const AMBITO_ESCLUSO = ['/adminWebSections/'];

// ─── Scanner ────────────────────────────────────────────────────────────────

function sorgenti(dir, acc = []) {
  for (const voce of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, voce.name);
    if (voce.isDirectory()) {
      if (['tests', 'node_modules', 'backups', 'webPages'].includes(voce.name)) continue;
      sorgenti(p, acc);
      continue;
    }
    if (voce.name.endsWith('.js')) acc.push(p);
  }
  return acc;
}

/** Toglie i commenti: un'interpolazione dentro un commento non è codice. */
function senzaCommenti(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((riga) => (/^\s*(\/\/|\*)/.test(riga) ? '' : riga))
    .join('\n');
}

/** I template literal del sorgente, rispettando l'annidamento di `${...}`. */
function templateLiterals(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    if (src[i] === '`') {
      let j = i + 1;
      let depth = 0;
      while (j < src.length) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '$' && src[j + 1] === '{') { depth++; j += 2; continue; }
        if (src[j] === '}' && depth > 0) { depth--; j++; continue; }
        if (src[j] === '`' && depth === 0) break;
        j++;
      }
      out.push(src.slice(i, j + 1));
      i = j + 1;
      continue;
    }
    i++;
  }
  return out;
}

/** Le espressioni `${...}` di un template literal. */
function interpolazioni(lit) {
  const out = [];
  let i = 0;
  while (i < lit.length) {
    if (lit[i] === '$' && lit[i + 1] === '{') {
      let j = i + 2;
      let depth = 1;
      while (j < lit.length && depth > 0) {
        if (lit[j] === '{') depth++;
        else if (lit[j] === '}') depth--;
        if (depth === 0) break;
        j++;
      }
      out.push(lit.slice(i + 2, j).trim());
      i = j + 1;
      continue;
    }
    i++;
  }
  return out;
}

const PRODUCE_HTML = /<\/?[a-zA-Z]/;

/**
 * La chiave del registro: file + espressione, con gli spazi NORMALIZZATI.
 *
 * Un'espressione può occupare più righe (un ternario che compone markup), e
 * trascriverne l'indentazione esatta dentro ESENZIONI rende il registro fragile:
 * una riformattazione del sorgente invaliderebbe la voce senza che sia cambiata
 * una decisione. Succede davvero - è successo scrivendo questo file.
 */
function chiaveDi(rel, espressione) {
  return `${rel}  ::  ${espressione.replace(/\s+/g, ' ')}`;
}

/**
 * Classifica un'espressione che è un identificatore nudo, risalendo alle sue
 * dichiarazioni nello STESSO file.
 *
 * ⚠️ Pretende che TUTTE le dichiarazioni di quel nome portino un escaper, non
 * la prima. Guardare solo la prima sarebbe un buco con la forma esatta del
 * difetto di A1: `navbarRenderer.js` dichiara `const icon = ...` in TRE funzioni
 * diverse, e prima della correzione una sola di esse era innocua. Un
 * classificatore che si fermasse alla prima corrispondenza avrebbe dichiarato
 * sicure anche le altre due.
 *
 * @returns {'derivata'|'letterale'|null} - null = non classificabile da qui
 */
function classificaIdentificatore(espressione, src) {
  if (!/^[A-Za-z_$][\w$]*$/.test(espressione)) return null;

  const dichiarazioni = [
    ...src.matchAll(new RegExp('(?:const|let|var)\\s+' + espressione + '\\s*=([^;]*);', 'g')),
  ].map((m) => m[1]);

  if (dichiarazioni.length === 0) return null;

  if (dichiarazioni.every((rhs) => ESCAPERS.test(rhs))) return 'derivata';

  // Nessuna chiamata di funzione e nessun accesso a proprietà: il valore non può
  // venire che da letterali presenti nel file.
  if (dichiarazioni.every((rhs) => !/\w+\s*\(/.test(rhs) && !/[A-Za-z_$][\w$]*\s*\./.test(rhs))) {
    return 'letterale';
  }

  return null;
}

/** Censisce: ritorna { esaminate, escapate, esentate, nonClassificate }. */
function censisci() {
  const esito = { esaminate: 0, escapate: 0, esentate: 0, nonClassificate: [] };

  for (const file of sorgenti(path.join(RADICE, 'plugins'))) {
    const rel = path.relative(RADICE, file);
    if (AMBITO_ESCLUSO.some((frammento) => rel.includes(frammento))) continue;

    const src = senzaCommenti(fs.readFileSync(file, 'utf8'));
    const literals = templateLiterals(src).filter((l) => PRODUCE_HTML.test(l));

    const espressioni = new Set();
    for (const lit of literals) for (const e of interpolazioni(lit)) espressioni.add(e);

    for (const espressione of espressioni) {
      esito.esaminate++;
      const chiave = chiaveDi(rel, espressione);

      if (ESCAPERS.test(espressione)) { esito.escapate++; continue; }
      if (classificaIdentificatore(espressione, src) !== null) { esito.escapate++; continue; }
      if (Object.hasOwn(ESENZIONI, chiave)) { esito.esentate++; continue; }

      esito.nonClassificate.push(chiave);
    }
  }

  return esito;
}

// ─── Il presidio ────────────────────────────────────────────────────────────

describe('censimento delle interpolazioni grezze nei plugin (lato server)', () => {
  test('ogni interpolazione è escapata o esentata per iscritto', () => {
    const esito = censisci();

    if (esito.nonClassificate.length > 0) {
      throw new Error(
        `${esito.nonClassificate.length} interpolazione/i NON CLASSIFICATA/E in HTML costruito da un plugin.\n\n` +
        esito.nonClassificate.map((v) => `  • ${v}`).join('\n') +
        `\n\nOgnuna va chiusa in uno di questi tre modi:\n` +
        `  1. far passare il valore da un escaper (${'escapeHtml / escapeAttr / escapeXml / validateIconMarkup'});\n` +
        `  2. aggiungerla a ESENZIONI in questo file, CON LA RAGIONE per cui non può portare un '<';\n` +
        `  3. se è codice che gira nel browser, spostarla sotto adminWebSections/ — ma allora leggi\n` +
        `     il commento di AMBITO_ESCLUSO, perché questo censimento smette di guardarla.\n\n` +
        `Totale esaminate: ${esito.esaminate} (escapate: ${esito.escapate}, esentate: ${esito.esentate}).`
      );
    }

    expect(esito.nonClassificate).toEqual([]);
  });

  test('il registro delle esenzioni non contiene voci morte', () => {
    // Un'esenzione che non corrisponde più a nessuna interpolazione è una riga
    // che qualcuno leggerà come una decisione ancora valida. Vale la stessa
    // ragione per cui le esenzioni portano scritta la loro ragione.
    const esito = censisci();
    const vive = new Set();

    for (const file of sorgenti(path.join(RADICE, 'plugins'))) {
      const rel = path.relative(RADICE, file);
      if (AMBITO_ESCLUSO.some((f) => rel.includes(f))) continue;
      const src = senzaCommenti(fs.readFileSync(file, 'utf8'));
      for (const lit of templateLiterals(src).filter((l) => PRODUCE_HTML.test(l))) {
        for (const e of interpolazioni(lit)) vive.add(chiaveDi(rel, e));
      }
    }

    const morte = Object.keys(ESENZIONI).filter((chiave) => !vive.has(chiave));
    if (morte.length > 0) {
      throw new Error(
        `${morte.length} esenzione/i non corrisponde/ono più a un'interpolazione reale:\n` +
        morte.map((v) => `  • ${v}`).join('\n') +
        `\n\nVanno rimosse da ESENZIONI: il codice che le motivava è cambiato.\n` +
        `(Censite in totale: ${esito.esaminate}.)`
      );
    }

    expect(morte).toEqual([]);
  });

  test('il campo icon delle navbar è coperto in ENTRAMBI i renderer', () => {
    // La ragione per cui questo censimento esiste. `icon` è l'unico campo
    // deliberatamente grezzo, e vive in DUE renderer indipendenti: quello
    // pubblico e quello dell'anteprima admin. Questa asserzione è l'unica che
    // nomina i file, perché è l'unica che difende un fatto già costato un
    // rilievo.
    const renderer = [
      'plugins/bootstrapNavbar/lib/navbarRenderer.js',
      'plugins/adminBootstrapNavbar/main.js',
    ];

    for (const rel of renderer) {
      const src = senzaCommenti(fs.readFileSync(path.join(RADICE, rel), 'utf8'));
      const grezze = [];

      for (const lit of templateLiterals(src).filter((l) => PRODUCE_HTML.test(l))) {
        for (const e of interpolazioni(lit)) {
          if (/^(item|subItem)\.icon$/.test(e)) grezze.push(e);
        }
      }

      // E le assegnazioni: `const icon = item.icon ? ...` deve passare dal controllo.
      const assegnazioni = src.match(/const (?:icon|subIcon) = \w+\.icon \?[^;]*/g) || [];
      const senzaControllo = assegnazioni.filter((a) => !ESCAPERS.test(a));

      if (grezze.length > 0 || senzaControllo.length > 0) {
        throw new Error(
          `Il campo \`icon\` è interpolato SENZA controllo in ${rel}.\n` +
          (grezze.length ? `  interpolazioni dirette: ${grezze.join(', ')}\n` : '') +
          (senzaControllo.length ? `  assegnazioni senza escaper:\n    ${senzaControllo.join('\n    ')}\n` : '') +
          `\nÈ il difetto di REVIEW-2026-12 → A1, e la ragione per cui un test del solo\n` +
          `renderer pubblico non bastava: i renderer sono DUE.`
        );
      }
    }
  });
});

describe('la premessa di una esenzione: il contatore di exampleComplete resta un numero', () => {
  // The census exempts `pluginData.counter` because it is a number, but a PUBLIC
  // route changes it: if the route accepted a string, the sum would become a
  // concatenation and the payload would reach every page through the header hook.
  const plugin = require('../../../plugins/exampleComplete/main.js');
  const increment = plugin.getRouteArray().find((r) => r.path === '/increment');
  const header = () => plugin.getHooksPage().get('header')({});
  const post = async (body) => {
    const ctx = { request: { body } };
    await increment.handler(ctx);
    return ctx;
  };

  test.each([
    ['HTML', '<img src=x onerror=alert(1)>'],
    ['stringa numerica', '5'],
    ['array', ['<b>']],
    ['null', null],
    ['decimale', 1.5],
  ])('amount %s → 400 e la pagina non cambia', async (_, amount) => {
    const before = header();
    const ctx = await post({ amount });
    expect({ status: ctx.status, header: header() }).toEqual({ status: 400, header: before });
  });

  test('amount intero o assente → il contatore avanza', async () => {
    const start = (await post({ amount: 0 })).body.newValue;
    expect((await post({ amount: 2 })).body.newValue).toBe(start + 2);
    expect((await post({})).body.newValue).toBe(start + 3);
  });
});
