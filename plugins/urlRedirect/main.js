/**
 * urlRedirect — Plugin per redirect URL (301/302).
 *
 * Supporta redirect esatti, wildcard (* e **), e regex.
 * Ideale per migrazioni da un vecchio sito a uno nuovo.
 * Le regole sono definite in redirectMap.json5.
 * Le statistiche di utilizzo sono salvate in redirectHitCount.json5.
 */

const path = require('path');
const loadJson5 = require('../../core/loadJson5');
const getPluginDataFolder = require('../../core/pluginDataFolder');
const createConfigStore = require('../../core/configStore');
const {
  validate,
  validateConfig,
  explainInert,
  shadowedIndices,
  logValidationResults,
  isExternalUrl,
} = require('./lib/configValidator');
const { pathWithoutPrefix, pathWithPrefix } = require('../../core/pathZoneResolver');
const { findMatch, followRedirects, appendQueryString } = require('./lib/redirectMatcher');
const HitCounter = require('./lib/hitCounter');

const ital8Conf = loadJson5(path.join(__dirname, '../../ital8Config.json5'));
const isDebugMode = ital8Conf.debugMode >= 1;

const LOG_PREFIX = '[urlRedirect]';

/** @type {Array} Validated redirect rules (cached in production mode) */
let cachedRules = null;

/** @type {object} Plugin custom config */
let pluginConfig = null;

/** @type {string} Path to the plugin folder */
let dataFolder = null;   // where the live files are (core/pluginDataFolder.js)

/** @type {HitCounter|null} */
let hitCounter = null;

/**
 * Loads and validates redirect rules from redirectMap.json5.
 * In debug mode, re-reads from disk on every call.
 * In production mode, uses cached rules after first load.
 * A file that cannot be read never drops the rules in force.
 *
 * @param {object} [options]
 * @param {boolean} [options.fresh] - re-read the file even if there are cached rules
 * @returns {Array} Array of validated redirect rules
 */
function loadRules({ fresh = false } = {}) {
  if (!isDebugMode && !fresh && cachedRules !== null) {
    return cachedRules;
  }

  const mapPath = path.join(dataFolder, 'redirectMap.json5');
  let redirectData;

  try {
    redirectData = loadJson5(mapPath);
  } catch (err) {
    console.error(`${LOG_PREFIX} ERROR: Failed to load redirectMap.json5: ${err.message}`);
    return cachedRules || [];
  }

  const result = validate(redirectData, pluginConfig);
  logValidationResults(result);

  if (!result.valid && pluginConfig.strictValidation) {
    throw new Error(`${LOG_PREFIX} FATAL: redirectMap.json5 validation failed with strictValidation enabled. Server cannot start.`);
  }

  cachedRules = result.validRules;
  return cachedRules;
}

/**
 * Counts rule types for the boot log summary.
 *
 * @param {Array} rules
 * @returns {{ exact: number, wildcard: number, regex: number }}
 */
function countRuleTypes(rules) {
  let exact = 0;
  let wildcard = 0;
  let regex = 0;

  for (const rule of rules) {
    if (rule.from.startsWith('regex:')) {
      regex++;
    } else if (rule.from.includes('*')) {
      wildcard++;
    } else {
      exact++;
    }
  }

  return { exact, wildcard, regex };
}

function reloadRules() {
  return loadRules({ fresh: true }).length;
}

// ⚠ ASINCRONA dalla fase 2 (v3.71.0): il flush finale del contatore passa
// da una coda di scrittura e va atteso. Chi la chiama deve usare `await`
// — `adminUrlRedirect` lo fa (routes /settings).
async function reloadConfig() {
  const fresh = loadJson5(path.join(dataFolder, 'pluginConfig.json5'));
  pluginConfig = fresh.custom;
  // The rules depend on the settings too (which patterns are active, which targets are
  // allowed): at once, before the first await, so no request meets one without the other.
  const rules = loadRules({ fresh: true });

  // Always rebuild against the fresh config, instead of only reacting
  // to enableHitCounter flipping true/false. The old code left an
  // already-running HitCounter on whatever hitCounterFlushInterval (or
  // enableLogging) it was constructed with for as long as
  // enableHitCounter stayed true across a save — silently ignoring a
  // setting the admin just changed. shutdown() flushes to disk first,
  // and the new instance reads that same data straight back, so no
  // counts are lost by tearing down and recreating.
  if (hitCounter) {
    // ⚠ ATTESO (fase 2, v3.71.0): `shutdown()` è ora asincrona, perché il
    // flush finale passa da una coda di scrittura. Senza l'await, la nuova
    // istanza rileggerebbe il file PRIMA che la vecchia abbia finito di
    // scriverlo, e i conteggi dell'ultimo intervallo andrebbero persi —
    // esattamente ciò che il commento qui sopra dichiara di voler evitare.
    await hitCounter.shutdown();
    hitCounter = null;
  }
  if (pluginConfig.enableHitCounter) {
    hitCounter = new HitCounter(dataFolder, pluginConfig);
    hitCounter.init();
  }

  return { ruleCount: rules.length, hitCounter: !!hitCounter };
}

