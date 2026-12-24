/**
 * rules-editor.js — le due viste sulle regole, coordinate.
 *
 * ─── LE REGOLE DI COORDINAMENTO (CLAUDE.md → Le Tre Viste) ───────────────────
 *
 * 1. FONTE DI VERITÀ UNICA: il file redirectMap.json5 su disco. Nessuna delle
 *    due viste tiene uno stato che l'altra non possa ricostruire dal file.
 * 2. VALIDAZIONE CONDIVISA e sempre LATO SERVER: entrambe passano dal
 *    validatore del servizio urlRedirect. Non c'è una seconda validazione qui
 *    che possa divergere da quella — è esattamente la divergenza che il
 *    presidio guiConfigRoundTrip esiste per impedire.
 * 3. SWITCH ESPLICITO con avviso modifiche non salvate: cambiare vista
 *    RICARICA dal disco, quindi scarta ciò che non è stato salvato. Lo si dice
 *    con un modal invece di farlo di nascosto.
 * 4. Scrittura atomica + backup: le fa il server (core/safeConfigWrite).
 *
 * ─── PERCHE IL FORM SALVA SOLO LA CHIAVE `redirects` ─────────────────────────
 * Il server usa editJson5 sulla sola chiave `redirects`, così l'intestazione
 * del file — che documenta i tipi di pattern — e `schemaVersion` sopravvivono.
 * I commenti scritti DENTRO l'array non sempre si possono preservare: il server
 * restituisce `droppedComments` e qui vengono MOSTRATI, perché una perdita
 * dichiarata è una decisione dell'amministratore, una perdita silenziosa è un
 * difetto.
 */

