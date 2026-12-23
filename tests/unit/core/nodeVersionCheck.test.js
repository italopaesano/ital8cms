/**
 * Presidio di `core/nodeVersionCheck.js`: il Node in esecuzione × il floor che
 * `package.json` promette in `engines.node`.
 *
 * ─── COSA PROTEGGE, E DA COSA NO ─────────────────────────────────────────────
 * npm avvisa già con `EBADENGINE` — misurato: per il pacchetto radice, per ogni
 * dipendenza e anche per i self-contained installati da `deps-sync`. Il modulo
 * non rileva nulla di nuovo in fase di INSTALLAZIONE.
 *
 * Il caso che solo lui può cogliere è al BOOT: npm controlla il Node
 * dell'installazione, mentre il sito gira con quello che avvia `node index.js`,
 * che può essere un altro (unit systemd con un `PATH` suo, container, `nvm`).
 * Il test più importante di questo file è quindi quello che verifica che
 * `index.js` lo invochi davvero — senza quell'aggancio il modulo è inerte.
 *
 * ─── DUE COSE CHE QUESTI TEST ESISTONO PER IMPEDIRE ──────────────────────────
 *   • che `unknown` degeneri in un `ok` silenzioso: un controllo che non PUÒ
 *     verificare non è un controllo superato, e deve dirlo;
 *   • che il modulo chiami `process.exit()`. Non deve: classifica, stampa e
 *     ritorna, come il gemello `core/sessionSecurity.js`. A decidere è il
 *     chiamante — `index.js` prosegue (boot graceful), `deps-sync` esce 0 per
 *     contratto del postinstall.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const {
  classifyNodeVersion,
  checkNodeVersion,
} = require('../../../core/nodeVersionCheck');

const RADICE = path.join(__dirname, '../../..');

/** Una radice finta con l'engines.node voluto (o senza). */
function radiceCon(engines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodeversioncheck-'));
  const manifest = { name: 'finto', version: '1.0.0' };
  if (engines !== undefined) manifest.engines = { node: engines };
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest));
  return dir;
}

describe('classifyNodeVersion', () => {
  test('ok quando il Node in esecuzione soddisfa il range', () => {
    const dir = radiceCon('>=22.13.0');
    for (const running of ['22.13.0', '22.22.0', '24.24.0', '26.0.0']) {
      const v = classifyNodeVersion({ projectRoot: dir, running });
      expect(v.tier).toBe('ok');
      expect(v.floor).toBe('22.13.0');
      expect(v.reason).toBeNull();
    }
  });

  test('unsupported quando NON lo soddisfa, e la ragione nomina i due numeri', () => {
    const dir = radiceCon('>=22.13.0');
    const v = classifyNodeVersion({ projectRoot: dir, running: '22.12.0' });
    expect(v.tier).toBe('unsupported');
    expect(v.running).toBe('22.12.0');
    expect(v.floor).toBe('22.13.0');
    // La ragione deve portare con sé l'evidenza, non solo dire «no».
    expect(v.reason).toContain('22.12.0');
    expect(v.reason).toContain('>=22.13.0');
  });

  test('coglie le finestre scoperte di un range a più clausole (il caso inquirer 15)', () => {
    // `^22.22.2 || ^24.15.0 || >=26.0.0` lascia fuori 22.13–22.22.1, la 23.x,
    // 24.0–24.14 e la 25.x: è la forma che il CI non vedeva, perché setup-node
    // risolve `24.x` all'ultima della linea.
    const dir = radiceCon('^22.22.2 || ^24.15.0 || >=26.0.0');
    const fuori = ['22.13.0', '22.22.1', '23.11.0', '24.0.0', '24.14.0', '25.0.0'];
    const dentro = ['22.22.2', '22.24.0', '24.15.0', '24.24.0', '26.0.0'];
    for (const running of fuori) {
      expect(classifyNodeVersion({ projectRoot: dir, running }).tier).toBe('unsupported');
    }
    for (const running of dentro) {
      expect(classifyNodeVersion({ projectRoot: dir, running }).tier).toBe('ok');
    }
  });

  describe('unknown — un controllo che non può verificare NON è un controllo superato', () => {
    test('engines.node assente', () => {
      const v = classifyNodeVersion({ projectRoot: radiceCon(undefined), running: '22.22.0' });
      expect(v.tier).toBe('unknown');
      expect(v.reason).toMatch(/non dichiara engines\.node/);
    });

    test('engines.node non interpretabile da semver', () => {
      const v = classifyNodeVersion({ projectRoot: radiceCon('l-ultima, grazie'), running: '22.22.0' });
      expect(v.tier).toBe('unknown');
      expect(v.reason).toMatch(/non interpretabile/);
    });

    test('versione in esecuzione non interpretabile', () => {
      const v = classifyNodeVersion({ projectRoot: radiceCon('>=22.13.0'), running: 'boh' });
      expect(v.tier).toBe('unknown');
      expect(v.reason).toMatch(/in esecuzione/);
    });

    test('package.json illeggibile', () => {
      const v = classifyNodeVersion({ projectRoot: '/percorso/che/non/esiste', running: '22.22.0' });
      expect(v.tier).toBe('unknown');
      expect(v.reason).toMatch(/package\.json/);
    });
  });

  test('il package.json REALE del progetto è classificabile (non unknown)', () => {
    // Senza questo, un `engines.node` rotto nel manifest vero renderebbe il
    // controllo inerte in produzione mentre tutti i test sopra restano verdi.
    const tierOf = (running) => classifyNodeVersion({ projectRoot: RADICE, running }).tier;
    expect(['24.15.0', '24.24.0', '26.0.0', '26.15.1'].map(tierOf)).toEqual(['ok', 'ok', 'ok', 'ok']);
    expect(['22.24.0', '24.14.0', '25.9.0'].map(tierOf)).toEqual(['unsupported', 'unsupported', 'unsupported']);
  });
});

