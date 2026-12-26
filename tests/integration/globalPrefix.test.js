/**
 * Integration Tests per globalPrefix
 * Verifica che il globalPrefix sia applicato correttamente a tutte le route e configurazioni
 */

const fs = require('fs');
const path = require('path');
const loadJson5 = require('../../core/loadJson5');

describe('GlobalPrefix Configuration', () => {
  const configPath = path.join(__dirname, '../../ital8Config.json5');
  let originalConfig;

  beforeAll(() => {
    // Backup della configurazione originale
    originalConfig = fs.readFileSync(configPath, 'utf8');
  });

  afterAll(() => {
    // Ripristina la configurazione originale
    fs.writeFileSync(configPath, originalConfig, 'utf8');
  });

  describe('Config Loading', () => {
    test('ital8Config.json5 contiene globalPrefix', () => {
      const config = loadJson5(configPath);
      expect(config).toHaveProperty('globalPrefix');
    });

    test('globalPrefix è una stringa', () => {
      const config = loadJson5(configPath);
      expect(typeof config.globalPrefix).toBe('string');
    });

    test('globalPrefix vuoto è valido (retrocompatibilità)', () => {
      const config = loadJson5(configPath);
      // Può essere vuoto o avere un valore
      expect(config.globalPrefix).toBeDefined();
      expect(typeof config.globalPrefix).toBe('string');
    });
  });

  describe('Path Construction', () => {
    test('route API costruite correttamente con globalPrefix vuoto', () => {
      const config = { globalPrefix: '', apiPrefix: 'api' };
      const apiPath = `${config.globalPrefix}/${config.apiPrefix}`;
      expect(apiPath).toBe('/api');
    });

    test('route API costruite correttamente con globalPrefix impostato', () => {
      const config = { globalPrefix: '/cms1', apiPrefix: 'api' };
      const apiPath = `${config.globalPrefix}/${config.apiPrefix}`;
      expect(apiPath).toBe('/cms1/api');
    });

    test('route admin costruite correttamente con globalPrefix', () => {
      const config = { globalPrefix: '/blog', adminPrefix: 'admin' };
      const adminPath = `${config.globalPrefix}/${config.adminPrefix}`;
      expect(adminPath).toBe('/blog/admin');
    });

    test('theme resources costruite correttamente con globalPrefix', () => {
      const config = { globalPrefix: '/shop', publicThemeResourcesPrefix: 'public-theme-resources' };
      const themePath = `${config.globalPrefix}/${config.publicThemeResourcesPrefix}`;
      expect(themePath).toBe('/shop/public-theme-resources');
    });

    test('percorsi multipli con stesso globalPrefix', () => {
      const config = {
        globalPrefix: '/cms1',
        apiPrefix: 'api',
        adminPrefix: 'admin',
        publicThemeResourcesPrefix: 'public-theme-resources'
      };

      const paths = {
        api: `${config.globalPrefix}/${config.apiPrefix}`,
        admin: `${config.globalPrefix}/${config.adminPrefix}`,
        theme: `${config.globalPrefix}/${config.publicThemeResourcesPrefix}`
      };

      expect(paths.api).toBe('/cms1/api');
      expect(paths.admin).toBe('/cms1/admin');
      expect(paths.theme).toBe('/cms1/public-theme-resources');
    });
  });

  describe('GlobalPrefix Validation', () => {
    test('globalPrefix deve iniziare con / se non vuoto', () => {
      const validPrefixes = ['', '/cms1', '/blog', '/shop', '/subdirectory'];
      const invalidPrefixes = ['cms1', 'blog/', '/cms1/', 'path/to/cms'];

      validPrefixes.forEach(prefix => {
        if (prefix !== '') {
          expect(prefix.startsWith('/')).toBe(true);
          expect(prefix.endsWith('/')).toBe(false);
        }
      });

      invalidPrefixes.forEach(prefix => {
        const isValid = prefix === '' || (prefix.startsWith('/') && !prefix.endsWith('/'));
        if (prefix !== '') {
          expect(isValid).toBe(false);
        }
      });
    });

    test('globalPrefix non deve contenere spazi', () => {
      const validPrefixes = ['/cms1', '/blog', '/my-shop'];
      const invalidPrefixes = ['/cms 1', '/ blog', '/my shop'];

      validPrefixes.forEach(prefix => {
        expect(prefix.includes(' ')).toBe(false);
      });

      invalidPrefixes.forEach(prefix => {
        expect(prefix.includes(' ')).toBe(true);
      });
    });

    test('globalPrefix non deve contenere caratteri speciali problematici', () => {
      const validPrefixes = ['/cms1', '/blog', '/my-shop', '/cms_test'];
      const invalidPrefixes = ['/cms?1', '/blog#', '/my shop', '/cms@test'];

      validPrefixes.forEach(prefix => {
        // Caratteri validi: lettere, numeri, -, _
        expect(/^\/[a-zA-Z0-9_-]+$/.test(prefix)).toBe(true);
      });

      invalidPrefixes.forEach(prefix => {
        expect(/^\/[a-zA-Z0-9_-]+$/.test(prefix)).toBe(false);
      });
    });
  });

  describe('Session Path Configuration', () => {
    test('session path usa globalPrefix se impostato', () => {
      const config = { globalPrefix: '/cms1' };
      const sessionPath = config.globalPrefix || '/';
      expect(sessionPath).toBe('/cms1');
    });

    test('session path usa / se globalPrefix è vuoto', () => {
      const config = { globalPrefix: '' };
      const sessionPath = config.globalPrefix || '/';
      expect(sessionPath).toBe('/');
    });

    test('session path non termina con /', () => {
      const prefixes = ['/cms1', '/blog', '/shop'];
      prefixes.forEach(prefix => {
        expect(prefix.endsWith('/')).toBe(false);
      });
    });
  });

  describe('Multi-CMS Scenario', () => {
    test('simulazione di 3 CMS con prefissi diversi', () => {
      const cms1 = {
        globalPrefix: '/cms1',
        apiPrefix: 'api',
        adminPrefix: 'admin'
      };

      const cms2 = {
        globalPrefix: '/cms2',
        apiPrefix: 'api',
        adminPrefix: 'admin'
      };

      const cms3 = {
        globalPrefix: '/blog',
        apiPrefix: 'api',
        adminPrefix: 'admin'
      };

      // Verifica che i percorsi non si sovrappongano
      const paths = [
        `${cms1.globalPrefix}/${cms1.apiPrefix}`,
        `${cms2.globalPrefix}/${cms2.apiPrefix}`,
        `${cms3.globalPrefix}/${cms3.apiPrefix}`
      ];

      const uniquePaths = new Set(paths);
      expect(uniquePaths.size).toBe(3);
      expect(paths).toEqual(['/cms1/api', '/cms2/api', '/blog/api']);
    });

    test('CMS con globalPrefix vuoto non interferisce con altri', () => {
      const rootCms = { globalPrefix: '', apiPrefix: 'api' };
      const subCms = { globalPrefix: '/cms1', apiPrefix: 'api' };

      const rootPath = `${rootCms.globalPrefix}/${rootCms.apiPrefix}`;
      const subPath = `${subCms.globalPrefix}/${subCms.apiPrefix}`;

      expect(rootPath).toBe('/api');
      expect(subPath).toBe('/cms1/api');
      expect(rootPath).not.toBe(subPath);
    });
  });

  describe('PassData Integration', () => {
    test('globalPrefix disponibile in passData per template EJS', () => {
      const config = loadJson5(configPath);

      // Simula passData come costruito in index.js
      const passData = {
        globalPrefix: config.globalPrefix,
        apiPrefix: config.apiPrefix,
        adminPrefix: config.adminPrefix
      };

      expect(passData).toHaveProperty('globalPrefix');
      expect(typeof passData.globalPrefix).toBe('string');
    });

    test('passData costruisce URL completi correttamente', () => {
      const passData = {
        globalPrefix: '/cms1',
        apiPrefix: 'api',
        adminPrefix: 'admin'
      };

      // Simula costruzione URL in template EJS
      const apiUrl = `${passData.globalPrefix}/${passData.apiPrefix}/plugin/endpoint`;
      const adminUrl = `${passData.globalPrefix}/${passData.adminPrefix}/section`;

      expect(apiUrl).toBe('/cms1/api/plugin/endpoint');
      expect(adminUrl).toBe('/cms1/admin/section');
    });
  });

  describe('Reserved URLs Configuration', () => {
    test('urlsReserved includono globalPrefix', () => {
      const config = {
        globalPrefix: '/cms1',
        adminPrefix: 'admin',
        apiPrefix: 'api',
        viewsPrefix: 'views',
        publicThemeResourcesPrefix: 'public-theme-resources',
        adminThemeResourcesPrefix: 'admin-theme-resources'
      };

      const urlsReserved = [
        `${config.globalPrefix}/${config.adminPrefix}`,
        `${config.globalPrefix}/${config.apiPrefix}`,
        `${config.globalPrefix}/${config.viewsPrefix}`,
        `${config.globalPrefix}/${config.publicThemeResourcesPrefix}`,
        `${config.globalPrefix}/${config.adminThemeResourcesPrefix}`
      ];

      expect(urlsReserved).toEqual([
        '/cms1/admin',
        '/cms1/api',
        '/cms1/views',
        '/cms1/public-theme-resources',
        '/cms1/admin-theme-resources'
      ]);
    });

    test('urlsReserved con globalPrefix vuoto', () => {
      const config = {
        globalPrefix: '',
        adminPrefix: 'admin',
        apiPrefix: 'api'
      };

      const urlsReserved = [
        `${config.globalPrefix}/${config.adminPrefix}`,
        `${config.globalPrefix}/${config.apiPrefix}`
      ];

      expect(urlsReserved).toEqual(['/admin', '/api']);
    });
  });

  describe('Edge Cases', () => {
    test('globalPrefix con sottopercorso multiplo è formattato correttamente', () => {
      // Anche se non raccomandato, verifica che funzioni
      const config = { globalPrefix: '/path/to/cms' };
      const apiPath = `${config.globalPrefix}/api`;
      expect(apiPath).toBe('/path/to/cms/api');
    });

    test('globalPrefix con numeri è valido', () => {
      const config = { globalPrefix: '/cms1', apiPrefix: 'api' };
      const apiPath = `${config.globalPrefix}/${config.apiPrefix}`;
      expect(apiPath).toBe('/cms1/api');
    });

    test('globalPrefix con trattini è valido', () => {
      const config = { globalPrefix: '/my-cms', apiPrefix: 'api' };
      const apiPath = `${config.globalPrefix}/${config.apiPrefix}`;
      expect(apiPath).toBe('/my-cms/api');
    });

    test('globalPrefix con underscore è valido', () => {
      const config = { globalPrefix: '/my_cms', apiPrefix: 'api' };
      const apiPath = `${config.globalPrefix}/${config.apiPrefix}`;
      expect(apiPath).toBe('/my_cms/api');
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The tests above build strings and compare them with themselves: they were green
// while, with a globalPrefix, nobody could log in and the reserved folders were
// served to anyone. The ones below run the real plugins with a prefix configured.
// ─────────────────────────────────────────────────────────────────────────────
describe('i plugin veri, con globalPrefix configurato', () => {
  const ROOT = path.join(__dirname, '../..');

  /** Loads a module as it would be on an instance mounted under `prefix`. */
  function loadWithPrefix(relativePath, prefix) {
    let loaded;
    jest.isolateModules(() => {
      jest.doMock('../../core/loadJson5', () => {
        const real = jest.requireActual('../../core/loadJson5');
        return Object.assign((file, ...rest) => {
          const data = real(file, ...rest);
          if (String(file).endsWith('adminUsers/pluginConfig.json5')) return { ...data, custom: { ...data.custom, loggedReservedPrefix: ['/reserved', '/private'] } };
          return path.basename(String(file)) === 'ital8Config.json5' ? { ...data, globalPrefix: prefix } : data;
        }, real);
      });
      loaded = require(path.join(ROOT, relativePath));
    });
    jest.dontMock('../../core/loadJson5');
    return loaded;
  }

  const request = async (middleware, ctxPath, session = null) => {
    const ctx = { path: ctxPath, method: 'GET', session, status: 200 };
    let served = false;
    await middleware(ctx, async () => { served = true; });
    return { path: ctxPath, served, status: ctx.status };
  };

  describe.each([['senza prefisso', ''], ['con /cms', '/cms']])('%s', (_, prefix) => {
    test('le cartelle riservate non si aprono senza login', async () => {
      const [middleware] = loadWithPrefix('plugins/adminUsers/main.js', prefix).getMiddlewareToAdd({});
      for (const folder of ['/reserved', '/private']) {
        const target = `${prefix}${folder}/x.html`;
        expect(await request(middleware, target)).toEqual({ path: target, served: false, status: 401 });
        const logged = await request(middleware, target, { authenticated: true, user: { username: 'u', roleIds: [2] } });
        expect(logged).toEqual({ path: target, served: true, status: 200 });
      }
      expect((await request(middleware, `${prefix}/about.ejs`)).served).toBe(true);
    });

    test('il pannello riceve X-Frame-Options', () => {
      const { createSecurityHeaders } = require('../../core/priorityMiddlewares/securityHeaders');
      const conf = { ...loadJson5(configPathOf(ROOT)), globalPrefix: prefix };
      const { context, headers } = createSecurityHeaders({ ital8Conf: conf }).settingsFor(`${prefix}/${conf.adminPrefix}/index.ejs`);
      expect({ context, frame: Object.fromEntries(headers)['X-Frame-Options'] }).toEqual({ context: 'admin', frame: 'DENY' });
    });

    test('gli indirizzi emessi restano dentro il prefisso', () => {
      const bootstrap = loadWithPrefix('plugins/bootstrap/main.js', prefix);
      expect(bootstrap.getObjectToShareToOthersPlugin('x').cssUrl).toBe(`${prefix}/api/bootstrap/css/bootstrap.min.css`);
      expect(bootstrap.getHooksPage().get('head')({})).toContain(`href='${prefix}/api/bootstrap/`);

      const media = loadWithPrefix('plugins/media/main.js', prefix).getObjectToShareToWebPages();
      expect(media.getMediaUrl('sub/foto.jpg')).toBe(`${prefix}/media/sub/foto.jpg`);
    });

    test('analytics riconosce il traffico del pannello e scarta quello delle API', () => {
      const { buildEvent } = require('../../plugins/analytics/lib/eventCollector');
      const event = (p) => buildEvent({ path: prefix + p, ip: '1.2.3.4', method: 'GET', status: 200, get: () => '' }, Date.now(), {}, ['/api/'], 'admin', prefix);
      expect(event('/admin/index.ejs').isAdmin).toBe(true);
      expect(event('/about.ejs').isAdmin).toBe(false);
      expect(event('/api/x/y')).toBeNull();
    });
  });

  test('urlRedirect: le regole si scrivono senza prefisso, la destinazione lo riceve', async () => {
    const os = require('os');
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'urlRedirect-'));
    fs.writeFileSync(path.join(folder, 'redirectMap.json5'), JSON.stringify({ redirects: [
      { from: '/vecchia', to: '/nuova', type: 301 },
      { from: '/fuori', to: 'https://example.com/x', type: 302 },
    ] }));
    const plugin = loadWithPrefix('plugins/urlRedirect/main.js', '/cms');
    const real = loadJson5(path.join(ROOT, 'plugins/urlRedirect/pluginConfig.default.json5'));
    fs.writeFileSync(path.join(folder, 'pluginConfig.json5'), JSON.stringify({ ...real, custom: { ...real.custom, allowExternalRedirects: true, enableHitCounter: false, enableLogging: false } }));
    await plugin.loadPlugin({}, folder);
    const [middleware] = plugin.getMiddlewareToAdd({});
    const go = async (p) => {
      const ctx = { path: p, method: 'GET', querystring: '', redirect(to) { this.location = to; } };
      await middleware(ctx, async () => {});
      return ctx.location;
    };
    try {
      expect(await go('/cms/vecchia')).toBe('/cms/nuova');
      expect(await go('/cms/fuori')).toBe('https://example.com/x');
    } finally {
      if (plugin.shutdownPlugin) await plugin.shutdownPlugin({}, folder, { reason: 'test' });
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});

function configPathOf(root) { return path.join(root, 'ital8Config.json5'); }

describe('censimento: chi confronta toglie il prefisso, chi emette lo mette', () => {
  const ROOT = path.join(__dirname, '../..');
  const SKIP = new Set(['node_modules', 'tests', 'migrations', 'testHelpers', 'data']);

  function listFiles(dir, extensions, found = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) listFiles(full, extensions, found);
      else if (entry.isFile() && extensions.some((e) => entry.name.endsWith(e))) found.push(full);
    }
    return found;
  }

  /** Code lines only: whole-line comments are dropped. */
  const codeLines = (file) => fs.readFileSync(file, 'utf8').split('\n')
    .map((text, i) => ({ text: text.trim(), line: i + 1 }))
    .filter(({ text }) => !/^(\*|\/\/|\/\*|<%#)/.test(text));
  const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');

  // Files that read ctx.path WITHOUT comparing it with a configured path.
  const NOT_COMPARED = {
    'core/priorityMiddlewares/priorityMiddlewares.js': 'controlla la FORMA del path, non dove punta',
    'plugins/sentinel/main.js': 'log dell\'evento e ricerca di un token casuale; le regole passano da buildSubject()',
    'plugins/sentinel/lib/ruleTracer.js': 'ricerca di un token casuale (canary)',
    'plugins/seo/lib/metaTagGenerator.js': 'EMETTE il canonical: serve il path servito',
    'plugins/simpleI18n/main.js': 'solo log',
    'plugins/idleWatch/main.js': 'solo diagnostica',
  };
  // Lines, in files that do compare, where the served path is the right one.
  const SERVED_ON_PURPOSE = [/console\.|logger\./, /^path: ctx(\.| && )/, /accessResult\.reason/, /const urlPath = ctx\.path; \/\/ recorded as served/];

  test('ogni confronto su ctx.path passa da pathWithoutPrefix', () => {
    const problems = [];
    const used = new Set();
    for (const file of [...listFiles(path.join(ROOT, 'core'), ['.js']), ...listFiles(path.join(ROOT, 'plugins'), ['.js'])]) {
      for (const { text, line } of codeLines(file)) {
        if (!/\bctx\.path\b/.test(text)) continue;
        if (NOT_COMPARED[rel(file)]) { used.add(rel(file)); continue; }
        // isReservedPath() and zoneOf() read the address themselves.
        if (/pathWithoutPrefix\(ctx\.path|isReservedPath\(ctx\.path\)|zoneOf\(ctx\.path\)/.test(text)) continue;
        if (SERVED_ON_PURPOSE.some((re) => re.test(text))) continue;
        problems.push(`${rel(file)}:${line}  ${text.slice(0, 110)}`);
      }
    }
    if (problems.length > 0) {
      throw new Error('ctx.path confrontato così com\'è:\n' + problems.map((p) => `  • ${p}`).join('\n')
        + '\n\nLe regole di config sono scritte SENZA prefisso e in chiaro: con globalPrefix, o con una\n'
        + 'lettera scritta %61, il confronto non riesce, in silenzio — e se la regola proteggeva\n'
        + 'qualcosa, smette di farlo. Usa pathWithoutPrefix() di core/pathZoneResolver.js, oppure\n'
        + 'dichiara il file in NOT_COMPARED.');
    }
    expect(Object.keys(NOT_COMPARED).filter((f) => !used.has(f))).toEqual([]);
  });

  // Addresses written by hand that leave the instance as soon as a prefix is set.
  const HARDCODED = [
    [/(?:href|src|action)=["']\/(?:["'?#]|(?:api|admin|pluginPages|media)[/"'])/, 'indirizzo cablato'],
    [/fetch\(["'`]\/(?:api|admin)\//, 'fetch con indirizzo cablato'],
    [/["'`=]\/\$\{(?:ital8Conf|config|conf)\.\w+Prefix/, 'prefisso di sezione senza globalPrefix davanti'],
  ];
  const EMIT_EXEMPT = {
    'plugins/admin/main.js': 'path di una ROTTA, a cui il prefisso lo antepone loadRoutes()',
    'core/admin/adminSystem.js': 'la riga passa da pathWithPrefix()',
  };

  test('nessuna pagina e nessun plugin emette un indirizzo che ignora il prefisso', () => {
    const problems = [];
    const files = [...listFiles(path.join(ROOT, 'core'), ['.js', '.ejs']), ...listFiles(path.join(ROOT, 'plugins'), ['.js', '.ejs']), ...listFiles(path.join(ROOT, 'themes'), ['.ejs'])];
    for (const file of files) {
      if (EMIT_EXEMPT[rel(file)]) continue;
      for (const { text, line } of codeLines(file)) {
        for (const [regex, why] of HARDCODED) {
          if (regex.test(text)) problems.push(`${rel(file)}:${line}  ${why}: ${text.slice(0, 100)}`);
        }
      }
    }
    if (problems.length > 0) {
      throw new Error('Indirizzi che con globalPrefix portano fuori dall\'istanza:\n' + problems.map((p) => `  • ${p}`).join('\n')
        + '\n\nNei template: /<%= passData.apiPrefix %>/… (comprende già il prefisso) o\n'
        + '<%= passData.globalPrefix %>/…; nel codice: ${ital8Conf.globalPrefix}/… o pathWithPrefix().');
    }
  });
});
