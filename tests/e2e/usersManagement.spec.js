// @ts-check
/**
 * Everything in the browser that writes the accounts, one test after the other: the file is
 * one, some tests write it by hand from a process of their own, and side by side they now
 * and then undid each other's work.
 *
 * The pages of users and roles are used with the texts people really write: « l'area
 * "riservata" », d'angelo@example.com. Until v4.0.4 they showed `l&#39;area`, and saving a
 * form that nobody had touched wrote it in the file, one `&amp;` more every time. And
 * « Elimina » led to a page saying that the function was not there yet.
 */
const fs = require('fs');
const path = require('path');
const JSON5 = require('json5');
const { test, expect } = require('@playwright/test');
const { TEST_USERS, TEST_PASSWORD, URLS } = require('./testConstants');
const { postWithCsrf } = require('./csrfHelper');
const { updateJson5Serialized } = require('../../core/json5UpdateQueue');
const getPluginDataFolder = require('../../core/pluginDataFolder');

const DATA = getPluginDataFolder(path.join(__dirname, '../../plugins/adminUsers'));
const ROLES_FILE = path.join(DATA, 'userRole.json5');
const read = (file) => JSON5.parse(fs.readFileSync(path.join(DATA, file), 'utf8'));
const roleNamed = (name) => Object.values(read('userRole.json5').roles).find((role) => role.name === name);

test.describe.configure({ mode: 'default' }); // in order, although the configuration says side by side

async function loginAs(page, { username }) {
  await page.goto(URLS.loginPage);
  await page.fill('input[name="username"]', username);
  await page.fill('input[name="password"]', TEST_PASSWORD);
  await page.click('button[type="submit"]');
  await expect.poll(async () => (await (await page.request.get(URLS.loggedApi)).json()).authenticated).toBe(true);
}

// ========================================================================
// Open sessions follow the account
// ========================================================================
test.describe('Open sessions follow the account', () => {
  const ACCOUNTS = path.join(DATA, 'userAccount.json5');
  const USER = { username: '__testRevoked', email: 'revoked@test.ital8cms.dev' };
  const status = async (page, url) => (await page.request.get(url, { maxRedirects: 0 })).status();

  test('role changes apply at once, a new password logs out', async ({ page, browser, baseURL }) => {
    await loginAs(page, TEST_USERS.root);
    const asRoot = (data) => postWithCsrf(page, '/api/adminUsers/usertUser', { data: { ...USER, password: TEST_PASSWORD, ...data } });
    expect(await (await asRoot({ roleIds: [1], isNewUser: true })).json()).toHaveProperty('success');

    const other = await (await browser.newContext({ baseURL })).newPage();
    await loginAs(other, USER);
    expect(await status(other, '/api/adminUsers/userList')).toBe(200);

    // Only the role, by hand: still logged in, without the old powers
    await updateJson5Serialized(ACCOUNTS, (fresh) => { fresh.users[USER.username].roleIds = [3]; return fresh; });
    expect(await status(other, '/api/adminUsers/userList')).toBe(403);
    expect(await status(other, '/api/adminUsers/getCurrentUser')).toBe(200);

    // From the panel the password is written too: logged out
    await asRoot({ roleIds: [1], isNewUser: false });
    expect(await status(other, '/api/adminUsers/getCurrentUser')).toBe(401);
    expect(await status(page, '/api/adminUsers/userList')).toBe(200);
    await other.context().close();
  });

  test('changing your own password keeps this session and closes the others', async ({ browser, baseURL }) => {
    const [here, there] = await Promise.all([1, 2].map(async () => (await browser.newContext({ baseURL })).newPage()));
    await updateJson5Serialized(ACCOUNTS, (fresh) => {
      fresh.users.__testOwnPassword = { ...fresh.users[TEST_USERS.editor.username], email: 'own@test.ital8cms.dev' };
      return fresh;
    });
    for (const p of [here, there]) await loginAs(p, { username: '__testOwnPassword' });

    const response = await postWithCsrf(here, '/api/adminUsers/updateUserProfile', {
      data: { currentPassword: TEST_PASSWORD, newPassword: 'AnotherPass-456' }
    });
    expect(await response.json()).toHaveProperty('success');
    expect(await status(here, '/api/adminUsers/getCurrentUser')).toBe(200);
    expect(await status(there, '/api/adminUsers/getCurrentUser')).toBe(401);
    await Promise.all([here, there].map((p) => p.context().close()));
  });
});

const TEXT = 'Chi cura l\'area "riservata" & <b>nient\'altro</b> &amp; basta';
const USER = { username: 'e2eDangelo', email: 'd\'angelo+"x"&co@example.com' };

test.describe('users and roles, with the texts people write', () => {
  test.describe.configure({ mode: 'serial' });

  /** @type {import('@playwright/test').Page} */
  let page;
  /** @type {string[]} what the pages said in their dialogs */
  const said = [];
  let rolesBefore;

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
