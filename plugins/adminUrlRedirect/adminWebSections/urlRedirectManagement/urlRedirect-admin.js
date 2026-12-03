/**
 * urlRedirect-admin.js — Vista Dati + tester della sezione urlRedirectManagement.
 *
 * Il token CSRF non viene gestito qui: l'hook `head` di csrfProtection inietta
 * un <meta> e un interceptor che attacca l'header a ogni fetch mutante. Questa
 * pagina include i partial del tema, quindi lo riceve.
 *
 * Tutto il contenuto dinamico passa da escapeHtml() prima di finire in
 * innerHTML: i pattern e le destinazioni sono testo scritto da un
 * amministratore, e un `to` con dentro un tag diventerebbe HTML eseguito nel
 * pannello. L'helper è globale, caricato dal tema admin.
 */

(function () {
  'use strict';

  const base = '/' + apiPrefix + '/adminUrlRedirect';

  let timer = null;

  const el = (id) => document.getElementById(id);

  /** Mostra un messaggio in cima alla pagina. */
  function alertGlobale(messaggio, tipo) {
    const box = el('globalAlert');
    box.className = 'alert alert-' + (tipo || 'info');
    box.textContent = messaggio;
    box.classList.remove('d-none');
    if (tipo === 'success') {
      setTimeout(() => box.classList.add('d-none'), 4000);
    }
  }

  /** Data ISO → stringa locale breve; null → "mai". */
  function quando(iso) {
    if (!iso) return i18n.never;
    const d = new Date(iso);
    return isNaN(d.getTime()) ? escapeHtml(String(iso)) : d.toLocaleString();
  }

  /** Il tipo di pattern di una regola, per la colonna e il badge. */
  function tipoPattern(from) {
    if (from.startsWith('regex:')) return 'regex';
    if (from.includes('*')) return 'wildcard';
    return 'exact';
  }

  // ── Vista Dati ─────────────────────────────────────────────────────────────

  async function caricaStato() {
    el('loadingSpinner').classList.remove('d-none');
    try {
      const risposta = await fetch(base + '/status');
      const dati = await risposta.json();

      if (!dati.enabled) {
        el('disabledBanner').classList.remove('d-none');
        el('statusBadge').className = 'badge bg-secondary align-middle ms-2';
        el('statusBadge').textContent = 'off';
        fermaAutoRefresh();
        return;
      }

      el('disabledBanner').classList.add('d-none');
      el('statusBadge').className = 'badge bg-success align-middle ms-2';
      el('statusBadge').textContent = 'on';

      // `config` è nella risposta apposta perché la GUI potesse dire se il
      // contatore è spento: senza leggerlo qui, "Hit totali: 0" e un
      // "Contatori azzerati: 0" sulle azioni sono indistinguibili da "il
      // contatore è acceso e non c'è stato traffico".
      el('hitCounterOffBadge').classList.toggle('d-none', !!(dati.config && dati.config.enableHitCounter));

      el('kpiTotal').textContent = dati.rules.length;
      el('kpiExact').textContent = dati.counts.exact;
      el('kpiWildcard').textContent = dati.counts.wildcard;
      el('kpiRegex').textContent = dati.counts.regex;
      el('kpiInert').textContent = dati.counts.inert;
      el('kpiHits').textContent = dati.totalHits;

      // Le regole inerti meritano un avviso in cima, non solo una riga marcata
      // in fondo a una tabella: sono regole che l'amministratore crede attive.
      if (dati.counts.inert > 0) {
        el('inertCount').textContent = dati.counts.inert;
        el('inertBanner').classList.remove('d-none');
      } else {
        el('inertBanner').classList.add('d-none');
      }

      disegnaRegole(dati.rules);
      disegnaOrfani(dati.orphanCounters);
    } catch (e) {
      alertGlobale('Errore nel caricamento: ' + e.message, 'danger');
    } finally {
      el('loadingSpinner').classList.add('d-none');
    }
  }

  function disegnaRegole(regole) {
    const corpo = el('rulesTableBody');

    if (!regole.length) {
      corpo.innerHTML = '<tr><td colspan="7" class="text-center text-muted py-4">'
        + escapeHtml('Nessuna regola di redirect definita.')
        + '</td></tr>';
      return;
    }

    corpo.innerHTML = regole.map((r) => {
      const tipo = tipoPattern(r.from);
      // `setting` is null for a reason with no config flag behind it (e.g. a
      // rule shadowed by an earlier duplicate "from"): the title attribute is
      // then simply omitted, instead of showing an empty tooltip.
      const badgeInerte = r.inert
        ? ' <span class="badge bg-warning text-dark"'
          + (r.inert.setting ? ' title="' + escapeHtml(r.inert.setting) + '"' : '')
          + '>' + i18n.inertRule + ': '
          + escapeHtml(i18n.inert[r.inert.reason] || r.inert.reason) + '</span>'
        : '';

      return '<tr class="' + (r.inert ? 'ur-inert' : '') + '">'
        + '<td class="text-end text-muted">' + (r.index + 1) + '</td>'
        + '<td><code>' + escapeHtml(r.from) + '</code>'
          + ' <span class="badge ur-badge-' + tipo + '">' + tipo + '</span>'
          + badgeInerte + '</td>'
        + '<td><code>' + escapeHtml(r.to) + '</code></td>'
        + '<td class="text-center"><span class="badge '
          + (r.type === 301 ? 'bg-secondary' : 'bg-info text-dark') + '">'
          + r.type + '</span></td>'
        + '<td class="text-end fw-bold">' + r.hitCount + '</td>'
        + '<td class="small text-muted">' + quando(r.firstHit) + '</td>'
        + '<td class="small text-muted">' + quando(r.lastHit) + '</td>'
        + '</tr>';
    }).join('');
  }

  function disegnaOrfani(orfani) {
    const card = el('orphanCard');
    const corpo = el('orphanTableBody');

    if (!orfani || !orfani.length) {
      card.classList.add('d-none');
      corpo.innerHTML = '';
      return;
    }

    card.classList.remove('d-none');
    corpo.innerHTML = orfani.map((o) =>
      '<tr>'
      + '<td><code>' + escapeHtml(o.from) + '</code></td>'
      + '<td class="text-end fw-bold">' + o.hitCount + '</td>'
      + '<td class="small text-muted">' + quando(o.lastHit) + '</td>'
      + '<td class="text-end"><button class="btn btn-outline-secondary btn-sm ur-forget" '
        + 'data-from="' + escapeHtml(o.from) + '">' + i18n.forget + '</button></td>'
      + '</tr>'
    ).join('');

    corpo.querySelectorAll('.ur-forget').forEach((b) => {
      b.addEventListener('click', () => dimentica(b.dataset.from));
    });
  }

  // ── Azioni sui contatori ───────────────────────────────────────────────────

  async function dimentica(from) {
    try {
      const r = await fetch(base + '/forget-counter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: from }),
      });
      const d = await r.json();
      if (!d.success) throw new Error(d.error || 'errore');
      // `forgotten: false` è ambiguo: può voler dire "il contatore è spento"
      // invece di "quel pattern non aveva comunque un contatore" (quest'ultimo
      // non dovrebbe capitare qui: il bottone esiste solo per contatori che
      // la tabella ha appena mostrato). hitCounterEnabled scioglie il dubbio.
      if (d.hitCounterEnabled === false) {
        alertGlobale(i18n.hitCounterDisabled, 'warning');
        return;
      }
      await caricaStato();
    } catch (e) {
      alertGlobale(e.message, 'danger');
    }
  }

  async function azzeraContatori() {
    if (!window.confirm(i18n.confirmReset)) return;
    try {
      const r = await fetch(base + '/reset-counters', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const d = await r.json();
      if (!d.success) throw new Error(d.error || 'errore');
      // "Contatori azzerati: 0" quando il contatore è spento suonerebbe come
      // un successo pieno invece che un'azione che non ha potuto fare nulla.
      if (d.hitCounterEnabled === false) {
        alertGlobale(i18n.hitCounterDisabled, 'warning');
        return;
      }
      alertGlobale('Contatori azzerati: ' + d.dropped, 'success');
      await caricaStato();
    } catch (e) {
      alertGlobale(e.message, 'danger');
    }
  }

  // ── Tester ─────────────────────────────────────────────────────────────────

  async function provaPercorso(evento) {
    evento.preventDefault();
    const box = el('testResult');
    const urlPath = el('testPath').value.trim();
    const queryString = el('testQuery').value.trim().replace(/^\?/, '');

    try {
      const r = await fetch(base + '/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urlPath: urlPath, queryString: queryString }),
      });
      const d = await r.json();
      box.classList.remove('d-none');

      if (d.success === false) {
        box.innerHTML = '<div class="alert alert-danger mb-0">' + escapeHtml(d.error || 'errore') + '</div>';
        return;
      }

      if (!d.matched) {
        box.innerHTML = '<div class="alert alert-secondary mb-0">' + i18n.noMatch
          + ' <span class="text-muted small">(' + d.ruleCount + ' '
          + escapeHtml('regole valutate') + ')</span></div>';
        return;
      }

      // Una regola che matcha e poi viene bloccata NON è un redirect: il
      // middleware chiama next(). Dirlo, invece di mostrare solo « trovata ».
      const intestazione = d.blocked
        ? '<div class="alert alert-warning mb-2"><strong>'
          + escapeHtml('La regola corrisponde ma è bloccata') + '</strong> — '
          + escapeHtml('allowExternalRedirects è false, quindi la richiesta prosegue senza redirect.')
          + '</div>'
        : '<div class="alert alert-success mb-2"><strong>' + d.status + '</strong> → <code>'
          + escapeHtml(d.finalUrl) + '</code></div>';

      const dettaglio = '<table class="table table-sm mb-0 ur-test-detail">'
        + riga('Regola', '<code>' + escapeHtml(d.rule.from) + '</code> → <code>'
            + escapeHtml(d.rule.to) + '</code>')
        + riga('Posizione', '#' + (d.ruleIndex + 1) + ' ' + escapeHtml('nell\'array (first-match-wins)'))
        + riga('Tipo di match', escapeHtml(d.matchType))
        + riga('Destinazione', '<code>' + escapeHtml(d.destination) + '</code>')
        + riga('URL finale', '<code>' + escapeHtml(d.finalUrl) + '</code>')
        + '</table>';

      box.innerHTML = intestazione + dettaglio + catenaHtml(d.chain);
    } catch (e) {
      box.classList.remove('d-none');
      box.innerHTML = '<div class="alert alert-danger mb-0">' + escapeHtml(e.message) + '</div>';
    }
  }

  function riga(etichetta, valoreHtml) {
    return '<tr><th class="text-muted small fw-normal" style="width:12rem">'
      + escapeHtml(etichetta) + '</th><td>' + valoreHtml + '</td></tr>';
  }

  /**
   * La catena di salti.
   *
   * Si mostra solo da due salti in su: con uno solo ripeterebbe il dettaglio
   * qui sopra. Il motivo d'arresto è sempre nominato — « si ferma qui » e
   * « CICLO » sono due esiti molto diversi e non vanno confusi.
   */
  function catenaHtml(chain) {
    if (!chain || !chain.hops || chain.hops.length < 2) return '';

    const grave = (chain.endedBecause === 'loop' || chain.endedBecause === 'truncated');

    const salti = chain.hops.map((h, i) =>
      '<li><code>' + escapeHtml(h.fromPath) + '</code> '
      + '<span class="badge bg-light text-dark">' + h.type + '</span> → <code>'
      + escapeHtml(h.destination) + '</code>'
      + ' <span class="text-muted small">(' + escapeHtml(h.matchType)
      + ', #' + (h.ruleIndex + 1) + ')</span></li>'
    ).join('');

    return '<div class="alert ' + (grave ? 'alert-danger' : 'alert-warning') + ' mt-2 mb-0">'
      + '<strong>' + i18n.chainTitle + ': ' + chain.hops.length + ' '
      + escapeHtml('salti') + '</strong> — '
      + escapeHtml(i18n.endedBecause[chain.endedBecause] || chain.endedBecause)
      + '<ol class="mb-1 mt-2 ur-chain">' + salti + '</ol>'
      + '<div class="small">' + i18n.chainWarn + '</div>'
      + '</div>';
  }

  // ── Auto-refresh ───────────────────────────────────────────────────────────

  function avviaAutoRefresh() {
    fermaAutoRefresh();
    timer = setInterval(caricaStato, Math.max(2, autoRefreshSeconds) * 1000);
  }
  function fermaAutoRefresh() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  // ── Avvio ──────────────────────────────────────────────────────────────────

  document.addEventListener('DOMContentLoaded', () => {
    el('btnRefresh').addEventListener('click', caricaStato);
    el('btnResetCounters').addEventListener('click', azzeraContatori);
    el('testForm').addEventListener('submit', provaPercorso);
    el('autoRefreshToggle').addEventListener('change', (e) => {
      if (e.target.checked) avviaAutoRefresh(); else fermaAutoRefresh();
    });

    caricaStato();
    if (el('autoRefreshToggle').checked) avviaAutoRefresh();
  });
})();
