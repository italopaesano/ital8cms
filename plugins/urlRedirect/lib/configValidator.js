/**
 * configValidator.js
 *
 * Validates redirectMap.json5 rules at boot time.
 * Reports errors/warnings depending on strictValidation setting.
 */

const LOG_PREFIX = '[urlRedirect]';

/**
 * Checks if a "from" pattern contains wildcard characters (* or **).
 * @param {string} from
 * @returns {boolean}
 */
function hasWildcard(from) {
  return from.includes('*');
}

/**
 * Checks if a "from" pattern is a regex (prefixed with "regex:").
 * @param {string} from
 * @returns {boolean}
 */
function isRegexPattern(from) {
  return from.startsWith('regex:');
}

/**
 * Checks if a URL is external (starts with http:// or https://).
 * @param {string} url
 * @returns {boolean}
 */
function isExternalUrl(url) {
  return url.startsWith('http://') || url.startsWith('https://');
}

/**
 * Validates a single redirect rule.
 *
 * @param {object} rule - The redirect rule object
 * @param {number} index - Array index (for error messages)
 * @param {object} config - Plugin custom config
 * @param {Set} seenFroms - Set of already seen "from" values (for duplicate detection)
 * @returns {{ errors: string[], warnings: string[] }}
 */
function validateRule(rule, index, config, seenFroms) {
  const errors = [];
  const warnings = [];
  const ruleLabel = `Rule #${index + 1}`;

  // 1. "from" is required and must be a string
  if (!rule.from || typeof rule.from !== 'string') {
    errors.push(`${ruleLabel}: missing or invalid "from" field (must be a non-empty string)`);
    return { errors, warnings };
  }

  // 2. "to" is required and must be a string
  if (!rule.to || typeof rule.to !== 'string') {
    errors.push(`${ruleLabel}: missing or invalid "to" field (must be a non-empty string)`);
    return { errors, warnings };
  }

  // 3. "type" is optional, defaults to 301, must be 301 or 302
  if (rule.type !== undefined) {
    if (rule.type !== 301 && rule.type !== 302) {
      warnings.push(`${ruleLabel}: invalid "type" ${rule.type} (must be 301 or 302). Defaulting to 301`);
    }
  }

  // 4. Duplicate "from" detection
  const fromKey = rule.from;
  if (seenFroms.has(fromKey)) {
    warnings.push(`${ruleLabel}: duplicate "from": "${rule.from}". Only the first occurrence will be used`);
  } else {
    seenFroms.add(fromKey);
  }

  // 5. Regex pattern validation
  if (isRegexPattern(rule.from)) {
    if (!config.enableRegex) {
      warnings.push(`${ruleLabel}: regex pattern "${rule.from}" found but enableRegex is false. Rule will be skipped`);
    } else {
      const regexStr = rule.from.slice('regex:'.length);
      try {
        new RegExp(regexStr);
      } catch (e) {
        errors.push(`${ruleLabel}: invalid regex pattern "${rule.from}": ${e.message}`);
      }
    }
  }

  // 6. Wildcard validation
  if (!isRegexPattern(rule.from) && hasWildcard(rule.from)) {
    if (!config.enablePatternMatching) {
      warnings.push(`${ruleLabel}: wildcard pattern "${rule.from}" found but enablePatternMatching is false. Rule will be skipped`);
    }
  }

  // 7. External redirect validation
  if (isExternalUrl(rule.to) && !config.allowExternalRedirects) {
    warnings.push(`${ruleLabel}: external redirect "${rule.from}" → "${rule.to}" found but allowExternalRedirects is false. Rule will be skipped`);
  }

  // 8. Loop detection (direct A→B, B→A)
  return { errors, warnings };
}

/**
 * Detects redirect loops in the rules array.
 * Checks for direct loops: A→B and B→A (exact matches only).
 *
 * @param {Array} rules - Array of redirect rule objects
 * @returns {string[]} Array of warning messages
 */
