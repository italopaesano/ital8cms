/**
 * The menu of the site, changed from the panel while the site runs: what is saved is what
 * visitors see, and what cannot be drawn is never saved.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { TrialClient, createTrialSite, expectStarted, removeTrialSite, startTrialSite, stopTrialSites } = require('./trialSite');

jest.setTimeout(120000);

let site;
let root;
const visitor = () => new TrialClient(site);
const FILE = 'navbar.prova.json5';
const onDisk = () => fs.readFileSync(path.join(site.dir, 'www', FILE), 'utf8');
const menu = (label) => `// il mio menu\n{ settings: { id: 'x' }, sections: { left: [ { label: '${label}', href: '/' } ] } }\n`;

beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  site = await createTrialSite({ usesDataFolder: true });
  fs.writeFileSync(path.join(site.dir, 'www/pagina.ejs'), "INIZIO <%- passData.plugin.bootstrapNavbar.render({ name: 'prova' }, passData) %> FINE");
  fs.writeFileSync(path.join(site.dir, 'www', FILE), menu('VECCHIA'));
  expectStarted(await startTrialSite(site));
  root = new TrialClient(site);
  expect(await root.login()).toBe(true);
}, 120000);
afterAll(async () => {
  await stopTrialSites();
  removeTrialSite(site);
  jest.restoreAllMocks();
});

const save = (content, file = FILE) => root.post('/api/adminBootstrapNavbar/save', { file, content });

test('what is saved is on the site at once', async () => {
  expect((await visitor().get('/pagina.ejs')).text).toContain('VECCHIA');
  expect((await save(menu('NUOVA'))).data).toEqual({ success: true });
  const { text } = await visitor().get('/pagina.ejs');
  expect(text).toContain('NUOVA');
  expect(text).not.toContain('VECCHIA');

  // Deleted, and created again.
  await root.post('/api/adminBootstrapNavbar/delete', { file: FILE });
  expect((await visitor().get('/pagina.ejs')).text).toMatch(/^INIZIO\s+FINE$/);
  expect((await root.post('/api/adminBootstrapNavbar/create', { name: 'prova', mode: 'template', templateId: 'horizontalBase' })).data).toMatchObject({ success: true });
  expect((await visitor().get('/pagina.ejs')).text).toContain('<nav');
  await save(menu('BUONA'));
});

test('what cannot be drawn is not saved, and the reason is told', async () => {
  const broken = {
    'not JSON5': '{ settings: ',
    'an empty entry': "{ settings: { id: 'x' }, sections: { left: [ null ] } }",
    'null inside a dropdown': "{ settings: { id: 'x' }, sections: { left: [ { type: 'dropdown', label: 'D', items: [ null ] } ] } }",
    'an address that runs code': "{ settings: { id: 'x' }, sections: { left: [ { label: 'A', href: 'javascript:alert(1)' } ] } }",
    'only null': 'null',
    'nothing at all': undefined,
  };
  const before = onDisk();
  for (const [name, content] of Object.entries(broken)) {
    const { status, data } = await save(content);
    expect([name, status, data.success, data.errors.length > 0]).toEqual([name, 400, false, true]);
    if (content) expect([name, (await root.post('/api/adminBootstrapNavbar/validate', { content })).data.valid]).toEqual([name, false]);
  }
  expect(onDisk()).toBe(before);
  expect((await visitor().get('/pagina.ejs')).text).toContain('BUONA');
});

test('a file broken by hand does not break the pages, and cannot be duplicated', async () => {
  for (const content of ['{ settings: ', "{ settings: { id: 'x' }, sections: { left: [ null, { label: 'RESTA', href: '/' } ] } }", 'null', '5']) {
    fs.writeFileSync(path.join(site.dir, 'www', FILE), content);
    const { status, text } = await visitor().get('/pagina.ejs');
    expect([content, status, /^INIZIO[\s\S]*FINE$/.test(text)]).toEqual([content, 200, true]);
    if (content.includes('RESTA')) expect(text).toContain('RESTA');
    expect((await root.post('/api/adminBootstrapNavbar/duplicate', { name: 'copia', sourceFile: FILE })).data).toMatchObject({ success: false });
    expect((await root.get(`/admin/navbarsManagement/edit.ejs?file=${FILE}`)).status).toBe(200);
  }
  expect(fs.existsSync(path.join(site.dir, 'www/navbar.copia.json5'))).toBe(false);
});
