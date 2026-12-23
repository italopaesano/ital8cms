// @ts-check
const path = require('path');
const { test, expect } = require('@playwright/test');
const { updateJson5Serialized } = require('../../core/json5UpdateQueue');
const getPluginDataFolder = require('../../core/pluginDataFolder');
const { TEST_PASSWORD, TEST_USERS, URLS } = require('./testConstants');
const { postWithCsrf } = require('./csrfHelper');

/**
 * E2E Tests: Access Control System
 *
 * Testa il sistema di controllo accessi basato su pattern:
 * - Hardcoded rules (/admin/**)
 * - Custom rules (user profile)
 * - Default policy (public pages)
 * - Role-based access
 * - Access denied page
 * - Access control API endpoints
 */

// Helper: login via form submission
async function loginAs(page, username, password) {
  await page.goto(URLS.loginPage);
  await page.fill('input[name="username"]', username);
  await page.fill('input[name="password"]', password);
  await page.click('button[type="submit"]');
  await page.waitForLoadState('networkidle');
}

// ========================================================================
// Hardcoded Rules - /admin/** protection
// ========================================================================
test.describe('Hardcoded Rules - Admin Protection', () => {
  test('unauthenticated user should be redirected from /admin/', async ({ page }) => {
    const response = await page.request.get('/admin/', { maxRedirects: 0 });
    expect(response.status()).toBe(302);

    const location = response.headers()['location'];
    expect(location).toContain('login.ejs');
  });

  test('unauthenticated user should be redirected from /admin/systemSettings/', async ({ page }) => {
    const response = await page.request.get('/admin/systemSettings/index.ejs', {
      maxRedirects: 0
    });
    expect(response.status()).toBe(302);
  });

  test('admin user (role 1) should access /admin/', async ({ page }) => {
    await loginAs(page, TEST_USERS.admin.username, TEST_PASSWORD);
    const response = await page.goto('/admin/');
    expect(response.status()).toBe(200);
  });

  test('root user (role 0) should access /admin/', async ({ page }) => {
    await loginAs(page, TEST_USERS.root.username, TEST_PASSWORD);
    const response = await page.goto('/admin/');
    expect(response.status()).toBe(200);
  });

  test('editor user (role 2) should be denied from /admin/', async ({ page }) => {
    await loginAs(page, TEST_USERS.editor.username, TEST_PASSWORD);
    await page.goto('/admin/');
    // Editor is authenticated but has wrong role - should see access-denied page
    expect(page.url()).toContain('access-denied');
  });

  test('selfEditor user (role 3) should be denied from /admin/', async ({ page }) => {
    await loginAs(page, TEST_USERS.selfEditor.username, TEST_PASSWORD);
    await page.goto('/admin/');
    expect(page.url()).toContain('access-denied');
  });
});

// ========================================================================
// Custom Rules - User Profile Protection
// ========================================================================
test.describe('Custom Rules - User Profile Protection', () => {
  test('unauthenticated user should be redirected from user profile', async ({ page }) => {
    const response = await page.request.get(URLS.userProfile, { maxRedirects: 0 });
    expect(response.status()).toBe(302);
  });

  test('any authenticated user should access user profile (allowedRoles: [])', async ({ page }) => {
    // Editor (role 2) - allowed because allowedRoles is empty (any auth)
    await loginAs(page, TEST_USERS.editor.username, TEST_PASSWORD);
    const response = await page.goto(URLS.userProfile);
    expect(response.status()).toBe(200);
  });

  test('selfEditor should access user profile (allowedRoles: [])', async ({ page }) => {
    await loginAs(page, TEST_USERS.selfEditor.username, TEST_PASSWORD);
    const response = await page.goto(URLS.userProfile);
    expect(response.status()).toBe(200);
  });
});

// ========================================================================
// Default Policy - Public Pages
// ========================================================================
test.describe('Default Policy - Public Access', () => {
  test('public pages should be accessible without login (default: allow)', async ({ page }) => {
    const response = await page.goto('/');
    expect(response.status()).toBe(200);
  });

  test('login page should be accessible (no matching rule, default: allow)', async ({ page }) => {
    const response = await page.goto(URLS.loginPage);
    expect(response.status()).toBe(200);
  });
});

