/**
 * One click must not switch a site off. For every plugin of the project: the panel either
 * refuses to deactivate it, saying why, or the site starts again without it.
 *
 * Until v4.0.4 it accepted all of them: without adminUsers, admin, adminAccessControl or
 * simpleI18n the CMS stops at the next start, and with it the panel to go back from.
 */

'use strict';

const path = require('path');
const loadJson5 = require('../../core/loadJson5');
const { TrialClient, createTrialSite, expectStarted, pluginNamesOf, removeTrialSite, startTrialSite, stopTrialSites } = require('./trialSite');

jest.setTimeout(300000);

let site;
beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  site = await createTrialSite({ usesDataFolder: true });
}, 120000);
afterEach(stopTrialSites);
afterAll(() => {
  removeTrialSite(site);
  jest.restoreAllMocks();
});

const configOf = (plugin) => loadJson5(path.join(site.dir, 'data', plugin, 'pluginConfig.json5'));

async function asRoot() {
  const run = await startTrialSite(site);
  expectStarted(run);
  const root = new TrialClient(site);
  expect(await root.login()).toBe(true);
  return root;
}

test('every plugin: refused with a reason, or the site starts without it', async () => {
  let root = await asRoot();
  const refused = {};
  const fatal = [];
  for (const plugin of pluginNamesOf(site.dir)) {
    const { status, data } = await root.post(`/api/admin/plugins/${plugin}/toggle`, { active: 0 });
    if (!data.success) {
      expect({ plugin, status, active: configOf(plugin).active }).toEqual({ plugin, status: 409, active: 1 });
      refused[plugin] = data.error;
      continue;
    }
    expect(configOf(plugin).active).toBe(0);
    await stopTrialSites();
    const run = await startTrialSite(site);
    const client = new TrialClient(site);
    if (!run.started || !(await client.login())) {
      fatal.push(`${plugin}: ${run.output().split('\n').filter((line) => /FATAL|Error/.test(line)).slice(0, 4).join(' ')}`);
      break; // the site is gone: this is what a user would have had
    }
    root = client;
    expect((await root.post(`/api/admin/plugins/${plugin}/toggle`, { active: 1 })).data).toMatchObject({ success: true });
  }
  if (fatal.length > 0) throw new Error(`switched off from the panel, and the site is not usable any more:\n  ${fatal.join('\n  ')}`);

  expect(Object.keys(refused)).toEqual(expect.arrayContaining(['adminUsers', 'adminAccessControl', 'admin', 'simpleI18n', 'seo']));
  expect(refused.adminUsers).toContain('essentialPlugins');
  expect(refused.simpleI18n).toContain('__()');
  expect(refused.seo).toContain('adminSeo'); // the one to switch off before
});

test('the same holds for the editor of the configuration', async () => {
  const root = await asRoot();
  const save = async (plugin, change) => root.post(`/api/admin/plugins/${plugin}/config`, { config: change({ ...configOf(plugin) }) });

  const off = await save('adminUsers', (config) => ({ ...config, active: 0 }));
  expect([off.status, off.data.success, configOf('adminUsers').active]).toEqual([409, false, 1]);

  // A missing field is a missing field, not a zero: it used to switch the plugin off.
  const { active: _active, isInstalled, weight, dependency, ...rest } = configOf('adminUsers');
  expect((await root.post('/api/admin/plugins/adminUsers/config', { config: rest })).data).toMatchObject({ success: true });
  expect(configOf('adminUsers')).toMatchObject({ active: 1, isInstalled, weight, dependency });

  for (const active of ['1', true, 2]) {
    expect((await save('examplePlugin', (config) => ({ ...config, active }))).status).toBe(400);
    expect((await root.post('/api/admin/plugins/examplePlugin/toggle', { active })).status).toBe(400);
  }
  expect((await save('examplePlugin', (config) => ({ ...config, active: 0 }))).data).toMatchObject({ success: true });
  expect(configOf('examplePlugin').active).toBe(0);
});
