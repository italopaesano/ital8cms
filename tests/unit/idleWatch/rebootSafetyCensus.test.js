// Questo file segue lo standard del progetto ital8cms
'use strict';

/**
 * CENSIMENTO della classe « tutto ciò che rende non sicuro un riavvio ».
 *
 * PERCHÉ UN CENSIMENTO
 * --------------------
 * I test del verdetto provano che i cinque veti funzionano. Nessuno di loro può
 * accorgersi di un veto che MANCA: il giorno che il progetto acquisisce un nuovo
 * lavoro lungo — una rigenerazione di sitemap schedulata, un import, una
 * potatura automatica dei backup — `idleWatch` autorizzerà un riavvio nel mezzo,
 * e tutta la suite resterà verde. Il difetto non starebbe nel codice nuovo né in
 * quello vecchio, ma nel fatto che nessuno ha deciso se quel lavoro conta.
 *
 * La domanda che individua la classe: « perché questo lavoro e non i suoi
 * fratelli? ». La risposta è che la condizione che rende un lavoro pericoloso è
 * sempre la stessa — dura più di un istante e lascia l'installazione a metà — e
 * i candidati vivono tutti nello stesso posto: `scripts/`.
 *
 * DUE FRONTI
 * ----------
 *   A. ogni motivo di rifiuto DICHIARATO dal resolver è davvero raggiungibile:
 *      una costante aggiunta e mai restituita è un veto che non esiste;
 *   B. ogni script di `scripts/` è classificato a mano — « deve vetare » oppure
 *      « esente, perché… ». Uno script nuovo rende questo test rosso e viene
 *      nominato.
 *
 * ⚠ LE ESENZIONI PORTANO LA LORO RAGIONE. Senza, questa lista degenera in due
 * modi noti: marcisce (qualcuno aggiunge un membro e nessuno se ne accorge), o
 * dà fastidio e si finisce per disattivarla. Con la ragione scritta accanto,
 * un'esenzione è una DECISIONE leggibile da chi arriva dopo — e, soprattutto,
 * dice a che condizione scade.
 */

const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = path.resolve(__dirname, '../../..');
const SCRIPTS_DIR = path.join(PROJECT_ROOT, 'scripts');
const RESOLVER_PATH = path.join(PROJECT_ROOT, 'plugins', 'idleWatch', 'lib', 'verdictResolver.js');
const PROBE_PATH = path.join(PROJECT_ROOT, 'plugins', 'idleWatch', 'lib', 'internalJobsProbe.js');

const resolveVerdict = require('../../../plugins/idleWatch/lib/verdictResolver');

/**
 * Script che DEVONO far scattare il veto dei lavori interni, e il modo in cui
 * `idleWatch` se ne accorge. Il modo conta: un veto che dipende da una traccia
 * su disco è cieco se quella traccia cambia nome.
 */
const DEVONO_VETARE = {
  'update.js': 'lascia `.update.lock` nella radice per tutta la durata del self-update',
};

/**
 * Script esenti, ciascuno con la sua ragione e la sua scadenza.
 */
const ESENTI = {
  'backup.js':
    'ESENZIONE DEL MAINTAINER (2026-12-07): gira come processo separato e non lascia ' +
    'alcuna traccia su disco, quindi invisibile. Vale perché il comando lo lancia a mano ' +
    'un solo sistemista, fuori dalla finestra notturna, e l\'aggiornamento del CMS è ' +
    'manuale e non si sovrappone a quello automatico di NixOS. ' +
    'SCADE quando il backup diventa schedulato o parte da un\'altra mano → allora va ' +
    'dotato dello stesso lock di update.js. Tracciata in TODO.md.',
  'restore.js':
    'come backup.js, stessa esenzione e stessa scadenza — con l\'aggravante che un ' +
    'ripristino interrotto lascia l\'installazione a metà: se un domani si automatizza, ' +
    'questo è il primo a cui dare un lock.',
  'depsSync.js':
    'installa dipendenze npm, quindi sarebbe pericoloso; ma l\'invocazione automatica ' +
    'avviene DENTRO update.js, che tiene già il lock, e il postinstall gira a installazione ' +
    'ferma. Resta scoperto solo il lancio manuale.',
  'init.js':
    'wizard di installazione: interattivo, quindi c\'è per definizione una persona alla ' +
    'tastiera. Un riavvio automatico nel mezzo è un problema che il veto non risolverebbe ' +
    '(il wizard aspetta un input, non finisce da sé).',
  'backupList.js': 'sola lettura: elenca gli snapshot, non scrive nulla.',
  'backupManager.js':
    'elimina e pota snapshot. Una cancellazione interrotta non lascia uno stato a metà ' +
    '(l\'unlink è atomico) e non toglie nulla all\'installazione viva.',
  'checkNixShell.js': 'controllo d\'ambiente, sola lettura, dura millisecondi.',
  'diagWwwFilesystem.js': 'diagnostica di sola lettura su /www.',
  'generateConfigDefaults.js':
    'strumento di sviluppo: rigenera i `.default` committati partendo dai vivi. Non gira ' +
    'su un\'installazione in produzione.',
  'testRunner.js': 'esecutore della suite di test: non gira in produzione.',
};

