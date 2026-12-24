/**
 * idleWatch — « is the site quiet enough to reboot right now? »
 *
 * Answers that one question over the CLI control plane, so that an unattended
 * reboot can activate a pending system update without cutting anybody off.
 * The policy — when to ask, whether to reboot, with which privilege, inside
 * which hours — belongs to the caller (a systemd unit on NixOS). This plugin
 * only measures and judges.
 *
 * WHAT IT DELIBERATELY DOES NOT DO:
 *   - it does not reboot anything (it runs as an unprivileged user, and must)
 *   - it does not know that system updates exist
 *   - it does not send mail (the OS already has a working mail path)
 *   - it does not write to disk: no data dir, no writable-path declaration,
 *     no retention, no rotation
 *   - it does not block, delay or alter a single request
 *   - it exposes no HTTP route
 *
 * TWO HALVES, and nothing else:
 *   - THE METER  — the Koa observer below, at weight -9, keeping four pieces of
 *                  in-memory state: startedAt, lastTrafficAt,
 *                  lastAdminActivityAt and the in-flight registry
 *   - THE JUDGE  — lib/verdictResolver.js, a PURE function
 *                  (state, thresholds) -> verdict
 *
 * STATE lives in memory and dies with the process. That is deliberate, and the
 * verdict declares it rather than hiding it: quiet is measured from
 * max(lastTrafficAt, startedAt), so a process that started twenty seconds ago
 * cannot claim the site has been deserted for longer than it has existed.
 *
 * DEPENDENCIES: none, neither on another plugin nor on an npm package. The two
 * core modules it uses (botDetector, isAuthenticated) are shared with
 * `analytics` and with the auth surfaces respectively, so this plugin cannot
 * drift from either.
 */

const path = require('path');
const loadJson5 = require('../../core/loadJson5');
const getPluginDataFolder = require('../../core/pluginDataFolder');
const qualifyRequest = require('./lib/requestQualifier');
const resolveVerdict = require('./lib/verdictResolver');
const { normalizeThresholds, silenceStartedAt } = resolveVerdict;
const probeInternalJobs = require('./lib/internalJobsProbe');

const LOG_PREFIX = '[idleWatch]';

/** @type {object|null} The `custom` block of pluginConfig.json5. */
let config = null;

/**
 * Wall-clock instant, in ms, at which this plugin was loaded.
 *
 * This is the floor of both activity clocks (see verdictResolver's header). It
 * is set during boot, a fraction of a second before the HTTP server starts
 * listening, so the measured quiet can exceed the real "reachable" uptime by
 * that fraction — sub-second against a threshold counted in minutes, and it
 * errs on the permissive side. Measuring from the first accepted connection
 * instead would buy nothing and would leave the value undefined on a site
 * nobody visits.
 *
 * @type {number|null}
 */
let startedAt = null;

/** @type {number|null} Last request that qualified as traffic. */
let lastTrafficAt = null;

/** @type {number|null} Last request that carried an authenticated session. */
let lastAdminActivityAt = null;

/**
 * Requests being served right now: id -> { startedAt, path }.
 *
 * A Map rather than a plain counter, for two reasons. It keeps insertion order,
 * so the first entry is by construction the OLDEST in-flight request — which is
 * the one worth naming in the evidence (« a 412-second download of
 * /media/catalogo.pdf » explains a refusal; « 1 request in flight » does not).
 * And `size` cannot drift out of step with reality the way a hand-maintained
 * counter can when an exception takes an unexpected path.
 *
 * Bounded by concurrency, never by traffic: every entry is removed in a
 * `finally`.
 *
 * @type {Map<number, {startedAt: number, path: string}>}
 */
const inFlight = new Map();

/** @type {number} Monotonic id generator for the in-flight registry. */
let inFlightSeq = 0;

/** @type {number} Requests not counted as traffic because they looked like bots. */
let botRequestsIgnored = 0;

