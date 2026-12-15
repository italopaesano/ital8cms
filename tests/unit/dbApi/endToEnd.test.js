/**
 * dbApi end-to-end: il plugin caricato come lo carica il CMS, e uno spazio dati
 * usato come lo userebbe un plugin consumatore.
 *
 * PERCHÉ ESISTE, oltre ai test dei singoli moduli. I difetti di questo progetto
 * raccontati dal Metodo dei presidi non stavano nei pezzi: stavano nella
 * CUCITURA — « due GUI su otto erano rotte perché nessun test aveva mai passato
 * al validatore il file reale ». Qui la cucitura è: config vivo → loadPlugin →
 * oggetto condiviso → spazio aperto → tabella scritta → migrazione applicata.
 * Nessun pezzo di questa catena è simulato.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const main = require('../../../plugins/dbApi/main');
const writeTracker = require('../../../plugins/dbApi/lib/writeTracker');
const schemaMigrations = require('../../../plugins/dbApi/lib/schemaMigrations');

/** Radice finta di progetto: plugins/dbApi + plugins/<consumatore>. */
let radice;
let cartellaDbApi;
let cartellaConsumatore;

const VERO_DBAPI = path.join(__dirname, '..', '..', '..', 'plugins', 'dbApi');

beforeAll(() => {
  radice = fs.mkdtempSync(path.join(os.tmpdir(), 'dbApi-e2e-'));
  cartellaDbApi = path.join(radice, 'plugins', 'dbApi');
  cartellaConsumatore = path.join(radice, 'plugins', 'pluginFinto');
  fs.mkdirSync(cartellaDbApi, { recursive: true });
  fs.mkdirSync(cartellaConsumatore, { recursive: true });

  // Il config VIVO di dbApi, materializzato dal `.default` REALE del repository —
  // non scritto a mano. È la lezione di `guiConfigRoundTrip`: un test che si
  // fabbrica il payload nella forma che si aspetta non prova niente.
  fs.copyFileSync(
    path.join(VERO_DBAPI, 'pluginConfig.default.json5'),
    path.join(cartellaDbApi, 'pluginConfig.json5')
  );

  // Il consumatore dichiara di saper lavorare con SQLite.
  fs.writeFileSync(
    path.join(cartellaConsumatore, 'pluginConfig.json5'),
    '{ "schemaVersion": 1, "active": 1, "dbEngines": ["sqlite"] }',
    'utf8'
  );
});

