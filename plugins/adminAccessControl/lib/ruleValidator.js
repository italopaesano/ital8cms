/**
 * RULE VALIDATOR
 *
 * Valida le regole di accesso nel file accessControl.json5
 *
 * Validazioni:
 * 1. Sintassi JSON5 valida
 * 2. Campi obbligatori presenti (requiresAuth, allowedRoles)
 * 3. Pattern URL validi (no caratteri invalidi, regex corrette)
 * 4. Ruoli esistono (verifica con adminUsers)
 * 5. Nessuna modifica a hardcodedRules (se validazione da UI)
 * 6. Nessuna regola custom scritta solo per rotte di plugin: non proteggerebbe nulla
 */

const PatternMatcher = require('../../../core/patternMatcher');
const { resolvePathZones, resolvePattern } = require('../../../core/pathZoneResolver');

class RuleValidator {
  constructor(pluginSys, ital8Conf) {
    this.pluginSys = pluginSys;
    this.ital8Conf = ital8Conf || { apiPrefix: 'api' }; // Fallback se non passato
    this.patternMatcher = new PatternMatcher();
  }

  /**
   * Valida il file accessControl.json5 completo
   * @param {object} config - Configurazione parsata
   * @param {boolean} fromUI - true se validazione da interfaccia admin (impedisce modifica hardcoded)
   * @returns {object} - { valid: boolean, errors: array }
   */
  validateConfig(config, fromUI = false) {
    const errors = [];

    // 1. Verifica struttura base
    if (!config || typeof config !== 'object') {
      return { valid: false, errors: ['Invalid configuration: must be an object'] };
    }

    // 2. Verifica sezioni obbligatorie
    if (!config.hardcodedRules || typeof config.hardcodedRules !== 'object') {
      errors.push('Missing or invalid "hardcodedRules" section');
    }

    if (!config.customRules || typeof config.customRules !== 'object') {
      errors.push('Missing or invalid "customRules" section');
    }

    if (!config.defaultPolicy || typeof config.defaultPolicy !== 'object') {
      errors.push('Missing or invalid "defaultPolicy" section');
    }

    if (errors.length > 0) {
      return { valid: false, errors };
    }

    // 3. Valida hardcodedRules
    const hardcodedErrors = this.validateRuleSection(config.hardcodedRules, 'hardcodedRules', fromUI);
    errors.push(...hardcodedErrors);

    // 4. Valida customRules
    const customErrors = this.validateRuleSection(config.customRules, 'customRules', fromUI);
    errors.push(...customErrors);

    // 5. Valida defaultPolicy
    const policyErrors = this.validateDefaultPolicy(config.defaultPolicy);
    errors.push(...policyErrors);

    // 6. Regole custom che non proteggerebbero nulla. Dal pannello si rifiutano; al boot
    // si dicono e basta: un sito che ne ha una ci ha sempre girato.
    const useless = this.checkPluginRouteConflicts(config.customRules);
    if (fromUI) errors.push(...useless);
    else for (const message of useless) console.warn(`[adminAccessControl] ⚠ ${message}`);

    return {
      valid: errors.length === 0,
      errors
    };
  }

