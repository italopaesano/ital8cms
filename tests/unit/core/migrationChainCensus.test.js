/**
 * Every package that declares migrations declares ALL of them.
 *
 * The runner applies a chain only if it covers the whole jump. One missing step and the
 * boot discards the chain, the additive merge brings the live file to the last version all
 * the same, and what had to be renamed or removed stays there for good, with no warning
 * from the second start on. It is how whoever updated from a published version lost the
 * migration of dbApi: its first bump « needed nothing », so nobody declared it.
 *
 * sentinel and adminSentinel have a test of their own for this. It protects those two.
 * → docs/decisions/config-migrations.it.md, §4
 */

'use strict';

const fs = require('fs');
const path = require('path');
const loadJson5 = require('../../../core/loadJson5');
const { MIGRATIONS_INDEX, _validateIndex, collectTargets } = require('../../../core/migrationRunner');

const ROOT = path.join(__dirname, '../../..');

/** Chains that do not start from version 1: from which one, and why it is right. */
const LATE_STARTS = {
  'plugins/adminAccessControl': [3, 'v1 and v2 (until 0.0.1-beta.5) differ by additions only, and the merge of the boot makes them at once: a declared step would hold back, until somebody runs the command, the rules that close the server pages to role 1'],
  'plugins/exampleComplete': [2, 'an example, shipped off: only 0.0.1-beta-1 had v1, and v2 added one key'],
};

const chains = collectTargets(ROOT)
  .map((target) => ({ target, index: path.join(target.migrationsDir, MIGRATIONS_INDEX) }))
  .filter(({ index }) => fs.existsSync(index))
  .map(({ target, index }) => ({
    label: target.label,
    current: loadJson5(target.defaultPath).schemaVersion,
    ..._validateIndex(loadJson5(index), target),
  }));

test('the scan sees the chains (an empty census is always green)', () => {
  expect(chains.map(({ label }) => label)).toEqual(expect.arrayContaining(['plugins/dbApi', 'plugins/sentinel', 'core/adminConfig']));
  expect(chains.length).toBeGreaterThanOrEqual(9);
});

test('every chain goes from the first version to the current one, without holes', () => {
  const problems = chains.flatMap(({ label, current, steps, errors }) => {
    const [first] = LATE_STARTS[label] || [1];
    const expected = Array.from({ length: current - first }, (_, i) => `${first + i}→${first + i + 1}`);
    const declared = steps.map(({ from, to }) => `${from}→${to}`);
    const missing = expected.filter((jump) => !declared.includes(jump));
    const extra = declared.filter((jump) => !expected.includes(jump));
    return [...errors, ...missing.map((jump) => `step ${jump} is not declared`), ...extra.map((jump) => `step ${jump} does not belong to a chain from v${first} to v${current}`)]
      .map((text) => `  ${label}: ${text}`);
  });
  if (problems.length > 0) {
    throw new Error(`Chains that the boot would discard:\n\n${problems.join('\n')}\n\n`
      + 'Declare the step in migrations/migrations.json5, also when it does nothing of its own\n'
      + '(automatic: true, no script), or the version from which the chain starts, in LATE_STARTS.');
  }
});

test('no late start has become useless', () => {
  const starts = Object.fromEntries(chains.map(({ label, steps }) => [label, steps[0].from]));
  expect(Object.fromEntries(Object.keys(LATE_STARTS).map((label) => [label, starts[label]]))).toEqual(
    Object.fromEntries(Object.entries(LATE_STARTS).map(([label, [from]]) => [label, from])));
});
