/**
 * The preview of the SEO panel must say what seo will really put in the page. Until v4.0.4
 * it failed for every page that had a rule: it called a method that does not exist.
 *
 * So each preview is compared with the page: same address, same rules, same settings, asked
 * to seo as the site does.
 */

'use strict';

const { generatePreview } = require('../../../plugins/adminSeo/lib/metaTagPreview');
const seo = require('../../../plugins/seo/main');
const { resolvePathZones } = require('../../../core/pathZoneResolver');

const RULES = {
  '/**': { title: 'Tutte' },
  '/chi-siamo.ejs': { title: 'Chi siamo' },
  '/perch%C3%A9.ejs': { title: 'Copiata dal browser' },
  '/città/*': { title: 'Scritta a mano' },
  '/blog/index.ejs': { title: 'Il blog' },
};
const CONFIG = { siteUrl: 'https://example.com', canonicalCleanUrl: true, enableMetaTags: true, enableOpenGraph: true, enableCanonicalUrl: true };

function siteWhere(hidden) {
  seo.ital8Conf = { indexFiles: { wwwPath: ['index.ejs'] }, hideExtension: { wwwPath: { enabled: hidden, ext: '.ejs' } } };
  seo.pathZones = resolvePathZones(seo.ital8Conf);
}

const preview = (url, config, rules) => generatePreview(url, config, rules, seo.getObjectToShareToOthersPlugin());

/** What the browser finds in the head of that page. */
function inThePage(url) {
  Object.assign(seo, { config: CONFIG, seoPages: RULES });
  const ctx = { path: encodeURI(decodeURI(url)), protocol: 'https', host: 'example.com', state: {} };
  return seo.getHooksPage().get('head')({ ctx, isAdminContext: false }).split('\n').map((tag) => tag.trim());
}

test.each([
  ['/chi-siamo.ejs', '/chi-siamo.ejs', false],
  ['/altro.ejs', '/**', false],
  ['/perché.ejs', '/perch%C3%A9.ejs', false],
  ['/perch%C3%A9.ejs', '/perch%C3%A9.ejs', false],
  ['/citt%C3%A0/x', '/città/*', false],
  ['/blog/', '/blog/index.ejs', false],
  // where the extension is hidden, the page answers without it: the rule holds all the same
  ['/chi-siamo', '/chi-siamo.ejs', true],
  ['/perch%C3%A9', '/perch%C3%A9.ejs', true],
  ['/blog/', '/blog/index.ejs', true],
])('%s: the rule %s, in the preview and in the page (extension hidden: %s)', (url, pattern, hidden) => {
  siteWhere(hidden);
  const { matchedPattern, tags } = preview(url, CONFIG, RULES);
  expect(matchedPattern).toBe(pattern);
  expect(tags.join('\n')).toContain(RULES[pattern].title);
  expect(inThePage(encodeURI(decodeURI(url)))).toEqual(preview(encodeURI(decodeURI(url)), CONFIG, RULES).tags);
});

// With the settings as shipped (clean addresses asked for, extension not hidden) the address
// given to search engines and social networks was `/chi-siamo`: a 404.
test.each([[false, 'https://example.com/chi-siamo.ejs'], [true, 'https://example.com/chi-siamo']])('extension hidden: %s → the address declared is %s', (hidden, address) => {
  siteWhere(hidden);
  const tags = inThePage('/chi-siamo.ejs');
  expect(tags).toContain(`<link rel="canonical" href="${address}">`);
  expect(tags).toContain(`<meta property="og:url" content="${address}">`);
});

test('without rules there is a preview all the same', () => {
  siteWhere(false);
  expect(preview('/x.ejs', CONFIG, {}).matchedPattern).toBeNull();
  expect(preview('/x.ejs', CONFIG, null).matchedPattern).toBeNull();
  // An address being typed: the panel sends it as it is, before it is valid.
  expect(preview('/x.ejs', { ...CONFIG, siteUrl: 'example.com' }, {}).tags).toContain('<link rel="canonical" href="example.com/x.ejs">');
});
