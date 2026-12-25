<!-- ital8doc v1-1 · tipo: guide · lang: it · rev: 2 · ref -->
> 🌐 Italian reference edition (always up to date). English `testing.md` is a stub until release.
# Testing — ital8cms

## Strategia di test

**Current Status:** Jest è installato e configurato. Sono presenti test unitari, test di integrazione e test di sicurezza.

### Test Esistenti

```
tests/
├── unit/
│   ├── bootstrapNavbar/              # 5 file, 187 test
│   │   ├── escapeHtml.test.js
│   │   ├── isActivePage.test.js
│   │   ├── isItemVisible.test.js
│   │   ├── configDir.test.js
│   │   └── rendering.test.js
│   ├── urlRedirect/                  # 3 file, 101 test
│   │   ├── configValidator.test.js
│   │   ├── redirectMatcher.test.js
│   │   └── hitCounter.test.js
│   ├── adminBootstrapNavbar/         # 3 file, 131 test
│   │   ├── navbarValidator.test.js
│   │   ├── navbarFileManager.test.js
│   │   └── navbarTemplates.test.js
│   ├── core/                         # 7 file, 172 test
│   │   ├── servingRootResolver.test.js
│   │   ├── escapeHtml.test.js
│   │   ├── loadJson5.test.js
│   │   ├── saveJson5.test.js
│   │   ├── pluginPagesSystem.test.js
│   │   ├── adminServicesManager.test.js
│   │   ├── configManager.test.js
│   │   └── symlinkManager.test.js
│   ├── xss/                          # 1 file, 172 test
│   │   └── serverSideSanitization.test.js
│   ├── pluginSys.test.js             # 16 test
│   ├── themeSys.test.js              # 36 test
│   ├── accessManager.test.js         # }
│   ├── patternMatcher.test.js        # } 130 test (adminAccessControl)
│   ├── ruleValidator.test.js         # }
│   ├── libAccess.test.js             # }
│   ├── openRedirect.test.js          # 35 test
│   └── logger.test.js                # 13 test
└── integration/                      # 5 file, 140 test
    ├── httpsDiagnostics.test.js
    ├── httpsServer.test.js
    ├── pluginLoading.test.js
    ├── globalPrefix.test.js
    ├── hideExtension.test.js
    └── wwwFilesystem.test.js
```

**Totale: 34 file, 1133 test**

### Eseguire i test

```bash
# Tutti i test
npx jest --config=tests/jest.config.js --verbose

# Solo unit test
npx jest --config=tests/jest.config.js tests/unit --verbose

# Solo test HTTPS (diagnostica)
npx jest --config=tests/jest.config.js tests/integration/httpsDiagnostics.test.js --verbose

# Watch mode (sviluppo)
npx jest --config=tests/jest.config.js --watch
```

> ⚠️ **Il `--config=tests/jest.config.js` non è opzionale, ed è una trappola
> silenziosa.** Il progetto non ha un `jest.config.js` nella radice: senza il
> flag, jest usa i propri default, quindi **non esegue `tests/globalSetup.js`** —
> che è il file che sostituisce le chiavi di sessione pubbliche con chiavi
> casuali vere. Senza quella sostituzione il gate `[SESSION]` fa **`exit 1`** su
> ogni server che i test di integrazione avviano, e con i default jest raccoglie
> anche gli spec Playwright di `tests/e2e/`, che non sono suoi.
>
> Il risultato non assomiglia a un errore di invocazione: **misurato, 155 test
> falliti in 17 suite**, con messaggi che parlano di porte, socket e timeout — e
> si finisce a cercare un difetto del codice che non esiste. Le righe qui sopra
> portavano il flag solo più in basso in questo documento: ora lo portano tutte.
> La via a prova di errore resta `npm test`, che lo passa da sé.

### Test di Integrazione HTTPS: httpsDiagnostics.test.js

**File:** `/tests/integration/httpsDiagnostics.test.js`

Il test diagnostico HTTPS è organizzato in 4 fasi indipendenti, ognuna con messaggi di errore actionable. Utile per diagnosticare problemi TLS su qualsiasi installazione.

**Auto-generazione certificati (`ensureTestCertificates()`):**

Il test include un `beforeAll()` globale che, se i file cert/key configurati in `ital8Config.json5` non esistono, li genera automaticamente con `openssl` (incluso SAN per `localhost` e `127.0.0.1`). **Non sovrascrive certificati già presenti.** Se `openssl` non è disponibile nel PATH, mostra istruzioni di installazione per distro.

