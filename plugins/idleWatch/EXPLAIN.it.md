<!-- ital8doc v1-1 · tipo: EXPLAIN · lang: it · rev: 1 · ref -->
> 🌐 Italian reference edition (always up to date). English `EXPLAIN.md` is a stub until release.
# idleWatch — Deep-dive tecnico
> Guida d'uso: vedi [`README.it.md`](./README.it.md)

## Perché è fatto così

### Risponde, non notifica

La strada che sembra naturale — « il CMS avvisa il sistema operativo quando è libero » — è quella che costa più caro. Notificare implica che il CMS sappia **quando** interessa saperlo (la finestra notturna), **se** c'è un aggiornamento pendente e **chi** avvisare: tre fatti che appartengono a NixOS. E il CMS gira come utente non privilegiato, quindi non può riavviare niente: la notifica sarebbe comunque solo una richiesta.

Invertendo la direzione, il plugin diventa minuscolo e la politica resta in un posto solo. `ExecCondition=` di systemd esiste esattamente per questo: legge un codice d'uscita, e un valore fra 1 e 254 **salta** l'unità senza marcarla `failed`.

### Perché `weight: -9`

Due ragioni indipendenti che convergono sullo stesso numero.

**La prima è la regola del progetto:** chi osserva deve montare prima di chi interrompe. L'interruttore più a monte è `adminAccessControl` (`-5`). Senza questo vincolo, un bot che incassa cinquanta `429` dal `rateLimiter` (`5`) sarebbe **invisibile** — e cinquanta richieste al secondo sono traffico, anche se nessuna pagina è stata servita.

**La seconda riguarda il `try/finally`:** il contatore delle richieste in volo vive in un `finally`, e più esterno è il middleware più quel `finally` abbraccia la durata **completa** della richiesta. A `-9` sta fuori da tutti tranne `simpleI18n` (`-10`), che non interrompe nulla.

### Perché il socket e non un endpoint HTTP

Un `/api/idleWatch/state` interrogato ogni cinque minuti sarebbe **lui stesso** il traffico che tiene il verdetto negativo, e andrebbe poi escluso dal proprio conteggio — una toppa su un problema autoinflitto. Il socket UNIX locale lo rende inesistente, non risolto. In più non richiede autenticazione, e root lo legge scavalcando i permessi `0660`.

Lo stesso ragionamento ha escluso un **file di stato**: il suo unico vantaggio era « sopravvive al CMS morto », ma il client del control plane già distingue i tre errori di trasporto (`not_running`, `connection_refused`, `permission_denied`), quindi quell'informazione arriva già, viva e separata. Una seconda superficie da tenere coerente per dire una cosa che si sa di già.

### Perché giudizio e misura sono due metodi

Sono due domande diverse sullo stesso stato: *« posso? »* è un **giudizio** e dipende dalle soglie; *« come stai? »* è una **misura** e non dipende da nulla. Fonderli avrebbe uno dei due esiti già pagati da questo progetto: se si espone solo il giudizio, la GUI non ha numeri da disegnare e se li ricalcola da sé (la divergenza fra validatore della GUI e del servizio, `REVIEW.md`); se si espone solo la misura, ogni chiamante riapplica le soglie e nascono tre copie della stessa regola (la divergenza fra le due definizioni di « autenticato », `REVIEW.md` → C5).

## Architettura

