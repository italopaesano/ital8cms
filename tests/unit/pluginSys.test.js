// Questo file segue lo standard del progetto ital8cms
'use strict';

/**
 * Test per core/pluginSys.js — il modulo REALE.
 *
 * PERCHÉ QUESTO FILE È STATO RISCRITTO (v2.97.0)
 * ----------------------------------------------
 * La versione precedente non conteneva alcun `require` di core/pluginSys.js:
 * l'unico import era `semver`. Le funzioni verificate — risoluzione delle
 * dipendenze, rilevamento dei cicli, ordinamento per weight — erano RISCRITTE
 * dentro il file di test, sotto un commento che lo dichiarava
 * («Funzione estratta da pluginSys per testing»). I test passavano e
 * verificavano una copia: il modulo vero risultava a 0% di copertura, e una
 * regressione al suo interno non avrebbe fatto fallire niente.
 *
 * È lo stesso antipattern già corretto per themeSys in v2.90.0 («i nuovi test
 * esercitano la funzione REALE, non una copia»), rimasto qui.
 *
 * PERIMETRO
 * ---------
 * Due gruppi di test, che richiedono due strade diverse:
 *
 *  1. Superficie raggiungibile SENZA initialize() — costruttore, accessori,
 *     copie difensive, iniezione dei sottosistemi e getGlobalFunctions(), che è
 *     pilotato dalla configurazione iniettata nel costruttore.
 *
 *  2. `initialize()`, dove vive la maggior parte del modulo: stati dei plugin,
 *     ordine di caricamento, cascata sui dipendenti, cicli, persistenza di
 *     `isInstalled`. Risolveva i plugin con `path.join(__dirname, '..',
 *     'plugins')` — la cartella REALE — quindi eseguirlo in un test avrebbe
 *     caricato i plugin veri in-process e scritto `isInstalled` nei loro config
 *     vivi, contro l'isolamento filesystem di docs/testing.it.md. Da v2.98.0 il
 *     costruttore accetta una root opzionale (`pluginsRootPath`, default
 *     invariato), sulla falsariga di `validateThemeContent(..., themesRootPath)`
 *     in v2.92.0: i test usano una tmpdir con plugin sintetici.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const pluginSys = require('../../core/pluginSys');
const loadJson5 = require('../../core/loadJson5');

// Il modulo logga su console in diversi rami (warning sulla whitelist, banner
// dell'errore fatale). I test li esercitano di proposito, quindi le console
// vengono silenziate qui invece di sporcare l'output della suite.
let consoleSpies = [];

beforeEach(() => {
  consoleSpies = [
    jest.spyOn(console, 'log').mockImplementation(() => {}),
    jest.spyOn(console, 'warn').mockImplementation(() => {}),
    jest.spyOn(console, 'error').mockImplementation(() => {}),
  ];
});

afterEach(() => {
  consoleSpies.forEach((spy) => spy.mockRestore());
  consoleSpies = [];
});

describe('pluginSys — costruttore', () => {
  test('costruire non tocca il filesystem né carica plugin', () => {
    // Il costruttore fa SOLO setup dei campi: il caricamento è in initialize().
    // Se un giorno tornasse a scandire plugins/, questo test se ne accorge.
    const sys = new pluginSys({});

    expect(sys.getActivePluginNames()).toEqual([]);
    expect(sys.getAllPlugins()).toEqual([]);
    expect(sys.getPluginStates().size).toBe(0);
  });

  test('accetta una configurazione assente senza lanciare', () => {
    expect(() => new pluginSys(undefined)).not.toThrow();
  });
});

describe('pluginSys — accessori sullo stato iniziale', () => {
  let sys;
  beforeEach(() => { sys = new pluginSys({}); });

  test('getPluginState() di un plugin sconosciuto è null, non undefined', () => {
    expect(sys.getPluginState('nonEsiste')).toBeNull();
  });

  test('isPluginActive() è false per un plugin non caricato', () => {
    expect(sys.isPluginActive('adminUsers')).toBe(false);
  });

  test('getPlugin() di un plugin non attivo è null', () => {
    expect(sys.getPlugin('adminUsers')).toBeNull();
  });

  test('getMiddlewaresToLoad() parte da un array vuoto', () => {
    expect(sys.getMiddlewaresToLoad()).toEqual([]);
  });

  test('getObjectsToShareInWebPages() parte da un oggetto vuoto', () => {
    expect(sys.getObjectsToShareInWebPages()).toEqual({});
  });

  test('getPluginVersion() è null per un plugin non attivo, senza leggere il disco', () => {
    // Cortocircuita su isPluginActive(): non deve arrivare a cercare
    // pluginDescription.json5, altrimenti un plugin inesistente produrrebbe
    // un warning invece di un null pulito.
    expect(sys.getPluginVersion('nonEsiste')).toBeNull();
  });
});

describe('pluginSys — gli accessori restituiscono COPIE, non lo stato interno', () => {
  // Se restituissero il riferimento vivo, un chiamante potrebbe corrompere lo
  // stato del sistema plugin per sbaglio. È un contratto, non un dettaglio.
  test('getPluginStates(): mutare la mappa restituita non tocca il sistema', () => {
    const sys = new pluginSys({});
    const states = sys.getPluginStates();
    states.set('intruso', { state: 'installed' });

    expect(sys.getPluginStates().has('intruso')).toBe(false);
    expect(sys.getPluginState('intruso')).toBeNull();
  });

  test('getReservedRoutePaths(): mutare il Set restituito non tocca l\'indice', () => {
    const sys = new pluginSys({});
    const paths = sys.getReservedRoutePaths();
    paths.add('/api/intruso');

    expect(sys.getReservedRoutePaths().has('/api/intruso')).toBe(false);
    expect(sys.getReservedRoutePaths().size).toBe(0);
  });
});

describe('pluginSys — dependency injection dei sottosistemi', () => {
  let sys;
  beforeEach(() => { sys = new pluginSys({}); });

  test('themeSys: null prima, restituito dopo', () => {
    expect(sys.getThemeSys()).toBeNull();
    const fakeThemeSys = { marker: 'themeSys' };
    sys.setThemeSys(fakeThemeSys);
    expect(sys.getThemeSys()).toBe(fakeThemeSys);
  });

  test('reservedGate: null prima, restituito dopo', () => {
    expect(sys.getReservedGate()).toBeNull();
    const fakeGate = { isClosed: () => false };
    sys.setReservedGate(fakeGate);
    expect(sys.getReservedGate()).toBe(fakeGate);
  });

  test('adminSystem: null prima, restituito dopo (init a 2 fasi)', () => {
    expect(sys.getAdminSystem()).toBeNull();
    const fakeAdmin = { marker: 'adminSystem' };
    sys.setAdminSystem(fakeAdmin);
    expect(sys.getAdminSystem()).toBe(fakeAdmin);
  });
});

describe('pluginSys — requestRestart()', () => {
  test('senza callback registrato ritorna false e non lancia', () => {
    // Situazione anomala ma non fatale: il chiamante deve poterla distinguere.
    const sys = new pluginSys({});
    expect(sys.requestRestart({ reason: 'test' })).toBe(false);
  });

  test('con callback registrato lo invoca e ritorna true', () => {
    const sys = new pluginSys({});
    const callback = jest.fn();
    sys.setRequestRestart(callback);

    expect(sys.requestRestart({ reason: 'cambio tema' })).toBe(true);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith({ reason: 'cambio tema' });
  });

  test('invocata senza argomenti passa un oggetto vuoto, non undefined', () => {
    const sys = new pluginSys({});
    const callback = jest.fn();
    sys.setRequestRestart(callback);

    sys.requestRestart();
    expect(callback).toHaveBeenCalledWith({});
  });
});

describe('pluginSys — getSharedObject()', () => {
  test('provider non attivo → null (non lancia)', () => {
    const sys = new pluginSys({});
    expect(sys.getSharedObject('dbApi')).toBeNull();
  });

  test('provider non attivo → null anche indicando il chiamante', () => {
    const sys = new pluginSys({});
    expect(sys.getSharedObject('dbApi', 'adminMedia')).toBeNull();
  });
});

describe('pluginSys — getGlobalFunctions(): il modello a whitelist', () => {
  test('whitelist assente → nessuna funzione globale', () => {
    const sys = new pluginSys({});
    expect(sys.getGlobalFunctions()).toEqual({});
  });

  test('whitelist vuota → nessuna funzione globale', () => {
    const sys = new pluginSys({ globalFunctionsWhitelist: {} });
    expect(sys.getGlobalFunctions()).toEqual({});
  });

  test('required:true con plugin NON attivo → lancia (fail-fast al boot)', () => {
    // È il contratto dichiarato in CLAUDE.md: una funzione dichiarata
    // indispensabile e non disponibile deve fermare il boot, non degradare.
    const sys = new pluginSys({
      globalFunctionsWhitelist: {
        __: { plugin: 'simpleI18n', required: true, description: 'traduzioni' },
      },
    });

    expect(() => sys.getGlobalFunctions()).toThrow(/simpleI18n/);
    expect(() => sys.getGlobalFunctions()).toThrow(/__/);
  });

  test('required:false con plugin NON attivo → fallback, nessun throw', () => {
    const sys = new pluginSys({
      globalFunctionsWhitelist: {
        __: { plugin: 'simpleI18n', required: false },
      },
    });

    const globals = sys.getGlobalFunctions();
    expect(typeof globals.__).toBe('function');
  });

  test('required omesso equivale a false (default permissivo)', () => {
    const sys = new pluginSys({
      globalFunctionsWhitelist: {
        __: { plugin: 'simpleI18n' },
      },
    });

    expect(() => sys.getGlobalFunctions()).not.toThrow();
    expect(typeof sys.getGlobalFunctions().__).toBe('function');
  });
});

describe('pluginSys — le funzioni di fallback restano usabili nei template', () => {
  // Un fallback che lancia trasformerebbe un plugin mancante in una pagina
  // rotta: il punto del required:false è esattamente evitarlo.
  const buildFallback = (functionName) => new pluginSys({
    globalFunctionsWhitelist: {
      [functionName]: { plugin: 'simpleI18n', required: false },
    },
  }).getGlobalFunctions()[functionName];

  test('__(): restituisce la traduzione inglese quando c\'è', () => {
    expect(buildFallback('__')({ en: 'Hello', it: 'Ciao' })).toBe('Hello');
  });

  test('__(): ricade sulla prima lingua disponibile se manca l\'inglese', () => {
    expect(buildFallback('__')({ it: 'Ciao' })).toBe('Ciao');
    expect(buildFallback('__')({ de: 'Hallo' })).toBe('Hallo');
  });

  test('__(): nessuna traduzione → segnaposto esplicito, non stringa vuota', () => {
    expect(buildFallback('__')({})).toBe('[NO TRANSLATION]');
    expect(buildFallback('__')(undefined)).toBe('[NO TRANSLATION]');
  });

  test('funzione generica: restituisce stringa vuota e non lancia', () => {
    const fallback = buildFallback('formatPrice');
    expect(fallback()).toBe('');
    expect(fallback(1, 2, 3)).toBe('');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// initialize(): il ramo dove vive la maggior parte del modulo.
//
// Reso esercitabile dal parametro `pluginsRootPath` del costruttore (default
// invariato): i plugin vengono risolti da una tmpdir con plugin sintetici,
// quindi nessun plugin reale viene caricato e nessun config vivo del progetto
// viene toccato. `essentialPlugins` è lasciato vuoto di proposito: un
// essenziale mancante farebbe `process.exit`, che qui ucciderebbe il worker.
// ─────────────────────────────────────────────────────────────────────────────

let fixtureRoots = [];

afterEach(() => {
  for (const dir of fixtureRoots) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  fixtureRoots = [];
});

/** Crea una root temporanea che farà da cartella `plugins/`. */
const makePluginsRoot = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8-pluginsys-'));
  fixtureRoots.push(dir);
  return dir;
};

