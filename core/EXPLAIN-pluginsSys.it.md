<!-- ital8doc v1-1 · tipo: EXPLAIN · lang: it · rev: 1 · ref -->
> 🌐 Italian reference edition (always up to date). English `EXPLAIN-pluginsSys.md` is a stub until release.
# Sistema Plugin - pluginSys.js

## Panoramica

Il sistema plugin (`core/pluginSys.js`) è il cuore di ital8cms. Gestisce il caricamento, l'inizializzazione e la comunicazione tra i plugin.

**Per creare un plugin**: vedere `/plugins/EXPLAIN.md` e `/plugins/exampleComplete/`

---

## Dove un plugin tiene i suoi file

`plugins/<nome>/` contiene **solo codice**, identico a quello del repository. Tutto ciò che
nasce o cambia sul posto — configurazioni vive, log, contatori, copie di sicurezza — sta in
**`/data/<nome>/`**. Il plugin lo dichiara in `pluginDescription.json5`:

```json5
"usesDataFolder": true,
```

e chiede il percorso al core, invece di comporlo:

```js
const getPluginDataFolder = require('../../core/pluginDataFolder');

const dataFolder = getPluginDataFolder(__dirname);       // o pathPluginFolder: è lo stesso
const config = loadJson5(path.join(dataFolder, 'pluginConfig.json5'));
```

Tre cose da sapere:

- **`__dirname` e `pathPluginFolder` restano la cartella del codice.** Lì si leggono i
  template, i `.default.json5`, `webPages/`; lì non si scrive mai.
- **Il percorso può essere quello vecchio.** Un plugin vive dove sta il suo
  `pluginConfig.json5` vivo: se lo spostamento in `/data` non è ancora avvenuto o non è
  riuscito, la funzione risponde `plugins/<nome>/` e il plugin funziona da lì.
- **I file di un altro plugin non si aprono.** Li offre il proprietario: `core/configStore.js`
  per le configurazioni, funzioni del suo oggetto condiviso per il resto.

Un plugin **senza** il flag continua a funzionare nel vecchio modo, con un avviso al boot;
dalla 1.0 non verrà caricato. Quando lo adotta, il CMS sposta da sé configurazioni e
`backups/`; **gli altri suoi dati li sposta lui**, in `upgradePlugin()`: il core non può
sapere quali sono. Regole complete e motivi:
[`docs/decisions/plugin-data-folder.it.md`](../docs/decisions/plugin-data-folder.it.md).

---

## Funzionalità Disponibili per i Plugin

Ogni plugin può esportare le seguenti funzioni in `main.js`:

### Funzioni del Ciclo di Vita
- `loadPlugin(pluginSys, pathPluginFolder)` - Chiamata ad ogni avvio
- `installPlugin(pluginSys, pathPluginFolder)` - Prima installazione
- `upgradePlugin(pluginSys, pathPluginFolder, oldVersion, newVersion)` - Aggiornamento versione
- `uninstallPlugin(pluginSys, pathPluginFolder)` - Disinstallazione

### Funzioni di Estensione
- `getRouteArray()` - Definisce route API (chiamata una volta, senza argomenti)
- `getHooksPage()` - Restituisce una `Map` sezione → funzione che produce l'HTML (chiamata una volta, senza argomenti)
- `getMiddlewareToAdd(app)` - Restituisce un array di **funzioni** middleware Koa
- `getWritablePaths(pluginSys, pathPluginFolder)` - Per un plugin che senza scrivere non ha senso che parta: dichiara le cartelle indispensabili → `Array<{ path, purpose }>`. (Per tutti gli altri il core si limita ad avvisare al boot se `/data` non è scrivibile.) Consumata da `core/storageWritabilityCheck.js` in due contesti, entrambi con la stessa sonda effettiva (crea la dir + write/delete di un file temporaneo, che pre-crea anche le dir mancanti): (1) **gate di caricamento** (`assertPluginWritableOrThrow`, chiamato da `pluginSys` durante il caricamento di **ogni** plugin, **prima** di `installPlugin`/`loadPlugin`) — **GRACEFUL**: dir non scrivibile → box `[STORAGE]` "NON caricato" + `throw` → il catch graceful marca il plugin `incomplete`, lo rimuove dagli attivi e **non** persiste `isInstalled` a 1; il plugin è **saltato** ma il boot **prosegue** (un essenziale non caricato resta fatale via `#enforceEssentialPlugins`). Copre sia la prima installazione sia i plugin già installati la cui dir regredisce a non scrivibile (nessun preflight fatale separato). (2) **advisory wizard/offline** (`adviseWritabilityForPluginsDir`, in `scripts/init.js`) — NON bloccante, introspeziona i plugin senza caricarli, solo avviso precoce (il contesto del wizard può differire da quello del servizio a runtime). Opzionale; poiché il gate gira prima di `loadPlugin` (e il wizard non carica affatto i plugin), il metodo deve saper risolvere i path da solo, con `getPluginDataFolder(pathPluginFolder)` (vedi `analytics`).

### Funzioni di Condivisione
- `getObjectToShareToOthersPlugin(forPlugin, pluginSys, pathPluginFolder)` - Espone oggetti ad altri plugin
- `setSharedObject(fromPlugin, sharedObject)` - Riceve oggetti da altri plugin
- `getObjectToShareToWebPages(pluginSys, pathPluginFolder)` - Espone oggetti ai template EJS (sintassi locale)
- `getGlobalFunctionsForTemplates()` - Espone funzioni ai template EJS (sintassi globale - richiede whitelist)

---

## 1. getRouteArray()

Restituisce un Array di route che verranno registrate sotto `/api/{pluginName}/`.

