<!-- ital8doc v1-1 · tipo: README · lang: it · rev: 3 · ref -->
> 🌐 Italian reference edition (always up to date). English `README.md` is a stub until release.
# adminAccessControl

Sistema di **controllo accessi basato su pattern** per gestire i permessi su tutte le pagine e rotte di ital8cms. Risoluzione automatica delle priorità, protezione obbligatoria delle rotte e interfaccia admin per editare le regole.

> 📖 Deep-dive (architettura dei componenti, sistema di validazione, default policy, migrazione, troubleshooting, best practice): vedi [`EXPLAIN.it.md`](./EXPLAIN.it.md).

## Cosa fa

- **Pattern matching:** esatto, wildcard (`*`, `**`) e regex.
- **Priorità automatica:** nei conflitti decide il tipo di pattern (esatto, regex, `*`, `**`).
- **Campo `access` obbligatorio:** tutte le rotte dei plugin DEVONO dichiarare i requisiti di accesso.
- **Architettura ibrida:** regole JSON per le pagine + protezione a livello di codice (campo `access`) per le rotte dei plugin.
- **`baseline` di zona in codice:** ogni zona dello spazio URL porta il proprio minimo d'accesso, indipendente da questo file. Il pannello admin resta protetto **a qualunque `adminPrefix`** e anche con `accessControl.json5` svuotato, illeggibile o cancellato.
- **Segnaposti di percorso `{{…}}`:** i pattern nominano la **zona**, non il prefisso concreto.
- **Admin UI:** editor visuale con sintassi JSON5.
- **Validazione al boot:** previene configurazioni errate (il server non parte se invalide).
- **Regole hardcoded immutabili:** le protezioni core non sono modificabili dalla UI.

## File di configurazione: `accessControl.json5`

```json5
// This file follows the JSON5 standard - comments and trailing commas are supported
{
  "version": "1.0.0",

  // REGOLE HARDCODED — documentazione leggibile, NON la fonte di verità:
  // il pannello è protetto dal `baseline` della zona, scritto in codice.
  "hardcodedRules": {
    "{{admin}}/**": {              // {{admin}} → ital8Config.json5 → adminPrefix
      "requiresAuth": true,
      "allowedRoles": [0, 1],   // solo root (0) e admin (1)
      "priority": 100,           // opzionale: auto-calcolata se omessa
      "editable": false
    }
    // … più quattro regole con allowedRoles: [0] per le sezioni riservate a root:
    // pagesManagment, pluginsManagment, systemSettings, themesManagment/install.ejs
  },

  // REGOLE CUSTOM (definite dall'utente, gestite via admin UI)
  "customRules": {
    "/my-protected-page": { "requiresAuth": true, "allowedRoles": [0, 1, 102] },
    "{{pluginPages}}/adminUsers/userProfile.ejs": { "requiresAuth": true, "allowedRoles": [] },
    "/public/**": { "requiresAuth": false, "allowedRoles": [] },
    "regex:^/download/.*\\.pdf$": { "requiresAuth": true, "allowedRoles": [0, 1, 2] }
  },

  // DEFAULT POLICY (quando nessuna regola matcha)
  "defaultPolicy": {
    "action": "allow",   // "allow" | "deny" | "requireAuth"
    "redirectOnDenied": "/pluginPages/adminUsers/login.ejs"
  }
}
```

**Campi di una regola:**

| Campo | Obbligo | Tipo | Descrizione |
|-------|---------|------|-------------|
| `requiresAuth` | sì | Boolean | Se serve l'autenticazione |
| `allowedRoles` | sì | Array\<Number\> | ID dei ruoli abilitati (vuoto = tutti gli autenticati) |
| `priority` | no | Number | Priorità manuale (auto-calcolata se omessa) |
| `editable` | no | Boolean | Marca le regole hardcoded (`false` = immutabile) |

## Segnaposti di percorso e `baseline` di zona

Un pattern può nominare la **zona** invece del prefisso concreto. `{{admin}}` si
risolve al caricamento leggendo `ital8Config.json5`: cambiare `adminPrefix` in
`backoffice` sposta la regola insieme al pannello, invece di lasciarla orfana.

| Segnaposto | Zona | Risolve da |
|---|---|---|
| `{{admin}}` | pannello admin | `adminPrefix` |
| `{{adminThemeResources}}` | risorse del tema admin | `adminThemeResourcesPrefix` |
| `{{api}}` | rotte dei plugin: **qui non serve**, vedi *Le regole valgono per le pagine* | `apiPrefix` |
| `{{pluginPages}}` | pagine dei plugin | `pluginPagesPrefix` |
| `{{publicThemeResources}}` | risorse del tema pubblico | `publicThemeResourcesPrefix` |
| `{{views}}` | views | `viewsPrefix` |
| `{{site}}` | sito pubblico (`/`) | — |

