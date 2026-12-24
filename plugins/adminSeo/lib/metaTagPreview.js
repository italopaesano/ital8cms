/**
 * META TAG PREVIEW
 *
 * What the seo plugin would put in the page of a given URL, computed with its own
 * generators on a configuration that may not have been saved yet.
 *
 * @module plugins/adminSeo/lib/metaTagPreview
 */

/**
 * Generates a preview of meta tags for a given URL, using the provided config and page rules.
 *
 * @param {string} testUrl - The URL path to test (e.g., "/about.ejs")
 * @param {object} config - The global SEO config (custom block)
 * @param {object} pageRules - The seoPages rules object
 * @returns {{ matchedPattern: string|null, tags: string[], structuredData: string[] }}
 */
function generatePreview(testUrl, config, pageRules) {
  const PatternMatcher = require('../../../core/patternMatcher');
  const localMatcher = new PatternMatcher();
  const { generateMetaTags, escapeAttr, resolveValue } = require('../../seo/lib/metaTagGenerator');
  const { generateStructuredData } = require('../../seo/lib/structuredData');

  // Find matching rule
  let matchedPattern = null;
  let pageRule = null;

  if (pageRules && typeof pageRules === 'object') {
    pageRule = localMatcher.findMatchingRule(testUrl, pageRules);
    if (pageRule) {
      // Find which pattern matched
      for (const [pattern, rule] of Object.entries(pageRules)) {
        if (localMatcher.testPattern(pattern, testUrl)) {
          matchedPattern = pattern;
          break;
        }
      }
    }
  }

  // Build a mock passData for meta tag generation
  const mockPassData = {
    ctx: {
      path: testUrl,
      protocol: 'https',
      host: config.siteUrl ? new URL(config.siteUrl).host : 'localhost:3000',
      state: {},
    },
    isAdminContext: false,
  };

  // Generate meta tags
  const metaHtml = generateMetaTags(pageRule, mockPassData, config);
  const tags = metaHtml ? metaHtml.split('\n').map(t => t.trim()).filter(Boolean) : [];

  // Generate structured data
  const structuredHtml = generateStructuredData(config);
  const structuredData = structuredHtml ? structuredHtml.split('\n').map(t => t.trim()).filter(Boolean) : [];

  return { matchedPattern, tags, structuredData };
}

module.exports = { generatePreview };
