/**
 * navbarRenderer.js
 *
 * Core rendering engine for Bootstrap navbars.
 * Generates HTML for horizontal, vertical and offcanvas navbar types
 * from JSON5 configuration files.
 *
 * Supports:
 * - Sections (left/right) for item positioning
 * - Dropdowns with nested items and dividers
 * - Separators between items
 * - Auth/roles-based visibility filtering
 * - Auto-active page detection
 * - Icons (HTML generic)
 */

const fs = require('fs');
const path = require('path');
const loadJson5 = require('../../../core/loadJson5');
const resolveServingRoot = require('../../../core/servingRootResolver');
const { pathWithPrefix, pathWithoutPrefix } = require('../../../core/pathZoneResolver');
const { validateIconMarkup } = require('./navbarIconValidator');
const { validateLinkHref } = require('./navbarLinkValidator');

// Default settings applied when not specified in the JSON5 file
const DEFAULT_SETTINGS = {
  type: 'horizontal',         // horizontal | vertical | offcanvas
  colorScheme: 'dark',        // dark | light
  bgClass: 'bg-primary',      // Bootstrap background class
  expandAt: 'lg',             // sm | md | lg | xl | xxl
  containerClass: 'container-fluid',
  autoActive: true,            // auto-detect active page
  offcanvasAlways: false,      // true = hamburger always visible
  position: 'start',           // start | end (offcanvas direction / vertical position)
  id: 'navbarMain',            // HTML id for collapse/offcanvas target
};

/**
 * The entries that can be drawn. A navbar file may be written by hand: whatever is not an
 * item (`null`, a number) is left out, instead of taking down every page with that menu.
 * @param {*} items
 * @returns {object[]}
 */
function drawableItems(items) {
  return Array.isArray(items) ? items.filter((item) => item !== null && typeof item === 'object' && !Array.isArray(item)) : [];
}

/**
 * « separator » is meant for the bar and « divider » for a dropdown, but whoever swaps them
 * wants a line all the same: until v4.0.4 it was drawn as a link to nowhere.
 */
const isSeparator = (item) => item.type === 'separator' || item.type === 'divider';

/**
 * Escapes HTML special characters to prevent XSS
 * @param {string} str - String to escape
 * @returns {string} - Escaped string
 */
function escapeHtml(str) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Icon values already reported, so a refused icon is logged ONCE and not on
 * every request.
 *
 * WHY DEDUPLICATED. The renderer runs per request, so warning every time would
 * print the same line for every page view of a site whose navbar carries one bad
 * icon — and a signal people learn to ignore is a signal switched off
 * (REVIEW-2026-12 → G). The set stays small by construction: icon values come
 * from navbar config files, which are finite.
 */
const warnedIcons = new Set();

/**
 * Returns what may be interpolated for an item's `icon`, and reports a refusal.
 *
 * The decision itself lives in navbarIconValidator.js; this wrapper exists so
 * the three interpolation points share one call instead of three copies of the
 * same two lines.
 *
 * @param {*} icon - the raw `icon` field, as read from the navbar file
 * @returns {string} - the markup when accepted, its escaped form when not
 */
function safeIconMarkup(icon) {
  const iconCheck = validateIconMarkup(icon);

  if (!iconCheck.valid && typeof icon === 'string' && !warnedIcons.has(icon)) {
    warnedIcons.add(icon);
    console.warn(
      `[bootstrapNavbar] icon refused and escaped: ${iconCheck.reason}\n` +
      `                  value: ${icon}`
    );
  }

  return iconCheck.safe;
}

/** Refused hrefs already reported: one line per value, as for `warnedIcons`. */
const warnedHrefs = new Set();

/**
 * Returns the served address for an item's `href`, or `#` when it is refused.
 * The item stays in the navbar either way. The result is still to be escaped.
 *
 * @param {*} href - the raw `href` field, as read from the navbar file
 * @param {string} globalPrefix
 * @returns {string}
 */
function safeServedHref(href, globalPrefix) {
  const linkCheck = validateLinkHref(href);

  if (!linkCheck.valid && !warnedHrefs.has(href)) {
    warnedHrefs.add(href);
    console.warn(
      `[bootstrapNavbar] href refused and replaced with "#": ${linkCheck.reason}\n` +
      `                  value: ${JSON.stringify(href)}`
    );
  }

  return pathWithPrefix(linkCheck.safe, globalPrefix);
}

