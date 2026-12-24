<!-- ital8doc v1-1 · tipo: decision · lang: it · ref -->
# Implementazione: la cartella dati dei plugin

> **Stato: ESEGUITA** il 2026-12-24 (v4.0.0; avanzamento in §9). In attesa della revisione e
> del merge del maintainer. Realizza lo standard
> [`plugin-data-folder.it.md`](./plugin-data-folder.it.md), citato qui come « regola N ». Le
> decisioni D1-D8 (§3) e il nome N10 sono confermati con il via.

Il documento è pensato per essere eseguito **senza nessuno presente**, anche da una
sessione che non ha visto la discussione: tutto ciò che serve è qui o nello standard.

---

## 1. Le due idee che rendono il lavoro sicuro

**Prima si cambia il codice senza cambiare il comportamento, poi si accende un
interruttore.** Nelle fasi 1-4 nessun plugin ha il flag `usesDataFolder`: ogni file
resta dov'è. Solo nella fase 5 i plugin lo ricevono, un gruppo alla volta.

**I file di un plugin stanno dove sta il suo `pluginConfig.json5` vivo.** Il flag dice
dove i file *devono* andare; la posizione del descrittore dice dove *sono*. Il core
risponde così a chi chiede il percorso:

| Flag | Descrittore vivo | Risposta |
|---|---|---|
| assente | ovunque | `plugins/<nome>/` |
| presente | solo nel vecchio posto | `plugins/<nome>/` — non ancora spostato |
| presente | nel nuovo posto | `/data/<nome>/` |
| presente | in nessuno dei due, ma nel vecchio posto ci sono altre configurazioni vive | `plugins/<nome>/` — non ancora spostato |
| presente | in nessuno dei due, e nel vecchio posto non c'è nulla | `/data/<nome>/` — installazione nuova |

Ne segue che se lo spostamento non riesce **il CMS continua a funzionare dal vecchio
posto**, utenti compresi; che wizard, `reset`, `migrate` e `deps-sync` trovano sempre i
file giusti senza doverli spostare; e che **solo il boot sposta**.

---

## 2. Regole di esecuzione

1. **Si lavora in un clone fatto da GitHub**, mai nella cartella di sviluppo del
   maintainer: i test avviano il CMS e scrivono nei config vivi. Un clone della
   cartella locale non potrebbe fare push su un ramo aperto lì. Sulla macchina del
   maintainer i test vogliono `nix-shell` attivo (`scripts/checkNixShell.js`).
2. **Un ramo dedicato**, `claude/plugin-data-folder`. Mai commit su `main`, mai merge.
   Dopo la fase 1 si apre una **pull request in bozza**: la CI parte solo da lì. Push e
   pull request sono autorizzati dal maintainer (2026-12-23); il merge è suo.
3. **Commit piccoli, solo a suite verde**, con push immediato: uno per fase, uno per
   coppia nella fase 3, uno per gruppo nella fase 5. Ogni commit aggiorna §9.
4. **Un nome non previsto in §4** lo sceglie chi esegue, seguendo `CLAUDE.md`, e lo
   elenca nel rapporto. Autorizzato dal maintainer (2026-12-23).
5. **Una decisione non prevista** si prende solo se è reversibile e non tocca i dati
   degli utenti; va nel rapporto. Altrimenti si salta quella parte e si prosegue con
   ciò che non ne dipende.
6. **Ci si ferma** se lo stesso errore resiste a tre tentativi diversi, se un test
   mostra una perdita di dati che non si sa spiegare, o se per far passare un test
   bisognerebbe togliergli una verifica.
7. **Un test esistente si modifica solo in due casi:** fissava la vecchia posizione dei
   file, oppure il vecchio canale di scrittura (il plugin admin che apre il file del
   gestito). Le verifiche restano tutte: file salvato, copia creata, ricarica chiamata,
   rifiuto se non valido. Ogni modifica va nel rapporto con la ragione.
8. **Bug di `koa-classic-server`:** non si aggirano, si segnalano nel rapporto.
9. **Ogni fase viene riletta da un agente diverso** da chi l'ha scritta, prima del
   commit. Riceve lo standard, questo documento e il diff. Un suo rilievo si corregge
   solo dopo averlo riprodotto. Autorizzato dal maintainer (2026-12-23).
