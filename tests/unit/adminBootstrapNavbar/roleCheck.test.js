/**
 * The page of the navbars checks that every role in `allowedRoles` exists. The roles
 * belong to adminUsers, which offers them: once this plugin opened userRole.json5 by
 * itself and, if it did not find it, stopped checking without saying a word.
 */

'use strict';

const { createCtxMock, runRoute } = require('../../../core/testHelpers');
const navbars = require('../../../plugins/adminBootstrapNavbar/main.js');

const NAVBAR = `{ "settings": { "id": "prova", "type": "horizontal" }, "sections": { "left": [
  { "type": "item", "label": "Uno", "href": "/", "requiresAuth": true, "allowedRoles": [0, 999] },
] } }`;

async function validate(getSharedObject) {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  navbars.loadPlugin({ getSharedObject, getPlugin: () => null });
  const route = navbars.getRouteArray().find((r) => r.method === 'POST' && r.path === '/validate');
  const { body } = await runRoute(route, createCtxMock({ method: 'POST', path: '/validate', body: { content: NAVBAR } }));
  return { said: JSON.stringify([...(body.errors || []), ...(body.warnings || [])]), warned: warn.mock.calls.flat().join('\n') };
}

afterEach(() => jest.restoreAllMocks());

test('a role that does not exist is reported', async () => {
  const { said } = await validate((name) => (name === 'adminUsers' ? { getRoles: () => ({ 0: { name: 'root' }, 1: { name: 'admin' } }) } : null));
  expect(said).toContain('999');
});

test('without adminUsers the check is skipped, and the log says so', async () => {
  const { said, warned } = await validate(() => null);
  expect(said).not.toContain('999');
  expect(warned).toContain('allowedRoles not checked');
});
