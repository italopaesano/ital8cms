/**
 * Who is sent to the login because a page is reserved must land on that page afterwards;
 * who chose to log in, on the page they came from. Until v4.0.4 everybody landed on the
 * home, whatever they had asked for.
 *
 * The steps are those of a browser: ask, follow, fill in the form that comes back, follow.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const setJson5Key = require('../../core/setJson5Key');
const { LIMITED_USER, ROOT_USER, TrialClient, createTrialSite, expectStarted, removeTrialSite, startTrialSite, stopTrialSites } = require('./trialSite');

jest.setTimeout(120000);

const LOGIN = '/pluginPages/adminUsers/login.ejs';
const SHOWN = { wwwPath: { enabled: false, ext: '.ejs' }, pluginPagesPrefix: { enabled: false, ext: '.ejs' }, adminPrefix: { enabled: false, ext: '.ejs' } };

let site;
beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  site = await createTrialSite({ usesDataFolder: true });
  fs.writeFileSync(path.join(site.dir, 'www/aperta.ejs'), 'aperta');
  fs.writeFileSync(path.join(site.dir, 'www/guardia.ejs'), '<% passData.plugin.adminAccessControl.check({ requiresAuth: true }, passData) %>dentro');
}, 120000);
afterEach(stopTrialSites);
afterAll(() => {
  removeTrialSite(site);
  jest.restoreAllMocks();
});

async function serve(settings = {}) {
  for (const [key, value] of Object.entries({ globalPrefix: '', hideExtension: SHOWN, ...settings })) {
    await setJson5Key(path.join(site.dir, 'ital8Config.json5'), key, value);
  }
  expectStarted(await startTrialSite(site));
}

const unescapeHtml = (text) => text.replace(/&#39;/g, "'").replace(/&#34;|&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Opens an address and goes where it leads, up to a page. */
async function open(client, address, headers) {
  let res = await client.request('GET', address, { headers });
  for (let i = 0; res.location && i < 5; i += 1) res = await client.request('GET', res.location, { headers });
  return res;
}

const field = (page, name) => unescapeHtml(new RegExp(`name="${name}" value="([^"]*)"`).exec(page.text)[1]);

/** Fills in the form of a login page, and says where the site leads. */
async function fillIn(client, page, { username, password } = ROOT_USER) {
  const action = /<form id="loginForm" method="POST" action="([^"]+)"/.exec(page.text)[1];
  const res = await client.request('POST', action, { form: { username, password, _csrf: field(page, '_csrf'), referrerTo: field(page, 'referrerTo') } });
  expect(res.status).toBe(302);
  return res.location;
}

/** The address one lands on, by asking for `address` and then logging in. */
async function landing(address, { referer, user } = {}) {
  const client = new TrialClient(site);
  return fillIn(client, await open(client, address, referer ? { referer } : undefined), user);
}

test('who asked for a reserved page lands on it', async () => {
  await serve();
  for (const page of ['/admin/usersManagment/index.ejs', '/admin/', '/admin/usersManagment/userView.ejs?username=trialRoot&x=a%20b%26c', '/guardia.ejs?da=qui', '/pluginPages/adminUsers/userProfile.ejs']) {
    expect(await landing(page)).toBe(page);
  }
  // Also at the second attempt, and whoever sent the visitor there.
  const client = new TrialClient(site);
  const page = await open(client, '/admin/usersManagment/index.ejs', { referer: `${client.base}/aperta.ejs` });
  const again = await fillIn(client, page, { ...ROOT_USER, password: 'sbagliata' });
  expect(again).toContain('error=invalid');
  expect(await fillIn(client, await open(client, again))).toBe('/admin/usersManagment/index.ejs');
  expect((await client.get('/admin/usersManagment/index.ejs')).status).toBe(200);
});