```
tests/integration/httpsDiagnostics.test.js
│
├── beforeAll: ensureTestCertificates()   ← genera cert se mancanti
│
├── Fase 1 — Pre-flight certificati       (nessun server avviato)
│   • file cert/key esistono e leggibili
│   • PEM parseable come X.509
│   • certificato non scaduto (+ warning se < 7 giorni)
│   • coppia cert/key coerente (stessa chiave pubblica)
│   • SAN include "localhost" o "127.0.0.1" (warning se assente)
│   • diagnostica completa (output informativo)
│
├── Fase 2 — Disponibilità porte          (nessun server avviato)
│   • porta HTTP libera
│   • porta HTTPS libera
│   • porte HTTP e HTTPS diverse
│
├── Fase 3 — TLS isolato                  (server Node.js minimale, senza Koa)
│   • https.createServer() con i cert configurati
│   • handshake TLS completato (rejectUnauthorized: false)
│   • versione TLS e cipher suite (informativo)
│   • comportamento browser-like (rejectUnauthorized: true, informativo)
│
└── Fase 4 — Server completo              (spawn node index.js)
    • porte di test: HTTP 19100, HTTPS 19443 (no conflitti con prod)
    • config temporanea iniettata senza modificare ital8Config.json5 permanentemente
    • server parte senza crash (log di avvio HTTPS ricevuto)
    • log NON contiene errori di caricamento certificati
    • HTTPS risponde su 127.0.0.1:19443
    • HTTP risponde su 127.0.0.1:19100
    • comportamento AutoRedirect verificato (301 o parallelo)
    • riepilogo configurazione finale (informativo)
```

**Porte riservate per i test:**

| Porta | Contesto | Uso |
|-------|----------|-----|
| `19100` | Jest — httpsDiagnostics Fase 4 | HTTP di test (evita conflitti con porta 3000 di produzione) |
| `19200` | Jest — httpsDiagnostics Fase 3 | TLS isolato |
| `19300` | Playwright — globalPrefix E2E | HTTP per test con `globalPrefix` non vuoto |
| `19400` | Playwright — E2E standard | HTTP per test E2E standard (porta dedicata, non collide con server di sviluppo) |
| `19443` | Jest — httpsDiagnostics Fase 4 | HTTPS di test (evita conflitti con porta 3443 di produzione) |

### Isolamento Test E2E dalla directory www/ di produzione

**REGOLA CRITICA:** I test E2E **NON devono mai dipendere** dai file presenti nella directory `/www/` di produzione. Tutti i file necessari ai test devono essere nella directory dedicata `/tests/www/`.

**Motivazione:**
- ✅ La directory `/www/` è l'area di lavoro del developer in produzione — può cambiare liberamente
- ✅ I test non si rompono quando l'utente modifica/aggiunge/rimuove pagine dal sito
- ✅ I file di test sono controllati e prevedibili
- ✅ Isolamento completo tra ambiente di test e ambiente di produzione

**Architettura:**

```
tests/www/                    ← Directory www dedicata ai test
├── index.ejs                 ← Homepage di test
├── hello_word.ejs            ← Pagina di test
├── i18n-test.ejs             ← Test internazionalizzazione
├── prova_thema.ejs           ← Test tema
├── navbar.main.json5         ← Configurazione navbar di test
├── navbarExamples/           ← Esempi navbar
├── reserved/                 ← Area protetta (richiede login)
│   └── index.ejs
├── private/                  ← Area privata (richiede login)
│   └── index.ejs
└── lib/                      ← Area libreria (richiede login)
    └── index.ejs
```

**Come funziona l'isolamento completo:**

Il `globalSetup.js` sovrascrive `ital8Config.json5` **prima** dell'avvio del server di test, applicando 4 override:

```javascript
const { TEST_WWW_PATH, E2E_TEST_HTTP_PORT } = require('./testConstants');

// In globalSetup.js — override COMPLETO della config per i test E2E
configData.wwwPath = TEST_WWW_PATH;              // '/tests/www' (isolamento da /www/)
configData.httpPort = E2E_TEST_HTTP_PORT;         // 19400 (evita conflitti con server dev su 3000)
configData.activeTheme = 'themeForTesting';       // Tema di test dedicato
configData.adminActiveTheme = 'themeForTestingAdmin';
configData.https.enabled = false;                 // HTTPS disabilitato (test verificano routing, non TLS)
```

**Perché la porta dedicata (19400) è fondamentale:**

La directory `/www/` del repo è **vuota per progetto** — `.gitignore` esclude `/www/*` tranne `.gitkeep`, e nessun file indice viene committato — mentre `/tests/www/` contiene il suo `index.ejs`. Se il server E2E riutilizzasse un server di sviluppo già attivo sulla porta 3000 (che usa `/www/`), i test homepage fallirebbero con:
- `GET /` → **404** (nessun `index.ejs` da servire; con `dirListing.wwwPath` a `false` non c'è nemmeno l'elenco della directory)
- `GET /index.ejs` → 404

La porta dedicata 19400 + `reuseExistingServer: false` in `playwright.config.js` garantiscono che il server E2E parta sempre con la config di test modificata.

**Il flusso completo:**

