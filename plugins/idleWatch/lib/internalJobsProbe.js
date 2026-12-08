'use strict';

/**
 * internalJobsProbe — is this installation busy with work of its own?
 *
 * Two sources, both cheap enough to read on every verdict, and both chosen
 * because they are FACTS on disk or in memory rather than guesses:
 *
 *   1. `core/json5UpdateQueue.pendingQueueCount()` — a serialized
 *      read-modify-write is in progress on at least one .json5 file. Writes in
 *      this project are atomic (temp + rename), so a reboot mid-write does not
 *      corrupt the file; what it does lose is the modification the caller
 *      believes it made, and the caller already answered « saved » to a human.
 *
 *   2. `.update.lock` in the project root — `scripts/update.js` takes it for the
 *      whole self-update (git fetch, checkout, npm install, deps-sync). A reboot
 *      in the middle of that leaves a half-updated installation, which is the
 *      worst moment of all to lose the machine.
 *
 * DECLARED LIMIT — `npm run backup` and `npm run restore` are INVISIBLE here.
 * They run as separate processes and leave no trace on disk, unlike update.js
 * which takes a lock. The exemption was granted deliberately by the maintainer:
 * a single system administrator, both commands launched by hand, outside the
 * nightly window, and the CMS self-update is manual and does not overlap the
 * automatic NixOS one. It EXPIRES the day a backup becomes scheduled or is
 * triggered by another hand — at which point backup.js and restore.js should
 * take the same lock update.js already takes. Tracked in TODO.md.
 *
 * TIMING, measured — `pendingQueueCount()` does not drop to zero in the same
 * tick the write resolves: json5UpdateQueue cleans the queue entry two
 * microtasks later (the cleanup hangs off `entry.tail`, itself a continuation of
 * the task). So this probe can report a non-empty queue for a few microseconds
 * after the last write finished. Harmless by direction: it says « busy » for
 * slightly longer than true, which can only DEFER a reboot, never authorise one
 * early.
 *
 * FAILING DIRECTION — on any unexpected error this returns `null`, which the
 * verdict resolver reads as `internal_jobs_unknown` and turns into a REFUSAL
 * that names itself. Returning a cheerful `{ writeQueueDepth: 0 }` instead
 * would disable a safety veto by omission, which is the one outcome worth
 * avoiding at any cost here.
 */

const fs = require('fs');
const path = require('path');
const { pendingQueueCount } = require('../../../core/json5UpdateQueue');

/** The lock `scripts/update.js` creates for the duration of a self-update. */
const UPDATE_LOCK_FILENAME = '.update.lock';

/**
 * @param {string} projectRoot Absolute path of the ital8cms installation root
 * @returns {{writeQueueDepth: number, updateInProgress: boolean}|null} null = unknown
 */
function probeInternalJobs(projectRoot) {
  try {
    return {
      writeQueueDepth: pendingQueueCount(),
      updateInProgress: fs.existsSync(path.join(projectRoot, UPDATE_LOCK_FILENAME)),
    };
  } catch (_err) {
    // See "FAILING DIRECTION" above: unknown is reported, never assumed idle.
    return null;
  }
}

module.exports = probeInternalJobs;
module.exports.UPDATE_LOCK_FILENAME = UPDATE_LOCK_FILENAME;
