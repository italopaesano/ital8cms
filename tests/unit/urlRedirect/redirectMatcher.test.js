/**
 * Unit tests for urlRedirect/lib/redirectMatcher.js
 */

const {
  findMatch,
  followRedirects,
  normalizePath,
  normalizeFrom,
  matchWildcard,
  matchRegex,
  buildDestination,
  appendQueryString,
} = require('../../../plugins/urlRedirect/lib/redirectMatcher');

// ── Helper: default config ──
function defaultConfig(overrides = {}) {
  return {
    enableHitCounter: true,
    hitCounterFlushInterval: 30,
    preserveQueryString: true,
    normalizeTrailingSlash: true,
    caseSensitive: true,
    enablePatternMatching: true,
    enableRegex: true,
    allowExternalRedirects: false,
    enableLogging: false,
    strictValidation: false,
    ...overrides,
  };
}

// ══════════════════════════════════════════
// normalizePath
// ══════════════════════════════════════════

describe('normalizePath', () => {
  test('removes trailing slash', () => {
    expect(normalizePath('/about/', defaultConfig())).toBe('/about');
  });

  test('does not remove trailing slash from root path', () => {
    expect(normalizePath('/', defaultConfig())).toBe('/');
  });

  test('keeps trailing slash when normalizeTrailingSlash is false', () => {
    expect(normalizePath('/about/', defaultConfig({ normalizeTrailingSlash: false }))).toBe('/about/');
  });

  test('lowercases when caseSensitive is false', () => {
    expect(normalizePath('/About/Page', defaultConfig({ caseSensitive: false }))).toBe('/about/page');
  });

  test('preserves case when caseSensitive is true', () => {
    expect(normalizePath('/About/Page', defaultConfig())).toBe('/About/Page');
  });

  test('applies both normalizations', () => {
    expect(normalizePath('/About/', defaultConfig({ caseSensitive: false }))).toBe('/about');
  });
});

// ══════════════════════════════════════════
// normalizeFrom
// ══════════════════════════════════════════

describe('normalizeFrom', () => {
  test('does not normalize regex patterns', () => {
    expect(normalizeFrom('regex:^/About/', defaultConfig({ caseSensitive: false }))).toBe('regex:^/About/');
  });

  test('normalizes non-regex patterns', () => {
    expect(normalizeFrom('/About/', defaultConfig({ caseSensitive: false }))).toBe('/about');
  });
});

// ══════════════════════════════════════════
// matchWildcard
// ══════════════════════════════════════════

describe('matchWildcard', () => {

  describe('single wildcard (*)', () => {
    test('matches single segment', () => {
      expect(matchWildcard('/blog/my-post', '/blog/*')).toBe('my-post');
    });

    test('does not match multiple segments', () => {
      expect(matchWildcard('/blog/2024/my-post', '/blog/*')).toBeNull();
    });

    test('matches with suffix', () => {
      expect(matchWildcard('/files/report.pdf', '/files/*.pdf')).toBe('report');
    });

    test('matches empty segment', () => {
      expect(matchWildcard('/blog/', '/blog/*')).toBe('');
    });

    test('does not match if prefix is wrong', () => {
      expect(matchWildcard('/news/post', '/blog/*')).toBeNull();
    });
  });

  describe('recursive wildcard (**)', () => {
    test('matches single segment', () => {
      expect(matchWildcard('/docs/guide', '/docs/**')).toBe('guide');
    });

    test('matches multiple segments', () => {
      expect(matchWildcard('/docs/guide/install/linux', '/docs/**')).toBe('guide/install/linux');
    });

    test('matches empty path', () => {
      expect(matchWildcard('/docs/', '/docs/**')).toBe('');
    });

    test('does not match if prefix is wrong', () => {
      expect(matchWildcard('/other/guide', '/docs/**')).toBeNull();
    });

    test('matches with suffix', () => {
      expect(matchWildcard('/docs/guide/index.html', '/docs/**/index.html')).toBe('guide');
    });
  });
});