```
    richiesta HTTP                          root (systemd)
          │                                       │ ital8cms-cli --socket … idle
          ▼                                       ▼
 ┌─────────────────────┐                  socket UNIX 0660
 │ IL MISURATORE       │                          │
 │ middleware, -9      │                  cliBridge/server.js
 │                     │                          │ (inoltro: elenco esplicito)
 │ startedAt           │                  cliBridge/handlers.js → case 'idle'
 │ lastTrafficAt       │                          │
 │ lastAdminActivityAt │                  index.js → hook idleVerdict
 │ inFlight: Map       │                          │
 └──────────┬──────────┘                          ▼
            │                        ┌────────────────────────────┐
            └───────── stato ───────▶│ getVerdict()               │
                                     │  + internalJobsProbe()     │
            soglie (config) ────────▶│  + Date.now()              │
                                     └─────────┬──────────────────┘
                                               ▼
                                     lib/verdictResolver.js  ← PURO
                                     cinque veti, in ordine
                                               ▼
                                     { quiet, reason, evidence, thresholds }
                                               ▼
                                        exit 0 / 1 / 3
```

Lo stato vive **in memoria** e muore con il processo. È deliberato, e il verdetto lo **dichiara** invece di nasconderlo: vedi *I due pavimenti*.

## Flussi

### I cinque veti, in ordine

L'ordine è un **dato** (`VETO_ORDER`) e non una catena di `if`, così può essere verificato da un test invece di essere implicito nel sorgente. Il primo che scatta vince e diventa il motivo riportato — e il motivo è l'unica cosa che un amministratore legge alle tre di notte.

| # | Veto | Scatta quando | Spento da |
|---|---|---|---|
| 1 | `in_flight` | c'è almeno una richiesta ancora in corso | `vetoOnRequestsInFlight: false` |
| 2 | `quiet_too_short` | `now − max(ultimoTraffico, avvio) < quietForSeconds` | soglia a `0` |
| 3 | `admin_active` | `now − max(ultimaAttivitàAdmin, avvio) < adminQuietForSeconds` | soglia a `0` |
| 4 | `internal_jobs` | coda di scrittura non vuota, o `.update.lock` presente | `vetoOnInternalJobs: false` |
| 5 | `outside_allowed_window` | fuori dalla fascia configurata | `allowedWindow: ""` (default) |

L'ordine va dal più concreto e immediato — una connessione viva che un riavvio troncherebbe — al più « politico », la finestra oraria che di norma appartiene al chiamante.

### I gate del core stanno PRIMA di idleWatch

Verificato nel codice: i priority middlewares — `maintenanceGate` e `reservedGate` compresi — sono montati a `index.js:190`, i middleware dei plugin a `index.js:420`. Una richiesta che un gate interrompe **non arriva** a `idleWatch`.

Conseguenza utile, che altrimenti si dedurrebbe al contrario leggendo il peso `-9`: con `public stop` attivo il sito **appare quieto in fretta**, perché i 503 del maintenance gate non contano come traffico. È il comportamento che si vuole — si mette in manutenzione *per poi* riavviare — ma va saputo: `public stop` seguito da `idle` è la via per ottenere un via libera senza aspettare la soglia.

### Gli orologi si muovono all'inizio E alla fine della richiesta

Aggiornarli solo prima di `await next()` rendeva la misura falsa esattamente nel caso per cui il plugin esiste. **Misurato:** una richiesta tenuta aperta 3 secondi e poi rilasciata lasciava `idleSeconds: 3` — la sua durata — mentre il sito aveva finito di servire 0,05 secondi prima. Con un download da venti minuti il verdetto avrebbe dichiarato « quieto da 1200s », superando la soglia, e la macchina si sarebbe riavviata un secondo dopo l'ultimo byte consegnato a un visitatore reale.

Il veto `in_flight` copre la **durata** della richiesta, non l'istante successivo: è la ragione per cui il difetto non si vedeva, ed è il motivo per cui il presidio che lo blocca sta su una richiesta *lunga* e non su una veloce.

### I due pavimenti

La quiete non si misura mai da un `lastTrafficAt` nudo: **entrambi** gli orologi sono pavimentati all'istante di avvio del plugin.

```
idle = now − max(lastTrafficAt, startedAt)
```

