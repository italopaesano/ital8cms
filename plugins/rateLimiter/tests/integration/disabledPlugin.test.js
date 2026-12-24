/**
 * Test d'integrazione: con custom.enabled = false il plugin è inerte.
 * - getObjectToShareToOthersPlugin → null (i consumer saltano il guard con `if (rl)`)
 * - getMiddlewareToAdd → [] (nessun enforcement)
 *
 * File separato per avere un module registry fresco di main.js (engine = null).
 */

'use strict';

const { createPluginSandbox, createPluginSysMock, createCtxMock, runRoute } = require('../../../../core/testHelpers');

let sandbox;
let plugin;

beforeAll(async () => {
  sandbox = createPluginSandbox('rateLimiter', {
    pluginConfig: {
      active: 1,
      isInstalled: 1,
      custom: {
        enabled: false,
        defaults: {
          findWindowSeconds: 900,
          maxFailures: 5,
          shortBlockSeconds: 300,
          maxShortBlocks: 5,
          longBlockSeconds: 86400,
          escalationResetSeconds: 86400,
        },
      },
    },
  });
  sandbox.writeJson5('protectedRoutes.json5', { rules: [{ name: 'adminLogin' }] });

  plugin = require('../../main.js');
  await plugin.loadPlugin(createPluginSysMock(), sandbox.path);
});

afterAll(() => {
  if (sandbox) sandbox.cleanup();
});

test('getObjectToShareToOthersPlugin restituisce null quando disabilitato', () => {
  expect(plugin.getObjectToShareToOthersPlugin('adminUsers')).toBeNull();
});

test('getMiddlewareToAdd restituisce un array vuoto quando disabilitato', () => {
  expect(plugin.getMiddlewareToAdd({})).toEqual([]);
});

test('la GUI legge e salva ancora le configurazioni: è da lì che si riaccende', async () => {
  // Real service, real admin plugin: switched off, it shares only the configStore.
  expect(Object.keys(plugin.getObjectToShareToOthersPlugin('adminRateLimiter'))).toEqual(['configStore']);

  const admin = require('../../../adminRateLimiter/main.js');
  await admin.loadPlugin({ getSharedObject: (name, caller) => plugin.getObjectToShareToOthersPlugin(caller) });
  const route = (method, path) => admin.getRouteArray().find((r) => r.method === method && r.path === path);

  const rules = await runRoute(route('GET', '/rules'), createCtxMock({ path: '/rules' }));
  expect(rules.body).toMatchObject({ enabled: false, content: expect.stringContaining('adminLogin') });
  const config = await runRoute(route('GET', '/config'), createCtxMock({ path: '/config' }));
  expect(JSON.parse(config.body.content).defaults.maxFailures).toBe(5);

  const refused = await runRoute(route('POST', '/rules'), createCtxMock({ method: 'POST', body: { content: '{ "rules": [' } }));
  expect(refused.status).toBe(400);
  expect(sandbox.readFile('protectedRoutes.json5')).toContain('adminLogin');

  const on = { ...JSON.parse(config.body.content), enabled: true };
  const save = await runRoute(route('POST', '/config'), createCtxMock({ method: 'POST', body: { content: JSON.stringify(on) } }));
  expect(save.body).toMatchObject({ success: true });
  expect(JSON.parse((await runRoute(route('GET', '/config'), createCtxMock({ path: '/config' }))).body.content).enabled).toBe(true);
});
