'use strict';

/**
 * navbarLinkValidator - which addresses a navbar item's `href` may carry.
 *
 * WHY THIS EXISTS. `navbarRenderer.js` escapes `href`, which keeps the value
 * inside its attribute but says nothing about where the link goes. A
 * `javascript:` address needs no quote to escape: whoever clicks it runs that
 * code with their own session. Role 1 can edit a navbar and a navbar is on every
 * page, so one click by a root was enough to act as root.
 *
 * HOW THE SCHEME IS READ. With `new URL()`, the same parser browsers follow, and
 * not with a regular expression: `JaVaScRiPt:`, a leading space and a tab in the
 * middle (`java<TAB>script:`) are all the same address to a browser (measured in
 * Chromium), and each of them is a hole in a hand-written pattern.
 *
 * WHY A LIST OF REFUSED SCHEMES, while icons use an allowlist. The dangerous
 * spellings of an HTML fragment are endless; the schemes that execute what they
 * carry are these three. An allowlist would instead break legitimate links to
 * applications (`whatsapp:`, `tg:`, `geo:`...).
 */

/** Schemes whose address IS the content to run, rather than a place to go. */
const REFUSED_LINK_SCHEMES = ['javascript:', 'data:', 'vbscript:'];

/** Only used to resolve relative links; it never reaches the page. */
const PARSING_BASE = 'http://navbar.invalid/';

/**
 * Decides whether an `href` value may become a link.
 *
 * @param {*} href - the raw `href` field, as read from the navbar file
 * @returns {{valid: boolean, reason: string|null, safe: string}}
 *   `safe` is what a renderer should use (still to be HTML-escaped): the value
 *   itself when accepted, `#` when refused or missing.
 */
function validateLinkHref(href) {
  if (href === undefined || href === null || href === '') {
    return { valid: true, reason: null, safe: '#' };
  }
  if (typeof href !== 'string') {
    return { valid: false, reason: 'href must be a string', safe: '#' };
  }

  let scheme;
  try {
    scheme = new URL(href, PARSING_BASE).protocol;
  } catch (_) {
    // Not an address a browser can follow either (e.g. "http://"): a broken
    // link, not a dangerous one.
    return { valid: true, reason: null, safe: href };
  }

  if (REFUSED_LINK_SCHEMES.includes(scheme)) {
    return { valid: false, reason: `href scheme "${scheme}" is not allowed: it runs code when clicked`, safe: '#' };
  }
  return { valid: true, reason: null, safe: href };
}

module.exports = { validateLinkHref };
