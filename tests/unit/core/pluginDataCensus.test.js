/**
 * Census: who touches the live files of the plugins, and where.
 *
 * The standard (docs/decisions/plugin-data-folder.it.md) is a rule about a FAMILY —
 * every plugin, every path — so its safeguard is a census, not a test of one case.
 * It turns red when a NEW member appears that nobody has classified, and names it:
 *
 *   1. a live file whose path is built by hand instead of asking
 *      core/pluginDataFolder.js — reads included, because a forgotten read finds
 *      an old copy, or nothing, and says nothing;
 *   2. a plugin that reaches into the folder of ANOTHER plugin (rule 5);
 *   3. a file that writes to disk and is not declared here with its destination.
 *
 * An exemption is a decision with its reason beside it. Third-party plugins are not
 * covered: this reads the plugins of the repository.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const PLUGINS = path.join(ROOT, 'plugins');

// `migrations/` gets the live folder from the runner (ctx.packageDir); the client-side
// code and the tests do not run in the server.
const SKIP_DIRS = new Set(['node_modules', 'tests', 'migrations', 'adminWebSections', 'webPages', 'data', 'backups']);

const pluginNames = fs.readdirSync(PLUGINS).filter((n) => fs.existsSync(path.join(PLUGINS, n, 'main.js')));

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : sourceFiles(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
}

/** Lines of code, without comments, numbered from 1. */
function codeLines(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((text, i) => ({ text: text.replace(/(^|\s)\/\/.*$/, ''), line: i + 1 }))
    .filter(({ text }) => text.trim() !== '');
}

const files = pluginNames.flatMap((name) => sourceFiles(path.join(PLUGINS, name)).map((full) => ({
  plugin: name,
  rel: path.relative(PLUGINS, full),
  lines: codeLines(fs.readFileSync(full, 'utf8')),
})));

// ── What a live file is ──────────────────────────────────────────────────────

// Configs: whatever has a `.default` beside it. Derived, so a new one is included.
const liveConfigs = pluginNames.flatMap((name) => fs.readdirSync(path.join(PLUGINS, name))
  .filter((f) => f.endsWith('.default.json5')).map((f) => f.replace('.default.json5', '.json5')));

// Data written by the plugins under a fixed name.
const DATA_NAMES = [
  'backups', 'state', 'logs', 'redirectHitCount.json5', 'mailerQueue.json5', 'mailerLog.json5',
  'mailerFakeOutbox.json5', 'pluginInstallLog.json5', 'themeInstallLog.json5',
];

const LIVE_NAMES = [...new Set([...liveConfigs, ...DATA_NAMES])];

// ── 1. Paths built by hand ───────────────────────────────────────────────────

