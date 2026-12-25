/**
 * redirectMatcher.js
 *
 * Core matching engine for URL redirects.
 * Supports exact, wildcard (* and **), and regex patterns.
 * Evaluation order: first-match-wins (array order).
 */

const { hasWildcard, isRegexPattern, isExternalUrl } = require('./configValidator');
const { pathWithoutPrefix } = require('../../../core/pathZoneResolver');

const LOG_PREFIX = '[urlRedirect]';

/**
 * Normalizes a URL path for matching.
 *
 * @param {string} urlPath - The URL path to normalize
 * @param {object} config - Plugin custom config
 * @returns {string} Normalized path
 */
function normalizePath(urlPath, config) {
  let normalized = urlPath;

  if (config.normalizeTrailingSlash && normalized.length > 1 && normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }

  if (!config.caseSensitive) {
    normalized = normalized.toLowerCase();
  }

  return normalized;
}

/**
 * Normalizes a "from" pattern for matching (same rules as URL path).
 *
 * @param {string} from - The "from" pattern
 * @param {object} config - Plugin custom config
 * @returns {string} Normalized pattern
 */
function normalizeFrom(from, config) {
  // Don't normalize regex patterns (the regex itself handles matching)
  if (isRegexPattern(from)) {
    return from;
  }

  // Whoever copies the old address from the browser writes "/citt%C3%A0": it is "/città".
  return normalizePath(/[?#]/.test(from) ? from : pathWithoutPrefix(from), config);
}

/** A path as an address carries it: what the browser sent, and what goes in a Location. */
function encodePath(path) {
  return encodeURI(path).replace(/[?#]/g, encodeURIComponent);
}

/**
 * Attempts to match a URL against a single wildcard pattern (* or **).
 * Returns the captured segment(s) if matched, or null.
 *
 * @param {string} normalizedUrl - The normalized URL path
 * @param {string} normalizedFrom - The normalized "from" pattern (with * or **)
 * @returns {string|null} Captured segment(s) or null if no match
 */
function matchWildcard(normalizedUrl, normalizedFrom) {
  // ** (recursive wildcard) — matches everything including /
  if (normalizedFrom.includes('**')) {
    const parts = normalizedFrom.split('**');
    if (parts.length !== 2) return null; // Only support one ** per pattern

    const prefix = parts[0];
    const suffix = parts[1];

    if (!normalizedUrl.startsWith(prefix)) return null;
    if (suffix && !normalizedUrl.endsWith(suffix)) return null;

    const endIdx = suffix ? normalizedUrl.length - suffix.length : undefined;
    const captured = normalizedUrl.slice(prefix.length, endIdx);
    return captured;
  }

  // * (single-segment wildcard) — matches one path segment (no /)
  if (normalizedFrom.includes('*')) {
    const parts = normalizedFrom.split('*');
    if (parts.length !== 2) return null; // Only support one * per pattern

    const prefix = parts[0];
    const suffix = parts[1];

    if (!normalizedUrl.startsWith(prefix)) return null;
    if (suffix && !normalizedUrl.endsWith(suffix)) return null;

    const captured = normalizedUrl.slice(prefix.length, suffix ? normalizedUrl.length - suffix.length : undefined);

    // Single wildcard must not contain /
    if (captured.includes('/')) return null;

    return captured;
  }

  return null;
}

/**
 * Attempts to match a URL against a regex pattern.
 * Returns the match object if matched, or null.
 *
 * @param {string} urlPath - The original URL path (not normalized for case — regex handles its own flags)
 * @param {string} from - The full "from" field (e.g., "regex:^/product/(\\d+)$")
 * @param {object} config - Plugin custom config
 * @returns {RegExpMatchArray|null} Match result or null
 */
function matchRegex(urlPath, from, config) {
  const regexStr = from.slice('regex:'.length);
  const flags = config.caseSensitive ? '' : 'i';

  try {
    const regex = new RegExp(regexStr, flags);
    let pathToTest = urlPath;

    if (config.normalizeTrailingSlash && pathToTest.length > 1 && pathToTest.endsWith('/')) {
      pathToTest = pathToTest.slice(0, -1);
    }

    return pathToTest.match(regex);
  } catch (e) {
    // Should not happen — regex was validated at boot
    console.warn(`${LOG_PREFIX} WARNING: regex error for pattern "${from}": ${e.message}`);
    return null;
  }
}

/**
 * Builds the destination URL by replacing captured groups.
 *
 * @param {string} toPattern - The "to" pattern
 * @param {string|RegExpMatchArray|null} captured - Captured value from wildcard or regex
 * @param {string} matchType - "exact", "wildcard", or "regex"
 * @returns {string} Final destination URL
 */
function buildDestination(toPattern, captured, matchType) {
  // `captured` can legitimately be an empty string (a single-segment wildcard
  // matching zero characters, e.g. "/blog/*" against "/blog/"). `!captured` is
  // true for "" too, so it used to fall through to this early return and leave
  // the literal "*" in the destination instead of substituting the (empty)
  // capture. Only "no capture at all" should take this path.
  if (matchType === 'exact' || captured === null || captured === undefined) {
    return toPattern;
  }

  if (matchType === 'wildcard') {
    // Replace * or ** in the "to" pattern with the captured segment. A function, because
    // in a replacement string "$&" and "$1" have a meaning, and here they are an address.
    return keepInternal(toPattern, toPattern.replace(/\*\*?/, () => captured));
  }

  if (matchType === 'regex') {
    // Replace $1, $2, etc. with captured groups
    let result = toPattern;
    // Replace all $N placeholders, even those beyond captured groups
    result = result.replace(/\$(\d+)/g, (placeholder, num) => {
      const index = parseInt(num, 10);
      return (index < captured.length) ? (captured[index] || '') : '';
    });
    return keepInternal(toPattern, result);
  }

  return toPattern;
}

/**
 * A captured piece must not turn an internal destination into another site: with
 * "/old**" → "/**", "/old/evil.com" would become "//evil.com".
 */
function keepInternal(toPattern, destination) {
  return toPattern.startsWith('//') ? destination : destination.replace(/^[/\\]{2,}/, '/');
}

/**
 * Finds the first matching redirect rule for a given URL path.
 * Evaluation order: first-match-wins (array order).
 *
 * @param {string} urlPath - The request path, as `pathWithoutPrefix` reads it
 * @param {Array} rules - Array of validated redirect rules
 * @param {object} config - Plugin custom config
 * @returns {{ rule: object, destination: string, matchType: string }|null}
 */
function findMatch(urlPath, rules, config) {
  const normalizedUrl = normalizePath(urlPath, config);

  for (const rule of rules) {
    // --- Regex pattern ---
    if (isRegexPattern(rule.from)) {
      if (!config.enableRegex) continue;

      // First on the address as the browser sends it, then on the path as one reads it.
      const regexMatch = matchRegex(encodePath(urlPath), rule.from, config)
        || matchRegex(urlPath, rule.from, config)?.map((piece) => piece && encodePath(piece));
      if (regexMatch) {
        const destination = buildDestination(rule.to, regexMatch, 'regex');
        return { rule, destination, matchType: 'regex' };
      }
      continue;
    }

    const normalizedFrom = normalizeFrom(rule.from, config);

    // --- Wildcard pattern ---
    if (hasWildcard(rule.from)) {
      if (!config.enablePatternMatching) continue;

      const captured = matchWildcard(normalizedUrl, normalizedFrom);
      if (captured !== null) {
        const destination = buildDestination(rule.to, encodePath(captured), 'wildcard');
        return { rule, destination, matchType: 'wildcard' };
      }
      continue;
    }

    // --- Exact match ---
    if (normalizedUrl === normalizedFrom) {
      return { rule, destination: rule.to, matchType: 'exact' };
    }
  }

  return null;
}

/**
 * Strips query string and fragment from a destination, leaving the path.
 *
 * Needed when re-feeding a destination into findMatch(): the matcher compares
 * against ctx.path, which never carries "?" or "#".
 *
 * @param {string} destination
 * @returns {string}
 */
function pathOfDestination(destination) {
  return destination.split('#')[0].split('?')[0];
}

/**
 * Follows a path through the rules hop by hop, the way a browser would.
 *
 * Why this exists. detectLoops() in configValidator only catches the DIRECT
 * loop "A→B, B→A", and only between exact rules. It cannot see "A→B→C→A", nor
 * the far more common and quieter problem: a chain of 301s. Every extra hop is
 * a full round trip for the visitor, and search engines treat long chains as a
 * ranking cost — but nothing in the rule file looks wrong when you read it, so
 * the chain is only visible by walking it.
 *
 * The walk stops for a reason, and the reason is reported rather than implied:
 *
 *   'settled'   no rule matches the current path — this is the normal end
 *   'loop'      a path came back around; following further would never end
 *   'blocked'   the hop is an external URL and allowExternalRedirects is false,
 *               so the middleware calls next() instead of redirecting
 *   'external'  the hop leaves this site; we cannot know what happens next
 *   'truncated' maxHops reached and a rule still matches
 *
 * @param {string} urlPath - Starting path
 * @param {Array} rules - Validated redirect rules (same array findMatch takes)
 * @param {object} config - Plugin custom config
 * @param {number} [maxHops=10] - Safety bound on the walk
 * @returns {{ hops: Array, endedBecause: string, finalPath: string }}
 */
function followRedirects(urlPath, rules, config, maxHops = 10) {
  const hops = [];
  const visited = new Set();
  let current = pathWithoutPrefix(urlPath);

  for (;;) {
    if (visited.has(current)) {
      return { hops, endedBecause: 'loop', finalPath: current };
    }
    visited.add(current);

    const match = findMatch(current, rules, config);
    if (!match) {
      return { hops, endedBecause: 'settled', finalPath: current };
    }

    const external = isExternalUrl(match.destination);
    const blocked = external && !config.allowExternalRedirects;

    hops.push({
      fromPath: current,
      ruleFrom: match.rule.from,
      ruleIndex: rules.indexOf(match.rule),
      matchType: match.matchType,
      destination: match.destination,
      type: match.rule.type,
      blocked,
    });

    // A blocked external redirect is not a redirect at all: the middleware
    // falls through to next(). Treat it as the end of the walk, not a hop
    // the visitor would follow.
    if (blocked) {
      return { hops, endedBecause: 'blocked', finalPath: current };
    }
    if (external) {
      return { hops, endedBecause: 'external', finalPath: match.destination };
    }

    current = pathWithoutPrefix(pathOfDestination(match.destination));

    if (hops.length >= maxHops) {
      // A cycle whose length equals exactly maxHops would otherwise be
      // misreported: `current` already sits in `visited` (it is where the
      // walk started, or an earlier hop), and the NEXT pass through the loop
      // is the one that would normally catch that with the check at the top
      // — but this return happens first and preempts it. Checking `visited`
      // here is the same test, just run one step earlier instead of waiting
      // for an iteration that would never come.
      if (visited.has(current)) {
        return { hops, endedBecause: 'loop', finalPath: current };
      }
      const stillMatching = findMatch(current, rules, config) !== null;
      return {
        hops,
        endedBecause: stillMatching ? 'truncated' : 'settled',
        finalPath: current,
      };
    }
  }
}

/**
 * Appends the original query string to the destination URL.
 *
 * @param {string} destination - The destination URL
 * @param {string} queryString - The original query string (without leading ?)
 * @returns {string} Destination URL with query string
 */
function appendQueryString(destination, queryString) {
  if (!queryString) return destination;

  const separator = destination.includes('?') ? '&' : '?';
  return destination + separator + queryString;
}

module.exports = {
  findMatch,
  followRedirects,
  pathOfDestination,
  normalizePath,
  normalizeFrom,
  matchWildcard,
  matchRegex,
  buildDestination,
  appendQueryString,
};
