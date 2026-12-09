'use strict';

/**
 * verdictResolver — the judge of idleWatch, and a PURE function.
 *
 * Takes a snapshot of the site's activity plus the configured thresholds, and
 * returns a verdict: may the machine reboot right now, and if not, which veto
 * stopped it and with which numbers.
 *
 * PURE ON PURPOSE. No `Date.now()` lives in here (the instant arrives as an
 * argument), no file is read, no module state is touched. That buys three
 * things: the boundaries can be probed at +/- one second without waiting
 * fifteen real minutes, the policy can be exercised with no server and no
 * socket, and a failing test points at the policy rather than at the plumbing.
 *
 * UNITS — the one place a mistake is easy, so it is stated once and enforced
 * at the edge:
 *   - `state`      carries INSTANTS in milliseconds (`Date.now()` values)
 *   - `thresholds` carries DURATIONS in seconds (they are written by a human
 *                  in pluginConfig.json5)
 *   - `evidence`   reports DURATIONS in whole seconds (what the operator reads)
 *
 * VETO ORDER IS DATA (`VETO_ORDER` below), not a chain of ifs, so that the
 * order itself can be asserted by a test instead of being implied by the
 * source. It runs from the most concrete and immediate — a live connection
 * that a reboot would cut — towards the most policy-like, the optional hour
 * window that the caller usually owns anyway.
 *
 * TWO FLOORS, AND WHY BOTH EXIST. Quiet is never measured from a bare
 * `lastTrafficAt`: both clocks are floored at `startedAt`, so
 *
 *     idle = now - max(lastTrafficAt, startedAt)
 *
 * A process that came up twenty seconds ago has not seen a request because it
 * has existed for twenty seconds, not because the site is deserted — without
 * the floor the verdict would claim a quiet of fifty-six years and green-light
 * a reboot moments after a restart. The same floor applies to the admin clock,
 * and there the cost is deliberate: after a CMS restart idleWatch has no record
 * of who was working, so it waits out the whole admin threshold. That protects
 * a scenario this project actually ships — « Salva e riavvia » in the admin
 * GUIs restarts the CMS *while an administrator is working* — at the price of
 * one quiet hour inside a four-hour reboot window.
 *
 * FAILING DIRECTIONS. A programming error (a malformed state, a missing
 * `startedAt`) throws, because the caller cannot sensibly continue. An
 * OPERATIONAL unknown instead defers with a named reason — if the internal-jobs
 * veto is enabled but nobody supplied the probe result, the answer is
 * `internal_jobs_unknown`, not a silent « nothing in progress » that would
 * disable a veto by omission. Same for a malformed `allowedWindow`: a safety
 * belt that cannot be read is not a belt that does not apply.
 */

/** Reasons the resolver can return. A `quiet: true` verdict has `reason: null`. */
const REASONS = {
  IN_FLIGHT: 'in_flight',
  QUIET_TOO_SHORT: 'quiet_too_short',
  ADMIN_ACTIVE: 'admin_active',
  INTERNAL_JOBS: 'internal_jobs',
  INTERNAL_JOBS_UNKNOWN: 'internal_jobs_unknown',
  OUTSIDE_ALLOWED_WINDOW: 'outside_allowed_window',
  THRESHOLDS_INVALID: 'thresholds_invalid',
};

/**
 * The order in which vetoes are consulted. The first one that fires wins and
 * becomes the reported reason. Exported so a test can assert the order without
 * reading the control flow.
 */
const VETO_ORDER = ['inFlight', 'quiet', 'admin', 'internalJobs', 'allowedWindow'];

/**
 * The shape of the `custom` block. Every field is listed, so a typo in a key
 * name is a MISSING field rather than something silently ignored.
 */
const THRESHOLD_SHAPE = {
  quietForSeconds: 'seconds',
  adminQuietForSeconds: 'seconds',
  countBotsAsTraffic: 'flag',
  vetoOnRequestsInFlight: 'flag',
  vetoOnInternalJobs: 'flag',
  allowedWindow: 'window',
};

/**
 * Reads a boolean flag, accepting BOTH `true/false` and `1/0`.
 *
 * The 1/0 form is not leniency for its own sake: it is the boolean idiom this
 * project uses everywhere else (`active: 1`, `isInstalled: 1`, `debugMode: 1`),
 * so an administrator writing `vetoOnRequestsInFlight: 1` is following the
 * house convention, not making a mistake. Before this was accepted, that line
 * SILENTLY DISABLED the veto — measured — which is the worst possible outcome
 * for a value whose whole job is to be a safety belt.
 *
 * Anything else returns `null`, meaning « unreadable », which the caller turns
 * into a refusal that names itself. A future admin GUI posting strings must
 * normalise before saving, the way `urlRedirect` learned to with
 * `normalizeFormRule()`: `'1'` is NOT accepted here on purpose, because
 * accepting it would hide the GUI's own type bug.
 *
 * @returns {boolean|null} null = unreadable
 */