test('who chose to log in goes back where they were', async () => {
  await serve();
  const { base } = new TrialClient(site);
  expect(await landing(LOGIN, { referer: `${base}/aperta.ejs?a=1&b=è` })).toBe('/aperta.ejs?a=1&b=%C3%A8');
  // From nowhere, from another site, or from the pages of the login itself: the home.
  for (const referer of [undefined, 'https://evil.example/aperta.ejs', `${base}//evil.example/x`, 'non un indirizzo', `${base}${LOGIN}`, `${base}${LOGIN}?error=invalid`, `${base}/pluginPages/adminUsers/logout.ejs`, `${base}/pluginPages/adminAccessControl/access-denied.ejs`]) {
    expect([referer, await landing(LOGIN, { referer })]).toEqual([referer, '/']);
  }
});

test('nobody can use the login to send people elsewhere, or to write in its page', async () => {
  await serve();
  for (const wanted of ['https://evil.example/', '//evil.example/', '/\\evil.example', '\\/evil.example', ' //evil.example', 'javascript:alert(1)']) {
    const address = `${LOGIN}?referrerTo=${encodeURIComponent(wanted)}`;
    expect([wanted, await landing(address)]).toEqual([wanted, '/']);
    // Refused twice: when the page is written, and when the form comes back, forged or not.
    const client = new TrialClient(site);
    const page = await client.get(address);
    expect([wanted, field(page, 'referrerTo')]).toEqual([wanted, '/']);
    const forged = { ...page, text: page.text.replace('name="referrerTo" value="/"', `name="referrerTo" value="${wanted}"`) };
    expect(field(forged, 'referrerTo')).toBe(wanted);
    expect([wanted, await fillIn(client, forged)]).toEqual([wanted, '/']);
  }
  expect(await landing(`${LOGIN}?referrerTo=/uno&referrerTo=/due`)).toBe('/');
  const { text } = await new TrialClient(site).get(`${LOGIN}?referrerTo=${encodeURIComponent('/"><script>alert(1)</script>')}`);
  expect(text).not.toContain('<script>alert(1)');
});

test('only a page can be asked again: not a form that was being sent, nor an endless address', async () => {
  await serve();
  const client = new TrialClient(site);
  expect((await client.get('/admin/x.ejs')).location).toBe(`${LOGIN}?referrerTo=%2Fadmin%2Fx.ejs`);
  await client.readToken(LOGIN);
  expect((await client.post('/admin/x.ejs', {})).location).toBe(LOGIN);
  expect((await client.get(`/admin/x.ejs?${'a'.repeat(5000)}`)).location).toBe(LOGIN);
});

test('who has not the role for the page they asked for is told so, after the login', async () => {
  await serve();
  const root = new TrialClient(site);
  expect(await root.login()).toBe(true);
  expect((await root.post('/api/adminUsers/usertUser', { ...LIMITED_USER, roleIds: [3], isNewUser: true })).data).toHaveProperty('success');
  const client = new TrialClient(site);
  const wanted = await fillIn(client, await open(client, '/admin/usersManagment/index.ejs'), LIMITED_USER);
  expect(wanted).toBe('/admin/usersManagment/index.ejs');
  expect((await client.get(wanted)).location).toBe('/pluginPages/adminAccessControl/access-denied.ejs');
});

test('under a globalPrefix, and with the extension hidden', async () => {
  const hidden = Object.fromEntries(Object.keys(SHOWN).map((key) => [key, { enabled: true, ext: '.ejs' }]));
  await serve({ globalPrefix: '/cms', hideExtension: hidden });
  const { base } = new TrialClient(site);
  expect(await landing('/cms/admin/usersManagment/index?x=1')).toBe('/cms/admin/usersManagment/index?x=1');
  expect(await landing('/cms/guardia')).toBe('/cms/guardia');
  expect(await landing('/cms/pluginPages/adminUsers/login', { referer: `${base}/cms/aperta` })).toBe('/cms/aperta');
  for (const page of ['adminUsers/logout', 'adminUsers/login', 'adminAccessControl/access-denied']) {
    expect(await landing('/cms/pluginPages/adminUsers/login', { referer: `${base}/cms/pluginPages/${page}` })).toBe('/cms/');
  }
});
