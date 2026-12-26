/**
 * adminSeo - main.js
 *
 * Admin plugin for managing SEO plugin settings via GUI.
 * Provides interfaces for:
 * - Global SEO settings (pluginConfig.json5 custom block)
 * - Per-page SEO rules (seoPages.json5)
 * - Meta tag preview for test URLs
 * - Sitemap & robots.txt regeneration
 */

const path = require('path');
const fs = require('fs');
const loadJson5 = require('../../core/loadJson5');
const getPluginDataFolder = require('../../core/pluginDataFolder');
const { sendSaveResult } = require('../../core/configStore');
const { generatePreview } = require('./lib/metaTagPreview');

const pluginName = path.basename(__dirname);

let myPluginSys = null;
let maxBackups = 10;

// Access configuration for all routes: root (0), admin (1), editor (2)
const pluginAccess = {
  requiresAuth: true,
  allowedRoles: [0, 1, 2],
};

/**
 * The configurations of seo, offered by seo itself: this plugin does not open its files
 * (docs/decisions/plugin-data-folder.it.md, rule 5). `null` when seo is not active.
 */
function serviceConfig() {
  const shared = myPluginSys && myPluginSys.getSharedObject('seo', pluginName);
  return (shared && shared.configStore) || null;
}

/** Answers and returns true when seo is not available. */
function refuseIfServiceDown(ctx, body = { success: false, error: 'SEO plugin not available' }) {
  if (serviceConfig()) return false;
  ctx.status = 409;
  ctx.body = body;
  return true;
}

module.exports = {
  async loadPlugin(pluginSys, pathPluginFolder) {
    myPluginSys = pluginSys;

    // Load our own config for maxBackups
    const ownConfig = loadJson5(path.join(getPluginDataFolder(pathPluginFolder), 'pluginConfig.json5'));
    maxBackups = ownConfig.custom?.maxBackupsPerFile || 10;

    console.log(`[${pluginName}] Plugin loaded`);
  },

  getRouteArray() {
    return [
      // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
      // GLOBAL SETTINGS
      // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

      // Load global settings (custom block only)
      {
        method: 'GET',
        path: '/load-settings',
        access: pluginAccess,
        handler: async (ctx) => {
          if (refuseIfServiceDown(ctx)) return;
          const settings = serviceConfig().read('config');
          if (!settings.ok) {
            ctx.status = 500;
            ctx.body = { success: false, error: settings.error };
            return;
          }
          ctx.body = { success: true, data: settings.data || {} };
        },
      },

      // Validate global settings
      {
        method: 'POST',
        path: '/validate-settings',
        access: pluginAccess,
        handler: async (ctx) => {
          if (refuseIfServiceDown(ctx, { valid: false, errors: ['SEO plugin not available'], warnings: [] })) return;
          const { data } = ctx.request.body;
          if (!data || typeof data !== 'object') {
            ctx.body = { valid: false, errors: ['Request body must contain a "data" object'], warnings: [] };
            return;
          }
          ctx.body = serviceConfig().validate('config', data);
        },
      },

      // Save global settings
      {
        method: 'POST',
        path: '/save-settings',
        access: pluginAccess,
        handler: async (ctx) => {
          if (refuseIfServiceDown(ctx)) return;
          const { data } = ctx.request.body;
          if (!data || typeof data !== 'object') {
            ctx.status = 400;
            ctx.body = { success: false, error: 'Request body must contain a "data" object' };
            return;
          }
          sendSaveResult(ctx, await serviceConfig().save('config', data, { maxBackups }));
        },
      },

      // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
      // PAGE RULES
      // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

      // Load page rules
      {
        method: 'GET',
        path: '/load-page-rules',
        access: pluginAccess,
        handler: async (ctx) => {
          if (refuseIfServiceDown(ctx)) return;
          const rules = serviceConfig().read('pageRules');
          if (!rules.ok) {
            ctx.status = 500;
            ctx.body = { success: false, error: rules.error };
            return;
          }
          // A file with a syntax error still opens in the editor: it is where it gets fixed.
          ctx.body = { success: true, data: rules.data, raw: rules.content, error: rules.error };
        },
      },

      // Validate page rules (accepts JSON5 string)
      {
        method: 'POST',
        path: '/validate-page-rules',
        access: pluginAccess,
        handler: async (ctx) => {
          if (refuseIfServiceDown(ctx, { valid: false, errors: ['SEO plugin not available'], warnings: [] })) return;
          ctx.body = serviceConfig().validate('pageRules', ctx.request.body.content);
        },
      },

      // Save page rules (accepts JSON5 string)
      {
        method: 'POST',
        path: '/save-page-rules',
        access: pluginAccess,
        handler: async (ctx) => {
          if (refuseIfServiceDown(ctx)) return;
          sendSaveResult(ctx, await serviceConfig().save('pageRules', ctx.request.body.content, { maxBackups }));
        },
      },

      // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
      // PREVIEW & REGENERATION
      // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

      // Preview meta tags for a test URL
      {
        method: 'POST',
        path: '/preview',
        access: pluginAccess,
        handler: async (ctx) => {
          const { testUrl, config, pageRules } = ctx.request.body;
          if (!testUrl || typeof testUrl !== 'string') {
            ctx.status = 400;
            ctx.body = { success: false, error: 'testUrl is required' };
            return;
          }

          if (refuseIfServiceDown(ctx)) return;

          // Use provided config/pageRules or the ones in force
          let effectiveConfig = config;
          let effectivePageRules = pageRules;

          if (!effectiveConfig) {
            effectiveConfig = serviceConfig().read('config').data || {};
          }
          if (!effectivePageRules) {
            effectivePageRules = serviceConfig().read('pageRules').data || {};
          }

          const preview = generatePreview(testUrl, effectiveConfig, effectivePageRules, myPluginSys.getSharedObject('seo', pluginName));
          ctx.body = { success: true, preview };
        },
      },

      // Trigger sitemap & robots.txt regeneration (proxy to seo plugin)
      {
        method: 'POST',
        path: '/regenerate',
        access: {
          requiresAuth: true,
          allowedRoles: [0, 1], // Only root and admin
        },
        handler: async (ctx) => {
          // Use the seo plugin's shared object to trigger regeneration
          const seoShared = myPluginSys.getSharedObject('seo', pluginName);
          if (!seoShared || !seoShared.regenerate) {
            ctx.status = 500;
            ctx.body = { success: false, error: 'SEO plugin not available or does not expose regenerate()' };
            return;
          }

          const report = seoShared.regenerate();
          ctx.body = { success: true, report };
        },
      },

      // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
      // CLIENT-SIDE LIBRARIES
      // ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

      // Serve json5 browser library for client-side JSON5 parsing/validation
      {
        method: 'GET',
        path: '/lib/json5.min.js',
        access: pluginAccess,
        handler: async (ctx) => {
          const json5BrowserPath = require.resolve('json5/dist/index.min.js');
          ctx.type = 'application/javascript';
          ctx.body = fs.readFileSync(json5BrowserPath, 'utf8');
        },
      },
    ];
  },
};
