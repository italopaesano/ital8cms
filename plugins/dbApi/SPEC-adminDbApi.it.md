<!-- ital8doc v1-1 · tipo: reference · lang: it -->
# adminDbApi — Specifiche

> **STATO: BOZZA — il plugin non esiste ancora.** Il *service plugin* su cui si
> appoggia — [`dbApi`](./SPEC.it.md) — è invece **implementato e testato**
> (14/12/2026).
>
> ⚠️ **Perché questo file sta in `plugins/dbApi/` e non in `plugins/adminDbApi/`.**
> Era stato messo lì, e due presidi del progetto l'hanno respinto nella stessa
> esecuzione: `tests/integration/pluginLoading.test.js` (ogni cartella di
> `plugins/` deve avere `main.js`, `pluginConfig` e `pluginDescription`) e
> `tests/unit/packageIdentityCensus.test.js`, il cui messaggio dice la cosa esatta
> — « Se la cartella non è un pacchetto (per esempio materiale di appoggio), non
> deve stare qui dentro ». Una cartella in `plugins/` con dentro solo un documento
> è, per la convenzione del repository, un plugin rotto; il boot la ignora, i
> censimenti no, e hanno ragione loro. Il documento trasloca in
> `plugins/adminDbApi/SPEC.it.md` il giorno in cui il plugin nasce davvero.
>
> *(Il nome `SPEC-adminDbApi.it.md` è derivato da due nomi già approvati —
> `SPEC.it.md` e `adminDbApi` — ma resta **da confermare**.)*
>
> I nomi marcati **`DA APPROVARE`** non sono stati scelti. Approvato:
> **`dbApiManagement`**, il nome della sezione admin.
>
> Bozza del 14/12/2026.

---

## 1. Che cos'è

Il **twin admin** di `dbApi`, secondo la best practice del progetto: il service
plugin resta snello e senza UI, il twin possiede la GUI
(`CLAUDE.md` → *Twin Admin Plugin*). Coppie già consolidate: `seo`/`adminSeo`,
`analytics`/`adminAnalytics`, `urlRedirect`/`adminUrlRedirect`.

Una sola sezione admin: **`dbApiManagement`**, servita via symlink su
`/admin/dbApiManagement/`.

**Dipende da `dbApi`** (`dependency: { "dbApi": "^2.0.0" }`), e ne ottiene dati vivi e
configurazione dall'oggetto condiviso: `dbApi` dovrà offrirgli un `configStore`
(`core/configStore.js`). I suoi file non li apre
([`plugin-data-folder.it.md`](../../docs/decisions/plugin-data-folder.it.md), regola 5).

### Perché `dbApi` resta utilizzabile senza di lui

È il punto della separazione in twin: un'installazione headless — un server senza
pannello admin, `enableAdmin: false`, o semplicemente chi non vuole la GUI —
usa `dbApi` senza portarsi dietro una sezione admin, una dipendenza in più e il
peso della sua interfaccia.

---

## 2. Le Tre Viste, applicate a questo caso

Il progetto prescrive fino a tre viste coordinate sullo stesso stato
(`CLAUDE.md` → *Convenzioni Admin GUI*). Qui si applicano tutte e tre, ma con una
asimmetria che va dichiarata subito.

| Vista | Qui | Obbligatoria? |
|---|---|---|
| **A. Data view** | stato dei motori, spazi dei plugin, versioni di schema | **sì**: `dbApi` ha stato runtime |
| **B. Editor JSON5 raw** | `pluginConfig.json5` di `dbApi` | **sì**: è configurazione |
| **C. Form strutturato** | motore, percorso SQLite, credenziali | **raccomandato**: la config è ricca e contiene credenziali |

> ⚠️ **L'asimmetria: qui il salvataggio NON è un hot-reload.** Le altre GUI admin
> del progetto ricaricano a caldo (`reloadRules()` di `urlRedirect`, le azioni live
> di `rateLimiter`). `dbApi` no: il motore si sceglie **una volta e non si cambia**
> ([`SPEC.it.md`](./SPEC.it.md) §7), e le connessioni aperte non si
> rifanno sotto i piedi dei plugin che le stanno usando. Quindi il modello è
> **« Salva e riavvia »** (`pluginSys.requestRestart`), che `CLAUDE.md` prevede per
> le impostazioni create una sola volta al boot.

