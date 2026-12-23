<!-- ital8doc v1-1 · tipo: reference · lang: it -->
# dbApi — Specifiche

> **STATO: SPECIFICA APPROVATA E IMPLEMENTATA** (14/12/2026). Tutte le decisioni
> di struttura e tutti i nomi sono stati approvati dal maintainer, e il codice le
> realizza: `main.js` + 9 moduli in `lib/`, con **178 test in
> `tests/unit/dbApi/`** (10 suite). Suite completa del progetto verde: 220 suite,
> 6132 test.
>
> Questo documento resta la fonte delle **decisioni e del loro perimetro**.
> Per l'uso: [`README.it.md`](./README.it.md). Per gli interni e la regolazione:
> [`EXPLAIN.it.md`](./EXPLAIN.it.md).
>
> Le due versioni precedenti di questo documento (query builder, portabilità
> automatica, confronto Kysely/Knex) sono **superate** e non vanno consultate.
>
> **Ciò che resta NON implementato, dichiarato:** il ripiego a prefisso per
> l'hosting condiviso (§4) — previsto, sconsigliato, e già reso trasparente
> dall'obbligo di `tableName()`.

---

## 1. Che cosa è `dbApi`, in una riga

> **« Dimmi quale database usi. Io te lo collego, già posizionato nel tuo spazio,
> e tu ci parli nella sua lingua. »**

Tre motori: **SQLite**, **PostgreSQL**, **MariaDB**. Un plugin dichiara su quali
sa funzionare, scrive SQL nel dialetto di quel motore, e riceve una connessione
già ristretta al proprio spazio.

### Cosa `dbApi` NON fa — non-scopi dichiarati

| Non-scopo | Perché |
|---|---|
| **Non è un ORM** | il progetto è *developer-first* e rifiuta le astrazioni che nascondono la tecnologia |
| **Non traduce SQL fra dialetti** | la differenza fra motori è di **capacità**, non di sintassi: tradurre vorrebbe dire reimplementare semantica, e fallire in silenzio dove non si può (§2) |
| **Non è un query builder** | niente Kysely, niente Knex, nessuna dipendenza che costruisca query |
| **Non è obbligatorio** | il CMS **non richiede alcun DBMS**: i dati del core restano su file JSON5. `dbApi` spedisce `active: 0` |
| **Non si usa dentro i `.ejs`** | lo usano i **plugin**; i template al più chiamano funzioni che i plugin espongono (§8) |
| **Non cambia database** | scelto il motore, quello resta (§7) |
| **Non controlla lo schema all'avvio** | aggiornare le tabelle è responsabilità del **plugin** (§11) |

---

## 2. Perché niente traduzione fra dialetti

Il plugin scrive SQL **per i motori che dichiara**. Se ne dichiara tre, scrive
tre query — o una sola abbastanza conservativa da valere ovunque.

Sembra un passo indietro, ed è invece l'unica forma onesta. La traduzione
automatica è lessicale, mentre la differenza fra motori è di **capacità**:

| Costrutto | Sul motore che non ce l'ha |
|---|---|
| `nome ILIKE '%x%'` (PostgreSQL) | « diventa » `lower() LIKE lower()` su SQLite — ma il `LIKE` di SQLite è già case-insensitive sull'ASCII e **non** sull'Unicode: **stesso SQL, risultati diversi, nessun errore** |
| `dati->>'titolo'` (JSONB) | richiede l'estensione JSON1 su SQLite |
| `RETURNING id` | esiste solo da SQLite 3.35 |
| `SERIAL`, `uuid`, `timestamptz` | SQLite non ha tipi: ha cinque classi di affinità |

**Un'emulazione che sbaglia in silenzio è peggio di una capacità assente
dichiarata.** E il costo di diagnosi è quello che `REVIEW.md` chiama *fallimento
che non spiega sé stesso*: l'errore arriva dal database su un SQL che chi ha
scritto il plugin non ha mai scritto.

### L'unica eccezione approvata: il livellamento dei segnaposto

I segnaposto dei parametri sono `?` su SQLite e MariaDB, `$1` su PostgreSQL
*(misurato)*. **Decisione del maintainer: `dbApi` li livella.** Il plugin scrive
sempre la forma con `?`, e `dbApi` la converte quando il motore è PostgreSQL.

