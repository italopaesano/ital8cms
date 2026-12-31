/**
 * Unit test di core/safeConfigWrite — lettura grezza, backup a rotazione,
 * scrittura atomica. Usa sempre una directory temporanea, mai cartelle reali.
 *
 * Questo file è la FUSIONE di due suite che vivevano dentro
 * `plugins/adminRateLimiter/tests/unit/` e `plugins/adminCsrfProtection/tests/unit/`,
 * quando il modulo era duplicato identico nei due plugin. Le asserzioni sono
 * l'unione delle due, non l'intersezione: ciascuna copriva qualcosa che l'altra
 * non guardava — una verificava il contenuto del backup, l'altra che la
 * retention eliminasse proprio il più VECCHIO e che readRaw lanciasse su file
 * assente.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { readRaw, backup, writeAtomic, setAside } = require('../../../core/safeConfigWrite');

let dir;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8-safe-config-write-'));
});
afterEach(() => {
  if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('safeConfigWrite — readRaw', () => {
  test('legge il contenuto grezzo, commenti compresi', () => {
    const file = path.join(dir, 'pluginConfig.json5');
    fs.writeFileSync(file, '// commento di testa\n{ a: 1 }');
    expect(readRaw(file)).toContain('// commento di testa');
  });

  test('lancia se il file non esiste', () => {
    expect(() => readRaw(path.join(dir, 'assente.json5'))).toThrow();
  });
});

describe('safeConfigWrite — writeAtomic', () => {
  test('scrive il contenuto e non lascia il file .tmp', () => {
    const file = path.join(dir, 'protectedRoutes.json5');
    writeAtomic(file, '{ "rules": [] }');
    expect(fs.readFileSync(file, 'utf8')).toBe('{ "rules": [] }');
    expect(fs.existsSync(file + '.tmp')).toBe(false);
  });

  test('sovrascrive un file esistente senza lasciare residui', () => {
    const file = path.join(dir, 'out.json5');
    fs.writeFileSync(file, 'PRIMA');
    writeAtomic(file, 'DOPO');
    expect(fs.readFileSync(file, 'utf8')).toBe('DOPO');
    expect(fs.existsSync(file + '.tmp')).toBe(false);
  });
});

describe('safeConfigWrite — setAside', () => {
  test('the file is moved whole, beside itself, and its place is free', () => {
    const file = path.join(dir, 'coda.json5');
    fs.writeFileSync(file, '{ "rotto');
    const kept = setAside(file);
    expect(path.dirname(kept)).toBe(dir);
    expect(path.basename(kept)).toMatch(/^coda\.json5\.unreadable-\d{4}-\d\d-\d\dT/);
    expect(fs.readFileSync(kept, 'utf8')).toBe('{ "rotto');
    expect(fs.existsSync(file)).toBe(false);
  });

  test('two in the same millisecond: the second does not replace the first', () => {
    const file = path.join(dir, 'coda.json5');
    jest.useFakeTimers({ now: new Date('2026-12-31T10:00:00.123Z') });
    try {
      const kept = ['prima', 'seconda'].map((content) => { fs.writeFileSync(file, content); return setAside(file); });
      expect(kept.map((f) => fs.readFileSync(f, 'utf8'))).toEqual(['prima', 'seconda']);
    } finally { jest.useRealTimers(); }
  });

  test('it throws when it cannot: who calls must know that the file is still there', () => {
    expect(() => setAside(path.join(dir, 'assente.json5'))).toThrow(/ENOENT/);
  });
});

describe('safeConfigWrite — backup + retention', () => {
  test('crea un .bak nella dir di backup, col contenuto del file', () => {
    const file = path.join(dir, 'protectedRoutes.json5');
    fs.writeFileSync(file, 'A');
    const backupDir = path.join(dir, 'backups');

    backup(file, backupDir, 10);

    const baks = fs.readdirSync(backupDir).filter((f) => f.endsWith('.bak'));
    expect(baks).toHaveLength(1);
    expect(baks[0].startsWith('protectedRoutes.json5.')).toBe(true);
    expect(fs.readFileSync(path.join(backupDir, baks[0]), 'utf8')).toBe('A');
  });

  test('la retention tiene maxBackups e scarta il PIÙ VECCHIO', () => {
    const file = path.join(dir, 'pluginConfig.json5');
    fs.writeFileSync(file, 'current');
    const backupDir = path.join(dir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });

    // 5 backup pre-esistenti, timestamp crescenti: i più vecchi ordinano prima
    for (let i = 1; i <= 5; i++) {
      fs.writeFileSync(
        path.join(backupDir, `pluginConfig.json5.2026-06-0${i}T00-00-00-000Z.bak`),
        'old' + i
      );
    }

    backup(file, backupDir, 3); // crea il 6° e pota a 3

    const baks = fs.readdirSync(backupDir).filter((f) => f.endsWith('.bak'));
    expect(baks).toHaveLength(3);
    // Non basta che siano tre: devono essere i tre più RECENTI
    expect(baks.some((b) => b.includes('2026-06-01'))).toBe(false);
    expect(baks.some((b) => b.includes('2026-06-02'))).toBe(false);
  });

  test('due copie nello stesso millisecondo: la prima, cioè l\'originale, resta', () => {
    const file = path.join(dir, 'regole.json5');
    const backups = path.join(dir, 'backups');
    jest.useFakeTimers({ now: new Date('2026-12-24T01:00:00.123Z') });
    try {
      const copie = ['originale', 'seconda', 'terza'].map((contenuto) => {
        fs.writeFileSync(file, contenuto);
        return backup(file, backups, 10);
      });
      expect(new Set(copie).size).toBe(3);
      // In ordine alfabetico sono anche in ordine di tempo: la rotazione toglie le più vecchie.
      expect(fs.readdirSync(backups).sort().map((f) => fs.readFileSync(path.join(backups, f), 'utf8'))).toEqual(['originale', 'seconda', 'terza']);
      fs.writeFileSync(file, 'quarta');
      backup(file, backups, 3);
      expect(fs.readdirSync(backups).sort().map((f) => fs.readFileSync(path.join(backups, f), 'utf8'))).toEqual(['seconda', 'terza', 'quarta']);
    } finally { jest.useRealTimers(); }
  });

  test('la retention conta per file base, non globalmente', () => {
    const uno = path.join(dir, 'unoConfig.json5');
    const due = path.join(dir, 'dueConfig.json5');
    fs.writeFileSync(uno, '1');
    fs.writeFileSync(due, '2');
    const backupDir = path.join(dir, 'backups');

    backup(uno, backupDir, 1);
    backup(due, backupDir, 1);

    const baks = fs.readdirSync(backupDir).filter((f) => f.endsWith('.bak'));
    // Un backup per ciascun file: potare il secondo perché il primo esiste
    // renderebbe la retention un limite globale, cioè un file che cancella i
    // backup di un altro.
    expect(baks).toHaveLength(2);
  });

  test('è un no-op se il file sorgente non esiste: non lancia e non crea la dir', () => {
    const backupDir = path.join(dir, 'backups');
    expect(() => backup(path.join(dir, 'assente.json5'), backupDir, 10)).not.toThrow();
    expect(fs.existsSync(backupDir)).toBe(false);
  });
});