Tre proprietà da conoscere:

- **Vocabolario chiuso.** Un segnaposto sconosciuto o malformato è un **errore**,
  mai un letterale: un pattern che non si capisce non diventa silenziosamente una
  regola che non protegge niente.
- **I letterali continuano a funzionare.** `/admin/**` resta valido; il segnaposto
  è migliore perché non va tenuto allineato a mano.
- **Le forme senza estensione sono DERIVATE.** Con `hideExtension` acceso per una
  zona, una regola su `login.ejs` copre anche `login` senza che vada scritta due volte.

Sopra le regole c'è il **`baseline` di zona**, scritto in `core/pathZoneResolver.js`
e non in questo file: è il minimo d'accesso della zona. Una regola può solo
**stringerlo**, mai allentarlo — una regola che negasse l'autenticazione in zona
`admin` viene segnalata al caricamento e il `baseline` vince comunque. Conseguenza:
se questo file viene svuotato o cancellato, il pannello **resta protetto**.

Un ruleset che il sistema non sa applicare **non fa partire il CMS** (box
`[ACCESS]`), e una modifica che non passerebbe il boot **non può essere salvata
dalla GUI**: sono gli stessi controlli.

→ Registro di decisione: [`docs/decisions/path-zones.it.md`](../../docs/decisions/path-zones.it.md)

## Pattern matching e priorità automatica

| Tipo | Priorità | Esempio | Matcha |
|------|----------|---------|--------|
| Esatto | 1000 | `/admin/users` | solo `/admin/users` |
| Regex (prefisso `regex:` obbligatorio) | 500 | `regex:^/download/.*\\.pdf$` | `/download/file.pdf` |
| Wildcard singolo `*` | 300 | `/admin/*` | `/admin/users` (non `/admin/users/edit`) |
| Wildcard ricorsivo `**` | 100 | `/admin/**` | `/admin/users`, `/admin/users/edit` (tutti i livelli) |

Quando più pattern matchano lo stesso URL decide il **tipo**: `Esatto (1000) > Regex (500) > Wildcard-singolo (300) > Wildcard-ricorsivo (100)`. Per `/admin/users`, l'esatto vince sul `/admin/**`. Fra due dello stesso tipo vince il primo scritto nel file, non il più lungo: se ne serve un altro ordine, si scrive `priority`.

### Una pagina, tutti i suoi nomi

Una regola protegge la **pagina**, non un modo di scriverne l'indirizzo:

- `/area/` e `/area/index.ejs` sono la stessa pagina (i file indice sono quelli di `ital8Config.json5 → indexFiles`): una regola su uno vale per l'altro. Vale anche una regola su `/area`, senza barra finale, che però può solo aggiungere una protezione (con `hideExtension` acceso `/area` è anche la pagina `/area.ejs`: per proteggere soltanto quella si scrive `/area.ejs`);
- con `hideExtension` acceso, `/area/pagina` e `/area/pagina.ejs` sono la stessa;
- l'indirizzo è letto come lo legge il server dei file: `/riservat%61/x` è `/riservata/x`. Un indirizzo che non si può decodificare riceve 400;
- un pattern si può scrivere in chiaro (`/perché/**`) o copiare dal browser (`/perch%C3%A9/**`). Lo spazio si scrive sempre `%20`.

Se due regole della stessa forza danno risposte diverse per due nomi della stessa pagina, vale la più severa.

### Le regole valgono per le pagine

Una rotta `/api/…` non passa da qui: chi può chiamarla lo decide il plugin a cui appartiene, col campo `access`. Una regola scritta solo per quelle rotte non proteggerebbe nulla, quindi il pannello **la rifiuta** dicendo perché; se è già nel file, il CMS parte e la segnala nel log. Una regola larga come `/**` va bene: vale per tutte le pagine.

## Campo `access` obbligatorio nelle rotte dei plugin

**CRITICO:** ogni rotta di un plugin **DEVE** includere il campo `access`, e il valore dev'essere un **oggetto**.

Una rotta che non lo dichiara — campo assente, `null`, una stringa, un array — **non viene registrata**: `pluginSys.loadRoutes()` la salta ed emette un warning al boot che nomina plugin, metodo e path. Il boot **prosegue**, coerentemente con il boot graceful dei plugin: la svista di un plugin non toglie il sito a chi l'ha installato. La rotta però non esiste, quindi non è nemmeno raggiungibile senza controllo di accesso.

