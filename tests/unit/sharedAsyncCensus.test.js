/**
 * CENSIMENTO: chi chiama una funzione ASINCRONA dell'oggetto condiviso la attende
 * (fase 2 dello shutdown, revisione del 16/12/2026).
 *
 * ─── LA CLASSE, e perché è una classe ───────────────────────────────────────
 * Due rilievi della revisione avevano la **stessa causa unica**: la propagazione
 * dell'`async` si era fermata prima dei chiamanti. `adminAnalytics` leggeva i file
 * JSONL **prima** che `flushNow()` li avesse scritti (misurato: subito dopo un
 * flush non atteso `listDataFiles()` restituisce `[]`), e `adminSentinel`
 * rispondeva `flushed: true` su una write ancora accodata.
 *
 * La domanda che individua la classe — « perché questi due e non i loro
 * fratelli? » — ha una risposta precisa: **una funzione `async` chiamata senza
 * `await` non dà alcun errore**. Restituisce una promessa che nessuno guarda, il
 * codice prosegue, e il difetto si manifesta come un dato vecchio — mai come
 * un'eccezione. Nessun test del singolo plugin può coglierlo: il plugin è
 * corretto, è la **cucitura** col suo twin admin a essere rotta.
 *
 * ─── COSA DIFENDE: il futuro ────────────────────────────────────────────────
 * Ogni volta che una funzione dell'oggetto condiviso diventerà asincrona, questo
 * censimento chiederà ai suoi chiamanti di attenderla.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const PLUGINS_DIR = path.join(__dirname, '..', '..', 'plugins');

/**
 * Le funzioni asincrone degli oggetti condivisi, **derivate dai fornitori** invece
 * che elencate a mano.
 *
 * ⚠ PERCHÉ DERIVATE, e non un elenco. La prima stesura aveva una lista di nomi
 * (`flushNow`, `reloadConfig`, …) e segnalava **due falsi positivi**:
 * `adminCsrfProtection` e `adminRateLimiter` chiamano una `reloadConfig()` che nei
 * **loro** fornitori è `function reloadConfig()`, cioè SINCRONA. Il censimento
 * puniva chi chiamava correttamente una funzione sincrona, solo perché un altro
 * plugin ne ha una omonima asincrona: era ancorato alla **grafia** e non
 * all'**invariante**, cioè l'errore che il Metodo dei presidi mette in guardia.
 *
 * Ora si legge il fornitore: una proprietà dichiarata `async` dentro
 * `getObjectToShareToOthersPlugin()` è asincrona, e solo le sue chiamate vanno
 * attese. L'elenco non può più marcire, perché non esiste.
 *
 * @returns {Map<string, Set<string>>} plugin fornitore → nomi delle sue funzioni async
 */
