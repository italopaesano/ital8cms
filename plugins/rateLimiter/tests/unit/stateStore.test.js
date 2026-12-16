/**
 * Unit test di stateStore — persistenza dello stato attivo (snapshot atomico).
 * Usa una directory temporanea e ripulisce SEMPRE timer e handler di segnale.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const StateStore = require('../../lib/stateStore');
const loadJson5 = require('../../../../core/loadJson5');

let tmpDir;
const stores = []; // per cleanup di timer/handler

function makeFakeEngine(serialized = {}) {
  return {
    dirty: false,
    _serialized: serialized,
    loadedWith: undefined,
    serialize() { return this._serialized; },
    load(obj) { this.loadedWith = obj; },
  };
}

function newStore(engine, config) {
  const ss = new StateStore(tmpDir, engine, config);
  stores.push(ss);
  return ss;
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8-rl-state-'));
});

afterEach(() => {
  // Rimuove timer e handler SIGTERM/SIGINT per evitare leak tra i test
  while (stores.length) {
    try { stores.pop().shutdown(); } catch (e) { /* noop */ }
  }
  if (tmpDir && fs.existsSync(tmpDir)) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

describe('stateStore — init', () => {
  test('senza file esistente crea state/ e activeBlocks.json5 vuoto', () => {
    const engine = makeFakeEngine();
    const ss = newStore(engine, { flushIntervalSeconds: 0 });
    ss.init();

    const file = path.join(tmpDir, 'state', 'activeBlocks.json5');
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toContain('{}');
    expect(engine.dirty).toBe(false);
  });

  test('carica uno stato esistente nello engine (load round-trip)', () => {
    const stateDir = path.join(tmpDir, 'state');
    fs.mkdirSync(stateDir, { recursive: true });
    const entry = { clientId: '1.2.3.4', ruleName: 'adminLogin', tier: 'short', blockedUntil: 9999999999999 };
    const content =
      '// This file follows the JSON5 standard - comments and trailing commas are supported\n' +
      JSON.stringify({ '1.2.3.4|adminLogin': entry }, null, 2) + '\n';
    fs.writeFileSync(path.join(stateDir, 'activeBlocks.json5'), content);

    const engine = makeFakeEngine();
    const ss = newStore(engine, { flushIntervalSeconds: 0 });
    ss.init();

    expect(engine.loadedWith).toBeDefined();
    expect(engine.loadedWith['1.2.3.4|adminLogin'].tier).toBe('short');
    expect(engine.dirty).toBe(false);
  });
});

describe('stateStore — flush', () => {
  test('scrive lo stato (atomico) quando dirty, e azzera dirty', async () => {
    const engine = makeFakeEngine();
    const ss = newStore(engine, { flushIntervalSeconds: 0 });
    ss.init();

    engine._serialized = {
      '203.0.113.5|adminLogin': { clientId: '203.0.113.5', ruleName: 'adminLogin', tier: 'long', blockedUntil: 9999999999999 },
    };
    engine.dirty = true;
    // ⚠ `await`: il flush è ASINCRONO dalla fase 2 (v3.71.0). Era
    // `writeFileSync` + `renameSync` — atomica ma bloccante, e questo flush gira
    // anche a regime, a ogni intervallo.
    await ss.flush();

    const file = path.join(tmpDir, 'state', 'activeBlocks.json5');
    const data = loadJson5(file);
    expect(data['203.0.113.5|adminLogin'].tier).toBe('long');
    expect(engine.dirty).toBe(false);
  });

  test('non riscrive il file quando non dirty', () => {
    const engine = makeFakeEngine();
    const ss = newStore(engine, { flushIntervalSeconds: 0 });
    ss.init();

    const file = path.join(tmpDir, 'state', 'activeBlocks.json5');
    fs.writeFileSync(file, 'SENTINELLA');
    engine.dirty = false;
    engine._serialized = { foo: { clientId: 'x' } };
    ss.flush();

    expect(fs.readFileSync(file, 'utf8')).toBe('SENTINELLA');
  });
});

