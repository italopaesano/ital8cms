/**
 * Unit test di `rules-editor.js` (vista Form, client-side).
 *
 * ─── PERCHÉ QUESTO FILE ESISTE ───────────────────────────────────────────────
 * `rules-editor.js` è uno script di PAGINA: una IIFE senza `module.exports`,
 * che si aspetta `apiPrefix`/`document` come globali iniettati da un altro
 * `<script>` prima di lei. Non c'era alcun modo di eseguirlo fuori dal
 * browser, quindi il difetto di `estraiRegole()` (una regex di pulizia dei
 * commenti che non rispetta i confini delle stringhe, e che per questo può
 * fondere due regole con wildcard in una sola) era stato verificato con uno
 * script Node a parte invece che con un presidio della suite.
 *
 * Il file ha ora un piccolo blocco "UMD minimo" (`if (typeof module !== ...)`)
 * che esporta le due funzioni pure SOLO quando gira sotto Node — in browser
 * `module` non esiste, quindi quel ramo non si attraversa mai e la pagina non
 * cambia comportamento. Qui si forniscono gli stub minimi (`apiPrefix`,
 * `document.addEventListener`) che bastano a far caricare il file senza
 * lanciare, e si testano le due funzioni pure.
 */

'use strict';

global.apiPrefix = 'api';
global.document = { addEventListener: () => {} };

const { estraiRegole, rimuoviCommentiEVirgoleFinali } = require(
  '../../adminWebSections/urlRedirectManagement/rules-editor.js'
);

afterAll(() => {
  delete global.apiPrefix;
  delete global.document;
});

describe('rimuoviCommentiEVirgoleFinali', () => {
  test('rimuove i commenti di riga', () => {
    expect(rimuoviCommentiEVirgoleFinali('// nota\n{"a":1}')).toBe('\n{"a":1}');
  });

  test('rimuove i commenti di blocco', () => {
    expect(rimuoviCommentiEVirgoleFinali('/* nota\n multilinea */{"a":1}')).toBe('{"a":1}');
  });

  test('rimuove le virgole finali prima di } o ]', () => {
    expect(rimuoviCommentiEVirgoleFinali('{"a":[1,2,],"b":3,}')).toBe('{"a":[1,2],"b":3}');
  });

  test('NON tocca // o /* dentro una stringa', () => {
    const testo = '{"from":"/path/with/**/stars","to":"//not-a-comment"}';
    expect(rimuoviCommentiEVirgoleFinali(testo)).toBe(testo);
  });

  test('preserva una virgola finale dentro una stringa (non è sintassi)', () => {
    const testo = '{"a":"valore,con,virgole"}';
    expect(rimuoviCommentiEVirgoleFinali(testo)).toBe(testo);
  });

  test('non esce da una stringa su una virgoletta scappata', () => {
    const testo = '{"a":"con \\"virgolette\\" dentro"}';
    expect(rimuoviCommentiEVirgoleFinali(testo)).toBe(testo);
  });
});

describe('estraiRegole', () => {
  test('estrae le regole da un file pulito, senza commenti', () => {
    const testo = JSON.stringify({
      schemaVersion: 1,
      redirects: [{ from: '/a', to: '/b', type: 301 }],
    });
    expect(estraiRegole(testo)).toEqual([{ from: '/a', to: '/b', type: 301 }]);
  });

  test('tollera commenti reali e virgole finali', () => {
    const testo = '// intestazione\n'
      + '{ "schemaVersion": 1, "redirects": [ { "from": "/a", "to": "/b", "type": 301, }, ], }';
    expect(estraiRegole(testo)).toEqual([{ from: '/a', to: '/b', type: 301 }]);
  });

  test('null su testo non rappresentabile (malformato)', () => {
    expect(estraiRegole('{ non è nemmeno json')).toBeNull();
  });

  test('null quando manca l\'array "redirects"', () => {
    expect(estraiRegole('{"schemaVersion":1}')).toBeNull();
  });

  // ── Il difetto: wildcard di due regole diverse che si leggono come un commento ──

  test('una regola con wildcard finale seguita da una con wildcard iniziale NON si fondono', () => {
    // Misurato col codice precedente: "/old-blog/*" (termina con "/*") seguito
    // da "/*/legacy" (inizia con "*/") formava, nel testo grezzo del file, la
    // sagoma di un commento /* ... */ che attraversava le due regole — e tutto
    // ciò che stava in mezzo (compresa l'intera seconda regola) veniva
    // cancellato. Risultato misurato: le due regole collassavano in una sola,
    // `{from:"/old-bloglegacy", to:"/current", type:301}`.
    const testo = JSON.stringify({
      schemaVersion: 1,
      redirects: [
        { from: '/old-blog/*', to: '/new-blog/*', type: 301 },
        { from: '/*/legacy', to: '/current', type: 301 },
      ],
    });
    expect(estraiRegole(testo)).toEqual([
      { from: '/old-blog/*', to: '/new-blog/*', type: 301 },
      { from: '/*/legacy', to: '/current', type: 301 },
    ]);
  });

  test('una wildcard A METÀ percorso, dopo un\'altra regola con wildcard, non corrompe nulla', () => {
    const testo = JSON.stringify({
      schemaVersion: 1,
      redirects: [
        { from: '/blog/*', to: '/articles-fixed', type: 301 },
        { from: '/user/*/profile', to: '/members/*/profile', type: 301 },
      ],
    });
    expect(estraiRegole(testo)).toEqual([
      { from: '/blog/*', to: '/articles-fixed', type: 301 },
      { from: '/user/*/profile', to: '/members/*/profile', type: 301 },
    ]);
  });

  test('un valore che contiene letteralmente // o /* non viene trattato come commento', () => {
    const testo = JSON.stringify({
      schemaVersion: 1,
      redirects: [{ from: '/weird', to: '/path/with/**/literal-stars', type: 301 }],
    });
    expect(estraiRegole(testo)).toEqual([
      { from: '/weird', to: '/path/with/**/literal-stars', type: 301 },
    ]);
  });
});
