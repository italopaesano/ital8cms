<!-- ital8doc v1-1 · tipo: README · lang: it · rev: 4 · ref -->
> 🌐 Italian reference edition (always up to date). The English `README.md` is a stub until release.

# dbApi

**Accesso al database per ital8cms.** Tre motori — **SQLite**, **PostgreSQL**,
**MariaDB** — e ogni plugin riceve uno spazio dati tutto suo.

> *« Dimmi quale database usi. Io te lo collego, già posizionato nel tuo spazio,
> e tu ci parli nella sua lingua. »*

Spedito **disattivo** (`active: 0`): il CMS non richiede alcun DBMS, e i dati del
core restano su file JSON5. Si attiva quando un plugin ne ha davvero bisogno.

- Decisioni e perimetro → [`SPEC.it.md`](./SPEC.it.md)
- Interni e regolazione → [`EXPLAIN.it.md`](./EXPLAIN.it.md)

---

## Cosa NON fa, e sono scelte

| | Perché |
|---|---|
| **Non è un ORM** | il progetto è *developer-first* e rifiuta le astrazioni che nascondono la tecnologia |
| **Non traduce SQL fra dialetti** | la differenza fra motori è di **capacità**, non di sintassi (vedi sotto) |
| **Non è un query builder** | niente Kysely, niente Knex, nessuna dipendenza che costruisca query |
| **Non si usa dentro i `.ejs`** | lo usano i **plugin**; i template al più chiamano funzioni che i plugin espongono |
| **Non cambia database** | scelto il motore, quello resta: cambiarlo significa migrare i dati |
| **Non controlla lo schema all'avvio** | aggiornare le tabelle è responsabilità del plugin |

---

## Attivarlo

```bash
# 1. attiva il plugin nel suo pluginConfig.json5 VIVO
#    { "active": 1 }

# 2. per SQLite non serve altro: funziona così com'è
npm start

# 3. per PostgreSQL o MariaDB, installa il driver e configuralo
npm install pg        # oppure: npm install mysql2
```

Nessuno dei tre driver richiede un compilatore. `pg` e `mysql2` sono puro
JavaScript; `better-sqlite3` porta otto binari già pronti (1,3 secondi di
installazione, misurato); e se nessuno dei due driver SQLite funzionasse, c'è
`node:sqlite` dentro Node.

---

## Usarlo da un plugin

### 1. Dichiara i motori su cui il plugin è testato

Nel tuo `pluginConfig.json5`:

```json5
{
  "dependency": { "dbApi": "^2.0.0" },
  "dbEngines": ["sqlite"],            // oppure ["sqlite", "postgresql", "mariadb"]
}
```

Se l'installazione usa un motore che non hai dichiarato, il tuo plugin resta
`incomplete` con un avviso al boot, **e il sito funziona lo stesso**.

### 2. Apri il tuo spazio in `loadPlugin()`

```javascript
let db = null;
let tabella = null;

async function loadPlugin(pluginSys, pathPluginFolder) {
  // ⚠ IL SECONDO ARGOMENTO È OBBLIGATORIO per dbApi, anche se il CMS lo tratta
  // come opzionale: dbApi non può servire uno spazio dati senza sapere di chi è.
  const dbApi = pluginSys.getSharedObject('dbApi', 'ilTuoNomePlugin');
  if (!dbApi) return;                       // dbApi non attivo: degradare, non morire

  db = await dbApi.openPluginSpace();       // ⚠ qui, non alla prima query (vedi sotto)
  tabella = dbApi.tableName('righe');       // ⚠ sempre da qui, mai a mano

  await db.exec(`CREATE TABLE IF NOT EXISTS ${tabella} (
    id INTEGER PRIMARY KEY,
    titolo TEXT NOT NULL
  )`);
}
```

> ⚠️ **Aprilo in `loadPlugin()`, non alla prima richiesta.** Se il motore attivo
> non è fra quelli che dichiari, `openPluginSpace()` **lancia** — ed è così che il
> tuo plugin diventa `incomplete` al boot invece di dare un 500 a sito acceso.

> ⚠️ **Usa sempre `tableName()`, anche se oggi restituisce il nome invariato.** Se
> un giorno arriverà il ripiego a prefisso (per l'hosting condiviso che concede un
> solo database), quella funzione restituirà `tuoPlugin_righe` e il tuo codice non
> cambierà di una riga. Chi scrive i nomi a mano andrà riscritto.

