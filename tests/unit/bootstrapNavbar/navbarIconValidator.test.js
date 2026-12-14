/**
 * Presidio di CUCITURA: il campo `icon` delle navbar × REVIEW-2026-12 → A1.
 *
 * ─── IL DIFETTO CHE QUESTO TEST ESISTE PER IMPEDIRE ──────────────────────────
 * `navbarRenderer.js` escapa ogni campo di una voce di menu — `href`, `label`,
 * `target`, `id`, le classi — tranne uno: `icon`, interpolato verbatim in tre
 * punti (`:115` voce normale, `:144` sotto-voce di dropdown, `:162` testata del
 * dropdown). Era **deliberato**, perché il campo nasce per ospitare un
 * `<i class='bi bi-house'></i>`, e `EXPLAIN.md` lo dichiarava: « Raw HTML (NOT
 * escaped — trusted) ».
 *
 * Il difetto non stava nel renderer, che faceva quel che dichiarava, né nella
 * GUI, che autorizzava correttamente: stava nella **cucitura**. « Trusted » non
 * diceva *chi*, e misurato il 2026-12-12 le 11 rotte di scrittura del gemello
 * admin ammettevano il ruolo **2** (`editor`), mentre attivare un tema, creare
 * una pagina `.ejs` e installare un plugin richiedono tutti `[0, 1]`. Una navbar
 * sta per definizione in **ogni** pagina: è la via dal ruolo 2 al browser di un
 * `root`, e il CSRF non ferma uno script che gira *dentro* la pagina.
 *
 * Il validatore della GUI non guardava `icon`: una navbar con
 * `icon: "<img src=x onerror=...>"` usciva `{ valid: true, errors: [] }`.
 *
 * ─── PERCHÉ IL PRESIDIO GUARDA IL RENDERER E NON SOLO LA FUNZIONE ────────────
 * La regola vive nel **service plugin**, accanto al renderer che la applica, e
 * il validatore del gemello la **importa**. Una seconda copia nella GUI sarebbe
 * una seconda regola, e le due divergerebbero — com'è già successo a validatore
 * e dispatcher, proprio su `access` (`CLAUDE.md` → Rotte API dei plugin). Per
 * questo i test qui sotto rendono una navbar vera e guardano l'HTML: un test
 * della sola `validateIconMarkup` resterebbe verde se qualcuno togliesse la
 * chiamata da uno dei tre punti del renderer.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const RADICE = path.join(__dirname, '../../..');
const { validateIconMarkup, VALID_ICON_TAGS, VALID_ICON_CLASSES } =
  require(path.join(RADICE, 'plugins/bootstrapNavbar/lib/navbarIconValidator'));
const renderer = require(path.join(RADICE, 'plugins/bootstrapNavbar/lib/navbarRenderer'));
const navbarValidator = require(path.join(RADICE, 'plugins/adminBootstrapNavbar/lib/navbarValidator'));

/** La forma che il progetto spedisce davvero, in entrambi gli stili di virgoletta. */
const ICONE_LEGITTIME = [
  "<i class='bi bi-house'></i>",
  '<i class="bi bi-box-arrow-in-right"></i>',
  '<span class="bi bi-gear"></span>',
  '<i class="bi bi-house me-2"></i>',
  '<i class="fas fa-user"></i>',
];

/**
 * Payload ostili. Non sono fantasia: ognuno è una forma che una blocklist di
 * sottostringhe lascerebbe passare o perderebbe nel tempo, ed è il motivo per
 * cui la regola è un'allowlist di forma chiusa.
 */
const ICONE_OSTILI = {
  imgOnerror:        '<img src=x onerror=alert(document.domain)>',
  svgOnload:         '<svg onload=alert(1)></svg>',
  handlerAggiunto:   '<i class="bi bi-house" onmouseover="alert(1)"></i>',
  scriptAnnidato:    '<i class="bi bi-house"><script>alert(1)</script></i>',
  iframeSrcdoc:      '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
  tagChiusuraFinta:  '<i class="bi bi-house"></i><script>alert(1)</script>',
  attributoStyle:    '<i class="bi bi-house" style="background:url(javascript:alert(1))"></i>',
  classeArbitraria:  '<i class="evilClass"></i>',
  autochiusura:      '<i class="bi bi-house"/>',
  testoDentro:       '<i class="bi bi-house">testo</i>',
};

