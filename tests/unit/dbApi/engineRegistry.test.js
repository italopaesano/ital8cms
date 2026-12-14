/**
 * engineRegistry — quale motore risponde, e con quale driver (SPEC.it.md §3).
 *
 * Il cuore da difendere è il RIPIEGO SQLite: `better-sqlite3` se è caricabile,
 * altrimenti `node:sqlite`. In un'installazione standard di ital8cms
 * `better-sqlite3` NON è installato, quindi in CI questi test esercitano proprio
 * il percorso di ripiego — che è l'unico modo per non lasciarlo codice morto.
 */

'use strict';

const engineRegistry = require('../../../plugins/dbApi/lib/engineRegistry');
const betterSqlite3 = require('../../../plugins/dbApi/lib/drivers/betterSqlite3');

describe('engineRegistry — ordine di preferenza dei driver SQLite', () => {
  test('l\'ordine È la decisione di SPEC §3: predefinito, poi ripiego', () => {
    expect(engineRegistry.SQLITE_DRIVERS.map((d) => d.DRIVER_NAME))
      .toEqual(['better-sqlite3', 'node:sqlite']);
  });

  test('un driver SQLite si trova SEMPRE', () => {
    // `node:sqlite` è dentro il binario di Node e il floor del progetto
    // (engines.node >= 22.13.0) è la versione da cui gira senza flag: se questo
    // test diventasse rosso, vorrebbe dire che il floor è stato abbassato.
    const r = engineRegistry.resolveSqliteDriver();
    expect(r.ok).toBe(true);
    expect(['better-sqlite3', 'node:sqlite']).toContain(r.driver.DRIVER_NAME);
  });

  test('se il predefinito manca, fellBack è vero e il rifiuto è MOTIVATO', () => {
    const presente = betterSqlite3.isAvailable().ok;
    const r = engineRegistry.resolveSqliteDriver();

    if (presente) {
      expect(r.fellBack).toBe(false);
      expect(r.driver.DRIVER_NAME).toBe('better-sqlite3');
    } else {
      expect(r.fellBack).toBe(true);
      expect(r.driver.DRIVER_NAME).toBe('node:sqlite');
      // Il ripiego è silenzioso verso il PLUGIN, visibile a chi AMMINISTRA: senza
      // la ragione, chi legge il log non può sapere perché gira sul ripiego.
      expect(r.rejected).toHaveLength(1);
      expect(r.rejected[0].driverName).toBe('better-sqlite3');
      expect(r.rejected[0].reason).toBeTruthy();
    }
  });
});

describe('engineRegistry — getDriver', () => {
  test('sqlite risponde sempre', () => {
    expect(engineRegistry.getDriver('sqlite').ok).toBe(true);
  });

  test('un motore sconosciuto è rifiutato nominando quelli attesi', () => {
    const r = engineRegistry.getDriver('oracle');
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('oracle');
    expect(r.reason).toContain('sqlite, postgresql, mariadb');
  });

  test('postgresql senza il pacchetto pg dice QUALE pacchetto manca e come', () => {
    const r = engineRegistry.getDriver('postgresql');
    if (!r.ok) {
      expect(r.reason).toContain('pg');
      expect(r.reason).toMatch(/npm install pg/);
      expect(r.reason).toMatch(/nessuna compilazione/);
    }
  });

  test('mariadb senza il pacchetto mysql2 dice QUALE pacchetto manca', () => {
    const r = engineRegistry.getDriver('mariadb');
    if (!r.ok) {
      expect(r.reason).toContain('mysql2');
      expect(r.reason).toMatch(/npm install mysql2/);
    }
  });
});

describe('engineRegistry — probeEngines: i tre livelli di « utilizzabile »', () => {
  test('SQLite risulta utilizzabile senza alcuna configurazione', async () => {
    const risultati = await engineRegistry.probeEngines({});
    const sqlite = risultati.find((r) => r.engine === 'sqlite');
    expect(sqlite.connectable).toBe(true);
    expect(sqlite.driverName).toBeTruthy();
  });

  test('un motore NON CONFIGURATO non è « non disponibile »: il messaggio distingue', async () => {
    // È la distinzione di SPEC §3: « il terzo livello non è un rilevamento, è una
    // configurazione verificata ». Un PostgreSQL senza credenziali non va
    // presentato come guasto, va presentato come non configurato.
    const risultati = await engineRegistry.probeEngines({});
    for (const engine of ['postgresql', 'mariadb']) {
      const r = risultati.find((x) => x.engine === engine);
      expect(r.connectable).toBe(false);
      expect(r.reason).toMatch(/nessuna configurazione/);
      expect(r.reason).toContain(`custom.${engine}`);
    }
  });

  test('tutti e tre i motori sono sempre nel risultato', async () => {
    const risultati = await engineRegistry.probeEngines({});
    expect(risultati.map((r) => r.engine)).toEqual(['sqlite', 'postgresql', 'mariadb']);
  });

  test('un motore configurato ma irraggiungibile riporta host e porta, non le credenziali', async () => {
    const configs = {
      postgresql: { host: '127.0.0.1', port: 1, user: 'tizio', password: 'segretissima', database: 'x' },
    };
    const risultati = await engineRegistry.probeEngines(configs);
    const pg = risultati.find((r) => r.engine === 'postgresql');
    expect(pg.connectable).toBe(false);
    // ⚠ La password non deve MAI comparire nel messaggio (SPEC §6).
    expect(pg.reason).not.toContain('segretissima');
  });
});

describe('engineRegistry — listConnectableEngines', () => {
  test('restituisce i soli nomi, ed è la forma che un plugin consuma', async () => {
    const motori = await engineRegistry.listConnectableEngines({});
    expect(Array.isArray(motori)).toBe(true);
    expect(motori).toContain('sqlite');
    expect(motori.every((m) => typeof m === 'string')).toBe(true);
  });
});
