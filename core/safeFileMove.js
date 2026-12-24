/**
 * safeFileMove — moves a list of files so that each of them, at every moment and whatever
 * happens, exists whole in at least one place.
 *
 * A step is `{ from, to }`, plus at most one of:
 *   same: true   `to` already has this very content: only `from` has to go
 *   copy: true   `from` is not ours to remove: it stays where it is
 *
 *   assertPossible(steps)   throws, before anything is touched, if a step could not be done
 *   moveAll(steps)          does them all, or none
 *
 * On the same disk a move is a rename. Across disks the original goes away only after its
 * copy is complete, verified, on the disk and has its final name — and if the original
 * cannot go away the copy does, or two files would both pass for the real one.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { createPrivate } = require('./pluginDataFolder');

// A copy that is not complete yet. Always the same name: the next attempt replaces it.
const PARTIAL = '.relocating';
const partialOf = (file) => `${file}${PARTIAL}`;

/** Whether a file is only something of ours that an interruption left behind. */
const isPartial = (name) => name.endsWith(PARTIAL);

/** Whether two paths lead to one file: through a link, or a folder mounted twice. */
function sameFile(a, b) {
  const [x, y] = [a, b].map((file) => fs.statSync(file, { bigint: true }));
  return x.dev === y.dev && x.ino === y.ino;
}

function sameContent(a, b) {
  const { size } = fs.statSync(a);
  if (fs.statSync(b).size !== size) return false;
  const [fdA, fdB] = [fs.openSync(a), fs.openSync(b)];
  try {
    const [chunkA, chunkB] = [Buffer.alloc(1 << 20), Buffer.alloc(1 << 20)];
    for (let at = 0; at < size;) {
      const read = Math.min(fs.readSync(fdA, chunkA, 0, chunkA.length, at), fs.readSync(fdB, chunkB, 0, chunkB.length, at));
      if (read === 0 || chunkA.compare(chunkB, 0, read, 0, read) !== 0) return false;
      at += read;
    }
    return true;
  } finally {
    fs.closeSync(fdA);
    fs.closeSync(fdB);
  }
}

function flush(target, flags) {
  const fd = fs.openSync(target, flags);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

/** A copy that takes its final name only when it is complete, verified and on the disk. */
function copyWhole(from, to) {
  const partial = partialOf(to);
  try {
    const { atime, mtime, uid, gid } = fs.statSync(from);
    fs.copyFileSync(from, partial);
    if (!sameContent(from, partial)) throw new Error(`the copy of ${from} is not identical to the original`);
    if (typeof process.getuid === 'function' && process.getuid() === 0) fs.chownSync(partial, uid, gid);
    fs.utimesSync(partial, atime, mtime);
    flush(partial, 'r+');
    fs.renameSync(partial, to);
  } catch (err) {
    fs.rmSync(partial, { force: true });
    throw err;
  }
  // The new name too must survive a power cut. Not every system can flush a folder.
  try { flush(path.dirname(to), 'r'); } catch (_) { /* the name is there, only later */ }
}

/** Tries a rename. @returns {boolean} false if the two folders are on different disks */
function renamed(from, to) {
  try {
    fs.renameSync(from, to);
    return true;
  } catch (err) {
    if (err.code === 'EXDEV') return false;
    throw err;
  }
}

function doStep({ from, to, same, copy, target }) {
  if (same) {
    fs.unlinkSync(from);
    return;
  }
  createPrivate(path.dirname(to));
  fs.rmSync(partialOf(to), { force: true });

  if (target) fs.symlinkSync(target, to);
  else if (copy) copyWhole(from, to);
  else if (renamed(from, to)) return;
  else copyWhole(from, to);

  if (copy) return;
  try {
    fs.unlinkSync(from);
  } catch (err) {
    fs.rmSync(to, { force: true });
    throw err;
  }
}

function undoStep({ from, to, same, copy, link }) {
  if (same) fs.copyFileSync(to, from);
  else if (copy) fs.unlinkSync(to);
  else if (link) {
    fs.symlinkSync(link, from);
    fs.unlinkSync(to);
  } else doStep({ from: to, to: from });
}

/**
 * Where the links point is read before anything moves: a relative one would be broken by
 * its own move, or by that of its target.
 */
function withLinks(steps) {
  const moving = steps.filter(({ same }) => !same);
  const links = new Set(moving.filter(({ from }) => fs.lstatSync(from).isSymbolicLink()));
  if (links.size === 0) return steps;
  const newPlace = new Map(moving.filter((step) => !links.has(step)).map(({ from, to }) => [fs.realpathSync(from), to]));
  return steps.map((step) => {
    if (!links.has(step)) return step;
    const target = fs.realpathSync(step.from);
    return { ...step, link: fs.readlinkSync(step.from), target: newPlace.get(target) || target };
  });
}

/**
 * Throws if something would stop the moves half way: a folder that cannot be written, a
 * file that cannot be read, no room on the other disk. It really creates the destination
 * folders and really writes in them, because permission bits alone lie (read-only
 * mounts, sandboxes, full disks).
 *
 * @param {Array<{from: string, to: string, same?: boolean, copy?: boolean}>} steps
 */
function assertPossible(steps) {
  const writable = new Set();
  const needed = new Map(); // device → what has to fit there
  for (const { from, to, same, copy } of steps) {
    if (!copy) fs.accessSync(path.dirname(from), fs.constants.W_OK | fs.constants.X_OK);
    if (same) continue;

    const folder = path.dirname(to);
    if (!writable.has(folder)) {
      createPrivate(folder);
      const probe = partialOf(path.join(folder, 'check'));
      fs.writeFileSync(probe, '');
      fs.unlinkSync(probe);
      writable.add(folder);
    }
    fs.rmSync(partialOf(to), { force: true }); // it would take the room it needs itself

    const file = fs.statSync(from);
    const { dev } = fs.statSync(folder);
    if (copy || file.dev !== dev) {
      fs.accessSync(from, fs.constants.R_OK);
      const { bytes = 0 } = needed.get(dev) || {};
      needed.set(dev, { folder, bytes: bytes + file.size });
    }
  }
  for (const { folder, bytes } of needed.values()) {
    const { bavail, bsize } = fs.statfsSync(folder);
    if (bavail * bsize < bytes) throw new Error(`ENOSPC: ${bytes} bytes to copy into ${folder}, ${bavail * bsize} free`);
  }
}

/**
 * Does every step or none: a failure half way is undone in reverse order.
 *
 * @param {Array<object>} steps
 * @throws the original error; `notUndone` lists the files that could not go back
 */
function moveAll(steps) {
  const done = [];
  try {
    for (const step of withLinks(steps)) {
      doStep(step);
      done.push(step);
    }
  } catch (err) {
    err.notUndone = done.reverse().filter((step) => {
      try { undoStep(step); return false; } catch (_) { return true; }
    }).map(({ to }) => to);
    throw err;
  }
}

module.exports = { assertPossible, isPartial, moveAll, sameContent, sameFile };
