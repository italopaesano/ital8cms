


const fs = require('fs');
const path = require('path');
const loadJson5 = require('../../core/loadJson5');
const getPluginDataFolder = require('../../core/pluginDataFolder');
const { isAuthenticated, sessionUser } = require('../../core/isAuthenticated');
const { validatePassword } = require('../../core/passwordPolicy');
const { updateJson5Serialized } = require('../../core/json5UpdateQueue');
const escapeHtml = require('../../core/escapeHtml');
const { pathWithoutPrefix, pathWithPrefix } = require('../../core/pathZoneResolver');

const ital8Conf = loadJson5(path.join(__dirname, '../../ital8Config.json5'));// questo serve a caricare le impostazioni generali del modulo ed in particolare lìapi Prefix

const libAccess = require('./lib/libAccess');

let pluginConfig = loadJson5(path.join(getPluginDataFolder(__dirname), 'pluginConfig.json5'));// let perchè questa varibile può cambiare di valore 
const pluginName = path.basename(  __dirname );// restituisce il nome della directory che contiene il file corrente e che è anche il nome del plugin
const sharedObject = {};// ogetto che avrà gliogetti condiviso con gli altri plugin ES {dbApi: newdbApi} 

const userManagement = require('./userManagement');// necessario per gestire gli utenti
const roleManagement = require('./roleManagement');// necessario per gestire i ruoli custom

let myPluginSys = null;// riferimento al sistema dei plugin per accedere a themeSys

/**
 * Validates that a redirect URL is a safe internal path.
 * Prevents Open Redirect attacks by ensuring the URL is relative to the same origin.
 * Per URL non sicuri/assenti il fallback è la radice PREFISSATA col globalPrefix
 * (es. "/<globalPrefix>/"), non la radice nuda "/" — che sotto globalPrefix non è
 * servita; senza globalPrefix il fallback resta "/". I path validi sono lasciati
 * intatti (includono già il prefix se provengono da una navigazione reale).
 * @param {string} url - The URL to validate
 * @returns {string} The original URL if safe, or the (prefixed) root as fallback
 */
function getSafeRedirectUrl(url) {
  const fallback = ital8Conf.globalPrefix ? `${ital8Conf.globalPrefix}/` : '/';
  if (!url || typeof url !== 'string') return fallback;
  const trimmed = url.trim();
  // Must be a relative path starting with /
  if (!trimmed.startsWith('/')) return fallback;
  // Block protocol-relative URLs (//evil.com) and backslash variants (/\evil.com)
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return fallback;
  return trimmed;
}

function loadPlugin(pluginSys, pathPluginFolder){
  //console.log( 'sharedObject: ', sharedObject );
  myPluginSys = pluginSys;// memorizzo il riferimento per usarlo nelle route handlers
};

function installPlugin(){

};

function uninstallPlugin(){

};

function upgradePlugin(){

};

/** Is this logical path under a `loggedReservedPrefix`, where only logged users go? */
function needsLogin(logicalPath) {
  // Both sides are read the same way: a folder can be written "/perch%C3%A9" here too.
  return pluginConfig.custom.loggedReservedPrefix.some((prefix) => logicalPath.startsWith(pathWithoutPrefix(prefix)));
}

function getMiddlewareToAdd( app ){// qui saranno elencati i Middleware che poi verranno aggiunti all'instanza di koa.js, app è l'istanza : const app = new koa();

  //const koaSession = require('koa-session').default || require('koa-session');;// dipendenza di questo plugin

  const middlewareArray = Array();

  middlewareArray.push( // ritorna un array di midlware

    async (ctx, next) => {// questo midlware permette laccessp a determinati prefix solo a gli utenti loggati
      // The reserved prefixes are LOGICAL paths: comparing the raw ctx.path, they never
      // matched under a globalPrefix, and /privat%65/ was served to anyone.
      if (needsLogin(pathWithoutPrefix(ctx.path, ital8Conf.globalPrefix))) {
        if (!isAuthenticated(ctx)) {
          ctx.status = 401;
          ctx.body = { message: 'Accesso negato. Effettua il login per accedere a questa risorsa.' };
          return; // Interrompi l'esecuzione del middleware
        }
      }
      await next();
 
    }
  );

  return middlewareArray;
}