/** Scrive un plugin sintetico dentro `root`. */
const writePlugin = (root, name, opts = {}) => {
  const {
    active = 1, weight = 0, dependency = {}, nodeModuleDependency = {},
    isInstalled, main, withoutLiveConfig = false,
  } = opts;

  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });

  if (!withoutLiveConfig) {
    const cfg = { schemaVersion: 1, active, weight, dependency, nodeModuleDependency };
    if (isInstalled !== undefined) cfg.isInstalled = isInstalled;
    fs.writeFileSync(path.join(dir, 'pluginConfig.json5'), '// fixture\n' + JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  }

  fs.writeFileSync(
    path.join(dir, 'pluginDescription.json5'),
    '// fixture\n' + JSON.stringify({
      name, version: '1.0.0', description: 'fixture', author: 'test', email: 't@t.t', license: 'ISC',
    }, null, 2) + '\n',
    'utf8',
  );

  fs.writeFileSync(
    path.join(dir, 'main.js'),
    main || 'module.exports = { async loadPlugin() {}, getRouteArray() { return []; } };\n',
    'utf8',
  );

  return dir;
};

/** main.js che annota in un file ogni hook del ciclo di vita invocato. */
const recordingMain = (marker, logFile) =>
  `const fs = require('fs');\n` +
  `const note = (what) => fs.appendFileSync(${JSON.stringify(logFile)}, what + ':${marker}\\n');\n` +
  `module.exports = {\n` +
  `  async loadPlugin() { note('load'); },\n` +
  `  async installPlugin() { note('install'); },\n` +
  `  getRouteArray() { return []; },\n` +
  `};\n`;

describe('initialize() — un plugin FALLITO non lascia niente dietro di sé', () => {
  // Il catch del boot graceful rimuove il plugin fallito da rotte, hook e oggetti
  // condivisi: sono Map e oggetti indicizzati per NOME, quindi bastano tre
  // `delete(pluginName)`. I middleware invece sono un ARRAY posizionale, senza
  // chiave — e per questo erano gli unici che il catch non ripuliva.
  //
  // MISURATO prima della correzione: stato `incomplete` (giusto) ma
  // `getMiddlewaresToLoad()` restituiva ancora 1 elemento, che `index.js` montava
  // con `app.use()`. Se quel middleware rilegge lo stato che ha fatto fallire il
  // load, rilancia a ogni richiesta: 500 sull'intero sito da un plugin che il box
  // `[PLUGINS]` dichiara saltato.

  /** Un plugin che registra un middleware e poi fallisce nel loadPlugin. */
  const MAIN_CHE_FALLISCE = `module.exports = {
  getRouteArray() { return []; },
  getMiddlewareToAdd() { return [ async (ctx, next) => { await next(); } ]; },
  getHooksPage() { return new Map(); },
  getObjectToShareToWebPages() { return { qualcosa: 1 }; },
  async loadPlugin() { throw new Error('config non valida — FATAL'); },
};
`;

  test('il suo middleware NON resta in coda', async () => {
    const root = makePluginsRoot();
    writePlugin(root, 'rotto', { isInstalled: 1, main: MAIN_CHE_FALLISCE });

    const sys = new pluginSys({ essentialPlugins: [] }, root);
    await sys.initialize();

    expect({
      stato: sys.getPluginState('rotto').state,
      middlewareInCoda: sys.getMiddlewaresToLoad().length,
    }).toEqual({ stato: 'incomplete', middlewareInCoda: 0 });
  });

  test('non resta niente NEMMENO negli altri quattro registri', async () => {
    // Il middleware era il buco noto; questo test copre l'invariante intera, così
    // un registro aggiunto in futuro e dimenticato nel catch si fa notare qui.
    const root = makePluginsRoot();
    writePlugin(root, 'rotto', { isInstalled: 1, main: MAIN_CHE_FALLISCE });

    const sys = new pluginSys({ essentialPlugins: [] }, root);
    await sys.initialize();

    expect(sys.getActivePluginNames()).not.toContain('rotto');
    expect(sys.getMiddlewaresToLoad()).toEqual([]);
    expect(sys.getSharedObject('rotto')).toBeNull();
  });

  test('un plugin SANO accanto a uno rotto conserva il proprio middleware', async () => {
    // Il rovescio: la pulizia non deve buttare via anche ciò che funziona.
    // Senza questo, una correzione che svuota l'array passerebbe il test qui sopra.
    const root = makePluginsRoot();
    writePlugin(root, 'rotto', { isInstalled: 1, weight: 1, main: MAIN_CHE_FALLISCE });
    writePlugin(root, 'sano', {
      isInstalled: 1,
      weight: 2,
      main: `module.exports = {
  async loadPlugin() {},
  getRouteArray() { return []; },
  getMiddlewareToAdd() { return [ async (ctx, next) => { await next(); } ]; },
};
`,
    });

    const sys = new pluginSys({ essentialPlugins: [] }, root);
    await sys.initialize();

    expect({
      rotto: sys.getPluginState('rotto').state,
      sano: sys.getPluginState('sano').state,
      middlewareInCoda: sys.getMiddlewaresToLoad().length,
    }).toEqual({ rotto: 'incomplete', sano: 'installed', middlewareInCoda: 1 });
  });
});

describe('pluginSys.initialize() — gli stati dei plugin', () => {
  test('plugin attivo e completo → installed e caricato', async () => {
    const root = makePluginsRoot();
    writePlugin(root, 'zzSemplice');

    const sys = new pluginSys({}, root);
    await sys.initialize();

    expect(sys.getPluginState('zzSemplice').state).toBe('installed');
    expect(sys.isPluginActive('zzSemplice')).toBe(true);
    expect(sys.getActivePluginNames()).toContain('zzSemplice');
  });

  test('active: 0 → disabled, e NON viene caricato', async () => {
    const root = makePluginsRoot();
    writePlugin(root, 'zzSpento', { active: 0 });

    const sys = new pluginSys({}, root);
    await sys.initialize();

    expect(sys.getPluginState('zzSpento').state).toBe('disabled');
    expect(sys.isPluginActive('zzSpento')).toBe(false);
  });

  test('senza pluginConfig.json5 vivo → available (mai preso in carico)', async () => {
    const root = makePluginsRoot();
    writePlugin(root, 'zzMaiPreso', { withoutLiveConfig: true });

    const sys = new pluginSys({}, root);
    await sys.initialize();

    expect(sys.getPluginState('zzMaiPreso').state).toBe('available');
    expect(sys.isPluginActive('zzMaiPreso')).toBe(false);
  });

  test('dipendenza da un plugin inesistente → incomplete', async () => {
    const root = makePluginsRoot();
    writePlugin(root, 'zzOrfano', { dependency: { zzNonEsiste: '^1.0.0' } });

    const sys = new pluginSys({}, root);
    await sys.initialize();

    expect(sys.getPluginState('zzOrfano').state).toBe('incomplete');
    expect(sys.isPluginActive('zzOrfano')).toBe(false);
  });

  test('dipendenza npm assente → incomplete', async () => {
    const root = makePluginsRoot();
    writePlugin(root, 'zzNpmMancante', {
      nodeModuleDependency: { 'questo-modulo-npm-non-esiste-davvero': '^1.0.0' },
    });

    const sys = new pluginSys({}, root);
    await sys.initialize();

    expect(sys.getPluginState('zzNpmMancante').state).toBe('incomplete');
  });
});

