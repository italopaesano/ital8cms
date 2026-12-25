# in questo file devi spiegare le funzionalita del plufin come usarlo ed i dettagli di funzionamento


questo plugin cerca di realizare un semplice modulo di autenticazione 
essendo la sua filosofia minimale non implemento neanche un database ma i dati dei clienti saranno immagzinati in un file .json5

# nota sul redirezione della pagina dopo il login 

Se il login ha successo l'utente torna alla pagina che voleva (`redirectToHttpReferer: true`, com'è spedito). Nell'ordine:

1. quella che aveva chiesto e gli è stata rifiutata perché riservata: `adminAccessControl` manda al login con `?referrerTo=/pagina/chiesta`;
2. altrimenti la pagina di questo sito da cui è arrivato (l'header HTTP `Referer`), se non è una di quelle del login stesso: login, logout, accesso negato;
3. altrimenti la home.

Lo decide `returnUrl(passData)`, che i template trovano in `passData.plugin.adminUsers`. `login.ejs` lo mette nel form come parametro nascosto `referrerTo`; se il login fallisce la pagina viene ricaricata con un messaggio d'errore e lo stesso `referrerTo` nella query string, quindi vale anche per il tentativo successivo:

    /pluginPages/adminUsers/login.ejs?error=invalid&referrerTo=%2Fadmin%2F

Sono ammesse solo pagine di questo sito, scritte come percorsi (`/pagina`): `getSafeRedirectUrl` rifiuta tutto il resto, quando si scrive il form e di nuovo quando torna.

Con `redirectToHttpReferer: false` si va sempre a `defaultLoginRedirectURL`.

# i dati degli utenti vengono immagazinatinel file:
## userAccount.json5
// struttura di esempio del file
```js
//ATTENZIONE PIÙ È BASSO L'ID DEL RUOLO E PIÒ PERMESSI HA UN iD = 0 --> utente Root di defoult ha accesso a tutto
{
  "users": {
      "utente1": {
        "email": "utente1@example.com",
        "hashPassword": "hash_della_password",
        "roleIds": [1]
      },
      "utente2": {
        "email": "utente2@example.com",
        "hashPassword": "hash_della_password",
        "roleIds": [2, 100]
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

## Deleting an account

`deleteUser(username, actor)` in `userManagement.js`, from the page « Elimina » or `POST /api/adminUsers/deleteUser`. A root is deleted only by another root, the last root by nobody, and nobody deletes the account they are using. Whoever was logged in with it is out at the next request. The checks run inside the queue of the file, on its fresh content: two roots deleting each other at the same moment leave one, and an account deleted while somebody was editing it does not come back.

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


