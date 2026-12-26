/**
 * The configuration editors of the panels, on a real site, when something is wrong: a file
 * that is broken or missing, a value that is no configuration, a setting that cannot be
 * applied, two pages open at once. In each of these a panel used to say something that was
 * not true.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const JSON5 = require('json5');
const loadJson5 = require('../../core/loadJson5');
const { TrialClient, createTrialSite, expectStarted, removeTrialSite, startTrialSite } = require('./trialSite');

// `text`: the editor shows the whole file, so it can open a broken one. The others show one
// key, and of a broken file there is nothing to show.
const EDITORS = {
  '/api/adminRateLimiter/rules': { file: 'rateLimiter/protectedRoutes.json5', text: true },
  '/api/adminRateLimiter/config': { file: 'rateLimiter/pluginConfig.json5' },
  '/api/adminCsrfProtection/config': { file: 'csrfProtection/pluginConfig.json5' },
  '/api/adminUrlRedirect/rules': { file: 'urlRedirect/redirectMap.json5', text: true },
  '/api/adminUrlRedirect/config': { file: 'urlRedirect/pluginConfig.json5' },
  '/api/adminSentinel/rules/raw': { file: 'sentinel/sentinelRules.json5', text: true, save: '/api/adminSentinel/rules/save' },
  '/api/adminSeo/load-page-rules': { file: 'seo/seoPages.json5', text: true, save: '/api/adminSeo/save-page-rules' },
  '/api/adminAnalytics/load-settings': { file: 'analytics/pluginConfig.json5', text: true, save: '/api/adminAnalytics/save-raw-settings' },
};

let site;
let run;
let client;
const live = (rel) => path.join(site.dir, 'data', rel);
const read = (rel) => fs.readFileSync(live(rel), 'utf8');
const shownBy = ({ data }) => ({ text: data.content ?? data.raw ?? '', error: data.error ?? '' });

/** Runs `fn` with the file changed, and puts it back. */
async function having(rel, change, fn) {
  const before = read(rel);
  try {
    change(live(rel), before);
    return await fn(before);
  } finally {
    fs.writeFileSync(live(rel), before);
  }
}

beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {}); // saveJson5 names every file it writes
  site = await createTrialSite({ usesDataFolder: true });
  run = await startTrialSite(site);
  expectStarted(run);
  client = new TrialClient(site);
  expect(await client.login()).toBe(true);
}, 120000);

afterAll(async () => {
  await run.stop();
  removeTrialSite(site);
  jest.restoreAllMocks();
});

test.each(Object.entries(EDITORS))('%s: healthy, broken, missing', async (url, { file, text }) => {
  const healthy = shownBy(await client.get(url));
  expect(healthy).toEqual({ text: expect.stringContaining('{'), error: '' });

  const broken = await having(file, (p, before) => fs.writeFileSync(p, `${before}\n}`), async () => shownBy(await client.get(url)));
  expect(broken).toEqual({ text: text ? `${read(file)}\n}` : '', error: expect.stringContaining(path.basename(file)) });

  const missing = await having(file, (p) => fs.rmSync(p), async () => shownBy(await client.get(url)));
  expect(missing).toEqual({ text: '', error: expect.stringContaining(path.basename(file)) });
});

test.each(Object.entries(EDITORS))('%s: what is not a configuration is refused, and the file stays', async (url, { file, save = url }) => {
  const before = read(file);
  for (const content of ['null', '5', '"x"', '[]', '', '{ rotto', null, [], 7]) {
    const { status } = await client.post(save, { content });
    expect({ content, status, file: read(file) }).toEqual({ content, status: 400, file: before });
  }
});

test('seo: the settings form refuses a list too', async () => {
  const before = read('seo/pluginConfig.json5');
  expect((await client.post('/api/adminSeo/save-settings', { data: [] })).status).toBe(400);
  expect(read('seo/pluginConfig.json5')).toBe(before);
});

// « strictValidation » with a rule that is not valid: urlRedirect refuses to work with it. The
// panel answered « write failed », the file had changed, and at the next start every redirect was gone.
test('a setting that cannot be applied is not saved, and the redirects go on', async () => {
  const rules = '{ schemaVersion: 1, redirects: [ { from: "/vecchia", to: "/nuova", type: 301 }, { from: "/fuori", to: "https://example.com/", type: 301 } ] }';
  const before = read('urlRedirect/pluginConfig.json5');
  await having('urlRedirect/redirectMap.json5', () => {}, async () => {
    expect((await client.post('/api/adminUrlRedirect/rules', { content: rules })).status).toBe(200);
    const strict = { ...loadJson5(live('urlRedirect/pluginConfig.json5')).custom, strictValidation: true };
    const { status, data } = await client.post('/api/adminUrlRedirect/config', { content: JSON.stringify(strict) });
    expect({ status, data }).toEqual({ status: 500, data: { success: false, error: expect.stringContaining('Non salvato') } });
    expect(read('urlRedirect/pluginConfig.json5')).toBe(before);
    expect((await client.get('/vecchia')).location).toBe('/nuova');
  });
});

test('analytics: two tabs saved together are both saved', async () => {
  const answers = await Promise.all([{ retentionDays: 77 }, { flushIntervalSeconds: 33 }, { rotationMode: 'daily' }]
    .map((data) => client.post('/api/adminAnalytics/save-settings', { data })));
  expect(answers.map(({ status }) => status)).toEqual([200, 200, 200]);
  expect(loadJson5(live('analytics/pluginConfig.json5')).custom).toMatchObject({ retentionDays: 77, flushIntervalSeconds: 33, rotationMode: 'daily' });
});

test('turning a plugin off, or changing its configuration, keeps the comments of the file', async () => {
  const comments = () => read('mailer/pluginConfig.json5').match(/^\s*\/\/.*$/gm);
  const before = comments();
  expect(before.length).toBeGreaterThan(10);

  expect((await client.post('/api/admin/plugins/mailer/toggle', { active: 0 })).status).toBe(200);
  expect([loadJson5(live('mailer/pluginConfig.json5')).active, comments()]).toEqual([0, before]);

  // What is not sent stays as it is: `weight` used to become 0, and `active` too.
  const { weight, nodeModuleDependency, ...config } = JSON5.parse(read('mailer/pluginConfig.json5'));
  expect([weight, Object.keys(nodeModuleDependency)]).toEqual([expect.any(Number), expect.arrayContaining(['nodemailer'])]);
  config.active = 1;
  config.custom.log.maxEntries = 12;
  config.aggiunta = { nuova: true };
  expect((await client.post('/api/admin/plugins/mailer/config', { config })).status).toBe(200);
  expect(loadJson5(live('mailer/pluginConfig.json5'))).toEqual({ ...config, weight, nodeModuleDependency });
  expect(comments()).toEqual(before);
  expect(fs.readdirSync(live('mailer')).filter((f) => f.endsWith('.edit'))).toEqual([]);
});
