// @ts-check
/**
 * The pages of users and roles, used by a real browser with the texts people really write:
 * « l'area "riservata" », d'angelo@example.com.
 *
 * Until v4.0.4 those pages showed `l&#39;area`, and saving a form that nobody had touched
 * wrote it in the file, one `&amp;` more every time. And « Elimina » led to a page saying
 * that the function was not there yet.
 */
const fs = require('fs');
const path = require('path');
const JSON5 = require('json5');
const { test, expect } = require('@playwright/test');
const { TEST_USERS, TEST_PASSWORD, URLS } = require('./testConstants');
const getPluginDataFolder = require('../../core/pluginDataFolder');

const DATA = getPluginDataFolder(path.join(__dirname, '../../plugins/adminUsers'));
const ROLES_FILE = path.join(DATA, 'userRole.json5');
const read = (file) => JSON5.parse(fs.readFileSync(path.join(DATA, file), 'utf8'));
const roleNamed = (name) => Object.values(read('userRole.json5').roles).find((role) => role.name === name);

const TEXT = 'Chi cura l\'area "riservata" & <b>nient\'altro</b> &amp; basta';
const USER = { username: 'e2eDangelo', email: 'd\'angelo+"x"&co@example.com' };

test.describe.configure({ mode: 'serial' });

test.describe('users and roles, with the texts people write', () => {
  /** @type {import('@playwright/test').Page} */
  let page;
  /** @type {string[]} what the pages said in their dialogs */
  const said = [];
  let rolesBefore;

  async function loginAs(target, user) {
    await target.goto(URLS.loginPage);
    await target.fill('input[name="username"]', user.username);
    await target.fill('input[name="password"]', TEST_PASSWORD);
    await target.click('button[type="submit"]');
    await expect.poll(async () => (await (await target.request.get(URLS.loggedApi)).json()).authenticated).toBe(true);
  }

  test.beforeAll(async ({ browser }) => {
    rolesBefore = fs.readFileSync(ROLES_FILE);
    page = await browser.newPage();
    page.on('dialog', (dialog) => { said.push(dialog.message()); return dialog.accept(); });
    await loginAs(page, TEST_USERS.root);
  });

  test.afterAll(async () => {
    fs.writeFileSync(ROLES_FILE, rolesBefore);
    await page.close();
  });

  test('a role keeps the description as it was written, however often it is saved', async () => {
    await page.goto('/admin/rolesManagment/index.ejs');
    await page.click('button[onclick="showCreateRoleForm()"]');
    await page.fill('#roleName', 'e2eRuolo');
    await page.fill('#roleDescription', TEXT);
    await page.click('button[onclick="createRole()"]');
    const row = page.locator('#customRoleList tr', { hasText: 'e2eRuolo' });
    await expect(row.locator('td').nth(2)).toHaveText(TEXT);

    for (let i = 0; i < 2; i += 1) {
      await row.locator('.btn-warning').click();
      await expect(page.locator('#editRoleModal')).toBeVisible();
      await expect(page.locator('#editRoleDescription')).toHaveValue(TEXT);
      const saved = page.waitForResponse('**/updateCustomRole');
      await page.click('button[onclick="saveRoleEdit()"]');
      await saved;
      await expect(page.locator('#editRoleModal')).toBeHidden();
      await expect(row.locator('td').nth(2)).toHaveText(TEXT);
      expect(roleNamed('e2eRuolo').description).toBe(TEXT);
    }
  });

  test('a user keeps the email as it was written, and the pages show it so', async () => {
    await page.goto('/admin/usersManagment/userUpsert.ejs');
    await expect(page.locator('#customRoles label', { hasText: 'e2eRuolo' }).locator('small')).toHaveText(TEXT);
    await page.fill('#username', USER.username);
    // The browser would refuse the quotes, the server takes them: here the page is under test.
    await page.locator('#createUserForm').evaluate((form) => { /** @type {HTMLFormElement} */ (form).noValidate = true; });
    await page.fill('#email', USER.email);
    await page.fill('#password', TEST_PASSWORD);
    await page.locator('.form-check', { hasText: 'e2eRuolo' }).locator('input').check();
    await page.click('#createUserForm button[type="submit"]');
    await page.waitForURL('**/usersManagment/index.ejs');
    expect(read('userAccount.json5').users[USER.username].email).toBe(USER.email);

    const row = page.locator('#userList .list-group-item', { hasText: USER.username });
    await expect(row.locator('.badge', { hasText: 'e2eRuolo' })).toHaveAttribute('title', TEXT);
    await row.locator('.btn-info').click();
    await expect(page.locator('#email')).toHaveText(USER.email);
    await page.click('#edit-user-btn');
    await expect(page.locator('#email')).toHaveValue(USER.email);
    await page.locator('#createUserForm').evaluate((form) => { /** @type {HTMLFormElement} */ (form).noValidate = true; });
    await page.fill('#password', TEST_PASSWORD);
    await page.click('#createUserForm button[type="submit"]');
    await page.waitForURL('**/usersManagment/index.ejs');
    expect(read('userAccount.json5').users[USER.username].email).toBe(USER.email);
  });

  test('« Elimina » shows who is going, and deletes only if one confirms', async ({ browser }) => {
    // Somebody using that account in another browser.
    const other = await browser.newPage();
    await loginAs(other, USER);

    await page.goto('/admin/usersManagment/index.ejs');
    const row = page.locator('#userList .list-group-item', { hasText: USER.username });
    await row.locator('.btn-danger').click();
    await expect(page.locator('#username')).toHaveText(USER.username);
    await expect(page.locator('#email')).toHaveText(USER.email);
    await expect(page.locator('#roles')).toHaveText('e2eRuolo');
    expect(read('userAccount.json5').users).toHaveProperty(USER.username);

    said.length = 0;
    await page.click('#confirmDelete');
    await page.waitForURL('**/usersManagment/index.ejs');
    expect(said).toEqual([`Utente "${USER.username}" eliminato.`]);
    expect(read('userAccount.json5').users).not.toHaveProperty(USER.username);
    await expect(page.locator('#userList .list-group-item').first()).toBeVisible();
    await expect(row).toHaveCount(0);
    expect((await (await other.request.get(URLS.loggedApi)).json()).authenticated).toBe(false);
    await other.close();
  });

  test('what cannot be deleted is said, and nothing happens', async ({ browser }) => {
    const url = (username) => `/admin/usersManagment/userDelete.ejs?username=${username}`;
    await page.goto(url(TEST_USERS.root.username));
    await page.click('#confirmDelete');
    await expect(page.locator('#errorMessage')).toContainText('account con cui sei collegato');
    await expect(page.locator('#confirmDelete')).toBeEnabled();

    for (const unknown of ['nessuno', '', '%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E']) {
      await page.goto(url(unknown));
      await expect(page.locator('#errorMessage')).toContainText('non esiste');
      await expect(page.locator('#confirmDelete')).toBeHidden();
    }

    const admin = await browser.newPage();
    await loginAs(admin, TEST_USERS.admin);
    await admin.goto(url(TEST_USERS.root.username));
    await admin.click('#confirmDelete');
    await expect(admin.locator('#errorMessage')).toContainText('Solo un utente root');
    await admin.close();
    expect(read('userAccount.json5').users).toHaveProperty(TEST_USERS.root.username);
  });
});