  /**
   * Valida una sezione di regole (hardcoded o custom)
   * @param {object} rules - Oggetto con regole
   * @param {string} sectionName - Nome sezione (per errori)
   * @param {boolean} fromUI - true se da interfaccia admin
   * @returns {array} - Array di errori
   */
  validateRuleSection(rules, sectionName, fromUI) {
    const errors = [];

    for (const [pattern, rule] of Object.entries(rules)) {
      // Valida pattern
      const patternValidation = this.patternMatcher.validatePattern(pattern);
      if (!patternValidation.valid) {
        errors.push(`${sectionName}["${pattern}"]: ${patternValidation.error}`);
        continue; // Skip ulteriori validazioni su questo pattern
      }

      // Valida campi obbligatori
      if (rule.requiresAuth === undefined) {
        errors.push(`${sectionName}["${pattern}"]: Missing required field "requiresAuth"`);
      } else if (typeof rule.requiresAuth !== 'boolean') {
        errors.push(`${sectionName}["${pattern}"]: "requiresAuth" must be boolean`);
      }

      if (rule.allowedRoles === undefined) {
        errors.push(`${sectionName}["${pattern}"]: Missing required field "allowedRoles"`);
      } else if (!Array.isArray(rule.allowedRoles)) {
        errors.push(`${sectionName}["${pattern}"]: "allowedRoles" must be an array`);
      } else {
        // Valida che i ruoli esistano
        const roleErrors = this.validateRoles(rule.allowedRoles, pattern, sectionName);
        errors.push(...roleErrors);
      }

      // Valida priority (opzionale, ma se presente deve essere numero)
      if (rule.priority !== undefined && typeof rule.priority !== 'number') {
        errors.push(`${sectionName}["${pattern}"]: "priority" must be a number`);
      }

      // Valida editable (opzionale)
      if (rule.editable !== undefined && typeof rule.editable !== 'boolean') {
        errors.push(`${sectionName}["${pattern}"]: "editable" must be boolean`);
      }

      // Valida isAuthEntryPoint (opzionale): marca una pagina PUBBLICA che
      // appartiene comunque alla superficie riservata (es. la pagina di login).
      // Non incide sul controllo accessi ordinario, solo sul `reserved stop`.
      if (rule.isAuthEntryPoint !== undefined && typeof rule.isAuthEntryPoint !== 'boolean') {
        errors.push(`${sectionName}["${pattern}"]: "isAuthEntryPoint" must be boolean`);
      }

      // NOTA: Il controllo per hardcodedRules immutabili è fatto in validateFromUI()
      // tramite confronto byte-per-byte dell'intera sezione (linee 295-301)
      // Non serve controllare qui ogni singola regola
    }

    return errors;
  }

  /**
   * Valida che i ruoli esistano nel sistema
   * @param {array} roleIds - Array di ID ruoli
   * @param {string} pattern - Pattern URL (per errori)
   * @param {string} sectionName - Nome sezione (per errori)
   * @returns {array} - Array di errori
   */
  validateRoles(roleIds, pattern, sectionName) {
    const errors = [];

    // I ruoli li dice adminUsers: qui non si aprono i suoi file
    // (docs/decisions/plugin-data-folder.it.md, regola 5).
    const adminUsers = this.pluginSys.getSharedObject('adminUsers', 'adminAccessControl');
    if (!adminUsers || typeof adminUsers.getRoles !== 'function') {
      // adminUsers non disponibile → warning ma non errore fatale
      console.warn('[RuleValidator] adminUsers plugin not available, skipping role validation');
      return errors;
    }

    let allRoles;
    try {
      allRoles = adminUsers.getRoles();
    } catch (err) {
      console.warn('[RuleValidator] Cannot load userRole.json5, skipping role validation', err);
      return errors;
    }

    // Verifica ogni ruolo
    for (const roleId of roleIds) {
      if (typeof roleId !== 'number') {
        errors.push(`${sectionName}["${pattern}"]: Role ID must be a number, got ${typeof roleId}`);
        continue;
      }

      // Verifica che il ruolo esista
      if (!allRoles[roleId]) {
        errors.push(`${sectionName}["${pattern}"]: Role ${roleId} not found in userRole.json5 (WARNING)`);
        // Non bloccare il boot per ruoli mancanti, solo warning
      }
    }

    return errors;
  }

  /**
   * Valida defaultPolicy
   * @param {object} policy - Oggetto defaultPolicy
   * @returns {array} - Array di errori
   */
  /**
   * Delegato d'istanza: conserva i chiamanti esistenti
   * (`this.validateDefaultPolicy(...)` e i test) ora che la logica è statica,
   * perché `accessManager` deve poterla invocare senza costruire un validatore.
   */
  validateDefaultPolicy(policy) {
    return RuleValidator.validateDefaultPolicy(policy);
  }

