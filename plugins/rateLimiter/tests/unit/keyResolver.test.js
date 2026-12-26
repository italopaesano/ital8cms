/**
 * Unit test di keyResolver — estrazione dell'identificatore client (IP) dal ctx.
 */

'use strict';

const { resolveClientId, isSharedAddress } = require('../../lib/keyResolver');

describe('keyResolver — trustProxy disabilitato (default)', () => {
  test('usa ctx.ip', () => {
    const ctx = { ip: '203.0.113.5', headers: {} };
    expect(resolveClientId(ctx)).toBe('203.0.113.5');
    expect(resolveClientId(ctx, { trustProxy: false })).toBe('203.0.113.5');
  });

  test('ignora X-Forwarded-For quando trustProxy è false', () => {
    const ctx = { ip: '203.0.113.5', headers: { 'x-forwarded-for': '9.9.9.9' } };
    expect(resolveClientId(ctx, { trustProxy: false })).toBe('203.0.113.5');
  });

  test('fallback a ctx.request.ip se ctx.ip assente', () => {
    const ctx = { request: { ip: '198.51.100.2' }, headers: {} };
    expect(resolveClientId(ctx)).toBe('198.51.100.2');
  });

  test("fallback a 'unknown' se nessun IP disponibile", () => {
    expect(resolveClientId({ headers: {} })).toBe('unknown');
    expect(resolveClientId({})).toBe('unknown');
  });
});

// Which value of the chain is the visitor: tests/unit/core/resolveClientIp.test.js.
describe('keyResolver — trustProxy abilitato', () => {
  test('la voce scritta dal nostro proxy, non quella scritta dal visitatore', () => {
    const ctx = { ip: '10.0.0.1', headers: { 'x-forwarded-for': '9.9.9.9, 203.0.113.9' } };
    expect(resolveClientId(ctx, { trustProxy: true })).toBe('203.0.113.9');
    expect(resolveClientId(ctx, { trustProxy: true, trustedProxyCount: 2 })).toBe('9.9.9.9');
  });

  test('header assente o vuoto → fallback a ctx.ip', () => {
    expect(resolveClientId({ ip: '10.0.0.1', headers: {} }, { trustProxy: true })).toBe('10.0.0.1');
    expect(resolveClientId({ ip: '10.0.0.1', headers: { 'x-forwarded-for': '' } }, { trustProxy: true })).toBe('10.0.0.1');
  });
});

describe('isSharedAddress: può essere l\'indirizzo di tutti?', () => {
  const at = (ip, xff) => ({ ip, headers: xff ? { 'x-forwarded-for': xff } : {} });
  test.each([
    ['proxy sulla stessa macchina, non dichiarato', at('127.0.0.1', '203.0.113.9'), {}, true],
    ['container o rete interna', at('172.17.0.1'), {}, true],
    ['proxy dichiarato: ora si sa chi è', at('127.0.0.1', '203.0.113.9'), { trustProxy: true }, false],
    ['proxy dichiarato, visitatore della rete interna', at('127.0.0.1', '192.168.1.5'), { trustProxy: true }, false],
    ['proxy dichiarato che però non scrive l\'header', at('127.0.0.1'), { trustProxy: true }, true],
    ['visitatore diretto da internet', at('203.0.113.9'), {}, false],
    ['visitatore diretto che finge un proxy', at('203.0.113.9', '1.2.3.4'), {}, false],
  ])('%s', (_nome, ctx, options, atteso) => {
    expect(isSharedAddress(ctx, options)).toBe(atteso);
  });
});
