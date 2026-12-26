/**
 * Two programs read the same address: koa-classic-server, to open a file, and
 * `pathWithoutPrefix`, to decide who may see it. If they ever disagree, a rule protects a
 * page that is not the one being served.
 *
 * So nobody trusts a list of cases here: thousands of addresses are made up from real
 * pages, sent to the REAL file server, and whatever file comes out, our reading must name
 * it. If a new version of the module reads addresses another way, this turns red.
 */

'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const Koa = require('koa');
const koaClassicServer = require('koa-classic-server');
const { pathWithoutPrefix } = require('../../core/pathZoneResolver');

const FILES = [
  '/index.ejs', '/a.txt', '/area/index.ejs', '/area/doc.txt', '/area/sotto area/x.y.ejs', '/perché/così.txt',
  '/100%/50%25.txt', '/a+b&c=d;e,f/[g].txt', '/(1)/it\'s ~!$@:.txt', '/日本/語.ejs', '/.punto', '/a..b/c..txt', '/%61.txt',
];

/** Same addresses at every run, so that a failure can be looked into (mulberry32). */
function seededRandom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** One of the many ways to write the address of a page, some of them wrong. */
function disguise(page, random) {
  const often = random();
  const hex = (char) => [...Buffer.from(char)].map((byte) => `%${byte.toString(16).padStart(2, '0')}`).join('');
  let address = [...page].map((char) => {
    if (char === '/') return random() < often / 12 ? ['//', '/./', '/x/../', '/x/%2e%2e/', '/%2E/', '\\', '%2f', '%5c'][Math.floor(random() * 8)] : '/';
    if (random() < often / 3) return random() < 0.5 ? hex(char) : hex(char).toUpperCase();
    return random() < 0.02 ? char : encodeURIComponent(char);
  }).join('').replace(/[^\x21-\x7e]/g, encodeURIComponent);
  if (random() < 0.1) address += ['/', '/.', '/..', '%2f', '?a=/b', '%20', '%00', '%'][Math.floor(random() * 8)];
  if (random() < 0.05) address = `/..${address}`;
  return address;
}

describe('an address means the same page to the file server and to the access rules', () => {
  let root;
  let server;
  let agent;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'addresses-'));
    for (const file of FILES) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), `FILE ${file}`);
    }
  });
  afterEach(() => { agent.destroy(); server.close(); });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  const ask = (address) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: server.address().port, path: address, agent }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve(Buffer.concat(chunks).toString()));
    }).on('error', reject);
  });

  test.each([
    ['at the root of the domain', '', undefined],
    ['under a prefix', '/cms', undefined],
    ['with the extension hidden', '', { ext: '.ejs' }],
  ])('%s', async (_name, prefix, hideExtension) => {
    const app = new Koa();
    let read; // what the rules would see, taken where the middlewares take it
    app.use(async (ctx, next) => { read = pathWithoutPrefix(ctx.path, prefix); await next(); });
    app.use(koaClassicServer(root, { urlPrefix: prefix, index: ['index.ejs'], dirListing: { enabled: false }, hideExtension, hidden: { dotFiles: { default: 'visible' } } }));
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

    const random = seededRandom(20261225);
    const seen = new Map();
    const wrong = [];
    const asked = new Set();
    for (let i = 0; i < 6000; i += 1) {
      const page = FILES[Math.floor(random() * FILES.length)];
      const written = hideExtension && random() < 0.7 ? page.replace(/\.ejs$/, '') : page;
      const target = random() < 0.3 ? written.replace(/index(\.ejs)?$/, '') : written;
      // A disguised prefix opens nothing, the module compares it as it is: try it now and then.
      const address = random() < 0.1 ? disguise(prefix + target, random) : prefix + disguise(target, random);
      asked.add(address);
      const body = await ask(address);
      if (!body.startsWith('FILE ')) continue; // refused, not found, or sent elsewhere
      const file = body.slice('FILE '.length);
      seen.set(file, (seen.get(file) || 0) + 1);
      const names = [file, file.replace(/index\.ejs$/, ''), ...(hideExtension ? [file.replace(/\.ejs$/, '')] : [])];
      if (!names.includes(read)) wrong.push(`${address}\n      opens ${file}, the rules read ${read}`);
    }

    if (wrong.length > 0) throw new Error(`${wrong.length} addresses open a page and name another:\n  ${wrong.slice(0, 15).join('\n  ')}`);
    // Every page came out, and many times, or the comparison compared nothing. The module
    // never finds `x.y.ejs` at `/x.y`: it looks for the extension only where there is none.
    const expected = FILES.filter((file) => file !== '/.punto' && !(hideExtension && file.endsWith('x.y.ejs')));
    expect(asked.size).toBeGreaterThan(2000);
    expect(expected.filter((file) => !(seen.get(file) >= 20))).toEqual([]);
  }, 120000);
});
