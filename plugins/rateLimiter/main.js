/**
 * rateLimiter — Plugin di rate limiting / anti brute-force.
 *
 * LIVELLO 1 (questo file): GUARD via oggetto condiviso.
 *   I plugin che servono rotte sensibili (es. adminUsers per il login) tirano
 *   on-demand l'oggetto condiviso e invocano il guard dentro l'handler:
 *
 *     const rl = pluginSys.getSharedObject('rateLimiter');
 *     if (rl && rl.checkCtx(ctx, 'adminLogin').blocked) { ...nega... }
 *     rl?.recordFailureCtx(ctx, 'adminLogin');   // tentativo fallito
 *     rl?.recordSuccessCtx(ctx, 'adminLogin');   // tentativo riuscito
 *
 *   La chiave di rate limit è (IP + ruleName). Le policy stanno in
 *   protectedRoutes.json5, con default in pluginConfig.json5 → custom.defaults.
 *
 * MOTIVAZIONE ARCHITETTURALE:
 *   I middleware dei plugin vengono montati DOPO il router (vedi index.js), per
 *   cui non possono pre-bloccare una rotta API già matchata come POST /login.
 *   Il blocco va quindi invocato DENTRO l'handler, tramite l'oggetto condiviso.
 *
 * LIVELLO 2: middleware di enforcement sulle pagine fall-through (getMiddlewareToAdd),
 *   che legge le impostazioni di enforcement da `custom` in modo LIVE.
 *
 * API per il plugin admin (adminRateLimiter): l'oggetto condiviso espone azioni
 *   live (releaseBlock/releaseAllForClient/banClient), dati (getStats/
 *   getRecentAttempts/getConfig), validazione (validateRules/validateConfig) e
 *   hot-reload (reloadRules/reloadConfig). Vedi EXPLAIN.md.
 */

'use strict';

const path = require('path');
const loadJson5 = require('../../core/loadJson5');
const getPluginDataFolder = require('../../core/pluginDataFolder');
const createConfigStore = require('../../core/configStore');
const logger = require('../../core/logger');
const PatternMatcher = require('../../core/patternMatcher');

const RateLimitEngine = require('./lib/rateLimitEngine');
const StateStore = require('./lib/stateStore');
const AttemptLog = require('./lib/attemptLog');
const { resolveClientId, isSharedAddress, normalizeIpForKey } = require('./lib/keyResolver');
const { validate } = require('./lib/configValidator');
const { resolvePathZones, resolvePatternList, pathWithoutPrefix, pathWithPrefix } = require('../../core/pathZoneResolver');
const { isLocalAddress } = require('../../core/resolveClientIp');

const LOG_PREFIX = 'rateLimiter';

const ital8Conf = loadJson5(path.join(__dirname, '../../ital8Config.json5'));
const isDebugMode = ital8Conf.debugMode >= 1;

// globalPrefix: il prefisso di deploy che precede tutte le zone. NON è una zona,
// quindi i pattern si scrivono senza — e qui va TOLTO dal path prima del match.
const globalPrefix = ital8Conf.globalPrefix || '';

// La mappa delle zone, costruita una volta: i prefissi vengono dal config globale
// e non cambiano a caldo (cambiarli richiede un riavvio comunque).
const zoneMap = resolvePathZones(ital8Conf);

let dataFolder = null;   // where the live files are (core/pluginDataFolder.js)
let custom = null; // pluginConfig.custom
let cachedRules = null; // Map<string, object> ruleName → override
let lastReadRules = new Map(); // the last ones that could be read
let engine = null;
let stateStore = null;
let attemptLog = null;
let sweepTimer = null;
let proxyNoticed = false; // see noticeProxy()

/** The key of whoever is asking. `custom` is read at every call: it may have been saved. */
const keyFrom = (ctx) => resolveClientId(ctx, custom);

// Headers that a browser never sends and a proxy does.
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'x-real-ip', 'forwarded', 'via'];

/**
 * Says, once, that every visitor looks like the same one. Which proxies to believe is for
 * the administrator to say (`trustProxy`): anybody can write those headers.
 */