---

## 3. Vista A — che cosa mostrare

Tre blocchi, in ordine di quanto rispondono alla domanda « funziona? ».

### 3.1 I tre motori, e il loro stato reale

Da `getConnectableEngines()`, che risponde al **terzo** dei tre livelli di
« utilizzabile »: non « il driver c'è », non « la porta è aperta », ma « ci si è
connessi davvero » ([`SPEC.it.md`](./SPEC.it.md) §3).

Per ciascuno: **il motore attivo** (uno solo), quali sono *utilizzabili*, e per
quelli che non lo sono **il motivo in chiaro** — `pg` non installato, server che
non risponde, blocco di config assente. I messaggi `dbApi` li produce già: la GUI
li mostra, non li riscrive.

> ⚠️ **Mai le credenziali in pagina.** I messaggi di `dbApi` riportano host e porta
> ma non la password, per costruzione. La GUI non deve reintrodurle: né in chiaro,
> né mascherate in un campo che un `view-source` rivela.

### 3.2 Il driver SQLite in uso, e se è il ripiego

È l'informazione che `dbApi` dichiara « silenziosa verso il plugin, **visibile a
chi amministra** ». Se gira su `node:sqlite` invece che su `better-sqlite3`, qui si
deve vedere, **con la ragione** — altrimenti il giorno in cui le prestazioni
cambiano non c'è modo di capire perché.

Accanto, un rimando al [`README.it.md`](./README.it.md) di `dbApi` per la procedura di
ricompilazione, **con il suo avvertimento**: serve alla copertura di piattaforma,
non alla velocità.

### 3.3 Gli spazi dei plugin

Un elenco di chi ha uno spazio aperto: il plugin, il tipo di spazio (file / schema
/ database), e la **versione di schema** da `getSchemaVersion()`.

Per SQLite anche la **dimensione del file**, che è l'unica metrica di crescita
disponibile senza interrogare il motore. Per i due motori-server la dimensione
richiede una query al catalogo: **da decidere** se vale il costo (§8.3).

---

## 4. Vista B — l'editor JSON5

L'editor del `pluginConfig.json5` **vivo** di `dbApi`, con *Valida* e *Salva*,
come in `adminAccessControl`.

Tre vincoli, tutti già convenzioni del progetto:

1. **Validazione lato server prima di ogni salvataggio**, riusando i moduli di
   `dbApi` e non una copia: `spaceResolver.ENGINES` per il motore,
   `engineGate.validateDeclaration` per le dichiarazioni.
2. **Scrittura atomica + backup** — le fa il `configStore` di `dbApi`.
3. **Scrittura chirurgica, non riserializzazione.** `core/setJson5Key.js` /
   `editJson5.js`: il `pluginConfig.default.json5` di `dbApi` è **fittamente
   commentato** (quasi cento righe, con i due blocchi dei motori-server
   commentati come esempio), e un `saveJson5` dell'oggetto intero li
   cancellerebbe tutti.

> ⚠️ **Il round-trip va presidiato con il FILE REALE.** È la lezione di
> `tests/unit/admin/guiConfigRoundTrip.test.js`: due GUI su otto erano rotte
> perché i test passavano al validatore payload scritti a mano nella forma che si
> aspettava, mai il file vero. Qui il rischio è più alto della media, perché il
> file reale contiene **blocchi commentati** che un parser può trattare in modo
> diverso dal previsto.

---

## 5. Vista C — il form

Tab, con i campi derivati dal config di `dbApi`:

| Tab | Campi |
|---|---|
| **Motore** | `selectedEngine` (tre scelte), con l'avviso che **non si cambia** |
| **SQLite** | `journalMode` |
| **PostgreSQL** | host, port, user, password, database, ssl, poolSize |
| **MariaDB** | host, port, user, password, `databasePrefix`, poolSize |

Coordinamento con la vista B secondo le regole del progetto: fonte di verità
unica (il file), validazione condivisa lato server, switch esplicito fra le viste
con **avviso di modifiche non salvate** (modal), come in `adminSeo/pageRules`.

### Il campo che richiede una decisione: la password

Un form che mostra una password la deve pur caricare da qualche parte. Tre strade,
da decidere (§8.1): non precompilarla mai e chiederla a ogni salvataggio;
precompilarla con un segnaposto che significa « invariata »; oppure non metterla
nel form e lasciarla al solo editor JSON5.

