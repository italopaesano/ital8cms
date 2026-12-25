/**
 * The plugins written by the `ital8cms-plugin-creator` skill, generated from its own
 * templates and used on a running site.
 *
 * Whoever asks for a new plugin gets this code, and nothing else runs it: a template left
 * behind by a change of the contracts would teach the old way without anybody noticing.
 * → docs/decisions/plugin-data-folder.it.md
 */

'use strict';

const fs = require('fs');
const path = require('path');
const JSON5 = require('json5');
const loadJson5 = require('../../core/loadJson5');
const setJson5Key = require('../../core/setJson5Key');
const {
  OPTIONAL_CODE, TrialClient, createTrialSite, expectStarted, recordedAccesses, removeTrialSite, startTrialSite, stopTrialSites, strangersInPlugins,
} = require('./trialSite');

const SKILL = fs.readFileSync(path.join(__dirname, '../../.claude/skills/ital8cms-plugin-creator/SKILL.md'), 'utf8');

/** The n-th block of code in that language after `anchor`, a line of the skill. */
function template(anchor, language, n = 0) {
  const from = SKILL.indexOf(anchor);
  const blocks = [...SKILL.slice(from).matchAll(new RegExp(`^\`\`\`${language}\\n([\\s\\S]*?)\\n\`\`\`$`, 'gm'))];
  if (from < 0 || !blocks[n]) throw new Error(`the skill has no ${language} block number ${n} after « ${anchor} »: if it was renamed, rename it here too`);
  return `${blocks[n][1]}\n`;
}

/** One replacement that must happen. */
function swap(text, find, replacement) {
  if (text.split(find).length !== 2) throw new Error(`« ${find} » is not once in:\n${text}`);
  return text.replace(find, () => replacement);
}

const EMPTY_LOAD = '  async loadPlugin(pluginSys, pathPluginFolder) {\n  },\n';
const minimal = template('### `main.js` — minimal variant', 'javascript');
const config = template('**Minimal / webPages / globalFunctions variant:**', 'json5');
const adminConfig = template('**Admin variant** (add `adminSections`)', 'json5');

/** The add-on that reads the configuration and writes data, composed as the skill says. */
function withOwnData() {
  const [requires, methods] = template('### Reading the configuration and writing data', 'javascript').split(/^\/\/ \.\.\. inside module\.exports.*\n/m);
  const gate = template('**Only if the plugin is pointless without writing**', 'javascript');
  const main = requires + swap(minimal, EMPTY_LOAD, `${methods}\n${gate}`);
  // The skill leaves the use of `addItem` to the author: here the route does it.
  return swap(main, "message: 'hello'", "message: 'hello', saved: await this.addItem({ at: Date.now() })");
}

const TWIN = '### Service + twin';
const PLUGINS = {
  skillMinimal: { 'main.js': minimal, 'pluginConfig.default.json5': config },
  skillData: { 'main.js': withOwnData(), 'pluginConfig.default.json5': config },
  skillPages: {
    'main.js': template('### `main.js` — webPages variant', 'javascript'),
    'pluginConfig.default.json5': config,
    'webPages/index.ejs': template('`webPages/{{pageName}}.ejs`:', 'ejs'),
  },
  skillGlobal: { 'main.js': template('### `main.js` — globalFunctions variant', 'javascript'), 'pluginConfig.default.json5': config },
  adminSkill: {
    'main.js': template('For each `sectionId` declared', 'javascript'),
    'pluginConfig.default.json5': adminConfig,
    'adminWebSections/skillSection/index.ejs': template('`adminWebSections/{{sectionId}}/index.ejs`:', 'ejs'),
  },
  skillService: { 'main.js': template(TWIN, 'javascript'), 'pluginConfig.default.json5': config },
  adminSkillService: {
    'main.js': template(TWIN, 'javascript', 1),
    'pluginConfig.default.json5': swap(config, 'dependency: {},', 'dependency: { "{{serviceName}}": "^0.0.1" },'),
  },
};
const VALUES = { serviceName: 'skillService', twinName: 'adminSkillService', sectionId: 'skillSection', pageName: 'index', functionName: 'skillGreeting', description: 'd', author: 'a', email: 'a@example.com', license: 'ISC' };

function fill(text, pluginName) {
  const values = { ...VALUES, pluginName };
  return text.replace(/\{\{(\w+)\}\}/g, (all, name) => {
    if (!(name in values)) throw new Error(`the skill uses a placeholder this test does not know: ${all}`);
    return values[name];
  });
}

/** What the skill tells the user to add by hand to a file of the CMS. */
const snippet = (anchor) => JSON5.parse(`{${fill(template(anchor, 'json5'), anchor.includes('adminConfig') ? 'adminSkill' : 'skillGlobal')}}`);

/** The lines of the log in which the CMS complains about one of these plugins. */
const complaintsOf = (run) => run.output().split('\n').filter((line) => /skill/i.test(line) && /WARN|ERROR|⚠|✗|•|IGNORATA|usesDataFolder/.test(line));

let site;
const at = (...parts) => path.join(site.dir, ...parts);

beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {}); // saveJson5 names every file it writes
  site = await createTrialSite({ usesDataFolder: true });

  const description = template('### `pluginDescription.json5` (all variants)', 'json5');
  for (const [name, files] of Object.entries(PLUGINS)) {
    for (const [file, text] of Object.entries({ 'pluginDescription.json5': description, ...files })) {
      fs.mkdirSync(path.dirname(at('plugins', name, file)), { recursive: true });
      fs.writeFileSync(at('plugins', name, file), fill(text, name));
      for (let rel = path.join('plugins', name, file); rel !== 'plugins'; rel = path.dirname(rel)) site.shipped.push(rel);
    }
  }
  fs.writeFileSync(path.join(site.base, 'shipped.json'), JSON.stringify(site.shipped));

  const { sections, menuOrder } = snippet('the user the snippet to add manually in `/core/admin/adminConfig.json5`');
  const adminFile = at('core/admin/adminConfig.json5');
  fs.copyFileSync(at('core/admin/adminConfig.default.json5'), adminFile);
  await setJson5Key(adminFile, ['sections', 'skillSection'], sections.skillSection);
  await setJson5Key(adminFile, 'menuOrder', [...loadJson5(adminFile).menuOrder, ...menuOrder]);
  const { globalFunctionsWhitelist } = snippet('the user the snippet to add manually to `globalFunctionsWhitelist`');
  await setJson5Key(at('ital8Config.json5'), ['globalFunctionsWhitelist', 'skillGreeting'], globalFunctionsWhitelist.skillGreeting);
  fs.writeFileSync(at('www/greeting.ejs'), '[<%- skillGreeting() %>]');
}, 120000);

afterEach(stopTrialSites);

afterAll(() => {
  removeTrialSite(site);
  jest.restoreAllMocks();
});

test('every plugin of the skill works, and keeps its files in /data', async () => {
  const run = await startTrialSite(site, { record: true });
  expectStarted(run);
  // First, because it explains everything else: not following the standard, not loaded, a route ignored.
  expect(complaintsOf(run)).toEqual([]);
  const client = new TrialClient(site);
  expect(await client.login()).toBe(true);

  const answers = {};
  for (const url of ['/api/skillMinimal/hello', '/api/skillData/hello', '/pluginPages/skillPages/index.ejs', '/greeting.ejs',
    '/api/adminSkill/list', '/admin/skillSection/index.ejs', '/api/adminSkillService/config']) answers[url] = (await client.get(url)).status;
  expect(answers).toEqual(Object.fromEntries(Object.keys(answers).map((url) => [url, 200])));
  expect(JSON.stringify((await client.get('/api/admin/admin/adminSections')).data)).toContain('skillSection'); // the menu

  // The twin saves through the service, which refuses what is not good.
  const save = (content, more) => client.post('/api/adminSkillService/config', { content, ...more });
  const { data: before } = await client.get('/api/adminSkillService/config');
  const first = await save('{ colour: "green" }', { knownMtime: before.mtime });
  expect(first).toMatchObject({ status: 200, data: { success: true } });
  expect(await save('{ colour: "red" }', { knownMtime: first.data.mtime })).toMatchObject({ status: 200, data: { success: true } });
  expect((await save('[1]')).status).toBe(400);
  expect((await save('{ colour: "blue" }', { knownMtime: '2000-01-01T00:00:00.000Z' })).status).toBe(409);
  expect((await client.get('/api/adminSkillService/config')).data.data).toEqual({ colour: 'red' });

  await run.stop();
  const files = Object.fromEntries(Object.keys(PLUGINS).map((name) => [name, fs.readdirSync(at('data', name)).sort()]));
  expect(files).toEqual({
    ...Object.fromEntries(Object.keys(PLUGINS).map((name) => [name, ['pluginConfig.json5']])),
    skillData: ['items.json5', 'pluginConfig.json5'],
    skillService: ['backups', 'pluginConfig.json5'],
  });
  expect(complaintsOf(run)).toEqual([]);
  expect(strangersInPlugins(site)).toEqual([]);
  expect(recordedAccesses(site).filter(({ file, foreign }) => (foreign ? foreign in PLUGINS : !OPTIONAL_CODE.test(file)))).toEqual([]);
}, 120000);

test('data survive a restart and a reset, and a broken file is not emptied', async () => {
  const items = at('data/skillData/items.json5');
  const saved = async () => {
    const run = await startTrialSite(site);
    expectStarted(run);
    const { data } = await new TrialClient(site).get('/api/skillData/hello');
    await run.stop();
    return data.saved;
  };
  fs.rmSync(at('data/skillData/pluginConfig.json5')); // what `reset` does
  const before = fs.existsSync(items) ? loadJson5(items).items.length : 0;
  expect(await saved()).toBe(true);
  expect(loadJson5(items).items).toHaveLength(before + 1);

  fs.writeFileSync(items, '{ items: [ 1, 2, ');
  expect(await saved()).toBe(false);
  expect(fs.readFileSync(items, 'utf8')).toBe('{ items: [ 1, 2, ');
}, 120000);
