/**
 * A page has many addresses: any letter of it can be written in its encoded form (%61 is
 * « a »), and a folder stands for its index file. The file server accepts them all. So
 * whoever decides WHO may read a page must recognise them all too, or a rule protects one
 * way of writing the address and not the page.
 *
 * It really happened: until v4.0.4 `/riservat%61/x.ejs` was served to anyone, with a rule
 * on `/riservata/**`; and a rule on `/perché/**` protected nothing, because browsers always
 * encode « é ».
 *
 * The addresses are generated, not listed: a real site, the pages its rules protect, and
 * every spelling of each. None may bring its content to somebody without the role.
 */

'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const setJson5Key = require('../../core/setJson5Key');
const { LIMITED_USER, TrialClient, createTrialSite, expectStarted, removeTrialSite, reserveFolders, startTrialSite, stopTrialSites } = require('./trialSite');

jest.setTimeout(180000);

const SECRET = 'NOT FOR EVERYONE';
const ROOT_ONLY = { requiresAuth: true, allowedRoles: [0] };

// What the owner of a site writes, and the page each rule is written for.
const RULES = {
  '/riservata/**': ['/riservata/segreto.ejs', '/riservata/doc.txt', '/riservata/sotto/altro.ejs'],
  '/perché/**': ['/perché/doc.txt'],
  '/perché%20no/**': ['/perché no/doc.txt'], // a pattern cannot have spaces: half encoded, half not
  '/citt%C3%A0/**': ['/città/doc.txt'], // the only form that worked before: it must keep working
  'regex:/caff%C3%A8/.*': ['/caffè/doc.txt'], // and so must this one
  '/società/**': ['/società/doc.txt'.normalize('NFD')], // a folder copied from a Mac: « a » and its accent apart
  '/area/index.ejs': ['/area/index.ejs', '/area/'],
  '/altra/*.ejs': ['/altra/pagina.ejs', '/altra/'],
  '/cartella/': ['/cartella/', '/cartella/index.ejs'],
  '/clienti': ['/clienti/', '/clienti/index.ejs'],
  'regex:/numeri/[0-9]+\\.txt': ['/numeri/42.txt'],
  '/con%20(parentesi)/**': ['/con (parentesi)/100%.txt'],
};
const HIDE_NOTHING = { wwwPath: { enabled: false, ext: '.ejs' }, pluginPagesPrefix: { enabled: false, ext: '.ejs' }, adminPrefix: { enabled: false, ext: '.ejs' } };
const PUBLIC = ['/aperta/è pubblica.txt', '/aperta/', '/aperta/index.ejs'];

