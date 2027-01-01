/**
 * Census: who touches the live files of the plugins, and where.
 *
 * The standard (docs/decisions/plugin-data-folder.it.md) is a rule about a FAMILY —
 * every plugin, every path — so its safeguard is a census, not a test of one case.
 * It turns red when a NEW member appears that nobody has classified, and names it:
 *
 *   1. a live file named anywhere but beside a folder asked to core/pluginDataFolder.js
 *      — reads included, because a forgotten read finds an old copy, or nothing, and
 *      says nothing;
 *   2. a plugin that reaches into the folder of ANOTHER plugin (rule 5);
 *   3. a file that writes to disk and is not declared here with its destination;
 *   4. a document that sends its reader to the old place.
 *
 * An exemption is a decision with its reason beside it, and one that nobody needs any
 * more is an error too: it would hide the next case.
 *
 * What a reading of the sources cannot tell is whether a variable called `dataFolder`
 * really holds that folder. tests/integration/pluginDataFolder.test.js answers by
 * running a site and watching which files it touches.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..', '..');
const PLUGINS = path.join(ROOT, 'plugins');

// `migrations/` gets the live folder from the runner (ctx.packageDir); the client-side
// code and the tests do not run in the server.
const SKIP_DIRS = new Set(['node_modules', 'tests', 'migrations', 'adminWebSections', 'webPages', 'data', 'backups']);

// The plugins of the project: a third-party one installed here answers for itself.
const pluginNames = execFileSync('git', ['ls-files', 'plugins'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n').map((f) => /^plugins\/([^/]+)\/main\.js$/.exec(f)?.[1]).filter(Boolean);

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : sourceFiles(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
}

// Comments become spaces: positions and line numbers stay those of the file.
const blank = (text) => text.replace(/[^\n]/g, ' ');
const withoutComments = (source) => source
  .replace(/\/\*[\s\S]*?\*\//g, blank)
  .replace(/(^|\s)\/\/.*$/gm, blank);

const files = pluginNames.flatMap((name) => sourceFiles(path.join(PLUGINS, name)).map((full) => {
  const code = withoutComments(fs.readFileSync(full, 'utf8'));
  return { plugin: name, rel: path.relative(PLUGINS, full), code, lines: code.split('\n') };
}));

/** `{ rel, line, text }` for a position in the code of a file. */
function locate({ rel, code, lines }, index) {
  const line = code.slice(0, index).split('\n').length;
  return { rel, line, text: lines[line - 1].trim() };
}

/** The arguments of a call, given the position after its `(`: [{ text, start, end }]. */
function argumentsOf(code, start) {
  const args = [];
  let depth = 0;
  let quote = null;
  let from = start;
  for (let i = start; i < code.length; i += 1) {
    const c = code[i];
    if (quote) {
      if (c === '\\') i += 1;
      else if (c === quote) quote = null;
    } else if (`'"\``.includes(c)) quote = c;
    else if ('([{'.includes(c)) depth += 1;
    else if (depth === 0 && (c === ',' || c === ')')) {
      args.push({ text: code.slice(from, i).trim(), start: from, end: i });
      if (c === ')') return args;
      from = i + 1;
    } else if (')]}'.includes(c)) depth -= 1;
  }
  return args;
}

// ── What a live file is ──────────────────────────────────────────────────────

// Configs: whatever has a `.default` beside it. Derived, so a new one is included.
const liveConfigs = pluginNames.flatMap((name) => fs.readdirSync(path.join(PLUGINS, name))
  .filter((f) => f.endsWith('.default.json5')).map((f) => f.replace('.default.json5', '.json5')));

// Data written by the plugins under a fixed name.
const DATA_NAMES = [
  'backups', 'state', 'logs', 'redirectHitCount.json5', 'mailerQueue.json5', 'mailerLog.json5',
  'mailerLog.jsonl', 'mailerFakeOutbox.json5', 'pluginInstallLog.json5', 'pluginInstallLog.jsonl',
  'themeInstallLog.json5', 'themeInstallLog.jsonl', 'closedSessions.json5',
];

