<!-- ital8doc v1-1 · tipo: decision · lang: it · ref -->
# Implementazione: la cartella dati dei plugin

> **Stato: PRONTO, IN ATTESA DEL VIA** (2026-12-23). Realizza lo standard
> [`plugin-data-folder.it.md`](./plugin-data-folder.it.md), citato qui come
> « regola N ». I nomi in §4 sono approvati; le decisioni D1-D6 in §3 si
> considerano confermate con il via. **L'esecuzione parte solo quando il maintainer
> lo dice.** Nessuna riga di codice è stata scritta.

Il documento è pensato per essere eseguito **senza nessuno presente**, anche da una
sessione che non ha visto la discussione: tutto ciò che serve è qui o nello standard.

---

## 1. L'idea che rende il lavoro sicuro

**Prima si cambia il codice senza cambiare il comportamento, poi si accende un
interruttore.** Nelle fasi 1-4 nessun plugin ha ancora il flag `usesDataFolder`,
quindi ogni file resta dov'è e il CMS deve comportarsi esattamente come prima. Solo
nella fase 5 i plugin ricevono il flag, un gruppo alla volta.

Ne seguono due vantaggi: fino alla fase 4 ci si può fermare in qualunque momento
lasciando un CMS funzionante, e un guasto nella fase 5 riguarda il gruppo appena
acceso.

---

## 2. Regole di esecuzione

1. **Si lavora in un clone separato**, mai nella cartella di sviluppo del
   maintainer: i test avviano il CMS, che sposterebbe i suoi file.
2. **Un ramo dedicato**, `claude/plugin-data-folder`. Mai commit su `main`, mai merge.
   Dopo la fase 1 si apre una **pull request in bozza**: la CI parte solo da lì.
   Push e pull request sono autorizzati dal maintainer (2026-12-23); il merge è suo.
3. **Un commit per fase** (uno per gruppo nella fase 5), solo con la suite verde.
   Push dopo ogni commit: se la sessione finisce, il lavoro resta.
4. **Un nome non previsto in §4** lo sceglie chi esegue, seguendo le convenzioni di
   `CLAUDE.md`, e lo elenca nel rapporto finale. Autorizzato dal maintainer il
   2026-12-23.
5. **Una decisione non prevista** si prende solo se è reversibile e non tocca i dati
   degli utenti; va nel rapporto. Altrimenti si salta quella parte e si prosegue con
   ciò che non ne dipende.
6. **Ci si ferma** se lo stesso errore resiste a tre tentativi diversi, se un test
   mostra una perdita di dati che non si sa spiegare, o se per far passare un test
   bisognerebbe indebolirlo.
7. **Un test si modifica solo se verificava la vecchia posizione dei file.** Ogni
   test modificato va elencato nel rapporto con la ragione.
8. **Bug di `koa-classic-server`:** non si aggirano, si segnalano nel rapporto.
9. **Ogni fase viene riletta da un agente diverso** da chi l'ha scritta, prima del
   commit. Riceve lo standard, questo documento e il diff, non il ragionamento di chi
   ha scritto. Un suo rilievo si corregge solo dopo averlo riprodotto. L'uso di più
   agenti è autorizzato dal maintainer (2026-12-23).
10. **Due agenti non scrivono mai sugli stessi file nello stesso momento.** Le fasi
    sono in sequenza; in parallelo vanno solo letture, prove e plugin indipendenti.

---

## 3. Decisioni

### Da confermare (cambiano ciò che l'utente vede)

| # | Domanda | Proposta | Perché |
|---|---|---|---|
| **D1** | `uninstall` su un plugin distribuito col CMS? | **Rifiutato**, con il suggerimento di disattivarlo | i suoi file sono tracciati da git: cancellarli blocca `npm run update`, che pretende l'albero pulito (`scripts/update.js`). Resta per i plugin di terzi |
| **D2** | `purge` su un plugin distribuito col CMS? | Cancella solo `/data/<nome>/`; al boot rinasce dai default | è un « riparti da zero », utile e senza effetti su git. Rifiutato per gli `essentialPlugins` |
| **D3** | Dove stanno `uninstall` e `purge`? | Solo da terminale, a CMS fermo | un plugin già caricato in memoria non si toglie in modo pulito; la GUI può arrivare dopo |
| **D4** | Il plugin `admin` modifica il `pluginConfig` di tutti | Eccezione alla regola 5, da aggiungere alla tabella dello standard | è il suo mestiere: attivare e configurare plugin |
| **D5** | Il file esiste nel vecchio e nel nuovo posto (regola 11) | Se sono uguali, o se il vecchio è rimasto al default, si tiene il nuovo. Altrimenti ci si ferma | senza, tornare a una versione vecchia e poi riaggiornare bloccherebbe sempre il CMS: il codice vecchio ricrea i file dai default |
| **D6** | `dataPath` o `SQLitePath` puntano altrove | I dati si spostano da lì in `/data` | la regola 7 elimina le due impostazioni; chi vuole un altro disco monta `/data` |