  static validateDefaultPolicy(policy) {
    const errors = [];

    // Oggetto: senza, ogni accesso qui sotto andrebbe in TypeError.
    if (policy === undefined || policy === null) {
      errors.push('defaultPolicy: missing');
      return errors;
    }
    if (typeof policy !== 'object' || Array.isArray(policy)) {
      errors.push('defaultPolicy: must be an object');
      return errors;
    }

    // Verifica action
    if (!policy.action) {
      errors.push('defaultPolicy: Missing required field "action"');
    } else if (!RuleValidator.DEFAULT_POLICY_ACTIONS.includes(policy.action)) {
      errors.push(`defaultPolicy: "action" must be one of: `
        + `${RuleValidator.DEFAULT_POLICY_ACTIONS.join(', ')}`);
    }

    // `redirectOnDenied` è OBBLIGATORIO, e dalla Fase 3 di path-zones non è più una
    // formalità: `accessManager.checkAccess()` lo restituisce su OGNI rifiuto per
    // autenticazione, e il middleware agisce su quello. Senza, il rifiuto non porta
    // né redirect né status — e fino alla revisione della Fase 3 un rifiuto così
    // veniva SERVITO. Dichiararlo opzionale era innocuo soltanto finché nessuno
    // controllava.
    //
    // Questo è l'UNICO punto in cui la forma della defaultPolicy viene decisa:
    // `accessManager.describeDefaultPolicyDefect()` delega qui invece di
    // reimplementare. Due validatori sulla stessa chiave divergono — il progetto
    // l'ha già visto accadere su `access` (CLAUDE.md, nota su routeContract).
    if (typeof policy.redirectOnDenied !== 'string') {
      errors.push('defaultPolicy: "redirectOnDenied" must be a string');
    } else if (policy.redirectOnDenied.trim() === '') {
      errors.push('defaultPolicy: "redirectOnDenied" must not be empty');
    }

    return errors;
  }

  /**
   * The custom rules written for plugin routes only.
   *
   * They would protect nothing: the access middleware sees a request only after the
   * router, and who may call a route is declared by the plugin that owns it (`access`),
   * on purpose. Until v4.0.4 this check compared with `/api/0/…`, because it took the
   * position of a plugin for its name: it never found anything, a rule on `/api/x/**` was
   * accepted, and the tester said it worked.
   *
   * A pattern that also covers pages (`/**`) is fine: it is not looked at.
   *
   * @param {object} customRules - Regole custom
   * @returns {string[]} one message for each
   */
  checkPluginRouteConflicts(customRules) {
    const { byName } = resolvePathZones(this.ital8Conf);
    const api = byName.get('api').prefix;
    const errors = [];

    for (const pattern of Object.keys(customRules)) {
      const { pattern: resolved } = resolvePattern(pattern, byName);
      if (resolved === null) continue; // an unknown placeholder: accessManager says so
      const fixedPart = this.fixedPartOf(resolved);
      if (fixedPart !== api && !fixedPart.startsWith(`${api}/`)) continue;
      if (fixedPart === api && resolved !== api) continue; // "/api*": pages too
      errors.push(`customRules["${pattern}"]: access rules are for pages. Who may call ${api}/… `
        + 'is decided by the plugin that owns the route (the "access" field in its code), '
        + 'so this rule would protect nothing: remove it.');
    }

    return errors;
  }

  /** The beginning of a pattern, up to its first wildcard or regex metacharacter. */
  fixedPartOf(pattern) {
    if (!pattern.startsWith('regex:')) return pattern.split('*')[0];
    const body = pattern.slice('regex:'.length).replace(/^\^/, '');
    return body.includes('|') ? '' : body.split(/[\\^$.*+?()[\]{}]/)[0];
  }

