# in questo file devi spiegare le funzionalita del plufin come usarlo ed i dettagli di funzionamento


questo plugin cerca di realizare un semplice modulo di autenticazione 
essendo la sua filosofia minimale non implemento neanche un database ma i dati dei clienti saranno immagzinati in un file .json5

# nota sul redirezione della pagina dopo il login 

Quando un utente accede alla pagina di login, l’indirizzo della pagina di origine (cioè quella da cui è arrivato) viene recuperato leggendo l’header HTTP Referer, che in Koa.js è disponibile tramite ctx.headers.referer.

Questo indirizzo viene passato nel form come parametro nascosto referrerTo, in modo da poterlo usare per la redirezione dopo un login riuscito.

Se il login ha successo, l’utente viene reindirizzato a referrerTo, tornando così automaticamente alla pagina da cui era partito.

Se invece il login fallisce, la pagina di login viene semplicemente ricaricata con un messaggio d’errore, ma conservando ancora referrerTo nella query string, così da mantenerlo anche per il tentativo successivo.

quindi se presente nei paramenti delle querystring un paramentro referrerTo viene usanto questo per sapere dove reindirizzare la pagina 
se non esiste questo paramentro nella query sting allora viene usato l'header httom refere che in koa.js viene contenuto in ctx.headers.referer.
questo per fare in modo che dopo il login si venga reindirizzati correttamente alla pagina di origin anche se vi è stato qualche tentativo di login fallito 

esempio di URL che viene ricaricato quando un login fallisce http://localhost:3003/login?error=invalid&referrerTo=http://localhost:3003/
error=invali -> mostra il messaggio di errore 
referrerTo=http://localhost:3003/ --> è l'url dove rediriggere la pagina in caso dilogin riuscito 
se l'utente insrisce correttamente i dati al primo colpo , allora l'url di redirezione sara l'header refer che si trova in ctx.headers.referer.

# i dati degli utenti vengono immagazinatinel file:
## userAccount.json5
// struttura di esempio del file
```js
//ATTENZIONE PIÙ È BASSO L'ID DEL RUOLO E PIÒ PERMESSI HA UN iD = 0 --> utente Root di defoult ha accesso a tutto
{
  "users": {
      "oxtor": {
        "email": "italopaesano@gmail.com",
        "hashPassword": "$2b$10$pkmDu0mjqASXk14REJGLl.rpJzSNzKLtUNEfI2N2wlppFtK6vA1Lu",
        "roleId": 1
      },
      "utente2": {
        "email": "utente2@example.com",
        "hashPassword": "hash_della_password",
        "roleId": 2
      },
      "utente3": {
        "email": "utente2@example.com",
        "hashPassword": "hash_della_password",
        "roleId": 3
      }
    }
}

```

# mentre user Role contiene la descrizione dei ruoli utente 
```js
{
    "roles": {
        "0": {
        "name": "root",
        "description": "il root full and authorized to do anything."
        },
        "1": {
        "name": "admin",
        "description": "Has full access to all resources and actions."
        },
        "2": {
        "name": "editor",
        "description": "Can create, read, and update resources."
        },
        "3": {
        "name": "viewer",
        "description": "Can only read resources."
        }
      }
}
```

# ecco inceve il file di configrazione nello specifico 
## pluginConfig.json5
```js

{
  "active": 1,
  "isInstalled": 1,
  "weight": 0,
  "dependency": {
    "bootstrap": "^1.0.0"
  },
  "nodeModuleDependency": {
    "bcryptjs": "^3.0.2",
    "koa-session": "^7.0.2",
    "ejs": ">=3.1.9"
  },
  "custom": {
    "loggedReservedPrefix": ["/reserved", "/private", "/lib"],// prfix nei quali sarà automaticamente richiesta di essere logati 
    "defaultLoginRedirectURL": "/api/adminUsers/logged",// url di default per il redirect dopo che illogi ha avuto successo
    }
  }
}

```

#OLD
```js
//OLD QUESTO CONFIGURAZIONI ORA VENGONOGESTITE IN : prioritaryMidlware.js
"sessionKeys": "una-chiave-segreta-di-sessione-kgjgugbfbdresewayt5435654757156", //dato che serve 
    "sessionCONFIG" :{
      "key": "koa.sess",
      "maxAge": 86400000,
      "autoCommit": true, 
      "overwrite": true,
      "httpOnly": true, 
      "signed": true, 
      "rolling": false, 
      "renew": false, 
      "secure": true, 
      "sameSite": null //ATTENZIONE QUESTO VALORE   NON DEVE ESSERE null , altrimenti il programmada error  citato nella configurazione di koa-session ma meglio rimuoverlo


```

---

## Sessions follow the accounts

A session is a signed cookie that lives up to 24 hours. It carries a copy of the roles, but the copy is never trusted on its own: `lib/libAccess.js` compares it with `userAccount.json5` on every request.

