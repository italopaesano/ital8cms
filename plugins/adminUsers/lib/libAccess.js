// in questo file vi sarà il codice per gesire l'a sessione .

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const loadJson5 = require('../../../core/loadJson5');
const getPluginDataFolder = require('../../../core/pluginDataFolder');
const { isAuthenticated } = require('../../../core/isAuthenticated');
const closedSessions = require('./closedSessions');
const bcrypt = require('bcryptjs');// serve per calcolare l' hash della passord

const userAccountPath = path.join(getPluginDataFolder(path.join(__dirname, '..')), 'userAccount.json5');

/**
 * Hash valido ma di una password che nessuno conosce.
 *
 * Serve a pareggiare il TEMPO del ramo « utente inesistente » (REVIEW.md → C3):
 * prima, se lo username non esisteva, `bcrypt.compare` non veniva eseguito e la
 * risposta arrivava in pochi millisecondi, mentre per uno username valido ne
 * servivano ~100 — la lentezza è lo scopo di bcrypt. La differenza è misurabile
 * da fuori, quindi diceva a un estraneo QUALI username esistono.
 *
 * È una costante e non un hash calcolato al caricamento: calcolarlo costerebbe
 * ~100 ms a ogni boot per ottenere lo stesso effetto.
 */
const EQUALIZER_HASH = '$2b$10$gszyYxZsw6FFoAZsYFderu.07bfObh5O.w3/fJJqe.kfkk8g.PFRu';

async function autenticate( username ,password){

    // Carica i dati utente ad ogni chiamata per riflettere modifiche al file (es. utenti aggiunti da test o admin)
    const usersAccounts = loadJson5(userAccountPath);

    // Mappa SENZA prototipo (REVIEW.md → B4): indicizzare con input utente un
    // oggetto normale restituisce anche `constructor`, `toString`, `valueOf` e
    // compagnia, che sono *truthy*. Con `constructor` come username il controllo
    // di esistenza passava, `.hashPassword` era `undefined`, e
    // `bcrypt.compare(password, undefined)` RIGETTAVA — un 500 su un endpoint
    // pubblico e non autenticato, provocabile con una parola. Misurato: la stessa
    // cosa con `toString` e `__proto__`.
    const users = Object.assign(Object.create(null), usersAccounts.users || {});

    // `Object.hasOwn` è la difesa che copre la classe intera, non il caso singolo.
    const record = Object.hasOwn(users, username || '') ? users[username] : null;
    const storedHash = record && typeof record.hashPassword === 'string' ? record.hashPassword : null;

    if (!username || !password || !storedHash) {
        // Si confronta comunque, contro l'hash equalizzatore: il ramo « utente
        // inesistente » deve costare quanto quello « password sbagliata ».
        await bcrypt.compare(String(password || ''), EQUALIZER_HASH);
        return false;
    }

    return bcrypt.compare(password, storedHash);
}

// ── Session ↔ account ──────────────────────────────────────────────────────
//
// A session is a signed cookie that lives up to 24 hours, and it used to carry the
// roles copied at login. Whoever was demoted, deleted or given a new password kept
// the old powers until it expired, including the power to give them back to oneself.
// So the account is the only source: every request compares the session with it.

/** Accounts as last read, and the identity of the file they were read from. */
let accountsCache = { fileId: null, users: null };
let readFailureLogged = false;

/**
 * Current accounts. The file is read again only when it changes: an atomic write
 * gives it a new inode, a hand edit a new date.
 *
 * If it cannot be read (a typo left by a hand edit), the last good copy stays in
 * use and the log says so once: locking everybody out would also lock out whoever
 * has to repair it.
 */
async function currentAccounts() {
    try {
        const stat = await fs.promises.stat(userAccountPath, { bigint: true });
        const fileId = `${stat.ino}:${stat.mtimeNs}:${stat.size}`;
        if (fileId !== accountsCache.fileId) {
            accountsCache = { fileId, users: loadJson5(userAccountPath).users || {} };
        }
        readFailureLogged = false;
    } catch (error) {
        if (!readFailureLogged) {
            console.error('[adminUsers] userAccount.json5 illeggibile: si usano gli ultimi dati validi. '
                + `Correggi il file. (${error.message})`);
            readFailureLogged = true;
        }
    }
    return accountsCache.users || {};
}

/** Changes with the password. Derived from the hash and its random salt: it reveals neither. */
function credentialsFingerprint(account) {
    return crypto.createHash('sha256').update(String(account.hashPassword)).digest('base64url').slice(0, 22);
}

function findAccount(users, username) {
    return Object.hasOwn(users, String(username)) ? users[username] : null;
}

function toSessionUser(username, account) {
    return { username, email: account.email, roleIds: account.roleIds || [] };
}

/**
 * Binds the session to an account. The only way to log someone in: a session
 * written by hand has no fingerprint, and the next request closes it.
 *
 * @param {object} ctx
 * @param {string} username - already authenticated by the caller
 * @returns {Promise<boolean>} false if the account does not exist
 */
async function openSession(ctx, username) {
    const account = findAccount(await currentAccounts(), username);
    if (!account) return false;

    ctx.session.authenticated = true;
    ctx.session.user = toSessionUser(username, account);
    ctx.session.credentials = credentialsFingerprint(account);
    // What a logout closes. A second login from the same browser keeps it, so that the
    // logout closes the copies of the first cookie too.
    ctx.session.id ||= crypto.randomBytes(16).toString('base64url');
    return true;
}

/** What koa-session does when no `maxAge` is set. */
const ONE_DAY = 24 * 60 * 60 * 1000;

/**
 * Ends a session for good. The only way to log someone out: `ctx.session = null` empties
 * this browser, and leaves every copy of the cookie valid until it expires.
 */
async function closeSession(ctx) {
    const { id, maxAge } = ctx.session || {};
    ctx.session = null;
    if (id) await closedSessions.add(id, maxAge === 'session' ? null : Date.now() + (maxAge || ONE_DAY));
}

/**
 * Aligns an authenticated session with its account: roles and email are refreshed,
 * and the session is closed if the account is gone, its password has changed, or this is
 * a copy of a session that somebody has logged out of.
 * Called by the core on every request, before anything reads the session.
 *
 * Closing removes the login data and keeps `ctx.session`: templates read it.
 */
async function revalidateSession(ctx) {
    if (!isAuthenticated(ctx)) return;

    const { username } = ctx.session.user;
    const account = findAccount(await currentAccounts(), username);

    if (!account || ctx.session.credentials !== credentialsFingerprint(account) || closedSessions.isClosed(ctx.session.id)) {
        delete ctx.session.authenticated;
        delete ctx.session.user;
        delete ctx.session.credentials;
        delete ctx.session.id;
        return;
    }

    // Assigned only when different: a write would send the cookie again every time.
    const fresh = toSessionUser(username, account);
    if (JSON.stringify(fresh) !== JSON.stringify(ctx.session.user)) ctx.session.user = fresh;
}

module.exports = {
    autenticate: autenticate,
    openSession,
    closeSession,
    revalidateSession,
} 