// ========================================================================
// Access Denied Page
// ========================================================================
test.describe('Access Denied Page', () => {
  test('access denied page should load for authenticated wrong-role user', async ({ page }) => {
    await loginAs(page, TEST_USERS.editor.username, TEST_PASSWORD);

    // Try to access admin - should be redirected to access-denied
    await page.goto('/admin/');
    await expect(page.locator('body')).toBeVisible();
    expect(page.url()).toContain('access-denied');
  });

  test('access denied page should be viewable', async ({ page }) => {
    // Access denied page itself should be publicly accessible
    const response = await page.goto(URLS.accessDenied);
    expect(response.status()).toBe(200);
  });
});

// ========================================================================
// Access Control API Endpoints
// ========================================================================
test.describe('Access Control API - Admin Only', () => {
  test('rules API should reject unauthenticated requests', async ({ page }) => {
    const response = await page.request.get('/api/adminAccessControl/rules', {
      maxRedirects: 0
    });
    expect([401, 302, 403]).toContain(response.status());
  });

  test('rules-json API should reject unauthenticated requests', async ({ page }) => {
    const response = await page.request.get('/api/adminAccessControl/rules-json', {
      maxRedirects: 0
    });
    expect([401, 302, 403]).toContain(response.status());
  });

  test('admin user should access rules API', async ({ page }) => {
    await loginAs(page, TEST_USERS.admin.username, TEST_PASSWORD);

    const response = await page.request.get('/api/adminAccessControl/rules');
    expect(response.status()).toBe(200);

    const data = await response.json();
    expect(data.success).toBe(true);
    expect(data.data).toHaveProperty('hardcodedRules');
    expect(data.data).toHaveProperty('customRules');
    expect(data.data).toHaveProperty('defaultPolicy');
  });

  test('admin user should access rules-json API', async ({ page }) => {
    await loginAs(page, TEST_USERS.admin.username, TEST_PASSWORD);

    const response = await page.request.get('/api/adminAccessControl/rules-json');
    expect(response.status()).toBe(200);

    const data = await response.json();
    expect(data.success).toBe(true);
    expect(typeof data.data).toBe('string'); // JSON5 string
  });

  test('test-access API should work for admin', async ({ page }) => {
    await loginAs(page, TEST_USERS.admin.username, TEST_PASSWORD);

    const response = await postWithCsrf(page, '/api/adminAccessControl/test-access', {
      data: {
        url: '/admin/dashboard',
        roleIds: [2] // editor role
      }
    });
    expect(response.status()).toBe(200);

    const data = await response.json();
    expect(data.success).toBe(true);
    expect(data.data).toHaveProperty('allowed');
    // Editor should NOT be allowed to admin
    expect(data.data.allowed).toBe(false);
  });

  test('test-access should confirm admin role is allowed', async ({ page }) => {
    await loginAs(page, TEST_USERS.admin.username, TEST_PASSWORD);

    const response = await postWithCsrf(page, '/api/adminAccessControl/test-access', {
      data: {
        url: '/admin/dashboard',
        roleIds: [1] // admin role
      }
    });
    expect(response.status()).toBe(200);

    const data = await response.json();
    expect(data.data.allowed).toBe(true);
  });
});

// ========================================================================
// Multiple Roles - Access with Combined Roles
// ========================================================================
test.describe('Role Verification via Test-Access API', () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, TEST_USERS.root.username, TEST_PASSWORD);
  });

  test('root role (0) should be allowed to admin', async ({ page }) => {
    const response = await postWithCsrf(page, '/api/adminAccessControl/test-access', {
      data: { url: '/admin/', roleIds: [0] }
    });
    const data = await response.json();
    expect(data.data.allowed).toBe(true);
  });

  test('editor role (2) should be denied from admin', async ({ page }) => {
    const response = await postWithCsrf(page, '/api/adminAccessControl/test-access', {
      data: { url: '/admin/', roleIds: [2] }
    });
    const data = await response.json();
    expect(data.data.allowed).toBe(false);
  });

  test('selfEditor role (3) should be denied from admin', async ({ page }) => {
    const response = await postWithCsrf(page, '/api/adminAccessControl/test-access', {
      data: { url: '/admin/', roleIds: [3] }
    });
    const data = await response.json();
    expect(data.data.allowed).toBe(false);
  });

  test('user profile should be accessible by any authenticated user', async ({ page }) => {
    const response = await postWithCsrf(page, '/api/adminAccessControl/test-access', {
      data: { url: '/pluginPages/adminUsers/userProfile.ejs', roleIds: [3] }
    });
    const data = await response.json();
    expect(data.data.allowed).toBe(true);
  });

  test('public page should be accessible by unauthenticated user', async ({ page }) => {
    const response = await postWithCsrf(page, '/api/adminAccessControl/test-access', {
      data: { url: '/some-public-page.ejs', roleIds: [] }
    });
    const data = await response.json();
    // Default policy is "allow", but checkAccess with empty roleIds...
    // The test-access endpoint passes user = { roleIds: [] }
    expect(data.data.allowed).toBe(true);
  });
});