```
npm test
  ├─ jest (unit + integration) — usa ital8Config.json5 originale
  │   ├─ tests/preparePluginData.js porta i file vivi in /data/<plugin>/ (come farebbe il boot)
  │   └─ tests/setup.js ripristina config a versione git tra i test
  │
  └─ npx playwright test (E2E)
       ├─ 1. globalSetup.js:
       │     ├─ Backup ital8Config.json5 → .test-bak
       │     ├─ Override: wwwPath, httpPort, themes, HTTPS off
       │     ├─ Backup userAccount.json5 → .test-bak
       │     └─ Aggiunta 4 utenti di test
       │
       ├─ 2. Server avviato: node index.js (porta 19400, www di test)
       │
       ├─ 3. Test E2E eseguiti su http://localhost:19400
       │
       └─ 4. globalTeardown.js:
             ├─ Ripristino ital8Config.json5 da backup
             └─ Ripristino userAccount.json5 da backup
```

Il `globalPrefixSetup.js` applica gli stessi override (compreso `wwwPath = TEST_WWW_PATH`) più `globalPrefix` e `httpPort = 19300`.

**Costanti centralizzate in `testConstants.js`:**

```javascript
const TEST_WWW_PATH = '/tests/www';    // Directory www di test
const E2E_TEST_HTTP_PORT = 19400;                // Porta HTTP dedicata E2E
```

**Quando aggiungere nuovi file a tests/www/:**

Se un nuovo test E2E necessita di una pagina web specifica:
1. Creare il file EJS in `tests/www/` (NON in `/www/`)
2. Aggiornare questa documentazione se la struttura cambia significativamente
3. Verificare che il file segua le convenzioni dei template (inclusione dei partial del tema, ecc.)

**Quando NON servono file in tests/www/:**

I seguenti path sono serviti da altre directory e NON necessitano di file nella www di test:
- `/api/*` → serviti dai route handler dei plugin
- `/admin/*` → serviti da `core/admin/webPages/`
- `/pluginPages/*` → serviti da `plugins/{pluginName}/webPages/`
- `/public-theme-resources/*` → serviti dalla directory del tema
- `/admin-theme-resources/*` → serviti dalla directory del tema admin

### Aggiungere Nuovi Test

**Unit test per un nuovo plugin:**
```
tests/unit/myPlugin/
└── myFeature.test.js
```

**Convenzioni:**
- Unit test: testano funzioni pure esportate dal modulo (`module.exports`)
- Integration test: testano comportamento end-to-end (spawn server, richieste HTTP reali)
- E2E test: usano Playwright, serviti dalla directory `tests/www/` (MAI dalla `/www/` di produzione)
- Ogni test deve essere indipendente e non modificare file permanentemente

## Eseguire gli e2e su NixOS

Su NixOS gli e2e Playwright **non partono** con la configurazione di serie, e il
messaggio non aiuta:

```
browserType.launch: Executable doesn't exist at
  /nix/store/…-playwright-browsers/chromium_headless_shell-1234/…
```

Non è un browser mancante: è un **puntatore che non combacia**. Playwright 1.6x
per le run headless cerca il binario *headless shell* alla build `1234`; il
pacchetto `playwright-browsers` di nixpkgs fornisce il chromium **completo** alla
build `1217`. Il browser c'è, con un altro nome e un'altra build. (Il
disallineamento non dipende dall'ultimo aggiornamento: misurato, anche
`@playwright/test` 1.62.1 chiedeva già la `1234`.)

**Non installare i browser con `npx playwright install`:** su NixOS scarica
binari con l'interprete ELF standard, che non partono — è esattamente il motivo
per cui nixpkgs confeziona `playwright-browsers`.

La soluzione è una variabile, non un pacchetto. Entrambe le config Playwright
onorano `PW_EXECUTABLE_PATH`:

```bash
PW_EXECUTABLE_PATH=/run/current-system/sw/bin/chromium \
  npx playwright test --config=tests/playwright.config.js
```

Verificati entrambi i binari presenti sul sistema:

| Eseguibile | Versione |
|---|---|
| `/run/current-system/sw/bin/chromium` | 158.0.8127.36 |
| `…-playwright-browsers/chromium-1217/chrome-linux64/chrome` | 147.0.7727.15 |

Il binario di `playwright-browsers` funziona anche **fuori** da `nix-shell`
(misurato: 95 e2e verdi, 1 skipped), perché è un eseguibile costruito da nix e
trova le proprie librerie da sé, senza l'ambiente FHS:

```bash
PW_EXECUTABLE_PATH=$PLAYWRIGHT_BROWSERS_PATH/chromium-1217/chrome-linux64/chrome \
  npx playwright test --config=tests/playwright.config.js
```

La CI non è interessata: il workflow installa i browser da sé, e senza la
variabile la risoluzione resta quella standard di Playwright.

### `npm test` non interattivo: la trappola di `nix-shell --run`

`npm test` su una macchina con Nix si ferma prima, perché
`scripts/checkNixShell.js` pretende di essere dentro `nix-shell`. Da terminale si
entra nella shell e si lancia `npm test`; **da script, da CI o da un agente** la
forma corretta è pipare il comando nello stdin:

```bash
echo 'PW_EXECUTABLE_PATH=$(echo $PLAYWRIGHT_BROWSERS_PATH/chromium-*/chrome-linux64/chrome) npm test' | nix-shell
```

Verificata: jest + e2e verdi, gate soddisfatto (`IN_NIX_SHELL=impure`). Il glob
`chromium-*` evita di inchiodare la riga alla build che nixpkgs pinna oggi.

Servono **entrambe** le parti, e ciascuna da sola non basta:

| Manca… | Esito misurato |
|---|---|
| la pipe (si usa `--run`) | il comando **non viene eseguito**: exit 0 e nessun output |
| `PW_EXECUTABLE_PATH` | **80 e2e su 96 falliscono** — `Executable doesn't exist at …/chromium_headless_shell-1255/…` |

Essere dentro `nix-shell` **non** risolve il disallineamento delle build: la shell
porta le librerie di sistema, non il browser alla revisione che Playwright cerca.

⚠️ **`nix-shell --run 'npm test'` NON esegue il comando.** Lo `shell.nix` del
progetto è un `buildFHSEnv`, il cui `runScript` è `bash`: `--run` viene ignorato e
parte una bash interattiva. Le due conseguenze, entrambe misurate:

| Invocazione | Esito reale |
|---|---|
| `nix-shell --run 'echo CIAO' < /dev/null` | **nessun output, exit 0** — sembra riuscito |
| `nix-shell --run 'npm test'` con stdin aperto | **resta appeso** in attesa di input, indefinitamente |

Il primo caso è il più costoso: un `exit 0` silenzioso si legge come « i test sono
passati ». È già stato pagato una volta — dieci minuti di attesa su un comando che
non aveva avviato niente.

Fuori dalla shell si possono comunque lanciare direttamente
`npx jest --config=tests/jest.config.js` e `npx playwright test` (con
`PW_EXECUTABLE_PATH`, vedi sopra), scavalcando il gate.

---

## Convenzioni di test per plugin e temi

### Panoramica

Oltre ai test del core in `/tests/`, **ogni plugin e ogni tema può dichiarare i propri test** in una cartella dedicata. Jest li rileva automaticamente e li esegue come parte della suite complessiva.

**Principi:**
- ✅ **Co-locazione:** i test stanno vicino al codice che testano, nella stessa directory del plugin/tema
- ✅ **Zero configurazione:** basta creare la cartella `tests/` — Jest la trova automaticamente via pattern globale
- ✅ **Filtraggio plugin inattivi:** i test di plugin con `active: 0` vengono esclusi automaticamente
- ✅ **Helper condivisi:** mock factories e utilities in `/core/testHelpers/` per evitare duplicazione
- ✅ **Isolamento filesystem:** i test che scrivono su disco usano `createPluginSandbox()` (mai nella cartella reale del plugin)

### Struttura delle directory

```
plugins/myPlugin/
├── main.js
├── pluginConfig.default.json5
├── pluginDescription.json5
└── tests/                     # ⭐ scoperta automatica da Jest
    ├── unit/                  # test di funzioni pure esportate
    │   └── feature.test.js
    ├── integration/           # test end-to-end (opzionale)
    │   └── lifecycle.test.js
    └── fixtures/              # fixtures locali del plugin
        └── sampleConfig.json5
```

Stessa struttura per i temi in `themes/myTheme/tests/`.

#### La suite di integrità dei temi

Ogni tema ha `tests/themeIntegrity.test.js`: **tre righe** che delegano alla suite
condivisa in `core/testHelpers/themeIntegrity.js`.

```javascript
const { describeThemeIntegrity } = require('../../../core/testHelpers/themeIntegrity');

describeThemeIntegrity(__dirname);
```

Il file **non nomina il tema**: nome e radice si ricavano da `__dirname`, così
rinominare la cartella non lascia un test che ne valida un altro.

**Perché il file sta nel tema ma le asserzioni no.** Il modello del progetto è
self-contained — un tema clonato da un repo porta con sé il proprio test, e
`npm run test:themes` lo trova con il pattern `themes/[^/]+/tests/`. Ma il contratto
che i temi devono soddisfare è **uno solo**: copiarlo in ogni tema significherebbe
tanti punti da aggiornare quanti sono i temi, e altrettante occasioni di
dimenticarne uno. Un tema clonato in un'altra installazione funziona lo stesso,
perché `core/testHelpers/` fa parte del CMS come `loadJson5`.

**Cosa verifica, oltre a ciò che `themeSys` già copre.** Non ri-testa il validatore
(quello ha i suoi unit test): lo **applica ai temi veri**, e aggiunge i due punti
che il validatore non guarda.

