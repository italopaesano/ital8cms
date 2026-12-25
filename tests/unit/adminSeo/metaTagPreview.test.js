/**
 * The preview of the SEO panel must say what seo will really do. Until v4.0.4 it failed
 * for every page that had a rule: it called a method that does not exist.
 */

'use strict';

const { generatePreview } = require('../../../plugins/adminSeo/lib/metaTagPreview');
const seo = require('../../../plugins/seo/main');

const RULES = {
  '/**': { title: 'Tutte' },
  '/chi-siamo.ejs': { title: 'Chi siamo' },
  '/perch%C3%A9.ejs': { title: 'Copiata dal browser' },
  '/città/*': { title: 'Scritta a mano' },
};
const CONFIG = { siteUrl: 'https://example.com', enableMetaTags: true, enableOpenGraph: true };

test.each([
  ['/chi-siamo.ejs', '/chi-siamo.ejs'],
  ['/altro.ejs', '/**'],
  ['/perché.ejs', '/perch%C3%A9.ejs'],
  ['/perch%C3%A9.ejs', '/perch%C3%A9.ejs'],
  ['/citt%C3%A0/x', '/città/*'],
])('%s: the rule %s, in the preview and in the page', (url, pattern) => {
  const { matchedPattern, tags } = generatePreview(url, CONFIG, RULES);
  expect(matchedPattern).toBe(pattern);
  expect(tags.join('\n')).toContain(RULES[pattern].title);

  const { pathWithoutPrefix } = require('../../../core/pathZoneResolver');
  const inPage = seo._findPageRule.call({ seoPages: RULES }, pathWithoutPrefix(encodeURI(decodeURI(url))));
  expect(inPage.pattern).toBe(pattern);
});

test('without rules there is a preview all the same', () => {
  expect(generatePreview('/x.ejs', CONFIG, {}).matchedPattern).toBeNull();
  expect(generatePreview('/x.ejs', CONFIG, null).matchedPattern).toBeNull();
});
