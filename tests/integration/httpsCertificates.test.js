/**
 * The certificate of a site changes while the site runs, every two months; and sometimes it
 * is not there. In the first case visitors must get the new one without a restart, in the
 * second the administrator must be able to log in and see what is wrong.
 */

'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const https = require('https');
const path = require('path');
const tls = require('tls');
const setJson5Key = require('../../core/setJson5Key');
const { reservePort } = require('./reservePort');
const { ROOT_USER, TrialClient, createTrialSite, expectStarted, removeTrialSite, startTrialSite, stopTrialSites } = require('./trialSite');

jest.setTimeout(120000);

const LOGIN = '/pluginPages/adminUsers/login.ejs';
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

let site;
let httpsPort;
const inCerts = (...parts) => path.join(site.dir, 'certs', ...parts);

beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  site = await createTrialSite({ usesDataFolder: true });
  httpsPort = await reservePort();
}, 120000);
afterEach(async () => {
  await stopTrialSites();
  fs.rmSync(inCerts(), { recursive: true, force: true });
});
afterAll(() => {
  removeTrialSite(site);
  jest.restoreAllMocks();
});

/** What certbot makes: archive/ with numbered files, live/ with links to the last ones. */
function issue(number) {
  fs.mkdirSync(inCerts('archive'), { recursive: true });
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2',
    '-subj', `/CN=numero-${number}`, '-keyout', inCerts(`archive/privkey${number}.pem`), '-out', inCerts(`archive/fullchain${number}.pem`)], { stdio: 'ignore' });
}
function link(file, number) {
  fs.mkdirSync(inCerts('live'), { recursive: true });
  fs.symlinkSync(`../archive/${file}${number}.pem`, inCerts(`live/${file}.new`));
  fs.renameSync(inCerts(`live/${file}.new`), inCerts(`live/${file}.pem`));
}

async function serve(settings = {}) {
  await setJson5Key(path.join(site.dir, 'ital8Config.json5'), 'https', {
    enabled: true, port: httpsPort, AutoRedirectHttpPortToHttpsPort: true, publicHost: 'localhost',
    certFile: './certs/live/fullchain.pem', keyFile: './certs/live/privkey.pem', caFile: '',
    tlsOptions: { minVersion: 'TLSv1.3' }, hotReload: { enabled: true, debounceMs: 500 }, acmeChallenge: { enabled: false, webroot: '' }, ...settings,
  });
  const run = await startTrialSite(site);
  expectStarted(run);
  return run;
}

/** The certificate a visitor gets, now, on a new connection. */
const certificateNow = (options = {}) => new Promise((resolve, reject) => {
  const socket = tls.connect({ port: httpsPort, host: '127.0.0.1', rejectUnauthorized: false, ...options }, () => {
    resolve(socket.getPeerCertificate().subject.CN);
    socket.destroy();
  });
  socket.on('error', reject);
});
async function certificateWithin(ms, wanted) {
  const deadline = Date.now() + ms;
  let now;
  do { now = await certificateNow(); if (now === wanted) break; await pause(200); } while (Date.now() < deadline);
  return now;
}