### 3. Leggi e scrivi

```javascript
const righe   = await db.all('SELECT * FROM righe WHERE titolo = ?', ['x']);
const una     = await db.get('SELECT * FROM righe WHERE id = ?', [1]);   // o null
const esito   = await db.run('INSERT INTO righe (titolo) VALUES (?)', ['y']);
//    esito → { changes: 1, lastInsertId: 3 }

await db.transaction(async (trx) => {
  await trx.run('UPDATE righe SET titolo = ? WHERE id = ?', ['z', 1]);
  await trx.run('DELETE FROM righe WHERE id = ?', [2]);
});
```

> ⚠️ **Dentro una transazione usa il `trx` che ricevi, non la connessione
> esterna.** `db.transaction(async (trx) => { await db.run(...) })` è un errore —
> e dbApi te lo dice invece di bloccarsi, perché quella chiamata aspetterebbe il
> turno che la transazione stessa sta occupando.

> ⚠️ **`exec()` accetta una sola istruzione su MariaDB.** I due driver SQLite
> eseguono uno script intero; MariaDB lo rifiuta, perché il driver imposta
> `multipleStatements: false` — è la difesa che rende inoffensiva un'eventuale
> iniezione in un punto dimenticato. Una istruzione per chiamata è anche la forma
> portabile; chi ha davvero bisogno di uno script passa da `getNativeDriver()`.

**I segnaposto sono sempre `?`**, su tutti e tre i motori. PostgreSQL usa `$1`, e
`dbApi` converte: è l'**unica** conversione che si permette, perché è l'unica
differenza puramente grafica fra i tre dialetti (vedi *Portabilità* sotto).

### L'API completa

> ⚠️ **`getSharedObject('dbApi')` senza il tuo nome non funziona.** Il secondo
> argomento è opzionale per il CMS ma **obbligatorio per dbApi**: lo spazio dati
> *è* l'identità del chiamante. Senza, le funzioni che hanno bisogno dell'identità
> rifiutano con un messaggio che mostra la forma giusta — `tableName()` e
> `getConnectableEngines()`, che non ne hanno bisogno, continuano a funzionare.

| Funzione | Restituisce |
|---|---|
| `openPluginSpace()` | la connessione già posizionata nel tuo spazio |
| `getNativeDriver()` | l'handle nativo (`better-sqlite3`, `pg`, `mysql2`…) |
| `getConnectableEngines()` | i motori a cui ci si può **davvero** connettere |
| `getSelectedEngine()` | quello in uso ora |
| `tableName(nome)` | il nome di tabella da usare nel SQL |
| `applySchemaMigrations()` | applica le migrazioni di tabella pendenti |
| `getSchemaVersion()` | a che versione è lo schema del tuo spazio |

---

## Portabilità: cosa è garantito e cosa no

**`dbApi` non rende un plugin automaticamente portabile, e non finge di farlo.**

Il plugin scrive SQL **per i motori che dichiara**. Se ne dichiari tre, scrivi tre
query — o una sola abbastanza conservativa da valere ovunque. Un CRUD semplice lo
è quasi sempre; `RETURNING`, JSON, full-text, window function e `UPSERT` no.

Perché non traduciamo: la differenza fra motori è di **capacità**, non di sintassi.

| Costrutto | Sul motore che non ce l'ha |
|---|---|
| `nome ILIKE '%x%'` | su SQLite « diventerebbe » `lower() LIKE lower()` — ma il `LIKE` di SQLite è già case-insensitive sull'ASCII e **non** sull'Unicode: **stesso SQL, risultati diversi, nessun errore** |
| `dati->>'titolo'` | richiede l'estensione JSON1 |
| `RETURNING id` | esiste solo da SQLite 3.35 |
| `SERIAL`, `uuid`, `timestamptz` | SQLite non ha tipi, ha cinque classi di affinità |

Un'emulazione che sbaglia in silenzio è peggio di una capacità assente dichiarata.

**Se ti serve una cosa che solo un motore ha**, usa `getNativeDriver()` e dichiara
quel solo motore in `dbEngines`: non è una punizione, è l'informazione che serve a
chi installa il tuo plugin.

---

## Dove finiscono i dati

| Motore | Lo spazio di un plugin |
|---|---|
| **SQLite** | un **file**: `/data/dbApi/<plugin>/<plugin>.db` |
| **PostgreSQL** | uno **schema** omonimo del plugin |
| **MariaDB** | un **database** `<prefisso>_<plugin>` |

