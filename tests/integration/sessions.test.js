/**
 * A session is a cookie, and a cookie can be copied: stolen, left in a backup of the
 * browser, or in the log of a proxy. So whoever logs out must know that it is over for the
 * copies too, on a real site and with the real cookie.
 */

'use strict';

const { LIMITED_USER, TrialClient, createTrialSite, expectStarted, removeTrialSite, startTrialSite, stopTrialSites } = require('./trialSite');

jest.setTimeout(120000);

let site;
beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  site = await createTrialSite({ usesDataFolder: true });
}, 120000);
afterAll(async () => {
  await stopTrialSites();
  removeTrialSite(site);
  jest.restoreAllMocks();
});

const start = async () => expectStarted(await startTrialSite(site));

/** Somebody else, with the cookies this client has now. */
function copyOf(client) {
  const copy = new TrialClient(site);
  copy.cookies = new Map(client.cookies);
  copy.csrf = client.csrf;
  return copy;
}

async function loggedIn(user) {
  const client = new TrialClient(site);
  expect(await client.login(user)).toBe(true);
  return client;
}

const isLogged = async (client) => (await client.get('/api/adminUsers/logged')).data.authenticated;
const opensThePanel = async (client) => (await client.get('/admin/usersManagment/index.ejs')).status === 200;

test('after a logout nobody gets in with a copy of the cookie, not even after a restart', async () => {
  await start();
  const [browser, phone] = [await loggedIn(), await loggedIn()];
  const [thief, laterThief] = [copyOf(browser), copyOf(browser)];
  expect([await opensThePanel(copyOf(browser)), await opensThePanel(phone)]).toEqual([true, true]);

  expect((await browser.post('/api/adminUsers/logout', { referrerTo: '/' })).status).toBe(302);
  expect([await isLogged(browser), await isLogged(thief), await opensThePanel(thief)]).toEqual([false, false, false]);
  // ...nor by writing: the thief also had the token.
  expect((await copyOf(laterThief).post('/api/adminUsers/createCustomRole', { name: 'intruso', description: 'x' })).status).toBe(401);
  expect([await isLogged(phone), await opensThePanel(phone)]).toEqual([true, true]);

  await stopTrialSites();
  await start();
  expect([await isLogged(laterThief), await opensThePanel(laterThief)]).toEqual([false, false]);
  expect(await isLogged(phone)).toBe(true);

  // Whoever logged out logs in again as always.
  expect(await browser.login()).toBe(true);
  expect(await opensThePanel(browser)).toBe(true);
});

test('whoever changes their own username is out everywhere, and in again with the new one', async () => {
  const root = await loggedIn();
  expect((await root.post('/api/adminUsers/usertUser', { ...LIMITED_USER, roleIds: [2], isNewUser: true })).data).toHaveProperty('success');
  const user = await loggedIn(LIMITED_USER);
  const copy = copyOf(user);
  const { data } = await user.post('/api/adminUsers/updateUserProfile', { newUsername: 'rinominato', currentPassword: LIMITED_USER.password });
  expect(data).toMatchObject({ requireRelogin: true });
  expect([await isLogged(user), await isLogged(copy)]).toEqual([false, false]);
  await loggedIn({ ...LIMITED_USER, username: 'rinominato' });
});

test('a deleted account is out at once, and only an administrator deletes', async () => {
  const root = await loggedIn();
  const create = async (user, ...roleIds) => expect((await root.post('/api/adminUsers/usertUser', { ...user, roleIds, isNewUser: true })).data).toHaveProperty('success');
  const [editor, admin] = [{ ...LIMITED_USER, username: 'editore', email: 'e@example.com' }, { ...LIMITED_USER, username: 'amministra', email: 'a@example.com' }];
  await create(editor, 2);
  await create(admin, 1);
  const [asEditor, asAdmin] = [await loggedIn(editor), await loggedIn(admin)];
  const remove = (client, username) => client.post('/api/adminUsers/deleteUser', { username });

  const anybody = new TrialClient(site);
  await anybody.readToken('/pluginPages/adminUsers/login.ejs');
  expect([(await remove(anybody, 'amministra')).status, (await remove(asEditor, 'amministra')).status]).toEqual([401, 403]);
  expect((await remove(asAdmin, 'trialRoot')).data).toEqual({ error: expect.stringContaining('root'), errorType: 'username' });

  expect((await remove(asAdmin, 'editore')).data).toEqual({ success: expect.stringContaining('editore') });
  expect(await isLogged(asEditor)).toBe(false);
  expect(await new TrialClient(site).login(editor)).toBe(false);

  // Whoever gets the same username later is another person: the old cookies are not theirs.
  await create(editor, 2);
  expect(await isLogged(asEditor)).toBe(false);
  await loggedIn(editor);
});