describe('stateStore — timer e handler', () => {
  test('flushIntervalSeconds 0 → nessun timer', () => {
    const ss = newStore(makeFakeEngine(), { flushIntervalSeconds: 0 });
    ss.init();
    expect(ss.flushTimer).toBeNull();
  });

  test('flushIntervalSeconds > 0 → timer creato e rimosso da shutdown', () => {
    const ss = newStore(makeFakeEngine(), { flushIntervalSeconds: 30 });
    ss.init();
    expect(ss.flushTimer).not.toBeNull();
    ss.shutdown();
    expect(ss.flushTimer).toBeNull();
  });

  test('init NON registra più handler di segnale — la chiusura passa dal plugin', async () => {
    // ⚠ TEST ROVESCIATO dalla FASE 2 (v3.71.0). Prima verificava che `init()`
    // registrasse `process.on('SIGTERM')` e che `shutdown()` lo rimuovesse: era
    // il presidio del vecchio meccanismo, e il vecchio meccanismo era il difetto.
    //
    // Il contratto dei plugin ha ora `shutdownPlugin()`, che
    // `pluginSys.shutdownPlugins()` chiama e **attende** — quindi un flush
    // asincrono funziona davvero. Prima reggeva solo perché il flush era
    // SINCRONO: un handler sincrono gira tutto d'un fiato prima che il processo
    // esca, mentre uno asincrono sarebbe stato troncato.
    //
    // Presidiato a livello di classe dal censimento in tests/unit/pluginSys.test.js.
    const termBefore = process.listenerCount('SIGTERM');
    const intBefore = process.listenerCount('SIGINT');

    const ss = new StateStore(tmpDir, makeFakeEngine(), { flushIntervalSeconds: 0 });
    ss.init();
    expect(process.listenerCount('SIGTERM')).toBe(termBefore);
    expect(process.listenerCount('SIGINT')).toBe(intBefore);

    await ss.shutdown();
    expect(process.listenerCount('SIGTERM')).toBe(termBefore);
    expect(process.listenerCount('SIGINT')).toBe(intBefore);
  });

  test('shutdown() ATTENDE il flush finale', async () => {
    // L'invariante della fase 2: lo stato dev'essere su disco quando shutdown()
    // ritorna, non « un tick dopo ». È ciò che rende sensato che
    // pluginSys.shutdownPlugins() la attenda.
    const engine = makeFakeEngine();
    engine.dirty = true;
    const ss = new StateStore(tmpDir, engine, { flushIntervalSeconds: 0 });
    ss.init();

    await ss.shutdown();

    const scritto = fs.readFileSync(path.join(tmpDir, 'state', 'activeBlocks.json5'), 'utf8');
    expect(scritto).toContain('This file follows the JSON5 standard');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// Gli invarianti del flush asincrono (fase 2, v3.71.0)
// ═════════════════════════════════════════════════════════════════════════════
//
// ⚠ QUESTI TEST MANCAVANO, e il buco è stato trovato per MUTAZIONE rispondendo
// alla domanda « tutti i difetti corretti hanno il loro test? ». La risposta era
// no: il ritentativo e la barriera erano presidiati solo in `urlRedirect`, mentre
// l'invariante vale identico per tutti e quattro i plugin migrati. Togliendo il
// ritentativo da qui, 139 test restavano verdi.

describe('stateStore — invarianti del flush asincrono', () => {
  test('una scrittura fallita viene RIPROVATA al flush successivo', async () => {
    // ⚠ Prima della fase 2 il flag scendeva solo DOPO una scrittura riuscita,
    // quindi un guasto transitorio (disco che si libera, permessi corretti a
    // caldo) veniva recuperato da sé. Qui in gioco c'è lo stato dei BLOCCHI
    // ATTIVI: perderlo significa che un attaccante bloccato riparte libero.
    const engine = makeFakeEngine();
    engine.dirty = true;
    const ss = newStore(engine, { flushIntervalSeconds: 60 });
    ss.init();

    const vero = fs.promises.writeFile;
    fs.promises.writeFile = async () => { throw new Error('EROFS'); };
    try {
      await ss.flush();
    } finally {
      fs.promises.writeFile = vero;
    }

    // Il flag è tornato su: il prossimo flush riprova.
    expect(engine.dirty).toBe(true);

    await ss.flush();
    const file = path.join(tmpDir, 'state', 'activeBlocks.json5');
    expect(fs.existsSync(file)).toBe(true);
    await ss.shutdown();
  });

  test('flush() è una BARRIERA: con nulla di nuovo attende il flush in volo', async () => {
    // Senza, `shutdown()` — che passa di lì — non garantirebbe niente: chi
    // rilegge il file subito dopo troverebbe lo stato di PRIMA.
    const engine = makeFakeEngine();
    engine._serialized = { 'k': { clientId: '1.2.3.4', ruleName: 'r', tier: 'long', blockedUntil: 9 } };
    engine.dirty = true;
    const ss = newStore(engine, { flushIntervalSeconds: 60 });
    ss.init();

    ss.flush();            // accodato, NON atteso
    await ss.flush();      // dirty già false: deve attendere quello di prima

    const file = path.join(tmpDir, 'state', 'activeBlocks.json5');
    expect(loadJson5(file)['k'].tier).toBe('long');
    await ss.shutdown();
  });
});