/**
 * Absolute path of the installation root, resolved once at load time.
 *
 * The internal-jobs probe needs it to look for `.update.lock`, and resolving it
 * per call would mean trusting `process.cwd()` — which is whatever directory the
 * process was started from, not where the installation lives.
 *
 * @type {string|null}
 */
let projectRoot = null;

/** @type {string|null} Absolute path of the live pluginConfig.json5, for reloads. */
let configPath = null;

module.exports = {

  /**
   * Reads the thresholds and records the instant the plugin came up.
   *
   * A missing or malformed `custom` block throws on purpose: this plugin exists
   * to answer a question about safety, and a plugin that silently invented its
   * own thresholds would answer it wrongly while looking healthy. Throwing here
   * marks idleWatch `incomplete` in the graceful boot, names it in the
   * [PLUGINS] box, and leaves the site up — and the CLI will then report that
   * nobody can answer, which the caller is built to handle.
   *
   * @param {object} pluginSys        - ital8cms plugin system
   * @param {string} pathPluginFolder - absolute path of this plugin's folder
   */
  async loadPlugin(pluginSys, pathPluginFolder) {
    configPath = path.join(getPluginDataFolder(pathPluginFolder), 'pluginConfig.json5');
    projectRoot = path.resolve(pathPluginFolder, '..', '..');
    const pluginConf = loadJson5(configPath);

    // Valida OGNI chiave, non solo che `custom` sia un oggetto. Il controllo
    // precedente accettava `custom: {}` — misurato — e il plugin si avviava
    // dichiarando « via libera » a qualunque condizione, perché ogni veto
    // leggeva la propria impostazione da sé e in sua assenza si spegneva.
    const { thresholds, problems } = normalizeThresholds(pluginConf.custom);
    if (problems.length > 0) {
      throw new Error(
        `${LOG_PREFIX} blocco "custom" non valido in ` +
        `${path.join(getPluginDataFolder(pathPluginFolder), 'pluginConfig.json5')}:\n` +
        problems.map((p) => `  • ${p}`).join('\n') +
        `\n  Senza soglie valide non è possibile formulare un verdetto, e un verdetto ` +
        `permissivo per omissione autorizzerebbe un riavvio a sito occupato.` +
        `\n  Ripristina i default con: npm run cli -- reset idleWatch`
      );
    }

    // Si conserva la forma NORMALIZZATA: da qui in avanti i flag sono booleani
    // veri e le durate numeri, quindi nessun lettore deve più interpretare.
    config = thresholds;
    startedAt = Date.now();

    console.log(
      `${LOG_PREFIX} Plugin caricato — quiete richiesta: ${config.quietForSeconds}s, ` +
      `admin: ${config.adminQuietForSeconds}s, ` +
      `bot come traffico: ${config.countBotsAsTraffic ? 'sì' : 'no'}`
    );
  },

  /**
   * The meter: one observer, mounted at weight -9 so that it sits outside every
   * middleware that can interrupt a request.
   *
   * The thresholds are read from the module variable at REQUEST time, not
   * captured here at mount time. Capturing them would pin this function to the
   * object that existed when the plugin was mounted, which makes
   * `reloadConfig()` a lie: every other reader would see the new settings while
   * the one place that decides whether a request counts kept using the old ones
   * (the mistake `plugins/urlRedirect/main.js` documents at its own
   * getMiddleware... — same lesson, same shape).
   *
   * @returns {Array<Function>} exactly one Koa middleware
   */
  getMiddlewareToAdd() {
    return [
      async (ctx, next) => {
        const thresholds = config || {};
        const now = Date.now();

        const qualification = qualifyRequest(ctx, thresholds);
        if (qualification.counts) {
          lastTrafficAt = now;
        } else {
          botRequestsIgnored += 1;
        }
        if (qualification.authenticated) {
          lastAdminActivityAt = now;
        }

        const id = ++inFlightSeq;
        inFlight.set(id, { startedAt: now, path: sanitizePath(ctx.path) });
        try {
          await next();
        } finally {
          // GLI OROLOGI SI MUOVONO ANCHE ALLA FINE, e non è una ridondanza.
          //
          // Aggiornarli solo all'inizio rendeva la misura falsa esattamente nel
          // caso per cui questo plugin esiste. Misurato: una richiesta tenuta
          // aperta 3 secondi, rilasciata, e `idleSeconds` valeva 3 — cioè la sua
          // durata — mentre il sito aveva finito di servire 0,05s prima. Con un
          // download da venti minuti il verdetto avrebbe dichiarato « quieto da
          // 1200s », superando la soglia, e la macchina si sarebbe riavviata un
          // secondo dopo l'ultimo byte consegnato a un visitatore reale.
          //
          // Il veto `in_flight` copre la DURATA della richiesta, non l'istante
          // successivo: è il motivo per cui il difetto non si vedeva.
          const fine = Date.now();
          if (qualification.counts) lastTrafficAt = fine;
          if (qualification.authenticated) lastAdminActivityAt = fine;

          // `finally` and not a line after `await next()`: a middleware
          // downstream that throws — or an AccessDeniedError, which this
          // project raises on purpose to stop a template — must not leave a
          // phantom request in the registry. One leak would veto every reboot
          // from then on, forever, and the reason would read « 1 request in
          // flight » with no request anywhere.
          inFlight.delete(id);
        }
      },
    ];
  },

  /**
   * Shared object — four methods, and the split between the first two is the
   * whole design.
   *
   *   getVerdict()   the JUDGEMENT: state + thresholds -> may it reboot, and if
   *                  not, which veto and with which numbers
   *   getStats()     the MEASURE: the bare numbers, no threshold applied, no
   *                  judgement passed
   *   getConfig()    the thresholds in force
   *   reloadConfig() re-read them from disk without a restart
   *
   * Fusing judgement and measure would force every consumer to re-apply the
   * thresholds itself — the CLI, the future admin GUI, the next caller — and
   * that is exactly how two places end up deciding « quiet » by different
   * criteria. This project has paid for that shape twice already (the GUI
   * validators of REVIEW.md, and the two definitions of « authenticated » in
   * C5), which is why there are two methods here and not one.
   *
   * @returns {object} the shared API
   */
  getObjectToShareToOthersPlugin() {
    return {
      getVerdict,
      getStats,
      getConfig,
      reloadConfig,
    };
  },

  /**
   * No HTTP surface, by design: the verdict travels on the local UNIX socket of
   * the control plane. An HTTP endpoint would be traffic itself — the very
   * traffic that keeps the verdict negative — and would then need excluding
   * from its own count. The socket makes that whole problem not exist.
   *
   * @returns {Array} always empty
   */
  getRouteArray() {
    return [];
  },

};