| Function | Called by | What it does |
|---|---|---|
| `openSession(ctx, username)` | login, changes to one's own account | writes user, roles and a fingerprint of the password hash. Returns `false` if the account does not exist |
| `closeSession(ctx)` | logout, change of one's own username | empties the session and writes its id in `closedSessions.json5`: the copies of the cookie stop working too. The other devices of the same user stay logged in |
| `revalidateSession(ctx)` | the core, right after the session is read | refreshes roles and email; logs out if the account is gone, the password changed, the fingerprint is missing, or the session was closed by a logout |

- The file is read again only when it changes. For whoever is not logged in there is no cost at all.
- If a hand edit leaves the file unreadable, the last good copy stays in use and the log says so once.
- Saving a user from the panel always writes the password, so it always logs that user out. Whoever saves their own account stays logged in; their other sessions close.
- The functions are shared with other plugins. A plugin that logs users in must use `openSession`: a session written by hand is closed at the next request. To log them out it must use `closeSession`: `ctx.session = null` alone leaves every copy of the cookie valid until it expires.
- `closedSessions.json5` stays short: an entry goes away when the cookies of that session have expired anyway. Deleting the file reopens the sessions closed in the last 24 hours. Sessions opened before v4.0.5 have no id: they can only be closed by deleting the cookie, for 24 hours after the update.

---

## Where a login leads

With `redirectToHttpReferer: true` (as shipped), to the page the visitor wanted:

1. the one that was asked for and refused: `adminAccessControl` sends to the login page with `?referrerTo=<address>`;
2. otherwise the page of this site the visitor comes from, if it is not one of the login itself (login, logout, access denied);
3. otherwise the home.

`returnUrl(passData)`, shared with the templates as `passData.plugin.adminUsers.returnUrl`, decides it, and `login.ejs` carries it in its form through the failed attempts too. It only gives paths of this site: `getSafeRedirectUrl` refuses anything else, there and again when the form arrives. With `redirectToHttpReferer: false` a login always leads to `defaultLoginRedirectURL`.

---

## Plugin Structure and webPages/ Convention

This plugin follows the **strongly recommended** `webPages/` directory convention for organizing EJS templates:

```
plugins/adminUsers/
├── main.js                    # Plugin logic
├── pluginConfig.default.json5 # Configuration to start from
├── pluginDescription.json5    # Metadata
├── webPages/                  # ⭐ Templates directory (RECOMMENDED)
│   ├── login.ejs              # Login page template
│   └── logout.ejs             # Logout page template
├── adminWebSections/          # Admin sections container directory
│   ├── usersManagment/        # Admin section (symlinked to /core/admin/webPages/)
│   │   ├── index.ejs
│   │   ├── userView.ejs
│   │   ├── userUpsert.ejs
│   │   └── userDelete.ejs
│   └── rolesManagment/        # Admin section (symlinked to /core/admin/webPages/)
│       └── index.ejs
├── userAccount.default.json5  # No users: the first one is created by the wizard
├── userRole.default.json5     # The four built-in roles
├── userManagement.js          # User management logic
└── roleManagement.js          # Role management logic

/data/adminUsers/              # The live files, readable only by the user running the CMS
├── pluginConfig.json5
├── userAccount.json5          # User data storage
├── userRole.json5             # Role definitions
└── closedSessions.json5       # Sessions ended by a logout, until they would have expired
```

No other plugin opens these files: roles are given by `getRoles()` of the shared object, and `needsLogin(page)` says whether a page is in a folder of `loggedReservedPrefix`.

### Why webPages/ Directory?

The `webPages/` directory provides:

- ✅ **Clear organization** - Separates template files from logic code
- ✅ **Easy maintenance** - All templates in one predictable location
- ✅ **Consistency** - Follows ital8cms best practices
- ✅ **Scalability** - Better structure as plugin grows with more pages

### Template Loading Pattern

All templates are loaded using this pattern in `main.js`:

```javascript
// Define default template path (using webPages/ convention)
const defaultLoginPage = path.join(__dirname, 'webPages', 'login.ejs');

// Allow theme customization (optional but recommended)
if (myPluginSys) {
  const themeSys = myPluginSys.getThemeSys();
  if (themeSys) {
    loginPage = themeSys.resolvePluginTemplatePath(
      'adminUsers',
      'login',
      defaultLoginPage,
      'template.ejs'
    );
    customCss = themeSys.getPluginCustomCss('adminUsers', 'login');
  }
}

// Render template
ctx.body = await ejs.renderFile(loginPage, ejsData);
```

This pattern:
1. Uses `webPages/` for default templates
2. Allows theme override via `themeSys.resolvePluginTemplatePath()`
3. Supports custom CSS injection from themes
4. Provides fallback if theme customization doesn't exist

**Note:** The `webPages/` directory is a **convention, not a requirement**. However, it is **strongly recommended** for all plugins that serve HTML pages to maintain consistency across the ital8cms ecosystem.