describe('pluginSys.initialize() — boot graceful', () => {
  test('un loadPlugin() che lancia NON blocca il boot: gli altri caricano', async () => {
    const root = makePluginsRoot();
    writePlugin(root, 'zzRotto', {
      main: 'module.exports = { async loadPlugin() { throw new Error("boom"); }, getRouteArray() { return []; } };\n',
    });
    writePlugin(root, 'zzSano');

    const sys = new pluginSys({}, root);
    await expect(sys.initialize()).resolves.not.toThrow();

    expect(sys.getPluginState('zzRotto').state).toBe('incomplete');
    expect(sys.getPluginState('zzSano').state).toBe('installed');
    expect(sys.isPluginActive('zzSano')).toBe(true);
  });

  test('il dipendente di un plugin fallito cascata a incomplete', async () => {
    const root = makePluginsRoot();
    writePlugin(root, 'zzBase', {
      main: 'module.exports = { async loadPlugin() { throw new Error("boom"); }, getRouteArray() { return []; } };\n',
    });
    writePlugin(root, 'zzDipende', { dependency: { zzBase: '^1.0.0' } });

    const sys = new pluginSys({}, root);
    await sys.initialize();

    expect(sys.getPluginState('zzBase').state).toBe('incomplete');
    expect(sys.getPluginState('zzDipende').state).toBe('incomplete');
  });

  test('ciclo A → B → A: entrambi incomplete, il boot completa comunque', async () => {
    const root = makePluginsRoot();
    writePlugin(root, 'zzCicloA', { dependency: { zzCicloB: '^1.0.0' } });
    writePlugin(root, 'zzCicloB', { dependency: { zzCicloA: '^1.0.0' } });
    writePlugin(root, 'zzFuoriDalCiclo');

    const sys = new pluginSys({}, root);
    await expect(sys.initialize()).resolves.not.toThrow();

    expect(sys.getPluginState('zzCicloA').state).toBe('incomplete');
    expect(sys.getPluginState('zzCicloB').state).toBe('incomplete');
    // Il ciclo non deve trascinarsi dietro chi non c'entra.
    expect(sys.getPluginState('zzFuoriDalCiclo').state).toBe('installed');
  });
});

describe('initialize() — dove i plugin tengono i loro file (plugin-data-folder)', () => {
  const setFlag = (root, name) => {
    const file = path.join(root, name, 'pluginDescription.json5');
    fs.writeFileSync(file, JSON.stringify({ ...require('json5').parse(fs.readFileSync(file, 'utf8')), usesDataFolder: true }));
  };
  /** Una cartella che si chiama davvero `plugins`: solo lì dentro un plugin è un plugin. */
  const realPluginsRoot = () => {
    const root = path.join(makePluginsRoot(), 'plugins');
    fs.mkdirSync(root);
    return root;
  };

  test('chi non segue lo standard funziona, e un avviso solo nomina tutti', async () => {
    const root = realPluginsRoot();
    for (const name of ['zzVecchioA', 'zzVecchioB', 'zzNuovo']) writePlugin(root, name);
    setFlag(root, 'zzNuovo');
    fs.mkdirSync(path.join(root, '../data/zzNuovo'), { recursive: true });
    fs.renameSync(path.join(root, 'zzNuovo/pluginConfig.json5'), path.join(root, '../data/zzNuovo/pluginConfig.json5'));
    const warn = jest.spyOn(require('../../core/logger'), 'warn').mockImplementation(() => {});

    const sys = new pluginSys({}, root);
    await sys.initialize();

    for (const name of ['zzVecchioA', 'zzVecchioB', 'zzNuovo']) expect(sys.isPluginActive(name)).toBe(true);
    const said = warn.mock.calls.map((c) => c[1]).filter((m) => m.includes('usesDataFolder'));
    warn.mockRestore();
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('zzVecchioA, zzVecchioB');
    expect(said[0]).not.toContain('zzNuovo');
  });

  test('un plugin coi file in due posti non parte, chi ne dipende nemmeno, gli altri sì', async () => {
    const root = realPluginsRoot();
    writePlugin(root, 'zzDiviso');
    writePlugin(root, 'zzDipende', { dependency: { zzDiviso: '^1.0.0' } });
    writePlugin(root, 'zzSano');

    const sys = new pluginSys({}, root);
    sys.setBlockedPlugins(['zzDiviso']);
    await sys.initialize();

    expect(sys.getPluginState('zzDiviso')).toMatchObject({ state: 'incomplete', reason: 'two-places' });
    expect(sys.isPluginActive('zzDipende')).toBe(false);
    expect(sys.isPluginActive('zzSano')).toBe(true);
  });

  test('un essenziale con la configurazione illeggibile non è « assente »', async () => {
    const root = realPluginsRoot();
    writePlugin(root, 'zzEssenziale');
    fs.writeFileSync(path.join(root, 'zzEssenziale/pluginConfig.json5'), '{ rotto');
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});

    await expect(new pluginSys({ essentialPlugins: ['zzEssenziale'] }, root).initialize()).rejects.toThrow('exit');
    const box = error.mock.calls.flat().join('\n');
    exit.mockRestore();
    error.mockRestore();
    expect(box).toMatch(/zzEssenziale — pluginConfig\.json5 non leggibile/);
  });
});

describe('pluginSys.initialize() — ordine di caricamento', () => {
  /** Nomi dei plugin nell'ordine in cui loadPlugin() è stato invocato. */
  const loadOrder = (logFile) => fs.readFileSync(logFile, 'utf8').trim().split('\n')
    .filter((r) => r.startsWith('load:')).map((r) => r.split(':')[1]);

  test('weight minore viene caricato prima, anche contro l\'ordine alfabetico', async () => {
    const root = makePluginsRoot();
    const logFile = path.join(root, 'ordine.log');
    // I due criteri si contraddicono di proposito: alfabeticamente zzAlpha
    // precede zzBeta, per weight è l'inverso. Deve vincere il weight.
    writePlugin(root, 'zzAlpha', { weight: 900, main: recordingMain('zzAlpha', logFile) });
    writePlugin(root, 'zzBeta', { weight: 1, main: recordingMain('zzBeta', logFile) });

    const sys = new pluginSys({}, root);
    await sys.initialize();

    expect(loadOrder(logFile)).toEqual(['zzBeta', 'zzAlpha']);
  });

  test('weight negativo precede lo zero (è il caso reale di simpleI18n a -10)', async () => {
    const root = makePluginsRoot();
    const logFile = path.join(root, 'ordine.log');
    writePlugin(root, 'zzAnticipato', { weight: -10, main: recordingMain('zzAnticipato', logFile) });
    writePlugin(root, 'zzNormale', { weight: 0, main: recordingMain('zzNormale', logFile) });

    const sys = new pluginSys({}, root);
    await sys.initialize();

    expect(loadOrder(logFile)).toEqual(['zzAnticipato', 'zzNormale']);
  });

  test('a parità di weight l\'ordine è alfabetico', async () => {
    const root = makePluginsRoot();
    const logFile = path.join(root, 'ordine.log');
    // Scritti in ordine NON alfabetico: il tiebreak non deve dipendere né
    // dall'ordine di creazione né da quello che restituisce readdirSync.
    writePlugin(root, 'zzGamma', { weight: 5, main: recordingMain('zzGamma', logFile) });
    writePlugin(root, 'zzAlfa', { weight: 5, main: recordingMain('zzAlfa', logFile) });
    writePlugin(root, 'zzBeta', { weight: 5, main: recordingMain('zzBeta', logFile) });

    const sys = new pluginSys({}, root);
    await sys.initialize();

    expect(loadOrder(logFile)).toEqual(['zzAlfa', 'zzBeta', 'zzGamma']);
  });

  test('weight assente equivale a 0 (retrocompatibilità)', async () => {
    const root = makePluginsRoot();
    const logFile = path.join(root, 'ordine.log');
    const dir = path.join(root, 'zzSenzaPeso');
    writePlugin(root, 'zzSenzaPeso', { main: recordingMain('zzSenzaPeso', logFile) });
    // Rimuovo il campo weight dal config vivo.
    const raw = fs.readFileSync(path.join(dir, 'pluginConfig.json5'), 'utf8');
    fs.writeFileSync(path.join(dir, 'pluginConfig.json5'), raw.replace(/\s*"weight": \d+,/, ''), 'utf8');

    writePlugin(root, 'zzDopo', { weight: 5, main: recordingMain('zzDopo', logFile) });
    writePlugin(root, 'zzPrima', { weight: -5, main: recordingMain('zzPrima', logFile) });

    const sys = new pluginSys({}, root);
    await sys.initialize();

    expect(loadOrder(logFile)).toEqual(['zzPrima', 'zzSenzaPeso', 'zzDopo']);
  });

  test('weight non numerico → trattato come 0 e segnalato', async () => {
    const root = makePluginsRoot();
    const logFile = path.join(root, 'ordine.log');
    const dir = path.join(root, 'zzPesoStorto');
    writePlugin(root, 'zzPesoStorto', { main: recordingMain('zzPesoStorto', logFile) });
    const raw = fs.readFileSync(path.join(dir, 'pluginConfig.json5'), 'utf8');
    fs.writeFileSync(path.join(dir, 'pluginConfig.json5'), raw.replace(/"weight": \d+/, '"weight": "alto"'), 'utf8');

    writePlugin(root, 'zzDopo', { weight: 5, main: recordingMain('zzDopo', logFile) });

    const sys = new pluginSys({}, root);
    await sys.initialize();

    // Un config sbagliato non deve far scivolare il plugin in silenzio.
    const logged = consoleSpies.flatMap((spy) => spy.mock.calls.flat()).join(' ');
    expect(logged).toMatch(/zzPesoStorto/);
    expect(logged).toMatch(/weight non numerico/);
    expect(loadOrder(logFile)).toEqual(['zzPesoStorto', 'zzDopo']);
  });

  test('una dipendenza è caricata prima del suo dipendente, anche con weight contrario', async () => {
    const root = makePluginsRoot();
    const logFile = path.join(root, 'ordine.log');
    // Il dipendente ha weight MINORE: senza risoluzione delle dipendenze
    // andrebbe per primo, ed è esattamente ciò che non deve accadere.
    writePlugin(root, 'zzConsumer', { weight: 1, dependency: { zzProvider: '^1.0.0' }, main: recordingMain('zzConsumer', logFile) });
    writePlugin(root, 'zzProvider', { weight: 500, main: recordingMain('zzProvider', logFile) });

    const sys = new pluginSys({}, root);
    await sys.initialize();

    const loaded = fs.readFileSync(logFile, 'utf8').trim().split('\n')
      .filter((r) => r.startsWith('load:')).map((r) => r.split(':')[1]);
    expect(loaded).toEqual(['zzProvider', 'zzConsumer']);
  });
});

