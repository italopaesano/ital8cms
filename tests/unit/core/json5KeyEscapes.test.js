/**
 * A key is a string, and some of ours need escapes: an access rule is keyed by its pattern,
 * and `regex:^/user/\d+$` has a backslash. Every function that writes, finds, renames or
 * removes a key must agree on the same name, whatever characters it has.
 *
 * Until v4.0.4 the name went into the file as it was: `\d` came back as `d`, so the rule
 * was another one, and the function said so only after having written it.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const editJson5 = require('../../../core/editJson5');
const loadJson5 = require('../../../core/loadJson5');
const removeJson5Key = require('../../../core/removeJson5Key');
const renameJson5Key = require('../../../core/renameJson5Key');
const setJson5Key = require('../../../core/setJson5Key');

const KEYS = ['regex:^/user/\\d+$', 'with "double" quotes', "with 'single' quotes", 'back\\slash', 'tab\there', '/perché/**', 'line\nbreak', '\\'];
const SOURCE = `// header
{
  // before the rules
  "rules": {
    "first": 1, // mine
  },
}
`;

let dir;
let file;
beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'json5keys-'));
  file = path.join(dir, 'x.json5');
  fs.writeFileSync(file, SOURCE);
});
afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const rules = () => loadJson5(file).rules;

describe.each(KEYS)('a key written %j', (key) => {
  test('goes in, is found again, changes, is renamed and goes away', async () => {
    expect((await setJson5Key(file, ['rules', key], { auth: true })).action).toBe('inserted');
    expect(rules()).toEqual({ first: 1, [key]: { auth: true } });

    expect((await setJson5Key(file, ['rules', key], { auth: false })).action).toBe('updated');
    await editJson5(file, ['rules', key, 'auth'], 7);
    expect(rules()).toEqual({ first: 1, [key]: { auth: 7 } });

    await renameJson5Key(file, ['rules', key], `${key}!`);
    expect(rules()).toEqual({ first: 1, [`${key}!`]: { auth: 7 } });

    await removeJson5Key(file, ['rules', `${key}!`]);
    expect(rules()).toEqual({ first: 1 });
    expect(fs.readFileSync(file, 'utf8')).toContain('"first": 1, // mine');
  });

  test('survives when the object around it is replaced key by key', async () => {
    await editJson5(file, 'rules', { first: 1, [key]: 2, other: 3 });
    expect(rules()).toEqual({ first: 1, [key]: 2, other: 3 });
    await editJson5(file, 'rules', { first: 1, [key]: { deep: [1] } });
    expect(rules()).toEqual({ first: 1, [key]: { deep: [1] } });
    expect(fs.readFileSync(file, 'utf8')).toContain('// mine');
  });
});

test('a key written with an escape by hand is the same key', async () => {
  fs.writeFileSync(file, '{ rules: { "regex:\\\\d": 1, \'it\\\'s\': 2, "\\u0061b": 3 } }');
  await editJson5(file, ['rules', 'regex:\\d'], 10);
  await editJson5(file, ['rules', "it's"], 20);
  await removeJson5Key(file, ['rules', 'ab']);
  expect(rules()).toEqual({ 'regex:\\d': 10, "it's": 20 });
});