(function () {
  'use strict';

  const base = '/' + apiPrefix + '/adminUrlRedirect';
  const el = (id) => document.getElementById(id);

  /** Lo stato del form: l'array di regole che l'utente sta modificando. */
  let regole = [];

  /** Modifiche non salvate, per vista. */
  let formSporco = false;
  let rawSporco = false;

  /** Il testo del file come l'abbiamo ricevuto, per capire se il raw è cambiato. */
  let rawOriginale = '';

  /** Vista attiva: 'form' | 'raw'. */
  let vistaAttiva = 'form';

  /** Vista verso cui si sta passando, in attesa della conferma del modal. */
  let vistaRichiesta = null;

  let modalSporco = null;

  // ── Messaggi ───────────────────────────────────────────────────────────────

  function alertGlobale(messaggio, tipo) {
    const box = el('globalAlert');
    box.className = 'alert alert-' + (tipo || 'info');
    box.textContent = messaggio;
    box.classList.remove('d-none');
    if (tipo === 'success') setTimeout(() => box.classList.add('d-none'), 5000);
  }

  /** Rende errori e avvisi del validatore del servizio. */
  function mostraEsito(esito, contenitore) {
    const box = el(contenitore);
    box.classList.remove('d-none');

    const lista = (titolo, voci, classe) => {
      if (!voci || !voci.length) return '';
      return '<div class="alert alert-' + classe + ' mb-2"><strong>' + titolo
        + '</strong><ul class="mb-0 mt-1">'
        + voci.map((v) => '<li>' + escapeHtml(v) + '</li>').join('')
        + '</ul></div>';
    };

    const errori = lista(i18n.errors, esito.errors, 'danger');
    const avvisi = lista(i18n.warnings, esito.warnings, 'warning');

    box.innerHTML = (errori + avvisi)
      || '<div class="alert alert-success mb-0">' + i18n.valid + '</div>';
  }

  /**
   * Mostra i commenti che la scrittura non ha potuto preservare.
   * Non è un errore: è una conseguenza da far vedere.
   */
  function mostraDropped(dropped) {
    if (!dropped || !dropped.length) return;
    const voci = dropped.map((d) =>
      '<li><code>' + escapeHtml((d.path || []).join('.')) + '</code>: '
      + escapeHtml(d.text || '') + '</li>'
    ).join('');
    alertGlobale('', 'warning');
    el('globalAlert').innerHTML = '<strong>' + i18n.droppedTitle + '</strong><div class="small mt-1">'
      + i18n.droppedBody + '</div><ul class="small mb-0 mt-1">' + voci + '</ul>';
  }

  // ── Vista C: il form ───────────────────────────────────────────────────────

  function disegnaForm() {
    const corpo = el('formTableBody');

    if (!regole.length) {
      corpo.innerHTML = '<tr><td colspan="5" class="text-center text-muted py-4">'
        + escapeHtml(i18n.empty) + '</td></tr>';
      return;
    }

    corpo.innerHTML = regole.map((r, i) =>
      '<tr>'
      + '<td class="text-end text-muted">' + (i + 1) + '</td>'
      + '<td><input type="text" class="form-control form-control-sm ur-code ur-from" '
        + 'value="' + escapeHtml(r.from || '') + '" data-i="' + i + '" placeholder="/vecchia-pagina"></td>'
      + '<td><input type="text" class="form-control form-control-sm ur-code ur-to" '
        + 'value="' + escapeHtml(r.to || '') + '" data-i="' + i + '" placeholder="/nuova-pagina"></td>'
      + '<td><select class="form-select form-select-sm ur-type" data-i="' + i + '">'
        + '<option value="301"' + (r.type !== 302 ? ' selected' : '') + '>301</option>'
        + '<option value="302"' + (r.type === 302 ? ' selected' : '') + '>302</option>'
        + '</select></td>'
      + '<td class="text-end text-nowrap">'
        + '<button class="btn btn-outline-secondary btn-sm ur-up" data-i="' + i + '" '
          + (i === 0 ? 'disabled' : '') + ' title="' + i18n.up + '">↑</button> '
        + '<button class="btn btn-outline-secondary btn-sm ur-down" data-i="' + i + '" '
          + (i === regole.length - 1 ? 'disabled' : '') + ' title="' + i18n.down + '">↓</button> '
        + '<button class="btn btn-outline-danger btn-sm ur-del" data-i="' + i + '" '
          + 'title="' + i18n.del + '">✕</button>'
      + '</td>'
      + '</tr>'
    ).join('');

    collegaEventiForm();
  }

  function collegaEventiForm() {
    const corpo = el('formTableBody');

    corpo.querySelectorAll('.ur-from').forEach((input) => {
      input.addEventListener('input', () => {
        regole[+input.dataset.i].from = input.value;
        formSporco = true;
      });
    });
    corpo.querySelectorAll('.ur-to').forEach((input) => {
      input.addEventListener('input', () => {
        regole[+input.dataset.i].to = input.value;
        formSporco = true;
      });
    });
    corpo.querySelectorAll('.ur-type').forEach((sel) => {
      sel.addEventListener('change', () => {
        regole[+sel.dataset.i].type = parseInt(sel.value, 10);
        formSporco = true;
      });
    });

    // Il riordino è un gesto di PRIMA CLASSE, non una comodità: l'ordine
    // dell'array decide quale regola vince.
    corpo.querySelectorAll('.ur-up').forEach((b) => {
      b.addEventListener('click', () => scambia(+b.dataset.i, +b.dataset.i - 1));
    });
    corpo.querySelectorAll('.ur-down').forEach((b) => {
      b.addEventListener('click', () => scambia(+b.dataset.i, +b.dataset.i + 1));
    });
    corpo.querySelectorAll('.ur-del').forEach((b) => {
      b.addEventListener('click', () => {
        regole.splice(+b.dataset.i, 1);
        formSporco = true;
        disegnaForm();
      });
    });
  }

  function scambia(a, b) {
    if (a < 0 || b < 0 || a >= regole.length || b >= regole.length) return;
    const t = regole[a];
    regole[a] = regole[b];
    regole[b] = t;
    formSporco = true;
    disegnaForm();
  }

  function aggiungiRegola() {
    regole.push({ from: '', to: '', type: 301 });
    formSporco = true;
    disegnaForm();
  }

  async function salvaForm() {
    try {
      const r = await fetch(base + '/rules-form', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rules: regole }),
      });
      const d = await r.json();

      if (!d.success) {
        mostraEsito({ errors: d.errors || [d.error], warnings: d.warnings || [] }, 'globalAlert');
        el('globalAlert').classList.remove('d-none');
        return;
      }

      formSporco = false;
      alertGlobale(i18n.saved + ' ' + d.ruleCount, 'success');
      if (d.droppedComments && d.droppedComments.length) mostraDropped(d.droppedComments);
      if (d.warnings && d.warnings.length) mostraEsito({ warnings: d.warnings }, 'validationResult');
      await caricaDalDisco(); // riallinea entrambe le viste al file appena scritto
    } catch (e) {
      alertGlobale(e.message, 'danger');
    }
  }

  // ── Vista B: l'editor grezzo ───────────────────────────────────────────────

  async function validaRaw() {
    try {
      const r = await fetch(base + '/validate-rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: el('rawEditor').value }),
      });
      mostraEsito(await r.json(), 'validationResult');
    } catch (e) {
      alertGlobale(e.message, 'danger');
    }
  }

  async function salvaRaw() {
    try {
      const r = await fetch(base + '/rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: el('rawEditor').value }),
      });
      const d = await r.json();

      if (!d.success) {
        mostraEsito({ errors: d.errors || [d.error], warnings: d.warnings || [] }, 'validationResult');
        return;
      }

      rawSporco = false;
      alertGlobale(i18n.saved + ' ' + d.ruleCount, 'success');
      mostraEsito({ errors: [], warnings: d.warnings || [] }, 'validationResult');
      await caricaDalDisco();
    } catch (e) {
      alertGlobale(e.message, 'danger');
    }
  }

  // ── La fonte di verità: il file su disco ───────────────────────────────────

  /**
   * Ricarica ENTRAMBE le viste dal file.
   *
   * Il form non viene costruito parsificando il testo nel browser: si parte dal
   * testo ricevuto dal server, lo si parsifica con JSON.parse dopo aver tolto i
   * commenti solo per popolare i campi. Se il parse non riesce — JSON5 ammette
   * forme che JSON non accetta — il form si dichiara non disponibile e si
   * rimanda all'editor, invece di mostrare un form a metà che salverebbe meno
   * regole di quante il file ne contiene.
   */
  async function caricaDalDisco() {
    try {
      const r = await fetch(base + '/rules');
      const d = await r.json();

      if (!d.enabled) el('disabledBanner').classList.remove('d-none');
      else el('disabledBanner').classList.add('d-none');

      rawOriginale = d.content || '';
      el('rawEditor').value = rawOriginale;
      rawSporco = false;
      // Senza testo non si è letto nulla: salvarlo vuoto passerebbe per una scelta.
      for (const id of ['btnSaveForm', 'btnSaveRaw']) el(id).disabled = d.content === undefined;
      if (d.error) alertGlobale(d.error, 'danger'); // sopra le due viste: vale per entrambe

      const estratte = estraiRegole(rawOriginale);
      if (estratte === null) {
        regole = [];
        // Il form non sa che cosa c'è nel file: salvandolo, l'elenco vuoto lo sostituirebbe.
        el('btnSaveForm').disabled = true;
        el('formTableBody').innerHTML =
          '<tr><td colspan="5" class="text-center text-warning py-4">'
          + escapeHtml('Il file contiene costrutti che il form non sa rappresentare. Usa l\'editor JSON5.')
          + '</td></tr>';
        formSporco = false;
        return;
      }

      regole = estratte;
      formSporco = false;
      disegnaForm();
    } catch (e) {
      alertGlobale(e.message, 'danger');
    }
  }

  /**
   * Rimuove commenti JSON5 (di riga e di blocco) e virgole finali da `testo`,
   * SENZA mai confondersi con ciò che sta dentro una stringa.
   *
   * Una pulizia a colpi di regex (com'era qui) non sa distinguere un `/* ... *​/`
   * reale da uno che si forma per caso fra i VALORI di due regole diverse: un
   * `to` che finisce con un wildcard finale ("/old/*") seguito, più avanti nel
   * file, da un `from` che ne ha uno iniziale ("/*nuovo") crea nel testo grezzo
   * la sagoma di un commento che attraversa le due regole — e tutto ciò che
   * sta in mezzo (compresa una regola intera) viene cancellato. Misurato: due
   * regole diventano una, e il risultato resta JSON valido, quindi nessun
   * errore lo segnala. Qui si scorre un carattere alla volta e si lascia
   * intatto tutto ciò che è dentro apici singoli o doppi.
   */
  function rimuoviCommentiEVirgoleFinali(testo) {
    let out = '';
    let inStringa = null;

    for (let i = 0; i < testo.length; i++) {
      const c = testo[i];
      const succ = testo[i + 1];

      if (inStringa) {
        out += c;
        if (c === '\\' && succ !== undefined) { out += succ; i++; continue; }
        if (c === inStringa) inStringa = null;
        continue;
      }

      if (c === '"' || c === '\'') { inStringa = c; out += c; continue; }

      if (c === '/' && succ === '/') { // commento di riga
        i += 2;
        while (i < testo.length && testo[i] !== '\n') i++;
        out += '\n';
        continue;
      }

      if (c === '/' && succ === '*') { // commento di blocco
        i += 2;
        while (i < testo.length && !(testo[i] === '*' && testo[i + 1] === '/')) i++;
        i++; // atterra sullo slash di chiusura, che il for consuma
        continue;
      }

      if (c === ',') { // virgola finale prima di } o ]
        let j = i + 1;
        while (j < testo.length && /\s/.test(testo[j])) j++;
        if (testo[j] === '}' || testo[j] === ']') continue;
      }

      out += c;
    }

    return out;
  }

  /**
   * Estrae l'array `redirects` dal testo del file.
   * @returns {Array|null} null se il testo non è rappresentabile nel form
   */
  function estraiRegole(testo) {
    try {
      // JSON5 non è disponibile lato client: si toglie ciò che JSON non
      // accetta. È abbastanza per i file che il form stesso produce; per
      // tutto il resto si risponde null e si rimanda all'editor, che è la
      // vista autorevole.
      const dati = JSON.parse(rimuoviCommentiEVirgoleFinali(testo));
      if (!dati || !Array.isArray(dati.redirects)) return null;
      return dati.redirects.map((r) => ({
        from: r.from || '',
        to: r.to || '',
        type: r.type === 302 ? 302 : 301,
      }));
    } catch (e) {
      return null;
    }
  }

  // Esposizione per i test (Jest/Node): nel browser `module` non esiste, quindi
  // questo blocco non gira mai lì — stesso schema "UMD minimo" del resto del
  // progetto, zero impatto sul comportamento in pagina.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { estraiRegole, rimuoviCommentiEVirgoleFinali };
  }

  // ── Lo switch fra le viste ─────────────────────────────────────────────────

  function cambiaVista(verso) {
    if (verso === vistaAttiva) return;

    if (el('rawEditor').value !== rawOriginale) rawSporco = true;
    const sporco = (vistaAttiva === 'form') ? formSporco : rawSporco;

    if (sporco) {
      vistaRichiesta = verso;
      el('dirtyModalBody').textContent =
        (vistaAttiva === 'form') ? i18n.dirtyToRaw : i18n.dirtyToForm;
      modalSporco.show();
      return;
    }

    applicaVista(verso);
  }

  async function applicaVista(verso) {
    vistaAttiva = verso;

    el('viewForm').classList.toggle('d-none', verso !== 'form');
    el('viewRaw').classList.toggle('d-none', verso !== 'raw');
    document.querySelectorAll('#viewTabs .nav-link').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === verso);
    });

    // Cambiare vista ricarica dal disco: è ciò che rende il file l'unica fonte
    // di verità, e il motivo per cui l'avviso di cui sopra è dovuto.
    await caricaDalDisco();
  }

  // ── Avvio ──────────────────────────────────────────────────────────────────

  document.addEventListener('DOMContentLoaded', () => {
    modalSporco = new bootstrap.Modal(el('dirtyModal'));

    document.querySelectorAll('#viewTabs .nav-link').forEach((b) => {
      b.addEventListener('click', () => cambiaVista(b.dataset.view));
    });

    el('btnDiscardAndSwitch').addEventListener('click', () => {
      modalSporco.hide();
      if (vistaRichiesta) {
        formSporco = false;
        rawSporco = false;
        applicaVista(vistaRichiesta);
        vistaRichiesta = null;
      }
    });

    el('btnAddRule').addEventListener('click', aggiungiRegola);
    el('btnSaveForm').addEventListener('click', salvaForm);
    el('btnValidateRaw').addEventListener('click', validaRaw);
    el('btnSaveRaw').addEventListener('click', salvaRaw);
    el('btnReloadRaw').addEventListener('click', caricaDalDisco);
    el('rawEditor').addEventListener('input', () => { rawSporco = true; });

    // Difesa in profondità: anche chiudendo la pagina si avvisa.
    window.addEventListener('beforeunload', (e) => {
      if (formSporco || rawSporco) { e.preventDefault(); e.returnValue = ''; }
    });

    caricaDalDisco();
  });
})();
