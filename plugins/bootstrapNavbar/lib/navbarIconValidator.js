'use strict';

/**
 * navbarIconValidator - the closed form allowed in a navbar item's `icon` field.
 *
 * WHY THIS EXISTS. `icon` is the one navbar field `navbarRenderer.js`
 * interpolates WITHOUT escaping (three call sites), because it is meant to carry
 * an icon-font element such as `<i class="bi bi-house"></i>`. A navbar reaches
 * EVERY page that renders it, so "trusted" has to mean something checkable
 * rather than "whoever happened to be able to write the file".
 *
 * The check is an ALLOWLIST of a closed form, NOT a sanitizer. A blocklist of
 * dangerous substrings must be maintained forever and loses anyway
 * (`<svg/onload=>`, an event handler spelled with a zero-width character, an
 * attribute smuggled through an unquoted value). Here the accepted shape is
 * small enough to describe in one regular expression, and everything else is
 * refused.
 *
 * ACCEPTED: one `<i>` or `<span>` element, carrying ONLY a `class` attribute,
 * every class of which matches VALID_ICON_CLASSES, with empty content.
 * REFUSED: any other tag, any additional attribute (event handlers included),
 * nested elements, any text content, and self-closing syntax (`<i ... />` is
 * not self-closing in HTML: browsers read it as an open tag).
 *
 * Measured when this module was written: all 112 `icon` values shipped in the
 * repository (test fixtures, demo data and the 5 GUI templates) have exactly the
 * form `<i class='bi bi-NAME'></i>`, so the allowlist refuses none of them.
 *
 * NOT COVERED ON PURPOSE: `aria-hidden="true"`, which Bootstrap recommends on a
 * decorative icon, is refused today because no shipped icon uses it and adding
 * an attribute allowlist is a separate decision. The place to make it is the
 * shape regex below, plus a constant naming the allowed attributes.
 */

const escapeHtml = require('../../../core/escapeHtml');

/** The only elements an icon may be. */
const VALID_ICON_TAGS = ['i', 'span'];

/**
 * The classes an icon element may carry.
 *
 * Entries are PATTERNS, not literal class names, because an icon family is an
 * open set: Bootstrap Icons alone ships ~2000 names, and listing them would be a
 * list to maintain instead of a rule to apply. A class name cannot execute
 * anything by itself - the allowlist is here to keep the attribute from being a
 * place where something else hides.
 */
const VALID_ICON_CLASSES = [
  /^bi$/,                              // Bootstrap Icons - family class
  /^bi-[a-z0-9]+(?:-[a-z0-9]+)*$/,     // Bootstrap Icons - the icon itself
  /^fa[srbl]?$/,                       // Font Awesome - family classes (fa, fas, far, fab, fal)
  /^fa-[a-z0-9]+(?:-[a-z0-9]+)*$/,     // Font Awesome - the icon itself
  /^m[se]-[0-5]$/,                     // Bootstrap spacing utilities - margin start/end
];

/**
 * The whole accepted shape, in one expression.
 *
 * Group 1 is the tag, group 2 the quote character, group 3 the class list.
 * Nothing may sit between the class attribute and `>`, which is what keeps a
 * second attribute out; the content must be empty; the closing tag must be the
 * same element.
 */
const ICON_SHAPE = /^<([a-z]+)\s+class=(["'])([^"'<>]*)\2\s*>\s*<\/([a-z]+)>$/i;

/**
 * Decides whether an `icon` value may be interpolated as raw HTML.
 *
 * @param {*} icon - the raw `icon` field, as read from the navbar file
 * @returns {{valid: boolean, reason: string|null, safe: string}}
 *   `safe` is what a renderer should interpolate: the markup itself when it is
 *   accepted, its escaped form when it is not. Callers that need to report the
 *   problem read `reason`; callers that only need to render read `safe`.
 */
function validateIconMarkup(icon) {
  if (typeof icon !== 'string') {
    return { valid: false, reason: 'icon must be a string', safe: '' };
  }

  const markup = icon.trim();
  if (markup === '') {
    return { valid: false, reason: 'icon is empty', safe: '' };
  }

  const shape = ICON_SHAPE.exec(markup);
  if (!shape) {
    return {
      valid: false,
      reason: `icon must be a single <${VALID_ICON_TAGS.join('> or <')}> element carrying only a class attribute, with empty content`,
      safe: escapeHtml(icon),
    };
  }

  const openTag = shape[1].toLowerCase();
  const closeTag = shape[4].toLowerCase();

  if (openTag !== closeTag) {
    return { valid: false, reason: `icon opens <${openTag}> and closes </${closeTag}>`, safe: escapeHtml(icon) };
  }

  if (!VALID_ICON_TAGS.includes(openTag)) {
    return {
      valid: false,
      reason: `icon tag <${openTag}> is not allowed (allowed: <${VALID_ICON_TAGS.join('>, <')}>)`,
      safe: escapeHtml(icon),
    };
  }

  const classes = shape[3].trim().split(/\s+/).filter(Boolean);
  if (classes.length === 0) {
    return { valid: false, reason: 'icon must carry at least one class', safe: escapeHtml(icon) };
  }

  for (const cssClass of classes) {
    if (!VALID_ICON_CLASSES.some((allowed) => allowed.test(cssClass))) {
      return { valid: false, reason: `icon class "${cssClass}" is not on the allowlist`, safe: escapeHtml(icon) };
    }
  }

  return { valid: true, reason: null, safe: markup };
}

module.exports = {
  validateIconMarkup,
  VALID_ICON_TAGS,
  VALID_ICON_CLASSES,
};
