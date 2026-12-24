/**
 * assertDataReadable — can whoever launched this command look into `/data`?
 *
 * Only the user that runs the CMS can (docs/decisions/plugin-data-folder.it.md, rule 8).
 * For anybody else what is in there does not exist, and « I cannot see it » would be told
 * as « there is nothing »: a reset with nothing to reset, a snapshot without the accounts.
 *
 * Only built-in modules: the backup scripts use it, and must work with a broken
 * `node_modules`.
 */

'use strict';

const fs = require('fs');
const path = require('path');

/**
 * @param {string} projectRoot
 * @throws {Error} already in words for the person at the terminal
 */
module.exports = function assertDataReadable(projectRoot) {
  const data = path.join(projectRoot, 'data');
  if (!fs.existsSync(data)) return;
  const check = (folder) => {
    try { fs.accessSync(folder, fs.constants.R_OK | fs.constants.X_OK); } catch (err) {
      const { uid } = fs.statSync(folder);
      throw new Error(`non puoi leggere ${path.relative(projectRoot, folder)}/, che è dell'utente ${uid}: lancia questo comando con l'utente che esegue il CMS`, { cause: err });
    }
  };
  check(data);
  // Folders of the plugins and of the CMS; not `lost+found`, if `data` is a disk of its own.
  for (const name of fs.readdirSync(data)) {
    const folder = path.join(data, name);
    if (/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(name) && fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) check(folder);
  }
};
