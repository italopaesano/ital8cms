/**
 * adminAnalytics — Admin dashboard for the analytics plugin.
 *
 * Reads JSONL data produced by the analytics plugin via its shared object API,
 * aggregates visits, filters by period/traffic type/auth/status, builds Chart.js
 * datasets, and exposes them through three API routes:
 *
 *   GET  /api/adminAnalytics/stats    → aggregated KPIs + chart data
 *   GET  /api/adminAnalytics/events   → paginated raw event log
 *   GET  /api/adminAnalytics/export   → file download (CSV or JSON)
 *   GET  /api/adminAnalytics/chartjs/chart.umd.min.js → serves Chart.js UMD bundle
 *
 * Analytics settings (analyticsSettings admin section):
 *   GET  /api/adminAnalytics/load-settings     → custom block + raw file content
 *   POST /api/adminAnalytics/validate-settings → validate without saving
 *   POST /api/adminAnalytics/save-settings     → surgical save preserving comments
 *   POST /api/adminAnalytics/save-raw-settings → save raw JSON5 from textarea
 *   GET  /api/adminAnalytics/storage-info      → data dir stats for Info tab
 *   GET  /api/adminAnalytics/lib/json5.min.js  → JSON5 browser library
 *
 * DEPENDENCY: analytics plugin (shared object injected via setSharedObject)
 *
 * WEIGHT: 50 — loaded after analytics (weight 5) so setSharedObject receives
 * a fully initialised analyticsApi.
 */

'use strict';

const path = require('path');
const fs   = require('fs');
const json5 = require('json5');
const loadJson5 = require('../../core/loadJson5');
const getPluginDataFolder = require('../../core/pluginDataFolder');
const analyticsFileManager   = require('./lib/analyticsFileManager');
const analyticsConfigValidator = require('./lib/analyticsConfigValidator');

const { selectFilesForRange }  = require('./lib/fileSelector');
const { filterEvents, aggregate, determineGroupBy } = require('./lib/aggregator');
const {
  buildVisitsTrendData,
  buildTopPagesData,
  buildTopBotsData,
  buildStatusCodesData,
} = require('./lib/chartDataBuilder');
const { formatCsv, formatJson } = require('./lib/exportFormatter');

const LOG_PREFIX = '[adminAnalytics]';

/** @type {object|null} Custom config block from pluginConfig.json5 */
let config = null;

/** @type {object|null} Shared object received from the analytics plugin */
let analyticsApi = null;

/** @type {string|null} Absolute path to the analytics plugin directory */
let analyticsPluginPath = null;

/** @type {string|null} Absolute path to the backups directory */
let backupDir = null;

/** @type {number} Maximum number of backup files to keep */
let maxBackups = 10;

/** Access level: admin + root only — analytics data is sensitive */
const adminAccess = { requiresAuth: true, allowedRoles: [0, 1] };

// ── Date range helpers ────────────────────────────────────────────────────────

/**
 * Parses `from` and `to` query params (YYYY-MM-DD) into Date objects.
 * Defaults to the last 30 days if absent or invalid.
 *
 * @param {object} query - Koa ctx.query
 * @returns {{ fromDate: Date, toDate: Date }}
 */
function parseDateRange(query) {
  const now = new Date();
  let toDate = new Date(Date.UTC(
    now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 23, 59, 59, 999
  ));

  // Default: 30 days inclusive (today - 29 days → today)
  let fromDate = new Date(Date.UTC(
    now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0
  ));
  fromDate.setUTCDate(fromDate.getUTCDate() - 29);

  if (query.from) {
    const d = new Date(query.from + 'T00:00:00Z');
    if (!isNaN(d.getTime())) fromDate = d;
  }
  if (query.to) {
    const d = new Date(query.to + 'T23:59:59.999Z');
    if (!isNaN(d.getTime())) toDate = d;
  }

  // Guarantee from <= to
  if (fromDate > toDate) fromDate = new Date(toDate);

  return { fromDate, toDate };
}

/**
 * Extracts and validates filter options from query params.
 * Unknown values fall back to 'all' / empty string.
 *
 * @param {object} query
 * @param {Date}   fromDate
 * @param {Date}   toDate
 * @returns {object}
 */