// ══════════════════════════════════════════
// matchRegex
// ══════════════════════════════════════════

describe('matchRegex', () => {
  test('matches simple regex', () => {
    const result = matchRegex('/product/123', 'regex:^/product/(\\d+)$', defaultConfig());
    expect(result).not.toBeNull();
    expect(result[1]).toBe('123');
  });

  test('does not match when pattern does not match', () => {
    const result = matchRegex('/product/abc', 'regex:^/product/(\\d+)$', defaultConfig());
    expect(result).toBeNull();
  });

  test('case insensitive matching when caseSensitive is false', () => {
    const result = matchRegex('/Product/123', 'regex:^/product/(\\d+)$', defaultConfig({ caseSensitive: false }));
    expect(result).not.toBeNull();
  });

  test('case sensitive matching by default', () => {
    const result = matchRegex('/Product/123', 'regex:^/product/(\\d+)$', defaultConfig());
    expect(result).toBeNull();
  });

  test('normalizes trailing slash before regex matching', () => {
    const result = matchRegex('/product/123/', 'regex:^/product/(\\d+)$', defaultConfig());
    expect(result).not.toBeNull();
    expect(result[1]).toBe('123');
  });

  test('multiple capture groups', () => {
    const result = matchRegex('/blog/2024/my-post', 'regex:^/blog/(\\d{4})/(.+)$', defaultConfig());
    expect(result).not.toBeNull();
    expect(result[1]).toBe('2024');
    expect(result[2]).toBe('my-post');
  });
});

// ══════════════════════════════════════════
// buildDestination
// ══════════════════════════════════════════

describe('buildDestination', () => {
  test('exact match returns "to" as-is', () => {
    expect(buildDestination('/new-page', null, 'exact')).toBe('/new-page');
  });

  test('wildcard replaces * with captured segment', () => {
    expect(buildDestination('/articles/*', 'my-post', 'wildcard')).toBe('/articles/my-post');
  });

  test('wildcard replaces ** with captured path', () => {
    expect(buildDestination('/new/**', 'guide/install', 'wildcard')).toBe('/new/guide/install');
  });

  test('regex replaces $1 with captured group', () => {
    const captured = ['/product/123', '123'];
    expect(buildDestination('/products/$1', captured, 'regex')).toBe('/products/123');
  });

  test('regex replaces multiple capture groups', () => {
    const captured = ['/blog/2024/post', '2024', 'post'];
    expect(buildDestination('/archive/$1/$2', captured, 'regex')).toBe('/archive/2024/post');
  });

  test('regex handles missing capture group', () => {
    const captured = ['/product/123', '123'];
    expect(buildDestination('/products/$1/$2', captured, 'regex')).toBe('/products/123/');
  });

  test('wildcard with no * in destination returns as-is', () => {
    expect(buildDestination('/fixed-page', 'captured', 'wildcard')).toBe('/fixed-page');
  });

  test('wildcard with EMPTY captured segment substitutes "", not the literal *', () => {
    // captured === '' is falsy, same as null — but it means "matched zero
    // characters", not "no match". Treating it like null leaves a literal "*"
    // in the destination (e.g. "/articles/*" for a request to "/blog/").
    expect(buildDestination('/articles/*', '', 'wildcard')).toBe('/articles/');
  });

  test('recursive wildcard with EMPTY captured path substitutes "", not **', () => {
    expect(buildDestination('/help/**', '', 'wildcard')).toBe('/help/');
  });

  test('null captured (no match at all) still returns the pattern unchanged', () => {
    expect(buildDestination('/fixed', null, 'wildcard')).toBe('/fixed');
  });
});

// ══════════════════════════════════════════
// appendQueryString
// ══════════════════════════════════════════

