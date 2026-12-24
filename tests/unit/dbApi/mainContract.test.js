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
    // Sotto /data: ogni plugin ha i suoi database in /data/<plugin>/dbApi/.
    expect(percorsi[0].path).toBe(path.join(PLUGIN_DIR, '..', '..', 'data'));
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

  describe('il nome del plugin chiamante è obbligatorio — rilievo 1 della revisione', () => {
    // ⚠ IL DIFETTO: `pluginSys.getSharedObject(provider, callerName)` ha il secondo
    // argomento OPZIONALE (core/pluginSys.js:1195). Chi scriveva
    // `getSharedObject('dbApi')` — la forma più naturale, e quella che la
    // documentazione di dbApi MOSTRAVA in tre punti — faceva arrivare a dbApi un
    // `forPlugin: undefined`, che finiva in `path.resolve(__dirname, '..', undefined)`
    // e lanciava `TypeError: paths[2] must be of type string`: un errore che non
    // nominava nemmeno dbApi, su un consumatore che moriva dentro loadPlugin().
    const senzaNome = main.getObjectToShareToOthersPlugin(undefined, null);

    test('la CREAZIONE dell\'oggetto condiviso non lancia', () => {
      // Non deve lanciare qui: il push automatico del boot creerebbe l'oggetto per
      // ogni plugin, e un throw a quel punto romperebbe il caricamento altrui.
      expect(() => main.getObjectToShareToOthersPlugin(undefined, null)).not.toThrow();
    });

    test('le funzioni che NON hanno bisogno dell\'identità restano utilizzabili', async () => {
      expect(senzaNome.tableName('righe')).toBe('righe');
      await expect(senzaNome.getConnectableEngines()).resolves.toContain('sqlite');
      expect(() => senzaNome.getSelectedEngine()).not.toThrow();
    });

    test.each([
      ['openPluginSpace', () => senzaNome.openPluginSpace()],
      ['getNativeDriver', () => senzaNome.getNativeDriver()],
      ['applySchemaMigrations', () => senzaNome.applySchemaMigrations()],
      ['getSchemaVersion', () => senzaNome.getSchemaVersion()],
    ])('%s() rifiuta con un messaggio che insegna la forma giusta', async (_nome, chiamata) => {
      // Non un TypeError: un messaggio che nomina dbApi e mostra le due forme.
      await expect(chiamata()).rejects.toThrow(/manca il nome del plugin chiamante/);
      await expect(chiamata()).rejects.toThrow(/getSharedObject\('dbApi', 'ilTuoNomePlugin'\)/);
      await expect(chiamata()).rejects.not.toThrow(TypeError);
    });

    test('il rifiuto arriva come REJECTION, non come throw sincrono', async () => {
      // Il contratto promette una Promise: un throw sincrono sfuggirebbe a
      // `openPluginSpace().catch(...)`, cioè proprio al modo in cui un plugin
      // prudente gestirebbe l'errore.
      const p = senzaNome.openPluginSpace();
      expect(typeof p.then).toBe('function');
      await expect(p).rejects.toThrow(/dbApi/);
    });

    test.each([null, '', 0, false, 42, {}])('rifiuta anche il nome %p', async (valore) => {
      const api = main.getObjectToShareToOthersPlugin(valore, null);
      await expect(api.openPluginSpace()).rejects.toThrow(/manca il nome del plugin chiamante/);
    });
  });

  test('openPluginSpace() di un plugin che non dichiara dbEngines non apre nulla', async () => {
    // Un plugin che non dichiara `dbEngines` passa il gate (non usa il database),
    // ma se chiede uno spazio senza un motore attivo deve ricevere un errore che
    // lo dice — non un oggetto inutilizzabile.
    await expect(api.openPluginSpace()).rejects.toThrow(/dbApi/);
  });
});

