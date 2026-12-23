<!-- ital8doc v1-1 · tipo: reference · lang: it -->
# TODO — ital8cms

Lavori **aperti e rimandati**, raccolti dai registri di decisione (`docs/decisions/`),
dalla roadmap e dal debito emerso durante gli interventi. Ogni voce indica la
**fonte**, così è sempre ricostruibile il perché.

Distinzione con gli altri due registri:

| File | Cosa contiene |
|---|---|
| **`TODO.md`** (questo) | lavori aperti e spuntabili, con la loro origine |
| [`docs/roadmap.it.md`](./docs/roadmap.it.md) | direzioni ampie, non impegni di rilascio |
| [`CHANGELOG.md`](./CHANGELOG.md) | ciò che è già stato fatto |

---

## Indice

0. [Decisioni in attesa del maintainer](#decisioni-in-attesa-del-maintainer)
1. [Migrazione dei config](#1-migrazione-dei-config)
2. [Ciclo di vita dei config](#2-ciclo-di-vita-dei-config)
3. [Installazione di pacchetti da repo Git](#3-installazione-di-pacchetti-da-repo-git)
4. [Documentazione e scaffolding](#4-documentazione-e-scaffolding)
5. [Testing](#5-testing)
6. [Sicurezza](#6-sicurezza)
7. [Dipendenze](#7-dipendenze)
8. [Direzioni ampie](#8-direzioni-ampie)
9. [Zone dello spazio URL e segnaposti di percorso](#9-zone-dello-spazio-url-e-segnaposti-di-percorso)

---

## Decisioni in attesa del maintainer

Punti in cui il lavoro è **fermo per scelta, non per mancanza di tempo**: ognuno ha
più uscite difendibili e cambia comportamento o convenzioni, quindi la decisione
spetta al maintainer. Chi riprende in mano il progetto può partire da qui.

Le voci con un rimando hanno la trattazione completa nella sezione indicata; quelle
senza rimando sono descritte per intero qui perché non hanno una voce propria altrove.

- [x] ~~**Quattro nomi da confermare per le zone dello spazio URL** → §9.~~
      **Chiusi il 2026-10-30.** Confermati `{{admin}}` (nome di **zona**, non di chiave:
      la zona `site` non ha un `sitePrefix`, quindi lo schema « nome della chiave » non
      coprirebbe tutte le zone) e `[ACCESS]`. Affinati gli altri due: concetto e modulo
      portano nomi distinti — `pathZones` → `core/pathZoneResolver.js`,
      `accessInvariants` → `core/accessInvariantCheck.js`, entrambi ricalcati su moduli
      che esistono già. E **`posture` è diventato `baseline`**, perché D4 rende quella
      chiave un *pavimento* e non un *default*: `defaultAccess` avrebbe suggerito il
      modello mentale sbagliato. Fase 0 chiusa → Fase 1 sbloccata. Fonte:
      [`docs/decisions/path-zones.it.md`](./docs/decisions/path-zones.it.md) → *Naming*.
- [x] ~~**`urlRedirect` e `HEAD`** *(due decisioni collegate)* → §7.~~ **Deciso e
      applicato in v3.4.0.** **(a)** Il guard è esteso a `HEAD`: RFC 9110 §9.3.2
      definisce `HEAD` come `GET` senza corpo, quindi la divergenza non era una scelta
      difendibile ma un difetto. **(b)** Un `HEAD` redirezionato **incrementa** il
      contatore: quel contatore misura « quante volte una regola è stata usata », e un
      `HEAD` a cui si è risposto 301 l'ha usata; non contarlo avrebbe richiesto di
      re-introdurre un caso speciale su `HEAD`, cioè la stessa divergenza appena
      corretta, stavolta nelle statistiche. Regressione in
      `tests/unit/urlRedirect/middleware.test.js` (12 test, prima superficie del
      middleware a essere coperta). **Se il maintainer preferisce non contare i `HEAD`**
      è una riga sola nel guard del contatore, e il test che la presidia lo dice.
- [x] ~~**`PATCH` e `DELETE` fra i verbi supportati dalle rotte dei plugin?**~~
      **Deciso dal maintainer in v3.23.0: restano FUORI**, `DEL` è la forma canonica del
      progetto. Nessuna modifica al codice — `ROUTER_METHOD_DISPATCH` continua a gestire
      `GET/POST/PUT/DEL/ALL`, e un verbo fuori da questi non viene registrato con un
      warning al boot (v3.0.0). Nessuna rotta del progetto li usa (censimento: solo `GET`
      ×66 e `POST` ×69), quindi la decisione non lascia nulla in sospeso.
      Se un domani si volesse riaprirla: una riga per verbo nella mappa, e va aggiornata
      anche `VALID_METHODS` in `core/testHelpers/routeRunner.js` — il test di coerenza lo
      impone da solo.
- [x] ~~**🔴 Formula injection nell'export CSV di `adminAnalytics`** *(trovata in v3.3.0)*.~~
      **Corretta in v3.4.0** con la mitigazione convenzionale (apice anteposto), applicata
      **prima** del quoting così il prefisso finisce dentro le virgolette e la struttura
      RFC 4180 regge. `neutralizeFormula()` agisce sulle sole **stringhe**: un numero non
      può portare una formula, e prefissare un `durationMs: -5` lo renderebbe inutilizzabile
      nei calcoli. Trigger coperti: `=`, `+`, `-`, `@`, TAB, CR. I test di caratterizzazione
      sono stati riscritti come contratto. Testo originale della segnalazione:
      `exportFormatter.formatCsv()` applica correttamente il quoting RFC 4180 ma **non
      neutralizza i valori che iniziano con `=`, `+`, `-`, `@`**: aprendo l'export con
      Excel o LibreOffice quelle celle vengono interpretate come **formule**.
      **Perché conta più di una formula injection qualsiasi:** i campi `userAgent`,
      `referrer` e `path` arrivano dalle richieste HTTP, quindi il contenuto è scelto
      da **chiunque visiti il sito** — non serve alcun accesso privilegiato — mentre il
      file viene aperto da un amministratore. **Misurato:** uno `User-Agent` valorizzato
      a `=1+1` finisce nella cella come `=1+1`, e nemmeno il quoting protegge
      (`"=HYPERLINK(…)"` resta una formula).
      La mitigazione convenzionale è anteporre un apice ai valori che iniziano con quei
      caratteri; in alternativa si può esportare i campi sempre come testo. Entrambe
      **cambiano il contenuto dell'export**, quindi la scelta è del maintainer. Test di
      caratterizzazione in `plugins/adminAnalytics/tests/unit/exportFormatter.test.js`:
      falliranno alla correzione, come promemoria.
- [x] ~~**Il JSON-LD di `seo` può uscire dal tag `<script>`** *(trovata in v3.3.0)*.~~
      **Corretta in v3.4.0**: `serializeJsonLd()` escapa `<`, `>` e `&` come `\uXXXX` —
      escape JSON standard, quindi i consumatori (motori di ricerca inclusi) rileggono il
      carattere originale e nessun dato va perso. Verificato che il valore sopravvive alla
      riparsatura. Testo originale della segnalazione:
      `generateStructuredData()` inserisce l'output di `JSON.stringify` dentro
      `<script type="application/ld+json">`, e `JSON.stringify` **non escapa la
      sequenza `</script>`**, che il parser HTML interpreta prima del JSON. Un
      `siteName` valorizzato a `Sito</script><b>x</b>` chiude il tag in anticipo e
      inietta markup.
      **Severità più bassa della precedente:** il valore arriva da `seoConfig.json5`,
      scritto da un amministratore (ruoli 0/1), che può già modificare i template —
      non è quindi un'escalation, ma resta una via per introdurre markup da un campo
      che non sembra HTML. La correzione è sostituire `<` con `\u003c` nel JSON
      serializzato. Caratterizzata in
      `plugins/seo/tests/unit/robotsAndStructuredData.test.js`.
- [x] ~~**Il valore della soglia minima di coverage, e se applicarla in CI**~~
      **Deciso dal maintainer e applicato in v3.9.0.** `coverageThreshold` a
      **51 / 50 / 46 / 51** (statements/branches/functions/lines), un punto sotto il
      raggiunto, e un job CI **`coverage`** dedicato su Node 22 che esegue
      `npm run test:coverage` a ogni pull request.
      **Perché un job separato e non dentro la matrice:** le percentuali sono identiche
      **alla riga** su Node 22 e 24 (10058/19297 statements su entrambe), quindi
      calcolarle due volte costerebbe minuti senza aggiungere informazione; e il check
      fallito si chiama « Coverage ratchet » invece di confondersi con un test rotto.
      **Perché la soglia vive in `jest.config.js` e non nel workflow:** così vale anche
      in locale, e `npm run test:coverage` sulla macchina di chi sviluppa dà lo stesso
      verdetto della CI invece di scoprirlo dopo il push.
      **⚠ Chi la alzerà deve misurare OFFLINE** — i 5 test di `themesInstall.realRepo`
      si saltano da soli senza rete, quindi una macchina connessa mostra un numero più
      alto; i valori attuali vengono dal caso peggiore. Annotato nel config.
      Verificato che il cancello morda in entrambe le direzioni: exit 0 con i valori
      scelti, exit 1 con una soglia irraggiungibile.
- [ ] **Estendere il guard `typeof module` agli altri 12 file client-side admin.**
      *(Aperta in v3.22.0, dopo la decisione sulla terza via.)* Convenzione e tabella di
      adozione in [`docs/testing.it.md`](./docs/testing.it.md). Il criterio non è
      « tutti i file », è **dove c'è logica che può sbagliare in silenzio**:
      - **Priorità alta:** `adminAnalytics/settings.js` → `formToData`/`dataToForm`, cioè
        esattamente il giro form↔config che in `adminSentinel` aveva **perso dati due
        volte**. È il candidato con il precedente peggiore.
      - **Pronti, verificato:** `adminBootstrapNavbar/editor.js`,
        `adminAnalytics/settings.js` e `adminSeo/editor.js` **caricano puliti** sotto Node
        (`node -e "require(<file>)"`): per loro è due guard più il test.
      - **⚠ `adminMedia/media.js` no:** `const state = { itemsPerPage: ITEMS_PER_PAGE }` a
        livello di modulo legge una globale iniettata dall'EJS → `ReferenceError` al
        require. Va prima reso indipendente dalle globali, che è un refactor del codice di
        produzione e quindi una scelta a sé.

- [x] ~~**I temi entrano nello scope della coverage?** → §5.~~
      **Deciso dal maintainer e applicato in v3.23.0: sì, insieme al test di
      `escapeHtml.js`.** Le due cose vanno insieme — contare 395 righe senza verificare
      la più importante avrebbe aggiunto un numero senza aggiungere una verifica.
      **Il punto non era la percentuale**: finché i temi erano fuori dallo scope, il
      **livello 2 della difesa XSS** del pannello admin non era né testato né contato,
      quindi nessun numero diceva che mancava. Ora `escapeHtml.js` è a **100%** su
      statements/functions/lines (75% branch: è il tetto strutturale di un file
      dual-mode, i due guard hanno un ramo per ambiente) e ha **41 test**, fra cui il
      confronto con il gemello `core/escapeHtml.js` — se le due implementazioni
      divergessero, la difesa in profondità diventerebbe asimmetrica e nessun test lo
      avrebbe detto, perché ogni file resta valido per conto suo.
      **Costo misurato:** fra 0,21 e 0,52 punti; tutte e quattro le metriche restano
      sopra soglia con margini fra +1,25 e +1,95, quindi la soglia **non** è stata
      abbassata. Gli altri 5 file dei temi entrano a 0% e restano lì a dichiarare che
      sono cablaggio del DOM.
      La regola generale è ora scritta in `docs/testing.it.md`: si esclude dalla misura
      solo ciò che la suite **non ha il permesso** di eseguire (i plugin disattivati),
      non ciò che semplicemente non è ancora testato.
- [ ] **Rimuovere i tre workaround** resi superflui dal merge ricorsivo. Erano nati
      per compensare i limiti del vecchio merge top-level, e sono tuttora nel codice:
  - [ ] `DEFAULT_EXEMPT_PATHS` hardcoded in `core/priorityMiddlewares/runtimeGate.js`
        (compensava `maintenance.exemptPaths`, chiave annidata che non arrivava)
  - [ ] i fallback `custom.dataPath || './data'` in `plugins/exampleComplete/main.js`
        e `plugins/analytics/main.js`
  - [ ] il *Pass A* di `scripts/lib/pluginDepsReconciler.js`, che force-sovrascrive
        `nodeModuleDependency` dal default: è una migrazione vera, cablata su una
        sola chiave e fuori dal meccanismo. Va valutato se sostituirla con una
        migrazione dichiarata in `plugins/adminMedia/migrations/`
  > ⚠️ Da fare **con cautela**: ogni rimozione va verificata su un'installazione
  > aggiornata (vivo indietro rispetto al default), non solo su un clone fresco —
  > è il caso che i workaround coprivano.
- [ ] **GUI admin per le migrazioni** (oggi: CLI + box `[MIGRATE]` al boot).
      Candidata a seguire le *Tre Viste*: data view degli step pendenti + esecuzione.
- [ ] **Rollback di una migrazione applicata.** Oggi si ripristina a mano dal backup
      `*.backup-vN-<timestamp>` che il runner crea prima di ogni step.
- [ ] **Campo `reversible` negli step**: previsto in bozza ed escluso finché non
      esiste un meccanismo di rollback che lo onori.

## 2. Ciclo di vita dei config

Fonte: [`docs/decisions/config-lifecycle.it.md`](./docs/decisions/config-lifecycle.it.md) → *Punti rimandati*.

- [ ] **Reset via GUI web** dedicata (oggi solo `npm run cli -- reset <target>`).
- [ ] **Semantica delle "scelte di configurazione obbligatorie"** come precondizione
      dello stato `installed` di un plugin: da definire con precisione.
- [ ] **Cronologia/undo delle modifiche** ai config (backup rotazionale on-write):
      già prototipato in `plugins/adminBootstrapNavbar/lib/navbarFileManager.js`,
      da valutare come promozione a utility del core.
- [x] ~~**I tre config core vivi non vengono materializzati al boot.**~~ **RISOLTO.**
      Il boot ora materializza `core/priorityMiddlewares/koaSession.json5` e
      `core/admin/adminConfig.json5` dai rispettivi `.default`; se manca anche il
      `.default` esce con un box `[CONFIG]` invece dello stack trace.
      Due precisazioni rispetto a come la voce era scritta: le coppie sono **due**,
      non tre — `ital8Config.json5` resta escluso di proposito, perché la sua
      assenza è il gate `[INIT]` e rigenerarlo scavalcherebbe il wizard — e
      `koaSession` non poteva essere materializzato «prima della riconciliazione»,
      perché lo legge il montaggio dei priority middleware, che gira a livello di
      modulo: di qui la variante sincrona `materializeFromDefault.sync`.
      *Fonte: incontrato durante il Passo 4 di `sentinel`. Chiuso come R3 del
      «Piano di rifinitura».*

- [ ] **Cartella `/data/` nella radice — spostare fuori dai plugin tutto ciò che è
      « vivo ».** Decisione di direzione del maintainer (14/12/2026): i dati e le
      impostazioni che il codice scrive a runtime non stanno dentro la cartella del
      plugin, ma sotto una `/data/` nella radice, divisa per **sottosistema** e poi
      per **plugin proprietario**:

      ```
      /data/dbApi/<plugin>/<file>.db        ← prima tappa, arriva con la riscrittura di dbApi
      /data/settings/<plugin>/<file>.json5  ← questa voce: da fare separatamente
      ```

      Il primo livello (`dbApi`, `settings`, …) nomina il **sottosistema**, così due
      sottosistemi non si contendono lo stesso nome; il secondo nomina il **plugin**,
      così due plugin non si sovrappongono. *(Fonte: sessione del 14/12/2026 sulla
      riscrittura di `dbApi`, dove la prima tappa è stata approvata e specificata in
      [`plugins/dbApi/SPEC.it.md`](./plugins/dbApi/SPEC.it.md).)*

      **Il movente, misurato.** Il `.gitignore` porta oggi **una ventina di righe
      dedicate a singoli plugin** — `plugins/analytics/data/`,
      `plugins/sentinel/data/`, i `backups/` di tre plugin admin,
      `plugins/urlRedirect/redirectHitCount.json5`, `seoPages.json5`,
      `redirectMap.json5`, `accessControl.json5`, `protectedRoutes.json5`,
      `sentinelRules.json5`, `userAccount.json5`, `userRole.json5`, i due `.db` di
      `dbApi`, `themeInstallLog.json5`, `pluginInstallLog.json5` — su 160 righe
      totali. Ognuna va aggiunta a mano quando nasce un plugin nuovo, e chi se ne
      dimentica committa dati vivi. Con `/data/` diventano **una riga sola**, e la
      cartella di un plugin torna a contenere **solo ciò che è identico al
      repository**.

      **Il costo, misurato — ed è il motivo per cui è un cantiere a sé.** Nel CMS
      ogni config vivo sta **accanto** al suo `.default`, e **dodici moduli del core**
      lavorano su quella coppia. Il mattone di base è già pronto:
      `materializeFromDefault(defaultPath, livePath)` accetta **due percorsi
      separati**, quindi non gli importa dove stia il vivo. Non lo sono i moduli che
      **scandiscono le cartelle** cercando le coppie:

      | Modulo | Assunzione da sciogliere |
      |---|---|
      | `core/materializeMissingConfigs.js` · `materializeDirDefaults.js` | scandisce la cartella del pacchetto e crea il vivo **lì dentro** |
      | `core/reconcileSchemaVersions.js` | cerca le coppie per **suffisso** (`DEFAULT_SUFFIX`) nella stessa cartella |
      | `core/ensureThemesInstalled.js` | riconosce un tema bundled perché il `.default` è **accanto al vivo** |
      | `core/migrationRunner.js:444` | ricava il default dal vivo per **sostituzione di suffisso** (`livePath.replace(/\.json5$/, '.default.json5')`) |
      | `core/resetConfigsToDefault.js` | rimuove i vivi **di una cartella** |

      **Perché non va fatto insieme a `dbApi`:** tocca il ciclo di vita dei config,
      cioè il sottosistema più presidiato del progetto (materializzazione, merge
      additivo, migrazioni, reset, box `[SCHEMA]`/`[CONFIG]`/`[MIGRATE]`). Unire i
      due lavori significa che, quando qualcosa si rompe, non si sa quale dei due è
      stato.

      **Guadagno più piccolo di quanto sembri, per una famiglia:** i
      `pluginConfig.json5` sono **già** coperti da una riga sola
      (`/plugins/*/pluginConfig.json5`), e i `themeConfig.json5` pure. Le righe
      ripetute riguardano i file con **nome proprio**. Va tenuto presente nel
      dimensionare l'intervento.

      **Da decidere quando ci si lavorerà:**
      1. se `/data/settings/` ospiti **tutti** i vivi (descrittori compresi) o i soli
         file con nome proprio;
      2. come la coppia default↔vivo viene **dichiarata** una volta che non è più
         deducibile dal nome del file (una mappa? una convenzione di percorso?);
      3. cosa succede alle installazioni **esistenti**: serve una migrazione che
         sposti i vivi, e va scritta con gli strumenti del progetto;
      4. se `/data/` debba essere **una sola** data dir sondata al boot
         (`getWritablePaths`) invece di una per plugin.

## 3. Installazione di pacchetti da repo Git

Fonte: intervento v2.64.0 (canonizzazione del `.default`).

- [ ] **Rigenerare e ripushare i due repo GitHub di test dei temi** —
      `italopaesano/ital8cms-theme-themePublicForTest` e
      `…-themeAdminForTest` — con `bash scripts/generateTestThemes.sh` (già
      aggiornato allo standard `.default`). Sono pacchetti creati prima della regola,
      quindi oggi fuori standard.
      **Finché non è fatto:** i 5 test di installazione in
      `plugins/admin/tests/integration/themesInstall.realRepo.test.js` restano
      **skippati** con un warning esplicito a ogni run. Il rilevamento della
      conformità del remoto è automatico: si riattivano da soli dopo il push, senza
      toccare codice.
- [ ] **Verificare lo stesso per il repo di test dei plugin**, se pubblicato
      (`scripts/generateTestPlugins.sh` è già allineato).

## 4. Documentazione e scaffolding

- [x] ~~**Le skill di scaffolding non conoscono `migrations/`**~~ — fatto (v2.69.0).
      `ital8cms-plugin-creator` e `ital8cms-theme-creator` hanno ora la regola nelle
      *Conventions*, un add-on dedicato e la nota obbligatoria nel riepilogo finale.
      Scelta esplicita: **non** si scaffolda `migrations/` per un pacchetto nuovo
      (a `schemaVersion: 1` non c'è nulla da cui migrare), ma la skill deve dire
      cosa fare al primo cambio di struttura.
- [x] **`core/priorityMiddlewares/README.md`**: nota legacy di 10 righe, fuori
      standard ital8doc, che non documenta né il maintenance gate né gli altri
      priority middleware. Riscrittura come task dedicato.
      *(Fonte: CHANGELOG v2.63.0, "Gap noto".)*
      → **Fatto** in v2.71.1: ordine completo dei sette middleware con la ragione
      di ogni posizione, i tre gate a runtime con le loro asimmetrie, il modello
      dello slot pre-router, e la procedura per aggiungerne uno nuovo.
- [ ] **Completare la documentazione del plugin `admin`.** `EXPLAIN.it.md` (creato
      in v2.69.0) copre a fondo la sola **installazione da repo Git**; gli altri
      moduli — `pluginsManagment`, `themesManagment`, `pagesManagment`,
      `systemSettings` — hanno per ora una riga di mappa ciascuno. Manca inoltre il
      `README.it.md` del plugin, obbligatorio per ital8doc.
      *(Il vecchio `EXPLAIN.md` era un placeholder di 15 righe con uno schema di
      `pluginConfig` obsoleto; sostituito dallo stub inglese standard.)*
- [ ] **Confermare il nome `_internals`** in `core/editJson5.js` — proprietà di
      export interna, introdotta in v2.66.0 per condividere il locator testuale con
      `setJson5Key` senza duplicarlo. Rinominabile senza impatto esterno.
- [ ] **🐞 `CLAUDE.md` documenta `<%- await pluginSys.hookPage(...) %>`, che oggi non
      compila.** Misurato: `hookPage()` è **sincrona** (`core/pluginSys.js:1056`,
      nessun `async`), i sei template reali la chiamano **senza** `await` —
      correttamente — e un `await` dentro un `.ejs` è un errore di sintassi finché
      `index.js` non passa `async: true` a `ejs.renderFile` (vedi §8, *Template EJS
      asincroni*). Chi copia quella riga in un tema nuovo ottiene
      `missing ) after argument list`. **Correggibile subito e indipendente** dal
      lavoro sull'async: basta togliere l'`await` dai due esempi.
      *(Fonte: sessione del 14/12/2026 su `dbApi`.)*
- [ ] **Riempire gli stub `.md` inglesi** (plugin, temi, core EXPLAIN, guide) alla
      prima pubblicazione importante. *(Fonte: `docs/roadmap.it.md`.)*
- [x] ~~**Pagina segnaposto di primo avvio per `/www`.**~~ **CHIUSA in v3.25.0 —
      la pagina NON si fa.** Il maintainer ha deciso di rimuovere la segnaposto
      introdotta in v3.21.0: `/www` è la cartella dell'**utente**, e un'installazione
      pulita deve trovarla **vuota**. Delle tre strade valutate nel tempo nessuna
      sopravvive: il seeding dal wizard (avrebbe funzionato solo per chi esegue
      `start-configure`, non per chi clona e lancia `npm start`), la pagina di cortesia
      servita dal core (avrebbe intercettato i 404, che è compito del file server, e
      maschererebbe quelli veri) e il file committato con eccezione in `.gitignore`
      (era un file del **progetto** in casa di chi costruisce il sito: chi lo
      sostituiva se lo ritrovava in `git status` come modificato).
      **Il 404 alla radice è quindi il comportamento voluto**, non un difetto aperto:
      su un'installazione pulita `GET /` risponde 404 finché non si crea la propria
      `index.ejs` — con `dirListing.wwwPath` a `false` di default non c'è nemmeno
      l'elenco della directory. Presidiato da `tests/integration/wwwRootClean.test.js`
      (`/www` versionata a **un solo file**, `.gitkeep`, e tutto il resto git-ignored).
      *Fonte: emersa riattivando `dirListing` dopo la release 5.2.0 di
      `koa-classic-server`; chiusa su decisione del maintainer.*

## 5. Testing

Fonte: `docs/roadmap.it.md` (punti 11–15) e osservazioni di sessione.

- [x] ~~**Flake osservato una volta** in `tests/integration/pluginNpmInstall.test.js`
      ("self-contained già installato → npm install SALTATO")~~ — **causa trovata e
      corretta** (v2.95.0). Non era contesa di porta: la suite gira `maxWorkers: 1`,
      quindi due server non sono mai vivi insieme, e questo test usa già una porta
      dedicata casuale. Il difetto era nell'**harness**: `runBoot()` si concludeva su
      `proc.on('exit')` valutando lì `started: READY.test(out)`, ma `'exit'` segnala
      la morte del processo, **non** che le pipe di stdio siano state drenate — gli
      ultimi chunk possono essere ancora in volo, quindi un boot **riuscito** poteva
      essere riportato come `started: false`. Misurato: su 200 spawn che stampano un
      marker e escono subito, in **14 casi (7%)** il marker mancava su `'exit'` ed era
      presente su `'close'`; con la correzione, 0 su 200 (Node 22 e 24). L'harness era
      duplicato **identico** anche in `bootLifecycle.test.js`, dove il ramo d'uscita è
      quello che conta di più (i gate `[FATAL]` di cui si asserisce l'output): corretto
      in entrambi.
- [x] ~~Il fallimento era **indiagnosticabile**~~ — `expect(res.started).toBe(true)`
      stampava solo «Expected: true / Received: false» e buttava via l'output del
      processo, cioè l'unica cosa che spiega l'uscita. È il motivo per cui questa voce
      è rimasta senza causa: nei log CI non c'era niente da leggere.
      **Chiusa due volte, perché la prima correzione non funzionava** (v3.40.0):
      l'asserzione sull'oggetto `expect({ started, code, output }).toMatchObject({
      started: true })` — adottata nella v2.95.0 proprio per « portare con sé
      stdout+stderr » — stampa **solo le chiavi che differiscono**. Misurato il
      22/11/2026 con una mutazione: il messaggio è `- "started": true / + "started":
      false` e nient'altro, quindi `code` e `output` restavano invisibili **esattamente
      come con `toBe(true)`**. Era un presidio che si credeva esistente e che non
      diagnosticava niente — la stessa forma dei difetti di `REVIEW.md`. Ora un helper
      `expectBootListening(res)` **lancia un Error**, il cui messaggio jest stampa per
      intero: exit code, `timedOut`/`exited` e le ultime 30 righe di stdout+stderr.
      Verificato con la stessa mutazione: il box `[SESSION]` del processo compare nel
      messaggio di fallimento. Applicato a **tutti e 13 i siti** dei due harness (11 in
      `bootLifecycle`, che non aveva ricevuto nulla nella v2.95.0, e 2 in
      `pluginNpmInstall`).
- [x] ~~**E la terza volta era contesa di porta — ma non quella che si era esclusa**~~
      (v3.51.0). Il 25/11/2026 il job con copertura di una PR ha fallito
      `bootLifecycle` mentre i due job gemelli passavano, e per la prima volta il
      messaggio **diceva perché**: il box `[SERVER]` « porta 35464 già in uso », cioè
      proprio ciò che l'helper `expectBootListening` della voce precedente è stato
      scritto per portare con sé. Senza quel lavoro sarebbe stata la quarta
      iterazione di « flake senza causa ».
      **Le due righe qui sopra non erano sbagliate, erano incomplete.** Con
      `maxWorkers: 1` due server della suite non sono mai vivi insieme — e resta
      vero. Ma la porta non la si contendeva con la suite: la si contendeva con il
      **runner**. I due file pescavano `34000 + random(1500)` e `35000 +
      random(1500)`, e quei range stanno **dentro l'intervallo effimero di Linux**
      (tipicamente 32768-60999), cioè quello da cui il kernel prende le porte delle
      connessioni in **uscita** — npm, git, le chiamate a GitHub. Nessun `maxWorkers`
      può evitarlo. In più i due range si **sovrappongono** fra 35000 e 35500, e
      35464 cade proprio lì.
      **Corretto chiedendo la porta al kernel** invece di tirarla a sorte:
      `tests/integration/reservePort.js` fa `listen(0)`, legge la porta assegnata e
      chiude — e una porta in ascolto il kernel non la assegna. La finestra residua
      (fra la nostra `close()` e la `listen()` del figlio) è coperta da un
      ritentativo **singolo** in `runBoot`, che riconosce il box e riprova con una
      porta nuova. Verificato sul percorso reale: occupata la porta del config, il
      boot stampa il box e `PORT_BUSY` lo riconosce; 5 porte riservate di fila sono
      distinte e tutte bindabili subito dopo. È caduto anche l'ultimo numero scelto
      a mano (`httpPort: 3457`, nel test che fa quattro boot in sequenza): il
      ritentativo è esattamente il rimedio per cui quella porta fissa esisteva.
      *(Resta aperto il consolidamento di `killProc` e degli altri pezzi duplicati
      dei due harness: `reservePort.js` è il primo modulo condiviso fra i due.)*
- [ ] **Flake in CI del 22/11/2026, causa IGNOTA** — `bootLifecycle.test.js` →
      « boot graceful: plugin NON essenziale con dep npm inesistente » è caduto su
      **Node 24** (`started: false`, `timedOut` falsy → il processo è **uscito**),
      verde su Node 22 e verde al **rilancio dello stesso commit**: quindi non
      deterministico. L'output del processo non era allegato al messaggio (vedi la voce
      sopra), quindi dai log CI non c'era niente da leggere e la causa non è stata
      catturata. **Non è la sovrapposizione dei range di porte** della voce qui sotto:
      `maxWorkers: 1` serializza la suite e due server non sono mai vivi insieme —
      è la stessa ipotesi sbagliata che questa sezione ha già inseguito per mesi, ed
      è stata inseguita di nuovo. Da riaprire **con i dati** alla prossima occorrenza,
      che ora sarà leggibile.
- [ ] **Sostituire il guard sull'ordine `filter`/`validate` di inquirer con un test
      di COMPORTAMENTO.** *(Emerso aggiornando inquirer 14.2.0 → 14.3.1, v3.41.0.)*
      `tests/unit/scripts/validators.test.js` verifica una premessa reale — `validate`
      deve ricevere la stringa **grezza**, altrimenti il guard di `validators.port()`
      si riapre — ma lo fa leggendo il **sorgente** di `node_modules/inquirer/dist/ui/
      prompt.js` con una regex. Si è rotto all'aggiornamento **pur tenendo
      l'invariante**: la chiamata è passata da `filter(answer, …)` a
      `runAsync(filter)(answer, …)`. La regex ora accetta entrambe le forme, ma un
      presidio che cade su un cambiamento cosmetico insegna a « sistemare la regex »
      invece di verificare l'invariante — il contrario di ciò che deve fare.
      La sostituzione: pilotare un prompt vero su stream finti (`input`/`output`
      accettano stream, `PassThrough` + risposta con `\n`) e osservare che `validate`
      riceve il grezzo mentre `filter` trasforma dopo. Da valutare il rischio di
      flakiness su TTY simulato prima di adottarlo.
- [ ] **Consolidare l'harness di boot duplicato** fra `bootLifecycle.test.js` e
      `pluginNpmInstall.test.js`: `runBoot`, `killProc` e ora anche
      `expectBootListening` sono copie **identiche** nei due file, e la v2.95.0 ha già
      mostrato il costo (la correzione del ramo `'exit'`/`'close'` andava applicata due
      volte, e quella sulla diagnosticabilità ne ha raggiunto **uno solo** per cinque
      mesi). Serve un modulo di helper condivisi per i test — **non esiste ancora**
      `tests/helpers/`, quindi il nome del file e della cartella va proposto al
      maintainer prima di scrivere.
- [ ] **Range di porte sovrapposti fra i due harness di boot** (scoperto indagando il
      punto sopra, **non** la causa di quel fallimento): `pluginNpmInstall` sceglie in
      `35000..36499`, `bootLifecycle` in `34000..35499` — 500 porte in comune. Oggi è
      innocuo perché `maxWorkers: 1` serializza la suite, ma è una mina che esplode al
      primo tentativo di riabilitare il parallelismo, ed è proprio l'ipotesi sbagliata
      che questa voce ha inseguito per mesi. Da risolvere insieme al punto sotto,
      preferibilmente allocando una porta libera dal SO (`listen(0)`) invece di
      sorteggiarla.
- [ ] **Estendere la porta dedicata a tutti i test che avviano un server** (voce
      originale, ancora valida): più test spawnano `node index.js` sulla **porta 3000**.
- [ ] **Migrare i test plugin-specifici** da `/tests/unit/{pluginName}/` a
      `plugins/{pluginName}/tests/` (convenzione già in vigore; migrato solo
      `bootstrapNavbar` come riferimento).
- [ ] **E2E/Playwright per plugin e temi**: estendere la discovery automatica oltre
      unit e integration, con orchestrazione del server.
- [x] ~~**La catena init/backup non è testabile in-process: le root sono cablate.**~~
      **Risolto in v3.7.0.** Seam aggiunto a quattro classi — `StateManager`
      (`globalStatePath`), `BackupManager` (`backupRoot` **e** `pluginsRootPath`),
      `PluginScanner` (`pluginsDir`), `ConfigWizard` (`configPath`) — come parametro
      opzionale col default invariato, la forma già usata da `themesRootPath`
      (v2.92.0) e `pluginsRootPath` (v2.98.0). L'unico chiamante
      (`scripts/init.js:163-164`) non è stato toccato. Le quattro classi passano
      **da 0% a una media del 94,6%** di righe, con il **100% delle funzioni**.
      `pluginInitRunner.js` non aveva bisogno di seam (è già parametrizzato) e resta
      da coprire.
      **Nota sul perimetro:** `getBackupPath()` e `getPluginBackupPath()` restano
      ancorati a `__dirname` di proposito — il loro punto di riferimento *è* la
      radice del progetto, e spostarlo renderebbe il path relativo a se stesso,
      perdendo l'informazione che quei metodi esistono per dare.
- [x] ~~**(D1) 🐞 `ConfigWizard.saveConfig()` distrugge i commenti di `ital8Config.json5`.**~~
      **CORRETTO in v3.13.0** — scrittura chiave per chiave con `setJson5Key`; 340 righe e
      230 commenti conservati sul file reale. Cronaca del difetto, per memoria:
      *(Trovato in v3.7.0 coprendo il wizard.)* Fa `JSON.stringify` dell'oggetto
      intero, cioè **riserializza** invece di modificare le chiavi cambiate — esattamente
      l'anti-pattern che questo stesso `CLAUDE.md` vieta (*« preferisci
      `setJson5Key`/`editJson5` a un `saveJson5` dell'oggetto intero: quest'ultimo perde
      i commenti »*), e che il codice più recente rispetta (`sessionKeyManager` usa
      `editJson5` proprio per questo).
      **Misurato sul file reale:** `ital8Config.json5` passa da **230 righe commentate su
      340 a una sola**, e da 340 a 115 righe totali. È la documentazione inline della
      configurazione centrale, e chi esegue il wizard confermando una qualsiasi modifica
      la perde tutta, in silenzio. **I valori sopravvivono** — il sito continua a
      funzionare identico — quindi non è un guasto, è una perdita di documentazione:
      per questo può passare inosservata a lungo.
      Corretto sostituendo la riscrittura con un `setJson5Key` per ogni chiave cambiata.
      Il blocco « ⚠ DIFETTO NOTO » di `tests/unit/scripts/configWizard.test.js` è diventato
      la rete di regressione che impedisce il ritorno.
- [ ] **Il backup globale è piatto: due file omonimi si sovrascrivono.**
      *(Emerso in v3.7.0.)* `BackupManager.backupGlobalFile()` usa il solo `basename`,
      quindi `a/config.json5` e `b/config.json5` finiscono sullo stesso path dentro lo
      snapshot e il secondo cancella il primo **senza dirlo**. Oggi non morde — i config
      globali salvati hanno nomi distinti (`ital8Config`, `koaSession`, `adminConfig`) —
      ma è il tipo di limite che si scopre quando serve il ripristino. Caratterizzato in
      `tests/unit/scripts/backupManager.test.js`.
- [x] ~~**(D4) `port()` accetta un input troncato da `parseInt`.**~~
      **CORRETTO in v3.16.0** con `/^\d+$/` prima del parse, insieme al gemello
      `positiveInteger()`. Cronaca, per memoria:
      *(Emerso in v3.6.0 testando i validatori del wizard.)* `parseInt('3000abc')`
      vale 3000, e il wizard ha `filter: (v) => parseInt(v)`: la porta scritta nel
      config **non è quella digitata**, e nessuno lo segnala. Stessa cosa per
      `'3000.9'` → 3000 e `'1e4'` → 1. Impatto basso (chi installa vede la porta nel
      riepilogo) ma la correzione — un `/^\d+$/` prima del parse — **rifiuterebbe un
      input oggi accettato**, quindi è una decisione, non una svista da correggere di
      nascosto. Caratterizzato in `tests/unit/scripts/validators.test.js`.
- [ ] **Quattro validatori senza chiamanti: cablarli o rimuoverli.**
      *(Censito in v3.6.0 su tutto il repo.)* `boolean`, `toBoolean`, `positiveInteger`
      e `directoryPath` non sono usati da nessuna parte. Vivi sono solo `port`
      (httpPort), `apiPrefix` (apiPrefix + adminPrefix), `required` (i due temi) e
      `username`/`email`/`password` (account **root**, via
      `plugins/adminUsers/scripts/init.js`). Due dettagli che contano se qualcuno li
      cablasse: `directoryPath` **accetta i `..` di traversal** (la regex ammette punti
      e slash) — oggi innocuo perché è codice morto, non altrettanto il giorno in cui
      guardasse un path di config; e `positiveInteger` accetta `0` mentre il suo
      messaggio dice « deve essere un numero positivo » (accettare 0 è quasi certamente
      voluto — è « disattivato » in mezzo schema del progetto — quindi è il **messaggio**
      da correggere, non il comportamento).
- [ ] **Il controllo `includes('/')` di `apiPrefix()` è irraggiungibile.**
      *(Emerso in v3.6.0.)* La regex che lo precede non ammette `/`, quindi ogni valore
      con uno slash esce prima e il messaggio dedicato — il più utile dei due — non viene
      mai mostrato. Non è un buco (il rifiuto avviene comunque), è un ramo morto.
      Fissato da un test che diventa rosso se il ramo torna raggiungibile.
- [x] ~~**Il legame « ordine di caricamento = ordine dei middleware » va documentato in `CLAUDE.md`.**~~
      **Fatto in v3.12.0**, in `CLAUDE.md` → *Ordine di caricamento* e nel commento di
      `pluginSys`, con la regola pratica enunciata: chi osserva il traffico deve avere
      un peso minore di chi lo interrompe. **Resta aperta** la domanda più grande, qui
      sotto: se separare i due concetti con una chiave dedicata.
      Testo originale:
      *(Emerso in v3.10.0 dalla review della branch.)* `index.js` monta i middleware
      dei plugin nell'ordine dell'array restituito da `getMiddlewaresToLoad()`, che è
      l'ordine di caricamento. Nessun documento lo dice, ed è per questo che cambiare
      l'ordinamento in v3.0.0 ha spostato i middleware senza che nessuno se ne
      accorgesse. La sezione *Ordine di caricamento* di `CLAUDE.md` parla solo di
      « i plugin caricati dopo dispongono di quelli caricati prima »: va aggiunto che
      il `weight` governa **anche** l'annidamento dei middleware, e che chi osserva
      il traffico deve avere un peso minore di chi lo interrompe.
      **Domanda aperta più grande — `middlewareWeight`.** Vale la pena separare i due
      concetti con una chiave dedicata, così che un plugin possa caricare tardi — perché
      dipende da altri — e montare il middleware presto? *(Aggiornata dopo v3.15.0:
      l'ordinamento topologico ha ridotto il problema ma non l'ha chiuso.
      `adminAccessControl` non carica più ultimo, carica **6°**, subito dopo la sua
      dipendenza `adminUsers` — è tutto ciò che il suo `weight: -5` può ottenere finché
      caricamento e montaggio restano lo stesso ordine. Il box `[WEIGHT]` al boot rende
      la cosa **visibile**: chi legge il box sa che quel peso non è onorato, e sa
      perché.)* Le due strade: una chiave `middlewareWeight` separata, oppure ordinare
      i middleware in un secondo passaggio dopo il caricamento — quest'ultima non
      richiede una chiave nuova ma rompe l'identità « ordine di caricamento = ordine
      dei middleware », su cui oggi si ragiona (ed è documentata).
- [x] ~~**(D3) Il `weight` ordina solo dentro il gruppo SENZA dipendenze.**~~
      **RISOLTO in v3.15.0** con l'ordinamento topologico unico + box `[WEIGHT]`.
      Cronaca, per memoria:
      *(Emerso in v3.10.0.)* `initialize()` ordina per weight i plugin senza
      dipendenze, poi accoda gli altri man mano che le dipendenze si risolvono:
      `adminAccessControl` (weight **-5**, il più basso dopo `simpleI18n`) carica
      **22° su 22**, dopo ogni plugin dependency-free. Il commento introdotto in
      v3.0.0 diceva « il weight ora ordina davvero »: **il commento è stato corretto in
      v3.12.0** e ora dichiara fin dove arriva. **Resta da decidere** se completare
      l'implementazione. La forma giusta è **un unico
      ordinamento topologico** su tutti gli installabili con il weight come
      tie-break, non un sort applicato a un sottoinsieme che la coda poi scavalca.
- [x] ~~**🔴 Il middleware di un plugin FALLITO resta montato.**~~
      **Corretto in v3.11.0.** Il push è stato spostato **dopo** `loadPlugin()`.
      Perché proprio questo registro era sfuggito al catch: rotte, hook e oggetti
      condivisi sono Map/oggetti indicizzati **per nome** — tre `delete(pluginName)` —
      mentre i middleware sono un **array posizionale senza chiave**, che la pulizia
      non sapeva raggiungere. Spostare il push toglie l'asimmetria alla radice invece
      di aggiungere una rimozione: non c'è nulla da ripulire se non è mai stato
      aggiunto, e la trappola non resta in piedi per il prossimo registro che qualcuno
      aggiungesse prima del load. Riprodotto prima di correggere (`incomplete` +
      `middleware: 1`), 3 test di regressione, tutti uccisi rimettendo il push prima.
- [x] ~~**(D2) `CLAUDE.md` promette un gate fatale su `access` che non ho trovato nel codice.**~~
      **RISOLTO in v3.14.0** — gate implementato come *salta + avvisa*, e sei punti di
      documentazione allineati. Cronaca, per memoria:
      *(Emerso in v3.10.0.)* La documentazione diceva « campo `access` obbligatorio su
      ogni rotta: assenza = **errore fatale al boot** ». In `loadRoutes` il codice reale
      era `const handler = oRoute.access ? wrap(...) : oRoute.handler` — nessun throw:
      una rotta senza `access` veniva **registrata senza controllo di autenticazione**,
      cioè funzionante e aperta. Il ramo « senza wrap » non esiste più: superato il gate,
      `access` è garantito oggetto e l'handler passa **sempre** dal wrap.
- [x] ~~**(D5) `roleManagement`: il floor `roleId >= 100` non è applicato a delete/update.**~~
      **CHIUSO in v3.17.0 senza aggiungere il floor** (decisione del maintainer:
      `isHardcoded` resta il guardiano unico); il lavoro è andato sul messaggio d'errore.
      Cronaca, per memoria:
      *(Emerso in v3.10.0.)* Il modulo conosce il confine dei ruoli custom solo in
      `getNextCustomRoleId`. `deleteCustomRole`/`updateCustomRole` si affidano al solo
      flag `isHardcoded`, che vive in un file vivo, git-ignored e modificabile a mano.
      Oggi regge — verificato che root non sia cancellabile — ma è un solo strato.
- [x] ~~**`roleManagement`: scritture non atomiche**~~ — **corretto in v3.12.0** con
      `writeJson5Atomic()` (temp + rename) su tutti e quattro i punti di scrittura.
      **Restano aperti due pezzi della stessa voce:** (a) la riscrittura passa comunque
      da `JSON.stringify`, quindi i **commenti si perdono** (`userRole.json5` ne ha 15
      su 41 righe) — preservarli richiede una modifica chiave-per-chiave che per
      l'aggiunta e la rimozione di un ruolo gli helper attuali non supportano; (b) il
      **rollback fra i due file** di `deleteCustomRole` non esiste ancora. Testo
      originale:
      *(Emerso in v3.10.0.)* `createCustomRole`, `updateCustomRole` e `deleteCustomRole`
      usano `fs.writeFileSync` + `JSON.stringify` — contro la regola 1 di `CLAUDE.md`
      (scritture atomiche temp+rename) e distruggendo i commenti dei `.json5`. Peggio:
      `deleteCustomRole` scrive `userRole.json5` e poi `userAccount.json5` **in
      sequenza**; se il secondo fallisce, il ruolo è già sparito ma ogni utente porta
      ancora il `roleId` orfano, e nessun percorso di codice ripara quello stato.
- [x] ~~**`updateCustomRole` non impone la lunghezza minima 3**~~ — **corretto in
      v3.12.0**, stesso controllo e stesso messaggio di `createCustomRole`. Verificato
      con una mutazione controllata del file vivo e ripristino con sha256.
- [x] ~~**(D6) `BackupManager.getBackupPath()`/`getPluginBackupPath()` restano ancorate a
      `__dirname`** mentre `backupRoot` è ora iniettabile.~~
      **CHIUSA in v3.18.0: si lascia com'è** (decisione del maintainer), e il rilievo è
      confluito nella revisione della strategia di backup in §8, dove ha senso.
      Cronaca, per memoria: *(emersa in v3.10.0)* con il seam in uso i due riferimenti
      disaccordano, e il valore finisce persistito in `initState.json5` come `backupPath`.
      **Avevo scritto che era « il puntatore che un restore risolverebbe »: è falso, e l'ho
      verificato.** `pluginInitRunner.js:133` usa `backupPath` solo come flag
      (`if (backupPath)`) e per stamparlo; il ripristino chiama
      `restorePlugin(plugin.name)`, che ricostruisce il path da `pluginsBackupDir` + nome,
      seguendo correttamente la radice iniettata. **Nessuno risolve quella stringa**, e
      `getPluginBackupPath()` non ha proprio chiamanti in produzione.
- [ ] **`themeSys.validateTheme()` NON accetta una root parametrica**, a differenza
      della sua gemella `validateThemeContent(themeName, themesRootPath)` (v2.92.0).
      *(Emerso in v3.5.0 scrivendo la suite di integrità dei temi.)* Cabla
      `path.join(__dirname, '../themes', themeName)`, quindi non può validare un tema
      di prova in una tmpdir: la suite dei temi la invoca sui temi **veri**, dove
      questo non morde, ma un test che voglia costruire un tema deliberatamente rotto
      senza toccare il repo oggi non può usarla. Stessa forma della correzione già
      applicata due volte (`themesRootPath` in v2.92.0, `pluginsRootPath` in v2.98.0):
      un parametro opzionale con default invariato, nessun chiamante da aggiornare.
      Lo stesso vale per `checkDependencies()` e `getAvailableThemes()`.
- [x] ~~**`pluginSys.initialize()` non è testabile in-process: la root dei plugin è cablata.**~~
      **Risolto in v2.98.0**: il costruttore accetta una root opzionale
      (`pluginsRootPath`, default invariato), sulla falsariga di
      `validateThemeContent(..., themesRootPath)` in v2.92.0. `core/pluginSys.js`
      passa da 24,5% a **67,2% di righe** e da 56% a **80,5% di funzioni**.
- [x] ~~**🐞 Il `weight` dei plugin NON è implementato, ma è documentato come contratto.**~~
      **Risolto in v3.0.0**: `initialize()` ordina i plugin installabili per `weight`
      crescente e, a parità di peso, alfabeticamente — l'ordine che `CLAUDE.md`
      dichiarava da sempre. Il tiebreak è esplicito e non affidato all'ordine di
      `fs.readdirSync()`, che non è garantito alfabetico su tutti i filesystem.
      Verificato sul boot reale: i 12 plugin **senza dipendenze** occupano ora le
      posizioni 1-12 esattamente in ordine di peso (`simpleI18n` a -10 per primo),
      mentre i 10 **con dipendenze** seguono in coda perché le dipendenze prevalgono
      sul peso, come documentato. Un `weight` non numerico vale 0 e viene segnalato.
- [x] ~~**`loadRoutes()` scarta in silenzio i metodi che non conosce.**~~
      **Risolto in v3.0.0**: la catena `if/else` è diventata la mappa
      `ROUTER_METHOD_DISPATCH`, fonte di verità unica dei verbi supportati, con un
      ramo finale che emette un warning nominando plugin, metodo e path. Un test in
      `tests/integration/routeContract.test.js` legge le chiavi della mappa e le
      confronta con `VALID_METHODS` dell'helper, così le due liste non possono più
      divergere in silenzio (era già successo).
- [x] ~~**`func` invece di `handler`: la documentazione descriveva l'esito sbagliato.**~~
      *(Scoperto in v3.0.0 verificando ciò che stavo per scrivere in `CLAUDE.md`.)*
      La nota diceva « rotta silenziosamente ignorata → la richiesta cade sul static
      server ». **Misurato, succedeva altro:** la rotta veniva **registrata** con un
      handler che avvolgeva `undefined`, e falliva alla prima richiesta con
      `TypeError: originalHandler is not a function`, cioè un **500** — peggio di una
      rotta assente, perché esiste, risponde e si rompe solo quando qualcuno la usa.
      `loadRoutes()` ora verifica che `handler` sia una funzione, salta la rotta e lo
      segnala nominando la causa; `CLAUDE.md` riporta i tre esiti reali in tabella.
- [x] ~~**🐞 `roleManagement`: il numero `0` è scambiato per un `roleId` assente.**~~
      **Corretto in v3.4.0:** il guard falsy è sostituito da `isRoleIdAbsent()`, che
      chiede « è stato fornito? » invece di « è diverso da zero? ». `0` e `"0"` ora
      convergono sullo stesso ramo, e ciò che è assente per davvero (`undefined`,
      `null`, stringa vuota — quest'ultima è ciò che invia un campo di form in bianco)
      continua a essere rifiutato come tale. I due test di caratterizzazione sono
      riscritti come contratto. **Resta fuori dalla correzione**, di proposito, il
      messaggio per un roleId non numerico: `"abc"` produce ancora « Ruolo con ID NaN
      non trovato » — brutto da leggere ma innocuo, e allargare la correzione avrebbe
      cambiato il comportamento di casi che nessuno aveva segnalato.
      Testo originale della segnalazione: *(Scoperto in v3.2.0 scrivendo i test dei ruoli.)* `updateCustomRole()` e
      `deleteCustomRole()` iniziano con `if (!roleId)`, e **`0` è falsy** — ma 0 è
      l'ID di `root`, il ruolo più privilegiato. Il rifiuto avviene comunque, quindi
      **non è un buco di sicurezza**, ma il messaggio è falso: dice « devi
      specificare il roleId » a chi l'ha specificato, e `updateCustomRole()`
      restituisce `errorType: 'all'` invece di `'roleId'`.
      **Misurato:** con `0` (numero) → « Devi specificare il roleId »; con `"0"`
      (stringa) → « Non puoi eliminare un ruolo di sistema », cioè il ramo giusto.
      La divergenza fra i due è la prova che si tratta di un errore di controllo e
      non di una scelta. Morde solo i chiamanti **da codice**: dal form admin il
      valore arriva come stringa. La correzione è distinguere « assente » da
      « zero » (`roleId === undefined || roleId === null || roleId === ''`), ma
      cambia l'`errorType` restituito in quel caso, quindi va decisa. Due test in
      `plugins/adminUsers/tests/unit/roleManagement.test.js` fissano il
      comportamento attuale e falliranno alla correzione, come promemoria.
- [ ] **`userUsert()` e `roleManagement`: i path dei file dati sono cablati.**
      *(Emerso in v3.2.0.)* `usersFilePath` e `rolesFilePath` sono costruiti su
      `__dirname`, quindi i rami che **scrivono** (creazione utente riuscita,
      creazione/aggiornamento/cancellazione di un ruolo custom) non sono
      esercitabili senza toccare i file veri del plugin. Oggi i test coprono solo i
      rami che ritornano prima della scrittura, con una rete di sicurezza che
      confronta l'hash dei file di dati a inizio e fine suite. La correzione è la
      stessa già applicata due volte — un path opzionale col default invariato,
      come `pluginsRootPath` (v2.98.0) e `themesRootPath` (v2.92.0) — e sbloccherebbe
      i rami di scrittura, che sono quelli dove nascono gli account.
      **⚠ La rete di sicurezza è un RILEVATORE, non un impedimento — verificato sul
      campo in v3.17.0.** Durante il mutation testing di D5 una mutazione che
      disattivava il guardiano `isHardcoded` in `deleteCustomRole()` ha fatto
      **eseguire davvero** la cancellazione dei quattro ruoli di sistema dal
      `userRole.json5` vivo. L'`afterAll` con i digest l'ha rilevata — è ciò che i
      fallimenti stavano dicendo — ma il danno era già scritto; il file è stato
      ripristinato dal `.default` e verificato con `md5sum -c`. Due conseguenze da
      tenere presenti finché il seam non c'è: **(a)** una mutazione che disattiva un
      guardiano di scrittura non va eseguita contro i dati veri; **(b)** `git diff` su
      questi file **non può rilevare nulla** — sono git-ignored — quindi la verifica
      va fatta col digest, mai col diff.
- [ ] **Soglia minima di coverage** con fail della CI, calcolata in modo aggregato
      (core + plugin attivi + temi). **Sbloccata a metà da v2.96.0**: lo scope della
      misura ora copre tutto il codice che la suite ha il permesso di eseguire
      (17.378 righe invece di 6.133), quindi una soglia messa oggi certificherebbe
      un numero vero. Da fissare **appena sotto** il valore raggiunto e alzare quando
      sale — un cricchetto che impedisce di tornare indietro, non un obiettivo da
      rincorrere. I temi restano fuori dallo scope: vanno aggiunti insieme ai loro test.
- [ ] **GUI admin client-side: 2.129 righe all'1,9%** *(reso visibile da v2.96.0)*.
      I file `.js` sotto `plugins/*/adminWebSections/` sono codice spedito e quasi
      del tutto non testato: `media.js` (381 righe), `editor.js` (316), `settings.js`
      (288), `sentinel-admin.js` (219), `analytics.js` (165), `rateLimiter-admin.js` (119).
      Con `testEnvironment: 'node'` non sono eseguibili da jest — servono un ambiente
      jsdom oppure una copertura e2e. Fanno eccezione i due file **dual-mode** di
      `adminSentinel` (`rule-form.js`, `sentinel-i18n.js`, 571 righe), che espongono
      `module.exports` dietro un guard e sono già sotto test: è il modello da seguire
      per rendere testabile il resto senza cambiare ambiente.
- [ ] **`bin/ital8cms-cli.js` a 0%** (399 righe) *(reso visibile da v2.96.0)*: il
      binario del control plane non ha test propri. `core/cliBridge/` è coperto,
      l'entry point no — parsing degli argomenti, dispatch dei sottocomandi e il
      comportamento con `--` mancante (che npm scarta in silenzio, vedi
      `docs/cli-control-plane.it.md`) non sono verificati da nulla.
- [ ] **`adminAnalytics` resta in gran parte scoperto** *(v3.3.0 ha coperto solo
      `exportFormatter`)*. Restano senza test `aggregator.js` (260 righe),
      `analyticsFileManager.js` (241), `chartDataBuilder.js` (143),
      `analyticsConfigValidator.js` (109), `fileSelector.js` (102) e `main.js` (480):
      **911 righe al 5,7%**. `chartDataBuilder` e `analyticsConfigValidator` sono puri
      e sono i prossimi candidati naturali; `analyticsFileManager` legge il filesystem.
- [ ] **`ostrukUtility` è un plugin boilerplate vuoto, ma è `active: 1`.**
      *(Constatato in v3.3.0 cercando cosa testare.)* Ogni funzione esportata
      restituisce `{}`, `[]` o una `Map` vuota: non c'è logica da verificare, e
      scrivergli dei test sarebbe cerimonia. Da decidere se **rimuoverlo**
      dall'installazione di default, **disattivarlo** (`active: 0`) o tenerlo come
      scheletro di riferimento — nel qual caso il posto giusto sarebbe accanto a
      `exampleComplete`, che è già inattivo e serve proprio a quello.
- [ ] **Scanner prescrittivo al boot** (Fase 2 del testing): verifica per ogni
      plugin attivo dei test minimi richiesti (un test per metodo esportato, uno per
      rotta incluso `access`, validazione dei JSON5, lifecycle hooks). Default
      warning, `testingStrictMode: true` per promuoverli a fatali.
- [ ] **🐞 La rimozione di `globalPrefix` è scritta a mano in TRE punti, e due usano
      `startsWith` nudo.** *(Emerso chiudendo la Fase 6 di path-zones; il maintainer ha
      scelto di tenerla inline nel gate e registrare il consolidamento.)*
      `plugins/sentinel/lib/ruleMatcher.js:80`, `plugins/rateLimiter/main.js:294` e
      `core/priorityMiddlewares/runtimeGate.js` fanno tutti la stessa cosa: togliere
      `globalPrefix` dal path prima del confronto, perché **chi compara lo toglie**
      (i due spazi di path, D-path-zones).
      **Ma i primi due lo fanno con `startsWith(globalPrefix)` nudo**, cioè senza il
      separatore: con `globalPrefix: "/my"` un path `/mysite/x` viene tagliato in
      `site/x`. È la stessa famiglia di **B5** in `REVIEW.md` (prefisso senza
      separatore). L'effetto non è un falso positivo ma una regola che **manca il
      proprio bersaglio** — silenziosamente. La versione nel gate usa
      `pathIsUnderSegment` e non ha il difetto.
      Da consolidare in un'unica funzione condivisa (nome da proporre), così le tre
      copie non possono più divergere — è il pattern che la sezione *F* di `REVIEW.md`
      indica come il filo comune di quattro difetti su ventuno.
- [ ] **`droppedComments` arriva al chiamante, ma nessun chiamante lo MOSTRA.**
      *(Metà rimanente del rilievo 5 della revisione del codice, dichiarata invece di
      lasciata implicita.)* Dalla v3.37.0 `editJson5` e `setJson5Key` restituiscono
      entrambi `droppedComments` in tutti i rami, quindi l'informazione non viene più
      **distrutta**. Ma l'audit di tutti i call site mostra che **nessuno cattura il
      valore di ritorno**: sono tutti `await setJson5Key(…)` nudi. Quindi « un commento
      perso e dichiarato » oggi è dichiarato a nessuno.
      Il consumatore naturale è **`core/migrationRunner.js`**, che ha già un logger ed è
      il contesto in cui « questa migrazione ha perso un commento, qui » interessa a un
      amministratore. Caso concreto già presente: `core/migrations/adminConfig/from-v1-to-v2.js:57`
      chiama `setJson5Key(configPath, 'menuOrder', updated)` su un **array** — se la
      lunghezza cambia, i commenti interni si perdono e nessuno lo dice. Da valutare se
      il runner debba leggere il resoconto degli step, o se ogni script debba loggarlo
      da sé (il primo è uniforme, il secondo non obbliga il runner a conoscere la forma
      di ritorno di ogni operazione).
- [ ] **🐞 `sentinel/migrations/from-v6-to-v7.js` ha la stessa famiglia di difetto
      delle rinomine testuali.** *(Emerso durante la correzione del rilievo 2 della
      revisione del codice; **fuori dal perimetro** che il maintainer aveva dato, quindi
      non toccato.)* Fa `before.replace(SHIPPED_LINE, PLACEHOLDER_LINE)`: `String.replace`
      con un pattern stringa sostituisce solo la **prima** occorrenza, e l'ancora non è
      vincolata al codice. Più difficile da innescare della versione di
      `adminAccessControl` — l'ancora è una riga **intera** con dieci spazi di
      indentazione e il blocco `{ path: […] },` completo, non una semplice chiave — ma
      il caso resta: la stessa riga presente **due volte** (una regola duplicata) ne
      vede convertita una sola, e alla riesecuzione la guardia
      `before.includes(PLACEHOLDER_LINE)` dichiara « già convertita », quindi il
      letterale residuo non viene più nominato mai.
      **`renameJson5Key` non è lo strumento giusto qui**, perché quella riga è un
      VALORE (un elemento di `match.any`), non una chiave. Lo strumento è `editJson5`
      sull'array, che dalla v3.37.0 ricorre per indice **anche dentro gli elementi** e
      ne preserva i commenti: la correzione del rilievo 1 ha reso disponibile la strada
      pulita che prima non c'era. Da valutare insieme al resto delle migrazioni di
      `sentinel`.
- [ ] **🐞 Gli harness di boot riscrivono il `ital8Config.json5` VIVO con
      `JSON.stringify`, e lo ripristinano solo in `afterAll`.** *(Emerso verificando la
      Fase 4 di path-zones: due test fallivano e la causa era lo stato lasciato da una
      run precedente interrotta.)* `spawnServer()` in `tests/integration/dirListing.test.js`
      — e lo stesso schema in `httpVerbs`, `hideExtension`, `rejectNonCanonicalPaths`,
      `httpsServer` — fotografa il file, ci scrive sopra
      `JSON.stringify(testConf, null, 2)` e lo riscrive da `originalRaw` alla fine. Due
      conseguenze: **(a)** durante la run il config vivo dello sviluppatore è
      riserializzato, cioè **senza i suoi 230 commenti**; **(b)** se la run è
      interrotta (worker ucciso, Ctrl-C, `afterAll` non eseguito) quel file **resta**
      riserializzato e puntato alle fixture — trovato così: `httpPort: 19310`
      (il `PORT_OFF` di `dirListing`), `wwwPath: "/tests/www"`, `activeTheme:
      "themeForTesting"`, zero commenti. **Seconda ricaduta il 2026-11-01**, durante
      la Fase 5 di json5-key-operations: `httpPort: 19311`, `activeTheme:
      "themeForTesting"`, `rejectNonCanonicalPaths: false`,
      `https.hotReload.debounceMs` **sparita** e `cli.socketPath` puntato a
      `/tmp/ital8cms-sentinel-int-….sock` — quest'ultimo nomina una suite che
      l'elenco qui sopra **non ha**, quindi lo schema è più diffuso di quanto
      registrato. Innescata da un `npx jest` **nudo**, che rastrella anche gli
      `.spec.js` di Playwright esclusi da `tests/jest.config.js`: la suite di
      progetto (`--config=tests/jest.config.js`) resta verde e **non** distrugge il
      vivo.

      ⚠️ **TERZA RICADUTA, il 2026-12-16.** Il config vivo è stato trovato di nuovo
      distrutto — `httpPort: 19540`,
      `cli.socketPath: "/tmp/ital8cms-sentinel-int-….sock"`, `cli.socketMode: "0600"`,
      **zero commenti** — e `themesManagment` → « preserva i commenti JSON5 » è
      fallito di nuovo, su un file che non ne ha. Ripristinato mettendo da parte il
      file sporco e lasciando che il `globalSetup` lo rigenerasse dal `.default`:
      247 commenti e `httpPort: 3000` tornati.
      *(Il file sporco è conservato FUORI dal repository, in
      `/tmp/ital8Config.json5.sporco-20261216`: dentro finirebbe in un commit, e
      non è né un file di progetto né un file ignorato. I valori che lo
      caratterizzano sono comunque quelli citati qui sopra.)*

      ⚠️ **E UNA MIA AFFERMAZIONE RITIRATA, perché la misura l'ha smentita.** Avevo
      scritto qui che questa ricaduta « smentisce l'attenuante » sopra — cioè che il
      danno fosse arrivato da una suite lanciata **con** `--config
      tests/jest.config.js`. **Non è vero**: misurato subito dopo il ripristino, una
      suite completa con quel config lascia il vivo **intatto** (247 commenti,
      `httpPort: 3000`, 227 suite verdi). L'attenuante regge, e la smentita era un
      salto: avevo attribuito alla suite un danno di cui conoscevo solo l'**esito**,
      non l'**autore**.
      **Resta quindi aperto chi l'abbia sporcato in quell'occasione** — i candidati
      sono un'esecuzione mirata di una singola suite di integrazione (che non passa
      dagli `afterAll` delle altre) oppure una run interrotta. È l'informazione che
      manca per chiudere la voce, e nessuno l'ha ancora misurata.

      **Il perimetro è più largo di quanto l'elenco dica**: scrivono
      `ital8Config.json5` **undici** file di `tests/integration/` — ai cinque già
      elencati si aggiungono `globalPrefix`, `httpsDiagnostics`, `bootLifecycle`,
      `pluginNpmInstall`, `sentinelEnforcement`, `cliBridge` — più
      `plugins/admin/tests/integration/pluginsInstall.dryRun.test.js`.

      **E una causa che l'analisi originale non nomina:** anche un ripristino
      *riuscito* perde i commenti, se passa da `core/saveJson5.js` con un **oggetto**
      — quella funzione riscrive il file con l'header standard e `JSON.stringify`.
      Un test che « rimette a posto » i valori così lascia un file corretto nei valori
      e **privo di commenti**: esattamente lo stato osservato. Il ripristino va fatto
      dal **testo grezzo** fotografato, oppure con le operazioni chirurgiche
      (`setJson5Key` / `editJson5`). E il danno è silenzioso finché non lo nota un
      test che *pretende* quei commenti (`themesManagment` → « preserva i commenti
      JSON5 »), che allora fallisce per una causa che non ha niente a che vedere con sé.
      Il ripristino dal `.default` risolve, ma nessuno sa che va fatto. Due strade:
      scrivere il config di prova in una **copia** e lanciare il server con un override
      (nessuna scrittura sul vivo), oppure registrare il ripristino su
      `process.on('exit')` invece che nel solo `afterAll`. La prima è la vera
      correzione; la seconda limita i danni. Stessa famiglia della voce qui sotto.
- [ ] **Safety net filesystem nei test**: hook che verifichi che nessun test scriva
      dentro `plugins/*/` o `themes/*/` reali (oggi è solo una convenzione).

## 6. Sicurezza

Fonte: `docs/roadmap.it.md` punto 17 — *Modello di sicurezza completo per il clone Git*.

La mitigazione attuale (URL SSH riservati al ruolo root) è **volutamente parziale**.
Da affrontare in una review dedicata:

- [ ] **Audit log dei cloni** con utente, URL, protocollo, esito, timestamp.
      *(Parzialmente presente: `pluginInstallLog.json5` / `themeInstallLog.json5`.)*
- [ ] **Scenari multi-tenant**: la restrizione a role 0 non basta se più clienti
      condividono lo stesso utente di sistema e la stessa chiave SSH.
- [ ] **Flag di configurazione** per disabilitare del tutto SSH a livello di sistema
      (`allowSshClone`), indipendentemente dal ruolo.
- [ ] **Host whitelist** opzionale (es. solo `github.com`/`gitlab.com`).
- [ ] **Affidabilità headless dell'SSH**: `GIT_SSH_COMMAND` con `BatchMode=yes` e
      `StrictHostKeyChecking` per errori deterministici quando la chiave manca, ha
      passphrase senza agent, o l'host non è in `known_hosts`.
- [ ] **Supporto PAT/token gestiti** come alternativa granulare alla chiave del
      server (credenziali per-installazione invece dell'identità della macchina).

### Lock per `backup.js` e `restore.js` — esenzione dichiarata da `idleWatch` (v3.55.0)

Fonte: `plugins/idleWatch/EXPLAIN.it.md` → *Limitazioni*, e il censimento
`tests/unit/idleWatch/rebootSafetyCensus.test.js`.

`idleWatch` veta un riavvio non presidiato mentre un **self-update** è in corso,
perché `scripts/update.js` lascia `.update.lock` nella radice. `backup.js` e
`restore.js` **non lasciano alcuna traccia**: girano come processi separati e sono
quindi invisibili al veto.

**Esenzione concessa dal maintainer (2026-12-07), con la sua condizione:** un solo
sistemista, entrambi i comandi lanciati a mano, fuori dalla finestra notturna, e
l'aggiornamento del CMS è manuale e non si sovrappone a quello automatico di NixOS.

- [ ] **Quando l'esenzione scade** — il backup diventa schedulato, oppure parte da
      un'altra mano (una GUI admin, un hook, un secondo operatore) — dotare
      `backup.js` e `restore.js` dello **stesso lock** di `update.js`, e leggerlo in
      `plugins/idleWatch/lib/internalJobsProbe.js`.
      *Priorità fra i due: `restore.js` per primo — un ripristino interrotto lascia
      l'installazione a metà, un backup interrotto lascia solo uno snapshot da
      buttare.*
- [ ] Rivalutare `depsSync.js`, oggi esente perché l'invocazione automatica avviene
      **dentro** `update.js` (che tiene già il lock): resta scoperto solo il lancio
      manuale.

### Chiavi di sessione — lavoro derivato dalla correzione di A2 (v3.39.0)

- [ ] **Generare chiavi casuali alla MATERIALIZZAZIONE di `koaSession.json5`, così
      il percorso di autoguarigione dei config non si autodisabiliti.**
      *(Emerso implementando il gate `[SESSION]`: è l'idea che il maintainer aveva
      proposto per prima e che avevo dichiarato **assorbita** dal gate. Non lo è, e
      un test preesistente lo ha dimostrato.)*
      Il ciclo di vita dei config esiste per far **rinascere** un vivo mancante dal
      suo `.default` — il commento in `index.js` dice che bastava un `git clean -X`
      o un ripristino parziale da backup perché l'avvio morisse. Per `koaSession`
      quella rinascita produce ora chiavi **pubbliche**, quindi il gate ferma il
      boot: l'installazione non muore più con uno stack trace grezzo (bene) ma
      **non si rialza da sola** (meno bene), e chi ha perso più config del core si
      risana in **due** avvii invece di uno.
      Se la materializzazione di questo file generasse chiavi vere invece di
      copiare i segnaposti, i tre percorsi migliorerebbero insieme: clone fresco →
      gate `[INIT]` → wizard (invariato); installazione che perde il vivo → torna
      su **sicura**, con le sole sessioni invalidate; config scritto a mano con
      `CHANGE_ME_` → il gate scatta comunque. I due meccanismi sono
      **complementari**, non alternativi.
      **Da sciogliere prima di scrivere:** `core/materializeFromDefault.js` è un
      copiatore **generico** condiviso con `ital8Config`/`adminConfig` e con i
      descrittori di plugin/temi, quindi la generazione non va dentro di lui — serve
      un passo dedicato subito dopo, per questo solo file (nome da proporre). E va
      deciso se `tests/globalSetup.js` possa allora **smettere** di ruotare le
      chiavi da sé, diventando la materializzazione a farlo.
- [ ] **Valutare le chiavi di sessione da variabile d'ambiente**, come il commento
      del `.default` già suggerisce.
      *(Nota collaterale della scheda A2, non affrontata nella v3.39.0.)* Rimuoverebbe
      la classe di problema alla radice invece di presidiarla, ed è la strada normale
      per il multi-istanza — dove oggi le chiavi vanno inserite a mano identiche su
      ogni nodo (voce « Inserisci chiavi esplicite » del wizard). È una decisione di
      configurazione che merita il suo intervento: non va mescolata con una fix.
- [ ] **Il livello `weak` guarda solo la LUNGHEZZA.**
      *(Scelta deliberata della v3.39.0, registrata per non farla passare per
      completezza.)* La soglia è `MIN_SESSION_KEY_LENGTH` (16), riusata dal wizard
      invece di inventarne una nuova. Una chiave lunga ma povera — venti caratteri
      tutti uguali, o una parola di dizionario — è classificata `ok`. Aggiungere un
      criterio su classi di caratteri o entropia è possibile, ma **ogni irrigidimento
      del livello `weak` è un rischio di falso positivo** su una chiave legittima, e
      un box che grida al lupo è il modo più rapido per insegnare a ignorarlo. Da
      riprendere solo con casi reali in mano.

- [ ] **La priorità dei pattern dipende dal TIPO, non dalla specificità.**
      *(Residuo dichiarato di `REVIEW.md` → A3, ereditato da A4 e non chiuso con
      esso, v3.43.0.)* `getPatternInfo` assegna 1000/500/300/100 per esatto /
      regex / wildcard singolo / wildcard ricorsivo, e `findMatchingRule` usa `>`
      (non `>=`): **a parità di priorità vince il primo incontrato**, cioè
      l'ordine di inserimento nell'oggetto. Misurato: `/x/**` batte `/x/y/**` su
      `/x/y/z`, e una custom `/**` batte una hardcoded `/admin/**`.
      La frase « in caso di conflitto vince la regola più specifica », scritta nei
      commenti di `accessControl.default.json5` e in `CLAUDE.md`, era **falsa**: la
      prima è stata corretta nella v3.43.0, la seconda pure, ma il comportamento
      resta quello.
      **Non è più sfruttabile per il pannello** (il `baseline` delle zone vive in
      codice e le sonde di `accessInvariantCheck` lo verificano a ogni
      caricamento), ma fuori da quelle zone un amministratore può ancora vedere
      applicata la regola che non si aspetta.
      I due rimedi, da valutare insieme: **fascia di priorità riservata** alle
      hardcoded (offset `+10000` in `loadRules`, così l'immutabilità è una
      proprietà del codice e non dell'ordine delle chiavi) e **tie-break sulla
      specificità** (a parità, vince il pattern più lungo o con più segmenti
      fissi). Cambiano la risoluzione delle regole per **tutti** e sette i
      consumatori del matcher: meritano un intervento dedicato, non una coda ad
      A4.
- [ ] **`core/patternMatcher` compila regex arbitrarie senza guardia ReDoS,
      `sentinel` sì.** *(Asimmetria notata chiudendo A4, v3.43.0.)*
      `plugins/sentinel/lib/ruleValidator.js → compileRegex()` rifiuta i corpi a
      rischio di **backtracking catastrofico** (`hasCatastrophicBacktracking`)
      prima di compilarli; `core/patternMatcher.matchRegex()` fa `new RegExp(...)`
      su qualunque cosa. I corpi arrivano da file di configurazione — quindi da
      chi ha già accesso admin, che è il motivo per cui non è una vulnerabilità —
      ma una regola scritta male può bloccare il thread **a ogni richiesta**, e lo
      stesso progetto ha già la guardia a due cartelle di distanza. Valutare se
      spostarla in `core/` e usarla in entrambi i punti (stessa forma del
      consolidamento di `isPathSafe` in B5).
- [ ] **Valutare se far servire le challenge ACME a Koa anche sulla porta 80**,
      eliminando il server HTTP grezzo del redirect. *(Alternativa « B » valutata
      chiudendo `REVIEW.md` → A7, v3.42.0; scartata per quell'intervento perché è una
      modifica architetturale e non una correzione.)*
      Oggi, con `AutoRedirectHttpPortToHttpsPort: true`, la porta 80 è servita da un
      `http.createServer` scritto a mano: **non passa dall'applicazione Koa**, quindi
      non ha davanti né il gate dei path canonici — che rifiuterebbe `..` da sé — né
      il safety net che Koa mette attorno agli handler. È l'unico pezzo di codice del
      progetto esposto a Internet senza alcuno strato, ed è il motivo per cui A7
      esisteva.
      **Il contro, che va pesato prima:** montare la catena Koa in chiaro sulla porta
      80 renderebbe raggiungibili senza TLS cookie e sessioni. Il server minimale è
      minimale **di proposito**. Una via di mezzo è una mini-app Koa dedicata alla
      sola porta 80 (redirect + challenge), che avrebbe i gate senza esporre i
      plugin.
      *Nota:* la duplicazione della lettura del token è **già** stata risolta
      (`readAcmeToken`, fonte unica per entrambi i rami); qui resta solo la questione
      dei due server.

- [ ] **Sotto `backups/` convivono ORA TRE schemi di nomi, e nessuno pota gli
      altri.** *(Il terzo è arrivato chiudendo B3, v3.45.0.)* `backup-*` sono gli
      snapshot a comando (`npm run backup`, gli unici che `backup-list`,
      `restore` e `backup-manager` vedono); `init-*` sono i backup automatici del
      wizard di installazione, che quei comandi **non** vedono e che quindi non
      vengono mai potati (già registrato in `docs/backup-strategie.it.md`); e ora
      `systemSettings/` sono le copie che la GUI fa prima di modificare
      `ital8Config.json5`.
      Tre meccanismi, tre convenzioni, una sola cartella e nessuna politica di
      ritenzione comune. Da unificare: un unico registro di cosa c'è sotto
      `backups/`, con chi l'ha creato e una potatura che li conosca tutti.

- [ ] **Rendere vera la distinzione fra il ruolo 0 e il ruolo 1** restringendo a
      `[0]` le operazioni che scrivono **codice eseguibile**: `pagesManagment`
      (creazione/modifica pagine `.ejs`), `pluginsInstall` e `themesInstall`.
      *(Strada (b) di `REVIEW.md` → C7; nella v3.48.0 è stata presa la (a), cioè
      dirlo nella documentazione.)*
      Oggi i due ruoli sono **equivalenti dal punto di vista della sicurezza**: un
      `.ejs` è codice eseguito dal server, quindi chi può scrivere una pagina può
      eseguire codice, e chi può installare un plugin da un repo arbitrario lo
      esegue al boot successivo. Il ruolo 1 conserverebbe la gestione di utenti,
      contenuti e configurazione.
      **Costo:** ~15 dichiarazioni `access` più l'aggiornamento dei test.
      **Quando:** ora — la condizione era l'uscita dall'alpha, e la versione è
      `0.0.1-beta.x`. Da pianificare: la distinzione fra
      « amministra il sito » e « amministra il server » diventa quella che rende
      utile avere due ruoli — prima è un vincolo senza beneficiario.

## 7. Dipendenze

Fonte: `docs/roadmap.it.md` punto 16 — aggiornamenti rinviati dal bulk del 2026-05-19.

**Ultimo audit: 2026-12-13** — `npm audit` segna **14 advisory** (12 moderate, 2 alte,
nessuna critica), che sono però **5 advisory distinte** su 5 pacchetti: npm conta i
pacchetti colpiti, non i problemi, e `jest`/`nodemon` si tirano dietro mezza catena.
Conferma indipendente dagli alert Dependabot appena accesi, che ne elencano
**esattamente 5** (2 `glob`, 2 `minimatch`, 1 `zod`). Fatto in questo giro: `nodemon`
spostato in `devDependencies` (era fra le dipendenze di produzione, vedi la voce
sotto), alert e security update Dependabot **accesi**, `dependabot.yml` passato ai
`directories` con wildcard. Non fatto, per decisione: le 12 moderate di sviluppo e le
2 alte di `zod` — entrambe hanno la loro voce qui sotto, con il trigger per riprenderle.

**Giro di routine precedente: 2026-11-22** (v3.41.0) — `npm outdated` pulito su root e
`plugins/adminMedia` tranne `ccxt` (allora escluso per policy; dalla v3.58.0 il
plugin non è più in questo repository), **due major** inclusi
(`ejs` 7.0.2, `nodemailer` 10.6.1) e `npm audit` da **25 a 21** advisory: la sola
**critica** del progetto è chiusa (era `handlebars` 4.7.9) e un'alta è sparita
(`nodemailer`). Le 21 che restano hanno tutte come « fix » un **downgrade**, e sono
elencate nella voce qui sotto.

⚠ **`npm audit` e `npm outdated` guardano insiemi diversi: servono entrambi, a ogni
giro.** Misurato in **entrambe** le direzioni, in due giri distinti. (a) L'audit non
vede ciò che non è ancora in database: la 2.3.0 di `multer` chiude **quattro CVE** —
fra cui un crash di processo da una sola richiesta (`CVE-2026-77078`, CVSS 7.5) — e
`npm audit` su una cartella con la sola `multer@2.2.0` rispondeva `found 0
vulnerabilities`; le ha fatte emergere `npm outdated`. (b) `npm outdated` non vede le
**transitive**, che elenca solo le dirette: oggi `qs` (via `koa-bodyparser` →
`co-body`) e `brace-expansion` erano vulnerabili e **già risolvibili dentro i range
dichiarati** — le ha chiuse `npm audit fix`, e nessuna delle 9 PR Dependabot aperte le
nominava. (c) **E c'era un terzo insieme, che non guardava nulla.** Il 2026-12-13 si è
misurato che gli alert Dependabot del repository erano **spenti**:
`GET /repos/.../vulnerability-alerts` → 404, `automated-security-fixes` →
`{"enabled": false}`, e l'API degli alert → 403 « Dependabot alerts are disabled for
this repository ». Dependabot faceva **solo** version update, il giro del lunedì:
nessuna PR di sicurezza è mai stata aperta in tutta la vita del repository. È la causa
— misurata, non ipotizzata — della frase qui sopra « nessuna delle 9 PR Dependabot
aperte le nominava »: non era una lacuna del database, era la funzione spenta. Accesa
il 2026-12-13. Da quel momento le PR di sicurezza arrivano **fuori** dalla finestra del
lunedì: i security update ignorano `schedule` e `open-pull-requests-limit`, e usano
sempre il default branch.


- [ ] **`koa-session` → `zod` (2 alte, PRODUZIONE): si lascia, e stavolta la ragione è
      misurata su tre fronti.** Aggiorna e sostituisce la voce precedente, che diceva
      « il fix proposto da npm è un downgrade in tutti e tre i casi » (vero alla
      v3.41.0).
      - **Non è raggiungibile dal traffico.** `koa-session` usa `zod` in **un punto
        solo** — `dist/commonjs/index.js:188`, `SessionOptions.parse(options)` dentro
        `createSession()` — che gira **una volta al montaggio**, sulle opzioni lette da
        `koaSession.json5`. Il middleware per-richiesta che la factory restituisce non
        chiama `zod`; lo schema non contiene array né `.max()`; nessun file del progetto
        importa `zod`. L'advisory (`GHSA-mrhx-c7xc-m3w5`, memoria esaurita validando
        collezioni sovradimensionate) è quindi vera **per range di versione** e inerte
        **per esposizione**.
      - **Forzare `zod` 4 non è rischioso: non funziona.** Misurato con un `overrides`
        vero (`{"zod": "^4.6.6"}`) in una cartella usa-e-getta, con la risoluzione
        verificata: `TypeError: zod_1.default.function(...).args is not a function` a
        `koa-session/dist/commonjs/index.js:83`. **Al `require`**, non al mount: il CMS
        non parte affatto. `zod` 4 ha rimosso `.args()`/`.returns()` e `koa-session@7.0.2`
        li usa in nove punti dello schema.
        ⚠ **Il tranello della misura, da non ripetere:** `npm install zod@4` accanto a
        `koa-session` **non forza niente** — npm annida
        `koa-session/node_modules/zod@3.25.76`, perché `^3.24.1` non ammette la 4. La
        prima prova diceva « sessione funzionante » perché stava misurando `zod` 3 due
        volte. Serve un `overrides` reale, e va verificata la versione che
        `koa-session` risolve davvero.
      - **Upstream non ha una data.** L'issue [koajs/session#239](https://github.com/koajs/session/issues/239)
        (2026-11-12, aperta) riporta esattamente quell'errore con una patch
        `patch-package` già scritta; un secondo utente si è aggiunto il 27/11. Nessuna
        PR, e il repository è fermo: ultimo commit 2025-04-06 (un README), ultimo cambio
        di codice 2025-01-19, cioè la 7.0.2 stessa.
      - Scartate: `patch-package` (chiude l'audit ma si rompe in silenzio alla prossima
        release), `koa-session@6.4.0` (pubblicata 2023-02-04: toglie `zod` e quindi
        l'advisory, al prezzo di un major indietro su un middleware di sessione).
      **Da riprendere quando `koa-session` passa a `zod` 4**, non prima.
- [ ] **`glob`/`minimatch` (12 moderate, SOLO sviluppo): si aspetta che `jest` allarghi
      il suo range — decisione del maintainer, 2026-12-13.** Le versioni corrette
      **esistono** (`glob` 14.0.6+, `minimatch` 11.0.8+), e misurato su una copia del
      manifest i due `overrides` già presenti, portati a `^14.0.6` e `^11.0.8`, fanno
      scendere l'audit **da 14 a 2** — senza alcun downgrade. Non applicato:
      `jest@30.5.2` dichiara `glob: ^13.0.6` e `nodemon@3.1.14` dichiara
      `minimatch: ^10.2.1`, quindi l'override darebbe a entrambi un major che non hanno
      mai dichiarato — la stessa obiezione che vale per `zod`, su un albero che **non
      tocca il codice spedito**.
      **Trigger per riprendere:** una release di `jest` che allarghi il range di `glob`
      (e una di `nodemon` per `minimatch`). A quel punto la correzione arriva da sé e
      gli `overrides` si **tolgono**, non si alzano.
      *Nota storica:* la vecchia conclusione « il fix proposto da npm è un downgrade »
      non vale più — era vera finché le patch non esistevano, e il presidio che lo ha
      scoperto è stato rifare la misura invece di rileggere questa voce.
- [x] ~~**`nodemon` fra le dipendenze di PRODUZIONE**~~ — spostato in `devDependencies`
      il 2026-12-13. Serve solo a `npm run dev`, ma stando in `dependencies` finiva
      installato da un `npm install --production`, portandosi dietro il `minimatch`
      vulnerabile: l'audit di produzione segnava 4 advisory, di cui 2 di uno strumento
      di sviluppo. Dopo lo spostamento l'audit di produzione segna **solo** la coppia
      `zod`/`koa-session`. Verificato prima di muoverlo: `tests/unit/engineFloorCensus.test.js`
      scandisce gli alberi `node_modules` installati e **non** il campo `dependencies`,
      quindi nessun punto cieco nuovo nel censimento del floor; e nessuno script del
      progetto installa con `--omit=dev`, quindi `npm run dev` continua a funzionare su
      un clone di sviluppo.
- [x] ~~**`ccxt`** (plugin `ccxt`), `4.5.58` → `4.5.93`~~ — **non più di questo
      repository.** Il plugin è stato spostato in
      [`ital8cms-plugin-ccxt`](https://github.com/italopaesano/ital8cms-plugin-ccxt)
      (v3.58.0) e `ccxt` è uscito dal `package.json` di root: l'aggiornamento, se
      serve, si fa là. L'esclusione dalla regola 12 di `CLAUDE.md` decade con esso
      — e dalla v3.63.0 la regola 12 non esiste più del tutto (vedi la voce
      `better-sqlite3` qui sotto).
- [x] ~~**`inquirer` 8.2.7 → 13.x**~~ — **già fatto in un intervento precedente**: la
      dipendenza dichiarata è `^14.0.2` (installata `14.0.2`). Il passaggio è avvenuto
      senza il rewrite verso `@inquirer/prompts` che questa voce dava per necessario:
      `scripts/init.js` e `scripts/lib/configWizard.js` usano
      `require('inquirer').default` e continuano a chiamare `inquirer.prompt([...])`,
      cioè l'interop CommonJS del pacchetto ESM. Voce rimasta indietro rispetto al
      codice.
- [ ] **`inquirer` 14.3.1 → 15.0.0 — IN ATTESA, e la ragione è il floor di Node.**
      PR dependabot #413, **non mergiata per decisione del maintainer** (2026-12-13).
      Delle tre rotture dichiarate da inquirer 15, due **non ci toccano** — verificato:
      zero occorrenze di `@inquirer/core`/`usePagination` nel codebase, e nessun
      `disabled:` nelle nostre `choices`. La terza sì: inquirer 15 esige
      `^22.22.2 || ^24.15.0 || >=26.0.0`, mentre `ital8cms` dichiara `>=22.13.0`.
      Misurato con `semver`, il nostro range ammette **quattro finestre che inquirer 15
      rifiuta**: 22.13–22.22.1, tutta la 23.x, 24.0–24.14 e tutta la 25.x. **La macchina
      di sviluppo gira Node 22.22.0**, dentro la prima finestra: mergiare oggi
      produrrebbe `EBADENGINE` lì. Il **CI passerebbe comunque**, perché la matrice usa
      `22.x`/`24.x`, che risolvono all'ultima della linea — è il caso in cui il verde
      nasconde il problema invece di segnalarlo. **Nessuna urgenza di sicurezza:**
      `inquirer` non compare in `npm audit`.
      *Da riprendere insieme alla decisione di alzare il floor di Node, che è una
      restrizione visibile all'utente e non un bump di routine: in quel momento si merga
      #413 e si allinea `engines`.*
- [ ] **`better-sqlite3`** (plugin `dbApi`, oggi `active: 0`): alla riattivazione,
      valutare la versione corrente (range del plugin `^9.2.2`, latest 12.x con
      cambi di ABI) con install e test mirati.
      *L'avviso sulla build nativa vive ora in
      [`plugins/dbApi/README.it.md`](./plugins/dbApi/README.it.md), accanto al plugin che
      riguarda. La **regola 12 di `CLAUDE.md` è stata ritirata** (v3.63.0): la sua parte
      operativa era inerte, perché `better-sqlite3` non è nel `package.json` di root né
      nel lock né installato, quindi l'`ignore` di Dependabot agiva su un pacchetto che
      Dependabot non vede. Una regola inerte che sembra una policy è peggio di nessuna
      regola: fa credere che qualcosa sia presidiato.*
- [ ] **`adminMedia` — impostare `fieldArrayIndexLimit` nei `limits` di multer.**
      La 2.3.0 introduce il limite ma il suo default è **`Infinity`** (README della
      2.3.0 riga 300; il controllo in `make-middleware.js:224` gira solo se la chiave
      è dichiarata), e `adminMedia` passa `limits: { fileSize: maxSize }` e nient'altro
      (`main.js:131`). Quindi l'aggiornamento **non chiude da solo** la CVE dell'indice
      d'array (`GHSA-535w-7cp7-47q4` / `CVE-2026-82333`, CVSS 7.5): il rimedio
      ufficiale è in **due** parti, aggiornare *e* impostare il limite.
      Misurato su `append-field`: `a[4294967294]` materializza un `Array(len=4294967295)`
      (da 2³²−1 in su il nome ricade su una normale chiave d'oggetto, quindi l'indice
      utile all'attacco è proprio quello sotto il tetto), e un secondo campo con chiave
      **non** numerica sullo stesso oggetto base forza la conversione array→oggetto,
      che itera l'intera lunghezza in modo **sincrono**. Costo misurato su indici
      piccoli: 1e5 → 2,5 ms, 1e6 → 24,7 ms, 1e7 → 245 ms (lineare, ~24,5 ns per
      indice) ⇒ estrapolato al tetto, **≈ 105 s di event loop bloccato** da una sola
      richiesta. Avviene **dentro il parsing**, prima dell'handler: non serve che il
      codice di `adminMedia` legga `ctx.request.body`. Mitigazione presente oggi: la
      rotta sta dietro reserved gate + CSRF + `requiresAuth` con ruoli `[0, 1]`. Da decidere: quale
      indice massimo serve davvero ai nomi di campo del pannello (nessuna sezione usa
      la sintassi `a[n]`, quindi un valore basso sembra sufficiente) e se la chiave
      vada esposta in `pluginConfig.json5` invece che cablata.
      *Fonte: giro dipendenze v3.24.0. Non applicata lì perché è una modifica al codice
      di un plugin, cioè una scelta del maintainer — stesso trattamento di
      `urlRedirect`/`HEAD` in v2.94.0.*

### 🐞 `koa-classic-server` — `dirListing.enabled: false` disabilitava anche la risoluzione del file indice → **CORRETTO in v5.2.0**

Fonte: intervento *superficie riservata / assetto vetrina*.
**Dipendenza mantenuta dal team → corretta nel modulo, NON aggirata (CLAUDE.md regola 4).**

- [x] **Segnalato al maintainer** (Italo Paesano) → **release `5.2.0`**.
- [x] `npm install koa-classic-server@5.2.0` (`package.json` → `^5.2.0`). Suite completa verde.
- [x] **Fix verificato in entrambe le direzioni** con una riproduzione mirata, prima sulla
      5.1.0 e poi sulla 5.2.0 (cartella con indice + cartella senza, così si distingue
      «l'indice è tornato» da «il listing è stato riacceso», che sarebbe una regressione):

      dirListing.enabled: false        5.1.0    5.2.0
        /            (con indice)       404  →   200 ✅
        /sotto/      (con indice)       404  →   200 ✅
        /pagina.ejs  (file diretto)     200      200
        /senza-indice/ (nessun indice)   —       404 ✅ (nessun listing: lo switch fa
                                                         ancora il suo mestiere)

**Riattivazione completata**, con una deviazione dal progetto originale:

- [x] `index.js`, static server di `/www`: legge la chiave invece del `true` cablato.
      Forma scelta: `ital8Conf.dirListing?.wwwPath === true` (non `!== false`) — chiave
      assente ⇒ spento, coerente col default: una chiave di sicurezza non si accende
      per omissione.
- [x] `ital8Config.default.json5`: chiave `dirListing: { wwwPath: false }`,
      `schemaVersion` 4 → 5. **Default `false`, non `true`**: con l'elenco acceso la
      radice di un sito senza `index.ejs` è essa stessa un elenco e `/media/` enumera
      ogni file caricato (misurato). Aggiunta top-level ⇒ il merge additivo la propaga
      alle installazioni esistenti, nessuna migrazione.
- [x] ~~`handlePublicOnly`: terzo passo~~ → **NON si fa, ed è la decisione**. `admin` e
      `reserved` sono *stato di superficie*; `dirListing.wwwPath` è una *preferenza del
      sito* che la macro non possiede. Una macro reversibile che modifica in modo
      permanente una chiave altrui o non la ripristina (e `off` non riporta
      l'installazione dov'era) o la ripristina a un valore fisso (e può **accendere**
      l'elenco dove era stato spento apposta). Il default `false` rende comunque il
      passo inutile in vetrina. Motivazione scritta nel codice e nel doc.
- [x] `docs/cli-control-plane.it.md`: l'avviso è diventato la spiegazione del perché
      quel passo non esiste.
- [x] `tests/integration/dirListing.test.js` (+8): entrambi i valori, su server reale,
      interrogando sia directory **con** indice sia **senza** — «l'indice è tornato» e
      «l'elenco è stato riacceso» sono esiti diversi e solo il primo è voluto.

**Conseguenza valutata e accettata:** su un'installazione `production` pulita `www/` è
vuota per progetto (git-ignored, il wizard non ci mette nulla), quindi ora `GET /`
risponde **404** invece dell'elenco di `.gitkeep`. Più onesto, ma il primo avvio perde
il suo "funziona!" accidentale. La segnaposto che lo restituiva (v3.21.0) è stata
**rimossa in v3.25.0**: il 404 è il comportamento voluto. Vedi §4 → *pagina segnaposto
di primo avvio*.

**Root cause** — in `node_modules/koa-classic-server/index.cjs`, ramo directory:

```js
if (stat.isDirectory()) {
    if (options.dirListing.enabled) {
        // ...trailing-slash redirect...
        // ricerca del file indice (options.index) → serve il file trovato
        // nessun indice → mostra il listing
    } else {
        await sendErrorPage(ctx, 404);   // ← l'indice non viene MAI cercato
    }
}
```

La ricerca dell'indice vive **dentro** il ramo `enabled`, quindi `enabled: false`
cortocircuita a 404 prima di guardare `options.index`.

**Comportamento atteso:** `dirListing.enabled` dovrebbe governare **solo il fallback
listing**. Con `enabled: false` e `index: ["index.ejs"]` una directory che contiene
l'indice deve servirlo (200); il 404 deve scattare **solo** quando nessun indice
corrisponde.

**Riproduzione minima** (verificata):

```js
kcs(dir, { index: ['index.ejs'], dirListing: { enabled: true  }, /* … */ }) // GET / → 200, serve index.ejs
kcs(dir, { index: ['index.ejs'], dirListing: { enabled: false }, /* … */ }) // GET / → 404 ❌
```

**Sistemi affetti:** qualunque sito che voglia servire una homepage **senza**
esporre il directory listing — cioè la configurazione normale di un sito in
produzione. Oggi le due cose non sono separabili.


### ✅ `urlRedirect` — un `HEAD` su un path redirezionato non seguiva il redirect

**RISOLTO in v3.4.0.** La descrizione resta come traccia di come il difetto è stato
trovato e misurato; le scelte prese sono in fondo.

Fonte: emerso aggiornando `koa-classic-server` alla **5.3.0** (v2.94.0), che porta
`HEAD` nel default di `options.method`. **Non è un bug del modulo:** il codice è
nostro, `plugins/urlRedirect/main.js` → `getMiddlewareToAdd()`.

Il middleware si autoesclude su qualsiasi verbo diverso da `GET`
(`if (ctx.method !== 'GET') { await next(); return }`), scelta corretta finché il
server statico rifiutava `HEAD` e la richiesta finiva comunque 404. Ora che `HEAD`
è servito, il redirect viene **scavalcato**: la richiesta prosegue e il file
originale risponde 200.

Misurato su server reale, con una regola temporanea `/robots.txt → /sitemap.xml`:

```
GET  /robots.txt  → 301  (Location: /sitemap.xml)   ✅
HEAD /robots.txt  → 200  (nessun Location)          ❌ serve la risorsa da cui si sta redirezionando
```

RFC 9110 §9.3.2 vuole che `HEAD` rispecchi `GET`: stesso status, stessi header,
nessun corpo. Qui i due verbi divergono sia nello status sia in `Location`. Chi
legge il sito con `HEAD` — cache, reverse proxy, link-checker, crawler — non vede
il redirect e continua a considerare valido il vecchio URL.

- [x] Guard esteso a `HEAD` (`ctx.method !== 'GET' && ctx.method !== 'HEAD'`). Non era
      in realtà una decisione a due uscite: RFC 9110 §9.3.2 definisce `HEAD` come `GET`
      senza corpo, quindi « lasciare che `HEAD` non rediriga » significava tenere una
      violazione, non scegliere una convenzione.
- [x] Un `HEAD` redirezionato **incrementa** l'`hitCounter`. Il contatore si documenta
      da sé come « quante volte ogni regola è **usata** », e un `HEAD` a cui si è
      risposto 301 l'ha usata. L'alternativa avrebbe richiesto di scrivere un caso
      speciale su `HEAD` nel punto del conteggio — cioè re-introdurre, nelle
      statistiche, la stessa divergenza appena corretta nel redirect.
- [x] Test di regressione: `tests/unit/urlRedirect/middleware.test.js`, 12 test. È la
      **prima copertura del middleware** del plugin — i tre file preesistenti coprivano
      le librerie (`redirectMatcher`, `configValidator`, `hitCounter`) ma non il codice
      che le orchestra, ed è esattamente lì che stava il difetto. Il test esercita
      `loadPlugin()` su una **cartella plugin temporanea** con regole vere, così il
      `redirectMap.json5` vivo non serve e non viene toccato.

**Verifica anti-vacuità:** tre mutazioni applicate al codice corretto uccidono i test —
ritorno al guard solo-`GET` (4 rossi), guard rimosso del tutto (6 rossi), `HEAD` che
redirige ma non conta (1 rosso).

## 8. Direzioni ampie

Non sono debito, ma direzioni: il dettaglio vive in
[`docs/roadmap.it.md`](./docs/roadmap.it.md) e non è duplicato qui.

- [x] ~~**🐞 `touches` è scritto project-relative in 7 step su 8, e il runner lo risolve package-relative.**~~
      **CORRETTO in v3.21.0**, tutte e 7, guardate una per una come deciso. Il caso
      delicato — `sentinel`, che tocca il file **secondario** `sentinelRules.json5` — è
      risultato inerte oggi: il suo `.default` e il vivo sono entrambi a `schemaVersion: 1`
      e il descrittore è a 6 con la catena già applicata, quindi l'allineamento e le
      `protectedLivePaths` non cambiano nulla; la correzione conta per un'installazione che
      parta indietro e percorra la catena. **Presidio repo-wide** in
      `tests/integration/migrationsTouches.test.js`: per ogni `migrations.json5` del
      progetto ogni `touches` deve risolvere dalla cartella del pacchetto, e non deve
      cominciare con `plugins/`, `themes/` o `core/`.
      ⚠ **Un test esistente codificava l'errore**: `adminSentinel/tests/unit/migrationsChain.test.js`
      risolveva da `repoRoot`, quindi indice e test sbagliavano allo stesso modo e il test
      passava. Corretto anche quello. Cronaca, per memoria:
      *(Emerso in v3.20.0 dalla review; l'ottava — analytics — è corretta lì.)*
      `backupTouchedFiles` (`core/migrationRunner.js:286`) fa
      `path.join(targetObj.packageDir, relative)`. Un `touches: ["plugins/sentinel/…"]`
      risolve quindi in `plugins/sentinel/plugins/sentinel/…`, che non esiste, e il ramo
      `if (!fs.existsSync(full)) continue` lo **salta in silenzio**. La forma corretta è
      documentata (`docs/decisions/config-migrations.it.md:148`): `["pluginConfig.json5"]`.
      **Istanze da correggere:** `plugins/sentinel/migrations/migrations.json5` (5 step),
      `plugins/adminSentinel/…` (1), `core/migrations/adminConfig/…` (1 — anche lì
      `packageDir` è la cartella che ospita il config, non la radice).
      **Non è solo il backup:** `touches` guida anche `alignTouchedSchemaVersions`
      (riga 442) e le `protectedLivePaths` che escludono i file dal merge additivo
      (riga 533). Per gli step che toccano un file **secondario** — `sentinel` con
      `sentinelRules.json5` — le conseguenze sono più larghe della sola rete di backup,
      quindi vanno guardati uno per uno invece che corretti con un `sed`.
      **Presidiabile:** un test che, per ogni `migrations.json5` del repo, verifichi che
      ogni `touches` esista risolto dalla cartella del pacchetto. Ne esiste già uno per
      analytics (`plugins/analytics/tests/unit/migrationV1toV2.test.js`), da generalizzare.
- [x] ~~**`roleManagement.writeJson5Atomic()` riserializza: i ruoli perdono i commenti.**~~
      **Deciso dal maintainer e applicato in v3.21.0: i file di DATI non portano commenti.**
      Chiusa dalla parte opposta rispetto a D1, e la differenza è nella natura dei file —
      `userRole.json5` e `userAccount.json5` non sono scritti da una persona per essere
      riletti da una persona, sono scritti dal codice a ogni operazione del pannello, con
      **cancellazioni** di chiavi annidate che una scrittura chirurgica non saprebbe fare.
      Applicato: intestazione JSON5 tolta dai due `.default` (che restano JSON5 validi e
      **conservano la documentazione dei ruoli**, perché nessun codice li riscrive), con in
      testa la dichiarazione del perché; eccezione scritta in `CLAUDE.md` accanto alla
      regola generale; motivazione nella JSDoc di `writeJson5Atomic`; 3 test che
      impediscono di "correggere" l'incoerenza in una direzione sola. Cronaca, per memoria:
      *(Emerso in v3.20.0 dalla review.)* È **la stessa forma della decisione D1**, in un
      altro file. `writeJson5Atomic` fa `JSON.stringify(data, null, 2)`, quindi ogni
      creazione/modifica/cancellazione di ruolo dal pannello **azzera i commenti** di
      `userRole.json5` — misurato su copia: **15 righe con commento → 0**, e sparisce
      anche l'intestazione JSON5 che `CLAUDE.md` dichiara obbligatoria su ogni `.json5`.
      **Preesistente alla branch** (su `main` erano già quattro `fs.writeFileSync` con
      `JSON.stringify`); la v3.12.0 ha aggiunto l'atomicità senza cambiare la
      serializzazione. **È una decisione, non una svista:** per D1 il maintainer ha
      scelto la scrittura chirurgica, ma `userRole.json5` e `userAccount.json5` sono
      **dati**, non configurazione — e per i dati riserializzare è difendibile. Le due
      uscite: **applicare anche qui `setJson5Key`** chiave per chiave (coerenza con D1,
      ma su una struttura annidata `roles.<id>.<campo>` e con cancellazioni, che
      `setJson5Key` non sa fare), oppure **dichiarare che i file di dati non portano
      commenti** e togliere l'intestazione dai loro `.default` — chiudendo la
      contraddizione dalla parte opposta.
- [ ] **🔍 Rivedere la strategia di backup, e i nomi che la rendono illeggibile.**
      *(Emerso in v3.18.0, chiudendo D6.)* Sotto `backups/` convivono **due sistemi
      diversi che non si conoscono fra loro**, e la confusione comincia dai nomi.

      | | `npm run backup` | il backup del wizard |
      |---|---|---|
      | Modulo | `scripts/lib/backupEngine.js` | `scripts/lib/backupManager.js` |
      | Quando | a comando | solo dentro `npm run start-configure` |
      | Cosa copia | tutta l'installazione | `ital8Config`, `koaSession`, e i file che un plugin dichiara con `getFilesToBackup()` |
      | Cartella | `backups/backup-<timestamp>/` | `backups/init-<timestamp>/` |
      | Ripristino | `npm run restore -- --latest` | automatico, solo su fallimento, solo per plugin |
      | Visto da `backup-list` | sì | **no** |

      **⚠ Due file si chiamano `backupManager.js`** e non c'entrano niente l'uno con
      l'altro: `scripts/backupManager.js` è il comando `npm run backup-manager` (pota
      gli snapshot), `scripts/lib/backupManager.js` è la classe del wizard. Il nome
      condiviso è il primo motivo per cui la faccenda è difficile da tenere a mente.

      **I limiti concreti, misurati:**
      - **Il backup globale non ha alcun ripristino.** `ital8Config.json5` e
        `koaSession.json5` vengono copiati (`init.js:209`, `sessionKeyManager.js:148`)
        ma **nessun codice li rimette a posto**: quella copia va ripescata a mano.
      - **Gli `init-*` sono invisibili alla toolchain degli snapshot.**
        `backupEngine.listBackups()` filtra per prefisso `backup-`
        (`backupEngine.js:35`), quindi `backup-list`, `backup-manager` e `restore`
        non li vedono: non vengono elencati, non si ripristinano col comando, e
        **non vengono potati mai**.
      - **`initState.json5` registra due formati di path diversi**: quello globale è
        **relativo** (`getBackupPath()`), quello per-plugin è **assoluto** (il valore
        di ritorno di `backupPluginFiles`, `pluginInitRunner.js:86`).
      - **`getPluginBackupPath()` è codice morto**: nessun chiamante in produzione,
        solo due test.
      - **Un solo plugin dichiara `getFilesToBackup()`**: `adminUsers`
        (`userAccount.json5` + `userRole.json5`). Il meccanismo per-plugin esiste per
        un caso solo.
      - ~~**La procedura non è documentata da nessuna parte.**~~ **Scritta in v3.19.0:**
        [`docs/backup-strategie.it.md`](./docs/backup-strategie.it.md) mette i due sistemi
        a confronto, descrive per intero quello del wizard (cosa copia e quando, layout
        della cartella, ripristino e suoi limiti, come dichiarare `getFilesToBackup()` in
        un plugin) e spiega **come recuperare a mano**, visto che il backup globale non ha
        un ripristino automatico. Restano da decidere le altre voci qui sopra.

      **Cosa deciderà la revisione:** se i due sistemi restano due (e allora vanno
      distinti nei nomi e nella documentazione) oppure convergono in uno solo; che
      forma ha un path scritto in `initState.json5`; se il backup globale merita un
      ripristino o va dichiarato « copia di cortesia ». Vedi anche la voce chiusa
      **(D6)** in §5, il cui rilievo originario — `getBackupPath()` ancorata a
      `__dirname` — è stato assorbito qui: da solo non valeva un intervento, come
      parte di questa revisione sì.
- [ ] **Template EJS asincroni (`async: true`) — direzione approvata, rimandata di proposito.**
      Oggi `ctx.body = await ejs.renderFile(filePath, { passData, ...globalFunctions })`
      è invocata in **tre** punti di `index.js` (sito pubblico, pluginPages, admin)
      **senza** l'opzione `async`, quindi nessun template può usare `await`: EJS
      compila a una funzione sincrona e un `await` nel sorgente è un **errore di
      sintassi** (`missing ) after argument list`). Il maintainer considera la
      direzione giusta — template che possono attendere un dato è un miglioramento
      per tutto il CMS — ma **non va fatta dentro un altro intervento**: è un
      cambiamento del CMS, con la sua versione e il suo presidio.
      *(Fonte: sessione del 14/12/2026 sulla riscrittura di `dbApi`; misurato, non dedotto.)*

      **Perché non è « aggiungere un flag » — il fatto misurato:**

      | Prova | Esito |
      |---|---|
      | `include()` **senza** `await`, con `async: true` | `"<html>\n[object Promise]\n<body>…"` |
      | `include()` **con** `await`, con `async: true` | corretto |
      | `include()` **con** `await`, **senza** `async: true` | `FAIL: missing ) after argument list` |

      Cioè: accendere `async: true` fa stampare **`[object Promise]`** al posto di
      ogni partial incluso. **Il fallimento è muto** — non un'eccezione, non un 500:
      HTML servito al visitatore con quella stringa dove c'era l'`<head>`. È
      esattamente il difetto che il *Metodo dei presidi* (principio 2) descrive:
      un fallimento che non spiega sé stesso.

      **Il perimetro, misurato sul repo:** **257 chiamate a `include()` in 85 file**
      su 125 `.ejs` totali — `themes/` 67 in 20 file, `core/admin/webPages/` 36 in
      12, `plugins/` 95 in 31, `www/` nessuna (è vuota per progetto). A cui si
      aggiungono, **fuori dal repository**, i temi e i plugin di terze parti e le
      pagine `/www` di chi ha costruito il proprio sito.

      **È un salto a senso unico, quindi un breaking change:** un template corretto
      con `await include(...)` **non compila più** su un CMS senza `async: true`.
      Ogni tema e ogni plugin si divide in « prima » e « dopo »: va versionato come
      tale e dichiarato in `CHANGELOG.md`.

      **Lavoro da fare, quando si farà:**
      1. `async: true` nelle tre chiamate a `ejs.renderFile` di `index.js`;
      2. `await` davanti a tutte e 257 le `include()` del repository;
      3. **presidio di classe** (*censimento*, non test di comportamento): la classe
         è « ogni `include()` in ogni `.ejs` del repository », e il test deve
         diventare rosso su un `include()` **nuovo** privo di `await`, **nominando
         il file e la riga**. Un test che renderizzi una pagina sola non coglie la
         classe — e il difetto è silenzioso, quindi non lo coglierebbe nemmeno
         guardando la pagina;
      4. mutazione obbligatoria: togliere un `await` e verificare che il censimento
         diventi rosso nominando quel file;
      5. aggiornare le skill di scaffolding (`ital8cms-theme-creator`,
         `ital8cms-plugin-creator`) che generano template con `include()`;
      6. nota di migrazione per chi ha temi e siti propri.

      **Ricaduta documentale, indipendente e correggibile subito** (vedi §4):
      `CLAUDE.md` documenta in due punti `<%- await pluginSys.hookPage("head", passData) %>`
      — con `await`. Misurato: `pluginSys.hookPage()` è **sincrona** (nessun `async`
      nella sua definizione, `core/pluginSys.js:1056`) e i sei template reali che la
      usano la chiamano **senza** `await`, correttamente. Quella riga, copiata in un
      tema nuovo, **oggi non compila**. Stesso schema già visto nel progetto: la
      documentazione promette una forma che il codice non ha mai avuto (cfr. la
      tabella dei « tre modi di sbagliare una rotta » e il `getHooksPage()` del
      plugin `mailer`).
- [ ] **Controllo automatico dello schema delle tabelle all'avvio — funzionalità
      successiva di `dbApi`.** Nella specifica approvata il 14/12/2026
      ([`plugins/dbApi/SPEC.it.md`](./plugins/dbApi/SPEC.it.md)) l'aggiornamento
      delle tabelle è **responsabilità del plugin**: il plugin aggiorna il proprio
      schema quando si aggiorna, e **l'avvio non controlla nulla**. Decisione
      deliberata, per non caricare ogni boot di una verifica su N database.

      **L'alternativa da studiare, eventualmente, dopo:** se ogni plugin
      **dichiarasse** il proprio schema di tabelle (non solo le migrazioni che lo
      portano avanti, ma la forma attesa), `dbApi` potrebbe confrontare al boot il
      dichiarato con il reale e segnalare la divergenza — un plugin aggiornato le
      cui tabelle sono rimaste indietro, o un ripristino di backup che riporta
      indietro il database senza riportare indietro il codice.

      **Perché non ora:** servirebbe un linguaggio per descrivere uno schema in modo
      indipendente dal motore (i tre divergono proprio sui tipi), e l'introspezione
      a ogni avvio su più database ha un costo. Senza, il controllo sarebbe
      approssimativo — e un controllo approssimativo su uno schema produce falsi
      allarmi, che è il modo più rapido per far disattivare un presidio.

      **Se si farà, va fatto nella forma del progetto:** il boot **rileva e basta**
      (un box, come `[SCHEMA]` e `[MIGRATE]`), e l'applicazione resta a comando.

      *(Fonte: decisione del maintainer del 14/12/2026, questione 3 della specifica
      di `dbApi`, esplicitamente rimandata.)*
- [ ] Migrazione a **TypeScript**
- [ ] Configurazione via **`.env`**
- [ ] **Documentazione API** (Swagger/OpenAPI)
- [ ] **Error handling** centralizzato come middleware
- [ ] **Logging strutturato** (Winston/Bunyan)
- [ ] **Libreria di validazione** delle richieste (Joi/Yup)
- [ ] **Build frontend** (bundling degli asset)
- [x] ~~**Cleanup dei plugin allo shutdown** coordinato da `pluginSys`, oggi lasciato
      a ogni plugin~~ — **FASE 1 FATTA (v3.69.0).** Il contratto ha ora
      `shutdownPlugin(pluginSys, pathPluginFolder, { reason })`;
      `pluginSys.shutdownPlugins()` lo chiama in **ordine inverso al caricamento** e
      **ne attende la promessa**; `index.js` lo invoca dopo la chiusura dei server e
      prima di uscire, **anche nel respawn**. Limite `shutdownTimeout`, complessivo,
      con l'avviso che **nomina** chi non ha fatto in tempo. Copre anche i crash,
      perché `uncaughtException` passa dallo stesso percorso (`index.js:22`).
      `dbApi` è migrato: era l'unico con una chiusura **asincrona**, e la sua attesa
      veniva troncata. Presidiato da un **censimento** in `tests/unit/pluginSys.test.js`,
      verificato per mutazione.
- [x] ~~**FASE 2 dello shutdown: i quattro plugin che scrivono in modo SINCRONO.**~~ **FATTA (v3.71.0).** Tutti e quattro migrati a `shutdownPlugin` con scritture asincrone; il censimento non ha più esenzioni. Il perimetro che era previsto, per memoria:
      `analytics` (`lib/bufferManager.js`), `rateLimiter` (`lib/stateStore.js`),
      `sentinel` (`main.js` + `lib/sentinelLog.js`) e `urlRedirect`
      (`lib/hitCounter.js`) si registrano ancora da sé sui segnali, ed è il motivo
      per cui sono **esentati** dal censimento — con la ragione scritta accanto.

      **Perché vanno migrati, anche se oggi funzionano.** Scrivono con
      `writeFileSync` / `appendFileSync`, e un handler sincrono gira tutto d'un
      fiato prima che il processo esca: nessun dato si perde. Ma quelle scritture
      **girano anche a regime**, nei flush periodici — `analytics` ogni 2 secondi —
      e lì una scrittura sincrona **blocca l'intero processo** mentre il disco
      lavora. Il lavoro è quindi doppio: spostare la chiusura dentro
      `shutdownPlugin` **e** portare le scritture ad async.

      **⚠ Per i log serve anche una coda.** `sentinel/lib/sentinelLog.js` e
      `analytics/lib/fileManager.js` usano `appendFileSync`, e quel « sync » fa una
      cosa in più del bloccare: garantisce che due righe non si **mescolino**. La
      versione asincrona, su righe lunghe, può interlacciarle. Il modello esiste già:
      `plugins/dbApi/lib/transactionQueue.js`, a sua volta gemello di
      `core/json5UpdateQueue.js`.

      *(Decisione del maintainer del 15/12/2026: lavoro diviso in due giri, perché
      il secondo tocca il cuore di quattro plugin che oggi funzionano — codice che
      gira migliaia di volte, non una volta sola allo spegnimento.)*

## 9. Zone dello spazio URL e segnaposti di percorso

Fonte: [`docs/decisions/path-zones.it.md`](./docs/decisions/path-zones.it.md)
(design **approvato** il 2026-10-30, strada B — « costruire il muro »).
Chiude alla radice [`REVIEW.md`](./REVIEW.md) → **A1** e **A3**.

**Fasi 0-3 fatte** (2026-10-30/31). **A1 e A3 sono CHIUSI e spuntati in `REVIEW.md`.**
Il pannello è protetto a qualunque `adminPrefix` e anche con `accessControl.json5`
svuotato, illeggibile o cancellato; un ruleset non applicabile non fa partire il CMS
(box `[ACCESS]` + `[FATAL]`, verificato sul server reale); una modifica che non
passerebbe il boot non può essere salvata dalla GUI. Le fasi 4-6 che restano sono
**pulizia e propagazione, non correzione**.

- [x] ~~**Fase 0 — conferma del naming.**~~ **Chiusa il 2026-10-30:** tutti i nomi
      approvati (`{{admin}}`, `pathZones`/`core/pathZoneResolver.js`,
      `accessInvariants`/`core/accessInvariantCheck.js`, `[ACCESS]`, `baseline`).
- [x] ~~**Fase 1 — la mappa: `core/pathZoneResolver.js`** (modulo puro).~~
      **Fatta il 2026-10-30.** `resolvePathZones` · `resolveRuleset` · `resolvePattern` ·
      `zoneForPath` · `ZONE_NAMES`; 132 test in `tests/unit/core/pathZoneResolver.test.js`,
      parametrizzati su cinque prefissi diversi (`admin`, `backoffice`, `pannello`,
      `a-b_c`, `MixedCase`). In corso d'opera sono emersi due fail-open silenziosi non
      previsti dalla decisione (delimitatore di segnaposto spaiato, due zone sullo stesso
      prefisso concreto): aggiunti come terzo e quarto tipo di problema. Il modulo è
      poi stato **revisionato**: nove difetti di implementazione corretti, sei dei
      quali erano fail-open silenziosi (quantificatori regex scartati, estensione non
      normalizzata, `**` derivato in largo, prefisso non validato, precedenza delle
      collisioni rovesciata, derivazione solo in una direzione, chiave vuota,
      annidamento fra zone, lookup sul prototipo). Dettaglio nel registro di
      decisione → *Revisione del codice*. Nessun consumatore collegato.
- [x] ~~**Fase 2 — `baseline` di zona in `accessManager`.**~~ **Fatta il 2026-10-31.**
      `tightenAccess` + `violatesBaseline` nel core, problema `baseline-violation` al
      caricamento, `checkAccess` che ricava la zona dalla **URL richiesta** (così il
      baseline vale anche dove il controllo al caricamento non arriva: i pattern
      `regex:`). La `defaultPolicy` è **affiancata, non rimossa**: sulle zone aperte
      decide ancora lei, quindi il comportamento del sito pubblico è identico a prima
      e il cambiamento riguarda solo le tre zone chiuse. Le `hardcodedRules`
      **restano** come documentazione (decisione del maintainer), con il commento che
      dichiara che non sono più la fonte di verità. +28 test sul motore.
      **Un cambiamento da conoscere:** `GET {{adminThemeResources}}/...` da anonimo
      ora risponde 302 invece di 200 — fuga che il commento di `runtimeGate.js:232`
      già descriveva; la pagina di login non è toccata (usa il tema pubblico).
- [x] ~~**Fase 3 — invarianti + box `[ACCESS]`: `core/accessInvariantCheck.js`.**~~
      **Fatta il 2026-10-31.** Le sonde si **derivano** dalle zone invece di essere
      elencate (19 sulla configurazione distribuita), così una zona chiusa aggiunta
      domani è coperta senza toccare il file; verificano anche il verso opposto (ogni
      ruolo ammesso deve entrare, perché un pannello irraggiungibile al suo
      amministratore non è sicurezza). L'unica sonda non derivabile è la più
      importante: il login raggiungibile da anonimo, con l'URL preso da
      `defaultPolicy.redirectOnDenied` — senza, un rifiutato finisce su una pagina che
      lo rifiuta e nessuno può più autenticarsi per correggere. Al boot si **lancia**
      (la fatalità è di `pluginSys`, non un `process.exit` dal plugin); a runtime si
      rifiuta tenendo il ruleset precedente. `saveRules` esegue gli stessi controlli
      **prima di scrivere**: un file che non farebbe ripartire il CMS non può essere
      salvato. Tutti e otto i problemi sono fatali, con messaggi **diagnostici** e non
      prescrittivi. +72 test. **A1 e A3 spuntati in `REVIEW.md`.**
      **Revisionata**, con cinque difetti corretti, di cui uno era un **fail-open nel
      percorso di enforcement**: un rifiuto che non portava né redirect né status
      cadeva su `await next()` e la pagina veniva servita a chi era stato negato —
      raggiungibile con una `defaultPolicy` priva di `redirectOnDenied`, e invisibile
      alle sonde perché leggevano solo `allowed`. Ora un rifiuto deve essere
      **applicabile**, e `validateCandidate` non sostituisce più la policy viva a
      quella mancante (altrimenti salvava un file che al boot non parte). Dettaglio
      nel registro → *Revisione della Fase 3*.
- [x] ~~**Fase 4 — segnaposti nei `.default` + migrazione.**~~ **Fatta il 2026-10-31.**
      In `accessControl.default.json5` le **10 regole dichiarate diventano 6**: i
      letterali passano a `{{admin}}`/`{{pluginPages}}`, e le tre forme senza
      estensione non sono più scritte a mano ma **derivate** quando `hideExtension` è
      acceso per quella zona (D5). `migrations/` con lo step v3→v4 e bump del
      descrittore (`pluginConfig.default.json5`) a `4`: il clock è il descrittore,
      quindi la `schemaVersion` di `accessControl` resta **3** di proposito — cambiano
      i valori delle chiavi, non le chiavi. Lo script è **testuale** (un `saveJson5`
      dell'oggetto perderebbe i commenti, che qui sono la parte che spiega perché le
      `hardcodedRules` non sono più la fonte di verità), **idempotente** e
      **fail-soft**: un pattern che non riconosce lo lascia e lo segnala, e una forma
      pulita modificata dall'amministratore non viene rimossa. Verificata con la CLI
      reale (6 pattern convertiti, 3 forme pulite rimosse, ricevuta + backup), poi boot
      pulito e la prova che conta: con `adminPrefix: "backoffice"` i pattern risolvono
      a `/backoffice` e il pannello è protetto **dalla regola**, non solo dal
      `baseline`. +20 test.
      **Un test ha dovuto cambiare, ed è la lezione per la Fase 5:**
      `reservedSurfaceCoverage` leggeva i pattern **grezzi** e li confrontava con URL
      concreti — con i segnaposti non combaciano più, e il test aveva ragione a
      fallire perché misurava la *scrittura* invece dell'*effetto*. Ora passa per il
      resolver, come il motore. Reso **più fedele**, non più permissivo: i casi
      « forma senza estensione » esercitano davvero `hideExtension` acceso, e i casi
      « non riservata » girano su entrambi i ruleset. Verificato con due mutazioni
      (5 e 3 fallimenti).
- [x] ~~**Fase 5 — adozione negli altri consumatori.**~~ **Fatta il 2026-10-31.**
      `sentinel`, `rateLimiter` e `seo` convertiti ai segnaposti, più
      `resolvePatternList` nel core (terza della famiglia per cardinalità: uno,
      un record, una lista nuda). **Il risultato concettuale non era previsto
      dalla decisione:** i path vivono in **due spazi**, non uno — chi *confronta*
      una richiesta sta nello spazio **logico** (e toglie `globalPrefix`), chi
      *emette* un URL verso l'esterno sta in quello **servito** (e lo antepone).
      Accertato consumatore per consumatore prima di convertire, e ha fatto
      emergere due difetti **preesistenti**: `rateLimiter` confrontava il path
      grezzo (su un'istanza con `globalPrefix` **nessuna** esenzione combaciava, e
      l'amministratore poteva farsi limitare sul proprio pannello — il config lo
      ammetteva chiedendo di « adeguare questi percorsi a mano », cosa che coi
      segnaposti diventava impossibile), e `seo` ignorava `globalPrefix` del tutto
      (`Disallow: /admin/` sotto `/mysite` non escludeva niente). Corretti
      entrambi, il secondo su decisione del maintainer.
      I circa venti pattern di **tecnologie altrui** di `sentinel` (`/wp-admin`,
      `/phpmyadmin`, `/.env`) **restano letterali**, ed è deliberato.
      In `sentinel` la risoluzione precede la **validazione** (il validatore
      rifiuta un path che non cominci con `/`), con una guardia: senza config
      globale non si risolve niente, perché `resolvePathZones({})` ricade sui
      prefissi di default e risolverebbe `{{admin}}` a `/admin` su un'istanza
      `backoffice` — A1 riprodotto dentro la sua stessa correzione.
      Tre migrazioni, **due basate su oggetto** (`setJson5Key` su path annidato,
      che preserva i commenti) e una testuale ancorata al testo esatto dove la
      struttura non è indirizzabile. Applicate con la CLI reale su un'installazione
      ricostruita « alla v1 »: tutti i commenti conservati (51/67/326/258).
      **+27 test**, con copertura delle forme su cui uno script del genere perde
      dati — la lezione della revisione della Fase 4.
      **Due presidi hanno colto la propria cecità:** il rilevatore di D8 cercava i
      segnaposti nella sola forma-chiave e non vedeva quelli nei **valori**; e un
      mio test era **vacuo** (il valore scelto non discriminava fra uguaglianza
      esatta e match per prefisso), trovato mutando lo script.
      **🐞 Un difetto di ORDINE, trovato dal vivo:** bumpare la `schemaVersion` di
      un `.default` **prima** di dichiarare la migrazione **brucia il trigger** —
      il merge additivo allinea il vivo al primo boot, la ricevuta avanza e il
      lavoro non viene fatto. Accaduto in sessione su `rateLimiter` e `seo`.
      L'ordine è obbligatorio: prima `migrations/`, poi il bump. Nessun presidio
      lo impone (registrato fra i punti rimandati).
- [ ] **Fase 6 — consolidamento `runtimeGate`.** Il `reservedGate` deriva il perimetro
      dalla mappa invece di ricalcolarlo: oggi `runtimeGate.js:60` e `:275` leggono
      `adminPrefix` **correttamente**, `accessControl.json5` no, ed è proprio questa
      divergenza fra due derivazioni dello stesso perimetro ad aver prodotto A1.

**Punti rimandati** (dal registro di decisione, §*Punti rimandati*):

- [ ] `baseline` della zona `site`: il nome della chiave è deciso, **la sua collocazione no**
      (caso d'uso « sito privato », reale ma non urgente).
- [ ] Vocabolario **estendibile dai plugin**: chiuso per v1; aprirlo introduce uno
      spazio di nomi condiviso, quindi richiede un prefisso di namespace.
- [ ] Lettura di chiavi arbitrarie da file arbitrari (la forma generale della proposta
      iniziale): molta più macchina per casi d'uso che oggi non esistono.
- [ ] **`dirListing` acceso sul file server admin** (`index.js:563`, l'unico dei cinque).
      Non fa parte della decisione, ma è uno dei tre fattori che trasformano A1 da
      disallineamento di configurazione a esposizione dell'intero albero del pannello.

## 10. Operazioni su chiave `.json5` — `removeJson5Key` e la sostituzione per chiave

Fonte: [`docs/decisions/json5-key-operations.it.md`](./docs/decisions/json5-key-operations.it.md)
(decisioni D1-D5 prese il 2026-11-01, implementazione da fare).
Origine: revisione della **Fase 4** di [`path-zones.it.md`](./docs/decisions/path-zones.it.md).

**Il buco.** Lo strato di chirurgia testuale del core copre **quattro operazioni
su cinque**: leggere (`loadJson5`), riscrivere tutto (`saveJson5`), aggiornare una
chiave (`editJson5`), aggiungere-o-aggiornare (`setJson5Key`). **Rimuovere una
chiave non esiste** — ed è stata riscritta a mano dentro uno script di migrazione
(`dropRuleBlock`), con `indexOf` invece della macchina di scansione che viveva
venti righe più in là. Ne sono usciti due difetti di perdita dati, entrambi
riprodotti: una regola scritta **inline** faceva cancellare anche quella
**successiva** (8 regole custom diventate 3 invece di 4, con `isAuthEntryPoint`
perso), e il **contenuto non veniva mai guardato**, quindi una regola che
l'amministratore aveva **stretto** veniva cancellata e il suo URL ricadeva sul
gemello più permissivo.

- [x] ~~**Fase 1 — `core/removeJson5Key.js`** con i suoi test.~~ **Fatta il
      2026-11-01.** La scansione è stata estratta in **`core/json5Scan.js`**
      (modulo di sola lettura, nome approvato): sette funzioni, zero dipendenze
      esterne nel blocco, `editJson5.js` **da 628 a 278 righe** e la suite
      invariata a dimostrarlo. `editJson5._internals` **rimosso** — il suo unico
      consumatore di produzione era `setJson5Key.js:180`, che ora importa
      `json5Scan` direttamente. `removeJson5Key` ha la firma simmetrica ai
      fratelli, no-op su chiave assente (idempotenza), rifiuto su path ambiguo, e
      una **postcondizione in due parti verificata prima di scrivere**: il path
      non esiste più *e* tutto il resto del documento è identico — la seconda è la
      rete che impedisce al difetto storico di ripetersi in silenzio, perché una
      cancellazione che si porta via la coppia successiva lascia un file ancora
      parsabile. **40 test** e **3 mutazioni**, tutte colte; la prima stesura di
      una era *infedele* (cercava `'},'` invece di `'\n  },'`, cioè newline più
      indentazione, che è il motivo per cui il difetto saltava la propria
      chiusura) e corretta uccide il test giusto.
- [ ] **Fase 2 — sostituzione per chiave in `editJson5`.** Oggi, cambiando *una*
      chiave di un oggetto, spariscono i commenti di **tutte** le altre, anche di
      quelle il cui valore non cambia — misurato. La correzione è non ricostruire
      il blocco ma **ricorrere**: per chiave sugli oggetti, per indice sugli array
      a lunghezza invariata. Richiede di estendere `editJson5` alla navigazione
      dentro gli array per indice, oggi fuori perimetro. **`removeJson5Key` è il
      prerequisito**, non il contrario: la ricorsione ha bisogno di « rimuovi »
      per le chiavi che il nuovo valore non ha più.
- [x] ~~**Fase 3 — specifiche e documentazione.**~~ **Fatta il 2026-11-01.**
      Riscritto l'header di `editJson5` (lo *Scope* citava la perdita dei commenti
      come **limite**: sostituito, non annotato); `CLAUDE.md` aggiornato, con la
      riga sulle migrazioni che ora conosce **cinque** operazioni invece di due.
      **La sovra-affermazione della Fase 5 non andava corretta: la Fase 2 l'ha
      resa vera.** `editJson5` ricorre per indice a lunghezza invariata, e quelle
      migrazioni usano `declared.map(...)`, che per costruzione non cambia la
      lunghezza — quindi l'affermazione è vera senza riserve *per quelle
      migrazioni*, e il perché è scritto dove serve. Verificato: 5 commenti prima,
      5 dopo, i tre dentro l'array compresi. Il **test cieco** è stato sostituito
      con uno che mette i commenti *dentro* l'array: spegnendo la ricorsione per
      indice fallisce (2 fallimenti, uno per plugin).
- [x] ~~**Fase 4 — `from-v3-to-v4.js` riscritta** sopra `removeJson5Key`.~~
      **Fatta il 2026-11-01.** `dropRuleBlock` eliminata; chiusi i difetti **1**
      (la regola successiva inghiottita su una regola scritta inline), **2** (il
      contenuto mai guardato), **3** (il salto silenzioso delle rinomine), **5**
      (la diagnostica che affermava una causa non verificata) e **7** (il
      temporaneo `.migrating` non ignorato). Il criterio del confronto del corpo è
      « **è ancora un duplicato del suo gemello `.ejs`?** » e non « è ancora
      quella spedita »: i due differiscono in due casi reali e il secondo li
      sbaglia — se l'admin ha modificato il `.ejs` e non la forma pulita,
      rimuoverla farebbe produrre alla derivazione il corpo **modificato**. Le
      rinomine restano testuali, e il perché è scritto: una rinomina che preservi
      posizione e commenti sarebbe una **sesta** operazione. 21 test (+5, con le
      due riproduzioni della revisione), 2 mutazioni colte, e la migrazione
      riapplicata con la **CLI reale** su un'installazione ricostruita alla v3:
      97 commenti su 98, zero temporanei, boot pulito.
- [x] ~~**Fase 5 — RILETTURA MANUALE DI TUTTI I COMMENTI.**~~ **Fatta il
      2026-11-01.** Non era una rifinitura: era la seconda metà di D3 — la funzione
      conserva i commenti **senza giudicarli** (decisione del maintainer: « in
      questa prima fase conserverei i commenti senza fare altro e senza chiedermi
      cosa dicono »), quindi a conversione fatta qualcuno doveva rileggerli.
      **Quattro corretti**, tutti della stessa famiglia — insegnavano la forma che
      la conversione ha abbandonato: l'⚠ di `sentinelRules.default.json5` che
      diceva di scrivere i path **CON** `apiPrefix`/`pluginPagesPrefix` letterali
      (contraddicendo il blocco venti righe sotto, e avvertendo del guasto
      silenzioso che i segnaposti hanno eliminato) più, nelle stesse righe, il
      `globalPrefix` descritto come « anteposto dal codice » quando
      `ruleMatcher.js` lo **toglie**; i due esempi di sintassi di
      `accessControl.default.json5` (verificato che i segnaposti risolvono **anche
      dentro** un `regex:`); e — fuori dai config —
      `plugins/adminSeo/lib/seoFileManager.js`, che dichiarava « comments INSIDE
      the old custom block are lost (**expected**) »: la Fase 2 l'ha reso falso, e
      il « (expected) » dichiarava accettabile una perdita che non avviene più
      (misurato: 10 commenti prima, 10 dopo, `droppedComments: []`).
      Le correzioni stanno nei `.default`, i committati: un'installazione esistente
      conserva il commento vecchio nel proprio vivo finché non lo rigenera
      (`npm run cli -- reset <plugin>`), perché il merge additivo tocca i valori e
      non i commenti. Lasciati per scelta del maintainer: la prosa che situa la GUI
      in `/admin/adminAccessControl/` e il §*Contesto* del decision record, che
      resta al presente.