describe('the certificate is renewed', () => {
  beforeEach(async () => {
    issue(1);
    link('fullchain', 1);
    link('privkey', 1);
  });

  // The file the links pointed to never changes: whoever watched THAT one waited forever.
  test('as certbot does, new files and links moved: visitors get the new one', async () => {
    const run = await serve();
    expect(await certificateNow()).toBe('numero-1');
    issue(2);
    link('fullchain', 2);
    await pause(1500); // the pair is not complete: the old one must keep working
    expect(await certificateNow()).toBe('numero-1');
    link('privkey', 2);
    expect(await certificateWithin(8000, 'numero-2')).toBe('numero-2');
    expect(run.output()).toContain('Certificato ricaricato');

    // Two months later, again: the watch is not used up.
    issue(3);
    link('fullchain', 3);
    link('privkey', 3);
    expect(await certificateWithin(8000, 'numero-3')).toBe('numero-3');
    // The settings of the connection are those of before.
    await expect(certificateNow({ maxVersion: 'TLSv1.2' })).rejects.toThrow();
  });

  test('written over the old files, or put in their place', async () => {
    fs.rmSync(inCerts('live'), { recursive: true });
    fs.mkdirSync(inCerts('live'));
    for (const file of ['fullchain', 'privkey']) fs.copyFileSync(inCerts(`archive/${file}1.pem`), inCerts(`live/${file}.pem`));
    await serve();
    issue(2);
    for (const file of ['fullchain', 'privkey']) fs.copyFileSync(inCerts(`archive/${file}2.pem`), inCerts(`live/${file}.pem`));
    expect(await certificateWithin(8000, 'numero-2')).toBe('numero-2');
    issue(3);
    for (const file of ['fullchain', 'privkey']) fs.renameSync(inCerts(`archive/${file}3.pem`), inCerts(`live/${file}.pem`));
    expect(await certificateWithin(8000, 'numero-3')).toBe('numero-3');
  });

  test('while the files are still being written nobody touches them: no alarm in the log', async () => {
    const run = await serve();
    issue(2);
    link('fullchain', 2); // without its key, for now
    for (let i = 0; i < 12; i += 1) {
      fs.utimesSync(inCerts('archive/fullchain2.pem'), new Date(), new Date(Date.now() + i * 1000));
      await pause(150);
    }
    link('privkey', 2);
    expect(await certificateWithin(8000, 'numero-2')).toBe('numero-2');
    expect(run.output()).not.toContain('non si può usare');
  });

  test('a new one that cannot be used does not take away the old one', async () => {
    const run = await serve();
    fs.writeFileSync(inCerts('archive/fullchain2.pem'), 'non è un certificato');
    fs.copyFileSync(inCerts('archive/privkey1.pem'), inCerts('archive/privkey2.pem'));
    link('fullchain', 2);
    link('privkey', 2);
    await pause(2500);
    expect(await certificateNow()).toBe('numero-1');
    expect(run.output().match(/non si può usare/g)).toHaveLength(1); // once, not at every look
    issue(3);
    link('fullchain', 3);
    link('privkey', 3);
    expect(await certificateWithin(8000, 'numero-3')).toBe('numero-3');
  });
});

describe('the session cookie', () => {
  test('on HTTPS it is marked « secure », and one logs in', async () => {
    issue(1);
    link('fullchain', 1);
    link('privkey', 1);
    await serve();
    const { headers, body } = await new Promise((resolve, reject) => {
      https.get({ port: httpsPort, host: '127.0.0.1', path: LOGIN, rejectUnauthorized: false }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks).toString() }));
      }).on('error', reject);
    });
    const session = headers['set-cookie'].filter((cookie) => cookie.startsWith('koa:sess'));
    expect(session.length).toBeGreaterThan(0);
    for (const cookie of session) expect(cookie).toMatch(/; secure/i);
    expect(body).toContain('name="_csrf"');
    // On the other port there is only the way to this one.
    const { status, location } = await new TrialClient(site).get(LOGIN);
    expect([status, location]).toEqual([301, `https://localhost:${httpsPort}${LOGIN}`]);
  });

  // The first installation, or a certificate that cannot be read: the CMS starts in HTTP,
  // as promised, and it used to answer 500 to whoever wanted to log in to put it right.
  test.each([['missing', () => {}], ['unusable', () => { issue(1); link('fullchain', 1); link('privkey', 1); fs.rmSync(inCerts('live/privkey.pem')); fs.mkdirSync(inCerts('live/privkey.pem')); }]])('with the certificate %s the site is in HTTP and one logs in', async (_name, prepare) => {
    prepare();
    const run = await serve();
    expect(run.output()).toMatch(/[Ff]allback/);
    const client = new TrialClient(site);
    expect((await client.get(LOGIN)).status).toBe(200);
    expect(await client.login(ROOT_USER)).toBe(true);
    expect((await client.get('/admin/index.ejs')).status).toBe(200);
  });
});