// Pages of the login itself: coming from one of these, one was going nowhere in particular.
const LOGIN_PAGES = /\/(adminUsers\/(login|logout)|adminAccessControl\/access-denied)(\.ejs)?$/;

/**
 * Where a login leads: to the page that was asked for (`?referrerTo=`, written by whoever
 * refused it) or to the one the visitor comes from. Always a path of this site, or the home.
 */
function returnUrl({ ctx, query }) {
  let wanted = query.referrerTo;
  if (typeof wanted !== 'string') {
    // The Referer is a whole address: until v4.0.4 it was refused as if it were of another site.
    const from = URL.parse(ctx.get('referer'));
    wanted = from && from.host === ctx.host ? from.pathname + from.search : '';
  }
  const safe = getSafeRedirectUrl(wanted);
  return LOGIN_PAGES.test(safe.split(/[?#]/)[0]) ? getSafeRedirectUrl('') : safe;
}

function getObjectToShareToWebPages(){// restituisce un ogetto che sarà condiviso con i modori di template come sotto ogetto fi PassData.plugin.['nomePlugin']

  return { returnUrl };
}

function getObjectToShareToOthersPlugin( pluginName ){// pluginName = nome dell'altro plugin con cui sarà condiviso questo serve a creare comportamenti personalizati in base al plugin con cui si condivi

  return {
    openSession: libAccess.openSession,             // log someone in
    closeSession: libAccess.closeSession,           // log them out
    revalidateSession: libAccess.revalidateSession, // installed by index.js, before the router
    // Role ids and names, for whoever validates `allowedRoles`: nobody else opens
    // userRole.json5. Throws if the file cannot be read.
    getRoles: () => loadJson5(path.join(getPluginDataFolder(__dirname), 'userRole.json5')).roles || {},
    needsLogin, // for whoever publishes the addresses of the pages
  };
}

function setSharedObject( pluginName, object ){// pluginName = nome dell'altro plugin con cui sarà condiviso questo serve a creare comportamenti personalizati in base al plugin con cui si condivi

  sharedObject[pluginName] = object;// creo un ogetto con otributi con ilnome del plugin

}

function getRouteArray(){// restituirà un array contenente tutte le rotte che poi saranno aggiunte al cms
  
  const routeArray = Array();
  //ES.
  routeArray.push(
    // NOTA: La pagina GET /login è ora servita automaticamente dal Plugin Pages System
    // URL: /pluginPages/adminUsers/login.ejs
    // File sorgente: /plugins/adminUsers/webPages/login.ejs

    { // POST /login - Endpoint per autenticazione utenti (pubblico)
      method: 'POST',
      path: '/login',
      access: {
        requiresAuth: false,
        allowedRoles: [], // Pubblico, tutti possono tentare il login
        // Pubblica per necessità, ma è IL varco della superficie riservata:
        // con `npm run cli -- reserved stop` risponde 404 come tutto il resto
        // di ciò che sta dietro l'autenticazione.
        isAuthEntryPoint: true
      },
      handler: async (ctx) => {//
        const { username, password, referrerTo } = ctx.request.body;

        // ── Rate limiting anti brute-force (Livello 1: guard via oggetto condiviso) ──
        // Il plugin rateLimiter è OPZIONALE: se assente o disattivo, getSharedObject
        // restituisce null e il login funziona identico (degradazione graziosa).
        const rl = myPluginSys && myPluginSys.getSharedObject('rateLimiter');
        if (rl) {
          const verdict = rl.checkCtx(ctx, 'adminLogin');
          if (verdict.blocked) {// IP attualmente bloccato: non processare il login
            ctx.redirect(`${ital8Conf.globalPrefix}/${ital8Conf.pluginPagesPrefix}/${pluginName}/login.ejs?error=rateLimited&retryAfter=${verdict.retryAfterSeconds}&referrerTo=${encodeURIComponent(getSafeRedirectUrl(referrerTo))}`);
            return;
          }
        }

        // Un endpoint PUBBLICO non deve poter rispondere 500 per un input
        // malformato (REVIEW.md → B4): `autenticate` non lancia più, ma il
        // try/catch resta come regola generale — qui dentro si leggono file e si
        // calcolano hash, e qualunque errore deve diventare un login fallito, non
        // uno stack trace e un 500 che distingue gli input dagli altri.
        let autenticato = false;
        try {
          autenticato = await libAccess.autenticate( username, password );
        } catch (err) {
          console.error(`[adminUsers] errore durante l'autenticazione: ${err.message}`);
          autenticato = false;
        }

        if( autenticato ){// login riuscito

          // Login riuscito: azzera i contatori di rate limit per questo IP
          if (rl) rl.recordSuccessCtx(ctx, 'adminLogin');

          if (!(await libAccess.openSession(ctx, username))) {
            console.error(`[adminUsers] autenticazione riuscita ma utente non trovato: ${username}`);
            ctx.status = 500;
            ctx.body = 'Internal Server Error';
            return;
          }

          // Ruota il token CSRF al cambio di privilegi (login): impedisce il riuso
          // di un token emesso nella sessione anonima. Plugin csrfProtection opzionale
          // (se assente/disattivo getSharedObject ritorna null → nessuna rotazione).
          const csrf = myPluginSys && myPluginSys.getSharedObject('csrfProtection');
          if (csrf) csrf.rotateToken(ctx);

          if(pluginConfig.custom.redirectToHttpReferer){// se è impostata questa variabile la redirezione avverrà nella pagina dalla quale è partita il click per l appagina di login
            ctx.redirect(getSafeRedirectUrl(referrerTo));
          }else{// altrimenti rediriggo la pagina in un url di default definito nella configurazione
            // Prefissa col globalPrefix se è un path interno (inizia con "/"); un
            // eventuale URL assoluto/esterno configurato è lasciato intatto.
            const defaultDest = pluginConfig.custom.defaultLoginRedirectURL;
            ctx.redirect(pathWithPrefix(defaultDest, ital8Conf.globalPrefix));
          }
          return;

        }else{//login fallito
          //console.log('----------------login fallito --------------');

          // Login fallito: registra il tentativo (può far scattare uno short/long block)
          if (rl) rl.recordFailureCtx(ctx, 'adminLogin');

          ctx.redirect(`${ital8Conf.globalPrefix}/${ital8Conf.pluginPagesPrefix}/${pluginName}/login.ejs?error=invalid&referrerTo=${encodeURIComponent(getSafeRedirectUrl(referrerTo))}`);// se il login fallissce si viene reindirizzati nella pagina di login
          return;

        }
        /* ctx.body = await ejs.renderFile( loginPage, ejsData);
        ctx.set('Content-Type', 'text/html'); */
       }
    },
    { // GET /logged - Test endpoint per verificare stato autenticazione (pubblico)
      method: 'GET',
      path: '/logged',
      access: {
        requiresAuth: false,
        allowedRoles: [], // Pubblico, utile per test
        // Pubblica, ma rivela l'esistenza del sistema di autenticazione →
        // appartiene alla superficie riservata (404 con `reserved stop`).
        isAuthEntryPoint: true
      },
      handler: async (ctx) => {
        // ── JSON minimo (REVIEW.md → C1) ─────────────────────────────────────
        //
        // Prima stampava `JSON.stringify(ctx.session)` — in ENTRAMBI i rami, non
        // solo in quello autenticato come riportava la scheda. Non sono « i dati
        // dell'utente »: è TUTTA la sessione, incluso il `csrfToken` che
        // csrfProtection custodisce lì proprio perché non sia leggibile. È la
        // sessione del chiamante, quindi non è una fuga fra utenti — ma è il
        // proprio token CSRF messo in un corpo di risposta, da cui può finire nei
        // log di un proxy o nella cronologia del browser.
        //
        // Che fosse un endpoint di DEBUG rimasto acceso lo diceva il codice
        // stesso: `${ctx.session.user}` produceva la stringa `[object Object]`.
        ctx.type = 'json';

        if (!isAuthenticated(ctx)) {
          ctx.body = { authenticated: false };
          return;
        }

        ctx.body = {
          authenticated: true,
          username: sessionUser(ctx).username,
        };
      }
    },
    // NOTA: La pagina GET /logout è ora servita automaticamente dal Plugin Pages System
    // URL: /pluginPages/adminUsers/logout.ejs
    // File sorgente: /plugins/adminUsers/webPages/logout.ejs
    { // POST /logout - Endpoint per logout (pubblico, ma tipicamente usato da utenti autenticati)
      method: 'POST',
      path: '/logout',
      access: {
        requiresAuth: false,
        allowedRoles: [], // Pubblico, chiunque può chiamare logout
        // Varco di uscita: senza il marcatore resterebbe l'unico endpoint di
        // adminUsers raggiungibile a superficie chiusa.
        isAuthEntryPoint: true
      },
      handler: async (ctx) => {//
        const {referrerTo } = ctx.request.body;
        await libAccess.closeSession(ctx);
        /* ctx.body = 'Logout effettuato con successo';
        ctx.type = 'text'; */
        ctx.redirect(getSafeRedirectUrl(referrerTo));
       }
    },
    { // GET /userList - Lista tutti gli utenti (solo admin)
      method: 'GET',
      path: '/userList',
      access: {
        requiresAuth: true,
        allowedRoles: [0, 1] // Solo root e admin
      },
      handler: async (ctx) => {//
        const userFilePath = path.join(getPluginDataFolder(__dirname), 'userAccount.json5');
        try {
          const userAccount = loadJson5(userFilePath);
          ctx.body = Object.entries(userAccount.users).map(([username, userData]) => ({//CON QUESTE ISTRUZIONI GENERO UN ARRAY CONTENETE OGETTI CON DUE CAMPI username , roleIds
            username: escapeHtml(username),
            roleIds: userData.roleIds  // Array di ruoli
          }));
        } catch (error) {
          ctx.status = 500;
          ctx.body = { error: `Unable to retrieve users list: ${error}` };
        }

        ctx.type = 'application/json'; // oppure semplicemente 'json'
       }
    },
    { // GET /userInfo - Dettagli specifico utente (solo admin)
      method: 'GET',
      path: '/userInfo',
      access: {
        requiresAuth: true,
        allowedRoles: [0, 1] // Solo root e admin
      },
      handler: async (ctx) => {//
        const username = ctx.query.username; //username pasatocon la queystrng
        const userFilePath = path.join(getPluginDataFolder(__dirname), 'userAccount.json5');
        try {
          const userAccount = loadJson5(userFilePath);
          if (!username || !userAccount.users[username]) {
            ctx.status = 404;
            ctx.body = { error: 'User not found' };
            ctx.type = 'application/json';
            return;
          }
          const userData = { ...userAccount.users[username] };
          userData.hashPassword = undefined;// non voglioesporre l'hashPassword per ragioni di sicurezza
          // Sanitizzazione server-side: escape campi stringa per prevenire XSS
          if (userData.email) userData.email = escapeHtml(userData.email);
          console.log('userAccount[username]', userData);
          ctx.body = userData;//ATTENZIONE CONSIGLIATO NON USARE JSON.stringify() , come -->  ctx.body = JSON.stringify(userAccount.users[username]); vedi articolo --> https://chatgpt.com/share/67e8e119-aa58-8012-ba93-0a69499c9186
        } catch (error) {
          ctx.status = 500;
          ctx.body = { error: `Unable to retrieve users Info: ${error}` };
        }

        ctx.type = 'application/json'; // oppure semplicemente 'json'
       }
    },
    { // GET /roleList - Lista tutti i ruoli (hardcoded + custom) (solo admin)
      method: 'GET',
      path: '/roleList',
      access: {
        requiresAuth: true,
        allowedRoles: [0, 1] // Solo root e admin
      },
      handler: async (ctx) => {//
        const roleFilePath = path.join(getPluginDataFolder(__dirname), 'userRole.json5');
        try {
          const roleData = loadJson5(roleFilePath);
          // Sanitizzazione server-side: escape name e description di ogni ruolo
          for (const [roleId, role] of Object.entries(roleData.roles)) {
            if (role.name) role.name = escapeHtml(role.name);
            if (role.description) role.description = escapeHtml(role.description);
          }
          ctx.body = roleData;
        } catch (error) {
          ctx.status = 500;
          ctx.body = { error: 'Unable to retrieve roles list' };
        }

        ctx.type = 'application/json'; // oppure semplicemente 'json'
       }
    },
    //START CRUD USER create update delete user
    { // POST /usertUser - Crea o modifica utente (solo admin)
      method: 'POST',
      path: '/usertUser',
      access: {
        requiresAuth: true,
        allowedRoles: [0, 1] // Solo root e admin
      },
      handler: async (ctx) => {//

        const { username, email, password, roleIds, isNewUser } = ctx.request.body;

        const result = await userManagement.userUsert(username, password, email, roleIds, isNewUser, ctx.session.user.roleIds);
        // Whoever changes their own password here stays logged in; other sessions close.
        if (result.success && username === ctx.session.user.username) await libAccess.openSession(ctx, username);
        ctx.body = result;// result contiene un oggetto con informazioni dell'errore se c'è stato un errore, altrimenti un messaggio di successo
        ctx.type = 'application/json'; // oppure semplicemente 'json'

       }
    },
    { // POST /deleteUser - Elimina un utente (solo admin)
      method: 'POST',
      path: '/deleteUser',
      access: {
        requiresAuth: true,
        allowedRoles: [0, 1] // Solo root e admin; un root lo elimina solo un root
      },
      handler: async (ctx) => {
        ctx.body = await userManagement.deleteUser(ctx.request.body.username, ctx.session.user);
      }
    },
    //START GESTIONE RUOLI CUSTOM
    { // GET /customRoleList - Lista ruoli custom (solo admin)
      method: 'GET',
      path: '/customRoleList',
      access: {
        requiresAuth: true,
        allowedRoles: [0, 1] // Solo root e admin
      },
      handler: async (ctx) => {
        try {
          const customRoles = roleManagement.getCustomRoles();
          ctx.body = customRoles;
        } catch (error) {
          ctx.status = 500;
          ctx.body = { error: `Impossibile recuperare i ruoli custom: ${error}` };
        }
        ctx.type = 'application/json';
      }
    },
    { // GET /hardcodedRoleList - Lista ruoli hardcoded (solo admin)
      method: 'GET',
      path: '/hardcodedRoleList',
      access: {
        requiresAuth: true,
        allowedRoles: [0, 1] // Solo root e admin
      },
      handler: async (ctx) => {
        try {
          const hardcodedRoles = roleManagement.getHardcodedRoles();
          ctx.body = hardcodedRoles;
        } catch (error) {
          ctx.status = 500;
          ctx.body = { error: `Impossibile recuperare i ruoli hardcoded: ${error}` };
        }
        ctx.type = 'application/json';
      }
    },
    { // POST /createCustomRole - Crea nuovo ruolo custom (solo admin)
      method: 'POST',
      path: '/createCustomRole',
      access: {
        requiresAuth: true,
        allowedRoles: [0, 1] // Solo root e admin
      },
      handler: async (ctx) => {
        const { name, description } = ctx.request.body;
        const result = await roleManagement.createCustomRole(name, description);
        ctx.body = result;
        ctx.type = 'application/json';
      }
    },
    { // POST /updateCustomRole - Aggiorna ruolo custom esistente (solo admin)
      method: 'POST',
      path: '/updateCustomRole',
      access: {
        requiresAuth: true,
        allowedRoles: [0, 1] // Solo root e admin
      },
      handler: async (ctx) => {
        const { roleId, name, description } = ctx.request.body;
        const result = await roleManagement.updateCustomRole(roleId, name, description);
        ctx.body = result;
        ctx.type = 'application/json';
      }
    },
    { // POST /deleteCustomRole - Elimina ruolo custom (solo admin)
      method: 'POST',
      path: '/deleteCustomRole',
      access: {
        requiresAuth: true,
        allowedRoles: [0, 1] // Solo root e admin
      },
      handler: async (ctx) => {
        const { roleId } = ctx.request.body;
        const result = await roleManagement.deleteCustomRole(roleId);
        ctx.body = result;
        ctx.type = 'application/json';
      }
    },
    //START GESTIONE PROFILO UTENTE (modifica username e password)
    // NOTA: La pagina GET /userProfile è ora servita automaticamente dal Plugin Pages System
    // URL: /pluginPages/adminUsers/userProfile.ejs
    // File sorgente: /plugins/adminUsers/webPages/userProfile.ejs

    { // GET /getCurrentUser - Dati utente corrente (qualsiasi utente autenticato)
      method: 'GET',
      path: '/getCurrentUser',
      access: {
        requiresAuth: true,
        allowedRoles: [] // Tutti gli utenti autenticati (qualsiasi ruolo)
      },
      handler: async (ctx) => {
        // Usa username dalla sessione (solo utenti autenticati)
        const username = ctx.session.user.username;

        const userFilePath = path.join(getPluginDataFolder(__dirname), 'userAccount.json5');

        try {
          const userAccount = loadJson5(userFilePath);
          const userData = userAccount.users[username];

          if (!userData) {
            ctx.status = 404;
            ctx.body = { error: 'Utente non trovato' };
            return;
          }

          // Carica i ruoli con nome e descrizione
          const roleFilePath = path.join(getPluginDataFolder(__dirname), 'userRole.json5');
          const roleData = loadJson5(roleFilePath);
          const rolesDetails = (userData.roleIds || []).map(roleId => {
            const role = roleData.roles[String(roleId)];
            return {
              id: roleId,
              name: role ? role.name : `ruolo_${roleId}`,
              description: role ? role.description : 'Ruolo non trovato'
            };
          });

          // Non esporre la password hashata
          ctx.body = {
            username,
            email: userData.email,
            roleIds: userData.roleIds,
            roles: rolesDetails
          };
        } catch (error) {
          ctx.status = 500;
          ctx.body = { error: `Errore nel recupero dati utente: ${error}` };
        }

        ctx.type = 'application/json';
      }
    },
    { // POST /updateUserProfile - Aggiorna profilo utente corrente (qualsiasi utente autenticato)
      method: 'POST',
      path: '/updateUserProfile',
      access: {
        requiresAuth: true,
        allowedRoles: [] // Tutti gli utenti autenticati possono modificare il proprio profilo
      },
      handler: async (ctx) => {
        // Usa username dalla sessione (solo utenti autenticati)
        const currentUsername = ctx.session.user.username;

        const { newUsername, newPassword, newEmail, currentPassword } = ctx.request.body;

        // Verifica che la password attuale sia stata fornita
        if (!currentPassword) {
          ctx.body = {
            error: 'La password attuale è obbligatoria per confermare le modifiche.',
            errorField: 'currentPassword'
          };
          return;
        }

        // Verifica che almeno un campo sia da modificare
        if (!newUsername && !newPassword && !newEmail) {
          ctx.body = {
            error: 'Devi specificare almeno un campo da modificare (username, email o password).',
            errorField: null
          };
          return;
        }

        // Verifica la password attuale
        const isPasswordValid = await libAccess.autenticate(currentUsername, currentPassword);
        if (!isPasswordValid) {
          ctx.body = {
            error: 'Password attuale non corretta.',
            errorField: 'currentPassword'
          };
          return;
        }

        const userFilePath = path.join(getPluginDataFolder(__dirname), 'userAccount.json5');

        try {
          const userAccount = loadJson5(userFilePath);

          // Verifica che l'utente esista
          if (!userAccount.users[currentUsername]) {
            ctx.status = 404;
            ctx.body = { error: 'Utente non trovato' };
            return;
          }

          let successMessages = [];
          let usernameChanged = false;
          // Le modifiche vengono RIAPPLICATE sul dato fresco al momento della
          // scrittura (vedi il blocco finale): queste variabili sono il delta.
          let emailChanged = false;
          let passwordHash = null;

          // Modifica username se fornito
          if (newUsername && newUsername !== currentUsername) {
            // Validazione username
            if (newUsername.length < 3) {
              ctx.body = {
                error: 'Il nuovo username deve contenere almeno 3 caratteri.',
                errorField: 'newUsername'
              };
              return;
            }

            if (!/^[a-zA-Z0-9_-]+$/.test(newUsername)) {
              ctx.body = {
                error: 'Il nuovo username può contenere solo lettere, numeri, underscore e trattini.',
                errorField: 'newUsername'
              };
              return;
            }

            // Verifica che il nuovo username non esista già
            if (userAccount.users[newUsername]) {
              ctx.body = {
                error: 'Il nuovo username è già in uso. Scegline un altro.',
                errorField: 'newUsername'
              };
              return;
            }

            // Rinomina l'utente (copia i dati con nuova chiave, elimina vecchia chiave)
            userAccount.users[newUsername] = { ...userAccount.users[currentUsername] };
            delete userAccount.users[currentUsername];

            usernameChanged = true;
            successMessages.push('Username modificato con successo');
          }

          const targetUsername = (newUsername && newUsername !== currentUsername) ? newUsername : currentUsername;

          // Modifica email se fornita
          if (newEmail) {
            // Validazione email
            const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
            if (!emailRegex.test(newEmail)) {
              ctx.body = {
                error: 'Formato email non valido.',
                errorField: 'newEmail'
              };
              return;
            }

            userAccount.users[targetUsername].email = newEmail;
            emailChanged = true;
            successMessages.push('Email modificata con successo');
          }

          // Modifica password se fornita
          if (newPassword) {
            // ── Policy CONDIVISA (REVIEW.md → C4) ──────────────────────
            // Prima qui bastavano 6 caratteri, mentre il wizard ne pretendeva 8
            // con maiuscola, minuscola e cifra, e la creazione utente non
            // controllava NULLA. Tre regole diverse per la stessa cosa: ora una.
            const esitoPassword = validatePassword(newPassword);
            if (!esitoPassword.valid) {
              ctx.body = {
                error: esitoPassword.error,
                errorField: 'newPassword'
              };
              return;
            }

            const bcrypt = require('bcryptjs');
            const hashedPassword = await bcrypt.hash(newPassword, 10);

            userAccount.users[targetUsername].hashPassword = hashedPassword;
            passwordHash = hashedPassword;

            successMessages.push('Password modificata con successo');
          }

          // ── Salvataggio: serializzato e su dato RILETTO (REVIEW.md → B1, B2) ──
          //
          // Prima era `fs.writeFileSync(..., JSON.stringify(userAccount))`, con
          // DUE difetti. (B1) La scrittura non era atomica: `userAccount.json5`
          // contiene tutti gli account con hash e ruoli, è git-ignored per scelta
          // — quindi senza copia nel repo — e una scrittura troncata non è un
          // disservizio, è la perdita dell'accesso al sistema. (B2) Fra la
          // lettura (sopra) e questa riga c'è `await bcrypt.hash`, ~100 ms di
          // lentezza VOLUTA, durante i quali Node esegue altre richieste: due
          // salvataggi concorrenti si basavano sulla stessa copia e uno dei due
          // spariva, con entrambi che leggevano « Modifica riuscita ».
          //
          // Ora il mutatore riceve il contenuto FRESCO dentro la coda del file e
          // riapplica il delta: il rename, l'email e l'hash. Chi arriva secondo
          // vede le modifiche del primo.
          let collisioneRilevata = null;
          const esito = await updateJson5Serialized(userFilePath, (fresh) => {
            const presente = fresh.users[usernameChanged ? currentUsername : targetUsername];
            if (!presente) {
              // L'utente è stato cancellato mentre questa richiesta era in volo.
              // Riscriverlo lo RESUSCITEREBBE: meglio non scrivere e dirlo.
              return null;
            }

            if (usernameChanged) {
              // ⚠️ La collisione va RICONTROLLATA qui, sul dato fresco: il
              // controllo fatto prima dell'`await bcrypt.hash` guardava una copia
              // vecchia del file. Se in quei ~100 ms qualcuno ha creato quello
              // username, l'assegnazione qui sotto ne sovrascriverebbe hash,
              // email e ruoli — e l'handler risponderebbe « riuscito ». È la
              // variante peggiore del lost update che questa coda chiude.
              if (Object.hasOwn(fresh.users, targetUsername)) {
                collisioneRilevata = targetUsername;
                return null;
              }
              fresh.users[targetUsername] = { ...fresh.users[currentUsername] };
              delete fresh.users[currentUsername];
            }
            if (emailChanged) fresh.users[targetUsername].email = newEmail;
            if (passwordHash) fresh.users[targetUsername].hashPassword = passwordHash;

            return fresh;
          });

          if (!esito.written) {
            ctx.status = 409;
            ctx.body = collisioneRilevata
              ? {
                error: `Lo username "${collisioneRilevata}" è stato appena preso da un altro account: `
                  + 'la modifica non è stata salvata.',
                errorField: 'newUsername',
              }
              : { error: 'L\'utente non esiste più: la modifica non è stata salvata.' };
            return;
          }

          // Se username cambiato, invalidare la sessione per forzare il re-login
          if (usernameChanged) {
            await libAccess.closeSession(ctx);
            ctx.body = {
              success: successMessages.join('. ') + '. Verrai reindirizzato alla pagina di login.',
              requireRelogin: true
            };
          } else {
            // Email and password are part of the session: without this, changing
            // one's own password would log out this session too, not only the others.
            await libAccess.openSession(ctx, currentUsername);

            ctx.body = {
              success: successMessages.join('. ') + '.'
            };
          }

        } catch (error) {
          console.error('Errore aggiornamento profilo:', error);
          ctx.status = 500;
          ctx.body = { error: `Errore interno del server: ${error.message}` };
        }

        ctx.type = 'application/json';
      }
    }
  );

  return routeArray;
}

/* 
  restituira una mappa che comechiave avrà la parte della pagina dove eseguire le funzione e come valore la funzione da eseguire 
  la funzione da eseguire avrà come paramentro passData che è l'aogetto contenente tutto ciò che verrà passato alla pagine
 */

function getHooksPage(){



  const HookMap = new Map();

  if(pluginConfig.custom.useLoginStatusBox){ // visualizzo lo LoginStatusBox solo se la corrispettiva variabile è settata nelle impostazioni
    HookMap.set( 'header', (passData) => {
      let message;

      if(passData.ctx.session.user){
        // escapeHtml: difesa in profondità. Lo username è validato alla
        // creazione (`/^[A-Za-z0-9_\-]+$/` in userManagement.js), quindi un `<`
        // non può entrarci per via dell'API — ma questo punto non deve dipendere
        // da un invariante che vive in un altro file. (Censimento di A1.)
        message = `ciao ${escapeHtml(passData.ctx.session.user.username)} <br> <a href="${ital8Conf.globalPrefix}/${ital8Conf.pluginPagesPrefix}/adminUsers/userProfile.ejs">Profilo</a> | <a href="${ital8Conf.globalPrefix}/${ital8Conf.pluginPagesPrefix}/adminUsers/logout.ejs">Logout</a>` ;
      }else{
        message = `non sei loggato <br> <a href="${ital8Conf.globalPrefix}/${ital8Conf.pluginPagesPrefix}/adminUsers/login.ejs">Login</a>`;
      }
      
      return `
      <style>
      #loginStatusBox {
        position: fixed;
        top: 1rem;
        right: 1rem;
        z-index: 1050;
      }
      </style>

      <!-- Riquadro stato login -->
    <div id="loginStatusBox" class="card shadow border-primary">
      <div class="card-body p-2">
        <div id="loginStatus" class="text-end">
          <!-- Contenuto dinamico qui -->
          <span class="text-muted">${ message }</span>
        </div>
      </div>
    </div>
      
        `;
      });

    }
  //fnInPageMap.set( 'body', (passData) => '<h3>ciao a tutti</h3>');
  //fnInPageMap.set('footer', (passData) => '<b>sono nel footer</b>');

  return HookMap;
  
/*   new Map(
    ['body', function(passData) {return 'ciao a tutti';}],
    ['footer', function(passData) {return 'sono nel footer';}]
    ); */
}


module.exports = {

  loadPlugin: loadPlugin,  //questa funzione verrà richiamata per caricare il plugin ogni volta che serve ad esempio ogni volta che si riavviam 
  installPlugin: installPlugin, // questa funzione verrà richiamata per installare il plugin
  uninstallPlugin: uninstallPlugin, // questa funzione verrà richiamata per disinstallare il plugin
  upgradePlugin: upgradePlugin, // questa funzione verrà richiamata quando sarà necessario aggiornare il plugin
  getObjectToShareToWebPages: getObjectToShareToWebPages,
  getObjectToShareToOthersPlugin: getObjectToShareToOthersPlugin,
  setSharedObject: setSharedObject,//setterà l'ogetto che sarà condiviso con tutti i plugin
  pluginName: pluginName,
  getRouteArray: getRouteArray,
  pluginConfig: pluginConfig,
  getHooksPage: getHooksPage,
  getMiddlewareToAdd: getMiddlewareToAdd,
  // Exported for unit testing
  _getSafeRedirectUrl: getSafeRedirectUrl

}