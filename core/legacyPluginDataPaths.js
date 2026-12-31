/**
 * legacyPluginDataPaths — where the plugins of the project kept their data before
 * `/data/<plugin>/` existed. core/relocatePluginData.js reads it, in both directions.
 * → docs/decisions/plugin-data-folder.it.md
 *
 * Not listed, because they are the same for every plugin: the configurations, which are
 * recognised by the `.default` beside them, and the `backups/` folder.
 * The list is closed. A file that a plugin starts writing today is born in its data
 * folder and has no old place; the whole module goes away with the transition (1.0).
 * Except for the ones that take the place of a file already here (`.jsonl` for `.json5`,
 * or a copy set aside): on a site that could not be moved they are born in the old place.
 *
 * Every plugin has a list of rules:
 *   from        old folder, relative to the plugin's code ('' = the code folder itself)
 *   setting     key of `custom` that could point it somewhere else
 *   to          folder inside the data folder ('' = the first level)
 *   files       names that belong to the plugin. Without it, everything in the folder —
 *               never for a folder the user could choose, which may hold anything
 *   perPlugin   `from` is relative to the PROJECT and holds a folder for each plugin
 *               that asked for a database: its files go to the data folder of that one
 */

'use strict';

module.exports = {
  admin: [{ from: '', to: '', files: /^(plugin|theme)InstallLog\.(json5|jsonl)$/ }],
  analytics: [{ from: 'data', setting: 'dataPath', to: '', files: /^analytics.*\.jsonl$/ }],
  dbApi: [{ perPlugin: true, from: 'data/dbApi', setting: 'SQLitePath', to: 'dbApi', files: /\.db(-wal|-shm|-journal)?$/ }],
  exampleComplete: [{ from: 'data', setting: 'dataPath', to: '', files: /^settings\.json$/ }],
  mailer: [{ from: '', to: '', files: /^mailer((Queue|Log|FakeOutbox)\.json5(\.unreadable-.*)?|Log\.jsonl)$/ }],
  rateLimiter: [{ from: 'state', to: 'state' }, { from: 'logs', to: 'logs' }],
  sentinel: [
    { from: 'data', setting: 'dataPath', to: '', files: /^(sentinel.*\.jsonl|(fingerprintCensus|outcomeCensus|ruleHits).*\.json5)$/ },
    { from: 'decoys/data', to: 'decoys' },
  ],
  urlRedirect: [{ from: '', to: '', files: /^redirectHitCount\.json5$/ }],
};