### Già prese in questo documento (tecniche, reversibili)

| # | Scelta | Ragione |
|---|---|---|
| T1 | Il percorso lo dà un **modulo del core richiamabile da solo**, non `pluginSys` | 14 plugin leggono la propria config al `require`, prima che `pluginSys` possa passare qualcosa |
| T2 | La firma di `loadPlugin` e delle altre funzioni del contratto **non cambia** | T1 lo rende superfluo |
| T3 | Negli script di `migrations/`, `ctx.packageDir` diventa la cartella dei **vivi** | gli script esistenti la usano solo per quelli: continuano a funzionare senza modifiche |
| T4 | **Ogni ingresso che tocca i vivi esegue prima lo spostamento:** boot, wizard, `reset` e `migrate` da terminale, `deps-sync` | altrimenti il wizard lanciato subito dopo un aggiornamento creerebbe un secondo `userAccount.json5` |
| T5 | I vecchi `backups/` dei plugin admin restano ai plugin admin; i nuovi li scrive il proprietario | non si indovina a chi appartenga una copia vecchia |
| T6 | Lo spostamento toglie da sé `dataPath` e `SQLitePath` dalla config viva, con `removeJson5Key` | una voce in `migrations/` farebbe comparire a tutti un box da risolvere a mano |
| T7 | `/data` e le sue cartelle nascono con permessi 700; se non si può, avviso e si prosegue | un volume montato può non permetterlo |
| T8 | `CHANGELOG.md`: una voce sola, **v4.0.0** | cambia la posizione di tutti i dati e il contratto per chi scrive plugin |

---

## 4. Nomi

**Approvati dal maintainer il 2026-12-23**, nella colonna *Nome*.

| # | Serve per | Nome | Alternative scartate |
|---|---|---|---|
| N1 | modulo che dà il percorso | `core/pluginDataFolder.js` | `core/pluginDataPath.js` · `core/resolvePluginData.js` |
| N2 | la sua funzione | `getPluginDataFolder(pathPluginFolder)` | `resolvePluginDataFolder` · `pluginDataFolder` |
| N3 | modulo che sposta i file | `core/relocatePluginData.js` | `core/movePluginData.js` · `core/pluginDataMigration.js` (si confonde con `migrations/`) |
| N4 | elenco delle vecchie posizioni | `core/legacyPluginDataPaths.js` | `core/oldPluginDataPaths.js` · `core/pluginDataSources.js` |
| N5 | registro e copie di sicurezza | `/data/_relocation/` | `/data/_moved/` · `/data/_migration/` |
| N6 | etichetta dei messaggi al boot | `[RELOCATE]` | `[DATA]` · `[MOVE]` |
| N7 | lettura e scrittura delle config offerte dal proprietario | `configStore` (`read`, `save`) in `core/configStore.js` | `configAccess` · `ownedConfig` |
| N8 | cancellare lo spazio dati in `dbApi` | `dropPluginSpace()` | `deletePluginSpace()` · `purgePluginSpace()` |
| N9 | test di censimento | `tests/unit/core/pluginDataCensus.test.js` | `dataFolderCensus` · `writeLocationCensus` |

Approvati in precedenza: `usesDataFolder`, `uninstall`, `purge`.

---

## 5. Cosa si sposta

Per **ogni** plugin, senza doverlo elencare: i `x.json5` che hanno un
`x.default.json5`, le copie `*.backup-v*` lasciate dalle migrazioni del CMS, e
`scripts/initState.json5`.

In più, dichiarati uno per uno (N4):

| Plugin | Da `plugins/<nome>/` | A `/data/<nome>/` |
|---|---|---|
| `analytics` | contenuto di `data/` | primo livello |
| `sentinel` | contenuto di `data/` | primo livello |
| `sentinel` | `decoys/data/` | `decoys/` |
| `rateLimiter` | `state/`, `logs/` | invariati |
| `urlRedirect` | `redirectHitCount.json5` | invariato |
| `mailer` | `mailerQueue.json5`, `mailerLog.json5`, `mailerFakeOutbox.json5` | invariati |
| `admin` | `pluginInstallLog.json5`, `themeInstallLog.json5` | invariati |
| `adminAnalytics`, `adminBootstrapNavbar`, `adminCsrfProtection`, `adminRateLimiter`, `adminSentinel`, `adminSeo`, `adminUrlRedirect` | `backups/` | invariato |
| `exampleComplete` | contenuto di `data/` | primo livello |
| `dbApi` | `/data/dbApi/<plugin>/` *(già fuori dal plugin)* | `/data/<plugin>/dbApi/` |