describe('appendQueryString', () => {
  test('appends query string with ?', () => {
    expect(appendQueryString('/new', 'page=2&sort=name')).toBe('/new?page=2&sort=name');
  });

  test('appends query string with & when destination already has query', () => {
    expect(appendQueryString('/new?lang=en', 'page=2')).toBe('/new?lang=en&page=2');
  });

  test('returns destination unchanged when query is empty', () => {
    expect(appendQueryString('/new', '')).toBe('/new');
  });

  test('returns destination unchanged when query is undefined', () => {
    expect(appendQueryString('/new', undefined)).toBe('/new');
  });
});

// ══════════════════════════════════════════
// findMatch (integration of all matching logic)
// ══════════════════════════════════════════

describe('findMatch', () => {
  const rules = [
    { from: '/exact-page', to: '/new-exact', type: 301 },
    { from: '/blog/*', to: '/articles/*', type: 301 },
    { from: '/old-docs/**', to: '/docs/**', type: 301 },
    { from: 'regex:^/product/(\\d+)\\.html$', to: '/products/$1', type: 301 },
    { from: '/promo', to: '/offers', type: 302 },
  ];

  test('matches exact path', () => {
    const result = findMatch('/exact-page', rules, defaultConfig());
    expect(result).not.toBeNull();
    expect(result.matchType).toBe('exact');
    expect(result.destination).toBe('/new-exact');
  });

  test('matches single wildcard', () => {
    const result = findMatch('/blog/my-post', rules, defaultConfig());
    expect(result).not.toBeNull();
    expect(result.matchType).toBe('wildcard');
    expect(result.destination).toBe('/articles/my-post');
  });

  test('matches recursive wildcard', () => {
    const result = findMatch('/old-docs/guide/install', rules, defaultConfig());
    expect(result).not.toBeNull();
    expect(result.matchType).toBe('wildcard');
    expect(result.destination).toBe('/docs/guide/install');
  });

  test('matches regex pattern', () => {
    const result = findMatch('/product/42.html', rules, defaultConfig());
    expect(result).not.toBeNull();
    expect(result.matchType).toBe('regex');
    expect(result.destination).toBe('/products/42');
  });

  test('returns null for unmatched path', () => {
    const result = findMatch('/unknown-page', rules, defaultConfig());
    expect(result).toBeNull();
  });

  test('first-match-wins: first rule takes precedence', () => {
    const overlappingRules = [
      { from: '/blog/*', to: '/first/*', type: 301 },
      { from: '/blog/*', to: '/second/*', type: 301 },
    ];
    const result = findMatch('/blog/post', overlappingRules, defaultConfig());
    expect(result.destination).toBe('/first/post');
  });

  test('skips wildcard rules when enablePatternMatching is false', () => {
    const result = findMatch('/blog/my-post', rules, defaultConfig({ enablePatternMatching: false }));
    // Should not match /blog/* rule
    expect(result).toBeNull();
  });

  test('skips regex rules when enableRegex is false', () => {
    const result = findMatch('/product/42.html', rules, defaultConfig({ enableRegex: false }));
    expect(result).toBeNull();
  });

  test('normalizes trailing slash for matching', () => {
    const result = findMatch('/exact-page/', rules, defaultConfig());
    expect(result).not.toBeNull();
    expect(result.destination).toBe('/new-exact');
  });

  test('case insensitive matching', () => {
    const result = findMatch('/EXACT-PAGE', rules, defaultConfig({ caseSensitive: false }));
    expect(result).not.toBeNull();
    expect(result.destination).toBe('/new-exact');
  });

  test('case sensitive matching does not match different case', () => {
    const result = findMatch('/EXACT-PAGE', rules, defaultConfig());
    expect(result).toBeNull();
  });

  test('returns correct type from rule', () => {
    const result = findMatch('/promo', rules, defaultConfig());
    expect(result).not.toBeNull();
    expect(result.rule.type).toBe(302);
  });

  test('returns null for empty rules array', () => {
    const result = findMatch('/any-path', [], defaultConfig());
    expect(result).toBeNull();
  });

  test('wildcard matching an empty segment produces a clean destination, no literal *', () => {
    const emptyCaptureRules = [{ from: '/blog*', to: '/articles*', type: 301 }];
    const result = findMatch('/blog', emptyCaptureRules, defaultConfig());
    expect(result).not.toBeNull();
    expect(result.destination).toBe('/articles');
  });
});

