/**
 * The spaces on a database SERVER: where a new connection lands, and how a space goes.
 *
 * `pg` and `mysql2` are not dependencies of the project, so here there is a small server
 * in their place, that knows only what matters: schemas, databases, and in which one a
 * table is born. The same steps were measured on PostgreSQL 14 and MariaDB 11.8.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

let mockServer; // schema or database → its tables

jest.mock('pg', () => {
  const { EventEmitter } = require('events');
  class Client {
    constructor(config) { this.config = config; this.searchPath = 'public'; }

    async connect() { if (this.config.password !== 'giusta') throw new Error(`password authentication failed for user "${this.config.user}"`); }

    async query(sql, params = []) {
      const name = /"([^"]+)"/.exec(sql)?.[1];
      if (sql.startsWith('SET search_path')) this.searchPath = name;
      else if (sql.startsWith('CREATE SCHEMA')) mockServer.set(name, mockServer.get(name) || []);
      else if (sql.startsWith('CREATE TABLE')) mockServer.get(this.searchPath).push(sql.split(' ')[2]);
      else if (sql.startsWith('DROP SCHEMA')) mockServer.delete(name);
      else if (sql.includes('pg_namespace')) return { rows: mockServer.has(params[0]) ? [{ tables: mockServer.get(params[0]).length }] : [] };
      return { rows: [], rowCount: 0 };
    }

    async end() {}
  }
  class Pool extends EventEmitter { // as pg-pool: a connection is born at the first query, and is used again
    constructor(config) { super(); this.config = config; }

    async query(...args) {
      if (!this.client) { this.client = new Client(this.config); await this.client.connect(); this.emit('connect', this.client); }
      return this.client.query(...args);
    }

    async end() {}
  }
  return { Client, Pool };
}, { virtual: true });

jest.mock('mysql2/promise', () => ({
  createConnection: async (config) => {
    if (config.password !== 'giusta') throw new Error(`Access denied for user '${config.user}'`);
    return {
      async query(sql, params = []) {
        if (sql.startsWith('DROP DATABASE')) mockServer.delete(/`([^`]+)`/.exec(sql)[1]);
        return [sql.includes('schemata') && mockServer.has(params[0]) ? [{ tables: String(mockServer.get(params[0]).length) }] : []];
      },
      async end() {},
    };
  },
}), { virtual: true });

let mockFolder; // where dbApi finds its configuration: not in that of whoever runs the tests
jest.mock('../../../core/pluginDataFolder', () => Object.assign(() => mockFolder, jest.requireActual('../../../core/pluginDataFolder')));

const main = require('../../../plugins/dbApi/main');
const postgresql = require('../../../plugins/dbApi/lib/drivers/postgresql');

const LOGIN = { host: 'db', user: 'sito', password: 'giusta', database: 'sito' };

beforeEach(() => { mockServer = new Map([['public', []]]); });

test('PostgreSQL: the tables of a plugin are born in its own schema, from the first connection', async () => {
  // The connection that creates the schema stays in the pool and serves what comes after.
  for (const plugin of ['contatti', 'altro']) {
    const db = await postgresql.openSpace({ kind: 'schema', schema: plugin }, LOGIN);
    await db.exec('CREATE TABLE righe (v INTEGER)');
  }
  expect(Object.fromEntries(mockServer)).toEqual({ public: [], contatti: ['righe'], altro: ['righe'] });
});

describe('dropPluginSpace', () => {
  const configFile = () => path.join(mockFolder, 'pluginConfig.json5');
  const configured = (custom) => fs.writeFileSync(configFile(), JSON.stringify({ active: 1, custom }));

  beforeEach(() => { mockFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'dbApi-drop-')); });
  afterEach(() => fs.rmSync(mockFolder, { recursive: true, force: true }));

  test.each([
    ['postgresql', 'contatti', { postgresql: LOGIN }],
    ['mariadb', 'ital8_contatti', { mariadb: LOGIN }],
  ])('%s: it says what there is, deletes only that, and only when asked', async (engine, name, block) => {
    configured({ selectedEngine: engine, ...block });
    mockServer.set(name, ['righe', 'note']).set('altro', ['righe']);
    const space = { engine, name, tables: 2 };

    expect(await main.dropPluginSpace('contatti', { dryRun: true })).toEqual(space);
    expect(mockServer.has(name)).toBe(true);
    expect(await main.dropPluginSpace('contatti')).toEqual(space);
    expect([...mockServer.keys()].sort()).toEqual(['altro', 'public']);
    expect(await main.dropPluginSpace('contatti')).toBeNull();
  });

  test.each(['postgresql', 'mariadb'])('%s: a server that refuses is an error, that names the space and never the password', async (engine) => {
    configured({ selectedEngine: engine, [engine]: { ...LOGIN, password: 'segretissima' } });
    const failure = await main.dropPluginSpace('contatti').catch((err) => err.message);
    expect(failure).toMatch(/contatti" su db:\d+.*(authentication failed|Access denied)/);
    expect(failure).not.toContain('segretissima');
  });

  test('nothing on a server: on SQLite, for a name that no space can have, with dbApi never started', async () => {
    configured({ selectedEngine: 'sqlite' });
    expect(await main.dropPluginSpace('contatti')).toBeNull();
    configured({ selectedEngine: 'postgresql', postgresql: LOGIN });
    expect(await main.dropPluginSpace('contatti-vecchio')).toBeNull();
    fs.rmSync(configFile());
    expect(await main.dropPluginSpace('contatti')).toBeNull();
  });

  test('a configuration that cannot be read is not « nothing on a server »', async () => {
    fs.writeFileSync(configFile(), '{ rotto');
    await expect(main.dropPluginSpace('contatti')).rejects.toThrow(/pluginConfig\.json5/);
  });
});