I `.gitkeep` non si spostano. `node_modules` di un plugin resta con il codice.

---

## 6. Le fasi

Ogni fase finisce con la **suite completa** verde (`npm test`: jest e Playwright;
meno di 4 minuti in CI) e con le sue mutazioni viste diventare rosse.

### Fase 0 — Preparazione

Clone, ramo, `npm ci`, suite completa. Si annotano i numeri di partenza: sul commit
`b2b0299b` jest dà 6384 superati e 7 saltati. **Se la partenza non è verde, ci si
ferma.**

### Fase 1 — Il core chiede il percorso

Crea N1/N2: legge il flag in `pluginDescription.json5` e restituisce `/data/<nome>/`
se c'è, altrimenti la cartella del plugin. Sincrono e senza dipendenze da `pluginSys`.

Passano da lì tutti i punti che oggi compongono il percorso a mano:

- **core:** `pluginSys` (lettura del descrittore, `isInstalled`, `version`),
  `materializeDirDefaults`, `materializeMissingConfigs`, `reconcileSchemaVersions`,
  `resetConfigsToDefault`, `migrationRunner`, `storageWritabilityCheck`,
  `accessInvariantCheck`, `cliBridge/handlers`, `index.js`;
- **strumenti:** `bin/ital8cms-cli.js`, `scripts/init.js`, `pluginScanner`,
  `backupManager`, `stateManager`, `demoSeeder`, `pluginDepsReconciler`;
- **test:** `tests/jest.config.js`, `tests/globalSetup.js`, `core/testHelpers/pluginSandbox.js`.

I temi usano gli stessi moduli e **restano come sono**: `ensureThemesInstalled` non
si tocca.

**Fatta quando:** la suite passa **senza modificare nessun test esistente**; i test
nuovi coprono flag presente, assente e non booleano.

### Fase 2 — I plugin chiedono il percorso, e nasce il censimento

I 27 plugin sostituiscono i percorsi scritti a mano. `dbApi` legge `dbEngines` del
consumatore dal percorso dato dal core. `admin` fa lo stesso per
`pluginsManagment.js` e `pluginsInstall.js`.

Nasce il censimento N9: elenca ogni scrittura su disco dei plugin e i percorsi verso
altri plugin, con le esenzioni e la loro ragione. Le violazioni che la fase 3
toglierà entrano come esenzioni **temporanee**, contate.

**Fatta quando:** suite verde senza cambiare comportamento. **Mutazioni:** un plugin
finto che scrive in `plugins/<altro>/` deve far fallire il censimento, che lo nomina.

### Fase 3 — Dal proprietario

I servizi offrono lettura e salvataggio delle proprie configurazioni (N7): legge,
valida, fa la copia, scrive in modo atomico, ricarica. I plugin admin la usano.

- Coppie: `seo`, `rateLimiter`, `urlRedirect`, `sentinel`, `analytics`,
  `csrfProtection`.
- `adminAccessControl` e `adminBootstrapNavbar` chiedono i ruoli ad `adminUsers`
  invece di aprire `userRole.json5`.
- `adminSentinel` chiede a `sentinel` anche la **lettura** dei log.

Vanno conservati i validatori esistenti, i commenti dei file e la ricarica a caldo.
`urlRedirect.reloadRules()` è obbligatoria dopo ogni scrittura.

**Fatta quando:** nessuna esenzione temporanea nel censimento;
`tests/unit/admin/guiConfigRoundTrip.test.js` verde. **Mutazioni:** togliere la
ricarica; togliere la validazione.

### Fase 4 — Lo spostamento

N3 e N4. Al boot gira **dopo** il lock di istanza singola e **prima** di
`materializeMissingConfigs`, e negli altri ingressi di T4 prima di ogni lettura. Senza
flag non fa nulla.

Ordine interno: controlla tutto → copia di sicurezza delle configurazioni → sposta
(rinomina, oppure copia-verifica-cancella su `EXDEV`) → registra. Ogni passo è
ripetibile.

**Fatta quando** questi casi sono provati su installazioni finte:

1. installazione vecchia completa: ogni file arriva, byte per byte;
2. **processo ucciso dopo ogni singolo passo**, poi riavviato: nessun file perso,
   stato finale identico al caso 1;
3. permesso negato o disco pieno su un file: non si sposta **nulla**;
4. secondo boot: non fa nulla;
5. conflitto (D5) nelle tre varianti: uguali, vecchio al default, diversi;
6. `EXDEV` simulato;
7. ritorno alla versione vecchia e nuovo aggiornamento.

**Mutazioni:** invertire copia e cancellazione; materializzare prima di spostare.

### Fase 5 — Si accende il flag, un gruppo alla volta

