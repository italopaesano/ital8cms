/**
 * dbApi/main.js — il contratto verso il CMS e l'API condivisa (SPEC.it.md §5).
 *
 * ⚠ PERCHÉ QUESTI TEST STANNO IN `tests/unit/dbApi/` E NON IN
 * `plugins/dbApi/tests/`. `tests/jest.config.js` esclude dalla discovery i plugin
 * con `active: 0`, e dbApi spedisce `active: 0` per specifica: dei test messi
 * nella sua cartella NON GIREREBBERO MAI — il peggiore dei mondi, perché
 * sembrano esserci. Qui invece sono nel perimetro sempre eseguito.
 *
 * Il contratto del plugin è già presidiato in generale da
 * `tests/integration/routeContract.test.js` — ma quello sweep gira sui plugin
 * ATTIVI, quindi salta proprio dbApi. Questa è la stessa verifica, sul plugin che
 * altrimenti nessuno guarderebbe.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const main = require('../../../plugins/dbApi/main');

const PLUGIN_DIR = path.join(__dirname, '..', '..', '..', 'plugins', 'dbApi');

describe('dbApi — contratto verso il CMS', () => {
  test('espone le funzioni di ciclo di vita', () => {
    for (const nome of ['loadPlugin', 'installPlugin', 'uninstallPlugin', 'upgradePlugin']) {
      expect(typeof main[nome]).toBe('function');
    }
  });

  test('getRouteArray() restituisce un array — vuoto: dbApi è un servizio', () => {
    const rotte = main.getRouteArray();
    expect(Array.isArray(rotte)).toBe(true);
    expect(rotte).toHaveLength(0);
  });

  test('getHooksPage() restituisce una Map, non altro', () => {
    // Il plugin `mailer` restituiva una stringa, e i suoi hook non arrivavano mai
    // in pagina: pluginSys scarta con un warning tutto ciò che non è una Map.
    // Chi non ha hook da offrire restituisce una Map VUOTA.
    const hooks = main.getHooksPage();
    expect(hooks).toBeInstanceOf(Map);
    expect(hooks.size).toBe(0);
  });

  test('getObjectToShareToWebPages() è vuoto: dbApi non si usa nei .ejs', () => {
    expect(main.getObjectToShareToWebPages()).toEqual({});
  });

  test('pluginName è il nome della cartella', () => {
    expect(main.pluginName).toBe('dbApi');
  });
});

describe('dbApi — getWritablePaths', () => {
  test('con SQLite dichiara la radice degli spazi, UNA sola', () => {
    const percorsi = main.getWritablePaths(null, PLUGIN_DIR);
    expect(percorsi).toHaveLength(1);
    expect(path.isAbsolute(percorsi[0].path)).toBe(true);
    expect(percorsi[0].path.endsWith(path.join('data', 'dbApi'))).toBe(true);
    expect(percorsi[0].purpose).toMatch(/SQLite/);
  });

  test('risolve OFFLINE, senza che loadPlugin sia girato', () => {
    // È obbligatorio: il gate di scrivibilità gira PRIMA di loadPlugin, e il
    // wizard introspeziona i plugin senza caricarli.
    expect(() => main.getWritablePaths(null, PLUGIN_DIR)).not.toThrow();
  });

  test('con un motore-server NON dichiara cartelle: i dati stanno sul server', () => {
    // Pretendere una cartella scrivibile che nessuno usa fermerebbe il plugin per
    // un motivo inventato.
    const finto = fs.mkdtempSync(path.join(os.tmpdir(), 'dbApi-cfg-'));
    fs.writeFileSync(
      path.join(finto, 'pluginConfig.json5'),
      '{ "custom": { "selectedEngine": "postgresql" } }',
      'utf8'
    );
    try {
      expect(main.getWritablePaths(null, finto)).toEqual([]);
    } finally {
      fs.rmSync(finto, { recursive: true, force: true });
    }
  });
});

describe('dbApi — API condivisa', () => {
  const api = main.getObjectToShareToOthersPlugin('unPluginFinto', null);

  test('espone le funzioni approvate in SPEC §5', () => {
    for (const nome of ['openPluginSpace', 'getNativeDriver', 'getConnectableEngines', 'tableName']) {
      expect(typeof api[nome]).toBe('function');
    }
  });

  test('espone anche il motore attivo e le migrazioni di schema', () => {
    for (const nome of ['getSelectedEngine', 'applySchemaMigrations', 'getSchemaVersion']) {
      expect(typeof api[nome]).toBe('function');
    }
  });

  test('getConnectableEngines() risponde e include sqlite', async () => {
    await expect(api.getConnectableEngines()).resolves.toContain('sqlite');
  });

  describe('tableName — oggi è un\'identità, e va usata lo stesso', () => {
    test('restituisce il nome invariato', () => {
      // Con lo spazio nativo il nome non cambia. Ma se arriverà il ripiego a
      // prefisso (SPEC §4), questa funzione restituirà `analytics_righe` e i
      // plugin che la usano non cambieranno una riga: chi scrive i nomi a mano
      // andrà riscritto. È il motivo per cui è obbligatoria da subito.
      expect(api.tableName('righe')).toBe('righe');
      expect(api.tableName('hits_2026')).toBe('hits_2026');
    });

    test.each(['../fuga', 'con spazio', '1primo', 'con"virgoletta', 'drop;table', ''])(
      'rifiuta "%s"',
      (nome) => { expect(() => api.tableName(nome)).toThrow(/tableName/); }
    );

    test('il rifiuto spiega la regola', () => {
      expect(() => api.tableName('1x')).toThrow(/deve cominciare con una lettera/);
    });
  });

  test('openPluginSpace() di un plugin che non dichiara dbEngines non apre nulla', async () => {
    // Un plugin che non dichiara `dbEngines` passa il gate (non usa il database),
    // ma se chiede uno spazio senza un motore attivo deve ricevere un errore che
    // lo dice — non un oggetto inutilizzabile.
    await expect(api.openPluginSpace()).rejects.toThrow(/dbApi/);
  });
});