// ─────────────────────────────────────────────────────────────────────────────

describe('fronte A — ogni motivo dichiarato è raggiungibile', () => {
  test('nessuna costante REASONS è dichiarata e mai restituita', () => {
    const sorgente = fs.readFileSync(RESOLVER_PATH, 'utf8');
    const morti = Object.keys(resolveVerdict.REASONS)
      .filter((chiave) => !sorgente.includes(`REASONS.${chiave}`));

    if (morti.length > 0) {
      throw new Error(
        'motivi di rifiuto dichiarati in REASONS e mai restituiti da un checker: ' +
        morti.join(', ') + '\n' +
        '  Un motivo che nessuno emette è un veto che NON ESISTE: il nome c\'è, la\n' +
        '  protezione no. Collegalo a un checker, oppure rimuovi la costante.'
      );
    }
  });

  test('l\'ordine dei veti copre tutti i checker, e nessuno è orfano', () => {
    // Un nome in VETO_ORDER senza checker farebbe lanciare ogni verdetto; un
    // checker fuori da VETO_ORDER non verrebbe MAI consultato — e quella è la
    // forma silenziosa, quindi è questa che va presidiata.
    const sorgente = fs.readFileSync(RESOLVER_PATH, 'utf8');
    const inizio = sorgente.indexOf('const CHECKERS = {');
    expect(inizio).toBeGreaterThan(-1);
    const corpo = sorgente.slice(inizio, sorgente.indexOf('\n};', inizio));
    const definiti = [...corpo.matchAll(/^\n?\s{2}([A-Za-z_$][\w$]*)\(ctx\)/gm)].map((m) => m[1]);

    expect(definiti.length).toBeGreaterThan(0);
    const orfani = definiti.filter((n) => !resolveVerdict.VETO_ORDER.includes(n));
    if (orfani.length > 0) {
      throw new Error(
        'checker definiti ma NON presenti in VETO_ORDER: ' + orfani.join(', ') + '\n' +
        '  Non verranno mai consultati: il veto è scritto e inerte.\n' +
        `  VETO_ORDER attuale: ${resolveVerdict.VETO_ORDER.join(', ')}\n` +
        `  checker trovati:    ${definiti.join(', ')}`
      );
    }
  });
});