function readFlag(value) {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  return null;
}

/**
 * Reads a duration in seconds. `0` is legal and means « this veto is off » —
 * the documented way to disable one. A negative or non-numeric value is NOT a
 * disabled veto, it is an unreadable one.
 *
 * @returns {number|null} null = unreadable
 */
function readSeconds(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return value;
}

/**
 * Validates and normalises the whole `custom` block.
 *
 * WHY THIS EXISTS, and it is a defect that was measured on this very module:
 * every veto used to read its own setting inline, and every one of those reads
 * fell back to « veto off » when the value was not exactly what it expected.
 * Measured consequences, all answering « via libera » while the site was busy:
 * `vetoOnRequestsInFlight: 1` with a request in flight · `quietForSeconds:
 * "quindici minuti"` with traffic in the same second · `custom: {}` with three
 * requests in flight. The module's own header already said that a veto which
 * disables itself by omission is the worst defect of all; it only applied that
 * rule to the internal-jobs probe.
 *
 * The direction is now uniform: unreadable is REPORTED, never assumed.
 *
 * @param {object} raw The `custom` block as it comes from pluginConfig.json5
 * @returns {{thresholds: object, problems: string[]}}
 */
function normalizeThresholds(raw) {
  const problems = [];
  const thresholds = {};

  if (!raw || typeof raw !== 'object') {
    return { thresholds, problems: ['il blocco `custom` non è un oggetto'] };
  }

  for (const [key, kind] of Object.entries(THRESHOLD_SHAPE)) {
    const value = raw[key];

    if (value === undefined) {
      problems.push(`\`${key}\` manca`);
      continue;
    }

    if (kind === 'flag') {
      const flag = readFlag(value);
      if (flag === null) {
        problems.push(
          `\`${key}\` deve essere true/false (oppure 1/0), ricevuto ${JSON.stringify(value)}`
        );
        continue;
      }
      thresholds[key] = flag;
      continue;
    }

    if (kind === 'seconds') {
      const seconds = readSeconds(value);
      if (seconds === null) {
        problems.push(
          `\`${key}\` deve essere un numero di secondi >= 0 (0 disattiva il veto), ` +
          `ricevuto ${JSON.stringify(value)}`
        );
        continue;
      }
      thresholds[key] = seconds;
      continue;
    }

    // kind === 'window'
    if (typeof value !== 'string') {
      problems.push(`\`${key}\` deve essere una stringa "HH:MM-HH:MM" oppure "" (nessun vincolo), ` +
        `ricevuto ${JSON.stringify(value)}`);
      continue;
    }
    if (value.trim() !== '' && parseWindow(value) === null) {
      // Colto al BOOT invece che alle tre di notte: il checker a runtime ha la
      // stessa guardia, ma arrivarci significa aver già perso una notte.
      problems.push(`\`${key}\` non è interpretabile: ${JSON.stringify(value)} ` +
        `(forma attesa "HH:MM-HH:MM", anche a cavallo della mezzanotte)`);
      continue;
    }
    thresholds[key] = value;
  }

  return { thresholds, problems };
}

/** Whole seconds between two instants, never negative. */
function secondsBetween(fromMs, toMs) {
  return Math.max(0, Math.floor((toMs - fromMs) / 1000));
}

/**
 * The floor described in the header: an activity clock can never report a
 * silence older than the process observing it.
 *
 * @param {number|null|undefined} lastActivityMs
 * @param {number} startedAtMs
 * @returns {number} the instant the relevant silence began
 */
function silenceStartedAt(lastActivityMs, startedAtMs) {
  if (typeof lastActivityMs !== 'number' || !Number.isFinite(lastActivityMs)) {
    return startedAtMs;
  }
  return Math.max(lastActivityMs, startedAtMs);
}

/**
 * Parses "HH:MM-HH:MM" into minutes-of-day, accepting a window that crosses
 * midnight ("22:00-04:00").
 *
 * @param {string} spec
 * @returns {{ startMinute: number, endMinute: number }|null} null if malformed
 */
function parseWindow(spec) {
  if (typeof spec !== 'string') return null;
  const match = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(spec.trim());
  if (!match) return null;

  const [startHour, startMin, endHour, endMin] = match.slice(1, 5).map(Number);
  if (startHour > 23 || endHour > 23 || startMin > 59 || endMin > 59) return null;

  return {
    startMinute: startHour * 60 + startMin,
    endMinute: endHour * 60 + endMin,
  };
}

