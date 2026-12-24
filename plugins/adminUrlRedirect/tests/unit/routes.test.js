/**
 * Unit test delle route di adminUrlRedirect.
 *
 * ─── PERCHE IL SERVIZIO QUI NON È MOCKATO ────────────────────────────────────
 * Le route vengono esercitate contro il **vero** `plugins/urlRedirect/main.js`,
 * caricato su una cartella temporanea. Un mock dell'oggetto condiviso
 * ricreerebbe esattamente il difetto che `guiConfigRoundTrip` esiste per
 * impedire: un validatore finto accetta la forma che il test gli porge, e la
 * divergenza fra ciò che la GUI salva e ciò che il servizio pretende resta
 * invisibile. Con il servizio vero, salvare e ricaricare sono lo stesso giro
 * che fa l'installazione.
 *
 * Costo accettato: il test scrive su disco (in /tmp) e carica due moduli veri.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPluginSysMock, createCtxMock, runRoute, validateRoute } =
  require('../../../../core/testHelpers');
const loadJson5 = require('../../../../core/loadJson5');

/**
 * I due moduli si ri-richiedono a ogni test (vedi beforeEach).
 *
 * ─── PERCHE NON BASTA require() IN CIMA ──────────────────────────────────────
 * `urlRedirect/main.js` tiene stato a livello di MODULO: `cachedRules`,
 * `pluginConfig`, `pluginFolder`, `hitCounter`. Con un require unico il modulo
 * è un singleton condiviso da tutti i test, e due conseguenze si sono
 * presentate davvero, misurate:
 *
 *   • la cache delle regole sopravvive al cambio di cartella temporanea, quindi
 *     `loadPlugin()` sulla cartella nuova restituiva le regole della vecchia —
 *     perché `loadRules()` non rilegge quando `debugMode` è 0, che è il
 *     default spedito. È lo stesso comportamento che rende `reloadRules()`
 *     necessario in produzione: qui si manifesta come test che sporcano i
 *     successivi;
 *   • ogni `loadPlugin()` istanzia un HitCounter nuovo che registra i propri
 *     handler SIGTERM/SIGINT, e gli handler delle istanze precedenti restano
 *     appesi al processo.
 *
 * `jest.resetModules()` chiude entrambe: ogni test parte da un modulo pulito.
 */
let servizio;
let adminPlugin;

const CUSTOM_BASE = {
  enableHitCounter: true,
  hitCounterFlushInterval: 30,
  preserveQueryString: true,
  normalizeTrailingSlash: true,
  caseSensitive: true,
  enablePatternMatching: true,
  enableRegex: true,
  allowExternalRedirects: false,
  enableLogging: false,
  strictValidation: false,
};

let cartellaServizio;
let cartellaAdmin;
let routes;

const rotta = (metodo, percorso) =>
  routes.find((r) => r.method === metodo && r.path === percorso);

/** Scrive il pluginConfig.json5 del servizio finto. */
function scriviConfig(extra) {
  fs.writeFileSync(
    path.join(cartellaServizio, 'pluginConfig.json5'),
    JSON.stringify(
      { schemaVersion: 1, active: 1, weight: 1, custom: { ...CUSTOM_BASE, ...(extra || {}) } },
      null, 2
    ),
    'utf8'
  );
}

/** Scrive il redirectMap.json5 del servizio finto, con intestazione commentata. */
function scriviMappa(redirects, intestazione) {
  const testa = intestazione === undefined
    ? '// This file follows the JSON5 standard\n// Intestazione che DEVE sopravvivere ai salvataggi dal form.\n'
    : intestazione;
  fs.writeFileSync(
    path.join(cartellaServizio, 'redirectMap.json5'),
    testa + JSON.stringify({ schemaVersion: 1, redirects }, null, 2),
    'utf8'
  );
}

beforeEach(async () => {
  cartellaServizio = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8-ur-svc-'));
  cartellaAdmin = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8-ur-adm-'));

  scriviConfig();
  scriviMappa([{ from: '/vecchia', to: '/nuova', type: 301 }]);

  jest.resetModules();
  servizio = require('../../../urlRedirect/main.js');
  adminPlugin = require('../../main.js');

  await servizio.loadPlugin(null, cartellaServizio);
  const condiviso = servizio.getObjectToShareToOthersPlugin('adminUrlRedirect');

  const pluginSys = createPluginSysMock({
    sharedObjects: { urlRedirect: condiviso },
    plugins: { urlRedirect: { pathPluginFolder: cartellaServizio } },
  });

  await adminPlugin.loadPlugin(pluginSys, cartellaAdmin);
  routes = adminPlugin.getRouteArray();
});