describe('pluginSys.initialize() — persistenza di isInstalled', () => {
  test('isInstalled assente → persistito a 1 nel config vivo', async () => {
    const root = makePluginsRoot();
    const dir = writePlugin(root, 'zzFresco'); // nessun isInstalled

    const sys = new pluginSys({}, root);
    await sys.initialize();

    expect(loadJson5(path.join(dir, 'pluginConfig.json5')).isInstalled).toBe(1);
  });

  test('installPlugin() gira SOLO alla transizione non-1 → 1', async () => {
    const root = makePluginsRoot();
    const logFile = path.join(root, 'ciclo.log');
    writePlugin(root, 'zzGiaInstallato', { isInstalled: 1, main: recordingMain('zzGiaInstallato', logFile) });

    const sys = new pluginSys({}, root);
    await sys.initialize();

    const events = fs.readFileSync(logFile, 'utf8').trim().split('\n');
    expect(events).toContain('load:zzGiaInstallato');
    // Era già installato: la transizione non è stata attraversata.
    expect(events).not.toContain('install:zzGiaInstallato');
  });

  // Un plugin reinstallato sui suoi dati, o rimasto fermo per una dipendenza mentre il suo
  // codice veniva aggiornato: si installa di nuovo, ma i dati sono di una versione vecchia.
  test.each([
    ['0.9.0', ['install:zz', 'upgrade 0.9.0→1.0.0:zz', 'load:zz']],
    ['1.0.0', ['install:zz', 'load:zz']],
    [undefined, ['install:zz', 'load:zz']],
  ])('non installato, con dati della versione %s', async (version, expected) => {
    const root = makePluginsRoot();
    const logFile = path.join(root, 'ciclo.log');
    const main = recordingMain('zz', logFile).replace('  getRouteArray', '  async upgradePlugin(sys, dir, from, to) { note(`upgrade ${from}→${to}`); },\n  getRouteArray');
    const dir = writePlugin(root, 'zz', { main });
    const live = path.join(dir, 'pluginConfig.json5');
    if (version) fs.writeFileSync(live, JSON.stringify({ ...loadJson5(live), version }));

    await new pluginSys({}, root).initialize();

    expect(fs.readFileSync(logFile, 'utf8').trim().split('\n')).toEqual(expected);
    expect(loadJson5(live)).toMatchObject({ version: '1.0.0', isInstalled: 1 });
  });

  test('un plugin fresco attraversa la transizione e installPlugin() gira', async () => {
    const root = makePluginsRoot();
    const logFile = path.join(root, 'ciclo.log');
    writePlugin(root, 'zzDaInstallare', { isInstalled: 0, main: recordingMain('zzDaInstallare', logFile) });

    const sys = new pluginSys({}, root);
    await sys.initialize();

    const events = fs.readFileSync(logFile, 'utf8').trim().split('\n');
    expect(events).toContain('install:zzDaInstallare');
    expect(events).toContain('load:zzDaInstallare');
  });
});

describe('pluginSys.loadRoutes() — i metodi non gestiti non spariscono più in silenzio', () => {
  /** Router finto con i cinque metodi che pluginSys sa smistare. */
  const makeRouterMock = () => ({
    get: jest.fn(), post: jest.fn(), put: jest.fn(), del: jest.fn(), all: jest.fn(),
  });

  /** main.js che dichiara una sola rotta con il metodo indicato. */
  const mainWithRoute = (method) =>
    `module.exports = {\n` +
    `  async loadPlugin() {},\n` +
    `  getRouteArray() {\n` +
    `    return [{ method: ${JSON.stringify(method)}, path: '/prova',\n` +
    `      access: { requiresAuth: false, allowedRoles: [] },\n` +
    `      handler: async (ctx) => { ctx.body = 'ok'; } }];\n` +
    `  },\n` +
    `};\n`;

  test('baseline: una rotta GET viene registrata sul router', async () => {
    const root = makePluginsRoot();
    writePlugin(root, 'zzRottaBuona', { main: mainWithRoute('GET') });

    const sys = new pluginSys({}, root);
    await sys.initialize();
    const router = makeRouterMock();
    sys.loadRoutes(router, '/api');

    expect(router.get).toHaveBeenCalledTimes(1);
    expect(router.get.mock.calls[0][0]).toBe('/api/zzRottaBuona/prova');
  });

  test('un metodo non gestito NON viene registrato, ma ora viene segnalato', async () => {
    const root = makePluginsRoot();
    writePlugin(root, 'zzRottaPatch', { main: mainWithRoute('PATCH') });

    const sys = new pluginSys({}, root);
    await sys.initialize();
    const router = makeRouterMock();
    sys.loadRoutes(router, '/api');

    // Il comportamento non cambia — la rotta resta non registrata, perché il
    // router non la saprebbe smistare. Cambia che ora lo si viene a sapere.
    for (const method of Object.keys(router)) {
      expect(router[method]).not.toHaveBeenCalled();
    }

    const logged = consoleSpies.flatMap((spy) => spy.mock.calls.flat()).join(' ');
    expect(logged).toMatch(/Rotta IGNORATA/);
    expect(logged).toMatch(/zzRottaPatch/);   // quale plugin
    expect(logged).toMatch(/PATCH/);          // quale metodo
    expect(logged).toMatch(/\/api\/zzRottaPatch\/prova/); // quale path
  });

  test('anche il method minuscolo — la forma più insidiosa — viene segnalato', async () => {
    const root = makePluginsRoot();
    writePlugin(root, 'zzMinuscolo', { main: mainWithRoute('get') });

    const sys = new pluginSys({}, root);
    await sys.initialize();
    const router = makeRouterMock();
    sys.loadRoutes(router, '/api');

    expect(router.get).not.toHaveBeenCalled();
    const logged = consoleSpies.flatMap((spy) => spy.mock.calls.flat()).join(' ');
    expect(logged).toMatch(/Rotta IGNORATA/);
    expect(logged).toMatch(/zzMinuscolo/);
  });
});