10. **Due agenti non scrivono mai sugli stessi file nello stesso momento.** In parallelo
    vanno solo letture, prove e plugin indipendenti.
11. **Se l'esecuzione si interrompe** (limite di utilizzo, macchina spenta), chi
    riprende legge §9, scarta ciò che non è in un commit e riparte dalla prima fase non
    chiusa. All'avvio si programma una ripresa automatica.
12. **Se il tempo stringe si salta la fase 8** (`uninstall` e `purge`): oggi la rimozione
    di un plugin non esiste, quindi lo standard sta in piedi anche senza.

---

## 3. Decisioni

### Confermate con il via (cambiano ciò che l'utente vede)

| # | Domanda | Scelta | Perché |
|---|---|---|---|
| **D1** | `uninstall` su un plugin distribuito col CMS? | **Rifiutato**, con il suggerimento di disattivarlo | i suoi file sono tracciati da git: cancellarli blocca `npm run update`, che pretende l'albero pulito |
| **D2** | `purge` su un plugin distribuito col CMS? | Cancella solo `/data/<nome>/`; al boot rinasce dai default. Rifiutato per gli `essentialPlugins` | è un « riparti da zero », senza effetti su git |
| **D3** | Dove stanno `uninstall` e `purge`? | Solo da terminale, a CMS fermo | un plugin caricato in memoria non si toglie in modo pulito |
| **D4** | Il plugin `admin` modifica il `pluginConfig` di tutti | Eccezione alla regola 5, da aggiungere allo standard | è il suo mestiere: attivare e configurare plugin |
| **D5** | Lo stesso file esiste nei due posti (regola 11) | Vedi sotto | senza, tornare indietro e riaggiornare bloccherebbe il CMS |
| **D6** | `dataPath` punta a una cartella scelta dall'utente | Si spostano solo i file con i nomi che il plugin riconosce; se è fuori dal progetto si **copiano** | quella cartella può contenere altro, e questa può essere una copia del sito vero |
| **D7** | `npm run update -- --tag <versione vecchia>` | Prima di cambiare versione, i file tornano nel vecchio posto | la versione vecchia non conosce `/data`: ricreerebbe gli account vuoti |
| **D8** | Lo spostamento non è possibile (permessi, disco pieno) | Non si sposta **nulla**, il CMS parte dal vecchio posto e avvisa a ogni boot | un sito che funziona vale più di uno standard rispettato |

**D5 in dettaglio.** La copia scartata va **sempre** in `/data/_relocation/`, mai
cancellata.

- *Configurazioni:* si confrontano i valori ignorando `version`, `isInstalled` e
  `schemaVersion`, che il boot scrive da sé. Se sono uguali vale il nuovo. Se una sola
  delle due è rimasta al default, vale l'altra. Se sono diverse ed entrambe modificate,
  quel plugin si ferma e il messaggio indica il comando per scegliere (N10). Una chiave
  del default che manca è una scelta, a meno che la copia venga da una struttura più
  vecchia.
- *Dati* (log, contatori, stato): non hanno un default con cui confrontarsi. Vale il
  nuovo. I file di un database (`.db`, `-wal`, `-shm`) seguono tutti la stessa sorte.

### Già prese in questo documento (tecniche, reversibili)

