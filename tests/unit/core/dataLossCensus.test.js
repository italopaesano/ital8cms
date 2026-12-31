/**
 * Census: what happens to the data of a file that cannot be read, or was left half written.
 *
 * Two defects, found together, that every new file can bring back:
 *
 *   1. "I cannot read it" taken for "it is empty". The file is then written again from
 *      scratch: one missing quote, and of 500 installations — or 20 emails waiting to be
 *      sent — one was left. Every data file the code writes WHOLE is listed here with what
 *      becomes of it; a new one is red until somebody has decided.
 *   2. A line added after one left half written: both are lost. Whoever adds lines to a
 *      file closes the last one first (`endBrokenLine`, core/jsonlLog.js).
 *
 * The configurations are not here: they are saved by core/configStore.js, which makes a
 * copy first, or by the functions that change one key and refuse a file they cannot read.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..', '..');

// Comments become spaces: line numbers stay those of the file.
const blank = (text) => text.replace(/[^\n]/g, ' ');
const withoutComments = (source) => source
  .replace(/\/\*[\s\S]*?\*\//g, blank)
  .replace(/(^|\s)\/\/.*$/gm, blank);

// The code that runs on a site. A file not yet committed counts too.
const NOT_THE_SITE = /(^|\/)(tests|testHelpers|node_modules|webPages|adminWebSections|migrations|themeResources)\//;
const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'core', 'plugins', 'scripts', 'bin', 'index.js'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n').filter((rel) => rel.endsWith('.js') && !NOT_THE_SITE.test(rel) && fs.existsSync(path.join(ROOT, rel)))
  .map((rel) => ({ rel, code: withoutComments(fs.readFileSync(path.join(ROOT, rel), 'utf8')) }));

const lineOf = (code, index) => code.slice(0, index).split('\n').length;

// ── 1. Files written whole ───────────────────────────────────────────────────

// Not data written by the site: configurations (they have a `.default`), what describes a
// package, and the indexes of the migrations, all of them shipped.
const configs = execFileSync('git', ['ls-files', '*.default.json5'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n').filter(Boolean).map((rel) => path.basename(rel).replace('.default.json5', '.json5'));
const SHIPPED = ['pluginDescription.json5', 'themeDescription.json5', 'migrations.json5', 'dbSchemaMigrations.json5'];

/** Name → where it is written in the code. `ruleHits${suffix}.json5` is `ruleHits.json5`. */
function dataFiles() {
  const found = new Map();
  for (const { rel, code } of files) {
    for (const m of code.matchAll(/['"`/]([A-Za-z][\w-]*)(?:\$\{[^`]*\})?\.json5['"`]/g)) {
      const name = `${m[1]}.json5`;
      if (!configs.includes(name) && !SHIPPED.includes(name)) found.set(name, `${rel}:${lineOf(code, m.index)}`);
    }
  }
  return found;
}

const KEPT = 'set aside whole';
const WHEN_UNREADABLE = {
  // tests/unit/mailer/mailQueue.test.js damages it in four ways
  'mailerQueue.json5': KEPT,

  'mailerFakeOutbox.json5': 'starts again: emails that nobody sent, of a site under development',
  'closedSessions.json5': 'starts again, and the log says so: what it held was worth 24 hours at most',
  'activeBlocks.json5': 'starts again: blocks expire by themselves, and the attempts are in attempts.jsonl',
  'redirectHitCount.json5': 'starts again: a count of visits, not a decision of anybody',
  'fingerprintCensus.json5': 'starts again: rebuilt by the traffic, and the events are in sentinel-*.jsonl',
  'outcomeCensus.json5': 'starts again: rebuilt by the traffic, and the events are in sentinel-*.jsonl',
  'ruleHits.json5': 'starts again: rebuilt by the traffic, and the events are in sentinel-*.jsonl',
  'state.json5': 'the prudent state, the reserved area closed: core/cliBridge/stateFile.js',
  'manifest.json5': 'made again from the original image',
  'initState.json5': 'what the wizard did last time: it asks again',
  'moves.json5': 'written once for every run in a folder of its own, never written over',
};

// ── 2. Files that grow by lines ──────────────────────────────────────────────

const APPENDS = /\bappendFile(?:Sync)?\(/g;
const APPEND_EXEMPTIONS = {
  'scripts/lib/logger.js': 'text for a person, not entries that a program reads one by one',
};

/** Where lines are added without having closed the last one just before. */
function careless() {
  return files.flatMap(({ rel, code }) => [...code.matchAll(APPENDS)]
    .filter((m) => !/^[^,()]+,\s*'\\n'\)/.test(code.slice(m.index + m[0].length))) // that IS the closing
    .filter((m) => !/\bendBrokenLine(\.sync)?\(/.test(code.slice(0, m.index).split('\n').slice(-6).join('\n')))
    .map((m) => ({ rel, line: lineOf(code, m.index) })));
}

// ── The tests ────────────────────────────────────────────────────────────────

/** Throws with the whole list: `toEqual([])` would show a few lines of it. */
function expectNone(title, list, advice) {
  if (list.length > 0) throw new Error(`${title}\n\n${list.map((l) => `  ${l}`).join('\n')}\n\n${advice}`);
}

describe('data that a damaged file must not take with it', () => {
  test('the scan sees the code (an empty census is always green)', () => {
    expect(files.length).toBeGreaterThan(120);
    expect([...dataFiles().keys()]).toEqual(expect.arrayContaining(['mailerQueue.json5', 'ruleHits.json5', 'closedSessions.json5']));
    expect(files.filter(({ code }) => /\bendBrokenLine(\.sync)?\(/.test(code)).map(({ rel }) => rel)).toEqual(expect.arrayContaining([
      'core/jsonlLog.js', 'plugins/analytics/lib/fileManager.js', 'plugins/rateLimiter/lib/attemptLog.js', 'plugins/sentinel/lib/sentinelLog.js',
    ]));
  });

  test('for every data file somebody has decided what happens when it cannot be read', () => {
    const found = dataFiles();
    expectNone('Data files nobody has decided about:', [...found].filter(([name]) => !(name in WHEN_UNREADABLE)).map(([name, where]) => `${name}  (${where})`),
      'Damage the file by hand and see what is left after the next write. If something that\n'
      + 'cannot be rebuilt is lost: setAside() of core/safeConfigWrite.js before starting again,\n'
      + 'or core/jsonlLog.js if it only grows. Then declare it in WHEN_UNREADABLE.');
    expectNone('Declared, but no longer in the code:', Object.keys(WHEN_UNREADABLE).filter((name) => !found.has(name)), 'Remove them from WHEN_UNREADABLE.');
  });

  test('whoever is declared as setting its file aside really does', () => {
    const found = dataFiles();
    expectNone('Declared as set aside, and written over:', Object.keys(WHEN_UNREADABLE)
      .filter((name) => WHEN_UNREADABLE[name] === KEPT)
      .filter((name) => !/\bsetAside\(/.test(files.find(({ rel }) => found.get(name).startsWith(`${rel}:`)).code)),
    'Call setAside() of core/safeConfigWrite.js where the reading fails.');
  });

  test('whoever adds lines to a file closes the last one first', () => {
    const found = careless();
    expectNone('Lines added after one that could be left open:', found.filter(({ rel }) => !(rel in APPEND_EXEMPTIONS)).map(({ rel, line }) => `${rel}:${line}`),
      'Call `await endBrokenLine(file)`, or `endBrokenLine.sync(file)`, just before; for a\n'
      + 'register with a few entries a day, use createJsonlLog(). Both in core/jsonlLog.js.');
    expectNone('Exemptions nobody needs any more:', Object.keys(APPEND_EXEMPTIONS).filter((rel) => !found.some((f) => f.rel === rel)), 'Remove them.');
  });
});
