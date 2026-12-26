/**
 * navbarValidator.js
 *
 * Validates navbar JSON5 configuration:
 * - JSON5 syntax
 * - Required structure (settings, sections)
 * - Settings values
 * - Item structure
 * - Internal link existence
 *
 * An error stops the save, so it is only for what the site would leave out or draw wrong.
 * What it draws well — a menu without `settings`, an entry with an icon and no label — can
 * always be saved: at most a warning.
 */

const fs = require('fs');
const path = require('path');
const JSON5 = require('json5');

// Single source of truth for what `icon` and `href` may contain: the rules live in the
// service plugin, next to the renderer that enforces them. A second copy here
// would be a second rule, and the two would drift (as validator and dispatcher
// already did once, on `access`).
const { validateIconMarkup } = require('../../bootstrapNavbar/lib/navbarIconValidator');
const { validateLinkHref } = require('../../bootstrapNavbar/lib/navbarLinkValidator');

const VALID_TYPES = ['horizontal', 'vertical', 'offcanvas'];
const VALID_EXPAND_AT = ['sm', 'md', 'lg', 'xl', 'xxl'];
const VALID_COLOR_SCHEMES = ['dark', 'light'];
const VALID_POSITIONS = ['start', 'end'];
const VALID_SHOW_WHEN = ['authenticated', 'unauthenticated'];
const VALID_ITEM_TYPES = ['dropdown', 'separator', 'divider'];

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Validates a navbar JSON5 string
 * @param {string} content - JSON5 content string
 * @param {object} options - Validation options
 * @param {string} options.wwwDir - Absolute path to wwwPath (for link validation)
 * @param {string} options.linkValidationSeverity - "warning" or "error"
 * @param {object} [options.roleData] - Role data from userRole.json5 for role validation
 * @returns {object} - { valid: boolean, errors: string[], warnings: string[] }
 */
function validate(content, options = {}) {
  const errors = [];
  const warnings = [];

  // 1. Parse JSON5
  let config;
  try {
    config = JSON5.parse(content);
  } catch (parseErr) {
    errors.push(`JSON5 syntax error: ${parseErr.message}`);
    return { valid: false, errors, warnings };
  }

  // 2. Check required top-level structure
  if (!isPlainObject(config)) {
    return { valid: false, errors: ['The file must contain an object: { settings: { … }, sections: { … } }'], warnings };
  }

  if (config.settings !== undefined && !isPlainObject(config.settings)) {
    errors.push('Invalid "settings": it must be an object');
  }

  if (!isPlainObject(config.sections)) {
    errors.push('Missing or invalid "sections" object');
  }

  // If structure is broken, stop here
  if (errors.length > 0) {
    return { valid: false, errors, warnings };
  }

  // 3. Validate settings
  validateSettings(config.settings || {}, errors, warnings);

  // 4. Validate sections
  for (const side of ['left', 'right']) {
    const items = config.sections[side];
    if (items === undefined) continue;
    // Anything else is not drawn at all: the menu would disappear without a word.
    if (!Array.isArray(items)) errors.push(`sections.${side}: must be an array of items`);
    else validateItems(items, `sections.${side}`, errors, warnings, options);
  }

  return { valid: errors.length === 0, errors, warnings };
}

/**
 * Validates the settings object
 */
function validateSettings(settings, errors, warnings) {
  // type
  if (settings.type && !VALID_TYPES.includes(settings.type)) {
    errors.push(`settings.type: invalid value "${settings.type}". Must be one of: ${VALID_TYPES.join(', ')}`);
  }

  // id: without one the renderer has its own
  if (settings.id === undefined) {
    warnings.push('settings.id: missing, "navbarMain" is used. Two navbars in the same page need one each');
  } else if (typeof settings.id !== 'string' || settings.id.trim() === '') {
    errors.push('settings.id: must be a non-empty string');
  }

  // colorScheme
  if (settings.colorScheme && !VALID_COLOR_SCHEMES.includes(settings.colorScheme)) {
    warnings.push(`settings.colorScheme: unexpected value "${settings.colorScheme}". Expected: ${VALID_COLOR_SCHEMES.join(', ')}`);
  }

  // expandAt
  if (settings.expandAt && !VALID_EXPAND_AT.includes(settings.expandAt)) {
    warnings.push(`settings.expandAt: unexpected value "${settings.expandAt}". Expected: ${VALID_EXPAND_AT.join(', ')}`);
  }

  // position
  if (settings.position && !VALID_POSITIONS.includes(settings.position)) {
    warnings.push(`settings.position: unexpected value "${settings.position}". Expected: ${VALID_POSITIONS.join(', ')}`);
  }

  // autoActive
  if (settings.autoActive !== undefined && typeof settings.autoActive !== 'boolean') {
    warnings.push('settings.autoActive: expected boolean value');
  }

  // offcanvasAlways
  if (settings.offcanvasAlways !== undefined && typeof settings.offcanvasAlways !== 'boolean') {
    warnings.push('settings.offcanvasAlways: expected boolean value');
  }
}