describe('pluginSys.loadRoutes() — access mancante o inutilizzabile', () => {
  // DECISIONE D2, applicata in v3.14.0.
  //
  // `CLAUDE.md` dichiarava da sempre che il campo `access` è obbligatorio su ogni
  // rotta di plugin e che la sua assenza è un « errore fatale al boot ». Quel gate
  // non è mai esistito: `loadRoutes` faceva
  // `oRoute.access ? wrap(...) : oRoute.handler`, quindi una rotta senza `access`
  // veniva REGISTRATA senza il wrap di autenticazione — funzionante e aperta. Il
  // documento prometteva una protezione che il codice non dava.
  //
  // Il maintainer ha scelto **salta + avvisa**, non il fatale: la rotta non viene
  // registrata (quindi non esiste, quindi non è aperta), il sito parte, e il boot
  // dice quale plugin e quale path. Stessa forma delle altre due rotte malformate.
  //
  // La soglia è deliberatamente MINIMA — si rifiuta solo ciò che renderebbe la
  // rotta registrata-e-non-protetta. Le due code qui sotto (`{}` e
  // `{requiresAuth:true}` senza ruoli) fissano il confine dall'altro lato: sono la
  // prova che il gate non è più severo di quanto serva.

  const makeRouterMock = () => ({
    get: jest.fn(), post: jest.fn(), put: jest.fn(), del: jest.fn(), all: jest.fn(),
  });

  /** main.js con una sola rotta, il cui `access` è il letterale passato. */
  const mainWithAccess = (accessLiteral) =>
    `module.exports = {\n` +
    `  async loadPlugin() {},\n` +
    `  getRouteArray() {\n` +
    `    return [{ method: 'GET', path: '/prova',\n` +
    `      ${accessLiteral}\n` +
    `      handler: async (ctx) => { ctx.body = 'ok'; } }];\n` +
    `  },\n};\n`;

  const caricaRotte = async (nome, accessLiteral) => {
    const root = makePluginsRoot();
    writePlugin(root, nome, { main: mainWithAccess(accessLiteral) });
    const sys = new pluginSys({}, root);
    await sys.initialize();
    const router = makeRouterMock();
    sys.loadRoutes(router, '/api');
    return router;
  };

  const logCatturato = () => consoleSpies.flatMap((spy) => spy.mock.calls.flat()).join(' ');

  test('campo assente → NON registrata, e segnalata con plugin e path', async () => {
    // Misurato prima della correzione: `router.get` veniva chiamato, e la rotta
    // rispondeva senza alcuna verifica di autenticazione.
    const router = await caricaRotte('zzSenzaAccess', '');

    expect(router.get).not.toHaveBeenCalled();

    const logged = logCatturato();
    expect(logged).toMatch(/Rotta IGNORATA/);
    expect(logged).toMatch(/zzSenzaAccess/);
    expect(logged).toMatch(/\/api\/zzSenzaAccess\/prova/);
    expect(logged).toMatch(/"access" mancante o non utilizzabile/);
    // Il messaggio deve dire la conseguenza, non solo il sintomo: è ciò che
    // distingue un warning che si legge da uno che si scorre.
    expect(logged).toMatch(/SENZA verifica di autenticazione/);
  });

  test('`access: null` → NON registrata (era il caso peggiore: funzionava, aperta)', async () => {
    const router = await caricaRotte('zzAccessNull', 'access: null,');

    expect(router.get).not.toHaveBeenCalled();
    expect(logCatturato()).toMatch(/"access" mancante o non utilizzabile/);
  });

  test('un array NON è una dichiarazione di access', async () => {
    // `typeof [] === 'object'`: senza il controllo su Array.isArray un array
    // passerebbe, e il wrap leggerebbe `requiresAuth` da un array — sempre
    // undefined, quindi rotta pubblica per un motivo che nessuno ha scritto.
    const router = await caricaRotte('zzAccessArray', 'access: [],');

    expect(router.get).not.toHaveBeenCalled();
    expect(logCatturato()).toMatch(/"access" mancante o non utilizzabile/);
  });

  test('una stringa NON è una dichiarazione di access', async () => {
    const router = await caricaRotte('zzAccessStringa', "access: 'pubblica',");

    expect(router.get).not.toHaveBeenCalled();
    expect(logCatturato()).toMatch(/"access" mancante o non utilizzabile/);
  });

  test('`access: {}` PASSA e vale pubblica — il gate non è più severo del necessario', async () => {
    // Il confine dall'altro lato. Dichiarare `{}` è povero, ma è comunque una
    // dichiarazione, e il wrap la applica (`if (access.requiresAuth)` → falsy).
    // Un gate che la rifiutasse farebbe sparire rotte che oggi funzionano.
    const router = await caricaRotte('zzAccessVuoto', 'access: {},');

    expect(router.get).toHaveBeenCalledTimes(1);
    expect(router.get.mock.calls[0][0]).toBe('/api/zzAccessVuoto/prova');
  });

  test('`{ requiresAuth: true }` senza allowedRoles PASSA: una rotta protetta non deve sparire', async () => {
    // Rifiutarla sarebbe il rimedio peggiore del male: il wrap gestisce già
    // l'assenza di ruoli (`if (access.allowedRoles && length > 0)`), quindi la
    // rotta resta protetta dall'autenticazione. Saltarla la renderebbe assente.
    const router = await caricaRotte('zzSoloAuth', 'access: { requiresAuth: true },');

    expect(router.get).toHaveBeenCalledTimes(1);
  });

  test('una rotta senza access non impedisce alle altre dello stesso plugin di registrarsi', async () => {
    const root = makePluginsRoot();
    writePlugin(root, 'zzMistoAccess', {
      main:
        `module.exports = {\n` +
        `  async loadPlugin() {},\n` +
        `  getRouteArray() {\n` +
        `    return [\n` +
        `      { method: 'GET', path: '/aperta', handler: async () => {} },\n` +
        `      { method: 'GET', path: '/sana', access: { requiresAuth: false, allowedRoles: [] }, handler: async (ctx) => { ctx.body = 'ok'; } },\n` +
        `    ];\n` +
        `  },\n};\n`,
    });

    const sys = new pluginSys({}, root);
    await sys.initialize();
    const router = makeRouterMock();
    sys.loadRoutes(router, '/api');

    expect(router.get).toHaveBeenCalledTimes(1);
    expect(router.get.mock.calls[0][0]).toBe('/api/zzMistoAccess/sana');
  });

  test('il boot NON si ferma: il plugin resta installed e il sito parte', async () => {
    // È la differenza fra la scelta presa e il « fatale » che CLAUDE.md
    // prometteva: una svista in un plugin di terze parti non deve togliere il
    // sito a chi l'ha installato.
    const root = makePluginsRoot();
    writePlugin(root, 'zzSenzaAccessVivo', { main: mainWithAccess('') });

    const sys = new pluginSys({}, root);
    await sys.initialize();

    expect(sys.getPluginState('zzSenzaAccessVivo')).toMatchObject({ state: 'installed' });
    expect(() => sys.loadRoutes(makeRouterMock(), '/api')).not.toThrow();
  });
});