### Struttura

```js
function getRouteArray() {
  return [
    {
      method: 'GET',      // MAIUSCOLO: 'GET', 'POST', 'PUT', 'DEL', 'ALL'
      path: '/endpoint',  // URL: /api/{pluginName}/endpoint
      access: { requiresAuth: false, allowedRoles: [] }, // obbligatorio
      handler: async (ctx) => {
        ctx.body = { message: 'Hello' };
      }
    }
  ];
}
```

Tutti e quattro i campi sono obbligatori. Una rotta con `method` minuscolo, con
`func` al posto di `handler` o senza `access` **non viene registrata**: il boot
prosegue e stampa un warning che la nomina.

| `access` | Chi può chiamarla |
|---|---|
| `{ requiresAuth: false, allowedRoles: [] }` | tutti |
| `{ requiresAuth: true, allowedRoles: [] }` | chi ha fatto il login |
| `{ requiresAuth: true, allowedRoles: [0, 1] }` | solo quei ruoli |

La funzione è chiamata **senza argomenti**: se un handler ha bisogno di
`pluginSys`, salvalo in una variabile del modulo dentro `loadPlugin()`.

### Esempio Completo

```js
function getRouteArray() {
  return [
    // GET - Servire file statici
    {
      method: 'GET',
      path: '/css/bootstrap.min.css',
      access: { requiresAuth: false, allowedRoles: [] },
      handler: async (ctx) => {
        const cssPath = path.join(__dirname, '..', '..', 'node_modules', 'bootstrap', 'dist', 'css', 'bootstrap.min.css');
        ctx.body = fs.createReadStream(cssPath);
        ctx.set('Content-Type', 'text/css');
      }
    },
    // GET - Ritornare JSON
    {
      method: 'GET',
      path: '/info',
      access: { requiresAuth: false, allowedRoles: [] },
      handler: async (ctx) => {
        ctx.body = { name: 'myPlugin', version: '1.0.0' };
      }
    },
    // GET - Query parameters
    {
      method: 'GET',
      path: '/search',
      access: { requiresAuth: false, allowedRoles: [] },
      handler: async (ctx) => {
        const query = ctx.query.q || '';
        ctx.body = { results: [], query };
      }
    },
    // POST - Body JSON (richiede il token CSRF, vedi plugin csrfProtection)
    {
      method: 'POST',
      path: '/create',
      access: { requiresAuth: true, allowedRoles: [0, 1] },
      handler: async (ctx) => {
        const data = ctx.request.body;
        // Validazione
        if (!data.name) {
          ctx.status = 400;
          ctx.body = { error: 'Name required' };
          return;
        }
        ctx.body = { success: true, id: 123 };
      }
    },
    // Route protetta: il 401 agli anonimi lo dà il core, prima dell'handler
    {
      method: 'GET',
      path: '/protected',
      access: { requiresAuth: true, allowedRoles: [] },
      handler: async (ctx) => {
        ctx.body = { username: ctx.session.user.username };
      }
    }
  ];
}
```

---

## 2. getHooksPage()

Inietta contenuti HTML nelle sezioni delle pagine. È chiamata **una volta al
caricamento, senza argomenti**, e restituisce una `Map`: a ogni rendering viene
eseguita la funzione associata alla sezione, che riceve `passData`.

### Sezioni Disponibili
- `head` - Dentro `<head>` (CSS, meta tags)
- `header` - Dopo apertura `<body>` (banner, notifiche)
- `nav` - Nella navigazione
- `body` - Nel contenuto principale
- `main` - Nell'area principale
- `aside` - Nella barra laterale
- `footer` - Prima della chiusura (footer content)
- `script` - Prima di `</body>` (JavaScript)

### Struttura

```js
const escapeHtml = require('../../core/escapeHtml');
const { sessionUser } = require('../../core/isAuthenticated');

function getHooksPage() {
  const hookMap = new Map();

  hookMap.set('head', (passData) =>
    `<link rel="stylesheet" href="/${passData.apiPrefix}/myPlugin/style.css">`
  );

  hookMap.set('script', (passData) =>
    `<script src="/${passData.apiPrefix}/myPlugin/script.js"></script>`
  );

  hookMap.set('header', (passData) => {
    const user = sessionUser(passData.ctx);
    return user ? `<div class="alert">Benvenuto ${escapeHtml(user.username)}</div>` : '';
  });

  return hookMap;
}
```

Qualunque altro valore di ritorno (per esempio una stringa HTML) viene **scartato
con un warning** al boot. Chi non ha hook da offrire restituisce una `Map` vuota.

L'HTML restituito finisce in pagina così com'è: i dati variabili vanno passati da
`escapeHtml`.

---

## 3. getMiddlewareToAdd()

Aggiunge middleware Koa che verranno eseguiti per ogni richiesta.

### Struttura

```js
function getMiddlewareToAdd() {
  return [
    async (ctx, next) => {
      // Esegui prima del handler
      const start = Date.now();

      await next();  // Continua al prossimo middleware/handler

      // Esegui dopo il handler
      ctx.set('X-Response-Time', `${Date.now() - start}ms`);
    }
  ];
}
```

> ⚠️ Gli elementi sono **funzioni**, non oggetti `{ func }`: `index.js` li passa
> direttamente ad `app.use()`, che su qualsiasi altra cosa lancia
> `middleware must be a function!` e **impedisce l'avvio dell'intero CMS**.

### Esempio Completo

