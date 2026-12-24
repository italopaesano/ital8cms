
const koa = require('koa');
const app = new koa();
const koaClassicServer = require("koa-classic-server");
const ejs = require("ejs");
const AccessDeniedError = require("./core/accessDeniedError");
const loadJson5 = require('./core/loadJson5');
const fs = require('fs');
const path = require('path');

// ━━━ Rete di sicurezza a livello di processo (vedi core/processSafetyNet.js) ━━━
// Registrata SUBITO — prima del caricamento della config e di tutto il boot —
// così da catturare anche gli errori della fase di avvio. Trasforma
// uncaughtException e unhandledRejection in un box chiaro + chiusura ordinata +
// exit 1, invece di uno stack trace grezzo.
// NB: gracefulShutdown è una function declaration (hoisted) → referenziabile qui.
const { installProcessSafetyNet } = require('./core/processSafetyNet');
let serversStarted = false; // diventa true quando i server HTTP/HTTPS sono avviati
installProcessSafetyNet({
  onFatal: () => {
    if (serversStarted) {
      gracefulShutdown('fatal-error', { respawn: false, exitCode: 1 });
    } else {
      // Errore fatale durante il boot, prima che i server siano su: non c'è nulla
      // da chiudere, esci subito (il box diagnostico è già stato stampato).
      process.exit(1);
    }
  },
});

// ━━━ Il Node in esecuzione × engines.node (vedi core/nodeVersionCheck.js) ━━━
// PRIMA della config, e non per simmetria: dipende solo da package.json, che
// c'è sempre, quindi se la piattaforma è sbagliata lo si dice prima che
// qualunque altra cosa scorra via. E soprattutto è il controllo che npm NON può
// fare: npm avvisa all'INSTALLAZIONE, questo guarda il processo che sta per
// servire il sito — che può girare su un altro Node (unit systemd con un PATH
// suo, container, `nvm`).
// Avvisa e basta: un Node sotto il floor è NON SUPPORTATO, non pericoloso, e
// bloccare l'avvio renderebbe morta un'installazione funzionante al primo
// innalzamento del nostro stesso `engines`. Il modulo non esce da sé.
require('./core/nodeVersionCheck').checkNodeVersion({ contesto: 'boot' });

// Caricamento della configurazione principale. Un errore qui (file mancante o
// sintassi JSON5 errata) è fatale: box [CONFIG] chiaro e azionabile + exit 1,
// invece di delegarlo alla rete processSafetyNet (che darebbe un messaggio meno
// specifico). La rete resta installata sopra come backstop per tutto il resto.
// Gate di init: il config globale è la prima cosa di cui il boot ha bisogno (senza,
// non si conosce nemmeno la porta). Se manca ital8Config.json5 ma esiste il suo
// .default, il progetto non è ancora inizializzato → box [INIT] che indirizza al
// wizard (config-lifecycle §5). NON una pagina web (non c'è ancora un server).
let ital8Conf;
const ital8ConfigPath = path.join(__dirname, 'ital8Config.json5');
if (!fs.existsSync(ital8ConfigPath) && fs.existsSync(path.join(__dirname, 'ital8Config.default.json5'))) {
  warnInitRequired();
  process.exit(1);
}
try {
  ital8Conf = loadJson5(ital8ConfigPath);
} catch (configError) {
  loadJson5.warnConfigError('ital8Config.json5', configError);
  process.exit(1);
}

// Box [INIT] (config-lifecycle §5): config globale assente, progetto non inizializzato.
function warnInitRequired() {
  const line = '[INIT] ' + '═'.repeat(58);
  console.error([
    '',
    line,
    '[INIT]  ⚙  ital8cms non è ancora inizializzato',
    line,
    '[INIT]  Manca il file di configurazione globale ital8Config.json5',
    '[INIT]  (è presente solo il modello ital8Config.default.json5).',
    '[INIT]',
    '[INIT]  Esegui il wizard di inizializzazione:',
    '[INIT]',
    '[INIT]      npm run start-configure',
    '[INIT]',
    '[INIT]  Creerà i file di configurazione e guiderà la prima configurazione.',
    line,
    '',
  ].join('\n'));
}

// Box [SENTINEL]: la cartella del plugin esiste ma il motore non è finito nello
// slot pre-router. Il sito funziona, ma NON sta filtrando né osservando nulla —
// e un plugin di sicurezza che tace è peggio di un plugin di sicurezza assente,
// perché lascia credere di essere in funzione.
function warnSentinelEngineMissing(pluginState) {
  const line = '[SENTINEL] ' + '═'.repeat(54);
  const reason = pluginState === 'installed'
    ? 'il plugin è caricato ma non espone un motore valido (getObjectToShareToOthersPlugin)'
    : `stato del plugin: ${pluginState || 'sconosciuto'}`;
  console.warn([
    '',
    line,
    '[SENTINEL]  ⚠  filtro delle richieste NON attivo',
    line,
    `[SENTINEL]  ${reason}`,
    '[SENTINEL]',
    '[SENTINEL]  Lo slot pre-router è vuoto: nessuna richiesta viene filtrata',
    '[SENTINEL]  né osservata. Il sito funziona normalmente.',
    '[SENTINEL]',
    `[SENTINEL]  Controlla ${sentinelConfigPath()} (active: 1) e i`,
    '[SENTINEL]  messaggi [PLUGINS] più sopra.',
    line,
    '',
  ].join('\n'));
}

// Dove sta il descrittore vivo di sentinel, per il messaggio qui sopra. Un avviso non
// deve mai fermare il boot: se la descrizione del plugin è illeggibile (è proprio uno dei
// motivi per cui manca il motore) si indica la cartella del codice.
function sentinelConfigPath() {
  let folder = path.join(__dirname, 'plugins', 'sentinel');
  try { folder = require('./core/pluginDataFolder')(folder); } catch (_) { /* lo dice il box [PLUGINS] */ }
  return path.relative(__dirname, path.join(folder, 'pluginConfig.json5'));
}

const materializeFromDefault = require('./core/materializeFromDefault');
const materializeMissingConfigs = require('./core/materializeMissingConfigs');
const relocatePluginData = require('./core/relocatePluginData');
const reconcileSchemaVersions = require('./core/reconcileSchemaVersions');
const { reportPendingMigrations } = require('./core/migrationRunner');
const ensureThemesInstalled = require('./core/ensureThemesInstalled');
const httpsManager = require('./core/httpsManager');

