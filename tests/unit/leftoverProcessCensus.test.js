/**
 * Census: a test that starts a process closes it even when it fails.
 *
 * A failed assertion leaves the test on the spot, and whatever was written after it never
 * runs. singleProcessLock.test.js killed its process there: nine of them were found alive
 * on the machine that also serves a site, days after the tests that had started them. So a
 * process is closed in `afterEach` or `afterAll`, which run in any case.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const STARTS = /\b(spawn|fork|startTrialSite)\(/;
const CLOSES = /\b\w*(kill|stop)\w*\b/i; // proc.kill(), run.stop(), stopServer(), stopTrialSites

const EXEMPTIONS = {
  'tests/unit/core/relocatePluginData.test.js': 'its processes move some files and end by themselves, or kill themselves half way',
};

const withoutComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '');

/** What is inside the hooks: from `afterEach(` to the end of the call, at the same indentation. */
const hooksOf = (code) => [...code.matchAll(/^( *)after(?:Each|All)\((?:.*\);$|[\s\S]*?^\1\}.*\);$)/gm)].map(([text]) => text).join('\n');

const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '*.test.js'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n').filter((rel) => rel && !rel.startsWith('tests/unit/leftoverProcessCensus') && fs.existsSync(path.join(ROOT, rel)))
  .map((rel) => ({ rel, code: withoutComments(fs.readFileSync(path.join(ROOT, rel), 'utf8')) }))
  .filter(({ code }) => STARTS.test(code));

test('the scan sees the tests that start a process (an empty census is always green)', () => {
  expect(files.length).toBeGreaterThan(25);
  expect(files.map(({ rel }) => rel)).toEqual(expect.arrayContaining(['tests/unit/core/singleProcessLock.test.js', 'tests/integration/pluginRelocation.test.js']));
});

test('whoever starts a process closes it in afterEach or afterAll', () => {
  const careless = files.filter(({ code }) => !CLOSES.test(hooksOf(code))).map(({ rel }) => rel);
  const found = careless.filter((rel) => !(rel in EXEMPTIONS));
  const unneeded = Object.keys(EXEMPTIONS).filter((rel) => !careless.includes(rel));
  if (found.length > 0) {
    throw new Error(`Tests that leave a process running if they fail:\n\n${found.map((rel) => `  ${rel}`).join('\n')}\n\n`
      + 'Keep the processes in a list and kill them in afterEach, as tests/unit/core/singleProcessLock.test.js\n'
      + 'does; for a whole site, afterEach(stopTrialSites) of tests/integration/trialSite.js.');
  }
  if (unneeded.length > 0) throw new Error(`Exemptions nobody needs any more: ${unneeded.join(', ')}`);
});
