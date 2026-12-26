<!-- ital8doc v1-1 · tipo: README · lang: it · rev: 1 · ref -->
> 🌐 Edizione italiana di riferimento. L'edizione inglese completa è [`README.md`](./README.md).
# urlRedirect

Plugin di **redirect URL** per le migrazioni di sito: gestisce 301 (permanenti) e 302 (temporanei) a partire da un file JSON5. Pattern esatti, wildcard (`*`, `**`) e regex, con valutazione **first-match-wins**.

GUI di gestione: il plugin gemello [`adminUrlRedirect`](../adminUrlRedirect/README.it.md).

## In breve

| | |
|---|---|
| **Regole** | `redirectMap.json5` → array `redirects`, valutato nell'ordine dell'array |
| **Impostazioni** | `pluginConfig.json5 → custom` |
| **Statistiche** | `redirectHitCount.json5`, scritto **solo** da `lib/hitCounter.js` |
| **Verbi intercettati** | `GET` e `HEAD` (parità RFC 9110 §9.3.2) |
| **Middleware** | puro; `weight: 1` |

## Le regole

```json5
{
  schemaVersion: 1,
  redirects: [
    { from: '/vecchia-pagina', to: '/nuova-pagina', type: 301 },
    { from: '/blog/*',         to: '/articoli/*' },              // un segmento
    { from: '/old-docs/**',    to: '/docs/**' },                 // più segmenti
    { from: 'regex:^/p/(\\d+)$', to: '/prodotti/$1', type: 302 },
  ],
}
```

> **Con `globalPrefix`** (istanza montata sotto una cartella, es. `/cms`) `from` e `to`
> si scrivono **senza** il prefisso, come in ogni altro file di configurazione:
> `/vecchia` → `/nuova` risponde a `/cms/vecchia` e porta a `/cms/nuova`. Le
> destinazioni esterne restano intatte.

`from` si scrive in chiaro (`/città vecchia`) o come lo copia il browser
(`/citt%C3%A0%20vecchia`): è lo stesso indirizzo. Ciò che `*`, `**` e `$1` catturano
torna codificato nella destinazione, e non può portare su un altro sito.

`type` è opzionale e vale **301** se omesso. Sono ammessi solo 301 e 302.

> ⚠️ **L'ordine dell'array è il comportamento del sito.** Vince la **prima** regola che corrisponde, quindi una regola generica messa in alto copre tutte quelle sotto di lei. Per riordinare senza contare le righe a mano, la GUI del twin ha le frecce ↑↓.

## Una regola può essere valida e però inerte

Quattro condizioni non cambiano *come* si cercano le regole: ne rendono alcune **inerti** — restano nel file, passano la validazione, e `findMatch()` le **salta**.