| # | Scelta | Ragione |
|---|---|---|
| T1 | Il percorso lo dà un modulo del core richiamabile da solo, non `pluginSys` | 14 plugin leggono la propria config al `require`, prima che `pluginSys` possa passare qualcosa |
| T2 | Le firme del contratto dei plugin non cambiano | T1 lo rende superfluo |
| T3 | Negli script di `migrations/`, `ctx.packageDir` diventa la cartella dei **vivi** | gli script la usano solo per quelli. Il **runner** invece deve cercare i `.default` nella cartella del codice: oggi li cerca accanto al vivo (`migrationRunner.js:444`) e salterebbe in silenzio |
| T4 | Solo il boot sposta, dopo aver preso il lock di istanza singola | `deps-sync` gira dentro l'aggiornamento **prima** dello smoke test, e il rollback ripristina solo codice e `node_modules`: spostare lì perderebbe gli utenti |
| T5 | Il descrittore si sposta **per ultimo** | è lui a dire dove vive il plugin (§1) |
| T6 | I vecchi `backups/` dei plugin admin restano a loro; i nuovi li scrive il proprietario | non si indovina a chi appartenga una copia vecchia |
| T7 | Lo spostamento toglie `dataPath` e `SQLitePath` dalla config viva, dopo aver registrato l'esito | una voce in `migrations/` farebbe comparire a tutti un box da risolvere a mano |
| T8 | `dbApi` scrive **sempre** in `/data/<nome>/dbApi/`, anche per un plugin senza flag | altrimenti metterebbe un database nella cartella del codice |
| T9 | `/data` nasce con permessi 700; se non si può, avviso e si prosegue | un volume montato può non permetterlo |
| T10 | Le righe del `.gitignore` per i vecchi posti **restano fino alla 1.0** | servono ai plugin senza flag e a chi non ha ancora spostato |
| T11 | « Distribuito col CMS » = ha file tracciati dal git del CMS | è la condizione che blocca l'aggiornamento |
| T12 | `CHANGELOG.md`: una voce sola, **v4.0.0** | cambia la posizione di tutti i dati e il contratto per chi scrive plugin |

---

## 4. Nomi

**Approvati dal maintainer il 2026-12-23.**

| # | Serve per | Nome |
|---|---|---|
| N1 | modulo che dà il percorso | `core/pluginDataFolder.js` |
| N2 | la sua funzione | `getPluginDataFolder(pathPluginFolder)` |
| N3 | modulo che sposta i file | `core/relocatePluginData.js` |
| N4 | elenco delle vecchie posizioni | `core/legacyPluginDataPaths.js` |
| N5 | registro, copie di sicurezza e copie scartate | `/data/_relocation/` |
| N6 | etichetta dei messaggi al boot | `[RELOCATE]` |
| N7 | lettura e scrittura delle config offerte dal proprietario | `configStore` (`read`, `save`) in `core/configStore.js` |
| N8 | cancellare lo spazio dati in `dbApi` | `dropPluginSpace()` |
| N9 | test di censimento | `tests/unit/core/pluginDataCensus.test.js` |
| N10 | scegliere quale copia tenere in un conflitto | `npm run cli -- relocate <plugin> --keep data\|plugin` |

Approvati in precedenza: `usesDataFolder`, `uninstall`, `purge`.

**Contratto di N2,** perché due esecutori scrivano lo stesso modulo: sincrona; la radice
del progetto è due livelli sopra la cartella ricevuta; flag diverso da `true` = assente;
`pluginDescription.json5` **mancante** = senza flag, **illeggibile** = errore, mai un
ripiego; un argomento che non è una stringa viene restituito com'è. L'esistenza del
descrittore si legge a ogni chiamata, senza cache.

---

## 5. Cosa si sposta

Per **ogni** plugin, senza elencarlo: i `x.json5` che hanno un `x.default.json5`, le
copie `*.backup-v*` lasciate dalle migrazioni del CMS, la cartella `backups/`, e
`scripts/initState.json5`, che va al primo livello.

In più, dichiarati uno per uno (N4):

| Plugin | Da `plugins/<nome>/` | A `/data/<nome>/` |
|---|---|---|
| `analytics` | `analytics*.jsonl` in `data/` | primo livello |
| `sentinel` | log e censimenti in `data/` | primo livello |
| `sentinel` | `decoys/data/` | `decoys/` |
| `rateLimiter` | `state/`, `logs/` | invariati |
| `urlRedirect` | `redirectHitCount.json5` | invariato |
| `mailer` | `mailerQueue.json5`, `mailerLog.json5`, `mailerFakeOutbox.json5` | invariati |
| `admin` | `pluginInstallLog.json5`, `themeInstallLog.json5` | invariati |
| `exampleComplete` | contenuto di `data/` | primo livello |
| `dbApi` | `/data/dbApi/<plugin>/` *(già fuori dal plugin)*, con i file `-wal` e `-shm` | `/data/<plugin>/dbApi/` |

**Non si spostano** i `.gitkeep` (sono tracciati: muoverli bloccherebbe `npm run update`)
e il `node_modules` di un plugin.