afterEach(() => {
  // Spegne il contatore creato da loadPlugin().
  //
  // HitCounter registra due handler di processo (SIGTERM/SIGINT) per ISTANZA, e
  // li rimuove soltanto in shutdown(). Senza questa riga ogni test ne lasciava
  // una coppia appesa e la suite stampava
  // « MaxListenersExceededWarning: 11 SIGTERM listeners » — misurato: 2 warning
  // con questo file, 0 senza. Si passa dall'API vera del servizio
  // (reloadConfig legge il file e, trovando il contatore spento, chiama
  // shutdown()) invece di toccare gli interni della classe.
  try {
    scriviConfig({ enableHitCounter: false });
    servizio.getObjectToShareToOthersPlugin('cleanup').reloadConfig();
  } catch (e) {
    // La cartella può essere già stata rimossa da un test che l'ha sostituita:
    // la pulizia non deve far fallire nulla.
  }

  for (const d of [cartellaServizio, cartellaAdmin]) {
    if (d && fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true });
  }
});

// ──────────────────────────────────────────────────────────────────────────────

describe('adminUrlRedirect — contratto delle route', () => {
  test('ogni route è strutturalmente valida e riservata a root/admin', () => {
    expect(routes.length).toBeGreaterThan(0);
    for (const r of routes) {
      expect(validateRoute(r)).toEqual([]);
      expect(r.access.requiresAuth).toBe(true);
      expect(r.access.allowedRoles).toEqual([0, 1]);
    }
  });
});

describe('adminUrlRedirect — Vista Dati (/status)', () => {
  test('riporta conteggi per tipo di pattern e hit totali', async () => {
    scriviMappa([
      { from: '/a', to: '/b', type: 301 },
      { from: '/blog/*', to: '/articoli/*', type: 301 },
      { from: 'regex:^/p/(\\d+)$', to: '/prodotti/$1', type: 302 },
    ]);
    servizio.getObjectToShareToOthersPlugin('x').reloadRules();

    const ctx = createCtxMock({ method: 'GET', path: '/status' });
    await runRoute(rotta('GET', '/status'), ctx);

    expect(ctx.body.enabled).toBe(true);
    expect(ctx.body.counts).toMatchObject({ exact: 1, wildcard: 1, regex: 1 });
    expect(ctx.body.rules).toHaveLength(3);
  });

  test('marca come INERTE una regola regex quando enableRegex è spento', async () => {
    scriviMappa([{ from: 'regex:^/p/(\\d+)$', to: '/prodotti/$1', type: 301 }]);
    scriviConfig({ enableRegex: false });
    servizio.getObjectToShareToOthersPlugin('x').reloadConfig();

    const ctx = createCtxMock({ method: 'GET', path: '/status' });
    await runRoute(rotta('GET', '/status'), ctx);

    // È il difetto di percezione che la Vista Dati deve impedire: la regola è
    // caricata, sembra attiva, e non scatterà mai.
    expect(ctx.body.counts.inert).toBe(1);
    expect(ctx.body.rules[0].inert).toEqual({
      reason: 'regexDisabled',
      setting: 'enableRegex',
    });
  });

  test('marca come INERTE la regola oscurata da un "from" duplicato precedente', async () => {
    // validate() accetta entrambe (solo un warning), e findMatch() si ferma
    // sempre alla prima: la seconda è morta per costruzione, non per un
    // flag di config — ed è lo stesso difetto di percezione, non ancora
    // coperto da un flag esistente.
    scriviMappa([
      { from: '/old', to: '/new1', type: 301 },
      { from: '/old', to: '/new2', type: 301 },
    ]);
    servizio.getObjectToShareToOthersPlugin('x').reloadRules();

    const ctx = createCtxMock({ method: 'GET', path: '/status' });
    await runRoute(rotta('GET', '/status'), ctx);

    expect(ctx.body.counts.inert).toBe(1);
    expect(ctx.body.rules[0].inert).toBeNull();
    expect(ctx.body.rules[1].inert).toEqual({
      reason: 'shadowedDuplicate',
      setting: null,
    });
  });

  test('elenca i contatori ORFANI separatamente dalle regole', async () => {
    const condiviso = servizio.getObjectToShareToOthersPlugin('x');

    // Un hit sulla regola, poi la regola viene rinominata: il contatore resta
    // indietro sotto la vecchia chiave.
    const mw = servizio.getMiddlewareToAdd()[0];
    await mw(createCtxMock({ method: 'GET', path: '/vecchia' }), async () => {});

    scriviMappa([{ from: '/rinominata', to: '/nuova', type: 301 }]);
    condiviso.reloadRules();

    const ctx = createCtxMock({ method: 'GET', path: '/status' });
    await runRoute(rotta('GET', '/status'), ctx);

    expect(ctx.body.orphanCounters).toHaveLength(1);
    expect(ctx.body.orphanCounters[0].from).toBe('/vecchia');
    expect(ctx.body.orphanCounters[0].hitCount).toBe(1);
    // E la regola nuova non deve ereditare quei numeri
    expect(ctx.body.rules[0].hitCount).toBe(0);
  });
});

