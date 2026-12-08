'use strict';

/**
 * requestQualifier — does this request move the clocks?
 *
 * Pure: it reads a Koa context and the thresholds, and answers two independent
 * questions. It never mutates anything.
 *
 * WHAT COUNTS AS TRAFFIC, and the one divergence from `analytics` worth
 * knowing: `analytics` EXCLUDES `/api/`, the theme-resource prefixes and the
 * static assets, because it answers « which pages did people look at ».
 * idleWatch answers a different question — « is this process busy serving
 * somebody » — so it counts **everything**: an API call hammering the server is
 * traffic even though no page was viewed, and so is a 50 MB download of a theme
 * asset. Narrowing this filter is the single easiest way to make idleWatch
 * green-light a reboot in the middle of real work.
 *
 * BOTS are the only thing filtered, and only because the alternative is worse:
 * a crawler passing every five minutes makes the site never quiet, so the
 * reboot is deferred forever and in silence. The detection comes from
 * `core/botDetector` — the same module `analytics` uses, so the two cannot
 * drift apart — and it reads the User-Agent, which is a string anyone can
 * write. A polite bot declares itself and gets filtered; one pretending to be
 * Chrome counts as a visitor. The error therefore falls on the prudent side:
 * you defer a reboot you could have taken.
 *
 * AN AUTHENTICATED REQUEST ALWAYS COUNTS, whatever its User-Agent says: a
 * crawler does not log in. Without this, a session whose UA happens to match a
 * bot signature would land in the contradictory state « authenticated, but not
 * traffic ».
 */

const { detectBot } = require('../../../core/botDetector');
const { isAuthenticated } = require('../../../core/isAuthenticated');

/**
 * @param {object} ctx        Koa context
 * @param {object} thresholds The `custom` block of pluginConfig.json5
 * @returns {{counts: boolean, authenticated: boolean, botName: string|null}}
 */
function qualifyRequest(ctx, thresholds) {
  const headers = (ctx && ctx.headers) || {};
  const { isBot, botName } = detectBot(headers['user-agent']);

  // `isAuthenticated` is the project's single definition of authenticated
  // (core/isAuthenticated.js): it demands the flag AND the user object, so this
  // plugin cannot drift from the route wrap and the page middleware.
  const authenticated = isAuthenticated(ctx);

  const countBots = thresholds && thresholds.countBotsAsTraffic === true;
  const counts = authenticated || countBots || !isBot;

  return { counts, authenticated, botName: isBot ? botName : null };
}

module.exports = qualifyRequest;
