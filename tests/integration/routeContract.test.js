// Questo file segue lo standard del progetto ital8cms
'use strict';

/**
 * Sweep del CONTRATTO DEI PLUGIN (rotte, hook, middleware) su TUTTI i plugin
 * presenti, attivi e disattivi.
 *
 * PERCHÉ ESISTE
 * -------------
 * CLAUDE.md descrive tre modi di sbagliare una rotta:
 *
 *   • `method` minuscolo ('get')      → pluginSys.loadRoutes() non la registra
 *   • `func` invece di `handler`      → idem
 *   • `access` mancante               → idem
 *
 * Oggi il boot stampa un warning, ma la rotta comunque non esiste: un difetto che
 * si nota solo leggendo il log o dal browser.
 *
 * `validateRoute()` (core/testHelpers/routeRunner.js) sa già riconoscere queste
 * forme, ma nessun test lo applicava a TUTTI i plugin: veniva usato solo dentro
 * la suite di adminCsrfProtection. Questo file colma il buco e copre, gratis,
 * anche i plugin che verranno scritti in futuro.
 *
 * PERCHÉ ANCHE I DISATTIVI: lo sweep li saltava, e `exampleComplete` — spedito
 * disattivo, ma indicato come esempio da copiare — è rimasto con 7 rotte su 7
 * senza `access` e con un middleware che, una volta attivato, impediva al CMS di
 * avviarsi. Un plugin disattivo è proprio quello che nessun altro test esegue.
 */

const fs = require('fs');
const path = require('path');

const loadJson5 = require('../../core/loadJson5');
const { validateRoute, VALID_METHODS } = require('../../core/testHelpers');

const PLUGINS_ROOT = path.join(__dirname, '..', '..', 'plugins');
const PLUGIN_SYS_SOURCE = path.join(__dirname, '..', '..', 'core', 'pluginSys.js');

/**
 * Raccoglie le rotte dichiarate da ogni plugin, così come le vede pluginSys:
 * `plugin.getRouteArray()` invocata SENZA argomenti (vedi core/pluginSys.js).
 */
