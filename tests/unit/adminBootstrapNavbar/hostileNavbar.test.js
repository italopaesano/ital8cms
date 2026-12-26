/**
 * A navbar is written by whoever has role 1 and opened, in the panel, also by a root: no
 * field of it may become code in the browser of the second. The two renderers, the one of
 * the site and the one of the preview, get the same hostile file, field by field.
 */

'use strict';

const adminBootstrapNavbar = require('../../../plugins/adminBootstrapNavbar/main');
const navbarRenderer = require('../../../plugins/bootstrapNavbar/lib/navbarRenderer');
const { drawableItems } = navbarRenderer;

const HOSTILE = `"'><img src=x onerror=alert(1)>`;
const ITEM_FIELDS = ['type', 'label', 'href', 'icon', 'target', 'showWhen', 'requiresAuth', 'allowedRoles'];
const SETTINGS = ['type', 'id', 'colorScheme', 'bgClass', 'expandAt', 'containerClass', 'autoActive', 'offcanvasAlways', 'position'];

/** Every place of the file where the text can be, alone and inside a list. */
const files = [HOSTILE, [HOSTILE], [HOSTILE, 1]].flatMap((value) => [
  ...ITEM_FIELDS.flatMap((field) => {
    const item = { label: 'A', href: '/', requiresAuth: true, [field]: value };
    return [
      [`${field} of an item`, { settings: { id: 'x' }, sections: { left: [item], right: [item] } }],
      [`${field} of a dropdown`, { settings: { id: 'x' }, sections: { left: [{ type: 'dropdown', items: [{ label: 'B', href: '/' }], ...item, ...(field === 'type' ? {} : { type: 'dropdown' }) }] } }],
      [`${field} inside a dropdown`, { settings: { id: 'x' }, sections: { left: [{ type: 'dropdown', label: 'D', items: [item] }] } }],
    ];
  }),
  ...SETTINGS.map((field) => [`settings.${field}`, { settings: { id: 'x', [field]: value }, sections: { left: [{ label: 'A', href: '/' }] } }]),
]);

beforeAll(() => {
  for (const method of ['log', 'warn', 'error']) jest.spyOn(console, method).mockImplementation(() => {});
  jest.spyOn(require('fs'), 'statSync').mockReturnValue({ mtimeMs: 1, size: 1, ino: 1 });
});
afterAll(() => jest.restoreAllMocks());

const onTheSite = (config) => ['horizontal', 'vertical', 'offcanvas'].map((type) => navbarRenderer.render(
  { name: 'x', settingsOverrides: config.settings.type === undefined ? { type } : {} },
  { filePath: '/www/p.ejs', href: 'http://localhost/', ctx: { session: { authenticated: true, user: { roleIds: [HOSTILE, 1] } } } },
  false, new Map([['/www/navbar.x.json5', { version: '1-1-1', config }]]),
)).join('\n');

async function inThePreview(config) {
  adminBootstrapNavbar.loadPlugin({ getPlugin: () => ({}), getSharedObject: () => null }, '');
  const { handler } = adminBootstrapNavbar.getRouteArray().find((route) => route.path === '/preview');
  const drawn = [];
  for (const type of ['horizontal', 'vertical', 'offcanvas']) {
    const ctx = { request: { body: { content: JSON.stringify({ ...config, settings: { type, ...config.settings } }) } } };
    await handler(ctx);
    expect(ctx.body.success).toBe(true);
    drawn.push(ctx.body.html);
  }
  return drawn.join('\n');
}

test.each(files)('%s', async (_place, config) => {
  for (const html of [onTheSite(config), await inThePreview(config)]) {
    expect(html).toContain('<nav');
    expect(html).not.toMatch(/<img|"'>/);
  }
});

test('the list of places is the one of the renderers: a new field must be tried here too', () => {
  const sources = ['plugins/bootstrapNavbar/lib/navbarRenderer.js', 'plugins/adminBootstrapNavbar/main.js']
    .map((file) => require('fs').readFileSync(require('path').join(__dirname, '../../..', file), 'utf8')).join('\n');
  const used = new Set([...sources.matchAll(/\b(?:item|subItem)\.([a-zA-Z]+)/g)].map((m) => m[1]));
  used.delete('items'); // the list itself: strange values in it are tried in navbarFile.test.js
  expect([...used].sort()).toEqual([...ITEM_FIELDS].sort());
  const settings = new Set([...sources.matchAll(/\bsettings\.([a-zA-Z]+)/g)].map((m) => m[1]));
  settings.delete('globalPrefix'); // not from the file
  expect([...settings].sort()).toEqual([...SETTINGS].sort());
  expect(drawableItems([null, 1, 'a', [], { a: 1 }])).toEqual([{ a: 1 }]);
});
