/**
 * Stopping a site and starting it again, the way it happens to real ones: while somebody
 * downloads a big file, while a request is being worked on, with an impatient supervisor,
 * after the power went out. Nothing may be lost, and it must start again by itself.
 */

'use strict';

const fs = require('fs');
const net = require('net');
const path = require('path');
const loadJson5 = require('../../core/loadJson5');
const setJson5Key = require('../../core/setJson5Key');
const { TrialClient, createTrialSite, expectStarted, listFiles, removeTrialSite, startTrialSite, stopTrialSites } = require('./trialSite');

jest.setTimeout(120000);

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// A plugin that works on a request for a while, and saves only when it is closed.
const SLOW_PLUGIN = `
const fs = require('fs'), path = require('path');
const getPluginDataFolder = require('../../core/pluginDataFolder');
let done = 0, folder = null;
module.exports = {
  async loadPlugin(pluginSys, pluginFolder) { folder = getPluginDataFolder(pluginFolder); },
  shutdownPlugin() {
    if (process.env.TRIAL_NEVER_CLOSES) return new Promise(() => {});
    fs.writeFileSync(path.join(folder, 'done.json'), JSON.stringify({ done }));
  },
  getRouteArray: () => [{
    method: 'GET', path: '/work', access: { requiresAuth: false, allowedRoles: [] },
    handler: async (ctx) => {
      await new Promise((resolve) => setTimeout(resolve, Number(ctx.query.ms)));
      done += 1;
      ctx.body = { done };
    },
  }],
};
`;

let site;
const inSite = (...parts) => path.join(site.dir, ...parts);

beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  site = await createTrialSite({ usesDataFolder: true });
  fs.writeFileSync(inSite('www/grande.bin'), Buffer.alloc(64 * 1024 * 1024, 'x'));
  fs.mkdirSync(inSite('plugins/slowGuest'));
  fs.writeFileSync(inSite('plugins/slowGuest/main.js'), SLOW_PLUGIN);
  fs.writeFileSync(inSite('plugins/slowGuest/pluginConfig.default.json5'), '{ "schemaVersion": 1, "active": 1, "weight": 0, "dependency": {}, "nodeModuleDependency": {}, "custom": {} }');
  fs.writeFileSync(inSite('plugins/slowGuest/pluginDescription.json5'), '{ "name": "slowGuest", "version": "1.0.0", "description": "x", "author": "x", "email": "x@example.com", "license": "ISC", "usesDataFolder": true }');
  await setJson5Key(inSite('ital8Config.json5'), 'shutdownTimeout', 3000);
  await setJson5Key(inSite('plugins/urlRedirect/redirectMap.default.json5'), 'redirects', [{ from: '/vecchia', to: '/nuova', type: 301 }]);
}, 120000);
afterEach(async () => {
  downloads.splice(0).forEach((socket) => socket.destroy());
  await stopTrialSites();
});
afterAll(() => {
  removeTrialSite(site);
  jest.restoreAllMocks();
});

const downloads = [];
/** Somebody who downloads a big file and reads it very slowly: here, not at all. */
function slowDownload() {
  return new Promise((resolve, reject) => {
    const socket = net.connect(site.port, '127.0.0.1', () => socket.write('GET /grande.bin HTTP/1.1\r\nHost: localhost\r\n\r\n'));
    downloads.push(socket);
    socket.once('error', reject);
    socket.once('data', (data) => {
      socket.pause();
      socket.on('error', () => {});
      resolve(String(data).split('\r\n')[0]);
    });
  });
}

const savedRedirects = () => {
  const file = inSite('data/urlRedirect/redirectHitCount.json5');
  return fs.existsSync(file) ? JSON.stringify(loadJson5(file)) : '';
};
const savedVisits = (page) => listFiles(site.dir, 'data/analytics').filter((f) => f.endsWith('.jsonl'))
  .flatMap((f) => fs.readFileSync(inSite(f), 'utf8').split('\n')).filter((line) => line.includes(page)).length;

/** Leaves in memory what the plugins save now and then: a redirect (30 s), visits (2 s). */
async function useSite(page) {
  const visitor = new TrialClient(site);
  for (let i = 0; i < 10; i += 1) await visitor.get(`${page}?n=${i}`);
  expect((await visitor.get('/vecchia')).status).toBe(301);
}

