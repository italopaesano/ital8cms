/**
 * schemaMigrations — le migrazioni delle TABELLE, non dei config (SPEC.it.md §11).
 *
 * La proprietà che conta più di tutte è l'IDEMPOTENZA: uno step che gira due
 * volte deve aggiungere la colonna una volta sola. Il caso reale è banale e
 * frequente — si riavvia, si aggiorna due volte, si ripristina un backup — e un
 * difetto qui non dà un errore: dà uno schema diverso da quello dichiarato.
 *
 * I database sono VERI (node:sqlite su file temporanei): una migrazione è
 * esattamente il punto in cui un mock non dimostra nulla.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const schemaMigrations = require('../../../plugins/dbApi/lib/schemaMigrations');
const nodeSqlite = require('../../../plugins/dbApi/lib/drivers/nodeSqlite');
const writeTracker = require('../../../plugins/dbApi/lib/writeTracker');

const temporanee = [];

/** Crea un finto plugin con la sua cartella di migrazioni di schema. */
function pluginFinto(steps, scripts = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dbApi-mig-'));
  temporanee.push(base);
  const dir = path.join(base, 'migrations', 'dbSchemaMigrations');
  fs.mkdirSync(dir, { recursive: true });
  if (steps !== null) {
    fs.writeFileSync(
      path.join(dir, 'dbSchemaMigrations.json5'),
      '// This file follows the JSON5 standard\n' + JSON.stringify({ steps }, null, 2),
      'utf8'
    );
  }
  for (const [nome, contenuto] of Object.entries(scripts)) {
    fs.writeFileSync(path.join(dir, nome), contenuto, 'utf8');
  }
  return base;
}