```js
function getMiddlewareToAdd() {
  return [
    // Logging richieste
    async (ctx, next) => {
      const start = Date.now();
      await next();
      const ms = Date.now() - start;
      console.log(`${ctx.method} ${ctx.url} - ${ms}ms`);
    },
    // Header personalizzati
    async (ctx, next) => {
      ctx.set('X-My-Plugin', 'active');
      await next();
    }
  ];
}
```

Per limitare le richieste esiste già il plugin `rateLimiter`.

---

## 4. Object Sharing tra Plugin

Permette ai plugin di condividere oggetti, funzioni e dati.

### getObjectToShareToOthersPlugin()

Definisce cosa condividere con gli altri plugin.

```js
// In dbApi plugin
function getObjectToShareToOthersPlugin(forPlugin, pluginSys, pathPluginFolder) {
  // Condivisione selettiva basata sul plugin richiedente
  if (forPlugin === 'admin') {
    // Admin riceve accesso completo
    return {
      db: this.db,
      query: this.query,
      exec: this.exec,
      adminFunctions: this.adminFunctions
    };
  }

  // Altri plugin ricevono accesso limitato
  return {
    db: this.db,
    query: this.query
  };
}
```

### setSharedObject()

Riceve oggetti condivisi da altri plugin.

```js
// In adminUsers plugin
let dbApi = null;

function setSharedObject(fromPlugin, sharedObject) {
  if (fromPlugin === 'dbApi') {
    dbApi = sharedObject;
    // Ora posso usare dbApi.db, dbApi.query, etc.
  }
}

async function loadPlugin(pluginSys, pathPluginFolder) {
  // Uso l'oggetto condiviso
  const users = dbApi.db.prepare('SELECT * FROM users').all();
}
```

### Flusso di Condivisione

```
Plugin A                              Plugin B
─────────                             ─────────

getObjectToShareToOthersPlugin('B')
    │
    └──────────────────────────────► setSharedObject('A', object)
                                          │
                                          ▼
                                      this.aData = object
```

### Codice in pluginSys.js

```js
// Per ogni coppia di plugin (A, B) dove A != B:
this.#activePlugins.forEach((pluginA, nomePluginA) => {
  if (pluginA.getObjectToShareToOthersPlugin) {
    this.#activePlugins.forEach((pluginB, nomePluginB) => {
      if (nomePluginA !== nomePluginB) {
        if (pluginB.setSharedObject) {
          const sharedObject = pluginA.getObjectToShareToOthersPlugin(nomePluginB);
          pluginB.setSharedObject(nomePluginA, sharedObject);
        }
      }
    });
  }
});
```

---

## 5. getObjectToShareToWebPages()

Espone dati ai template EJS tramite `passData.plugin.{pluginName}`.

```js
function getObjectToShareToWebPages(pluginSys, pathPluginFolder) {
  return {
    db: this.webDb,
    config: this.publicConfig,
    helpers: {
      formatDate: (date) => date.toLocaleDateString('it-IT'),
      truncate: (str, len) => str.length > len ? str.slice(0, len) + '...' : str
    }
  };
}
```

### Uso nei Template EJS

```ejs
<%
  const dbApi = passData.plugin.dbApi;
  const items = dbApi.db.prepare('SELECT * FROM items').all();
%>

<ul>
<% items.forEach(item => { %>
  <li><%= passData.plugin.myPlugin.helpers.truncate(item.name, 50) %></li>
<% }); %>
</ul>
```

---

## 6. getGlobalFunctionsForTemplates()

**NUOVO STANDARD (2026-01-04)**: Espone funzioni candidate per l'uso globale nei template EJS.

### Differenza tra Local e Global

#### LOCAL (getObjectToShareToWebPages)
```js
// Disponibile sempre come passData.plugin.{pluginName}.{function}
getObjectToShareToWebPages() {
  return {
    __: this.translate.bind(this),
    getCurrentLang: (ctx) => ctx?.state?.lang,
    getSupportedLangs: () => [...this.supportedLangs],
    getConfig: () => ({ ...this.config })
  };
}
```

```ejs
<!-- Sintassi locale (sempre disponibile) -->
<%- passData.plugin.simpleI18n.__(translations, passData.ctx) %>
<%- passData.plugin.simpleI18n.getCurrentLang(passData.ctx) %>
```

#### GLOBAL (getGlobalFunctionsForTemplates)
```js
// Candidati per uso globale (richiedono autorizzazione whitelist)
getGlobalFunctionsForTemplates() {
  return {
    __: this.translate.bind(this)  // SOLO funzioni destinate all'uso globale
  };
}
```

```ejs
<!-- Sintassi globale (se autorizzata in whitelist) -->
<%- __(translations, passData.ctx) %>
```

### Sistema di Whitelist

Le funzioni globali DEVONO essere autorizzate in `ital8Config.json5`:

```json5
{
  "globalFunctionsWhitelist": {
    "__": {
      "plugin": "simpleI18n",
      "description": "Translation function for internationalization",
      "required": true  // true = crash startup, false = fallback
    }
  }
}
```

**Attributi whitelist:**
- `plugin` (obbligatorio) - Plugin che fornisce la funzione
- `description` (opzionale) - Documentazione
- `required` (obbligatorio) - Comportamento se plugin mancante:
  - `true` → **CRASH STARTUP** (fail-fast)
  - `false` → **CREA FALLBACK** (graceful degradation)

### Flusso di Registrazione

```
1. pluginSys.getGlobalFunctions() legge whitelist da ital8Config.json5
                    ↓
2. Per ogni funzione in whitelist:
   - Verifica se plugin è attivo
   - Chiama plugin.getGlobalFunctionsForTemplates()
   - Verifica se funzione esiste nell'oggetto ritornato
                    ↓
3. Registra funzione se tutti i controlli passano
                    ↓
4. Ritorna oggetto con funzioni globali per EJS
```