// ── Materializzazione dei config VIVI del core ──────────────────────────────
// I config vivi sono tutti git-ignored e dichiarati «rigenerabili dai .default»
// (config-lifecycle §1). Per `plugins/` e `themes/` la rigenerazione avviene in
// startApp() (materializeMissingConfigs); per i core, invece, a crearli era solo
// il wizard — quindi il clone fresco era coperto, ma dopo l'installazione nessuno
// li rigenerava più: bastava un `git clean -X` o un ripristino parziale da backup
// e l'avvio moriva con uno stack trace grezzo.
//
// `ital8Config.json5` resta ESCLUSO di proposito: la sua assenza è il gate [INIT]
// qui sopra, che indirizza al wizard. Materializzarlo in silenzio farebbe partire
// coi default un progetto mai configurato, saltando l'inizializzazione.
//
// Se manca ANCHE il `.default` non c'è nulla da cui rigenerare: è un'installazione
// incompleta, e si esce con un box [CONFIG] invece di un errore criptico più
// avanti (o, peggio, di un avvio a metà).
function materializeCoreConfig(label, defaultPath, livePath) {
  try {
    const result = materializeFromDefault.sync(defaultPath, livePath);
    if (result.created) console.log(`[materialize] core: creato ${label} dal suo .default`);
  } catch (materializeError) {
    loadJson5.warnConfigError(`${label} (rigenerazione dal .default)`, materializeError);
    process.exit(1);
  }
}

// koaSession va materializzato QUI e non in startApp(): lo legge il montaggio dei
// priority middleware, poche righe più sotto, che gira a livello di modulo.
materializeCoreConfig(
  'core/priorityMiddlewares/koaSession.json5',
  path.join(__dirname, 'core/priorityMiddlewares/koaSession.default.json5'),
  path.join(__dirname, 'core/priorityMiddlewares/koaSession.json5'),
);

// ── Gate sulle chiavi di sessione ───────────────────────────────────────────
// Chiavi PUBBLICHE (i segnaposto CHANGE_ME_* spediti col progetto, o i quattro
// placeholder storici leggibili nella storia di git) → il CMS non parte. Le
// sessioni sono cookie firmati: chi conosce le chiavi forgia un cookie da
// amministratore senza password, quindi servire il sito con quelle chiavi
// significa non avere autenticazione affatto. Stessa scelta fail-closed già
// adottata per i box [CONFIG], [FATAL] e [ACCESS]: una configurazione di
// sicurezza non valida non ottiene un sito in funzione.
//
// Il controllo sta QUI, e non dov'era prima (in fondo a startApp(), dopo
// httpsManager.start()): là il server era già in ascolto da undici righe, quindi
// un gate fatale avrebbe accettato richieste — con cookie forgiabili — nel
// frattempo. Qui il file vivo esiste appena e nessuno l'ha ancora letto.
//
// Chiavi DEBOLI (corte ma non note) → box di avviso e il boot prosegue: quello è
// un giudizio euristico, e non si spegne un'installazione su un sospetto.
if (require('./core/sessionSecurity').checkSessionKeys(ital8Conf) === 'fatal') {
  process.exit(1);
}

// ── GATE: UNA SOLA ISTANZA PER CARTELLA (REVIEW.md → B7) ────────────────────
//
// ital8cms archivia i dati su FILE e non ha lock fra processi: la coda di
// `core/json5UpdateQueue.js` serializza, ma vive in memoria, quindi copre un
// processo solo. Due istanze sulla stessa cartella si sovrascrivono le modifiche
// a vicenda, in silenzio.
//
// I documenti raccomandano pm2, e `pm2 start index.js -i max` — che è il motivo
// per cui si usa pm2 — avvia N processi sulle stesse cartelle. Una riga di
// documentazione non ferma chi non la legge; questo gate sì, e dice cosa fare.
//
// Il lock è deliberatamente semplice (PID + radice del progetto): un PID morto è
// un lock orfano e si prende il posto da sé, perché un crash non deve richiedere
// un intervento manuale; una radice diversa significa file COPIATO, e succede
// davvero — i test d'integrazione copiano l'intero progetto in una tmpdir.
const singleProcessLock = require('./core/singleProcessLock');
const lockEsito = singleProcessLock.acquireSingleProcessLock({ projectRoot: __dirname });
if (!lockEsito.acquired) {
  singleProcessLock.warnAlreadyRunning(lockEsito.heldBy, lockEsito.lockPath);
  process.exit(1);
}

// Log discreto se la sezione admin è stata disabilitata via CLI (o a mano).
if (!ital8Conf.enableAdmin) {
  console.log('[cliBridge] sezione admin disattivata (enableAdmin=false)');
  // Si suggerisce la forma `npm run cli --` perché funziona sempre dalla root del
  // progetto; il binario `ital8cms-cli` esiste solo dopo un install/link globale.
  console.log('[cliBridge] per riattivare: npm run cli -- admin start');
  console.log('[cliBridge]   (oppure: ital8cms-cli admin start, se installato globalmente)');
}

const priorityMiddlewares = require('./core/priorityMiddlewares/priorityMiddlewares.js')(app, ital8Conf, { projectRoot: __dirname });
const router = priorityMiddlewares.router;
const maintenanceGate = priorityMiddlewares.maintenanceGate;
const reservedGate = priorityMiddlewares.reservedGate;
const sentinelGate = priorityMiddlewares.sentinelGate;

// Oggetto condiviso del plugin `idleWatch`, riempito in startApp() dopo il
// caricamento dei plugin. Vive a livello di MODULO per la stessa ragione di
// `sentinelGate`: la chiusura passata al cliBridge qui sotto viene creata prima
// che `pluginSys` esista (è un const dentro startApp), quindi non potrebbe
// vederlo. Resta `null` se il plugin non è installato, e il bridge risponde
// `plugin_unavailable` — che per chi decide un riavvio vale « nessuno può
// rispondere », non « via libera » né « rinvia ».
let idleWatchService = null;

// CLI control plane (unix socket) — avviato subito dopo i priority middlewares,
// indipendente dal server HTTP. Se il bind fallisce o cli.enabled=false
// il server prosegue senza canale CLI.
const cliBridge = require('./core/cliBridge');
const cliBridgeState = require('./core/cliBridge/stateFile');
cliBridge.start(ital8Conf, {
  projectRoot: __dirname,
  configPath: path.join(__dirname, 'ital8Config.json5'),
  statePath: cliBridgeState.DEFAULT_STATE_PATH,
  requestRestart: ({ reason, mode } = {}) => {
    console.log(`[cliBridge] richiesta di restart ricevuta (${reason}, mode=${mode})`);
    gracefulShutdown('CLI', { respawn: mode === 'self-respawn' });
  },
  setPublicState: (newState) => {
    if (maintenanceGate) maintenanceGate.setState(newState);
    console.log(`[cliBridge] public state → ${newState}`);
  },
  getPublicState: () => maintenanceGate ? maintenanceGate.getState() : 'running',
  setReservedState: (newState) => {
    if (reservedGate) reservedGate.setState(newState);
    console.log(`[cliBridge] reserved state → ${newState}`);
  },
  getReservedState: () => reservedGate ? reservedGate.getState() : 'running',
  setSentinelState: (newState) => {
    if (sentinelGate) sentinelGate.setState(newState);
    console.log(`[cliBridge] sentinel state → ${newState}`);
  },
  getSentinelState: () => sentinelGate ? sentinelGate.getState() : 'running',
  // Distinto dallo stato: un gate 'running' senza motore non sta filtrando nulla.
  hasSentinelEngine: () => sentinelGate ? sentinelGate.hasEngine() : false,
  // Verdetto « il sito è abbastanza quieto da riavviare la macchina adesso? »
  // (plugin `idleWatch`). Stesso schema di testSentinelRequest: il core nomina
  // un plugin opzionale e ne passa la funzione al bridge.
  //
  // Restituisce verdetto E misura in un giro solo: il verdetto serve a chi
  // decide (exit code), la misura a chi guarda (`idle --json` da un
  // monitoraggio). Sono due metodi distinti nel plugin di proposito, ma per il
  // chiamante una sola risposta.
  idleVerdict: () => {
    if (!idleWatchService || typeof idleWatchService.getVerdict !== 'function') return null;
    return { ...idleWatchService.getVerdict(), stats: idleWatchService.getStats() };
  },
  // Prova una richiesta contro le regole in vigore, senza inviarla davvero.
  // Passa dal gate perché è lui a possedere il motore.
  testSentinelRequest: (spec) => {
    const engine = sentinelGate ? sentinelGate.getEngine() : null;
    if (!engine || typeof engine.testRequest !== 'function') return null;
    return engine.testRequest(spec);
  },
}).catch((err) => {
  console.error('[cliBridge] errore inatteso durante l\'avvio:', err && err.message ? err.message : err);
});
//const priorityMiddlewares(app); // carico i imidlware che vanno impostati in ordine preciso di caricamento

