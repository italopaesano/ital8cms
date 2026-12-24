<!-- ital8doc v1-1 · tipo: EXPLAIN · lang: it · rev: 1 · ref -->
> 🌐 Italian reference edition (always up to date). English `EXPLAIN.md` is a stub until release.
# adminUrlRedirect — approfondimento tecnico

Questo documento spiega le scelte interne che dal README non si vedono. Per l'uso e le route, vedi [`README.it.md`](./README.it.md).

## 1. Perché ogni salvataggio chiama `reloadRules()`

`urlRedirect.loadRules()` mette in cache le regole dopo la prima lettura **quando `debugMode` è 0** — e `0` è il valore in `ital8Config.default.json5`, cioè il **default spedito**:

```js
if (!isDebugMode && cachedRules !== null) {
  return cachedRules;
}
```

Senza la chiamata a `reloadRules()` dopo la scrittura, la regola finisce su disco e il sito continua a servire quelle lette al boot. **Misurato**: con la cache attiva e una seconda regola già scritta nel file, `getRuleCount()` risponde ancora `1`.

> ⚠️ **Il trabocchetto punta nella direzione opposta a quella che si immagina.** Chi sviluppa con `debugMode: 1` ottiene una rilettura a ogni richiesta, quindi per lui una GUI che si fosse dimenticata il reload funzionerebbe perfettamente. Il guasto si manifesterebbe **solo** sulle installazioni che usano il default.
>
> Il presidio è il test « POST /rules salva e RICARICA », che dopo il salvataggio esercita il **middleware vero** e pretende un 302. Verificato per mutazione: sostituendo `reloadRules()` con `getRuleCount()` il test risponde `Expected: 302, Received: 200` — il middleware non redirige più, cioè sta ancora servendo le regole vecchie.

## 2. Il middleware non può catturare la config

`getMiddlewareToAdd()` riceveva config e contatore in una closure al **montaggio**:

```js
getMiddlewareToAdd() {
  const config = pluginConfig;   // ← fotografia al boot
  const counter = hitCounter;
```

Era invisibile finché la config poteva cambiare solo riavviando. Ma rende `reloadConfig()` una bugia: l'oggetto condiviso scambia la variabile di modulo, ogni lettore vede le impostazioni nuove, e **l'unico punto che decide se redirezionare** continua a usare quelle vecchie. Ora le due variabili si leggono a tempo di richiesta, dentro l'handler.

## 3. Il coordinamento fra le due viste sulle regole

Le viste B (testo) e C (form) modificano **lo stesso file**, e le regole di coordinamento di CLAUDE.md sono implementate così:

1. **Fonte di verità unica** — il file su disco. Nessuna delle due viste tiene stato che l'altra non possa ricostruire dal file.
2. **Validazione condivisa, sempre lato server** — entrambe passano da `validateRules` del servizio. Non esiste una seconda validazione nel browser che possa divergere.
3. **Switch esplicito** — cambiare vista **ricarica dal disco**, quindi scarta ciò che non è salvato. Lo dice un modal invece di farlo di nascosto.
4. **Scrittura atomica + backup** — il `configStore` del servizio (`core/configStore.js`), lato server.

### Il form non parsifica JSON5

JSON5 non è disponibile nel browser. `estraiRegole()` toglie commenti e virgole finali e tenta `JSON.parse`; se non riesce — JSON5 ammette forme che JSON rifiuta, come le chiavi non quotate — il form **si dichiara non disponibile** e rimanda all'editor, che è la vista autorevole.

È deliberato: un form costruito a metà salverebbe **meno regole** di quante il file ne contiene, cancellando in silenzio quelle che non ha saputo leggere. Meglio una vista che si astiene.

### `type` da stringa a numero

Il form manda stringhe, perché è HTML. Ma `type` nel file è un **numero**, e il validatore del servizio su `"302"` emette un warning e poi normalizza a `301`: un redirect temporaneo scelto a mano diventerebbe **permanente**, e i browser lo mettono in cache. `normalizeFormRule()` converte una volta, prima della validazione. Presidiato, e verificato per mutazione (`Expected: 302, Received: 301`).

## 4. I commenti che il form non può preservare

Il salvataggio dal form usa `editJson5(file, 'redirects', array)`, che sostituisce **solo quella chiave**: l'intestazione del file — una ventina di righe che documentano i tipi di pattern — e `schemaVersion` sopravvivono.

I commenti scritti **dentro** l'array no, quando l'array cambia lunghezza. `editJson5` lo dichiara in `droppedComments`, e la GUI li **mostra**:

> Una perdita dichiarata è una decisione dell'amministratore. Una perdita silenziosa è un difetto.

Chi vuole conservare commenti per-regola usa la vista B, che scrive il testo così com'è.

## 5. I contatori orfani

I contatori sono chiavati sul pattern `from`. Rinominare o cancellare una regola lascia la sua storia sotto una chiave che nessuna regola rivendica più.

Tre uscite erano possibili: nasconderli, migrarli al rename, o mostrarli. È stata scelta la **terza**:

- **nasconderli** butta via l'unica traccia del traffico raccolto;
- **migrarli** richiede che la GUI sappia *quale* riga è stata rinominata — e con riordino e rinomina nello stesso salvataggio quell'informazione non c'è, quindi indovinerebbe;
- **mostrarli** in una tabella a parte, con un'azione « dimentica » per riga, è l'unica che non decide al posto dell'amministratore.

## 6. Chi scrive `redirectHitCount.json5`

**Solo `HitCounter`.** Le azioni di azzeramento e di dimenticanza passano per l'oggetto condiviso (`resetHitCounts`, `forgetHitCount`) e finiscono nei metodi `resetAll()` / `forget()` della classe.

Il plugin admin **non scrive quel file**, e non è una formalità: `HitCounter` tiene lo stato autorevole in memoria e ha un timer di flush attivo, quindi una scrittura dall'esterno verrebbe sovrascritta al tick successivo. È la classe di difetto per cui esiste `tests/unit/core/writerCensus.test.js` — che però è circoscritto ai file di `adminUsers` e **non guarderebbe qui**.

## 7. Il vincolo sui test: il servizio è un singleton

`urlRedirect/main.js` tiene stato a livello di modulo (`cachedRules`, `pluginConfig`, `pluginFolder`, `hitCounter`). Con un `require` unico in cima al file di test, due cose sono successe davvero:

- la **cache sopravvive** al cambio di cartella temporanea, quindi `loadPlugin()` sulla cartella nuova restituiva le regole della vecchia — lo stesso comportamento che rende `reloadRules()` necessario in produzione, qui nella forma di test che sporcano i successivi;
- ogni `loadPlugin()` istanzia un `HitCounter` che registra due handler di processo **per istanza**, e quelli delle istanze precedenti restano appesi: la suite stampava `MaxListenersExceededWarning: 11 SIGTERM listeners`.

Rimedi: `jest.resetModules()` in `beforeEach`, e in `afterEach` lo spegnimento del contatore passando dall'API vera del servizio.

> Il secondo punto ha fatto emergere un difetto di documentazione in `hitCounter.js`: il commento dichiarava « uses a **module-level** flag », mentre il codice usa `this.shutdownRegistered`, per istanza. La differenza conta: un flag di modulo significherebbe che il secondo contatore non registra alcun handler e quindi **non fa il flush all'uscita**, perdendo i suoi conteggi. Il commento è stato corretto per descrivere il codice, non il contrario.