/**
 * Is `date` inside the window? A window whose end is not after its start is
 * read as crossing midnight, which is the common shape for a night window.
 */
function isInsideWindow(window, date) {
  const minuteOfDay = date.getHours() * 60 + date.getMinutes();
  if (window.startMinute <= window.endMinute) {
    return minuteOfDay >= window.startMinute && minuteOfDay < window.endMinute;
  }
  return minuteOfDay >= window.startMinute || minuteOfDay < window.endMinute;
}

/**
 * The veto checkers. Each returns `null` when it does not object, or
 * `{ reason, extra }` when it does — `extra` being the fields that only make
 * sense for that reason.
 */
const CHECKERS = {

  inFlight(ctx) {
    // Booleano già normalizzato da normalizeThresholds: qui non si fa più
    // `=== true`, che trasformava l'idioma 1/0 del progetto in un veto spento.
    if (!ctx.thresholds.vetoOnRequestsInFlight) return null;
    if (!(ctx.requestsInFlight > 0)) return null;

    const extra = { requestsInFlight: ctx.requestsInFlight };
    if (typeof ctx.state.oldestInFlightStartedAt === 'number') {
      extra.oldestInFlightSeconds = secondsBetween(ctx.state.oldestInFlightStartedAt, ctx.nowMs);
    }
    if (typeof ctx.state.oldestInFlightPath === 'string') {
      extra.oldestInFlightPath = ctx.state.oldestInFlightPath;
    }
    return { reason: REASONS.IN_FLIGHT, extra };
  },

  quiet(ctx) {
    // Già validato come numero >= 0. `0` è l'unico modo DICHIARATO di spegnere
    // questo veto; un valore illeggibile non arriva fin qui, perché
    // resolveVerdict rifiuta prima con `thresholds_invalid`.
    const required = ctx.thresholds.quietForSeconds;
    if (required === 0) return null;
    if (ctx.idleSeconds >= required) return null;

    return {
      reason: REASONS.QUIET_TOO_SHORT,
      extra: { idleSeconds: ctx.idleSeconds, requiredSeconds: required },
    };
  },

  admin(ctx) {
    const required = ctx.thresholds.adminQuietForSeconds;
    if (required === 0) return null;
    if (ctx.adminIdleSeconds >= required) return null;

    return {
      reason: REASONS.ADMIN_ACTIVE,
      extra: { adminIdleSeconds: ctx.adminIdleSeconds, requiredSeconds: required },
    };
  },

  internalJobs(ctx) {
    if (!ctx.thresholds.vetoOnInternalJobs) return null;

    const jobs = ctx.state.internalJobs;
    // Enabled veto, no probe result: see "FAILING DIRECTIONS" in the header.
    if (!jobs || typeof jobs !== 'object') {
      return { reason: REASONS.INTERNAL_JOBS_UNKNOWN, extra: {} };
    }

    // Una sonda che risponde male vale « non lo so », non « nulla in corso ».
    // Prima `Number(...) || 0` trasformava un NaN in uno zero rassicurante.
    const writeQueueDepth = jobs.writeQueueDepth;
    const updateInProgress = readFlag(jobs.updateInProgress);
    if (typeof writeQueueDepth !== 'number' || !Number.isFinite(writeQueueDepth)
        || writeQueueDepth < 0 || updateInProgress === null) {
      return {
        reason: REASONS.INTERNAL_JOBS_UNKNOWN,
        extra: { probeOutput: JSON.stringify(jobs) },
      };
    }
    if (writeQueueDepth === 0 && !updateInProgress) return null;

    return {
      reason: REASONS.INTERNAL_JOBS,
      extra: { writeQueueDepth, updateInProgress },
    };
  },

  allowedWindow(ctx) {
    const spec = ctx.thresholds.allowedWindow;
    // Empty means "no constraint": the clock belongs to whoever asks.
    if (spec === undefined || spec === null || String(spec).trim() === '') return null;

    // `spec` è già stata validata da normalizeThresholds, che rifiuta un config
    // con una finestra non interpretabile: qui `parseWindow` non può tornare
    // null. Il ramo che gestiva quel caso è stato RIMOSSO quando la validazione
    // lo ha reso irraggiungibile — un presidio che non può scattare è peggio di
    // nessun presidio, perché lo si crede attivo.
    const window = parseWindow(spec);
    if (isInsideWindow(window, new Date(ctx.nowMs))) return null;

    return {
      reason: REASONS.OUTSIDE_ALLOWED_WINDOW,
      extra: { allowedWindow: String(spec) },
    };
  },

};

