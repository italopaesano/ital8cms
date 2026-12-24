// @ts-check
/**
 * Every admin page that saves a configuration, used by a real browser: change something,
 * press « Save », look at the file.
 *
 * The routes were tested with the payload the test had imagined. The analytics form sent
 * another one, so its three « Save » buttons had never saved anything, with every test
 * green. Here the payload is the one of the page.
 *
 * The live files are those of whoever runs the suite: they are put back, byte by byte.
 */
const fs = require('fs');
const path = require('path');
const JSON5 = require('json5');
const { test, expect } = require('@playwright/test');
const { TEST_USERS, TEST_PASSWORD, URLS } = require('./testConstants');
const getPluginDataFolder = require('../../core/pluginDataFolder');

const folderOf = (plugin) => getPluginDataFolder(path.join(__dirname, '../../plugins', plugin));
const read = (plugin, file) => fs.readFileSync(path.join(folderOf(plugin), file), 'utf8');
const customOf = (plugin) => JSON5.parse(read(plugin, 'pluginConfig.json5')).custom;

const SERVICES = ['adminAccessControl', 'analytics', 'csrfProtection', 'rateLimiter', 'sentinel', 'seo', 'urlRedirect'];
const NOTE = '// nota della prova e2e';

// The text editors. `block`: the page shows only the `custom` block, as JSON. `says`: where
// the page tells that it has saved.
const EDITORS = [
  { plugin: 'csrfProtection', page: '/admin/csrfManagement/settings.ejs', says: '#globalAlert.alert-success', editor: '#configEditor', save: '#btnSave', block: 'enableLogging' },
  { plugin: 'rateLimiter', page: '/admin/rateLimiterManagement/settings.ejs', says: '#globalAlert.alert-success', editor: '#configEditor', save: '#btnSave', block: 'enableLogging' },
  { plugin: 'rateLimiter', page: '/admin/rateLimiterManagement/rules.ejs', says: '#globalAlert.alert-success', editor: '#rulesEditor', save: '#btnSave', file: 'protectedRoutes.json5' },
  { plugin: 'urlRedirect', page: '/admin/urlRedirectManagement/settings.ejs', says: '#globalAlert.alert-success', editor: '#configEditor', save: '#btnSave', block: 'enableLogging' },
  { plugin: 'urlRedirect', page: '/admin/urlRedirectManagement/rules.ejs', says: '#globalAlert.alert-success', before: '#viewTabs [data-view="raw"]', editor: '#rawEditor', save: '#btnSaveRaw', file: 'redirectMap.json5' },
  { plugin: 'seo', page: '/admin/seoManagement/pageRules.ejs', says: '#editorMessages .message-success', editor: '#jsonEditor', save: '#btnSave', file: 'seoPages.json5' },
  { plugin: 'seo', page: '/admin/seoManagement/globalSettings.ejs', says: '#alertArea .alert-success', editor: '#jsonEditor', save: '#btnSaveTextarea', block: 'siteName' },
  { plugin: 'analytics', page: '/admin/analyticsSettings/index.ejs', says: '#restartBanner:not(.d-none)', before: 'details:has(#jsonEditor) summary', editor: '#jsonEditor', save: '#btnSaveTextarea', file: 'pluginConfig.json5' },
  { plugin: 'sentinel', page: '/admin/sentinelManagement/rules.ejs', says: '#globalAlert.alert-success', editor: '#rulesEditor', validate: '#btnValidate', save: '#btnSave', file: 'sentinelRules.json5' },
  { plugin: 'adminAccessControl', page: '/admin/adminAccessControl/index.ejs', says: '#alert-container .alert-success', editor: '#rules-editor', save: 'button[onclick="saveRules()"]', file: 'accessControl.json5' },
];

test.describe.configure({ mode: 'serial' });

