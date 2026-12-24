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
const ejs = require('ejs');

const loadJson5 = require('../../core/loadJson5');
const getPluginDataFolder = require('../../core/pluginDataFolder');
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
      pluginConfig = loadJson5(path.join(getPluginDataFolder(pluginDir), 'pluginConfig.json5'));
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

describe('separazione dei ruoli — chi scrive codice eseguibile o configura il server è root', () => {
  // Role 1 manages the site, role 0 the server. Every new route of the `admin`
  // plugin is root-only unless it is listed here with its reason.
  const OPEN_TO_ADMINS = {
    'GET /admin/adminSections': 'il menu del pannello, già filtrato per utente',
    'POST /restart': 'serve a « salva e riavvia » delle sezioni aperte agli admin',
    'GET /themes': 'sola lettura',
    'GET /themes/:name': 'sola lettura',
    'POST /setTheme': 'sceglie fra i temi che un root ha installato',
  };

  test('rotte del plugin admin: solo root, salvo esenzioni dichiarate', () => {
    const routes = inspected.find((p) => p.name === 'admin').routes.filter((r) => r.access.requiresAuth);
    const key = (r) => `${r.method} ${r.path}`;
    const open = [...new Set(routes.filter((r) => String(r.access.allowedRoles) !== '0').map(key))];

    const unexpected = open.filter((k) => !OPEN_TO_ADMINS[k]);
    const stale = Object.keys(OPEN_TO_ADMINS).filter((k) => !open.includes(k));
    if (unexpected.length || stale.length) {
      throw new Error('Rotte del plugin admin aperte a ruoli diversi da root (0):\n'
        + unexpected.map((k) => `  ${k}: usa allowedRoles: [0], o dichiara qui perché è innocua`).join('\n')
        + stale.map((k) => `\n  ${k}: esenzione che non serve più`).join(''));
    }
  });

  // Files under www are served, and .ejs ones are executed. Two holes were here:
  // the media rename and the navbar editor, both open to role 1.
  const WWW_WRITERS = {
    admin: 'pagesManagment scrive .ejs: rotte solo root (test qui sopra)',
    adminMedia: 'estensione controllata all\'upload e immutabile alla rinomina (mediaManager.test.js)',
    adminBootstrapNavbar: 'solo navbar.<nome>.json5 (navbarFileManager.test.js)',
    media: 'manifest .json delle varianti, nome fisso',
    seo: 'sitemap.xml e robots.txt, nomi fissi',
  };

  test('ogni plugin che scrive sotto wwwPath è classificato', () => {
    const writes = /\b(writeFileSync|writeFile|renameSync|rename|copyFileSync|copyFile|appendFile|appendFileSync|createWriteStream|saveJson5|editJson5|writeAtomic)\(/;
    const sources = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      if (['node_modules', 'tests', 'scripts', 'migrations', 'webPages', 'adminWebSections'].includes(e.name)) return [];
      const full = path.join(dir, e.name);
      if (e.isDirectory()) return sources(full);
      return e.name.endsWith('.js') ? [fs.readFileSync(full, 'utf8').replace(/^\s*(\*|\/\/).*$/gm, '')] : [];
    });
    const found = fs.readdirSync(PLUGINS_ROOT, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .filter((e) => {
        const code = sources(path.join(PLUGINS_ROOT, e.name)).join('\n');
        return /wwwPath|['"`/]www['"`/]/.test(code) && writes.test(code);
      })
      .map((e) => e.name);

    const unknown = found.filter((name) => !WWW_WRITERS[name]);
    const stale = Object.keys(WWW_WRITERS).filter((name) => !found.includes(name));
    if (unknown.length || stale.length) {
      throw new Error('Plugin che scrivono file e conoscono wwwPath, non classificati: '
        + `${unknown.join(', ') || 'nessuno'}. Dichiara perché non possono creare un .ejs.`
        + (stale.length ? `\nClassificati ma non più trovati: ${stale.join(', ')}` : ''));
    }
  });
});

describe('contratto dei plugin — gli esempi nella documentazione viva', () => {
  // The docs are what plugin authors copy. Four of them taught lowercase methods,
  // `func`, routes without `access` and `{ func }` middlewares: the first three
  // produce routes that do not exist, the last one stops the whole CMS from booting.
  const PROJECT_ROOT = path.join(__dirname, '..', '..');

  // Historical documents: they describe the past and must not be rewritten.
  const EXEMPT_DOCS = {
    'docs/archive/': 'analisi storiche, dichiarate obsolete',
    'docs/decisions/': 'verbali di decisione: fotografano il codice di allora',
    'docs/security/': 'rapporti di audit: citano le forme sbagliate che hanno trovato',
    'CHANGELOG.md': 'storico delle modifiche',
    'REVIEW.md': 'rapporto di revisione',
    'TODO.md': 'elenco dei lavori, non un riferimento da copiare',
  };
  const EXEMPT_ROUTES = {
    'plugins/adminAccessControl/EXPLAIN.it.md :: /my-route': 'forma « prima » della guida alla migrazione verso access',
  };

  function listDocs(dir = PROJECT_ROOT, found = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'backups') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) listDocs(full, found);
      else if (entry.isFile() && entry.name.endsWith('.md')) {
        found.push(path.relative(PROJECT_ROOT, full).split(path.sep).join('/'));
      }
    }
    return found;
  }

  /** The object literal that contains `index`, found by brace matching. */
  function enclosingObject(code, index) {
    let depth = 0;
    let start = index;
    for (; start >= 0; start--) {
      if (code[start] === '}') depth++;
      else if (code[start] === '{' && depth-- === 0) break;
    }
    depth = 0;
    for (let end = Math.max(start, 0); end < code.length; end++) {
      if (code[end] === '{') depth++;
      else if (code[end] === '}' && --depth === 0) return code.slice(Math.max(start, 0), end + 1);
    }
    return code.slice(Math.max(start, 0));
  }

  function inspectDoc(doc) {
    const text = fs.readFileSync(path.join(PROJECT_ROOT, doc), 'utf8');
    const result = { routes: 0, templates: 0, problems: [], exemptionsUsed: [] };

    for (const block of text.matchAll(/^[ \t]*```(?:js|javascript)[ \t]*\n([\s\S]*?)^[ \t]*```/gm)) {
      const code = block[1];
      const codeStart = block.index + block[0].indexOf('\n') + 1;
      const at = (offset) => `${doc}:${text.slice(0, codeStart + offset).split('\n').length}`;

      for (const m of code.matchAll(/\bmethod\s*:\s*['"](\w+)['"]/g)) {
        const object = enclosingObject(code, m.index);
        const routePath = object.match(/\bpath\s*:\s*['"]([^'"]+)['"]/);
        if (!routePath) continue; // e.g. the options of a fetch()
        result.routes++;

        const issues = [];
        if (!VALID_METHODS.includes(m[1])) issues.push(`method '${m[1]}' non valido (ammessi: ${VALID_METHODS.join(', ')})`);
        if (!/\baccess\s*:/.test(object)) issues.push('manca `access`');
        if (!/\bhandler\b/.test(object)) issues.push('manca `handler`');
        if (issues.length === 0) continue;

        const key = `${doc} :: ${routePath[1]}`;
        if (EXEMPT_ROUTES[key]) result.exemptionsUsed.push(key);
        else result.problems.push(`${at(m.index)} rotta ${routePath[1]}: ${issues.join('; ')}`);
      }

      const wrongForms = [
        [/\bfunc\s*:/g, '`func:` → nelle rotte è `handler`; un middleware è direttamente la funzione'],
        [/getRouteArray\(\s*\w/g, 'getRouteArray() è chiamata senza argomenti: riceverebbe undefined'],
        [/getHooksPage\(\s*\w/g, 'getHooksPage() è chiamata senza argomenti e restituisce una Map'],
      ];
      for (const [regex, why] of wrongForms) {
        for (const m of code.matchAll(regex)) result.problems.push(`${at(m.index)} ${why}`);
      }
    }

    // EJS examples: one that does not compile is a 500 on the page of whoever copies it.
    // Six did not, most of them for an `await`, which templates do not support.
    for (const block of text.matchAll(/^[ \t]*```(?:ejs|html)[ \t]*\n([\s\S]*?)^[ \t]*```/gm)) {
      if (!block[1].includes('<%')) continue;
      result.templates++;
      try {
        ejs.compile(block[1]);
      } catch (error) {
        const line = text.slice(0, block.index).split('\n').length;
        const hint = /<%[^>]*\bawait\b/.test(block[1]) ? ' (togli `await`: i template sono sincroni)' : '';
        result.problems.push(`${doc}:${line} esempio EJS che non si compila: ${String(error.message).split('\n')[0]}${hint}`);
      }
    }
    return result;
  }

  const docs = listDocs();
  const living = docs.filter((doc) => !Object.keys(EXEMPT_DOCS).some((prefix) => doc.startsWith(prefix)));
  const reports = living.map((doc) => ({ doc, ...inspectDoc(doc) }));

  test('il censimento ha davvero trovato esempi EJS (anti-vacuità)', () => {
    expect(reports.reduce((sum, r) => sum + r.templates, 0)).toBeGreaterThanOrEqual(80);
  });

  test('il censimento ha davvero trovato esempi di rotte (anti-vacuità)', () => {
    const withRoutes = reports.filter((r) => r.routes > 0).map((r) => r.doc);
    expect(withRoutes).toEqual(expect.arrayContaining(['CLAUDE.md', 'core/EXPLAIN-pluginsSys.it.md', 'plugins/EXPLAIN.md']));
  });

  test('nessuna esenzione è diventata inutile', () => {
    const unusedDocs = Object.keys(EXEMPT_DOCS).filter((prefix) => !docs.some((doc) => doc.startsWith(prefix)));
    const used = reports.flatMap((r) => r.exemptionsUsed);
    const unusedRoutes = Object.keys(EXEMPT_ROUTES).filter((key) => !used.includes(key));
    expect([...unusedDocs, ...unusedRoutes]).toEqual([]);
  });

  test('ogni esempio segue il contratto reale', () => {
    const problems = reports.flatMap((r) => r.problems);
    if (problems.length > 0) {
      throw new Error(
        'Esempi che, copiati, non funzionano:\n' +
        problems.map((p) => `  • ${p}`).join('\n') +
        '\n\nLe forme giuste sono in CLAUDE.md → Rotte API dei plugin, e Uso comune di passData.\n' +
        'Un documento storico va aggiunto a EXEMPT_DOCS, con la sua ragione.'
      );
    }
  });
});

describe('contratto dei template — i campi di passData esistono davvero', () => {
  // EJS prints an undefined field as an EMPTY string, with no error: a link like
  // `/<%= passData.pluginPagesPrefix %>/adminUsers/login.ejs` silently became
  // `//adminUsers/login.ejs`, which browsers read as another host. After changing
  // username, users landed on http://adminusers/login.ejs.
  const PROJECT_ROOT = path.join(__dirname, '..', '..');
  const INDEX_SOURCE = fs.readFileSync(path.join(PROJECT_ROOT, 'index.js'), 'utf8');

  /** Field names of each `const passData = { … }` literal in index.js, by context. */
  function readProvidedFields() {
    const contexts = { publicPages: null, adminPages: null };
    for (const m of INDEX_SOURCE.matchAll(/const passData = \{\n([\s\S]*?)\n\s*\};/g)) {
      const fields = new Set([...m[1].matchAll(/^\s*([a-zA-Z]+)\s*:/gm)].map((f) => f[1]));
      fields.add('themeSys'); // assigned right after the literal
      const context = /isAdminContext:\s*true/.test(m[1]) ? 'adminPages' : 'publicPages';
      // /www and plugin pages share the public contract: keep what BOTH provide
      contexts[context] = contexts[context]
        ? new Set([...contexts[context]].filter((f) => fields.has(f)))
        : fields;
    }
    return contexts;
  }

  function listTemplates(dir, found = []) {
    if (!fs.existsSync(dir)) return found;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) listTemplates(full, found);
      else if (entry.isFile() && entry.name.endsWith('.ejs')) found.push(full);
    }
    return found;
  }

  const subdirs = (root) => fs.readdirSync(path.join(PROJECT_ROOT, root), { withFileTypes: true })
    .filter((e) => e.isDirectory()).map((e) => path.join(PROJECT_ROOT, root, e.name));
  const isAdminTheme = (dir) => {
    const file = path.join(dir, 'themeConfig.default.json5');
    return fs.existsSync(file) && loadJson5(file).isAdminTheme === true;
  };

  const templates = {
    publicPages: [
      ...subdirs('plugins').flatMap((dir) => listTemplates(path.join(dir, 'webPages'))),
      ...subdirs('themes').filter((dir) => !isAdminTheme(dir)).flatMap((dir) => listTemplates(dir)),
    ],
    adminPages: [
      ...subdirs('plugins').flatMap((dir) => listTemplates(path.join(dir, 'adminWebSections'))),
      ...subdirs('themes').filter(isAdminTheme).flatMap((dir) => listTemplates(dir)),
      ...listTemplates(path.join(PROJECT_ROOT, 'core', 'admin', 'webPages')),
    ],
  };
  const provided = readProvidedFields();

  test('il censimento ha letto campi e template (anti-vacuità)', () => {
    for (const context of ['publicPages', 'adminPages']) {
      expect([...provided[context]]).toEqual(expect.arrayContaining(['apiPrefix', 'ctx', 'themeSys']));
      expect(templates[context].length).toBeGreaterThanOrEqual(5);
    }
    // The admin path must not leak into public pages (see the warning in index.js).
    expect(provided.adminPages.has('adminPrefix')).toBe(true);
    expect(provided.publicPages.has('adminPrefix')).toBe(false);
  });

  test.each(['publicPages', 'adminPages'])('%s: nessun template legge un campo inesistente', (context) => {
    const sources = templates[context].map((file) => ({ file, text: fs.readFileSync(file, 'utf8') }));
    // A page may set a field for the theme partials it includes (passData.pageTitle = …).
    const assigned = new Set(sources.flatMap(({ text }) =>
      [...text.matchAll(/passData\.(\w+)\s*=(?!=)/g)].map((m) => m[1])));

    const problems = [];
    for (const { file, text } of sources) {
      for (const m of text.matchAll(/passData\??\.(\w+)/g)) {
        if (provided[context].has(m[1]) || assigned.has(m[1])) continue;
        const line = text.slice(0, m.index).split('\n').length;
        problems.push(`${path.relative(PROJECT_ROOT, file)}:${line} passData.${m[1]}`);
      }
    }

    if (problems.length > 0) {
      throw new Error(
        `Campi di passData che index.js non fornisce in ${context}:\n` +
        problems.map((p) => `  • ${p}`).join('\n') +
        '\n\nEJS li stampa come stringa VUOTA, senza errori: in un link producono « // »,\n' +
        'cioè un altro sito. Campi disponibili: ' + [...provided[context]].join(', ')
      );
    }
  });
});

describe('contratto dei template — ogni .ejs si compila', () => {
  // A syntax error in a template is a 500 on that page and nothing else: the admin
  // section « Redirect URL » shipped broken because no test ever opened it.
  test('nessun template ha errori di sintassi', () => {
    const PROJECT_ROOT = path.join(__dirname, '..', '..');
    const templates = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && entry.name.endsWith('.ejs')) templates.push(full);
      }
    };
    ['core', 'plugins', 'themes', 'docs'].forEach((root) => walk(path.join(PROJECT_ROOT, root)));
    expect(templates.length).toBeGreaterThanOrEqual(50);

    const broken = [];
    for (const file of templates) {
      try {
        ejs.compile(fs.readFileSync(file, 'utf8'), { filename: file });
      } catch (error) {
        broken.push(`${path.relative(PROJECT_ROOT, file)}: ${String(error.message).split('\n')[0]}`);
      }
    }
    expect(broken).toEqual([]);
  });
});