Perché questa e nient'altro: è l'**unica** differenza fra i tre dialetti che sia
puramente **di grafia** — stessa semantica, stesso risultato, nessuna capacità in
mezzo. Convertirla non può produrre il guasto silenzioso descritto sopra. Costa
una ventina di righe e nessuna dipendenza.

**Va documentata nel plugin** (`README.it.md`), perché è l'unica licenza che un
autore si può prendere rispetto alla regola « scrivi nel dialetto del motore »: se
non è scritta, o non la usa nessuno, o la si scopre per caso e la si crede
generale.

---

## 3. I tre motori e il loro driver

| Motore | Nome nel config | Driver | Build nativa? |
|---|---|---|---|
| **SQLite** | `sqlite` | **`better-sqlite3`** (predefinito) → **`node:sqlite`** (ripiego automatico) | no, binari inclusi nel pacchetto |
| **PostgreSQL** | `postgresql` | `pg` | no, puro JS |
| **MariaDB / MySQL** | `mariadb` | `mysql2` | no, puro JS |

### SQLite: due driver, uno solo da configurare

**Decisione del maintainer: `better-sqlite3` è il driver predefinito, con
`node:sqlite` come ripiego automatico.** Chi installa non sceglie: se
`better-sqlite3` è utilizzabile viene usato, altrimenti si ripiega senza che il
plugin consumatore se ne accorga.

**Perché `better-sqlite3` come predefinito** *(misurato il 14/12/2026 sulla
13.2.0)*: la compilazione **non serve più**. Il pacchetto npm porta **otto binari
già pronti** — `darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64`,
`linuxmusl-arm64`, `linuxmusl-x64`, `win32-arm64`, `win32-x64` — e non ha alcuno
script di installazione: `npm install better-sqlite3` ha richiesto **1,3 secondi**,
due pacchetti, nessun `node-gyp`, nessun download da GitHub. I binari usano
l'interfaccia stabile **N-API**, quindi non vanno rifatti a ogni major di Node.
In cambio: API stabile da anni, più veloce, con backup, estensioni e funzioni
definite dall'utente che `node:sqlite` non ha.

> ⚠️ **L'avvertenza storica di `README.it.md` è superata e va riscritta.** Diceva
> « build nativa, ABI, nessun binario precompilato ovunque »: era vera quando è
> stata scritta, oggi non lo è più. È la ragione per cui `better-sqlite3` stava
> nell'`ignore` di Dependabot (regola 12 di `CLAUDE.md`).

**Due limiti da conoscere:**

1. **Peso: 27 MB su disco**, perché il pacchetto porta tutti e otto i binari, non
   solo quello della piattaforma. Precedente nel progetto: `ccxt` è stato espulso
   per ~57 MB.
2. **Copertura: Linux, macOS, Windows, solo su x64 e arm64** — più Linux musl
   (Alpine, container). Restano fuori **ARM a 32 bit** (Raspberry Pi con sistema
   a 32 bit), **FreeBSD** e **x86 a 32 bit**. Su quelle piattaforme
   l'installazione **riesce comunque, in silenzio**: `lib/binding.js` cerca il
   prebuild, non lo trova, e ricade su `build/Release/better_sqlite3.node`, che
   nessuno script crea → **`MODULE_NOT_FOUND` alla prima `require`**, non
   all'installazione.

**È per il punto 2 che esiste il ripiego.** `node:sqlite` è dentro il binario di
Node, non installa nulla, e ogni versione di Node
supportata dal progetto (`engines.node`) lo esegue senza flag: c'è **sempre**. Il ripiego
copre così, senza che l'utente ne sappia nulla, sia la piattaforma scoperta sia
l'installazione che per qualunque ragione non ha i 27 MB.

Due avvertenze da isolare **dentro il driver di ripiego**, non da propagare ai
plugin: `node:sqlite` può emettere un `ExperimentalWarning`, e la
documentazione ufficiale lo marca *release candidate*; su Node 26.11 la classe
`DatabaseSync` è stata **rinominata `Database`** *(dedotto, da ricerca)*.