/**
 * Checks if a menu item should be visible based on auth/roles
 * @param {object} item - Menu item with optional requiresAuth, allowedRoles, showWhen
 * @param {object} ctx - Koa context (for session access)
 * @returns {boolean} - true if item should be shown
 */
function isItemVisible(item, ctx) {
  const session = ctx.session || {};
  const isAuthenticated = !!session.authenticated;
  const userRoleIds = (session.user && session.user.roleIds) || [];

  // showWhen shortcut
  if (item.showWhen === 'authenticated' && !isAuthenticated) return false;
  if (item.showWhen === 'unauthenticated' && isAuthenticated) return false;

  // requiresAuth check
  if (item.requiresAuth === true && !isAuthenticated) return false;
  if (item.requiresAuth === false && isAuthenticated) return false;

  // allowedRoles check (only when requiresAuth is true and roles are specified). A single
  // role written without brackets counts as one: it used to be ignored, and everybody saw it.
  const allowedRoles = [].concat(item.allowedRoles ?? []);
  if (item.requiresAuth === true && allowedRoles.length > 0) {
    const hasRole = userRoleIds.some(roleId => allowedRoles.includes(roleId));
    if (!hasRole) return false;
  }

  return true;
}

/**
 * Checks if the given href matches the current page URL
 * @param {string} itemHref - Menu item href
 * @param {string} currentHref - Current full URL (passData.href)
 * @returns {boolean} - true if active
 */
function isActivePage(itemHref, currentHref) {
  if (!itemHref || !currentHref) return false;

  try {
    // Parse the current URL to get the pathname
    const currentUrl = new URL(currentHref);
    const currentPath = currentUrl.pathname;

    // Normalize both paths: read as addresses (« /perché » is « /perch%C3%A9 »), without
    // trailing slashes
    const normalizedItemHref = pathWithoutPrefix(itemHref).replace(/\/+$/, '') || '/';
    const normalizedCurrentPath = pathWithoutPrefix(currentPath).replace(/\/+$/, '') || '/';

    return normalizedItemHref === normalizedCurrentPath;
  } catch (e) {
    // If URL parsing fails, do simple string comparison
    return itemHref === currentHref;
  }
}

/**
 * Renders a single nav item (link)
 * @param {object} item - Item configuration
 * @param {object} settings - Navbar settings
 * @param {string} currentHref - Current page URL
 * @returns {string} - HTML string
 */
function renderNavItem(item, settings, currentHref) {
  const servedHref = safeServedHref(item.href, settings.globalPrefix);
  const isActive = settings.autoActive && isActivePage(servedHref, currentHref);
  const activeClass = isActive ? ' active' : '';
  const ariaCurrent = isActive ? ' aria-current="page"' : '';
  const target = item.target ? ` target="${escapeHtml(item.target)}"` : '';
  const icon = item.icon ? `${safeIconMarkup(item.icon)} ` : '';
  const href = escapeHtml(servedHref);
  const label = escapeHtml(item.label || '');

  return `<li class="nav-item">` +
    `<a class="nav-link${activeClass}" href="${href}"${ariaCurrent}${target}>${icon}${label}</a>` +
    `</li>`;
}

/**
 * Renders a dropdown item inside a dropdown menu
 * @param {object} subItem - Sub-item configuration
 * @param {object} settings - Navbar settings
 * @param {string} currentHref - Current page URL
 * @param {object} ctx - Koa context
 * @returns {string} - HTML string
 */
function renderDropdownSubItem(subItem, settings, currentHref, ctx) {
  // Divider
  if (isSeparator(subItem)) {
    return `<li><hr class="dropdown-divider"></li>`;
  }

  // Check visibility
  if (!isItemVisible(subItem, ctx)) return '';

  const servedHref = safeServedHref(subItem.href, settings.globalPrefix);
  const isActive = settings.autoActive && isActivePage(servedHref, currentHref);
  const activeClass = isActive ? ' active' : '';
  const target = subItem.target ? ` target="${escapeHtml(subItem.target)}"` : '';
  const icon = subItem.icon ? `${safeIconMarkup(subItem.icon)} ` : '';
  const href = escapeHtml(servedHref);
  const label = escapeHtml(subItem.label || '');

  return `<li>` +
    `<a class="dropdown-item${activeClass}" href="${href}"${target}>${icon}${label}</a>` +
    `</li>`;
}