### Sicurezza

- ✅ **Whitelist enforcement**: Solo funzioni autorizzate vengono registrate
- ✅ **Fail-fast mode**: Funzioni required mancanti = crash startup
- ✅ **Fallback mode**: Funzioni optional mancanti = funzione fallback creata
- ✅ **Warning chiari**: Implementazioni mancanti o errori di configurazione vengono loggati

### Esempio Completo: simpleI18n

```js
// plugins/simpleI18n/main.js
module.exports = {
  // ... altre funzioni ...

  // Funzioni LOCALI (sempre disponibili)
  getObjectToShareToWebPages() {
    return {
      __: this.translate.bind(this),
      getCurrentLang: (ctx) => ctx?.state?.lang || this.config.defaultLang,
      getSupportedLangs: () => [...this.config.supportedLangs],
      getConfig: () => ({ ...this.config })
    };
  },

  // Funzioni GLOBALI (richiedono whitelist)
  getGlobalFunctionsForTemplates() {
    return {
      __: this.translate.bind(this)  // Solo __ è destinata all'uso globale
    };
  },

  translate(translationObj, ctx = null) {
    const currentLang = ctx?.state?.lang || this.config.defaultLang;
    return translationObj[currentLang] || translationObj[this.config.defaultLang];
  }
};
```

### Uso nei Template

```ejs
<!-- SINTASSI GLOBALE (comoda per funzioni comuni) -->
<h1><%- __({ it: "Benvenuto", en: "Welcome" }, passData.ctx) %></h1>

<!-- SINTASSI LOCALE (sempre disponibile, più verbosa) -->
<p><%- passData.plugin.simpleI18n.__({ it: "Ciao", en: "Hello" }, passData.ctx) %></p>
<p>Lingua: <%= passData.plugin.simpleI18n.getCurrentLang(passData.ctx) %></p>
```

### Note Importanti

- ✅ **Entrambe le sintassi funzionano sempre**: Globale è comoda, locale è sempre disponibile
- ✅ **Backward compatibility garantita**: Codice esistente continua a funzionare
- ✅ **Separazione chiara**: getObjectToShareToWebPages = locale, getGlobalFunctionsForTemplates = globale
- ✅ **Security first**: Whitelist previene iniezioni non autorizzate di funzioni globali

---

## 7. Ciclo di Vita Plugin

> **Esecuzione asincrona (hardening boot, punto 2).** I hook di lifecycle
> `loadPlugin()` / `installPlugin()` / `upgradePlugin()` possono essere `async` e
> il framework li **attende (`await`)** durante l'avvio. Conseguenze per chi scrive
> un plugin:
> - il caricamento è **sequenziale e in ordine di dipendenza**: quando il tuo
>   `loadPlugin()` viene eseguito, i plugin da cui dipendi sono già caricati e i
>   loro oggetti condivisi sono disponibili (`pluginSys.getSharedObject(...)`);
> - se il tuo hook **lancia o rigetta**, l'avvio si interrompe in modo pulito con
>   `[BOOT] Avvio fallito: ...` ed exit 1 (errore **fatale al boot**, non più un
>   `unhandledRejection` silenzioso): per i problemi non recuperabili, fallisci
>   presto e con un messaggio chiaro;
> - meccanica interna: il caricamento non avviene più nel **costruttore** di
>   `pluginSys` ma nel metodo **`async initialize()`**, awaitato da `index.js`
>   (`const pluginSys = new (...)(ital8Conf); await pluginSys.initialize();`).

### loadPlugin()

Chiamata **ogni volta** che il server si avvia. Inizializza il plugin.

```js
async function loadPlugin(pluginSys, pathPluginFolder) {
  // Carica configurazione: il file vivo sta in /data/myPlugin/
  this.config = loadJson5(path.join(getPluginDataFolder(pathPluginFolder), 'pluginConfig.json5'));

  // Inizializza variabili
  this.counter = 0;
  this.loadedAt = new Date();

  // Connetti a servizi. ⚠ dbApi pretende il nome del chiamante (il suo spazio
  // dati È l'identità di chi lo chiede) e restituisce una connessione ASINCRONA.
  const dbApi = pluginSys.getSharedObject('dbApi', 'myPlugin');
  if (dbApi) this.db = await dbApi.openPluginSpace();

  console.log('MyPlugin loaded!');
}
```

### installPlugin()

Chiamata alla **transizione `isInstalled` non-1 → 1**: codice appena copiato o installato dal pannello, dipendenze appena risolte che portano il plugin a `installed`. Esegue il setup iniziale. **Può girare di nuovo** — dopo un `reset`, o una reinstallazione che riusa i dati — quindi crea ciò che manca e non sostituisce ciò che trova. A farla girare è sempre il boot: chi installa scarica il codice e non scrive `isInstalled`. Vedi *Stati dei plugin e boot graceful* sotto per come lo stato e `isInstalled` sono calcolati e persistiti (Variante 1).

> **Deps npm dei plugin self-contained (alla stessa transizione).** Se il plugin porta un proprio `package.json` (plugin *self-contained*, con `node_modules` locale — vedi [`docs/self-update.it.md`](../docs/self-update.it.md)), alla transizione d'installazione `pluginSys` esegue `npm install` **dentro la cartella del plugin** (`core/installPluginNpmDeps.js`) **prima** di `require(main.js)`, così le dipendenze locali sono risolvibili anche se `main.js` le richiede al top-level. È best-effort (un fallimento non blocca il boot: `loadPlugin` resta l'arbitro → plugin `incomplete` come sempre) e gira **una sola volta** (ai boot successivi, con `isInstalled: 1`, è saltata). Copre il caso "plugin self-contained attivato dopo l'`npm install` iniziale", che altrimenti resterebbe `incomplete` fino a un `npm run deps-sync` manuale. No-op sui plugin *legacy* (senza `package.json`, che dichiarano `nodeModuleDependency`).