function detectLoops(rules) {
  const warnings = [];
  const redirectMap = new Map();

  // Build map of from→to for exact rules only
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (rule.from && typeof rule.from === 'string' && rule.to && typeof rule.to === 'string'
        && !isRegexPattern(rule.from) && !hasWildcard(rule.from)) {
      redirectMap.set(rule.from, { to: rule.to, index: i });
    }
  }

  // Check for direct loops
  for (const [from, { to, index }] of redirectMap) {
    const reverse = redirectMap.get(to);
    if (reverse && reverse.to === from) {
      warnings.push(`Rule #${index + 1}: possible redirect loop detected: "${from}" → "${to}" → "${from}"`);
    }
  }

  return warnings;
}

/**
 * Validates the entire redirectMap configuration.
 *
 * @param {object} redirectData - Parsed content of redirectMap.json5
 * @param {object} config - Plugin custom config (from pluginConfig.json5)
 * @returns {{ valid: boolean, errors: string[], warnings: string[], validRules: Array }}
 */
function validate(redirectData, config) {
  const allErrors = [];
  const allWarnings = [];
  const validRules = [];

  // Check top-level structure
  if (!redirectData || !Array.isArray(redirectData.redirects)) {
    allErrors.push('redirectMap.json5: missing or invalid "redirects" array');
    return { valid: false, errors: allErrors, warnings: allWarnings, validRules };
  }

  const seenFroms = new Set();

  for (let i = 0; i < redirectData.redirects.length; i++) {
    const rule = redirectData.redirects[i];
    const { errors, warnings } = validateRule(rule, i, config, seenFroms);

    allErrors.push(...errors);
    allWarnings.push(...warnings);

    // A rule is valid if it has no errors
    if (errors.length === 0) {
      validRules.push({
        from: rule.from,
        to: rule.to,
        type: (rule.type === 301 || rule.type === 302) ? rule.type : 301,
      });
    }
  }

  // Loop detection
  const loopWarnings = detectLoops(redirectData.redirects);
  allWarnings.push(...loopWarnings);

  // In strict mode, warnings become errors
  if (config.strictValidation) {
    allErrors.push(...allWarnings);
    allWarnings.length = 0;
  }

  return {
    valid: allErrors.length === 0,
    errors: allErrors,
    warnings: allWarnings,
    validRules,
  };
}

/**
 * Indices of rules that `validate()`'s own duplicate-"from" warning already
 * proves can never fire: findMatch() stops at the FIRST rule whose `from`
 * matches, so any later rule sharing that same `from` is permanently dead,
 * regardless of its `to` or any config flag.
 *
 * Kept separate from explainInert() so the whole array is scanned once, not
 * once per rule — explainInert() is called in a per-rule loop.
 *
 * @param {Array} rules
 * @returns {Set<number>} Indices shadowed by an earlier identical "from"
 */
function shadowedIndices(rules) {
  const firstSeenAt = new Map();
  const shadowed = new Set();

  for (let i = 0; i < rules.length; i++) {
    const from = rules[i] && rules[i].from;
    if (typeof from !== 'string') continue;
    if (firstSeenAt.has(from)) shadowed.add(i);
    else firstSeenAt.set(from, i);
  }

  return shadowed;
}

/**
 * Explains why a rule that PASSED validation will nevertheless never fire.
 *
 * Why this is needed. validate() puts a rule into validRules whenever it has no
 * *errors* — warnings do not disqualify it. But three of those warnings say
 * "Rule will be skipped", and they mean it: the skip happens at match time, in
 * findMatch(), via `continue`. So getRedirectRules() legitimately returns rules
 * that cannot ever match, and any UI that lists them as "active" is lying to
 * the administrator — the same way a weight of -5 that the loader could not
 * honour used to look effective while being inert.
 *
 * A rule shadowed by an earlier duplicate "from" (see shadowedIndices()) is the
 * same lie from a different cause: validate() only WARNS about the duplicate,
 * so the shadowed rule reaches here with no errors — it must be told apart
 * from a config-flag-disabled rule explicitly, via `isShadowed`.
 *
 * Returns a machine-readable reason instead of a sentence, so the caller can
 * translate it with __() rather than display English from inside the service.
 *
 * @param {object} rule - A rule as it appears in validRules
 * @param {object} config - Plugin custom config
 * @param {boolean} [isShadowed=false] - Whether an earlier rule has the same "from" (see shadowedIndices())
 * @returns {{ reason: string, setting: string|null }|null} null when the rule is live
 */
