/**
 * CENSIMENTO delle dichiarazioni `dbEngines` — presidio di CLASSE, non di caso
 * (CLAUDE.md → Metodo dei presidi, principio 1).
 *
 * LA CLASSE non è « il plugin dbApi »: è **ogni plugin del repository che dichiara
 * un requisito di database**. Un test di comportamento su un plugin solo resta
 * verde quando lo stesso errore ricompare dieci centimetri più in là — in un
 * plugin aggiunto il mese prossimo, da chi non ha letto SPEC.it.md.
 *
 * COSA DIFENDE: non il passato, il FUTURO. Diventa rosso quando compare un
 * MEMBRO NUOVO non classificato — un `dbEngines` con un motore che dbApi non
 * conosce, o in una forma che il gate rifiuterebbe al boot. E lo NOMINA: senza il
 * nome, il fallimento manderebbe a cercare in ventisette cartelle.
 *
 * LA DOMANDA CHE INDIVIDUA LA CLASSE: « perché questo plugin e non i suoi
 * fratelli? ». Risposta: perché `dbEngines` è una chiave che SOLO dbApi legge.
 * `pluginSys` non la conosce e non la valida, quindi una dichiarazione sbagliata
 * non produce alcun errore finché qualcuno non apre uno spazio dati — cioè in
 * produzione, non al boot. È esattamente la « cucitura » dove nessun test dei due
 * pezzi separati può arrivare.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const loadJson5 = require('../../../core/loadJson5');
const { ENGINES } = require('../../../plugins/dbApi/lib/spaceResolver');
const { validateDeclaration } = require('../../../plugins/dbApi/lib/engineGate');

const PLUGINS_DIR = path.join(__dirname, '..', '..', '..', 'plugins');

/**
 * ESENZIONI DICHIARATE, con la loro ragione.
 *
 * Un censimento senza esenzioni motivate degenera in due modi: diventa una lista
 * che marcisce, o un test che si finisce per disattivare perché dà fastidio. Con
 * la ragione scritta accanto, l'esenzione è una DECISIONE invece che una
 * dimenticanza — ed è leggibile da chi arriva dopo.
 *
 * Oggi è vuota: nessun plugin del repository dichiara ancora `dbEngines`, perché
 * dbApi è stato appena riscritto e nessuno lo consuma. La mappa esiste perché il
 * primo caso legittimo non debba inventarsi dove metterla.
 */
const ESENZIONI = Object.freeze({
  // 'nomePlugin': 'la ragione per cui questo plugin è escluso dal censimento',
});

/**
 * Tutte le cartelle di plugin del repository.
 *
 * ⚠ Include i plugin DISATTIVI. Un censimento che guardasse solo gli attivi
 * mancherebbe proprio il caso più probabile: un plugin scritto, non ancora
 * attivato, con una dichiarazione sbagliata che nessuno vede finché non lo si
 * accende.
 *
 * @returns {string[]} nomi dei plugin
 */