/** Every way of asking for `url` that the file server resolves to the same file. */
function spellings(url) {
  const encoded = (char) => (char === '/' ? '/' : encodeURIComponent(char));
  const hex = (char) => [...Buffer.from(char)].map((byte) => `%${byte.toString(16).padStart(2, '0')}`).join('');
  const chars = [...url];
  const plain = chars.map(encoded).join('');
  const oneByOne = chars.flatMap((char, at) => (char === '/' ? [] : [hex(char), hex(char).toUpperCase()]
    .map((written) => [...chars.slice(0, at).map(encoded), written, ...chars.slice(at + 1).map(encoded)].join(''))));
  return [...new Set([
    plain,
    ...oneByOne,
    chars.map((char) => (char === '/' ? '/' : hex(char))).join(''),
    `/${plain}`,
    `/.${plain}`,
    `/x/..${plain}`,
    `/x/%2e%2e${plain}`,
    plain.replace(/\//g, '//'),
    plain.replace(/(.)\//g, '$1/./'),
    plain.replace(/(.)\//g, '$1%2f'),
    plain.replace(/(.)\//g, '$1\\'),
    `${plain}?a=1`,
    plain.replace(/(.)\/$/, '$1'),
  ])];
}

describe('no way of writing an address goes round the rules', () => {
  let site;
  let agent;
  const inSite = (...parts) => path.join(site.dir, ...parts);

  /** Starts the site with the shipped settings plus the given ones: no test leaves its own to the next. */
  async function serve(settings = {}) {
    const file = inSite('ital8Config.json5');
    for (const [key, value] of Object.entries({ rejectNonCanonicalPaths: true, globalPrefix: '', hideExtension: HIDE_NOTHING, ...settings })) {
      await setJson5Key(file, key, value);
    }
    expectStarted(await startTrialSite(site));
  }

  /** The address exactly as given: `fetch` would tidy it up before sending it. */
  const ask = (address, cookies) => new Promise((resolve, reject) => {
    const headers = cookies ? { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') } : {};
    http.get({ host: '127.0.0.1', port: site.port, path: address, agent, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString(), location: res.headers.location }));
    }).on('error', reject);
  });

  /** Asks for every spelling of every page, and names the ones that let it out. */
  async function expectClosed(pages, { prefix = '', cookies } = {}) {
    const leaks = [];
    let asked = 0;
    for (const page of pages) {
      for (const address of spellings(prefix + page)) {
        const { status, text } = await ask(address, cookies);
        asked += 1;
        if (text.includes(SECRET)) leaks.push(`${status} ${address}   (${page})`);
      }
    }
    if (leaks.length > 0) throw new Error(`${leaks.length} addresses out of ${asked} give away a protected page:\n  ${leaks.slice(0, 25).join('\n  ')}`);
    expect(asked).toBeGreaterThan(pages.length * 20); // or the spellings were not generated
  }

  beforeAll(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    site = await createTrialSite({ usesDataFolder: true });
    agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    for (const page of [...Object.values(RULES).flat(), '/riservata/index.ejs']) {
      if (page.endsWith('/')) continue; // its index file is, or will be, in the list
      fs.mkdirSync(path.dirname(inSite('www', page)), { recursive: true });
      fs.writeFileSync(inSite('www', page), SECRET);
    }
    fs.writeFileSync(inSite('www/altra/index.ejs'), SECRET);
    fs.mkdirSync(inSite('www/aperta'), { recursive: true });
    for (const page of PUBLIC.filter((p) => !p.endsWith('/'))) fs.writeFileSync(inSite('www', page), 'for everyone');

    const rules = inSite('plugins/adminAccessControl/accessControl.default.json5');
    for (const pattern of Object.keys(RULES)) await setJson5Key(rules, ['customRules', pattern], ROOT_ONLY);
    await setJson5Key(inSite('plugins/urlRedirect/redirectMap.default.json5'), 'redirects', [
      { from: '/città vecchia', to: '/nuova', type: 301 },
      { from: '/t%C3%A8/*', to: '/bar/*', type: 302 },
    ]);
  }, 120000);

  afterEach(stopTrialSites);
  afterAll(() => {
    agent.destroy();
    removeTrialSite(site);
    jest.restoreAllMocks();
  });

  const protectedPages = Object.values(RULES).flat();

  test('with the settings as shipped', async () => {
    await serve();
    await expectClosed(protectedPages);

    // The pages are there, and who has the role reads them: otherwise all this proves nothing.
    const root = new TrialClient(site);
    expect(await root.login()).toBe(true);
    for (const page of protectedPages) {
      expect([page, (await ask(encodeURI(page), root.cookies)).text]).toEqual([page, SECRET]);
      expect([page, (await ask(encodeURI(page))).status]).toEqual([page, 302]);
    }
    for (const page of PUBLIC) expect([page, (await ask(encodeURI(page))).text]).toEqual([page, 'for everyone']);
  });

  // The gate that refuses the untidy forms is optional: the rules must hold without it.
  test('without the gate on non canonical addresses', async () => {
    await serve({ rejectNonCanonicalPaths: false });
    await expectClosed(protectedPages);
  });

  test('under a globalPrefix', async () => {
    await serve({ globalPrefix: '/cms', rejectNonCanonicalPaths: false });
    await expectClosed(protectedPages, { prefix: '/cms' });
    expect((await ask('/cms/aperta/')).text).toBe('for everyone');
  });

  // With hideExtension a page answers to its address without the extension.
  test('with the extension hidden', async () => {
    await serve({ hideExtension: { ...HIDE_NOTHING, wwwPath: { enabled: true, ext: '.ejs' } }, rejectNonCanonicalPaths: false });
    const clean = protectedPages.filter((page) => page.endsWith('.ejs')).map((page) => page.slice(0, -'.ejs'.length));
    expect(clean.length).toBeGreaterThan(3);
    await expectClosed([...protectedPages, ...clean]);
    expect((await ask('/aperta/index')).text).toBe('for everyone');
  });

  // urlRedirect compares addresses too: until v4.0.4 a rule from "/città" never matched.
  test('the old addresses of a site are recognised in every spelling', async () => {
    await serve({ globalPrefix: '/cms', rejectNonCanonicalPaths: false });
    const lost = [];
    for (const address of spellings('/cms/città vecchia')) {
      const { status, location } = await ask(address);
      if (status !== 301 || !location.startsWith('/cms/nuova')) lost.push(`${status} ${address} → ${location}`);
    }
    expect(lost).toEqual([]);
    expect(await ask('/cms/t%C3%A8/alla%20menta%3F?a=1')).toMatchObject({ status: 302, location: '/cms/bar/alla%20menta%3F?a=1' });
  });

  test('an address that cannot be decoded is refused, not guessed', async () => {
    await serve({ rejectNonCanonicalPaths: false });
    for (const address of ['/%', '/%zz', '/riservata/%E0%A4%A', '/api/adminUsers/%', '/pluginPages/%ff']) {
      expect([address, (await ask(address)).status]).toEqual([address, 400]);
    }
  });

  test('the pages of the panel reserved to root stay closed to role 1', async () => {
    await serve({ rejectNonCanonicalPaths: false });
    const root = new TrialClient(site);
    expect(await root.login()).toBe(true);
    const role1 = { ...LIMITED_USER, username: 'role1' };
    expect((await root.post('/api/adminUsers/usertUser', { ...role1, roleIds: [1], isNewUser: true })).data).toHaveProperty('success');
    const admin = new TrialClient(site);
    expect(await admin.login(role1)).toBe(true);

    const open = [];
    for (const page of ['/admin/pluginsManagment/index.ejs', '/admin/pluginsManagment/', '/admin/systemSettings/index.ejs', '/admin/themesManagment/install.ejs']) {
      for (const address of spellings(page)) if ((await ask(address, admin.cookies)).status === 200) open.push(address);
    }
    expect(open).toEqual([]);
    expect((await ask('/admin/usersManagment/index.ejs', admin.cookies)).status).toBe(200);
  });

  test('« reserved stop » and the folders of loggedReservedPrefix close every spelling too', async () => {
    fs.mkdirSync(inSite('www/private'), { recursive: true });
    fs.writeFileSync(inSite('www/private/doc.txt'), SECRET);
    await reserveFolders(site, ['/private']);
    const state = inSite('core/cliBridge/state.json5');
    fs.writeFileSync(state, '{ "public": "running", "reserved": "stopped" }');
    await serve({ rejectNonCanonicalPaths: false });
    await expectClosed(['/private/doc.txt']);
    // Every spelling of a reserved page gets the same answer as a page that never existed:
    // a different one would tell that there is something to look for.
    const nothing = { status: 404, text: (await ask('/nulla.ejs')).text };
    const others = [];
    for (const page of ['/pluginPages/adminUsers/login.ejs', '/pluginPages/adminUsers/logout.ejs', '/admin/', '/admin/usersManagment/index.ejs']) {
      for (const address of spellings(page)) {
        const { status, text } = await ask(address);
        if (status !== nothing.status || text !== nothing.text) others.push(`${status} ${address} (${text.length} bytes)`);
      }
    }
    expect(others).toEqual([]);
    fs.rmSync(state);
  });
});