function parseFilters(query, fromDate, toDate) {
  const TRAFFIC  = new Set(['all', 'human', 'bot']);
  const AUTH     = new Set(['all', 'authenticated', 'anonymous']);
  const CTX      = new Set(['all', 'public', 'admin']);
  const STATUS   = new Set(['all', '2xx', '3xx', '4xx', '5xx']);

  return {
    fromDate,
    toDate,
    trafficType:  TRAFFIC.has(query.trafficType)  ? query.trafficType  : 'all',
    authType:     AUTH.has(query.authType)         ? query.authType     : 'all',
    context:      CTX.has(query.context)           ? query.context      : 'all',
    statusGroup:  STATUS.has(query.statusGroup)    ? query.statusGroup  : 'all',
    pathSearch:   typeof query.pathSearch === 'string' ? query.pathSearch : '',
  };
}

/**
 * Reads all events from the JSONL files that overlap with [fromDate, toDate].
 * Forces an analytics buffer flush first so in-memory events are included.
 *
 * @param {Date} fromDate
 * @param {Date} toDate
 * @returns {object[]}
 */
async function loadEventsForRange(fromDate, toDate) {
  if (!analyticsApi) return [];
  // ⚠ ATTESO. `flushNow()` è ASINCRONA dalla fase 2 (v3.71.0), e senza `await`
  // questa funzione leggeva i JSONL PRIMA che il flush li avesse scritti —
  // misurato: subito dopo un flush non atteso `listDataFiles()` restituisce `[]`,
  // e i byte compaiono un tick dopo. La dashboard mostrava quindi i dati vecchi di
  // un intervallo (2 secondi di default) senza dirlo, e al primo avvio nessun dato.
  await analyticsApi.flushNow();
  const allFiles      = analyticsApi.listDataFiles();
  const relevantFiles = selectFilesForRange(allFiles, fromDate, toDate);
  const events        = [];
  for (const filePath of relevantFiles) {
    // NB: iterazione esplicita invece di `events.push(...array)`.
    // Lo spread passa ogni evento come argomento separato a push(): con file
    // JSONL grandi (decine di migliaia di righe) si supera il limite di
    // argomenti del motore JS → RangeError: Maximum call stack size exceeded.
    const eventsFromFile = analyticsApi.readEventsFromFile(filePath);
    for (const singleEvent of eventsFromFile) events.push(singleEvent);
  }
  return events;
}

// ── Plugin module ─────────────────────────────────────────────────────────────

