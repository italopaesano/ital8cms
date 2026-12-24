<!-- ital8doc v1-1 · tipo: EXPLAIN · lang: it · rev: 1 · ref -->
> 🌐 Italian reference edition (always up to date). The English `EXPLAIN.md` is a stub until release.

# dbApi — interni

*« Perché è fatto così, e come lo si regola al meglio. »* Per l'uso quotidiano:
[`README.it.md`](./README.it.md). Per le decisioni e il loro perimetro:
[`SPEC.it.md`](./SPEC.it.md).

---

## La forma, in un colpo d'occhio

```
main.js                      cablaggio: ciclo di vita + API condivisa
lib/
├── engineRegistry.js        quale motore risponde, e con quale driver
├── spaceResolver.js         dove sta lo spazio di un plugin          (PURO)
├── engineGate.js            « questo plugin può usare questo motore? » (PURO)
├── placeholderLeveler.js    ? → $1, l'unica conversione permessa     (PURO)
├── writeTracker.js          scritture in volo, per lo spegnimento    (PURO)
├── transactionQueue.js      serializza le operazioni su una connessione (puro)
├── schemaMigrations.js      le migrazioni delle TABELLE
└── drivers/
    ├── betterSqlite3.js     SQLite, predefinito
    ├── nodeSqlite.js        SQLite, ripiego automatico
    ├── postgresql.js        PostgreSQL (`pg`)
    └── mariadb.js           MariaDB / MySQL (`mysql2`)
```

Cinque moduli sono **puri**: nessun I/O, nessuno stato, nessuna connessione.
Non è eleganza fine a sé stessa — `spaceResolver` **deve** girare offline, perché
`getWritablePaths()` risolve il percorso **prima** che `loadPlugin()` sia girato, e
il wizard di installazione introspeziona i plugin senza caricarli.

---

## Il contratto interno di un driver

Ogni file in `drivers/` espone la stessa forma. È il punto in cui aggiungere un
motore nuovo diventa « scrivere un file », non « toccare dieci posti »:

```js
{
  ENGINE,                      // 'sqlite' | 'postgresql' | 'mariadb'
  DRIVER_NAME,                 // il nome che finisce nei log
  isAvailable(),               // → {ok, module?} | {ok: false, reason}
  async probe(engineConfig),   // → {ok} | {ok: false, reason}
  async openSpace(space, cfg), // → una connessione
}
```

E ogni connessione espone:

```js
{
  engine, driverName, space,
  async all(sql, params),      // righe
  async get(sql, params),      // una riga, o null
  async run(sql, params),      // → { changes, lastInsertId }
  async exec(sql),             // DDL, senza parametri (⚠ una sola istruzione su MariaDB)
  async transaction(fn),       // fn riceve una connessione dentro la transazione
  get native(),                // l'handle grezzo
  async close(),
}
```