/**
 * The configurations of this plugin, for the plugins that manage them
 * (adminUrlRedirect): they never open its files.
 *
 *   rules     redirectMap.json5, the whole file as text
 *   redirects the `redirects` list alone: header and comments of the file survive
 *   config    the `custom` block of pluginConfig.json5
 */
const configStore = createConfigStore({
  getFolder: () => dataFolder,
  entries: {
    rules: { file: 'redirectMap.json5', validate: (data) => validate(data, pluginConfig), afterSave: reloadRules },
    redirects: { file: 'redirectMap.json5', key: 'redirects', validate: (redirects) => validate({ redirects }, pluginConfig), afterSave: reloadRules },
    config: { file: 'pluginConfig.json5', key: 'custom', validate: validateConfig, afterSave: reloadConfig },
  },
});

module.exports = {

  async loadPlugin(pluginSys, pathPluginFolder) {
    dataFolder = getPluginDataFolder(pathPluginFolder);

    const config = loadJson5(path.join(dataFolder, 'pluginConfig.json5'));
    pluginConfig = config.custom;

    // Load and validate rules
    const rules = loadRules();

    const counts = countRuleTypes(rules);
    console.log(`${LOG_PREFIX} Loaded ${rules.length} redirect rules (${counts.exact} exact, ${counts.wildcard} wildcard, ${counts.regex} regex)`);

    // Initialize hit counter
    if (pluginConfig.enableHitCounter) {
      hitCounter = new HitCounter(dataFolder, pluginConfig);
      hitCounter.init();
      const flushMsg = pluginConfig.hitCounterFlushInterval === 0
        ? 'immediate write'
        : `flush every ${pluginConfig.hitCounterFlushInterval}s`;
      console.log(`${LOG_PREFIX} Hit counter enabled (${flushMsg})`);
    }
  },

  /**
   * Chiusura ordinata — chiamata e ATTESA da `pluginSys.shutdownPlugins()`
   * (fase 2, v3.71.0).
   *
   * ⚠ DOVE VIVEVA PRIMA. Il contatore montava da sé `process.on('SIGTERM')`,
   * perché il contratto dei plugin non aveva una funzione di chiusura. Reggeva
   * solo perché il flush era **sincrono** (`writeFileSync` + `renameSync`): un
   * handler sincrono gira tutto d'un fiato prima che il processo esca. Ma quel
   * flush gira anche **a regime** — a ogni intervallo e, con
   * `hitCounterFlushInterval: 0`, a ogni redirect — e lì una scrittura sincrona
   * blocca l'intero processo mentre il disco lavora.
   *
   * Ora il flush è asincrono e passa da una coda, e questa funzione garantisce
   * che l'ultimo sia concluso prima che il processo esca.
   *
   * @returns {Promise<void>}
   */
  async shutdownPlugin() {
    if (!hitCounter) return;
    await hitCounter.shutdown();
    hitCounter = null;
  },

  getMiddlewareToAdd() {
    // The config and the hit counter are read from the module scope at REQUEST
    // time, not captured here at mount time.
    //
    // They used to be captured (`const config = pluginConfig`), which pinned the
    // middleware to the objects that existed when the plugin was mounted. That
    // was invisible while the config could only change by restarting — but it
    // makes reloadConfig() a lie: the shared object would swap the module
    // variable, every reader would see the new settings, and the one place that
    // actually decides whether to redirect would keep using the old ones.
    return [
      async (ctx, next) => {
        const config = pluginConfig;
        const counter = hitCounter;

        // Only intercept safe read verbs.
        //
        // HEAD is included because RFC 9110 §9.3.2 defines it as GET without the
        // body: same status, same headers. Excluding it made the two diverge —
        // GET answered 301 while HEAD served the very resource being redirected
        // away from, so caches, reverse proxies, link checkers and crawlers never
        // saw the redirect and kept treating the old URL as valid.
        //
        // The divergence only became observable with koa-classic-server 5.3.0,
        // which added HEAD to the static server's default methods; before that a
        // HEAD fell through to a 404 either way.
        //
        // A redirected HEAD DOES increment the hit counter: that counter tracks
        // "how many times each rule is used", and a HEAD answered with a 301 has
        // used the rule. Not counting it would mean special-casing HEAD again —
        // reintroducing, in the statistics, the very divergence fixed here.
        if (ctx.method !== 'GET' && ctx.method !== 'HEAD') {
          await next();
          return;
        }

        const rules = loadRules();
        if (rules.length === 0) {
          await next();
          return;
        }

        // Rules are written WITHOUT globalPrefix, like every other config file.
        const urlPath = pathWithoutPrefix(ctx.path, ital8Conf.globalPrefix);
        const match = findMatch(urlPath, rules, config);

        if (!match) {
          await next();
          return;
        }

        const { rule, destination, matchType } = match;

        // Security check: block external redirects if not allowed
        if (isExternalUrl(destination) && !config.allowExternalRedirects) {
          if (config.enableLogging) {
            console.warn(`${LOG_PREFIX} BLOCKED external redirect: ${rule.from} → ${destination} (allowExternalRedirects: false)`);
          }
          await next();
          return;
        }

        // Build final URL
        let finalUrl = pathWithPrefix(destination, ital8Conf.globalPrefix);
        if (config.preserveQueryString && ctx.querystring) {
          finalUrl = appendQueryString(finalUrl, ctx.querystring);
        }

        // Record hit
        if (counter) {
          counter.recordHit(rule.from);
        }

        // Log redirect
        if (config.enableLogging) {
          const typeLabel = matchType !== 'exact' ? ` (${matchType})` : '';
          console.log(`${LOG_PREFIX} ${rule.type} ${ctx.path} → ${finalUrl}${typeLabel}`);
        }

        // Perform redirect
        ctx.status = rule.type;
        ctx.redirect(finalUrl);
      },
    ];
  },

  getObjectToShareToOthersPlugin(forPlugin, pluginSys, pathPluginFolder) {
    return {
      // ── Lettura ──

      /** Returns a copy of all loaded redirect rules */
      getRedirectRules: () => {
        const rules = loadRules();
        return rules.map(r => ({ ...r }));
      },
      /** Returns hit count data (empty object if hit counter is disabled) */
      getHitCounts: () => hitCounter ? hitCounter.getAll() : {},
      /** Returns the number of loaded redirect rules */
      getRuleCount: () => loadRules().length,
      /** Returns a copy of the live `custom` config block */
      getConfig: () => JSON.parse(JSON.stringify(pluginConfig)),

      /**
       * Returns the loaded rules, each annotated with whether it can ever fire.
       *
       * `inert` is null for a live rule, or { reason, setting } for one that
       * validate() accepted but findMatch() will skip — see explainInert().
       * Includes rules shadowed by an earlier identical "from" (validate()
       * only warns about those, so they reach here with no errors too).
       */
      getRulesWithStatus: () => {
        const rules = loadRules();
        const shadowed = shadowedIndices(rules);
        return rules.map((rule, index) => ({
          ...rule,
          index,
          inert: explainInert(rule, pluginConfig, shadowed.has(index)),
        }));
      },

      // ── Validazione (la stessa che gira al boot, sul file reale) ──

      /**
       * Validates a candidate redirectMap against the LIVE config.
       *
       * The config has to take part: whether a regex or wildcard rule is usable
       * depends on enableRegex / enablePatternMatching, so validating rules
       * without it would answer a different question than the one the running
       * site asks.
       */
      validateRules: (redirectData) => validate(redirectData, pluginConfig),

      /** Validates a candidate `custom` block */
      validateConfig: (newCustom) => validateConfig(newCustom),

      // ── The configurations of this plugin (core/configStore.js) ──
      configStore,

      // ── Hot-reload ──

      /**
       * Drops the rule cache and re-reads redirectMap.json5 from disk.
       *
       * This is not a nicety, it is what makes saving from the GUI mean
       * anything. loadRules() caches after the first call whenever debugMode is
       * 0 — which is the SHIPPED default, in ital8Config.default.json5 — so
       * without this call a saved rule sits on disk while the running site keeps
       * serving the rules it read at boot. Measured: with the cache active and a
       * second rule already written to the file, getRuleCount() still answered 1.
       *
       * The trap is worth naming because it points the other way than you would
       * expect: a developer running with debugMode 1 gets a re-read on every
       * request, so for them a GUI that forgot to reload would look perfectly
       * fine. The breakage would appear only on installs using the default.
       *
       * @returns {number} How many rules are loaded after the reload
       */
      reloadRules,

      /**
       * Re-reads the `custom` block of pluginConfig.json5 and applies it.
       *
       * Also drops the rule cache, because validation depends on the config:
       * flipping enableRegex changes which rules come out of validate().
       *
       * The hit counter is started or stopped to match enableHitCounter, so the
       * setting means the same thing after a reload as it does after a restart.
       *
       * @returns {{ ruleCount: number, hitCounter: boolean }}
       */
      reloadConfig,

      // ── Diagnostica: provare un path contro le regole vive ──

      /**
       * Answers "what would the running site do with this path?".
       *
       * Walks the rules exactly as the middleware does, then keeps walking to
       * expose multi-hop chains — see followRedirects(). Pure: it touches no counter
       * and logs nothing, so trying a path does not pollute the statistics.
       *
       * @param {string} urlPath - Path to try (e.g. "/old-page")
       * @param {string} [queryString] - Optional query string, without "?"
       * @param {number} [maxHops] - Safety bound for the chain walk. Omit to
       *   get followRedirects()'s own default (10) — passing `undefined`
       *   through has the same effect, since that is a default *parameter*.
       */
      testPath: (urlPath, queryString, maxHops) => {
        const rules = loadRules();
        const match = findMatch(pathWithoutPrefix(urlPath), rules, pluginConfig);
        const chain = followRedirects(urlPath, rules, pluginConfig, maxHops);

        if (!match) {
          return { matched: false, chain, ruleCount: rules.length };
        }

        const blocked = isExternalUrl(match.destination) && !pluginConfig.allowExternalRedirects;
        let finalUrl = match.destination;
        if (pluginConfig.preserveQueryString && queryString) {
          finalUrl = appendQueryString(finalUrl, queryString);
        }

        return {
          matched: true,
          ruleCount: rules.length,
          rule: { ...match.rule },
          ruleIndex: rules.indexOf(match.rule),
          matchType: match.matchType,
          destination: match.destination,
          finalUrl,
          status: match.rule.type,
          // A blocked rule matches and then does nothing: the middleware falls
          // through to next(). Saying only "matched" would be misleading.
          blocked,
          blockedBy: blocked ? 'allowExternalRedirects' : null,
          chain,
        };
      },

      // ── Contatori: scritture che restano al loro proprietario ──

      /**
       * Clears every hit counter.
       *
       * Routed through HitCounter so redirectHitCount.json5 keeps exactly one
       * writer; a caller writing that file itself would be overwritten by the
       * next flush tick.
       *
       * @returns {number} How many counters were dropped
       */
      /**
       * Forza il flush dei contatori e ATTENDE che sia su disco.
       *
       * ⚠ PERCHÉ ESISTE (fase 2, v3.71.0). Da quando il flush è asincrono, con
       * `hitCounterFlushInterval: 0` la scrittura non è più **istantanea**: il
       * dato arriva su disco, ma un tick dopo. Chi deve rileggere il file subito
       * dopo un'azione — la GUI admin, un test — ha bisogno di un punto in cui
       * attendere. Stesso nome e stesso ruolo di `analytics.flushNow()`.
       *
       * @returns {Promise<void>}
       */
      flushNow: async () => { if (hitCounter) await hitCounter.flush(); },

      // ⚠ ASINCRONA dalla fase 2 (v3.71.0): azzerare persiste lo stato vuoto, e
      // quella scrittura passa ora da una coda. Chi la chiama deve usare `await`.
      resetHitCounts: async () => (hitCounter ? hitCounter.resetAll() : 0),

      /**
       * Forgets the counter of a single "from" pattern (the orphan case).
       * @returns {boolean} true if a counter existed and was dropped
       */
      // ⚠ ASINCRONA dalla fase 2 (v3.71.0), stessa ragione di `resetHitCounts`.
      forgetHitCount: async (fromPattern) => (hitCounter ? hitCounter.forget(fromPattern) : false),
    };
  },
};
