/**
 * The first thing the boot does, done before the tests: the live files of the plugins go
 * to `/data/<plugin>/` (core/relocatePluginData.js).
 *
 * Some tests start the CMS in the project folder: they save a live config, change it,
 * and put it back at the end. If the move happened in between, they would put it back in
 * the old place, next to the one the test has changed — two copies, and the CMS would
 * have to choose.
 */

'use strict';

const relocatePluginData = require('../core/relocatePluginData');
const { acquireSingleProcessLock, releaseSingleProcessLock } = require('../core/singleProcessLock');

/** @param {string} projectRoot */
module.exports = async function preparePluginData(projectRoot) {
  // A CMS running here is using those files: they are not ours to move.
  if (!acquireSingleProcessLock({ projectRoot }).acquired) return;
  try {
    await relocatePluginData(projectRoot);
  } finally {
    releaseSingleProcessLock({ projectRoot });
  }
};
