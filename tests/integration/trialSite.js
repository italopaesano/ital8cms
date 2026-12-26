/**
 * A throwaway installation, built from the files of the repository and REALLY used:
 * root user from the wizard, login, every GET route, every page, a save from every GUI.
 *
 * It exists for the questions no unit test can answer: where do the files of a running
 * site end up, who still looks for them in the old place, and does everything keep
 * working after they have been moved?
 * → docs/decisions/plugin-data-folder.it.md
 *
 * The files come from `git ls-files`, not from a copy of the folder: a site born here
 * never contains the live files of whoever is running the tests.
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const LEGACY_PATHS = require('../../core/legacyPluginDataPaths');
const editJson5 = require('../../core/editJson5');
const removeJson5Key = require('../../core/removeJson5Key');
const setJson5Key = require('../../core/setJson5Key');
const { reservePort } = require('./reservePort');

const PROJECT_ROOT = path.join(__dirname, '..', '..');
const RECORDER = path.join(__dirname, 'pluginFileRecorder.js');
const ROOT_USER = { username: 'trialRoot', email: 'root@example.com', password: 'Trialroot1' };
// Created from the panel, with a custom role that gives access to nothing.
const LIMITED_USER = { username: 'limitato', email: 'limitato@example.com', password: 'Limitato1' };
const GUEST = 'trialGuest';

// ── Building it ──────────────────────────────────────────────────────────────

/** Every plugin of the site, by folder name. */
function pluginNamesOf(dir) {
  const plugins = path.join(dir, 'plugins');
  return fs.readdirSync(plugins).filter((n) => fs.existsSync(path.join(plugins, n, 'pluginDescription.json5')));
}

/**
 * Makes the plugins follow the standard or, with `false`, turns them into those of an old
 * version: no flag, and the setting that says where their data are.
 */
async function setDataFolderFlag(dir, value, names = pluginNamesOf(dir)) {
  for (const name of names) {
    const description = path.join(dir, 'plugins', name, 'pluginDescription.json5');
    const config = path.join(dir, 'plugins', name, 'pluginConfig.default.json5');
    await removeJson5Key(description, 'usesDataFolder');
    if (value) await setJson5Key(description, 'usesDataFolder', true);
    for (const { setting, from } of (LEGACY_PATHS[name] || []).filter((rule) => rule.setting)) {
      await removeJson5Key(config, ['custom', setting]);
      if (!value) await setJson5Key(config, ['custom', setting], `./${from}`);
    }
  }
}

// A plugin that is not part of the project: it uses the two services that have no page
// of their own, the mail queue and the databases.
const GUEST_FILES = {
  'pluginDescription.json5': '{ "name": "trialGuest", "version": "1.0.0", "description": "", "author": "", "email": "", "license": "ISC" }\n',
  'pluginConfig.default.json5': '{ "schemaVersion": 1, "active": 1, "weight": 200, "dependency": {}, "nodeModuleDependency": {}, "dbEngines": ["sqlite"], "custom": {} }\n',
  'main.js': `
'use strict';
let sys = null;
module.exports = {
  async loadPlugin(pluginSys) { sys = pluginSys; },
  getRouteArray: () => [{
    method: 'GET', path: '/use', access: { requiresAuth: true, allowedRoles: [0] },
    handler: async (ctx) => {
      await sys.getSharedObject('mailer', '${GUEST}').send({ to: 'x@example.com', from: 'y@example.com', subject: 's', text: 't' });
      const db = await sys.getSharedObject('dbApi', '${GUEST}').openPluginSpace();
      await db.exec('CREATE TABLE IF NOT EXISTS righe (id INTEGER PRIMARY KEY, v TEXT)');
      await db.run('INSERT INTO righe (v) VALUES (?)', ['riga di prova']);
      ctx.body = { success: true, rows: (await db.all('SELECT v FROM righe')).length };
    },
  }],
};
`,
};

/**
 * @param {object} options
 * @param {boolean} options.usesDataFolder - whether the plugins declare the standard
 * @returns {Promise<{base: string, dir: string, port: number, shipped: string[]}>}
 */