function noticeProxy(ctx) {
  if (proxyNoticed || !isSharedAddress(ctx, custom)) return;
  const header = PROXY_HEADERS.find((name) => ctx.headers && ctx.headers[name] !== undefined);
  if (!header && custom.trustProxy !== true) return;
  proxyNoticed = true;
  logger.warn(LOG_PREFIX, custom.trustProxy === true
    ? `trustProxy è acceso, ma le richieste arrivano da ${ctx.ip} senza un X-Forwarded-For utilizzabile: per il CMS i `
      + 'visitatori hanno tutti lo stesso indirizzo. Controlla che il proxy lo scriva, e trustedProxyCount.'
    : `le richieste arrivano da un proxy (${ctx.ip}, header ${header}) ma trustProxy è spento: per il CMS i visitatori hanno `
      + 'tutti lo stesso indirizzo, e chi sbaglia la password più volte ferma l\'accesso a tutti per qualche minuto. '
      + 'Accendi trustProxy → docs/https.it.md, « Dopo aver messo il proxy ».');
}

// Attempts let through by checkCtx/guardCtx and not judged yet: ctx → rule name → end().
const openAttempts = new WeakMap();

/**
 * The verdict for one attempt. If it goes through, it is counted as open until its outcome
 * is recorded, or until its response ends (a handler that throws, a visitor who leaves).
 */
function admit(ctx, ruleName) {
  noticeProxy(ctx);
  const clientKey = keyFrom(ctx);
  const verdict = engine.check(clientKey, ruleName);
  if (verdict.blocked || !ctx.res || typeof ctx.res.once !== 'function') return verdict;

  if (!openAttempts.has(ctx)) openAttempts.set(ctx, new Map());
  const ofThisRequest = openAttempts.get(ctx);
  if (ofThisRequest.has(ruleName)) return verdict; // asked twice: it is one attempt
  const end = engine.holdAttempt(clientKey, ruleName);
  if (!end) return { blocked: true, tier: 'none', retryAfterSeconds: 1 };
  ofThisRequest.set(ruleName, end);
  ctx.res.once('close', end);
  return verdict;
}

/** The outcome of the attempt is known: whoever records it counts from here. */
function endAttempt(ctx, ruleName) {
  const end = openAttempts.has(ctx) && openAttempts.get(ctx).get(ruleName);
  if (end) end();
}

/**
 * Carica le regole da protectedRoutes.json5 in una Map ruleName → override.
 * In debug rilegge ad ogni chiamata (modifiche immediate); in produzione cache.
 */
function loadRules() {
  if (!isDebugMode && cachedRules) {
    return cachedRules;
  }
  const map = new Map();
  try {
    const data = loadJson5(path.join(dataFolder, 'protectedRoutes.json5'));
    const rules = Array.isArray(data.rules) ? data.rules : [];
    for (const rule of rules) {
      if (rule && typeof rule.name === 'string' && !map.has(rule.name)) {
        map.set(rule.name, rule);
      }
    }
    lastReadRules = map;
  } catch (err) {
    // Un file illeggibile non spegne le regole in vigore: basterebbe un errore di
    // sintassi e un salvataggio delle impostazioni, che azzera la cache.
    logger.warn(LOG_PREFIX, `Lettura protectedRoutes.json5 fallita, restano le regole di prima: ${err.message}`);
  }
  cachedRules = lastReadRules;
  return cachedRules;
}

/** Risolve la policy effettiva per una regola: default + override. */
function resolvePolicy(ruleName) {
  const d = custom.defaults;
  const o = loadRules().get(ruleName) || {};
  const pick = (field) => (o[field] !== undefined ? o[field] : d[field]);
  return {
    findWindowSeconds: pick('findWindowSeconds'),
    maxFailures: pick('maxFailures'),
    shortBlockSeconds: pick('shortBlockSeconds'),
    maxShortBlocks: pick('maxShortBlocks'),
    longBlockSeconds: pick('longBlockSeconds'),
    escalationResetSeconds: pick('escalationResetSeconds'),
  };
}

/**
 * Forza il re-read di protectedRoutes.json5 (hot-reload delle regole).
 * Usato dal plugin admin dopo aver salvato il file.
 */
function reloadRules() {
  cachedRules = null;
  return loadRules();
}