/**
 * Renders a dropdown menu
 * @param {object} item - Dropdown item with nested items array
 * @param {object} settings - Navbar settings
 * @param {string} currentHref - Current page URL
 * @param {object} ctx - Koa context
 * @returns {string} - HTML string
 */
function renderDropdown(item, settings, currentHref, ctx) {
  const icon = item.icon ? `${safeIconMarkup(item.icon)} ` : '';
  const label = escapeHtml(item.label || '');
  const dropdownId = `dropdown-${escapeHtml(settings.id)}-${label.replace(/\s+/g, '-').toLowerCase()}`;

  // Render sub-items
  const subItemsHtml = drawableItems(item.items)
    .map(subItem => renderDropdownSubItem(subItem, settings, currentHref, ctx))
    .filter(html => html !== '')
    .join('\n        ');

  // If no visible sub-items, don't render the dropdown
  if (!subItemsHtml.trim()) return '';

  return `<li class="nav-item dropdown">
      <a class="nav-link dropdown-toggle" href="#" role="button" data-bs-toggle="dropdown" aria-expanded="false" id="${dropdownId}">
        ${icon}${label}
      </a>
      <ul class="dropdown-menu" aria-labelledby="${dropdownId}">
        ${subItemsHtml}
      </ul>
    </li>`;
}

/**
 * Renders a separator (visual spacer between nav items)
 * @returns {string} - HTML string
 */
function renderSeparator() {
  return `<li class="nav-item"><span class="nav-link disabled px-1">|</span></li>`;
}

/**
 * Renders a list of items into nav-items HTML
 * @param {Array} items - Array of item configurations
 * @param {object} settings - Navbar settings
 * @param {string} currentHref - Current page URL
 * @param {object} ctx - Koa context
 * @returns {string} - HTML string of all items
 */
function renderItems(items, settings, currentHref, ctx) {
  return drawableItems(items)
    .map(item => {
      if (isSeparator(item)) {
        return renderSeparator();
      }

      if (!isItemVisible(item, ctx)) return '';

      // Dropdown
      if (item.type === 'dropdown') {
        return renderDropdown(item, settings, currentHref, ctx);
      }

      // Regular nav item
      return renderNavItem(item, settings, currentHref);
    })
    .filter(html => html !== '')
    .join('\n      ');
}

/**
 * Renders a horizontal navbar (standard Bootstrap navbar with collapse)
 * @param {object} config - Full navbar configuration
 * @param {object} settings - Merged settings
 * @param {string} currentHref - Current page URL
 * @param {object} ctx - Koa context
 * @returns {string} - Complete HTML
 */
function renderHorizontal(config, settings, currentHref, ctx) {
  const sections = config.sections || {};
  const leftItems = renderItems(sections.left || [], settings, currentHref, ctx);
  const rightItems = renderItems(sections.right || [], settings, currentHref, ctx);

  const expandClass = `navbar-expand-${escapeHtml(settings.expandAt)}`;
  const colorSchemeAttr = `data-bs-theme="${escapeHtml(settings.colorScheme)}"`;

  return `<nav class="navbar ${expandClass} ${escapeHtml(settings.bgClass)}" ${colorSchemeAttr}>
  <div class="${escapeHtml(settings.containerClass)}">
    <button class="navbar-toggler" type="button" data-bs-toggle="collapse" data-bs-target="#${escapeHtml(settings.id)}" aria-controls="${escapeHtml(settings.id)}" aria-expanded="false" aria-label="Toggle navigation">
      <span class="navbar-toggler-icon"></span>
    </button>
    <div class="collapse navbar-collapse" id="${escapeHtml(settings.id)}">
      <ul class="navbar-nav me-auto mb-2 mb-${escapeHtml(settings.expandAt)}-0">
      ${leftItems}
      </ul>
      <ul class="navbar-nav mb-2 mb-${escapeHtml(settings.expandAt)}-0">
      ${rightItems}
      </ul>
    </div>
  </div>
</nav>`;
}

/**
 * Renders a vertical navbar (sidebar)
 * @param {object} config - Full navbar configuration
 * @param {object} settings - Merged settings
 * @param {string} currentHref - Current page URL
 * @param {object} ctx - Koa context
 * @returns {string} - Complete HTML
 */