Dentro il proprio spazio ogni plugin chiama le tabelle come vuole: `righe`, non
`analytics_righe`. È per questo che il SQL resta identico sui tre motori —
l'appartenenza gliela dà la connessione.

Su PostgreSQL e MariaDB la creazione richiede il privilegio `CREATE`: se manca, il
plugin resta `incomplete` con un messaggio che **nomina il privilegio** e il comando
`GRANT` da dare. Su hosting condiviso è quasi sempre negato → vedi
[`SPEC.it.md`](./SPEC.it.md) §4, *Il ripiego a prefisso* (previsto, non implementato).

> ⚠️ **Non è una barriera di sicurezza.** Un plugin con `getNativeDriver()` può
> leggere lo spazio degli altri. L'isolamento è **organizzativo** — evita le
> collisioni di nome, rende granulari backup e rimozione — non di sicurezza.

---

## Migrare le tabelle quando il plugin si aggiorna

Il CMS ha già una cosa che si chiama migrazione (i file `.json5`); questa è
un'altra: cambia le **tabelle**.

```
tuoPlugin/
└── migrations/
    └── dbSchemaMigrations/
        ├── dbSchemaMigrations.json5
        └── from-v0-to-v1.js
```

```json5
// dbSchemaMigrations.json5
{
  steps: [
    { from: 0, to: 1, reason: "la tabella hits guadagna userAgent", script: "from-v0-to-v1.js" },
  ],
}
```

```javascript
// from-v0-to-v1.js
module.exports = async ({ connection, engine }) => {
  await connection.exec('ALTER TABLE hits ADD COLUMN userAgent TEXT');
};
```

E nel tuo `upgradePlugin()`:

```javascript
async function upgradePlugin(pluginSys) {
  const dbApi = pluginSys.getSharedObject('dbApi', 'ilTuoNomePlugin');
  if (dbApi) await dbApi.applySchemaMigrations();
}
```

Quattro cose da sapere:

- **Ogni step avanza di uno** (`from: n` → `to: n+1`), così la catena è applicabile
  a pezzi.
- **`reason` è obbligatorio sempre**, come per le migrazioni dei config.
- **La versione avanza solo a esito riuscito**: è una ricevuta, non un contatore di
  tentativi. Girare due volte non applica due volte.
- **Lo script riceve `engine`**, perché un `ALTER TABLE` non si scrive uguale sui
  tre motori. ⚠️ Su MariaDB il DDL fa **commit implicito**: una migrazione che
  fallisce a metà non viene disfatta, quindi rendila idempotente tu.

---

## `better-sqlite3`: la build nativa non costa più come costava

> **Questa sezione sostituisce un avviso superato dai fatti.** Fino alla `rev: 1`
> diceva che `better-sqlite3` richiede una toolchain di compilazione, può rompersi
> a ogni major di Node e manca di binari precompilati su diverse architetture. Era
> vero quando è stato scritto. **Non lo è più**, e lasciarlo faceva concludere a
> chiunque leggesse che aggiungere SQLite a ital8cms costa un compilatore.

**Misurato il 14/12/2026 sulla `13.2.0`:**

```
npm install better-sqlite3   →   added 2 packages in 1s
```

Otto binari già pronti nel pacchetto — `darwin-arm64`, `darwin-x64`,
`linux-arm64`, `linux-x64`, `linuxmusl-arm64`, `linuxmusl-x64`, `win32-arm64`,
`win32-x64` — che usano l'interfaccia stabile **N-API**: non vanno rifatti a ogni
major di Node.

### Cosa resta vero

| | |
|---|---|
| **Peso** | **27 MB su disco**: il pacchetto porta tutti e otto i binari |
| **Scoperte** | **ARM a 32 bit**, **FreeBSD**, **x86 a 32 bit**. ARM a **64** bit è coperto |
| **Il guasto arriva tardi** | su una piattaforma scoperta l'installazione riesce **in silenzio**, e il `MODULE_NOT_FOUND` arriva alla prima `require` |

**È per l'ultima riga che esiste il ripiego automatico su `node:sqlite`**, che sta
dentro il binario di Node e c'è sempre. Il plugin non se ne accorge; il log sì:
dice quale driver è in uso e perché.

### Ricompilare per una piattaforma scoperta

Possibile e autosufficiente — il pacchetto include i sorgenti, non scarica nulla.
Servono `python3`, `make`, un compilatore C++ e `node-gyp`:

```bash
cd node_modules/better-sqlite3
npm run build-release
```

**59 secondi**, binario di 2,4 MB in `build/Release/`, che il pacchetto cerca
**prima** dei binari pronti: una build a mano vince, senza configurare nulla.

> ⚠️ **Serve alla copertura di piattaforma, NON alla velocità.** Confronto diretto,
> tre giri alternati, 200.000 `INSERT` in transazione e 200.000 `SELECT`:
>
> | | insert | select |
> |---|---|---|
> | binario **pronto** | 191–199 ms | **2316–2335 ms** |
> | binario **compilato** | **184–190 ms** | 2439–2456 ms |
>
> Dentro il rumore, in direzioni opposte. `npm run build-release` usa lo **stesso**
> `deps/defines.gypi` dei binari pronti — un set già spinto
> (`SQLITE_DEFAULT_MEMSTATUS=0`, `SQLITE_DQS=0`, cache di 16 MB, FTS5, JSON1,
> STAT4). Stesse opzioni, stesso binario. **Non ricompilare sperando in un
> guadagno**: si perde un minuto per niente.

### Regolazione avanzata (dove un guadagno è possibile)

La leva non è compilare *uguale*, è compilare **diverso**: modificare
`deps/defines.gypi` o le `cflags` di `binding.gyp` prima della build — per esempio
`-march=native`, o una `SQLITE_DEFAULT_CACHE_SIZE` più grande su una macchina con
molta RAM. È materia per chi sa cosa sta cambiando, su un carico che ha
**misurato**: i default sono già buoni.

---

## Configurazione

Tutto in `custom`, dentro `pluginConfig.json5`:

| Chiave | Default | Nota |
|---|---|---|
| `selectedEngine` | `"sqlite"` | `sqlite` · `postgresql` · `mariadb`. **Si sceglie una volta** |
| `SQLitePath` | `"./data/dbApi"` | radice degli spazi SQLite, relativa alla radice del progetto |
| `journalMode` | `"WAL"` | `"off"` lascia il default del motore |
| `postgresql` | *(assente)* | `host`, `port`, `user`, `password`, `database`, `ssl`, `poolSize` |
| `mariadb` | *(assente)* | come sopra, più `databasePrefix` (default `ital8`) |

I due blocchi dei motori-server sono **assenti** di proposito: un motore senza
configurazione non è « non disponibile », è « non configurato », e i due messaggi
dicono cose diverse a chi legge il log.

---

## File

```
main.js                      cablaggio: ciclo di vita + API condivisa
lib/engineRegistry.js        quale motore risponde, e con quale driver
lib/spaceResolver.js         dove sta lo spazio di un plugin            (puro)
lib/engineGate.js            « questo plugin può usare questo motore? » (puro)
lib/placeholderLeveler.js    ? → $1                                     (puro)
lib/writeTracker.js          scritture in volo, per lo spegnimento      (puro)
lib/transactionQueue.js      serializza le operazioni su una connessione (puro)
lib/schemaMigrations.js      le migrazioni delle tabelle
lib/drivers/                 betterSqlite3 · nodeSqlite · postgresql · mariadb
pluginConfig.default.json5   descrittore (sidecar committato)
SPEC.it.md                   decisioni e perimetro
EXPLAIN.it.md                interni e regolazione
```

I test stanno in **`tests/unit/dbApi/`** e non in `plugins/dbApi/tests/`: jest
esclude dalla discovery i plugin con `active: 0`, e dbApi lo è — dei test nella sua
cartella non girerebbero mai.

## Dipendenze

| Dipendenza | Tipo | Nota |
|---|---|---|
| `better-sqlite3` | npm, **opzionale** | driver SQLite predefinito. Senza, si ripiega su `node:sqlite` |
| `pg` | npm, **opzionale** | serve solo con `selectedEngine: "postgresql"` |
| `mysql2` | npm, **opzionale** | serve solo con `selectedEngine: "mariadb"` |
| `node:sqlite` | built-in | dentro ogni Node supportato dal progetto: nessuna installazione |
| ital8cms | host | `core/loadJson5`, `core/logger` |

> ⚠️ **Nessuno dei tre driver è in `nodeModuleDependency`, ed è deliberato.** Un
> modulo dichiarato lì rende il plugin `incomplete` quando manca, e `dbApi` si
> fermerebbe proprio nel caso in cui il ripiego deve entrare in azione: il ripiego
> sarebbe codice morto.