function derivaFunzioniAsincrone(mainFiles) {
  const perPlugin = new Map();
  for (const file of mainFiles) {
    const sorgente = fs.readFileSync(file, 'utf8');

    // ⚠ Si cerca la DEFINIZIONE, non la prima menzione. `indexOf` trovava la
    // citazione dentro il JSDoc in cima al file — su `csrfProtection` l'estrazione
    // produceva un corpo di **91 caratteri** invece di migliaia, e il censimento
    // guardava nel posto sbagliato dichiarandosi verde. È il terzo presidio
    // strutturale di questo lavoro che inciampa sullo stesso errore: ancorarsi a
    // una stringa invece che alla forma del codice.
    const definizione = /^\s*(?:async\s+)?getObjectToShareToOthersPlugin\s*\(/m.exec(sorgente);
    if (!definizione) continue;
    const inizio = definizione.index;

    // Dalla firma fino alla chiusura del metodo, contando le graffe del CORPO
    // (non quelle dei parametri destrutturati: si parte dopo la `)`).
    let i = sorgente.indexOf('(', inizio);
    let tonde = 0;
    for (; i < sorgente.length; i += 1) {
      if (sorgente[i] === '(') tonde += 1;
      else if (sorgente[i] === ')') { tonde -= 1; if (tonde === 0) { i += 1; break; } }
    }
    let graffe = 0;
    const partenza = sorgente.indexOf('{', i);
    let fine = partenza;
    for (; fine < sorgente.length; fine += 1) {
      if (sorgente[fine] === '{') graffe += 1;
      else if (sorgente[fine] === '}') { graffe -= 1; if (graffe === 0) break; }
    }
    let corpo = sorgente.slice(partenza, fine + 1);

    // ⚠ SEGUE UN LIVELLO DI DELEGA. `csrfProtection` fa
    // `return buildSharedApi();`: il corpo del metodo è legittimamente di 91
    // caratteri e non contiene nessuna proprietà. Senza seguire la delega il
    // censimento aveva un buco su un plugin intero — e la guardia del `return`
    // passava, perché un `return` c'è.
    const delega = /return\s+(\w+)\s*\(\s*\)\s*;/.exec(corpo);
    if (delega) {
      const nome = delega[1];
      const def = new RegExp(`(?:function\\s+${nome}\\s*\\(|const\\s+${nome}\\s*=)`).exec(sorgente);
      if (def) {
        let g = 0;
        const p0 = sorgente.indexOf('{', def.index);
        let p1 = p0;
        for (; p1 < sorgente.length; p1 += 1) {
          if (sorgente[p1] === '{') g += 1;
          else if (sorgente[p1] === '}') { g -= 1; if (g === 0) break; }
        }
        const corpoDelegato = sorgente.slice(p0, p1 + 1);
        if (/\breturn\b/.test(corpoDelegato)) corpo = corpoDelegato;
      }
    }

    // ⚠ I COMMENTI VANNO VIA PRIMA DI CERCARE. In `csrfProtection` le proprietà
    // dello shorthand portano un commento in coda (`getStats,  // KPI…`), che il
    // riconoscimento `^\\s+(\\w+),\\s*$` non matcha: il censimento non le vedeva.
    corpo = corpo
      .replace(/\/\*[\s\S]*?\*\//g, (b) => b.replace(/[^\n]/g, ' '))
      .split('\n')
      .map((r) => r.replace(/\/\/.*$/, ''))
      .join('\n');

    const nomi = new Set();

    // Forma 1: `nome: async (` — la funzione è dichiarata inline.
    for (const m of corpo.matchAll(/(\w+)\s*:\s*async\s*[(\w]/g)) nomi.add(m[1]);
    // Forma 2: `async nome(` — metodo abbreviato async.
    for (const m of corpo.matchAll(/\basync\s+(\w+)\s*\(/g)) nomi.add(m[1]);

    // ⚠ Forma 3: lo SHORTHAND `{ nome }`, dove la funzione è dichiarata altrove
    // nel file. Era il buco della prima stesura, scoperto dalla mutazione: rendere
    // `async` una funzione esposta così NON faceva decadere la sua esenzione.
    // Non è un caso di nicchia — misurato: sei plugin la usano, fino a nove
    // proprietà ciascuno (`csrfProtection` 9, `idleWatch` 8, `media` 4).
    for (const m of corpo.matchAll(/^\s{4,}(\w+),\s*$/gm)) {
      const nome = m[1];
      const dichiarataAsync = new RegExp(
        `async\\s+function\\s+${nome}\\s*\\(`
        + `|const\\s+${nome}\\s*=\\s*async\\s*[(\\w]`
        + `|let\\s+${nome}\\s*=\\s*async\\s*[(\\w]`
      ).test(sorgente);
      if (dichiarataAsync) nomi.add(nome);
    }

    // ⚠ LA GUARDIA DELLA GUARDIA, ancorata a un INVARIANTE e non a una lunghezza.
    // Il corpo estratto deve contenere un `return`: è ciò che distingue il corpo
    // di un metodo da un frammento qualsiasi. La prima stesura usava una soglia di
    // 50 caratteri e puniva `adminMedia`, che restituisce `{}` — venti caratteri
    // del tutto legittimi, perché quel plugin non condivide nulla.
    if (!/\breturn\b/.test(corpo)) {
      throw new Error(
        `estrazione fallita su ${file}: il corpo di `
        + `getObjectToShareToOthersPlugin() non contiene un \`return\` `
        + `(${corpo.length} caratteri estratti).\n`
        + `  Il censimento guarderebbe nel posto sbagliato dichiarandosi verde.`
      );
    }

    if (nomi.size > 0) perPlugin.set(path.basename(path.dirname(file)), nomi);
  }
  return perPlugin;
}

/**
 * ESENZIONI DICHIARATE, con la loro ragione.
 */
const ESENZIONI = Object.freeze({
  'plugins/adminCsrfProtection/main.js:226': {
    fornitore: 'csrfProtection',
    funzione: 'reloadConfig',
    ragione: 'il fornitore di QUESTA chiamata è `csrfProtection`, la cui '
      + '`reloadConfig()` è SINCRONA (`function reloadConfig()`). Finisce fra i '
      + 'sospetti solo perché `urlRedirect` ne ha una omonima asincrona, e una '
      + 'chiamata `x.reloadConfig(` non dice quale fornitore sia `x`.',
  },
  'plugins/adminRateLimiter/main.js:361': {
    fornitore: 'rateLimiter',
    funzione: 'reloadConfig',
    ragione: 'stesso caso: la `reloadConfig()` di `rateLimiter` è SINCRONA, e '
      + 'l\'omonimia con quella di `urlRedirect` la fa comparire fra i sospetti.',
  },
});

/** Tutti i `main.js` dei plugin. */
function elencaMain() {
  const out = [];
  for (const voce of fs.readdirSync(PLUGINS_DIR, { withFileTypes: true })) {
    if (!voce.isDirectory()) continue;
    const f = path.join(PLUGINS_DIR, voce.name, 'main.js');
    if (fs.existsSync(f)) out.push(f);
  }
  return out;
}

/** Righe di codice, senza commenti. */
function codiceDi(file) {
  return fs.readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, (b) => b.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((r) => r.replace(/\/\/.*$/, ''));
}

describe('censimento: le funzioni asincrone dell\'oggetto condiviso sono attese', () => {
  const main = elencaMain();

  test('il censimento trova dei main.js da censire', () => {
    // La guardia della guardia: una scansione rotta renderebbe tutto verde su un
    // insieme vuoto.
    expect(main.length).toBeGreaterThan(10);
  });

  test('ogni chiamata è preceduta da await (o return)', () => {
    const colpevoli = [];
    const perPlugin = derivaFunzioniAsincrone(main);

    // L'unione di tutti i nomi async: una chiamata `x.fn(` non dice QUALE
    // fornitore sia `x`, quindi si verifica contro l'unione. Un falso positivo
    // resta possibile solo se due plugin hanno una funzione omonima, una async e
    // una no — e in quel caso attendere la sincrona è innocuo.
    const asincrone = new Set();
    for (const nomi of perPlugin.values()) for (const n of nomi) asincrone.add(n);

    for (const file of main) {
      const relativo = path.relative(path.join(__dirname, '..', '..'), file);
      codiceDi(file).forEach((riga, i) => {
        for (const fn of asincrone) {
          // Una CHIAMATA: `qualcosa.fn(`. Non la definizione (`fn:` o `fn(`).
          const chiamata = new RegExp(`\\b[A-Za-z_$][\\w$]*\\.${fn}\\s*\\(`);
          if (!chiamata.test(riga)) continue;

          // Attesa, restituita, o concatenata: tutte e tre vanno bene — chi fa
          // `.then()` o `.catch()` ha comunque in mano la promessa.
          const indice = riga.search(chiamata);
          const prima = riga.slice(0, indice);
          const dopo = riga.slice(indice);
          const gestita = /\bawait\s+$/.test(prima)
            || /\breturn\s+$/.test(prima)
            || /=>\s*$/.test(prima)
            || /\)\s*\.(then|catch|finally)\b/.test(dopo)
            || /typeof\s+$/.test(prima);
          if (gestita) continue;

          const chiave = `${relativo}:${i + 1}`;
          if (Object.prototype.hasOwnProperty.call(ESENZIONI, chiave)) continue;
          colpevoli.push(`  ${chiave}\n      ${riga.trim()}`);
        }
      });
    }

    if (colpevoli.length > 0) {
      // ⚠ L'ERRORE PORTA CON SÉ L'EVIDENZA: file, riga e il codice colpevole.
      throw new Error(
        `${colpevoli.length} chiamata/e a una funzione ASINCRONA dell'oggetto\n`
        + `condiviso, senza await.\n\n`
        + `${colpevoli.join('\n')}\n\n`
        + `  Una funzione \`async\` chiamata senza \`await\` NON dà errore: restituisce\n`
        + `  una promessa che nessuno guarda, il codice prosegue, e il difetto si\n`
        + `  manifesta come un DATO VECCHIO — mai come un'eccezione. È così che\n`
        + `  adminAnalytics leggeva i JSONL prima che il flush li avesse scritti.\n\n`
        + `  Se la chiamata non va attesa di proposito (fire-and-forget voluto),\n`
        + `  aggiungi \`.catch(...)\` — oppure dichiarala in ESENZIONI in\n`
        + `  tests/unit/sharedAsyncCensus.test.js CON LA SUA RAGIONE.`
      );
    }
  });

  test('ogni esenzione è CONDIZIONATA a un fatto, non a una dichiarazione', () => {
    // ⚠ Un'esenzione che si limita a dire « questa va bene » marcisce in silenzio:
    // il giorno in cui la funzione del fornitore diventa asincrona, resta lì a
    // coprire un difetto vero. Qui ogni esenzione nomina il **fornitore** e la
    // **funzione**, e questo test verifica che in quel fornitore sia ancora
    // SINCRONA. Appena diventa `async`, l'esenzione decade da sé e il censimento
    // torna a chiedere l'`await`.
    const perPlugin = derivaFunzioniAsincrone(main);

    for (const [chiave, voce] of Object.entries(ESENZIONI)) {
      const [relativo, riga] = chiave.split(':');
      expect(fs.existsSync(path.join(__dirname, '..', '..', relativo))).toBe(true);
      expect(Number(riga)).toBeGreaterThan(0);
      expect(voce.ragione.trim().length).toBeGreaterThan(40);

      const asincroneDelFornitore = perPlugin.get(voce.fornitore) || new Set();
      if (asincroneDelFornitore.has(voce.funzione)) {
        throw new Error(
          `L'esenzione ${chiave} si regge sul fatto che `
          + `\`${voce.fornitore}.${voce.funzione}()\` sia SINCRONA — e non lo è più.\n`
          + `  Togli l'esenzione e aggiungi l'\`await\` alla chiamata.`
        );
      }
    }
  });

  test('la derivazione trova davvero delle funzioni async', () => {
    // La guardia della guardia, seconda parte: se l'estrazione si rompesse
    // (firma cambiata, conteggio delle graffe sbagliato), l'insieme sarebbe vuoto
    // e il censimento passerebbe senza guardare niente.
    const perPlugin = derivaFunzioniAsincrone(main);
    expect(perPlugin.size).toBeGreaterThan(2);

    // `dbApi` ne ha quattro dichiarate in SPEC §5: è il caso noto su cui ancorare
    // la verifica che l'estrazione funzioni.
    const dbApi = perPlugin.get('dbApi');
    expect(dbApi).toBeDefined();
    expect([...dbApi]).toEqual(expect.arrayContaining(['openPluginSpace', 'getNativeDriver']));
  });

  test('le funzioni SINCRONE omonime non vengono censite', () => {
    // ⚠ Il falso positivo che ha fatto riscrivere questo presidio:
    // `csrfProtection.reloadConfig()` e `rateLimiter.reloadConfig()` sono
    // `function reloadConfig()`, cioè sincrone. Derivando dai fornitori non
    // finiscono nell'insieme, e i loro chiamanti non vengono puniti.
    const perPlugin = derivaFunzioniAsincrone(main);
    expect(perPlugin.get('csrfProtection') || new Set()).not.toContain('reloadConfig');
    expect(perPlugin.get('rateLimiter') || new Set()).not.toContain('reloadConfig');
  });
});