```js
async function installPlugin(pluginSys, pathPluginFolder) {
  const dbApi = pluginSys.getSharedObject('dbApi', 'myPlugin');
  const db = await dbApi.openPluginSpace();

  // Crea tabelle
  db.exec(`
    CREATE TABLE IF NOT EXISTS my_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Inserisci dati iniziali
  db.prepare('INSERT INTO my_items (name) VALUES (?)').run('Default Item');

  console.log('MyPlugin installed!');

  // NB: non serve scrivere isInstalled a mano — il boot lo persiste a 1 nel
  // pluginConfig.json5 vivo via setJson5Key (vedi "Stati dei plugin" sotto).
}
```

### upgradePlugin()

Chiamata quando la `version` in `pluginDescription.json5` (versione del **codice**,
read-only) è maggiore della `version` nel `pluginConfig.json5` **vivo** — che
significa *"ultima versione per cui l'upgrade è già stato eseguito"*, non la
versione corrente. È uno stato runtime, come `isInstalled`: sta nel vivo
(git-ignored), **mai** nel `.default`.

Tre regole del ciclo:

- **La prima installazione NON è un upgrade.** Lì gira `installPlugin()`; qui si
  registra soltanto la versione di partenza, senza invocare l'hook. « Prima » vuol dire
  **senza una versione registrata**: chi si reinstalla sui dati di una versione vecchia
  passa da `installPlugin()` **e poi** da `upgradePlugin()`.
- **La `version` si persiste solo a esito riuscito** (via `setJson5Key`, chirurgico:
  una chiave, commenti e formattazione intatti). Se `upgradePlugin()` lancia, la
  versione resta indietro e l'upgrade viene ritentato al boot successivo — il
  `throw` finisce nel catch graceful e marca il plugin `incomplete`.
- **Scrivi hook idempotenti comunque.** Un upgrade può essere ritentato dopo un
  fallimento parziale.

> ⚠️ Fino alla v2.66.0 la `version` non veniva **mai** persistita (il codice lo
> dichiarava esplicitamente): `oldVersion` valeva quindi sempre `'0.0.0'` e
> `upgradePlugin()` girava **a ogni boot** invece che agli aggiornamenti. Il difetto
> è passato inosservato perché tutte le implementazioni esistenti erano stub vuoti.
> Se hai un plugin con un `upgradePlugin()` reale scritto prima, verificane
> l'idempotenza.

```js
async function upgradePlugin(pluginSys, pathPluginFolder, oldVersion, newVersion) {
  const dbApi = pluginSys.getSharedObject('dbApi', 'myPlugin');
  // Per lo SCHEMA delle tabelle preferisci le migrazioni dichiarate:
  //   await dbApi.applySchemaMigrations()
  const db = await dbApi.openPluginSpace();

  // Migrazione da 1.0.0 a 1.1.0
  if (oldVersion === '1.0.0' && newVersion === '1.1.0') {
    db.exec('ALTER TABLE my_items ADD COLUMN description TEXT');
  }

  // Migrazione da 1.1.0 a 2.0.0
  if (oldVersion === '1.1.0' && newVersion === '2.0.0') {
    db.exec('CREATE INDEX idx_items_name ON my_items(name)');
  }

  console.log(`MyPlugin upgraded: ${oldVersion} → ${newVersion}`);

  // La `version` nel pluginConfig.json5 vivo viene aggiornata da pluginSys
  // SOLO se questa funzione termina senza lanciare.
}
```

### uninstallPlugin()

Per ciò che il plugin ha lasciato **fuori** dalle sue due cartelle, per esempio una
registrazione presso un servizio esterno. I dati di chi lo usa non si cancellano mai da qui.

> ⚠️ **Oggi il CMS non la chiama.** `npm run cli -- uninstall <plugin>` lavora a CMS fermo,
> quando nessun plugin è caricato: toglie il codice, e i dati restano in `/data/<plugin>/`
> finché qualcuno non usa `purge`
> ([`docs/cli-control-plane.it.md`](../docs/cli-control-plane.it.md)).

```js
async function uninstallPlugin(pluginSys, pathPluginFolder) {
  await servizioEsterno.rimuoviWebhook();
}
```

### `shutdownPlugin()` — la chiusura ordinata *(v3.69.0)*

L'opposto esatto di `loadPlugin()`, e l'ultima funzione arrivata nel contratto.

```js
async function shutdownPlugin(pluginSys, pathPluginFolder, { reason }) {
  // `reason` è il segnale o il motivo: 'SIGTERM', 'SIGINT', 'fatal-error', …
  await flushDeiDatiInSospeso();
  await chiudiLeConnessioni();
}
```

**Chi la chiama, e quando.** `pluginSys.shutdownPlugins()`, invocata da
`gracefulShutdown()` di `index.js` quando i server HTTP non accettano più nulla e le
richieste **in lavorazione** sono finite, e **prima** di uscire: così nessuna può
scrivere mentre i plugin salvano. Vale anche per il **respawn**: l'istanza nuova parte
subito dopo, e senza l'attesa troverebbe file scritti a metà.

Una risposta che si sta solo **spedendo** non conta: la sua pagina ha già fatto tutto.
Fino alla v4.0.4 si aspettava anche quella, e uno scaricamento lento faceva scadere il
tempo: il processo usciva senza chiamare questa funzione.

**L'ordine è l'inverso del caricamento.** `#activePlugins` è una `Map`, che
conserva l'ordine di inserimento, e l'inserimento segue l'ordine risolto da
`pluginLoadOrder` — dove una dipendenza carica sempre prima del suo dipendente.
Invertirlo significa che un plugin si chiude mentre ciò di cui ha bisogno è ancora
aperto: un consumatore di `dbApi` fa la sua ultima scrittura prima che `dbApi`
chiuda le connessioni.

