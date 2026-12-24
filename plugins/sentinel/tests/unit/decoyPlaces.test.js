/**
 * Where the user's decoys are looked for, seen from the running engine, before and after
 * the plugin has been moved to `/data/sentinel/`.
 *
 * The log used to say « decoys/data/ » in both cases: whoever put the file there, as
 * told, kept getting a 404 and the same message.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const RULES = `{ "schemaVersion": 1, "rules": [
  { "name": "esca", "enabled": true, "category": "test", "action": "decoy", "match": { "path": ["/manca"] }, "decoy": { "file": "mia.html" } },
] }`;

const ctxFor = (reqPath) => ({
  path: reqPath, method: 'GET', querystring: '', headers: {}, session: null, ip: '203.0.113.7',
  get: () => '', set: () => {}, req: { rawHeaders: [], httpVersion: '1.1', headers: {} },
});

describe.each([
  [false, 'plugins/sentinel/decoys/data'],
  [true, 'data/sentinel/decoys'],
])('usesDataFolder: %s', (usesDataFolder, place) => {
  let root;
  let pluginFolder;
  let sentinel;
  let warnings;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-places-'));
    pluginFolder = path.join(root, 'plugins', 'sentinel');
    const live = usesDataFolder ? path.join(root, 'data', 'sentinel') : pluginFolder;
    fs.mkdirSync(pluginFolder, { recursive: true });
    fs.mkdirSync(live, { recursive: true });
    fs.writeFileSync(path.join(root, 'ital8Config.json5'), '{ "debugMode": 0 }');
    fs.writeFileSync(path.join(pluginFolder, 'pluginDescription.json5'), JSON.stringify({ name: 'sentinel', version: '1.0.0', usesDataFolder }));
    fs.writeFileSync(path.join(live, 'pluginConfig.json5'), JSON.stringify({
      active: 1, custom: { enabled: true, mode: 'enforce', sweepIntervalSeconds: 0, census: { saveIntervalSeconds: 0 }, log: { flushIntervalSeconds: 0 }, hitCounter: { flushIntervalSeconds: 0 } },
    }));
    fs.writeFileSync(path.join(live, 'sentinelRules.json5'), RULES);

    jest.resetModules();
    warnings = [];
    jest.spyOn(require('../../../../core/logger'), 'warn').mockImplementation((_prefix, message) => { warnings.push(message); });
    sentinel = require('../../main');
    await sentinel.loadPlugin({ getSharedObject: () => null }, pluginFolder);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await sentinel.shutdownPlugin({}, pluginFolder, { reason: 'test' });
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('the warning names the folder where the decoy is really looked for', () => {
    const named = warnings.map((w) => /né in (\S+)\/ né in (\S+)\//.exec(w)).find(Boolean);
    expect(named && named[1]).toBe(place);

    // Doing what the message says must work.
    fs.mkdirSync(path.join(root, named[1]), { recursive: true });
    fs.writeFileSync(path.join(root, named[1], 'mia.html'), '<p>esca mia</p>');
    const ctx = ctxFor('/manca');
    sentinel.getObjectToShareToOthersPlugin().evaluate(ctx).respond(ctx);
    expect(ctx.body).toBe('<p>esca mia</p>');
  });

  test('a decoy that disappeared is reported with the same folder', () => {
    const ctx = ctxFor('/manca');
    const verdict = sentinel.getObjectToShareToOthersPlugin().evaluate(ctx);
    expect(() => verdict.respond(ctx)).toThrow(`né in ${place}/`);
  });

  test('serving a decoy does not read the description of the plugin again', () => {
    // Hostile traffic must not set the pace of our reads from disk.
    fs.mkdirSync(path.join(root, place), { recursive: true });
    fs.writeFileSync(path.join(root, place, 'mia.html'), 'x');
    const reads = jest.spyOn(fs, 'readFileSync');
    for (let i = 0; i < 3; i += 1) {
      const ctx = ctxFor('/manca');
      sentinel.getObjectToShareToOthersPlugin().evaluate(ctx).respond(ctx);
    }
    expect(reads.mock.calls.map(([file]) => path.basename(String(file)))).toEqual(['mia.html']);
  });
});
