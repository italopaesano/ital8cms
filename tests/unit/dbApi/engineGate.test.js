/**
 * engineGate — « questo plugin può lavorare con il database che c'è? »
 * (SPEC.it.md §6).
 *
 * Oltre al verdetto, questi test verificano i MESSAGGI: il principio 2 del Metodo
 * dei presidi dice che un fallimento deve portarsi dietro l'evidenza. Qui
 * l'evidenza è il motore che c'è, quelli che il plugin dichiara, e il valore non
 * riconosciuto — e un test che guardasse solo `ok: false` lascerebbe il messaggio
 * libero di degradare senza che nulla diventi rosso.
 */

'use strict';

const { VERDICT, validateDeclaration, checkPlugin, checkAll } =
  require('../../../plugins/dbApi/lib/engineGate');

describe('engineGate — forma della dichiarazione', () => {
  test('assente = il plugin non usa il database (non è un errore)', () => {
    expect(validateDeclaration(undefined)).toEqual({ ok: true, engines: [] });
    expect(validateDeclaration(null)).toEqual({ ok: true, engines: [] });
  });

  test('un array valido passa', () => {
    expect(validateDeclaration(['sqlite', 'postgresql']))
      .toEqual({ ok: true, engines: ['sqlite', 'postgresql'] });
  });

  test('non-array: il messaggio dice il tipo trovato', () => {
    const r = validateDeclaration('sqlite');
    expect(r.ok).toBe(false);
    expect(r.verdict).toBe(VERDICT.INVALID_DECLARATION);
    expect(r.message).toMatch(/array.*trovato: string/);
  });

  test('array vuoto: il messaggio spiega anche la via d\'uscita', () => {
    const r = validateDeclaration([]);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/ometti la chiave/);
  });

  test('motore sconosciuto: il messaggio NOMINA il valore e quelli supportati', () => {
    const r = validateDeclaration(['sqlite', 'oracle']);
    expect(r.ok).toBe(false);
    expect(r.verdict).toBe(VERDICT.UNKNOWN_ENGINE);
    expect(r.message).toContain('"oracle"');
    expect(r.message).toContain('sqlite, postgresql, mariadb');
  });

  test('più motori sconosciuti sono nominati tutti', () => {
    const r = validateDeclaration(['oracle', 'mongodb']);
    expect(r.message).toContain('"oracle"');
    expect(r.message).toContain('"mongodb"');
  });

  test('duplicati: il messaggio dice quale', () => {
    const r = validateDeclaration(['sqlite', 'sqlite']);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('sqlite');
  });
});

describe('engineGate — confronto col motore attivo', () => {
  test('il plugin supporta il motore attivo', () => {
    const r = checkPlugin({ pluginName: 'analytics', declared: ['sqlite'], selectedEngine: 'sqlite' });
    expect(r).toMatchObject({ verdict: VERDICT.OK, ok: true, message: null });
  });

  test('il plugin NON supporta il motore attivo: il messaggio dice entrambe le liste', () => {
    const r = checkPlugin({
      pluginName: 'analytics', declared: ['postgresql'], selectedEngine: 'sqlite',
    });
    expect(r.ok).toBe(false);
    expect(r.verdict).toBe(VERDICT.ENGINE_NOT_SUPPORTED);
    expect(r.message).toContain('analytics');
    expect(r.message).toContain('"sqlite"');       // quello che c'è
    expect(r.message).toContain('"postgresql"');   // quelli dichiarati
  });

  test('senza dichiarazione il plugin passa comunque: non usa il database', () => {
    const r = checkPlugin({ pluginName: 'bootstrap', declared: undefined, selectedEngine: 'sqlite' });
    expect(r).toMatchObject({ verdict: VERDICT.NO_DECLARATION, ok: true });
  });

  test('senza dichiarazione passa ANCHE se nessun motore è utilizzabile', () => {
    const r = checkPlugin({ pluginName: 'bootstrap', declared: undefined, selectedEngine: null });
    expect(r.ok).toBe(true);
  });

  test('nessun motore utilizzabile: il messaggio dice che NON è un guasto', () => {
    // SPEC §6 lo dichiara stato LECITO. Se il messaggio non lo dice, chi legge il
    // log conclude che il CMS è rotto — ed è proprio ciò che non è.
    const r = checkPlugin({ pluginName: 'analytics', declared: ['sqlite'], selectedEngine: null });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/non è un guasto/i);
    expect(r.message).toMatch(/il CMS non richiede alcun database/i);
    expect(r.message).toContain('analytics');
  });

  test('una dichiarazione malformata nomina il plugin', () => {
    const r = checkPlugin({ pluginName: 'rotto', declared: 42, selectedEngine: 'sqlite' });
    expect(r.ok).toBe(false);
    expect(r.message).toContain('"rotto"');
  });
});

describe('engineGate — checkAll', () => {
  test('separa chi passa da chi è bloccato', () => {
    const r = checkAll([
      { pluginName: 'a', declared: ['sqlite'] },
      { pluginName: 'b', declared: ['postgresql'] },
      { pluginName: 'c', declared: undefined },
    ], 'sqlite');
    expect(r.passed).toEqual(['a', 'c']);
    expect(r.blocked).toHaveLength(1);
    expect(r.blocked[0].pluginName).toBe('b');
    expect(r.blocked[0].message).toBeTruthy();
  });

  test('su un elenco vuoto non inventa nulla', () => {
    expect(checkAll([], 'sqlite')).toEqual({ passed: [], blocked: [] });
  });
});
