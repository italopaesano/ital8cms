# Plugin exampleComplete

Plugin di riferimento che dimostra **tutte** le funzionalità del sistema plugin di ital8cms.

## Struttura

```
exampleComplete/
├── main.js                     # Logica del plugin (required)
├── pluginConfig.default.json5  # Configurazione di partenza (required)
├── pluginDescription.json5     # Metadati, con `usesDataFolder: true` (required)
├── README.md                   # Questa documentazione
└── webPages/                   # ⭐ STRONGLY RECOMMENDED per template EJS
    ├── demo.ejs               # Pagina demo
    └── style.css              # Stili
```

La cartella del plugin contiene **solo codice**. Ciò che nasce sul posto — la configurazione
viva, `settings.json` — sta in `/data/exampleComplete/`, e il percorso lo dà
`core/pluginDataFolder.js`: è la prima cosa da copiare per un plugin nuovo.

**Nota:** La directory `webPages/` è una **convenzione fortemente raccomandata** per organizzare i template EJS nei plugin che servono pagine HTML. Fornisce:
- ✅ **Organizzazione chiara** - Separazione tra logica e presentazione
- ✅ **Consistenza** - Segue il pattern usato in `adminUsers`
- ✅ **Manutenibilità** - Facile localizzare i template
- ✅ **Scalabilità** - Struttura migliore man mano che il plugin cresce

## Funzionalità Dimostrate

### 1. Ciclo di Vita

- `loadPlugin()` - Inizializzazione ad ogni avvio
- `installPlugin()` - Prima installazione
- `upgradePlugin()` - Aggiornamenti versione
- `uninstallPlugin()` - Cosa toglierebbe un plugin che ha lasciato qualcosa fuori dalle sue cartelle (oggi il CMS non la chiama)

### 2. Route API

| Metodo | Path | Accesso | Descrizione |
|--------|------|---------|-------------|
| GET | `/demo` | pubblico | Pagina HTML demo |
| GET | `/info` | pubblico | Info plugin (JSON) |
| GET | `/search` | pubblico | Query parameters |
| POST | `/increment` | pubblico | Body JSON (`amount` intero, altrimenti 400) |
| POST | `/create` | pubblico | Validazione |
| GET | `/protected` | utente autenticato | Il controllo lo fa il core, da `access` |
| GET | `/style.css` | pubblico | File statico |

Il campo `access` è **obbligatorio**: una rotta che non lo dichiara non viene
registrata (warning al boot).

I POST richiedono il token CSRF (plugin `csrfProtection`): `demo.ejs` mostra come
passarlo da una pagina che non usa i partial del tema. Senza token la risposta è 403.

### 3. Page Hooks

- **head** - CSS inline
- **header** - Banner (se showBanner=true)
- **script** - JavaScript client

### 4. Middleware

- Header `X-Plugin-Example`
- Logging richieste
- `getMiddlewareToAdd()` restituisce un array di **funzioni** Koa, non di oggetti `{ func }`

### 5. Object Sharing

- `getObjectToShareToOthersPlugin()` - Espone API
- `setSharedObject()` - Riceve da altri plugin
- `getObjectToShareToWebPages()` - Dati per template

### 6. Data dir scrivibili (`getWritablePaths`)

- `getWritablePaths(pluginSys, pathPluginFolder)` - Dichiara le directory senza le
  quali il plugin non ha senso che parta (qui `/data/exampleComplete/`).
- Al boot `pluginSys` la sonda con una scrittura effettiva (crea la dir + write/
  delete di un file temporaneo) e la **pre-crea**; se non è scrivibile, il plugin
  è saltato in modo **graceful** con un box `[STORAGE]` e il boot prosegue (un
  essenziale resta fatale). Vedi `core/storageWritabilityCheck.js`.
- Da implementare **solo** se scrivere è indispensabile: per tutti gli altri il core
  si limita ad avvisare se `/data` non è scrivibile. Il path va risolto **offline**, con
  `getPluginDataFolder(pathPluginFolder)` (gira prima di `loadPlugin` e nel wizard), e le
  scritture a runtime devono essere **fail-soft** (atomiche + try/catch, mai
  lanciare). Riferimento reale: plugin `analytics`.

## Attivazione

1. In `/data/exampleComplete/pluginConfig.json5` imposta `"active": 1`
2. Riavvia il server
3. Visita `/api/exampleComplete/demo`

## Note

Il plugin è disattivato di default (`"active": 0`) per non interferire con l'applicazione. Attivalo solo per studio/riferimento.
