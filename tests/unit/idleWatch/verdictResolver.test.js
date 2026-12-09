// Questo file segue lo standard del progetto ital8cms
'use strict';

/**
 * Test per plugins/idleWatch/lib/verdictResolver.js — il giudizio di idleWatch.
 *
 * PERCHÉ CONTA
 * ------------
 * Questo modulo decide se una macchina si riavvia. Un errore qui non rompe
 * niente in modo visibile: autorizza un riavvio mentre qualcuno sta guardando il
 * sito (e chi guarda vede una connessione cadere, senza sapere perché), oppure
 * lo nega per sempre — e allora un aggiornamento di sicurezza resta costruito e
 * mai attivo, con il sistema che *crede* di essere aggiornato perché il kernel
 * vecchio gira ancora. Entrambi gli esiti sono silenziosi.
 *
 * COSA SI FISSA
 * -------------
 *   • i CONFINI delle soglie, provati a ±1 secondo: è l'unico modo di sapere da
 *     che parte cade l'uguaglianza, e non si può dedurre leggendo il codice;
 *   • l'ORDINE dei veti, che decide quale motivo viene riportato quando più di
 *     uno si applica — e il motivo è l'unica cosa che l'amministratore legge
 *     alle tre di notte;
 *   • i DUE PAVIMENTI: un processo appena avviato non è « quieto da sempre »,
 *     né per il traffico né per l'attività admin;
 *   • le DIREZIONI DI FALLIMENTO: un errore di programmazione lancia, un'incognita
 *     operativa rinvia con un motivo che la nomina — mai un veto disattivato per
 *     omissione.
 *
 * La funzione è pura: l'istante entra come argomento, quindi i confini si provano
 * in millisecondi di test invece che in quindici minuti reali.
 */

const resolveVerdict = require('../../../plugins/idleWatch/lib/verdictResolver');
const { REASONS, VETO_ORDER } = resolveVerdict;

/** Istante di riferimento fisso: nessun test dipende dall'orologio reale. */
const NOW = Date.UTC(2026, 11, 8, 3, 0, 0); // 8 dicembre 2026, 03:00 UTC

/** Soglie « tutto acceso », come il `.default` spedito. */
const soglieSpedite = () => ({
  quietForSeconds: 900,
  adminQuietForSeconds: 3600,
  countBotsAsTraffic: false,
  vetoOnRequestsInFlight: true,
  vetoOnInternalJobs: true,
  allowedWindow: '',
});

/**
 * Stato « sito deserto da un pezzo »: nessuna richiesta in volo, traffico e
 * attività admin vecchi, nessun lavoro interno. Il caso che deve dire sì.
 */
const statoQuieto = (override = {}) => ({
  startedAt: NOW - 48 * 3600 * 1000,
  lastTrafficAt: NOW - 7200 * 1000,
  lastAdminActivityAt: NOW - 7200 * 1000,
  requestsInFlight: 0,
  oldestInFlightStartedAt: null,
  oldestInFlightPath: null,
  internalJobs: { writeQueueDepth: 0, updateInProgress: false },
  ...override,
});

const verdetto = (statoOverride = {}, soglieOverride = {}, now = NOW) =>
  resolveVerdict(statoQuieto(statoOverride), { ...soglieSpedite(), ...soglieOverride }, now);

// ─────────────────────────────────────────────────────────────────────────────

/**
 * Asserzione che PORTA CON SÉ LE PROVE.
 *
 * `expect(v.quiet).toBe(true)` si accorge del difetto ma stampa « Expected: true
 * / Received: false » e nient'altro. MISURATO su questo stesso modulo: la prima
 * mutazione — il confine della quiete spostato di un secondo — è diventata rossa
 * dicendo esattamente quello, e da quel messaggio non si capisce né quale soglia
 * sia in gioco né da che parte sia caduta l'uguaglianza.
 *
 * jest stampa per intero il messaggio di un `Error` lanciato a mano, quindi il
 * fallimento nomina il motivo atteso, quello ottenuto, i numeri osservati e le
 * soglie in vigore. NON si usa `toMatchObject`: stampa solo le chiavi che
 * differiscono, ed è il presidio che in questo progetto si è già creduto
 * esistente senza esserlo (vedi CLAUDE.md → Metodo dei presidi, principio 2).
 */