// ══════════════════════════════════════════
// followRedirects
// ══════════════════════════════════════════

describe('followRedirects', () => {
  test('settled: walks until no rule matches', () => {
    const rules = [
      { from: '/a', to: '/b', type: 301 },
      { from: '/b', to: '/c', type: 301 },
    ];
    const result = followRedirects('/a', rules, defaultConfig());
    expect(result.endedBecause).toBe('settled');
    expect(result.finalPath).toBe('/c');
    expect(result.hops).toHaveLength(2);
  });

  test('loop: an indirect cycle A→B→C→A is detected (detectLoops cannot see this)', () => {
    const rules = [
      { from: '/a', to: '/b', type: 301 },
      { from: '/b', to: '/c', type: 301 },
      { from: '/c', to: '/a', type: 301 },
    ];
    const result = followRedirects('/a', rules, defaultConfig());
    expect(result.endedBecause).toBe('loop');
  });

  test('blocked: an external destination with allowExternalRedirects:false stops the walk', () => {
    const rules = [{ from: '/shop', to: 'https://shop.example.com', type: 301 }];
    const result = followRedirects('/shop', rules, defaultConfig({ allowExternalRedirects: false }));
    expect(result.endedBecause).toBe('blocked');
  });

  test('external: an allowed external destination ends the walk there', () => {
    const rules = [{ from: '/shop', to: 'https://shop.example.com', type: 301 }];
    const result = followRedirects('/shop', rules, defaultConfig({ allowExternalRedirects: true }));
    expect(result.endedBecause).toBe('external');
    expect(result.finalPath).toBe('https://shop.example.com');
  });

  test('respects an explicit maxHops lower than the chain length', () => {
    const rules = [1, 2, 3, 4, 5].map((i) => ({ from: `/a${i}`, to: `/a${i + 1}`, type: 301 }));
    const result = followRedirects('/a1', rules, defaultConfig(), 2);
    expect(result.endedBecause).toBe('truncated');
    expect(result.hops).toHaveLength(2);
  });

  test('defaults to 10 hops when maxHops is omitted', () => {
    const rules = Array.from({ length: 12 }, (_, i) => ({ from: `/a${i}`, to: `/a${i + 1}`, type: 301 }));
    const result = followRedirects('/a0', rules, defaultConfig());
    expect(result.endedBecause).toBe('truncated');
    expect(result.hops).toHaveLength(10);
  });

  test('a cycle whose length EQUALS maxHops is reported as loop, not truncated', () => {
    // The maxHops cutoff used to be checked before the next pass's "have we
    // seen this path?" check would catch the exact same thing — so a cycle
    // that takes exactly maxHops steps to come back around looked identical
    // to a long chain that simply ran out of hop budget. They are not the
    // same: one is infinite, the other might just settle on hop 11.
    const rules = Array.from({ length: 10 }, (_, i) => ({
      from: `/a${i + 1}`,
      to: `/a${((i + 1) % 10) + 1}`,
      type: 301,
    }));
    const result = followRedirects('/a1', rules, defaultConfig(), 10);
    expect(result.endedBecause).toBe('loop');
    expect(result.finalPath).toBe('/a1');
  });

  test('a cycle LONGER than maxHops is still truncated (not yet proven a loop)', () => {
    const rules = Array.from({ length: 15 }, (_, i) => ({
      from: `/c${i}`,
      to: `/c${(i + 1) % 15}`,
      type: 301,
    }));
    const result = followRedirects('/c0', rules, defaultConfig(), 10);
    expect(result.endedBecause).toBe('truncated');
    expect(result.hops).toHaveLength(10);
  });

  test('a straight (non-cyclic) chain longer than maxHops is truncated, not loop', () => {
    const rules = Array.from({ length: 15 }, (_, i) => ({ from: `/s${i}`, to: `/s${i + 1}`, type: 301 }));
    const result = followRedirects('/s0', rules, defaultConfig(), 10);
    expect(result.endedBecause).toBe('truncated');
    expect(result.hops).toHaveLength(10);
  });
});

