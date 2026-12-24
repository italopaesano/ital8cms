// @ts-check
/**
 * What the pages that edit a configuration show when its file is broken, or cannot be read.
 *
 * They used to show an empty editor, or « {} »: the settings looked gone, and « Save » was
 * there to make it true. The answers of the server are simulated, so no file is touched;
 * that the server really answers so is in tests/integration/configEditors.test.js.
 */
const { test, expect } = require('@playwright/test');
const { TEST_USERS, TEST_PASSWORD, URLS } = require('./testConstants');

// `text`: the editor shows the whole file, so it can open a broken one.
const PAGES = [
  { url: '/admin/rateLimiterManagement/rules.ejs', api: 'adminRateLimiter/rules', editor: '#rulesEditor', save: '#btnSave', text: true },
  { url: '/admin/rateLimiterManagement/settings.ejs', api: 'adminRateLimiter/config', editor: '#configEditor', save: '#btnSave' },
  { url: '/admin/csrfManagement/settings.ejs', api: 'adminCsrfProtection/config', editor: '#configEditor', save: '#btnSave' },
  { url: '/admin/urlRedirectManagement/rules.ejs', api: 'adminUrlRedirect/rules', editor: '#rawEditor', save: '#btnSaveRaw', text: true },
  { url: '/admin/urlRedirectManagement/settings.ejs', api: 'adminUrlRedirect/config', editor: '#configEditor', save: '#btnSave' },
  { url: '/admin/sentinelManagement/rules.ejs', api: 'adminSentinel/rules/raw', editor: '#rulesEditor', save: '#btnSave', text: true },
  { url: '/admin/seoManagement/pageRules.ejs', api: 'adminSeo/load-page-rules', editor: '#jsonEditor', text: true },
  { url: '/admin/analyticsSettings/index.ejs', api: 'adminAnalytics/load-settings', editor: '#jsonEditor', text: true },
];
const ERROR = 'prova.json5: qualcosa non va alla riga 7';

test.describe.configure({ mode: 'serial' });

test.describe('a configuration that cannot be read', () => {
  /** @type {import('@playwright/test').Page} */
  let page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await page.goto(URLS.loginPage);
    await page.fill('input[name="username"]', TEST_USERS.root.username);
    await page.fill('input[name="password"]', TEST_PASSWORD);
    await page.click('button[type="submit"]');
    await expect.poll(async () => (await (await page.request.get(URLS.loggedApi)).json()).authenticated).toBe(true);
  });
  test.afterAll(() => page.close());

  /** Opens the page with that answer from the server. */
  async function open(url, api, json, status = 200) {
    await page.unrouteAll();
    await page.route(`**/api/${api}`, (route) => route.fulfill({ status, json }));
    await page.goto(url);
  }

  for (const { url, api, editor, save, text } of PAGES) {
    test(`${url}: not readable → it says why, and offers nothing to save`, async () => {
      await open(url, api, { enabled: true, success: false, ok: false, error: ERROR }, 500);
      await expect(page.getByText(ERROR)).toBeVisible();
      expect(await page.inputValue(editor)).toBe('');
      if (save) await expect(page.locator(save)).toBeDisabled();
    });

    if (!text) continue;
    test(`${url}: broken → its text, to be corrected, and where`, async () => {
      const broken = '{ rotto: ';
      await open(url, api, { enabled: true, success: true, ok: true, data: {}, content: broken, raw: broken, error: ERROR });
      await expect(page.getByText(ERROR)).toBeVisible();
      expect(await page.inputValue(editor)).toBe(broken);
    });
  }

  // Valid JSON5, that the form does not understand: its empty list would have replaced
  // every redirect of the site, at one click.
  test('the redirect form cannot save what it could not read', async () => {
    const api = 'adminUrlRedirect/rules';
    await open('/admin/urlRedirectManagement/rules.ejs', api, { enabled: true, content: '{ redirects: [ { from: "/a", to: "/b", type: 301 } ] }' });
    await expect(page.getByText('Usa l\'editor JSON5')).toBeVisible();
    await expect(page.locator('#btnSaveForm')).toBeDisabled();
    await expect(page.locator('#btnSaveRaw')).toBeEnabled();
    await open('/admin/urlRedirectManagement/rules.ejs', api, { enabled: true, content: '{ "redirects": [ { "from": "/a", "to": "/b", "type": 301 } ] }' });
    await expect(page.locator('#btnSaveForm')).toBeEnabled();
  });

  // The labels are declared with `const`, which is not a property of `window`: for months the
  // four pages of sentinel showed « saveRejected » instead of the sentence.
  test('sentinel: the messages are sentences, not keys', async () => {
    await page.unrouteAll();
    for (const name of ['index', 'rules', 'ruleForm', 'tester']) {
      await page.goto(`/admin/sentinelManagement/${name}.ejs`);
      const { keys, shown } = await page.evaluate(() => {
        const keys = Object.keys(SN_I18N); // eslint-disable-line no-undef
        return { keys: keys.length, shown: keys.filter((key) => snT(key) !== SN_I18N[key]) }; // eslint-disable-line no-undef
      });
      expect(keys).toBeGreaterThan(3);
      expect({ name, shown }).toEqual({ name, shown: [] });
    }
  });
});