**Il ripiego non è silenzioso verso l'amministratore**: quale dei due driver sia
in uso va detto nel log al caricamento e nel `status` della CLI. Silenzioso verso
il **plugin**, visibile a chi amministra.

> **Ricompilare per una piattaforma scoperta è possibile, e l'ho fatto**
> *(misurato)*: il pacchetto include i sorgenti — `deps/sqlite3/sqlite3.c`
> (9,9 MB) e `src/` (200 KB) — quindi la build è **autosufficiente**, non scarica
> nulla. Servono `python3`, `make`, un compilatore C++ e `node-gyp`; il comando è
> `npm run build-release` dentro la cartella del pacchetto. Esito reale:
> **59 secondi**, binario di **2,4 MB** in `build/Release/better_sqlite3.node`,
> funzionante. E `lib/binding.js` cerca `build/Release/` **prima** dei prebuild,
> quindi **una build a mano vince sul pacchetto** — verificato anche al contrario:
> spostando via `build/`, la libreria ricade sul prebuild senza protestare.
>
> **Quanto rende, misurato — e qui c'è una sorpresa da mettere a verbale.** La
> compilazione locale **non migliora le prestazioni**. Confronto diretto fra il
> binario pronto e quello compilato a mano sulla stessa macchina, tre giri
> alternati, 200.000 `INSERT` in transazione e 200.000 `SELECT` indicizzate:
>
> | | insert | select |
> |---|---|---|
> | binario **pronto** | 191–199 ms | **2316–2335 ms** |
> | binario **compilato** | **184–190 ms** | 2439–2456 ms |
>
> Un 3-4% a favore del compilato in scrittura, un 5% a favore del pronto in
> lettura: differenze dentro il rumore, in direzioni opposte, stabili su tre giri.
> **La ragione è nel pacchetto stesso:** `npm run build-release` usa lo **stesso**
> `deps/defines.gypi` con cui sono stati prodotti i binari pronti — un set già
> molto spinto (`SQLITE_DEFAULT_MEMSTATUS=0`, `SQLITE_DQS=0`, cache di 16 MB,
> FTS5, JSON1, STAT4, math functions, vari `SQLITE_OMIT_*`). Stesse opzioni, stesso
> binario: compilarlo qui non lo rende più veloce.
>
> **Dove invece un guadagno è possibile — e va detto separando le due cose.** La
> leva non è compilare *uguale*, è compilare **diverso**: modificare
> `deps/defines.gypi` o le `cflags` del `binding.gyp` (per esempio `-march=native`
> per la CPU specifica, o una `SQLITE_DEFAULT_CACHE_SIZE` più grande su una
> macchina con molta RAM). Questa è **regolazione avanzata**, non la procedura di
> ricompilazione: va documentata come tale, e va detto che **i valori di default
> sono già buoni**, perché chi ricompila sperando in un guadagno senza toccare le
> opzioni perde un minuto per niente.
>
> **Non è però automatizzabile dentro `dbApi`**, e la ragione non è la difficoltà:
> la toolchain può non esserci; la build va fatta una volta per macchina, non a
> ogni `npm install`; e un `postinstall` che compila trasformerebbe
> un'installazione di **1,3 secondi** in una di **un minuto per tutti**, compresi i
> nove su dieci che hanno già il binario giusto. Peggio: su una piattaforma
> scoperta *senza* compilatore fallirebbe l'installazione **dell'intero CMS**,
> invece di lasciare che il ripiego su `node:sqlite` faccia il suo lavoro. Va
> quindi **documentata come procedura manuale** in `README.it.md`, accanto al
> ripiego: chi sta su un ARM a 32 bit e vuole `better-sqlite3` sa che può
> ottenerlo in un minuto, e chi non ha il compilatore ha comunque un SQLite che
> funziona.

### `getConnectableEngines()` — tre fatti distinti, non uno

| Livello | Come si misura | Quanto vale |
|---|---|---|
| Driver presente | `require.resolve()` | certo, ma il driver **non è** il database |
| Porta in ascolto | connessione TCP a 5432 / 3306 | **quasi niente**: può essere un altro servizio, o un server a cui non si ha accesso |
| **Connessione utilizzabile** | connettersi con le credenziali **configurate** ed eseguire una query banale | l'**unico** fatto su cui un plugin può decidere |

