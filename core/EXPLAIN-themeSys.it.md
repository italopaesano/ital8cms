<!-- ital8doc v1-1 · tipo: EXPLAIN · lang: it · rev: 1 · ref -->
> 🌐 Italian reference edition (always up to date). English `EXPLAIN-themeSys.md` is a stub until release.
# Sistema dei Temi - Documentazione Tecnica

**Versione:** 2.1.0
**Data:** 2025-12-06
**File Sorgente:** `core/themeSys.js`

---

## Indice

1. [Introduzione](#1-introduzione)
2. [Architettura del Sistema](#2-architettura-del-sistema)
3. [Flusso di Inizializzazione](#3-flusso-di-inizializzazione)
4. [Validazione Temi](#4-validazione-temi)
5. [Sistema Dipendenze](#5-sistema-dipendenze)
6. [Gestione Partials](#6-gestione-partials)
7. [Asset Management](#7-asset-management)
8. [Plugin Endpoint Customization](#8-plugin-endpoint-customization)
9. [API Reference](#9-api-reference)
10. [Integrazione con pluginSys](#10-integrazione-con-pluginsys)
11. [Esempi di Utilizzo](#11-esempi-di-utilizzo)
12. [Ciclo di vita del themeConfig](#12-ciclo-di-vita-del-themeconfig-sidecar-default--isinstalled-al-boot)

---

## 1. Introduzione

Questo documento descrive il funzionamento tecnico interno del sistema dei temi di ital8cms.

### Collegamenti alla Documentazione

- **[themes/EXPLAIN.md](../themes/EXPLAIN.md):** Guida utente per creare temi
- **Questo documento:** Funzionamento tecnico interno (per sviluppatori avanzati)
- **[Analisi storica sistema temi](../docs/archive/theme-system-analysis-2025-12.it.md):** snapshot dic 2025 (archiviato)

### Scopo

Il sistema `themeSys` è responsabile di:

1. **Validare** i temi all'avvio
2. **Gestire** il fallback automatico a "default"
3. **Risolvere** i path dei partials
4. **Servire** gli asset dei temi
5. **Personalizzare** endpoint dei plugin
6. **Verificare** le dipendenze dei temi

---

## 2. Architettura del Sistema

### 2.1 Classe `themeSys`

Il sistema è implementato come classe singleton in `core/themeSys.js`.

```javascript
class themeSys {
  constructor(theItal8Conf, thePluginSys = null) {
    this.ital8Conf = theItal8Conf;      // Configurazione globale
    this.pluginSys = thePluginSys;       // Riferimento al sistema plugin

    // Validazione tema pubblico
    // Validazione tema admin
    // Check dipendenze
  }
}
```

### 2.2 Istanziazione

La classe viene istanziata in `index.js` dopo il caricamento dei plugin:

```javascript
// In index.js
const themeSys = new themeSys(ital8Conf, pluginSys);
```

### 2.3 Disponibilità Globale

L'istanza `themeSys` è disponibile:

**Nelle pagine EJS** tramite `passData`:
```ejs
<%- passData.themeSys.getThemePartPath('head.ejs') %>
```

**Nei plugin:**
```javascript
// Salva pluginSys in loadPlugin(), poi chiedi themeSys DENTRO l'handler:
// themeSys nasce dopo il caricamento dei plugin, prima è null
const themeSys = myPluginSys.getThemeSys();
```

---

## 3. Flusso di Inizializzazione

### 3.1 Sequenza di Avvio

```
1. index.js carica ital8Config.json5
   ↓
2. Inizializza pluginSys
   ↓
3. Carica tutti i plugin attivi
   ↓
4. Istanzia themeSys(ital8Conf, pluginSys)
   ↓
5. themeSys.constructor() esegue:
   a. Valida tema pubblico (activeTheme)
   b. Fallback a "default" se non valido
   c. Check dipendenze tema pubblico
   d. Valida tema admin (adminActiveTheme)
   e. Fallback a "default" se non valido
   f. Check dipendenze tema admin
   ↓
6. Setup static servers per asset
   ↓
7. Server HTTP avviato
```

### 3.2 Constructor - Codice Dettagliato

```javascript
constructor(theItal8Conf, thePluginSys = null) {
  this.ital8Conf = theItal8Conf;
  this.pluginSys = thePluginSys;

  // ============================================
  // TEMA PUBBLICO
  // ============================================

  // Valida tema pubblico
  const publicValidation = this.validateTheme(this.ital8Conf.activeTheme);

  if (!publicValidation.valid) {
    console.warn(`[themeSys] Tema pubblico '${this.ital8Conf.activeTheme}' non valido: ${publicValidation.error}`);
    console.warn('[themeSys] Fallback al tema "default"');
    this.ital8Conf.activeTheme = 'default';
  } else {
    console.log(`[themeSys] Tema pubblico '${this.ital8Conf.activeTheme}' caricato correttamente`);
  }

  // Controlla dipendenze del tema pubblico
  if (this.pluginSys) {
    const publicDeps = this.checkDependencies(this.ital8Conf.activeTheme);
    if (!publicDeps.satisfied) {
      console.warn(`[themeSys] Dipendenze tema pubblico non soddisfatte: ${publicDeps.errors.join(', ')}`);
      // Soft fail: tema caricato comunque, ma con warning
    }
  }

  // ============================================
  // TEMA ADMIN
  // ============================================

  // Valida tema admin
  const adminValidation = this.validateTheme(this.ital8Conf.adminActiveTheme);

  if (!adminValidation.valid) {
    console.warn(`[themeSys] Tema admin '${this.ital8Conf.adminActiveTheme}' non valido: ${adminValidation.error}`);
    console.warn('[themeSys] Fallback al tema "default"');
    this.ital8Conf.adminActiveTheme = 'default';
  } else {
    console.log(`[themeSys] Tema admin '${this.ital8Conf.adminActiveTheme}' caricato correttamente`);
  }

  // Controlla dipendenze del tema admin (se diverso da pubblico)
  if (this.pluginSys && this.ital8Conf.adminActiveTheme !== this.ital8Conf.activeTheme) {
    const adminDeps = this.checkDependencies(this.ital8Conf.adminActiveTheme);
    if (!adminDeps.satisfied) {
      console.warn(`[themeSys] Dipendenze tema admin non soddisfatte: ${adminDeps.errors.join(', ')}`);
    }
  }
}
```

### 3.3 Output Console Tipico

```
[themeSys] Tema pubblico 'default' caricato correttamente
[themeSys] Tema admin 'default' caricato correttamente
```

O in caso di errore:

```
[themeSys] Tema pubblico 'myTheme' non valido: Partial 'head.ejs' mancante nel tema 'myTheme'
[themeSys] Fallback al tema "default"
[themeSys] Tema pubblico 'default' caricato correttamente
[themeSys] Dipendenze tema pubblico non soddisfatte: Plugin 'bootstrap' richiesto ma non attivo
```

---

## 4. Validazione Temi

### 4.1 Metodo `validateTheme(themeName)`

Verifica che un tema sia valido prima del caricamento.

```javascript
validateTheme(themeName) {
  const themePath = path.join(__dirname, '../themes', themeName);

  // 1. Controlla esistenza directory del tema
  if (!fs.existsSync(themePath)) {
    return { valid: false, error: `Directory del tema '${themeName}' non trovata` };
  }

  // 2. Controlla se è effettivamente una directory
  const stats = fs.statSync(themePath);
  if (!stats.isDirectory()) {
    return { valid: false, error: `'${themeName}' non è una directory` };
  }

  // 3. Controlla esistenza themeConfig.json5
  const configPath = path.join(themePath, 'themeConfig.json5');
  if (!fs.existsSync(configPath)) {
    return { valid: false, error: `themeConfig.json5 mancante nel tema '${themeName}'` };
  }

  // 4. Controlla esistenza directory views
  const viewsPath = path.join(themePath, 'views');
  if (!fs.existsSync(viewsPath)) {
    return { valid: false, error: `Directory 'views' mancante nel tema '${themeName}'` };
  }

  // 5. Controlla partials obbligatori
  const requiredPartials = ['head.ejs', 'header.ejs', 'footer.ejs'];
  for (const partial of requiredPartials) {
    const partialPath = path.join(viewsPath, partial);
    if (!fs.existsSync(partialPath)) {
      return { valid: false, error: `Partial '${partial}' mancante nel tema '${themeName}'` };
    }
  }

  // Tutte le validazioni passate
  return { valid: true, error: null };
}
```

### 4.2 Controlli Effettuati

| # | Check | Errore se Manca |
|---|-------|-----------------|
| 1 | Directory tema esiste | `Directory del tema 'X' non trovata` |
| 2 | È una directory (non file) | `'X' non è una directory` |
| 3 | `themeConfig.json5` presente | `themeConfig.json5 mancante` |
| 4 | Directory `views/` presente | `Directory 'views' mancante` |
| 5 | `views/head.ejs` presente | `Partial 'head.ejs' mancante` |
| 6 | `views/header.ejs` presente | `Partial 'header.ejs' mancante` |
| 7 | `views/footer.ejs` presente | `Partial 'footer.ejs' mancante` |

### 4.3 Fallback Automatico

Se un tema non passa la validazione:

1. **Warning** in console con dettaglio errore
2. **Fallback** automatico a tema "default"
3. **Continua** l'esecuzione (no crash)

**Comportamento soft-fail:** Anche se il tema configurato è invalido, il sistema non si blocca ma usa il tema di default.

### 4.4 Metodo `validateThemeContent(themeName, themesRootPath?)`

Dove `validateTheme()` guarda la **struttura** (le directory e i file ci sono?), `validateThemeContent()` guarda il **contenuto**: ogni partial dichiara gli hook che deve dichiarare, e non cabla asset che dovrebbero arrivare dai plugin.

Gira in coda a `validateTheme()`, per il tema pubblico e per quello admin (se diverso). **Gli esiti non sono bloccanti:** vengono stampati in console e basta — il fallback al tema `default` scatta solo per `validateTheme()`. Il secondo parametro esiste per i test, che validano un tema di prova in una tmpdir senza scrivere in `themes/`.

**Gli hook si cercano nell'albero di inclusione, non nel singolo file.** Un tema che fattorizza il footer visivo in un sub-partial condiviso è corretto a runtime, e cercare nel solo file radice lo darebbe per rotto (issue #355). Il modulo `core/ejsIncludeResolver.js` risolve ricorsivamente gli `include` letterali a partire dal partial, e l'hook viene cercato nella concatenazione dei sorgenti raggiunti. Il controllo non si allenta: l'hook deve comunque esistere nel sottoalbero effettivamente renderizzato **a partire da quel partial**.

| Hook | Partial | Obbligatorio |
|------|---------|--------------|
| `head` | `head.ejs` | sì |
| `header` | `header.ejs` | sì |
| `footer`, `script` | `footer.ejs` | sì |
| `nav` | `nav.ejs` | solo se il partial esiste |
| `main`, `body` | `main.ejs` | solo se il partial esiste |
| `aside` | `aside.ejs` | solo se il partial esiste |

**Le tre classi di messaggio:**

```
❌ footer.ejs: Hook "footer" mancante (injection contenuti a fine pagina)
❌ nav.ejs: include 'brand.ejs' non trovato — il tema andrà in errore al render
⚠️  siteHead.ejs: Bootstrap CSS hardcoded (dovrebbe essere iniettato via hook)
```

Il secondo è un controllo a sé: un include verso un file inesistente fa **fallire il render** in EJS, quindi saperlo al boot vale più di un 500 in faccia all'utente. È attribuito al file che contiene l'include, non alla radice dell'albero.

**Quando la ricerca è incompleta lo dice.** Un `include` con path calcolato — `include(passData.themeSys.getThemePartPath('x.ejs'))` — non è risolvibile senza eseguire il template. Se questo coincide con un hook dato per mancante, il messaggio lo dichiara, e solo in quel caso:

```
❌ head.ejs: Hook "head" mancante (injection CSS/meta tag dentro <head>)
   ⚠ 1 include non risolvibile in siteHead.ejs: passData.themeSys.getThemePartPath("x.ejs") — la ricerca può essere incompleta
```

**Limiti dichiarati:**

- Solo i path **letterali** sono risolvibili; i path calcolati, quelli fuori dalla cartella del tema e quelli oltre la profondità massima finiscono fra i non risolvibili (dichiarati, mai silenziosi).
- La scansione riconosce gli `include` **eseguibili**, cioè quelli dentro un tag EJS che non sia un commento `<%# … %>`: commentare un include è il modo normale di disattivarlo e non deve produrre un errore. Un `include(` scritto dentro una stringa che sta a sua volta dentro un tag EJS verrebbe però contato.
- Un hook trovato in un file incluso vale per il partial radice. Oggi innocuo (nessun hook è richiesto in due partial diversi), ma due radici che includessero lo stesso sub-partial passerebbero entrambe con una sola chiamata reale.

---

## 5. Sistema Dipendenze

### 5.1 Tipi di Dipendenze

I temi possono dichiarare dipendenze di due tipi:

**1. Plugin Dependencies** - Plugin richiesti

```json
{
  "pluginDependency": {
    "bootstrap": "^1.0.0",
    "adminUsers": ">=1.0.0"
  }
}
```

**2. Node Module Dependencies** - Moduli NPM richiesti

```json
{
  "nodeModuleDependency": {
    "ejs": ">=7.0.0",
    "bootstrap": "^5.3.0"
  }
}
```

### 5.2 Metodo `checkDependencies(themeName)`

Verifica che tutte le dipendenze siano soddisfatte.

```javascript
checkDependencies(themeName) {
  const errors = [];
  const themePath = path.join(__dirname, '../themes', themeName);
  const configPath = path.join(themePath, 'themeConfig.json5');

  // Leggi configurazione tema
  let config;
  try {
    config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (error) {
    return {
      satisfied: false,
      errors: [`Impossibile leggere themeConfig.json5: ${error.message}`]
    };
  }

  // ======================================
  // CONTROLLA DIPENDENZE PLUGIN
  // ======================================
  const pluginDeps = config.pluginDependency || {};

  for (const [pluginName, versionRequired] of Object.entries(pluginDeps)) {
    // Verifica che il plugin sia attivo
    if (!this.pluginSys.isPluginActive(pluginName)) {
      errors.push(`Plugin '${pluginName}' richiesto ma non attivo`);
      continue;
    }

    // Verifica versione se specificata
    if (versionRequired && versionRequired !== '*') {
      const installedVersion = this.pluginSys.getPluginVersion(pluginName);

      if (installedVersion && !semver.satisfies(installedVersion, versionRequired)) {
        errors.push(
          `Plugin '${pluginName}' versione ${installedVersion} ` +
          `non soddisfa requisito ${versionRequired}`
        );
      }
    }
  }

  // ======================================
  // CONTROLLA DIPENDENZE MODULI NPM
  // ======================================
  const nodeDeps = config.nodeModuleDependency || {};

  for (const [moduleName, versionRequired] of Object.entries(nodeDeps)) {
    try {
      // Verifica che il modulo sia installato
      const modulePath = require.resolve(moduleName);

      // Verifica versione se specificata
      if (versionRequired && versionRequired !== '*') {
        try {
          const packageJsonPath = path.join(
            path.dirname(modulePath),
            '..',
            'package.json'
          );
          const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
          const installedVersion = packageJson.version;

          if (installedVersion && !semver.satisfies(installedVersion, versionRequired)) {
            errors.push(
              `Modulo NPM '${moduleName}' versione ${installedVersion} ` +
              `non soddisfa requisito ${versionRequired}`
            );
          }
        } catch {
          // Se non riesce a leggere la versione, considera comunque il modulo installato
          console.warn(`[themeSys] Impossibile verificare versione del modulo '${moduleName}'`);
        }
      }
    } catch {
      errors.push(`Modulo NPM '${moduleName}' richiesto ma non installato`);
    }
  }

  return {
    satisfied: errors.length === 0,
    errors: errors
  };
}
```

### 5.3 Semantic Versioning

Le versioni seguono lo standard **semver**:

| Sintassi | Significato | Esempio |
|----------|-------------|---------|
| `^1.0.0` | Compatibile con 1.x.x (minor e patch) | `1.2.5` ✅ `2.0.0` ❌ |
| `~1.0.0` | Compatibile con 1.0.x (solo patch) | `1.0.9` ✅ `1.1.0` ❌ |
| `>=1.0.0` | Versione 1.0.0 o superiore | `1.5.0` ✅ `2.0.0` ✅ |
| `*` | Qualsiasi versione | Qualsiasi ✅ |

### 5.4 Comportamento

**Dipendenze non soddisfatte:**
- **Warning** in console
- **Tema caricato** comunque (soft fail)
- **Possibili malfunzionamenti** se dipendenze critiche

**Raccomandazione:** Installare sempre tutte le dipendenze prima di attivare un tema.

---

## 6. Gestione Partials

### 6.1 Metodo `getThemePartPath(partName, passData)` - API Unificata

Risolve il path assoluto di un partial del tema. **Funziona sia per temi pubblici che admin** grazie alla selezione automatica basata sul contesto.

```javascript
/**
 * Restituisce il path assoluto di un partial del tema
 * @param {string} partName - Nome del partial (es. 'head.ejs', 'footer.ejs')
 * @param {object} passData - Oggetto passData contenente isAdminContext (opzionale per backward compatibility)
 * @returns {string} - Path assoluto del partial
 */
getThemePartPath(partName, passData = null) {
  // Determina quale tema usare in base al contesto
  // Se passData.isAdminContext === true, usa adminActiveTheme
  // Altrimenti usa activeTheme (pubblico)
  const themeName = (passData && passData.isAdminContext === true)
    ? this.ital8Conf.adminActiveTheme
    : this.ital8Conf.activeTheme;

  return `${__dirname}/../themes/${themeName}/views/${partName}`;
}
```

**Esempi:**
```javascript
// In contesto pubblico (passData.isAdminContext === false o undefined)
themeSys.getThemePartPath('head.ejs', passData)
// Ritorna: /home/user/ital8cms/themes/placeholderExample/views/head.ejs

// In contesto admin (passData.isAdminContext === true)
themeSys.getThemePartPath('head.ejs', passData)
// Ritorna: /home/user/ital8cms/themes/defaultAdminTheme/views/head.ejs
```

**Vantaggi:**
- ✅ **API unificata:** Stesso codice funziona in entrambi i contesti
- ✅ **Selezione automatica:** Il tema corretto viene scelto in base a `passData.isAdminContext`
- ✅ **Backward compatible:** Se `passData` è null, usa tema pubblico

### 6.2 Flag `isAdminContext` e `isAdminTheme`

Il sistema utilizza due flag per gestire i contesti admin e pubblici:

**`isAdminContext` (in passData):**
- Indica il contesto di rendering della pagina
- `false` o `undefined`: Pagina pubblica
- `true`: Pagina amministrazione

**`isAdminTheme` (in themeConfig.json5):**
- Indica il tipo di tema
- `false`: Tema pubblico (usabile solo come `activeTheme`)
- `true`: Tema amministrazione (usabile solo come `adminActiveTheme`)

**Validazione automatica:**
Il constructor di themeSys valida che:
- Il tema pubblico (`activeTheme`) NON abbia `isAdminTheme: true`
- Il tema admin (`adminActiveTheme`) ABBIA `isAdminTheme: true`

Se la validazione fallisce, viene eseguito un fallback automatico al tema appropriato.

### 6.3 Utilizzo nei Template EJS

**API Unificata - Stesso codice per pagine pubbliche e admin:**

```ejs
<!-- In QUALSIASI pagina (pubblica o admin) -->
<%- include(passData.themeSys.getThemePartPath('head.ejs', passData)) %>
<%- include(passData.themeSys.getThemePartPath('header.ejs', passData)) %>
<%- include(passData.themeSys.getThemePartPath('nav.ejs', passData)) %>

<div class="admin-container">
    <%- include(passData.themeSys.getThemePartPath('aside.ejs', passData)) %>
    <%- include(passData.themeSys.getThemePartPath('main.ejs', passData)) %>
</div>

<%- include(passData.themeSys.getThemePartPath('footer.ejs', passData)) %>
```

**Il sistema seleziona automaticamente il tema corretto:**

- **Pagine pubbliche** (`/www/index.ejs`): `passData.isAdminContext === false`
  - Usa `ital8Conf.activeTheme` (es: "placeholderExample")
  - Carica partials da `themes/placeholderExample/views/`

- **Pagine admin** (`/core/admin/webPages/index.ejs`): `passData.isAdminContext === true`
  - Usa `ital8Conf.adminActiveTheme` (es: "defaultAdminTheme")
  - Carica partials da `themes/defaultAdminTheme/views/`

**Vantaggi:**
- ✅ **Nessun codice duplicato:** Stesso template funziona in entrambi i contesti
- ✅ **Manutenzione semplificata:** Un solo pattern da ricordare
- ✅ **Errori ridotti:** Non si rischia di chiamare la funzione sbagliata

---

## 7. Asset Management

### 7.1 Cartella Asset del Tema

Ogni tema può avere una cartella `themeResources/` contenente:

```
themeResources/
├── css/
│   ├── theme.css
│   └── components.css
├── js/
│   └── theme.js
└── images/
    └── logo.png
```

### 7.2 Configurazione Static Server

In `index.js`, gli asset vengono serviti tramite `koa-classic-server`:

```javascript
// Serve theme resources
if (themeSys.hasThemeResources()) {
  app.use(koaClassicServer(
    themeSys.getThemeResourcesPath(),
    {
      prefix: '/theme-assets',
      index: false,
      hidden: false
    }
  ));
  console.log('[Server] Theme resources serviti su /theme-assets');
}
```

### 7.3 Metodi Risorse Tema

#### `getThemeResourcesPath()`

Restituisce il path assoluto della cartella risorse del tema attivo.

```javascript
getThemeResourcesPath() {
  return path.join(__dirname, '../themes', this.ital8Conf.activeTheme, 'themeResources');
}
```

#### `hasThemeResources()`

Verifica se la cartella risorse esiste.

```javascript
hasThemeResources() {
  const resourcesPath = this.getThemeResourcesPath();
  return fs.existsSync(resourcesPath) && fs.statSync(resourcesPath).isDirectory();
}
```

#### `getThemeResourceUrl(resourcePath, passData)`

Restituisce l'URL pubblico di una risorsa del tema. **Funziona sia per temi pubblici che admin** grazie alla selezione automatica del prefix.

```javascript
/**
 * Restituisce l'URL per una risorsa del tema
 * @param {string} resourcePath - Path relativo della risorsa (es. 'css/theme.css', 'js/theme.js')
 * @param {object} passData - Oggetto passData contenente isAdminContext (opzionale per backward compatibility)
 * @returns {string} - URL completo della risorsa (es. '/public-theme-resources/css/theme.css')
 */
getThemeResourceUrl(resourcePath, passData = null) {
  // Rimuove eventuali slash iniziali dal path
  const cleanPath = resourcePath.replace(/^\/+/, '');

  // Determina il prefix corretto in base al contesto
  const prefix = (passData && passData.isAdminContext === true)
    ? this.ital8Conf.adminThemeResourcesPrefix
    : this.ital8Conf.publicThemeResourcesPrefix;

  return `/${prefix}/${cleanPath}`;
}
```

**Esempi:**
```javascript
// In contesto pubblico
themeSys.getThemeResourceUrl('css/theme.css', passData)
// Ritorna: /public-theme-resources/css/theme.css

// In contesto admin
themeSys.getThemeResourceUrl('css/theme.css', passData)
// Ritorna: /admin-theme-resources/css/theme.css
```

### 7.4 Utilizzo nei Template

```ejs
<!-- Metodo 1: URL tramite getThemeResourceUrl() (RACCOMANDATO) -->
<link rel="stylesheet" href="<%= passData.themeSys.getThemeResourceUrl('css/theme.css', passData) %>">
<script src="<%= passData.themeSys.getThemeResourceUrl('js/theme.js', passData) %>"></script>
<img src="<%= passData.themeSys.getThemeResourceUrl('images/logo.png', passData) %>" alt="Logo">

<!-- Metodo 2: URL diretto (NON raccomandato, usa prefix hardcoded) -->
<!-- In pagine pubbliche -->
<link rel="stylesheet" href="/public-theme-resources/css/theme.css">

<!-- In pagine admin -->
<link rel="stylesheet" href="/admin-theme-resources/css/theme.css">
```

**Raccomandazione:** Usa sempre `getThemeResourceUrl()` con `passData` per garantire la selezione automatica del prefix corretto.

---

## 8. Plugin Endpoint Customization

### 8.1 Concetto

Permette ai temi di **sovrascrivere l'aspetto degli endpoint dei plugin** senza modificare il codice del plugin.

**Struttura:**
```
themes/mioTema/
└── pluginsEndpointsMarkup/
    └── adminUsers/           # Nome plugin
        └── login/              # Nome endpoint
            ├── template.ejs    # Template custom
            └── style.css       # CSS custom
```

### 8.2 Metodi Principali

#### `hasCustomPluginTemplate(pluginName, endpointName, templateFile, isAdmin)`

Verifica se esiste un template personalizzato.

```javascript
hasCustomPluginTemplate(pluginName, endpointName, templateFile = 'template.ejs', isAdmin = false) {
  const customPath = this.getCustomPluginTemplatePath(pluginName, endpointName, templateFile, isAdmin);
  return customPath !== null;
}
```

#### `getCustomPluginTemplatePath(pluginName, endpointName, templateFile, isAdmin)`

Restituisce il path del template custom se esiste, altrimenti `null`.

```javascript
getCustomPluginTemplatePath(pluginName, endpointName, templateFile = 'template.ejs', isAdmin = false) {
  const themeName = isAdmin ? this.ital8Conf.adminActiveTheme : this.ital8Conf.activeTheme;
  const customPath = path.join(
    __dirname,
    '../themes',
    themeName,
    'pluginsEndpointsMarkup',
    pluginName,
    endpointName,
    templateFile
  );

  if (fs.existsSync(customPath)) {
    return customPath;
  }
  return null;
}
```

#### `resolvePluginTemplatePath(pluginName, endpointName, defaultPath, templateFile, isAdmin)`

Risolve quale template usare: custom o default.

```javascript
resolvePluginTemplatePath(pluginName, endpointName, defaultPath, templateFile = 'template.ejs', isAdmin = false) {
  const customPath = this.getCustomPluginTemplatePath(pluginName, endpointName, templateFile, isAdmin);

  if (customPath) {
    console.log(`[themeSys] Usando template personalizzato per ${pluginName}/${endpointName}: ${customPath}`);
    return customPath;
  }

  return defaultPath;
}
```

### 8.3 Flusso di Risoluzione Template

```
Plugin carica endpoint (es: /api/myPlugin/welcome)
         ↓
Plugin chiama themeSys.resolvePluginTemplatePath()
         ↓
         ┌─────────────────────────────────┐
         │ Esiste template custom?         │
         └─────────────────────────────────┘
                ↓                ↓
              Sì                No
                ↓                ↓
    themes/tema/plugins-     plugins/plugin/
    endpoints-markup/...     defaultTemplate.ejs
                ↓                ↓
         Template renderizzato
```

### 8.4 Esempio di Integrazione nel Plugin

```javascript
// In plugins/myPlugin/main.js
let myPluginSys = null;
let pluginFolder = null;

module.exports = {
  async loadPlugin(pluginSys, pathPluginFolder) {
    myPluginSys = pluginSys;
    pluginFolder = pathPluginFolder;
  },

  getRouteArray() {
    return [
      {
        method: 'GET',
        path: '/welcome',
        access: { requiresAuth: false, allowedRoles: [] },
        handler: async (ctx) => {
          const themeSys = myPluginSys.getThemeSys();

          // Path di default del plugin
          const defaultTemplatePath = path.join(pluginFolder, 'templates/welcome.ejs');

          // Risolve: custom o default
          const templatePath = themeSys.resolvePluginTemplatePath(
            'myPlugin',       // Nome plugin
            'welcome',        // Nome endpoint
            defaultTemplatePath,
            'template.ejs',
            false             // Non admin
          );

          // Carica CSS custom se esiste
          const customCss = themeSys.getPluginCustomCss('myPlugin', 'welcome');

          // Render template
          ctx.type = 'html';
          ctx.body = await ejs.renderFile(templatePath, {
            customCss: customCss,
            // altre variabili...
          });
        }
      }
    ];
  }
};
```

> Per una semplice pagina pubblica non serve una rotta: basta un file in
> `webPages/` (vedi [`EXPLAIN-pluginPages.it.md`](./EXPLAIN-pluginPages.it.md)).

### 8.5 Metodi CSS Custom

#### `getPluginCustomCss(pluginName, endpointName, cssFile, isAdmin)`

Legge il contenuto di `style.css` del tema per un endpoint.

```javascript
getPluginCustomCss(pluginName, endpointName, cssFile = 'style.css', isAdmin = false) {
  const cssPath = this.getCustomPluginAssetPath(pluginName, endpointName, cssFile, isAdmin);

  if (cssPath) {
    try {
      return fs.readFileSync(cssPath, 'utf8');
    } catch (error) {
      console.warn(`[themeSys] Errore lettura CSS personalizzato: ${error.message}`);
      return '';
    }
  }
  return '';
}
```

**Utilizzo:**
```javascript
const customCss = themeSys.getPluginCustomCss('adminUsers', 'login');
// Ritorna contenuto di themes/tema/pluginsEndpointsMarkup/adminUsers/login/style.css
```

---

## 9. API Reference

### 9.1 Metodi Path Partials

| Metodo | Parametri | Ritorno | Descrizione |
|--------|-----------|---------|-------------|
| `getThemePartPath(partName, passData)` | `partName`: string, `passData`: object (opzionale) | string | Path assoluto partial del tema (pubblico o admin in base a isAdminContext) |

### 9.2 Metodi Validazione

| Metodo | Parametri | Ritorno | Descrizione |
|--------|-----------|---------|-------------|
| `validateTheme(themeName)` | `themeName`: string | `{valid: boolean, error: string\|null}` | Valida struttura tema |
| `getAvailableThemes()` | - | Array | Lista temi disponibili con stato |

### 9.3 Metodi Dipendenze

| Metodo | Parametri | Ritorno | Descrizione |
|--------|-----------|---------|-------------|
| `checkDependencies(themeName)` | `themeName`: string | `{satisfied: boolean, errors: Array}` | Verifica dipendenze |
| `getThemeDependencies(themeName)` | `themeName`: string | `{plugins: {}, nodeModules: {}}` | Tutte le dipendenze |
| `themeRequiresPlugin(themeName, pluginName)` | `themeName`: string, `pluginName`: string | boolean\|string | Versione richiesta o false |
| `getActiveThemePluginDependencies()` | - | object | Dipendenze plugin tema attivo |
| `checkActiveThemeDependencies()` | - | `{satisfied: boolean, errors: Array}` | Verifica dipendenze tema attivo |

### 9.4 Metodi Metadati

| Metodo | Parametri | Ritorno | Descrizione |
|--------|-----------|---------|-------------|
| `getThemeDescription(themeName)` | `themeName`: string | object\|null | Metadati da themeDescription.json5 |
| `getThemeVersion(themeName)` | `themeName`: string | string\|null | Versione tema |
| `getActiveThemeDescription()` | - | object\|null | Metadati tema pubblico attivo |
| `getAdminThemeDescription()` | - | object\|null | Metadati tema admin attivo |
| `themeSupportsHook(themeName, hookName)` | `themeName`: string, `hookName`: string | boolean | Verifica supporto hook |
| `getThemeFeatures(themeName)` | `themeName`: string | object | Feature del tema |

### 9.5 Metodi Risorse Tema

| Metodo | Parametri | Ritorno | Descrizione |
|--------|-----------|---------|-------------|
| `getThemeResourceUrl(resourcePath, passData)` | `resourcePath`: string, `passData`: object (opzionale) | string | URL risorsa tema (prefix pubblico o admin in base a isAdminContext) |
| `getThemeResourcesPath()` | - | string | Path assoluto cartella risorse tema |
| `hasThemeResources()` | - | boolean | Verifica esistenza cartella risorse tema |

### 9.6 Metodi Plugin Customization

| Metodo | Parametri | Ritorno | Descrizione |
|--------|-----------|---------|-------------|
| `hasCustomPluginTemplate(pluginName, endpointName, templateFile, isAdmin)` | 4 params | boolean | Verifica esistenza template custom |
| `getCustomPluginTemplatePath(pluginName, endpointName, templateFile, isAdmin)` | 4 params | string\|null | Path template custom o null |
| `resolvePluginTemplatePath(pluginName, endpointName, defaultPath, templateFile, isAdmin)` | 5 params | string | Risolve quale template usare |
| `hasCustomPluginAsset(pluginName, endpointName, assetFile, isAdmin)` | 4 params | boolean | Verifica esistenza asset custom |
| `getCustomPluginAssetPath(pluginName, endpointName, assetFile, isAdmin)` | 4 params | string\|null | Path asset custom o null |
| `getPluginAssetUrl(pluginName, endpointName, assetFile)` | 3 params | string | URL asset custom |
| `getPluginCustomCss(pluginName, endpointName, cssFile, isAdmin)` | 4 params | string | Contenuto CSS custom |
| `getCustomizedPlugins(isAdmin)` | `isAdmin`: boolean | Array | Lista plugin customizzati nel tema |

---

## 10. Integrazione con pluginSys

### 10.1 Dipendenza Circolare

`themeSys` dipende da `pluginSys` per verificare dipendenze:

```javascript
constructor(theItal8Conf, thePluginSys = null) {
  this.pluginSys = thePluginSys;

  if (this.pluginSys) {
    // Check dipendenze plugin
    const deps = this.checkDependencies(themeName);
  }
}
```

**Nota:** `pluginSys` è opzionale nel constructor. Se `null`, il check dipendenze plugin viene saltato.

### 10.2 Metodi pluginSys Utilizzati

| Metodo | Scopo |
|--------|-------|
| `isPluginActive(pluginName)` | Verifica se plugin è attivo |
| `getPluginVersion(pluginName)` | Ottiene versione plugin |

### 10.3 Accesso a themeSys dai Plugin

Nei template è in `passData.themeSys`. Nel codice del plugin si ottiene da
`pluginSys.getThemeSys()`, chiamato **dentro l'handler**: themeSys viene creato
dopo il caricamento dei plugin, quindi in `loadPlugin()` e in `getRouteArray()`
è ancora `null`.

```javascript
// Nei plugin
let myPluginSys = null; // assegnato in loadPlugin(pluginSys)

function getRouteArray() {
  return [{
    method: 'GET',
    path: '/example',
    access: { requiresAuth: false, allowedRoles: [] },
    handler: async (ctx) => {
      const themeSys = myPluginSys.getThemeSys();
      // Usa themeSys...
    }
  }];
}
```

---

## 11. Esempi di Utilizzo

### 11.1 Creare un Nuovo Tema con Validazione

```javascript
// 1. Crea struttura tema
const themePath = './themes/myTheme';
fs.mkdirSync(`${themePath}/views`, { recursive: true });
fs.mkdirSync(`${themePath}/templates`);

// 2. Crea file obbligatori
fs.writeFileSync(`${themePath}/themeConfig.json5`, JSON.stringify({
  isInstalled: 1,
  weight: 0,
  followsGlobalStandard: "1.0",

  // Custom www path configuration
  // - wwwCustomPath: 0 = usa /www standard (root progetto)
  //                  1 = usa themes/[nomeDelTema]/www (cartella www nella root del tema)
  // IMPORTANTE: Solo queste due location sono ammesse per motivi di sicurezza
  wwwCustomPath: 0,

  isAdminTheme: false,  // IMPORTANTE: false per tema pubblico, true per tema admin
  pluginDependency: {},
  nodeModuleDependency: {}
}, null, 2));

fs.writeFileSync(`${themePath}/themeDescription.json5`, JSON.stringify({
  name: "myTheme",
  version: "1.0.0",
  description: "My custom theme"
}, null, 2));

// 3. Crea partials obbligatori
fs.writeFileSync(`${themePath}/views/head.ejs`, '<!DOCTYPE html>...');
fs.writeFileSync(`${themePath}/views/header.ejs`, '<body>...');
fs.writeFileSync(`${themePath}/views/footer.ejs`, '</body></html>');

// 4. Crea almeno un template con API unificata
fs.writeFileSync(`${themePath}/templates/page.template.ejs`,
  '<%- include(passData.themeSys.getThemePartPath("head.ejs", passData)) %>...');

// 5. Valida tema
const validation = themeSys.validateTheme('myTheme');
if (validation.valid) {
  console.log('Tema valido!');
} else {
  console.error('Tema non valido:', validation.error);
}
```

### 11.2 Verificare Dipendenze Prima di Attivare un Tema

```javascript
// In un'interfaccia admin per cambio tema

async function activateTheme(themeName) {
  const fs = require('fs');
  const path = require('path');

  // 1. Valida tema
  const validation = themeSys.validateTheme(themeName);
  if (!validation.valid) {
    return { success: false, error: `Tema non valido: ${validation.error}` };
  }

  // 2. Verifica dipendenze
  const deps = themeSys.checkDependencies(themeName);
  if (!deps.satisfied) {
    return {
      success: false,
      error: 'Dipendenze non soddisfatte',
      details: deps.errors
    };
  }

  // 3. Leggi configurazione tema
  const themeConfigPath = path.join(__dirname, 'themes', themeName, 'themeConfig.json5');
  const themeConfig = JSON.parse(fs.readFileSync(themeConfigPath, 'utf8'));

  // 4. Gestisci wwwCustomPath
  // wwwCustomPath: 0 = usa /www standard (root progetto)
  // wwwCustomPath: 1 = usa themes/[nomeDelTema]/www (cartella www nella root del tema)
  if (themeConfig.wwwCustomPath === 1) {
    // Crea README.txt in /www/ root per avvisare del cambio location
    const readmePath = path.join(__dirname, 'www', 'README.txt');
    const readmeContent = `ATTENZIONE: Cartella www/ root non più utilizzata
=================================================

Il tema attualmente attivo utilizza una cartella www/ personalizzata.

Tema attivo: ${themeName}
Cartella pagine: themes/${themeName}/www/

Tutte le pagine web create dall'admin si trovano in:
/themes/${themeName}/www/

Questa cartella (/www/ nella root del progetto) NON è più utilizzata
finché rimane attivo un tema con wwwCustomPath: 1.

Per tornare alla cartella /www/ root, attivare un tema con wwwCustomPath: 0.
`;
    fs.writeFileSync(readmePath, readmeContent, 'utf8');
    console.log('[themeSys] Creato /www/README.txt - Pagine ora in themes/' + themeName + '/www/');
  } else {
    // Rimuovi README.txt se esiste (tema usa /www/ root)
    const readmePath = path.join(__dirname, 'www', 'README.txt');
    if (fs.existsSync(readmePath)) {
      fs.unlinkSync(readmePath);
      console.log('[themeSys] Rimosso /www/README.txt - Pagine tornano in /www/ root');
    }
  }

  // 5. Attiva tema
  ital8Conf.activeTheme = themeName;
  fs.writeFileSync('./ital8Config.json5', JSON.stringify(ital8Conf, null, 2));

  return { success: true, message: 'Tema attivato. Riavviare il server.' };
}
```

### 11.3 Personalizzare Endpoint Plugin

```javascript
// Nel plugin myPlugin (myPluginSys e pluginFolder assegnati in loadPlugin)

function getRouteArray() {
  return [{
    method: 'GET',
    path: '/welcome',
    access: { requiresAuth: false, allowedRoles: [] },
    handler: async (ctx) => {
      const themeSys = myPluginSys.getThemeSys();
      const defaultPath = path.join(pluginFolder, 'templates/welcome.ejs');

      // Risolve template (custom o default)
      const templatePath = themeSys.resolvePluginTemplatePath(
        'myPlugin',
        'welcome',
        defaultPath
      );

      // Carica CSS custom
      const customCss = themeSys.getPluginCustomCss('myPlugin', 'welcome');

      // Render
      ctx.type = 'html';
      ctx.body = await ejs.renderFile(templatePath, { customCss });
    }
  }];
}
```

### 11.4 Utilizzare Asset del Tema

```ejs
<!-- In views/head.ejs -->
<!DOCTYPE html>
<html lang="it">
<head>
    <meta charset="UTF-8">
    <title>Il Mio Sito</title>

    <!-- CSS del tema - API unificata con passData -->
    <link rel="stylesheet" href="<%= passData.themeSys.getThemeResourceUrl('css/theme.css', passData) %>">
    <link rel="stylesheet" href="<%= passData.themeSys.getThemeResourceUrl('css/responsive.css', passData) %>">

    <!-- Hook plugin -->
    <%- passData.pluginSys.hookPage("head", passData) %>
</head>
```

```ejs
<!-- In views/footer.ejs -->
    <footer>
        <img src="<%= passData.themeSys.getThemeResourceUrl('images/logo.png', passData) %>" alt="Logo">
        <p>&copy; 2025 Il Mio Sito</p>
    </footer>

    <!-- JavaScript tema - API unificata con passData -->
    <script src="<%= passData.themeSys.getThemeResourceUrl('js/theme.js', passData) %>"></script>

    <!-- Hook plugin -->
    <%- passData.pluginSys.hookPage("script", passData) %>
</body>
</html>
```

### 11.5 Ottenere Lista Temi Disponibili

```javascript
// In un endpoint admin

{
  method: 'GET',
  path: '/themes/list',
  access: { requiresAuth: true, allowedRoles: [0, 1] },
  handler: async (ctx) => {
    const themeSys = myPluginSys.getThemeSys();
    const themes = themeSys.getAvailableThemes();

    /* Ritorna:
    [
      {
        name: "default",
        valid: true,
        error: null,
        isActive: true,
        isAdminActive: true,
        description: { name: "default", version: "1.0.0", ... }
      },
      {
        name: "myTheme",
        valid: false,
        error: "Partial 'head.ejs' mancante nel tema 'myTheme'",
        isActive: false,
        isAdminActive: false,
        description: null
      }
    ]
    */

    ctx.body = themes;
  }
}
```

---

## 12. Ciclo di vita del `themeConfig` (sidecar `.default` + `isInstalled` al boot)

Come i descrittori dei plugin, il `themeConfig.json5` segue il *ciclo di vita config* ([`docs/decisions/config-lifecycle.it.md`](../docs/decisions/config-lifecycle.it.md), Fase 5). `themeSys` **legge** il `themeConfig.json5` vivo (validazione, dipendenze, `isAdminTheme`), ma chi lo **crea** e ne gestisce lo stato di installazione è il boot, prima che `themeSys` sia istanziato.

### Sidecar `themeConfig.default.json5`

Ogni tema **bundled** (distribuito con ital8cms) ha una coppia:
- **`themeConfig.default.json5`** — committato, **fonte di verità**. Prima chiave `schemaVersion`; **non** contiene `isInstalled` (stato runtime) né `active` (rimosso dallo schema — vedi [`theme-active-isinstalled.it.md`](../docs/decisions/theme-active-isinstalled.it.md)).
- **`themeConfig.json5`** — vivo, **git-ignored**, materializzato al boot dal `.default` (`materializeMissingConfigs`).

Un tema **clonato** a runtime dall'admin (`plugins/admin/themesInstall.js`) **non** ha un `.default`: il suo `themeConfig.json5` è scritto direttamente dall'installer con `isInstalled: 0` (attivazione manuale).

### `isInstalled` al boot — `ensureThemesInstalled`

Poiché il `.default` non porta `isInstalled`, un vivo appena materializzato (clone fresco) ne è privo. Lo step di boot [`core/ensureThemesInstalled.js`](./ensureThemesInstalled.js) riempie il gap: per ogni tema **bundled** (con `.default`) il cui vivo manca di `isInstalled`, persiste `isInstalled: 1` via `setJson5Key` ("installato per definizione"). È:
- **non distruttivo:** imposta solo se assente — non sovrascrive un valore esistente;
- **mirato ai bundled:** i temi clonati (senza `.default`) non vengono toccati, così il loro `isInstalled: 0` è preservato.

È il gemello, per i temi, della persistenza di `isInstalled` fatta da `pluginSys` per i plugin (Variante 1), con un modello più semplice: i temi non hanno i 4 stati dei plugin; `isInstalled` è un flag **gestito** (1 per i bundled, 0→admin per i clonati), non una precondizione calcolata dalle dipendenze.

### `schemaVersion` e drift

Anche i `themeConfig` partecipano al rilevamento del drift di `schemaVersion`: al boot `reconcileSchemaVersions` (con `themes/` nello scope) confronta il vivo col `.default` e, se il `.default` è più avanti, fa il **merge additivo ricorsivo** (chiavi nuove a qualsiasi profondità, valori esistenti intatti) + box `[SCHEMA]`. Poiché i vivi dei temi sono git-ignored, questa scrittura al boot non sporca il working tree.

Il merge copre le sole **aggiunte**. Se l'evoluzione del tema comporta una **rinomina, una rimozione o un cambio di valore**, il tema deve dichiararla nella propria cartella `migrations/` — stesso standard dei plugin, stesso runner del core (i temi non hanno `main.js`, quindi non hanno un hook di upgrade proprio: è la ragione per cui il runner vive nel core). Un tema con una migrazione pendente viene **escluso** dalla riconciliazione, altrimenti l'allineamento di `schemaVersion` brucerebbe il trigger. → [`docs/decisions/config-migrations.it.md`](../docs/decisions/config-migrations.it.md).

### Ordine al boot (in `index.js`, prima di `themeSys`)

1. `materializeMissingConfigs('themes')` — crea i `themeConfig.json5` vivi mancanti dai `.default`.
2. `ensureThemesInstalled('themes')` — scrive `isInstalled: 1` sui bundled che ne sono privi.
3. `reconcileSchemaVersions({ containers: [..., 'themes'] })` — allinea `schemaVersion` (merge additivo).
4. `new themeSys(ital8Conf, pluginSys)` — a questo punto i `themeConfig.json5` esistono e sono completi.

Dettaglio completo nel [decision record](../docs/decisions/config-lifecycle.it.md).

---

## Link Utili

- **Guida Utente:** [themes/EXPLAIN.md](../themes/EXPLAIN.md)
- **Analisi storica (archiviata):** [theme-system-analysis](../docs/archive/theme-system-analysis-2025-12.it.md)
- **File Sorgente:** `core/themeSys.js`
- **Temi Esempio:** `themes/default/` e `themes/baseExampleTheme/`

---

**Fine documentazione tecnica**

**Versione:** 2.2.0
**Data:** 2026-06-27
**Autore:** AI Assistant per ital8cms

**Changelog v2.2.0 (2026-06-27):**
- Aggiunta sezione 12 "Ciclo di vita del themeConfig": sidecar `themeConfig.default.json5`, `isInstalled` scritto al boot da `ensureThemesInstalled` per i temi bundled, drift di `schemaVersion`, ordine al boot. Allineamento con la Fase 5 del ciclo di vita config.

**Changelog v2.1.0 (2025-12-06):**
- Semplificato sistema wwwCustomPath: rimossa variabile wwwCustomPathValue (era ridondante)
- wwwCustomPath ora è solo un flag booleano: 0 = /www standard, 1 = themes/[tema]/www
- Aggiornata documentazione con commenti dettagliati sulla sicurezza
- Implementata gestione dinamica www path in plugins/admin/pagesManagment.js
