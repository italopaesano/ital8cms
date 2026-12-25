/**
 * Changing the text of a page from the panel must change that text and nothing else.
 * Until v4.0.4 « costa $100 » destroyed the markers of the block, and changing `prezzo`
 * also overwrote `prezzoScontato`.
 */

'use strict';

const { extractPlaceholders, replacePlaceholderContent } = require('../../../plugins/admin/pagesManagment');

const block = (attributes, content) => `<%# PLACEHOLDER ${attributes} %>${content}<%# /PLACEHOLDER %>`;
const PAGE = [
  '<h1>Listino</h1>',
  block('name:prezzo type:text', '\n10\n'),
  block('name:prezzoScontato type:text label:"Prezzo scontato"', '\n8\n'),
  block('name:testo type:html description:"parla di name:prezzo, sconto del 20%"', '\nciao\n'),
  block('name:2 type:number', '\n5\n'),
  '<footer>fine</footer>',
].join('\n');

const valuesOf = (page) => Object.fromEntries(extractPlaceholders(page).map((p) => [p.name, p.defaultContent.trim()]));
/** The page without the contents of its blocks: markers and all the rest. */
const skeletonOf = (page) => page.replace(/( %>)[\s\S]*?(<%# \/PLACEHOLDER)/g, '$1$2');

test('reads every block, also with a « % » or another name in the description', () => {
  expect(valuesOf(PAGE)).toEqual({ prezzo: '10', prezzoScontato: '8', testo: 'ciao', 2: '5' });
});

test.each(['prezzo', 'prezzoScontato', 'testo', '2'])('changing %s changes only that', (name) => {
  const after = replacePlaceholderContent(PAGE, { [name]: 'NUOVO' });
  expect(valuesOf(after)).toEqual({ ...valuesOf(PAGE), [name]: 'NUOVO' });
  expect(skeletonOf(after)).toBe(skeletonOf(PAGE));
});

test.each(['costa $100', "$&$1$2$$ $` $' $<nome>", 'a\\1b', '', 'due\nrighe', '<%= passData.href %>', '100% garantito', '0'])('the text %j arrives as it is', (text) => {
  const after = replacePlaceholderContent(PAGE, { prezzo: text });
  expect(valuesOf(after)).toEqual({ ...valuesOf(PAGE), prezzo: text });
  expect(skeletonOf(after)).toBe(skeletonOf(PAGE));
});

test('names that are not in the page, and names every object has, do nothing', () => {
  expect(replacePlaceholderContent(PAGE, { nessuno: 'x', constructor: 'y' })).toBe(PAGE);
  expect(replacePlaceholderContent(block('name:toString', 'a'), {})).toBe(block('name:toString', 'a'));
});

test('two blocks with one name change together; saving again without changes changes nothing', () => {
  const twice = `${block('name:a', '\n1\n')}\n${block('name:a', '\n1\n')}`;
  const after = replacePlaceholderContent(twice, { a: '2' });
  expect(after).toBe(twice.replaceAll('1', '2'));
  expect(replacePlaceholderContent(after, valuesOf(after))).toBe(after);
});

test('a text that contains a marker is refused: it would close the block halfway', () => {
  for (const text of ['x <%# /PLACEHOLDER %> y', '<%#PLACEHOLDER name:b %>', '<%#  /PLACEHOLDER%>']) {
    expect(() => replacePlaceholderContent(PAGE, { prezzo: text })).toThrow(/"prezzo".*PLACEHOLDER/);
  }
});
