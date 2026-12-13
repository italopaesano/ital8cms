# exampleComplete · da v2 a v3 — la dipendenza da `dbApi` diventa opzionale

## Cosa cambia

Nel descrittore `pluginConfig.json5` la chiave `dependency.dbApi` viene
**rimossa**:

```json5
// prima (v2)
"dependency": {
  "dbApi": "^1.0.0"
},

// dopo (v3)
"dependency": {},
```

Nient'altro. Il `main.js` del plugin **non viene toccato**.

## Perché serve una migrazione e non basta il boot

Il merge additivo del boot (`reconcileSchemaVersion`) sa solo **aggiungere**
chiavi. Qui il lavoro è l'opposto: una chiave va **tolta**. Senza uno step
dichiarato, un'installazione esistente terrebbe il vincolo nel proprio config
vivo per sempre, e il box `[SCHEMA]` segnalerebbe un `unresolved` a ogni boot —
« bump senza alcuna chiave da aggiungere », che è esattamente il sintomo di una
rimozione non migrata.

## Cosa succede se non si applica

Il plugin resta **inservibile come esempio**, che è l'unica cosa che fa.

`dbApi` spedisce `active: 0`, quindi non è fra i candidati del risolutore degli
stati. Con la dipendenza dura in vigore, chi **attiva** `exampleComplete` per
studiarlo lo trova `incomplete`. Misurato con `resolvePluginStates` prima della
correzione:

```
con la dipendenza dura:  exampleComplete → incomplete   reason: dep-missing
                                                        detail: {"dep":"dbApi","range":"^1.0.0"}
senza:                   exampleComplete → installed
```

`incomplete` significa: `loadPlugin()` non viene chiamata, nessuna rotta
registrata, nessun hook, nessun oggetto condiviso. Il plugin che `CLAUDE.md`
indica come **l'esempio completo del sistema plugin** non dimostra nulla — e lo
fa in silenzio, perché un plugin disattivo non si lamenta.

## Perché il codice non va toccato

`main.js` non ha mai avuto bisogno di quel vincolo. Entrambi gli usi di `dbApi`
erano già guardati fin dall'inizio:

```js
// loadPlugin()
const dbApi = pluginSys.getSharedObject ? pluginSys.getSharedObject('dbApi') : null;
if (dbApi) { /* … */ }

// setSharedObject()
if (fromPlugin === 'dbApi' && sharedObject.db) { /* … */ }
```

Era il **descrittore** a promettere un requisito che il codice non chiedeva.
Questa migrazione allinea la promessa al comportamento, non il contrario — ed è
anche il motivo per cui è sicura: non c'è alcun percorso di codice che, perso il
vincolo, acceda a `dbApi` senza averne verificato la presenza.

## Cosa fa lo script

[`from-v2-to-v3.js`](./from-v2-to-v3.js) chiama
`core/removeJson5Key.js` sul path **annidato** `['dependency', 'dbApi']`.

Due proprietà che contano:

- **Chirurgico.** Passa per la quinta operazione dello strato JSON5, non per un
  `saveJson5` dell'oggetto intero: commenti e formattazione del resto del file
  sopravvivono.
- **Idempotente.** Una chiave già assente è un **no-op** (`{ changed: false }`),
  non un errore. Rieseguire lo step su un vivo già migrato, o appena
  materializzato dal `.default` a v3, non rompe nulla.

Il path è annidato di proposito: rimuovere la chiave `dependency` intera farebbe
fallire la **postcondizione strutturale** del runner, che pretende che ogni
chiave del `.default` esista nel vivo — e nel `.default` v3 `dependency` esiste,
vuota ma presente.

## Come si applica

```bash
npm run cli -- migrate exampleComplete            # applica
npm run cli -- migrate exampleComplete --dry-run  # mostra cosa farebbe
```

Il boot si limita a **rilevare** lo step pendente e a stamparlo nel box
`[MIGRATE]`; l'applicazione automatica richiede
`ital8Config.json5 → migrations.autoApply: true` (default `false`). Prima dello
step il runner fa un backup di tutti i file dichiarati in `touches`.

## Se preferisci non applicarla

Due alternative, entrambe accettabili:

- **`npm run cli -- reset exampleComplete`** — rimuove i config vivi del plugin,
  che vengono rigenerati dal `.default` già a v3. Qui è una via legittima proprio
  perché è un plugin di esempio: non ha dati utente da perdere.
- **Lasciare tutto com'è** — il plugin resta disattivo e non disturba nessuno.
  Lo paghi solo il giorno in cui lo attivi per studiarlo e non parte.