function elencaPlugin() {
  return fs.readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

/**
 * Legge `dbEngines` dal descrittore di un plugin, preferendo il `.default`
 * (committato, fonte di verità) e ricadendo sul vivo.
 *
 * @param {string} pluginName
 * @returns {{presente: boolean, valore: *, fonte: string|null}}
 */
function leggiDichiarazione(pluginName) {
  const cartella = path.join(PLUGINS_DIR, pluginName);
  for (const nomeFile of ['pluginConfig.default.json5', 'pluginConfig.json5']) {
    const percorso = path.join(cartella, nomeFile);
    if (!fs.existsSync(percorso)) continue;
    try {
      const config = loadJson5(percorso);
      if (config && Object.prototype.hasOwnProperty.call(config, 'dbEngines')) {
        return { presente: true, valore: config.dbEngines, fonte: nomeFile };
      }
      return { presente: false, valore: undefined, fonte: nomeFile };
    } catch (_) {
      // Un config illeggibile è un problema di un altro presidio
      // (routeContract / il boot stesso): qui non lo si duplica.
      return { presente: false, valore: undefined, fonte: null };
    }
  }
  return { presente: false, valore: undefined, fonte: null };
}

describe('censimento dbEngines — ogni plugin del repository', () => {
  const plugin = elencaPlugin();

  test('il censimento trova dei plugin da censire', () => {
    // Se la scansione si rompesse (cartella spostata, filtro sbagliato), tutti i
    // test sotto passerebbero su un insieme VUOTO — un presidio che non guarda
    // niente e si dichiara verde. Questo test è la guardia della guardia.
    expect(plugin.length).toBeGreaterThan(5);
    expect(plugin).toContain('dbApi');
  });

  test.each(plugin)('"%s" — la dichiarazione dbEngines, se c\'è, è valida', (pluginName) => {
    if (Object.prototype.hasOwnProperty.call(ESENZIONI, pluginName)) return;

    const { presente, valore, fonte } = leggiDichiarazione(pluginName);
    if (!presente) return;   // non usare il database è il caso normale

    const esito = validateDeclaration(valore);
    if (!esito.ok) {
      // ⚠ L'ERRORE PORTA CON SÉ L'EVIDENZA (principio 2): il plugin, il file, il
      // valore trovato e il motivo. Un `expect(ok).toBe(true)` manderebbe a
      // cercare a mano in ventisette cartelle.
      throw new Error(
        `Il plugin "${pluginName}" dichiara un dbEngines che il gate di dbApi `
        + `rifiuterebbe al boot.\n`
        + `  file:    plugins/${pluginName}/${fonte}\n`
        + `  valore:  ${JSON.stringify(valore)}\n`
        + `  motivo:  ${esito.message}\n`
        + `  motori supportati: ${ENGINES.join(', ')}\n`
        + `\n`
        + `Se il motore è nuovo e legittimo, va aggiunto a ENGINES in\n`
        + `plugins/dbApi/lib/spaceResolver.js INSIEME al suo driver in lib/drivers/.\n`
        + `Se il plugin è un caso particolare, aggiungilo a ESENZIONI in questo file\n`
        + `CON LA SUA RAGIONE.`
      );
    }
  });

  test('ogni esenzione ha una ragione scritta, non vuota', () => {
    for (const [nome, ragione] of Object.entries(ESENZIONI)) {
      expect(typeof ragione).toBe('string');
      expect(ragione.trim().length).toBeGreaterThan(10);
    }
  });

  test('ogni esenzione nomina un plugin che esiste davvero', () => {
    // Un'esenzione per un plugin rimosso è una lista che marcisce: resta lì a
    // coprire un nome che potrebbe tornare, con un'altra forma e un altro difetto.
    for (const nome of Object.keys(ESENZIONI)) {
      expect(plugin).toContain(nome);
    }
  });
});

describe('censimento dbEngines — l\'elenco dei motori è CHIUSO', () => {
  test('ENGINES contiene esattamente i tre motori approvati', () => {
    // Aggiungere un motore qui senza il suo driver produrrebbe un plugin che si
    // dichiara pronto e fallisce all'apertura dello spazio.
    expect(ENGINES).toEqual(['sqlite', 'postgresql', 'mariadb']);
  });

  test('ogni motore di ENGINES ha un driver che engineRegistry sa risolvere', () => {
    // eslint-disable-next-line global-require
    const engineRegistry = require('../../../plugins/dbApi/lib/engineRegistry');
    for (const engine of ENGINES) {
      const r = engineRegistry.getDriver(engine);
      // `ok: false` è legittimo (il pacchetto npm può non essere installato); ciò
      // che NON deve succedere è « motore sconosciuto »: vorrebbe dire che
      // ENGINES e i driver hanno divergito.
      if (!r.ok) expect(r.reason).not.toMatch(/motore sconosciuto/);
    }
  });

  test('ogni driver dichiara un motore che sta in ENGINES', () => {
    const driver = [
      require('../../../plugins/dbApi/lib/drivers/betterSqlite3'),
      require('../../../plugins/dbApi/lib/drivers/nodeSqlite'),
      require('../../../plugins/dbApi/lib/drivers/postgresql'),
      require('../../../plugins/dbApi/lib/drivers/mariadb'),
    ];
    for (const d of driver) {
      expect(ENGINES).toContain(d.ENGINE);
      expect(typeof d.DRIVER_NAME).toBe('string');
      expect(typeof d.isAvailable).toBe('function');
      expect(typeof d.probe).toBe('function');
      expect(typeof d.openSpace).toBe('function');
    }
  });
});