// ─── 1. La regola, da sola ───────────────────────────────────────────────────

describe('validateIconMarkup — la forma chiusa ammessa', () => {
  test.each(ICONE_LEGITTIME)('accetta %s', (icona) => {
    const esito = validateIconMarkup(icona);
    if (!esito.valid) {
      throw new Error(
        `Icona legittima RIFIUTATA.\n  valore: ${JSON.stringify(icona)}\n  motivo: ${esito.reason}\n` +
        `  tag ammessi: ${VALID_ICON_TAGS.join(', ')}\n` +
        `  classi ammesse: ${VALID_ICON_CLASSES.map(String).join(' ')}`
      );
    }
    expect(esito.safe).toBe(icona.trim());
  });

  test.each(Object.entries(ICONE_OSTILI))('rifiuta %s', (nome, icona) => {
    const esito = validateIconMarkup(icona);
    if (esito.valid) {
      throw new Error(
        `Payload ostile ACCETTATO dalla regola.\n  caso: ${nome}\n  valore: ${JSON.stringify(icona)}\n` +
        `  safe restituito: ${JSON.stringify(esito.safe)}`
      );
    }
    expect(esito.reason).toEqual(expect.any(String));
    expect(esito.safe).not.toContain('<');
  });

  test('un valore non stringa non diventa markup', () => {
    for (const valore of [undefined, null, 42, {}, [], true]) {
      const esito = validateIconMarkup(valore);
      expect(esito.valid).toBe(false);
      expect(esito.safe).toBe('');
    }
  });
});

// ─── 2. L'enforcement, nei TRE punti del renderer ────────────────────────────

/**
 * Rende una navbar vera, con lo stesso payload nei tre punti, e restituisce
 * l'HTML. Non è un mock del renderer: è il renderer.
 */
