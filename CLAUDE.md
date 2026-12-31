<!-- ital8doc v1-1 · tipo: guide · lang: it -->
# CLAUDE.md — Guida per assistenti AI di ital8cms

## Panoramica del progetto

**ital8cms** è un Content Management System modulare, basato su plugin, costruito su Node.js e Koa.js. L'architettura punta sull'estensibilità tramite un sofisticato sistema di plugin che supporta caricamento dinamico, risoluzione delle dipendenze e comunicazione tra plugin.

- **Versione:** in `package.json` (oggi in fase beta, `0.0.1-beta.x`)
- **Autore:** Italo Paesano (italopaesano@protonmail.com)
- **Licenza:** ISC
- **Linguaggio principale:** JavaScript (CommonJS)
- **Commenti nel codice:** Mix di italiano e inglese (l'autore è italiano)

### Filosofia di base

**Zero dipendenza da database:** ital8cms non richiede alcun DBMS per default. Il sistema core e i plugin usano **file JSON** per l'archiviazione di dati strutturati (account utente, ruoli, configurazioni) e **archiviazione su file** per le pagine web. Sistemi di database come SQLite sono **opzionali** e possono essere aggiunti tramite plugin quando servono per casi d'uso specifici.

**Approccio Developer-First:** ital8cms rifiuta l'approccio "zero-knowledge" di molte piattaforme CMS moderne. Questo è uno strumento **per sviluppatori, fatto da sviluppatori**:

- **I temi richiedono:** conoscenza di HTML, CSS, JavaScript e templating EJS
- **I plugin richiedono:** competenze di programmazione Node.js/JavaScript, comprensione del middleware Koa.js
- **La configurazione richiede:** creazione e modifica manuale di file JSON/JSON5
- **Nessun drag-and-drop:** tutta la personalizzazione avviene tramite codice e manipolazione di file

**Perché questo approccio?**
- ✅ **Controllo completo:** nessuna astrazione che nasconde la tecnologia sottostante
- ✅ **Flessibilità:** crei esattamente ciò di cui hai bisogno senza limitazioni della piattaforma
- ✅ **Performance:** nessun overhead da visual builder o layer di astrazione
- ✅ **Apprendimento:** capisci esattamente come funziona il tuo CMS
- ✅ **Debugging:** più facile tracciare i problemi in codice semplice rispetto a configurazioni generate

**Pubblico di riferimento:** sviluppatori web a proprio agio con Node.js, HTML/CSS e templating lato server. Non adatto a utenti non tecnici in cerca di un editor WYSIWYG.

### Dipendenze Mantenute dal Team

Il progetto ital8cms è anche manutentore del modulo npm **`koa-classic-server`**. Questo ha un'implicazione importante per la gestione dei bug:

**Regola:** Se durante lo sviluppo di ital8cms viene individuato un bug in `koa-classic-server`, **non si deve aggirarlo** con workaround locali nel codice di ital8cms. Si deve invece **segnalarlo al maintainer (Italo Paesano)** affinché venga corretto nel modulo originale, e successivamente aggiornare la dipendenza alla versione fixata.

**Motivazione:** Aggirare i bug nelle dipendenze che controlliamo direttamente:
- ❌ Accumula debito tecnico nel codice di ital8cms
- ❌ Nasconde il problema reale nel modulo
- ❌ Lascia il bug attivo per altri utilizzatori di `koa-classic-server`
- ✅ La correzione nel modulo risolve il problema alla radice per tutti

**Procedura quando si trova un bug in `koa-classic-server`:**
1. Descrivere il bug al maintainer (root cause, comportamento atteso, sistemi affetti)
2. Attendere la release con la fix
3. Aggiornare la versione in `package.json` con `npm install koa-classic-server@x.y.z`
4. Verificare che il comportamento sia corretto senza workaround nel codice ital8cms

**File di configurazione JSON5:** Tutti i file di configurazione (con estensione .json5) nel progetto (eccetto `package.json` e `package-lock.json`) sono processati con JSON5 e supportano commenti, virgole finali e altre funzionalità JSON5. Ogni file deve avere un commento sulla prima riga:

```javascript
// This file follows the JSON5 standard - comments and trailing commas are supported
```

> **Eccezione dichiarata: i file di DATI.** `userAccount.json5` e `userRole.json5`
> sono scritti **dal codice** a ogni operazione del pannello — con creazioni e
> cancellazioni di chiavi annidate — quindi vengono riserializzati per intero e
> **non conservano commenti** (`saveJson5` riscrive solo la riga d'intestazione). Non è una svista: la loro
> documentazione vive nei rispettivi `.default`, che nessun codice riscrive mai, e
> che per coerenza non portano l'intestazione. La regola qui sopra vale per i file
> di **configurazione**, che una persona scrive per essere riletti da una persona
> (per quelli il progetto usa la scrittura chirurgica: `setJson5Key`/`editJson5`,
> decisione D1).
>
> **E i registri sono `.jsonl`**, una riga per voce: ciò che si aggiunge e non si corregge
> più (installazioni, email inviate, visite). Si fanno con `core/jsonlLog.js`. Mai per dati
> che cambiano o devono sparire: un account in un file a sola aggiunta conserva la vecchia
> password e l'utente cancellato.

**Caricamento dei file JSON:** Tutti i file JSON devono essere caricati usando il modulo centralizzato `core/loadJson5.js` (tutti i file di configurazione ora usano l'estensione .json5):

```javascript
const loadJson5 = require('./core/loadJson5');
const config = loadJson5('./ital8Config.json5');
```

**NON** usare `require()` direttamente per i file di configurazione `.json5` perché non supporta i commenti JSON5. Usa **SEMPRE** la funzione `loadJson5()` per caricare tutti i file di configurazione.

**Perché il nome loadJson5:** Il file si chiama `loadJson5.js` e la funzione è `loadJson5()` per mantenere una **simmetria perfetta** tra il nome del modulo e la funzione esportata, rendendo gli import chiari e intuitivi.

## Linee guida per l'assistente AI

Lavorando su questo codebase come AI assistant — regole operative (le più critiche per prime):

1. **`loadJson5()` SEMPRE** per leggere i file `.json5` (mai `require()`/`JSON.parse()`); scritture **atomiche** (temp + `rename`).
2. **Campo `access` obbligatorio** su ogni rotta di plugin (`getRouteArray`): assenza (o valore non-oggetto) = **rotta NON registrata + warning al boot** — non esiste, quindi non è aperta; il boot prosegue. Metodo rotta in **MAIUSCOLO**, chiave `handler` (non `func`).
3. **Naming — OBBLIGATORIO per i nomi che altri useranno** (plugin, temi, file, directory, funzioni esportate, rotte, chiavi di configurazione, classi, costanti esportate): prima di introdurne uno proponi **almeno 2-3 alternative** significative (4-5+ se complesso) con breve spiegazione, e **attendi l'approvazione** del maintainer. Per variabili locali e funzioni interne a un modulo scegli tu, seguendo le *Convenzioni di naming*.
4. **`koa-classic-server` (dipendenza del team):** se trovi un bug **non aggirarlo** localmente — segnalalo al maintainer e aggiorna alla versione fixata (vedi *Dipendenze Mantenute dal Team*).
5. **Sicurezza:** password con bcrypt; valida l'input; output **escapato** (XSS); redirect **validati** (open-redirect); il CSRF è gestito dal plugin `csrfProtection`.
6. **Documentazione — standard `ital8doc` v1-1** → [`docs/ITAL8DOC-latest.md`](./docs/ITAL8DOC-latest.md). Ogni plugin/tema ha `README.it.md` (obbligatorio) + `EXPLAIN.it.md` (opzionale, se interni non banali), con stub inglese `.md`. Quando tocchi un plugin/tema/sottosistema aggiorna il **suo** doc, non CLAUDE.md.
7. **Architettura a plugin:** la maggior parte delle feature va implementata come plugin; rispetta dipendenze e ordine di caricamento; segui i pattern esistenti (rotte, middleware, hook). I file vivi di un plugin stanno in **`/data/<plugin>/`**, mai fra il suo codice: il percorso si chiede a `core/pluginDataFolder.js` (vedi *Dove un plugin tiene i suoi file*).
8. **Test:** dopo le modifiche verifica che il server parta, il plugin carichi, le rotte rispondano e l'auth funzioni (vedi *Testing* → `docs/testing.it.md`). Chiudendo un **rilievo**, vale il *Metodo dei presidi* (sotto): il presidio di una **classe** è un **censimento** con esenzioni dichiarate, non un test del caso trovato; e un fallimento deve **portare con sé l'evidenza**, verificato per **mutazione**.
9. **Temi:** considera sia il tema pubblico sia quello admin.
10. **Commenti:** l'autore usa l'italiano; per i nuovi commenti preferisci l'inglese, rispettando gli esistenti.
11. **Progetto in beta** (`0.0.1-beta.x`, versione esatta in `package.json`): breaking changes accettabili ma documentati in `CHANGELOG.md`.
12. **Dipendenze: nessuna esclusione globale dagli update di routine.** Il controllo è su un fatto, non su una lista da mantenere a mano: `tests/unit/engineFloorCensus.test.js` e il job CI `floor` verificano che nessuna dipendenza esiga un Node più recente del floor promesso in `package.json → engines.node`. I driver di database non sono né nel `package.json` di root né nel `nodeModuleDependency` di `dbApi`, che è ancora in **fase embrionale**: peso, piattaforme scoperte e ripiego su `node:sqlite` sono in [`plugins/dbApi/README.it.md`](./plugins/dbApi/README.it.md).
13. **Spiegazione piana (registro predefinito).** Spiega sempre in italiano piano: prima l'esito in due righe, **una causa sola** isolata dai suoi effetti, ogni termine tecnico tradotto in linea, e ogni affermazione dichiarata come **misurata** (eseguita) o **dedotta** (previsione). Si chiude lasciando la decisione al maintainer — opzioni ordinate per valore/rischio, una raccomandata, e cosa **non** è stato toccato. Direttive complete, dove il file esiste: `~/.claude/spiegazione-piana.md` (personale del maintainer, fuori dal repository); altrove, per esempio nelle sessioni cloud, basta questo riassunto. Vale per la **conversazione**; la documentazione del progetto segue `ital8doc` (regola 6).

## Struttura del codebase

```
ital8cms/
├── index.js                      # Punto di ingresso principale dell'applicazione
├── ital8Config.json5              # File di configurazione centrale
├── package.json                 # Dipendenze Node.js
│
├── core/                        # Funzionalità core del CMS
│   ├── admin/                   # Admin System (architettura modulare)
│   │   ├── adminConfig.json5    # Configurazione admin centrale
│   │   ├── adminSystem.js       # Coordinatore admin
│   │   ├── lib/                 # Sottosistemi admin
│   │   │   ├── configManager.js # Caricamento e validazione config
│   │   │   ├── adminServicesManager.js # Service discovery
│   │   │   └── symlinkManager.js # Gestore symlink per le sezioni dei plugin
│   │   └── webPages/           # Template EJS admin
│   │       ├── index.ejs       # Dashboard admin (menu dinamico)
│   │       ├── systemSettings/  # Sezioni admin hardcoded
│   │       └── usersManagment/  # SYMLINK → plugins/adminUsers/adminWebSections/usersManagment/
│   ├── priorityMiddlewares/    # Config dei middleware critici
│   │   └── koaSession.json5     # Configurazione della sessione
│   ├── pluginSys.js            # Gestore del sistema plugin
│   ├── themeSys.js             # Gestore del sistema temi
│   └── loadJson5.js            # Utility di caricamento file JSON5
│
├── plugins/                     # Moduli plugin: SOLO CODICE, identico al repository
│   ├── dbApi/                  # Plugin Database API
│   │   ├── main.js             # Logica del plugin
│   │   ├── pluginConfig.default.json5 # Config di partenza (il vivo sta in /data/dbApi/)
│   │   ├── pluginDescription.json5 # Metadata del plugin
│   │   └── lib/drivers/        # un driver per motore (SQLite/PostgreSQL/MariaDB)
│   ├── adminUsers/             # Plugin admin: gestione utenti e ruoli
│   │   ├── main.js             # Logica del plugin
│   │   ├── pluginConfig.default.json5 # Config di partenza (con array adminSections)
│   │   ├── pluginDescription.json5 # Metadata del plugin
│   │   ├── adminWebSections/   # Directory contenitore delle sezioni admin
│   │   │   ├── usersManagment/ # File della sezione admin (serviti via symlink)
│   │   │   │   ├── index.ejs   # Pagina lista utenti
│   │   │   │   ├── userView.ejs # Visualizza dettagli utente
│   │   │   │   ├── userUpsert.ejs # Crea/modifica utente
│   │   │   │   └── userDelete.ejs # Elimina utente
│   │   │   └── rolesManagment/ # Sezione gestione ruoli
│   │   │       └── index.ejs   # Pagina gestione ruoli
│   │   ├── userAccount.default.json5 # Nessun utente: il primo lo crea il wizard
│   │   ├── userRole.default.json5 # Ruoli di partenza
│   │   ├── userManagement.js   # Logica gestione utenti
│   │   └── roleManagement.js   # Logica gestione ruoli
│   ├── admin/                  # Plugin funzionalità core admin
│   ├── bootstrap/              # Integrazione CSS/JS di Bootstrap
│   ├── media/                  # Gestione media
│   └── ostrukUtility/          # Funzioni di utilità
│
├── data/                        # Tutto ciò che nasce o cambia sul posto (git-ignored, 700)
│   ├── adminUsers/             # Una cartella per plugin, col suo stesso nome
│   │   ├── pluginConfig.json5   # Configurazione viva
│   │   ├── userAccount.json5    # Credenziali utente (hashate con bcrypt)
│   │   └── userRole.json5       # Definizioni dei ruoli
│   ├── seo/
│   │   ├── backups/            # Copie fatte a ogni salvataggio
│   │   └── dbApi/seo.db        # Database SQLite, se il plugin lo chiede a dbApi
│   └── _relocation/            # Registro dello spostamento (i nomi con _ sono del CMS)
│
├── themes/                      # Template dei temi
│   ├── default/                # Tema pubblico di base (quello attivo all'installazione è placeholderExample/)
│   │   ├── views/              # Partial del tema
│   │   │   ├── head.ejs        # Head HTML
│   │   │   ├── header.ejs      # Sezione header
│   │   │   ├── nav.ejs         # Navigazione
│   │   │   ├── main.ejs        # Area contenuto principale
│   │   │   ├── aside.ejs       # Sidebar
│   │   │   └── footer.ejs      # Footer + script
│   │   └── templates/          # Template di pagina completi
│   └── baseExampleTheme/       # Tema di esempio
│
└── www/                         # Web root pubblica — VUOTA per progetto
    └── .gitkeep                # (unico file versionato: tiene la cartella nel repo)
```

> **`/www` è la cartella dell'utente, e un'installazione pulita la trova vuota.**
> `.gitignore` esclude `/www/*` con la sola eccezione di `.gitkeep`: il CMS non ci
> mette nulla — né il wizard né il boot — perché ogni file lì dentro sarebbe un file
> del progetto in casa di chi costruisce il sito. Conseguenza da conoscere: finché non
> si crea la propria `index.ejs` (il nome cercato da `indexFiles.wwwPath`), `GET /`
> risponde **404** — con `dirListing.wwwPath` a `false` di default non c'è nemmeno
> l'elenco della directory.

## Stack tecnologico

### Backend
Versioni esatte in `package.json`; qui solo le major, che cambiano le API.

- **Framework:** Koa 3 (web framework basato su async/await)
- **Routing:** @koa/router 16
- **Middleware:** koa-bodyparser, koa-session 7, koa-classic-server 5
- **Archiviazione dati:** file JSON (nessun database richiesto) — **una sola istanza per cartella**: nessun lock fra processi, e il boot lo rileva con `ital8cms.lock` (`REVIEW.md` → B7, [`docs/deployment.it.md`](./docs/deployment.it.md))
- **Autenticazione:** bcryptjs 3 (hashing delle password)
- **Template Engine:** EJS 7
- **Utilità:** semver 7 (versioning delle dipendenze)

### Frontend
- **UI Framework:** Bootstrap 5.3
- **Templating:** rendering EJS lato server

### Sviluppo
- **Auto-reload:** nodemon
- **Controllo versione:** Git

### Dipendenze opzionali dei plugin
- **Driver di database** (via plugin `dbApi`, **in fase embrionale di sviluppo** e spedito disattivo): `better-sqlite3` per SQLite, `pg` per PostgreSQL, `mysql2` per MariaDB, con `node:sqlite` come ripiego automatico quando `better-sqlite3` non è utilizzabile. Vedi *Opzionale: database via plugin*.

> Il plugin `ccxt` (exchange di criptovalute) vive in un repository a parte:
> [`ital8cms-plugin-ccxt`](https://github.com/italopaesano/ital8cms-plugin-ccxt).

## Flusso di avvio dell'applicazione

Comprendere la sequenza di inizializzazione è fondamentale:

1. **Carica l'applicazione Koa** (`index.js`)
2. **Inizializza i Priority Middleware**, in ordine fisso:
   - Rifiuto delle richieste malformate (sempre attivo), gate dei path non canonici (`rejectNonCanonicalPaths`) e header di sicurezza
   - Body parser (parsing delle richieste) - **CORE** (sempre attivo)
   - Sessioni (stato di autenticazione) - **OPZIONALE** (configurabile in `ital8Config.json5`)
   - Gate a runtime: manutenzione → sentinel → superficie riservata
   - Router (routing degli URL) - **CORE** (sempre attivo)
3. **Ciclo di vita config** (prima del caricamento plugin/temi — vedi [`docs/decisions/config-lifecycle.it.md`](./docs/decisions/config-lifecycle.it.md)):
   - **Gate di init:** se manca `ital8Config.json5` ma esiste il suo `.default` → box `[INIT]` che indirizza a `npm run start-configure` + `exit` (senza config globale non si conosce nemmeno la porta).
   - **Sposta i file dei plugin in `/data/<plugin>/`** (`relocatePluginData`), una volta sola, dopo il lock di istanza singola e **prima** di creare ciò che manca: un `userAccount.json5` non ancora spostato, visto dal posto nuovo, manca, e rinascerebbe vuoto. Se non è possibile non sposta nulla, il CMS usa il posto vecchio e avvisa (box `[RELOCATE]`).
   - **Materializza i vivi mancanti** (`materializeMissingConfigs` su `plugins/` e `themes/`): crea i `x.json5` mancanti copiando i rispettivi `x.default.json5` (atomico, zero interazione), così i config esistono quando i plugin/temi li leggono. Rifiuta di crearne uno se ne esiste già una copia nell'altro posto.
   - **Materializza i due config vivi del core** (`materializeFromDefault`): `koaSession.json5` **prima** del montaggio dei priority middleware (che lo legge, a livello di modulo → serve la variante `materializeFromDefault.sync`), `adminConfig.json5` in `startApp()`. `ital8Config.json5` è **escluso di proposito**: la sua assenza è il gate `[INIT]`, e rigenerarlo scavalcherebbe il wizard. Se manca **anche** il `.default` non c'è nulla da cui rigenerare → box `[CONFIG]` + `exit 1`.
   - **`isInstalled` dei temi bundled** (`ensureThemesInstalled`): i `.default` non portano `isInstalled` (stato runtime); per i temi bundled (con `.default`) il cui vivo ne è privo, persiste `isInstalled: 1`. Gemello, per i temi, della persistenza fatta da `pluginSys`.
   - **Drift di `schemaVersion`** (`reconcileSchemaVersions` su `plugins/`, `themes/` e i 3 core): se un `.default` ha `schemaVersion` più recente del vivo, **merge additivo ricorsivo** (aggiunge le chiavi nuove a qualsiasi profondità, valori esistenti intatti) + box `[SCHEMA]`. Il box segnala anche il caso `unresolved`: bump senza alcuna chiave da aggiungere su un vivo già versionato → il cambiamento è un valore, una rinomina o una rimozione, che il merge non sa applicare. Migrazione vera → `migrations/` ([`docs/decisions/config-migrations.it.md`](./docs/decisions/config-migrations.it.md)).
4. **Inizializza il sistema plugin** (`pluginSys`)
5. **Carica i plugin attivi** (boot **graceful**, vedi *Stati dei plugin* sotto):
   - Calcola lo **stato** di ogni plugin (`available`/`disabled`/`incomplete`/`installed`); carica solo gli `installed`
   - Risolve le dipendenze e carica nell'ordine delle dipendenze; un fallimento (`throw`, dep mancante/incompatibile, ciclo) → skip + marcatura `incomplete` + box `[PLUGINS]`, **mai** boot bloccato — salvo gli `essentialPlugins` (un essenziale non caricato → box `[FATAL]` + exit)
   - Persiste `isInstalled` nel `pluginConfig.json5` vivo (Variante 1); `installPlugin()` gira solo alla transizione `isInstalled` non-1→1
   - Chiama `loadPlugin()` su ciascuno; aggiunge i metadata (`pluginName`, `pathPluginFolder`); condivide oggetti tra i plugin
6. **Registra le rotte dei plugin:**
   - Prefisso: `/${apiPrefix}/${pluginName}`
   - Default: `/api/{pluginName}/...`
7. **Carica i middleware dei plugin**
8. **Inizializza il sistema temi** (`themeSys`)
9. **Inizializza l'Admin System** (se `enableAdmin: true`):
   - **Fase 1:** Crea l'istanza AdminSystem
   - **Fase 2:** Collega le dipendenze (injection bidirezionale per evitare riferimenti circolari)
     - `adminSystem.setPluginSys(pluginSys)`
     - `pluginSys.setAdminSystem(adminSystem)`
   - **Fase 3:** Inizializza AdminSystem
     - Valida i symlink esistenti
     - Processa i plugin admin (crea i symlink per le sezioni)
     - Carica i servizi dalla configurazione
9. **Configura gli static server:**
   - Sito pubblico: directory `/www` → `/`
   - Pannello admin: `/core/admin/webPages` → `/admin`
10. **Avvia il server HTTP** (porta 3000 di default)

**Allo spegnimento** (`SIGTERM`/`SIGINT`, un `uncaughtException`, o un riavvio del
control plane): `gracefulShutdown()` chiude i server HTTP, poi chiama
`pluginSys.shutdownPlugins()` e **ne attende l'esito**, e solo allora esce. Vedi
*Chiusura ordinata* in *Export di `main.js`*.

## Architettura del sistema plugin

Il sistema plugin è il cuore di ital8cms. Deep-dive completo (meccanica interna, esempi, validazione dipendenze, logging): [`core/EXPLAIN-pluginsSys.it.md`](./core/EXPLAIN-pluginsSys.it.md).

### Struttura plugin

Minima (obbligatoria): `main.js`, `pluginConfig.default.json5`, `pluginDescription.json5`. Convenzione **fortemente raccomandata** per plugin che servono pagine HTML: directory `webPages/` (separa logica e template, come nel plugin di riferimento `adminUsers`). Plugin solo-API (es. `bootstrap`, `simpleI18n`) non ne hanno bisogno.

### Dove un plugin tiene i suoi file (`/data/<plugin>/`)

`plugins/<nome>/` è **solo codice**. Tutto ciò che nasce o cambia sul posto — configurazioni
vive, log, contatori, copie — sta in **`/data/<nome>/`**. Il plugin lo dichiara con
`usesDataFolder: true` in `pluginDescription.json5`, e il percorso **lo chiede al core**:

```javascript
const getPluginDataFolder = require('../../core/pluginDataFolder')

// __dirname and pathPluginFolder are the CODE folder: templates, .default.json5, webPages/
const config = loadJson5(path.join(getPluginDataFolder(__dirname), 'pluginConfig.json5'))
```

- **Il percorso non si costruisce mai a mano.** Finché i file non sono stati spostati, o se
  lo spostamento non riesce, il core risponde col posto vecchio: un plugin vive dove sta il
  suo `pluginConfig.json5` vivo.
- **Nessun plugin apre i file di un altro**, nemmeno in lettura, nemmeno un admin: il
  proprietario offre funzioni. Per le configurazioni c'è `core/configStore.js`, che valida,
  fa la copia, scrive e ricarica (vedi *Twin Admin Plugin*).
- **I nomi che iniziano con `_`** in `/data` sono del CMS.
- **Senza il flag** il plugin funziona nel vecchio modo, con un avviso al boot; dalla 1.0
  non verrà caricato.

Presìdi: `tests/unit/core/pluginDataCensus.test.js` legge i sorgenti;
`tests/integration/pluginDataFolder.test.js` avvia un sito vero e registra chi cerca in
`plugins/` qualcosa che non è codice. → [`docs/decisions/plugin-data-folder.it.md`](./docs/decisions/plugin-data-folder.it.md)

### Export di `main.js`

```javascript
module.exports = {
  // ciclo di vita
  async loadPlugin(pluginSys, pathPluginFolder) {},
  async installPlugin(pluginSys, pathPluginFolder) {},
  async uninstallPlugin(pluginSys, pathPluginFolder) {},           // oggi il CMS non la chiama (vedi `uninstall` in docs/cli-control-plane.it.md)
  async upgradePlugin(pluginSys, pathPluginFolder, oldVersion, newVersion) {},
  async shutdownPlugin(pluginSys, pathPluginFolder, { reason }) {}, // chiusura ordinata
  getRouteArray() { return [] },                                   // rotte API
  getMiddlewareToAdd(app) { return [] },                           // middleware: array di FUNZIONI Koa, non { func }
  getObjectToShareToOthersPlugin(forPlugin, pluginSys, pathPluginFolder) { return {} }, // condividi → plugin
  setSharedObject(fromPlugin, sharedObject) {},                    // ricevi condivisione
  getObjectToShareToWebPages() { return {} },                     // funzioni template LOCALI
  getGlobalFunctionsForTemplates() { return {} },                 // funzioni template GLOBALI (whitelist)
  getHooksPage() { return new Map() },                            // hook di pagina: Map<sezione, (passData)=>html>
  getWritablePaths(pluginSys, pathPluginFolder) { return [] }     // data dir scrivibili (gate di boot, vedi sotto)
}
```

**Chiusura ordinata (`shutdownPlugin`):** un plugin che ha qualcosa da salvare allo
spegnimento **deve** dichiararlo qui, e non montarsi un `process.on('SIGTERM')`
per conto suo. `pluginSys.shutdownPlugins()` chiama la funzione su ogni plugin
caricato in **ordine inverso al caricamento** — chi è partito per ultimo si chiude
per primo, così un plugin si chiude mentre ciò di cui ha bisogno è ancora aperto —
e ne **attende la promessa**, quindi una chiusura **asincrona** funziona davvero.
`index.js` la invoca quando i server HTTP non accettano più nulla e le richieste **in
lavorazione** sono finite (nessuno può più scrivere), e **prima** di uscire, anche nel
**respawn**. Uno scaricamento lento non la fa aspettare: ciò che si sta solo spedendo ha
il tempo che resta dopo. Il limite è `shutdownTimeout`, **uno solo per tutto**: allo
scadere si procede, con un avviso che **nomina** chi non ha fatto in tempo. Fail-soft: un
plugin che lancia non ferma gli altri. Copre anche i crash, perché
`uncaughtException` passa dallo stesso `gracefulShutdown()`.

> ⚠️ Un handler registrato per conto proprio sui segnali funziona solo finché
> scrive in modo **sincrono**: una chiusura **asincrona** viene troncata
> dall'uscita del processo. Presidiato da un **censimento** in
> `tests/unit/pluginSys.test.js`: un plugin che si registri da sé diventa rosso,
> con il file e la riga, **senza esenzioni**.

> ⚠️ **Se scrivi un plugin che salva dati, due cose da sapere.** La prima: le
> scritture periodiche vanno **asincrone**, perché una `writeFileSync` che gira ogni
> pochi secondi blocca l'intero processo mentre il disco lavora. La seconda, meno
> ovvia: la funzione di flush deve essere una **barriera** — se non ha nulla di
> nuovo da scrivere deve comunque attendere un flush già in volo, altrimenti
> `shutdownPlugin()` non garantisce niente e chi rilegge il file subito dopo trova
> lo stato di prima. Per serializzare le scritture c'è `core/writeQueue.js`.

**Data dir scrivibili (`getWritablePaths`):** un plugin per cui **scrivere è indispensabile** — senza la cartella dei suoi dati non ha senso che parta — la dichiara con `getWritablePaths(pluginSys, pathPluginFolder) → Array<{ path, purpose }>`. Al boot `pluginSys` la sonda con una scrittura **effettiva** (crea la dir + write/delete di un file temporaneo, pre-creandola); se una dir dichiarata **non** è scrivibile (FS read-only, sandbox systemd senza `ReadWritePaths=`, permessi/owner errati, disco pieno) quel plugin è **saltato in modo graceful** (box `[STORAGE]`, il boot prosegue; un `essentialPlugin` resta fatale). Il path va risolto **offline** (di solito `getPluginDataFolder(pathPluginFolder)`), perché il gate gira **prima** di `loadPlugin` e il wizard introspeziona i plugin senza caricarli. Per chi non la dichiara il core si limita ad avvisare se `/data` non è scrivibile; le scritture a runtime devono essere **fail-soft** (atomiche + try/catch, mai lanciare). Modulo: `core/storageWritabilityCheck.js`; riferimento reale: plugin `analytics`; esempio didattico: `plugins/exampleComplete/`.

### Config del plugin

- `pluginConfig.json5`: `schemaVersion` (intero, versione della *struttura* del file), `active` (0/1), `isInstalled`, `weight` (priorità, minore = caricato prima), `dependency` (semver), `nodeModuleDependency`, `custom` (impostazioni specifiche).
- `pluginDescription.json5`: `name`, `version`, `usesDataFolder` (vedi sopra), `description`, `author`, `email`, `license`.

**Sidecar `*.default.json5` (ciclo di vita dei config):** ogni file di configurazione modificabile ha un sidecar **`x.default.json5`** committato (fonte di verità) nella cartella del plugin, e un **`x.json5`** vivo in `/data/<plugin>/` (per i temi, accanto al `.default`). Vale anche per i **pacchetti di terze parti** installabili da repo Git: il descrittore `.default` è **obbligatorio**, i vivi **non vanno pubblicati** (se presenti l'installazione li scarta e li rigenera dal default, con warning). Al boot i vivi mancanti sono **materializzati** dai default (`materializeMissingConfigs`); il **reset** (`npm run cli -- reset <plugin>`, offline o `--online`) li rimuove per farli rigenerare. Nei `*.default.json5` dei descrittori `schemaVersion` è la **prima chiave** e `isInstalled` è **assente** (è stato runtime, scritto al boot). **Tutti i vivi sono git-ignored** (contenuto, dati utente, descrittori `pluginConfig`/`themeConfig` e core `ital8Config`/`adminConfig`/`koaSession`) — rigenerabili dai `.default` (la migrazione repo è completa, fasi 0–5). Se un `.default` evolve la struttura (bump di `schemaVersion`), al boot `reconcileSchemaVersions` fa il **merge additivo ricorsivo** sui vivi (chiavi nuove a ogni profondità) + box `[SCHEMA]`. Il merge copre le sole **aggiunte**: per rinomine, rimozioni e cambi di valore il pacchetto dichiara una **migrazione** nella sua cartella `migrations/` (vedi *Migrazione dei config*). Oltre a `isInstalled`, è stato runtime del vivo anche **`version`** (ultima versione per cui `upgradePlugin()` è girato): assente dai `.default`. → [`docs/decisions/config-lifecycle.it.md`](./docs/decisions/config-lifecycle.it.md) · [`config-migrations.it.md`](./docs/decisions/config-migrations.it.md).

### Migrazione dei config (`migrations/`)

Il merge additivo sa solo **aggiungere** chiavi. Quando un `.default` evolve con una **rinomina, una rimozione o un cambio di valore**, il pacchetto deve dichiarare una migrazione: cartella `migrations/` (opzionale ma raccomandata) dentro il plugin o il tema, più `core/migrations/{ital8Config,adminConfig,koaSession}/` per i config globali.

- **Clock:** la `schemaVersion` del **descrittore** (`pluginConfig.default.json5` / `themeConfig.default.json5`) è la versione di struttura dell'intero pacchetto; per i core è il file stesso. Se cambi un config secondario, **bumpa anche il descrittore**, altrimenti il runner non parte. Nessuno stato da persistere: "dove sta questa installazione" **è** la `schemaVersion` del vivo.
- **Negli script** `ctx.packageDir` è la cartella dei file **vivi** (`/data/<plugin>/`), non quella del codice.
- **Contenuto:** `migrations.json5` (indice degli `steps`), `CHANGELOG.md`, e per ogni salto `from-vN-to-vM.md` (sezioni fisse, azionabile da umano o AI), `from-vN-to-vM.js` opzionale, `from-vN-to-vM/` per i materiali.
- **Tre strategie**, derivate senza campi extra: `automatic: true` **senza** script → basta il merge ricorsivo (caso più frequente); `automatic: true` **con** script → rinomine/rimozioni/valori; `automatic: false` → umano o AI guidato dal `.md`, sbloccato da `verify()` o `--confirm-manual`. `reason` è **obbligatorio sempre**, anche nel caso automatico.
- **Esecuzione:** il boot **rileva** e basta (box `[MIGRATE]`); si applica con `npm run cli -- migrate <target>` (`--dry-run`, `--theme`, `--confirm-manual`). L'auto-apply degli step automatici richiede `ital8Config.json5 → migrations.autoApply: true` (default `false`). Backup automatico dei file in `touches` prima di ogni step.
- **La `schemaVersion` avanza solo a esito riuscito** (è una ricevuta, non un contatore di tentativi), e i config con una migrazione pendente sono **esclusi** dal merge additivo — che altrimenti li allineerebbe bruciando il trigger.
- Negli script preferisci le operazioni **chirurgiche** a un `saveJson5` dell'oggetto intero, che **perde i commenti** del config vivo. Lo strato copre sei operazioni: leggere (`loadJson5`), aggiornare (`editJson5`), aggiungere-o-aggiornare (`setJson5Key`), **rimuovere** (`removeJson5Key`), **rinominare** (`renameJson5Key`, in posto: non sposta la chiave e non ne perde i commenti), più la scansione di sola lettura su cui poggiano (`json5Scan`). `editJson5` sostituisce un oggetto/array **per chiave** invece di rifare il blocco, quindi i commenti **dentro** il valore sopravvivono quando la corrispondenza è determinabile — e ciò che non è preservabile è dichiarato in `droppedComments`. → [`docs/decisions/json5-key-operations.it.md`](./docs/decisions/json5-key-operations.it.md)

→ [`docs/decisions/config-migrations.it.md`](./docs/decisions/config-migrations.it.md) · modulo: `core/migrationRunner.js`

### Ordine di caricamento

**Un solo ordinamento topologico** (`core/pluginLoadOrder.js`, modulo puro) su tutti gli installabili: fra i plugin **pronti** in quel momento — cioè con tutte le dipendenze già caricate — si sceglie sempre quello di **weight** minore, e a parità il primo in **alfabetico**. Il vincolo delle dipendenze resta **duro** (una dipendenza carica sempre prima del suo dipendente); il peso decide tutto il resto. I plugin caricati dopo dispongono di quelli caricati prima.

> ⚠️ **L'ordine di caricamento è ANCHE l'ordine dei middleware.** `index.js` scorre
> l'array di `getMiddlewaresToLoad()` — costruito durante il caricamento — e fa
> `app.use()` di ciascuno: il `weight` governa quindi **anche l'annidamento Koa**.
> Conseguenza pratica: **chi OSSERVA il traffico deve avere un peso MINORE di chi lo
> INTERROMPE.** Un middleware che risponde e non chiama `next()` (un redirect, un
> blocco) nasconde la richiesta a tutto ciò che sta più a valle.
>
> Per questo `analytics`, che deve contare anche i 301/302 di `urlRedirect`, ha
> peso `-8`: caricato dopo `urlRedirect`, quei redirect sparirebbero dalle
> statistiche senza alcun errore. L'invariante è presidiata da
> `tests/integration/middlewareOrder.test.js`.
>
> **Quando il peso NON può essere onorato → box `[WEIGHT]` al boot.** Le due regole
> possono contraddirsi: il peso dice « presto », una dipendenza dice « non prima di
> questo ». Vince la dipendenza — deve — ma la contraddizione non resta muta: il box
> elenca i plugin caricati dopo altri di peso **strettamente maggiore**, nomina la
> dipendenza che li ha frenati, e ricorda che per montare un middleware più a monte
> il `weight` da solo non basta. Sulla configurazione distribuita ne compare **uno**:
> `adminAccessControl` (`-5`), vincolato da `adminUsers` (`0`).
>
> Sulla configurazione distribuita i plugin che contribuiscono **davvero** un
> middleware sono **sei** — `simpleI18n`, `idleWatch`, `analytics`,
> `adminAccessControl`, `urlRedirect`, `rateLimiter` — e in quest'ordine. Altri tre
> (`admin`, `csrfProtection`, `mailer`) **dichiarano** `getMiddlewareToAdd()` ma
> restituiscono un array vuoto: non sono nella catena, e ragionare sull'annidamento
> Koa includendoli porta fuori strada. In particolare **il CSRF non è un middleware**:
> l'enforcement vive nel route-wrap del core, prima del controllo auth.
>
> `adminAccessControl` — che **interrompe** (redirect al login, o status di
> rifiuto) — monta quindi **prima** di `urlRedirect` e `rateLimiter`: su un URL che
> sia insieme redirezionato e soggetto a una regola di accesso, vince il controllo
> d'accesso. Sulla configurazione distribuita non c'è sovrapposizione
> (`redirectMap` parte vuoto), ma chi scrive regole su entrambi i fronti deve
> saperlo.

### Stati dei plugin (boot graceful)

`pluginSys.initialize()` calcola a ogni boot lo **stato** di ciascun plugin (`pluginStateResolver` — modulo puro: `checkNpmDeps` + `resolvePluginStates` con cascata a punto fisso e rilevamento cicli). Vengono caricati **solo** i plugin `installed`. Getter: `getPluginState(name)` / `getPluginStates()`.

| Stato | Significato |
|---|---|
| `available` | nessun `pluginConfig.json5` vivo (mai preso in carico) |
| `disabled` | `active != 1` |
| `incomplete` | preso in carico ma **precondizioni mancanti** (dep npm/plugin assenti o incompatibili, ciclo, errore di `loadPlugin`) |
| `installed` | precondizioni soddisfatte → caricato |

- **Boot graceful:** un fallimento (`throw`, dep mancante/incompatibile, ciclo) **non** blocca l'avvio — il plugin è marcato `incomplete`, i suoi dipendenti cascata a `incomplete`, e un box `[PLUGINS]` riepiloga. Il boot **completa sempre**.
- **`essentialPlugins`** (lista in `ital8Config.json5`, default `adminUsers`/`adminAccessControl`/`admin`): un essenziale non caricato → box `[FATAL]` + `process.exit` (un sito con auth/access-control rotti non va servito).
- **`isInstalled` = "precondizioni soddisfatte" (Variante 1):** persistito nel vivo via `setJson5Key` (add-or-update preservando i commenti); `installPlugin()` gira solo alla transizione `isInstalled` non-1→1 (clone fresco / dipendenze appena risolte → installazione automatica). I **temi** seguono un modello più semplice: bundled (con `.default`) = installati per definizione (`ensureThemesInstalled` scrive `isInstalled: 1` al boot).

### Comunicazione tra plugin

- **Pull (runtime, on-demand):** `pluginSys.getSharedObject(providerPluginName, callerName?)` → l'oggetto condiviso, o `null` se il provider non è attivo / non implementa `getObjectToShareToOthersPlugin()`. `callerName` opzionale → il provider può personalizzare la risposta per consumer. Ideale in route handler/middleware/framework.
- **Push (al boot):** `setSharedObject(fromPlugin, sharedObject)`, automatico e per-consumer. Ideale per dipendenze plugin-to-plugin.

### Rotte API dei plugin

Pattern: `/${apiPrefix}/${pluginName}/${path}` (default `/api/{pluginName}/...`).

**⚠️ CONTRATTO CRITICO dell'oggetto rotta** — ogni rotta DEVE avere:

| Proprietà | Obbligo | Note |
|-----------|---------|------|
| `method` | sì | **MAIUSCOLO**: `'GET'`, `'POST'`, `'PUT'`, `'DEL'`, `'ALL'` |
| `path` | sì | es. `'/hello'` |
| `handler` | sì | `async (ctx) => { ... }` |
| `access` | sì | controllo accessi (vedi Sistema di controllo accessi) |

> **WARNING — tre modi di sbagliare una rotta, una sola risposta.** `loadRoutes()` non registra la rotta ed emette al boot un warning che nomina plugin, metodo e path. Una rotta non registrata non esiste: niente 500, e nessuna rotta aperta per dimenticanza. Il boot **prosegue** — una rotta malformata in un plugin non deve togliere il sito a chi l'ha installato (stessa logica del boot graceful dei plugin).
>
> | Errore | Esempio |
> |---|---|
> | `method` minuscolo o verbo non supportato | `'get'`, `'PATCH'`, `'DELETE'` (si scrive `'DEL'`) |
> | chiave dell'handler sbagliata | `func` invece di `handler` |
> | `access` mancante, `null`, o non-oggetto | rotta scritta senza il campo `access` |
>
> Con i **middleware** è diverso: un elemento di `getMiddlewareToAdd()` che non sia una funzione **ferma l'avvio del CMS** (scelta del maintainer: l'errore si vede subito).
>
> Lo sweep `tests/integration/routeContract.test.js` verifica rotte, middleware e hook di ogni plugin, **anche disattivo**, con lo **stesso predicato** che usa `loadRoutes` (`pluginSys.declaresAccess`), più gli esempi nella documentazione (esclusi i documenti storici).

```javascript
getRouteArray() {
  return [{
    method: 'GET', path: '/hello',
    access: { requiresAuth: false, allowedRoles: [] },
    handler: async (ctx) => { ctx.body = 'Hello World' }
  }]
}
```

### Page hooks

`getHooksPage()` è invocata **una volta al caricamento, senza argomenti**, e deve restituire una **`Map`** da sezione a funzione: `Map<string, (passData) => string>`. È la funzione nella mappa che produce l'HTML, a ogni render. Sezioni chiamate dai temi: `head`, `header`, `nav`, `body`, `main`, `aside`, `footer`, `script`.

```javascript
getHooksPage() {
  const hookMap = new Map()
  hookMap.set('head', (passData) => `<style>/* ... */</style>`)
  return hookMap
}
```

> ⚠️ Il valore di ritorno è la `Map`, non l'HTML: tutto ciò che non è una `Map` viene **scartato con un warning** al boot (`getHooksPage() deve restituire una Map, ricevuto: string`) e gli hook del plugin non arrivano in pagina. Chi non ha hook da offrire restituisce una **`Map` vuota**.

### Funzioni globali nei template (whitelist)

I plugin possono esporre funzioni come helper **globali** negli EJS (senza il prefisso `passData.plugin.{nome}`). Modello a **whitelist** in 3 parti:
1. Whitelist in `ital8Config.json5 → globalFunctionsWhitelist` (per funzione: `plugin`, `description?`, `required`: `true`=fail-fast / `false`=fallback con warning).
2. Il plugin dichiara i candidati con `getGlobalFunctionsForTemplates()`.
3. `pluginSys.getGlobalFunctions()` valida e registra **solo** le funzioni autorizzate dalla whitelist.

Entrambe le sintassi funzionano sempre: globale `<%- __(...) %>` e locale `<%- passData.plugin.simpleI18n.__(...) %>`. Esempio attuale: `__()` (traduzioni, da `simpleI18n`).

## Sistema Plugin Pages

I plugin servono pagine pubbliche **senza definire endpoint** in `getRouteArray()`: basta creare una directory `webPages/`. Il sistema (`core/pluginPagesSystem.js`) la auto-rileva e crea un **symlink** `/pluginPages/{plugin}/` → `/plugins/{plugin}/webPages/` (zero duplicazione). URL pubblico: `/pluginPages/{pluginName}/{file.ejs}` (prefisso `pluginPagesPrefix`).

Nel template si usano i partial del tema + i metodi di iniezione (senza parametri, auto-detection di plugin/pagina dal path):

```ejs
<%- include(passData.themeSys.getThemePartPath('head.ejs')) %>
<%- passData.themeSys.injectPluginCss() %>   <%# anche injectPluginJs / injectPluginHtmlBefore / injectPluginHtmlAfter %>
```

Le personalizzazioni del tema vivono in `themes/{tema}/pluginsEndpointsMarkup/{plugin}/{pagina}/` (`style.css`, `script.js`, `before-content.html`, `after-content.html`). **GET** servite automaticamente dal sistema; **POST** restano in `getRouteArray()` (`/api/{plugin}/...`).

> 📖 Deep-dive completo (architettura symlink, API `PluginPagesSystem`, auto-cleanup al boot, passData, init flow, debugging): [`core/EXPLAIN-pluginPages.it.md`](./core/EXPLAIN-pluginPages.it.md).

## Sistema dei temi

Struttura tema: `views/` (partial `head`/`header`/`nav`/`main`/`aside`/`footer`), `templates/`, `themeResources/` (css/js/img), `themeConfig.json5` (flag `isAdminTheme`), `themeDescription.json5`.

**Configurazione** (`ital8Config.json5`): `activeTheme` (sito pubblico), `adminActiveTheme` (admin, richiede `isAdminTheme: true`), `publicThemeResourcesPrefix`, `adminThemeResourcesPrefix`.

**API unificata** — lo stesso codice funziona in contesto pubblico e admin (il sistema sceglie il tema da `passData.isAdminContext`):

```ejs
<%- include(passData.themeSys.getThemePartPath('head.ejs')) %>
<link rel="stylesheet" href="<%= passData.themeSys.getThemeResourceUrl('css/theme.css') %>">
<%- passData.pluginSys.hookPage("head", passData) %>
```

- `getThemePartPath(part)` → path del partial del tema attivo
- `getThemeResourceUrl(resource)` → URL risorsa (`/public-theme-resources/...` o `/admin-theme-resources/...`)
- `pluginSys.hookPage(section, passData)` → punti di hook dei plugin (`head`, `header`, `script`, …)

> 📖 Deep-dive (validazione, dipendenze, asset, personalizzazione endpoint plugin, API completa): [`core/EXPLAIN-themeSys.it.md`](./core/EXPLAIN-themeSys.it.md).
> Nota: il campo tema `active` è stato **rimosso** (la fonte di verità è `ital8Config.json5`); `isInstalled` resta e indica "tema pronto per l'attivazione". Decisione: [`docs/decisions/theme-active-isinstalled.it.md`](./docs/decisions/theme-active-isinstalled.it.md).
> **Ciclo di vita (config-lifecycle, Fase 5):** il descrittore è committato come `themeConfig.default.json5` (senza `isInstalled` né `active`); il vivo `themeConfig.json5` è git-ignored e materializzato al boot. Per i temi **bundled** (con `.default`) `core/ensureThemesInstalled.js` scrive `isInstalled: 1` al boot ("installati per definizione"); i temi **clonati** via `themesInstall` (senza `.default`) partono a `isInstalled: 0` (attivazione manuale dell'admin).

## Bootstrap Navbar / URL Redirect / Admin Bootstrap Navbar

Plugin documentati nei rispettivi doc (uso, configurazione, API, esempi):

- **bootstrapNavbar** — genera navbar Bootstrap 5 (`horizontal`/`vertical`/`offcanvas`) da file `navbar.{name}.json5`: visibilità per auth/ruoli, auto-active, dropdown, separatori, `settingsOverrides`, `configDir` (con protezione path-traversal), caching prod/debug. Esposto ai template: `passData.plugin.bootstrapNavbar.render({name, configDir?, settingsOverrides?}, passData)`. → [`plugins/bootstrapNavbar/EXPLAIN.md`](./plugins/bootstrapNavbar/EXPLAIN.md)
- **urlRedirect** — redirect 301/302 con pattern exact / wildcard (`*`, `**`) / `regex:`, first-match-wins (ordine array in `redirectMap.json5`), hit counter, preservazione query string. Pure middleware, intercetta `GET` e `HEAD` (parità RFC 9110 §9.3.2; su `HEAD` il redirect conta come hit). **`reloadRules()` è obbligatorio dopo ogni scrittura del file:** `loadRules()` mette in cache quando `debugMode` è 0, che è il default spedito — e il trabocchetto punta al contrario di come si immagina, perché con `debugMode: 1` ogni richiesta rilegge e un chiamante che l'ha dimenticato funziona in sviluppo. → [`plugins/urlRedirect/README.it.md`](./plugins/urlRedirect/README.it.md)
- **adminUrlRedirect** — twin admin GUI (sezione `urlRedirectManagement`): statistiche d'uso, **regole inerti** (valide ma che `findMatch` salta per un'impostazione), editor JSON5 e form con **riordino** (l'ordine è la semantica: first-match-wins), **tester di percorso** che ricostruisce le catene di salti e i cicli indiretti che `detectLoops` non vede. → [`plugins/adminUrlRedirect/README.it.md`](./plugins/adminUrlRedirect/README.it.md) · [`EXPLAIN.it.md`](./plugins/adminUrlRedirect/EXPLAIN.it.md)
- **adminBootstrapNavbar** — twin admin GUI (sezione `navbarsManagement`) per creare/editare/validare/preview i file navbar: editor JSON5, 5 template, file picker, soft-delete con backup. → [`plugins/adminBootstrapNavbar/README.md`](./plugins/adminBootstrapNavbar/README.md)

> Scaffolding rapido di una navbar: skill `ital8cms-bootstrapNavbar-creator`.

## Architettura del sistema admin

Architettura modulare che permette ai plugin di fornire funzionalità admin tramite un'interfaccia unificata (sezioni dinamiche via symlink + sezioni hardcoded). Deep-dive completo (symlink, service discovery, init 2-fasi, menu dinamico, API, troubleshooting): [`core/admin/EXPLAIN.it.md`](./core/admin/EXPLAIN.it.md).

### Contratti essenziali

- **Naming OBBLIGATORIO:** un plugin admin **deve** chiamarsi `admin*` (es. `adminUsers`, `adminMedia`). Il prefisso `admin` è il criterio di rilevamento automatico.
- **Sezioni:** il plugin dichiara `adminSections` (array di sectionId) in `pluginConfig.json5`. Ogni sectionId richiede la directory `plugins/{plugin}/adminWebSections/{sectionId}/`.
- **Metadata UI centralizzati:** label, icon, description e ordine menu vivono in `/core/admin/adminConfig.json5` (NON nel plugin; un `adminConfig.json5` dentro il plugin è deprecato).
- **Serving via symlink (zero duplicazione):** `core/admin/webPages/{sectionId}` → `plugins/{plugin}/adminWebSections/{sectionId}/`, servito su `/admin/{sectionId}/...`.

### Tipi di sezione (in `adminConfig.json5`)

- `"plugin"`: gestita da un plugin, servita via symlink (campi: `plugin`, `enabled`, `required`, `label`, `icon`, `description`).
- `"hardcoded"`: file statici in `core/admin/webPages/{sectionId}/` (campi: `enabled`, `label`, `url`, `icon`).

### Service discovery

I plugin forniscono servizi backend (auth, email, storage…) dichiarati in `adminConfig.json5 → services`. Uso: `adminSystem.getService('auth')`, `adminSystem.getEndpointsForPassData()`.

### API AdminSystem (in `passData.adminSystem`)

`getUI()` · `getMenuSections()` (filtrate per enabled/plugin attivo) · `getService(name)` · `getEndpointsForPassData()`.

### Init 2-fasi (anti dipendenze circolari)

PluginSys e AdminSystem si collegano via dependency injection: `adminSystem.setPluginSys()` / `pluginSys.setAdminSystem()` → poi `adminSystem.initialize()` (valida symlink, processa i plugin admin, carica i servizi).


### Best Practice per i plugin admin — Twin Admin Plugin (`admin<Name>`)

Un **service plugin** che necessita di una UI di configurazione/gestione **DOVREBBE distribuire la propria interfaccia admin come plugin admin "twin" separato**, denominato `admin` + il nome del service plugin con la prima lettera maiuscola (camelCase preservato). Il service plugin resta snello (solo logica); il twin admin possiede la GUI.

**Coppie consolidate:**

| Service plugin | Twin admin plugin |
|----------------|-------------------|
| `seo` | `adminSeo` |
| `bootstrapNavbar` | `adminBootstrapNavbar` |
| `media` | `adminMedia` |
| `analytics` | `adminAnalytics` |
| `rateLimiter` | `adminRateLimiter` |
| `urlRedirect` | `adminUrlRedirect` |
| `sentinel` | `adminSentinel` |
| `csrfProtection` | `adminCsrfProtection` |

**Divisione delle responsabilità:**

- **Service plugin** — logica di dominio, stato runtime, l'API a oggetto condiviso e i propri file di configurazione `.json5` (es. `protectedRoutes.json5`), **che legge e scrive solo lui**: li offre con un `configStore`. **Nessuna UI admin.**
- **Twin admin plugin** — la/le sezione/i admin (GUI). Dipende dal service plugin (`dependency: { "<service>": "^x.y.z" }`) e passa **sempre** dal suo oggetto condiviso (`pluginSys.getSharedObject('<service>', '<twin>')`), per i dati live, le azioni **e le configurazioni**. Non apre i file del service.

```javascript
// Service plugin: describes its configurations once, and shares the store
const configStore = createConfigStore({
  getFolder: () => dataFolder,
  entries: {
    rules:  { file: 'myRules.json5', validate: validateRules, afterSave: reloadRules },
    config: { file: 'pluginConfig.json5', key: 'custom', validate: validateConfig, afterSave: reloadConfig },
  },
})

// Twin: conflict → syntax → validation → backup → atomic write → reload, all by the owner
sendSaveResult(ctx, await service.configStore.save('rules', ctx.request.body.content, { maxBackups }))
```

- **Un service spento dalla propria configurazione condivide comunque il `configStore`** col suo twin, o dal pannello non si potrebbe riaccendere.
- **`afterSave` ricarica solo il file salvato**, e un file illeggibile non toglie ciò che è in vigore. Presidio: `tests/unit/admin/ownerSaves.test.js`, che prova ogni configurazione col service vero.

**Perché separare:**
- ✅ Il service resta utilizzabile **headless** — installabile/eseguibile senza il twin admin (nessun peso della GUI, nessuna dipendenza admin).
- ✅ Chiara separazione delle responsabilità — il twin admin può essere disabilitato o rimosso in modo indipendente.
- ✅ Discovery coerente — i plugin admin sono auto-rilevati dal prefisso `admin` e servono le sezioni via symlink.

**Casi speciali:** alcuni plugin iniziali combinano service + admin in un unico plugin con nome admin (`adminUsers`, `adminAccessControl`) perché il loro dominio è esso stesso admin-centrico. Per i **nuovi** service plugin, preferisci la separazione in twin.

### Convenzioni Admin GUI — Le Tre Viste

I plugin admin che forniscono una UI dovrebbero seguire una filosofia condivisa così che il pannello resti coerente e ogni plugin rimanga sia adatto ai power-user sia accessibile. Il principio: **una sezione admin espone fino a tre "viste" coordinate sullo stesso stato/file sottostante**, aggiunte secondo necessità.

#### Le tre viste

| Vista | Scopo | Quando | Implementazione di riferimento |
|------|---------|------|--------------------------|
| **A. Data view** | Visualizzare stato/metriche (per lo più in lettura) + azioni live | **Obbligatoria** ogniqualvolta il plugin ha stato runtime o statistiche | `adminAnalytics/analyticsManagement` (card KPI + Chart.js + auto-refresh) |
| **B. Editor JSON5 raw** | Modificare direttamente il vero file `.json5` | **Sempre presente per la configurazione** | `adminAccessControl` (puro); `adminSeo/pageRules` (editor + snippet + tabella di riferimento + modal modifiche non salvate) |
| **C. Form strutturato** | Editing guidato, validato, campo per campo | Opzionale; raccomandato per config ricche/complesse | `adminSeo/globalSettings` (form a tab + toolbar JSON5 + badge di stato feature) |

- **A** è irrinunciabile quando ci sono dati da mostrare: non costringere mai un admin a leggere file raw per capire lo stato live.
- **B** è la verità di base e il fallback: sempre disponibile per la config, così un power user — o un campo che il form non copre ancora — non è mai bloccato.
- **C** è zucchero sopra B per config complesse; non sostituisce mai B.

#### Regole di coordinamento (B ↔ C)

Quando sia il form (C) sia l'editor raw (B) sono presenti, modificano lo **stesso file**:
1. **Fonte di verità unica** = il file `.json5` su disco.
2. **Validazione condivisa**, sempre **lato server** prima di qualsiasi salvataggio (riusa il validatore del service plugin stesso).
3. **Switch esplicito** tra le viste ("carica form da JSON5" / "rigenera JSON5 dal form") con un **avviso modifiche non salvate** (modal), come in `adminSeo/pageRules`.
4. **Scritture atomiche** + copia di sicurezza: le fa il `configStore` del service. Se la copia non riesce il salvataggio passa, e la pagina **deve mostrare** l'avviso (`warnings`).

#### Regole trasversali (sempre)

- **i18n** tramite l'helper globale `__()` (it/en).
- **Bootstrap 5, responsive** — i tab collassano in un `<select>` su mobile (vedi `adminSeo/globalSettings`).
- **Output XSS-escaped** per il contenuto dinamico, specialmente i dati controllati dall'utente (IP, URL) — usa `escapeHtml`.
- **Controllo accessi**: le rotte dichiarano `access` con i ruoli corretti; config sensibile → `[0, 1]` (root/admin).
- **Propagazione**: preferisci l'**hot-reload** (il service plugin espone `reload*()` sul suo oggetto condiviso); per le impostazioni create una sola volta al boot, offri **"Salva e riavvia"** (`pluginSys.requestRestart`) — sicuro quando il plugin persiste il suo stato tra i riavvii.
- **Azioni live** (se il plugin ha stato runtime) passano per l'**oggetto condiviso** (stesso processo) per effetto immediato — nessun round-trip su file.

#### Guida alle decisioni

| La sezione gestisce… | Fornisci le viste |
|----------------------|---------------|
| Solo dati/metriche | A |
| Config semplice, tabellare | B (+ assistenze) |
| Config ricca/complessa | B + C (coordinate) |
| Dati **e** config | A + B (+ C), come tab della sezione |

#### Checklist per una nuova admin GUI

- [ ] Twin admin plugin denominato `admin<Service>`, dipendente dal service plugin
- [ ] Data view con refresh live se c'è stato runtime/metriche
- [ ] Editor JSON5 raw per ogni file di configurazione modificabile (Valida + Salva)
- [ ] Form strutturato opzionale coordinato con l'editor JSON5 (validatore condiviso)
- [ ] Salvataggio attraverso il `configStore` del service (validazione, copia, scrittura atomica, ricarica)
- [ ] Pagina aggiunta a `tests/e2e/settingsPages.spec.js`: un browser vero che preme « Salva »
- [ ] Label i18n, tab responsive, output escapato
- [ ] Ruoli `access` corretti su tutte le rotte
- [ ] Hot-reload via oggetto condiviso, oppure "Salva e riavvia" per le impostazioni al boot

## Strategia di archiviazione dati

### Filosofia di base: basata su file, senza database

**ital8cms NON richiede alcun sistema di gestione database (DBMS) per funzionare.** Il sistema core è progettato per funzionare interamente con file JSON per i dati strutturati e archiviazione su file per i contenuti.

### Archiviazione primaria: file JSON

**Archiviazione dati strutturati:**
- **Account utente:** `/data/adminUsers/userAccount.json5`
- **Ruoli utente:** `/data/adminUsers/userRole.json5`
- **Configurazioni dei plugin:** ogni plugin ha `/data/<plugin>/pluginConfig.json5`
- **Impostazioni dell'applicazione:** `ital8Config.json5`
- **Configurazione admin:** `/core/admin/adminConfig.json5`

**Default vs vivi (ciclo di vita dei config):** ogni file di configurazione modificabile esiste come coppia **`x.default.json5`** (committato, fonte di verità) + **`x.json5`** (vivo, generato dal default al boot da `materializeMissingConfigs`). **Tutti i vivi sono git-ignored** e rigenerabili — contenuto/dati utente (`userAccount`, `userRole`, `seoPages`, `redirectMap`…), descrittori (`pluginConfig`, `themeConfig`) e core (`ital8Config`, `adminConfig`, `koaSession`); solo i `.default` sono versionati (migrazione repo completa, fasi 0–5). Il pacchetto npm è "vergine" (solo `.default`): npm ricade su `.gitignore`, quindi nessun `.npmignore` necessario. → [`docs/decisions/config-lifecycle.it.md`](./docs/decisions/config-lifecycle.it.md).

**Perché JSON?**
- ✅ Zero dipendenze - nessuna installazione di database richiesta
- ✅ Deploy semplice - basta copiare i file
- ✅ Backup facile - operazioni standard del file system
- ✅ Leggibile dall'uomo - può essere modificato manualmente se necessario
- ✅ Compatibile col controllo versione - Git può tracciare le modifiche
- ✅ Perfetto per dataset piccoli e medi

### Archiviazione dei contenuti: basata su file

**Pagine web:**
- **Template:** file EJS in `/www` e `/themes`
- **Contenuto statico:** HTML, CSS, JavaScript serviti direttamente
- **Pagine admin:** file EJS in `/core/admin/webPages`

**File media:**
- Gestiti dal plugin media
- Archiviati come file sotto `{wwwPath}/{mediaDir}` (default `/www/media`), quindi pubblici

### Opzionale: database via plugin

**Quando serve un database:**
Database come SQLite possono essere aggiunti tramite plugin quando hai bisogno di:
- Query complesse con JOIN
- Ricerca full-text
- Dati relazionali con molte relazioni
- Dataset di grandi dimensioni che richiedono indicizzazione
- Transazioni ACID

**Plugin dbApi (in fase embrionale di sviluppo, disattivo):**

> ⚠️ `dbApi` è ancora in una fase embrionale: contratto, configurazione e nomi
> descritti qui possono cambiare. Prima di usarlo o modificarlo verifica il codice
> (`plugins/dbApi/main.js`) e il suo README, che prevalgono su questa sezione.

Il plugin `dbApi` fornisce l'accesso al database — **tre motori**: `sqlite`
(predefinito), `postgresql`, `mariadb`. Spedito `active: 0`. Specifica completa in
[`plugins/dbApi/SPEC.it.md`](./plugins/dbApi/SPEC.it.md), uso in
[`README.it.md`](./plugins/dbApi/README.it.md), interni in
[`EXPLAIN.it.md`](./plugins/dbApi/EXPLAIN.it.md).

**Nessun driver richiede un compilatore:** `pg` e `mysql2` sono puro JavaScript;
`better-sqlite3` porta otto binari N-API già pronti (1,3 s di installazione,
misurato); e dove non ne ha — ARM a 32 bit, FreeBSD, x86 a 32 bit — `dbApi`
**ripiega automaticamente** su `node:sqlite`, che è dentro il binario di Node.
Nessuno dei tre è in `nodeModuleDependency`, e **deve restare così**: un modulo
dichiarato lì renderebbe il plugin `incomplete` quando manca, cioè proprio quando
il ripiego deve entrare in azione.

```json5
// /data/dbApi/pluginConfig.json5 (vivo)
{
  "active": 1,
  "custom": {
    "selectedEngine": "sqlite",      // si sceglie UNA VOLTA: cambiarlo non migra i dati
  },
}
```

**`dbPluginSpace` — ogni plugin ha uno spazio tutto suo**, e dentro chiama le
tabelle come vuole (`righe`, non `analytics_righe`): un **file** su SQLite
(`/data/<plugin>/dbApi/<plugin>.db`: i dati sono suoi, non di `dbApi`), uno **schema** su PostgreSQL, un
**database** su MariaDB. Non è una barriera di sicurezza — chi prende l'handle
nativo può leggere lo spazio degli altri — è isolamento **organizzativo**.

**Uso da un plugin** (dichiarando i motori su cui è testato, `"dbEngines": ["sqlite"]`):

```javascript
async loadPlugin(pluginSys, pathPluginFolder) {
  // ⚠ il secondo argomento è OPZIONALE per il CMS, OBBLIGATORIO per dbApi:
  //   lo spazio dati È l'identità del chiamante
  const dbApi = pluginSys.getSharedObject('dbApi', 'ilTuoNomePlugin')
  if (!dbApi) return                          // degradare, non morire
  this.db = await dbApi.openPluginSpace()     // ⚠ QUI, non alla prima query
  this.tabella = dbApi.tableName('righe')     // ⚠ sempre da qui, mai a mano
  await this.db.exec(`CREATE TABLE IF NOT EXISTS ${this.tabella} (id INTEGER PRIMARY KEY)`)
}
```

Due avvertenze che sono il contrario di quello che verrebbe da fare:
- **aprire in `loadPlugin()`**, perché se il motore non è fra quelli dichiarati
  `openPluginSpace()` **lancia**, e un throw lì è già « `incomplete` + box
  `[PLUGINS]` + boot che prosegue »; alla prima richiesta sarebbe un 500;
- **`tableName()` anche se oggi restituisce il nome invariato**, perché il giorno in
  cui arriverà il ripiego a prefisso restituirà `analytics_righe` e chi la usa non
  cambierà una riga.

**I segnaposto sono sempre `?`**, su tutti e tre: PostgreSQL usa `$1` e `dbApi`
converte. È l'**unica** conversione che si permette — `dbApi` **non traduce SQL fra
dialetti**, perché la differenza fra motori è di *capacità* e un'emulazione che
sbaglia in silenzio è peggio di una capacità assente dichiarata.

### Operazioni sui file JSON5

**IMPORTANTE:** Tutti i file di configurazione usano l'estensione `.json5` e **DEVONO** essere caricati usando la funzione `loadJson5()`, non `require()` o `JSON.parse()`.

**Lettura dei dati JSON5:**
```javascript
const path = require('path')
const loadJson5 = require('../../core/loadJson5')
const getPluginDataFolder = require('../../core/pluginDataFolder')

// Read user accounts using loadJson5: the live files are in /data/<plugin>/
const userAccountPath = path.join(getPluginDataFolder(pathPluginFolder), 'userAccount.json5')
const users = loadJson5(userAccountPath)
```

**Scrittura dei dati JSON5** (atomica e serializzata per file):
```javascript
const { updateJson5Serialized } = require('../../core/json5UpdateQueue')

// The mutator receives the FRESH content, re-read inside the file queue.
// Return the object to write, or null to write nothing.
await updateJson5Serialized(userAccountPath, (fresh) => {
  if (!fresh.users[username]) return null
  fresh.users[username].email = newEmail
  return fresh
})
```

## Autenticazione e autorizzazione

### Sistema di autenticazione (plugin adminUsers)

**Flusso di login:**
1. L'utente invia username/password a `/api/adminUsers/login` (POST)
2. Il plugin valida le credenziali rispetto a `userAccount.json5`
3. La password è verificata con bcryptjs
4. Sessione creata con `openSession(ctx, username)`: `ctx.session.authenticated`, `ctx.session.user` e l'impronta della password
5. Il cookie di sessione viene inviato al client

**Flusso di logout:**
1. L'utente accede a `/api/adminUsers/logout` (POST)
2. Sessione chiusa con `closeSession(ctx)`: il cookie è cancellato, e le sue copie non valgono più (`ctx.session = null` da solo svuoterebbe questo browser e basta)

**A ogni richiesta la sessione segue l'account** (`revalidateSession`, installata dal core
prima dei gate e del router): ruoli ed email sono riletti da `userAccount.json5`, che si
riapre solo quando cambia; un account cancellato o con una password nuova viene scollegato.

> ⚠️ **Per collegare un utente si usa `openSession`**, che `adminUsers` condivide con gli
> altri plugin (`pluginSys.getSharedObject('adminUsers')`), e l'account deve esistere in
> `userAccount.json5`. Una sessione scritta a mano non ha l'impronta e viene chiusa alla
> richiesta successiva. Presidio: censimento in `tests/unit/libAccess.test.js`.

**Gestione della sessione:**
- Cookie firmati con chiavi segrete
- Durata massima: 24 ore (86400000ms)
- Configurazione: `/core/priorityMiddlewares/koaSession.json5`

### Sistema di autorizzazione (RBAC multi-ruolo)

**Architettura multi-ruolo:**
- Gli utenti possono avere **più ruoli** simultaneamente tramite l'array `roleIds`
- I ruoli sono controllati con la logica `roleIds.includes(roleId)`
- Esempio: un utente può essere sia `admin` (1) sia avere ruoli custom

**Ruoli di sistema hardcoded (0-99):**
- **0 (root):** amministra il **server** — tutto ciò che può il ruolo 1, più pagine `.ejs`, installazione, attivazione e configurazione grezza dei plugin, installazione dei temi, impostazioni di sistema
- **1 (admin):** amministra il **sito** — utenti e ruoli custom, media, navbar, SEO, redirect, statistiche, scelta fra i temi installati, regole di accesso

> ⚠️ **Il confine: una rotta che fa eseguire codice al server, o ne cambia la
> configurazione, dichiara `allowedRoles: [0]`.** Un template `.ejs` è **codice
> eseguito dal server** (può fare `require('child_process')`), e il `main.js` di un
> plugin installato gira al boot successivo. Perciò:
>
> - una rotta aperta al ruolo 1 che scrive sotto `wwwPath` **non deve poter creare
>   un `.ejs`**, nemmeno passando da una rinomina;
> - solo un root crea, modifica o promuove un root, e l'ultimo root non può perdere
>   il ruolo (`userManagement.userUsert`);
> - il menu del pannello mostra solo le sezioni che l'utente può aprire: lo ricava
>   dalle regole di `adminAccessControl`, non da un secondo elenco.
>
> Presidio: due censimenti in `tests/integration/routeContract.test.js`, con esenzioni
> dichiarate. Il ruolo 1 resta un ruolo di **fiducia**: ciò che scrive (navbar, SEO,
> media) finisce nelle pagine che anche un root apre, quindi ogni nuovo campo che
> arriva in pagina va protetto come input ostile.
- **2 (editor):** crea, legge, aggiorna, elimina TUTTI i contenuti (compresi quelli di altri utenti)
- **3 (selfEditor):** crea, legge, aggiorna, elimina SOLO i PROPRI contenuti

**Ruoli custom (100+):**
- Ruoli definiti dall'utente creati tramite il pannello admin
- Gestiti via `/admin/rolesManagment/`
- ID auto-incrementale a partire da 100
- Possono essere assegnati/rimossi dagli utenti dinamicamente

**Struttura dati dei ruoli:**
Situata in `/data/adminUsers/userRole.json5`
```json5
{
  "roles": {
    "0": { "name": "root", "description": "...", "isHardcoded": true },
    "1": { "name": "admin", "description": "...", "isHardcoded": true },
    "100": { "name": "contentModerator", "description": "...", "isHardcoded": false }
  }
}
```

**Struttura dati dell'utente:**
Situata in `/data/adminUsers/userAccount.json5`
```json5
{
  "users": {
    "username": {
      "email": "user@example.com",
      "hashPassword": "$2b$10$...",
      "roleIds": [1, 100]  // Array of role IDs
    }
  }
}
```

### Sistema di controllo accessi (adminAccessControl)

Controllo accessi basato su pattern (esatto / wildcard `*`,`**` / `regex:`) con **priorità automatica per tipo di pattern**, regole **hardcoded immutabili** + **custom** in `accessControl.json5`, e campo **`access` obbligatorio** su ogni rotta di plugin (una rotta che non lo dichiara non viene registrata: vedi la tabella in *Rotte API dei plugin*). Admin UI con editor JSON5 e validazione (sintassi, ruoli, conflitti, immutabilità hardcoded).

**Guardia per i template:** `passData.plugin.adminAccessControl.check({...}, passData)` redirige **e ferma il rendering** (lancia `AccessDeniedError`, che `index.js` intercetta senza assegnare il corpo). Un `ctx.redirect()` seguito da `return` non basterebbe: quel `return` esce dalla funzione e non dal template, e la risposta sarebbe un 302 **con la pagina protetta nel corpo** (`REVIEW.md` → A6). Variante non lanciante per decidere da sé cosa mostrare: `canAccess({...}, passData) → boolean`. → [`plugins/adminAccessControl/README.it.md`](./plugins/adminAccessControl/README.it.md) · [`EXPLAIN.it.md`](./plugins/adminAccessControl/EXPLAIN.it.md)

### Header di sicurezza

Middleware **core** (`core/priorityMiddlewares/securityHeaders.js`) montato subito dopo il gate canonico: `nosniff` e `Referrer-Policy` su tutte le superfici, `X-Frame-Options: DENY` **solo** su quelle riservate, HSTS **solo** con `https.enabled` (max-age prudente di 1 giorno, e **non** per contesto perché vale per l'intera connessione), **CSP spedita SPENTA** con una policy consigliata già scritta.

Tre contesti in `ital8Config.json5 → securityHeaders` (`wwwPath`/`pluginPages`/`admin`, come `hideExtension`), ma il contesto di una richiesta si **deriva dalla zona** del path e non da un elenco di prefissi: `admin` = ogni zona con `baseline.requiresAuth: true`, quindi anche `views` e le risorse del tema admin, e una zona nuova lo eredita senza dichiarare nulla. Il middleware **non sovrascrive** un header già impostato da un plugin. Non copre le risposte generate da un'**eccezione** propagata: `ctx.onerror` di Koa rimuove gli header prima di scrivere.

Cookie di sessione: `CONFIG.secure: "auto"` in `koaSession.json5`, tradotto al montaggio: `secure` su HTTPS, normale se HTTPS non è partito (`koa-session` 7 rifiuta la stringa). → [`docs/security-headers.it.md`](./docs/security-headers.it.md)

### SEO · Rate Limiter · Admin Rate Limiter

Plugin con documentazione propria:

- **seo** — meta tag, Open Graph, Twitter Cards, canonical, JSON-LD, generazione di `sitemap.xml`/`robots.txt`; regole per-pagina (`seoPages.json5`, pattern matching), feature toggle individuali, multilingua (Strada B3, indipendente da simpleI18n). → [`plugins/seo/EXPLAIN.md`](./plugins/seo/EXPLAIN.md)
- **rateLimiter** — anti brute-force a escalation (short→long block), chiave `IP+ruleName`, guard (oggetto condiviso, invocato nell'handler) + middleware di enforcement, stato persistente cross-restart, audit JSONL. → [`plugins/rateLimiter/README.md`](./plugins/rateLimiter/README.md) · [`EXPLAIN.md`](./plugins/rateLimiter/EXPLAIN.md)
- **adminRateLimiter** — twin admin GUI (sezione `rateLimiterManagement`): KPI, blocchi attivi, ban/unblock live, editor JSON5 di regole e impostazioni (Tre Viste). → [`plugins/adminRateLimiter/README.md`](./plugins/adminRateLimiter/README.md) · [`EXPLAIN.md`](./plugins/adminRateLimiter/EXPLAIN.md)

### Sentinel (filtro delle richieste)

Filtro delle richieste **pre-router**: classifica il traffico con regole dichiarative (`sentinelRules.json5`), lo registra in un log JSONL proprio (IP pieno) e ne ricava un **fingerprint HTTP passivo**. Lo User-Agent è escluso dal calcolo dell'impronta di proposito: tenendoli indipendenti si coglie il caso «UA dichiara Chrome, la firma dice curl». **All'installazione non blocca nulla** (tutte le regole distribuite sono in `monitor`).

Vive in uno **slot del core** (`createSentinelGate`, montato fra `maintenanceGate` e `reservedGate`) perché i middleware dei plugin girano dopo il router e non vedrebbero mai le rotte API. Il 404 di blocco è quello di `reservedGate.deny()`, non fabbricato localmente. → [`plugins/sentinel/README.it.md`](./plugins/sentinel/README.it.md) · [`EXPLAIN.it.md`](./plugins/sentinel/EXPLAIN.it.md)

### idleWatch (riavvio non presidiato)

Risponde a **una** domanda sul socket del control plane — *« il sito è abbastanza quieto da riavviare la macchina adesso? »* — con un verdetto e la sua **evidenza**, e con **tre codici d'uscita** (`0` via libera / `1` rinvia / `3` nessuno ha risposto) perché è l'unica cosa che `ExecCondition=` di systemd legge. Misura in memoria quattro numeri (avvio, ultimo traffico, ultima attività autenticata, richieste in volo) e **non scrive su disco**, non riavvia, non manda mail, non ha rotte HTTP.

Due cose da sapere prima di toccarlo: la quiete è misurata da `max(ultimoTraffico, avvioDelPlugin)` — un processo appena partito **non** è « quieto da sempre » — e il `3` non è un rifiuto, perché copre sia « CMS giù » (riavviare è gratuito) sia « CMS vivo ma muto » (riavviare taglierebbe visite). Esempio NixOS pronto: `scripts/nixos/autoRebootIfQuiet.nix`. → [`plugins/idleWatch/README.it.md`](./plugins/idleWatch/README.it.md) · [`EXPLAIN.it.md`](./plugins/idleWatch/EXPLAIN.it.md)

### CSRF Protection · Admin CSRF Protection

Protezione CSRF (difesa in profondità: token sincronizzatore per-sessione + controllo Origin/Referer, enforcement nel route-wrap del core prima del controllo auth) e il suo twin admin GUI. Documentati nei rispettivi doc:

- **csrfProtection** → [`plugins/csrfProtection/README.it.md`](./plugins/csrfProtection/README.it.md) · [`EXPLAIN.it.md`](./plugins/csrfProtection/EXPLAIN.it.md)
- **adminCsrfProtection** (sezione admin `csrfManagement`) → [`plugins/adminCsrfProtection/README.it.md`](./plugins/adminCsrfProtection/README.it.md) · [`EXPLAIN.it.md`](./plugins/adminCsrfProtection/EXPLAIN.it.md)

> Hardening correlato (difesa in profondità): `SameSite=lax` sul cookie di sessione in `core/priorityMiddlewares/koaSession.json5`.

### Controllo dell'autenticazione nel codice

```javascript
// In route handler — usa il predicato CONDIVISO, non il campo grezzo
const { isAuthenticated, sessionUser } = require('./core/isAuthenticated')

if (!isAuthenticated(ctx)) {
  ctx.status = 401
  ctx.body = 'Unauthorized'
  return
}

// `sessionUser(ctx)` restituisce l'utente SOLO se la sessione è autenticata:
// `ctx.session?.user || null` lo restituirebbe anche senza il flag.

// Access user data
const username = ctx.session.user.username
const roleIds = ctx.session.user.roleIds  // Array of role IDs

// Check if user has specific role
if (roleIds.includes(0)) {
  // User has root role
}

if (roleIds.includes(1)) {
  // User has admin role
}

// Check if user has ANY of specified roles
const hasAdminAccess = roleIds.some(id => [0, 1].includes(id))
```

### Controllo dell'autenticazione nei template

```ejs
<% if (passData.ctx.session.authenticated) { %>
  <p>Welcome, <%= passData.ctx.session.user.username %>!</p>
<% } else { %>
  <p><a href="<%= passData.globalPrefix %>/pluginPages/adminUsers/login.ejs">Login</a></p>
<% } %>
```

## Pattern delle rotte API

### Rotte API standard

Tutte le rotte dei plugin hanno il prefisso: `/api/{pluginName}/...`

### Rotte del plugin AdminUsers

**Autenticazione** (i form sono pagine, non rotte API: `/pluginPages/adminUsers/login.ejs` e `/pluginPages/adminUsers/logout.ejs`):
```
POST /api/adminUsers/login         # Authenticate user
POST /api/adminUsers/logout        # End session
GET  /api/adminUsers/logged        # Check login status (JSON)
```

**Gestione utenti:**
```
GET  /api/adminUsers/userList      # List all users (protected)
GET  /api/adminUsers/userInfo      # Get user details (protected)
POST /api/adminUsers/usertUser     # Create/update user (protected)
POST /api/adminUsers/deleteUser    # Delete user (protected; a root only by another root, never oneself)
GET  /api/adminUsers/getCurrentUser     # Own data (any authenticated user)
POST /api/adminUsers/updateUserProfile  # Update own profile (any authenticated user)
```

**Gestione ruoli:**
```
GET  /api/adminUsers/roleList           # List all roles (hardcoded + custom)
GET  /api/adminUsers/customRoleList     # List only custom roles
GET  /api/adminUsers/hardcodedRoleList  # List only hardcoded roles
POST /api/adminUsers/createCustomRole   # Create new custom role
POST /api/adminUsers/updateCustomRole   # Update existing custom role
POST /api/adminUsers/deleteCustomRole   # Delete custom role (removes from users)
```

### Rotte del plugin Bootstrap

```
GET /api/bootstrap/css/bootstrap.min.css
GET /api/bootstrap/css/bootstrap.min.css.map
GET /api/bootstrap/js/bootstrap.bundle.min.js
GET /api/bootstrap/js/bootstrap.bundle.min.js.map
```

### Creazione di nuove rotte

1. Aggiungi la definizione della rotta nel `getRouteArray()` del plugin:

```javascript
getRouteArray() {
  return [
    {
      method: 'GET',
      path: '/my-endpoint',
      access: { requiresAuth: false, allowedRoles: [] },      // public
      handler: async (ctx) => {
        ctx.body = { message: 'Hello' }
      }
    },
    {
      method: 'POST',
      path: '/create-item',
      access: { requiresAuth: true, allowedRoles: [0, 1] },   // root and admin only
      handler: async (ctx) => {
        const data = ctx.request.body
        // Process data
        ctx.body = { success: true }
      }
    }
  ]
}
```

2. La rotta diventa disponibile su: `/api/yourPlugin/my-endpoint`

## Gestione della configurazione

### Configurazione principale: ital8Config.json5

```json
{
  "apiPrefix": "api",                 // API route prefix (change if needed)
  "adminPrefix": "admin",             // Admin panel path
  "enableAdmin": true,                // Enable/disable admin panel
  "viewsPrefix": "views",             // Views route prefix
  "baseThemePath": "../",             // Theme path base
  "activeTheme": "placeholderExample",      // Public theme
  "adminActiveTheme": "defaultAdminTheme",  // Admin theme (must have isAdminTheme: true)
  "wwwPath": "/www",                  // Public web root
  "debugMode": 0,                     // Debug level (0=off, 1=on)
  "httpPort": 3000,                   // HTTP port

  // HTTPS configuration (see "HTTPS Configuration" section for full docs)
  "https": {
    "enabled": false,                         // true = abilita HTTPS
    "port": 443,                              // Porta HTTPS
    "AutoRedirectHttpPortToHttpsPort": false, // true = redirect 301 HTTP→HTTPS
    "publicHost": "",                         // host del redirect 301; "" = usa l'header Host (open redirect)
    "certFile": "./certs/fullchain.pem",      // Certificato server
    "keyFile": "./certs/privkey.pem",         // Chiave privata
    "caFile": "",                             // CA intermedia (opzionale)
    "tlsOptions": {},                         // Opzioni TLS avanzate (opzionale)
  },

  // Hide file extension from URLs (clean URLs, requires koa-classic-server v2.6.1+)
  "hideExtension": {
    "wwwPath":            { "enabled": false, "ext": ".ejs" },
    "pluginPagesPrefix":  { "enabled": false, "ext": ".ejs" },
    "adminPrefix":        { "enabled": false, "ext": ".ejs" }
  },

  // Elenco automatico di una directory senza file indice (richiede koa-classic-server 5.2.0+)
  "dirListing": {
    "wwwPath": false                // default false: vedi "Directory listing" sotto
  },

  // Priority Middlewares Configuration
  "priorityMiddlewares": {
    "session": true             // Optional middleware (true=enabled, false=disabled)
  }
}
```

### Directory listing (`dirListing.wwwPath`)

Elenco automatico del contenuto di una directory di `/www` che **non ha un file indice**. Richiede `koa-classic-server` **5.2.0+**: con versioni precedenti, spegnerlo fa rispondere 404 anche alla radice del sito.

**Default `false`.** Con l'elenco acceso la radice di un sito senza `index.ejs` diventa essa stessa un elenco, e `/media/` enumera per nome ogni file caricato: la cartella media sta sotto `wwwPath` e non è fra le `urlsReserved` del server statico di `/www`, quindi ci ricade per costruzione. Sono nomi di bozze, allegati e materiale non linkato.

| Valore | Directory **con** indice | Directory **senza** indice | File diretto |
|---|---|---|---|
| `false` (default) | serve l'indice | **404**, nessun elenco | invariato |
| `true` | serve l'indice | elenco | invariato |

La chiave assente equivale a `false`: solo un `true` esplicito accende (`ital8Conf.dirListing?.wwwPath === true` in `index.js`) — una chiave di sicurezza non deve accendersi per omissione.

> ⚠️ **Nessun comando della CLI tocca questa chiave**, `publicOnly` incluso. `admin` e `reserved` sono *stato di superficie*, comandabile e reversibile; `dirListing.wwwPath` è una *preferenza del sito* che appartiene all'amministratore. Una macro reversibile che modifica in modo permanente una chiave che non possiede o non la ripristina (e allora `off` non riporta l'installazione dov'era) o la ripristina a un valore fisso (e allora può **accendere** l'elenco dove era stato spento apposta). Vedi [`docs/cli-control-plane.it.md`](./docs/cli-control-plane.it.md) → *Assetto sito vetrina*.

### Hide Extension (Clean URLs)

La funzionalità `hideExtension` sfrutta `koa-classic-server` v2.6.1+ per servire le pagine senza l'estensione del file nell'URL. Ciascuna delle tre istanze koa-classic-server che renderizzano EJS può essere configurata in modo indipendente.

**Configurazione in `ital8Config.json5`:**

```json5
{
  "hideExtension": {
    "wwwPath":            { "enabled": false, "ext": ".ejs" },
    "pluginPagesPrefix":  { "enabled": false, "ext": ".ejs" },
    "adminPrefix":        { "enabled": false, "ext": ".ejs" }
  }
}
```

**Campi:**

| Campo | Tipo | Descrizione |
|-------|------|-------------|
| `enabled` | boolean | `true` = nasconde l'estensione, `false` = mostra l'estensione (default) |
| `ext` | string | Estensione da nascondere, incluso il punto (es. `".ejs"`, `".pug"`) |

**Contesti:**

| Chiave | Istanza koa-classic-server | Esempio URL (abilitato) |
|-----|----------------------------|----------------------|
| `wwwPath` | Pagine pubbliche (`/www`) | `/about` invece di `/about.ejs` |
| `pluginPagesPrefix` | Pagine dei plugin (`/pluginPages/`) | `/pluginPages/adminUsers/login` invece di `/pluginPages/adminUsers/login.ejs` |
| `adminPrefix` | Pagine admin (`/admin/`) | `/admin/usersManagment/index` invece di `/admin/usersManagment/index.ejs` |

**Retrocompatibilità:** Quando abilitata, i link esistenti con l'estensione (es. `/about.ejs`) continuano a funzionare tramite redirect automatico fornito da `koa-classic-server`.

**Non applicata a:** le istanze delle risorse del tema (pubblico e admin) poiché servono asset statici (CSS, JS, immagini) le cui estensioni dovrebbero restare visibili.

**Uso futuro:** Il campo `ext` per-contesto permette template engine diversi per contesto (es. `wwwPath` che usa `".pug"` mentre `adminPrefix` usa `".ejs"`).

### Configurazione dei Priority Middleware

I priority middleware vengono caricati **prima di ogni altra cosa** in un ordine fisso e garantito. Forniscono l'infrastruttura di base per l'intera applicazione.

**Configurazione in `ital8Config.json5`:**

```json5
{
  "priorityMiddlewares": {
    "session": true  // Gestione sessioni (true = attivo, false = disattivato)
  }
}
```

**Tipi di middleware:**

| Middleware | Tipo | Default | Descrizione |
|-----------|------|---------|-------------|
| `bodyParser` | **CORE** | Sempre attivo | Effettua il parsing del corpo delle richieste (JSON, form data). **Hardcoded, non configurabile**. |
| `session` | **OPZIONALE** | `true` | Gestisce le sessioni utente (koa-session). Richiesto per l'autenticazione. |
| `router` | **CORE** | Sempre attivo | Sistema di routing principale (@koa/router). **Hardcoded, non configurabile**. |

**Ordine di caricamento (fisso, non modificabile):**
```
1. request syntax    → 400 on malformed Host or request target (always on)
   canonical gate    → 400 on non-canonical paths (rejectNonCanonicalPaths)
2. securityHeaders   → Security headers
3. bodyParser        → Parse request body
4. session           → Initialize ctx.session (if enabled), then align it with the account
5. runtime gates     → maintenance → sentinel → reserved
6. router            → Route matching and handler execution
```

**Perché questo ordine:**
- `bodyParser` DEVE precedere `router` → altrimenti `ctx.request.body` è undefined nei route handler
- `session` DEVE precedere `router` → altrimenti `ctx.session` è undefined nei route handler
- I gate a runtime DEVONO precedere `router` → altrimenti non fermerebbero le rotte API
- `router` DEVE essere ultimo → può usare body e sessione in sicurezza in tutti i route handler

**Disabilitare i middleware opzionali:**

```json5
{
  "priorityMiddlewares": {
    "session": false  // Disable session management
  }
}
```

⚠️ **Attenzione:** Disabilitare `session` comporterà:
- `ctx.session` `undefined` in tutto il codice
- Il fallimento dei plugin di autenticazione (come `adminUsers`)
- Il login del pannello admin smetterà di funzionare

**Disabilitare solo se:** la tua applicazione non necessita affatto di autenticazione utente.

### Configurazione HTTPS

Configurazione completa spostata in [`docs/https.it.md`](./docs/https.it.md).

### Configurazione della sessione: core/priorityMiddlewares/koaSession.json5

**IMPORTANTE:** Le chiavi (`keys`) firmano i cookie di sessione (`signed: true`). I valori spediti nel `.default` sono **segnaposto pubblici**: chiunque cloni il progetto li conosce e potrebbe forgiare cookie di sessione validi (impersonazione). **Con quei valori il CMS non parte**, nemmeno in sviluppo: si generano chiavi casuali con `npm run start-configure` (dettagli sotto).

```json5
{
  "keys": [ /* placeholder committati — sostituire con chiavi casuali */ ],
  "CONFIG": {
    "key": "koa:sess",
    "maxAge": 86400000,               // 24 hours
    "autoCommit": true,
    "overwrite": true,
    "httpOnly": true,
    "signed": true,
    "rolling": false,
    "renew": false,
    "sameSite": "lax",                // difesa in profondità anti-CSRF
    "secure": "auto"                  // secure quando la connessione è HTTPS
  }
}
```

#### Chiavi di sessione: gate al boot + rotazione all'install

Le chiavi firmano i cookie di sessione (`signed: true`): chi le conosce fabbrica un cookie con `authenticated: true` e `roleIds: [0]` senza alcuna credenziale. Da qui una **scala a tre livelli**, in `core/sessionSecurity.js → classifySessionKeys(keys)`:

| Livello | Quando | Esito al boot |
|---|---|---|
| **`fatal`** | la chiave è **PUBBLICA**: prefisso `CHANGE_ME_` (segnaposti spediti) o uno dei 4 placeholder **storici**; oppure `keys` assente/vuoto/malformato | box `[SESSION]` + **`exit 1`, il CMS non parte** |
| **`weak`** | la chiave è più corta di `MIN_SESSION_KEY_LENGTH` (16) | box `[SESSION]` di avviso, **il boot prosegue** |
| **`ok`** | — | nessun output |

**Perché tre livelli e non due:** « pubblica » è un **fatto** verificabile (quelle stringhe le spedisce il repository, quindi si sa quali sono) e si può essere fatali su un fatto; « debole » è una **stima** euristica, e rifiutare l'avvio su un'euristica che può sbagliare farebbe più danni del rischio che evita. **L'elenco esatto dei placeholder storici non è sostituibile dall'euristica:** nessun criterio strutturale rileva « è nota a tutti » — misurato, 3 dei 4 valori storici superano la soglia di lunghezza, e `key.secondaryKey123` è indistinguibile da una chiave scelta a mano.

**1. Gate al boot (`checkSessionKeys()`)** — Montato in `index.js` **subito dopo** la materializzazione di `koaSession.json5` e **prima** del montaggio dei priority middleware. Va tenuto lì: più avanti nel boot il server sarebbe già in ascolto. Il modulo **non** chiama `process.exit()` — classifica, stampa il box e ritorna il livello; a uscire è `index.js` (stesso schema di `core/accessInvariantCheck.js`). Salta da sé se la sessione è disabilitata.

> ⚠️ **Conseguenza da conoscere:** un'installazione configurata che **perde** `koaSession.json5` (un `git clean -X`, un ripristino parziale) lo rigenera dal `.default` — quindi con chiavi pubbliche — e a quel punto **non parte** finché non si risistemano le chiavi. È il comportamento giusto (ripartire con quelle ricreerebbe il difetto passando da un comando di pulizia), ma significa che chi ha perso **più** config del core si risana in **due** avvii: il gate interrompe fra la materializzazione di `koaSession` e quella di `adminConfig`, che avviene dentro `startApp()`. Presidiato da `tests/integration/bootLifecycle.test.js`.

**2. Wizard d'installazione (`npm run start-configure`)** — In FASE 1 uno step dedicato (`scripts/lib/sessionKeyManager.js`):

- Menu: **Genera chiavi casuali** / **Genera con `entropyContribution`** / **Inserisci chiavi esplicite** / **Mantieni le correnti**.
- **« Mantieni » non viene offerta se le chiavi sono `fatal`:** sarebbe una voce che produce un'installazione che il gate rifiuta. Resta offerta sul livello `weak`, che è una stima e la cui decisione spetta a chi installa.
- **Default adattivo:** "Genera" se le correnti non sono a posto, "Mantieni" se lo sono (evita di invalidare le sessioni esistenti in una re-init, compresa quella dell'admin che esegue il wizard).
- Generazione: **3 chiavi** `crypto.randomBytes(32).toString('base64url')` (256 bit, URL-safe).
- **`entropyContribution`** (non « seme »): testo digitato dall'operatore, mescolato come `SHA-256(randomBytes(32) ‖ contributo)`. **Non aggiunge entropia misurabile** quando il CSPRNG funziona — 256 bit sono già il tetto — ed esiste per un caso preciso: un generatore **rotto o prevedibile** (il bug OpenSSL di Debian del 2008, una VM al primo avvio con pool vuoto). La proprietà garantita dall'ordine degli argomenti è **« mai peggio di `randomBytes` da solo »**; la forma da non scrivere è `SHA-256(contributo)`, che restringerebbe lo spazio delle chiavi all'entropia della frase. Il contributo **non è conservato** e la generazione **non è riproducibile**: per questo non si chiama seme — un seme lo si custodirebbe come backup delle chiavi.
- La validazione delle chiavi esplicite **delega a `classifySessionKeys`**, quindi il wizard non può accettare chiavi che il boot poi rifiuta.
- Scrittura tramite `core/editJson5` (solo il campo `keys`, commenti preservati) con backup via `BackupManager`. I valori **non** vengono mai loggati.
- Gira sia per il profilo `production` sia `demo`; saltato solo nella re-init `plugins`.

**Fonte unica** (`core/sessionSecurity.js`): `classifySessionKeys()`, `keysAreInsecure()`, `PLACEHOLDER_SESSION_KEYS` e `MIN_SESSION_KEY_LENGTH` sono condivisi fra wizard (install-time) e gate (runtime), con la direzione di dipendenza corretta (tooling → core). `scripts/lib/sessionKeyManager.js` re-esporta la soglia come `MIN_CUSTOM_KEY_LENGTH` per retrocompatibilità.

> **Presidio:** un test legge il `koaSession.default.json5` **realmente spedito** e pretende che il gate lo rifiuti, così un segnaposto rinominato non può sfuggire alla denylist (`REVIEW.md` → A2). In test le chiavi pubbliche sono sostituite da `tests/globalSetup.js` con chiavi casuali vere, invece di dare alla suite una via di fuga che disattivi il gate.

### Configurazione specifica del plugin

Il `pluginConfig.json5` di ogni plugin:

```json
{
  "custom": {
    "myPluginSetting": "value",
    "featureEnabled": true,
    "maxItems": 100
  }
}
```

Accesso nel codice:

```javascript
const loadJson5 = require('../../core/loadJson5')
const getPluginDataFolder = require('../../core/pluginDataFolder')
const path = require('path')
const config = loadJson5(path.join(getPluginDataFolder(__dirname), 'pluginConfig.json5'))
const mySetting = config.custom.myPluginSetting
```

## Riferimento dell'oggetto passData

L'oggetto `passData` è disponibile in tutti i template EJS e contiene:

```javascript
{
  isAdminContext: false,         // true in admin pages
  globalPrefix: "",              // "/cms" when the instance is mounted under a folder
  apiPrefix: "api",              // globalPrefix included: "cms/api". Use as /<%= passData.apiPrefix %>/…
  adminPrefix: "admin",          // Same ("cms/admin"). Only in admin pages
  demo: false,                   // true with the demo install profile
  reservedClosed: false,         // true after `reserved stop` (CLI): hide links to the reserved area
  pluginSys: pluginSys,          // Plugin system instance
  adminSystem: adminSystem,      // Admin system instance
  plugin: {                      // Plugin shared objects (getObjectToShareToWebPages)
    bootstrapNavbar: { render: ... },
    adminAccessControl: { check: ..., canAccess: ... },
    // ... other plugins
  },
  themeSys: themeSys,            // Theme system instance
  filePath: "/path/to/file.ejs", // Current template path
  href: "http://...",            // Full request URL
  query: { ... },                // URL query parameters
  ctx: ctx                       // Full Koa context
}
```

> ⚠️ **Un campo che non esiste non dà errore:** EJS lo stampa come stringa vuota, e un
> link come `/<%= passData.nonEsiste %>/x` diventa `//x`, cioè un altro sito.
> `routeContract.test.js` confronta i campi usati dai template con questi.

> ⚠️ **`globalPrefix`: chi CONFRONTA lo toglie, chi EMETTE lo mette.** I percorsi nei
> file di configurazione si scrivono senza; `ctx.path` e i link nelle pagine ce
> l'hanno. Le due sole funzioni che passano da uno spazio all'altro stanno in
> `core/pathZoneResolver.js`: `pathWithoutPrefix(ctx.path, globalPrefix)` prima di un
> confronto, `pathWithPrefix(url, globalPrefix)` per un link letto dalla
> configurazione. La prima **legge** anche l'indirizzo come fa il server dei file
> (`/riservat%61/x` è `/riservata/x`): `ctx.path` non si confronta mai così com'è.
> Dimenticarla fa fallire il confronto **in silenzio**: una regola che protegge smette
> di proteggere. Presidio: `tests/integration/globalPrefix.test.js` e
> `pathSpellings.test.js`.

### Uso comune di passData

```ejs
<!-- Access plugin shared objects (dbApi is not available here: plugins query it) -->
<%- passData.plugin.bootstrapNavbar.render({ name: 'main' }, passData) %>

<!-- Check authentication -->
<% if (passData.ctx.session.authenticated) { %>
  <!-- Authenticated content -->
<% } %>

<!-- Access query parameters -->
<% const page = passData.query.page || 1 %>

<!-- Get current URL -->
<p>Current URL: <%= passData.href %></p>

<!-- Call plugin hooks -->
<%- passData.pluginSys.hookPage('header', passData) %>
```

> ⚠️ **Niente `await` nei template.** EJS è chiamato in modo sincrono: un `await`, anche
> davanti a `include()`, è un errore di sintassi e la pagina risponde **500**
> (`missing ) after argument list`). `hookPage()` è già sincrona. Gli esempi della
> documentazione sono compilati uno per uno da `routeContract.test.js`.

## Flussi di sviluppo

### Avvio

```bash
npm install        # dipendenze (+ postinstall: deps-sync per i plugin self-contained)
npm start          # avvio in produzione (node index.js)
npm run dev        # avvio con auto-reload (nodemon) — sviluppo
```
Server su `http://localhost:3000`.

> **Aggiornamento del CMS / backup:** `npm run update` (self-update da release
> GitHub, strada B/git), `npm run backup` / `restore` / `backup-list` /
> `backup-manager`, `npm run deps-sync`. Modello **ibrido per-plugin** delle
> dipendenze npm (plugin con `package.json` proprio → `node_modules` locale;
> pilota `adminMedia`). → [`docs/self-update.it.md`](./docs/self-update.it.md).
>
> ⚠️ **Sotto `backups/` convivono DUE sistemi che non si conoscono:** lo snapshot a
> comando (`backup-*`, quello qui sopra) e il backup automatico del wizard di
> installazione (`init-*`), che i comandi `backup-list`/`restore`/`backup-manager`
> **non vedono** — e che quindi non viene mai potato. Confronto, limiti noti e
> recupero a mano: → [`docs/backup-strategie.it.md`](./docs/backup-strategie.it.md).

> **Control plane CLI (`ital8cms-cli`):** pilota un'istanza **in esecuzione** via
> socket UNIX locale (tipicamente in SSH). `npm run cli -- status` /
> `admin start|stop` (attiva/disattiva l'area admin, con riavvio) /
> `public start|stop` (manutenzione del sito pubblico, senza riavvio) /
> `reserved start|stop` (superficie riservata, senza riavvio) /
> `sentinel start|monitor|stop` (filtro delle richieste; `monitor` ferma
> l'enforcement senza perdere i dati) /
> `idle` (sola lettura: si può riavviare la macchina adesso? exit 0/1/3, plugin
> `idleWatch`) /
> `publicOnly on|off` (assetto sito vetrina, con riavvio) /
> `reset <target>` (offline o `--online`) /
> `relocate <plugin> --keep data|plugin` / `uninstall <plugin>` / `purge <plugin>`
> (offline, a CMS fermo). Config: `ital8Config.json5 → cli` e
> `maintenance`. Sorgenti: `bin/ital8cms-cli.js` + `core/cliBridge/`.
> → [`docs/cli-control-plane.it.md`](./docs/cli-control-plane.it.md).
>
> Quattro punti da ricordare (verificati sul campo, vedi la guida):
> 1. **Il `--` con `npm run`:** i posizionali passano anche senza, ma i **flag**
>    (`--json`, `--theme`, …) sono intercettati da npm e **scartati in silenzio**
>    (`npm run cli reset X --theme` agisce su `plugins/X`, non su `themes/X`).
>    Usa **sempre** `--`. Il binario globale `ital8cms-cli` esiste solo dopo
>    `npm link` / `npm install -g .`.
> 2. **`admin`/`public`/`reserved`/`publicOnly` sono gruppi di sottocomandi:**
>    `admin stop`, non `stop`.
> 3. **`public stop` è montato prima del router** → 503 anche su `/api/*` e
>    `/pluginPages/*`; restano esenti i due prefissi admin più i percorsi in
>    `maintenance.exemptPaths` (default: pagina di login + endpoint di
>    autenticazione, così un admin sloggato può rientrare; `[]` = massima chiusura).
> 4. **`reserved` CONTIENE `admin`:** `reserved stop` rende il pannello
>    irraggiungibile anche con `enableAdmin: true` (`status` lo dichiara).

#### Superficie riservata (`reserved`) — perimetro derivato

Tutto ciò che sta **dietro l'autenticazione** si chiude con un comando, e il
perimetro **si deriva da dichiarazioni già obbligatorie** invece di essere un
elenco da mantenere:

| Sorgente | Criterio | Enforcement |
|---|---|---|
| `access.requiresAuth: true` | rotta autenticata | route-wrap di `pluginSys` |
| `access.isAuthEntryPoint: true` | rotta **pubblica** che appartiene comunque alla superficie riservata (login, logout, sonde) | route-wrap di `pluginSys` |
| regola di `accessControl.json5` con `requiresAuth`/`isAuthEntryPoint` | pagina riservata | middleware di `adminAccessControl` |
| zone con `baseline.requiresAuth: true` nella **mappa dei percorsi** + indice dei path riservati | pannello, risorse tema admin, `viewsPrefix`, e il **405** di `allowedMethods()` | `createReservedGate` |

Un plugin nuovo eredita il comportamento **senza dichiarare nulla**: `access` è già
obbligatorio. Il marcatore `isAuthEntryPoint` serve **solo** alle rotte/pagine
pubbliche per necessità. **La risposta è sempre 404** (mai 403, mai redirect) e
**nella forma che il sito userebbe per quella famiglia di path**: `text/plain` di
Koa sotto `apiPrefix` (nessuno static server serve `/api/*`), pagina HTML del file
server altrove. Un test d'integrazione confronta byte per byte con un 404
autentico: una risposta "quasi uguale" rende comunque enumerabile la superficie.
Con anche `public stop` le esenzioni del maintenance gate sono **sospese** → 503
uniforme. Nei template: `passData.reservedClosed`.

Modulo: `core/priorityMiddlewares/runtimeGate.js` (ospita entrambi i gate a runtime:
il maintenance **esenta** i due prefissi admin, il reserved **prende di mira** ogni zona
che dichiara `requiresAuth`). Il perimetro del reserved è **derivato** da
`core/pathZoneResolver.js`: una zona nuova lo eredita senza dichiarare nulla,
`viewsPrefix` compreso.

### Creare plugin / temi (usa le skill di scaffolding)

- **Plugin:** skill `ital8cms-plugin-creator` (minimal / con webPages / admin / con funzioni globali). Riferimento completo: `plugins/exampleComplete/` + `core/EXPLAIN-pluginsSys.it.md`. Struttura minima: `main.js` + `pluginConfig.default.json5` + `pluginDescription.json5` (con `usesDataFolder: true`); aggiungi `webPages/` per le pagine HTML (vedi *Sistema Plugin Pages*).
- **Tema:** skill `ital8cms-theme-creator`. Deep-dive: `core/EXPLAIN-themeSys.it.md`. Attivazione: `activeTheme`/`adminActiveTheme` in `ital8Config.json5`.
- **Altre skill:** `ital8cms-bootstrapNavbar-creator` (navbar), `ital8cms-simpleI18n-integrator` (i18n), `ital8cms-website-builder` (sito completo).

### Pagine admin

Crea `core/admin/webPages/{sezione}/index.ejs` (per i plugin admin: via `adminWebSections/` + symlink, vedi *Architettura del sistema admin*). Usa gli stessi partial del tema (`getThemePartPath`): con `passData.isAdminContext === true` viene caricato automaticamente il tema admin.

### Gestione utenti

Pannello admin: `/admin/usersManagment/` (utenti) e `/admin/rolesManagment/` (ruoli). Dati in `/data/adminUsers/userAccount.json5` e `userRole.json5`.

### Operazioni dati (JSON5)

```javascript
const loadJson5 = require('../../core/loadJson5')
const getPluginDataFolder = require('../../core/pluginDataFolder')
const dataPath = path.join(getPluginDataFolder(pathPluginFolder), 'data.json5')
const data = loadJson5(dataPath)
// scrittura ATOMICA (temp + rename):
fs.writeFileSync(dataPath + '.tmp', JSON.stringify(data, null, 2), 'utf8')
fs.renameSync(dataPath + '.tmp', dataPath)
```
Database opzionale via plugin `dbApi` (vedi *Strategia di archiviazione dati*).

## Convenzioni di codice e best practice

### Convenzioni di naming

- **Variabili/Funzioni:** camelCase (`myVariable`, `myFunction`)
- **Classi:** PascalCase (`PluginSystem`, `ThemeSystem`)
- **File/Directory:** camelCase (`myPlugin`, `userManagement`)
- **Costanti:** UPPER_SNAKE_CASE (`MAX_ITEMS`, `API_PREFIX`)

#### Convenzione per i nomi di file composti

Per i file con più parti semantiche, segui l'**ordine naturale delle parole inglesi** (sostantivo + descrittore):

**Pattern:** `{primaryNoun}{descriptor}.{extension}`

**Esempi:**
```
✅ CORRECT:
pluginConfig.json5          // "plugin configuration" - natural order
pluginDescription.json5     // "plugin description" - natural order
userAccount.json5           // "user account" - natural order
sessionManager.js          // "session manager" - natural order
ital8Config.json5           // "ital8 configuration" - natural order

❌ INCORRECT:
configPlugin.json          // "configuration plugin" - unnatural
descriptionPlugin.json     // "description plugin" - unnatural
accountUser.json           // "account user" - unnatural
managerSession.js          // "manager session" - unnatural
```

**Perché questa convenzione:**
- ✅ Segue la semantica naturale dell'inglese ("plugin config" non "config plugin")
- ✅ Raggruppa alfabeticamente i file correlati (tutti i file del plugin insieme)
- ✅ Corrisponde ai pattern di naming moderni di JavaScript (`package.json`, `tsconfig.json`)
- ✅ Più leggibile e intuitiva per gli sviluppatori

#### Nomi significativi e intuitivi

Ogni nome nel codebase, anche il più interno, va scelto perché dica da solo cosa rappresenta: è ciò che rende il codice leggibile, ricercabile e facile da debuggare per chi arriva dopo, anche a distanza di mesi.

**Processo per aggiungere nuovi nomi:**

1. **Non usare mai nomi placeholder** come `temp`, `data`, `obj`, `thing`, ecc. a meno che non rappresentino davvero concetti temporanei o generici
2. **Proponi alternative per i nomi che altri useranno** — plugin, temi, file, directory, funzioni esportate, rotte, chiavi di configurazione, classi, costanti esportate — prima di implementare:
   - Proponi almeno 2-3 alternative significative al maintainer del progetto
   - Per naming complessi o critici: proponi 4-5+ alternative per offrire più scelta
   - Fornisci una breve spiegazione di cosa rappresenta ciascuna alternativa
   - Attendi la scelta del maintainer prima di scrivere il codice che usa quel nome
3. **Per variabili locali e funzioni interne a un modulo scegli tu**, seguendo le convenzioni qui sopra: non serve approvazione

**Quando proponi alternative:**

Prima di creare:
- Un nuovo plugin: proponi nomi di plugin (es. `userAuth`, `simpleLogin`, `accessControl`)
- Una nuova chiave di configurazione o rotta: proponi nomi (es. `shutdownTimeout`, `closeTimeout`, `gracePeriodMs`)
- Un nuovo file: proponi nomi di file (es. `sessionManager.js`, `authHandler.js`, `userValidator.js`)
- Una nuova funzione esportata: proponi nomi di funzioni (es. `validateUserEmail()`, `checkEmailFormat()`, `verifyEmailAddress()`)

**Formato per le proposte:**

Quando proponi nomi al maintainer, usa questo formato:

```
Mi serve un nome per [cosa]. Le mie proposte:

1. [nome1] (consigliato) - [breve spiegazione]
2. [nome2] - [breve spiegazione]
3. [nome3] - [breve spiegazione]
[4, 5, … nei casi complessi]

Quale preferisci, o ne vuoi suggerire un altro?
```

### Pattern JavaScript

- **Sistema di moduli:** CommonJS (`require`, `module.exports`)
- **Async:** Usa sempre `async/await`, mai callback
- **Middleware:** `async (ctx, next) => { await next() }`

### Organizzazione dei file

- **Logica core:** directory `/core`
- **Estensioni:** directory `/plugins` (autoconsistenti)
- **UI:** directory `/themes` (componibili)
- **Pubblico:** directory `/www` (statico + EJS)

### Commenti

- Molti commenti sono in italiano (lingua madre dell'autore)
- I nomi di API e variabili sono in inglese
- Quando aggiungi commenti, preferisci l'inglese per la collaborazione internazionale
- Documenta accuratamente la logica complessa

### Gestione degli errori

```javascript
// Good: Try-catch for database operations
// (dbApi is in an embryonic stage: check plugins/dbApi/README.it.md before relying on this API)
try {
  ctx.body = await db.all('SELECT * FROM items')   // db = await dbApi.openPluginSpace()
} catch (error) {
  console.error('Database error:', error)
  ctx.status = 500
  ctx.body = { error: 'Internal server error' }
}

// Good: Validation
if (!username || !password) {
  ctx.status = 400
  ctx.body = { error: 'Username and password required' }
  return
}
```

### Best practice di sicurezza

1. **Password:** Usa sempre l'hashing bcrypt
```javascript
const bcrypt = require('bcryptjs')
const hashedPassword = await bcrypt.hash(password, 10)
const isValid = await bcrypt.compare(password, hashedPassword)
```

2. **Sessioni:** genera chiavi di sessione casuali con `npm run start-configure` (con i segnaposto spediti il CMS non parte)

3. **Validazione dell'input:** Valida tutto l'input dell'utente
```javascript
// Email validation
const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
if (!emailRegex.test(email)) {
  return { error: 'Invalid email format' }
}

// Username validation
if (!/^[a-zA-Z0-9_-]{3,}$/.test(username)) {
  return { error: 'Invalid username' }
}
```

4. **SQL Injection:** passa i valori come parametri, mai interpolati nel SQL
```javascript
// Good
const user = await db.get('SELECT * FROM users WHERE id = ?', [userId])

// Bad - vulnerable to SQL injection
const user = await db.get(`SELECT * FROM users WHERE id = ${userId}`)
```

5. **Rotte protette:** Controlla l'autenticazione
```javascript
const { isAuthenticated } = require('../../core/isAuthenticated')

if (!isAuthenticated(ctx)) {
  ctx.status = 401
  ctx.body = 'Unauthorized'
  return
}
```

6. **Prevenzione XSS nei template EJS**

Il progetto usa una strategia di **difesa in profondità** con due livelli:

**Livello 1 — Sanitizzazione lato server (difesa primaria):**

Tutti gli endpoint API che restituiscono dati controllati dall'utente DEVONO effettuare l'escape dell'HTML prima di inviarli ai template:

```javascript
const escapeHtml = require('../../core/escapeHtml');

// In route handler — escape before sending to template
ctx.body = {
  username: escapeHtml(user.username),
  email: escapeHtml(user.email)
};
```

**Livello 2 — Sanitizzazione lato client (difesa in profondità):**

Il tema admin include `escapeHtml.js` globalmente via `head.ejs`. Usalo quando inserisci contenuto dinamico tramite `innerHTML`:

```javascript
// Client-side — always escape before innerHTML
element.innerHTML = `<td>${escapeHtml(userData.username)}</td>`;
```

**Regole dei tag EJS:**

| Tag | Uso | Sicuro da XSS? |
|-----|-------|-----------|
| `<%= value %>` | Output con escape HTML | ✅ Sì |
| `<%- value %>` | Output HTML raw (senza escape) | ❌ No — usalo solo per HTML fidato (include del tema, hook dei plugin) |

```ejs
<%# SAFE — escaped output %>
<p>Welcome, <%= passData.ctx.session.user.username %></p>

<%# SAFE — trusted theme include %>
<%- include(passData.themeSys.getThemePartPath('head.ejs')) %>

<%# DANGEROUS — unescaped output of user data: XSS vulnerability %>
<%- userInput %>
```

**Passaggio della config al JS client — usa variabili JS, NON span nascosti:**

```ejs
<%# CORRECT — JS variable with escaped output %>
<script>
  const apiPrefix = '<%= passData.apiPrefix %>';
</script>

<%# WRONG — hidden span pattern (deprecated) %>
<span id="apiPrefix" style="display:none"><%= passData.apiPrefix %></span>
```

**File di utilità:**
- Lato server: `/core/escapeHtml.js`
- Lato client: `/themes/defaultAdminTheme/themeResources/js/escapeHtml.js`

7. **Prevenzione Open Redirect**

Tutti gli URL di redirect provenienti dall'input dell'utente DEVONO essere validati:

```javascript
// Use getSafeRedirectUrl() from adminUsers plugin
function getSafeRedirectUrl(url) {
  if (!url || typeof url !== 'string') return '/';
  const trimmed = url.trim();
  // Must start with / but not // or /\ (protocol-relative URLs)
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/\\')) {
    return trimmed;
  }
  return '/'; // Fallback to safe default
}
```

## Attività comuni

Ricette pratiche — aggiungere una rotta API, un page hook (`getHooksPage`), un middleware (`getMiddlewareToAdd`), condividere oggetti tra plugin (`getObjectToShareToOthersPlugin`/`getSharedObject`), inizializzare lo storage dati: i **contratti** sono nella sezione *Architettura del sistema plugin* (sopra); l'**esempio completo di riferimento** è il plugin `plugins/exampleComplete/` che dimostra tutti i metodi del sistema plugin; il deep-dive è in `core/EXPLAIN-pluginsSys.it.md`.

Per lo storage JSON5: leggere con `loadJson5()`, scrivere in modo **atomico** (temp + `rename`) — vedi *Strategia di archiviazione dati*.

> ⚠️ **Se fra la lettura e la scrittura c'è un `await`, serve la coda.** Node esegue un solo thread, quindi il ciclo leggi-modifica-scrivi è sicuro **finché non cede il controllo**: con un `await` in mezzo (un hash bcrypt, una chiamata di rete) un'altra richiesta si interpone, e la seconda scrittura si basa su una copia letta prima della prima — una modifica sparisce in silenzio, con entrambi i chiamanti che leggono « riuscito ». Usa `core/json5UpdateQueue.js → updateJson5Serialized(path, mutator)`: il mutatore riceve il contenuto **riletto dentro la coda** del file e la scrittura passa da `saveJson5` (atomica). La coda è **per processo**: con `pm2 -i max` non protegge (vedi `REVIEW.md` → B7).

## Testing

Strategia, convenzioni, helper e isolamento dei test: spostato in [`docs/testing.it.md`](./docs/testing.it.md).

### Metodo dei presidi — come si verifica una correzione

Due principi, entrambi nati da difetti **misurati** su questo progetto e non da
teoria. Valgono quando si chiude un rilievo, non quando si scrive una feature.

#### 1. Il presidio di una CLASSE è un censimento, non un test di comportamento

Correggendo un difetto si possono proteggere due cose diverse, e si confondono.

Un **test di comportamento** protegge *quel punto*: « con questo ingresso deve
uscire questa risposta ». Guarda un posto solo. Se lo stesso errore ricompare
dieci centimetri più in là — in un file gemello, in un plugin aggiunto il mese
prossimo — il test resta **verde**, perché lì non sta guardando.

Un **censimento** protegge la *famiglia*: elenca tutti i punti che le
appartengono, li verifica **tutti**, e diventa rosso quando compare un membro
**nuovo** che nessuno ha classificato. Non difende dal passato: difende dal
futuro.

È già servito due volte, in entrambi i casi **a suite verde**:

| Caso | I test c'erano e passavano | Cosa non potevano vedere | Censimento |
|---|---|---|---|
| Coda di scrittura dei file utente | che la coda **serializza** | un terzo writer dello stesso file **fuori** dalla coda, in un altro file: una coda che non copre tutti i writer non serializza niente | `tests/unit/core/writerCensus.test.js` |
| GUI admin che salvano un config | che il validatore **valida** | che gli si passavano payload scritti a mano **nella forma che si aspettava**, mai il file reale: salvare da System Settings era *impossibile*, e una seconda GUI era rotta allo stesso modo | `tests/unit/admin/guiConfigRoundTrip.test.js` |

In entrambi i difetti il problema non stava nel codice nuovo né in quello
vecchio: stava nella **cucitura**, dove nessun test dei due pezzi separati può
arrivare.

> ⚠️ **Un censimento ha bisogno di ESENZIONI DICHIARATE con la loro ragione.**
> Senza, degenera in due modi: diventa una lista che marcisce (qualcuno aggiunge
> un membro e nessuno se ne accorge), o un test che si finisce per disattivare
> perché dà fastidio. Con la ragione scritta accanto, l'esenzione è una
> **decisione** invece di una dimenticanza — ed è leggibile da chi arriva dopo.

**Quando il test di comportamento basta:** se la cosa è davvero un punto unico —
un algoritmo che esiste in un posto solo, senza fratelli. Il censimento si ripaga
quando c'è una **famiglia**: tutte le GUI admin, tutti i writer di un file, tutte
le rotte dei plugin, tutte le zone di percorso, tutti i middleware della catena.

**La domanda che individua la classe:** « perché *questo* punto e non i suoi
fratelli? ». La risposta nomina la condizione che rende il difetto possibile, e
quindi dove cercarlo ancora. Esempio reale: due GUI su otto erano rotte perché
`adminAccessControl` valida il file reale **a ogni boot** — una deriva della
forma ferma l'avvio e non arriva mai alla GUI. I validatori che girano **solo**
sul payload della GUI sono gli unici che possono divergere in silenzio, ed erano
esattamente i due rotti.

#### 2. Un fallimento che non spiega sé stesso costa più del difetto

In un test ci sono due qualità **indipendenti**: accorgersi del problema e
**spiegarlo**. La seconda decide se un difetto viene corretto o inseguito.

Esempio: su un processo che non parte, « Expected: true / Received: false » non
dice nulla. Le ultime 30 righe di stdout+stderr nel messaggio — « porta 35464 già
in uso » — danno la causa in **una lettura**.

> ⚠️ **`toMatchObject` non porta con sé le prove, e sembra che lo faccia.**
> Con `expect({ started, code, output }).toMatchObject({ started: true })` jest
> stampa **solo le chiavi che differiscono**: il messaggio è `- "started": true / +
> "started": false`, identico a `toBe(true)`. La forma che funziona è **lanciare un
> `Error`** col messaggio costruito a mano, che jest stampa per intero (vedi
> `expectBootListening` in `tests/integration/bootLifecycle.test.js`).

**Regola pratica:** quando un'asserzione riguarda un processo, un sottoprocesso,
un file o una chiamata di rete, deve **portare con sé l'evidenza** — exit code,
output, percorso, risposta. Un «`false` invece di `true`» su una di queste cose
è un messaggio che non si può usare.

#### Il gesto comune ai due principi: la MUTAZIONE

Un presidio non è finito quando è verde: è finito quando lo si è visto
**diventare rosso** sul difetto che deve cogliere. Si reintroduce il difetto, si
esegue, e **si legge il messaggio** — se non nomina la causa, la diagnostica non
c'è ancora. Per un censimento la mutazione ha un fronte in più: va aggiunto un
**membro nuovo non censito**, e il messaggio deve **nominarlo**.

Vale anche per i presidi **strutturali** (quelli che leggono i sorgenti):
ancorarli all'**invariante**, non alla grafia. Uno inchiodato al nome di un
argomento cade su una correzione corretta — succede, ed è successo.

## Profilo di installazione demo

Spostato in [`docs/demo-profile.it.md`](./docs/demo-profile.it.md).

## Linee guida per il deployment

Spostato in [`docs/deployment.it.md`](./docs/deployment.it.md).

## Riferimento ai file importanti

### Architettura e decisioni

- [`docs/architettura.it.md`](./docs/architettura.it.md) - Mappa architetturale del sistema (boot, richiesta, config, plugin, temi, admin, sicurezza, operatività)
- [`docs/storia-e-albero-delle-scelte.it.md`](./docs/storia-e-albero-delle-scelte.it.md) - Albero delle decisioni (D0-D7): perché, alternative, critiche

### File di configurazione

- `/ital8Config.json5` - Configurazione principale dell'applicazione
- `/core/admin/adminConfig.json5` - Configurazione del sistema admin
- `/core/priorityMiddlewares/koaSession.json5` - Configurazione della sessione
- `/data/*/pluginConfig.json5` - Configurazione viva per-plugin (il `.default` sta in `/plugins/*/`)
- `/plugins/*/pluginDescription.json5` - Metadata del plugin

### Punti di ingresso

- `/index.js` - Bootstrap dell'applicazione
- `/core/pluginSys.js` - Gestore del sistema plugin
- `/core/themeSys.js` - Gestore del sistema temi
- `/core/admin/adminSystem.js` - Coordinatore del sistema admin
- `/core/loadJson5.js` - Utility di caricamento file JSON5 (throw-only: messaggi chiari che distinguono "file non trovato"/"sintassi JSON5 non valida"; `warnConfigError()` per il box `[CONFIG]` al boot)
- `/core/jsonlLog.js` - Registri a sola aggiunta: `createJsonlLog()` (voci, limite, conversione dal vecchio `.json5`) ed `endBrokenLine()`, che chiude la riga lasciata a metà da un'interruzione: **chi accoda righe a un file la chiama prima**. Un file illeggibile non è un file vuoto: chi sta per riscriverlo usa `setAside()` di `safeConfigWrite.js`. Presidio: `tests/unit/core/dataLossCensus.test.js`
- `/core/pluginDataFolder.js` - **Dove stanno i file vivi di un plugin**: `getPluginDataFolder(pathPluginFolder)`, l'unico punto che lo sa. Sincrono, senza cache, richiamabile da solo. Segue la posizione del descrittore vivo, non il solo flag
- `/core/relocatePluginData.js` - Sposta i file dei plugin in `/data/<plugin>/` al primo avvio (box `[RELOCATE]`), li riporta indietro per una versione vecchia (`goBack`), risolve un conflitto (`keepCopies`, comando `relocate`), fa posto a un ripristino (`makeRoomFor`). Con `safeFileMove.js` (come si sposta un file senza poterlo perdere) e `legacyPluginDataPaths.js` (i vecchi posti). **Temporanei**: spariscono con la 1.0
- `/core/removePlugin.js` - Toglie un plugin, senza o con i suoi dati (comandi `uninstall` e `purge`): cosa sparisce, cosa lo impedisce, e i dati rimasti senza plugin
- `/core/configStore.js` - Lettura e salvataggio delle configurazioni offerti dal proprietario: conflitto → sintassi → validazione → copia → scrittura atomica → ricarica
- `/core/materializeFromDefault.js` - Ciclo di vita config: materializza un `x.json5` vivo da una coppia `x.default.json5`→`x.json5` (atomico; no-op se il vivo esiste)
- `/core/materializeDirDefaults.js` - Materializza i config vivi mancanti di UNA cartella (plugin/tema)
- `/core/materializeMissingConfigs.js` - Materializza i vivi mancanti di un contenitore (`plugins/`/`themes/`); invocata al boot
- `/core/materializeFromDefault.js` → `.sync` - Variante **sincrona** della materializzazione di una coppia, per i config letti prima che il boot entri in codice asincrono (`koaSession.json5`)
- `/core/resetConfigsToDefault.js` - Reset: rimuove i vivi di una cartella (rigenerati dai default al boot); usata dal comando CLI `ital8cms-cli reset`
- `/core/setJson5Key.js` - Ciclo di vita config: upsert (add-or-update) di una chiave in un `.json5` preservando i commenti (usata dal boot per scrivere `isInstalled`/`version`); accetta anche **path annidati** (`['custom','dataPath']`); complementare a `editJson5` (che solo aggiorna)
- `/core/json5Scan.js` - Scansione **testuale** di un `.json5`: dice dov'è cosa. Modulo di **sola lettura** (mask codice/stringhe/commenti, profondità di annidamento, `scanValue` per la fine di un valore, `locatePath` per un path annidato). È la base su cui poggiano `editJson5`, `setJson5Key`, `removeJson5Key` e `renameJson5Key`. → [`docs/decisions/json5-key-operations.it.md`](./docs/decisions/json5-key-operations.it.md)
- `/core/removeJson5Key.js` - **Rimuove** una chiave da un `.json5` preservando commenti e formattazione del resto. Chiave assente = **no-op** (le migrazioni sono idempotenti); path ambiguo = **rifiuto**; postcondizione che verifica che sia sparita **solo** quella chiave, prima di scrivere
- `/core/renameJson5Key.js` - **Rinomina** una chiave di un `.json5` **in posto**: splice sul solo intervallo della chiave, quindi posizione, valore, commenti e formattazione restano intatti. Chiave assente o nome già uguale = **no-op**; `newKey` già presente nello stesso blocco = **rifiuto** (due chiavi omonime sono JSON5 valido, e `json5.parse` ne terrebbe una sola, in silenzio); postcondizione che verifica l'**ordine** prima di scrivere. Ancorata al codice da `locatePath`, quindi una chiave dentro un commento non viene mai trovata
- `/core/pluginStateResolver.js` - Ciclo di vita config: modulo **puro** per gli stati dei plugin — `checkNpmDeps` + `resolvePluginStates` (cascata a punto fisso + rilevamento cicli); usato da `pluginSys.initialize()`
- `/core/pluginLoadOrder.js` - Ordine di caricamento: modulo **puro** `resolveLoadOrder(installables)` — ordinamento **topologico** con il `weight` come criterio di scelta fra i pronti, più il rilevamento dei pesi che le dipendenze rendono impossibili (box `[WEIGHT]`); gemello di `pluginStateResolver` (quello decide CHI si carica, questo QUANDO)
- `/core/reconcileSchemaVersion.js` - Ciclo di vita config: drift di `schemaVersion` per UNA coppia default↔vivo + **merge additivo ricorsivo** (aggiunge le chiavi nuove a ogni profondità, preserva i valori)
- `/core/reconcileSchemaVersions.js` - Ciclo di vita config: scansione di contenitori/coppie + box `[SCHEMA]` anti-rumore; invocata al boot (salta i config con una migrazione pendente, via `skipLivePaths`)
- `/core/migrationRunner.js` - Migrazione dei config: scoperta/validazione degli step in `migrations/`, esecuzione della catena (backup, script, merge, postcondizione strutturale, ricevuta `schemaVersion`), box `[MIGRATE]` al boot
- `/core/ensureThemesInstalled.js` - Ciclo di vita config (Fase 5): scrive `isInstalled: 1` al boot sui temi **bundled** (con `.default`) il cui vivo ne è privo; gemello, per i temi, della persistenza fatta da `pluginSys`
- `/core/servingRootResolver.js` - Utility di isolamento del path di serving
- `/core/patternMatcher.js` - Utility di pattern matching degli URL (esatto, wildcard, regex) — condivisa dai plugin adminAccessControl, adminSeo, csrfProtection, rateLimiter, sentinel e seo
- `/core/sessionSecurity.js` - Sicurezza delle chiavi di sessione, **fonte di verità unica**: scala a tre livelli `classifySessionKeys()` (`fatal` = chiave PUBBLICA → il CMS non parte / `weak` = troppo corta → avviso / `ok`), denylist dei placeholder **storici**, soglia `MIN_SESSION_KEY_LENGTH`, predicato `keysAreInsecure()`, e i box del gate al boot `checkSessionKeys()`. **Non** chiama `process.exit()`: ritorna il livello, a uscire è `index.js` (come `accessInvariantCheck`)
- `/core/nodeVersionCheck.js` - Il Node **in esecuzione** × il floor promesso in `package.json → engines.node`: `classifyNodeVersion()` (puro, tre livelli `ok`/`unsupported`/`unknown` — ciascuno un **fatto**, nessuna euristica) + `checkNodeVersion()` (stampa il box `[NODE]` e **ritorna il livello**, non esce da sé, come `sessionSecurity`). **Avvisa e non blocca:** un Node sotto il floor è *non supportato*, non pericoloso. Montato in `index.js` subito dopo la rete di sicurezza e in coda a `scripts/depsSync.js` (quindi anche nel `postinstall`). npm avvisa già con `EBADENGINE` all'**installazione**; il caso che solo questo modulo coglie è il **boot**, perché il sito può girare con un Node diverso da quello con cui è stato installato (unit systemd con un `PATH` suo, container, `nvm`)
- `/core/processSafetyNet.js` - Rete di sicurezza a livello di processo: handler globali `uncaughtException`/`unhandledRejection` → box `[FATAL]` + chiusura ordinata (`installProcessSafetyNet()`, `warnFatalError()`); installata early in `index.js`
- `/scripts/lib/sessionKeyManager.js` - Tooling install-time per le chiavi di sessione: `generateSessionKeys()` + step interattivo del wizard `configureSessionKeys()`

### Sistema admin

- `/core/admin/adminConfig.json5` - Configurazione admin centrale
- `/core/admin/adminSystem.js` - Coordinatore admin
- `/core/admin/lib/configManager.js` - Caricamento e validazione config
- `/core/admin/lib/adminServicesManager.js` - Service discovery
- `/core/admin/lib/symlinkManager.js` - Gestore symlink
- `/core/admin/webPages/index.ejs` - Dashboard admin (menu dinamico)
- `/core/admin/webPages/systemSettings/` - UI impostazioni di sistema
- `/core/admin/webPages/usersManagment/` - Symlink → plugins/adminUsers/adminWebSections/usersManagment/

### Autenticazione e gestione utenti

- `/data/adminUsers/userAccount.json5` - Credenziali utente
- `/data/adminUsers/userRole.json5` - Definizioni dei ruoli
- `/plugins/adminUsers/main.js` - Logica di autenticazione
- `/plugins/adminUsers/adminWebSections/usersManagment/` - File UI gestione utenti
- `/plugins/adminUsers/adminWebSections/rolesManagment/` - File UI gestione ruoli

### File dei plugin

Ogni plugin documenta i propri file nel rispettivo `README.it.md`/`EXPLAIN.it.md` (vedi i puntatori nelle sezioni dei plugin sopra). Utility core trasversali: `core/patternMatcher.js` (pattern matching condiviso — **le regex sono ancorate**, `^(?:corpo)$`: descrivono il path intero, per cercare « dovunque » servono i `.*` espliciti; i wildcard sono compilati in un passaggio unico, `**`→`.*` e `*`→`[^/]+`), `core/servingRootResolver.js` (isolamento path), `core/editJson5.js` (modifica chirurgica di chiavi JSON5 — update-only; sostituisce un oggetto/array **per chiave** invece di rifare il blocco, quindi i commenti delle chiavi che non cambiano **sopravvivono**, e ciò che non è preservabile è dichiarato in `droppedComments`), `core/setJson5Key.js` (upsert di una chiave, anche annidata, preserva i commenti), `core/loadJson5.js`, `core/isAuthenticated.js` (definizione unica di « autenticato »: pretende flag **e** oggetto utente), `core/json5UpdateQueue.js` (leggi-modifica-scrivi serializzato per file + scrittura atomica), `core/safeConfigWrite.js` (`readRaw`/`backup` a rotazione/`writeAtomic`/`setAside`: sostituire un config senza perderlo — **garantisce** l'atomicità della singola scrittura e il recupero dal backup, **non** la serializzazione fra scrittori, che è `json5UpdateQueue`), `core/logger.js`, `core/escapeHtml.js`, `core/sessionSecurity.js`, `core/accessDeniedError.js`, `core/processSafetyNet.js`.

### Database

- `/data/<plugin>/dbApi/<plugin>.db` - spazio dati SQLite di un plugin (`dbPluginSpace`).
  Su PostgreSQL l'equivalente è uno **schema**, su MariaDB un **database**: non ci sono file.

## Debugging e troubleshooting

### Abilitare la modalità debug

In `ital8Config.json5`:
```json
{
  "debugMode": 1
}
```

### Verificare il caricamento dei plugin

I plugin loggano durante il caricamento, una riga ciascuno:
```
[<timestamp>] [INFO] [pluginSys] Plugin caricato: adminUsers
[<timestamp>] [INFO] [pluginSys] Plugin caricato: bootstrap
```

### Problemi comuni

Il log di avvio dice quasi sempre la causa: ogni controllo stampa un box con la sua sigla.

| Sintomo | Dove guardare |
|---|---|
| il CMS non parte | `[INIT]` (manca il wizard), `[SESSION]` (chiavi pubbliche), `[CONFIG]` (JSON5 non valido), `[RELOCATE]` (file di un plugin in due posti), `[FATAL]` (plugin essenziale non caricato); `middleware must be a function!` → `getMiddlewareToAdd()` |
| un plugin non si carica | `[PLUGINS]` (dipendenze, errore in `loadPlugin`), `[STORAGE]` (cartella non scrivibile), `active: 1` nel `pluginConfig.json5` **vivo** (`/data/<plugin>/`) |
| una rotta risponde 404 | `Rotta IGNORATA` nel log (vedi *Rotte API dei plugin*); superficie chiusa con `reserved stop` |
| un POST risponde 403 | `[csrfProtection] BLOCCATA`: manca il token CSRF |
| hook assenti dalla pagina | warning su `getHooksPage()`; il tema non chiama quella sezione |
| una regola non scatta | percorso scritto con il `globalPrefix`; `reloadRules()` non chiamata (`urlRedirect`) |
| una modifica al `.default` non ha effetto | il file letto è il **vivo**: `npm run cli -- reset <plugin>` (**azzera** le personalizzazioni), o una migrazione (`[SCHEMA]`, `[MIGRATE]`) |

### Debugging con VSCode

Configurazione di launch (`.vscode/launch.json`):
```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "type": "node",
      "request": "launch",
      "name": "Launch Program",
      "skipFiles": ["<node_internals>/**"],
      "program": "${workspaceFolder}/index.js",
      "restart": true,
      "runtimeExecutable": "nodemon",
      "console": "integratedTerminal"
    }
  ]
}
```

## Miglioramenti futuri

Direzioni ampie in [`docs/roadmap.it.md`](./docs/roadmap.it.md); i lavori **aperti e spuntabili** (punti rimandati dalle decisioni + debito emerso dagli interventi, ciascuno con la sua fonte) in [`TODO.md`](./TODO.md).

## Comandi di riferimento rapido

```bash
# Development
npm install                    # Install dependencies (+ postinstall: deps-sync)
npm run dev                    # Start with auto-reload (nodemon)
npm start                      # Start (node index.js)

# Production
npm ci --omit=dev              # Install production dependencies only, from the lockfile
npm start                      # Run application (node index.js)
pm2 start index.js             # Run with PM2 process manager

# CLI control plane — drives a RUNNING instance (see docs/cli-control-plane.it.md)
# NOTE: always keep the `--`; without it npm silently drops flags (--json, --theme, …)
npm run cli -- status          # pid, uptime, ports, admin/reserved/public state
npm run cli -- admin start     # enable the admin area  (rewrites enableAdmin + restarts)
npm run cli -- admin stop      # disable the admin area (rewrites enableAdmin + restarts)
npm run cli -- public stop     # public site in maintenance: 503 (no restart)
npm run cli -- public start    # public site back online  (no restart)
npm run cli -- reserved stop   # everything behind auth (login, admin panel): 404 (no restart)
npm run cli -- reserved start  # reserved surface reachable again (no restart)
npm run cli -- sentinel monitor # request filter: observe and log, apply nothing (no restart)
npm run cli -- sentinel stop   # request filter kill switch: engine not consulted (no restart)
npm run cli -- sentinel start  # request filter back to its configured behaviour (no restart)
npm run cli -- sentinel test /wp-login.php   # try a request against the live rules, and explain why
npm run cli -- idle            # may the machine reboot now? exit 0 = go, 1 = defer, 3 = nobody answered
npm run cli -- publicOnly on   # showcase layout: reserved stop + admin stop (restarts)
npm run cli -- publicOnly off  # back to the normal layout (restarts)
npm run cli -- reset <target>  # plugin/theme configs back to defaults (add --theme for themes)
npm run cli -- migrate <target> # apply pending config migrations (--dry-run, --theme, --confirm-manual)
npm run cli -- relocate <plugin> --keep data|plugin  # two different copies of a config: which one stays
npm run cli -- uninstall <plugin> # remove a plugin, its data stay in /data/<plugin>/ (CMS stopped)
npm run cli -- purge <plugin>  # remove a plugin AND its data (--list: data left without their plugin)

# Update / backup (terminal-driven; see docs/self-update.it.md)
npm run update                 # Self-update to the latest GitHub release (git)
npm run backup                 # Snapshot the install into backups/
npm run backup-list            # List snapshots
npm run backup-manager         # Manage snapshots (delete / prune)
npm run restore                # Restore from a snapshot (--latest | --name <n>)
npm run deps-sync              # Reconcile plugin/theme npm deps

# Database
# Access via pluginSys.getSharedObject('dbApi', '<yourPlugin>').openPluginSpace()
# Files: /data/<plugin>/dbApi/<plugin>.db   (SQLite; su PostgreSQL/MariaDB nessun file)
```

---

**Maintained By:** AI Assistant (based on codebase analysis)
**Standard documentazione:** ital8doc v1-1 → [`docs/ITAL8DOC-latest.md`](./docs/ITAL8DOC-latest.md)

**Changelog:** spostato in [`CHANGELOG.md`](./CHANGELOG.md).