describe('adminUrlRedirect — Vista B: editor JSON5', () => {
  test('GET /rules restituisce il testo del file, commenti compresi', async () => {
    const ctx = createCtxMock({ method: 'GET', path: '/rules' });
    await runRoute(rotta('GET', '/rules'), ctx);

    expect(ctx.body.enabled).toBe(true);
    expect(ctx.body.content).toContain('Intestazione che DEVE sopravvivere');
  });

  test('POST /validate-rules rifiuta JSON5 malformato senza scrivere', async () => {
    const ctx = createCtxMock({ method: 'POST', path: '/validate-rules', body: { content: '{ broken' } });
    await runRoute(rotta('POST', '/validate-rules'), ctx);

    expect(ctx.body.valid).toBe(false);
    expect(ctx.body.errors[0]).toMatch(/JSON5 non valido/);
  });

  test('POST /rules salva e RICARICA: il sito serve subito le regole nuove', async () => {
    const contenuto = JSON.stringify({
      schemaVersion: 1,
      redirects: [{ from: '/x', to: '/y', type: 302 }],
    }, null, 2);

    const ctx = createCtxMock({ method: 'POST', path: '/rules', body: { content: contenuto } });
    await runRoute(rotta('POST', '/rules'), ctx);

    expect(ctx.body.success).toBe(true);
    expect(ctx.body.ruleCount).toBe(1);

    // La prova che il reload è avvenuto: il MIDDLEWARE vede la regola nuova.
    // Senza reloadRules() il file sarebbe aggiornato e il middleware servirebbe
    // ancora /vecchia, perché loadRules() mette in cache quando debugMode è 0.
    const mw = servizio.getMiddlewareToAdd()[0];
    const req = createCtxMock({ method: 'GET', path: '/x' });
    await mw(req, async () => {});
    expect(req.status).toBe(302);
  });

  test('la copia di sicurezza sta nella cartella del PROPRIETARIO, non in quella della GUI', async () => {
    await runRoute(rotta('POST', '/rules'), createCtxMock({
      body: { content: '{ "schemaVersion": 1, "redirects": [] }' },
    }));
    const copie = fs.readdirSync(path.join(cartellaServizio, 'backups'));
    expect(copie).toEqual([expect.stringMatching(/^redirectMap\.json5\..*\.bak$/)]);
    expect(fs.readFileSync(path.join(cartellaServizio, 'backups', copie[0]), 'utf8')).toContain('/vecchia');
    expect(fs.readdirSync(cartellaAdmin)).toEqual([]);
  });

  test('POST /rules rifiuta un file senza array redirects e NON lo scrive', async () => {
    const prima = fs.readFileSync(path.join(cartellaServizio, 'redirectMap.json5'), 'utf8');

    const ctx = createCtxMock({ method: 'POST', path: '/rules', body: { content: '{ "schemaVersion": 1 }' } });
    await runRoute(rotta('POST', '/rules'), ctx);

    expect(ctx.status).toBe(400);
    expect(ctx.body.success).toBe(false);
    expect(fs.readFileSync(path.join(cartellaServizio, 'redirectMap.json5'), 'utf8')).toBe(prima);
  });
});