/**
 * CENSIMENTO degli esempi pubblicati — presidio di CLASSE del rilievo 1.
 *
 * LA CLASSE: **ogni esempio, in ogni documento o sorgente del repository, che
 * mostra come un plugin ottiene dbApi**. Non « il README »: la forma sbagliata era
 * in tre documenti e in un sorgente contemporaneamente, e correggerne uno avrebbe
 * lasciato gli altri a insegnarla.
 *
 * LA DOMANDA CHE INDIVIDUA LA CLASSE — « perché questo file e non i suoi
 * fratelli? » — ha una risposta misurata: `pluginSys.getSharedObject(provider,
 * callerName)` ha il secondo argomento OPZIONALE, quindi la forma senza nome
 * **compila, gira e sembra giusta** ovunque sia scritta. Nessun test dei singoli
 * documenti può coglierla; solo un censimento che li guardi tutti.
 */
describe('censimento: gli esempi pubblicati mostrano la forma giusta', () => {
  const fsNode = require('fs');
  const pathNode = require('path');
  const RADICE = pathNode.join(__dirname, '..', '..', '..');

  /**
   * ESENZIONI DICHIARATE, con la loro ragione.
   */
  const ESENZIONI = Object.freeze({
    'plugins/exampleComplete/migrations/from-v2-to-v3.md':
      'documento STORICO di una migrazione già applicata: cita il codice com\'era '
      + '(« erano già guardati fin dall\'inizio »). Riscriverlo falsificherebbe il '
      + 'racconto di un intervento passato.',
    'docs/archive/coding-style.it.md':
      'archivio: conserva lo stato di una guida ritirata, non insegna più nulla.',
    'plugins/dbApi/main.js':
      'è il file che DEFINISCE la regola: il messaggio di errore deve per forza '
      + 'mostrare anche la forma sbagliata, accanto a quella giusta.',
    'plugins/dbApi/README.it.md':
      'l\'avvertenza cita la forma sbagliata per dire che non funziona.',
    'plugins/dbApi/SPEC-adminDbApi.it.md':
      'descrive come adminDbApi otterrà dbApi: è una bozza, e il plugin non esiste '
      + 'ancora. Va corretta quando si scriverà il codice.',
    'tests/unit/pluginSys.test.js':
      'verifica che getSharedObject restituisca null per un provider non attivo: '
      + 'il nome del chiamante è irrilevante a quel test.',
    'tests/unit/dbApi/mainContract.test.js':
      'questo file: cita la forma sbagliata per presidiarla.',
    'CHANGELOG.md':
      'racconta i difetti corretti, quindi deve poterli citare: la voce v3.69.0 '
      + 'descrive proprio questo rilievo. Un changelog non e\' un manuale, e non '
      + 'insegna a usare l\'API. ⚠ Questa esenzione e\' stata aggiunta DOPO che il '
      + 'censimento ha colto la voce di changelog scritta nello stesso commit che '
      + 'introduceva il censimento: la suite era stata eseguita PRIMA di scrivere il '
      + 'changelog, e il commit e\' partito rosso. La lezione sta nel processo, non '
      + 'nel presidio: la suite va rieseguita dopo l\'ULTIMA modifica, documentazione '
      + 'compresa.',
  });

  /** Estensioni da scandire. */
  const ESTENSIONI = ['.md', '.js'];

  /** Cartelle da non scandire. */
  const SALTA = ['node_modules', '.git', 'data', 'backups', 'logs', 'coverage'];

  /** @returns {string[]} percorsi relativi dei file da censire */
  function elencaFile(dir = RADICE, acc = []) {
    for (const voce of fsNode.readdirSync(dir, { withFileTypes: true })) {
      if (SALTA.includes(voce.name)) continue;
      const assoluto = pathNode.join(dir, voce.name);
      if (voce.isDirectory()) elencaFile(assoluto, acc);
      else if (ESTENSIONI.includes(pathNode.extname(voce.name))) {
        acc.push(pathNode.relative(RADICE, assoluto));
      }
    }
    return acc;
  }

  const file = elencaFile();

  test('il censimento trova dei file da censire', () => {
    // La guardia della guardia: una scansione rotta renderebbe tutto verde su un
    // insieme vuoto.
    expect(file.length).toBeGreaterThan(200);
    expect(file).toContain('CLAUDE.md');
  });

  test('nessun esempio usa getSharedObject(\'dbApi\') senza il nome del chiamante', () => {
    // La forma sbagliata: `getSharedObject('dbApi')` chiuso subito, senza secondo
    // argomento. Ancorato all'INVARIANTE (manca il secondo argomento), non alla
    // grafia di un file particolare.
    const sbagliata = /getSharedObject\(\s*['"]dbApi['"]\s*\)/;
    const colpevoli = [];

    for (const relativo of file) {
      if (Object.prototype.hasOwnProperty.call(ESENZIONI, relativo)) continue;
      const righe = fsNode.readFileSync(pathNode.join(RADICE, relativo), 'utf8').split('\n');
      righe.forEach((riga, i) => {
        if (sbagliata.test(riga)) colpevoli.push(`  ${relativo}:${i + 1}  ${riga.trim()}`);
      });
    }

    if (colpevoli.length > 0) {
      throw new Error(
        `${colpevoli.length} esempio/i usa getSharedObject('dbApi') SENZA il nome del\n`
        + `plugin chiamante. Il secondo argomento è opzionale per pluginSys ma\n`
        + `OBBLIGATORIO per dbApi: lo spazio dati che restituisce È l'identità di chi\n`
        + `lo chiede, e senza nome le funzioni che ne hanno bisogno rifiutano.\n\n`
        + `${colpevoli.join('\n')}\n\n`
        + `  forma giusta:  pluginSys.getSharedObject('dbApi', 'ilTuoNomePlugin')\n\n`
        + `Se il file cita la forma sbagliata di proposito — un documento storico, un\n`
        + `messaggio di errore, questo stesso presidio — aggiungilo a ESENZIONI in\n`
        + `tests/unit/dbApi/mainContract.test.js CON LA SUA RAGIONE.`
      );
    }
  });

  test('nessun esempio usa più `.db` dell\'oggetto condiviso', () => {
    // `sharedObject.db` era l'API del SEGNAPOSTO — un handle better-sqlite3 grezzo
    // e sincrono — e non esiste più. Era in exampleComplete/main.js e in cinque
    // esempi del deep-dive del sistema plugin.
    const vecchia = /getSharedObject\(['"]dbApi['"][^)]*\)\.db\b/;
    const colpevoli = [];
    for (const relativo of file) {
      if (Object.prototype.hasOwnProperty.call(ESENZIONI, relativo)) continue;
      const righe = fsNode.readFileSync(pathNode.join(RADICE, relativo), 'utf8').split('\n');
      righe.forEach((riga, i) => {
        if (vecchia.test(riga)) colpevoli.push(`  ${relativo}:${i + 1}  ${riga.trim()}`);
      });
    }
    if (colpevoli.length > 0) {
      throw new Error(
        `${colpevoli.length} esempio/i usa ancora \`.db\` sull'oggetto condiviso di dbApi.\n`
        + `Era l'API del segnaposto, rimossa dalla riscrittura: oggi la connessione si\n`
        + `ottiene con \`await dbApi.openPluginSpace()\` ed è ASINCRONA.\n\n`
        + `${colpevoli.join('\n')}`
      );
    }
  });

  test('ogni esenzione nomina un file che esiste e porta una ragione', () => {
    for (const [relativo, ragione] of Object.entries(ESENZIONI)) {
      expect(fsNode.existsSync(pathNode.join(RADICE, relativo))).toBe(true);
      expect(ragione.trim().length).toBeGreaterThan(20);
    }
  });
});