function esigiVerdetto(v, atteso, contesto) {
  const reasonAtteso = atteso.reason === undefined
    ? (atteso.quiet ? null : '<qualunque>')
    : atteso.reason;
  const quietOk = v.quiet === atteso.quiet;
  const reasonOk = reasonAtteso === '<qualunque>' ? true : v.reason === reasonAtteso;
  if (quietOk && reasonOk) return;

  throw new Error(
    `${contesto}\n` +
    `  atteso:   quiet=${atteso.quiet}  reason=${reasonAtteso}\n` +
    `  ottenuto: quiet=${v.quiet}  reason=${v.reason}\n` +
    `  evidenza: ${JSON.stringify(v.evidence)}\n` +
    `  soglie:   quietForSeconds=${v.thresholds.quietForSeconds} ` +
    `adminQuietForSeconds=${v.thresholds.adminQuietForSeconds} ` +
    `vetoOnRequestsInFlight=${v.thresholds.vetoOnRequestsInFlight} ` +
    `vetoOnInternalJobs=${v.thresholds.vetoOnInternalJobs} ` +
    `allowedWindow="${v.thresholds.allowedWindow}"`
  );
}


describe('il caso che deve dire sì', () => {
  test('sito deserto da due ore, niente in volo, niente lavori → via libera', () => {
    const v = verdetto();
    expect(v.quiet).toBe(true);
    expect(v.reason).toBeNull();
  });

  test('il verdetto positivo porta comunque i numeri, non solo un sì', () => {
    // Un « sì » nudo non si può usare: la GUI non ha nulla da disegnare e il
    // journal non conserva perché quella notte si è riavviato.
    const v = verdetto();
    expect(v.evidence).toMatchObject({
      idleSeconds: 7200,
      adminIdleSeconds: 7200,
      requestsInFlight: 0,
      uptimeSeconds: 48 * 3600,
    });
  });

  test('riporta le soglie usate, così un « no » si legge senza aprire il config', () => {
    const v = verdetto({}, { quietForSeconds: 123 });
    expect(v.thresholds.quietForSeconds).toBe(123);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('confine della quiete — dove cade l\'uguaglianza', () => {
  const conQuieteDi = (secondi) => verdetto({ lastTrafficAt: NOW - secondi * 1000 });

  test('899s con soglia 900 → rinvia', () => {
    const v = conQuieteDi(899);
    esigiVerdetto(v, { quiet: false, reason: REASONS.QUIET_TOO_SHORT }, 'quiete 899s, soglia 900s: deve rinviare');
    expect(v.evidence).toMatchObject({ idleSeconds: 899, requiredSeconds: 900 });
  });

  test('900s esatti con soglia 900 → via libera (il confine è incluso)', () => {
    esigiVerdetto(conQuieteDi(900), { quiet: true }, 'quiete 900s, soglia 900s: il confine è INCLUSO, deve dare via libera');
  });

  test('901s con soglia 900 → via libera', () => {
    esigiVerdetto(conQuieteDi(901), { quiet: true }, 'quiete 901s, soglia 900s: deve dare via libera');
  });

  test('soglia 0 disattiva il veto della quiete (unico modo dichiarato)', () => {
    expect(verdetto({ lastTrafficAt: NOW }, { quietForSeconds: 0 }).quiet).toBe(true);
  });

  test('soglia NEGATIVA non disattiva: rifiuta nominando la chiave', () => {
    // Prima `required <= 0` trattava un -1 come « veto spento ». Un numero
    // negativo non è una scelta: è un errore, e va detto invece di tradursi in
    // silenzio nella risposta più permissiva possibile.
    const v = verdetto({ lastTrafficAt: NOW }, { quietForSeconds: -1 });
    esigiVerdetto(v, { quiet: false, reason: REASONS.THRESHOLDS_INVALID },
      'quietForSeconds: -1 non deve spegnere il veto');
    expect(v.evidence.problems.join(' ')).toMatch(/quietForSeconds/);
  });
});

describe('confine dell\'attività admin', () => {
  const conAdminDi = (secondi) => verdetto({ lastAdminActivityAt: NOW - secondi * 1000 });

  test('3599s con soglia 3600 → rinvia, e nomina l\'admin', () => {
    const v = conAdminDi(3599);
    esigiVerdetto(v, { quiet: false, reason: REASONS.ADMIN_ACTIVE }, "admin inattivo 3599s, soglia 3600s: deve rinviare nominando l'admin");
    expect(v.evidence).toMatchObject({ adminIdleSeconds: 3599, requiredSeconds: 3600 });
  });

  test('3600s esatti → via libera', () => {
    esigiVerdetto(conAdminDi(3600), { quiet: true }, 'admin inattivo 3600s, soglia 3600s: il confine è INCLUSO');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('i due pavimenti — un processo appena avviato non è quieto da sempre', () => {
  test('senza alcun traffico mai visto, la quiete è l\'età del processo, non infinita', () => {
    // È il difetto che nasce da sé scrivendo `now - lastTrafficAt` con
    // lastTrafficAt a null: il processo è su da 20 secondi e il verdetto
    // sosterrebbe un deserto di cinquantasei anni.
    const v = resolveVerdict(
      {
        startedAt: NOW - 20 * 1000,
        lastTrafficAt: null,
        lastAdminActivityAt: null,
        requestsInFlight: 0,
        internalJobs: { writeQueueDepth: 0, updateInProgress: false },
      },
      soglieSpedite(),
      NOW
    );
    expect(v.quiet).toBe(false);
    expect(v.reason).toBe(REASONS.QUIET_TOO_SHORT);
    expect(v.evidence.idleSeconds).toBe(20);
  });

  test('un traffico più VECCHIO dell\'avvio non allunga la quiete', () => {
    const v = verdetto({
      startedAt: NOW - 30 * 1000,
      lastTrafficAt: NOW - 99999 * 1000,
    });
    expect(v.evidence.idleSeconds).toBe(30);
    expect(v.reason).toBe(REASONS.QUIET_TOO_SHORT);
  });

  test('il pavimento vale anche per l\'orologio admin (caso « Salva e riavvia »)', () => {
    // Una GUI admin che riavvia il CMS lo fa MENTRE un amministratore lavora:
    // dopo il riavvio non esiste più alcuna traccia di quella sessione, e senza
    // pavimento il verdetto direbbe « nessun admin da sempre ».
    const v = verdetto({
      startedAt: NOW - 60 * 1000,
      lastTrafficAt: NOW - 7200 * 1000, // irrilevante: anche questo viene pavimentato
      lastAdminActivityAt: null,
    });
    expect(v.quiet).toBe(false);
    expect(v.evidence.adminIdleSeconds).toBe(60);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('richieste in volo', () => {
  test('una richiesta in corso veta, anche con una quiete enorme', () => {
    const v = verdetto({
      requestsInFlight: 1,
      oldestInFlightStartedAt: NOW - 412 * 1000,
      oldestInFlightPath: '/media/catalogo-2026.pdf',
    });
    expect(v.reason).toBe(REASONS.IN_FLIGHT);
    expect(v.evidence).toMatchObject({
      requestsInFlight: 1,
      oldestInFlightSeconds: 412,
      oldestInFlightPath: '/media/catalogo-2026.pdf',
    });
  });

  test('vetoOnRequestsInFlight: false lo ignora', () => {
    const v = verdetto({ requestsInFlight: 3 }, { vetoOnRequestsInFlight: false });
    expect(v.quiet).toBe(true);
    expect(v.evidence.requestsInFlight).toBe(3); // riportata comunque
  });
});

describe('lavori interni', () => {
  test('coda di scrittura non vuota → rinvia', () => {
    const v = verdetto({ internalJobs: { writeQueueDepth: 2, updateInProgress: false } });
    expect(v.reason).toBe(REASONS.INTERNAL_JOBS);
    expect(v.evidence).toMatchObject({ writeQueueDepth: 2, updateInProgress: false });
  });

  test('update del CMS in corso → rinvia', () => {
    const v = verdetto({ internalJobs: { writeQueueDepth: 0, updateInProgress: true } });
    expect(v.reason).toBe(REASONS.INTERNAL_JOBS);
  });

  test('veto acceso ma sonda MANCANTE → rinvia e lo dichiara, non lo ignora', () => {
    // Un veto che si disattiva per omissione è il difetto peggiore di tutti:
    // il verdetto sarebbe positivo e nessuno saprebbe che quel controllo non
    // è mai stato fatto.
    const v = verdetto({ internalJobs: undefined });
    expect(v.quiet).toBe(false);
    expect(v.reason).toBe(REASONS.INTERNAL_JOBS_UNKNOWN);
  });

  test('veto spento: la sonda mancante non conta', () => {
    const v = verdetto({ internalJobs: undefined }, { vetoOnInternalJobs: false });
    expect(v.quiet).toBe(true);
  });
});

describe('finestra oraria opzionale', () => {
  test('vuota = nessun vincolo (l\'orologio appartiene a chi chiede)', () => {
    expect(verdetto({}, { allowedWindow: '' }).quiet).toBe(true);
  });

  test('dentro la finestra → non veta', () => {
    // NOW è 03:00 UTC; il resolver usa l'ora LOCALE, quindi la finestra si
    // costruisce dall'ora locale dell'istante per non dipendere dal fuso della
    // macchina che esegue la suite.
    const ora = new Date(NOW).getHours();
    const finestra = `${String(ora).padStart(2, '0')}:00-${String((ora + 2) % 24).padStart(2, '0')}:00`;
    expect(verdetto({}, { allowedWindow: finestra }).quiet).toBe(true);
  });

  test('fuori dalla finestra → rinvia e la nomina', () => {
    const ora = new Date(NOW).getHours();
    const inizio = (ora + 3) % 24;
    const finestra = `${String(inizio).padStart(2, '0')}:00-${String((inizio + 1) % 24).padStart(2, '0')}:00`;
    const v = verdetto({}, { allowedWindow: finestra });
    expect(v.reason).toBe(REASONS.OUTSIDE_ALLOWED_WINDOW);
    expect(v.evidence.allowedWindow).toBe(finestra);
  });

  test('finestra MALFORMATA → rifiuto che NOMINA la chiave (colta dalla validazione)', () => {
    // Prima questo caso produceva `allowed_window_invalid` a tempo di verdetto.
    // Ora la finestra è validata quando il config viene letto, quindi il
    // problema si manifesta al BOOT e non alle tre di notte — e il ramo del
    // checker che lo gestiva è stato rimosso perché irraggiungibile.
    const v = verdetto({}, { allowedWindow: 'dalle due alle quattro' });
    esigiVerdetto(v, { quiet: false, reason: REASONS.THRESHOLDS_INVALID },
      'una finestra non interpretabile deve far rifiutare il verdetto');
    expect(v.evidence.problems.join(' ')).toMatch(/allowedWindow/);
  });

  test('una finestra che scavalca la mezzanotte è letta come tale', () => {
    const { parseWindow } = resolveVerdict;
    expect(parseWindow('22:00-04:00')).toEqual({ startMinute: 1320, endMinute: 240 });
    expect(parseWindow('25:00-04:00')).toBeNull();
    expect(parseWindow('22:70-04:00')).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('l\'ordine dei veti è un dato, e decide quale motivo si legge', () => {
  test('l\'ordine dichiarato è quello atteso', () => {
    expect(VETO_ORDER).toEqual(['inFlight', 'quiet', 'admin', 'internalJobs', 'allowedWindow']);
  });

  test('con TUTTI i veti applicabili vince il primo dell\'ordine', () => {
    // La finestra è VALIDA ma non comprende l'istante del test: serve un quinto
    // veto applicabile, e una stringa malformata non va più bene perché adesso
    // la validazione rifiuta l'intero config prima di consultare i veti.
    const oraFuori = (new Date(NOW).getHours() + 3) % 24;
    const finestraFuori = `${String(oraFuori).padStart(2, '0')}:00-${String((oraFuori + 1) % 24).padStart(2, '0')}:00`;
    const v = verdetto(
      {
        requestsInFlight: 1,
        lastTrafficAt: NOW,
        lastAdminActivityAt: NOW,
        internalJobs: { writeQueueDepth: 5, updateInProgress: true },
      },
      { allowedWindow: finestraFuori }
    );
    esigiVerdetto(v, { quiet: false, reason: REASONS.IN_FLIGHT }, "tutti i veti applicabili: deve vincere il PRIMO dell'ordine (inFlight)");
  });

  test('spento il primo, vince il secondo', () => {
    const v = verdetto(
      {
        requestsInFlight: 1,
        lastTrafficAt: NOW,
        lastAdminActivityAt: NOW,
        internalJobs: { writeQueueDepth: 5, updateInProgress: true },
      },
      { vetoOnRequestsInFlight: false }
    );
    esigiVerdetto(v, { quiet: false, reason: REASONS.QUIET_TOO_SHORT }, "inFlight spento: deve vincere il SECONDO dell'ordine (quiet)");
  });

  test('quiete soddisfatta ma admin recente → vince l\'admin, non la quiete', () => {
    const v = verdetto({ lastTrafficAt: NOW - 7200 * 1000, lastAdminActivityAt: NOW - 60 * 1000 });
    esigiVerdetto(v, { quiet: false, reason: REASONS.ADMIN_ACTIVE }, 'quiete ok (7200s) ma admin a 60s: deve vincere admin, non quiet');
  });

  test('tutto quieto tranne i lavori interni → vincono i lavori interni', () => {
    const v = verdetto({ internalJobs: { writeQueueDepth: 1, updateInProgress: false } });
    expect(v.reason).toBe(REASONS.INTERNAL_JOBS);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('direzioni di fallimento — cosa lancia e cosa rinvia', () => {
  test('startedAt mancante LANCIA, e il messaggio dice perché è indispensabile', () => {
    expect(() => resolveVerdict({ lastTrafficAt: NOW }, soglieSpedite(), NOW))
      .toThrow(/startedAt.*pavimento/s);
  });

  test('stato non oggetto lancia', () => {
    expect(() => resolveVerdict(null, soglieSpedite(), NOW)).toThrow(TypeError);
  });

  test('soglie non oggetto lancia', () => {
    expect(() => resolveVerdict(statoQuieto(), null, NOW)).toThrow(TypeError);
  });

  test('istante non finito lancia, e riporta il valore ricevuto', () => {
    expect(() => resolveVerdict(statoQuieto(), soglieSpedite(), NaN)).toThrow(/nowMs.*NaN/s);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('salvaguardia — normalizeThresholds(): illeggibile si DICHIARA, non si spegne', () => {
  const { normalizeThresholds } = resolveVerdict;
  const spedite = () => ({
    quietForSeconds: 900, adminQuietForSeconds: 3600, countBotsAsTraffic: false,
    vetoOnRequestsInFlight: true, vetoOnInternalJobs: true, allowedWindow: '',
  });

  test('il blocco spedito passa senza problemi', () => {
    const { thresholds, problems } = normalizeThresholds(spedite());
    expect(problems).toEqual([]);
    expect(thresholds).toEqual(spedite());
  });

  test('1 e 0 valgono come true e false — è l\'idioma booleano del progetto', () => {
    // `active: 1`, `isInstalled: 1`, `debugMode: 1`: chi scrive
    // `vetoOnRequestsInFlight: 1` segue la convenzione di casa. Prima quel valore
    // SPEGNEVA il veto — misurato — che è l'esito peggiore possibile per una
    // cintura di sicurezza: si legge « acceso » e si ottiene « spento ».
    const { thresholds, problems } = normalizeThresholds({
      ...spedite(), vetoOnRequestsInFlight: 1, vetoOnInternalJobs: 0, countBotsAsTraffic: 1,
    });
    expect(problems).toEqual([]);
    expect(thresholds.vetoOnRequestsInFlight).toBe(true);
    expect(thresholds.vetoOnInternalJobs).toBe(false);
    expect(thresholds.countBotsAsTraffic).toBe(true);
  });

  test('la STRINGA "1" è rifiutata, di proposito', () => {
    // Una GUI admin che posta stringhe deve normalizzare prima di salvare, come
    // `urlRedirect` ha imparato a fare con normalizeFormRule(): accettarle qui
    // nasconderebbe il bug di tipo della GUI, e il precedente del progetto è un
    // 302 scelto a mano che diventava 301 permanente in silenzio.
    const { problems } = normalizeThresholds({ ...spedite(), vetoOnInternalJobs: '1' });
    expect(problems.join(' ')).toMatch(/vetoOnInternalJobs/);
  });

  test('una chiave MANCANTE è un problema, non un valore di default', () => {
    const senza = spedite(); delete senza.adminQuietForSeconds;
    const { problems } = normalizeThresholds(senza);
    expect(problems.join(' ')).toMatch(/adminQuietForSeconds.*manca/);
  });

  test('0 è legale (veto spento), negativo e non numerico no', () => {
    expect(normalizeThresholds({ ...spedite(), quietForSeconds: 0 }).problems).toEqual([]);
    expect(normalizeThresholds({ ...spedite(), quietForSeconds: -1 }).problems.join(' '))
      .toMatch(/quietForSeconds/);
    expect(normalizeThresholds({ ...spedite(), quietForSeconds: 'quindici' }).problems.join(' '))
      .toMatch(/quietForSeconds/);
  });

  test('la finestra è validata nella FORMA, al boot e non alle tre di notte', () => {
    expect(normalizeThresholds({ ...spedite(), allowedWindow: '22:00-04:00' }).problems).toEqual([]);
    expect(normalizeThresholds({ ...spedite(), allowedWindow: '' }).problems).toEqual([]);
    expect(normalizeThresholds({ ...spedite(), allowedWindow: '25:00-04:00' }).problems.join(' '))
      .toMatch(/allowedWindow/);
    expect(normalizeThresholds({ ...spedite(), allowedWindow: 120 }).problems.join(' '))
      .toMatch(/allowedWindow/);
  });

  test('blocco vuoto, assente o non oggetto: TUTTE le chiavi riportate', () => {
    expect(normalizeThresholds({}).problems).toHaveLength(6);
    expect(normalizeThresholds(null).problems).toHaveLength(1);
    expect(normalizeThresholds('soglie').problems).toHaveLength(1);
  });

  test('una sonda dei lavori interni che risponde male vale « non lo so »', () => {
    // Prima `Number(jobs.writeQueueDepth) || 0` trasformava un NaN in uno zero
    // rassicurante: il veto si spegneva su un dato che non si era capito.
    const v = resolveVerdict(
      statoQuieto({ internalJobs: { writeQueueDepth: 'molte', updateInProgress: false } }),
      soglieSpedite(), NOW
    );
    esigiVerdetto(v, { quiet: false, reason: REASONS.INTERNAL_JOBS_UNKNOWN },
      'una sonda illeggibile deve produrre « non lo so », non « nulla in corso »');
  });
});