/**
 * The raw picture, for the CLI and for the future admin GUI.
 *
 * Instants stay in milliseconds (so a consumer can do its own arithmetic),
 * durations are reported in whole seconds (what a human reads). `null` on an
 * instant means « never observed since this process came up » — not « never ».
 *
 * @returns {object}
 */
function getStats() {
  const now = Date.now();
  const oldest = readOldestInFlight();

  return {
    startedAt,
    uptimeSeconds: startedAt === null ? null : Math.max(0, Math.floor((now - startedAt) / 1000)),

    lastTrafficAt,
    lastAdminActivityAt,
    idleSeconds: secondsSince(lastTrafficAt),
    adminIdleSeconds: secondsSince(lastAdminActivityAt),

    requestsInFlight: inFlight.size,
    oldestInFlightSeconds: oldest ? Math.max(0, Math.floor((now - oldest.startedAt) / 1000)) : null,
    oldestInFlightPath: oldest ? oldest.path : null,

    botRequestsIgnored,
  };

  /**
   * Seconds of silence, floored at the plugin's own start.
   *
   * The floor rule comes from `silenceStartedAt` in lib/verdictResolver.js —
   * the same function the verdict uses — instead of being re-implemented here.
   * Two implementations of one rule agreed today and had nothing keeping them
   * aligned: it is the shape behind both `isAuthenticated` (REVIEW.md → C5) and
   * the admin-GUI validators, and it would have shown up as a GUI reporting one
   * number while the verdict reasoned on another.
   */
  function secondsSince(instant) {
    if (startedAt === null) return null;
    return Math.max(0, Math.floor((now - silenceStartedAt(instant, startedAt)) / 1000));
  }
}

