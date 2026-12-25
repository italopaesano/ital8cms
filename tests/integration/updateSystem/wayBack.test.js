/**
 * Back to an old version, and back to an old snapshot: in both cases the files of the
 * plugins must be where the code that will run looks for them.
 *
 * `npm run update -- --tag <old>` and `npm run restore`, the real scripts, on a site
 * really used, with a local repository instead of GitHub and an `npm` that only puts
 * node_modules back.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const {
  LIMITED_USER, TrialClient, createTrialSite, expectStarted, removeTrialSite, setDataFolderFlag, startTrialSite, stopTrialSites, useEverything,
} = require('../trialSite');

const NODE_MODULES = path.join(__dirname, '../../../node_modules');

describe('back to what was before /data', () => {
  let site;
  let env;
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: site.dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const script = (name, ...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [`scripts/${name}`, ...args], { cwd: site.dir, encoding: 'utf8', env });
    return { status, said: stdout + stderr };
  };
  const inPlugins = () => path.join(site.dir, 'plugins/adminUsers/userAccount.json5');
  const inData = () => path.join(site.dir, 'data/adminUsers/userAccount.json5');

  async function usersGetIn() {
    const run = await startTrialSite(site);
    expectStarted(run);
    expect({ root: await new TrialClient(site).login(), limited: await new TrialClient(site).login(LIMITED_USER) }).toEqual({ root: true, limited: true });
    await run.stop();
  }

  beforeAll(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {}); // saveJson5 names every file it writes
    site = await createTrialSite({ usesDataFolder: false });
    fs.appendFileSync(path.join(site.dir, '.gitignore'), '\n/node_modules\n/plugins/*/node_modules\n');

    // v1: the same site, by a version that does not know /data. v2: the present one.
    fs.renameSync(path.join(site.dir, 'core/pluginDataFolder.js'), path.join(site.base, 'pluginDataFolder.js'));
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-qm', 'v1');
    git('tag', 'v1.0.0');
    fs.renameSync(path.join(site.base, 'pluginDataFolder.js'), path.join(site.dir, 'core/pluginDataFolder.js'));
    await setDataFolderFlag(site.dir, true);
    git('add', '-A');
    git('commit', '-qm', 'v2');
    git('tag', 'v2.0.0');
    execFileSync('git', ['clone', '-q', '--bare', site.dir, path.join(site.base, 'remote.git')]);
    git('remote', 'add', 'origin', path.join(site.base, 'remote.git'));

    const bin = path.join(site.base, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\nln -sfn '${NODE_MODULES}' node_modules\n`, { mode: 0o755 });
    env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` };

    const run = await startTrialSite(site);
    expectStarted(run);
    const client = new TrialClient(site);
    expect(await client.login()).toBe(true);
    expect(await useEverything(site, client)).toEqual([]);
    await run.stop();
    expect(fs.existsSync(inData())).toBe(true);
  }, 120000);

  afterEach(stopTrialSites);
  afterAll(() => {
    removeTrialSite(site);
    jest.restoreAllMocks();
  });

  test('update to a version that does not know /data: it finds the accounts; and forward again', async () => {
    const accounts = fs.readFileSync(inData(), 'utf8');
    const back = script('update.js', '--tag', 'v1.0.0', '--yes');
    expect(back).toMatchObject({ status: 0, said: expect.stringMatching(/non conosce \/data[\s\S]*✓ \d\d file di 28 plugin/) });
    expect(fs.existsSync(path.join(site.dir, 'core/pluginDataFolder.js'))).toBe(false); // it really is the old one
    expect(fs.readFileSync(inPlugins(), 'utf8')).toBe(accounts);
    expect(fs.existsSync(inData())).toBe(false);

    git('checkout', '-q', 'v2.0.0'); // the old version's own update script is not under test
    await usersGetIn();
    expect(fs.existsSync(inPlugins())).toBe(false);
  }, 90000);

  // Everything that must be as it was after a refusal: a snapshot is the first thing an
  // update leaves, the lock is what would stop the next one.
  const untouched = () => ({
    head: git('rev-parse', 'HEAD'),
    accounts: fs.readFileSync(inData(), 'utf8'),
    snapshots: fs.readdirSync(site.dir).includes('backups') ? fs.readdirSync(path.join(site.dir, 'backups')) : [],
    lock: fs.existsSync(path.join(site.dir, '.update.lock')),
  });

  // Those versions do not start on the settings of today, and one of them would put a home
  // page of its own over the site's: better to say it before touching anything.
  test('a version too old to start on the settings of today is refused, and nothing changes', () => {
    const before = untouched();
    expect(script('update.js', '--tag', 'v0.0.1-beta.8', '--yes')).toMatchObject({ status: 1, said: expect.stringMatching(/v0\.0\.1-beta\.8 non partirebbe[\s\S]*v0\.0\.1-beta\.9[\s\S]*npm run restore/) });
    expect(script('update.js', '--tag', 'v0.0.1-beta-3', '--yes').status).toBe(1); // written as the first tags were
    expect(untouched()).toEqual({ ...before, lock: false });

    expect(script('update.js', '--tag', 'v0.0.1-beta.9', '--dry-run', '--yes')).toMatchObject({ status: 0, said: expect.stringContaining('[dry-run]') });
  });

  test('a tag that does not exist stops the update before it stops the site', () => {
    const before = untouched();
    expect(script('update.js', '--tag', 'v1.0.00', '--yes')).toMatchObject({ status: 1, said: expect.stringContaining('la versione v1.0.00 non esiste') });
    expect(untouched()).toEqual({ ...before, lock: false });
  });

  test('without network the update can be tried again', () => {
    const before = untouched();
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const wrapper = path.join(site.base, 'bin', 'git');
    fs.writeFileSync(wrapper, `#!/bin/sh\n[ "$1" = fetch ] && exit 128\nexec '${real}' "$@"\n`, { mode: 0o755 });
    const offline = script('update.js', '--tag', 'v1.0.0', '--yes');
    fs.rmSync(wrapper);
    expect(offline).toMatchObject({ status: 1, said: expect.stringContaining('git fetch fallito') });
    expect(untouched()).toEqual({ ...before, lock: false });
  });

  test('an update that fails half way leaves the present version with its users', async () => {
    fs.writeFileSync(path.join(site.base, 'bin', 'npm'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const { status, said } = script('update.js', '--tag', 'v1.0.0', '--yes');
    expect({ status, said }).toMatchObject({ status: 1, said: expect.stringContaining('rollback eseguito') });
    expect(fs.existsSync(path.join(site.dir, 'core/pluginDataFolder.js'))).toBe(true);
    await usersGetIn();
  }, 90000);

  test('a snapshot from before the move, restored after it: the site starts, with those users', async () => {
    // As it was before: the files in plugins/, then a snapshot, then the update.
    await require(path.join(site.dir, 'core/relocatePluginData.js')).goBack(site.dir);
    const accounts = fs.readFileSync(inPlugins(), 'utf8');
    expect(script('backup.js', '--label', 'prima').status).toBe(0);
    await usersGetIn();
    fs.writeFileSync(inData(), '{ "users": {} }');

    const { status, said } = script('restore.js', '--latest', '--yes');
    expect({ status, said }).toMatchObject({ status: 0, said: expect.stringContaining('data/_relocation/') });
    expect(fs.readFileSync(inPlugins(), 'utf8')).toBe(accounts);
    await usersGetIn();
  }, 90000);
});