describe('adminUrlRedirect — Vista C: form con riordino', () => {
  test('salva le regole nell\'ORDINE ricevuto, perché first-match-wins', async () => {
    // Due regole che matchano lo stesso percorso: vince quella in cima. È
    // l'invariante che rende il riordino una funzione e non un vezzo.
    const ctx = createCtxMock({
      method: 'POST',
      path: '/rules-form',
      body: {
        rules: [
          { from: '/blog/**', to: '/archivio', type: '301' },
          { from: '/blog/speciale', to: '/speciale', type: '301' },
        ],
      },
    });
    await runRoute(rotta('POST', '/rules-form'), ctx);
    expect(ctx.body.success).toBe(true);

    const salvate = loadJson5(path.join(cartellaServizio, 'redirectMap.json5')).redirects;
    expect(salvate.map((r) => r.from)).toEqual(['/blog/**', '/blog/speciale']);

    // E il comportamento segue l'ordine: la generica copre la specifica.
    const esito = servizio
      .getObjectToShareToOthersPlugin('x')
      .testPath('/blog/speciale');
    expect(esito.ruleIndex).toBe(0);
    expect(esito.destination).toBe('/archivio');
  });

  test('converte `type` da stringa a NUMERO: un 302 scelto a mano resta 302', async () => {
    // Il form manda stringhe perché è HTML. Senza la conversione il validatore
    // emette un warning e normalizza a 301 — trasformando in silenzio un
    // redirect temporaneo in uno permanente, che i browser mettono in cache.
    const ctx = createCtxMock({
      method: 'POST',
      path: '/rules-form',
      body: { rules: [{ from: '/promo', to: '/offerte', type: '302' }] },
    });
    await runRoute(rotta('POST', '/rules-form'), ctx);

    const salvate = loadJson5(path.join(cartellaServizio, 'redirectMap.json5')).redirects;
    expect(salvate[0].type).toBe(302);
    expect(typeof salvate[0].type).toBe('number');
  });

  test('preserva l\'intestazione del file e schemaVersion', async () => {
    const ctx = createCtxMock({
      method: 'POST',
      path: '/rules-form',
      body: { rules: [{ from: '/a', to: '/b', type: '301' }] },
    });
    await runRoute(rotta('POST', '/rules-form'), ctx);

    const testo = fs.readFileSync(path.join(cartellaServizio, 'redirectMap.json5'), 'utf8');
    // editJson5 tocca solo la chiave `redirects`: il resto del file sopravvive.
    expect(testo).toContain('Intestazione che DEVE sopravvivere');
    expect(loadJson5(path.join(cartellaServizio, 'redirectMap.json5')).schemaVersion).toBe(1);
  });

  test('rifiuta un elemento null in `rules` con 400, non un 500 non gestito', async () => {
    // normalizeFormRule legge raw.from/raw.to: un elemento null (payload
    // malformato — non qualcosa che QUESTO form può produrre da solo, ma la
    // rotta non deve fidarsi di chi altro potrebbe chiamarla) lanciava un
    // TypeError non gestito prima di arrivare alla validazione vera.
    const prima = fs.readFileSync(path.join(cartellaServizio, 'redirectMap.json5'), 'utf8');

    const ctx = createCtxMock({
      method: 'POST',
      path: '/rules-form',
      body: { rules: [null] },
    });
    await runRoute(rotta('POST', '/rules-form'), ctx);

    expect(ctx.status).toBe(400);
    expect(ctx.body.success).toBe(false);
    expect(fs.readFileSync(path.join(cartellaServizio, 'redirectMap.json5'), 'utf8')).toBe(prima);
  });

  test('rifiuta una regola senza `to` e non scrive nulla', async () => {
    const prima = fs.readFileSync(path.join(cartellaServizio, 'redirectMap.json5'), 'utf8');

    const ctx = createCtxMock({
      method: 'POST',
      path: '/rules-form',
      body: { rules: [{ from: '/a', to: '', type: '301' }] },
    });
    await runRoute(rotta('POST', '/rules-form'), ctx);

    expect(ctx.status).toBe(400);
    expect(fs.readFileSync(path.join(cartellaServizio, 'redirectMap.json5'), 'utf8')).toBe(prima);
  });
});

