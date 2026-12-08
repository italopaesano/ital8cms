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
const path = require('path');
const Koa = require('koa');
const fs = require('fs');
const setJson5Key = require('../../core/setJson5Key');

const CARTELLA_PLUGIN = path.join(__dirname, '../../plugins/idleWatch');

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
async function avviaMisuratore() {
  jest.resetModules();
  const plugin = require('../../plugins/idleWatch/main.js');
  await plugin.loadPlugin({}, CARTELLA_PLUGIN);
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
    m = await avviaMisuratore();

    // Appena avviato la quiete è ~0s: con la soglia spedita (900s) si rifiuta.
    expect(m.verdetto().reason).toBe('quiet_too_short');
    expect(m.config().quietForSeconds).toBe(900);

    const configVivo = path.join(CARTELLA_PLUGIN, 'pluginConfig.json5');
    const originale = fs.readFileSync(configVivo, 'utf8');
    try {
      // Scrittura chirurgica, come la farebbe una GUI admin.
      //
      // ENTRAMBE le soglie a 0, e la ragione è il pavimento: in un processo
      // appena avviato anche `adminIdleSeconds` è ~0 (è floored a startedAt),
      // quindi azzerare solo la quiete lascia scattare `admin_active`. È il
      // comportamento voluto — dopo un riavvio del CMS non sappiamo chi stesse
      // lavorando — e questo test ci è inciampato prima di presidiarlo.
      await setJson5Key(configVivo, ['custom', 'quietForSeconds'], 0);
      await setJson5Key(configVivo, ['custom', 'adminQuietForSeconds'], 0);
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
    m = await avviaMisuratore();
    const configVivo = path.join(CARTELLA_PLUGIN, 'pluginConfig.json5');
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