> ⚠️ **`exec()` accetta PIÙ istruzioni solo su SQLite.** Il `db.exec()` dei due
> driver SQLite esegue uno script intero; su MariaDB il driver imposta
> `multipleStatements: false`, quindi una stringa con due istruzioni separate da
> `;` viene **rifiutata** dal server. Su PostgreSQL `pg` le accetta, ma solo
> quando la query non ha parametri.
>
> Non si allinea alzando il flag: `multipleStatements: true` è la difesa che
> rende inoffensiva un'eventuale iniezione in un punto che avessimo dimenticato di
> parametrizzare. Si allinea **dicendo la verità**, cioè una istruzione per
> chiamata — che è anche la forma portabile. Chi ha davvero bisogno di uno script
> intero su un motore-server passa da `getNativeDriver()`.
>
> *(Era il rilievo 7 della revisione: la documentazione prometteva più di quanto
> il codice permettesse. Il flag resta dov'è.)*

> **`get` restituisce `null`, mai `undefined`.** I tre motori dicono « nessuna
> riga » in tre modi (`undefined`, array vuoto, `[]` dentro un array): uniformarlo
> qui evita che ogni plugin debba conoscere quelle tre forme. È il genere di
> dettaglio che non si nota finché non si cambia motore e metà dei controlli
> `if (riga === undefined)` smettono di funzionare.

### Perché `isAvailable()` carica davvero il modulo

Non usa `require.resolve`. Su una piattaforma scoperta da `better-sqlite3` — ARM
a 32 bit, FreeBSD, x86 a 32 bit — il pacchetto **è installato e risolvibile**, ed
è il `require` a fallire, perché cerca un binario che nessuno script ha costruito
(`lib/binding.js` del pacchetto cerca `build/Release/`, che esiste solo dopo una
compilazione a mano). Un `resolve` direbbe « c'è » e la prima query direbbe
« MODULE_NOT_FOUND »: il ripiego non scatterebbe mai.

---

## Il ripiego SQLite, e dove vive

Vive in **un posto solo**: `engineRegistry.SQLITE_DRIVERS`, un array in ordine di
preferenza. Il primo caricabile vince.

```js
const SQLITE_DRIVERS = [betterSqlite3, nodeSqlite];
```

Tenerlo in un array invece che in una condizione `if (betterSqlite3) … else …`
ha una conseguenza pratica: aggiungere un terzo driver SQLite — poniamo uno basato
su WASM — è una riga, e l'ordine di preferenza resta leggibile a chi arriva dopo.

**Il ripiego è silenzioso verso il plugin, rumoroso verso l'amministratore.** Il
plugin non sa quale dei due sta usando, e non deve: la sua query è identica. Ma al
caricamento il log dice quale driver è in uso **e perché**, altrimenti il giorno in
cui le prestazioni cambiano non c'è modo di capire cos'è successo.

### Le due trappole di `node:sqlite`, e perché stanno nel driver

1. **I parametri vanno passati spread.** `node:sqlite` legge un array come oggetto
   di parametri **nominati**: `stmt.all(params)` non lega niente, serve
   `stmt.all(...params)`. Se lo spread sparisse, nessuna query legherebbe più i
   suoi valori — e il test `i parametri sono legati per POSIZIONE` è l'unico punto
   in cui qualcuno se ne accorgerebbe.
2. **Il nome della classe cambia con Node.** `DatabaseSync` da 22.13 a 26.10;
   `Database` da 26.11, e sono la stessa cosa. Il driver prende quella che c'è
   (`mod.Database || mod.DatabaseSync`), così un aggiornamento di Node non diventa
   un guasto.

Entrambe sono **isolate qui dentro** per una ragione di perimetro: se trapelassero
nell'API condivisa, ogni plugin dovrebbe conoscerle, e il ripiego smetterebbe di
essere trasparente.

---

## Le transazioni: scritte a mano, e serializzate

`better-sqlite3` ha un suo `db.transaction(fn)`, ed è ottimo — ma pretende una
funzione **sincrona**. L'API di `dbApi` è `async` per contratto (SPEC §5), quindi
il corpo di una transazione può contenere un `await`, e quel wrapper lo
ignorerebbe: la transazione si chiuderebbe prima che il corpo abbia finito.

Di qui il `BEGIN` / `COMMIT` / `ROLLBACK` scritti a mano in entrambi i driver
SQLite. Non è una svista, ed è il genere di cosa che qualcuno « semplificherà »
una volta all'anno: il test `la transazione viene disfatta su errore` è lì per
accorgersene.

### Ma a mano non bastava: serviva la coda

> ⚠️ **Il difetto trovato in revisione (15/12/2026), e la sua forma esatta.** La
> connessione è **una sola per plugin**, e SQLite non conosce le transazioni
> annidate. Con un `await` nel corpo:
>
> ```
> richiesta A   BEGIN ──────────── (await) ──── ROLLBACK
> richiesta B          run() → changes: 1  ↑
>                            └── finiva DENTRO la transazione di A,
>                                e il ROLLBACK di A la annullava.
> ```
>
> La `run()` di B rispondeva « riuscito » e il suo dato spariva. Due
> `transaction()` concorrenti davano invece `cannot start a transaction within a
> transaction`.

`lib/transactionQueue.js` serializza **ogni** operazione sulla connessione, non
solo le transazioni: finché una transazione è aperta, anche una `SELECT` di un
altro flusso leggerebbe dati non confermati. Il costo nel caso normale è **nullo**,
perché SQLite è sincrono e non cede il controllo — la coda si svuota prima che
qualcun altro possa entrarci.

**PostgreSQL e MariaDB non ne hanno bisogno**: i loro driver prendono una
connessione **dedicata** dal pool per ogni transazione. È la ragione per cui il
censimento `sharedConnectionCensus.test.js` accetta **due** strategie e non una.

### Il rientro, e perché la coda lo rileva invece di bloccarsi

Correggendo il difetto se ne è aperto un altro, colto dai test come **timeout**:
un plugin che dentro il corpo della transazione usa per errore la connessione
**esterna** invece del `trx` ricevuto aspetterebbe il turno che la transazione
stessa sta occupando. Un blocco è peggio del dato perso, perché non dà un
messaggio: si manifesta come una richiesta che non risponde più.

La coda usa `AsyncLocalStorage` per distinguere i due casi, che altrimenti sono
indistinguibili — un'altra richiesta (legittima, deve aspettare) e un **rientro**
dallo stesso flusso (un errore, che va detto):

```js
await db.transaction(async (trx) => {
  await trx.run(...)   // ✅ corretto
  await db.run(...)    // ❌ errore che mostra la forma giusta
})
```

> ⚠️ **Su MariaDB il DDL fa commit implicito.** `ALTER TABLE`, `CREATE TABLE` e
> simili chiudono la transazione in corso, quindi una migrazione di schema che
> fallisce a metà **non viene disfatta** su quel motore. È un limite del motore,
> non del codice — PostgreSQL ha il DDL transazionale, MariaDB no — e va saputo da
> chi scrive uno step destinato a MariaDB: lo step va reso idempotente dal suo
> autore, non si può contare sul rollback.

---

## `dbPluginSpace`: cosa succede davvero sui tre motori

| | SQLite | PostgreSQL | MariaDB |
|---|---|---|---|
| L'oggetto | un file | uno schema | un database |
| La creazione | `mkdir -p` + apertura | `CREATE SCHEMA IF NOT EXISTS` | `CREATE DATABASE IF NOT EXISTS` |
| Il posizionamento | si apre quel file | `SET search_path` | `database:` nella connessione |
| Il nome | `<plugin>.db` | `<plugin>` | `<prefisso>_<plugin>` |

**Perché MariaDB porta un prefisso e PostgreSQL no.** Su PostgreSQL gli schemi
vivono *dentro* un database, che è già dedicato a questa installazione: non c'è
nulla da cui distinguersi. Su MariaDB i database sono **globali al server**, senza
contenitore: due installazioni di ital8cms sulla stessa macchina si contenderebbero
il nome `analytics`. Il prefisso non è ornamentale, è ciò che rende possibile
averne due.

**Perché `pool.on('connect')` su PostgreSQL.** Il pool apre connessioni nuove
quando serve, e una connessione appena nata non ha `search_path`: scriverebbe in
`public`. Impostarlo una volta all'apertura del pool non basta — va impostato a
ogni connessione, e riaffermato dentro le transazioni, perché una sessione riusata
può averlo cambiato. Vale **anche per la prima**, quella che crea lo schema: il pool la
tiene e la riusa, quindi l'ascoltatore va registrato prima di ogni query.

**Come se ne va lo spazio di un plugin.** `dropPluginSpace(<plugin>, { dryRun })`, in
`main.js`, cancella schema o database con tutto il contenuto, o con `dryRun` dice quante
tabelle ha. La chiama `npm run cli -- purge`, che lavora a CMS fermo: per questo legge la
configurazione da sé. Su SQLite non fa nulla, perché lo spazio è un file nella cartella dei
dati del plugin e se ne va con quella.

### Il nome del plugin è input, e va validato

`spaceResolver` restringe il nome a `[A-Za-z][A-Za-z0-9_]*`, e non è pedanteria:
quel nome finisce in **due** posti pericolosi — un segmento di percorso (SQLite) e
un identificatore SQL (gli altri due). « Viene da una cartella » non è una
garanzia: una cartella la crea chiunque sappia scompattare un archivio, e
l'installazione da repo Git prende il nome da una terza parte.

Gli identificatori sono comunque **citati** nelle query (`"nome"` su PostgreSQL,
`` `nome` `` su MariaDB) — difesa in profondità, e anche il solo modo di conservare
le maiuscole di un camelCase come `adminMedia`, che PostgreSQL altrimenti
abbasserebbe.

---

## Come un plugin non supportato diventa `incomplete`

Questa è la parte meno ovvia dell'architettura, e vale la pena capirla.

`dbApi` **non può** marcare un altro plugin: lo stato lo calcola `pluginSys`, che
non conosce `dbEngines` — è una chiave che solo `dbApi` legge. Aggiungere un
gancio nuovo al core sarebbe stato possibile, e si è scelto di non farlo.

Il meccanismo che funziona **con gli strumenti esistenti** è questo: il plugin
consumatore chiama `openPluginSpace()` dentro il proprio `loadPlugin()`, e
`dbApi` **lancia** con un messaggio che nomina la causa. Un `throw` in
`loadPlugin()` è già, per il boot graceful del CMS, « plugin `incomplete` + box
`[PLUGINS]` + il boot prosegue » — esattamente l'esito che SPEC §6 prescrive.

La conseguenza pratica, per chi scrive un plugin consumatore: **apri lo spazio in
`loadPlugin()`, non alla prima query**. Se lo apri alla prima richiesta HTTP, il
rifiuto arriva a sito acceso, come un 500, invece che al boot come un avviso.

---

## `tableName()`: una funzione che oggi non fa niente

Restituisce il nome invariato. Va usata lo stesso, e il motivo è di prospettiva.

Con lo spazio nativo il nome di tabella non cambia mai. Ma se un giorno arriverà il
**ripiego a prefisso** (SPEC §4 — previsto, non implementato, per l'hosting
condiviso che concede un solo database), quella funzione comincerà a restituire
`analytics_righe`. I plugin che la usano non cambieranno una riga; quelli che
scrivono i nomi a mano andranno riscritti **tutti**.

È l'unico punto del plugin in cui si paga oggi una cosa che serve domani, ed è
documentato così perché il primo che la vede pensa a un'inutilità.

---

## Lo spegnimento ordinato

`writeTracker` conta le scritture in volo; `main.js` monta gli handler su
`SIGTERM`/`SIGINT` e attende che il contatore torni a zero prima di chiudere le
connessioni.

Tre dettagli che sono decisioni:

- **Il contatore non va sotto zero.** Un `end()` chiamato due volte renderebbe
  `drain()` immediato e vanificherebbe in silenzio tutta la garanzia: la funzione
  di chiusura è idempotente.
- **L'attesa ha un limite** (10 secondi). Un'attesa infinita trasformerebbe una
  scrittura bloccata in un processo che non risponde a `SIGTERM` — e un servizio
  che non risponde viene **ucciso** dal supervisore, producendo proprio
  l'interruzione brutale che si voleva evitare.
- **Il warning esce una volta sola.** `requestShutdown()` restituisce `first`, così
  un segnale ripetuto non riempie il log.

> ⚠️ **Vale dentro un processo.** Con `pm2 -i max` ciascun processo attende le
> **proprie** scritture. È lo stesso limite, dichiarato, di
> `core/json5UpdateQueue.js` (`REVIEW.md` → B7): non è un lock distribuito e non
> pretende di esserlo.

> ✅ **L'attesa ora trattiene davvero il processo** *(dalla v3.69.0)*. Fino a
> quella versione no: `gracefulShutdown()` di `index.js` chiamava `process.exit()`
> appena i server HTTP si erano chiusi, senza attendere nessun plugin, e questo
> handler — allora montato su `process.on('SIGTERM')` dal plugin stesso — veniva
> **troncato**. Il log prometteva un'attesa che il processo non faceva.
>
> `dbApi` è stato il **movente** del gancio che ora esiste nel contratto:
> `shutdownPlugin(pluginSys, pathPluginFolder, { reason })`, che
> `pluginSys.shutdownPlugins()` chiama in ordine inverso al caricamento e di cui
> **aspetta la promessa**. Era l'unico plugin del repository con una chiusura
> **asincrona**, perché attendere una scrittura su un database di rete in modo
> sincrono non si può fare — e il contratto non aveva posto per metterla.
>
> Il limite di tempo è `shutdownTimeout`, **complessivo** per tutti i plugin: allo
> scadere il CMS procede, e questo handler dichiara quante scritture restano.

---

## I test, e dove stanno

**In `tests/unit/dbApi/`, non in `plugins/dbApi/tests/`.** Il motivo è misurato:
`tests/jest.config.js` esclude dalla discovery i plugin con `active: 0`, e `dbApi`
spedisce `active: 0` per specifica. Dei test nella sua cartella **non girerebbero
mai** — il peggiore dei mondi, perché sembrano esserci.

Dodici suite, 226 test. Due sono **saltati** quando `better-sqlite3` non è
installato, che è il caso di un'installazione standard: in CI gira quindi il
percorso di **ripiego**, il che è una fortuna — è l'unico modo di non lasciarlo
codice morto.

I presidi di classe sono **due**: `sharedConnectionCensus.test.js` (ogni driver
che apre transazioni le protegge, con due strategie ammesse) e
`dbEnginesCensus.test.js`: non è un test di
comportamento, è un **censimento** della classe « ogni plugin del repository che
dichiara `dbEngines` ». Diventa rosso su un membro **nuovo** non classificato, e lo
**nomina**. Verificato per mutazione in due forme — un motore sconosciuto e una
dichiarazione malformata — e in entrambe il messaggio nomina il plugin, il file, il
valore e cosa fare.

---

## Regolazione

| Cosa | Dove | Nota |
|---|---|---|
| Quale motore | `custom.selectedEngine` | si sceglie **una volta**: cambiarlo non migra i dati |
| Journal SQLite | `custom.journalMode` | `WAL` di default: lettori e scrittore non si bloccano |
| Credenziali | `custom.postgresql` / `custom.mariadb` | un blocco per motore, assenti di default |
| Dimensione del pool | `poolSize` dentro il blocco del motore | ignorato da SQLite, che non ne ha bisogno |

**Non ci sono manopole per il ripiego SQLite**, ed è deliberato: se si potesse
forzare `node:sqlite` su una macchina dove `better-sqlite3` funziona, qualcuno lo
farebbe « per sicurezza » e perderebbe prestazioni senza motivo. La scelta la fa il
codice, sulla base di un fatto.