Senza il pavimento, un processo su da venti secondi che non ha mai visto una richiesta sosterrebbe una quiete di cinquantasei anni e autorizzerebbe un riavvio un istante dopo un restart. Il pavimento vale anche per l'orologio **admin**, e lì il costo è voluto: dopo un riavvio del CMS `idleWatch` non ha più alcuna traccia di chi stesse lavorando, quindi aspetta l'intera soglia admin. Protegge uno scenario che questo progetto **spedisce** — il « Salva e riavvia » delle GUI admin riavvia il CMS *mentre un amministratore lavora* — al prezzo di un'ora di quiete dentro una finestra di quattro.

### Le direzioni di fallimento

| Situazione | Esito | Perché così |
|---|---|---|
| stato malformato, `startedAt` assente | **lancia** | errore di programmazione: il chiamante non può continuare sensatamente |
| veto dei lavori interni acceso, sonda assente | **rinvia** con `internal_jobs_unknown` | un veto che si disattiva per omissione è il difetto peggiore: il verdetto sarebbe positivo e nessuno saprebbe che quel controllo non è stato fatto |
| una qualunque soglia illeggibile, mancante o di tipo sbagliato | **rifiuta** con `thresholds_invalid`, e al boot il plugin non carica affatto | un veto che si spegne per omissione è il difetto peggiore: il verdetto sarebbe positivo e nessuno saprebbe che il controllo non è stato fatto. Vale anche per `allowedWindow` non interpretabile, colta al boot invece che alle tre di notte |
| il plugin lancia formulando il verdetto | il bridge risponde `verdict_failed` | un errore del plugin non deve presentarsi come un guasto del canale |
| config rotto a `reloadConfig()` | **lancia**, soglie precedenti **in vigore** | tutto-o-niente: un refuso non deve lasciare senza politica un plugin che riguarda la sicurezza |

## Moduli interni