`getConnectableEngines()` risponde al **terzo** livello, ed è per questo che si
chiama così: « a cui ci si può connettere », non « attivi ». *(« Attivo » nel CMS
significa già un'altra cosa: `active: 1` nel config.)*

**Conseguenza da tenere presente: il terzo livello non è un *rilevamento*, è una
*configurazione verificata*.** Un PostgreSQL non si « scopre »: va configurato
(host, credenziali, database) e poi provato. L'unico motore auto-disponibile è
SQLite.

---

## 4. `dbPluginSpace` — lo spazio dati di un plugin

Ogni plugin riceve **uno spazio tutto suo**, e dentro quello spazio chiama le
proprie tabelle come vuole: `righe`, non `analytics_righe`.

Tutti e tre i motori sanno già fare questa cosa — la chiamano in tre modi:

| | SQLite | PostgreSQL | MariaDB |
|---|---|---|---|
| Unità nativa | **file** | **schema** | **database** *(in MySQL/MariaDB « schema » e « database » sono sinonimi)* |
| Come si crea | aprire un path | `CREATE SCHEMA x` | `CREATE DATABASE x` |
| Come ci si posiziona | si apre quel file | `SET search_path TO x` | `USE x` |
| Privilegio richiesto | nessuno | `CREATE` sul database | `CREATE` globale |

### Perché lo spazio nativo e non un prefisso di tabella

Il prefisso (`analytics_righe`) era l'alternativa. Scartata, per quattro ragioni —
la quarta è quella che decide:

1. **È quello che un amministratore di database si aspetta**: backup, dump, `GRANT`
   e `DROP` granulari per plugin, con gli strumenti standard del motore.
2. **Niente tetto di lunghezza**: sparisce il limite di 63 caratteri (PostgreSQL)
   e 64 (MariaDB) per identificatore, che un nome come `adminBootstrapNavbar` si
   mangia per un terzo.
3. **Disinstallare un plugin è un'operazione sola** — cancella il file,
   `DROP SCHEMA`, `DROP DATABASE` — invece di « trova tutte le tabelle che
   cominciano per… », che è una scansione che può sbagliare.
4. **Il SQL del plugin resta identico su tutti e tre i motori.** Col prefisso, la
   convenzione di `dbApi` finirebbe **dentro il codice SQL di ogni plugin**: ogni
   autore dovrebbe ricordarsi una regola nostra. Con lo spazio, l'appartenenza
   gliela dà la connessione.

**Una quinta ragione, sulle prestazioni** *(dedotto dal funzionamento di SQLite,
non misurato)*: SQLite blocca in scrittura **a livello di file**. Due plugin che
scrivono spesso su file separati non si aspettano a vicenda; dentro lo stesso
file sì.

**Separati non vuol dire incomunicabili** *(misurato)*: con due file SQLite
distinti, `ATTACH DATABASE` più un `JOIN` fra i due ha restituito il risultato
corretto. Quando un plugin ha bisogno dei dati di un altro, può averli — senza
che questo renda lo spazio una finzione.

> ⚠️ **`dbPluginSpace` NON è una barriera di sicurezza.** Un plugin con l'handle
> grezzo del driver può leggere e scrivere lo spazio degli altri. L'isolamento è
> **organizzativo** — evita le collisioni di nome, rende granulari backup e
> rimozione — non **di sicurezza**. Va scritto, perché la parola « isolamento »
> suggerisce il contrario. *(Del resto il ruolo 1 concede già di fatto il
> controllo del server: `CLAUDE.md` → C7.)*

### Dove stanno i file, su SQLite

> ⚠️ **Destinato a cambiare — decisione del maintainer, 23/12/2026.** Lo standard
> [`plugin-data-folder.it.md`](../../docs/decisions/plugin-data-folder.it.md) sposta
> i database in `/data/<plugin>/dbApi/` ed elimina `SQLitePath`. Ciò che segue
> descrive il codice **di oggi**, e vale finché lo standard non è implementato.

**Fuori dalla cartella del plugin**, sotto una `/data/` nella radice del progetto:

```
/data/<sottosistema>/<plugin>/<file>
         │              │
         │              └── il plugin PROPRIETARIO dei dati: due plugin non si sovrappongono
         └── il SOTTOSISTEMA che gestisce quello spazio: due sottosistemi non si contendono un nome

/data/dbApi/analytics/analytics.db
/data/dbApi/seo/seo.db
```

Il primo livello è `dbApi` perché è il sottosistema che possiede quei file. La
scelta è **in previsione** del secondo sottosistema già in programma —
`/data/settings/<plugin>/<file>.json5` — registrato in [`TODO.md`](../../TODO.md)
§2 come cantiere separato.

**Il gate di scrivibilità si sonda UNA volta sola.** Decisione del maintainer:
`dbApi` dichiara `/data/dbApi/` con `getWritablePaths(pluginSys, pathPluginFolder)`
e il boot la verifica **una volta**, non una per plugin consumatore. Se non è
scrivibile (FS read-only, sandbox systemd senza `ReadWritePaths=`, permessi, disco
pieno), `dbApi` è saltato in modo graceful con un box `[STORAGE]` e i plugin che
dipendono da lui cascata a `incomplete`. Il path va risolto **offline dal config**,
perché il gate gira **prima** di `loadPlugin`. Riferimento reale: `analytics`.

### Chi crea lo spazio, e quando

| Motore | Creazione |
|---|---|
| SQLite | la cartella e il file alla **prima** apertura, in modo pigro e fail-soft |
| PostgreSQL | `CREATE SCHEMA IF NOT EXISTS` alla presa in carico del plugin |
| MariaDB | `CREATE DATABASE IF NOT EXISTS` alla presa in carico del plugin |

Sui due motori-server il privilegio può mancare: in quel caso il plugin
consumatore è `incomplete` con un box che **nomina il privilegio mancante** — non
un errore generico di connessione (§6).

### Il ripiego a prefisso: previsto, non implementato

Su hosting condiviso, PostgreSQL e MariaDB spesso concedono **un solo database** e
nessun privilegio per crearne altri. Per quel caso è prevista una modalità di
**ripiego** che torna al prefisso di tabella dentro l'unico database disponibile.

**Decisione del maintainer: descritta qui, non costruita nella prima versione**, e
**sconsigliata**. Due fatti la rendono marginale: su SQLite non serve mai (creare
un file lo può fare chiunque), e SQLite è il motore di default — quindi riguarda
una minoranza di una minoranza.

> ⚠️ **Ma `tableName()` va usata fin da subito, altrimenti il ripiego costerà una
> riscrittura di tutti i plugin.** Se i plugin scrivono i nomi di tabella a mano
> (`FROM righe`), il giorno in cui arriva il ripiego vanno riscritti **tutti**. Se
> invece passano da `tableName('righe')` — che **oggi restituisce `righe`** e
> domani restituirà `analytics_righe` — il ripiego diventa trasparente e gratuito.
> È **obbligatoria dalla prima versione**, anche se oggi è un'identità, e va
> documentata come tale.

---

## 5. L'API condivisa — cosa riceve un plugin

Quattro funzioni, sull'oggetto restituito da `getObjectToShareToOthersPlugin()`.
**Tutte asincrone**, anche su SQLite che è sincrono per natura: altrimenti
cambiando motore cambierebbe la firma di ogni chiamata. Nel codice dei plugin il
costo è **zero** — ciclo di vita, route handler e middleware sono già `async` per
contratto del CMS.

| Funzione | Restituisce | A che serve |
|---|---|---|
| `openPluginSpace()` | la connessione già posizionata nel `dbPluginSpace` del chiamante | **la via normale**: il plugin non sa, e non deve sapere, se sta su un file, uno schema o un database |
| `getNativeDriver()` | l'handle nativo del driver in uso | la via *developer-first*: non nascondiamo la tecnologia |
| `getConnectableEngines()` | i motori a cui ci si può **davvero** connettere | il plugin che dichiara più motori sceglie la query giusta (§3) |
| `tableName(nome)` | il nome di tabella da usare nel SQL | oggi un'identità; domani la trasparenza del ripiego (§4) |

**Chi prende `getNativeDriver()` esce dalla portabilità, e lo dichiara.** Un plugin
che usa le API di `pg` dichiara quel solo motore in `dbEngines`. Non è una
punizione: è l'informazione che serve a chi lo installa.

---

## 6. `dbEngines` — come un plugin dichiara ciò che supporta

Nel proprio `pluginConfig.json5`, riusando la forma di `nodeModuleDependency`
invece di inventarne una:

```json5
"dbEngines": ["sqlite", "postgresql", "mariadb"],   // i motori su cui il plugin è TESTATO
```

**Esito di una dichiarazione non soddisfatta: identico al resto del CMS.** Il
plugin è `incomplete`, i suoi dipendenti cascata, un box al boot riepiloga, **il
boot prosegue** (boot graceful). Un `essentialPlugin` resta fatale. Nessun terzo
comportamento da inventare.

I casi che il boot deve distinguere **nel messaggio**, non solo nell'esito:

| Caso | Cosa deve dire il box |
|---|---|
| Il motore configurato non è fra quelli dichiarati | quale motore c'è, quali il plugin supporta |
| Il driver npm non è installato | **quale** pacchetto manca e come installarlo |
| Il server non risponde | host e porta provati, **senza** credenziali nel log |
| Manca il privilegio di creare lo spazio | **quale** privilegio, su quale oggetto |
| La data dir non è scrivibile | il path e la causa — box `[STORAGE]` |
| SQLite è ripiegato su `node:sqlite` | che il ripiego è attivo e **perché** |

### « Nessun motore utilizzabile » è uno stato lecito

**Decisione del maintainer.** `dbApi` può restare caricato senza alcun database
raggiungibile: non è un errore e non ferma niente. I plugin che ne hanno bisogno
restano `incomplete` con il loro avviso, e il sito funziona — coerente con un CMS
che **non richiede alcun DBMS**.

> **Presidio (*Metodo dei presidi*, principio 1).** La classe non è « questo
> plugin », è **« ogni plugin che dichiara `dbEngines` »**: serve un **censimento**
> che verifichi ogni dichiarazione contro l'elenco chiuso dei tre motori e diventi
> rosso su un valore **nuovo e non censito**, **nominandolo**. Le esenzioni vanno
> dichiarate con la loro ragione.
>
> **Presidio (principio 2).** Ognuno dei messaggi qui sopra deve **portarsi dietro
> l'evidenza** — path, host, pacchetto, privilegio, driver in uso — e va verificato
> per **mutazione**: si reintroduce il guasto, si esegue, e si legge se il
> messaggio nomina la causa.

---

## 7. Il motore si sceglie una volta

**Nessun cambio di database, né a caldo né a freddo.**

Non è una pigrizia implementativa: cambiare motore significa **migrare i dati**,
non riconfigurare un puntatore. Le connessioni aperte, le transazioni in volo e
soprattutto le tabelle già scritte dai plugin restano dov'erano. Un menu a tendina
« cambia database » prometterebbe un'operazione che non sta dentro un form.

Il limite va **dichiarato dove si sceglie** — nel config e nella futura GUI di
`adminDbApi` — non scoperto dopo.

### Spegnimento e riavvio: le scritture hanno la precedenza

**Decisione del maintainer.** Quando arriva una richiesta di riavvio o
spegnimento — da `pluginSys.requestRestart`, dalla CLI o da un segnale —
`dbApi` **attende che le scritture in corso siano concluse** prima di lasciar
procedere. Non si interrompe una transazione a metà.

Se la richiesta arriva **mentre** una scrittura è in corso, va emesso un
**warning nel log** che lo dichiari: non è un errore, ma chi legge i log deve
poter collegare un riavvio lento alla sua causa.

> ✅ **Realizzato, e con un'aggiunta al core** *(v3.69.0)*. La prima stesura montava
> l'attesa su `process.on('SIGTERM')` dentro il plugin, e **non funzionava**:
> `gracefulShutdown()` di `index.js` usciva appena i server HTTP si erano chiusi,
> senza attendere nessun plugin. Il contratto dei plugin non aveva una funzione di
> chiusura — nessuno l'aveva mai chiesta, perché tutti gli altri scrivevano in modo
> sincrono e non ne avevano bisogno.
>
> Ora c'è: `shutdownPlugin(pluginSys, pathPluginFolder, { reason })`, chiamata e
> **attesa** da `pluginSys.shutdownPlugins()` in ordine inverso al caricamento, con
> `shutdownTimeout` come limite complessivo. Vale anche per il **respawn** e per i
> crash, perché `uncaughtException` passa dallo stesso percorso.

---

## 8. Rapporto con i template `.ejs`

**`dbApi` non è pensato per essere usato dentro i `.ejs`.** I plugin lo usano; i
template al più chiamano le funzioni che i plugin espongono. Questa specifica non
prevede alcun accesso al database dai template, e il `webDb` del segnaposto —
che esisteva proprio per questo — **sparisce** (§10).

La decisione è **più fondata di quanto sembrasse**: l'uso dai template non
costerebbe « un `await` in più », costerebbe la compatibilità di ogni template
esistente. Misurato: con `async: true` attivo, `include()` senza `await` stampa
**`[object Promise]`** al posto del partial, **in silenzio**; nel repository ci
sono **257 chiamate `include()` in 85 file**, più i temi e i siti di terze parti;
e la correzione non è reversibile. Direzione registrata in
[`TODO.md`](../../TODO.md) §8 come intervento **suo**, con il suo censimento.

---

## 9. I nomi — approvati

| Cosa | Nome approvato |
|---|---|
| Lo spazio dati di un plugin | **`dbPluginSpace`** |
| La chiave di config dei motori supportati | **`dbEngines`** |
| « Quali motori sono davvero utilizzabili » | **`getConnectableEngines()`** |
| La connessione posizionata nel proprio spazio | **`openPluginSpace()`** |
| L'handle nativo del driver | **`getNativeDriver()`** |
| La risoluzione del nome di una tabella | **`tableName()`** |
| I tre motori nel config | **`sqlite`** · **`postgresql`** · **`mariadb`** |
| Le migrazioni dello schema | **`migrations/dbSchemaMigrations/`** |

---

## 10. Cosa sparisce del segnaposto attuale

| Oggi | Dopo |
|---|---|
| `require('better-sqlite3')` **a livello di modulo** | import pigro: un `require` in testa fa fallire il **caricamento** invece di produrre un `incomplete` graceful — ed è anche ciò che rende possibile il ripiego su `node:sqlite` |
| `mainDb.db`, `webDb.db`, `testDb.db` in `plugins/dbApi/dbFile/` | **spariscono tutti e tre**: `webDb` serviva ai template (§8), gli altri due non hanno un proprietario |
| `getObjectToShareToOthersPlugin()` apre un file **a ogni chiamata**, mai chiuso | una connessione per spazio, con un ciclo di vita |
| `verbose: console.log` su ogni query | logging da `core/logger.js`, governato da `debugMode` |
| `functionality.js` vuoto (0 righe) | rimosso |
| Dipendenza dichiarata `better-sqlite3: ^9.2.2` (reale: 13.2.0) | versione corrente, e **nessuna build nativa** |
| 2 righe di `.gitignore` per i `.db` | coperte dalla riga unica di `/data/` |

---

## 11. Migrazione dello schema delle tabelle

Il CMS ha **già** una cosa che si chiama migrazione, e non è questa:

| | Migrazione dei **config** (esiste) | Migrazione dello **schema** (da costruire) |
|---|---|---|
| Che cosa cambia | la struttura di un file `.json5` | la struttura delle **tabelle** di un plugin |
| Dove si dichiara | `migrations/` | **`migrations/dbSchemaMigrations/`** |
| Strumenti | `core/migrationRunner.js`, `editJson5`, `removeJson5Key`, `renameJson5Key` | **nulla di esistente** |
| Esempio | `dependency.dbApi` va rimossa dal config vivo | la tabella `hits` deve guadagnare la colonna `userAgent` |

Il caso concreto: `analytics` v1 crea `hits`; alla v2 gli serve una colonna in
più, e l'installazione di chi aggiorna **ha già dati dentro**. Serve un
`ALTER TABLE` eseguito una volta sola, registrato, idempotente — e `ALTER TABLE`
è proprio l'area in cui SQLite diverge di più dagli altri due.

### Le tre decisioni prese

**1. Dove si dichiara: `migrations/dbSchemaMigrations/`.** Dentro la cartella che
i plugin hanno già, in una sottocartella propria. Nessun concetto nuovo nel CMS, e
i due tipi di migrazione restano distinguibili a colpo d'occhio.

**2. Chi è responsabile: il plugin.** Il plugin aggiorna il proprio schema quando
si aggiorna — il gancio naturale è `upgradePlugin(pluginSys, pathPluginFolder,
oldVersion, newVersion)`, che il CMS chiama già al cambio di versione.
**Raccomandazione del maintainer: versionare lo schema delle tabelle**, come si
versiona la struttura dei config, così « dove sta questa installazione » è un
fatto leggibile e non una deduzione.

**3. L'avvio non controlla nulla.** Nessuna verifica dello schema a ogni boot:
sarebbe un'introspezione su N database a ogni avvio. L'ipotesi di un controllo
automatico basato su uno schema **dichiarato** dai plugin è registrata in
[`TODO.md`](../../TODO.md) §8 come funzionalità successiva, con le ragioni per cui
non si fa ora.

### Dove si registra lo stato — e la deroga da motivare

**Una tabella di servizio dentro il `dbPluginSpace` di ogni plugin.** Ogni plugin
tiene il proprio stato in casa propria: coerente con il fatto che ognuno è
responsabile del proprio schema, e nessun registro centrale da tenere allineato.

> ⚠️ **Questa è una deroga al « tutto su file » del CMS, ed è deliberata.** Lo
> stato « a che punto è arrivato lo schema di questa installazione » **non può
> stare in un `.json5`**: sta nel database. Se si ripristina un backup del
> database senza il file — o il contrario — i due divergono, e la migrazione gira
> due volte o mai. Tenendolo **dentro** il database, lo stato viaggia insieme ai
> dati che descrive: un backup ripristinato è coerente per costruzione.

---

## 12. Questioni ancora aperte

Tutte le questioni di struttura sono state decise. Restano i dettagli che si
chiariranno scrivendo il codice:

1. **Il nome della tabella di servizio** dello schema (§11) — e se debba essere
   escluso da `tableName()` o passarci come tutte le altre.
2. **Il formato di uno step** di `dbSchemaMigrations/`: quanto imitare
   `migrations.json5` (indice + `.md` + `.js` opzionale) e quanto semplificarlo.
3. **Il pool di connessioni**: quante connessioni per spazio, e se SQLite — che
   non ne ha bisogno — debba comunque passare dalla stessa astrazione.

---

## 13. Documentazione dovuta *(ital8doc, regola 6)*

- **`README.it.md`** — da riscrivere da capo. L'attuale descrive il segnaposto
  `better-sqlite3`, e la sua **avvertenza sulla build nativa è superata** (§3). Deve
  contenere: i tre motori, il ripiego SQLite e come riconoscerlo, il livellamento
  dei segnaposto (§2), l'obbligo di `tableName()` (§4), e la **procedura manuale di
  ricompilazione** per le piattaforme scoperte — **con il suo dato di prestazione
  accanto** (§3): la ricompilazione serve alla **copertura di piattaforma**, non
  alla velocità, e la velocità si cerca semmai **cambiando le opzioni** di
  compilazione, in una sezione « regolazione avanzata » separata. Scritta senza
  quel dato, la procedura si legge come un consiglio di ottimizzazione che la
  misura non sostiene.
- **`EXPLAIN.it.md`** — oggi 9 righe sul segnaposto; la vecchia `EXPLAIN.md` va
  sostituita con lo stub inglese standard.
- **`CHANGELOG.md`** — la riscrittura è un **breaking change** del plugin: va
  dichiarata (progetto alpha, regola 11).
- **`CLAUDE.md`** — la sezione *Strategia di archiviazione dati* descrive `dbApi`
  come « plugin SQLite attualmente disabilitato » con `better-sqlite3: ^9.2.2`: va
  aggiornata quando il codice esiste, non prima.
- **`adminDbApi`** — twin admin GUI: **fase successiva**. Specifica (bozza): [`SPEC-adminDbApi.it.md`](./SPEC-adminDbApi.it.md).