Un commit per gruppo. Per ognuno: flag, test aggiornati alla nuova posizione, avvio
vero da installazione vecchia e da installazione pulita.

1. `urlRedirect` + `adminUrlRedirect` (pilota: ha configurazioni, dati e backup)
2. `csrfProtection`, `rateLimiter`, `seo`, `analytics`, `sentinel`, ciascuno col suo admin
3. gli 11 liberi: `admin`, `adminMedia`, `bootstrap`, `dbApi`, `exampleComplete`,
   `examplePlugin`, `idleWatch`, `mailer`, `media`, `ostrukUtility`, `simpleI18n`
4. `adminUsers` + `adminAccessControl` + `adminBootstrapNavbar` + `bootstrapNavbar`

**Prova obbligatoria dell'ultimo gruppo:** un'installazione vecchia con un utente
creato davvero, aggiornata: l'utente deve riuscire a entrare con la sua password.

**Fatta quando:** tutti i 27 hanno il flag, e un boot da zero non scrive nulla in
`plugins/`. Da qui un plugin senza flag produce l'avviso della regola 9.

### Fase 6 — Pulizia

`.gitignore`: via le righe dei singoli plugin. Attenzione all'ordine: una riga si
toglie solo se un'installazione appena aggiornata non lascia più nulla in quel posto.
Permessi 700 (T7). `getWritablePaths()` resta per le sole eccezioni fuori da `/data`,
che il core sonda da sé.

**Fatta quando:** dopo un boot e l'uso del pannello, `git status` è pulito.

### Fase 7 — `uninstall`, `purge` e dati rimasti

Regole 15 e 16, con D1-D3. `purge` mostra l'elenco e chiede conferma; con PostgreSQL e
MariaDB passa da N8. Le cartelle senza plugin sono segnalate da un comando e
dall'installazione da Git, che chiede se riusarle. `exampleComplete.uninstallPlugin`
smette di cancellare i dati.

**Fatta quando:** provati i rifiuti (plugin distribuito, dipendenti attivi, CMS
acceso, plugin senza flag) e l'installazione su dati rimasti.

### Fase 8 — Documentazione

`CLAUDE.md`, `core/EXPLAIN-pluginsSys.it.md`, i README e gli EXPLAIN dei plugin
toccati, `plugins/dbApi/SPEC.it.md`, `docs/architettura.it.md`,
`docs/decisions/config-lifecycle.it.md` e `config-migrations.it.md`, le skill in
`.claude/skills/`, `CHANGELOG.md`, `TODO.md`, stato dei due documenti.

**Fatta quando:** nessun documento vivo indica ancora i file in `plugins/<nome>/`.

### Fase 9 — Verifica finale

Da un clone pulito: suite completa su Node 24 e 26, Playwright con `globalPrefix`,
`npm run backup` e `restore`, aggiornamento simulato da `main`.

### Fase 10 — Revisione indipendente e rapporto

A lavoro finito, un agente che non ha partecipato a nessuna fase rilegge l'intero
diff contro lo standard. Cerca in quest'ordine: perdite di dati, punti che leggono
ancora la vecchia posizione, regole non rispettate, test indeboliti.

I rilievi confermati si correggono e la suite si ripete; gli altri vanno nel
rapporto (§7) con la ragione per cui non sono stati accolti.

---

## 7. Il rapporto della mattina

1. Fasi chiuse e fase in corso, con i commit.
2. Test: numeri di partenza e di arrivo, quelli modificati e perché.
3. **Nomi scelti durante la notte**, con le alternative.
4. Decisioni prese da solo, e quelle lasciate al maintainer.
5. Difetti trovati per strada e non toccati.
6. Rilievi della revisione finale: corretti, respinti, lasciati aperti.
7. Cosa provare a mano prima del merge.

---

## 8. Rischi

| Rischio | Come si contiene |
|---|---|
| Utenti persi all'aggiornamento | spostamento prima della materializzazione; prova con login vero (fase 5.4) |
| Un punto che legge ancora il vecchio posto, in silenzio | fasi 1-2 a comportamento invariato; censimento; boot da zero che non scrive in `plugins/` |
| Test adattati fino a non verificare più nulla | regola di esecuzione 7 |
| Il lavoro non finisce in una notte | fino alla fase 4 il CMS si comporta come prima; dalla 5 ogni commit è un gruppo completo |

---

## 9. Fuori perimetro

- Temi e configurazioni del core.
- I repository esterni: `ital8cms-plugin-ccxt` e i pacchetti di prova. Avranno
  bisogno del flag, e fino ad allora funzionano nel vecchio modo.
- La GUI per `uninstall` e `purge`.
- Le altre voci di `TODO.md`, anche se si incontrano nei file toccati.