test.describe('the pages that save a configuration', () => {
  /** @type {Map<string, Map<string, Buffer>>} */
  const before = new Map();
  /** @type {import('@playwright/test').Page} */
  let page;

  test.beforeAll(async ({ browser }) => {
    for (const plugin of SERVICES) {
      const dir = folderOf(plugin);
      const files = new Map();
      for (const inside of ['', 'backups']) {
        const folder = path.join(dir, inside);
        if (!fs.existsSync(folder)) continue;
        for (const name of fs.readdirSync(folder)) {
          if (inside === '' && !name.endsWith('.json5')) continue;
          files.set(path.join(inside, name), fs.readFileSync(path.join(folder, name)));
        }
      }
      before.set(plugin, files);
    }

    page = await browser.newPage();
    page.on('dialog', (dialog) => dialog.accept());
    await page.goto(URLS.loginPage);
    await page.fill('input[name="username"]', TEST_USERS.root.username);
    await page.fill('input[name="password"]', TEST_PASSWORD);
    await page.click('button[type="submit"]');
    await expect.poll(async () => (await (await page.request.get(URLS.loggedApi)).json()).authenticated).toBe(true);
  });

  test.afterAll(async () => {
    await page.close();
    for (const [plugin, files] of before) {
      const dir = folderOf(plugin);
      const configs = fs.readdirSync(path.join(__dirname, '../../plugins', plugin)).filter((f) => f.endsWith('.default.json5')).map((f) => f.replace('.default', ''));
      for (const name of configs) if (files.has(name)) fs.writeFileSync(path.join(dir, name), files.get(name));
      const copies = path.join(dir, 'backups');
      if (fs.existsSync(copies)) for (const name of fs.readdirSync(copies)) if (!files.has(path.join('backups', name))) fs.rmSync(path.join(copies, name));
    }
  });

  for (const { plugin, page: url, says, before: open, editor, validate, save, block, file } of EDITORS) {
    test(`${url}: the editor saves (${block ? 'settings' : file})`, async () => {
      await page.goto(url);
      if (open) await page.click(open);
      await expect.poll(() => page.inputValue(editor)).not.toBe('');
      const original = await page.inputValue(editor);

      const press = async (content) => {
        // Some pages reload the editor when a tab opens or after a save: a person waits
        // for it, a script has to type until the text stays.
        await expect(async () => {
          await page.fill(editor, content);
          await page.waitForTimeout(200);
          expect(await page.inputValue(editor)).toBe(content);
        }).toPass();
        if (validate) await page.click(validate);
        await page.click(save);
        await expect(page.locator(says)).toBeVisible();
      };

      if (block) {
        const settings = JSON5.parse(original);
        const changed = typeof settings[block] === 'boolean' ? !settings[block] : `${settings[block]} e2e`;
        await press(JSON.stringify({ ...settings, [block]: changed }, null, 2));
        await expect.poll(() => customOf(plugin)[block]).toBe(changed);
        await press(original);
        await expect.poll(() => customOf(plugin)[block]).toBe(settings[block]);
      } else {
        await press(`${original}\n${NOTE}\n`);
        await expect.poll(() => read(plugin, file)).toContain(NOTE);
        await press(original);
        await expect.poll(() => read(plugin, file)).toBe(original);
      }
    });
  }

  for (const [tab, button, field, key, value] of [
    ['privacy', '#btnSavePrivacy', '#sessionSalt', 'sessionSalt', 'sale-della-prova-e2e-abbastanza-lungo'],
    ['storage', '#btnSaveStorage', '#retentionDays', 'retentionDays', 123],
    ['performance', '#btnSavePerformance', '#flushIntervalSeconds', 'flushIntervalSeconds', 7],
  ]) {
    test(`/admin/analyticsSettings: the « ${tab} » tab saves, and leaves the other tabs alone`, async () => {
      const original = customOf('analytics');
      await page.goto('/admin/analyticsSettings/index.ejs');
      await expect.poll(() => page.inputValue('#jsonEditor')).not.toBe('');
      await page.click(`#tabBtn-${tab}`);
      await page.fill(field, String(value));
      await page.click(button);
      await expect.poll(() => customOf('analytics')[key]).toBe(value);
      expect(customOf('analytics')).toEqual({ ...original, [key]: value });
    });
  }

  test('/admin/analyticsSettings: « Validate » checks the text of the editor', async () => {
    await page.goto('/admin/analyticsSettings/index.ejs');
    await expect.poll(() => page.inputValue('#jsonEditor')).not.toBe('');
    await page.click('details:has(#jsonEditor) summary');
    await page.click('#btnValidateTextarea');
    await expect(page.locator('#textareaMessages .message-error')).toHaveCount(0);
    await page.fill('#jsonEditor', '{ rotto');
    await page.click('#btnValidateTextarea');
    await expect(page.locator('#textareaMessages')).toContainText('JSON5');
  });

  test('/admin/seoManagement/globalSettings: a tab saves', async () => {
    await page.goto('/admin/seoManagement/globalSettings.ejs');
    await expect.poll(() => page.inputValue('#jsonEditor')).not.toBe('');
    await page.fill('#siteName', 'Sito della prova e2e');
    await page.click('.btn-tab-save[data-tab="principale"]');
    await expect.poll(() => customOf('seo').siteName).toBe('Sito della prova e2e');
  });

  test('/admin/urlRedirectManagement/rules: the form saves', async () => {
    await page.goto('/admin/urlRedirectManagement/rules.ejs');
    await expect.poll(() => page.inputValue('#rawEditor')).not.toBe('');
    await page.click('#btnAddRule');
    await page.locator('.ur-from').last().fill('/prova-e2e');
    await page.locator('.ur-to').last().fill('/arrivo-e2e');
    await page.click('#btnSaveForm');
    await expect.poll(() => JSON5.parse(read('urlRedirect', 'redirectMap.json5')).redirects.at(-1)).toEqual({ from: '/prova-e2e', to: '/arrivo-e2e', type: 301 });
    expect((await page.request.get('/prova-e2e', { maxRedirects: 0 })).status()).toBe(301);
  });

  test('/admin/sentinelManagement/ruleForm: a single rule saves', async () => {
    await page.goto('/admin/sentinelManagement/ruleForm.ejs');
    await page.locator('#ruleList .list-group-item').first().click();
    const name = await page.locator('#fName').textContent();
    await page.fill('#fDescription', 'Descrizione della prova e2e');
    await page.click('#btnSave');
    await expect.poll(() => JSON5.parse(read('sentinel', 'sentinelRules.json5')).rules.find((r) => r.name === name).description).toBe('Descrizione della prova e2e');
  });
});
