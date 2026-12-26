/**
 * Who may see a page of the site is decided by whoever makes the site: as shipped, nothing
 * under /www asks for a login. Until v4.0.4 three addresses meant as a trial did, and one of
 * them, `/lib`, took away `/libri/` too, with an answer that did not say why.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { TrialClient, createTrialSite, expectStarted, removeTrialSite, reserveFolders, startTrialSite, stopTrialSites } = require('./trialSite');

jest.setTimeout(120000);

const PAGES = ['/lib/', '/libri/', '/libreria.ejs', '/private/', '/reserved/', '/admins/', '/login.ejs', '/soci/', '/soci/foto.jpg', '/societa/'];
let site;

beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  site = await createTrialSite({ usesDataFolder: true });
  for (const page of PAGES) {
    const file = path.join(site.dir, 'www', page.endsWith('/') ? `${page}index.ejs` : page);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'content');
  }
}, 120000);
afterEach(stopTrialSites);
afterAll(() => {
  removeTrialSite(site);
  jest.restoreAllMocks();
});

const closedTo = async (client) => {
  const closed = [];
  for (const page of PAGES) if ((await client.get(page)).status !== 200) closed.push(page);
  return closed;
};

test('as shipped every page of the site is open, whatever its name', async () => {
  expectStarted(await startTrialSite(site));
  expect(await closedTo(new TrialClient(site))).toEqual([]);
});

test('the folders one chooses ask for a login, files included, and no others', async () => {
  await reserveFolders(site, ['/soci/']);
  expectStarted(await startTrialSite(site));
  expect(await closedTo(new TrialClient(site))).toEqual(['/soci/', '/soci/foto.jpg']);
  const user = new TrialClient(site);
  expect(await user.login()).toBe(true);
  expect(await closedTo(user)).toEqual([]);
});