> Fino alla v3.13.0 questa documentazione parlava di « errore fatale al boot ». Quel gate non è mai esistito nel codice: la rotta veniva **registrata senza il controllo di autenticazione**, cioè funzionante e aperta. Il gate è stato implementato in v3.14.0, nella forma *salta + avvisa*.

```javascript
getRouteArray() {
  return [
    { method: 'GET', path: '/public-page',
      access: { requiresAuth: false, allowedRoles: [] },          // pubblica
      handler: async (ctx) => { ctx.body = 'Public content'; } },
    { method: 'POST', path: '/admin/delete-user',
      access: { requiresAuth: true, allowedRoles: [0, 1] },        // solo root/admin
      handler: async (ctx) => { /* ... */ } }
  ];
}
```

**Pattern comuni:**

| Accesso | Configurazione |
|---------|----------------|
| Pubblico (no auth) | `{ requiresAuth: false, allowedRoles: [] }` |
| Tutti gli autenticati | `{ requiresAuth: true, allowedRoles: [] }` |
| Solo admin | `{ requiresAuth: true, allowedRoles: [0, 1] }` |
| Solo root | `{ requiresAuth: true, allowedRoles: [0] }` |
| Ruoli specifici | `{ requiresAuth: true, allowedRoles: [0, 1, 102, 105] }` |

## Default policy

Quando un URL non matcha alcun pattern, decide la `defaultPolicy`:

| `action` | Comportamento |
|----------|---------------|
| `"allow"` | Tutti possono accedere (default) |
| `"deny"` | Nessuno può accedere (403 per tutti) |
| `"requireAuth"` | Solo autenticati (redirect al login se non loggato) |

Chi deve prima entrare è mandato a `redirectOnDenied` con `?referrerTo=<pagina chiesta>`: la pagina di login di `adminUsers` lo usa per portarlo lì dopo il login. Una pagina di login propria può fare lo stesso, purché controlli che sia un percorso del sito (`passData.plugin.adminUsers.returnUrl(passData)` lo fa).

## Admin UI

Accesso: `/admin/adminAccessControl/` (ruoli root/admin `[0, 1]`). Editor JSON5 dell'intero file con validazione al salvataggio (sintassi, esistenza ruoli, validità pattern, regole senza effetto), protezione delle regole hardcoded (mostrate ma non modificabili) e reference dei pattern. Al salvataggio valido le regole vengono salvate e il middleware si ricarica.

## Per gli altri plugin

`pluginSys.getSharedObject('adminAccessControl').checkAccess(url, user)` restituisce la stessa decisione del middleware (`{ allowed, reason, … }`) senza effetti. `url` è il percorso come lo restituisce `pathWithoutPrefix(ctx.path, globalPrefix)`: senza prefisso e decodificato; `user` è `sessionUser(ctx)`. La usa il menu del pannello per nascondere le sezioni che l'utente non può aprire.

## API (route, ruoli `[0, 1]`)

| Metodo | Path | Descrizione |
|--------|------|-------------|
| `GET` | `/api/adminAccessControl/rules` | Tutte le regole (hardcoded + custom) |
| `GET` | `/api/adminAccessControl/rules-json` | `accessControl.json5` come stringa |
| `POST` | `/api/adminAccessControl/rules` | Salva le regole modificate (valida prima) |
| `POST` | `/api/adminAccessControl/test-access` | Dice che cosa succede a un visitatore (`roleIds`, oppure `anonymous: true`) su un indirizzo. Per le pagine risponde dalle regole, per `/api/…` da ciò che dichiara il plugin |

## File

| File | Scopo |
|------|-------|
| `main.js` | Logica plugin, middleware, endpoint |
| `accessControl.json5` | Regole di accesso (hardcoded + custom) · vivo, git-ignored |
| `accessControl.default.json5` | Fonte di verità committata, da cui il vivo è materializzato al boot |
| `migrations/` | Migrazioni dei config del pacchetto (vedi `migrations/CHANGELOG.md`) |
| `lib/accessManager.js` | Logica core, creazione middleware, caricamento regole |
| `core/patternMatcher.js` *(del core, condiviso)* | Motore di pattern matching + calcolo priorità |
| `lib/ruleValidator.js` | Motore di validazione (sintassi, ruoli, conflitti, pattern) |
| `adminWebSections/adminAccessControl/index.ejs` | Editor visuale |
| `webPages/access-denied.ejs` | Pagina 403 custom |