// ══════════════════════════════════════════
// Addresses with accents, spaces and symbols
// ══════════════════════════════════════════

describe('an address the browser has to encode', () => {
  const { pathWithoutPrefix } = require('../../../core/pathZoneResolver');
  const go = (from, to, address) => findMatch(pathWithoutPrefix(address), [{ from, to, type: 301 }], defaultConfig())?.destination ?? null;

  // Until v4.0.4 only the encoded form of a rule worked: "/città" never matched.
  test.each([
    ['/città', '/nuova', '/citt%C3%A0', '/nuova'],
    ['/citt%C3%A0', '/nuova', '/citt%C3%A0', '/nuova'],
    ['/citt%c3%a0', '/nuova', '/citt%C3%A0', '/nuova'],
    ['/i%20miei file', '/nuova', '/i%20miei%20file', '/nuova'],
    ['/vecchia', '/nuova', '/v%65cchia', '/nuova'],
    ['regex:^/città/(.+)$', '/nuova/$1', '/citt%C3%A0/pagina', '/nuova/pagina'],
    ['regex:^/citt%C3%A0/(.+)$', '/nuova/$1', '/citt%C3%A0/pagina', '/nuova/pagina'],
    ['/pagina?id=1', '/nuova', '/pagina', null], // a query never takes part, today as before
  ])('from %s to %s: %s goes to %s', (from, to, address, expected) => {
    expect(go(from, to, address)).toBe(expected);
  });

  // What was captured goes back into an address, so it is encoded again.
  test.each([
    ['/blog/*', '/articoli/*', '/blog/perch%C3%A9%20no', '/articoli/perch%C3%A9%20no'],
    ['/blog/**', '/articoli/**', '/blog/2026/50%25%3F%23x', '/articoli/2026/50%25%3F%23x'],
    ['/blog/*', '/articoli/*', '/blog/a+b,c&d=e', '/articoli/a+b,c&d=e'],
    ['/blog/*', '/articoli/*', '/blog/costa$&', '/articoli/costa$&'], // "$&" means nothing here
    ['regex:^/blog/(.+)$', '/articoli/$1', '/blog/caff%C3%A8', '/articoli/caff%C3%A8'],
    ['regex:^/caffè/(.+)$', '/bar/$1', '/caff%C3%A8/caff%C3%A8%3F', '/bar/caff%C3%A8%3F'],
  ])('from %s to %s: %s goes to %s', (from, to, address, expected) => {
    expect(go(from, to, address)).toBe(expected);
  });

  test('a captured piece never leads to another site', () => {
    expect(go('/en**', '/**', '/en/evil.example')).toBe('/evil.example');
    expect(go('regex:^/en(.*)$', '/$1', '/en/evil.example')).toBe('/evil.example');
    expect(go('/en**', '**', '/en//evil.example/x')).toBe('/evil.example/x');
    // Whoever writes the destination may choose another site: that is another question.
    expect(go('/fuori/*', '//altro.example/*', '/fuori/x')).toBe('//altro.example/x');
  });

  test('the walk through the rules follows both forms, as a browser would', () => {
    const rules = [
      { from: '/a', to: '/città', type: 301 },
      { from: '/citt%C3%A0', to: '/perché no', type: 301 },
      { from: '/perché%20no', to: '/a', type: 301 },
    ];
    const walk = followRedirects('/%61', rules, defaultConfig());
    expect(walk.endedBecause).toBe('loop');
    expect(walk.hops.map((hop) => hop.destination)).toEqual(['/città', '/perché no', '/a']);
  });
});