| Regola | Condizione che la disattiva |
|---|---|
| `from` con `regex:` | `enableRegex: false` |
| `from` con `*` o `**` | `enablePatternMatching: false` |
| `to` verso un altro dominio | `allowExternalRedirects: false` |
| `from` identico a quello di una regola precedente | la prima vince sempre: `findMatch()` si ferma lì (`reason: 'shadowedDuplicate'`, `setting: null` — non è un'impostazione da spegnere) |

Al boot compare un warning « Rule will be skipped » (o, per il duplicato, « Only the first occurrence will be used »), ma è facile perderlo. `getRulesWithStatus()` sull'oggetto condiviso annota ogni regola con `inert: { reason, setting }`, e la Vista Dati del twin le marca con il motivo.

## Oggetto condiviso

```javascript
const api = pluginSys.getSharedObject('urlRedirect');
```

| Gruppo | Metodi |
|---|---|
| **Lettura** | `getRedirectRules()` · `getHitCounts()` · `getRuleCount()` · `getConfig()` · `getRulesWithStatus()` |
| **Validazione** | `validateRules(mappaParsificata)` · `validateConfig(customCandidato)` |
| **Hot-reload** | `reloadRules()` · `reloadConfig()` |
| **Diagnostica** | `testPath(percorso, queryString?)` |
| **Contatori** | `resetHitCounts()` · `forgetHitCount(from)` |

### `reloadRules()` non è un optional

`loadRules()` mette in cache dopo la prima lettura **quando `debugMode` è 0** — che è il valore in `ital8Config.default.json5`, cioè il **default spedito**. Chi scrive `redirectMap.json5` e non ricarica lascia il file aggiornato e il sito che serve le regole lette al boot.

Il trabocchetto punta al contrario di come lo si immagina: con `debugMode: 1` ogni richiesta rilegge, quindi un chiamante che si fosse dimenticato il reload **funziona in sviluppo** e si rompe solo sulle installazioni col default.

### `testPath()` e le catene

Risponde « cosa farebbe il sito con questo percorso? »: regola vincente **con il suo indice**, tipo di match, destinazione, URL finale con la query, e se la regola verrebbe **bloccata** da `allowExternalRedirects` — perché una regola che corrisponde e poi viene bloccata **non è un redirect**: il middleware chiama `next()`.

Include anche la **catena di salti** (`followRedirects()` in `lib/redirectMatcher.js`), che la validazione non vede: `detectLoops()` coglie solo il ciclo diretto `A→B, B→A` fra regole esatte, mentre la camminata trova `A→B→C→A` e le catene lunghe di 301. Il motivo d'arresto è sempre dichiarato: `settled`, `loop`, `blocked`, `external`, `truncated`.

`testPath()` **non tocca i contatori e non logga**.

### I contatori li scrive solo chi li possiede

`redirectHitCount.json5` ha **un solo writer**: `HitCounter`. Azzeramento e dimenticanza passano da `resetHitCounts()` / `forgetHitCount()`, che finiscono nei metodi della classe. Una scrittura dall'esterno verrebbe sovrascritta al tick successivo del timer di flush.

I contatori sono chiavati su `from`: rinominare una regola **orfanizza** il suo contatore. La GUI del twin li elenca a parte, con un'azione per dimenticarli uno a uno.

## Impostazioni (`pluginConfig.json5 → custom`)

| Chiave | Default | Significato |
|---|---|---|
| `enableHitCounter` | `true` | conta gli usi per regola |
| `hitCounterFlushInterval` | `30` | secondi fra i salvataggi; `0` = scrittura immediata |
| `preserveQueryString` | `true` | riporta la query string sulla destinazione |
| `normalizeTrailingSlash` | `true` | `/pagina/` trattato come `/pagina` |
| `caseSensitive` | `true` | se `false`, il match ignora le maiuscole |
| `enablePatternMatching` | `true` | abilita `*` e `**` |
| `enableRegex` | `true` | abilita i pattern `regex:` |
| `allowExternalRedirects` | `false` | permette destinazioni su altri domini |
| `enableLogging` | `true` | logga ogni redirect in console |
| `strictValidation` | `false` | se `true`, una regola invalida **impedisce l'avvio** |

## Perché `HEAD` è intercettato come `GET`

RFC 9110 §9.3.2 definisce `HEAD` come `GET` senza corpo: stesso status, stessi header. Escluderlo faceva divergere i due — il `GET` rispondeva 301 mentre l'`HEAD` serviva la risorsa da cui si stava redirezionando, così cache, reverse proxy e crawler non vedevano mai il redirect. Un `HEAD` redirezionato **incrementa** il contatore: quella regola è stata usata.

## Test

```bash
npx jest --config=tests/jest.config.js tests/unit/urlRedirect
```

## File

| File | Ruolo |
|---|---|
| `main.js` | ciclo di vita, middleware, oggetto condiviso |
| `lib/redirectMatcher.js` | motore di match + `followRedirects()` |
| `lib/configValidator.js` | validazione regole e `custom`, `explainInert()` |
| `lib/hitCounter.js` | contatori, unico writer di `redirectHitCount.json5` |