/**
 * Espande i segnaposti di percorso in `custom.enforcement.exemptPaths`, in place.
 *
 * ─── PERCHE NON BASTA IL LETTERALE ────────────────────────────────────────────
 * `exemptPaths` esisteva come `["/admin/**", ...]`: testo, mentre la posizione
 * del pannello è una VARIABILE (`adminPrefix`). Nessun codice teneva allineate le
 * due cose, e la conseguenza qui è peggiore che altrove — non « una regola che
 * non protegge » ma « l'amministratore si fa limitare sul proprio pannello »,
 * cioè perde l'accesso allo strumento con cui correggerebbe la cosa. Il file lo
 * ammetteva in un commento: « adegua questi percorsi se usi un globalPrefix non
 * vuoto ». Un config che chiede all'amministratore di tenere a mano un valore che
 * il CMS già conosce è la forma di difetto che path-zones chiude.
 *
 * ─── UN PATTERN NON RISOLTO VIENE SCARTATO, E SI DICE ─────────────────────────
 * `resolvePatternList` scarta ciò che non risolve (un segnaposto irrisolto non
 * deve diventare un letterale). Qui lo scarto rende il limiter PIÙ aggressivo, e
 * nella direzione che blocca l'amministratore: per questo si logga a livello
 * `error` e si nomina il pattern. Non si lancia — rateLimiter non deve togliere
 * il sito per un'esenzione malscritta — ma non resta nemmeno silenzioso.
 *
 * @param {object} customConfig - l'oggetto `custom` appena letto dal pluginConfig
 */
function resolveExemptPaths(customConfig) {
  const enf = customConfig && customConfig.enforcement;
  if (!enf || !Array.isArray(enf.exemptPaths)) return;

  let outcome;
  try {
    outcome = resolvePatternList(enf.exemptPaths, zoneMap);
  } catch (err) {
    // Un elemento non-stringa: file malformato. Si lascia la lista come era —
    // letterali compresi — invece di svuotarla, che sarebbe il danno peggiore.
    logger.error(LOG_PREFIX, `exemptPaths non risolvibile (${err.message}) — lista lasciata come scritta`);
    return;
  }

  for (const problem of outcome.problems) {
    logger.error(LOG_PREFIX,
      `exemptPaths: pattern SCARTATO "${problem.pattern}" (${problem.kind}) — `
      + 'quel percorso NON è più esente dal rate limiting');
  }

  enf.exemptPaths = outcome.patterns;
}

/**
 * Re-legge pluginConfig.json5 e aggiorna `custom` a caldo (defaults, enforcement,
 * response, ...). Le policy effettive e l'enforcement L2 leggono `custom` live,
 * quindi le modifiche hanno effetto senza riavvio. I parametri infrastrutturali
 * (timer flush/sweep, rotazione/retention log) restano quelli creati al boot.
 * @returns {object} copia di `custom` dopo il reload
 */
function reloadConfig() {
  try {
    const cfg = loadJson5(path.join(dataFolder, 'pluginConfig.json5'));
    custom = cfg.custom || {};
    resolveExemptPaths(custom);
    cachedRules = null; // le policy effettive dipendono anche dai defaults
    proxyNoticed = false; // trustProxy may be what has just been put right
  } catch (err) {
    logger.warn(LOG_PREFIX, `reloadConfig fallito: ${err.message}`);
  }
  return JSON.parse(JSON.stringify(custom));
}

/** Validates a candidate `custom` block together with the rules in force. */
function validateCustom(newCustom) {
  let rulesData = {};
  try {
    rulesData = loadJson5(path.join(dataFolder, 'protectedRoutes.json5'));
  } catch (e) { /* file assente: validazione solo del custom */ }
  return validate(newCustom, rulesData);
}

/**
 * The configurations of this plugin, for adminRateLimiter: it never opens our files.
 *   rules   protectedRoutes.json5, the whole file as text
 *   config  the `custom` block of pluginConfig.json5
 */
const configStore = createConfigStore({
  getFolder: () => dataFolder,
  entries: {
    rules: { file: 'protectedRoutes.json5', validate: (rulesData) => validate(custom, rulesData), afterSave: reloadRules },
    config: { file: 'pluginConfig.json5', key: 'custom', validate: validateCustom, afterSave: reloadConfig },
  },
});