---

## 6. Le fasi

Ogni fase finisce con la **suite completa** verde (`npm test`: jest e Playwright), la
rilettura di un altro agente (regola 9) e le proprie mutazioni viste diventare rosse.

### Fase 0 — Preparazione

1. Clone da GitHub, ramo, `npm ci`, suite completa. Numeri di partenza sul commit
   `b2b0299b`: jest 6384 superati e 7 saltati. **Se non è verde, ci si ferma.**
2. **L'installazione vecchia di riferimento.** Con il codice di `main`, in una cartella a
   parte, si avvia il CMS e lo si usa davvero: un utente root creato dal wizard e uno dal
   pannello, un ruolo, regole di redirect con contatori, visite registrate, un blocco del
   `rateLimiter`, un salvataggio da ogni GUI admin (così nascono i `backups/`), una mail
   finta in coda. Se ne conserva una copia intatta con l'elenco dei file e i loro hash.

È il banco di prova delle fasi 4, 5 e 9. Va prodotta dal codice vero, non scritta a mano:
i file finti hanno solo ciò che ci si è ricordati di metterci.

### Fase 1 — Il core chiede il percorso

Crea N1/N2. Passano da lì:

- **core:** `pluginSys` (descrittore, `isInstalled`, `version`), `materializeDirDefaults`,
  `materializeMissingConfigs`, `reconcileSchemaVersions`, `resetConfigsToDefault`,
  `migrationRunner`, `storageWritabilityCheck`, `accessInvariantCheck`,
  `cliBridge/handlers`, `index.js`;