describe('adminUrlRedirect — impostazioni', () => {
  test('POST /config salva solo il blocco custom e applica subito', async () => {
    const ctx = createCtxMock({
      method: 'POST',
      path: '/config',
      body: { content: JSON.stringify({ ...CUSTOM_BASE, enableRegex: false }) },
    });
    await runRoute(rotta('POST', '/config'), ctx);

    expect(ctx.body.success).toBe(true);

    const file = loadJson5(path.join(cartellaServizio, 'pluginConfig.json5'));
    expect(file.custom.enableRegex).toBe(false);
    // Le chiavi fuori da `custom` non sono state toccate
    expect(file.active).toBe(1);
    expect(file.weight).toBe(1);
    // E il servizio ha già la config nuova, senza riavvio
    expect(servizio.getObjectToShareToOthersPlugin('x').getConfig().enableRegex).toBe(false);
  });

  test('cambiare SOLO hitCounterFlushInterval, con enableHitCounter invariato, si applica SUBITO', async () => {
    // Il difetto: reloadConfig() ricreava il HitCounter solo quando
    // enableHitCounter CAMBIAVA stato. Se resta true e cambia solo
    // l'intervallo di flush, l'istanza viva restava sul vecchio valore (qui
    // 30s) finché non si riavviava il processo — un «si applica subito,
    // senza riavvio» che per questo campo era falso.
    const mw = servizio.getMiddlewareToAdd()[0];
    await mw(createCtxMock({ method: 'GET', path: '/vecchia' }), async () => {});

    const hitFile = path.join(cartellaServizio, 'redirectHitCount.json5');
    expect(loadJson5(hitFile)['/vecchia']).toBeUndefined(); // flush ogni 30s: non ancora su disco

    const ctx = createCtxMock({
      method: 'POST',
      path: '/config',
      body: { content: JSON.stringify({ ...CUSTOM_BASE, hitCounterFlushInterval: 0 }) },
    });
    await runRoute(rotta('POST', '/config'), ctx);
    expect(ctx.body.success).toBe(true);

    await mw(createCtxMock({ method: 'GET', path: '/vecchia' }), async () => {});

    // ⚠ Dalla FASE 2 (v3.71.0) il flush è ASINCRONO: con
    // `hitCounterFlushInterval: 0` il dato arriva su disco, ma un tick dopo, non
    // nello stesso giro di event loop. `recordHit` è chiamata dal middleware su
    // ogni richiesta e NON deve attendere il disco — era il motivo della
    // conversione, perché prima `writeFileSync` bloccava l'intero processo a ogni
    // redirect. Chi deve rileggere il file subito dopo passa da `flushNow()`,
    // come fa la GUI admin (stesso nome e ruolo di `analytics.flushNow()`).
    await servizio.getObjectToShareToOthersPlugin('test', null, cartellaServizio).flushNow();

    // Scritto SUBITO (flush immediato), non al prossimo tick da 30s: l'hit
    // precedente (non ancora flushato) e questo fanno 2.
    expect(loadJson5(hitFile)['/vecchia'].hitCount).toBe(2);
  });

  test('rifiuta un tipo sbagliato e non scrive', async () => {
    const ctx = createCtxMock({
      method: 'POST',
      path: '/config',
      body: { content: JSON.stringify({ ...CUSTOM_BASE, hitCounterFlushInterval: 'molto' }) },
    });
    await runRoute(rotta('POST', '/config'), ctx);

    expect(ctx.status).toBe(400);
    expect(ctx.body.errors.join(' ')).toMatch(/hitCounterFlushInterval/);
    expect(loadJson5(path.join(cartellaServizio, 'pluginConfig.json5')).custom.hitCounterFlushInterval).toBe(30);
  });
});

