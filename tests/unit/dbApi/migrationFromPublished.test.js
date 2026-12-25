/**
 * dbApi for whoever updates from a published version: its live descriptor is still that of
 * the placeholder the plugin was until 0.0.1-beta.12.
 *
 * Starting from the version before, as the other tests of the chain do, the migration had
 * always worked. Starting from here it was discarded, and dbApi could not be turned on.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const loadJson5 = require('../../../core/loadJson5');
const migrationRunner = require('../../../core/migrationRunner');
const { checkNpmDeps } = require('../../../core/pluginStateResolver');

const ROOT = path.join(__dirname, '../../..');

// Byte by byte the file of v0.0.1-beta.12: the plugin is shipped off, so the boot adds nothing.
const PUBLISHED = `// This file follows the JSON5 standard - comments and trailing commas are supported
{
  "schemaVersion": 1,  // Versione della STRUTTURA del file (incrementare quando cambiano le chiavi). Vedi docs/decisions/config-lifecycle.it.md
  "active": 0,
  "weight": 0,
  "dependency": {},
  "nodeModuleDependency": {
    "better-sqlite3": "^9.2.2"
  },
}`;

let root;
let live;

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8-dbApi-'));
  fs.symlinkSync(path.join(ROOT, 'core'), path.join(root, 'core'), 'dir');
  const code = path.join(root, 'plugins/dbApi');
  fs.mkdirSync(code, { recursive: true });
  for (const part of ['migrations', 'pluginConfig.default.json5', 'pluginDescription.json5']) fs.cpSync(path.join(ROOT, 'plugins/dbApi', part), path.join(code, part), { recursive: true });
  live = path.join(root, 'data/dbApi/pluginConfig.json5');
  fs.mkdirSync(path.dirname(live), { recursive: true });
  fs.writeFileSync(live, PUBLISHED);
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

test('the boot finds the whole chain, and leaves the file to it', async () => {
  const { pending, invalid, protectedLivePaths } = await migrationRunner.reportPendingMigrations(root);
  expect(invalid).toEqual([]);
  expect(pending).toMatchObject([{ label: 'plugins/dbApi', from: 1, to: 3, allAutomatic: true }]);
  expect(protectedLivePaths).toEqual([live]);
});

test('migrated, it has its settings and asks for no module that is not installed', async () => {
  const target = migrationRunner.resolveTarget(root, 'dbApi');
  const { errors } = await migrationRunner.runMigrations(target);
  expect(errors).toEqual([]);

  const migrated = loadJson5(live);
  const shipped = loadJson5(target.defaultPath);
  expect(migrated).toEqual(shipped);
  expect(checkNpmDeps(migrated.nodeModuleDependency, () => null)).toMatchObject({ ok: true });
});