- **strumenti:** `bin/ital8cms-cli.js`, `scripts/init.js`, `pluginScanner`,
  `pluginInitRunner`, `backupManager`, `stateManager`, `demoSeeder`,
  `pluginDepsReconciler`, `generateConfigDefaults`, `plugins/adminUsers/scripts/init.js`
  (crea l'utente root);
- **preparazione dei test:** `tests/jest.config.js`, `tests/globalSetup.js`,
  `tests/e2e/startWebServer.js` e i setup di `tests/e2e/`, `core/testHelpers/pluginSandbox.js`
  (che deve creare `<tmp>/plugins/<nome>/`, altrimenti i dati finirebbero fuori dal sandbox);
- **messaggi** che dicono all'utente dove guardare: `index.js:104`, `pluginSys.js:773`.

Due aggiunte di sicurezza:

- `materializeDirDefaults` **rifiuta** di creare un vivo se ne esiste uno nell'altro
  posto (regola 11).
- `pluginsInstall.js:409` usa `resetConfigsToDefault` per scartare i vivi pubblicati nel
  repository clonato: deve agire **sulla cartella clonata**, mai su `/data`. E se
  `/data/<nome>/` esiste già, fino alla fase 8 l'installazione si rifiuta.

I temi usano gli stessi moduli e restano come sono; `ensureThemesInstalled` non si tocca.

**Fatta quando:** la suite passa senza cambiare nessuna **verifica** dei test esistenti
(solo i file di preparazione elencati); test nuovi per le quattro righe della tabella in
§1 e per il contratto di N2.

### Fase 2 — I plugin chiedono il percorso, e nasce il censimento

I 27 plugin sostituiscono i percorsi scritti a mano. `dbApi` legge `dbEngines` del
consumatore dal percorso dato dal core; `admin` fa lo stesso in `pluginsManagment.js` e
`pluginsInstall.js`.

⚠️ In `mailer`, `dbApi` e `sentinel` la stessa variabile serve **sia al codice sia ai
dati** (in `mailer`, `pluginFolder` arriva a `templateRenderer.js` e a `mailQueue.js`).
Vanno separate: sostituirla in blocco romperebbe i template.

Nasce il censimento N9: elenca **letture e scritture** dei file vivi, proprie e altrui,
con le esenzioni e la loro ragione. Le violazioni che la fase 3 toglierà entrano come
esenzioni temporanee, contate.

**La prova a interruttore acceso.** Senza flag, un punto dimenticato non si vede: tutto
continua a funzionare. Quindi in una copia temporanea si accende il flag su **tutti** i
27 plugin, si avvia da zero, si crea un utente e si entra nel pannello.

**Fatta quando:** suite verde; nella prova a interruttore acceso nessun file vivo compare
in `plugins/` (tranne `node_modules`: `adminMedia` installa le sue dipendenze al primo
boot). **Mutazione:** un plugin finto che scrive in `plugins/<altro>/` fa fallire il
censimento, che lo nomina.

### Fase 3 — Dal proprietario

I servizi offrono lettura e salvataggio delle proprie configurazioni (N7): legge, valida,
fa la copia, scrive in modo atomico, ricarica. Un commit per coppia.

- **Coppie:** `urlRedirect` per prima, poi `csrfProtection`, `rateLimiter`, `seo`,
  `analytics`, `sentinel`.
- `adminAccessControl` e `adminBootstrapNavbar` chiedono i ruoli ad `adminUsers`.
- `adminSentinel` chiede a `sentinel` anche la lettura dei log.

Tre cose da sapere:

- I validatori di `seo` e `analytics` stanno nei plugin **admin**
  (`seoConfigValidator.js`, `analyticsConfigValidator.js`): passano al servizio, con i
  loro test.
- `csrfProtection` e `sentinel`, se spenti dalla propria configurazione, **non
  condividono nulla**. `configStore` deve restare raggiungibile, altrimenti dal pannello
  non si potrebbero più riaccendere.
- `urlRedirect.reloadRules()` è obbligatoria dopo ogni scrittura.

**Fatta quando:** nessuna esenzione temporanea nel censimento, tranne D4;
`tests/unit/admin/guiConfigRoundTrip.test.js` verde; per ogni GUI un salvataggio vero dal
pannello. **Mutazioni:** togliere la ricarica; togliere la validazione; servizio spento.

### Fase 4 — Lo spostamento

N3 e N4. Al boot gira **dopo** il lock di istanza singola e **prima** di
`materializeMissingConfigs`. Senza flag non fa nulla.

Ordine interno: controlla tutto → copia di sicurezza delle configurazioni → sposta i dati
→ sposta le configurazioni → sposta il descrittore → registra. Su `EXDEV` copia su un nome
temporaneo, verifica, rinomina, e solo dopo cancella l'originale: così un'interruzione non
lascia mai un file a metà col nome buono.

**Fatta quando** questi casi sono provati partendo dall'installazione di riferimento:

| # | Caso | Esito atteso |
|---|---|---|
| 1 | aggiornamento normale | ogni file arriva con lo stesso hash |
| 2 | processo ucciso **dopo ogni singolo passo**, poi riavviato | stato finale identico al caso 1 |
| 3 | permesso negato o disco pieno su un file | non si sposta nulla; **il CMS parte e gli utenti entrano**, anche al secondo boot |
| 4 | secondo boot | non fa nulla |
| 5 | conflitto, in tutte le varianti di D5 | come in D5; nessuna copia cancellata |
| 6 | `/data` su un altro disco | come il caso 1 |
| 7 | aggiornamento fallito con rollback automatico | il codice vecchio ritrova tutto |
| 8 | seconda istanza avviata durante lo spostamento | si ferma sul lock |

**Mutazioni:** invertire copia e cancellazione; spostare il descrittore per primo;
materializzare prima di spostare.

### Fase 5 — Si accende il flag, un gruppo alla volta

Un commit per gruppo. Per ognuno: flag, test aggiornati alla nuova posizione, avvio vero
dall'installazione di riferimento e da un'installazione pulita.

1. `urlRedirect` + `adminUrlRedirect` (pilota: ha configurazioni, dati e backup)
2. `csrfProtection`, `rateLimiter`, `seo`, `analytics`, `sentinel`, ciascuno col suo admin
3. gli 11 liberi: `admin`, `adminMedia`, `bootstrap`, `dbApi`, `exampleComplete`,
   `examplePlugin`, `idleWatch`, `mailer`, `media`, `ostrukUtility`, `simpleI18n`
4. `adminUsers` + `adminAccessControl` + `adminBootstrapNavbar` + `bootstrapNavbar`

Con `analytics` se ne va `dataPath`, e non basta toglierlo dal `.default`: il form lo
invia sempre, e il validatore rifiuta il valore vuoto (misurato), quindi **non si potrebbe
più salvare**. Vanno puliti anche la pagina `analyticsSettings`, `settings.js`, il
validatore e `analyticsFileManager.js`, con un test sul contenuto inviato dal form. Lo
stesso controllo vale per `dataPath` di `sentinel` e `exampleComplete` e per `SQLitePath`
di `dbApi`.

**Prova obbligatoria dell'ultimo gruppo:** gli utenti dell'installazione di riferimento
entrano con le loro password, e quello col ruolo limitato resta limitato.

**Fatta quando:** tutti i 27 hanno il flag. Da qui un plugin senza flag produce l'avviso
della regola 9.

### Fase 6 — Permessi e ritorno indietro

Permessi 700 (T9): si chiude una cartella aperta a tutti; una già chiusa agli **altri**
resta com'è, col gruppo che qualcuno ha scelto apposta. Il ritorno a una versione vecchia (D7) usa il registro e la stessa funzione di
spostamento, al contrario. Il comando N10. Nel `.gitignore` si aggiungono le posizioni
vecchie che mancano (`mailer`, e `backups/` di ogni plugin); le altre righe restano (T10).

Al boot il core sonda `/data` e le sue sottocartelle e **avvisa**, senza fermare nessuno: un
sito in sola lettura deve continuare a funzionare (D8). `getWritablePaths()` resta quindi
utile anche dentro `/data`: è il modo in cui un plugin dice « senza questa cartella non
parto ».

**Fatta quando:** andata e ritorno riportano l'installazione di riferimento agli stessi
hash; dopo un boot e l'uso del pannello `git status` è pulito.

### Fase 7 — Documentazione

`CLAUDE.md`, `core/EXPLAIN-pluginsSys.it.md`, README ed EXPLAIN dei plugin toccati,
`plugins/dbApi/SPEC.it.md`, `docs/architettura.it.md`, `config-lifecycle.it.md`,
`config-migrations.it.md`, `docs/backup-strategie.it.md`, `docs/self-update.it.md`, le
skill in `.claude/skills/`, `CHANGELOG.md`, `TODO.md`, stato dei due documenti.

**Fatta quando:** nessun documento vivo indica ancora i file in `plugins/<nome>/`.

### Fase 8 — `uninstall`, `purge` e dati rimasti *(rinviabile)*

Regole 15 e 16, con D1-D3.

- `purge` mostra l'elenco e chiede conferma. Con PostgreSQL e MariaDB il comando apre da
  sé il motore di `dbApi` e chiama N8, perché a CMS fermo nessun plugin è caricato.
- `uninstallPlugin()` del contratto **non viene chiamata**: a CMS fermo non c'è un
  `pluginSys` da passarle. Va detto nella documentazione. `exampleComplete` smette di
  cancellarvi i dati.
- `uninstall` si ferma se nella cartella del plugin restano file che non sono codice, e li
  elenca: un plugin di terzi può aver adottato il flag senza dichiarare i vecchi dati.
- Le cartelle senza plugin sono segnalate da un comando. L'installazione da Git su dati
  rimasti si rifiuta con un errore che indica le due scelte, riusare o ripartire.

**Fatta quando:** provati i rifiuti (plugin distribuito, dipendenti attivi, CMS acceso,
plugin senza flag, file estranei) e l'installazione su dati rimasti.

### Fase 9 — Verifica finale

Da un clone pulito: suite completa e Playwright con `globalPrefix`; aggiornamento
dell'installazione di riferimento con `npm run update`; `npm run backup` e `restore`. In
locale c'è solo Node 24: **Node 26 lo prova la CI** della pull request, che deve essere
verde.

### Fase 10 — Revisione indipendente e rapporto

Un agente che non ha partecipato a nessuna fase rilegge l'intero diff contro lo standard.
Cerca in quest'ordine: perdite di dati, punti che leggono ancora la vecchia posizione,
regole non rispettate, test a cui è stata tolta una verifica.

I rilievi confermati si correggono e la suite si ripete; gli altri vanno nel rapporto con
la ragione per cui non sono stati accolti.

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
| Utenti persi all'aggiornamento | la regola del descrittore (§1), il rifiuto in `materializeDirDefaults`, il login vero nelle fasi 2, 4 e 5 |
| Un punto che legge ancora il vecchio posto, in silenzio | la prova a interruttore acceso della fase 2; il censimento anche sulle letture |
| Test adattati fino a non verificare più nulla | regola di esecuzione 7; revisione finale |
| Chi torna a mano a una versione vecchia (`git checkout`, senza `npm run update`) | non copribile: quel codice non conosce `/data`. Va scritto nella documentazione, con il comando per riportare indietro i file |
| Il lavoro non finisce in una notte | fino alla fase 4 il CMS si comporta come prima; dalla 5 ogni commit è un gruppo completo; la 8 si può rinviare |

---

## 9. Avanzamento

Si aggiorna a ogni commit. È il punto da cui riparte chi riprende il lavoro.

| Fase | Stato | Commit | Note |
|---|---|---|---|
| 0 | chiusa | — | partenza: jest 6384 superati e 7 saltati, Playwright 101 e 18 (1 saltato ciascuno) |
| 1 | chiusa | `il core chiede dove sono i file di un plugin` | nessuna verifica esistente modificata; gli 8 rilievi della rilettura sono corretti in `802321c` |
| 2 | chiusa | `i plugin chiedono al core dove stanno i loro file` | prova a interruttore acceso superata: nessun vivo in `plugins/`; 8 accessi fra plugin in esenzione temporanea; i 7 rilievi della rilettura sono corretti in `il censimento guardava i nomi delle variabili` |
| 3 | chiusa | un commit per coppia, l'ultimo è `sentinel e adminUsers: nessuno apre più i loro file` | nessuna esenzione temporanea nel censimento; gli 8 rilievi della rilettura sono corretti in `salvare il nome del sito poteva riaprire una pagina riservata` |
| 4 | chiusa | `i file dei plugin si spostano in /data al primo avvio` | nessun plugin ha ancora il flag, quindi non sposta nulla; processo ucciso dopo ogni operazione, su uno e su due dischi; 29 mutazioni rosse; gli 8 rilievi della rilettura, 3 dei quali perdevano dati, sono corretti in `lo spostamento poteva cancellare l'unica copia` |
| 5 | chiusa | un commit per gruppo, l'ultimo è `gli utenti e le navbar tengono i loro file in /data` | tutti i 27 plugin col flag; provati aggiornando l'installazione di riferimento, da zero, e col browser |
| 6 | chiusa | `tornare a una versione vecchia riporta indietro i file` | andata e ritorno: 77 file, stessi hash; provati `npm run update -- --tag` e `npm run restore`. `getWritablePaths()` resta com'era (vedi §6) |
| 7 | chiusa | `la documentazione indica i file in /data` | un documento che indica il vecchio posto fa fallire il censimento; `CHANGELOG.md` e `TODO.md` si scrivono una volta sola, chiudendo la 8 |
| 8 | chiusa | `togliere un plugin: uninstall conserva i dati, purge no` | 36 mutazioni rosse; `purge` provato anche su PostgreSQL 14 e MariaDB 11.8 veri |
| 9 | chiusa | `dopo un ripristino, npm run update non partiva più` | clone mai avviato: jest 6643 superati e 7 saltati, Playwright 118 e 18 (1 saltato ciascuno); aggiornamento vero avanti, indietro e avanti, backup e ripristino: 61 file spostati, tre utenti che entrano a ogni passo; CI verde su Node 24 e 26 |
| 10 | chiusa | da `tornare indietro dopo un avvio interrotto` a `ripristinare la copia di una versione vecchia` | tre revisori (secondo attacco allo spostamento, codice, test e documenti): 36 rilievi, corretti dopo averli riprodotti, salvo quelli passati a `TODO.md`; aggiornamento vero ripetuto sul codice finale, con il ripristino della copia fatta dal vecchio aggiornatore |

---

## 10. Fuori perimetro

- Temi e configurazioni del core.
- I repository esterni: `ital8cms-plugin-ccxt` e i pacchetti di prova. Avranno bisogno
  del flag, e fino ad allora funzionano nel vecchio modo.
- La GUI per `uninstall` e `purge`.
- Le altre voci di `TODO.md`, anche se si incontrano nei file toccati.
