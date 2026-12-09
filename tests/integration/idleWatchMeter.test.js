// Questo file segue lo standard del progetto ital8cms
'use strict';

/**
 * Test per il MISURATORE di idleWatch — il middleware che osserva il traffico.
 *
 * PERCHÉ CONTA
 * ------------
 * Il giudizio di idleWatch è già presidiato in isolamento
 * (tests/unit/idleWatch/verdictResolver.test.js) con stati costruiti a mano. Ma
 * un giudizio corretto su una misura sbagliata dà una risposta sbagliata, e la
 * misura la fa questo middleware: è la CUCITURA fra i due, il punto dove nessun
 * test dei due pezzi separati arriva.
 *
 * COSA SI FISSA
 * -------------
 *   • che le richieste in volo si CONTINO DAVVERO mentre sono in volo — provato
 *     con una richiesta che resta aperta, perché con richieste veloci il
 *     contatore non si osserva mai diverso da zero e un misuratore rotto
 *     passerebbe inosservato;
 *   • che il `finally` liberi il registro anche quando l'handler LANCIA: una
 *     sola perdita veterebbe ogni riavvio da quel momento in poi, per sempre, e
 *     il motivo sarebbe « 1 richiesta in volo » senza alcuna richiesta;
 *   • che un bot NON muova l'orologio e un browser sì;
 *   • che `/api/*` CONTI — divergenza voluta da `analytics`, che lo esclude;
 *   • che una richiesta autenticata muova l'orologio dell'admin;
 *   • e infine la CUCITURA fra misura e giudizio: che il verdetto cambi per
 *     effetto di richieste vere, e che `reloadConfig()` lo cambi senza riavvio —
 *     il punto dove né il test del resolver puro né quello del misuratore
 *     arrivano, perché ciascuno dei due prova solo la propria metà.
 *
 * L'app Koa è costruita qui invece di avviare il CMS intero: il middleware è una
 * funzione, e montarla su un'app minima isola ciò che si sta misurando. La
 * sessione finta è iniettata da un middleware montato PRIMA di idleWatch, come
 * fa `koa-session` nei priority middlewares.
 */

const http = require('http');
const os = require('os');
const path = require('path');
const Koa = require('koa');
const fs = require('fs');

const CARTELLA_PLUGIN = path.join(__dirname, '../../plugins/idleWatch');
const CONFIG_SPEDITO = path.join(CARTELLA_PLUGIN, 'pluginConfig.default.json5');

/**
 * Le prove girano su una CARTELLA TEMPORANEA, non sul plugin installato.
 *
 * `loadPlugin` legge un solo file dalla cartella che gli si passa, quindi basta
 * una directory con un `pluginConfig.json5` dentro. La versione precedente di
 * questo file modificava invece il config VIVO con `setJson5Key` e lo
 * ripristinava in un `finally`: funzionava, ma un `Ctrl-C` o un OOM-kill nel
 * mezzo lasciava sull'installazione di chi sviluppa un plugin di sicurezza
 * PERMANENTEMENTE permissivo (`quietForSeconds: 0`), e nulla lo diceva — il
 * boot non avvisa e il verdetto risponde « via libera » sembrando corretto.
 *
 * Con la cartella temporanea il problema non si risolve: non esiste. Come
 * effetto secondario l'isolamento migliora, perché anche `projectRoot` — da cui
 * la sonda cerca `.update.lock` — cade nel temporaneo.
 */
function cartellaConSoglie(override = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idlewatch-test-'));
  const spedito = JSON.parse(JSON.stringify(
    require('../../core/loadJson5')(CONFIG_SPEDITO)
  ));
  spedito.custom = { ...spedito.custom, ...override };
  fs.writeFileSync(
    path.join(dir, 'pluginConfig.json5'),
    '// This file follows the JSON5 standard\n' + JSON.stringify(spedito, null, 2) + '\n',
    'utf8'
  );
  return dir;
}