| Verifica | Perché non bastava `validateThemeContent()` |
|---|---|
| Struttura e hook richiesti | — (è il validatore, applicato al tema vero) |
| Include risolvibili in **ogni** `.ejs` | Il validatore parte dai **sei partial noti**: `templates/` e `pluginsEndpointsMarkup/` non vengono mai raggiunti — 17 file su 54 nel repo. Un include rotto là dentro è un 500 alla prima richiesta di quella pagina |
| Target di `getThemePartPath()` | Path **calcolato** a runtime: il risolutore generico lo classifica « non risolvibile » e passa oltre. È però l'idioma canonico del progetto, e sui sette temi vale 42 chiamate |
| Target di `getThemeResourceUrl()` | Una risorsa assente non rompe il render: dà un **404 su ogni pagina** servita dal tema — il tipo di difetto che sopravvive a lungo perché « la pagina funziona » |
| Coppia `.default`/vivo del descrittore | `schemaVersion` intero e prima chiave, `isInstalled` assente dal `.default`, `isAdminTheme` non alla deriva fra i due |
| Coerenza con `ital8Config.json5` | Il tema admin attivo deve dichiarare `isAdminTheme: true`; quello pubblico no |

`wwwCustomPath` è verificato come **implicazione a senso unico**: col flag acceso la
cartella `www/` del tema deve esistere (è l'unica radice servita, e dichiararlo
senza averla significa 404 su tutto il sito); col flag spento un `www/` nel tema è
inerte — `getWwwPath()` lo ignora — e non viene vietato.

Creando un tema nuovo, lo scaffolding della skill `ital8cms-theme-creator` genera
il file: saltarlo è il modo in cui un tema esce silenziosamente dalla copertura.

### Nomi dei file

- Test: `*.test.js` o `*.spec.js` (match Jest standard)
- Fixtures: qualsiasi nome, tipicamente `.json5` per coerenza con il resto del progetto

### Helper di test condivisi (`/core/testHelpers/`)

Gli helper condivisi sono disponibili come modulo importabile. Tutti gli export sono accessibili via l'entry point `index.js`:

```javascript
const {
  createCtxMock,
  createPluginSysMock,
  createThemeSysMock,
  createAdminSystemMock,
  runRoute,
  runMiddleware,
  runPageHook,
  validateRoute,
  loadFixture,
  createPluginSandbox
} = require('../../../core/testHelpers');
```

**Path relativo** da un file `plugins/myPlugin/tests/unit/foo.test.js`: `../../../core/testHelpers`.

> `themeIntegrity.js` è l'unico helper **fuori** dal barrel `index.js`, e si importa
> per path diretto. Il barrel fa lo spread di tutti i moduli che elenca: includerlo
> farebbe caricare `themeSys` e `ejsIncludeResolver` a ogni test che usa un
> qualsiasi mock, senza che nessuno di quei test li usi.

#### Factory di mock

| Factory | Scopo | Parametri principali |
|---------|-------|----------------------|
| `createCtxMock(options)` | Mock del context Koa | `method`, `path`, `query`, `body`, `session`, `headers`, `state` |
| `createPluginSysMock(options)` | Mock del PluginSys | `sharedObjects`, `plugins`, `hookReturns`, `themeSys`, `globalFunctions` |
| `createThemeSysMock(options)` | Mock del ThemeSys wrapper | `publicTheme`, `adminTheme`, `customizations`, `getThemePartPath` |
| `createAdminSystemMock(options)` | Mock dell'AdminSystem | `ui`, `menuSections`, `services`, `endpoints` |

Tutti i metodi restituiti sono `jest.fn()` — permettono asserzioni come `expect(mock.hookPage).toHaveBeenCalledWith(...)`.

#### Runner

| Runner | Scopo |
|--------|-------|
| `runRoute(route, ctx)` | Valida struttura rotta (method, path, access, handler) ed esegue handler |
| `runMiddleware(middleware, ctx, next?)` | Esegue un middleware; se `next` omesso viene creato come `jest.fn()` |
| `runPageHook(plugin, section, passData, pluginSys?, pathPluginFolder?)` | Esegue `getHooksPage()` del plugin per una sezione |
| `validateRoute(route)` | Ritorna array di problemi senza eseguire l'handler |

#### Utility

| Utility | Scopo |
|---------|-------|
| `loadFixture(name)` | Carica una fixture JSON5 da `/core/testHelpers/fixtures/` (condivisa tra più plugin) |
| `createPluginSandbox(pluginName, options)` | Crea dir temporanea in `os.tmpdir()` con scaffolding plugin |

### Cosa entra nella misura di coverage (e perché i temi ci sono)

`collectCoverageFrom` copre `core/`, `plugins/`, `scripts/`, `bin/`, `index.js` e —
**da v3.23.0** — `themes/**/*.js`. I plugin **disattivati** restano esclusi: sono già
fuori dalla discovery dei test, e misurarne il codice gonfierebbe il denominatore
con righe che la suite non ha il permesso di eseguire.