describe('adminUrlRedirect — tester', () => {
  test('spiega la regola vincente, la posizione e l\'URL finale con la query', async () => {
    const ctx = createCtxMock({
      method: 'POST',
      path: '/test',
      body: { urlPath: '/vecchia', queryString: 'page=2' },
    });
    await runRoute(rotta('POST', '/test'), ctx);

    expect(ctx.body).toMatchObject({
      matched: true,
      ruleIndex: 0,
      matchType: 'exact',
      destination: '/nuova',
      finalUrl: '/nuova?page=2',
      status: 301,
      blocked: false,
    });
  });

  test('ricostruisce una CATENA multi-hop, che detectLoops non vede', async () => {
    scriviMappa([
      { from: '/a', to: '/b', type: 301 },
      { from: '/b', to: '/c', type: 301 },
      { from: '/c', to: '/d', type: 301 },
    ]);
    servizio.getObjectToShareToOthersPlugin('x').reloadRules();

    const ctx = createCtxMock({ method: 'POST', path: '/test', body: { urlPath: '/a' } });
    await runRoute(rotta('POST', '/test'), ctx);

    expect(ctx.body.chain.hops).toHaveLength(3);
    expect(ctx.body.chain.endedBecause).toBe('settled');
    expect(ctx.body.chain.finalPath).toBe('/d');
  });

  test('riconosce un ciclo INDIRETTO A→B→C→A', async () => {
    scriviMappa([
      { from: '/a', to: '/b', type: 301 },
      { from: '/b', to: '/c', type: 301 },
      { from: '/c', to: '/a', type: 301 },
    ]);
    servizio.getObjectToShareToOthersPlugin('x').reloadRules();

    const ctx = createCtxMock({ method: 'POST', path: '/test', body: { urlPath: '/a' } });
    await runRoute(rotta('POST', '/test'), ctx);

    // detectLoops() in configValidator vede solo A→B, B→A fra regole esatte:
    // questo ciclo a tre non genera alcun warning nel file, ed è la ragione
    // per cui il tester cammina la catena invece di fidarsi della validazione.
    expect(ctx.body.chain.endedBecause).toBe('loop');
  });

  test('dichiara `blocked` quando la destinazione esterna non è permessa', async () => {
    scriviMappa([{ from: '/shop', to: 'https://shop.example.com', type: 301 }]);
    servizio.getObjectToShareToOthersPlugin('x').reloadRules();

    const ctx = createCtxMock({ method: 'POST', path: '/test', body: { urlPath: '/shop' } });
    await runRoute(rotta('POST', '/test'), ctx);

    // Una regola che matcha e poi viene bloccata NON è un redirect: dire solo
    // « trovata » farebbe credere a un 301 che non avverrà.
    expect(ctx.body.matched).toBe(true);
    expect(ctx.body.blocked).toBe(true);
    expect(ctx.body.blockedBy).toBe('allowExternalRedirects');
  });

  test('testPath() del SERVIZIO rispetta un maxHops esplicito (lo passa ad adminUrlRedirect)', async () => {
    // adminUrlRedirect/main.js legge il PROPRIO custom.maxChainHops e lo passa
    // come terzo argomento a testPath(). Qui si verifica che il servizio lo
    // onori davvero: prima mancava del tutto il passaggio a followRedirects(),
    // quindi il tester camminava sempre col default della libreria (10),
    // ignorando in silenzio l'impostazione documentata in README.it.md.
    scriviMappa([1, 2, 3, 4, 5].map((i) => ({ from: `/a${i}`, to: `/a${i + 1}`, type: 301 })));
    const condiviso = servizio.getObjectToShareToOthersPlugin('x');
    condiviso.reloadRules();

    const corto = condiviso.testPath('/a1', undefined, 2);
    expect(corto.chain.endedBecause).toBe('truncated');
    expect(corto.chain.hops).toHaveLength(2);

    const default10 = condiviso.testPath('/a1');
    expect(default10.chain.endedBecause).toBe('settled'); // la catena ha 5 salti, sotto il default di 10
  });

  test('NON incrementa i contatori: provare non inquina le statistiche', async () => {
    const condiviso = servizio.getObjectToShareToOthersPlugin('x');

    for (let i = 0; i < 5; i++) {
      const ctx = createCtxMock({ method: 'POST', path: '/test', body: { urlPath: '/vecchia' } });
      await runRoute(rotta('POST', '/test'), ctx);
    }

    expect(condiviso.getHitCounts()['/vecchia']).toBeUndefined();
  });
});