module.exports = {

  /**
   * @param {object} pluginSys
   * @param {string} pathPluginFolder
   */
  async loadPlugin(pluginSys, pathPluginFolder) {
    const configPath = path.join(getPluginDataFolder(pathPluginFolder), 'pluginConfig.json5');
    const pluginConf = loadJson5(configPath);
    config = pluginConf.custom;

    analyticsPluginPath = getPluginDataFolder(path.join(pathPluginFolder, '..', 'analytics'));
    backupDir           = path.join(getPluginDataFolder(pathPluginFolder), 'backups');
    maxBackups          = config.maxBackupsPerFile || 10;

    console.log(
      `${LOG_PREFIX} Plugin caricato — maxRawLogRows: ${config.maxRawLogRows}, ` +
      `topN: ${config.topN}`
    );
  },

  /**
   * Receives the analytics plugin's shared object.
   * Called automatically by pluginSys during initialisation.
   */
  setSharedObject(fromPlugin, sharedObject) {
    if (fromPlugin === 'analytics') {
      analyticsApi = sharedObject;
      console.log(`${LOG_PREFIX} Shared object ricevuto da analytics`);
    }
  },

  /**
   * Exposes config values to EJS templates via passData.plugin.adminAnalytics.
   */
  getObjectToShareToWebPages() {
    return {
      maxRawLogRows:          config ? (config.maxRawLogRows          || 10000)  : 10000,
      exportWarningThreshold: config ? (config.exportWarningThreshold || 100000) : 100000,
    };
  },

  getRouteArray() {
    return [

      // ── GET /stats ──────────────────────────────────────────────────────────
      {
        method: 'GET',
        path: '/stats',
        access: adminAccess,
        handler: async (ctx) => {
          if (!analyticsApi) {
            ctx.status = 503;
            ctx.body = { error: 'Analytics plugin not available' };
            return;
          }

          const { fromDate, toDate } = parseDateRange(ctx.query);
          const filters  = parseFilters(ctx.query, fromDate, toDate);
          const groupBy  = determineGroupBy(fromDate, toDate);

          const rawEvents = await loadEventsForRange(fromDate, toDate);
          const filtered  = filterEvents(rawEvents, filters);
          const stats     = aggregate(filtered, groupBy, config.topN || 10);

          ctx.body = {
            period: {
              from:    fromDate.toISOString().substring(0, 10),
              to:      toDate.toISOString().substring(0, 10),
              groupBy,
            },
            totals:         stats.totals,
            visitsByPeriod: stats.visitsByPeriod,
            topPages:       stats.topPages,
            topBots:        stats.topBots,
            referrers:      stats.referrers,
            statusCodes:    stats.statusCodes,
            chartData: {
              visitsTrend: buildVisitsTrendData(stats.visitsByPeriod),
              topPages:    buildTopPagesData(stats.topPages),
              topBots:     buildTopBotsData(stats.topBots),
              statusCodes: buildStatusCodesData(stats.statusCodes),
            },
          };
        },
      },

      // ── GET /events ─────────────────────────────────────────────────────────
      {
        method: 'GET',
        path: '/events',
        access: adminAccess,
        handler: async (ctx) => {
          if (!analyticsApi) {
            ctx.status = 503;
            ctx.body = { error: 'Analytics plugin not available' };
            return;
          }

          const { fromDate, toDate } = parseDateRange(ctx.query);
          const filters = parseFilters(ctx.query, fromDate, toDate);
          const page    = Math.max(1, parseInt(ctx.query.page  || '1',  10));
          const limit   = Math.min(200, Math.max(1, parseInt(ctx.query.limit || '50', 10)));

          const rawEvents = await loadEventsForRange(fromDate, toDate);
          const filtered  = filterEvents(rawEvents, filters)
            .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));

          const maxRows  = config.maxRawLogRows || 10000;
          const capped   = filtered.length > maxRows;
          const cappedSlice = filtered.slice(0, maxRows);
          const total    = cappedSlice.length;
          const pages    = Math.max(1, Math.ceil(total / limit));
          const offset   = (Math.min(page, pages) - 1) * limit;

          ctx.body = {
            events: cappedSlice.slice(offset, offset + limit),
            total,
            page: Math.min(page, pages),
            pages,
            limit,
            capped,
          };
        },
      },

      // ── GET /export ─────────────────────────────────────────────────────────
      {
        method: 'GET',
        path: '/export',
        access: adminAccess,
        handler: async (ctx) => {
          if (!analyticsApi) {
            ctx.status = 503;
            ctx.body = { error: 'Analytics plugin not available' };
            return;
          }

          const { fromDate, toDate } = parseDateRange(ctx.query);
          const filters = parseFilters(ctx.query, fromDate, toDate);
          const format  = ctx.query.format === 'json' ? 'json' : 'csv';

          const rawEvents = await loadEventsForRange(fromDate, toDate);
          const filtered  = filterEvents(rawEvents, filters)
            .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));

          const from  = fromDate.toISOString().substring(0, 10);
          const to    = toDate.toISOString().substring(0, 10);
          const fname = `analytics-${from}-${to}.${format}`;

          ctx.set('Content-Disposition', `attachment; filename="${fname}"`);

          if (format === 'csv') {
            ctx.set('Content-Type', 'text/csv; charset=utf-8');
            ctx.body = formatCsv(filtered);
          } else {
            ctx.set('Content-Type', 'application/json; charset=utf-8');
            ctx.body = formatJson(filtered);
          }
        },
      },

      // ── GET /chartjs/chart.umd.min.js ───────────────────────────────────────
      // Serves the Chart.js UMD bundle from node_modules.
      // Access is restricted so only authenticated admins can load it
      // (consistent with the rest of the admin interface).
      {
        method: 'GET',
        path: '/chartjs/chart.umd.min.js',
        access: adminAccess,
        handler: async (ctx) => {
          const bundlePath = path.join(
            __dirname, '../../node_modules/chart.js/dist/chart.umd.min.js'
          );
          try {
            ctx.set('Content-Type', 'application/javascript; charset=utf-8');
            ctx.set('Cache-Control', 'public, max-age=86400'); // 1-day browser cache
            ctx.body = fs.readFileSync(bundlePath, 'utf8');
          } catch (err) {
            ctx.status = 404;
            ctx.body = '/* chart.js bundle not found — run: npm install */';
          }
        },
      },

      // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
      // ANALYTICS SETTINGS (analyticsSettings admin section)
      // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

      // Load current settings (custom block + raw file text)
      {
        method: 'GET',
        path: '/load-settings',
        access: adminAccess,
        handler: async (ctx) => {
          const result = analyticsFileManager.readSettings(analyticsPluginPath);
          if (!result.success) {
            ctx.status = 500;
            ctx.body = { success: false, error: result.error };
            return;
          }
          ctx.body = { success: true, data: result.data, raw: result.raw };
        },
      },

      // Validate settings object without saving
      {
        method: 'POST',
        path: '/validate-settings',
        access: adminAccess,
        handler: async (ctx) => {
          const { data } = ctx.request.body;
          if (!data || typeof data !== 'object') {
            ctx.body = { valid: false, errors: ['Request body must contain a "data" object'], warnings: [] };
            return;
          }
          ctx.body = analyticsConfigValidator.validateSettings(data);
        },
      },

      // Save settings (surgical write — preserves comments)
      {
        method: 'POST',
        path: '/save-settings',
        access: adminAccess,
        handler: async (ctx) => {
          const { data } = ctx.request.body;
          if (!data || typeof data !== 'object') {
            ctx.status = 400;
            ctx.body = { success: false, error: 'Request body must contain a "data" object' };
            return;
          }
          const validation = analyticsConfigValidator.validateSettings(data);
          if (!validation.valid) {
            ctx.status = 400;
            ctx.body = { success: false, errors: validation.errors, warnings: validation.warnings };
            return;
          }
          const result = await analyticsFileManager.saveSettings(
            analyticsPluginPath, data, backupDir, maxBackups
          );
          if (!result.success) {
            ctx.status = 500;
            ctx.body = { success: false, error: result.error };
            return;
          }
          ctx.body = { success: true, warnings: validation.warnings };
        },
      },

      // Save raw JSON5 from textarea (preserves comments as written by user)
      {
        method: 'POST',
        path: '/save-raw-settings',
        access: adminAccess,
        handler: async (ctx) => {
          const { content } = ctx.request.body;
          if (typeof content !== 'string') {
            ctx.status = 400;
            ctx.body = { success: false, error: 'Request body must contain a "content" string' };
            return;
          }

          // Parse to extract and validate the custom block
          let parsed;
          try {
            parsed = json5.parse(content);
          } catch (err) {
            ctx.status = 400;
            ctx.body = { success: false, error: `JSON5 syntax error: ${err.message}` };
            return;
          }

          const customData = parsed.custom || parsed; // accept both full config or just custom block
          const validation = analyticsConfigValidator.validateSettings(
            parsed.custom !== undefined ? parsed.custom : parsed
          );
          if (!validation.valid) {
            ctx.status = 400;
            ctx.body = { success: false, errors: validation.errors, warnings: validation.warnings };
            return;
          }

          const result = await analyticsFileManager.saveRawSettings(
            analyticsPluginPath, content, backupDir, maxBackups
          );
          if (!result.success) {
            ctx.status = 500;
            ctx.body = { success: false, error: result.error };
            return;
          }
          ctx.body = { success: true, warnings: validation.warnings };
        },
      },

      // Storage info for the Info tab
      {
        method: 'GET',
        path: '/storage-info',
        access: adminAccess,
        handler: async (ctx) => {
          const dataDir = analyticsApi ? analyticsApi.getDataDir() : null;
          if (!dataDir) {
            ctx.body = { success: false, error: 'Analytics plugin not available' };
            return;
          }
          const info = analyticsFileManager.readStorageInfo(dataDir);
          ctx.body = { success: true, dataDir, ...info };
        },
      },

      // JSON5 browser library (for client-side validation in the textarea editor)
      {
        method: 'GET',
        path: '/lib/json5.min.js',
        access: adminAccess,
        handler: async (ctx) => {
          const json5Path = require.resolve('json5/dist/index.min.js');
          ctx.type = 'application/javascript';
          ctx.body = fs.readFileSync(json5Path, 'utf8');
        },
      },

    ];
  },
};