function renderVertical(config, settings, currentHref, ctx) {
  const sections = config.sections || {};
  const leftItems = renderItems(sections.left || [], settings, currentHref, ctx);
  const rightItems = renderItems(sections.right || [], settings, currentHref, ctx);

  const colorSchemeAttr = `data-bs-theme="${escapeHtml(settings.colorScheme)}"`;
  const positionClass = settings.position === 'end' ? 'ms-auto' : '';

  return `<nav class="navbar ${escapeHtml(settings.bgClass)} flex-column align-items-stretch p-3 ${positionClass}" ${colorSchemeAttr} id="${escapeHtml(settings.id)}">
  <ul class="navbar-nav flex-column">
    ${leftItems}
  </ul>
  ${rightItems ? `<hr class="my-2">
  <ul class="navbar-nav flex-column">
    ${rightItems}
  </ul>` : ''}
</nav>`;
}

/**
 * Renders an offcanvas navbar
 * @param {object} config - Full navbar configuration
 * @param {object} settings - Merged settings
 * @param {string} currentHref - Current page URL
 * @param {object} ctx - Koa context
 * @returns {string} - Complete HTML
 */
function renderOffcanvas(config, settings, currentHref, ctx) {
  const sections = config.sections || {};
  const leftItems = renderItems(sections.left || [], settings, currentHref, ctx);
  const rightItems = renderItems(sections.right || [], settings, currentHref, ctx);

  const offcanvasId = `${escapeHtml(settings.id)}-offcanvas`;
  const offcanvasPosition = settings.position === 'end' ? 'offcanvas-end' : 'offcanvas-start';
  const colorSchemeAttr = `data-bs-theme="${escapeHtml(settings.colorScheme)}"`;

  // If offcanvasAlways is true, don't add navbar-expand-* (hamburger always visible)
  // If false, use navbar-expand-{expandAt} (collapses below breakpoint)
  const expandClass = settings.offcanvasAlways ? '' : `navbar-expand-${escapeHtml(settings.expandAt)}`;

  return `<nav class="navbar ${expandClass} ${escapeHtml(settings.bgClass)}" ${colorSchemeAttr}>
  <div class="${escapeHtml(settings.containerClass)}">
    <button class="navbar-toggler" type="button" data-bs-toggle="offcanvas" data-bs-target="#${offcanvasId}" aria-controls="${offcanvasId}" aria-label="Toggle navigation">
      <span class="navbar-toggler-icon"></span>
    </button>
    <div class="offcanvas ${offcanvasPosition}" tabindex="-1" id="${offcanvasId}" aria-labelledby="${offcanvasId}-label">
      <div class="offcanvas-header">
        <h5 class="offcanvas-title" id="${offcanvasId}-label">&nbsp;</h5>
        <button type="button" class="btn-close" data-bs-dismiss="offcanvas" aria-label="Close"></button>
      </div>
      <div class="offcanvas-body">
        <ul class="navbar-nav me-auto mb-2 mb-${escapeHtml(settings.expandAt)}-0">
        ${leftItems}
        </ul>
        <ul class="navbar-nav mb-2 mb-${escapeHtml(settings.expandAt)}-0">
        ${rightItems}
        </ul>
      </div>
    </div>
  </div>
</nav>`;
}

/**
 * The content of a navbar file, read again only when the file changes: the panel saves it
 * and a person may edit it by hand. Until v4.0.4 it was read once and for all, so the
 * panel said « saved » and the site kept showing the old menu until it was restarted.
 *
 * A file that does not parse does not take away the menu in use.
 *
 * @param {string} filePath
 * @param {Map<string, {version: string, config: object|null}>} cache
 * @returns {object|null}
 */
function loadConfig(filePath, cache) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (_) {
    console.warn(`[bootstrapNavbar] File not found: ${filePath}`);
    cache.delete(filePath);
    return null;
  }

  // The inode too: two saves in the same instant, of the same length, are two files.
  const version = `${stat.mtimeMs}-${stat.size}-${stat.ino}`;
  const known = cache.get(filePath);
  if (known && known.version === version) return known.config;

  let config = known ? known.config : null;
  try {
    config = loadJson5(filePath);
  } catch (error) {
    console.error(`[bootstrapNavbar] Error parsing ${filePath}${config ? ' (the previous version stays in use)' : ''}:`, error.message);
  }
  cache.set(filePath, { version, config });
  return config;
}

