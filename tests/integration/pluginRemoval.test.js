/**
 * `uninstall` and `purge`, typed by a person, on a site that is really used.
 * → core/removePlugin.js; what prevents them, one by one, is in its unit tests
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const loadJson5 = require('../../core/loadJson5');
const editJson5 = require('../../core/editJson5');
const { TrialClient, createTrialSite, expectStarted, removeTrialSite, startTrialSite, stopTrialSites } = require('./trialSite');

const PLUGIN = 'contatti';
const FILES = {
  'main.js': `module.exports = { async loadPlugin() {}, getRouteArray: () => [{
    method: 'GET', path: '/ping', access: { requiresAuth: false, allowedRoles: [] }, handler: async (ctx) => { ctx.body = 'pong'; } }] };\n`,
  'pluginDescription.json5': `{ "name": "${PLUGIN}", "version": "1.0.0", "usesDataFolder": true, "description": "", "author": "", "email": "", "license": "ISC" }\n`,
  'pluginConfig.default.json5': '{ "schemaVersion": 1, "active": 1, "weight": 100, "dependency": {}, "nodeModuleDependency": {}, "custom": {} }\n',
};

let site;

beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {}); // saveJson5 names every file it writes
  site = await createTrialSite({ usesDataFolder: true });
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { cwd, stdio: ['ignore', 'ignore', 'pipe'] });
  const origin = path.join(site.base, `ital8cms-plugin-${PLUGIN}`);
  fs.mkdirSync(origin);
  for (const [name, content] of Object.entries(FILES)) fs.writeFileSync(path.join(origin, name), content);
  git(origin, 'init', '-q');
  git(origin, 'add', '-A');
  git(origin, 'commit', '-qm', 'x');
  git(site.dir, 'clone', '-q', '--depth', '1', `file://${origin}`, `plugins/${PLUGIN}`);
}, 120000);

afterEach(stopTrialSites);

afterAll(() => {
  removeTrialSite(site);
  jest.restoreAllMocks();
});

/** The command as a person runs it; `typed` is what they answer. */
function cli(args, typed = '') {
  const { status, stdout, stderr } = spawnSync(process.execPath, ['bin/ital8cms-cli.js', ...args], { cwd: site.dir, input: typed, encoding: 'utf8', timeout: 20000 });
  return { status, said: stdout + stderr };
}
const has = (rel) => fs.existsSync(path.join(site.dir, rel));

test('a plugin goes away, its data only when asked, and the site carries on', async () => {
  const run = await startTrialSite(site);
  expectStarted(run);
  const client = new TrialClient(site);
  expect((await client.get(`/api/${PLUGIN}/ping`)).text).toBe('pong');
  expect(has(`data/${PLUGIN}/pluginConfig.json5`)).toBe(true);
  expect(cli(['uninstall', PLUGIN, '--yes'])).toEqual({ status: 1, said: expect.stringContaining(`in esecuzione (PID ${run.proc.pid})`) });
  await run.stop();
  fs.writeFileSync(path.join(site.dir, 'data', PLUGIN, 'messaggi.jsonl'), '{"m":1}\n');
  await editJson5(path.join(site.dir, 'data/seo/pluginConfig.json5'), ['custom', 'siteName'], 'Il mio sito');

  // Nothing happens until somebody says so.
  expect(cli(['uninstall', PLUGIN, '--dry-run', '--yes'])).toEqual({ status: 0, said: expect.stringContaining(`plugins/${PLUGIN}/`) });
  expect(cli(['uninstall', PLUGIN], 'n\n')).toEqual({ status: 1, said: expect.stringContaining('non è stato toccato nulla') });
  expect(cli(['purge', PLUGIN], 'y\n')).toEqual({ status: 1, said: expect.stringContaining('non è stato toccato nulla') }); // it wants the name

  // Nobody there to answer: a script would have taken the silence, and code 0, for « done ».
  for (const args of [['uninstall', PLUGIN], ['purge', PLUGIN], ['reset', PLUGIN], ['reset', 'adminUsers']]) {
    expect({ args, ...cli(args) }).toEqual({ args, status: 1, said: expect.stringContaining('--yes') });
    const { status, stdout } = spawnSync(process.execPath, ['bin/ital8cms-cli.js', '--json', ...args], { cwd: site.dir, input: '', encoding: 'utf8' });
    expect({ args, status, answer: JSON.parse(stdout) }).toEqual({ args, status: 1, answer: { ok: false, error: 'client_error', message: expect.stringContaining('--yes') } });
  }
  expect(has(`data/${PLUGIN}/pluginConfig.json5`)).toBe(true);
  expect(has(`plugins/${PLUGIN}/main.js`)).toBe(true);

  expect(cli(['uninstall', PLUGIN], 'y\n')).toEqual({ status: 0, said: expect.stringContaining('✓ uninstall') });
  expect({ code: has(`plugins/${PLUGIN}`), data: has(`data/${PLUGIN}/messaggi.jsonl`) }).toEqual({ code: false, data: true });
  expect(cli(['purge', '--list']).said).toContain(`data/${PLUGIN}/`);

  const purge = cli(['purge', PLUGIN], `${PLUGIN}\n`);
  expect(purge).toEqual({ status: 0, said: expect.stringContaining('messaggi.jsonl') }); // it had listed what was about to go
  expect(has(`data/${PLUGIN}`)).toBe(false);
  expect(cli(['purge', '--list']).said).toContain('nessun dato rimasto');

  // Launched by somebody who cannot look into data/, « nothing to do » would be a lie.
  if (!process.getuid || process.getuid() !== 0) {
    fs.chmodSync(path.join(site.dir, 'data/seo'), 0o000);
    const blind = [['reset', 'seo', '--dry-run'], ['migrate', 'seo', '--dry-run'], ['relocate', 'seo', '--keep', 'data'], ['purge', '--list']].map((args) => cli(args));
    fs.chmodSync(path.join(site.dir, 'data/seo'), 0o700);
    for (const answer of blind) expect(answer).toEqual({ status: 1, said: expect.stringContaining('non puoi leggere data/seo/') });
  }

  // A plugin of the CMS starts again from its defaults, and its GUI with it.
  expect(cli(['purge', 'seo', '--yes']).said).toContain('valori di default');
  expect(has('data/seo')).toBe(false);
  const again = await startTrialSite(site);
  expectStarted(again);
  expect(again.output()).not.toContain(PLUGIN);
  expect((await client.get(`/api/${PLUGIN}/ping`)).status).toBe(404);
  expect(loadJson5(path.join(site.dir, 'data/seo/pluginConfig.json5')).custom.siteName).not.toBe('Il mio sito');
  expect(await client.login()).toBe(true);
  expect((await client.get('/admin/seoManagement/globalSettings.ejs')).status).toBe(200);
}, 120000);