test('a slow download does not cost the data, not even with an impatient supervisor', async () => {
  const run = await startTrialSite(site);
  expectStarted(run);
  expect(await slowDownload()).toBe('HTTP/1.1 200 OK');
  await useSite('/prima.ejs');
  expect(savedRedirects()).not.toContain('/vecchia'); // still in memory, or this proves nothing

  // What pm2 does: SIGINT, 1.6 seconds, SIGKILL.
  run.proc.kill('SIGINT');
  await pause(1500);
  run.proc.kill('SIGKILL');
  await run.closed;
  expect(savedRedirects()).toContain('/vecchia');
  expect(savedVisits('/prima.ejs')).toBe(10);
});

test('left alone, it leaves within shutdownTimeout and without calling it a failure', async () => {
  const run = await startTrialSite(site);
  expectStarted(run);
  await slowDownload();
  const asked = Date.now();
  const { code } = await run.stop();
  expect({ code, seconds: Math.round((Date.now() - asked) / 1000) }).toEqual({ code: 0, seconds: 3 });
});

test('with nobody downloading, it leaves at once: also with browsers that keep the connection', async () => {
  const run = await startTrialSite(site);
  expectStarted(run);
  await useSite('/seconda.ejs'); // fetch keeps its connections open
  const asked = Date.now();
  const { code } = await run.stop();
  expect(code).toBe(0);
  expect(Date.now() - asked).toBeLessThan(1500);
  expect(savedVisits('/seconda.ejs')).toBe(10);
});

test('a request being worked on is finished, and what it did is saved', async () => {
  const run = await startTrialSite(site);
  expectStarted(run);
  const working = new TrialClient(site).get('/api/slowGuest/work?ms=700');
  await pause(200);
  const asked = Date.now();
  const [{ status, data }, { code }] = await Promise.all([working, run.stop()]);
  expect({ status, data, code }).toEqual({ status: 200, data: { done: 1 }, code: 0 });
  // Its connection stays open, and idle: nobody waits for it (Node would, for 5 seconds).
  expect(Date.now() - asked).toBeLessThan(2000);
  expect(JSON.parse(fs.readFileSync(inSite('data/slowGuest/done.json'), 'utf8'))).toEqual({ done: 1 });
});

test('a request that never ends does not keep the plugins from saving', async () => {
  const run = await startTrialSite(site);
  expectStarted(run);
  new TrialClient(site).get('/api/slowGuest/work?ms=60000').catch(() => {});
  await useSite('/terza.ejs');
  expect((await run.stop()).code).toBe(0);
  expect(savedVisits('/terza.ejs')).toBe(10);
  expect(run.output()).toContain('1 richieste ancora in lavorazione');
});

// Nothing keeps this process alive but our own timer: without it Node would leave by
// itself, with code 0 and before the end (it did, measured, when the timer was unref'd).
test('a plugin that never finishes closing is named, and does not hold the site', async () => {
  const run = await startTrialSite(site, { env: { TRIAL_NEVER_CLOSES: '1' } });
  expectStarted(run);
  const asked = Date.now();
  expect((await run.stop()).code).toBe(0);
  expect(Date.now() - asked).toBeLessThan(5000);
  expect(run.output()).toMatch(/slowGuest/);
  expect(run.output()).toContain('[Shutdown] Tutti i server chiusi correttamente'); // the last thing it says
});

describe('after the power went out', () => {
  // The process is gone, its lock is not.
  async function blackout() {
    const run = await startTrialSite(site);
    expectStarted(run);
    await run.stop('SIGKILL');
    return JSON.parse(fs.readFileSync(inSite('ital8cms.lock'), 'utf8'));
  }

  test('the site starts again, even if its number now belongs to another program', async () => {
    const lock = await blackout();
    // process.pid: this test, alive and well, and not a CMS.
    fs.writeFileSync(inSite('ital8cms.lock'), JSON.stringify({ ...lock, pid: process.pid, bootId: 'the start before this one' }));
    expectStarted(await startTrialSite(site));
  });

  test('but two of them on the same folder never', async () => {
    const first = await startTrialSite(site);
    expectStarted(first);
    const second = await startTrialSite(site);
    expect({ started: second.started, exitCode: second.exitCode }).toEqual({ started: false, exitCode: 1 });
    expect(second.output()).toContain(`PID in esecuzione: ${first.proc.pid}`);
    expect((await new TrialClient(site).get('/vecchia')).status).toBe(301);
  });
});
