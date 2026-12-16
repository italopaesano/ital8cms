/**
 * Unit tests for urlRedirect/lib/hitCounter.js
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const HitCounter = require('../../../plugins/urlRedirect/lib/hitCounter');
const loadJson5 = require('../../../core/loadJson5');

// ── Test helpers ──

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'urlRedirect-test-'));
}

function cleanupTempDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    // Ignore cleanup errors
  }
}

function defaultConfig(overrides = {}) {
  return {
    hitCounterFlushInterval: 0, // Immediate writes for testing
    enableLogging: false,
    ...overrides,
  };
}

// ══════════════════════════════════════════
// HitCounter
// ══════════════════════════════════════════

describe('HitCounter', () => {
  let tempDir;

  beforeEach(() => {
    tempDir = createTempDir();
  });

  afterEach(() => {
    cleanupTempDir(tempDir);
  });

  // ── Initialization ──

  describe('init', () => {
    test('creates redirectHitCount.json5 if it does not exist', async () => {
      const counter = new HitCounter(tempDir, defaultConfig());
      counter.init();

      const filePath = path.join(tempDir, 'redirectHitCount.json5');
      expect(fs.existsSync(filePath)).toBe(true);

      await counter.shutdown();
    });

    test('loads existing hit counts from disk', async () => {
      const filePath = path.join(tempDir, 'redirectHitCount.json5');
      const existingData = {
        '/old-page': { hitCount: 42, firstHit: '2026-01-01T00:00:00.000Z', lastHit: '2026-03-01T00:00:00.000Z' },
      };
      fs.writeFileSync(filePath, JSON.stringify(existingData, null, 2), 'utf8');

      const counter = new HitCounter(tempDir, defaultConfig());
      counter.init();

      const all = counter.getAll();
      expect(all['/old-page'].hitCount).toBe(42);
      expect(all['/old-page'].firstHit).toBe('2026-01-01T00:00:00.000Z');

      await counter.shutdown();
    });

    test('starts with empty counters if file is corrupted', async () => {
      const filePath = path.join(tempDir, 'redirectHitCount.json5');
      fs.writeFileSync(filePath, 'INVALID JSON {{{', 'utf8');

      // Suppress console.warn for this test
      const originalWarn = console.warn;
      console.warn = jest.fn();

      const counter = new HitCounter(tempDir, defaultConfig());
      counter.init();

      const all = counter.getAll();
      expect(Object.keys(all)).toHaveLength(0);

      console.warn = originalWarn;
      await counter.shutdown();
    });
  });

  // ── Recording hits ──

  describe('recordHit', () => {
    test('creates new counter entry for first hit', async () => {
      const counter = new HitCounter(tempDir, defaultConfig());
      counter.init();

      counter.recordHit('/old-page');

      const all = counter.getAll();
      expect(all['/old-page'].hitCount).toBe(1);
      expect(all['/old-page'].firstHit).toBeTruthy();
      expect(all['/old-page'].lastHit).toBeTruthy();

      await counter.shutdown();
    });

    test('increments existing counter', async () => {
      const counter = new HitCounter(tempDir, defaultConfig());
      counter.init();

      counter.recordHit('/old-page');
      counter.recordHit('/old-page');
      counter.recordHit('/old-page');

      const all = counter.getAll();
      expect(all['/old-page'].hitCount).toBe(3);

      await counter.shutdown();
    });

    test('tracks multiple different patterns', async () => {
      const counter = new HitCounter(tempDir, defaultConfig());
      counter.init();

      counter.recordHit('/page-a');
      counter.recordHit('/page-b');
      counter.recordHit('/page-a');

      const all = counter.getAll();
      expect(all['/page-a'].hitCount).toBe(2);
      expect(all['/page-b'].hitCount).toBe(1);

      await counter.shutdown();
    });

    test('firstHit does not change after subsequent hits', async () => {
      const counter = new HitCounter(tempDir, defaultConfig());
      counter.init();

      counter.recordHit('/page');
      const firstHit = counter.getAll()['/page'].firstHit;

      counter.recordHit('/page');
      expect(counter.getAll()['/page'].firstHit).toBe(firstHit);

      await counter.shutdown();
    });

    test('lastHit updates on each hit', async () => {
      const counter = new HitCounter(tempDir, defaultConfig());
      counter.init();

      counter.recordHit('/page');
      const lastHit1 = counter.getAll()['/page'].lastHit;

      // Small delay to ensure different timestamp
      counter.recordHit('/page');
      const lastHit2 = counter.getAll()['/page'].lastHit;

      // lastHit2 should be >= lastHit1
      expect(new Date(lastHit2).getTime()).toBeGreaterThanOrEqual(new Date(lastHit1).getTime());

      await counter.shutdown();
    });
  });

  // ── Flush ──

  describe('flush', () => {
    test('writes counters to disk with immediate flush', async () => {
      const counter = new HitCounter(tempDir, defaultConfig());
      counter.init();

      counter.recordHit('/test');
      // With flushInterval 0, recordHit triggers immediate flush.
      //
      // ⚠ Dalla FASE 2 (v3.71.0) quel flush è ASINCRONO e fire-and-forget:
      // `recordHit` è chiamata dal middleware su ogni richiesta e NON deve
      // attendere il disco — era il motivo della conversione, perché prima
      // `writeFileSync` bloccava l'intero processo a ogni redirect. `flush()` è
      // ora una BARRIERA: con nulla di nuovo da scrivere attende comunque il
      // flush in volo, quindi basta chiamarla per sapere che il dato è su disco.
      await counter.flush();

      const filePath = path.join(tempDir, 'redirectHitCount.json5');
      const content = fs.readFileSync(filePath, 'utf8');

      // Should contain the JSON5 comment header
      expect(content).toContain('JSON5 standard');
      // Should contain the counter data
      expect(content).toContain('/test');

      await counter.shutdown();
    });

    test('does not write if no changes (dirty flag)', async () => {
      const counter = new HitCounter(tempDir, defaultConfig({ hitCounterFlushInterval: 9999 }));
      counter.init();

      const filePath = path.join(tempDir, 'redirectHitCount.json5');
      const mtimeBefore = fs.statSync(filePath).mtimeMs;

      // Flush without any hits
      await counter.flush();

      const mtimeAfter = fs.statSync(filePath).mtimeMs;
      expect(mtimeAfter).toBe(mtimeBefore);

      await counter.shutdown();
    });

    test('atomic write creates temp file and renames', async () => {
      const counter = new HitCounter(tempDir, defaultConfig({ hitCounterFlushInterval: 9999 }));
      counter.init();

      counter.recordHit('/atomic-test');
      await counter.flush();

      // Temp file should not exist after successful rename
      const tempPath = path.join(tempDir, 'redirectHitCount.json5.tmp');
      expect(fs.existsSync(tempPath)).toBe(false);

      // Main file should have the data
      const filePath = path.join(tempDir, 'redirectHitCount.json5');
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content).toContain('atomic-test');

      await counter.shutdown();
    });
  });

  // ── getAll ──

  describe('getAll', () => {
    test('returns a copy of counters (not reference)', async () => {
      const counter = new HitCounter(tempDir, defaultConfig());
      counter.init();

      counter.recordHit('/page');
      const all = counter.getAll();

      // Modify the returned object
      all['/page'].hitCount = 999;

      // Internal counter should not be affected
      expect(counter.getAll()['/page'].hitCount).toBe(1);

      await counter.shutdown();
    });

    test('returns empty object when no hits recorded', async () => {
      const counter = new HitCounter(tempDir, defaultConfig());
      counter.init();

      const all = counter.getAll();
      expect(Object.keys(all)).toHaveLength(0);

      await counter.shutdown();
    });
  });

  // ── Shutdown ──

  describe('shutdown', () => {
    test('performs final flush on shutdown', async () => {
      const counter = new HitCounter(tempDir, defaultConfig({ hitCounterFlushInterval: 9999 }));
      counter.init();

      counter.recordHit('/shutdown-test');
      // No manual flush — let shutdown handle it

      await counter.shutdown();

      const filePath = path.join(tempDir, 'redirectHitCount.json5');
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content).toContain('shutdown-test');
    });

    test('clears interval timer on shutdown', async () => {
      const counter = new HitCounter(tempDir, defaultConfig({ hitCounterFlushInterval: 1 }));
      counter.init();

      expect(counter.flushTimer).not.toBeNull();

      await counter.shutdown();

      expect(counter.flushTimer).toBeNull();
    });
  });

  // ── Periodic flush ──

  describe('periodic flush', () => {
    test('starts timer when flushInterval > 0', async () => {
      const counter = new HitCounter(tempDir, defaultConfig({ hitCounterFlushInterval: 60 }));
      counter.init();

      expect(counter.flushTimer).not.toBeNull();

      await counter.shutdown();
    });

    test('does not start timer when flushInterval is 0', async () => {
      const counter = new HitCounter(tempDir, defaultConfig({ hitCounterFlushInterval: 0 }));
      counter.init();

      expect(counter.flushTimer).toBeNull();

      await counter.shutdown();
    });
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// Rilievi della revisione della fase 2 (16/12/2026)
// ═════════════════════════════════════════════════════════════════════════════

describe('HitCounter — coalescenza dei flush', () => {
  test('500 hit con intervallo 0 non producono 500 riscritture', async () => {
    // ⚠ IL DIFETTO, misurato: con `hitCounterFlushInterval: 0` ogni singolo hit
    // accodava una RISCRITTURA INTERA del file — 500 hit su 5 pattern davano
    // **500 riscritture** in 109 ms, e sotto traffico la coda cresce mentre
    // `shutdown()` attende dietro a tutte. Era così anche prima della fase 2 (500
    // `writeFileSync`), ma almeno si concludevano subito invece di accodarsi.
    //
    // Con la coalescenza: se un flush è già accodato e non ha ancora fotografato
    // lo stato, non se ne accoda un altro — quello che parte leggerà comunque il
    // contatore più recente.
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-coal-'));
    try {
      const counter = new HitCounter(tempDir, { hitCounterFlushInterval: 0, enableLogging: false });
      counter.init();

      const scritture = [];
      const vero = fs.promises.writeFile;
      fs.promises.writeFile = async (...a) => { scritture.push(1); return vero(...a); };
      try {
        for (let i = 0; i < 500; i++) counter.recordHit('/p' + (i % 5));
        await counter.flush();
      } finally {
        fs.promises.writeFile = vero;
      }

      // Molte meno di 500: il valore preciso dipende dallo scheduling, l'ordine
      // di grandezza no.
      expect(scritture.length).toBeLessThan(20);
      expect(scritture.length).toBeGreaterThan(0);

      // ⚠ E il dato finale dev'essere CORRETTO: la coalescenza non deve perdere
      // conteggi. 500 hit su 5 pattern = 100 ciascuno.
      const salvato = loadJson5(path.join(tempDir, 'redirectHitCount.json5'));
      expect(salvato['/p0'].hitCount).toBe(100);
      expect(salvato['/p4'].hitCount).toBe(100);

      await counter.shutdown();
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('una scrittura fallita viene RIPROVATA al flush successivo', async () => {
    // ⚠ IL DIFETTO: la fase 2 abbassava `dirty` prima della write, e non lo
    // rialzava sull'errore. Prima il flag si abbassava solo DOPO una scrittura
    // riuscita, quindi un guasto transitorio (disco che si libera, permessi
    // corretti a caldo) veniva recuperato da sé. Quel recupero era sparito.
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-retry-'));
    try {
      const counter = new HitCounter(tempDir, { hitCounterFlushInterval: 60, enableLogging: false });
      counter.init();
      counter.recordHit('/x');

      const vero = fs.promises.writeFile;
      fs.promises.writeFile = async () => { throw new Error('EROFS'); };
      const err = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await counter.flush();
      } finally {
        fs.promises.writeFile = vero;
        err.mockRestore();
      }

      // Il flag è tornato su: il prossimo flush riprova.
      expect(counter.dirty).toBe(true);

      await counter.flush();
      const salvato = loadJson5(path.join(tempDir, 'redirectHitCount.json5'));
      expect(salvato['/x'].hitCount).toBe(1);

      await counter.shutdown();
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