**Perché i temi sono entrati.** Sono 6 file, 395 righe. Finché erano fuori dallo
scope non risultavano « scoperti »: erano **invisibili** — non comparivano come 0%,
non comparivano affatto. Cinque sono cablaggio del DOM (menu mobile, smooth scroll,
back-to-top) che un test unitario non verifica meglio di una lettura, ed entrano a
0% dichiarandolo. Il sesto è
`themes/defaultAdminTheme/themeResources/js/escapeHtml.js`, cioè il **livello 2
della difesa XSS** del pannello admin: una protezione di sicurezza che non era né
testata né contata.

**Il costo, misurato** con una run completa prima e dopo:

| | senza temi | con i temi | delta |
|---|---|---|---|
| statements | 52,57 | 52,25 | −0,32 |
| branches | 51,59 | 51,38 | −0,21 |
| functions | 48,02 | 47,50 | −0,52 |
| lines | 53,30 | 52,95 | −0,35 |

Tutte e quattro restano **sopra la soglia** (51 / 50 / 46 / 51) con margini fra
+1,25 e +1,95: la soglia **non** è stata abbassata. Parte del costo è già rientrata
col test di `escapeHtml.js`, che da solo ha riportato `functions` da 47,42 a 47,50.

> **La regola generale.** Escludere codice dalla misura per non far scendere la
> percentuale è come calcolare una media scolastica saltando le materie andate
> male: il numero sale, la situazione no. Si esclude solo ciò che la suite **non ha
> il permesso** di eseguire (i plugin disattivati), non ciò che semplicemente non è
> ancora testato.

### JS client-side della GUI admin: il guard `typeof module`

Il JavaScript delle sezioni admin gira nel browser, e jest lo esegue con
`testEnvironment: 'node'`: senza un DOM, quei file non si possono nemmeno
`require()`. Sono **~4.750 righe su 15 file**, storicamente all'1,9% di copertura.

**La scelta del progetto è la terza via**: né `jsdom` (una seconda toolchain e un
ambiente diverso da quello reale) né e2e per tutto (lento, e verifica il giro
completo quando spesso serve una funzione sola). Si esporta la **logica pura** con
un guard che in browser non esiste:

```javascript
(function () {
  'use strict';

  function formatDuration(sec) { /* … pura … */ }

  // ── Esportazione per i test ─────────────────────────────────────────────
  // In browser `module` non esiste e questo ramo non gira.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { formatDuration };
  }

  // Sotto Node non c'è un `document` da agganciare: il file viene richiesto
  // solo per le funzioni pure qui sopra.
  if (typeof document === 'undefined') return;

  document.addEventListener('DOMContentLoaded', function () { /* … DOM … */ });
}());
```

**Servono entrambi i guard.** Il primo esporta; il secondo impedisce che il
`require()` esploda sull'aggancio dei listener — ed è quello che si dimentica.

#### Quando applicarlo, e quando no

Il pattern **non va applicato a tutti i file**: su uno fatto di soli gestori di
eventi non guadagna niente e aggiunge rumore. Vale la pena dove c'è logica che
può sbagliare **in silenzio**:

| Applicalo se la funzione… | Esempio reale |
|---|---|
| trasforma dati avanti e indietro | `rule-form.js` → `anyOrListToSelection`/`selectionToAnyOrList` (avevano **perso dati due volte**) |
| formatta un valore su cui si decide | `rateLimiter-admin.js` → `formatDuration` (se un blocco è ancora attivo) |
| costruisce HTML da dati del server | `tierBadge`/`eventBadge` — il loro escaping è **superficie XSS** |
| è pura e ha casi limite | `esc()`, i parser, i validatori client |

Non applicarlo a: gestori di eventi, funzioni che leggono il DOM, funzioni che
dipendono da stato mutabile di modulo (renderle pure è un refactor del codice di
produzione, e va deciso a parte).

#### Stato dell'adozione

| Plugin / file | Righe | Esporta |
|---|---|---|
| `adminSentinel/rule-form.js` | 528 | ✅ 7 funzioni (mappature del form) |
| `adminSentinel/sentinel-i18n.js` | 43 | ✅ `snT` |
| `adminRateLimiter/rateLimiter-admin.js` | 244 | ✅ `esc`, `formatDuration`, `formatTime`, `tierBadge`, `eventBadge` |
| `themes/defaultAdminTheme/escapeHtml.js` | 20 | ✅ `escapeHtml` — livello 2 della difesa XSS |
| `adminMedia/media.js` | 754 | ⬜ vedi nota |
| `adminBootstrapNavbar/editor.js` | 709 | ⬜ `generateLabelFromFileName` è puro |
| `adminAnalytics/settings.js` | 557 | ⬜ `formToData`/`dataToForm`: è il giro che in `sentinel` aveva perso dati |
| `adminSentinel/sentinel-admin.js` | 528 | ⬜ |
| `adminAnalytics/analytics.js` | 434 | ⬜ |
| `adminSentinel/rules-editor.js` | 209 | ⬜ |
| `adminCsrfProtection/csrf-admin.js` | 181 | ⬜ |
| `adminSentinel/tester.js` | 165 | ⬜ |
| `adminCsrfProtection/settings-editor.js` | 125 | ⬜ |
| `adminRateLimiter/settings-editor.js` | 123 | ⬜ |
| `adminRateLimiter/rules-editor.js` | 94 | ⬜ |
| `adminSeo/editor.js` | 58 | ⬜ |