/**
 * Main render function. Reads a navbar.{name}.json5 file and generates HTML.
 *
 * @param {object} options - Render options
 * @param {string} options.name - Navbar name (matches navbar.{name}.json5)
 * @param {string} [options.configDir] - Directory where to search for navbar config,
 *   relative to the serving root. If omitted, searches in template's directory.
 * @param {object} [options.settingsOverrides] - Optional overrides for settings
 * @param {object} passData - The passData object from the EJS template
 * @param {boolean} isDebugMode - If true, re-reads file on every call (no cache)
 * @param {Map} cache - Cache map for parsed navbar configs
 * @param {object} [servingConfig] - Serving configuration for configDir resolution
 * @param {string} [servingConfig.projectRoot] - Absolute path to project root
 * @param {object} [servingConfig.servingPaths] - Paths from ital8Config.json5
 * @returns {string} - Generated HTML string, or empty string on error
 */
function render(options, passData, isDebugMode, cache, servingConfig) {
  const { name } = options;

  if (!name) {
    console.warn('[bootstrapNavbar] render() called without a name');
    return '';
  }

  if (!passData || !passData.filePath) {
    console.warn('[bootstrapNavbar] render() called without passData or passData.filePath');
    return '';
  }

  // Determine the directory where to search for the navbar config file
  let configSearchDir;

  if (options.configDir != null && options.configDir !== '') {
    // ── configDir mode: resolve relative to the serving root ──────────────
    if (!servingConfig || !servingConfig.projectRoot || !servingConfig.servingPaths) {
      console.warn('[bootstrapNavbar] configDir specified but servingConfig not available. Ignoring configDir.');
      configSearchDir = path.dirname(passData.filePath);
    } else {
      const rootInfo = resolveServingRoot(
        passData.filePath,
        servingConfig.projectRoot,
        servingConfig.servingPaths
      );

      if (!rootInfo) {
        console.warn(
          `[bootstrapNavbar] configDir not supported for file: ${passData.filePath} ` +
          `(admin root level or unknown serving context). Ignoring configDir.`
        );
        return '';
      }

      // Normalize configDir: with and without leading '/' are equivalent
      // Both '/subdir' and 'subdir' resolve to {root}/subdir/
      const normalizedConfigDir = options.configDir.replace(/^\/+/, '');

      // Resolve configDir relative to the serving root
      const resolvedDir = path.resolve(rootInfo.root, normalizedConfigDir);

      // Security: ensure resolved path stays within the serving root
      // Blocks path traversal attacks (e.g., configDir: '../../etc')
      const isWithinRoot = resolvedDir === rootInfo.root ||
        resolvedDir.startsWith(rootInfo.root + path.sep);

      if (!isWithinRoot) {
        console.warn(
          `[bootstrapNavbar] Security: configDir "${options.configDir}" resolves outside ` +
          `serving root "${rootInfo.root}". Access denied.`
        );
        return '';
      }

      configSearchDir = resolvedDir;

      // Always log the resolved path (both debug and production)
      console.log(
        `[bootstrapNavbar] configDir resolved: "${options.configDir}" → "${resolvedDir}" ` +
        `(root: "${rootInfo.root}", context: "${rootInfo.context}")`
      );
    }
  } else {
    // ── Default mode: search in the same directory as the calling template ──
    configSearchDir = path.dirname(passData.filePath);
  }

  const navbarFileName = `navbar.${name}.json5`;
  const navbarFilePath = path.join(configSearchDir, navbarFileName);

  const config = loadConfig(navbarFilePath, isDebugMode ? new Map() : cache);
  if (!config) return '';

  // Merge settings: defaults < file settings < runtime overrides
  const settings = {
    ...DEFAULT_SETTINGS,
    ...(config.settings || {}),
    ...(options.settingsOverrides || {}),
    // Not a setting: hrefs in navbar files are logical, links need the served path.
    globalPrefix: passData.globalPrefix || '',
  };

  const currentHref = passData.href || '';
  const ctx = passData.ctx || {};

  // Render based on type
  switch (settings.type) {
    case 'vertical':
      return renderVertical(config, settings, currentHref, ctx);

    case 'offcanvas':
      return renderOffcanvas(config, settings, currentHref, ctx);

    case 'horizontal':
    default:
      return renderHorizontal(config, settings, currentHref, ctx);
  }
}

module.exports = {
  render,
  drawableItems,
  isSeparator,
  // Exported for testing
  isItemVisible,
  isActivePage,
  escapeHtml,
};
