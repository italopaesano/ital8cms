/**
 * An old installation, really used, meets the code that wants the files of the plugins in
 * `/data/<plugin>/`. Whatever happens at that first boot, the users must still get in.
 * → core/relocatePluginData.js; every single operation is covered by its unit tests
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const {
  LIMITED_USER, TrialClient, copyTrialSite, createTrialSite, expectStarted, listFiles,
  removeTrialSite, setDataFolderFlag, startTrialSite, stopTrialSites, strangersInPlugins, useEverything,
} = require('./trialSite');

const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;

describe('the first boot after the update', () => {
  let old;           // used without the flag — the files are in plugins/ — then updated
  let filesBefore;   // what the plugins had, path → content
  const copies = [];

  const contents = (site, folder) => Object.fromEntries(listFiles(site.dir, folder).map((f) => [f, fs.readFileSync(path.join(site.dir, f))]));
  const updated = async () => { const site = await copyTrialSite(old); copies.push(site); return site; };

  beforeAll(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {}); // saveJson5 names every file it writes
    old = await createTrialSite({ usesDataFolder: false });
    const run = await startTrialSite(old);
    expectStarted(run);
    const client = new TrialClient(old);
    expect(await client.login()).toBe(true);
    expect(await useEverything(old, client)).toEqual([]);
    await run.stop();

    filesBefore = Object.fromEntries(strangersInPlugins(old).filter((f) => fs.statSync(path.join(old.dir, f)).isFile())
      .map((f) => [f, fs.readFileSync(path.join(old.dir, f))]));
    expect(Object.keys(filesBefore).length).toBeGreaterThan(50);
    await setDataFolderFlag(old.dir, true);
  }, 120000);

  afterEach(stopTrialSites); // also after a failed assertion, or jest would wait for them for ever

  afterAll(() => {
    for (const site of [old, ...copies]) removeTrialSite(site);
    jest.restoreAllMocks();
  });

  /** Both users get in with their passwords, and the limited one is still limited. */
  async function usersGetIn(site) {
    const root = new TrialClient(site);
    const limited = new TrialClient(site);
    expect({ root: await root.login(), limited: await limited.login(LIMITED_USER) }).toEqual({ root: true, limited: true });
    expect((await root.get('/api/adminUsers/userList')).status).toBe(200);
    expect((await limited.get('/api/adminUsers/userList')).status).toBe(403);
    return root;
  }

  const cli = (site, ...args) => execFileSync(process.execPath, ['bin/ital8cms-cli.js', ...args], { cwd: site.dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  test('every file is in /data with its content, the users get in, everything can still be saved', async () => {
    const site = await updated();
    const run = await startTrialSite(site);
    expectStarted(run);
    expect(run.output()).toMatch(/\[RELOCATE\].*file di 28 plugin spostati/); // the 27 of the project and the guest
    expect(strangersInPlugins(site)).toEqual([]);

    // Found by content, outside the copies the relocation keeps for itself: the settings
    // that pointed to the old folders are the only change.
    const now = Object.entries(contents(site, 'data')).filter(([f]) => !f.startsWith('data/_relocation/')).map(([, content]) => content);
    const changed = Object.entries(filesBefore).filter(([, content]) => !now.some((other) => other.equals(content))).map(([f]) => f);
    expect(changed.sort()).toEqual(['analytics', 'dbApi', 'exampleComplete', 'sentinel'].map((p) => `plugins/${p}/pluginConfig.json5`)
      .filter((f) => /dataPath|SQLitePath/.test(filesBefore[f])));

    const client = await usersGetIn(site);
    expect((await client.get('/vecchia')).status).toBe(301);
    const refused = (await useEverything(site, client)).filter((line) => !/^create a (role|user)/.test(line)); // they exist already
    expect(refused).toEqual([]);
    await run.stop();

    const again = await startTrialSite(site);
    expectStarted(again);
    expect(again.output()).not.toContain('[RELOCATE]');
    await usersGetIn(site);
    await again.stop();
  }, 90000);

  // They were .json5, written again whole at every entry: tests/unit/core/jsonlLog.test.js.
  test('the registers of installations and emails arrive in /data as .jsonl, with every entry', async () => {
    const site = await updated();
    const REGISTERS = [
      ['admin', 'pluginInstallLog', { startedAt: '2026-11-01T10:00:00.000Z', pluginName: 'primo' }, { startedAt: '2026-11-02T10:00:00.000Z', pluginName: 'secondo' }],
      ['admin', 'themeInstallLog', { startedAt: '2026-11-01T10:00:00.000Z', themeName: 'primo' }, { startedAt: '2026-11-02T10:00:00.000Z', themeName: 'secondo' }],
      ['mailer', 'mailerLog', { timestamp: '2026-11-02T10:00:00.000Z', id: 'seconda' }, { timestamp: '2026-11-01T10:00:00.000Z', id: 'prima' }], // the newest was on top
    ];
    for (const [plugin, name, ...entries] of REGISTERS) {
      fs.writeFileSync(path.join(site.dir, 'plugins', plugin, `${name}.json5`), `// JSON5\n${JSON.stringify({ entries }, null, 2)}\n`);
    }

    const run = await startTrialSite(site);
    expectStarted(run);
    await run.stop();

    const has = (file) => fs.existsSync(path.join(site.dir, file));
    for (const [plugin, name, ...entries] of REGISTERS) {
      expect({ name, left: [`plugins/${plugin}/${name}.json5`, `data/${plugin}/${name}.json5`].filter(has) }).toEqual({ name, left: [] });
      const lines = fs.readFileSync(path.join(site.dir, 'data', plugin, `${name}.jsonl`), 'utf8').trim().split('\n').map(JSON.parse);
      const date = (entry) => entry.timestamp || entry.startedAt;
      expect(lines.slice(0, 2)).toEqual([...entries].sort((a, b) => date(a).localeCompare(date(b))));
    }
    expect(strangersInPlugins(site)).toEqual([]);
  }, 90000);

  (asRoot ? test.skip : test)('a folder that cannot be moved: the CMS runs from the old place, boot after boot', async () => {
    const site = await updated();
    const locked = path.join(site.dir, 'plugins/rateLimiter/logs');
    fs.chmodSync(locked, 0o500);
    try {
      for (let boot = 1; boot <= 2; boot += 1) {
        const run = await startTrialSite(site);
        expectStarted(run);
        expect(run.output()).toMatch(/\[RELOCATE\].*NON SONO STATI SPOSTATI/);
        expect(run.output()).toContain('plugins/rateLimiter/logs');
        await usersGetIn(site);
        await run.stop();
        expect(fs.existsSync(path.join(site.dir, 'data/adminUsers'))).toBe(false);
      }
    } finally { fs.chmodSync(locked, 0o700); }

    const run = await startTrialSite(site);
    expectStarted(run);
    expect(strangersInPlugins(site)).toEqual([]);
    await usersGetIn(site);
    await run.stop();
  }, 90000);

  test('two different copies of the accounts: it does not start, it says how to choose, and then it works', async () => {
    const site = await updated();
    const other = path.join(site.dir, 'data/adminUsers/userAccount.json5');
    fs.mkdirSync(path.dirname(other), { recursive: true });
    fs.writeFileSync(other, '{ "users": { "sconosciuto": { "email": "", "hashPassword": "", "roleIds": [0] } } }');

    const stopped = await startTrialSite(site);
    await stopped.closed;
    expect(stopped.exitCode).toBe(1);
    expect(stopped.output()).toMatch(/\[RELOCATE\].*"adminUsers" È FERMO/);
    expect(stopped.output()).toContain('npm run cli -- relocate adminUsers --keep plugin');
    expect(stopped.output()).toMatch(/\[FATAL\].*adminUsers — i suoi file sono in due posti/);
    expect(fs.readFileSync(path.join(site.dir, 'plugins/adminUsers/userAccount.json5'))).toEqual(filesBefore['plugins/adminUsers/userAccount.json5']);

    // The command of the message; for a program its output is JSON and nothing else.
    const { setAside } = JSON.parse(cli(site, '--json', 'relocate', 'adminUsers', '--keep', 'plugin'));
    expect(setAside).toEqual([expect.stringContaining('discarded/data/adminUsers/userAccount.json5')]);
    const run = await startTrialSite(site);
    expectStarted(run);
    await usersGetIn(site);
    expect(() => cli(site, 'relocate', 'adminUsers', '--keep', 'data')).toThrow(/il CMS è in esecuzione/);
    await run.stop();
    expect(cli(site, 'relocate', 'adminUsers', '--keep', 'data')).toContain('niente da scegliere');
  }, 90000);

  test('a second instance, started while the files are moving, stops at the lock', async () => {
    const site = await updated();
    const hold = path.join(site.base, 'hold.js');
    // The first file waits three seconds before moving.
    fs.writeFileSync(hold, `
      const fs = require('fs');
      const rename = fs.renameSync;
      let first = true;
      fs.renameSync = (from, to) => {
        if (first && String(to).includes('/data/')) { first = false; fs.writeFileSync(${JSON.stringify(path.join(site.base, 'moving'))}, ''); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000); }
        rename(from, to);
      };
    `);
    const starting = startTrialSite(site, { nodeArgs: ['--require', hold] });
    for (let i = 0; i < 1000 && !fs.existsSync(path.join(site.base, 'moving')); i += 1) await new Promise((r) => setTimeout(r, 20));

    const second = await startTrialSite(site);
    expect(second.exitCode).toBe(1);
    expect(second.output()).toContain('[LOCK]');
    expect(second.output()).not.toContain('[RELOCATE]');

    const first = await starting;
    expectStarted(first);
    expect(strangersInPlugins(site)).toEqual([]);
    await usersGetIn(site);
    await first.stop();
  }, 90000);

  test('only the boot moves: the steps of an update that fails leave everything to the old version', async () => {
    const site = await updated();
    // What `npm run update` runs before its smoke test, with the new code in place.
    execFileSync(process.execPath, ['scripts/depsSync.js'], { cwd: site.dir, stdio: 'ignore' });
    expect(Object.keys(filesBefore).filter((f) => !fs.existsSync(path.join(site.dir, f)))).toEqual([]);

    await setDataFolderFlag(site.dir, false); // the rollback: the old code is back
    const run = await startTrialSite(site);
    expectStarted(run);
    await usersGetIn(site);
    await run.stop();
  }, 90000);
});
