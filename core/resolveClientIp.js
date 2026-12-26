/**
 * Who is asking, also behind a proxy.
 *
 * The ONE place that reads X-Forwarded-For. There were two: sentinel counted from the
 * right, as one must, and rateLimiter took the first value, the one the visitor writes.
 * Changing it at every attempt was enough to try passwords with no limit at all.
 *
 * Each proxy APPENDS the address it received the request from: with one proxy the last
 * value is the visitor, with two it is the last but one, and whatever is further left may
 * be invented. A chain shorter than that did not cross the declared proxies, so the
 * address of the socket is believed instead: nobody can choose it.
 *
 * Reading the header at all is a promise made by the administrator (`trustProxy`): that
 * the application can be reached only through the proxy.
 *
 * @module core/resolveClientIp
 */

'use strict';

const net = require('net');

// Addresses that stay inside a machine or a private network.
const LOCAL_ADDRESSES = new net.BlockList();
for (const [address, bits, family] of [
  ['127.0.0.0', 8, 'ipv4'], ['10.0.0.0', 8, 'ipv4'], ['172.16.0.0', 12, 'ipv4'], ['192.168.0.0', 16, 'ipv4'],
  ['100.64.0.0', 10, 'ipv4'], ['169.254.0.0', 16, 'ipv4'],
  ['::1', 128, 'ipv6'], ['fc00::', 7, 'ipv6'], ['fe80::', 10, 'ipv6'],
]) LOCAL_ADDRESSES.addSubnet(address, bits, family);

/** `203.0.113.7:4711` and `[2001:db8::1]:4711` are written by some proxies. */
function withoutPort(address) {
  const match = /^\[([^\]]+)\](?::\d+)?$|^(\d+\.\d+\.\d+\.\d+):\d+$/.exec(address);
  return match ? match[1] || match[2] : address;
}

/**
 * @param {object} ctx - Koa context
 * @param {object} [options] - the settings of the plugin that asks
 * @param {boolean} [options.trustProxy=false] - read X-Forwarded-For
 * @param {number} [options.trustedProxyCount=1] - how many proxies stand in front
 * @returns {{ip: string, fromProxy: boolean, chainLength: number|null}}
 *   `fromProxy`: the address was written by our proxy, so it is one visitor's;
 *   `chainLength`: how many addresses came, when they were too few to believe any.
 */
function resolveClientIp(ctx, { trustProxy, trustedProxyCount } = {}) {
  const socketIp = (ctx && (ctx.ip || (ctx.request && ctx.request.ip))) || '';
  const header = trustProxy === true && ctx && ctx.headers && ctx.headers['x-forwarded-for'];
  if (typeof header !== 'string') return { ip: socketIp, fromProxy: false, chainLength: null };

  const chain = header.split(',').map((part) => part.trim()).filter(Boolean);
  const proxies = Number.isInteger(trustedProxyCount) && trustedProxyCount > 0 ? trustedProxyCount : 1;
  if (chain.length < proxies) return { ip: socketIp, fromProxy: false, chainLength: chain.length };
  return { ip: withoutPort(chain[chain.length - proxies]), fromProxy: true, chainLength: null };
}

/**
 * Loopback, private, link-local: an address that may stand for many visitors, because it
 * is the one of a proxy or of a container's network.
 */
function isLocalAddress(ip) {
  const address = String(ip).split('%')[0];
  const family = net.isIP(address);
  return family !== 0 && LOCAL_ADDRESSES.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

module.exports = { resolveClientIp, isLocalAddress };