function collectPluginRoutes() {
  const plugins = [];

  for (const entry of fs.readdirSync(PLUGINS_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;

    const pluginDir = path.join(PLUGINS_ROOT, entry.name);
    let pluginConfig;
    try {
      pluginConfig = loadJson5(path.join(pluginDir, 'pluginConfig.json5'));
    } catch (_) {
      continue; // nessun config vivo → plugin mai preso in carico
    }
    if (!pluginConfig) continue;
    const active = pluginConfig.active === 1;

    let pluginModule;
    try {
      pluginModule = require(path.join(pluginDir, 'main.js'));
    } catch (error) {
      plugins.push({ name: entry.name, active, loadError: error.message, routes: [] });
      continue;
    }

    if (typeof pluginModule.getRouteArray !== 'function') {
      plugins.push({ name: entry.name, active, routes: [], declaresRoutes: false, module: pluginModule });
      continue;
    }

    let routes;
    try {
      routes = pluginModule.getRouteArray();
    } catch (error) {
      plugins.push({ name: entry.name, active, routeArrayError: error.message, routes: [], module: pluginModule });
      continue;
    }

    plugins.push({ name: entry.name, active, routes: Array.isArray(routes) ? routes : null, declaresRoutes: true, module: pluginModule });
  }

  return plugins;
}

/**
 * Invoca `getHooksPage()` come fa pluginSys — UNA VOLTA, senza argomenti — e
 * registra cosa è tornato. Non interpreta: fotografa, così il test sotto può
 * dire *cosa* ha ricevuto e non solo che non andava bene.
 */
function inspectHooksContract(plugins) {
  return plugins
    .filter((p) => p.module && typeof p.module.getHooksPage === 'function')
    .map((p) => {
      try {
        const returned = p.module.getHooksPage();
        return {
          name: p.name,
          isMap: returned instanceof Map,
          received: returned instanceof Map ? 'Map' : (returned === null ? 'null' : typeof returned),
          sections: returned instanceof Map ? [...returned.keys()] : [],
        };
      } catch (error) {
        return { name: p.name, isMap: false, received: `throw: ${error.message}`, sections: [] };
      }
    });
}

const inspected = collectPluginRoutes();

describe('contratto delle rotte — sweep su tutti i plugin', () => {
  // ANTI-VACUITÀ: se la scansione si rompesse e trovasse zero plugin, tutti i
  // test sotto passerebbero senza aver guardato niente. Le soglie sono basse di
  // proposito: servono a distinguere «ho controllato» da «non ho trovato nulla»,
  // non a fissare quanti plugin debba avere il progetto.
  test('lo sweep ha davvero ispezionato plugin e rotte', () => {
    expect(inspected.length).toBeGreaterThanOrEqual(10);

    const totalRoutes = inspected.reduce((sum, p) => sum + (p.routes ? p.routes.length : 0), 0);
    expect(totalRoutes).toBeGreaterThanOrEqual(50);
  });

  test('lo sweep include i plugin DISATTIVI (anti-vacuità)', () => {
    // Senza questo, ripristinare il filtro su `active` lascerebbe tutto verde.
    const inactiveWithRoutes = inspected.filter((p) => !p.active && p.routes && p.routes.length > 0);
    expect(inactiveWithRoutes.map((p) => p.name)).toContain('exampleComplete');
  });

  test('il main.js di ogni plugin è caricabile', () => {
    const broken = inspected.filter((p) => p.loadError).map((p) => `${p.name}: ${p.loadError}`);
    expect(broken).toEqual([]);
  });

  test('getRouteArray() non lancia e restituisce un array', () => {
    const throwing = inspected.filter((p) => p.routeArrayError)
      .map((p) => `${p.name}: ${p.routeArrayError}`);
    expect(throwing).toEqual([]);

    const notArray = inspected.filter((p) => p.declaresRoutes && p.routes === null).map((p) => p.name);
    expect(notArray).toEqual([]);
  });

  test('ogni rotta rispetta il contratto (method MAIUSCOLO, path, access, handler)', () => {
    const problems = [];

    for (const plugin of inspected) {
      if (!plugin.routes) continue;
      plugin.routes.forEach((route, index) => {
        const issues = validateRoute(route);
        if (issues.length > 0) {
          const label = route && route.path ? `${route.method} ${route.path}` : `rotta #${index}`;
          problems.push(`${plugin.name} → ${label}: ${issues.join('; ')}`);
        }
      });
    }

    // Il messaggio d'errore elenca plugin, metodo e path: una rotta storta si
    // corregge senza dover ricostruire dove fosse.
    expect(problems).toEqual([]);
  });
});

describe('contratto di getHooksPage — sweep su tutti i plugin', () => {
  // PERCHÉ QUESTO CENSIMENTO ESISTE
  // --------------------------------
  // `pluginSys` invoca `getHooksPage()` senza argomenti e pretende una `Map`:
  // qualunque altra cosa viene SCARTATA con un warning, e gli hook del plugin
  // non arrivano mai in pagina. Il plugin funziona in tutto il resto, quindi
  // nessun test lo nota — e il warning si perde fra le righe del boot.
  //
  // Era successo: `plugins/mailer` restituiva `''` perché aveva seguito la firma
  // che CLAUDE.md documentava, `getHooksPage(section, passData, ...)`, che non è
  // mai stata quella implementata. Uno su undici, e l'unico che aveva letto la
  // documentazione invece di copiare un plugin esistente.
  //
  // Un test sul solo `mailer` avrebbe chiuso quel caso e lasciato aperta la
  // classe: il prossimo autore che legge il doc sbagliato — o un plugin
  // aggiunto fra sei mesi — ricadrebbe nello stesso punto a suite verde. Qui si
  // verificano TUTTI i plugin, e un membro nuovo entra da sé.
  const hooks = inspectHooksContract(inspected);

  test('lo sweep ha davvero ispezionato dei plugin (anti-vacuità)', () => {
    // Zero plugin ispezionati farebbe passare il test sotto senza aver guardato
    // niente. La soglia è bassa di proposito: distingue «ho controllato» da
    // «non ho trovato nulla».
    expect(hooks.length).toBeGreaterThanOrEqual(5);
  });

  test('getHooksPage() restituisce una Map in ogni plugin', () => {
    const wrong = hooks.filter((h) => !h.isMap);

    if (wrong.length > 0) {
      throw new Error(
        'getHooksPage() non restituisce una Map in questi plugin:\n' +
        wrong.map((h) => `  • ${h.name}: ricevuto ${h.received}`).join('\n') +
        '\n\nConseguenza: pluginSys SCARTA il valore con un warning al boot e gli hook\n' +
        'del plugin non raggiungono mai la pagina — il resto del plugin funziona,\n' +
        'quindi il difetto non si vede da nessun altro test.\n\n' +
        'Il contratto è `getHooksPage() -> Map<sezione, (passData) => string>`,\n' +
        'invocata UNA VOLTA al caricamento e SENZA argomenti. Chi non ha hook da\n' +
        'offrire restituisce una Map VUOTA (vedi plugins/mailer/main.js);\n' +
        "l'esempio completo è in plugins/exampleComplete/main.js."
      );
    }
  });

  test('le sezioni dichiarate sono fra quelle che hookPage() sa servire', () => {
    // Una sezione scritta storta («scripts» per «script») è silenziosa quanto il
    // tipo sbagliato: la Map è valida, la chiave non viene mai chiesta.
    const SEZIONI_NOTE = ['head', 'header', 'nav', 'body', 'main', 'aside', 'footer', 'script'];
    const unknown = [];

    for (const h of hooks) {
      for (const section of h.sections) {
        if (!SEZIONI_NOTE.includes(section)) unknown.push(`${h.name} → "${section}"`);
      }
    }

    if (unknown.length > 0) {
      throw new Error(
        'Sezioni di hook che nessuna pagina chiede mai:\n' +
        unknown.map((u) => `  • ${u}`).join('\n') +
        `\n\nLe sezioni servite sono: ${SEZIONI_NOTE.join(', ')}.\n` +
        'Una chiave fuori da questo elenco non produce errori: la Map è valida e\n' +
        "l'hook semplicemente non viene mai invocato."
      );
    }
  });
});

describe('contratto di getMiddlewareToAdd — sweep su tutti i plugin', () => {
  // index.js passes every element straight to app.use(), OUTSIDE the graceful
  // per-plugin loading: anything but a function throws "middleware must be a
  // function!" and the whole CMS fails to boot, not just the plugin.
  //
  // Declared exemptions: plugins that build their middleware only after
  // loadPlugin(), which this static sweep does not call. Allowed only for plugins
  // shipped ACTIVE, because the real-boot tests exercise those for real.
  const NEEDS_LOAD_PLUGIN = {
    adminAccessControl: 'accessManager nasce in loadPlugin(); plugin essenziale, montato a ogni avvio vero',
  };

  const withMiddleware = inspected.filter((p) => p.module && typeof p.module.getMiddlewareToAdd === 'function');

  test('lo sweep ha davvero ispezionato dei plugin (anti-vacuità)', () => {
    expect(withMiddleware.length).toBeGreaterThanOrEqual(5);
  });

  test('ogni esenzione è ancora necessaria e riguarda un plugin attivo', () => {
    for (const name of Object.keys(NEEDS_LOAD_PLUGIN)) {
      const plugin = withMiddleware.find((p) => p.name === name);
      expect({ name, active: plugin && plugin.active }).toEqual({ name, active: true });
      expect(() => plugin.module.getMiddlewareToAdd({ use() {} })).toThrow();
    }
  });

  test('getMiddlewareToAdd() restituisce un array di sole funzioni', () => {
    const wrong = [];
    for (const p of withMiddleware) {
      if (NEEDS_LOAD_PLUGIN[p.name]) continue;
      let returned;
      try {
        returned = p.module.getMiddlewareToAdd({ use() {} });
      } catch (error) {
        wrong.push(`${p.name}: throw ${error.message}`);
        continue;
      }
      if (!Array.isArray(returned)) {
        wrong.push(`${p.name}: ricevuto ${typeof returned}, atteso un array`);
        continue;
      }
      returned.forEach((mw, i) => {
        if (typeof mw === 'function') return;
        const keys = mw && typeof mw === 'object' ? ` con chiavi { ${Object.keys(mw).join(', ')} }` : '';
        wrong.push(`${p.name}: elemento #${i} è ${typeof mw}${keys}, attesa una funzione (ctx, next)`);
      });
    }

    if (wrong.length > 0) {
      throw new Error(
        'getMiddlewareToAdd() non restituisce solo funzioni in questi plugin:\n' +
        wrong.map((w) => `  • ${w}`).join('\n') +
        '\n\nConseguenza: app.use() lancia e il CMS intero NON SI AVVIA.\n' +
        'La forma giusta è `return [async (ctx, next) => { await next() }]`, senza { func }.'
      );
    }
  });
});

describe('contratto delle rotte — il guard riconosce le forme sbagliate', () => {
  // Senza questi casi, un validateRoute() che non guardasse più niente
  // continuerebbe a far passare lo sweep qui sopra: verde e cieco.
  const validRoute = () => ({
    method: 'GET',
    path: '/esempio',
    access: { requiresAuth: false, allowedRoles: [] },
    handler: async () => {},
  });

  test('la rotta di riferimento è valida (baseline)', () => {
    expect(validateRoute(validRoute())).toEqual([]);
  });

  test('method minuscolo → segnalato', () => {
    expect(validateRoute({ ...validRoute(), method: 'get' }).join(' ')).toMatch(/uppercase/i);
  });

  test('`func` invece di `handler` → handler mancante', () => {
    const route = validRoute();
    delete route.handler;
    route.func = async () => {};
    expect(validateRoute(route).join(' ')).toMatch(/handler/);
  });

  test('access mancante → segnalato (al boot la rotta viene scartata)', () => {
    const route = validRoute();
    delete route.access;
    expect(validateRoute(route).join(' ')).toMatch(/access/);
  });

  test('access senza requiresAuth o allowedRoles → segnalato', () => {
    expect(validateRoute({ ...validRoute(), access: {} }).join(' ')).toMatch(/requiresAuth/);
    expect(validateRoute({ ...validRoute(), access: { requiresAuth: false } }).join(' ')).toMatch(/allowedRoles/);
  });

  test('handler non funzione → segnalato', () => {
    expect(validateRoute({ ...validRoute(), handler: 'non una funzione' }).join(' ')).toMatch(/handler/);
  });

  test('metodo che loadRoutes NON sa smistare → segnalato', () => {
    // PATCH e DELETE erano accettati dal validatore ma cadono fuori dalla catena
    // if/else di loadRoutes, che non ha un ramo finale: la rotta sparirebbe in
    // silenzio. Il validatore deve rifiutarli, non benedirli.
    expect(validateRoute({ ...validRoute(), method: 'PATCH' }).join(' ')).toMatch(/Invalid method/);
    expect(validateRoute({ ...validRoute(), method: 'DELETE' }).join(' ')).toMatch(/Invalid method/);
  });
});

describe('contratto delle rotte — il validatore non deve divergere da loadRoutes', () => {
  test('VALID_METHODS coincide con i metodi che loadRoutes smista davvero', () => {
    // Il difetto che questo test previene è già successo una volta: VALID_METHODS
    // elencava DELETE e PATCH, che loadRoutes non gestisce, quindi il guard
    // approvava rotte destinate a sparire. Qui i verbi vengono LETTI dal sorgente
    // di pluginSys, così le due liste non possono più separarsi in silenzio.
    const source = fs.readFileSync(PLUGIN_SYS_SOURCE, 'utf8');
    // La regex tollera sia il letterale sia l'`Object.assign(Object.create(null), {…})`
    // adottato in v3.10.0 — la tabella non deve ereditare da Object.prototype,
    // altrimenti un `method: 'toString'` la attraversa come valore truthy. Ciò che
    // questo test deve leggere sono le CHIAVI, non la forma della dichiarazione.
    const block = source.match(/const ROUTER_METHOD_DISPATCH = (?:Object\.assign\(Object\.create\(null\), )?\{([\s\S]*?)\n\}\)?;/);

    // Se la mappa venisse rinominata o rimossa, questo test deve fallire invece
    // di confrontare una lista vuota con una lista vuota e dichiararsi contento.
    expect(block).not.toBeNull();

    const dispatched = [...block[1].matchAll(/^\s*([A-Z]+)\s*:/gm)].map((m) => m[1]);
    expect(dispatched.length).toBeGreaterThan(0);
    expect([...new Set(dispatched)].sort()).toEqual([...VALID_METHODS].sort());
  });
});
