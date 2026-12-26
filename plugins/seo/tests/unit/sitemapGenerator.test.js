/**
 * The sitemap as a file: whatever is written in the settings, it stays a valid XML whose
 * addresses are valid addresses. That they really open is proved on a running site, in
 * tests/integration/sitemap.test.js.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { generateSitemapXml } = require('../../lib/sitemapGenerator');

let www;
beforeEach(() => { www = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8sitemap-')); });
afterEach(() => fs.rmSync(www, { recursive: true, force: true }));

const page = (name) => {
  fs.mkdirSync(path.dirname(path.join(www, name)), { recursive: true });
  fs.writeFileSync(path.join(www, name), '');
};
const generate = (config = {}, options = {}) => generateSitemapXml({
  wwwAbsolutePath: www,
  config: { siteUrl: 'https://example.com', sitemapAutoScan: true, ...config },
  indexFiles: ['index.ejs'],
  findPageRule: () => null,
  isPublic: () => true,
  ...options,
});
const read = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]);

test('extra pages: what is already encoded is not encoded twice, the rest is', () => {
  const urls = ['/perché no?a=1&b=2', '/perch%C3%A9', '/50%25', '/già/fatto#qui', 'https://altro.example.com/x y', '/rotta\ud800'];
  expect(read(generate({ siteUrl: '', sitemapExtraPages: urls.map((url) => ({ url })) }), 'loc')).toEqual([
    '/perch%C3%A9%20no?a=1&amp;b=2', '/perch%C3%A9', '/50%25', '/gi%C3%A0/fatto#qui', 'https://altro.example.com/x%20y', '/rotta%EF%BF%BD',
  ]);
});

test('no value of the settings can add tags to the file', () => {
  const hostile = '</priority><loc>https://evil.example</loc>&"\'';
  page('x.ejs');
  const xml = generate(
    { sitemapExtraPages: [{ url: hostile, priority: hostile, changefreq: hostile }], sitemapDefaultPriority: hostile, sitemapDefaultChangefreq: hostile },
    { findPageRule: () => ({ sitemap: { priority: hostile, changefreq: hostile } }) },
  );
  expect(read(xml, 'loc')).toHaveLength(2);
  expect(xml).not.toContain('<loc>https://evil.example');
  expect(xml.match(/<[^>]+>/g).filter((tag) => !/^<(\?xml.*\?|\/?(urlset|url|loc|changefreq|priority)( xmlns="[^"]+")?)>$/.test(tag))).toEqual([]);
});

test('hidden files and folders are nobody\'s pages', () => {
  ['about.ejs', '._about.ejs', '.bozze/x.ejs', 'sotto/.vecchia.ejs'].forEach(page);
  expect(read(generate(), 'loc')).toEqual(['https://example.com/about.ejs']);
});

test('rules are asked for the page as a visitor names it', () => {
  ['perché no.ejs', 'blog/index.ejs', 'menù.ejs'.normalize('NFD')].forEach(page);
  const asked = { findPageRule: jest.fn(() => null), isPublic: jest.fn(() => true) };
  generate({}, asked);
  const pages = ['/blog/index.ejs', '/menù.ejs', '/perché no.ejs'];
  expect(asked.isPublic.mock.calls.map(([p]) => p).sort()).toEqual(pages);
  expect(asked.findPageRule.mock.calls.map(([p]) => p).sort()).toEqual(pages);
});

test('sitemapExclude and « sitemap: false » still leave a page out', () => {
  ['uno.ejs', 'due.ejs', 'prove/iltest1.ejs'].forEach(page);
  const xml = generate({ sitemapExclude: ['**/*test*'] }, { findPageRule: (p) => (p === '/due.ejs' ? { sitemap: false } : { sitemap: { priority: 0.9, changefreq: 'daily' } }) });
  expect(read(xml, 'loc')).toEqual(['https://example.com/uno.ejs']);
  expect([read(xml, 'priority'), read(xml, 'changefreq')]).toEqual([['0.9'], ['daily']]);
});
