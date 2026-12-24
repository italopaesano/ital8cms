// @ts-check
/**
 * Installing a plugin where another one, with the same name, has left its data: the page
 * offers to reuse them only when there are any, and only for that address.
 */
const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const { TEST_USERS, TEST_PASSWORD, URLS } = require('./testConstants');

const LEFTOVER = path.join(__dirname, '../../data/e2eLeftover');
const REPO = 'https://example.invalid/ital8cms-plugin-e2eLeftover.git';

test.beforeAll(() => {
  fs.mkdirSync(LEFTOVER, { recursive: true });
  fs.writeFileSync(path.join(LEFTOVER, 'messaggi.jsonl'), '{"m":1}\n');
});
test.afterAll(() => fs.rmSync(LEFTOVER, { recursive: true, force: true }));

test('the choice appears when there are data to reuse, and goes with the request', async ({ page }) => {
  await page.goto(URLS.loginPage);
  await page.fill('input[name="username"]', TEST_USERS.root.username);
  await page.fill('input[name="password"]', TEST_PASSWORD);
  await page.click('button[type="submit"]');
  await expect.poll(async () => (await (await page.request.get(URLS.loggedApi)).json()).authenticated).toBe(true);

  await page.goto('/admin/pluginsManagment/install.ejs');
  const reuse = page.locator('#reuseData');
  await expect(reuse).toBeHidden();
  await page.fill('#repoUrl', REPO);
  await page.click('#submitBtn');
  await expect(page.getByText('npm run cli -- purge e2eLeftover')).toBeVisible();
  await expect(reuse).toBeVisible();
  await expect(reuse).not.toBeChecked();

  // Accepted: the installation would start, so the second request does not reach the server.
  const sent = [];
  await page.route('**/api/admin/plugins/install', (route) => { sent.push(route.request().postDataJSON()); return route.fulfill({ status: 400, json: { success: false, error: 'fermato qui' } }); });
  await reuse.check();
  await page.click('#submitBtn');
  await expect(page.getByText('fermato qui')).toBeVisible();
  expect(sent).toEqual([expect.objectContaining({ repoUrl: REPO, reuseData: true })]);

  // Another plugin, another choice.
  await page.fill('#repoUrl', 'https://example.invalid/ital8cms-plugin-altro.git');
  await expect(reuse).toBeHidden();
  await expect(reuse).not.toBeChecked();
});