// ── servers a livello di modulo: assegnato in startApp(), letto da gracefulShutdown() ──
let servers = [];

/**
 * Riferimento al sistema plugin, a livello di modulo.
 *
 * ⚠ PERCHÉ SERVE. `pluginSys` è una const locale di `startApp()`, mentre
 * `gracefulShutdown()` è una funzione di modulo: senza questo riferimento la
 * chiusura non potrebbe chiedere ai plugin di chiudersi. Stesso schema già usato
 * per `servers` e `idleWatchService`.
 *
 * Resta `null` finché il boot non arriva a crearlo: un errore fatale prima di
 * quel punto trova `null` e salta la chiusura dei plugin, che è corretto — non
 * ce n'è ancora nessuno caricato.
 *
 * @type {object|null}
 */
let pluginSysRef = null;

// L'INTERO boot vive in una funzione async: pluginSys.initialize() (caricamento dei
// plugin) è asincrono e index.js è CommonJS (niente top-level await). startApp() è
// invocata in fondo al file, dopo aver registrato gracefulShutdown e i signal handler;
// un suo fallimento → messaggio [BOOT] + exit 1.
async function startApp() {

  // ── Config vivo del core: adminConfig ──────────────────────────────────────
  // Gemello della materializzazione di koaSession fatta a livello di modulo (vedi
  // materializeCoreConfig): qui basta startApp() perché adminConfig.json5 viene
  // letto più tardi, da adminSystem.initialize(). Si materializza anche con
  // `enableAdmin: false`, così riattivare l'admin da CLI non richiede altro.
  materializeCoreConfig(
    'core/admin/adminConfig.json5',
    path.join(__dirname, 'core/admin/adminConfig.default.json5'),
    path.join(__dirname, 'core/admin/adminConfig.json5'),
  );

  // ── The live files of the plugins go to /data/<plugin>/ ─────────────────────
  // BEFORE creating the missing configs: seen from the new place, a userAccount.json5
  // that has not been moved yet is missing, and it would be born again, empty. And
  // after the single-instance lock, taken above: two processes never move the same
  // files. It never throws: if a move is impossible the CMS runs from the old place.
  // See core/relocatePluginData.js.
  const relocation = await relocatePluginData(__dirname);
  // Closed to the other users of the machine, and writable: it says what is not so.
  require('./core/storageWritabilityCheck').checkDataFolder(__dirname);

  // ── Materializzazione dei config di plugin/temi dai loro .default ──────────
  // Clone fresco o post-reset: i x.json5 vivi mancanti vengono rigenerati dai
  // rispettivi x.default.json5 PRIMA che pluginSys/themeSys leggano i config
  // (config-lifecycle §5). In sviluppo, con i vivi già presenti, è un no-op.
  // La stessa utility è richiamabile altrove (es. installazione di un nuovo
  // plugin/tema dalla GUI admin): per UN plugin/tema basta
  // materializeDirDefaults(cartella).
  for (const configRoot of ['plugins', 'themes']) {
    const summary = await materializeMissingConfigs(path.join(__dirname, configRoot));
    console.log(`[materialize] ${configRoot}: ${summary.created.length} creati, ${summary.skipped.length} presenti, ${summary.errors.length} errori`);
    if (summary.created.length) {
      console.log(`[materialize]   creati: ${summary.created.join(', ')}`);
    }
    for (const failure of summary.errors) {
      console.warn(`[materialize]   ⚠ ${failure.file}: ${failure.message}`);
    }
  }

  // ── Stato di installazione dei temi bundled ────────────────────────────────
  // I temi bundled (con themeConfig.default.json5) sono "installati per
  // definizione" ma il .default non porta `isInstalled` (stato runtime, come per
  // i descrittori dei plugin). Dopo la materializzazione, un vivo da clone fresco
  // ne è privo: questo step lo riempie con `isInstalled: 1` (solo se assente; i
  // temi clonati via themesInstall — senza .default — restano intatti a 0). È il
  // gemello, per i temi, della persistenza di `isInstalled` fatta da pluginSys.
  const themeInstallSummary = await ensureThemesInstalled(path.join(__dirname, 'themes'));
  if (themeInstallSummary.updated.length) {
    console.log(`[themeInstall] isInstalled:1 impostato su ${themeInstallSummary.updated.length} tema/i: ${themeInstallSummary.updated.map((u) => u.theme).join(', ')}`);
  }
  for (const failure of themeInstallSummary.errors) {
    console.warn(`[themeInstall]   ⚠ ${failure.theme}: ${failure.message}`);
  }

  // ── Migrazioni di configurazione (migrations/) ─────────────────────────────
  // Gira PRIMA della riconciliazione: dove esiste una migrazione dichiarata è LEI
  // ad avere la precedenza, perché sa fare anche rinomine, rimozioni e cambi di
  // valore; il merge additivo resta il fallback per i pacchetti che non ne hanno.
  // Di default è solo RILEVAMENTO passivo (box [MIGRATE]): l'esecuzione degli step
  // automatici richiede `migrations.autoApply: true`, perché un boot che modifica
  // i config in silenzio rende impossibile capire cosa è successo quando qualcosa
  // si rompe. Vedi docs/decisions/config-migrations.it.md.
  const migrationSummary = await reportPendingMigrations(__dirname, {
    autoApply: !!(ital8Conf.migrations && ital8Conf.migrations.autoApply),
  });

  // ── Drift di schemaVersion: riconcilia i config vivi col loro .default ──────
  // Se un .default ha una schemaVersion più recente del vivo (struttura evoluta),
  // aggiunge additivamente (in modo ricorsivo) le sole chiavi nuove — valori
  // esistenti intatti — e segnala con un box [SCHEMA]. In sviluppo (vivi
  // allineati) è un no-op silenzioso. È il fallback di migrations/: copre le
  // aggiunte, non rinomine/rimozioni/valori.
  // `plugins/` + `themes/` + i 3 core: tutti config vivi git-ignored, quindi la
  // riconciliazione additiva al boot non sporca il working tree.
  await reconcileSchemaVersions({
    containers: [path.join(__dirname, 'plugins'), path.join(__dirname, 'themes')],
    pairs: [
      { label: 'ital8Config.json5', defaultPath: path.join(__dirname, 'ital8Config.default.json5'), livePath: path.join(__dirname, 'ital8Config.json5') },
      { label: 'core/admin/adminConfig.json5', defaultPath: path.join(__dirname, 'core/admin/adminConfig.default.json5'), livePath: path.join(__dirname, 'core/admin/adminConfig.json5') },
      { label: 'core/priorityMiddlewares/koaSession.json5', defaultPath: path.join(__dirname, 'core/priorityMiddlewares/koaSession.default.json5'), livePath: path.join(__dirname, 'core/priorityMiddlewares/koaSession.json5') },
    ],
    // I config con una migrazione ancora da applicare NON vanno riconciliati: il
    // merge additivo allineerebbe schemaVersion e brucerebbe il trigger, facendo
    // perdere per sempre le rinomine/rimozioni dichiarate dalla migrazione.
    skipLivePaths: migrationSummary.protectedLivePaths,
  });

  const pluginSys = new ( require("./core/pluginSys") )(ital8Conf); // carico il sistema di plugin e passo la configurazione per whitelist
  pluginSysRef = pluginSys; // visibile a gracefulShutdown(), che vive fuori da questo scope

  // Superficie riservata: il route-wrap di pluginSys deve poter rispondere 404
  // (invece di 401/403) sulle rotte che le appartengono quando il gate e chiuso.
  // Iniettato PRIMA di initialize() cosi le rotte registrate lo trovano gia
  // disponibile. Vedi core/priorityMiddlewares/runtimeGate.js.
  pluginSys.setReservedGate(reservedGate);

  // Files in two places that could not be reconciled: until somebody settles it, the
  // plugin does not start (the [RELOCATE] box says how).
  pluginSys.setBlockedPlugins([...relocation.blocked.keys()]);

  // Carica/installa/aggiorna i plugin risolvendo le dipendenze. await: i lifecycle hook
  // dei plugin (loadPlugin/installPlugin/upgradePlugin) possono essere async → questo
  // elimina alla radice la classe di unhandledRejection da caricamento plugin.
  await pluginSys.initialize();

  // NB: la scrivibilità delle data dir dei plugin è verificata durante il
  // caricamento di ciascun plugin (gate graceful in pluginSys, via
  // getWritablePaths + core/storageWritabilityCheck.assertPluginWritableOrThrow):
  // un plugin con dir non scrivibile è saltato ('incomplete'), il boot prosegue.
  // Non serve un preflight fatale separato qui.

  // Inietta il callback di restart nel pluginSys: i plugin potranno chiamare
  // pluginSys.requestRestart({reason}) per richiedere un riavvio pulito di ital8cms
  // (es. dopo cambio tema). Riusa l'infrastruttura già esistente di gracefulShutdown
  // + selfRespawn/detectSupervisor del cliBridge.
  pluginSys.setRequestRestart(({ reason } = {}) => {
    console.log(`[restart] richiesta da plugin: ${reason || 'no-reason'}`);
    gracefulShutdown(reason || 'plugin-restart-request', { respawn: true });
  });

  // carico le rotte di tutti i plugin
  pluginSys.loadRoutes( router , `${ital8Conf.globalPrefix}/${ital8Conf.apiPrefix}`);// il secondo paramentro è il primo prefix

  // Passa al reserved gate l'indice dei path riservati appena raccolto: il gate
  // sta PRIMA del router e cosi puo chiuderli per path, intercettando anche il
  // 405 di allowedMethods() sul metodo sbagliato (che non passa dall'handler).
  if (reservedGate) {
    reservedGate.setReservedRoutePaths(pluginSys.getReservedRoutePaths());
  }

  // ── Sessions follow the accounts ───────────────────────────────────────────
  // Same scheme: the slot is already mounted, the auth plugin fills it. Without it
  // a demoted or deleted user would keep the old roles until the cookie expires.
  const sessionCheck = pluginSys.getSharedObject('adminUsers')?.revalidateSession;
  if (sessionCheck) {
    priorityMiddlewares.setSessionCheck(sessionCheck);
  } else {
    console.warn('[session] adminUsers non è attivo: chi è già collegato conserva i vecchi ruoli fino alla scadenza');
  }

  // ── Motore del filtro richieste nello slot pre-router ──────────────────────
  // Il gate è già montato (fra maintenance e reserved) ma è nato vuoto: i plugin
  // non esistevano ancora. Qui riceve il proprio motore, con lo stesso schema
  // usato sopra da setReservedRoutePaths.
  //
  // Se il plugin `sentinel` è presente e attivo ma lo slot resta vuoto, il sito
  // gira SENZA filtro in silenzio — inaccettabile per un plugin di sicurezza,
  // quindi lo si dice a voce alta. Non è fatale: sentinel non è essenziale, e un
  // sito senza filtro è un sito normale.
  if (sentinelGate) {
    const sentinelEngine = pluginSys.getSharedObject('sentinel');
    const engineInstalled = sentinelGate.setEngine(sentinelEngine);
    if (engineInstalled) {
      console.log(`[sentinel] motore installato nello slot pre-router (stato gate: ${sentinelGate.getState()})`);
    } else if (fs.existsSync(path.join(__dirname, 'plugins', 'sentinel'))) {
      warnSentinelEngineMissing(pluginSys.getPluginState('sentinel'));
    }
  }

  // Slot di `idleWatch` (dichiarato a livello di modulo sopra): da qui in avanti
  // il verbo `idle` del control plane ha qualcuno che gli risponde. Il plugin è
  // opzionale e NON essenziale: se manca, il sito è un sito normale — solo il
  // riavvio non presidiato non ha più un consulente, e il CLI lo dichiara.
  idleWatchService = pluginSys.getSharedObject('idleWatch');
  if (idleWatchService && typeof idleWatchService.getVerdict === 'function') {
    console.log('[idleWatch] verdetto disponibile sul control plane (ital8cms-cli idle)');
  }

  const getObjectsToShareInWebPages = pluginSys.getObjectsToShareInWebPages();

  // Ottieni le funzioni globali da esportare nei template EJS
  // Queste funzioni saranno disponibili direttamente nei template senza dover accedere a passData.plugin.{pluginName}
  // IMPORTANTE: Le versioni locali (passData.plugin.{pluginName}.{function}) rimangono SEMPRE disponibili
  const globalFunctions = pluginSys.getGlobalFunctions();

  // adesso faccio in modo di caricare tutti i vari midlware dei vari pugin
  const middlewaresToLoad = pluginSys.getMiddlewaresToLoad();// questi midlware andranno caricati nell'app koa.js const app = new koa();
  middlewaresToLoad.forEach( (midlwareFn) => {
    const middlewareArrey = midlwareFn(app);// questa funzione restituirà un array i midlware che poi dovranno essere agiunti singolarmente , ogni plugin quindi restituirà il suo array di midlway da aggiungere
    middlewareArrey.forEach( (middleware) =>{
      app.use(  middleware );
    });
  });
  //console.log( "--------app.middleware ----------" , app.middleware);// visualizza quali midlware sono caricati 
  //console.log( 'getObjectsToShareInWebPages', getObjectsToShareInWebPages);

  // carico il themesys (passo anche pluginSys per il controllo delle dipendenze)
  const themeSys = new ( require('./core/themeSys') ) ( ital8Conf, pluginSys );

  // Imposta il riferimento a themeSys in pluginSys per permettere ai plugin di accedervi
  pluginSys.setThemeSys(themeSys);

  // Inizializza Admin System (se abilitato)
  let adminSystem = null;
  if (ital8Conf.enableAdmin) {
    const AdminSystem = require('./core/admin/adminSystem');
    adminSystem = new AdminSystem(themeSys, ital8Conf);

    // Collega PluginSys ad AdminSystem (evita dipendenza circolare)
    adminSystem.setPluginSys(pluginSys);
    pluginSys.setAdminSystem(adminSystem);

    // Inizializza admin (processa plugin admin, crea symlink, carica servizi)
    adminSystem.initialize();

    console.log('✓ Admin System initialized');
  }

  // Inizializza Plugin Pages System (gestione pagine pubbliche plugin)
  const PluginPagesSystem = require('./core/pluginPagesSystem');
  const pluginPagesSystem = new PluginPagesSystem(pluginSys);
  pluginPagesSystem.initialize();
  console.log('✓ Plugin Pages System initialized');

  // apiPrefix/adminPrefix as the PAGES see them: globalPrefix included, no leading
  // slash ("cms/api"). Every template, also in third-party plugins, already writes
  // `/<%= passData.apiPrefix %>/…`, so the address is right without touching them.
  const pagePrefix = (prefix) => `${ital8Conf.globalPrefix || ''}/${prefix}`.slice(1);

  // Funzione per creare wrapper themeSys con metodi già bound a passData
  function createThemeSysWrapper(themeSys, passData) {
    return {
      // Metodi esistenti (manteniamo compatibilità)
      getThemePartPath: (partName) => themeSys.getThemePartPath(partName, passData),
      getThemeResourceUrl: (resourcePath) => themeSys.getThemeResourceUrl(resourcePath, passData),
      resolvePluginTemplatePath: (pluginName, endpointName, defaultPath, templateFile) =>
        themeSys.resolvePluginTemplatePath(pluginName, endpointName, defaultPath, templateFile, passData.isAdminContext),

      // NUOVI metodi injection (NO parametri - già bound a passData)
      injectPluginCss: () => themeSys.injectPluginCss(passData),
      injectPluginJs: () => themeSys.injectPluginJs(passData),
      injectPluginHtmlBefore: () => themeSys.injectPluginHtmlBefore(passData),
      injectPluginHtmlAfter: () => themeSys.injectPluginHtmlAfter(passData),

      // Accesso all'istanza originale per casi avanzati
      _instance: themeSys
    };
  }

  // Static server per le risorse del tema pubblico
  // Le risorse sono accessibili tramite /{publicThemeResourcesPrefix}/css/, /{publicThemeResourcesPrefix}/js/, ecc.
  // Configurazione cache controllata da browserCacheEnabled e browserCacheMaxAge in ital8Config.json5
  app.use(
    koaClassicServer(
      path.join(__dirname, 'themes', ital8Conf.activeTheme, 'themeResources'),
      {
        urlPrefix: `${ital8Conf.globalPrefix}/${ital8Conf.publicThemeResourcesPrefix}`,
        urlsReserved: [`${ital8Conf.globalPrefix}/${ital8Conf.adminPrefix}`, `${ital8Conf.globalPrefix}/${ital8Conf.apiPrefix}`, `${ital8Conf.globalPrefix}/${ital8Conf.viewsPrefix}`, `${ital8Conf.globalPrefix}/${ital8Conf.adminThemeResourcesPrefix}`, `${ital8Conf.globalPrefix}/${ital8Conf.pluginPagesPrefix}`], // '/admin','/api','/views','/admin-theme-resources','/pluginPages' -> questi sarebbero i percorsi di default pero adesso sono configurabili
        dirListing: { enabled: false },
        browserCacheEnabled: ital8Conf.browserCacheEnabled,
        browserCacheMaxAge: ital8Conf.browserCacheMaxAge,
      }
    )
  );
  console.log(`[themeSys] Risorse del tema pubblico servite da ${ital8Conf.globalPrefix}/${ital8Conf.publicThemeResourcesPrefix}/ -> themes/${ital8Conf.activeTheme}/themeResources/`);

  // koa classic server
  app.use(
    koaClassicServer(
      __dirname + `${ital8Conf.wwwPath}`,
      (opt = {
        index: ital8Conf.indexFiles.wwwPath,
        urlPrefix: `${ital8Conf.globalPrefix}`,
        // Elenco automatico di una directory senza file indice. Richiede
        // koa-classic-server >= 5.2.0: fino alla 5.1.0 la ricerca del file indice
        // viveva DENTRO il ramo `if (options.dirListing.enabled)`, quindi spegnere
        // l'elenco faceva rispondere 404 anche alla radice del sito con
        // `index: ["index.ejs"]` configurato e il file presente. Corretto nel modulo
        // (mantenuto dal team) invece di essere aggirato qui.
        //
        // Assente → SPENTO, coerente col default del config: una chiave di sicurezza
        // non deve accendersi per omissione. Solo un `true` esplicito accende.
        dirListing: { enabled: ital8Conf.dirListing?.wwwPath === true },
        // urlsReserved è RELATIVO a urlPrefix: koa-classic-server toglie prima urlPrefix
        // dalla richiesta, poi confronta il PRIMO segmento rimanente con questi valori.
        // Quindi NON includere globalPrefix qui (urlPrefix lo contiene già): se i reserved
        // fossero assoluti (es. "/<globalPrefix>/admin") il match fallirebbe e i sottopath
        // riservati (admin, pluginPages, ...) non verrebbero ceduti → 404 sotto globalPrefix.
        urlsReserved: [`/${ital8Conf.adminPrefix}`, `/${ital8Conf.apiPrefix}`, `/${ital8Conf.viewsPrefix}`, `/${ital8Conf.publicThemeResourcesPrefix}`, `/${ital8Conf.adminThemeResourcesPrefix}`, `/${ital8Conf.pluginPagesPrefix}`], // '/admin','/api','/views','/public-theme-resources','/admin-theme-resources','/pluginPages'
        browserCacheEnabled: ital8Conf.browserCacheEnabled,
        browserCacheMaxAge: ital8Conf.browserCacheMaxAge,
        hideExtension: ital8Conf.hideExtension.wwwPath.enabled ? { ext: ital8Conf.hideExtension.wwwPath.ext } : undefined,
        template: {
          render: async (ctx, next, filePath) => {
            // Crea passData base
            const passData = {
              isAdminContext: false, // Flag per distinguere contesto pubblico da admin
              demo: !!ital8Conf.demo, // Flag profilo demo (per badge/template); puramente segnaletico
              // Superficie riservata chiusa (CLI: `reserved stop`). Serve a temi e
              // navbar per NON stampare voci verso l'area riservata: senza questo
              // flag un link "Area riservata" cablato in un tema porterebbe a 404.
              reservedClosed: reservedGate ? reservedGate.isClosed() : false,
              globalPrefix: ital8Conf.globalPrefix,// prefisso globale per costruire URL corretti
              apiPrefix: pagePrefix(ital8Conf.apiPrefix),// questo potrà essere usato all'interno della pagine web per poter richiamare in modo corretto e flessibile le api ad esempio dei vari plugin
              //adminPrefix: ital8Conf.adminPrefix,//ATTENZIONE PER NESSUN MOTIVO DOVRÀ ESSERE PASSATO adminPrefix nelle pagine web non di amministrazione per non svelare ad utenti potenzialmente pericolosi la locazion della sezione di admin
              pluginSys: pluginSys, // sistema dei plugin
              plugin: getObjectsToShareInWebPages,// quicondivo gli ogetti publidi dei plugin
              adminSystem: adminSystem, // Admin System (disponibile anche in pagine pubbliche per servizi come auth)
              //baseThemePath: `${ital8Conf.baseThemePath}` ,OLD -> mi sa che non serve più// default -> "../themes/default" -->baseThemePath contiene il percorso di base del tema corrente
              filePath: filePath,
              href: ctx.href,
              query: ctx.query,
              ctx: ctx,// DA MIGLIORARE PER LA SICUREZZA
              //session: ctx.session || undefined, // DA MIGLIORARE qusta variabile serve al  Plugin adminUsers per gestire la visualizazione dele sessioni nell'hook page
            };

            // Aggiungi wrapper themeSys con metodi bound
            passData.themeSys = createThemeSysWrapper(themeSys, passData);

            try {
              ctx.body = await ejs.renderFile(filePath, {
                passData: passData,
                // Espandi le funzioni globali (es. __() per i18n)
                // IMPORTANTE: Le versioni locali (passData.plugin.simpleI18n.__) rimangono disponibili
                ...globalFunctions
              });
            } catch (accessErr) {
              // La guardia dei template di adminAccessControl lancia AccessDeniedError per
              // FERMARE il rendering: prima faceva ctx.redirect() e poi return, ma quel
              // return esce dalla funzione e non dal template, quindi l'EJS proseguiva e
              // l'assegnazione del corpo avveniva comunque — un 302 con la pagina
              // protetta dentro (REVIEW.md → A6). Il redirect è già impostato dalla
              // guardia: qui basta NON assegnare ctx.body.
              if (!(accessErr instanceof AccessDeniedError)) throw accessErr;
            }
          },
          ext: ["ejs", "EJS"], // Koa v3: sintassi moderna array literals
        },
      })
    )
  );

  // Static server per le pagine pubbliche dei plugin (/pluginPages/)
  const pluginPagesPrefix = ital8Conf.pluginPagesPrefix || 'pluginPages';
  app.use(
    koaClassicServer(
      pluginPagesSystem.getPluginPagesDirectory(),
      {
        index: ital8Conf.indexFiles.pluginPagesPrefix,
        urlPrefix: `${ital8Conf.globalPrefix}/${pluginPagesPrefix}`,
        urlsReserved: [`${ital8Conf.globalPrefix}/${ital8Conf.adminPrefix}`, `${ital8Conf.globalPrefix}/${ital8Conf.apiPrefix}`, `${ital8Conf.globalPrefix}/${ital8Conf.viewsPrefix}`, `${ital8Conf.globalPrefix}/${ital8Conf.publicThemeResourcesPrefix}`, `${ital8Conf.globalPrefix}/${ital8Conf.adminThemeResourcesPrefix}`],
        dirListing: { enabled: false },
        browserCacheEnabled: ital8Conf.browserCacheEnabled,
        browserCacheMaxAge: ital8Conf.browserCacheMaxAge,
        hideExtension: ital8Conf.hideExtension.pluginPagesPrefix.enabled ? { ext: ital8Conf.hideExtension.pluginPagesPrefix.ext } : undefined,
        template: {
          render: async (ctx, next, filePath) => {
            // Crea passData base per plugin pages
            const passData = {
              isAdminContext: false,
              demo: !!ital8Conf.demo, // Flag profilo demo (per badge/template); puramente segnaletico
              // Superficie riservata chiusa (CLI: `reserved stop`). Serve a temi e
              // navbar per NON stampare voci verso l'area riservata: senza questo
              // flag un link "Area riservata" cablato in un tema porterebbe a 404.
              reservedClosed: reservedGate ? reservedGate.isClosed() : false,
              globalPrefix: ital8Conf.globalPrefix,
              apiPrefix: pagePrefix(ital8Conf.apiPrefix),
              pluginSys: pluginSys,
              plugin: getObjectsToShareInWebPages,
              adminSystem: adminSystem,
              filePath: filePath,
              href: ctx.href,
              query: ctx.query,
              ctx: ctx,
            };

            // Aggiungi wrapper themeSys con metodi bound
            passData.themeSys = createThemeSysWrapper(themeSys, passData);

            try {
              ctx.body = await ejs.renderFile(filePath, {
                passData: passData,
                ...globalFunctions
              });
            } catch (accessErr) {
              // La guardia dei template di adminAccessControl lancia AccessDeniedError per
              // FERMARE il rendering: prima faceva ctx.redirect() e poi return, ma quel
              // return esce dalla funzione e non dal template, quindi l'EJS proseguiva e
              // l'assegnazione del corpo avveniva comunque — un 302 con la pagina
              // protetta dentro (REVIEW.md → A6). Il redirect è già impostato dalla
              // guardia: qui basta NON assegnare ctx.body.
              if (!(accessErr instanceof AccessDeniedError)) throw accessErr;
            }
          },
          ext: ["ejs", "EJS"],
        },
      }
    )
  );
  console.log(`[PluginPagesSystem] Plugin pages servite da ${ital8Conf.globalPrefix}/${pluginPagesPrefix}/ -> ${pluginPagesSystem.getPluginPagesDirectory()}`);

  //START ADESSO CARICO LA PARTE DI ADMIN SE RICHIESTA
  if(ital8Conf.enableAdmin){// SE LA SEZIONE DI ADMIN È ABBILITATA

    // Static server per le risorse del tema admin
    // Le risorse sono accessibili tramite /{adminThemeResourcesPrefix}/css/, /{adminThemeResourcesPrefix}/js/, ecc.
    // Configurazione cache controllata da browserCacheEnabled e browserCacheMaxAge in ital8Config.json5
    app.use(
      koaClassicServer(
        path.join(__dirname, 'themes', ital8Conf.adminActiveTheme, 'themeResources'),
        {
          urlPrefix: `${ital8Conf.globalPrefix}/${ital8Conf.adminThemeResourcesPrefix}`,
          urlsReserved: [`${ital8Conf.globalPrefix}/${ital8Conf.adminPrefix}`, `${ital8Conf.globalPrefix}/${ital8Conf.apiPrefix}`, `${ital8Conf.globalPrefix}/${ital8Conf.viewsPrefix}`, `${ital8Conf.globalPrefix}/${ital8Conf.publicThemeResourcesPrefix}`], // '/admin','/api','/views','/public-theme-resources','/admin-theme-resources' -> questi sarebbero i percorsi di default pero adesso sono configurabili
          dirListing: { enabled: false },
          browserCacheEnabled: ital8Conf.browserCacheEnabled,
          browserCacheMaxAge: ital8Conf.browserCacheMaxAge,
        }
      )
    );
    console.log(`[themeSys] Risorse del tema admin servite da ${ital8Conf.globalPrefix}/${ital8Conf.adminThemeResourcesPrefix}/ -> themes/${ital8Conf.adminActiveTheme}/themeResources/`);

    // Static server per le pagine admin complete
    app.use(
      koaClassicServer(
        path.join(__dirname, 'core', 'admin', 'webPages'),// punto alla cartella delle pagine di admin
        (opt = {
          index: ital8Conf.indexFiles.adminPrefix,
          urlPrefix: `${ital8Conf.globalPrefix}/${ital8Conf.adminPrefix}`,
          dirListing: { enabled: true },
          urlsReserved: [`${ital8Conf.globalPrefix}/${ital8Conf.apiPrefix}`, `${ital8Conf.globalPrefix}/${ital8Conf.viewsPrefix}`, `${ital8Conf.globalPrefix}/${ital8Conf.publicThemeResourcesPrefix}`, `${ital8Conf.globalPrefix}/${ital8Conf.adminThemeResourcesPrefix}`], // '/api','/views','/public-theme-resources','/admin-theme-resources' -> questi sarebbero i percorsi di default pero adesso sono configurabili
          browserCacheEnabled: ital8Conf.browserCacheEnabled,
          browserCacheMaxAge: ital8Conf.browserCacheMaxAge,
          hideExtension: ital8Conf.hideExtension.adminPrefix.enabled ? { ext: ital8Conf.hideExtension.adminPrefix.ext } : undefined,
          template: {
            render: async (ctx, next, filePath) => {
              // Crea passData base per admin
              const passData = {
                isAdminContext: true, // Flag per distinguere contesto admin da pubblico
                demo: !!ital8Conf.demo, // Flag profilo demo (per badge/template); puramente segnaletico
              // Superficie riservata chiusa (CLI: `reserved stop`). Serve a temi e
              // navbar per NON stampare voci verso l'area riservata: senza questo
              // flag un link "Area riservata" cablato in un tema porterebbe a 404.
              reservedClosed: reservedGate ? reservedGate.isClosed() : false,
                globalPrefix: ital8Conf.globalPrefix,// prefisso globale per costruire URL corretti
                apiPrefix: pagePrefix(ital8Conf.apiPrefix),// questo potrà essere usato all'interno della pagine web per poter richiamare in modo corretto e flessibile le api ad esempio dei vari plugin
                adminPrefix: pagePrefix(ital8Conf.adminPrefix),// questo potrà essere usato all'interno della pagine web per poter richiamamare correttamente le pagine di admin con il corretto prefix
                pluginSys: pluginSys, // sistema dei plugin
                plugin: getObjectsToShareInWebPages,// quicondivo gli ogetti publidi dei plugin
                adminSystem: adminSystem, // Admin System con menu dinamico e servizi
                //baseThemePath: `${ital8Conf.baseThemePath}` ,OLD -> mi sa che non serve più// default -> "../themes/default" -->baseThemePath contiene il percorso di base del tema corrente
                filePath: filePath,
                href: ctx.href,
                query: ctx.query,
                ctx: ctx,// DA MIGLIORARE PER LA SICUREZZA
                //session: ctx.session || undefined, // DA MIGLIORARE qusta variabile serve al  Plugin adminUsers per gestire la visualizazione dele sessioni nell'hook page
              };

              // Aggiungi wrapper themeSys con metodi bound
              passData.themeSys = createThemeSysWrapper(themeSys, passData);

              try {
                ctx.body = await ejs.renderFile(filePath, {
                  passData: passData,
                  // Espandi le funzioni globali (es. __() per i18n)
                  // IMPORTANTE: Le versioni locali (passData.plugin.simpleI18n.__) rimangono disponibili
                  ...globalFunctions
                });
              } catch (accessErr) {
                // La guardia dei template di adminAccessControl lancia AccessDeniedError per
                // FERMARE il rendering: prima faceva ctx.redirect() e poi return, ma quel
                // return esce dalla funzione e non dal template, quindi l'EJS proseguiva e
                // l'assegnazione del corpo avveniva comunque — un 302 con la pagina
                // protetta dentro (REVIEW.md → A6). Il redirect è già impostato dalla
                // guardia: qui basta NON assegnare ctx.body.
                if (!(accessErr instanceof AccessDeniedError)) throw accessErr;
              }
            },
            ext: ["ejs", "EJS"], // Koa v3: sintassi moderna array literals
          },
        })
      )
    );

  }
  //END ADESSO CARICO LA PARTE DI ADMIN SE RICHIESTA 



  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // START HTTP/HTTPS SERVER SETUP
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  // Logica di avvio server in base alla configurazione ital8Conf.https.
  //
  // Scenari gestiti:
  //   1. https.enabled = false          → HTTP puro su httpPort
  //   2. https.enabled = true (ok cert) → HTTPS su https.port
  //       + AutoRedirectHttpPortToHttpsPort = true  → HTTP su httpPort redirige 301 a HTTPS
  //       + AutoRedirectHttpPortToHttpsPort = false → HTTP su httpPort serve l'app completa
  //   3. https.enabled = true (cert KO) → console.error + fallback a HTTP puro su httpPort
  // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  servers = httpsManager.start(app, router, ital8Conf);
  serversStarted = true; // da ora gracefulShutdown può chiudere ordinatamente i server

  // Avviso profilo demo (puramente segnaletico): emesso dopo l'avvio dei server.
  // Caricato solo quando demo === true → footprint zero in produzione.
  if (ital8Conf.demo) {
    require('./core/demoNotice').printDemoBootWarning();
  }

  // NB: il controllo sulle chiavi di sessione NON sta più qui. È diventato un
  // gate a livello di modulo, prima del montaggio dei priority middleware: qui
  // i server sono già in ascolto, quindi era troppo tardi per poter rifiutare.

}// END startApp()

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// END HTTP/HTTPS SERVER SETUP
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// GRACEFUL SHUTDOWN
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Chiude ordinatamente i server HTTP/HTTPS quando il processo riceve SIGINT o SIGTERM.
// Se la chiusura non avviene entro shutdownTimeout (configurabile in ital8Config.json5),
// il processo viene terminato forzatamente con process.exit(1).
//
// TODO: In futuro valutare l'aggiunta di una fase di cleanup dei plugin
//       (flush dati, chiusura connessioni DB, ecc.) prima della chiusura dei server.
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const shutdownTimeout = ital8Conf.shutdownTimeout || 10000;
let shuttingDown = false;
const { selfRespawn } = require('./core/cliBridge/respawn');