/**
 * Produces the verdict.
 *
 * @param {object} state                          Activity snapshot (instants in ms)
 * @param {number} state.startedAt                When the plugin came up — required
 * @param {number|null} [state.lastTrafficAt]      Last qualifying request
 * @param {number|null} [state.lastAdminActivityAt] Last authenticated request
 * @param {number} [state.requestsInFlight]        Requests currently being served
 * @param {number|null} [state.oldestInFlightStartedAt]
 * @param {string|null} [state.oldestInFlightPath]
 * @param {object|null} [state.internalJobs]       `{ writeQueueDepth, updateInProgress }`
 * @param {object} thresholds                      The `custom` block (durations in seconds)
 * @param {number} nowMs                           The instant to judge
 * @returns {{quiet: boolean, reason: string|null, evidence: object, thresholds: object}}
 * @throws {TypeError} on a malformed state, malformed thresholds or malformed instant
 */
function resolveVerdict(state, thresholds, nowMs) {
  if (!state || typeof state !== 'object') {
    throw new TypeError('resolveVerdict: `state` deve essere un oggetto');
  }
  if (!thresholds || typeof thresholds !== 'object') {
    throw new TypeError('resolveVerdict: `thresholds` deve essere un oggetto');
  }
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
    throw new TypeError(`resolveVerdict: \`nowMs\` deve essere un numero finito (ricevuto: ${nowMs})`);
  }
  if (typeof state.startedAt !== 'number' || !Number.isFinite(state.startedAt)) {
    throw new TypeError(
      'resolveVerdict: `state.startedAt` deve essere un numero finito — è il pavimento ' +
      'della misura di quiete, e senza di esso il verdetto sosterrebbe che il sito è ' +
      `deserto da sempre (ricevuto: ${state.startedAt})`
    );
  }

  // Le soglie si validano PRIMA di qualunque veto. Un blocco `custom` illeggibile
  // non è un insieme di veti spenti: è un verdetto che non si può formulare, e
  // lo si dice. `loadPlugin`/`reloadConfig` rifiutano già un config così, quindi
  // arrivare qui significa che qualcuno ha chiamato il resolver direttamente —
  // difesa in profondità, non il percorso normale.
  const { thresholds: soglie, problems } = normalizeThresholds(thresholds);
  if (problems.length > 0) {
    const startedAtMs = state.startedAt;
    return {
      quiet: false,
      reason: REASONS.THRESHOLDS_INVALID,
      evidence: {
        idleSeconds: null,
        adminIdleSeconds: null,
        requestsInFlight: Number(state.requestsInFlight) || 0,
        uptimeSeconds: secondsBetween(startedAtMs, nowMs),
        problems,
      },
      thresholds: { ...soglie },
    };
  }

  const requestsInFlight = Number(state.requestsInFlight) || 0;
  const idleSeconds = secondsBetween(silenceStartedAt(state.lastTrafficAt, state.startedAt), nowMs);
  const adminIdleSeconds = secondsBetween(
    silenceStartedAt(state.lastAdminActivityAt, state.startedAt),
    nowMs
  );

  const ctx = { state, thresholds: soglie, nowMs, requestsInFlight, idleSeconds, adminIdleSeconds };

  // The picture an operator needs no matter which veto fired — or none.
  const baseEvidence = {
    idleSeconds,
    adminIdleSeconds,
    requestsInFlight,
    uptimeSeconds: secondsBetween(state.startedAt, nowMs),
  };

  for (const name of VETO_ORDER) {
    const hit = CHECKERS[name](ctx);
    if (!hit) continue;
    return {
      quiet: false,
      reason: hit.reason,
      evidence: { ...baseEvidence, ...hit.extra },
      thresholds: { ...soglie },
    };
  }

  return {
    quiet: true,
    reason: null,
    evidence: baseEvidence,
    thresholds: { ...soglie },
  };
}

module.exports = resolveVerdict;
module.exports.REASONS = REASONS;
module.exports.normalizeThresholds = normalizeThresholds;
// La FORMA del blocco `custom`, esportata perché è un contratto: il censimento
// in tests/unit/idleWatch/rebootSafetyCensus.test.js la confronta con il
// `pluginConfig.default.json5` spedito, così una chiave di configurazione nuova
// che nessuno valida diventa rossa e viene nominata.
module.exports.THRESHOLD_SHAPE = THRESHOLD_SHAPE;
// Esportata perché `main.js` la usa in getStats(): la regola del pavimento
// esisteva in DUE implementazioni che dicevano la stessa cosa (qui e in un
// `secondsSince` locale), ed è la classe di difetto che questo progetto ha già
// pagato due volte — due punti che decidono lo stesso fatto con criteri propri.
module.exports.silenceStartedAt = silenceStartedAt;
module.exports.VETO_ORDER = VETO_ORDER;
module.exports.parseWindow = parseWindow;