describe('fronte B — ogni lavoro lungo del progetto è classificato', () => {
  const presenti = fs.readdirSync(SCRIPTS_DIR)
    .filter((f) => f.endsWith('.js'))
    .sort();

  test('nessuno script di scripts/ è privo di classificazione', () => {
    const classificati = new Set([...Object.keys(DEVONO_VETARE), ...Object.keys(ESENTI)]);
    const nuovi = presenti.filter((f) => !classificati.has(f));

    if (nuovi.length > 0) {
      throw new Error(
        'script NUOVI, mai classificati rispetto alla sicurezza di un riavvio: ' +
        nuovi.join(', ') + '\n' +
        '\n  Decidi, per ciascuno, una delle due cose e scrivila in\n' +
        '  tests/unit/idleWatch/rebootSafetyCensus.test.js:\n' +
        '\n    • DEVONO_VETARE — dura più di un istante e lascia l\'installazione a metà.\n' +
        '      Serve una traccia osservabile (il modello è `.update.lock` di update.js)\n' +
        '      e una riga in plugins/idleWatch/lib/internalJobsProbe.js che la legga.\n' +
        '\n    • ESENTI — con la RAGIONE e la condizione a cui l\'esenzione scade.\n' +
        '      Un\'esenzione senza ragione è una dimenticanza travestita da decisione.\n' +
        '\n  Finché non è classificato, idleWatch può autorizzare un riavvio mentre\n' +
        '  quello script sta girando, e nessun test lo segnalerà.'
      );
    }
  });

  test('nessuna classificazione punta a uno script che non esiste più', () => {
    const classificati = [...Object.keys(DEVONO_VETARE), ...Object.keys(ESENTI)].sort();
    const fantasmi = classificati.filter((f) => !presenti.includes(f));
    if (fantasmi.length > 0) {
      throw new Error(
        'script classificati ma inesistenti: ' + fantasmi.join(', ') +
        '\n  La lista sta marcendo: ripulisci le voci morte, altrimenti perde credibilità.' +
        `\n  presenti: ${presenti.join(', ')}`
      );
    }
  });

  test('ogni script che DEVE vetare lascia una traccia che la sonda legge', () => {
    const sorgenteSonda = fs.readFileSync(PROBE_PATH, 'utf8');
    for (const [script, comeSeNeAccorge] of Object.entries(DEVONO_VETARE)) {
      const sorgenteScript = fs.readFileSync(path.join(SCRIPTS_DIR, script), 'utf8');
      // La traccia dichiarata è `.update.lock`: deve comparire in ENTRAMBI i
      // file, altrimenti il veto è cieco senza che nulla lo dica.
      const traccia = /`?\.?[\w.]*\.lock`?/.exec(comeSeNeAccorge);
      const nomeTraccia = traccia ? traccia[0].replace(/`/g, '') : null;
      if (!nomeTraccia) continue;

      if (!sorgenteScript.includes(nomeTraccia)) {
        throw new Error(
          `scripts/${script} non menziona più "${nomeTraccia}", che è la traccia su cui ` +
          'si regge il suo veto. Il veto « lavori interni » è diventato cieco in silenzio.'
        );
      }
      if (!sorgenteSonda.includes(nomeTraccia)) {
        throw new Error(
          `la sonda non legge più "${nomeTraccia}": ${script} può girare mentre idleWatch ` +
          'autorizza un riavvio.'
        );
      }
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('fronte C — ogni chiave di configurazione è VALIDATA', () => {
  const loadJson5 = require('../../../core/loadJson5');
  const { THRESHOLD_SHAPE } = resolveVerdict;

  const spedito = loadJson5(path.join(PROJECT_ROOT, 'plugins', 'idleWatch', 'pluginConfig.default.json5'));

  test('le chiavi del `.default` spedito e quelle validate COINCIDONO', () => {
    // PERCHÉ UN CENSIMENTO E NON UN TEST: i test di normalizeThresholds provano
    // che le sei chiavi di oggi sono validate. Nessuno di loro può accorgersi
    // della SETTIMA, aggiunta il mese prossimo e letta direttamente da un veto
    // con un fallback permissivo — che è esattamente il difetto chiuso dalla
    // revisione, in cui ogni veto interpretava la propria impostazione da sé e
    // in caso di dubbio si spegneva.
    const nelDefault = Object.keys(spedito.custom).sort();
    const validate = Object.keys(THRESHOLD_SHAPE).sort();

    const nonValidate = nelDefault.filter((k) => !validate.includes(k));
    const inesistenti = validate.filter((k) => !nelDefault.includes(k));

    if (nonValidate.length > 0) {
      throw new Error(
        'chiavi presenti nel pluginConfig.default.json5 spedito e MAI validate: ' +
        nonValidate.join(', ') + '\n' +
        '\n  Una chiave che nessuno valida verrà letta da un veto che, non capendola,\n' +
        '  si spegnerà in silenzio: il verdetto dirà « via libera » a sito occupato.\n' +
        '  Dichiarala in THRESHOLD_SHAPE (plugins/idleWatch/lib/verdictResolver.js)\n' +
        '  con il suo tipo: `seconds`, `flag` oppure `window`.'
      );
    }
    if (inesistenti.length > 0) {
      throw new Error(
        'chiavi validate ma assenti dal `.default` spedito: ' + inesistenti.join(', ') + '\n' +
        '  Ogni installazione fallirebbe la validazione al boot, perché una chiave\n' +
        '  mancante è un problema dichiarato. Aggiungile al .default o togli la validazione.'
      );
    }
  });

  test('il `.default` spedito passa la propria validazione', () => {
    // Se questo diventa rosso, un clone fresco non parte: il gate del boot
    // rifiuterebbe il config che il progetto stesso distribuisce. È il gemello,
    // per idleWatch, del presidio che legge il koaSession.default REALMENTE
    // spedito e pretende che il gate lo rifiuti (REVIEW.md → A2).
    const { problems } = resolveVerdict.normalizeThresholds(spedito.custom);
    if (problems.length > 0) {
      throw new Error(
        'il pluginConfig.default.json5 SPEDITO non passa normalizeThresholds:\n' +
        problems.map((p) => `  • ${p}`).join('\n')
      );
    }
  });
});