describe('adminUrlRedirect — contatori', () => {
  test('azzera tutti i contatori passando dal servizio', async () => {
    const mw = servizio.getMiddlewareToAdd()[0];
    await mw(createCtxMock({ method: 'GET', path: '/vecchia' }), async () => {});

    const ctx = createCtxMock({ method: 'POST', path: '/reset-counters', body: {} });
    await runRoute(rotta('POST', '/reset-counters'), ctx);

    expect(ctx.body.success).toBe(true);
    expect(ctx.body.dropped).toBe(1);
    expect(servizio.getObjectToShareToOthersPlugin('x').getHitCounts()).toEqual({});
  });

  test('dimentica un singolo contatore orfano', async () => {
    const mw = servizio.getMiddlewareToAdd()[0];
    await mw(createCtxMock({ method: 'GET', path: '/vecchia' }), async () => {});

    const ctx = createCtxMock({ method: 'POST', path: '/forget-counter', body: { from: '/vecchia' } });
    await runRoute(rotta('POST', '/forget-counter'), ctx);

    expect(ctx.body.forgotten).toBe(true);
    expect(servizio.getObjectToShareToOthersPlugin('x').getHitCounts()['/vecchia']).toBeUndefined();
  });

  test('con enableHitCounter:false, le azioni dicono PERCHÉ sono no-op, non solo che "nulla è stato tolto"', async () => {
    // Prima: `dropped:0` e `forgotten:false` erano indistinguibili dal caso
    // "non c'era comunque nulla da togliere". hitCounterEnabled scioglie
    // l'ambiguità, così la GUI può dire "il contatore è spento" invece di un
    // silenzioso "fatto" che non ha fatto nulla.
    scriviConfig({ enableHitCounter: false });
    servizio.getObjectToShareToOthersPlugin('x').reloadConfig();

    const ctxReset = createCtxMock({ method: 'POST', path: '/reset-counters', body: {} });
    await runRoute(rotta('POST', '/reset-counters'), ctxReset);
    expect(ctxReset.body).toEqual({ success: true, dropped: 0, hitCounterEnabled: false });

    const ctxForget = createCtxMock({ method: 'POST', path: '/forget-counter', body: { from: '/vecchia' } });
    await runRoute(rotta('POST', '/forget-counter'), ctxForget);
    expect(ctxForget.body).toEqual({ success: true, forgotten: false, hitCounterEnabled: false });
  });

  test('con enableHitCounter:true, le azioni dichiarano il contatore ATTIVO', async () => {
    const mw = servizio.getMiddlewareToAdd()[0];
    await mw(createCtxMock({ method: 'GET', path: '/vecchia' }), async () => {});

    const ctx = createCtxMock({ method: 'POST', path: '/reset-counters', body: {} });
    await runRoute(rotta('POST', '/reset-counters'), ctx);
    expect(ctx.body).toEqual({ success: true, dropped: 1, hitCounterEnabled: true });
  });
});

describe('adminUrlRedirect — servizio assente', () => {
  test('ogni route che scrive rifiuta con 409 invece di esplodere', async () => {
    // Niente oggetto condiviso: è lo stato di un\'installazione con urlRedirect
    // disattivato, e la GUI deve dirlo invece di dare una pagina rotta.
    await adminPlugin.loadPlugin(createPluginSysMock({ sharedObjects: {}, plugins: {} }), cartellaAdmin);
    const spente = adminPlugin.getRouteArray();

    for (const percorso of ['/rules', '/rules-form', '/config', '/test', '/reset-counters']) {
      const r = spente.find((x) => x.method === 'POST' && x.path === percorso);
      const ctx = createCtxMock({ method: 'POST', path: percorso, body: {} });
      await runRoute(r, ctx);
      expect(ctx.status).toBe(409);
    }
  });

  test('/status risponde enabled:false senza lanciare', async () => {
    await adminPlugin.loadPlugin(createPluginSysMock({ sharedObjects: {}, plugins: {} }), cartellaAdmin);
    const spente = adminPlugin.getRouteArray();

    const ctx = createCtxMock({ method: 'GET', path: '/status' });
    await runRoute(spente.find((x) => x.method === 'GET' && x.path === '/status'), ctx);
    expect(ctx.body).toEqual({ enabled: false });
  });
});