function gracefulShutdown(signal, opts = {}) {
  if (shuttingDown) return;
  shuttingDown = true;
  const respawn = opts.respawn === true;
  // Codice di uscita per la chiusura "riuscita": default 0 (shutdown normale);
  // la rete di sicurezza (processSafetyNet) passa 1 (chiusura post errore fatale).
  const normalExitCode = typeof opts.exitCode === 'number' ? opts.exitCode : 0;
  console.log(`[Shutdown] ${signal} ricevuto, chiusura server in corso${respawn ? ' (con self-respawn)' : ''}...`);

  // Il lock va rilasciato PRIMA di tutto il resto: se la chiusura si impianta su
  // un server che non si chiude, il lock non deve restare a bloccare il riavvio
  // successivo (REVIEW.md → B7). Lo si rilascia solo se è ancora nostro.
  singleProcessLock.releaseSingleProcessLock({ projectRoot: __dirname });

  // Chiusura del CLI bridge in parallelo con i server HTTP/HTTPS (non blocca).
  cliBridge.stop().catch((err) => {
    console.warn('[cliBridge] errore in stop:', err && err.message ? err.message : err);
  });

  /**
   * Chiude i plugin e POI esce.
   *
   * ⚠ PERCHÉ I PLUGIN SI CHIUDONO DOPO I SERVER, e non prima. Chiudendo prima i
   * server si smette di accettare richieste nuove, quindi nessuno può cominciare
   * una scrittura mentre i plugin salvano; `server.close()` attende da sé le
   * richieste già in corso, che possono ancora scrivere. Invertire l'ordine
   * lascerebbe i plugin chiusi mentre il sito risponde ancora.
   *
   * ⚠ VALE ANCHE PER IL RESPAWN (decisione del maintainer): l'istanza nuova parte
   * subito dopo, e senza questa attesa troverebbe file scritti a metà.
   *
   * Fail-soft: un errore qui non deve impedire l'uscita. Il processo deve
   * spegnersi comunque — un servizio che non risponde al segnale viene ucciso dal
   * supervisore, cioè proprio l'interruzione brutale che tutto questo evita.
   *
   * @param {number} exitCode
   */
  const closePluginsThenFinalize = (exitCode) => {
    if (!pluginSysRef || typeof pluginSysRef.shutdownPlugins !== 'function') {
      // Errore fatale prima che il sistema plugin esista: non c'è nulla da chiudere.
      clearTimeout(forceExit);
      finalize(exitCode);
      return;
    }
    pluginSysRef.shutdownPlugins({ timeoutMs: shutdownTimeout, reason: signal })
      .then((esito) => {
        if (esito.closed.length > 0) {
          console.log(`[Shutdown] Plugin chiusi: ${esito.closed.join(', ')}`);
        }
        if (esito.failed.length > 0) {
          console.warn(`[Shutdown] Plugin con errori in chiusura: ${esito.failed.map((f) => f.plugin).join(', ')}`);
        }
      })
      .catch((err) => {
        console.warn('[Shutdown] Errore nella chiusura dei plugin:', err && err.message ? err.message : err);
      })
      .finally(() => {
        // ⚠ SOLO ORA si disarma la rete di sicurezza. La prima stesura la
        // cancellava PRIMA di chiamare questa funzione, e il commento dichiarava
        // che restava « la rete di ultima istanza »: non era vero. Misurato — con
        // i plugin appesi e l'event loop vuoto, il processo usciva in 0,03 s con
        // codice 0 senza mai eseguire `finalize()`: exit 0 su un crash, e nessun
        // respawn dove era richiesto.
        clearTimeout(forceExit);
        finalize(exitCode);
      });
  };

  // ⚠ Una volta sola. Il `forceExit` resta armato durante l'attesa dei plugin, e
  // se scatta chiama `finalize(1)` mentre la chiusura è ancora in corso: quando
  // poi i plugin finiscono, il `finally` chiamerebbe `finalize` una seconda volta.
  // Con `process.exit()` vince la prima, ma nel RESPAWN un secondo `selfRespawn()`
  // avvierebbe due processi.
  let finalized = false;

  const finalize = (exitCode) => {
    if (finalized) return;
    finalized = true;
    if (respawn) {
      selfRespawn();
      return; // selfRespawn schedula il process.exit
    }
    process.exit(exitCode);
  };

  // ⚠ Il forceExit è la rete di ultima istanza e resta ARMATO per tutta la
  // chiusura — server E plugin — perché `shutdownTimeout` è UN numero solo
  // (decisione del maintainer): a disarmarlo è `closePluginsThenFinalize` quando
  // ha finito, non i callback dei server. Chiama `finalize` diretto, non
  // `closePluginsThenFinalize`: se siamo qui qualcosa non si è chiuso, e
  // aggiungere un'altra attesa sarebbe il contrario di una chiusura forzata.
  const forceExit = setTimeout(() => {
    console.log('[Shutdown] Timeout raggiunto (' + shutdownTimeout + 'ms), chiusura forzata');
    finalize(1);
  }, shutdownTimeout);
  forceExit.unref();

  let closed = 0;
  const total = servers.length;

  if (total === 0) {
    console.log('[Shutdown] Nessun server attivo, chiudo i plugin');
    // Il forceExit NON si cancella qui: resta armato a coprire l'attesa dei
    // plugin, e lo disarma `closePluginsThenFinalize` quando ha finito.
    closePluginsThenFinalize(normalExitCode);
    return;
  }

  for (const server of servers) {
    server.close(() => {
      closed++;
      if (closed >= total) {
        console.log('[Shutdown] Tutti i server chiusi correttamente');
        // Come sopra: il forceExit copre anche la chiusura dei plugin.
        closePluginsThenFinalize(normalExitCode);
      }
    });
  }
}

process.on('SIGINT',  () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// AVVIO APPLICAZIONE
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// startApp() è async: un fallimento durante il boot diventa un rigetto, qui catturato
// per un messaggio [BOOT] chiaro + exit 1. (La rete processSafetyNet fa comunque da
// backstop per uncaughtException/unhandledRejection non previsti.)
startApp().catch((err) => {
  console.error('[BOOT] Avvio fallito:', (err && err.stack) ? err.stack : err);
  process.exit(1);
});