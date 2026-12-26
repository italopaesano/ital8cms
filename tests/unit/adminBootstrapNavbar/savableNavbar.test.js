/**
 * Since a wrong navbar cannot be saved, « wrong » must mean one thing only: the site would
 * leave something out, or draw it differently from how it was written. A validator stricter
 * than that locks the panel on menus that work: an entry with only an icon, a file without
 * `settings`. A looser one says « saved » and something disappears.
 *
 * So the validator is not compared with a list, but with what the site draws: every
 * combination of values, one entry at a time.
 */

'use strict';

const navbarRenderer = require('../../../plugins/bootstrapNavbar/lib/navbarRenderer');
const { validate } = require('../../../plugins/adminBootstrapNavbar/lib/navbarValidator');

const ABSENT = Symbol('absent');
const HOUSE = '<i class="bi bi-house"></i>';
const LABELS = [ABSENT, 'Voce', 'L\'uno & l\'altro', '', null, 5, ['a'], {}];
const ICONS = [ABSENT, HOUSE, '', null, '<b>x</b>', 5];
const HREFS = [ABSENT, '/', '/chi-siamo.ejs?a=1&b=2', 'https://example.com/', 'mailto:a@example.com', '#sotto', '', null, 'javascript:alert(1)', 5];

beforeAll(() => {
  for (const method of ['log', 'warn', 'error']) jest.spyOn(console, method).mockImplementation(() => {});
  jest.spyOn(require('fs'), 'statSync').mockReturnValue({ mtimeMs: 1, size: 1, ino: 1 });
});
afterAll(() => jest.restoreAllMocks());

const onTheSite = (config) => navbarRenderer.render(
  { name: 'x' },
  { filePath: '/www/p.ejs', href: 'http://localhost/', ctx: { session: {} } },
  false, new Map([['/www/navbar.x.json5', { version: '1-1-1', config }]]),
);
const unescapeHtml = (text) => text.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const without = (item) => Object.fromEntries(Object.entries(item).filter(([, value]) => value !== ABSENT));

/** Is the entry in the page, as it was written? Read from the page, not from the rules. */
function isThere(item, html, linkClass) {
  const [, attributes, inside] = new RegExp(`<a class="${linkClass}[^"]*"([^>]*)>([\\s\\S]*?)</a>`).exec(html) || [];
  if (inside === undefined) return false;
  const icon = item.icon ? inside.includes(item.icon) : !inside.includes('<');
  const text = unescapeHtml(inside.replace(/<[^>]*>/g, '')).trim();
  const href = unescapeHtml(/href="([^"]*)"/.exec(attributes)[1]);
  return icon && text === String(item.label || '') && href === (item.href || '#') && (text !== '' || Boolean(item.icon));
}

test('an entry can be saved if and only if the site shows it as it was written', () => {
  const disagree = [];
  const count = { yes: 0, no: 0 };
  for (const label of LABELS) for (const icon of ICONS) for (const href of HREFS) {
    const item = without({ label, icon, href });
    for (const [where, config, linkClass] of [
      ['in the bar', { sections: { right: [item] } }, 'nav-link'],
      ['in a dropdown', { sections: { left: [{ type: 'dropdown', label: 'D', items: [item] }] } }, 'dropdown-item'],
    ]) {
      const shown = isThere(item, onTheSite(config), linkClass);
      const { valid, errors } = validate(JSON.stringify(config));
      count[shown ? 'yes' : 'no'] += 1;
      if (valid !== shown) disagree.push(`${JSON.stringify(item)} ${where}: ${shown ? `shown, but refused (${errors})` : 'saved, but not shown'}`);
    }
  }
  if (disagree.length > 0) throw new Error(`${disagree.length} entries on which the panel and the site disagree:\n  ${disagree.slice(0, 20).join('\n  ')}`);
  expect([count.yes > 100, count.no > 100]).toEqual([true, true]); // both cases were really there
});

test.each([
  [undefined, true], [{}, true], [{ id: 'menu' }, true], [{ bgClass: 'bg-dark' }, true], [{ type: 'vertical' }, true], [{ type: 'offcanvas', id: 'm' }, true],
  [{ id: '' }, false], [{ id: 5 }, false], [{ id: null }, false], [{ type: 'boh' }, false], [5, false], ['x', false], [[], false],
])('settings %j: can be saved → %s', (settings, savable) => {
  const config = { settings, sections: { left: [{ label: 'Voce', href: '/' }] } };
  expect(validate(JSON.stringify(config)).valid).toBe(savable);
  if (!savable) return;
  const html = onTheSite(config);
  expect(html).toContain('Voce');
  expect(html).toContain(`id="${settings?.id || 'navbarMain'}`);
});

// « divider » in the bar, or « separator » in a dropdown, was drawn as a link to nowhere.
test.each(['separator', 'divider'])('%s is a line wherever it is, for the panel and for the site', (type) => {
  const config = { sections: { left: [{ type }, { type: 'dropdown', label: 'D', items: [{ type }, { label: 'Voce', href: '/' }] }] } };
  expect(validate(JSON.stringify(config)).errors).toEqual([]);
  const html = onTheSite(config);
  expect(html.match(/<a /g)).toHaveLength(2); // the dropdown and its entry
  expect([html.includes('<span class="nav-link disabled px-1">|</span>'), html.includes('<hr class="dropdown-divider">')]).toEqual([true, true]);
});

test('a dropdown can have only an icon, but not nothing at all', () => {
  const dropdown = (more) => ({ sections: { right: [{ type: 'dropdown', items: [{ label: 'Profilo', href: '/' }], ...more }] } });
  expect(validate(JSON.stringify(dropdown({ icon: HOUSE }))).errors).toEqual([]);
  expect(onTheSite(dropdown({ icon: HOUSE }))).toMatch(new RegExp(`dropdown-toggle[^>]*>\\s*${HOUSE}`));
  expect(validate(JSON.stringify(dropdown({}))).valid).toBe(false);
  expect(validate(JSON.stringify(dropdown({ icon: HOUSE, items: undefined }))).valid).toBe(false);
});