/**
 * Asserzione che PORTA CON SÉ LE PROVE: qui si parla di richieste HTTP, quindi
 * un « false invece di true » non è usabile (CLAUDE.md → principio 2). Il
 * fallimento stampa l'intera fotografia della misura.
 */
function esigiStat(stats, atteso, contesto) {
  const sbagliate = Object.entries(atteso).filter(([k, v]) => stats[k] !== v);
  if (sbagliate.length === 0) return;
  throw new Error(
    `${contesto}\n` +
    sbagliate.map(([k, v]) => `  ${k}: atteso ${JSON.stringify(v)}, ottenuto ${JSON.stringify(stats[k])}`).join('\n') +
    `\n  fotografia completa: ${JSON.stringify(stats)}`
  );
}

/**
 * Avvia un misuratore FRESCO su un'app Koa minima e su una porta effimera.
 * Fresco: lo stato di idleWatch vive in variabili di modulo, quindi senza
 * `resetModules` i test si contaminerebbero a vicenda.
 */
async function avviaMisuratore(sogliePersonalizzate = null) {
  jest.resetModules();
  const plugin = require('../../plugins/idleWatch/main.js');
  const cartella = sogliePersonalizzate === null
    ? CARTELLA_PLUGIN
    : cartellaConSoglie(sogliePersonalizzate);
  await plugin.loadPlugin({}, cartella);
  const condiviso = plugin.getObjectToShareToOthersPlugin();

  const app = new Koa();
  app.silent = true; // gli errori attesi non devono sporcare l'output della suite

  // Sessione finta, montata PRIMA di idleWatch come koa-session.
  app.use(async (ctx, next) => {
    if (ctx.headers['x-test-login'] === '1') {
      ctx.session = { authenticated: true, user: { username: 'tester', roleIds: [1] } };
    }
    await next();
  });

  for (const mw of plugin.getMiddlewareToAdd()) app.use(mw);

  // Handler di prova: /lenta resta aperta finché non la si libera, /boom lancia.
  let liberaLenta = null;
  let lentaEntrata = null;
  const quandoLentaEntra = new Promise((resolve) => { lentaEntrata = resolve; });

  app.use(async (ctx) => {
    if (ctx.path === '/lenta') {
      await new Promise((resolve) => {
        liberaLenta = resolve;
        lentaEntrata();
      });
      ctx.body = 'finalmente';
      return;
    }
    if (ctx.path === '/boom') {
      throw new Error('errore voluto dal test');
    }
    ctx.body = 'ok';
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const porta = server.address().port;

  const richiesta = (percorso, headers = {}) => new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: porta, path: percorso, headers }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
  });

  return {
    cartella,
    middleware: plugin.getMiddlewareToAdd()[0],
    stats: condiviso.getStats,
    verdetto: condiviso.getVerdict,
    config: condiviso.getConfig,
    ricarica: condiviso.reloadConfig,
    richiesta,
    quandoLentaEntra,
    liberaLenta: () => liberaLenta && liberaLenta(),
    chiudi: () => new Promise((resolve) => server.close(resolve)),
  };
}

// ─────────────────────────────────────────────────────────────────────────────

