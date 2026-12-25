/**
 * CLOSED SESSIONS — the sessions ended by a logout, for as long as their cookies would live.
 *
 * A session is a signed cookie and the site keeps no list of the open ones, so a logout only
 * emptied the browser it came from: a copy of the cookie, stolen or left in a backup of the
 * browser, went on opening the account for up to 24 hours. A list of the CLOSED ones is
 * enough, and it stays short: each entry goes away when its cookies have expired anyway.
 *
 * It is on disk because a restart must not reopen them, and an update restarts the site.
 *
 * @module plugins/adminUsers/lib/closedSessions
 */

'use strict';

const fs = require('fs');
const path = require('path');
const loadJson5 = require('../../../core/loadJson5');
const getPluginDataFolder = require('../../../core/pluginDataFolder');
const { writeJson5Serialized } = require('../../../core/json5UpdateQueue');

const dataFolder = getPluginDataFolder(path.join(__dirname, '..'));
const closedSessionsPath = path.join(dataFolder, 'closedSessions.json5');

/** Session id → when its last cookie expires (ms), or `null` for one that never does. */
let closed = null;

function load() {
  if (closed) return closed;
  closed = new Map();
  try {
    if (fs.existsSync(closedSessionsPath)) closed = new Map(Object.entries(loadJson5(closedSessionsPath).closed));
  } catch (error) {
    // The next logout writes the file again: until then the older ones are not known.
    console.error(`[adminUsers] closedSessions.json5 illeggibile: le sessioni chiuse di recente potrebbero valere ancora, fino alla scadenza. (${error.message})`);
  }
  return closed;
}

/** @param {string} [id] - a session opened before v4.0.5 has none */
const isClosed = (id) => load().has(id);

/**
 * @param {string} id
 * @param {number|null} expiresAt
 */
async function add(id, expiresAt) {
  const list = load();
  const now = Date.now();
  for (const [other, expiry] of list) if (expiry !== null && expiry <= now) list.delete(other);
  list.set(id, expiresAt);
  try {
    await writeJson5Serialized(closedSessionsPath, { closed: Object.fromEntries(list) });
  } catch (error) {
    // Closed all the same, until the site restarts. The logout must not fail for this.
    console.error(`[adminUsers] sessione chiusa ma non registrata su disco: dopo un riavvio varrebbe ancora, fino alla scadenza. (${error.message})`);
  }
}

module.exports = { isClosed, add };
