/**
 * Trying passwords, on a real site: how many are really verified, who gets blocked and who
 * must not be, directly and behind a proxy.
 */

'use strict';

const path = require('path');
const setJson5Key = require('../../core/setJson5Key');
const { ROOT_USER, TrialClient, createTrialSite, expectStarted, removeTrialSite, startTrialSite, stopTrialSites } = require('./trialSite');

jest.setTimeout(120000);

const LOGIN_PAGE = '/pluginPages/adminUsers/login.ejs';
let site;
beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  site = await createTrialSite({ usesDataFolder: true });
}, 120000);
afterEach(stopTrialSites);
afterAll(() => {
  removeTrialSite(site);
  jest.restoreAllMocks();
});

const settings = (file) => path.join(site.dir, 'data/rateLimiter', file);

/** Starts the site from no blocks at all, with these settings of the rate limiter. */
async function serve({ custom = {}, rule = {} } = {}) {
  expectStarted(await startTrialSite(site)); // the live files are there after the first start
  await stopTrialSites();
  for (const [key, value] of Object.entries({ trustProxy: false, ...custom })) await setJson5Key(settings('pluginConfig.json5'), ['custom', key], value);
  await setJson5Key(settings('protectedRoutes.json5'), 'rules', [{ name: 'adminLogin', ...rule }]);
  require('fs').rmSync(settings('state'), { recursive: true, force: true });
  const run = await startTrialSite(site);
  expectStarted(run);
  return run;
}

/** One attempt, as the browser sends it. @returns 'in' | 'wrong' | 'blocked' | the status */
async function attempt(client, password, headers = {}) {
  const { status, location } = await client.request('POST', '/api/adminUsers/login', {
    form: { username: ROOT_USER.username, password, _csrf: client.csrf }, headers,
  });
  if (status !== 302) return String(status);
  if (/error=rateLimited/.test(location)) return 'blocked';
  return /error=invalid/.test(location) ? 'wrong' : 'in';
}

async function visitor() {
  const client = new TrialClient(site);
  await client.readToken(LOGIN_PAGE);
  return client;
}

test('passwords sent all together: no more are verified than one at a time', async () => {
  await serve();
  const client = await visitor();
  const passwords = [...Array.from({ length: 40 }, (_, i) => `Sbagliata${i}x`), ROOT_USER.password];
  const outcomes = await Promise.all(passwords.map((password) => attempt(client, password)));
  expect({ verified: outcomes.filter((o) => o === 'wrong').length, blocked: outcomes.filter((o) => o === 'blocked').length, others: outcomes.filter((o) => !['wrong', 'blocked'].includes(o)) })
    .toEqual({ verified: 5, blocked: 36, others: [] });
  expect(await attempt(await visitor(), ROOT_USER.password)).toBe('blocked'); // and now one waits, as it should
});

test('a few people logging in at the same moment from one address all get in', async () => {
  await serve();
  const colleagues = await Promise.all(Array.from({ length: 4 }, visitor));
  expect(await Promise.all(colleagues.map((client) => attempt(client, ROOT_USER.password)))).toEqual(['in', 'in', 'in', 'in']);
});

// What nginx adds, following docs/https.it.md. The site has its own address: the proxy is
// on the same machine.
const throughProxy = (address, written = '') => ({ 'x-forwarded-for': `${written}${address}`, 'x-forwarded-proto': 'https' });

describe('behind a proxy', () => {
  const QUICK = { maxFailures: 2, shortBlockSeconds: 1, maxShortBlocks: 1, longBlockSeconds: 3600 };
  const insist = async (client, times, headers) => {
    const outcomes = [];
    for (let i = 0; i < times; i += 1) {
      outcomes.push(await attempt(client, `Sbagliata${i}x`, headers(i)));
      if (outcomes.at(-1) === 'blocked') await new Promise((resolve) => { setTimeout(resolve, 1100); });
    }
    return outcomes;
  };

  test('not declared: whoever insists never closes the site to the others', async () => {
    const run = await serve({ rule: QUICK });
    // Enough for the long block, which used to answer 429 on every page, to everybody.
    const outcomes = await insist(await visitor(), 9, () => throughProxy('203.0.113.66'));
    expect(outcomes.filter((o) => o === 'blocked').length).toBeGreaterThan(1);
    await new Promise((resolve) => { setTimeout(resolve, 1100); });

    const other = await visitor();
    expect((await other.request('GET', '/', { headers: throughProxy('198.51.100.7') })).status).not.toBe(429);
    expect((await other.request('GET', LOGIN_PAGE, { headers: throughProxy('198.51.100.7') })).status).toBe(200);
    expect(await attempt(other, ROOT_USER.password, throughProxy('198.51.100.7'))).toBe('in');

    // Said where an administrator looks: in the log, once, and in the panel.
    expect(run.output().match(/ma trustProxy è spento/g)).toHaveLength(1);
    const root = new TrialClient(site);
    expect(await root.login()).toBe(true);
    expect((await root.get('/api/adminRateLimiter/status')).data.stats.sharedByProxy).toBe(true);
    expect((await root.get('/admin/rateLimiterManagement/index.ejs')).text).toContain('id="proxyBanner"');
  });

  test('declared: the visitor is the one the proxy saw, whatever he writes', async () => {
    await serve({ custom: { trustProxy: true }, rule: { ...QUICK, shortBlockSeconds: 600 } });
    const client = await visitor();
    // A new invented address at every attempt used to start the count again.
    const outcomes = [];
    for (let i = 0; i < 6; i += 1) outcomes.push(await attempt(client, `Sbagliata${i}x`, throughProxy('203.0.113.66', `192.0.2.${i}, `)));
    expect(outcomes).toEqual(['wrong', 'wrong', 'blocked', 'blocked', 'blocked', 'blocked']);
    // The others are other people: also the one whose address he had written.
    expect(await attempt(await visitor(), ROOT_USER.password, throughProxy('198.51.100.7'))).toBe('in');
    expect(await attempt(await visitor(), ROOT_USER.password, throughProxy('192.0.2.0'))).toBe('in');
  });

  // The guide to nginx ended here: 403, with the right password.
  test('one logs in when HTTPS ends on the proxy', async () => {
    await serve();
    const secure = (host) => ({ ...throughProxy('203.0.113.66'), origin: `https://${host}` });
    expect(await attempt(await visitor(), ROOT_USER.password, secure(`127.0.0.1:${site.port}`))).toBe('in');
    expect(await attempt(await visitor(), ROOT_USER.password, secure('evil.example'))).toBe('403');
    expect(await attempt(await visitor(), ROOT_USER.password, { origin: 'http://evil.example' })).toBe('403');
  });
});