const LIVE_NAMES = [...new Set([...liveConfigs, ...DATA_NAMES])];
const NAMES_A_LIVE_FILE = new RegExp(`(^|[/}])(${LIVE_NAMES.map((n) => n.replace('.', '\\.')).join('|')})($|/)`);

// ── 1. A live file is named only beside the folder that holds it ─────────────

// The folder comes from the core: called on the spot, or kept in a variable that
// says what it is.
const ASKED_TO_THE_CORE = /^(getPluginDataFolder(\.ensure)?\(|(this\._?)?dataFolder$)/;

const PATH_EXEMPTIONS = {
  'admin/systemSettings.js': '`backups/systemSettings` is in the project root: copies of the core configs, not of a plugin',
};

function liveFilesNamedElsewhere() {
  return files.flatMap((file) => {
    // Where a name is allowed: the arguments after the folder, in a path.join().
    const allowed = [];
    for (const m of file.code.matchAll(/path\.(?:join|resolve)\(/g)) {
      const [folder, ...rest] = argumentsOf(file.code, m.index + m[0].length);
      if (rest.length && ASKED_TO_THE_CORE.test(folder.text)) allowed.push([rest[0].start, rest[rest.length - 1].end]);
    }
    return [...file.code.matchAll(/(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g)]
      .filter((m) => NAMES_A_LIVE_FILE.test(m[2]))
      .filter((m) => m[2].includes('..') || !(
        allowed.some(([from, to]) => m.index >= from && m.index < to)
        || /\bfile:\s*$/.test(file.code.slice(0, m.index)) // an entry of a configStore
      ))
      .map((m) => locate(file, m.index));
  });
}

/** Variables that promise the data folder and are given something else. */
function falseDataFolders() {
  return files.flatMap((file) => [...file.code.matchAll(/\b_?dataFolder\s*=\s*(?!=)([^;\n]+)/g)]
    .filter((m) => !/^(getPluginDataFolder(\.ensure)?\(|resolveDataDir\(|null\b)/.test(m[1]))
    .map((m) => locate(file, m.index)));
}

// ── 2. Into the folder of another plugin ─────────────────────────────────────

const ACCESS_EXEMPTIONS = {
  'admin/pluginsManagment.js': 'its job is to activate and configure plugins (approved exception, D4)',
  'admin/pluginsInstall.js': 'checks the config of the plugin it has just installed (approved exception, D4)',
  'dbApi/main.js': 'reads `dbEngines` from the config of the plugin that asks it for a database (approved exception)',
};

// How a plugin calls its own code folder.
const OWN_FOLDER = /^(__dirname|path\.join\(__dirname, '\.\.'\)|(this\.|module\.exports\.)?(pathPluginFolder|pluginFolder|pluginFolderRef|folder)|ADMIN_PLUGIN_DIR)$/;

function foreignAccesses() {
  return files.flatMap((file) => {
    const { code, plugin } = file;
    const found = [];

    // The folder of whatever getPlugin() returns, taken on the spot or through a variable.
    for (const m of code.matchAll(/\bgetPlugin\(/g)) {
      const before = code.slice(code.lastIndexOf('\n', m.index) + 1, m.index);
      const args = argumentsOf(code, m.index + m[0].length);
      if (args.length === 0 || args[0].text === `'${plugin}'`) continue;
      const after = code.slice(args[args.length - 1].end + 1);
      const variable = /(\w+)\s*=[^=]*$/.exec(before)?.[1];
      if (/^\s*(\?\.|\.)\s*pathPluginFolder\b/.test(after)
        || /\{[^}]*\bpathPluginFolder\b[^}]*\}\s*=[^=]*$/.test(before)
        || (variable && new RegExp(`\\b${variable}\\s*(\\?\\.|\\.)\\s*pathPluginFolder\\b`).test(code))) found.push(m.index);
    }

    // A path that walks out of its own folder. `require('../../other/lib/x')` is code,
    // and stays legitimate.
    for (const other of pluginNames.filter((n) => n !== plugin)) {
      const walks = new RegExp(`(['"\`/]\\.\\./${other}(['"\`/])|['"\`]\\.\\.['"\`]\\s*,\\s*['"\`]${other}['"\`]|(plugins|data)/${other}/|['"\`](plugins|data)['"\`]\\s*,\\s*['"\`]${other}['"\`])`, 'g');
      for (const m of code.matchAll(walks)) {
        if (!/\brequire\([^)]*$/.test(code.slice(Math.max(0, m.index - 80), m.index + 1))) found.push(m.index);
      }
    }

    // Asking the core where the files of SOMEBODY ELSE are.
    for (const m of code.matchAll(/\bgetPluginDataFolder(\.\w+)?\(/g)) {
      const [folder] = argumentsOf(code, m.index + m[0].length);
      if (!folder || !OWN_FOLDER.test(folder.text)) found.push(m.index);
    }

    return found.map((index) => locate(file, index));
  });
}

// ── 3. Who writes, and where ─────────────────────────────────────────────────

const WRITES = /\b(writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|rename|renameSync|mkdir|mkdirSync|unlink|unlinkSync|rm|rmSync|copyFile|copyFileSync|symlink|symlinkSync|cpSync|saveJson5|editJson5|setJson5Key|removeJson5Key|renameJson5Key|updateJson5Serialized|writeJson5Serialized|writeAtomic|saveAtomic|setAside|createJsonlLog|backup|diskStorage)\s*\(/;

const DATA = 'its own data folder';
const WWW = 'approved exception: /www, content of the site';

const WRITERS = {
  'admin/pagesManagment.js': WWW,
  'admin/pluginsInstall.js': 'approved exception: plugins/, plus its own log',
  'admin/pluginsManagment.js': 'approved exception: the pluginConfig of any plugin (D4)',
  'admin/systemSettings.js': 'approved exception: ital8Config.json5 and backups/',
  'admin/themesInstall.js': 'approved exception: themes/, plus its own log',
  'admin/themesManagment.js': 'approved exception: ital8Config.json5',
  'adminAccessControl/lib/accessManager.js': DATA,
  'adminBootstrapNavbar/lib/navbarFileManager.js': `${WWW}; the soft-deleted copies go to its data folder`,
  'adminBootstrapNavbar/main.js': WWW,
  'adminMedia/lib/mediaManager.js': WWW,
  'adminMedia/lib/variantGenerator.js': WWW,
  'adminMedia/main.js': WWW,
  'adminUsers/lib/closedSessions.js': DATA,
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
  'sentinel/lib/ruleHitCounter.js': DATA,
  'sentinel/lib/rulesFileEditor.js': DATA,
  'sentinel/lib/sentinelLog.js': DATA,
  'sentinel/main.js': DATA,
  'seo/lib/robotsTxtGenerator.js': WWW,
  'seo/lib/sitemapGenerator.js': WWW,
  'urlRedirect/lib/hitCounter.js': DATA,
};

// ── 4. Where the documents send their reader ─────────────────────────────────

// Those that tell how things were, or went.
const HISTORY = /^((CHANGELOG|REVIEW|TODO)\.md$|docs\/(archive|decisions)\/)/;

const DOC_EXEMPTIONS = {
  'docs/cli-control-plane.it.md': 'compares the two copies of a configuration, one in each place',
};

function oldPlacesInDocuments() {
  const oldPlace = new RegExp(`plugins/[\\w<>{}*]+/(${[...LIVE_NAMES, 'data'].map((n) => n.replace('.', '\\.')).join('|')})(?![\\w.])`);
  return execFileSync('git', ['ls-files', '*.md', '*.ejs', '*.default.json5'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((rel) => rel && !HISTORY.test(rel))
    .flatMap((rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n').map((text, i) => ({ rel, line: i + 1, text: text.trim() })))
    .filter(({ text }) => oldPlace.test(text));
}

// ── The tests ────────────────────────────────────────────────────────────────

/**
 * Throws with the full list — `expect` would show only the first difference — of what is
 * not declared, and of what is declared and no longer needed.
 */
function judge(title, found, declared, advice, base = 'plugins/') {
  const problems = found.filter(({ rel }) => !(rel in declared))
    .map(({ rel, line, text }) => (line ? `  ${base}${rel}:${line}  ${text}` : `  ${base}${rel}`));
  const unneeded = Object.keys(declared).filter((rel) => !found.some((f) => f.rel === rel))
    .map((rel) => `  ${base}${rel}  declared here, but there is nothing to declare: remove it`);
  if (problems.length + unneeded.length > 0) throw new Error(`${title}\n\n${[...problems, ...unneeded].join('\n')}\n\n${advice}`);
}

describe('plugin data census', () => {
  test('the scan sees the plugins (an empty census is always green)', () => {
    expect(pluginNames.length).toBeGreaterThan(20);
    expect(files.length).toBeGreaterThan(60);
    expect(LIVE_NAMES).toEqual(expect.arrayContaining(['pluginConfig.json5', 'userAccount.json5', 'seoPages.json5']));
  });

  test('every plugin of the project follows the standard', () => {
    const { usesDataFolder } = require('../../../core/pluginDataFolder');
    judge('Plugins that keep their files among their code:', pluginNames.filter((name) => !usesDataFolder(path.join(PLUGINS, name))).map((name) => ({ rel: name })), {},
      'Add "usesDataFolder": true to their pluginDescription.json5, and ask the core where\n'
      + 'their files are (core/pluginDataFolder.js).');
  });

  test('a live file is named only beside the folder given by the core', () => {
    judge('Live files reached without asking the core where they are:', liveFilesNamedElsewhere(), PATH_EXEMPTIONS,
      'Write path.join(getPluginDataFolder(pathPluginFolder), \'file.json5\') on the spot.\n'
      + 'See core/pluginDataFolder.js, or declare the file in PATH_EXEMPTIONS with its reason.');
  });

  test('a variable called dataFolder holds what the core answered', () => {
    judge('Variables that promise the data folder and hold something else:', falseDataFolders(), {},
      'Assign them getPluginDataFolder(pathPluginFolder).');
  });

  test('no plugin reaches into the folder of another one', () => {
    judge('Plugins that touch the files of another plugin:', foreignAccesses(), ACCESS_EXEMPTIONS,
      'Use a function offered by the owner (getSharedObject), rule 5 of plugin-data-folder.it.md.');
  });

  test('a save through the owner is always awaited', () => {
    // `save()` returns a promise: without `await` the answer leaves before the write, and
    // a refused value is reported as saved. tests/unit/sharedAsyncCensus.test.js cannot
    // see it, because the function lives inside the store.
    const offenders = files.flatMap(({ rel, lines }) => lines.map((text, i) => ({ rel, line: i + 1, text: text.trim() })))
      .filter(({ text }) => /([sS]tore|serviceConfig\(\)|[cC]onfig)\.save\(/.test(text) && !/\b(await|return)\b/.test(text));
    judge('Saves that nobody waits for:', offenders, {}, 'Put `await` (or `return`) in front of the call.');
  });

  test('every file that writes to disk is declared with its destination', () => {
    judge('Files that write to disk and are not declared:', files.filter(({ code }) => WRITES.test(code)).map(({ rel }) => ({ rel })), WRITERS,
      'Add them to WRITERS with their destination. If it is not the data folder of the plugin,\n'
      + 'it needs an approved exception (plugin-data-folder.it.md → Eccezioni approvate).');
  });

  test('no document sends its reader to the old place', () => {
    // Whoever edits a live file there creates a second copy, and two different copies of a
    // configuration stop that plugin at the next boot.
    judge('Documents that place live files among the code:', oldPlacesInDocuments(), DOC_EXEMPTIONS,
      'The live files of a plugin are in data/<plugin>/. In plugins/<plugin>/ there is the\n'
      + '`.default.json5`, which is the file of the project, not the one of the site.', '');
  });
});