#### Prima di applicarlo: il file si carica sotto Node?

È la verifica che decide se il lavoro è di due righe o di un refactor:

```bash
node -e "require('/percorso/assoluto/del/file.js')"
```

**Misurato** su tre dei file ancora da fare: `adminBootstrapNavbar/editor.js`,
`adminAnalytics/settings.js` e `adminSeo/editor.js` **caricano puliti** — per loro
il pattern è davvero solo i due guard più il test.

> **Il tetto sulle branch di un file dual-mode è 75%, non 100%.** I due guard
> (`typeof module`, `typeof window`) hanno due rami ciascuno, e per definizione
> **solo uno gira per ambiente**: sotto Node il ramo Node, in browser quello
> browser. `escapeHtml.js` del tema è a 100% su statements, functions e lines, e a
> 75% sulle branch proprio per questo — non è una lacuna da inseguire.

`adminMedia/media.js` **no**, ed è l'eccezione da conoscere: il suo
`const state = { itemsPerPage: ITEMS_PER_PAGE }` a livello di modulo legge una
**variabile iniettata dall'EJS**, che sotto Node non esiste, quindi il `require()`
lancia `ReferenceError: ITEMS_PER_PAGE is not defined` prima ancora di arrivare
all'export. Va prima reso indipendente dalle globali iniettate — che è un refactor
del codice di produzione, quindi una scelta a sé.

### Isolamento del filesystem (`createPluginSandbox`)

**REGOLA CRITICA:** i test **NON devono mai scrivere** nelle cartelle reali del plugin, né in quella del codice né in `/data/<plugin>/`. Questo contaminerebbe l'ambiente di sviluppo e rompererebbe il determinismo dei test.

Usare sempre `createPluginSandbox()` per operazioni su filesystem:

```javascript
const { createPluginSandbox } = require('../../../core/testHelpers');

describe('myPlugin file operations', () => {
  let sandbox;

  beforeEach(() => {
    sandbox = createPluginSandbox('myPlugin', {
      pluginConfig: { custom: { setting: 'value' } },
      withPluginPages: true,
      withAdminSections: ['mySection']
    });
  });

  afterEach(() => {
    sandbox.cleanup();
  });

  test('writes data file', () => {
    sandbox.writeJson5('data.json5', { items: [1, 2, 3] });
    expect(sandbox.exists('data.json5')).toBe(true);
    const content = sandbox.readFile('data.json5');
    expect(content).toContain('items');
  });
});
```

**API del sandbox:**
- `sandbox.path` — path assoluto della directory plugin isolata
- `sandbox.pluginConfigPath`, `sandbox.pluginDescriptionPath` — path ai file generati. Il
  descrittore vivo sta nella cartella del sandbox, quindi `getPluginDataFolder(sandbox.path)`
  risponde quella: codice e file vivi insieme, per comodità del test
- `sandbox.writeFile(relativePath, content)` — scrive file arbitrario
- `sandbox.writeJson5(relativePath, obj)` — scrive file JSON5 con header standard
- `sandbox.readFile(relativePath)` / `sandbox.exists(relativePath)`
- `sandbox.cleanup()` — **sempre** in `afterEach` / `afterAll`

### Un sito intero, usa e getta (`tests/integration/trialSite.js`)

Certe domande non hanno risposta in un test di una funzione: dove finiscono i file di un
sito che gira davvero? chi li cerca ancora nel posto sbagliato? Per queste c'è un sito di
prova: `createTrialSite()` lo costruisce in una cartella temporanea dai file del repository
(`git ls-files`, quindi mai con i file vivi di chi lancia i test), ci crea un utente col
wizard, lo avvia, e lo **usa**: login, tutte le rotte GET, tutte le pagine, i salvataggi
delle GUI. Alle altre rotte che scrivono **bussa** con una richiesta vuota
(`knockEverywhere`): quasi tutte la rifiutano, nessuna deve rispondere 5xx.

Con `record: true` il server parte con `pluginFileRecorder.js` precaricato, che annota ogni
accesso a qualcosa dentro `plugins/` che non è codice, e ogni plugin che apre un file di un
altro in `/data`, con la catena di chi l'ha chiesto. È il presidio dello standard `/data/<plugin>/`: una lettura rimasta indietro non trova
nulla, ripiega su un valore di default e tace — solo osservandola la si vede.