**Il limite di tempo.** `shutdownTimeout`, **complessivo**: un numero solo per l'intera
chiusura, al più metà per le richieste in lavorazione e il resto per i plugin. Allo scadere si procede, con un
avviso che **nomina** chi non ha fatto in tempo — un plugin appeso non deve
impedire lo spegnimento, perché un servizio che non risponde al segnale viene
**ucciso** dal supervisore, cioè proprio l'interruzione brutale che tutto questo
evita.

**Fail-soft.** Un plugin che lancia non ferma gli altri: in chiusura il danno
peggiore è fermarsi a metà dell'elenco, lasciando gli altri con i dati non salvati.

> ⚠️ **Perché questa funzione non esisteva, e perché il non averla funzionava per
> caso.** Fino alla v3.69.0 il contratto aveva solo `loadPlugin`, `installPlugin`,
> `upgradePlugin` e `uninstallPlugin`. Chiunque avesse qualcosa da salvare allo
> spegnimento se lo montava da sé su `process.on('SIGTERM')` — sei sottosistemi,
> indipendentemente, con lo stesso gesto — mentre `gracefulShutdown()` chiamava
> `process.exit()` senza saperlo.
>
> Reggeva perché tutti e sei scrivevano in modo **sincrono** (`writeFileSync`,
> `appendFileSync`), e un handler sincrono gira tutto d'un fiato prima che il
> processo possa uscire. Ma scrivere in modo sincrono è proprio ciò che un plugin
> **non** dovrebbe fare quando parla con un database di rete: il primo che ha fatto
> la cosa giusta — `dbApi`, con un handler `async` — ha scoperto che il CMS non lo
> sosteneva, e la sua attesa veniva troncata.
>
> **Presidiato da un censimento** in `tests/unit/pluginSys.test.js`: un plugin nuovo
> che si registri da sé su un segnale diventa rosso, col file e la riga. Quattro
> plugin restano esentati **con la ragione scritta** — è la fase 2 (`TODO.md` §8),
> che li porta ad async dentro `shutdownPlugin`.

---

## 8. Sistema di Validazione Dipendenze

### Dipendenze Plugin

In `pluginConfig.default.json5`:

```json
{
  "dependency": {
    "dbApi": "^1.0.0",
    "adminUsers": "^1.0.0"
  }
}
```

Il sistema verifica:
- Il plugin dipendenza esiste ed è attivo
- La versione soddisfa il requisito semver

### Dipendenze npm (nodeModuleDependency)

```json
{
  "nodeModuleDependency": {
    "bcryptjs": "^3.0.0",
    "semver": "^7.0.0"
  }
}
```

Il sistema verifica:
- Il modulo npm è installato
- La versione soddisfa il requisito semver

Se mancano dipendenze, il plugin **non viene caricato** e viene mostrato un warning con il comando npm da eseguire:

```
WARN: Plugin "myPlugin" - dipendenze npm mancanti:
      - bcryptjs (required: ^3.0.0)
      Esegui: npm install bcryptjs@^3.0.0
```

### Rilevamento Dipendenze Circolari

Il sistema rileva automaticamente cicli come `A → B → C → A` e li segnala:

```
ERROR: Dipendenza circolare rilevata: pluginA → pluginB → pluginC → pluginA
```

---

## 9. Ordine di Caricamento

L'ordine nasce da **un solo ordinamento topologico** (`core/pluginLoadOrder.js`,
modulo puro): fra i plugin **pronti** in quel momento — cioè con tutte le
dipendenze già caricate — si sceglie sempre quello di **weight** minore, e a
parità il primo in **alfabetico**.

1. **Dipendenze**: vincolo DURO — una dipendenza carica sempre prima del suo
   dipendente, qualunque peso abbia.
2. **Weight** crescente: decide fra tutti quelli che potrebbero caricare ora.
3. **Nome alfabetico**: a parità di peso.

```json5
// pluginConfig.json5
{
  "weight": -10   // Caricato prima (es. simpleI18n, che fornisce __() ai template)
}

{
  "weight": 10    // Caricato dopo
}
```

### Quando il peso non può essere onorato → box `[WEIGHT]`

Le due regole possono contraddirsi: il peso dice « presto », una dipendenza dice
« non prima di questo ». Vince la dipendenza — deve — ma la contraddizione viene
**riportata** al boot invece di restare muta:

```
[WEIGHT]   ⚠  1 plugin caricano DOPO plugin di peso maggiore:
[WEIGHT]      il loro weight non può essere onorato per via delle dipendenze.
[WEIGHT]
[WEIGHT]     • adminAccessControl (weight -5) carica in posizione 6
[WEIGHT]       vincolato da "adminUsers" (weight 0, posizione 5):
[WEIGHT]       una dipendenza carica sempre prima del suo dipendente.
[WEIGHT]       scavalcato da: admin(0), bootstrap(0), adminUsers(0)
```

Conta perché **l'ordine di caricamento è anche l'ordine dei middleware**: un peso
non onorato è un middleware montato più a valle di dove lo si voleva.