describe('checkNodeVersion', () => {
  let avvisi;
  beforeEach(() => {
    avvisi = [];
    jest.spyOn(console, 'warn').mockImplementation((m) => avvisi.push(String(m)));
  });
  afterEach(() => { jest.restoreAllMocks(); });

  test('ok non stampa nulla: un avvio sano resta silenzioso', () => {
    const tier = checkNodeVersion({ projectRoot: radiceCon('>=22.13.0'), running: '22.22.0' });
    expect(tier).toBe('ok');
    expect(avvisi).toHaveLength(0);
  });

  test('unsupported stampa un box che porta con sé l\'evidenza', () => {
    const tier = checkNodeVersion({ projectRoot: radiceCon('>=22.13.0'), running: '22.12.0', contesto: 'boot' });
    expect(tier).toBe('unsupported');
    expect(avvisi).toHaveLength(1);
    const box = avvisi[0];
    // I tre numeri che servono a capire il problema senza chiedere altro.
    expect(box).toContain('22.12.0');
    expect(box).toContain('22.13.0');
    expect(box).toContain('>=22.13.0');
    // Il marcatore di box del progetto.
    expect(box).toContain('[NODE]');
    // E deve dire che NON blocca: altrimenti sembra un errore fatale.
    expect(box).toMatch(/NON viene bloccato/);
  });

  test('il contesto cambia il consiglio, non il verdetto', () => {
    const opts = { projectRoot: radiceCon('>=22.13.0'), running: '22.12.0' };
    checkNodeVersion({ ...opts, contesto: 'boot' });
    const boxBoot = avvisi.pop();
    checkNodeVersion({ ...opts, contesto: 'install' });
    const boxInstall = avvisi.pop();

    expect(boxBoot).not.toBe(boxInstall);
    // Al boot si guarda il processo che serve il sito ADESSO.
    expect(boxBoot).toMatch(/sta servendo il sito adesso/);
    // In installazione si rimanda al primo avvio.
    expect(boxInstall).toMatch(/npm install/);
  });

  test('unknown stampa un box che dichiara il punto cieco', () => {
    const tier = checkNodeVersion({ projectRoot: radiceCon(undefined), running: '22.22.0' });
    expect(tier).toBe('unknown');
    expect(avvisi[0]).toMatch(/INATTIVO/);
  });
});

describe('aggancio: senza chiamante il modulo è inerte', () => {
  // ⚠️ Questi due sono i test che contano davvero. Un modulo perfetto che
  // nessuno invoca non protegge niente — ed è esattamente come il floor di Node
  // è rimasto non verificato per l'intera vita del progetto.
  test('index.js invoca checkNodeVersion al boot', () => {
    const src = fs.readFileSync(path.join(RADICE, 'index.js'), 'utf8');
    expect(src).toMatch(/nodeVersionCheck/);
    expect(src).toMatch(/checkNodeVersion\(/);
  });

  test('scripts/depsSync.js lo invoca a fine esecuzione (quindi anche in postinstall)', () => {
    const src = fs.readFileSync(path.join(RADICE, 'scripts/depsSync.js'), 'utf8');
    expect(src).toMatch(/nodeVersionCheck/);
    expect(src).toMatch(/checkNodeVersion\(/);
  });

  test('il modulo NON esce da sé: nessun process.exit nel sorgente', () => {
    // Il contratto condiviso con core/sessionSecurity.js: classifica, stampa,
    // ritorna. Un exit qui trasformerebbe un avviso in un sito spento.
    const src = fs.readFileSync(path.join(RADICE, 'core/nodeVersionCheck.js'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n').filter((r) => !r.trim().startsWith('//')).join('\n');
    expect(src).not.toMatch(/process\.exit/);
  });
});