// ========================================================================
// Root (0) manages the server, admin (1) manages the site
// ========================================================================
test.describe('Role separation: root vs admin', () => {
  const ROOT_ONLY_PAGES = [
    '/admin/pagesManagment/index.ejs', '/admin/pluginsManagment/index.ejs',
    '/admin/systemSettings/index.ejs', '/admin/themesManagment/install.ejs',
  ];
  const ROOT_ONLY_APIS = ['/api/admin/pages', '/api/admin/plugins', '/api/admin/systemSettings/config'];
  const ROOT_ONLY_SECTIONS = ['pagesManagment', 'pluginsManagment', 'systemSettings'];

  const statusOf = async (page, url) => (await page.request.get(url, { maxRedirects: 0 })).status();
  const menuIds = async (page) => (await (await page.request.get('/api/admin/admin/adminSections')).json())
    .data.sections.map((s) => s.id);

  test('admin (role 1) cannot open root-only pages, APIs and menu entries', async ({ page }) => {
    await loginAs(page, TEST_USERS.admin.username, TEST_PASSWORD);
    for (const url of ROOT_ONLY_PAGES) expect([url, await statusOf(page, url)]).toEqual([url, 302]);
    for (const url of ROOT_ONLY_APIS) expect([url, await statusOf(page, url)]).toEqual([url, 403]);

    const ids = await menuIds(page);
    expect(ids).toEqual(expect.arrayContaining(['usersManagment', 'themesManagment', 'mediaManagement']));
    expect(ids.filter((id) => ROOT_ONLY_SECTIONS.includes(id))).toEqual([]);
  });

  test('root (role 0) can open all of them', async ({ page }) => {
    await loginAs(page, TEST_USERS.root.username, TEST_PASSWORD);
    for (const url of [...ROOT_ONLY_PAGES, ...ROOT_ONLY_APIS]) expect([url, await statusOf(page, url)]).toEqual([url, 200]);
    expect(await menuIds(page)).toEqual(expect.arrayContaining(ROOT_ONLY_SECTIONS));
  });

  test('admin (role 1) cannot create a root user', async ({ page }) => {
    await loginAs(page, TEST_USERS.admin.username, TEST_PASSWORD);
    const response = await postWithCsrf(page, '/api/adminUsers/usertUser', {
      data: { username: '__testEscalation', email: 'esc@test.ital8cms.dev', password: TEST_PASSWORD, roleIds: [0], isNewUser: true }
    });
    expect((await response.json()).error).toContain('root');
  });
});

// ========================================================================
// Open sessions follow the account
// ========================================================================
test.describe('Open sessions follow the account', () => {
  const ACCOUNTS = path.join(getPluginDataFolder(path.join(__dirname, '../../plugins/adminUsers')), 'userAccount.json5');
  const USER = { username: '__testRevoked', email: 'revoked@test.ital8cms.dev' };
  const status = async (page, url) => (await page.request.get(url, { maxRedirects: 0 })).status();

  test('role changes apply at once, a new password logs out', async ({ page, browser, baseURL }) => {
    await loginAs(page, TEST_USERS.root.username, TEST_PASSWORD);
    const asRoot = (data) => postWithCsrf(page, '/api/adminUsers/usertUser', { data: { ...USER, password: TEST_PASSWORD, ...data } });
    expect(await (await asRoot({ roleIds: [1], isNewUser: true })).json()).toHaveProperty('success');

    const other = await (await browser.newContext({ baseURL })).newPage();
    await loginAs(other, USER.username, TEST_PASSWORD);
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
    for (const p of [here, there]) await loginAs(p, '__testOwnPassword', TEST_PASSWORD);

    const response = await postWithCsrf(here, '/api/adminUsers/updateUserProfile', {
      data: { currentPassword: TEST_PASSWORD, newPassword: 'AnotherPass-456' }
    });
    expect(await response.json()).toHaveProperty('success');
    expect(await status(here, '/api/adminUsers/getCurrentUser')).toBe(200);
    expect(await status(there, '/api/adminUsers/getCurrentUser')).toBe(401);
    await Promise.all([here, there].map((p) => p.context().close()));
  });
});
