/**
 * A page has more than one name: `/area/` is `/area/index.ejs`, and with hideExtension
 * `/x` is `/x.ejs`. A rule on one name is a rule on the page. And the other way round:
 * a rule must not reach a page that only looks alike.
 */

'use strict';

const AccessManager = require('../../../plugins/adminAccessControl/lib/accessManager');
const PatternMatcher = require('../../../core/patternMatcher');
const { resolvePathZones, resolveRuleset } = require('../../../core/pathZoneResolver');

const OPEN = { requiresAuth: false, allowedRoles: [] };
const LOGIN = { requiresAuth: true, allowedRoles: [] };
const ROOT = { requiresAuth: true, allowedRoles: [0] };
const HIDDEN = { hideExtension: { wwwPath: { enabled: true, ext: '.ejs' } } };

const manager = Object.assign(Object.create(AccessManager.prototype), { patternMatcher: new PatternMatcher() });

/** Who gets in: 'all', 'logged' (any user), 'root' or 'nobody'. */
function whoOpens(url, rules, { conf = {}, policy = 'allow' } = {}) {
  const pathZones = resolvePathZones({ indexFiles: { wwwPath: ['index.ejs'], pluginPagesPrefix: ['index.ejs'], adminPrefix: ['index.ejs'] }, ...conf });
  const resolved = resolveRuleset(rules, pathZones);
  expect(resolved.problems).toEqual([]);
  const context = { rules: resolved.rules, pathZones, defaultPolicy: { action: policy, redirectOnDenied: '/login' } };
  const opens = (user) => manager.checkAccess(url, user, context).allowed;
  if (opens(null)) return 'all';
  if (opens({ roleIds: [2] })) return 'logged';
  return opens({ roleIds: [0] }) ? 'root' : 'nobody';
}

test.each([
  // a folder and its index file are one page, whichever the rule names
  ['/area/', { '/area/index.ejs': ROOT }, 'root'],
  ['/area/index.ejs', { '/area/': ROOT }, 'root'],
  ['/area/', { '/area/*.ejs': ROOT }, 'root'],
  ['/area/', { 'regex:/area/[a-z]+\\.ejs': ROOT }, 'root'],
  ['/', { '/index.ejs': ROOT }, 'root'],
  ['/index.ejs', { '/': ROOT }, 'root'],
  // ...also when the rule opens: it is the same page
  ['/area/', { '/area/**': ROOT, '/area/index.ejs': OPEN }, 'all'],
  ['/area/doc.txt', { '/area/**': ROOT, '/area/index.ejs': OPEN }, 'root'],
  // a rule with no final slash is meant for the folder, and can only add a protection
  ['/area/', { '/area': ROOT }, 'root'],
  ['/area/index.ejs', { '/area': ROOT }, 'root'],
  ['/area/doc.txt', { '/area': ROOT }, 'all'],
  ['/area/', { '/area': OPEN, '/area/**': ROOT }, 'root'],
  ['/area/', { '/area': ROOT, '/area/**': OPEN }, 'root'],
  // what is not the same page stays out
  ['/areale/', { '/area/**': ROOT, '/area': ROOT }, 'all'],
  ['/area/altro/', { '/area/*.ejs': ROOT, '/area/index.ejs': ROOT }, 'all'],
  ['/area/', { '/*': ROOT }, 'all'],
  // two rules of the same strength on two names of one page: the stricter one
  ['/area/', { '/area/': OPEN, '/area/index.ejs': ROOT }, 'root'],
  ['/area/', { '/area/': LOGIN, '/area/index.ejs': ROOT }, 'root'],
  ['/area/index.ejs', { '/area/': ROOT, '/area/index.ejs': LOGIN }, 'root'],
])('%s with %j: %s', (url, rules, expected) => {
  expect(whoOpens(url, rules)).toBe(expected);
});

