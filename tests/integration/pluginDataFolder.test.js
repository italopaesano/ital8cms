/**
 * The standard `/data/<plugin>/`, seen from outside: a real site, really used.
 * → docs/decisions/plugin-data-folder.it.md
 *
 * tests/unit/core/pluginDataCensus.test.js reads the sources and cannot know what a
 * variable holds. Here the site runs with a recorder that writes down who looks for
 * anything in `plugins/` that is not code: a forgotten path has no way to stay silent.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const {
  TrialClient, createTrialSite, everyAddress, expectStarted, knockEverywhere, listFiles, pluginNamesOf,
  recordedAccesses, removeTrialSite, startTrialSite, strangersInPlugins, useEverything,
} = require('./trialSite');

// Parts of a plugin's code that may not be there: looking for them is legitimate.
const OPTIONAL_CODE = /^plugins\/[^/]+\/(package\.json|webPages|migrations(\/.*)?)$/;

const KNOWN_500 = {
  '/pluginPages/exampleComplete/demo.ejs': 'a template rendered by its own route, /api/exampleComplete/demo, which passes the variables it needs',
};

// Approved exceptions to « no plugin opens the files of another » (rule 5).
const OPENS_OTHERS = {
  admin: 'activates and configures plugins, and installs them',
  dbApi: 'reads `dbEngines` of the plugin that asks for a database, and is a guest in its folder',
};

/** Throws with the whole list: `toEqual([])` would show a few lines of it. */
function expectNone(title, list) {
  if (list.length > 0) throw new Error(`${title}\n\n${list.map((l) => `  ${l}`).join('\n')}`);
}

describe('a site whose plugins follow the standard', () => {
  let site;
  let loggedIn;
  let refused;
  let broken;
  let knocked;

  beforeAll(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {}); // saveJson5 names every file it writes
    site = await createTrialSite({ usesDataFolder: true });
    const run = await startTrialSite(site, { record: true });
    expectStarted(run);

    const client = new TrialClient(site);
    loggedIn = await client.login();
    refused = await useEverything(site, client);
    ({ tried: knocked, broken } = await knockEverywhere(site, client));
    for (const address of everyAddress(site)) {
      const { status, text } = await client.get(address);
      if (status >= 500 && !(address in KNOWN_500)) broken.push(`${address} → ${status} ${text.slice(0, 200)}`);
    }
    await run.stop();
  }, 120000);

  afterAll(() => {
    removeTrialSite(site);
    jest.restoreAllMocks();
  });

  test('it works: the root user of the wizard gets in, and everything can be saved', () => {
    expect(loggedIn).toBe(true);
    expectNone('Steps refused by the site:', refused);
    expect(knocked).toBeGreaterThan(60);
    expectNone('Addresses that answer with a server error:', broken);
  });

  test('nothing is born in plugins/', () => {
    expectNone('Found in the code folders after using the site:', strangersInPlugins(site));
  });

  test('nobody looks in plugins/ for something that is not code', () => {
    const accesses = recordedAccesses(site).filter(({ foreign }) => !foreign);
    // The optional pieces of code are always looked for: without them the recorder is off.
    expect(accesses.filter(({ file }) => OPTIONAL_CODE.test(file)).length).toBeGreaterThan(20);
    expectNone('Live files looked for in the code folders:', accesses
      .filter(({ file }) => !OPTIONAL_CODE.test(file))
      .map(({ op, file, by }) => `${op} ${file}\n      ${by.join(' ← ')}`));
  });

  test('no plugin opens the files of another one', () => {
    const accesses = recordedAccesses(site).filter(({ foreign }) => foreign);
    // The exceptions are really there: without them the recorder would be off.
    expect([...new Set(accesses.map(({ foreign }) => foreign))]).toEqual(expect.arrayContaining(Object.keys(OPENS_OTHERS)));
    expectNone('Files opened by a plugin that does not own them:', accesses
      .filter(({ foreign }) => !(foreign in OPENS_OTHERS))
      .map(({ op, file, by, foreign }) => `${foreign}: ${op} ${file}\n      ${by.join(' ← ')}`));
  });

  test('every configuration has its live copy in the data folder of its plugin, and only there', () => {
    const missing = pluginNamesOf(site.dir).flatMap((name) => fs.readdirSync(path.join(site.dir, 'plugins', name))
      .filter((f) => f.endsWith('.default.json5'))
      .map((f) => path.join('data', name, f.replace('.default.json5', '.json5'))))
      .filter((f) => !fs.existsSync(path.join(site.dir, f)));
    expectNone('Live configurations that were not created:', missing);
  });

  test('the data folders can be read only by who runs the site', () => {
    // `/data` itself arrives open (755), created by git.
    expectNone('Folders open to other users of the machine:', ['', ...fs.readdirSync(path.join(site.dir, 'data'), { withFileTypes: true })
      .filter((e) => e.isDirectory()).map((e) => e.name)]
      .map((name) => [name, (fs.statSync(path.join(site.dir, 'data', name)).mode & 0o777).toString(8)])
      .filter(([, mode]) => mode !== '700')
      .map(([name, mode]) => `data/${name}: ${mode}`));
  });

  test('a second boot finds the same users and the same configurations', async () => {
    const configs = () => Object.fromEntries(listFiles(site.dir, 'data')
      .filter((f) => fs.existsSync(path.join(site.dir, f.replace(/^data/, 'plugins').replace(/\.json5$/, '.default.json5'))))
      .map((f) => [f, fs.readFileSync(path.join(site.dir, f), 'utf8')]));
    const before = configs();

    const run = await startTrialSite(site);
    expectStarted(run);
    const again = await new TrialClient(site).login();
    await run.stop();

    expect(again).toBe(true);
    expect(Object.keys(before).length).toBeGreaterThan(25);
    expect(configs()).toEqual(before);
  }, 60000);
});