describe('pluginSys.loadRoutes() — handler mancante o non invocabile', () => {
  const makeRouterMock = () => ({
    get: jest.fn(), post: jest.fn(), put: jest.fn(), del: jest.fn(), all: jest.fn(),
  });

  test('`func` invece di `handler`: non registrata e segnalata (prima era un 500)', async () => {
    const root = makePluginsRoot();
    writePlugin(root, 'zzConFunc', {
      main:
        `module.exports = {\n` +
        `  async loadPlugin() {},\n` +
        `  getRouteArray() {\n` +
        `    return [{ method: 'GET', path: '/prova',\n` +
        `      access: { requiresAuth: false, allowedRoles: [] },\n` +
        `      func: async (ctx) => { ctx.body = 'ok'; } }];\n` +
        `  },\n};\n`,
    });

    const sys = new pluginSys({}, root);
    await sys.initialize();
    const router = makeRouterMock();
    sys.loadRoutes(router, '/api');

    // Misurato prima della correzione: la rotta VENIVA registrata con un handler
    // che avvolgeva undefined, e falliva alla prima richiesta con
    // «TypeError: originalHandler is not a function».
    expect(router.get).not.toHaveBeenCalled();

    const logged = consoleSpies.flatMap((spy) => spy.mock.calls.flat()).join(' ');
    expect(logged).toMatch(/Rotta IGNORATA/);
    expect(logged).toMatch(/zzConFunc/);
    expect(logged).toMatch(/handler mancante o non invocabile/);
    // Il messaggio deve nominare la causa vera, non solo il sintomo.
    expect(logged).toMatch(/"func"/);
  });

  test('handler che non è una funzione → non registrata e segnalata', async () => {
    const root = makePluginsRoot();
    writePlugin(root, 'zzHandlerStringa', {
      main:
        `module.exports = {\n` +
        `  async loadPlugin() {},\n` +
        `  getRouteArray() {\n` +
        `    return [{ method: 'GET', path: '/prova',\n` +
        `      access: { requiresAuth: false, allowedRoles: [] },\n` +
        `      handler: 'non una funzione' }];\n` +
        `  },\n};\n`,
    });

    const sys = new pluginSys({}, root);
    await sys.initialize();
    const router = makeRouterMock();
    sys.loadRoutes(router, '/api');

    expect(router.get).not.toHaveBeenCalled();
    const logged = consoleSpies.flatMap((spy) => spy.mock.calls.flat()).join(' ');
    expect(logged).toMatch(/handler mancante o non invocabile/);
  });

  test('una rotta rotta non impedisce alle altre dello stesso plugin di registrarsi', async () => {
    const root = makePluginsRoot();
    writePlugin(root, 'zzMisto', {
      main:
        `module.exports = {\n` +
        `  async loadPlugin() {},\n` +
        `  getRouteArray() {\n` +
        `    return [\n` +
        `      { method: 'GET', path: '/rotta', access: { requiresAuth: false, allowedRoles: [] }, func: async () => {} },\n` +
        `      { method: 'GET', path: '/sana',  access: { requiresAuth: false, allowedRoles: [] }, handler: async (ctx) => { ctx.body = 'ok'; } },\n` +
        `    ];\n` +
        `  },\n};\n`,
    });

    const sys = new pluginSys({}, root);
    await sys.initialize();
    const router = makeRouterMock();
    sys.loadRoutes(router, '/api');

    expect(router.get).toHaveBeenCalledTimes(1);
    expect(router.get.mock.calls[0][0]).toBe('/api/zzMisto/sana');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// REVIEW.md → B6 — il contratto a TRE parametri, finalmente vero
//
// `CLAUDE.md` e `plugins/exampleComplete` dichiarano da sempre
// `getObjectToShareToOthersPlugin(forPlugin, pluginSys, pathPluginFolder)`, ma
// entrambi i punti del runtime ne passavano UNO: gli altri due arrivavano
// sempre `undefined`. Il difetto era LATENTE — i quattro plugin che dichiarano
// la firma completa non li usavano — e aspettava il primo che li usasse davvero.
//
// Ed era probabile che arrivasse presto: il pattern « Twin Admin » raccomandato
// da CLAUDE.md prescrive di risolvere la cartella del plugin gemello, e chi lo
// fa da qui otteneva un TypeError al boot, mescolato al caricamento dei plugin.
// ─────────────────────────────────────────────────────────────────────────────

describe('initialize() — il provider riceve tutti e tre i parametri', () => {
  /** Un provider che SCRIVE su disco cosa ha ricevuto, così il test lo legge. */
  const MAIN_PROVIDER = `const fs = require('fs');
const path = require('path');
module.exports = {
  getRouteArray() { return []; },
  getObjectToShareToOthersPlugin(forPlugin, pluginSys, pathPluginFolder) {
    fs.writeFileSync(path.join(__dirname, 'ricevuto.json'), JSON.stringify({
      forPlugin,
      haPluginSys: !!(pluginSys && typeof pluginSys.getPluginState === 'function'),
      pathPluginFolder: pathPluginFolder || null,
    }), 'utf8');
    return { api: 1 };
  },
  async loadPlugin() {},
};
`;

  const MAIN_CONSUMER = `module.exports = {
  getRouteArray() { return []; },
  setSharedObject() {},
  async loadPlugin() {},
};
`;

  /** Legge il verbale che il provider ha scritto. */
  const verbale = (root, nome) =>
    JSON.parse(fs.readFileSync(path.join(root, nome, 'ricevuto.json'), 'utf8'));

  test('al boot (push): forPlugin, pluginSys e pathPluginFolder sono tutti definiti', async () => {
    const root = makePluginsRoot();
    writePlugin(root, 'fornitore', { isInstalled: 1, main: MAIN_PROVIDER });
    writePlugin(root, 'consumatore', { isInstalled: 1, main: MAIN_CONSUMER });

    const sys = new pluginSys({ essentialPlugins: [] }, root);
    await sys.initialize();

    expect(verbale(root, 'fornitore')).toEqual({
      forPlugin: 'consumatore',
      haPluginSys: true,                                   // prima: undefined
      pathPluginFolder: path.join(root, 'fornitore'),      // prima: undefined
    });
  });

  test('a runtime (pull): getSharedObject passa gli stessi tre', async () => {
    const root = makePluginsRoot();
    writePlugin(root, 'fornitore', { isInstalled: 1, main: MAIN_PROVIDER });

    const sys = new pluginSys({ essentialPlugins: [] }, root);
    await sys.initialize();

    // Con un solo plugin il push non avviene (non c'è un altro a cui dare
    // l'oggetto): questa chiamata è il percorso di pull, isolato.
    const condiviso = sys.getSharedObject('fornitore', 'qualcunAltro');

    expect(condiviso).toEqual({ api: 1 });
    expect(verbale(root, 'fornitore')).toEqual({
      forPlugin: 'qualcunAltro',
      haPluginSys: true,
      pathPluginFolder: path.join(root, 'fornitore'),
    });
  });

  test('il pathPluginFolder è quello del PROVIDER, non del chiamante', async () => {
    // Sarebbe l'errore facile da fare passando i parametri: dare la cartella di
    // chi chiede invece di quella di chi fornisce.
    const root = makePluginsRoot();
    writePlugin(root, 'fornitore', { isInstalled: 1, main: MAIN_PROVIDER });
    writePlugin(root, 'consumatore', { isInstalled: 1, main: MAIN_CONSUMER });

    const sys = new pluginSys({ essentialPlugins: [] }, root);
    await sys.initialize();

    expect(verbale(root, 'fornitore').pathPluginFolder).not.toContain('consumatore');
  });
});


// ═════════════════════════════════════════════════════════════════════════════
// shutdownPlugins() — la chiusura ordinata dei plugin (v3.69.0)
// ═════════════════════════════════════════════════════════════════════════════
//
// PERCHÉ ESISTE. Fino alla v3.69.0 il contratto dei plugin non aveva una funzione
// di chiusura, e sei sottosistemi si erano registrati DA SÉ su
// `process.on('SIGTERM')` — mentre `gracefulShutdown()` di `index.js` chiamava
// `process.exit()` senza sapere che esistessero.
//
// Funzionava per caso: tutti scrivevano in modo SINCRONO, e un handler sincrono
// gira tutto d'un fiato prima che il processo possa uscire. Il primo plugin con
// una chiusura ASINCRONA — `dbApi`, che attende scritture su un database di rete —
// vedeva la propria attesa troncata.

/** main.js che annota la chiusura, per verificare CHE sia chiamata e IN CHE ORDINE. */
const mainConShutdown = (marker, logFile, opts = {}) => {
  const { lancia = false, ritardoMs = 0 } = opts;
  return `const fs = require('fs');
module.exports = {
  async loadPlugin() {},
  getRouteArray() { return []; },
  async shutdownPlugin(pluginSys, folder, context) {
    ${ritardoMs > 0 ? `await new Promise((r) => setTimeout(r, ${ritardoMs}));` : ''}
    fs.appendFileSync(${JSON.stringify(logFile)}, '${marker}:' + (context && context.reason) + '\\n');
    ${lancia ? "throw new Error('chiusura fallita di proposito');" : ''}
  },
};
`;
};

describe('shutdownPlugins() — chiede ai plugin di chiudersi, e ASPETTA', () => {
  test('chiama shutdownPlugin su ogni plugin che lo espone, passando il motivo', async () => {
    const root = makePluginsRoot();
    const log = path.join(root, 'chiusure.log');
    writePlugin(root, 'alfa', { isInstalled: 1, main: mainConShutdown('alfa', log) });
    writePlugin(root, 'beta', { isInstalled: 1, main: mainConShutdown('beta', log) });

    const sys = new pluginSys({ essentialPlugins: [] }, root);
    await sys.initialize();

    const esito = await sys.shutdownPlugins({ reason: 'SIGTERM' });

    expect(esito.closed.sort()).toEqual(['alfa', 'beta']);
    expect(esito.failed).toEqual([]);
    expect(esito.timedOut).toBe(false);
    // Il motivo arriva al plugin: senza, un plugin non può distinguere uno
    // spegnimento da un riavvio.
    expect(fs.readFileSync(log, 'utf8')).toContain(':SIGTERM');
  });

  test('l\'ordine è INVERSO al caricamento', async () => {
    // ⚠ Chi è partito per ultimo si chiude per primo. Non è un vezzo: l'ordine di
    // caricamento mette una dipendenza PRIMA del suo dipendente, quindi invertirlo
    // significa che un plugin si chiude mentre ciò di cui ha bisogno è ancora
    // aperto — un consumatore di dbApi può fare la sua ultima scrittura prima che
    // dbApi chiuda le connessioni.
    const root = makePluginsRoot();
    const log = path.join(root, 'ordine.log');
    writePlugin(root, 'primo', { isInstalled: 1, weight: -10, main: mainConShutdown('primo', log) });
    writePlugin(root, 'secondo', { isInstalled: 1, weight: 0, main: mainConShutdown('secondo', log) });
    writePlugin(root, 'terzo', { isInstalled: 1, weight: 10, main: mainConShutdown('terzo', log) });

    const sys = new pluginSys({ essentialPlugins: [] }, root);
    await sys.initialize();
    await sys.shutdownPlugins({ reason: 'test' });

    const righe = fs.readFileSync(log, 'utf8').trim().split('\n').map((r) => r.split(':')[0]);
    expect(righe).toEqual(['terzo', 'secondo', 'primo']);
  });

  test('un plugin SENZA shutdownPlugin viene saltato, senza errore', async () => {
    // La stragrande maggioranza dei plugin non ha nulla da chiudere: la funzione
    // è opzionale, come tutte le altre del contratto.
    const root = makePluginsRoot();
    const log = path.join(root, 'misti.log');
    writePlugin(root, 'conChiusura', { isInstalled: 1, main: mainConShutdown('conChiusura', log) });
    writePlugin(root, 'senzaChiusura', { isInstalled: 1 });

    const sys = new pluginSys({ essentialPlugins: [] }, root);
    await sys.initialize();
    const esito = await sys.shutdownPlugins();

    expect(esito.closed).toEqual(['conChiusura']);
    expect(esito.failed).toEqual([]);
  });

  test('un plugin che LANCIA non ferma gli altri — fail-soft', async () => {
    // In chiusura il danno peggiore è fermarsi a metà dell'elenco: gli altri
    // resterebbero non chiusi, cioè con i loro dati non salvati.
    const root = makePluginsRoot();
    const log = path.join(root, 'failsoft.log');
    writePlugin(root, 'buono', { isInstalled: 1, weight: -10, main: mainConShutdown('buono', log) });
    writePlugin(root, 'rotto', { isInstalled: 1, weight: 10, main: mainConShutdown('rotto', log, { lancia: true }) });

    const sys = new pluginSys({ essentialPlugins: [] }, root);
    await sys.initialize();
    const esito = await sys.shutdownPlugins();

    // `rotto` si chiude per primo (weight maggiore = caricato dopo = chiuso prima)
    // e fallisce; `buono` deve essere stato chiuso lo stesso.
    expect(esito.closed).toEqual(['buono']);
    expect(esito.failed).toHaveLength(1);
    expect(esito.failed[0].plugin).toBe('rotto');
    expect(esito.failed[0].error).toMatch(/chiusura fallita di proposito/);
  });

  test('il timeout NON blocca lo spegnimento, e NOMINA chi non ha fatto in tempo', async () => {
    // ⚠ Un plugin appeso non deve impedire lo spegnimento: un servizio che non
    // risponde al segnale viene UCCISO dal supervisore, producendo proprio
    // l'interruzione brutale che tutto questo evita. E il nome serve: senza, un
    // riavvio lento resterebbe inspiegabile.
    const root = makePluginsRoot();
    const log = path.join(root, 'lento.log');
    writePlugin(root, 'lentissimo', { isInstalled: 1, main: mainConShutdown('lentissimo', log, { ritardoMs: 300 }) });

    const sys = new pluginSys({ essentialPlugins: [] }, root);
    await sys.initialize();

    const inizio = Date.now();
    const esito = await sys.shutdownPlugins({ timeoutMs: 60 });
    const durata = Date.now() - inizio;

    expect(esito.timedOut).toBe(true);
    expect(esito.pending).toEqual(['lentissimo']);   // ← il nome, non solo il numero
    expect(durata).toBeLessThan(200);                // non ha atteso i 300ms del plugin

    // La chiusura PROSEGUE in sottofondo anche dopo il timeout: è voluto — il
    // plugin può ancora finire di salvare mentre il processo si spegne. Qui la si
    // lascia concludere, altrimenti jest segnala un log « dopo la fine del test ».
    await new Promise((r) => setTimeout(r, 350));
  });

  test('senza plugin caricati non inventa nulla', async () => {
    const root = makePluginsRoot();
    const sys = new pluginSys({ essentialPlugins: [] }, root);
    await sys.initialize();
    await expect(sys.shutdownPlugins()).resolves
      .toEqual({ closed: [], failed: [], timedOut: false, pending: [] });
  });

  test('il limite di tempo è COMPLESSIVO, non per plugin', async () => {
    // Decisione del maintainer: un numero solo per tutta la chiusura, lo stesso
    // `shutdownTimeout` che governa i server. Tre plugin da 40ms con un limite di
    // 60ms devono scadere, non avere 60ms ciascuno.
    const root = makePluginsRoot();
    const log = path.join(root, 'complessivo.log');
    for (const [i, nome] of ['uno', 'due', 'tre'].entries()) {
      writePlugin(root, nome, { isInstalled: 1, weight: i, main: mainConShutdown(nome, log, { ritardoMs: 40 }) });
    }
    const sys = new pluginSys({ essentialPlugins: [] }, root);
    await sys.initialize();

    const esito = await sys.shutdownPlugins({ timeoutMs: 60 });
    expect(esito.timedOut).toBe(true);
    expect(esito.closed.length).toBeLessThan(3);

    // Come sopra: si lascia finire ciò che prosegue in sottofondo.
    await new Promise((r) => setTimeout(r, 200));
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// CENSIMENTO: nessun plugin si registra DA SÉ sui segnali di spegnimento
// ═════════════════════════════════════════════════════════════════════════════
//
// LA CLASSE: **ogni plugin del repository che vuole fare qualcosa allo
// spegnimento**. La domanda che la individua — « perché questo plugin e non i suoi
// fratelli? » — ha una risposta sola: perché fino alla v3.69.0 NON C'ERA un posto
// dove metterlo, quindi chiunque ne avesse bisogno se l'è montato da sé. Sei
// sottosistemi, indipendentemente, con lo stesso gesto.
//
// Ora il posto c'è. Senza questo censimento, fra sei mesi saremmo punto e a capo:
// un plugin nuovo scriverebbe `process.on('SIGTERM')` perché è la cosa che si trova
// per prima cercando in rete, e nessun test se ne accorgerebbe.
describe('censimento: la chiusura passa da shutdownPlugin, non da process.on', () => {
  const PLUGINS_DIR = path.join(__dirname, '..', '..', 'plugins');

  /**
   * ESENZIONI DICHIARATE, con la loro ragione.
   *
   * ⚠ VUOTA DALLA FASE 2 (v3.71.0), e la cosa è notevole: fino a poche ore prima
   * conteneva **quattro** voci — `analytics`, `rateLimiter`, `sentinel`,
   * `urlRedirect` — tutte marcate « FASE 2 ». Ora quei quattro plugin passano da
   * `shutdownPlugin()` e scrivono in modo asincrono, quindi non c'è più nulla da
   * esentare.
   *
   * **È stata la guardia contro le voci morte a dirlo**: il test « ogni esenzione
   * corrisponde a un plugin che esiste E che si registra davvero » è diventato
   * rosso appena i quattro sono stati migrati. Senza, quelle quattro righe
   * sarebbero rimaste lì a dichiarare un lavoro già fatto — e la prossima persona
   * le avrebbe lette come una decisione ancora valida.
   */
  const ESENZIONI = Object.freeze({
    // 'nomePlugin': 'la ragione per cui questo plugin è escluso dal censimento',
  });

  /** @returns {Array<{plugin: string, file: string, riga: number, testo: string}>} */
  const trovaRegistrazioni = () => {
    const trovate = [];
    const scorri = (dir, plugin) => {
      for (const voce of fs.readdirSync(dir, { withFileTypes: true })) {
        if (voce.name === 'node_modules' || voce.name === 'tests') continue;
        const assoluto = path.join(dir, voce.name);
        if (voce.isDirectory()) { scorri(assoluto, plugin); continue; }
        if (!voce.name.endsWith('.js')) continue;
        // ⚠ Si guarda il CODICE, non i commenti. La prima stesura contava ogni
        // riga, e segnalava la riga di `dbApi/main.js` che RACCONTA dove viveva
        // prima la sua chiusura: un presidio che punisce chi documenta la
        // correzione è un presidio che si impara a disattivare.
        const senzaCommenti = fs.readFileSync(assoluto, 'utf8')
          .replace(/\/\*[\s\S]*?\*\//g, (blocco) => blocco.replace(/[^\n]/g, ' '))
          .split('\n')
          .map((riga) => riga.replace(/\/\/.*$/, ''));
        senzaCommenti.forEach((riga, i) => {
          // L'INVARIANTE: registrarsi su un segnale di spegnimento. Ancorato al
          // gesto (`process.on` con SIGTERM/SIGINT), non al nome di una funzione —
          // un presidio inchiodato alla grafia cade su una correzione corretta.
          if (/process\.on\(\s*['"]SIG(TERM|INT)['"]/.test(riga)) {
            trovate.push({
              plugin,
              file: path.relative(PLUGINS_DIR, assoluto),
              riga: i + 1,
              testo: riga.trim(),
            });
          }
        });
      }
    };
    for (const voce of fs.readdirSync(PLUGINS_DIR, { withFileTypes: true })) {
      if (voce.isDirectory()) scorri(path.join(PLUGINS_DIR, voce.name), voce.name);
    }
    return trovate;
  };

  test('il censimento guarda davvero dentro i plugin', () => {
    // La guardia della guardia: una scansione rotta renderebbe tutto verde su un
    // insieme vuoto.
    const quantiPlugin = fs.readdirSync(PLUGINS_DIR, { withFileTypes: true })
      .filter((v) => v.isDirectory()).length;
    expect(quantiPlugin).toBeGreaterThan(10);
  });

  test('nessun plugin NON esentato si registra sui segnali di spegnimento', () => {
    const colpevoli = trovaRegistrazioni()
      .filter((t) => !Object.prototype.hasOwnProperty.call(ESENZIONI, t.plugin));

    if (colpevoli.length > 0) {
      throw new Error(
        `${colpevoli.length} registrazione/i diretta/e su un segnale di spegnimento, `
        + `fuori dalle esenzioni dichiarate.\n\n`
        + colpevoli.map((c) => `  plugins/${c.file}:${c.riga}\n      ${c.testo}`).join('\n')
        + `\n\n`
        + `  Dalla v3.69.0 il contratto dei plugin ha \`shutdownPlugin(pluginSys,\n`
        + `  pathPluginFolder, { reason })\`: \`pluginSys.shutdownPlugins()\` lo chiama\n`
        + `  in ordine INVERSO al caricamento e ne ASPETTA la promessa, quindi una\n`
        + `  chiusura asincrona funziona davvero — cosa che un process.on() non può\n`
        + `  garantire, perché gracefulShutdown() esce appena i server sono chiusi.\n\n`
        + `  Se il plugin è uno dei quattro in migrazione (FASE 2), aggiungilo a\n`
        + `  ESENZIONI in questo file CON LA SUA RAGIONE.`
      );
    }
  });

  test('ogni esenzione corrisponde a un plugin che esiste E che si registra davvero', () => {
    // Due marcescenze diverse: un'esenzione per un plugin rimosso, e un'esenzione
    // per un plugin già migrato — la seconda si legge come una decisione ancora
    // valida e nasconde che il lavoro è finito.
    const registrati = new Set(trovaRegistrazioni().map((t) => t.plugin));
    for (const [plugin, ragione] of Object.entries(ESENZIONI)) {
      expect(fs.existsSync(path.join(PLUGINS_DIR, plugin))).toBe(true);
      expect(registrati.has(plugin)).toBe(true);
      expect(ragione.trim().length).toBeGreaterThan(30);
    }
  });

  test('dbApi NON è fra le esenzioni: è migrato', () => {
    // È la controprova della fase 1. Se dbApi tornasse a registrarsi da sé, questo
    // test lo direbbe prima del censimento generale.
    expect(Object.keys(ESENZIONI)).not.toContain('dbApi');
    const main = fs.readFileSync(path.join(PLUGINS_DIR, 'dbApi', 'main.js'), 'utf8');
    expect(main).toMatch(/shutdownPlugin,/);
    // Nessuna registrazione diretta: le occorrenze nel file sono solo nei commenti
    // che raccontano dove viveva prima.
    const righeCodice = main.split('\n').filter((r) => !r.trim().startsWith('*') && !r.trim().startsWith('//'));
    expect(righeCodice.join('\n')).not.toMatch(/process\.on\(\s*['"]SIG/);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// I quattro rilievi della revisione del 15/12/2026 su shutdownPlugins()
// ═════════════════════════════════════════════════════════════════════════════

describe('shutdownPlugins() — rilievi della revisione', () => {
  test('gli array restituiti sono COPIE, non riferimenti che continuano a mutare', async () => {
    // ⚠ RILIEVO 3. Al timeout si restituivano `closed` e `failed` per riferimento,
    // mentre la chiusura PROSEGUE in sottofondo e continua a riempirli — ed è
    // voluto che prosegua: un plugin può ancora finire di salvare. Misurato prima
    // della correzione: al ritorno `closed: []` e `pending: ['lento','dopo']`, e
    // 250 ms dopo lo STESSO oggetto con `closed: ['lento','dopo']`. Il chiamante
    // logga subito, quindi affermava il contrario di quello che succedeva.
    const root = makePluginsRoot();
    const log = path.join(root, 'copie.log');
    writePlugin(root, 'lento', { isInstalled: 1, weight: 0, main: mainConShutdown('lento', log, { ritardoMs: 120 }) });
    writePlugin(root, 'dopoDiLui', { isInstalled: 1, weight: -10, main: mainConShutdown('dopoDiLui', log) });

    const sys = new pluginSys({ essentialPlugins: [] }, root);
    await sys.initialize();

    const esito = await sys.shutdownPlugins({ timeoutMs: 40 });
    expect(esito.timedOut).toBe(true);
    const fotografia = JSON.stringify(esito);

    // Si lascia concludere la chiusura rimasta in sottofondo…
    await new Promise((r) => setTimeout(r, 250));

    // …e l'oggetto ricevuto NON deve essere cambiato.
    expect(JSON.stringify(esito)).toBe(fotografia);
  });

  test('è IDEMPOTENTE: due chiamate non chiudono i plugin due volte', async () => {
    // ⚠ RILIEVO 4. La protezione viveva solo nel chiamante (`shuttingDown` di
    // index.js), ma il metodo è pubblico: un secondo percorso di chiusura — il
    // control plane, un uncaughtException durante la chiusura — avrebbe chiamato
    // `shutdownPlugin()` due volte su ogni plugin. Un plugin con un flush non
    // idempotente scriverebbe due volte.
    const root = makePluginsRoot();
    const log = path.join(root, 'idem.log');
    writePlugin(root, 'unaVolta', { isInstalled: 1, main: mainConShutdown('unaVolta', log) });

    const sys = new pluginSys({ essentialPlugins: [] }, root);
    await sys.initialize();

    const [a, b] = await Promise.all([sys.shutdownPlugins(), sys.shutdownPlugins()]);
    const terza = await sys.shutdownPlugins();

    // Il plugin è stato chiuso UNA volta sola…
    const righe = fs.readFileSync(log, 'utf8').trim().split('\n');
    expect(righe).toHaveLength(1);

    // …e tutti i chiamanti ricevono lo stesso esito, non uno finto.
    expect(a.closed).toEqual(['unaVolta']);
    expect(b.closed).toEqual(['unaVolta']);
    expect(terza.closed).toEqual(['unaVolta']);
  });

  test('ritorna anche quando OGNI plugin è appeso su una promessa che non si risolve', async () => {
    // ⚠ RILIEVO 2, nella sua forma osservabile. La causa era `timer.unref()` sul
    // timer del timeout: un timer unref'd non tiene vivo il processo, quindi con
    // l'event loop altrimenti vuoto Node usciva DA SOLO, con codice 0, senza che
    // questa funzione ritornasse mai — exit 0 su un crash, e nessun respawn dove
    // il respawn era richiesto. Qui si verifica ciò che un test può vedere: che la
    // funzione RITORNI. Il presidio sull'unref è strutturale, qui sotto.
    const root = makePluginsRoot();
    writePlugin(root, 'appeso', {
      isInstalled: 1,
      main: `module.exports = {
  async loadPlugin() {},
  getRouteArray() { return []; },
  shutdownPlugin() { return new Promise(() => {}); },
};
`,
    });

    const sys = new pluginSys({ essentialPlugins: [] }, root);
    await sys.initialize();

    const esito = await sys.shutdownPlugins({ timeoutMs: 50 });
    expect(esito.timedOut).toBe(true);
    expect(esito.pending).toEqual(['appeso']);
    expect(esito.closed).toEqual([]);
  }, 3000);
});

describe('presidio strutturale: i timer della chiusura devono tenere vivo il processo', () => {
  // ⚠ PERCHÉ STRUTTURALE E NON COMPORTAMENTALE. L'effetto di `unref()` — un
  // processo che esce da solo perché l'event loop risulta vuoto — non è
  // osservabile dentro jest, che tiene vivo il processo per conto suo. Il difetto
  // esiste solo nel processo reale, dove nessun test unitario può arrivare.
  //
  // Ancorato all'INVARIANTE (« il timer che misura il limite della chiusura non è
  // unref'd ») e non alla grafia: si legge il sorgente, si isola la funzione, e si
  // guarda se contiene un unref. Una rinomina della variabile non lo rompe.

  /**
   * Estrae il CORPO di un metodo, contando le graffe.
   *
   * ⚠ La prima stesura prendeva il primo `{` dopo la firma — che per
   * `#runShutdownPlugins({ timeoutMs, reason })` è la graffa dei **parametri
   * destrutturati**, non quella del corpo: il conteggio si chiudeva subito e il
   * presidio guardava tre parole invece di sessanta righe. **La mutazione l'ha
   * scoperto**: rimettendo l'`unref()` il test restava verde. Ora si parte dalla
   * `)` che chiude i parametri.
   */
  const leggiFunzione = (sorgente, firma) => {
    const inizio = sorgente.indexOf(firma);
    if (inizio === -1) return null;

    // Si salta la lista dei parametri contando le TONDE, così una graffa di
    // destrutturazione non viene scambiata per l'inizio del corpo.
    let tonde = 0;
    let i = sorgente.indexOf('(', inizio);
    for (; i < sorgente.length; i += 1) {
      if (sorgente[i] === '(') tonde += 1;
      else if (sorgente[i] === ')') { tonde -= 1; if (tonde === 0) { i += 1; break; } }
    }

    let profondita = 0;
    i = sorgente.indexOf('{', i);
    const partenza = i;
    for (; i < sorgente.length; i += 1) {
      if (sorgente[i] === '{') profondita += 1;
      else if (sorgente[i] === '}') { profondita -= 1; if (profondita === 0) break; }
    }
    return sorgente.slice(partenza, i + 1);
  };

  test('il timeout di #runShutdownPlugins NON è unref\'d', () => {
    const sorgente = fs.readFileSync(path.join(__dirname, '..', '..', 'core', 'pluginSys.js'), 'utf8');
    const corpo = leggiFunzione(sorgente, 'async #runShutdownPlugins(');
    expect(corpo).toBeTruthy();
    // ⚠ La guardia della guardia: un corpo di tre parole significa che
    // l'estrazione ha preso i parametri invece del corpo, e il presidio
    // guarderebbe nel posto sbagliato dichiarandosi verde. È successo.
    expect(corpo.length).toBeGreaterThan(400);
    expect(corpo).toContain('setTimeout');
    expect(corpo).toContain('Promise.race');
    // Nel corpo ci sono i commenti che SPIEGANO perché non c'è: si guarda il
    // codice, non la prosa.
    const codice = corpo
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n').map((r) => r.replace(/\/\/.*$/, '')).join('\n');

    if (/\.unref\s*\(/.test(codice)) {
      throw new Error(
        'Il timer del limite di chiusura in `#runShutdownPlugins()` è unref\'d.\n'
        + '  file: core/pluginSys.js\n\n'
        + '  Un timer unref\'d NON tiene vivo il processo: se tutti i plugin fossero\n'
        + '  appesi su promesse prive di handle attivi, l\'event loop risulterebbe\n'
        + '  vuoto e Node uscirebbe DA SOLO, con codice 0, senza che\n'
        + '  shutdownPlugins() ritorni mai — quindi exit 0 su un crash, e nessun\n'
        + '  respawn dove il respawn era richiesto. Misurato: 0,03 secondi.\n\n'
        + '  Durante una chiusura questo timer DEVE trattenere il processo: è il\n'
        + '  contrario del caso di writeTracker.drain(), da cui il pattern proveniva.'
      );
    }
  });

  test('index.js disarma il forceExit DOPO la chiusura dei plugin, non prima', () => {
    // ⚠ RILIEVO 1. `clearTimeout(forceExit)` stava nei callback dei server, cioè
    // PRIMA che l'attesa dei plugin cominciasse: durante quell'attesa non c'era
    // più alcuna rete di sicurezza, e il commento dichiarava il contrario.
    const sorgente = fs.readFileSync(path.join(__dirname, '..', '..', 'index.js'), 'utf8');

    // L'invariante: nei due punti in cui si passa alla chiusura dei plugin, il
    // forceExit non viene cancellato.
    const righe = sorgente.split('\n').map((r) => r.replace(/\/\/.*$/, ''));
    righe.forEach((riga, i) => {
      if (/closePluginsThenFinalize\(normalExitCode\)/.test(riga)) {
        const precedenti = righe.slice(Math.max(0, i - 3), i).join('\n');
        if (/clearTimeout\(forceExit\)/.test(precedenti)) {
          throw new Error(
            `index.js:${i + 1} — il forceExit viene disarmato PRIMA di passare alla\n`
            + `chiusura dei plugin, quindi l'attesa resta senza rete di sicurezza.\n`
            + `A cancellarlo deve essere closePluginsThenFinalize() quando ha finito.`
          );
        }
      }
    });

    // E la controprova: il clearTimeout deve stare dentro closePluginsThenFinalize.
    const corpo = sorgente.slice(
      sorgente.indexOf('const closePluginsThenFinalize'),
      sorgente.indexOf('const finalize =')
    );
    expect(corpo).toMatch(/clearTimeout\(forceExit\)/);
  });

  test('finalize() di index.js è protetta contro la doppia chiamata', () => {
    // Il forceExit resta armato durante l'attesa dei plugin: se scatta chiama
    // finalize(1), e quando poi i plugin finiscono il `finally` la chiamerebbe una
    // seconda volta. Con process.exit() vince la prima, ma nel RESPAWN un secondo
    // selfRespawn() avvierebbe DUE processi.
    const sorgente = fs.readFileSync(path.join(__dirname, '..', '..', 'index.js'), 'utf8');
    const corpo = sorgente.slice(
      sorgente.indexOf('const finalize = (exitCode) => {'),
      sorgente.indexOf('const forceExit = setTimeout(')
    );
    expect(corpo).toMatch(/if \(finalized\) return;/);
    expect(corpo).toMatch(/finalized = true;/);
  });
});