module.exports = {

  async loadPlugin(pluginSys, pathPluginFolder) {
    dataFolder = getPluginDataFolder(pathPluginFolder);

    const cfg = loadJson5(path.join(dataFolder, 'pluginConfig.json5'));
    custom = cfg.custom || {};
    resolveExemptPaths(custom);

    if (custom.enabled === false) {
      logger.info(LOG_PREFIX, 'disabilitato (custom.enabled=false) — guard inattivo');
      return;
    }

    // Validazione configurazione + regole
    let rulesData = {};
    try {
      rulesData = loadJson5(path.join(dataFolder, 'protectedRoutes.json5'));
    } catch (err) {
      logger.warn(LOG_PREFIX, `protectedRoutes.json5 non leggibile: ${err.message}`);
    }
    const result = validate(custom, rulesData);
    result.warnings.forEach((w) => logger.warn(LOG_PREFIX, w));
    if (!result.valid) {
      result.errors.forEach((e) => logger.error(LOG_PREFIX, e));
      if (custom.strictValidation) {
        throw new Error('[rateLimiter] validazione configurazione fallita (strictValidation=true)');
      }
      logger.warn(LOG_PREFIX, 'validazione con errori: il plugin prosegue, controlla la configurazione');
    }

    // Audit log (opzionale)
    if (custom.log && custom.log.enabled) {
      attemptLog = new AttemptLog(dataFolder, custom.log);
      attemptLog.init();
    }

    // Motore
    engine = new RateLimitEngine({
      // Tetto alle voci tracciate (REVIEW.md → C2). Arriva dal config: fino alla
      // v3.51.0 l'opzione esisteva nell'engine ma nessuno la passava.
      maxEntries: Number.isInteger(custom.maxTrackedEntries) ? custom.maxTrackedEntries : undefined,
      resolvePolicy,
      onEvent: (ev) => {
        if (custom.enableLogging) {
          const blockInfo = ev.retryAfterSeconds
            ? ` → blocco ${ev.tier} per ${ev.retryAfterSeconds}s`
            : '';
          const ruleInfo = ev.ruleName ? ` [${ev.ruleName}]` : '';
          logger.info(LOG_PREFIX, `${ev.event} ${ev.clientId}${ruleInfo}${blockInfo}`);
        }
        if (attemptLog) attemptLog.append(ev);
      },
    });

    // Persistenza stato
    // `normalizeClientId` è iniettata qui e non vive nello store: la semantica
    // degli IP appartiene al plugin, lo store sa solo di file.
    stateStore = new StateStore(dataFolder, engine, {
      ...(custom.state || {}),
      normalizeClientId: normalizeIpForKey,
    });
    stateStore.init();

    // Sweep periodico dei blocchi scaduti
    const sweepSec = typeof custom.sweepIntervalSeconds === 'number' ? custom.sweepIntervalSeconds : 60;
    if (sweepSec > 0) {
      sweepTimer = setInterval(() => {
        try {
          engine.sweep();
        } catch (err) {
          logger.warn(LOG_PREFIX, `sweep fallito: ${err.message}`);
        }
      }, sweepSec * 1000);
      if (sweepTimer.unref) sweepTimer.unref();
    }

    const d = custom.defaults;
    logger.info(
      LOG_PREFIX,
      `attivo — ${loadRules().size} regola/e protette; default: ${d.maxFailures} tentativi/${d.findWindowSeconds}s → blocco ${d.shortBlockSeconds}s, dopo ${d.maxShortBlocks} blocchi → ${d.longBlockSeconds}s`
    );
  },

  /**
   * Chiusura ordinata — chiamata e ATTESA da `pluginSys.shutdownPlugins()`
   * (fase 2, v3.71.0).
   *
   * ⚠ DOVE VIVEVA PRIMA. `lib/stateStore.js` montava da sé
   * `process.on('SIGTERM')`, perché il contratto dei plugin non aveva una
   * funzione di chiusura. Reggeva solo perché il flush era **sincrono**
   * (`writeFileSync` + `renameSync`): un handler sincrono gira tutto d'un fiato
   * prima che il processo esca. Ma quel flush gira anche **a regime**, a ogni
   * intervallo, e lì una scrittura sincrona blocca l'intero processo.
   *
   * Si ferma anche lo **sweep** dei blocchi scaduti: un timer che gira mentre il
   * processo si spegne può modificare lo stato dopo il flush finale, e quella
   * modifica andrebbe persa — con l'aggravante di risultare « salvata ».
   *
   * @returns {Promise<void>}
   */
  async shutdownPlugin() {
    if (sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
    if (stateStore) {
      await stateStore.shutdown();
    }
  },

  /**
   * LIVELLO 2 — Middleware di enforcement sulle pagine fall-through.
   *
   * Gira DOPO il router (vedi index.js), quindi vede solo le richieste che non
   * sono state matchate da una rotta API (tipicamente le pagine statiche/EJS).
   * Nega l'accesso quando:
   *   1. globalLongBlock: l'IP ha un LONG block attivo su una qualsiasi regola
   *      (ban prolungato dell'IP su tutto il sito);
   *   2. una regola con `pathPattern` matcha il percorso e l'IP è bloccato per
   *      quella regola (short o long).
   * I percorsi in `exemptPaths` sono sempre lasciati passare.
   *
   * NOTA: il middleware è registrato una volta sola (se il plugin è attivo), ma
   * legge le impostazioni di enforcement da `custom` in modo LIVE ad ogni
   * richiesta. Così `reloadConfig()` può attivare/disattivare/riconfigurare
   * l'enforcement a caldo, senza riavvio.
   */
  getMiddlewareToAdd(app) {
    if (!engine) {
      return []; // plugin disabilitato (custom.enabled=false): nessun middleware
    }

    const matcher = new PatternMatcher();

    return [
      async (ctx, next) => {
        noticeProxy(ctx);
        const enf = custom && custom.enforcement;
        if (!enf || enf.enabled === false) {
          await next(); // enforcement disattivato (live)
          return;
        }

        // Path LOGICO: senza globalPrefix, cioè nello stesso spazio in cui sono
        // scritti i pattern. È la convenzione che accessManager (accessManager.js)
        // e sentinel (lib/ruleMatcher.js) applicano già, e che il validatore di
        // sentinel enuncia: « i path si scrivono a partire da / e SENZA
        // globalPrefix ». rateLimiter era l'unico a confrontare il path grezzo:
        // su un'istanza con globalPrefix valorizzato NESSUNA esenzione combaciava
        // e l'amministratore poteva farsi limitare sul proprio pannello.
        // Senza globalPrefix è un no-op.
        const urlPath = pathWithoutPrefix(ctx.path, globalPrefix);

        // Percorsi esenti (admin, risorse tema, ecc.)
        const exemptPaths = Array.isArray(enf.exemptPaths) ? enf.exemptPaths : [];
        for (const p of exemptPaths) {
          if (matcher.matches(urlPath, p)) {
            await next();
            return;
          }
        }

        // `clientKey` e non `clientId`: il valore è GIÀ normalizzato
        // (`resolveClientId` riduce gli IPv6 alla /64). La distinzione è nel nome
        // di proposito — il difetto del ban inerte è nato perché « clientId »
        // significava due cose diverse nello stesso file: l'indirizzo come
        // arriva da fuori, e la chiave con cui si cerca nello stato.
        const clientKey = keyFrom(ctx);
        let verdict = null;

        // 1) Ban globale per LONG block. Mai per l'indirizzo di un proxy: sarebbe il
        // sito chiuso a tutti, e bastavano trenta password sbagliate da chiunque.
        if (enf.globalLongBlock && !isSharedAddress(ctx, custom)) {
          const v = engine.checkClientLongBlock(clientKey);
          if (v.blocked) verdict = v;
        }

        // 2) Enforcement per pattern (regole con pathPattern)
        if (!verdict) {
          for (const rule of loadRules().values()) {
            if (rule.pathPattern && matcher.matches(urlPath, rule.pathPattern)) {
              const v = engine.check(clientKey, rule.name);
              if (v.blocked) {
                verdict = v;
                break;
              }
            }
          }
        }

        if (verdict && verdict.blocked) {
          if (custom.enableLogging) {
            logger.info(LOG_PREFIX, `enforcement: negato ${clientKey} su ${ctx.path} (${verdict.tier}, ${verdict.retryAfterSeconds}s)`);
          }
          if (enf.redirectTo) {
            ctx.redirect(pathWithPrefix(enf.redirectTo, globalPrefix));
            return;
          }
          ctx.status = enf.status || 429;
          const retryAfterHeader = !(custom.response && custom.response.retryAfterHeader === false);
          if (retryAfterHeader) ctx.set('Retry-After', String(verdict.retryAfterSeconds));
          ctx.body = { error: 'Access temporarily blocked', retryAfterSeconds: verdict.retryAfterSeconds };
          return;
        }

        await next();
      },
    ];
  },

  /**
   * Oggetto condiviso esposto agli altri plugin (pull via pluginSys.getSharedObject).
   * Restituisce null se il plugin è disabilitato, così i consumer saltano il guard
   * grazie al fallback `if (rl)`.
   */
  getObjectToShareToOthersPlugin(forPlugin) {
    // Spento: per tutti è come se non ci fosse. La sola GUI riceve le configurazioni,
    // altrimenti non potrebbe nemmeno mostrarle.
    if (!engine) return forPlugin === 'adminRateLimiter' ? { configStore } : null;

    // Without a context there is no socket to look at: the address itself has to do.
    const mayBeShared = (clientId) => custom.trustProxy !== true && isLocalAddress(clientId);

    return {
      // ── API ctx-aware (uso tipico dei consumer) ──
      // Restituisce una CHIAVE già normalizzata, non un indirizzo: vedi la nota
      // sul percorso di enforcement.
      keyFromCtx: (ctx) => keyFrom(ctx),
      checkCtx: (ctx, ruleName) => admit(ctx, ruleName),
      recordFailureCtx: (ctx, ruleName) => {
        endAttempt(ctx, ruleName);
        return engine.recordFailure(keyFrom(ctx), ruleName, { shared: isSharedAddress(ctx, custom) });
      },
      recordSuccessCtx: (ctx, ruleName) => {
        endAttempt(ctx, ruleName);
        engine.recordSuccess(keyFrom(ctx), ruleName);
      },

      /**
       * Guard "tutto-in-uno": se bloccato scrive 429 (+ Retry-After) e ritorna true.
       * Comodo per endpoint JSON. Per i form (es. login) il consumer può preferire
       * checkCtx + redirect verso una pagina con messaggio.
       */
      guardCtx: (ctx, ruleName) => {
        const verdict = admit(ctx, ruleName);
        if (verdict.blocked) {
          const resp = custom.response || {};
          ctx.status = resp.status || 429;
          if (resp.retryAfterHeader !== false) {
            ctx.set('Retry-After', String(verdict.retryAfterSeconds));
          }
          ctx.body = { error: 'Too Many Requests', retryAfterSeconds: verdict.retryAfterSeconds };
          return true;
        }
        return false;
      },

      // ── API basate su chiave esplicita ──
      //
      // ⚠️ Ogni identificatore che arriva da FUORI passa da `normalizeIpForKey`,
      // come fa `resolveClientId` sul percorso di enforcement. Senza, le due
      // strade usano chiavi diverse per lo stesso client: misurato, un ban su
      // `2001:db8::5` digitato nella GUI veniva salvato con quella chiave mentre
      // l'enforcement cercava `2001:db8:0:0::/64` — il ban risultava applicato e
      // **non bloccava nulla**. Normalizzare in UN punto non basta: va fatto su
      // tutti i confini del plugin.
      check: (clientId, ruleName) => engine.check(normalizeIpForKey(clientId), ruleName),
      recordFailure: (clientId, ruleName) => engine.recordFailure(normalizeIpForKey(clientId), ruleName, { shared: mayBeShared(clientId) }),
      recordSuccess: (clientId, ruleName) => engine.recordSuccess(normalizeIpForKey(clientId), ruleName),
      getActiveBlocks: () => engine.getActiveBlocks(),
      getRuleNames: () => Array.from(loadRules().keys()),

      // ── API per il plugin admin (adminRateLimiter) ──
      // Azioni live (effetto immediato sull'engine in memoria)
      releaseBlock: (clientId, ruleName) => engine.release(normalizeIpForKey(clientId), ruleName),
      releaseAllForClient: (clientId) => engine.releaseAllForClient(normalizeIpForKey(clientId)),
      banClient: (clientId, ruleName, opts) => engine.forceBlock(normalizeIpForKey(clientId), ruleName, opts),

      // Dati per la Vista Dati della GUI
      getStats: () => {
        const active = engine.getActiveBlocks();
        return {
          enabled: custom.enabled !== false,
          enforcementEnabled: !!(custom.enforcement && custom.enforcement.enabled !== false),
          activeBlocks: active.length,
          shortBlocks: active.filter((b) => b.tier === 'short').length,
          longBlocks: active.filter((b) => b.tier === 'long').length,
          ruleCount: loadRules().size,
          // Everybody has the address of the proxy: the panel says what to do about it.
          sharedByProxy: proxyNoticed,
        };
      },
      getRecentAttempts: (opts) => (attemptLog ? attemptLog.readRecent(opts) : []),
      getConfig: () => JSON.parse(JSON.stringify(custom)),

      // Validazione (riuso del validator del plugin) — usata prima del salvataggio
      validateRules: (rulesData) => validate(custom, rulesData),
      validateConfig: validateCustom,

      // Lettura e salvataggio delle configurazioni (core/configStore.js)
      configStore,

      // Hot-reload (dopo che adminRateLimiter ha scritto i file .json5)
      reloadRules,
      reloadConfig,
    };
  },
};