### Prova della connessione, prima di salvare

Un pulsante *Prova connessione* che chiama `probe()` del driver con i valori del
form **senza scriverli su disco**. È la differenza fra scoprire che le credenziali
sono sbagliate adesso o al prossimo riavvio — e visto che il salvataggio comporta
un riavvio, la seconda significa un sito giù.

---

## 6. Le rotte

Prefisso `/api/adminDbApi/`. Ogni rotta dichiara `access`, come impone il
contratto (una rotta senza `access` non viene registrata).

| Metodo | Path | Ruoli | Cosa fa |
|---|---|---|---|
| `GET` | `/status` | `[0, 1]` | motori, driver in uso, spazi, versioni di schema |
| `GET` | `/config` | `[0, 1]` | il `pluginConfig.json5` vivo, **senza le password** |
| `POST` | `/validate` | `[0, 1]` | valida senza scrivere |
| `POST` | `/save` | `[0, 1]` | valida, fa il backup, scrive, poi chiede il riavvio |
| `POST` | `/probe` | `[0, 1]` | prova una connessione coi valori proposti |
| `GET` | `/schema/:plugin` | `[0, 1]` | versione di schema e migrazioni pendenti |
| `POST` | `/schema/:plugin/migrate` | `[0]` | applica le migrazioni pendenti |

**Perché tutto a `[0, 1]` e non `[0, 1, 2]`:** questa GUI scrive credenziali di
database e decide dove finiscono i dati di ogni plugin. È lo stesso confine
allineato in v3.67.0 per le navbar — e qui la posta è più alta.

**Perché `migrate` è a `[0]` soltanto:** esegue uno script che un pacchetto di
terze parti porta nella propria cartella `dbSchemaMigrations/`. È codice eseguito
sul server, cioè la stessa classe di `pluginsInstall` e `pagesManagment`, che
`TODO.md` prevede di restringere a `[0]` all'uscita dall'alpha. Per una rotta
**nuova** non c'è motivo di nascere dalla parte sbagliata di quella linea.

---

## 7. Quello che questa GUI NON farà

| | Perché |
|---|---|
| **Cambiare motore a caldo** | cambiare motore significa **migrare i dati**: un menu a tendina prometterebbe un'operazione che non sta dentro un form |
| **Migrare i dati fra motori** | sarà semmai un comando a sé, fuori dal pannello |
| **Un browser di tabelle** | né query arbitrarie: sarebbe un phpMyAdmin dentro il CMS, con la sua superficie d'attacco. Chi deve guardare i dati ha `getNativeDriver()` e il client del suo motore |
| **Creare o cancellare spazi** | gli spazi nascono quando un plugin ne apre uno, e muoiono quando lo si disinstalla: un pulsante « cancella spazio » sarebbe un modo per perdere dati senza passare da un backup |
| **Mostrare le password** | né in chiaro né mascherate in un campo leggibile dal sorgente |

---

## 8. Questioni aperte

1. **La password nel form** (§5): non precompilata, segnaposto « invariata », o
   solo nell'editor JSON5.
2. **Il nome del servizio** in `adminConfig.json5 → services`, se `dbApi` debba
   esporsi come servizio admin — **`DA APPROVARE`**.
3. **La dimensione degli spazi sui motori-server** (§3.3): una query al catalogo a
   ogni apertura della pagina è un costo; mostrarla solo per SQLite è
   un'asimmetria da dichiarare.
4. **Se la vista A debba mostrare i plugin che `dbApi` ha RIFIUTATO** — quelli
   `incomplete` perché non dichiarano il motore attivo. Sarebbe l'informazione più
   utile della pagina, ma `dbApi` oggi non tiene un registro dei rifiuti: li
   lancia e basta. Aggiungerlo è una modifica a `dbApi`, non a questa GUI.
5. **Dove vive il pulsante di riavvio**: in questa sezione, o si riusa quello che
   `systemSettings` ha già.

---

## 9. Documentazione dovuta *(ital8doc, regola 6)*

`README.it.md` (obbligatorio) + stub `README.md`; `EXPLAIN.it.md` se gli interni
lo meritano. E una riga in `CLAUDE.md` nella tabella delle coppie service/twin.