test.each([
  ['/pagina', { '/pagina.ejs': ROOT }, 'root'],
  ['/pagina.ejs', { '/pagina': ROOT }, 'root'],
  ['/pagina', { '/*.ejs': ROOT }, 'root'],
  ['/pagina', { 'regex:/pag.*\\.ejs': ROOT }, 'root'],
  ['/pagina.ejs', { 'regex:/pagina': ROOT }, 'root'],
  ['/area/index', { '/area/': ROOT }, 'root'],
  ['/area/', { 'regex:.*\\.ejs': ROOT }, 'root'],
  // here `/area` is also the page area.ejs. Whoever writes it may mean the folder...
  ['/area/', { '/area': ROOT }, 'root'],
  ['/area/index', { '/area': ROOT }, 'root'],
  ['/area', { '/area': ROOT }, 'root'],
  ['/città/', { '/citt%C3%A0': ROOT }, 'root'],
  ['/area/doc.txt', { '/area': ROOT }, 'all'],
  // ...unless what is written says that it is the page
  ['/area/', { '/area.ejs': ROOT }, 'all'],
  ['/area/', { '/area': ROOT, '/area/': OPEN }, 'all'],
  ['/area/', { '/area': ROOT, '/area/index.ejs': LOGIN }, 'logged'],
  ['/area/', { '/area': ROOT, '/area/**': OPEN }, 'root'],
  ['/area', { '/area/**': ROOT }, 'all'],
  ['/area/', { '/area.ejs': OPEN, '/area/**': ROOT }, 'root'],
])('with the extension hidden, %s with %j: %s', (url, rules, expected) => {
  expect(whoOpens(url, rules, { conf: HIDDEN })).toBe(expected);
});

describe('patterns copied from the address bar', () => {
  test.each([
    ['/perché/x', { '/perch%C3%A9/**': ROOT }, 'root'],
    ['/perché/x', { '/perch%c3%a9/**': ROOT }, 'root'],
    ['/i miei file/x', { '/i%20miei%20file/*': ROOT }, 'root'],
    ['/perché no/x', { '/perché%20no/**': ROOT }, 'root'],
    ['/a[1]+(b)/x', { 'regex:/a%5B1%5D%2B%28b%29/.*': ROOT }, 'root'],
    ['/a1b/x', { 'regex:/a%5B1%5D%2B%28b%29/.*': ROOT }, 'all'],
    ['/città/x', { 'regex:/[A-Za-z0-9%]+/x': ROOT }, 'root'], // describes the encoded address, with no letter of it
    ['/50%/x', { '/50%/**': ROOT }, 'root'],
    ['/a*b/x', { '/a%2Ab/**': ROOT }, 'all'], // an encoded asterisk is not a wildcard
    ['/aXb/x', { '/a%2Ab/**': ROOT }, 'all'],
    ['/società/x', { ['/società/**'.normalize('NFD')]: ROOT }, 'root'],
  ])('%s with %j: %s', (url, rules, expected) => {
    expect(whoOpens(url, rules)).toBe(expected);
  });

  test('if the two forms disagree, the stricter one wins, and the site starts', () => {
    expect(whoOpens('/perché/x', { '/perch%C3%A9/**': ROOT, '/perché/**': OPEN })).toBe('root');
    expect(whoOpens('/perché/x', { '/perch%C3%A9/**': OPEN, '/perché/**': ROOT })).toBe('root');
    expect(whoOpens('/perché', { '/perch%C3%A9.ejs': ROOT, '/perché': OPEN }, { conf: HIDDEN })).toBe('root');
  });
});

test('two index files: the folder opens only to who may read both', () => {
  const conf = { indexFiles: { wwwPath: ['index.ejs', 'index.html'] } };
  expect(whoOpens('/area/', { '/area/index.html': ROOT }, { conf })).toBe('root');
  expect(whoOpens('/area/', { '/area/**': ROOT, '/area/index.html': OPEN }, { conf })).toBe('root');
  expect(whoOpens('/area/index.ejs', { '/area/index.html': ROOT }, { conf })).toBe('all');
});

test('where no rule speaks, the default policy still decides', () => {
  expect(whoOpens('/x', {}, { policy: 'allow' })).toBe('all');
  expect(whoOpens('/x', {}, { policy: 'requireAuth' })).toBe('logged');
  expect(whoOpens('/x', {}, { policy: 'deny' })).toBe('nobody');
  expect(whoOpens('/area/', { '/area/': OPEN }, { policy: 'deny' })).toBe('all');
  expect(whoOpens('/area/', { '/area/index.ejs': OPEN }, { policy: 'deny' })).toBe('all');
  expect(whoOpens('/pagina', { '/pagina.ejs': OPEN }, { policy: 'deny', conf: HIDDEN })).toBe('all');
});

test('a rule with a negative priority still counts, when it is the only one', () => {
  expect(whoOpens('/x', { '/x': { ...ROOT, priority: -5 } })).toBe('root');
  expect(whoOpens('/x', { '/x': { ...OPEN, priority: -5 }, '/**': { ...ROOT, priority: -1 } })).toBe('root');
});
