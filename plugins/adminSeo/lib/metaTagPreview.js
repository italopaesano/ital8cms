/**
 * META TAG PREVIEW
 *
 * What the seo plugin would put in the page of a given URL, computed with its own
 * generators on a configuration that may not have been saved yet.
 *
 * @module plugins/adminSeo/lib/metaTagPreview
 */

const { pathWithoutPrefix } = require('../../../core/pathZoneResolver');

/**
 * Generates a preview of meta tags for a given URL, using the provided config and page rules.
 *
 * @param {string} testUrl - The URL path to test (e.g., "/about.ejs")
 * @param {object} config - The global SEO config (custom block)
 * @param {object} pageRules - The seoPages rules object
 * @param {object} seo - what the seo plugin shares: it finds the rule of a page, and the
 *   settings that hold for it, here exactly as when it serves the page
 * @returns {{ matchedPattern: string|null, tags: string[], structuredData: string[] }}
 */
function generatePreview(testUrl, config, pageRules, seo) {
  const { generateMetaTags } = require('../../seo/lib/metaTagGenerator');
  const { generateStructuredData } = require('../../seo/lib/structuredData');

  const page = pathWithoutPrefix(testUrl);
  const pageRule = seo.findPageRule(page, pageRules || {});
  const matchedPattern = pageRule ? pageRule.pattern : null;

  // Build a mock passData for meta tag generation
  const mockPassData = {
    ctx: {
      path: testUrl,
      protocol: 'https',
      host: 'localhost:3000', // read only when there is no siteUrl
      state: {},
    },
    isAdminContext: false,
  };

  // Generate meta tags
  const metaHtml = generateMetaTags(pageRule, mockPassData, seo.configForPage(page, config));
  const tags = metaHtml ? metaHtml.split('\n').map(t => t.trim()).filter(Boolean) : [];

  // Generate structured data
  const structuredHtml = generateStructuredData(config);
  const structuredData = structuredHtml ? structuredHtml.split('\n').map(t => t.trim()).filter(Boolean) : [];

  return { matchedPattern, tags, structuredData };
}

module.exports = { generatePreview };