describe('misuratore idleWatch — che cosa muove gli orologi', () => {
  let m;
  afterEach(async () => { if (m) { m.liberaLenta(); await m.chiudi(); m = null; } });

  test('all\'avvio nessun traffico è mai stato osservato, e la quiete è l\'età del processo', async () => {
    m = await avviaMisuratore();
    const s = m.stats();
    esigiStat(s, { lastTrafficAt: null, lastAdminActivityAt: null, requestsInFlight: 0 },
      'misuratore appena avviato: nessun istante osservato');
    // Non `null` e non enorme: il pavimento è startedAt.
    expect(s.idleSeconds).toBeGreaterThanOrEqual(0);
    expect(s.idleSeconds).toBeLessThan(5);
  });

  test('una richiesta da browser muove l\'orologio del traffico', async () => {
    m = await avviaMisuratore();
    expect(await m.richiesta('/pagina')).toBe(200);
    const s = m.stats();
    if (s.lastTrafficAt === null) {
      throw new Error(`una GET da browser non ha mosso l'orologio. fotografia: ${JSON.stringify(s)}`);
    }
    esigiStat(s, { idleSeconds: 0, botRequestsIgnored: 0 }, 'GET da browser: deve contare come traffico');
  });

  test('un bot NON muove l\'orologio, e viene contato come ignorato', async () => {
    m = await avviaMisuratore();
    await m.richiesta('/pagina', { 'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)' });
    const s = m.stats();
    esigiStat(s, { lastTrafficAt: null, botRequestsIgnored: 1 },
      'Googlebot con countBotsAsTraffic:false: non deve muovere l\'orologio');
  });

  test('/api/* CONTA — divergenza voluta da analytics, che lo esclude', async () => {
    m = await avviaMisuratore();
    await m.richiesta('/api/qualcosa');
    const s = m.stats();
    if (s.lastTrafficAt === null) {
      throw new Error(
        'una richiesta sotto /api/ non ha mosso l\'orologio. idleWatch deve contarla: ' +
        '« il processo sta servendo qualcuno » è vero anche se nessuna pagina è stata vista. ' +
        `fotografia: ${JSON.stringify(s)}`
      );
    }
  });

  test('una richiesta autenticata muove ANCHE l\'orologio dell\'admin', async () => {
    m = await avviaMisuratore();
    await m.richiesta('/admin/qualcosa', { 'x-test-login': '1' });
    const s = m.stats();
    if (s.lastAdminActivityAt === null) {
      throw new Error(`richiesta autenticata: l'orologio admin non si è mosso. fotografia: ${JSON.stringify(s)}`);
    }
    esigiStat(s, { adminIdleSeconds: 0 }, 'richiesta autenticata: admin appena attivo');
  });

  test('un bot AUTENTICATO conta comunque (un crawler non fa login)', async () => {
    m = await avviaMisuratore();
    await m.richiesta('/pagina', { 'user-agent': 'Googlebot/2.1', 'x-test-login': '1' });
    const s = m.stats();
    if (s.lastTrafficAt === null) {
      throw new Error(
        'richiesta autenticata con UA da bot: deve contare come traffico, altrimenti resta lo ' +
        `stato contraddittorio « autenticato ma non traffico ». fotografia: ${JSON.stringify(s)}`
      );
    }
  });
});

describe('misuratore idleWatch — le richieste in volo', () => {
  let m;
  afterEach(async () => { if (m) { m.liberaLenta(); await m.chiudi(); m = null; } });

  test('una richiesta ANCORA APERTA è contata, con il suo percorso e la sua età', async () => {
    m = await avviaMisuratore();

    const inCorso = m.richiesta('/lenta');
    await m.quandoLentaEntra; // l'handler è entrato: la richiesta è davvero in volo

    const s = m.stats();
    esigiStat(s, { requestsInFlight: 1, oldestInFlightPath: '/lenta' },
      'con una richiesta aperta il registro deve contarla e nominarla');
    expect(s.oldestInFlightSeconds).toBeGreaterThanOrEqual(0);

    m.liberaLenta();
    expect(await inCorso).toBe(200);

    esigiStat(m.stats(), { requestsInFlight: 0 }, 'chiusa la richiesta, il registro deve essere vuoto');
  });

  test('il `finally` libera il registro anche quando l\'handler LANCIA', async () => {
    m = await avviaMisuratore();
    expect(await m.richiesta('/boom')).toBe(500);

    // Una sola perdita qui veterebbe ogni riavvio da adesso in poi, per sempre,
    // e il motivo riportato sarebbe « 1 richiesta in volo » senza richieste.
    esigiStat(m.stats(), { requestsInFlight: 0, oldestInFlightPath: null },
      'handler che lancia: il registro deve essere stato liberato dal finally');
  });

  test('richieste concorrenti: il registro nomina la PIÙ VECCHIA', async () => {
    m = await avviaMisuratore();

    const lenta = m.richiesta('/lenta');
    await m.quandoLentaEntra;
    await m.richiesta('/veloce'); // entra e esce mentre la lenta è aperta

    esigiStat(m.stats(), { requestsInFlight: 1, oldestInFlightPath: '/lenta' },
      'la richiesta veloce è già uscita: in volo resta solo la lenta');

    m.liberaLenta();
    await lenta;
  });
});