/**
 * Validates an array of items
 */
function validateItems(items, sectionPath, errors, warnings, options) {
  items.forEach((item, index) => {
    const itemPath = `${sectionPath}[${index}]`;

    if (!isPlainObject(item)) {
      errors.push(`${itemPath}: must be an object, found ${JSON.stringify(item)}`);
      return;
    }

    // Separator and divider have no required fields
    if (item.type === 'separator' || item.type === 'divider') {
      return;
    }

    // `icon` is the one field the renderer interpolates as raw HTML
    if (item.icon) {
      const iconCheck = validateIconMarkup(item.icon);
      if (!iconCheck.valid) {
        errors.push(`${itemPath}.icon: ${iconCheck.reason}`);
      }
    }

    // Something to read, or an icon: social networks and the home often have only that
    if (item.label ? typeof item.label !== 'string' : !item.icon) {
      errors.push(`${itemPath}: ${item.type === 'dropdown' ? 'dropdown' : 'item'} must have a "label" string, or an icon`);
    }

    // Dropdown
    if (item.type === 'dropdown') {
      if (!item.items || !Array.isArray(item.items)) {
        errors.push(`${itemPath}: dropdown must have an "items" array`);
      } else {
        validateItems(item.items, `${itemPath}.items`, errors, warnings, options);
      }
      validateVisibility(item, itemPath, warnings, options);
      return;
    }

    // An address that runs code when clicked (`javascript:`)
    const linkCheck = validateLinkHref(item.href);
    if (!linkCheck.valid) {
      errors.push(`${itemPath}.href: ${linkCheck.reason}`);
    }

    // Validate href link
    if (item.href && typeof item.href === 'string') {
      validateInternalLink(item.href, itemPath, errors, warnings, options);
    }

    // showWhen validation
    if (item.showWhen && !VALID_SHOW_WHEN.includes(item.showWhen)) {
      warnings.push(`${itemPath}.showWhen: unexpected value "${item.showWhen}". Expected: ${VALID_SHOW_WHEN.join(', ')}`);
    }

    validateVisibility(item, itemPath, warnings, options);
  });
}

/**
 * Validates visibility fields (requiresAuth, allowedRoles)
 */
function validateVisibility(item, itemPath, warnings, options) {
  // allowedRoles should be an array of numbers
  if (item.allowedRoles !== undefined) {
    if (!Array.isArray(item.allowedRoles)) {
      warnings.push(`${itemPath}.allowedRoles: should be an array`);
    } else if (options.roleData) {
      // Validate role IDs exist
      for (const roleId of item.allowedRoles) {
        if (typeof roleId !== 'number') {
          warnings.push(`${itemPath}.allowedRoles: role ID "${roleId}" is not a number`);
        } else if (options.roleData.roles && !options.roleData.roles[String(roleId)]) {
          warnings.push(`${itemPath}.allowedRoles: role ID ${roleId} not found in userRole.json5`);
        }
      }
    }
  }

  // requiresAuth should be boolean
  if (item.requiresAuth !== undefined && typeof item.requiresAuth !== 'boolean') {
    warnings.push(`${itemPath}.requiresAuth: expected boolean value`);
  }
}

/**
 * Validates internal links (starting with /)
 */
function validateInternalLink(href, itemPath, errors, warnings, options) {
  // Only validate links starting with /
  if (!href.startsWith('/')) return;

  // Skip API routes, anchors, query-only
  if (href.startsWith('/api/')) return;
  if (href === '/') return; // Root is always valid
  if (href.startsWith('/#')) return;

  if (!options.wwwDir) return;

  // Determine the expected file path
  // Remove query string and hash
  let cleanHref = href.split('?')[0].split('#')[0];

  // Handle different serving contexts
  let filePath;
  if (cleanHref.startsWith('/admin')) {
    // Admin pages - skip validation for now
    return;
  } else if (cleanHref.startsWith('/pluginPages/')) {
    // Plugin pages - skip validation for now
    return;
  } else {
    // www pages
    filePath = path.join(options.wwwDir, cleanHref);
  }

  // Check if file exists
  if (!fs.existsSync(filePath)) {
    // Also try adding .ejs extension if not present
    if (!cleanHref.endsWith('.ejs') && fs.existsSync(filePath + '.ejs')) {
      return; // Found with .ejs extension
    }

    // Check if it's a directory with index.ejs
    if (fs.existsSync(path.join(filePath, 'index.ejs'))) {
      return; // Directory with index
    }

    const message = `${itemPath}.href: internal link "${href}" - target file not found`;
    if (options.linkValidationSeverity === 'error') {
      errors.push(message);
    } else {
      warnings.push(message);
    }
  }
}

module.exports = {
  validate,
  VALID_TYPES,
  VALID_EXPAND_AT,
  VALID_COLOR_SCHEMES,
  VALID_POSITIONS,
  VALID_SHOW_WHEN,
};