  /**
   * Every route of the loaded plugins, with who may call it.
   * @returns {Array<{plugin: string, method: string, fullPath: string, access: object}>}
   */
  getPluginRoutes() {
    const apiPrefix = this.ital8Conf.apiPrefix || 'api';
    const routes = [];
    for (const plugin of this.pluginSys.getAllPlugins()) {
      if (typeof plugin.getRouteArray !== 'function') continue;
      try {
        const declared = plugin.getRouteArray();
        for (const route of Array.isArray(declared) ? declared : []) {
          routes.push({
            plugin: plugin.pluginName,
            method: route.method,
            fullPath: `/${apiPrefix}/${plugin.pluginName}${route.path}`,
            access: route.access,
          });
        }
      } catch (err) {
        console.warn(`[RuleValidator] Cannot get routes from plugin ${plugin.pluginName}`, err);
      }
    }
    return routes;
  }

  /**
   * What happens to a visitor at an address of the API, for the tester of the panel: the
   * answer comes from the declaration of the route, not from the rules.
   * @param {string} address - logical path
   * @param {{roleIds: number[]}|null} user - null = anonymous
   * @returns {object|null} same shape as checkAccess(), or null if it is not under the API
   */
  checkRouteAccess(address, user) {
    const api = resolvePathZones(this.ital8Conf).byName.get('api').prefix;
    // Same tolerance as the router: any case, a final slash, parameters (`:name`).
    if (!`${address}/`.toLowerCase().startsWith(`${api}/`.toLowerCase())) return null;
    const answers = (fullPath) => new RegExp(`^${fullPath
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:\w+/g, '[^/]+')}/?$`, 'i').test(address);
    const verdicts = this.getPluginRoutes().filter((route) => answers(route.fullPath)).map(({ plugin, method, access = {} }) => {
      const roles = access.allowedRoles || [];
      let status = null;
      if (access.requiresAuth && !user) status = 401;
      else if (access.requiresAuth && roles.length > 0 && !user.roleIds.some((id) => roles.includes(id))) status = 403;
      const needs = !access.requiresAuth ? 'open to everyone' : roles.length > 0 ? `roles ${roles.join(', ')}` : 'any logged-in user';
      return { allowed: status === null, status, reason: `${method}: ${needs}, as declared by the plugin "${plugin}"` };
    });
    if (verdicts.length === 0) return { allowed: false, redirect: null, status: 404, reason: 'No plugin answers at this address' };

    return {
      allowed: verdicts.every((verdict) => verdict.allowed),
      redirect: null,
      status: (verdicts.find((verdict) => !verdict.allowed) || {}).status || null,
      reason: verdicts.map((verdict) => verdict.reason).join(' · '),
    };
  }

  /**
   * Valida JSON5 parsato da UI (impedisce modifica hardcodedRules)
   * @param {string} jsonString - Stringa JSON5 da textarea
   * @param {object} originalHardcodedRules - Regole hardcoded originali (immutabili)
   * @returns {object} - { valid: boolean, errors: array, parsed: object|null }
   */
  validateFromUI(jsonString, originalHardcodedRules) {
    const errors = [];

    // 1. Parsing JSON5
    let parsed;
    try {
      // Usa JSON5.parse se disponibile, altrimenti JSON.parse
      const JSON5 = require('json5');
      parsed = JSON5.parse(jsonString);
    } catch (err) {
      return {
        valid: false,
        errors: [`JSON5 syntax error: ${err.message}`],
        parsed: null
      };
    }

    // 2. Verifica che hardcodedRules non siano state modificate
    const submittedHardcoded = JSON.stringify(parsed.hardcodedRules);
    const originalHardcoded = JSON.stringify(originalHardcodedRules);

    if (submittedHardcoded !== originalHardcoded) {
      errors.push('Cannot modify hardcodedRules section. This section is read-only.');
      return { valid: false, errors, parsed: null };
    }

    // 3. Valida configurazione completa
    const configValidation = this.validateConfig(parsed, true);

    if (!configValidation.valid) {
      return {
        valid: false,
        errors: configValidation.errors,
        parsed: null
      };
    }

    return {
      valid: true,
      errors: [],
      parsed: parsed
    };
  }
}

/** Le tre azioni che `accessManager.applyDefaultPolicy` sa applicare. */
RuleValidator.DEFAULT_POLICY_ACTIONS = Object.freeze(['allow', 'deny', 'requireAuth']);

module.exports = RuleValidator;