/**
 * Strips control characters from a request path before it is stored.
 *
 * The path ends up in the evidence, which is printed by a systemd unit running
 * as root and lands in the journal. `ctx.path` keeps percent-encoding, so an
 * escape sequence cannot arrive raw today — but it is a value shaped by whoever
 * sent the request, crossing a privilege boundary, and the cost of not trusting
 * it is one regex.
 *
 * @param {string} rawPath
 * @returns {string}
 */
function sanitizePath(rawPath) {
  if (typeof rawPath !== 'string') return '';
  /* eslint-disable-next-line no-control-regex */
  return rawPath.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 512);
}

/**
 * The oldest request still being served, or null.
 *
 * A Map keeps insertion order, so the first entry IS the oldest — no scan, no
 * sort, and no second structure that could fall out of step with the registry.
 *
 * @returns {{startedAt: number, path: string}|null}
 */
function readOldestInFlight() {
  return inFlight.values().next().value || null;
}

/**
 * The verdict: may the machine reboot right now?
 *
 * This is the impure facade of the pure judge in lib/verdictResolver.js — it
 * gathers the live state, asks the probe, reads the clock, and hands all three
 * to a function that contains no clock and no I/O of its own.
 *
 * The thresholds are read from the module variable HERE, at call time, not
 * captured anywhere: that is what makes `reloadConfig()` true rather than a
 * claim.
 *
 * @returns {{quiet: boolean, reason: string|null, evidence: object, thresholds: object}}
 */
function getVerdict() {
  const oldest = readOldestInFlight();

  return resolveVerdict(
    {
      startedAt,
      lastTrafficAt,
      lastAdminActivityAt,
      requestsInFlight: inFlight.size,
      oldestInFlightStartedAt: oldest ? oldest.startedAt : null,
      oldestInFlightPath: oldest ? oldest.path : null,
      // null means « I could not tell », and the resolver turns that into a
      // refusal that names itself — never into a silent « nothing in progress ».
      internalJobs: projectRoot === null ? null : probeInternalJobs(projectRoot),
    },
    config || {},
    Date.now()
  );
}

/**
 * The thresholds in force. A copy: a consumer that mutated the returned object
 * would otherwise change the policy of a running verdict from the outside.
 *
 * @returns {object}
 */
function getConfig() {
  return { ...(config || {}) };
}

/**
 * Re-reads the thresholds from the live pluginConfig.json5.
 *
 * ALL-OR-NOTHING on purpose: the new block is validated before it is adopted,
 * and on a malformed file this throws while leaving the previous thresholds in
 * force. The alternative — swapping first and validating after — would let a
 * typo in the config leave a safety-relevant plugin with no policy at all, and
 * the caller (a human in a GUI, or a script) would be told nothing.
 *
 * @returns {object} the thresholds now in force
 * @throws {Error} if the file is unreadable or its `custom` block is malformed
 */
function reloadConfig() {
  if (configPath === null) {
    throw new Error(`${LOG_PREFIX} reloadConfig() chiamata prima di loadPlugin()`);
  }

  const fresh = loadJson5(configPath);
  const { thresholds, problems } = normalizeThresholds(fresh.custom);
  if (problems.length > 0) {
    throw new Error(
      `${LOG_PREFIX} blocco "custom" non valido in ${configPath}:\n` +
      problems.map((p) => `  • ${p}`).join('\n') +
      '\n  Le soglie precedenti restano in vigore: nessuna modifica applicata.'
    );
  }

  config = thresholds;
  return { ...config };
}