afterAll(async () => {
  await main.uninstallPlugin();
  try { fs.rmSync(radice, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

beforeEach(() => { writeTracker._reset(); });

/** pluginSys finto: la sola cosa che dbApi gli chiede è dove sta un plugin. */
const pluginSysFinto = {
  getPlugin(nome) {
    return nome === 'pluginFinto' ? { pathPluginFolder: cartellaConsumatore } : null;
  },
};

describe('dbApi end-to-end — dal config al dato scritto', () => {
  test('loadPlugin legge il config reale e sceglie un motore', async () => {
    await expect(main.loadPlugin(pluginSysFinto, cartellaDbApi)).resolves.toBeUndefined();
    const api = main.getObjectToShareToOthersPlugin('pluginFinto', pluginSysFinto);
    expect(api.getSelectedEngine()).toBe('sqlite');
  });

  test('il plugin consumatore riceve uno spazio e ci scrive', async () => {
    const api = main.getObjectToShareToOthersPlugin('pluginFinto', pluginSysFinto);
    const db = await api.openPluginSpace();

    // ⚠ Il nome della tabella passa da tableName(), come la specifica impone.
    const tabella = api.tableName('righe');
    await db.exec(`CREATE TABLE IF NOT EXISTS ${tabella} (id INTEGER PRIMARY KEY, v TEXT)`);
    await db.run(`INSERT INTO ${tabella} (v) VALUES (?)`, ['dato']);

    expect(await db.get(`SELECT v FROM ${tabella}`)).toEqual({ v: 'dato' });
  });

  test('il file è finito in /data/dbApi/<plugin>/, FUORI dalla cartella del plugin', async () => {
    const atteso = path.join(radice, 'data', 'dbApi', 'pluginFinto', 'pluginFinto.db');
    expect(fs.existsSync(atteso)).toBe(true);
    // La controprova che conta: nulla è stato scritto dentro il plugin.
    expect(fs.readdirSync(cartellaConsumatore)).toEqual(['pluginConfig.json5']);
  });

  test('una seconda chiamata riusa la stessa connessione', async () => {
    const api = main.getObjectToShareToOthersPlugin('pluginFinto', pluginSysFinto);
    const a = await api.openPluginSpace();
    const b = await api.openPluginSpace();
    expect(a).toBe(b);
  });

  test('due aperture CONCORRENTI non creano due connessioni — rilievo 5 della revisione', async () => {
    // ⚠ IL DIFETTO: la Map veniva scritta DOPO l'`await`, lasciando una finestra fra
    // il controllo e la scrittura. Due aperture concorrenti dello stesso spazio — due
    // middleware, due richieste al boot — superavano entrambe il controllo, aprivano
    // DUE connessioni, e la Map ne conservava una sola. L'altra restava aperta e
    // irraggiungibile: su SQLite un descrittore di file in più, su PostgreSQL e
    // MariaDB un intero Pool che nessuno chiuderà mai.
    const concorrente = path.join(radice, 'plugins', 'apertureParallele');
    fs.mkdirSync(concorrente, { recursive: true });
    fs.writeFileSync(path.join(concorrente, 'pluginConfig.json5'), '{ "dbEngines": ["sqlite"] }', 'utf8');
    const sys = { getPlugin: (n) => (n === 'apertureParallele' ? { pathPluginFolder: concorrente } : null) };
    const api = main.getObjectToShareToOthersPlugin('apertureParallele', sys);

    // Partono insieme, senza che nessuna abbia finito: è il caso che il controllo
    // "if (has) return get" da solo non copriva.
    const [a, b, c] = await Promise.all([
      api.openPluginSpace(), api.openPluginSpace(), api.openPluginSpace(),
    ]);

    expect(a).toBe(b);
    expect(b).toBe(c);
  });

  test('un\'apertura FALLITA non resta memoizzata', async () => {
    // Memoizzare il fallimento la farebbe rifiutare per sempre, anche dopo che la
    // causa è stata rimossa — il driver installato, il server riavviato, il
    // privilegio concesso.
    const rifiutato = path.join(radice, 'plugins', 'soloMariadb');
    fs.mkdirSync(rifiutato, { recursive: true });
    fs.writeFileSync(path.join(rifiutato, 'pluginConfig.json5'), '{ "dbEngines": ["mariadb"] }', 'utf8');
    const sys = { getPlugin: (n) => (n === 'soloMariadb' ? { pathPluginFolder: rifiutato } : null) };
    const api = main.getObjectToShareToOthersPlugin('soloMariadb', sys);

    await expect(api.openPluginSpace()).rejects.toThrow(/non supporta il motore attivo/);

    // Il secondo tentativo deve rivalutare, non restituire la stessa rejection
    // memoizzata: si riconosce dal fatto che il messaggio viene prodotto di nuovo.
    await expect(api.openPluginSpace()).rejects.toThrow(/non supporta il motore attivo/);

    // E ora che il plugin dichiara il motore giusto, deve riuscire.
    fs.writeFileSync(path.join(rifiutato, 'pluginConfig.json5'), '{ "dbEngines": ["sqlite"] }', 'utf8');
    await expect(api.openPluginSpace()).resolves.toBeTruthy();
  });

  test('getNativeDriver() dà l\'handle grezzo del driver in uso', async () => {
    const api = main.getObjectToShareToOthersPlugin('pluginFinto', pluginSysFinto);
    const nativo = await api.getNativeDriver();
    expect(nativo).toBeTruthy();
    expect(typeof nativo.prepare).toBe('function');
  });

  test('due plugin NON si pestano i piedi pur usando lo stesso nome di tabella', async () => {
    // È la promessa di dbPluginSpace: `righe` in casa mia non è `righe` in casa
    // tua. Senza spazi separati, il secondo CREATE TABLE troverebbe la tabella
    // del primo e i dati si mescolerebbero in silenzio.
    const altro = path.join(radice, 'plugins', 'altroFinto');
    fs.mkdirSync(altro, { recursive: true });
    fs.writeFileSync(path.join(altro, 'pluginConfig.json5'), '{ "dbEngines": ["sqlite"] }', 'utf8');

    const sysDue = {
      getPlugin: (n) => (n === 'altroFinto' ? { pathPluginFolder: altro } : pluginSysFinto.getPlugin(n)),
    };
    const api = main.getObjectToShareToOthersPlugin('altroFinto', sysDue);
    const db = await api.openPluginSpace();
    await db.exec('CREATE TABLE IF NOT EXISTS righe (id INTEGER PRIMARY KEY, v TEXT)');
    await db.run('INSERT INTO righe (v) VALUES (?)', ['altro dato']);

    expect(await db.all('SELECT v FROM righe')).toEqual([{ v: 'altro dato' }]);
    // E il primo è rimasto come stava.
    const primo = main.getObjectToShareToOthersPlugin('pluginFinto', pluginSysFinto);
    expect(await (await primo.openPluginSpace()).all('SELECT v FROM righe')).toEqual([{ v: 'dato' }]);
  });
});

describe('dbApi end-to-end — il gate rifiuta chi non dichiara il motore', () => {
  test('un plugin che dichiara solo postgresql viene respinto, con il messaggio', async () => {
    // ⚠ È il meccanismo con cui un plugin non supportato diventa `incomplete`:
    // chiama openPluginSpace() dentro il proprio loadPlugin(), questo LANCIA, e
    // un throw in loadPlugin() è già « incomplete + box [PLUGINS] + boot che
    // prosegue » per il boot graceful del CMS.
    const soloPg = path.join(radice, 'plugins', 'soloPostgres');
    fs.mkdirSync(soloPg, { recursive: true });
    fs.writeFileSync(path.join(soloPg, 'pluginConfig.json5'), '{ "dbEngines": ["postgresql"] }', 'utf8');

    const sys = { getPlugin: (n) => (n === 'soloPostgres' ? { pathPluginFolder: soloPg } : null) };
    const api = main.getObjectToShareToOthersPlugin('soloPostgres', sys);

    await expect(api.openPluginSpace()).rejects.toThrow(/non supporta il motore attivo/);
    await expect(api.openPluginSpace()).rejects.toThrow(/"sqlite"/);       // quello che c'è
    await expect(api.openPluginSpace()).rejects.toThrow(/"postgresql"/);   // quelli dichiarati
  });

  test('un plugin con dbEngines malformato viene respinto nominando il plugin', async () => {
    const rotto = path.join(radice, 'plugins', 'dichiarazioneRotta');
    fs.mkdirSync(rotto, { recursive: true });
    fs.writeFileSync(path.join(rotto, 'pluginConfig.json5'), '{ "dbEngines": "sqlite" }', 'utf8');

    const sys = { getPlugin: (n) => (n === 'dichiarazioneRotta' ? { pathPluginFolder: rotto } : null) };
    const api = main.getObjectToShareToOthersPlugin('dichiarazioneRotta', sys);
    await expect(api.openPluginSpace()).rejects.toThrow(/"dichiarazioneRotta".*non valida/s);
  });
});

describe('dbApi end-to-end — migrazioni di schema attraverso l\'API condivisa', () => {
  test('applySchemaMigrations() applica la catena dichiarata dal plugin', async () => {
    const conMigrazioni = path.join(radice, 'plugins', 'conMigrazioni');
    const dirMig = path.join(conMigrazioni, 'migrations', 'dbSchemaMigrations');
    fs.mkdirSync(dirMig, { recursive: true });
    fs.writeFileSync(path.join(conMigrazioni, 'pluginConfig.json5'), '{ "dbEngines": ["sqlite"] }', 'utf8');
    fs.writeFileSync(
      path.join(dirMig, 'dbSchemaMigrations.json5'),
      JSON.stringify({ steps: [{ from: 0, to: 1, reason: 'crea la tabella hits', script: 'v1.js' }] }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(dirMig, 'v1.js'),
      'module.exports = async ({ connection }) => { await connection.exec("CREATE TABLE hits (id INTEGER PRIMARY KEY)"); };',
      'utf8'
    );

    const sys = { getPlugin: (n) => (n === 'conMigrazioni' ? { pathPluginFolder: conMigrazioni } : null) };
    const api = main.getObjectToShareToOthersPlugin('conMigrazioni', sys);

    const esito = await api.applySchemaMigrations();
    expect(esito.error).toBeUndefined();
    expect(esito.applied).toEqual([1]);
    expect(await api.getSchemaVersion()).toBe(1);

    // La ricevuta è DENTRO lo spazio del plugin, non in un file.
    const db = await api.openPluginSpace();
    const righe = await db.all(`SELECT version FROM ${schemaMigrations.STATE_TABLE}`);
    expect(righe).toEqual([{ version: 1 }]);
  });
});