**`lib/verdictResolver.js`** — il giudizio, puro. Nessun `Date.now()` dentro (l'istante entra come argomento), nessuna lettura di file, nessuno stato di modulo. Da qui vengono tre cose: i confini si provano a ±1 secondo invece che in quindici minuti reali, la politica si esercita senza server né socket, e un test rosso indica la politica e non l'impianto. Unità al confine: `state` in **millisecondi**, `thresholds` in **secondi**, `evidence` in secondi interi.

**`lib/requestQualifier.js`** — decide se una richiesta muove gli orologi. Qui c'è la **divergenza voluta da `analytics`**: quello esclude `/api/`, i prefissi delle risorse dei temi e gli asset statici, perché risponde a « quali pagine hanno guardato le persone »; `idleWatch` risponde a « questo processo sta servendo qualcuno », quindi **conta tutto**. Restringere questo filtro è il modo più diretto di far autorizzare un riavvio in mezzo a lavoro vero. L'unica cosa filtrata sono i bot, e una richiesta **autenticata conta sempre**, qualunque dica il suo User-Agent: un crawler non fa login, e senza questa regola resterebbe lo stato contraddittorio « autenticato ma non traffico ».

**`lib/internalJobsProbe.js`** — due sorgenti, entrambe **fatti** e non stime: `pendingQueueCount()` di `core/json5UpdateQueue` e l'esistenza di `.update.lock`. Misurato: `pendingQueueCount()` non torna a zero nello stesso tick in cui la scrittura si risolve (la pulizia della coda è agganciata due microtask più in là), quindi la sonda può dichiarare « occupato » per qualche microsecondo in più del vero — innocuo **per direzione**, perché può solo rinviare un riavvio, mai autorizzarlo in anticipo.

**`main.js`** — la facciata. Tiene lo stato in quattro variabili di modulo e le soglie **lette alla chiamata**, non catturate al mount: catturarle renderebbe `reloadConfig()` una bugia, con ogni lettore che vede le impostazioni nuove e l'unico punto che decide che usa le vecchie (è la lezione scritta in `plugins/urlRedirect/main.js`). Il registro delle richieste in volo è una `Map` e non un contatore: conserva l'ordine di inserimento, quindi la prima voce **è** la più vecchia — quella che vale la pena nominare nell'evidenza — e `size` non può divergere dalla realtà come può fare un contatore mantenuto a mano.

## Regolazione & estensione

| Se vuoi… | Tocca | Conseguenza da conoscere |
|---|---|---|
| riavviare più spesso | `quietForSeconds` più basso | più probabilità di troncare una visita appena iniziata; il veto `in_flight` resta l'ultima difesa |
| non disturbare mai un admin | `adminQuietForSeconds` più alto | su un pannello usato ogni sera la finestra di riavvio può non aprirsi mai |
| massima prudenza | `countBotsAsTraffic: true` | su un sito indicizzato il riavvio viene rinviato **indefinitamente**, e in silenzio: è il rischio che il default `false` evita |
| invocare il verdetto a mano | `allowedWindow` | duplica una politica che altrimenti vive solo nell'`OnCalendar` di systemd: il giorno che i due divergono, vince quello che non hai in mente |
| un veto nuovo | un checker in `CHECKERS` + il nome in `VETO_ORDER` + una voce in `REASONS` | il censimento pretende che il motivo sia **raggiungibile** e che il checker sia **nell'ordine**: un veto scritto e inerte diventa rosso |

**Un lavoro lungo nuovo nel progetto** (un import schedulato, una rigenerazione automatica) va classificato in `tests/unit/idleWatch/rebootSafetyCensus.test.js`: o lascia una traccia osservabile che la sonda legge, o è esente **con la sua ragione e la condizione a cui l'esenzione scade**.

## Sicurezza

Il plugin non ha superficie HTTP, non scrive su disco, non legge dati utente e non prende decisioni che riguardino l'autorizzazione. Tre cose valgono comunque:

- **Il canale è locale.** Socket UNIX con modo `0660` di proprietà dell'utente del CMS; root lo legge scavalcando i permessi. Non c'è nessun modo di ottenere il verdetto dalla rete, ed è voluto: espone l'informazione « questo sito è deserto adesso », utile a chi volesse scegliere il momento di un attacco.
- **`isAuthenticated` è la definizione del core**, non una copia: il plugin non può divergere dal route-wrap e dal middleware delle pagine su chi sia autenticato.
- **Il verdetto non è un'autorizzazione.** Dice « nessuno sta usando il sito », non « puoi fare qualunque cosa ». Chi lo consuma deve avere il proprio privilegio e le proprie condizioni — nell'esempio NixOS, « serve davvero un riavvio? » è una domanda a cui risponde l'OS, e il plugin non la sfiora.

## Test

| File | Cosa copre |
|---|---|
| `tests/unit/idleWatch/verdictResolver.test.js` | la politica in isolamento: confini delle soglie a ±1s, ordine dei veti, i due pavimenti, le direzioni di fallimento. L'asserzione `esigiVerdetto()` lancia un `Error` costruito a mano perché `expect(quiet).toBe(true)` stampa « Expected: true / Received: false » e non si può usare |
| `tests/unit/idleWatch/internalJobsProbe.test.js` | la sonda: lock riconosciuto, coda osservata **mentre** una scrittura è in corso, errore → `null` |
| `tests/unit/idleWatch/rebootSafetyCensus.test.js` | **censimento** della classe « tutto ciò che rende non sicuro un riavvio »: ogni motivo dichiarato è raggiungibile, ogni script di `scripts/` è classificato o esente con ragione |
| `tests/unit/cliBridge/hookWiringCensus.test.js` | **censimento** del cablaggio degli hook del control plane, nato da un difetto misurato su questo plugin |
| `tests/integration/idleWatchMeter.test.js` | il misuratore su un'app Koa vera, e la cucitura misura↔giudizio: richiesta ancora aperta, `finally` che libera anche su handler che lancia, bot, `/api/*`, sessione autenticata, `reloadConfig()` a caldo |
| `tests/integration/cliBridge.test.js` | il verbo `idle` end-to-end sul socket: i tre codici d'uscita distinti, `--json`, il rifiuto ottenuto creando `.update.lock` vero |
| `tests/integration/middlewareOrder.test.js` | che `idleWatch` monti prima di ogni plugin che interrompe |

**Presidi di salvaguardia aggiunti dalla revisione** (v3.56.0), ciascuno nato da un difetto misurato e verificato per mutazione:

| Presidio | Difetto che blocca |
|---|---|
| « una richiesta lunga appena conclusa NON lascia una falsa quiete » | gli orologi aggiornati solo all'inizio: `idleSeconds` pari alla durata della richiesta nell'istante in cui finiva |
| « `main.js` non ri-implementa il pavimento » (strutturale) | la regola `max(istante, startedAt)` esistente in due copie. ⚠ La prima stesura di questo presidio era **vacua** (confrontava due numeri che in quello scenario non possono divergere) e la seconda aveva un **falso positivo** sui `Math.max(0, …)`: entrambi gli errori sono emersi dalla mutazione, non dalla lettura |
| « `loadPlugin` RIFIUTA un blocco custom vuoto / una soglia malformata » | ogni veto che si spegneva da sé su un valore non capito |
| « l'idioma 1/0 del progetto è ACCETTATO » | `vetoOnRequestsInFlight: 1` che spegneva il veto leggendosi come « acceso » |
| `normalizeThresholds()`, 8 prove | la validazione chiave per chiave, comprese le stringhe `"1"` rifiutate di proposito |
| censimento **fronte C**: `.default` ↔ `THRESHOLD_SHAPE` | una chiave di configurazione **nuova** che nessuno valida — il test la nomina |
| « il percorso riportato non porta caratteri di controllo » | un valore modellato dall'esterno stampato da un'unità systemd che gira da root |

## Limitazioni & sviluppi futuri

1. **« Admin al lavoro » è un indizio, non un fatto.** Le sessioni sono cookie firmati **senza store**: non esiste in nessun punto del sistema un elenco delle sessioni attive. Si può sapere soltanto *quando è arrivata l'ultima richiesta autenticata*, e chi scrive in una `textarea` per cinquanta minuti senza salvare non ne genera nessuna. Un battito dal browser nel tema admin lo renderebbe un fatto; è fuori dal perimetro attuale.
2. **Backup e restore sono invisibili.** `npm run backup` e `npm run restore` girano come processi separati e non lasciano traccia, a differenza di `update.js` che prende un lock. **Esenzione dichiarata dal maintainer:** un solo sistemista, comandi lanciati a mano, fuori dalla finestra notturna, e l'aggiornamento del CMS è manuale e non si sovrappone a quello automatico di NixOS. **Scade** il giorno che il backup diventa schedulato o parte da un'altra mano. Tracciata in `TODO.md`.
3. **« Bot » è un'euristica** sullo User-Agent, che è una stringa che chiunque può scrivere. L'errore cade nella direzione prudente. `sentinel` ha `requestFingerprint` e `reputation` se un giorno servisse una misura più forte.
4. **Una sola istanza.** Il verdetto riguarda *questo* processo. Con più istanze sulla stessa macchina il verdetto finale è l'AND dei verdetti, e l'AND lo fa il chiamante; un file di stato per istanza sarebbe allora preferibile al socket, per non aprire N connessioni.
5. **Nessun rinvio massimo.** Il plugin non forza mai un riavvio: un sito sempre occupato non si riavvia mai. Nello scenario di riferimento la salvaguardia è una **mail** all'amministratore, non una forzatura — scelta del maintainer.
6. **Twin admin `adminIdleWatch`**, non ancora scritto: vedrebbe i numeri live, *quale* veto è acceso in questo momento, la storia dei rinvii e un « prova il verdetto adesso » gemello di `sentinel test`.
