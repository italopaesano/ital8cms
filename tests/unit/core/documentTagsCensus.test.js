/**
 * Whoever includes a partial of the theme must not write again what is in it.
 *
 * `<html>` and `<title>` are in `head.ejs`, `<body>` and the menu in `header.ejs`, the end
 * of the document in `footer.ejs`. A page that repeats them still looks right — browsers
 * forgive — but they keep only the first of the two: the login page was called « Document »
 * instead of « Login », and the class the theme gives to its body was lost. A page may do
 * without a partial, and then those tags are its own: the navbar demos open the body.
 *
 * It reads the pages AND the examples in the documents, which is where pages are born.
 * → themes/EXPLAIN.md, « NON duplicare tag HTML nei template »
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..', '..');

const includes = (partial) => new RegExp(`getThemePartPath\\(\\s*['"]${partial}\\.ejs['"]`, 'g');

// What each partial already wrote.
const WRITTEN_BY = {
  head: [
    [/<!doctype|<html\b|<\/?head\b/gi, 'is in head.ejs'],
    [/<title\b/gi, 'is in head.ejs, and the browser keeps that one: use passData.pageTitle, before including it'],
  ],
  header: [
    [/<body\b/gi, 'is in header.ejs'],
    [includes('(?:nav|main|aside)'), 'is included by header.ejs'],
  ],
  footer: [[/<\/(body|html)\b/gi, 'is in footer.ejs']],
};

const EXEMPTIONS = {
  'themes/EXPLAIN.md': 'shows the wrong form on purpose, beside the right one',
};

// They tell the past, wrong forms included.
const HISTORY = /^((CHANGELOG|REVIEW|TODO)\.md$|docs\/(archive|decisions|security)\/)/;

// Comments, and what EJS prints escaped: a tag named there is not a tag. Blanked and not
// removed, so the positions stay true.
const NOT_MARKUP = /<%[#=][\s\S]*?%>|<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g;
const markupOf = (code) => code.replace(NOT_MARKUP, (m) => m.replace(/[^\n]/g, ' '));

/** Pages, and the examples of the documents: [{ rel, line, code }]. */
const sources = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '*.ejs', '*.md'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n').filter((rel) => rel && !HISTORY.test(rel) && fs.existsSync(path.join(ROOT, rel)))
  .flatMap((rel) => {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    if (rel.endsWith('.ejs')) return [{ rel, line: 1, code: text }];
    return [...text.matchAll(/^[ \t]*```(?:ejs|html)[ \t]*\n([\s\S]*?)^[ \t]*```/gm)]
      .map((m) => ({ rel, line: text.slice(0, m.index).split('\n').length + 1, code: m[1] }));
  })
  .map((source) => ({ ...source, code: markupOf(source.code) }))
  .map((source) => ({ ...source, partials: Object.keys(WRITTEN_BY).filter((partial) => includes(partial).test(source.code)) }))
  .filter(({ partials }) => partials.length > 0);

const found = sources.flatMap(({ rel, line, code, partials }) => partials.flatMap((partial) => WRITTEN_BY[partial])
  .flatMap(([regex, why]) => [...code.matchAll(regex)]
    .map((m) => ({ rel, text: `${rel}:${line + code.slice(0, m.index).split('\n').length - 1}  ${m[0]}  — ${why}` }))));

test('the scan sees pages and examples (an empty census is always green)', () => {
  expect(sources.filter(({ rel }) => rel.endsWith('.ejs')).length).toBeGreaterThan(40);
  expect([...new Set(sources.map(({ rel }) => rel))]).toEqual(expect.arrayContaining([
    'plugins/adminUsers/webPages/login.ejs', 'core/EXPLAIN-pluginPages.it.md', '.claude/skills/ital8cms-plugin-creator/SKILL.md',
  ]));
});

test('no page writes again what its theme already wrote', () => {
  const unexpected = found.filter(({ rel }) => !(rel in EXEMPTIONS));
  if (unexpected.length > 0) {
    throw new Error(`Written again by pages that include the theme's partials:\n\n${unexpected.map(({ text }) => `  ${text}`).join('\n')}\n\n`
      + 'Remove them (themes/EXPLAIN.md), or declare the file in EXEMPTIONS with its reason.');
  }
});

test('no exemption has become useless', () => {
  expect(Object.keys(EXEMPTIONS).filter((rel) => !found.some((f) => f.rel === rel))).toEqual([]);
});