| Test | Cosa verifica |
|---|---|
| `tests/integration/configEditors.test.js` | gli editor dei pannelli quando qualcosa non va: file rotto o assente, valori che non sono una configurazione, impostazioni non applicabili, salvataggi insieme |
| `tests/e2e/unreadableConfig.spec.js` | le stesse pagine nel browser: dicono l'errore, e non offrono di salvare ciò che non hanno letto |
| `tests/integration/pluginSkillTemplates.test.js` | i plugin che scrive la skill `ital8cms-plugin-creator`, generati dai suoi modelli, funzionano e tengono i loro file in `/data` |
| `tests/integration/pluginDataFolder.test.js` | sito nuovo: nessuno scrive, legge o cerca dati in `plugins/`, e nessun plugin apre i file di un altro |
| `tests/integration/pluginRelocation.test.js` | sito vecchio: i file si spostano, gli utenti entrano, nulla si perde |
| `tests/integration/updateSystem/wayBack.test.js` | ritorno a una versione che non conosce `/data` |

### Comandi npm

Oltre a `npm test` che esegue tutto, sono disponibili script per filtrare per scope:

```bash
# Tutto: core + plugin + temi (quelli attivi)
npm test

# Solo core del progetto (tests/unit/ e tests/integration/)
npm run test:core

# Solo un plugin specifico
npm run test:plugin --plugin=bootstrapNavbar

# Solo i temi (7 suite, 98 test — la suite di integrità di ogni tema)
npm run test:themes
```

**Nota:** `test:plugin` richiede il flag `--plugin=<nomePlugin>`. Il wrapper (`scripts/testRunner.js`) controlla che il plugin esista e emette un warning se la cartella `tests/` è assente.

### Contratto di qualità (consigliato, Fase 1)

In Fase 1 il contratto è **descrittivo**. Un plugin "ben testato" dovrebbe avere:
- Un test unitario per ogni metodo pubblico esportato da `main.js` (`loadPlugin`, `getRouteArray`, `getHooksPage`, ecc.)
- Un test per ogni rotta dichiarata in `getRouteArray()`, incluso il rispetto del contratto `access` (`requiresAuth`, `allowedRoles`)
- Validazione della struttura di `pluginConfig.json5` e `pluginDescription.json5`
- Coverage dei lifecycle hooks (`installPlugin`, `uninstallPlugin`, `upgradePlugin` se implementati)

Per i temi:
- Presenza dei partial richiesti (`head`, `header`, `nav`, `main`, `aside`, `footer`)
- Validità sintattica dei file `.ejs` (parse-only)
- Validazione di `themeConfig.json5`
- Correttezza delle chiamate a `pluginSys.hookPage()`

**Fase 2 (futura):** il contratto diventerà **prescrittivo** con uno scanner al boot del server in `pluginSys` che verifica automaticamente la presenza dei test minimi e emette warning (o fatal error se `testingStrictMode: true`). Vedi sezione "Future Improvements".

### Esempio di riferimento: bootstrapNavbar

Il plugin `bootstrapNavbar` è stato migrato alla nuova convenzione ed è l'**esempio ufficiale** da consultare:

```
plugins/bootstrapNavbar/tests/unit/
├── escapeHtml.test.js      # test funzione pura XSS sanitization
├── isActivePage.test.js    # test detection pagina attiva
├── isItemVisible.test.js   # test filtri visibilità auth/role
├── configDir.test.js       # test risoluzione configDir
└── rendering.test.js       # test pipeline completa di rendering
```

**5 file di test, 187 test, 100% pass rate.**

Eseguibile con: `npm run test:plugin --plugin=bootstrapNavbar`

### Come Jest filtra i plugin/temi inattivi

Il file `tests/jest.config.js` legge all'avvio tutti i `pluginConfig.json5` (in `/data/<plugin>/`) e `themeConfig.json5`, e aggiunge dinamicamente a `testPathIgnorePatterns` i path dei plugin/temi con `active: 0`. Disattivando un plugin nel config, i suoi test vengono saltati automaticamente senza modifiche al codice.

### File di riferimento

| File | Scopo |
|------|-------|
| `/core/testHelpers/index.js` | Entry point, re-export di tutti gli helper |
| `/core/testHelpers/pluginSysMock.js` | Factory `createPluginSysMock` |
| `/core/testHelpers/ctxMock.js` | Factory `createCtxMock` |
| `/core/testHelpers/themeSysMock.js` | Factory `createThemeSysMock` |
| `/core/testHelpers/adminSystemMock.js` | Factory `createAdminSystemMock` |
| `/core/testHelpers/routeRunner.js` | `runRoute`, `validateRoute` |
| `/core/testHelpers/middlewareRunner.js` | `runMiddleware` |
| `/core/testHelpers/hooksPageRunner.js` | `runPageHook` |
| `/core/testHelpers/fixtureLoader.js` | `loadFixture` per fixtures condivise |
| `/core/testHelpers/pluginSandbox.js` | `createPluginSandbox` per isolamento FS |
| `/scripts/testRunner.js` | Wrapper per `test:core`, `test:plugin`, `test:themes` |
| `/tests/jest.config.js` | Config Jest con filtro plugin/temi inattivi |

