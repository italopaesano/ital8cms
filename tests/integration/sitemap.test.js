/**
 * The sitemap is an invitation: search engines open every address in it. So each one must
 * open, at that exact address and to anybody; and no page that needs a login may be there,
 * because its very name is what the owner did not want to publish.
 *
 * It really happened: until v4.0.4 it listed the pages reserved by the access rules, and
 * with the settings as shipped it listed `/about` for a page that only answers to
 * `/about.ejs` — like the canonical address and the one shared on social networks.
 *
 * Nothing is compared with an expected list: every address is opened, on a real site.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const setJson5Key = require('../../core/setJson5Key');
const { TrialClient, createTrialSite, expectStarted, removeTrialSite, reserveFolders, startTrialSite, stopTrialSites } = require('./trialSite');

jest.setTimeout(180000);

const HOST = 'https://www.example.com';
const HIDDEN = { wwwPath: { enabled: true, ext: '.ejs' }, pluginPagesPrefix: { enabled: false, ext: '.ejs' }, adminPrefix: { enabled: false, ext: '.ejs' } };
const SHOWN = { ...HIDDEN, wwwPath: { enabled: false, ext: '.ejs' } };

const PUBLIC = [
  'index.ejs', 'about.ejs', 'blog/index.ejs', 'blog/primo articolo.ejs', 'perché/così è.ejs', "l'arte & la 50%25.ejs", 'a?b#c.ejs',
  'senza-regole/sotto/pagina.ejs',
  'cms/pagina.ejs', // a folder with the name of the globalPrefix
  'menù.ejs'.normalize('NFD'), // copied from a Mac: « u » and its accent apart
];
const RESERVED = {
  'riservata/segreto.ejs': '/riservata/**',
  'riservata/index.ejs': '/riservata/**',
  'area/index.ejs': '/area/',
  'clienti/index.ejs': '/clienti',
  'città/interna.ejs': '/citt%C3%A0/*',
  [`${'società'.normalize('NFD')}/bilancio.ejs`]: '/società/**',
  'private/bozza.ejs': null, // loggedReservedPrefix of adminUsers
};

describe('the sitemap lists the pages anybody can read, and only those', () => {
  let site;
  const inSite = (...parts) => path.join(site.dir, ...parts);
  const page = (name) => `<head><%- passData.pluginSys.hookPage('head', passData) %></head>PAGE:${name.replace(/%/g, '&#37;')}:`;
  const nameIn = (text) => (/PAGE:(.*?):/.exec(text)?.[1] || '').replace(/&#37;/g, '%');
  const unescapeXml = (text) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

  const listed = () => [...fs.readFileSync(inSite('www/sitemap.xml'), 'utf8').matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => unescapeXml(m[1]));

  /** Opens every address of the sitemap, as a search engine would: the names of the pages it finds. */
  async function visit() {
    const anybody = new TrialClient(site);
    const found = [];
    const problems = [];
    for (const address of listed()) {
      if (!address.startsWith(`${HOST}/`) || !/^[\x21-\x7E]+$/.test(address)) { problems.push(`not a valid address: ${address}`); continue; }
      const { status, text, location } = await anybody.get(address.slice(HOST.length));
      const name = nameIn(text);
      if (status !== 200 || !name) { problems.push(`${status} ${address} → ${location || text.slice(0, 60)}`); continue; }
      found.push(name);
      // The address the page declares as its own is a page too, and the same one.
      const canonical = unescapeXml(/<link rel="canonical" href="(.*?)"/.exec(text)?.[1] || '');
      const back = await anybody.get(canonical.slice(HOST.length) || '/none');
      if (back.status !== 200 || nameIn(back.text) !== name) problems.push(`canonical of ${name}: ${back.status} ${canonical}`);
    }
    if (problems.length > 0) throw new Error(`addresses published to the search engines that do not work:\n  ${problems.join('\n  ')}`);
    return found.sort();
  }

  async function serve(settings) {
    for (const [key, value] of Object.entries({ hideExtension: SHOWN, globalPrefix: '', ...settings })) await setJson5Key(inSite('ital8Config.json5'), key, value);
    expectStarted(await startTrialSite(site));
  }

  beforeAll(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    site = await createTrialSite({ usesDataFolder: true });
    for (const name of [...PUBLIC, ...Object.keys(RESERVED)]) {
      fs.mkdirSync(path.dirname(inSite('www', name)), { recursive: true });
      fs.writeFileSync(inSite('www', name), page(name));
    }
    await reserveFolders(site, ['/private/']);
    await setJson5Key(inSite('plugins/seo/pluginConfig.default.json5'), ['custom', 'siteUrl'], HOST);
    const rules = inSite('plugins/adminAccessControl/accessControl.default.json5');
    for (const pattern of new Set(Object.values(RESERVED).filter(Boolean))) await setJson5Key(rules, ['customRules', pattern], { requiresAuth: true, allowedRoles: [] });
  }, 120000);

  afterEach(stopTrialSites);
  afterAll(() => {
    removeTrialSite(site);
    jest.restoreAllMocks();
  });

  test.each([
    ['as shipped', {}],
    ['with the extension hidden', { hideExtension: HIDDEN }],
    ['under a globalPrefix', { globalPrefix: '/cms' }],
    ['under a globalPrefix, with the extension hidden', { globalPrefix: '/cms', hideExtension: HIDDEN }],
  ])('%s', async (_name, settings) => {
    await serve(settings);
    expect(await visit()).toEqual([...PUBLIC].sort());
  });

  test('new rules saved from the panel change it at once', async () => {
    await serve();
    const root = new TrialClient(site);
    expect(await root.login()).toBe(true);
    const { data: { data: before } } = await root.get('/api/adminAccessControl/rules-json');
    const save = async (jsonContent) => expect((await root.post('/api/adminAccessControl/rules', { jsonContent })).data).toMatchObject({ success: true });

    await save(before.replace(/"customRules":\s*\{/, '$&\n "/blog/**": { "requiresAuth": true, "allowedRoles": [] },'));
    expect(await visit()).toEqual(PUBLIC.filter((name) => !name.startsWith('blog/')).sort());
    await save(before);
    expect(await visit()).toEqual([...PUBLIC].sort());
  });

  // The order of the plugins is a setting: seo may be loaded before the rules are known.
  test('whichever plugin is loaded first', async () => {
    const live = inSite('data/seo/pluginConfig.json5');
    await setJson5Key(live, 'weight', -1000);
    await serve();
    expect(await visit()).toEqual([...PUBLIC].sort());
    await setJson5Key(live, 'weight', 5);
  });

  // The home page is `/` for who visits it and `index.ejs` for who looks at the files: the
  // rule written as the examples say was never applied in the sitemap.
  test.each([['shown', SHOWN], ['hidden', HIDDEN]])('the SEO rules of a page hold whatever its name (extension %s)', async (_name, hideExtension) => {
    const live = inSite('data/seo/seoPages.json5');
    const before = fs.readFileSync(live, 'utf8');
    fs.writeFileSync(live, JSON.stringify({
      schemaVersion: 1,
      '/': { title: 'Casa', sitemap: { priority: 1, changefreq: 'daily' } },
      '/about.ejs': { title: 'Chi siamo', robots: 'noindex' },
      '/perch%C3%A9/*': { sitemap: false },
      '/blog/': { sitemap: false },
    }));
    await serve({ hideExtension });

    expect(await visit()).toEqual(PUBLIC.filter((name) => name !== 'perché/così è.ejs' && name !== 'blog/index.ejs').sort());
    expect(fs.readFileSync(inSite('www/sitemap.xml'), 'utf8')).toMatch(/com\/<\/loc>\s*<changefreq>daily<\/changefreq>\s*<priority>1<\/priority>/);
    const about = (await new TrialClient(site).get(hideExtension === HIDDEN ? '/about' : '/about.ejs')).text;
    expect(about).toContain('<meta name="robots" content="noindex">');
    expect(about).toContain('<meta property="og:title" content="Chi siamo">');
    fs.writeFileSync(live, before);
  });
});