async function createTrialSite({ usesDataFolder }) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8trial-'));
  const dir = path.join(base, 'site');

  const tracked = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: PROJECT_ROOT, encoding: 'utf8', maxBuffer: 1e8 });
  for (const file of tracked.split('\0').filter((f) => f && !/^(tests|docs|\.github|\.claude)\//.test(f))) {
    const from = path.join(PROJECT_ROOT, file);
    const stat = fs.lstatSync(from, { throwIfNoEntry: false });
    if (!stat || !stat.isFile()) continue; // deleted in the working tree, or a symlink
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.copyFileSync(from, path.join(dir, file));
  }

  // Dependencies are shared: a link each, for the project and for the plugins with their own.
  for (const owner of ['.', 'plugins/adminMedia']) {
    const modules = path.join(PROJECT_ROOT, owner, 'node_modules');
    if (fs.existsSync(modules)) fs.symlinkSync(modules, path.join(dir, owner, 'node_modules'), 'dir');
  }

  for (const [name, content] of Object.entries(GUEST_FILES)) {
    fs.mkdirSync(path.join(dir, 'plugins', GUEST), { recursive: true });
    fs.writeFileSync(path.join(dir, 'plugins', GUEST, name), content);
  }

  // Every plugin is on, or its files would never be looked for.
  for (const name of pluginNamesOf(dir)) await editJson5(path.join(dir, 'plugins', name, 'pluginConfig.default.json5'), 'active', 1);
  await editJson5(path.join(dir, 'plugins/mailer/pluginConfig.default.json5'), ['custom', 'transport'], 'fake');
  await setDataFolderFlag(dir, usesDataFolder);

  const port = await reservePort();
  fs.copyFileSync(path.join(dir, 'ital8Config.default.json5'), path.join(dir, 'ital8Config.json5'));
  await editJson5(path.join(dir, 'ital8Config.json5'), 'httpPort', port);
  const session = path.join(dir, 'core/priorityMiddlewares/koaSession');
  fs.copyFileSync(`${session}.default.json5`, `${session}.json5`);
  await editJson5(`${session}.json5`, 'keys', [1, 2, 3].map(() => crypto.randomBytes(32).toString('base64url')));

  const site = { base, dir, port, shipped: listFiles(dir, 'plugins', { folders: true }) };
  fs.writeFileSync(path.join(base, 'shipped.json'), JSON.stringify(site.shipped));

  // The first user is born from the wizard's own script, in its own process.
  execFileSync(process.execPath, ['-e', `
    const quiet = { info() {}, success() {}, warning() {}, error: console.error, separator() {} };
    const folder = require('path').resolve('plugins/adminUsers');
    require('./core/materializeDirDefaults.js')(folder)
      .then(() => require('./plugins/adminUsers/scripts/init.js').run(${JSON.stringify(ROOT_USER)}, { pathPluginFolder: folder, logger: quiet }))
      .then((r) => { if (r && r.success === false) throw new Error(JSON.stringify(r)); })
      .catch((err) => { console.error(err); process.exit(1); });
  `], { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] });

  return site;
}

/** A copy of a site that is not running, on a port of its own. */
async function copyTrialSite(site) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8trial-'));
  const copy = { ...site, base, dir: path.join(base, 'site'), port: await reservePort() };
  fs.cpSync(site.dir, copy.dir, { recursive: true, verbatimSymlinks: true });
  fs.writeFileSync(path.join(base, 'shipped.json'), JSON.stringify(site.shipped));
  await editJson5(path.join(copy.dir, 'ital8Config.json5'), 'httpPort', copy.port);
  return copy;
}

/** Folders for logged users only (none, as shipped). Its settings move to /data at the first start. */
async function reserveFolders(site, folders) {
  const live = ['data', 'plugins'].map((root) => path.join(site.dir, root, 'adminUsers/pluginConfig.json5')).find((f) => fs.existsSync(f));
  await setJson5Key(live, ['custom', 'loggedReservedPrefix'], folders);
}

/** Paths relative to the site, sorted; dependencies and symlinks excluded. */
function listFiles(dir, inside, { folders = false } = {}) {
  const found = [];
  const visit = (rel) => {
    const full = path.join(dir, rel);
    if (!fs.existsSync(full)) return;
    for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.isSymbolicLink()) continue;
      const child = path.join(rel, entry.name);
      if (entry.isDirectory()) {
        if (folders) found.push(child);
        visit(child);
      } else if (entry.isFile()) found.push(child);
    }
  };
  visit(inside);
  return found.sort();
}