async function dbTemporaneo(nome) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dbApi-db-${nome}-`));
  temporanee.push(dir);
  return nodeSqlite.openSpace({ kind: 'file', dir, file: path.join(dir, `${nome}.db`) });
}

afterAll(() => {
  for (const dir of temporanee) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* best effort */ }
  }
});

beforeEach(() => { writeTracker._reset(); });

describe('schemaMigrations — lettura e validazione dell\'indice', () => {
  test('un plugin senza la cartella non è un errore', () => {
    const vuoto = fs.mkdtempSync(path.join(os.tmpdir(), 'dbApi-vuoto-'));
    temporanee.push(vuoto);
    expect(schemaMigrations.readIndex(vuoto)).toEqual({ found: false });
  });

  test('un indice valido viene ordinato per versione di arrivo', () => {
    const folder = pluginFinto([
      { from: 1, to: 2, reason: 'secondo', script: 'b.js' },
      { from: 0, to: 1, reason: 'primo', script: 'a.js' },
    ]);
    const index = schemaMigrations.readIndex(folder);
    expect(index.steps.map((s) => s.to)).toEqual([1, 2]);
  });

  test('senza "reason" l\'indice è rifiutato: è obbligatorio sempre', () => {
    const folder = pluginFinto([{ from: 0, to: 1, script: 'a.js' }]);
    const index = schemaMigrations.readIndex(folder);
    expect(index.error).toMatch(/non ha un "reason".*obbligatorio sempre/s);
  });

  test('uno step che salta una versione è rifiutato, dicendo quale salto', () => {
    const folder = pluginFinto([{ from: 0, to: 2, reason: 'salto', script: 'a.js' }]);
    expect(schemaMigrations.readIndex(folder).error).toMatch(/from: 0 → to: 2.*salta una versione/s);
  });

  test('senza "script" è rifiutato', () => {
    const folder = pluginFinto([{ from: 0, to: 1, reason: 'x' }]);
    expect(schemaMigrations.readIndex(folder).error).toMatch(/non ha uno "script"/);
  });

  test('un indice senza "steps" è rifiutato', () => {
    const folder = pluginFinto(null);
    fs.writeFileSync(
      path.join(folder, 'migrations', 'dbSchemaMigrations', 'dbSchemaMigrations.json5'),
      '{ "qualcosa": 1 }', 'utf8'
    );
    expect(schemaMigrations.readIndex(folder).error).toMatch(/manca la chiave "steps"/);
  });
});

describe('schemaMigrations — stato dello schema', () => {
  test('uno spazio nuovo è alla versione 0, non « in errore »', async () => {
    const db = await dbTemporaneo('nuovo');
    expect(await schemaMigrations.getCurrentVersion(db)).toBe(0);
    await db.close();
  });

  test('la tabella di servizio vive DENTRO lo spazio del plugin', async () => {
    // È la deroga dichiarata di SPEC §11: lo stato sta nel database, non in un
    // .json5, così viaggia insieme ai dati che descrive.
    const db = await dbTemporaneo('stato');
    await schemaMigrations.ensureStateTable(db);
    const tabelle = await db.all(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
      [schemaMigrations.STATE_TABLE]
    );
    expect(tabelle).toHaveLength(1);
    await db.close();
  });

  test('ensureStateTable è idempotente', async () => {
    const db = await dbTemporaneo('idem');
    await schemaMigrations.ensureStateTable(db);
    await expect(schemaMigrations.ensureStateTable(db)).resolves.not.toThrow();
    await db.close();
  });
});

describe('schemaMigrations — applicazione', () => {
  const SCRIPT_COLONNA = `
    module.exports = async ({ connection }) => {
      await connection.exec('CREATE TABLE IF NOT EXISTS hits (id INTEGER PRIMARY KEY)');
    };
  `;
  const SCRIPT_ALTER = `
    module.exports = async ({ connection }) => {
      await connection.exec('ALTER TABLE hits ADD COLUMN userAgent TEXT');
    };
  `;

  test('applica la catena e registra la versione raggiunta', async () => {
    const folder = pluginFinto(
      [
        { from: 0, to: 1, reason: 'crea la tabella hits', script: 'v1.js' },
        { from: 1, to: 2, reason: 'hits guadagna userAgent', script: 'v2.js' },
      ],
      { 'v1.js': SCRIPT_COLONNA, 'v2.js': SCRIPT_ALTER }
    );
    const db = await dbTemporaneo('catena');

    const esito = await schemaMigrations.applyPending({
      pluginName: 'analytics', pluginFolder: folder, connection: db,
    });

    expect(esito.error).toBeUndefined();
    expect(esito.applied).toEqual([1, 2]);
    expect(await schemaMigrations.getCurrentVersion(db)).toBe(2);

    const colonne = await db.all('PRAGMA table_info(hits)');
    expect(colonne.map((c) => c.name)).toEqual(['id', 'userAgent']);
    await db.close();
  });

  test('È IDEMPOTENTE: una seconda esecuzione non applica nulla', async () => {
    const folder = pluginFinto(
      [{ from: 0, to: 1, reason: 'crea hits', script: 'v1.js' }],
      { 'v1.js': SCRIPT_COLONNA }
    );
    const db = await dbTemporaneo('idempotente');

    const primo = await schemaMigrations.applyPending({ pluginName: 'a', pluginFolder: folder, connection: db });
    expect(primo.applied).toEqual([1]);

    const secondo = await schemaMigrations.applyPending({ pluginName: 'a', pluginFolder: folder, connection: db });
    expect(secondo.applied).toEqual([]);
    expect(secondo.error).toBeUndefined();
    expect(await schemaMigrations.getCurrentVersion(db)).toBe(1);
    await db.close();
  });

  test('LA VERSIONE NON AVANZA se lo step fallisce: è una ricevuta', async () => {
    const folder = pluginFinto(
      [{ from: 0, to: 1, reason: 'step che esplode', script: 'rotto.js' }],
      { 'rotto.js': 'module.exports = async () => { throw new Error("esplode"); };' }
    );
    const db = await dbTemporaneo('fallito');

    const esito = await schemaMigrations.applyPending({ pluginName: 'a', pluginFolder: folder, connection: db });
    expect(esito.applied).toEqual([]);
    expect(esito.error).toMatch(/lo step 0 → 1 è fallito.*step che esplode.*esplode/s);
    expect(await schemaMigrations.getCurrentVersion(db)).toBe(0);
    await db.close();
  });

  test('un dryRun non tocca il database', async () => {
    const folder = pluginFinto(
      [{ from: 0, to: 1, reason: 'crea hits', script: 'v1.js' }],
      { 'v1.js': SCRIPT_COLONNA }
    );
    const db = await dbTemporaneo('dryrun');

    const esito = await schemaMigrations.applyPending({
      pluginName: 'a', pluginFolder: folder, connection: db, dryRun: true,
    });
    expect(esito.applied).toEqual([1]);
    expect(await schemaMigrations.getCurrentVersion(db)).toBe(0);
    const tabelle = await db.all("SELECT name FROM sqlite_master WHERE name = 'hits'");
    expect(tabelle).toHaveLength(0);
    await db.close();
  });

  test('uno script dichiarato ma assente è un errore che dice DOVE lo cercava', async () => {
    const folder = pluginFinto([{ from: 0, to: 1, reason: 'x', script: 'manca.js' }]);
    const db = await dbTemporaneo('manca');
    const esito = await schemaMigrations.applyPending({ pluginName: 'a', pluginFolder: folder, connection: db });
    expect(esito.error).toMatch(/dichiara.*"manca\.js".*non esiste in/s);
    expect(esito.error).toContain('dbSchemaMigrations');
    await db.close();
  });

  test('uno script che non esporta una funzione è rifiutato, dicendo cosa ha trovato', async () => {
    const folder = pluginFinto(
      [{ from: 0, to: 1, reason: 'x', script: 'oggetto.js' }],
      { 'oggetto.js': 'module.exports = { non: "una funzione" };' }
    );
    const db = await dbTemporaneo('nonfunzione');
    const esito = await schemaMigrations.applyPending({ pluginName: 'a', pluginFolder: folder, connection: db });
    expect(esito.error).toMatch(/deve esportare una funzione, trovato: object/);
    await db.close();
  });

  test('una catena che non si attacca allo stato corrente è rifiutata, dicendo lo step mancante', async () => {
    const folder = pluginFinto(
      [{ from: 2, to: 3, reason: 'parte da lontano', script: 'v3.js' }],
      { 'v3.js': SCRIPT_COLONNA }
    );
    const db = await dbTemporaneo('buco');
    const esito = await schemaMigrations.applyPending({ pluginName: 'a', pluginFolder: folder, connection: db });
    expect(esito.error).toMatch(/schema è alla versione 0.*parte da 2.*manca lo step 0 → 1/s);
    await db.close();
  });

  test('un BUCO IN MEZZO alla catena ferma tutto — rilievo 3 della revisione', async () => {
    // ⚠ IL DIFETTO: il controllo di attacco guardava il PRIMO step pendente, non la
    // continuità. Con 0→1 e 2→3 (senza 1→2) il ciclo applicava entrambi e registrava
    // la versione 3: misurato `applied: [1, 3]`, con la v2 mai eseguita e la ricevuta
    // che impedisce di riprovare, perché 3 è « più avanti » di 2. Lo schema finiva in
    // uno stato che nessuno step descrive, e la migrazione mancante non era più
    // applicabile.
    //
    // Nota che readIndex() NON basta a coglierlo: lì si verifica che ogni step avanzi
    // di uno al suo interno (to === from + 1), non che gli step siano consecutivi
    // FRA LORO — due step singolarmente corretti possono lasciare un buco in mezzo.
    const folder = pluginFinto(
      [
        { from: 0, to: 1, reason: 'crea hits', script: 'v1.js' },
        { from: 2, to: 3, reason: 'manca il 1→2', script: 'v3.js' },
      ],
      { 'v1.js': SCRIPT_COLONNA, 'v3.js': SCRIPT_ALTER }
    );
    const db = await dbTemporaneo('buco-a-meta');

    const esito = await schemaMigrations.applyPending({
      pluginName: 'conBuco', pluginFolder: folder, connection: db,
    });

    // NESSUNO step applicato: applicarne una parte è peggio che non applicarne
    // nessuno, perché la ricevuta blocca il recupero.
    expect(esito.applied).toEqual([]);
    expect(await schemaMigrations.getCurrentVersion(db)).toBe(0);
    // Il messaggio NOMINA lo step mancante, non si limita a dire « catena invalida ».
    expect(esito.error).toMatch(/ha un buco/);
    expect(esito.error).toMatch(/manca lo step 1 → 2/);
    expect(esito.error).toMatch(/Nessuno step è stato applicato/);
    await db.close();
  });

  test('una catena CONSECUTIVA di tre step passa', async () => {
    // La controprova: il controllo nuovo non deve rifiutare una catena buona.
    const folder = pluginFinto(
      [
        { from: 0, to: 1, reason: 'uno', script: 'v1.js' },
        { from: 1, to: 2, reason: 'due', script: 'v2.js' },
        { from: 2, to: 3, reason: 'tre', script: 'v3.js' },
      ],
      {
        'v1.js': SCRIPT_COLONNA,
        'v2.js': SCRIPT_ALTER,
        'v3.js': 'module.exports = async ({ connection }) => { await connection.exec("ALTER TABLE hits ADD COLUMN ip TEXT"); };',
      }
    );
    const db = await dbTemporaneo('consecutiva');
    const esito = await schemaMigrations.applyPending({ pluginName: 'a', pluginFolder: folder, connection: db });
    expect(esito.error).toBeUndefined();
    expect(esito.applied).toEqual([1, 2, 3]);
    await db.close();
  });

  test('un plugin senza migrazioni è « saltato », non fallito', async () => {
    const vuoto = fs.mkdtempSync(path.join(os.tmpdir(), 'dbApi-senza-'));
    temporanee.push(vuoto);
    const db = await dbTemporaneo('senza');
    const esito = await schemaMigrations.applyPending({ pluginName: 'a', pluginFolder: vuoto, connection: db });
    expect(esito).toMatchObject({ applied: [], skipped: true });
    expect(esito.error).toBeUndefined();
    await db.close();
  });

  test('lo script riceve il NOME DEL MOTORE: un ALTER TABLE non si scrive uguale sui tre', async () => {
    const folder = pluginFinto(
      [{ from: 0, to: 1, reason: 'legge il motore', script: 'motore.js' }],
      {
        'motore.js': `
          module.exports = async ({ connection, engine }) => {
            await connection.exec('CREATE TABLE motore (nome TEXT)');
            await connection.run('INSERT INTO motore (nome) VALUES (?)', [engine]);
          };
        `,
      }
    );
    const db = await dbTemporaneo('motore');
    await schemaMigrations.applyPending({ pluginName: 'a', pluginFolder: folder, connection: db });
    expect(await db.get('SELECT nome FROM motore')).toEqual({ nome: 'sqlite' });
    await db.close();
  });
});
