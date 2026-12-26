/**
 * Whose address is it? With a proxy in front the answer is in a header that visitors can
 * write too, so the module must read the only part that our own proxy wrote.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { resolveClientIp, isLocalAddress } = require('../../../core/resolveClientIp');

const ask = (xff, options, ip = '10.0.0.1') => resolveClientIp({ ip, headers: xff === null ? {} : { 'x-forwarded-for': xff } }, options);
const TRUST = { trustProxy: true };

describe('the address of the visitor', () => {
  test.each([
    ['one proxy', '203.0.113.9', TRUST, '203.0.113.9'],
    ['a visitor who writes the header himself', '1.2.3.4, 203.0.113.9', TRUST, '203.0.113.9'],
    ['many invented values', '1.1.1.1,2.2.2.2 , 3.3.3.3,203.0.113.9', TRUST, '203.0.113.9'],
    ['two proxies', '1.2.3.4, 203.0.113.9, 198.51.100.1', { trustProxy: true, trustedProxyCount: 2 }, '203.0.113.9'],
    ['with a port', '203.0.113.9:4711', TRUST, '203.0.113.9'],
    ['IPv6 with a port', '[2001:db8::7]:4711', TRUST, '2001:db8::7'],
    ['IPv6', '2001:db8::7', TRUST, '2001:db8::7'],
    ['a count that makes no sense is 1', '1.2.3.4, 203.0.113.9', { trustProxy: true, trustedProxyCount: 0 }, '203.0.113.9'],
  ])('%s', (_name, xff, options, expected) => {
    expect(ask(xff, options)).toEqual({ ip: expected, fromProxy: true, chainLength: null });
  });

  test.each([
    ['trustProxy off', '1.2.3.4', {}, null],
    ['trustProxy written as text', '1.2.3.4', { trustProxy: 'true' }, null],
    ['no header', null, TRUST, null],
    ['an empty header', ' , ', TRUST, 0],
    ['a chain shorter than the declared proxies', '1.2.3.4', { trustProxy: true, trustedProxyCount: 2 }, 1],
  ])('%s: the socket is believed', (_name, xff, options, chainLength) => {
    expect(ask(xff, options)).toEqual({ ip: '10.0.0.1', fromProxy: false, chainLength });
  });

  test('no context, no address: an empty answer, never an error', () => {
    for (const ctx of [undefined, null, {}, { request: {} }]) expect(resolveClientIp(ctx, TRUST).ip).toBe('');
    expect(resolveClientIp({ request: { ip: '198.51.100.2' } }).ip).toBe('198.51.100.2');
  });
});

test('addresses that may stand for many visitors', () => {
  const local = ['127.0.0.1', '127.9.9.9', '::1', '::ffff:127.0.0.1', '10.1.2.3', '172.17.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '169.254.1.1', 'fd00::1', 'fe80::1', 'fe80::1%eth0', '::ffff:192.168.0.9'];
  const remote = ['203.0.113.9', '172.32.0.1', '172.15.0.1', '11.0.0.1', '2001:db8::1', '::ffff:203.0.113.9', '100.128.0.1', 'unknown', '', undefined];
  expect(local.filter((ip) => !isLocalAddress(ip))).toEqual([]);
  expect(remote.filter((ip) => isLocalAddress(ip))).toEqual([]);
});

// Two plugins read the header, one well and one badly, and nobody noticed for months.
test('census: X-Forwarded-For is read in one place', () => {
  const ROOT = path.join(__dirname, '../../..');
  const MENTIONED = {
    'plugins/rateLimiter/main.js': 'only looks whether it is there, to tell that a proxy is in front',
    'plugins/sentinel/lib/requestFingerprint.js': 'one of the names left out of the fingerprint',
  };
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && !['node_modules', 'tests', 'data', 'testHelpers', 'migrations'].includes(entry.name)) walk(full);
      if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
      if (/['"`]x-forwarded-for['"`]/i.test(fs.readFileSync(full, 'utf8'))) found.push(path.relative(ROOT, full).split(path.sep).join('/'));
    }
  };
  walk(path.join(ROOT, 'core'));
  walk(path.join(ROOT, 'plugins'));

  const readers = found.filter((file) => !MENTIONED[file]);
  if (readers.join() !== 'core/resolveClientIp.js') {
    throw new Error(`X-Forwarded-For is read by: ${readers.join(', ')}.\nThe visitor can write its first values: `
      + 'use core/resolveClientIp.js, or say in MENTIONED why this file only names it.');
  }
  expect(Object.keys(MENTIONED).filter((file) => !found.includes(file))).toEqual([]);
});