function renderizza(icona) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'navbar-icon-'));
  try {
    const config = {
      settings: {
        type: 'horizontal', id: 'navbarMain', colorScheme: 'dark',
        bgClass: 'bg-primary', expandAt: 'lg', containerClass: 'container-fluid',
        autoActive: false,
      },
      sections: {
        left: [
          { label: 'VoceNormale', href: '/', icon: icona },
          {
            type: 'dropdown', label: 'TestataDropdown', icon: icona,
            items: [{ label: 'SottoVoce', href: '/x', icon: icona }],
          },
        ],
      },
    };
    fs.writeFileSync(path.join(dir, 'navbar.presidio.json5'), JSON.stringify(config), 'utf8');

    return renderer.render(
      { name: 'presidio' },
      {
        ctx: { session: null, path: '/' },
        href: 'http://localhost/',
        filePath: path.join(dir, 'index.ejs'),
      },
      true,   // isDebugMode: niente cache fra un caso e l'altro
      null,
      null
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('navbarRenderer — i tre punti che interpolano icon', () => {
  test('un\'icona legittima arriva in pagina come markup', () => {
    const html = renderizza("<i class='bi bi-house'></i>");
    const occorrenze = (html.match(/<i class='bi bi-house'><\/i>/g) || []).length;
    if (occorrenze !== 3) {
      throw new Error(
        `L'icona legittima doveva comparire come markup in TUTTI E TRE i punti ` +
        `(voce, testata dropdown, sotto-voce), trovata ${occorrenze} volta/e.\n` +
        `--- HTML reso ---\n${html}`
      );
    }
  });

  test.each(Object.entries(ICONE_OSTILI))('escapa %s in tutti e tre i punti', (nome, icona) => {
    const html = renderizza(icona);

    // ⚠ L'invariante è « il payload non arriva VERBATIM », non « la stringa
    // `onerror=` non compare da nessuna parte »: `escapeHtml` non tocca il
    // carattere `=`, quindi dentro il testo escapato sopravvivono sottostringhe
    // come `style=` e `onerror=` — innocue, perché non sono più dentro un tag.
    // La prima stesura di questo test cercava quei frammenti e falliva su 4
    // payload su 10 pur essendo il codice corretto.
    if (html.includes(icona)) {
      throw new Error(
        `Payload ostile arrivato VERBATIM nell'HTML reso.\n  caso: ${nome}\n` +
        `  valore: ${JSON.stringify(icona)}\n` +
        `--- HTML reso ---\n${html}`
      );
    }

    // E nessun tag eseguibile deve essersi aperto davvero.
    const tagSuperstiti = ['<img', '<svg', '<script', '<iframe']
      .filter((frammento) => html.includes(frammento));

    if (tagSuperstiti.length > 0) {
      throw new Error(
        `Tag eseguibile APERTO nell'HTML reso.\n  caso: ${nome}\n` +
        `  valore: ${JSON.stringify(icona)}\n` +
        `  tag sopravvissuti: ${tagSuperstiti.join(', ')}\n` +
        `--- HTML reso ---\n${html}`
      );
    }

    // E le tre voci devono esserci lo stesso: l'opzione scelta è ESCAPARE,
    // non omettere, così un'icona malformata resta visibile invece di sparire.
    for (const etichetta of ['VoceNormale', 'TestataDropdown', 'SottoVoce']) {
      if (!html.includes(etichetta)) {
        throw new Error(
          `La voce "${etichetta}" è sparita dalla navbar: un'icona rifiutata non ` +
          `deve togliere la navigazione.\n  caso: ${nome}\n--- HTML reso ---\n${html}`
        );
      }
    }
  });
});

describe('navbarRenderer — il warn è uno per valore, non uno per render', () => {
  test('un\'icona rifiutata si segnala una volta sola, pur comparendo in tre punti', () => {
    // Valore unico, così il Set di deduplica non lo ha già visto in questo file.
    const icona = '<marquee data-presidio="dedupe">x</marquee>';
    const spia = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      renderizza(icona);   // tre punti nello stesso render
      renderizza(icona);   // e un secondo render

      const righe = spia.mock.calls
        .map((args) => String(args[0]))
        .filter((riga) => riga.includes('icon refused and escaped'));

      if (righe.length !== 1) {
        throw new Error(
          `Attese 1 segnalazione per questo valore, trovate ${righe.length}.\n` +
          `Un warn per richiesta è il difetto che la deduplica esiste per evitare:\n` +
          `un segnale che si impara a ignorare è un segnale spento.\n` +
          `--- righe ---\n${righe.join('\n')}`
        );
      }

      // E la segnalazione deve portare con sé il valore, non solo il motivo.
      expect(righe[0]).toContain(icona);
    } finally {
      spia.mockRestore();
    }
  });
});

// ─── 4. La GUI usa LA STESSA regola, non una sua copia ───────────────────────

describe('navbarValidator della GUI — stessa fonte di verità', () => {
  test('una navbar con icona ostile non è più { valid: true }', () => {
    const contenuto = JSON.stringify({
      settings: { type: 'horizontal', id: 'navbarMain' },
      sections: { left: [{ label: 'Home', href: '/', icon: ICONE_OSTILI.imgOnerror }] },
    });

    const esito = navbarValidator.validate(contenuto);
    if (esito.valid) {
      throw new Error(
        `Il validatore della GUI ha dichiarato VALIDA una navbar con un'icona ostile.\n` +
        `  icona: ${JSON.stringify(ICONE_OSTILI.imgOnerror)}\n` +
        `  esito: ${JSON.stringify(esito)}`
      );
    }
    expect(esito.errors.join('\n')).toMatch(/\.icon:/);
  });

  test('i file navbar spediti nel repository restano validi', () => {
    const fixture = path.join(RADICE, 'tests/www/navbar.main.json5');
    const esito = navbarValidator.validate(fs.readFileSync(fixture, 'utf8'));
    if (!esito.valid) {
      throw new Error(
        `La fixture spedita nel repository è diventata non valida.\n` +
        `  file: ${fixture}\n  errori: ${esito.errors.join(' | ')}`
      );
    }
  });
});