function explainInert(rule, config, isShadowed) {
  if (isShadowed) {
    return { reason: 'shadowedDuplicate', setting: null };
  }
  if (isRegexPattern(rule.from) && !config.enableRegex) {
    return { reason: 'regexDisabled', setting: 'enableRegex' };
  }
  if (!isRegexPattern(rule.from) && hasWildcard(rule.from) && !config.enablePatternMatching) {
    return { reason: 'wildcardDisabled', setting: 'enablePatternMatching' };
  }
  if (isExternalUrl(rule.to) && !config.allowExternalRedirects) {
    return { reason: 'externalBlocked', setting: 'allowExternalRedirects' };
  }
  return null;
}

/**
 * The shape of the plugin's `custom` block: every key, with its type.
 *
 * Kept as data rather than a chain of ifs because this table is also what the
 * admin GUI's structured form renders from — one place to change when a setting
 * is added, instead of a validator and a form that can drift apart.
 */
const CONFIG_SCHEMA = {
  enableHitCounter: { type: 'boolean' },
  hitCounterFlushInterval: { type: 'integer', min: 0 },
  preserveQueryString: { type: 'boolean' },
  normalizeTrailingSlash: { type: 'boolean' },
  caseSensitive: { type: 'boolean' },
  enablePatternMatching: { type: 'boolean' },
  enableRegex: { type: 'boolean' },
  allowExternalRedirects: { type: 'boolean' },
  enableLogging: { type: 'boolean' },
  strictValidation: { type: 'boolean' },
};

/**
 * Validates the plugin's `custom` configuration block.
 *
 * Used by the admin GUI before saving, and shaped like validate() so both
 * halves of the GUI can treat the two validators the same way.
 *
 * Unknown keys are a WARNING, never an error: a future version of the plugin
 * may ship a key this validator predates, and refusing to save would turn an
 * upgrade into a locked-out settings page.
 *
 * @param {object} newCustom - Candidate `custom` block
 * @returns {{ valid: boolean, errors: string[], warnings: string[] }}
 */
function validateConfig(newCustom) {
  const errors = [];
  const warnings = [];

  if (!newCustom || typeof newCustom !== 'object' || Array.isArray(newCustom)) {
    return { valid: false, errors: ['custom: must be an object'], warnings };
  }

  for (const [key, spec] of Object.entries(CONFIG_SCHEMA)) {
    if (!(key in newCustom)) {
      warnings.push(`"${key}" is missing: the plugin's built-in default will apply`);
      continue;
    }

    const value = newCustom[key];

    if (spec.type === 'boolean' && typeof value !== 'boolean') {
      errors.push(`"${key}": must be true or false (received ${JSON.stringify(value)})`);
      continue;
    }

    if (spec.type === 'integer') {
      if (!Number.isInteger(value)) {
        errors.push(`"${key}": must be an integer (received ${JSON.stringify(value)})`);
        continue;
      }
      if (spec.min !== undefined && value < spec.min) {
        errors.push(`"${key}": must be >= ${spec.min} (received ${value})`);
        continue;
      }
    }
  }

  for (const key of Object.keys(newCustom)) {
    if (!(key in CONFIG_SCHEMA)) {
      warnings.push(`"${key}" is not a setting this plugin reads: it will be ignored (typo?)`);
    }
  }

  // Security-relevant settings deserve a warning even when they are valid:
  // the administrator should see the consequence of what they just turned on.
  if (newCustom.allowExternalRedirects === true) {
    warnings.push('allowExternalRedirects is true: rules may send visitors to other domains');
  }
  if (newCustom.strictValidation === true) {
    warnings.push('strictValidation is true: an invalid rule will stop the server from starting');
  }

  return { valid: errors.length === 0, errors, warnings };
}

/**
 * Logs validation results to console.
 *
 * @param {{ valid: boolean, errors: string[], warnings: string[], validRules: Array }} result
 */
function logValidationResults(result) {
  for (const warning of result.warnings) {
    console.warn(`${LOG_PREFIX} WARNING: ${warning}`);
  }
  for (const error of result.errors) {
    console.error(`${LOG_PREFIX} ERROR: ${error}`);
  }
}

module.exports = {
  validate,
  validateConfig,
  explainInert,
  shadowedIndices,
  detectLoops,
  logValidationResults,
  hasWildcard,
  isRegexPattern,
  isExternalUrl,
  CONFIG_SCHEMA,
};