> **Storia.** Fino alla v3.14.0 l'ordine nasceva da due meccanismi cuciti insieme
> — un `sort` per `weight` sui soli plugin **senza** dipendenze, più una coda che
> accodava gli altri man mano che si risolvevano — e il secondo scavalcava il
> primo: qualunque plugin con un `dependency` finiva dopo **tutti** quelli senza.
> `adminAccessControl` dichiarava `-5` e caricava **22° su 22**: il suo peso non
> era poco efficace, era **inerte**. Con l'ordinamento unico carica **6°**, subito
> dopo la sua dipendenza.

---

## 10. Stati dei plugin e boot graceful (ciclo di vita config)

Dalla Fase 2 del *ciclo di vita config* ([`docs/decisions/config-lifecycle.it.md`](../docs/decisions/config-lifecycle.it.md)), `pluginSys.initialize()` non si limita a "caricare i plugin attivi": calcola a ogni boot uno **stato** per ciascun plugin e carica **solo** quelli pronti, senza mai bloccare l'avvio (boot **graceful**).

### Gli stati

| Stato | Significato | Caricato? |
|---|---|---|
| `available` | Nessun `pluginConfig.json5` vivo, né in `/data/<nome>/` né nella cartella del plugin: esiste su disco ma non è mai stato "preso in carico". | No |
| `disabled` | `active != 1` nel `pluginConfig.json5`. | No |
| `incomplete` | Preso in carico (`active: 1`) ma con **precondizioni mancanti**: dipendenza npm assente/incompatibile, dipendenza plugin assente/incompatibile/`incomplete`, ciclo, file divisi fra `plugins/` e `/data` (box `[RELOCATE]`), oppure `loadPlugin()` ha lanciato. | No |
| `installed` | Precondizioni soddisfatte → `loadPlugin()` eseguito con successo. | Sì |

Getter pubblici: `getPluginState(name)` → la stringa di stato; `getPluginStates()` → la mappa completa `{ name: state }`.

### `pluginStateResolver` (modulo puro)

La logica di calcolo degli stati vive in [`core/pluginStateResolver.js`](./pluginStateResolver.js), un modulo **puro** (nessun I/O, nessun side effect) → testabile in isolamento. Espone:

- **`checkNpmDeps(deps, resolveInstalledVersion)`** — verifica le `nodeModuleDependency` contro le versioni installate (la risoluzione della versione è **iniettata**: il modulo resta puro). Ritorna l'esito + l'elenco di mancanti/incompatibili.
- **`resolvePluginStates(candidates)`** — dati i candidati (con `active`, deps npm già valutate, deps plugin), risolve lo stato di ciascuno con una **cascata a punto fisso**: se A dipende da B e B è `incomplete`, A diventa `incomplete`; si itera finché lo stato non si stabilizza. Include il **rilevamento dei cicli** (un ciclo → tutti i suoi membri `incomplete`). Ogni `incomplete` porta una `reason` (`npm` / `dep-missing` / `dep-version` / `dep-incomplete` / `circular`; `two-places` la assegna `pluginSys`, vedi *Relazione con lo spostamento*).

### Boot graceful

Un fallimento di un plugin **non** interrompe l'avvio:
- il plugin che lancia / ha precondizioni mancanti è marcato `incomplete` e **saltato**;
- i suoi dipendenti cascata a `incomplete`;
- un box `[PLUGINS]` riepiloga a fine boot quali plugin non sono stati caricati e perché;
- il boot **completa sempre** e il server parte.

### `essentialPlugins` — l'eccezione fatale

Alcuni plugin sono **essenziali**: un sito con autenticazione / controllo accessi rotti non va servito. La lista vive in `ital8Config.json5 → essentialPlugins` (default: `adminUsers`, `adminAccessControl`, `admin`). Se un essenziale **non** raggiunge lo stato `installed`, il boot emette un box `[FATAL]` e fa `process.exit` — è esattamente il caso in cui NON vogliamo servire il sito (non graceful).

### `isInstalled` = "precondizioni soddisfatte" (Variante 1)

`isInstalled` **non** è una scelta dell'utente: è lo **stato runtime** "precondizioni soddisfatte", persistito nel `pluginConfig.json5` vivo dal boot (Variante 1, scelta dal maintainer). Meccanica:
- al boot, dopo aver calcolato lo stato, `pluginSys` scrive `isInstalled` nel vivo via [`core/setJson5Key.js`](./setJson5Key.js) (add-or-update preservando i commenti);
- `installPlugin()` è agganciato alla **transizione `isInstalled` non-1 → 1**: gira quando un plugin diventa `installed` per la prima volta (clone fresco) o dopo che dipendenze appena risolte lo portano a `installed`. Così la presenza/valore di `isInstalled` traccia anche il setup one-shot, **senza un flag separato**.

Il `*.default.json5` del descrittore **non** contiene `isInstalled` (è stato runtime): è scritto solo nel vivo, al boot.

### Relazione con lo spostamento in `/data`

Il primo passo del boot sui file dei plugin è `core/relocatePluginData.js`: porta in
`/data/<nome>/` quelli ancora in `plugins/<nome>/`, una volta sola. Se di una configurazione
esistono due copie diverse e nessuna si può scartare, quel plugin **non parte**
(`setBlockedPlugins`, stato `incomplete`) finché non si sceglie con
`npm run cli -- relocate <plugin> --keep data|plugin`: caricarlo da una delle due
vorrebbe dire perdere in silenzio l'altra. Se invece è l'intero spostamento a non
riuscire — disco pieno, sola lettura — nessun plugin si ferma: girano tutti dal posto
vecchio, con un avviso.