/** What the running site left in `plugins/`: files and folders that are not code. */
function strangersInPlugins(site) {
  const shipped = new Set(site.shipped);
  return listFiles(site.dir, 'plugins', { folders: true }).filter((f) => !shipped.has(f));
}

// ── Running it ───────────────────────────────────────────────────────────────

const running = new Set();

/** Stops every site still running. */
async function stopTrialSites() {
  await Promise.all([...running].map((run) => run.stop()));
}

/**
 * Starts `node index.js` in the site and waits until it listens, or exits.
 *
 * @param {object} site
 * @param {object} [options]
 * @param {boolean} [options.record] - write down who looks for live files in `plugins/`
 * @param {string[]} [options.nodeArgs]
 * @param {object} [options.env]
 * @returns {Promise<{started: boolean, exitCode: number|null, output: () => string, stop: Function}>}
 */
function startTrialSite(site, { record = false, nodeArgs = [], env = {} } = {}) {
  const args = [...(record ? ['--require', RECORDER] : []), ...nodeArgs, 'index.js'];
  const proc = spawn(process.execPath, args, {
    cwd: site.dir,
    env: {
      ...process.env,
      PLUGIN_FILES_SHIPPED: path.join(site.base, 'shipped.json'),
      PLUGIN_FILES_LOG: path.join(site.base, 'accesses.log'),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const chunks = [];
  const output = () => Buffer.concat(chunks).toString();
  const closed = new Promise((resolve) => proc.once('close', (code, signal) => resolve({ code, signal })));

  const run = {
    proc,
    output,
    closed,
    started: false,
    exitCode: null,
    async stop(signal = 'SIGTERM') {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill(signal);
      const force = setTimeout(() => proc.kill('SIGKILL'), 15000);
      const result = await closed;
      clearTimeout(force);
      return result;
    },
  };

  running.add(run);
  closed.then(() => running.delete(run));

  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(run), 45000);
    const finish = () => { clearTimeout(timer); resolve(run); };
    const onData = (chunk) => {
      chunks.push(chunk);
      if (!run.started && /server started on (HTTPS )?port/.test(output())) { run.started = true; finish(); }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    closed.then(({ code }) => { run.exitCode = code; finish(); });
  });
}

/** The evidence a failed start must carry with it. */
function expectStarted(run) {
  if (run.started) return;
  throw new Error(`the site never started listening (exit code ${run.exitCode}). Last lines of its output:\n`
    + run.output().split('\n').slice(-40).join('\n'));
}

// Parts of a plugin's code that may not be there: looking for them is legitimate.
const OPTIONAL_CODE = /^plugins\/[^/]+\/(package\.json|webPages|migrations(\/.*)?)$/;

/** What the recorder wrote, one object per access. */
function recordedAccesses(site) {
  const log = path.join(site.base, 'accesses.log');
  return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
}

// ── Using it ─────────────────────────────────────────────────────────────────

/** A browser reduced to the essential: cookies, CSRF token, no redirect followed. */
class TrialClient {
  constructor(site) {
    this.base = `http://127.0.0.1:${site.port}`;
    this.cookies = new Map();
    this.csrf = '';
  }

  async request(method, url, { json, form, headers: extra = {} } = {}) {
    const headers = {};
    if (this.cookies.size) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (json !== undefined) headers['content-type'] = 'application/json';
    if (form) headers['content-type'] = 'application/x-www-form-urlencoded';
    if (method !== 'GET' && this.csrf) { headers['x-csrf-token'] = this.csrf; headers.origin = this.base; }
    Object.assign(headers, extra); // what a proxy adds, for instance
    const body = form ? new URLSearchParams(form).toString() : (json === undefined ? undefined : JSON.stringify(json));

    const res = await fetch(this.base + url, { method, headers, body, redirect: 'manual' });
    for (const cookie of res.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      this.cookies.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
    }
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch (_) { /* a page, not JSON */ }
    return { status: res.status, text, data, location: res.headers.get('location') };
  }

  get(url) { return this.request('GET', url); }

  post(url, json = {}) { return this.request('POST', url, { json }); }

  async readToken(page) {
    const { text } = await this.get(page);
    const m = /name="_csrf" value="([^"]+)"/.exec(text) || /name="csrf-token" content="([^"]+)"/.exec(text);
    if (m) this.csrf = m[1];
  }

  /** @returns {Promise<boolean>} whether the user is really logged in */
  async login({ username, password } = ROOT_USER) {
    await this.readToken('/pluginPages/adminUsers/login.ejs');
    await this.request('POST', '/api/adminUsers/login', { form: { username, password, _csrf: this.csrf } });
    await this.readToken('/pluginPages/adminUsers/userProfile.ejs');
    const { data } = await this.get('/api/adminUsers/logged');
    return !!(data && data.authenticated && data.username === username);
  }
}

/** Every route of every plugin, as the site itself declares them: [{ method, path }]. */
function declaredRoutes(site) {
  return JSON.parse(execFileSync(process.execPath, ['-e', `
    const fs = require('fs'), path = require('path');
    const write = process.stdout.write.bind(process.stdout);
    console.log = console.warn = console.error = () => {};
    const found = [];
    for (const name of fs.readdirSync('plugins')) {
      const main = path.resolve('plugins', name, 'main.js');
      if (!fs.existsSync(main)) continue;
      const plugin = require(main);
      const list = typeof plugin.getRouteArray === 'function' ? plugin.getRouteArray() : [];
      for (const r of list) found.push({ method: r.method, path: '/api/' + name + r.path });
    }
    write(JSON.stringify(found), () => process.exit(0));
  `], { cwd: site.dir, encoding: 'utf8' }))
    .map(({ method, path: p }) => ({ method, path: p.replace('/themes/:name', '/themes/defaultAdminTheme').replace(':name', 'seo').replace(':installId', 'nessuna') }));
}

// They end the process, or the session of whoever is knocking.
const NOT_KNOCKED = /\/(restart|logout)$/;

/**
 * Knocks at every route that writes, with an empty request: most refuse it, and none may
 * answer with a server error. `useEverything` uses the ones a person uses; this one finds
 * the others, also those that somebody will add tomorrow.
 *
 * @returns {Promise<{tried: number, broken: string[]}>}
 */
async function knockEverywhere(site, client) {
  const routes = declaredRoutes(site).filter(({ method, path: p }) => method !== 'GET' && !NOT_KNOCKED.test(p));
  const broken = [];
  for (const { method, path: p } of routes) {
    const { status, text } = await client.request({ DEL: 'DELETE', ALL: 'POST' }[method] || method, p, { json: {} });
    if (status >= 500) broken.push(`${method} ${p} → ${status} ${text.slice(0, 200)}`);
  }
  return { tried: routes.length, broken };
}

/** Every GET route of every plugin and every page. */
function everyAddress(site) {
  const routes = declaredRoutes(site).filter(({ method }) => method === 'GET').map((r) => r.path);

  const pages = listFiles(site.dir, 'plugins').concat(listFiles(site.dir, 'core/admin/webPages'))
    .filter((f) => f.endsWith('.ejs'))
    .map((f) => /^plugins\/[^/]+\/adminWebSections\/(.+)$/.exec(f)?.[1].replace(/^/, '/admin/')
      ?? /^plugins\/([^/]+)\/webPages\/(.+)$/.exec(f)?.slice(1).join('/').replace(/^/, '/pluginPages/')
      ?? /^core\/admin\/webPages\/(.+)$/.exec(f)?.[1].replace(/^/, '/admin/'))
    .filter(Boolean);

  return [...routes, ...pages];
}

/**
 * Uses everything that writes, through the same requests the pages send.
 *
 * Every step says what it did, because a tour whose saves are refused would prove
 * nothing while looking green.
 *
 * @param {object} site
 * @param {TrialClient} client - already logged in as root
 * @returns {Promise<string[]>} the steps that did not go as expected, with the answer
 */
async function useEverything(site, client) {
  const failures = [];
  const step = async (name, promise, isGood = (r) => r.status === 200 && r.data && r.data.success !== false && r.data.ok !== false && !r.data.error) => {
    const res = await promise;
    if (!isGood(res)) failures.push(`${name} → ${res.status} ${res.text.slice(0, 300)}`);
    return res;
  };
  const contentOf = async (url) => (await client.get(url)).data?.content;

  // Users, roles, permissions
  await step('create a role', client.post('/api/adminUsers/createCustomRole', { name: 'redattore', description: 'di prova' }));
  await step('create a user', client.post('/api/adminUsers/usertUser', { ...LIMITED_USER, roleIds: [100], isNewUser: true }));
  await step('change own profile', client.post('/api/adminUsers/updateUserProfile', { newEmail: 'nuova@example.com', currentPassword: ROOT_USER.password }));
  await step('save access rules', client.post('/api/adminAccessControl/rules', {
    jsonContent: (await client.get('/api/adminAccessControl/rules-json')).data?.data,
  }));

  // Redirects: rules, form, settings, a hit, a counter
  await step('save redirects', client.post('/api/adminUrlRedirect/rules', {
    content: '// regole di prova\n{ "schemaVersion": 1, "redirects": [ { "from": "/vecchia", "to": "/nuova", "type": 301 } ] }\n',
  }));
  await step('save redirects from the form', client.post('/api/adminUrlRedirect/rules-form', {
    rules: [{ from: '/vecchia', to: '/nuova', type: 301 }, { from: '/prima', to: '/dopo', type: 302 }],
  }));
  await step('save redirect settings', client.post('/api/adminUrlRedirect/config', { content: await contentOf('/api/adminUrlRedirect/config') }));
  await step('follow a redirect', client.get('/vecchia'), (r) => r.status === 301);
  await step('forget a counter', client.post('/api/adminUrlRedirect/forget-counter', { from: '/prima' }));

  // The other services and their pages
  await step('save CSRF settings', client.post('/api/adminCsrfProtection/config', { content: await contentOf('/api/adminCsrfProtection/config') }));
  await step('save rate limiter rules', client.post('/api/adminRateLimiter/rules', { content: await contentOf('/api/adminRateLimiter/rules') }));
  await step('save rate limiter settings', client.post('/api/adminRateLimiter/config', { content: await contentOf('/api/adminRateLimiter/config') }));
  await step('ban an address', client.post('/api/adminRateLimiter/ban', { clientId: '203.0.113.9', ruleName: 'login', seconds: 600 }));

  const seo = (await client.get('/api/adminSeo/load-settings')).data?.data;
  await step('save SEO settings', client.post('/api/adminSeo/save-settings', { data: { ...seo, siteName: 'Sito di prova' } }));
  await step('save SEO page rules', client.post('/api/adminSeo/save-page-rules', {
    content: (await client.get('/api/adminSeo/load-page-rules')).data?.raw,
  }));

  const analytics = (await client.get('/api/adminAnalytics/load-settings')).data;
  await step('save analytics settings', client.post('/api/adminAnalytics/save-settings', { data: { ...analytics?.data, retentionDays: 77 } }));

  const sentinel = (await client.get('/api/adminSentinel/rules/raw')).data;
  await step('save sentinel rules', client.post('/api/adminSentinel/rules/save', { content: sentinel?.content, knownMtime: sentinel?.mtime }));
  await step('change a sentinel action', client.post('/api/adminSentinel/rules/action', { ruleName: 'auth-surface-noise', action: 'allow' }));
  await step('change the sentinel mode', client.post('/api/adminSentinel/mode', { mode: 'monitor' }));

  await step('create a navbar', client.post('/api/adminBootstrapNavbar/create', { name: 'prova', mode: 'template', templateId: 'horizontalBase' }));
  await step('delete a navbar', client.post('/api/adminBootstrapNavbar/delete', { file: 'navbar.prova.json5' }));

  await step('switch a plugin off', client.post('/api/admin/plugins/examplePlugin/toggle', { active: 0 }));
  await step('send a mail and open a database', client.get(`/api/${GUEST}/use`));
  await step('count in the example plugin', client.post('/api/exampleComplete/increment', { amount: 2 }));

  // Traffic of strangers: visits, a scan, a wrong password
  const stranger = new TrialClient(site);
  for (const url of ['/', '/nulla', '/wp-login.php', '/.env']) await stranger.get(url);
  if (await stranger.login({ ...ROOT_USER, password: 'sbagliata' })) failures.push('a wrong password logged in');

  return failures;
}

function removeTrialSite(site) {
  if (site) fs.rmSync(site.base, { recursive: true, force: true });
}

module.exports = {
  GUEST,
  LIMITED_USER,
  OPTIONAL_CODE,
  ROOT_USER,
  TrialClient,
  copyTrialSite,
  createTrialSite,
  everyAddress,
  expectStarted,
  knockEverywhere,
  listFiles,
  pluginNamesOf,
  recordedAccesses,
  removeTrialSite,
  reserveFolders,
  setDataFolderFlag,
  startTrialSite,
  stopTrialSites,
  strangersInPlugins,
  useEverything,
};
