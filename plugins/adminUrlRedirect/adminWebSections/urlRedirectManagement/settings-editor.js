/**
 * settings-editor.js — editor JSON5 del blocco `custom` di urlRedirect.
 *
 * La validazione è SEMPRE lato server, dal validatore del servizio
 * (`validateConfig`): non c'è una seconda validazione qui che possa divergere
 * da quella. Dopo il salvataggio il servizio fa `reloadConfig()`, quindi le
 * impostazioni valgono subito e senza riavvio — compreso l'avvio o l'arresto
 * del contatore degli hit, se `enableHitCounter` è cambiato.
 */

(function () {
  'use strict';

  const base = '/' + apiPrefix + '/adminUrlRedirect';
  const el = (id) => document.getElementById(id);

  let originale = '';

  function alertGlobale(messaggio, tipo) {
    const box = el('globalAlert');
    box.className = 'alert alert-' + (tipo || 'info');
    box.textContent = messaggio;
    box.classList.remove('d-none');
    if (tipo === 'success') setTimeout(() => box.classList.add('d-none'), 5000);
  }

  function mostraEsito(esito) {
    const box = el('validationResult');
    box.classList.remove('d-none');

    const lista = (titolo, voci, classe) => {
      if (!voci || !voci.length) return '';
      return '<div class="alert alert-' + classe + ' mb-2"><strong>' + titolo
        + '</strong><ul class="mb-0 mt-1">'
        + voci.map((v) => '<li>' + escapeHtml(v) + '</li>').join('')
        + '</ul></div>';
    };

    box.innerHTML = (lista(i18n.errors, esito.errors, 'danger')
      + lista(i18n.warnings, esito.warnings, 'warning'))
      || '<div class="alert alert-success mb-0">' + i18n.valid + '</div>';
  }

  async function carica() {
    try {
      const r = await fetch(base + '/config');
      const d = await r.json();
      el('disabledBanner').classList.toggle('d-none', !!d.enabled);
      originale = d.content || '';
      el('configEditor').value = originale;
      el('validationResult').classList.add('d-none');
      // Senza testo non si è letto nulla: salvarlo vuoto passerebbe per una scelta.
      el('btnSave').disabled = d.content === undefined;
      if (d.error) mostraEsito({ errors: [d.error] });
    } catch (e) {
      alertGlobale(e.message, 'danger');
    }
  }

  async function valida() {
    try {
      const r = await fetch(base + '/validate-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: el('configEditor').value }),
      });
      mostraEsito(await r.json());
    } catch (e) {
      alertGlobale(e.message, 'danger');
    }
  }

  async function salva() {
    try {
      const r = await fetch(base + '/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: el('configEditor').value }),
      });
      const d = await r.json();

      if (!d.success) {
        mostraEsito({ errors: d.errors || [d.error], warnings: d.warnings || [] });
        return;
      }

      alertGlobale(i18n.saved + ' ' + d.ruleCount, 'success');
      mostraEsito({ errors: [], warnings: d.warnings || [] });
      await carica();
    } catch (e) {
      alertGlobale(e.message, 'danger');
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    el('btnValidate').addEventListener('click', valida);
    el('btnSave').addEventListener('click', salva);
    el('btnReload').addEventListener('click', carica);

    window.addEventListener('beforeunload', (e) => {
      if (el('configEditor').value !== originale) { e.preventDefault(); e.returnValue = ''; }
    });

    carica();
  });
})();