### Relazione con materializzazione e `schemaVersion`

Prima ancora di `initialize()`, il boot (`index.js`) **materializza** i `pluginConfig.json5` vivi mancanti dai rispettivi `.default` (`materializeMissingConfigs`), **rileva le migrazioni pendenti** dichiarate in `migrations/` (`migrationRunner`, box `[MIGRATE]`) e **riconcilia** gli eventuali drift di `schemaVersion` (`reconcileSchemaVersions`, merge additivo ricorsivo + box `[SCHEMA]`). Quindi, quando `initialize()` legge i config, questi esistono e sono strutturalmente allineati.

Due sfumature che contano:

- il merge è **ricorsivo** ma copre le sole **aggiunte** di chiavi; rinomine, rimozioni e cambi di valore sono competenza delle **migrazioni** del pacchetto;
- un plugin con una migrazione ancora da applicare è **escluso** dalla riconciliazione: se il merge ne allineasse `schemaVersion`, brucerebbe il trigger e la migrazione non partirebbe più.

Dettaglio completo nei decision record: [ciclo di vita](../docs/decisions/config-lifecycle.it.md) · [migrazione](../docs/decisions/config-migrations.it.md).

---

## 11. Sistema di Logging

Il plugin system usa il logger centralizzato (`core/logger.js`):

```js
const logger = require('./logger');

logger.debug('PluginSys', 'Dettaglio debug');
logger.info('PluginSys', 'Plugin caricato', { name: 'myPlugin' });
logger.warn('PluginSys', 'Attenzione', { issue: '...' });
logger.error('PluginSys', 'Errore critico', error);
```

### Livelli di Log

- `DEBUG` - Dettagli per sviluppo
- `INFO` - Informazioni generali
- `WARN` - Avvisi (dipendenze mancanti, etc.)
- `ERROR` - Errori critici

Configura il livello in `ital8Config.json5`:

```json
{
  "logLevel": "INFO"
}
```

O via variabile ambiente:

```bash
LOG_LEVEL=DEBUG npm start
```

---

## 12. Accesso al Plugin System

### Nei Plugin

```js
async function loadPlugin(pluginSys, pathPluginFolder) {
  // Ottieni oggetto condiviso da altro plugin.
  // ⚠ Il secondo argomento è opzionale per pluginSys, ma dbApi lo PRETENDE.
  const dbApi = pluginSys.getSharedObject('dbApi', 'myPlugin');

  // Accedi alla configurazione
  const apiPrefix = pluginSys.apiPrefix;
}
```

### Nei Template EJS

```ejs
<%
  // Accedi al plugin system
  const pluginSys = passData.pluginSys;

  // Chiama hook
  const headerContent = pluginSys.hookPage('header', passData);
%>

<%- headerContent %>
```

---

## 13. Esempio Plugin Completo

Vedi `/plugins/exampleComplete/` per un esempio completo che dimostra tutte le funzionalità:

- Tutte le funzioni del ciclo di vita
- Route API (GET, POST, validazione, auth)
- Page hooks
- Middleware
- Object sharing

Per attivarlo:
1. Modifica `data/exampleComplete/pluginConfig.json5`: `"active": 1`
2. Riavvia il server
3. Visita `http://localhost:3000/api/exampleComplete/demo`

---

## 14. Best Practices

### Sicurezza

```js
// Valida sempre l'input
if (!data.name || typeof data.name !== 'string') {
  ctx.status = 400;
  ctx.body = { error: 'Invalid name' };
  return;
}

// Usa prepared statements
// (dbApi è in fase embrionale: vedi plugins/dbApi/README.it.md)
const user = await db.get('SELECT * FROM users WHERE id = ?', [id]);

// Verifica autenticazione fuori da una rotta (nelle rotte basta `access`)
const { isAuthenticated } = require('../../core/isAuthenticated');
if (!isAuthenticated(ctx)) {
  ctx.status = 401;
  return;
}
```

### Performance

```js
// Inizializza le risorse pesanti in loadPlugin, una volta sola
let renderCard = null;

async function loadPlugin(pluginSys, pathPluginFolder) {
  const source = fs.readFileSync(path.join(pathPluginFolder, 'webPages', 'card.ejs'), 'utf8');
  renderCard = ejs.compile(source);
}

// Riusale nelle route
function getRouteArray() {
  return [{
    method: 'GET',
    path: '/card',
    access: { requiresAuth: false, allowedRoles: [] },
    handler: async (ctx) => {
      ctx.type = 'html';
      ctx.body = renderCard({ title: ctx.query.title || '' });
    }
  }];
}
```

### Gestione Errori

```js
{
  method: 'POST',
  path: '/create',
  access: { requiresAuth: true, allowedRoles: [0, 1] },
  handler: async (ctx) => {
    try {
      const item = await createItem(ctx.request.body.name);
      ctx.body = { success: true, id: item.id };
    } catch (error) {
      logger.error('MyPlugin', 'Errore creazione item', error);
      ctx.status = 500;
      ctx.body = { error: 'Internal server error' };
    }
  }
}
```

---

## Riferimenti

- **Diagramma di flusso (obsoleto, spunto)**: `../docs/archive/plugin-system-flowchart.it.md`
- **Documentazione API (obsoleto, spunto)**: `../docs/archive/api-documentation.it.md`
- **Sistema di logging (obsoleto, spunto)**: `../docs/archive/logging-system.it.md`
- **Test suite (obsoleto, spunto)**: `../docs/archive/test-suite.it.md`
- **Plugin di esempio**: `plugins/exampleComplete/`

---

**Versione**: 2.0.0
**Ultimo aggiornamento**: 2025-11-19
