/**
 * The `href` field of navbar items: a link must not run code.
 *
 * The renderer escaped `href`, so the value stayed inside its attribute, but a
 * `javascript:` address needs no quotes. Measured in Chromium: every payload in
 * the first group below ran on click, whatever its spelling.
 *
 * Like navbarIconValidator.test.js, this renders a real navbar: a test of the
 * function alone would stay green if a renderer call were dropped.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '../../..');
const { validateLinkHref } = require(path.join(ROOT, 'plugins/bootstrapNavbar/lib/navbarLinkValidator'));
const renderer = require(path.join(ROOT, 'plugins/bootstrapNavbar/lib/navbarRenderer'));
const navbarValidator = require(path.join(ROOT, 'plugins/adminBootstrapNavbar/lib/navbarValidator'));

const HOSTILE = {
  plain: 'javascript:alert(1)',
  mixedCase: 'JaVaScRiPt:alert(1)',
  leadingSpace: '  javascript:alert(1)',
  tabInside: 'java\tscript:alert(1)',
  newlineInside: 'java\nscript:alert(1)',
  leadingControl: '\u0001javascript:alert(1)',
  dataUrl: 'data:text/html,<script>alert(1)</script>',
  vbscript: 'vbscript:msgbox(1)',
  notAString: ['javascript:alert(1)'],
};

const LEGITIMATE = [
  '/', '/about.ejs', '/shop?x=1#top', '#section', '?lang=en', 'relative/page', '../up',
  'https://example.com/a?b=c', '//cdn.example.com/x', 'mailto:a@example.com', 'tel:+39061234',
  'whatsapp://send?text=ciao', '/javascript:not-a-scheme', '/guide/javascript',
];

/** hrefs of the plain item and of the dropdown sub-item, as the browser reads them. */
function renderedHrefs(href, globalPrefix = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'navbar-link-'));
  try {
    fs.writeFileSync(path.join(dir, 'navbar.links.json5'), JSON.stringify({
      settings: { id: 'navbarMain', autoActive: true },
      sections: { left: [
        { label: 'Item', href },
        { type: 'dropdown', label: 'Menu', items: [{ label: 'SubItem', href }] },
      ] },
    }), 'utf8');
    const html = renderer.render(
      { name: 'links' },
      { ctx: { session: null }, href: 'http://localhost/', filePath: path.join(dir, 'index.ejs'), globalPrefix },
      true, null, null
    );
    return ['nav-link', 'dropdown-item'].map((cls) => {
      const match = html.match(new RegExp(`<a class="${cls}(?: active)?" href="([^"]*)"`));
      if (!match) throw new Error(`No "${cls}" link in the rendered navbar:\n${html}`);
      return match[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('hostile href', () => {
  let warn;
  beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => warn.mockRestore());

  test.each(Object.entries(HOSTILE))('%s → both links become "#", item still visible', (_name, href) => {
    expect(validateLinkHref(href)).toEqual({ valid: false, reason: expect.stringContaining('href'), safe: '#' });
    expect(renderedHrefs(href)).toEqual(['#', '#']);
  });

  test.each(Object.entries(HOSTILE))('%s → the admin GUI reports an error', (_name, href) => {
    const settings = { type: 'horizontal', id: 'navbarMain' };
    const items = [{ label: 'x', href }, { type: 'dropdown', label: 'm', items: [{ label: 'y', href }] }];
    const result = navbarValidator.validate(JSON.stringify({ settings, sections: { left: items } }));
    expect(result.valid).toBe(false);
    expect(result.errors.filter((e) => /\.href: href/.test(e))).toHaveLength(2);
  });

  test('one warning per value, not one per page view, and it names the value', () => {
    const href = 'javascript:void("dedupe")';
    renderedHrefs(href);
    renderedHrefs(href);
    const lines = warn.mock.calls.map((args) => String(args[0])).filter((l) => l.includes('href refused'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('javascript:void');
  });
});

describe('legitimate href', () => {
  test.each(LEGITIMATE)('%s → unchanged', (href) => {
    expect(validateLinkHref(href)).toEqual({ valid: true, reason: null, safe: href });
    expect(renderedHrefs(href)).toEqual([href, href]);
  });

  test.each([undefined, null, ''])('missing (%p) → "#", and not an error', (href) => {
    expect(validateLinkHref(href)).toEqual({ valid: true, reason: null, safe: '#' });
    expect(renderedHrefs(href)).toEqual(['#', '#']);
  });

  test('the globalPrefix is still added to internal links only', () => {
    expect(renderedHrefs('/about.ejs', '/cms')).toEqual(['/cms/about.ejs', '/cms/about.ejs']);
    expect(renderedHrefs('https://example.com/', '/cms')).toEqual(['https://example.com/', 'https://example.com/']);
  });
});