describe('la cucitura fra misura e giudizio', () => {
  let m;
  afterEach(async () => { if (m) { m.liberaLenta(); await m.chiudi(); m = null; } });

  test('una richiesta aperta cambia il VERDETTO, non soltanto i numeri', async () => {
    m = await avviaMisuratore();

    const inCorso = m.richiesta('/lenta');
    await m.quandoLentaEntra;

    const v = m.verdetto();
    if (v.quiet !== false || v.reason !== 'in_flight') {
      throw new Error(
        'con una richiesta in volo il verdetto deve rifiutare per in_flight.\n' +
        `  ottenuto: quiet=${v.quiet} reason=${v.reason}\n` +
        `  evidenza: ${JSON.stringify(v.evidence)}`
      );
    }
    expect(v.evidence.oldestInFlightPath).toBe('/lenta');

    m.liberaLenta();
    await inCorso;
  });

  test('il verdetto NOMINA il veto più prioritario anche quando ne valgono più di uno', async () => {
    m = await avviaMisuratore();
    // Appena avviato: quiete insufficiente (pavimento a startedAt). Con una
    // richiesta aperta, in_flight deve avere la precedenza.
    const inCorso = m.richiesta('/lenta');
    await m.quandoLentaEntra;
    expect(m.verdetto().reason).toBe('in_flight');
    m.liberaLenta();
    await inCorso;
    expect(m.verdetto().reason).toBe('quiet_too_short');
  });

  test('reloadConfig() cambia il verdetto SENZA riavvio', async () => {
    m = await avviaMisuratore({});   // cartella temporanea, soglie spedite

    // Appena avviato la quiete è ~0s: con la soglia spedita (900s) si rifiuta.
    expect(m.verdetto().reason).toBe('quiet_too_short');
    expect(m.config().quietForSeconds).toBe(900);

    const configVivo = path.join(m.cartella, 'pluginConfig.json5');
    const originale = fs.readFileSync(configVivo, 'utf8');
    try {
      // Scrittura chirurgica, come la farebbe una GUI admin.
      //
      // ENTRAMBE le soglie a 0, e la ragione è il pavimento: in un processo
      // appena avviato anche `adminIdleSeconds` è ~0 (è floored a startedAt),
      // quindi azzerare solo la quiete lascia scattare `admin_active`. È il
      // comportamento voluto — dopo un riavvio del CMS non sappiamo chi stesse
      // lavorando — e questo test ci è inciampato prima di presidiarlo.
      const dati = require('../../core/loadJson5')(configVivo);
      dati.custom.quietForSeconds = 0;
      dati.custom.adminQuietForSeconds = 0;
      fs.writeFileSync(configVivo, JSON.stringify(dati, null, 2), 'utf8');
      const soglie = m.ricarica();
      expect(soglie.quietForSeconds).toBe(0);
      expect(soglie.adminQuietForSeconds).toBe(0);

      // Soglia 0 disattiva il veto della quiete: il verdetto deve cambiare
      // mentre il processo è lo stesso. Se non cambia, le soglie erano state
      // CATTURATE invece di essere lette alla chiamata — e reloadConfig()
      // sarebbe una bugia (la lezione di plugins/urlRedirect/main.js).
      const v = m.verdetto();
      if (v.quiet !== true) {
        throw new Error(
          'dopo reloadConfig() con quietForSeconds=0 il verdetto deve dare via libera.\n' +
          `  ottenuto: quiet=${v.quiet} reason=${v.reason}\n` +
          `  evidenza: ${JSON.stringify(v.evidence)}\n` +
          `  soglie riportate dal verdetto: ${JSON.stringify(v.thresholds)}`
        );
      }
      // E il verdetto riporta le soglie NUOVE, non quelle di partenza.
      expect(v.thresholds.quietForSeconds).toBe(0);
    } finally {
      fs.writeFileSync(configVivo, originale, 'utf8');
    }
  });

  test('un config rotto NON lascia il plugin senza politica', async () => {
    m = await avviaMisuratore({});
    const configVivo = path.join(m.cartella, 'pluginConfig.json5');
    const originale = fs.readFileSync(configVivo, 'utf8');
    try {
      fs.writeFileSync(configVivo, '// rotto\n{ "schemaVersion": 1 }\n', 'utf8');
      expect(() => m.ricarica()).toThrow(/custom/);
      // Le soglie precedenti restano in vigore: tutto-o-niente.
      expect(m.config().quietForSeconds).toBe(900);
      expect(m.verdetto().thresholds.quietForSeconds).toBe(900);
    } finally {
      fs.writeFileSync(configVivo, originale, 'utf8');
    }
  });

  test('getConfig() restituisce una COPIA: mutarla non cambia la politica', async () => {
    m = await avviaMisuratore();
    const copia = m.config();
    copia.quietForSeconds = 1;
    expect(m.verdetto().thresholds.quietForSeconds).toBe(900);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// PRESIDI DI SALVAGUARDIA — uno per ciascuna correzione della revisione.
// Ogni blocco cita il difetto che blocca, perché un presidio senza la sua
// ragione è il primo che qualcuno semplifica via.
// ─────────────────────────────────────────────────────────────────────────────

describe('salvaguardia — gli orologi si muovono anche alla FINE della richiesta', () => {
  let m;
  afterEach(async () => { if (m) { m.liberaLenta(); await m.chiudi(); m = null; } });

  test('una richiesta lunga appena conclusa NON lascia una falsa quiete', async () => {
    // IL DIFETTO CHE QUESTO BLOCCA (misurato): l'orologio era aggiornato solo
    // PRIMA di `await next()`, cioè all'inizio della richiesta. Una richiesta
    // tenuta aperta 3 secondi lasciava `idleSeconds: 3` nell'istante in cui
    // finiva — e con un download da venti minuti il verdetto avrebbe dichiarato
    // « quieto da 1200s », superato la soglia, e autorizzato un riavvio un
    // secondo dopo l'ultimo byte consegnato a un visitatore reale.
    //
    // Il veto `in_flight` copre la DURATA, non l'istante successivo: è per
    // questo che il difetto non si vedeva.
    m = await avviaMisuratore();

    const inCorso = m.richiesta('/lenta');
    await m.quandoLentaEntra;
    await new Promise((r) => setTimeout(r, 1100));  // la richiesta "dura"

    m.liberaLenta();
    expect(await inCorso).toBe(200);

    const s = m.stats();
    if (s.idleSeconds !== 0) {
      throw new Error(
        'una richiesta appena conclusa deve lasciare la quiete a ~0s, non alla propria durata.\n' +
        `  idleSeconds ottenuto: ${s.idleSeconds}\n` +
        `  fotografia: ${JSON.stringify(s)}\n` +
        '  Se è pari alla durata della richiesta, gli orologi sono tornati ad aggiornarsi\n' +
        '  solo PRIMA di await next(): vedi il finally in plugins/idleWatch/main.js.'
      );
    }
  });

  test('vale anche per l\'orologio dell\'admin', async () => {
    m = await avviaMisuratore();
    const inCorso = m.richiesta('/lenta', { 'x-test-login': '1' });
    await m.quandoLentaEntra;
    await new Promise((r) => setTimeout(r, 1100));
    m.liberaLenta();
    await inCorso;
    esigiStat(m.stats(), { adminIdleSeconds: 0 },
      'una richiesta autenticata appena conclusa deve azzerare anche l\'orologio admin');
  });
});

describe('salvaguardia — misura e giudizio usano UNA sola regola del pavimento', () => {
  let m;
  afterEach(async () => { if (m) { m.liberaLenta(); await m.chiudi(); m = null; } });

  test('getStats() e il verdetto riportano la STESSA quiete', async () => {
    // IL DIFETTO CHE QUESTO BLOCCA: la regola `max(istante, startedAt)` esisteva
    // in DUE implementazioni — `silenceStartedAt` nel resolver e un
    // `secondsSince` locale in main.js. Concordavano, e niente le teneva
    // allineate: è la forma di `isAuthenticated` (REVIEW.md → C5) e dei
    // validatori delle GUI admin. Qui si sarebbe vista come una GUI che mostra
    // un numero mentre il verdetto ragiona su un altro.
    //
    // ⚠ QUESTO CONFRONTO DA SOLO NON BASTA, e lo so per averlo mutato: in un
    // misuratore vivo `lastTrafficAt` è sempre SUCCESSIVO a `startedAt`, quindi
    // le due formule non possono divergere in questo scenario. Rimesso un
    // secondo pavimento diverso in main.js, questo test restava VERDE.
    // La protezione reale è quella strutturale qui sotto; questo resta come
    // guardia contro divergenze di altra natura (orologi diversi, unità diverse).
    m = await avviaMisuratore();
    await m.richiesta('/pagina');

    const s = m.stats();
    const v = m.verdetto();
    if (s.idleSeconds !== v.evidence.idleSeconds || s.adminIdleSeconds !== v.evidence.adminIdleSeconds) {
      throw new Error(
        'misura e giudizio riportano quiete diverse.\n' +
        `  getStats():  idle=${s.idleSeconds} admin=${s.adminIdleSeconds}\n` +
        `  verdetto:    idle=${v.evidence.idleSeconds} admin=${v.evidence.adminIdleSeconds}`
      );
    }
  });

  test('main.js non ri-implementa il pavimento: lo prende dal resolver', () => {
    // PRESIDIO STRUTTURALE, ancorato alla FORMA DEL DIFETTO e non al nome di una
    // funzione — un presidio inchiodato a un nome cade su una correzione
    // corretta, ed è già successo in questo progetto.
    //
    // La forma del difetto è aritmetica del pavimento scritta dentro main.js:
    // un `Math.max(...)` che coinvolge `startedAt`. Finché il calcolo vive solo
    // in lib/verdictResolver.js, la regola esiste una volta sola.
    const sorgente = fs.readFileSync(path.join(CARTELLA_PLUGIN, 'main.js'), 'utf8');
    const senzaCommenti = sorgente
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');

    // La discriminante è il PRIMO argomento. `Math.max(0, ...)` è un clamp a
    // zero e compare legittimamente più volte qui (uptime, età della richiesta
    // più vecchia); il pavimento è invece un `max` fra DUE ISTANTI, cioè un
    // `Math.max(` il cui primo argomento non è `0`.
    //
    // Misurato: la prima versione di questo filtro guardava solo « contiene
    // Math.max e startedAt » ed era ROSSA sul codice sano, segnalando i due
    // clamp. Un presidio con un falso positivo è quello che si finisce per
    // disattivare, quindi la precisione qui non è pedanteria.
    const doppioni = senzaCommenti
      .split('\n')
      .filter((riga) => /Math\.max\s*\(\s*(?!0\s*[,)])/.test(riga) && /startedAt/.test(riga));

    if (doppioni.length > 0) {
      throw new Error(
        'main.js contiene aritmetica del pavimento propria, invece di usare quella del resolver:\n' +
        doppioni.map((r) => `    ${r.trim()}`).join('\n') + '\n' +
        '\n  La regola `max(istante, startedAt)` deve esistere in UN solo posto\n' +
        '  (silenceStartedAt in plugins/idleWatch/lib/verdictResolver.js). Due\n' +
        '  implementazioni concordano finché nessuno ne tocca una: è la forma di\n' +
        '  isAuthenticated (REVIEW.md → C5) e dei validatori delle GUI admin.'
      );
    }
    // E la funzione condivisa deve essere effettivamente importata.
    expect(senzaCommenti).toMatch(/silenceStartedAt/);
  });
});

describe('salvaguardia — il config viene VALIDATO al boot, non interpretato dai veti', () => {
  test('loadPlugin RIFIUTA un blocco custom vuoto, e nomina le chiavi mancanti', async () => {
    // IL DIFETTO CHE QUESTO BLOCCA (misurato): `custom: {}` passava il controllo
    // — che verificava solo `typeof === 'object'` — e ogni veto si spegneva da
    // sé leggendo un valore assente. Il plugin si avviava dichiarando
    // « via libera » con tre richieste in volo e traffico nello stesso secondo.
    jest.resetModules();
    const plugin = require('../../plugins/idleWatch/main.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idlewatch-vuoto-'));
    fs.writeFileSync(path.join(dir, 'pluginConfig.json5'),
      '{ "schemaVersion": 1, "active": 1, "weight": -9, "custom": {} }', 'utf8');

    await expect(plugin.loadPlugin({}, dir)).rejects.toThrow(/quietForSeconds/);
    await expect(plugin.loadPlugin({}, dir)).rejects.toThrow(/vetoOnRequestsInFlight/);
  });

  test('loadPlugin RIFIUTA una soglia malformata invece di spegnere il veto', async () => {
    jest.resetModules();
    const plugin = require('../../plugins/idleWatch/main.js');
    const dir = cartellaConSoglie({ quietForSeconds: 'quindici minuti' });
    await expect(plugin.loadPlugin({}, dir)).rejects.toThrow(/quietForSeconds/);
  });

  test('l\'idioma 1/0 del progetto è ACCETTATO (active:1, isInstalled:1, …)', async () => {
    // Prima `vetoOnRequestsInFlight: 1` spegneva il veto: chi seguiva la
    // convenzione booleana del progetto otteneva il contrario di ciò che leggeva.
    const m = await avviaMisuratore({ vetoOnRequestsInFlight: 1, vetoOnInternalJobs: 0 });
    try {
      expect(m.config().vetoOnRequestsInFlight).toBe(true);
      expect(m.config().vetoOnInternalJobs).toBe(false);
      const inCorso = m.richiesta('/lenta');
      await m.quandoLentaEntra;
      const v = m.verdetto();
      if (v.reason !== 'in_flight') {
        throw new Error(
          'con `vetoOnRequestsInFlight: 1` e una richiesta in volo il veto deve scattare.\n' +
          `  ottenuto: quiet=${v.quiet} reason=${v.reason}\n  evidenza: ${JSON.stringify(v.evidence)}`
        );
      }
      m.liberaLenta();
      await inCorso;
    } finally { m.liberaLenta(); await m.chiudi(); }
  });
});

describe('salvaguardia — il percorso riportato non porta caratteri di controllo', () => {
  test('un path con byte di controllo arriva sanificato nell\'evidenza', async () => {
    // Il percorso finisce nell'evidenza, che un'unità systemd stampa da ROOT nel
    // journal. `ctx.path` di Koa resta percent-encoded, quindi oggi una sequenza
    // ANSI non può arrivare grezza — ma è un valore modellato da chi invia la
    // richiesta e attraversa un confine di privilegio, e non fidarsene costa una
    // regex. Il middleware si invoca qui direttamente, perché un client HTTP
    // vero non lascerebbe passare quei byte.
    const m = await avviaMisuratore();
    try {
      let sbloccaNext;
      const ctxFinto = { headers: {}, path: '/report\u001b[31m\u0000.pdf' };
      const inVolo = m.middleware(ctxFinto, () => new Promise((r) => { sbloccaNext = r; }));

      await new Promise((r) => setImmediate(r));
      const riportato = m.stats().oldestInFlightPath;
      if (/[\u0000-\u001f\u007f]/.test(riportato)) {
        throw new Error(
          `il percorso riportato contiene caratteri di controllo: ${JSON.stringify(riportato)}`
        );
      }
      expect(riportato).toBe('/report[31m.pdf');

      sbloccaNext();
      await inVolo;
    } finally { await m.chiudi(); }
  });
});