// The folder comes from the core: called on the spot, or kept in a variable that
// says what it is.
const ASKED_TO_THE_CORE = /^(getPluginDataFolder(\.ensure)?\(|(this\._?)?dataFolder$)/;

const PATH_EXEMPTIONS = {
  'mailer/lib/mailQueue.js': 'the constructor receives the data folder from MailerService, under its old option name',
  'admin/systemSettings.js': '`backups/systemSettings` is in the project root: copies of the core configs, not of a plugin',
};

// ── 2. Into the folder of another plugin ─────────────────────────────────────

const ACCESS_EXEMPTIONS = {
  'admin/pluginsManagment.js': 'its job is to activate and configure plugins (approved exception, D4)',
};

// Removed by phase 3 of the implementation. The list must only get shorter.
const TEMPORARY_ACCESS = [
  'adminAccessControl/lib/ruleValidator.js → adminUsers',
  'adminAnalytics/main.js → analytics',
  'adminBootstrapNavbar/main.js → adminUsers',
  'adminSentinel/main.js → sentinel',
  'adminSeo/main.js → seo',
];

/** `file → plugin` for every line that points at the FILES of another plugin. */
function foreignAccesses() {
  const found = new Set();
  for (const { plugin, rel, lines } of files) {
    const code = lines.map((l) => l.text).join('\n');
    for (const other of pluginNames) {
      if (other === plugin) continue;
      const q = `['"\`]`;
      // `require('../../other/lib/x')` is code, and stays legitimate.
      const byPath = new RegExp(`(path\\.(join|resolve)\\([^;\\n]*(${q}\\.\\.${q}\\s*,\\s*${q}${other}${q}|${q}plugins${q}\\s*,\\s*${q}${other}${q}|plugins/${other}/))`);
      const byObject = new RegExp(`(\\w+)\\s*=\\s*[^;\\n]*getPlugin\\(${q}${other}${q}\\)`).exec(code);
      const usesItsFolder = byObject && new RegExp(`\\b${byObject[1]}\\b[^;\\n]*\\.pathPluginFolder`).test(code);
      if (byPath.test(code) || usesItsFolder) found.add(`${rel} → ${other}`);
    }
  }
  return [...found].sort();
}

// ── 3. Who writes, and where ─────────────────────────────────────────────────

const WRITES = /\b(writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|rename|renameSync|mkdir|mkdirSync|unlink|unlinkSync|rm|rmSync|copyFile|copyFileSync|symlink|symlinkSync|cpSync|saveJson5|editJson5|setJson5Key|removeJson5Key|renameJson5Key|updateJson5Serialized|writeAtomic|diskStorage)\s*\(/;

const DATA = 'its own data folder';
const WWW = 'approved exception: /www, content of the site';
const MANAGED = 'temporary: the config of the managed service, until phase 3';

const WRITERS = {
  'admin/pagesManagment.js': WWW,
  'admin/pluginsInstall.js': 'approved exception: plugins/, plus its own log',
  'admin/pluginsManagment.js': 'approved exception: the pluginConfig of any plugin (D4)',
  'admin/systemSettings.js': 'approved exception: ital8Config.json5 and backups/',
  'admin/themesInstall.js': 'approved exception: themes/, plus its own log',
  'admin/themesManagment.js': 'approved exception: ital8Config.json5',
  'adminAccessControl/lib/accessManager.js': DATA,
  'adminAnalytics/lib/analyticsFileManager.js': MANAGED,
  'adminBootstrapNavbar/lib/navbarFileManager.js': `${WWW}; the soft-deleted copies go to its data folder`,
  'adminBootstrapNavbar/main.js': WWW,
  'adminMedia/lib/mediaManager.js': WWW,
  'adminMedia/lib/variantGenerator.js': WWW,
  'adminMedia/main.js': WWW,
  'adminSentinel/lib/rulesFileManager.js': MANAGED,
  'adminSeo/lib/seoFileManager.js': MANAGED,
  'adminUsers/main.js': DATA,
  'adminUsers/roleManagement.js': DATA,
  'adminUsers/scripts/init.js': DATA,
  'adminUsers/userManagement.js': DATA,
  'analytics/lib/fileManager.js': DATA,
  'dbApi/lib/drivers/betterSqlite3.js': 'guest: /data/<plugin>/dbApi/ (rule 6)',
  'dbApi/lib/drivers/nodeSqlite.js': 'guest: /data/<plugin>/dbApi/ (rule 6)',
  'exampleComplete/main.js': DATA,
  'mailer/lib/mailLogger.js': DATA,
  'mailer/lib/mailQueue.js': DATA,
  'mailer/lib/transports/fakeTransport.js': DATA,
  'media/lib/variantResolver.js': WWW,
  'media/main.js': WWW,
  'rateLimiter/lib/attemptLog.js': DATA,
  'rateLimiter/lib/stateStore.js': DATA,
  'sentinel/lib/census.js': DATA,
  'sentinel/lib/rulesFileEditor.js': DATA,
  'sentinel/lib/sentinelLog.js': DATA,
  'sentinel/main.js': DATA,
  'seo/lib/robotsTxtGenerator.js': WWW,
  'seo/lib/sitemapGenerator.js': WWW,
  'urlRedirect/lib/hitCounter.js': DATA,
};

// ── The tests ────────────────────────────────────────────────────────────────

/** Throws with the full list: `expect` would show only the first difference. */
function failWith(title, offenders, advice) {
  if (offenders.length === 0) return;
  throw new Error(`${title}\n\n${offenders.map((o) => `  ${o}`).join('\n')}\n\n${advice}`);
}

describe('plugin data census', () => {
  test('the scan sees the plugins (an empty census is always green)', () => {
    expect(pluginNames.length).toBeGreaterThan(20);
    expect(files.length).toBeGreaterThan(60);
    expect(LIVE_NAMES).toEqual(expect.arrayContaining(['pluginConfig.json5', 'userAccount.json5', 'seoPages.json5']));
  });

  test('no live file is reached with a path built by hand', () => {
    const offenders = [];
    for (const { rel, lines } of files) {
      if (rel in PATH_EXEMPTIONS) continue;
      for (const { text, line } of lines) {
        for (const m of text.matchAll(/path\.(?:join|resolve)\((.*)$/g)) {
          const name = LIVE_NAMES.find((n) => new RegExp(`['"\`]([^'"\`]*/)?${n.replace('.', '\\.')}['"\`]`).test(m[1]));
          if (!name) continue;
          // First argument, respecting nested parentheses.
          let depth = 0;
          let end = 0;
          for (; end < m[1].length; end += 1) {
            if (m[1][end] === '(') depth += 1;
            else if (m[1][end] === ')') depth -= 1;
            else if (m[1][end] === ',' && depth === 0) break;
          }
          if (!ASKED_TO_THE_CORE.test(m[1].slice(0, end).trim())) offenders.push(`plugins/${rel}:${line}  ${text.trim()}`);
        }
      }
    }
    // Phase 3 removes these: the variable holds the folder of the MANAGED service.
    const managed = /^plugins\/admin(Analytics|Sentinel|Seo)\//;
    failWith('Live files reached with a path built by hand:', offenders.filter((o) => !managed.test(o)),
      'Ask the core: path.join(getPluginDataFolder(pathPluginFolder), \'file.json5\').\n'
      + 'See core/pluginDataFolder.js, or declare it in PATH_EXEMPTIONS with its reason.');
  });

  test('no plugin reaches into the folder of another one', () => {
    const now = foreignAccesses().filter((a) => !(a.split(' → ')[0] in ACCESS_EXEMPTIONS));
    failWith('Plugins that touch the files of another plugin:', now.filter((a) => !TEMPORARY_ACCESS.includes(a)),
      'Use a function offered by the owner (getSharedObject), rule 5 of plugin-data-folder.it.md.');
    // A temporary exemption that no longer applies must go, or the list never ends.
    expect(TEMPORARY_ACCESS.filter((a) => !now.includes(a))).toEqual([]);
  });

  test('a save through the owner is always awaited', () => {
    // `save()` returns a promise: without `await` the answer leaves before the write, and
    // a refused value is reported as saved. tests/unit/sharedAsyncCensus.test.js cannot
    // see it, because the function lives inside the store.
    const offenders = files.flatMap(({ rel, lines }) => lines
      .filter(({ text }) => /(configStore|serviceConfig\(\)|[cC]onfig)\.save\(/.test(text) && !/\b(await|return)\b/.test(text))
      .map(({ text, line }) => `plugins/${rel}:${line}  ${text.trim()}`));
    failWith('Saves that nobody waits for:', offenders, 'Put `await` (or `return`) in front of the call.');
  });

  test('every file that writes to disk is declared with its destination', () => {
    const writing = files.filter(({ lines }) => lines.some(({ text }) => WRITES.test(text))).map((f) => f.rel);
    failWith('Files that write to disk and are not declared:', writing.filter((rel) => !(rel in WRITERS)).map((rel) => `plugins/${rel}`),
      'Add them to WRITERS with their destination. If it is not the data folder of the plugin,\n'
      + 'it needs an approved exception (plugin-data-folder.it.md → Eccezioni approvate).');
    expect(Object.keys(WRITERS).filter((rel) => !writing.includes(rel))).toEqual([]);
  });
});
