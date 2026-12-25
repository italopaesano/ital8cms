// This file follows the JSON5 standard - comments and trailing commas are supported
'use strict';

/**
 * httpsManager.js
 *
 * Gestisce l'intero ciclo di vita dei server HTTP/HTTPS di ital8cms:
 *   - Analisi certificato TLS all'avvio (scadenza, soglie warning/critical)
 *   - Avvio server HTTP e/o HTTPS in base alla configurazione
 *   - Hot reload certificati senza riavvio (file guardati a intervalli + setSecureContext)
 *   - Endpoint ACME HTTP-01 challenge per rinnovo Let's Encrypt
 *
 * Esportazione:
 *   start(app, router, ital8Conf)  — funzione principale, chiamata da index.js
 */

const http             = require('http');
const https            = require('https');
const fs               = require('fs');
const path             = require('path');
const { X509Certificate } = require('crypto');

const PROJECT_ROOT = path.join(__dirname, '..');


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// ANALISI CERTIFICATO
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Estrae il valore CN da una stringa Distinguished Name.
 * Gestisce sia il formato "\n" che "," come separatore (varia per versione Node.js).
 * @param {string} dnString - es. "CN=example.com\nO=Let's Encrypt\nC=US"
 * @returns {string}
 */
function extractCN(dnString) {
  const parts = dnString.split(/[,\n]/);
  const cnPart = parts.find(p => p.trim().startsWith('CN='));
  return cnPart ? cnPart.trim().replace('CN=', '').trim() : dnString;
}

/**
 * Analizza il certificato TLS e logga informazioni su soggetto, emittente e scadenza.
 * Emette warning o errore critico se il certificato è prossimo alla scadenza.
 * In caso di errore di lettura/parsing, logga un warning e continua.
 *
 * @param {string} certPath - Percorso assoluto al file certificato (.pem)
 * @param {object} ital8Conf - Configurazione principale ital8cms
 */
function analyzeCert(certPath, ital8Conf) {
  try {
    const certData = fs.readFileSync(certPath);
    const cert     = new X509Certificate(certData);

    const expiryDate  = new Date(cert.validTo);
    const now         = new Date();
    const daysLeft    = Math.floor((expiryDate - now) / (1000 * 60 * 60 * 24));
    const dateStr     = expiryDate.toISOString().split('T')[0];

    const subjectCN   = extractCN(cert.subject);
    const issuerCN    = extractCN(cert.issuer);
    const isSelfSigned = cert.subject === cert.issuer;

    const warningDays  = ital8Conf.https?.expiryWarningDays  ?? 60;
    const criticalDays = ital8Conf.https?.expiryCriticalDays ?? 15;

    console.log('[HTTPS] ─────────────────────────────────────────');
    console.log(`[HTTPS] Certificato: ${subjectCN}`);
    console.log(`[HTTPS] Emittente:   ${issuerCN}`);
    if (isSelfSigned) {
      console.log('[HTTPS] ⓘ  Certificato self-signed (sviluppo locale)');
    }
    console.log(`[HTTPS] Scade il:    ${dateStr} (tra ${daysLeft} giorni)`);

    if (daysLeft <= 0) {
      console.error(`[HTTPS] 🔴 CRITICAL: certificato SCADUTO da ${Math.abs(daysLeft)} giorni → eseguire: certbot renew`);
    } else if (daysLeft <= criticalDays) {
      console.error(`[HTTPS] 🔴 CRITICAL: scade tra ${daysLeft} giorni (soglia critica: ${criticalDays}) → eseguire SUBITO: certbot renew`);
    } else if (daysLeft <= warningDays) {
      console.warn(`[HTTPS]  ⚠  WARNING: scade tra ${daysLeft} giorni (soglia: ${warningDays}) → eseguire: certbot renew`);
    } else {
      console.log('[HTTPS] ✓  Certificato OK');
    }
    console.log('[HTTPS] ─────────────────────────────────────────');

  } catch (err) {
    console.warn(`[HTTPS] ⚠  Impossibile analizzare il certificato: ${err.message}`);
  }
}


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// HOT RELOAD CERTIFICATI
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Ricarica il certificato quando cambia, senza riavvio.
 *
 * I file si guardano a intervalli, seguendo ogni volta i collegamenti. `fs.watch` non
 * basta: osserva il file a cui il collegamento portava all'AVVIO, mentre certbot ne scrive
 * uno nuovo e sposta il collegamento, e chi lo sostituisce con un rename lascia
 * l'osservatore sul file vecchio. Fino alla v4.0.4 il certificato rinnovato non veniva
 * caricato, e i visitatori vedevano scadere quello di prima.
 *
 * Certificato e chiave sono due file, scritti in due momenti: si ricarica quando per due
 * sguardi di seguito non è cambiato più niente. Se non sono ancora una coppia, si tiene il
 * vecchio e si riprova al prossimo cambiamento.
 *
 * @param {import('https').Server} httpsServer - Server HTTPS su cui chiamare setSecureContext
 * @param {string} certPath - Percorso assoluto al file certificato
 * @param {string} keyPath  - Percorso assoluto al file chiave privata
 * @param {string|null} caPath - Percorso assoluto alla CA intermedia (null se assente)
 * @param {object} ital8Conf  - Configurazione principale ital8cms
 */
function setupHotReload(httpsServer, certPath, keyPath, caPath, ital8Conf) {
  const everyMs = Math.max(500, ital8Conf.https?.hotReload?.debounceMs ?? 2000);
  const files = [certPath, keyPath, caPath].filter(Boolean);

  // ctime too: a key that becomes readable (chmod) is a change to try again after.
  const look = async () => (await Promise.all(files.map((file) => fs.promises.stat(file)
    .then(({ ino, size, mtimeMs, ctimeMs }) => [ino, size, mtimeMs, ctimeMs].join('-'), () => 'missing')))).join(' ');

  const reload = async () => {
    try {
      const [cert, key, ca] = await Promise.all(files.map((file) => fs.promises.readFile(file)));
      httpsServer.setSecureContext({ ...(ital8Conf.https.tlsOptions || {}), cert, key, ...(caPath ? { ca } : {}) });
      console.log('[HTTPS] Certificato ricaricato (hot reload)');
      analyzeCert(certPath, ital8Conf);
    } catch (err) {
      console.error(`[HTTPS] Il certificato è cambiato ma non si può usare, resta quello di prima: ${err.message}`);
    }
  };

  let [last, inUse, busy] = [null, null, false];
  const watch = async () => {
    if (busy) return;
    busy = true;
    const now = await look();
    if (inUse === null) inUse = now; // what the server started with
    else if (now === last && now !== inUse) {
      inUse = now;
      await reload();
    }
    last = now;
    busy = false;
  };
  watch();
  setInterval(watch, everyMs).unref(); // it must not keep a closing process alive

  console.log(`[HTTPS] Hot reload attivo — i file si guardano ogni ${everyMs}ms`);
}


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// ACME HTTP-01 CHALLENGE
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Restituisce il percorso assoluto alla directory dei token ACME challenge.
 * La struttura è: {webroot}/.well-known/acme-challenge/
 * Compatibile con certbot --webroot -w {webroot}.
 *
 * @param {object} ital8Conf
 * @returns {string|null} Percorso assoluto, o null se acmeChallenge non configurato
 */
function getChallengeDir(ital8Conf) {
  const webroot = ital8Conf.https?.acmeChallenge?.webroot;
  if (!webroot) return null;
  return path.resolve(PROJECT_ROOT, webroot, '.well-known', 'acme-challenge');
}

/**
 * Forma di un token ACME http-01: base64url, 16-128 caratteri.
 *
 * È una WHITELIST, e la differenza rispetto a `path.basename` non è stilistica.
 * `basename` non è una difesa da path traversal: è una funzione che estrae
 * l'ultimo segmento di un percorso, e l'ultimo segmento di
 * `/.well-known/acme-challenge/..` è la stringa `..`, che restituisce tale e
 * quale. Da lì `path.join(dir, '..')` risale alla cartella padre e
 * `readFileSync` su una directory lancia EISDIR — vedi REVIEW.md → A7.
 * Una whitelist non ha casi limite: o il nome ha questa forma, o non si legge
 * niente.
 */
const ACME_TOKEN_SHAPE = /^[A-Za-z0-9_-]{16,128}$/;

/**
 * Legge il contenuto di un token ACME, oppure restituisce null.
 *
 * Unico punto in cui si tocca il filesystem per le challenge: lo usano SIA il
 * server HTTP grezzo del redirect SIA la rotta Koa, che prima avevano due copie
 * della stessa logica — e la correzione di A7 avrebbe dovuto essere applicata
 * due volte, che è il modo in cui una correzione ne raggiunge una sola.
 *
 * Non fa `existsSync` prima di leggere, di proposito: la lettura dentro
 * try/catch copre « non esiste » (ENOENT), « è una directory » (EISDIR) e
 * « non ho i permessi » (EACCES) con un solo ramo, e non ha la finestra fra il
 * controllo e l'uso che esiste quando si interrogano due volte il filesystem.
 *
 * @param {string} challengeDir - Directory assoluta dei token
 * @param {string} rawToken     - Il nome del token, come arriva dalla richiesta
 * @returns {string|null} Contenuto del token, o null se non servibile
 */
function readAcmeToken(challengeDir, rawToken) {
  if (!challengeDir || typeof rawToken !== 'string') return null;
  if (!ACME_TOKEN_SHAPE.test(rawToken)) return null;

  try {
    return fs.readFileSync(path.join(challengeDir, rawToken), 'utf8');
  } catch (_) {
    return null;
  }
}

/**
 * Estrae il nome del token dall'URL di una richiesta al path ACME.
 *
 * `req.url` è il target grezzo: contiene la query string, che va tolta prima di
 * guardare il nome (`/.well-known/acme-challenge/tok?x=1` ha come ultimo
 * segmento `tok?x=1`, che la whitelist rifiuterebbe — correttamente, ma
 * rifiutando anche una richiesta legittima con una query in coda).
 *
 * @param {string} rawUrl
 * @returns {string} L'ultimo segmento del path, o stringa vuota
 */
function acmeTokenFromUrl(rawUrl) {
  const pathOnly = String(rawUrl || '').split(/[?#]/)[0];
  return pathOnly.slice(pathOnly.lastIndexOf('/') + 1);
}

/**
 * Hostname sintatticamente plausibile: lettere, cifre, punti e trattini.
 *
 * Serve anche quando `publicHost` non è configurato: l'header `Host` lo scrive
 * il client, e un valore fuori da questa forma non deve finire in un header
 * `Location`. (Il parser HTTP di Node rifiuta già CR/LF nella request line,
 * quindi questa è difesa in profondità, non l'unica barriera.)
 */
const HOSTNAME_SHAPE = /^[A-Za-z0-9.-]{1,253}$/;

/**
 * Decide l'host su cui puntare il redirect 301.
 *
 * `Host` è scelto dal CLIENT: fidarsene significa che chiunque può ottenere un
 * 301 del tuo sito verso un dominio arbitrario (REVIEW.md → A7). Con
 * `https.publicHost` configurato l'host diventa un dato dell'installazione e
 * non della richiesta; senza, si conserva il comportamento storico ma solo per
 * valori di forma plausibile.
 *
 * @param {string|undefined} hostHeader - `req.headers.host`
 * @param {string} publicHost           - `https.publicHost` ("" = non configurato)
 * @returns {string} Hostname da usare nel Location
 */
function resolveRedirectHost(hostHeader, publicHost) {
  const requested = String(hostHeader || '').split(':')[0];

  if (publicHost) {
    // Configurato: l'unico valore ammesso è quello. Il confronto serve solo a
    // non riscrivere inutilmente un Host già corretto (anche con altro case).
    return requested.toLowerCase() === publicHost.toLowerCase() ? requested : publicHost;
  }

  return HOSTNAME_SHAPE.test(requested) ? requested : 'localhost';
}

/**
 * Registra la route ACME challenge nel router Koa.
 * Deve essere chiamata prima delle istanze koa-classic-server in index.js
 * per garantire la priorità (il router Koa viene eseguito prima di koa-classic-server).
 *
 * Path fisso (RFC 8555): GET /.well-known/acme-challenge/:token
 *
 * Se la directory dei token non esiste viene creata automaticamente con un warning.
 * Se webroot non è configurato l'endpoint viene disabilitato con un warning.
 *
 * @param {import('@koa/router')} router - Router Koa (@koa/router)
 * @param {object} ital8Conf
 */
function setupAcmeChallengeRoute(router, ital8Conf) {
  if (!ital8Conf.https?.acmeChallenge?.enabled) return;

  const webroot = ital8Conf.https.acmeChallenge.webroot;
  if (!webroot) {
    console.warn('[HTTPS] acmeChallenge.enabled = true ma webroot non configurato → endpoint ACME disabilitato');
    return;
  }

  const challengeDir = getChallengeDir(ital8Conf);

  // Auto-crea la directory se non esiste (certbot la crea lui, ma meglio essere pronti)
  if (!fs.existsSync(challengeDir)) {
    fs.mkdirSync(challengeDir, { recursive: true });
    console.warn(`[HTTPS] ⚠  Directory ACME challenge creata automaticamente: ${challengeDir}`);
  }

  router.get('/.well-known/acme-challenge/:token', (ctx) => {
    const token = readAcmeToken(challengeDir, ctx.params.token);

    if (token === null) {
      ctx.status = 404;
      ctx.body   = 'Token not found';
      return;
    }

    ctx.type = 'text/plain';
    ctx.body = token;
  });

  console.log(`[HTTPS] ACME challenge: /.well-known/acme-challenge/:token → ${challengeDir}`);
}

/**
 * Crea il server HTTP minimale che redirige su HTTPS (301).
 * Se acmeChallenge è abilitato, le richieste al path ACME vengono servite
 * direttamente (prima del redirect) per permettere il rinnovo del certificato.
 *
 * @param {number} httpsPort  - Porta HTTPS di destinazione del redirect
 * @param {object} ital8Conf
 * @returns {import('http').Server}
 */
function createHttpRedirectServer(httpsPort, ital8Conf) {
  const portSuffix       = httpsPort === 443 ? '' : ':' + httpsPort;
  const challengeDir     = getChallengeDir(ital8Conf);
  const acmeEnabled      = ital8Conf.https?.acmeChallenge?.enabled && challengeDir;
  const publicHost       = ital8Conf.https?.publicHost || '';

  if (!publicHost) {
    console.warn('[HTTPS] ⚠  https.publicHost non configurato: il redirect 301 usa l\'header Host della richiesta, che è scelto dal client. Impostarlo per chiudere l\'open redirect (REVIEW.md → A7).');
  }

  return http.createServer((req, res) => {
    // Questo server NON passa dall'applicazione Koa: non ha davanti né il gate
    // dei path canonici né il safety net che Koa mette attorno agli handler.
    // Un'eccezione qui risalirebbe a `uncaughtException`, dove
    // core/processSafetyNet.js chiude il processo con respawn: false — cioè una
    // richiesta malformata spegnerebbe il sito (REVIEW.md → A7). Il try/catch
    // non è prudenza generica: è l'unico strato che questo codice ha.
    try {
      // ACME challenge ha priorità assoluta sul redirect 301.
      if (acmeEnabled && req.url.startsWith('/.well-known/acme-challenge/')) {
        const token = readAcmeToken(challengeDir, acmeTokenFromUrl(req.url));

        if (token !== null) {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(token);
          return;
        }

        // Un token assente o malformato risponde 404 e NON ricade sul redirect:
        // rimandare una challenge su HTTPS la fa fallire comunque (il
        // certificato è proprio quello che si sta tentando di ottenere), e
        // allinea questo ramo alla rotta Koa, che il 404 lo dava già.
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Token not found');
        return;
      }

      // Redirect 301 HTTP → HTTPS
      const hostname = resolveRedirectHost(req.headers.host, publicHost);
      res.writeHead(301, { 'Location': 'https://' + hostname + portSuffix + req.url });
      res.end();
    } catch (err) {
      console.warn(`[HTTPS] errore nel server di redirect (${req.method} ${req.url}): ${err.message}`);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Internal Server Error');
    }
  });
}


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// WARNING CERTIFICATI MANCANTI
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Emette un warning visivo prominente (box ASCII) quando uno o entrambi i file
 * certificato TLS configurati in ital8Config.json5 non esistono su disco.
 *
 * Distingue tra cert mancante, key mancante, o entrambi, per facilitare
 * la diagnosi. Mostra i comandi esatti per risolvere il problema.
 *
 * @param {string[]} missingLabels - Array con i label dei file mancanti
 *                                   (sottoinsieme di ['certFile', 'keyFile'])
 * @param {string} certConfPath    - Valore di https.certFile in ital8Config.json5
 * @param {string} keyConfPath     - Valore di https.keyFile  in ital8Config.json5
 * @param {number} httpPort        - Porta HTTP su cui il server farà il fallback
 */
function warnMissingCertificates(missingLabels, certConfPath, keyConfPath, httpPort) {
  const certMissing = missingLabels.includes('certFile');
  const keyMissing  = missingLabels.includes('keyFile');

  const certLine = `[HTTPS]    certFile: ${certConfPath}${certMissing ? '  ← non trovato' : ''}`;
  const keyLine  = `[HTTPS]    keyFile:  ${keyConfPath}${keyMissing  ? '  ← non trovato' : ''}`;

  const lines = [
    '[HTTPS] ══════════════════════════════════════════════════════════',
    '[HTTPS]  ⚠  HTTPS abilitato ma certificat' + (missingLabels.length === 1 ? 'o mancante' : 'i mancanti'),
    '[HTTPS] ══════════════════════════════════════════════════════════',
    certLine,
    keyLine,
    '[HTTPS]',
    '[HTTPS]  Opzione A — genera un certificato self-signed (sviluppo locale):',
    '[HTTPS]',
    '[HTTPS]    mkdir -p certs',
    '[HTTPS]    openssl req -x509 -newkey rsa:2048 \\',
    '[HTTPS]      -keyout certs/privkey.pem \\',
    '[HTTPS]      -out certs/fullchain.pem \\',
    '[HTTPS]      -days 365 -nodes \\',
    '[HTTPS]      -subj "/CN=localhost" \\',
    '[HTTPS]      -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"',
    '[HTTPS]',
    '[HTTPS]  Opzione B — disabilita HTTPS in ital8Config.json5:',
    '[HTTPS]',
    '[HTTPS]    "https": { "enabled": false }',
    '[HTTPS]',
    `[HTTPS]  ▶ Avvio in HTTP puro sulla porta ${httpPort} (fallback)`,
    '[HTTPS] ══════════════════════════════════════════════════════════',
  ];

  console.warn(lines.join('\n'));
}


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// ERRORE DI BIND — PORTA PRIVILEGIATA (EACCES)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Emette un box ASCII prominente quando un server non riesce a mettersi in
 * ascolto perché la porta è privilegiata (< 1024) e il processo non ha i
 * permessi necessari (errore di sistema EACCES). Stessa filosofia di
 * warnMissingCertificates(): prominente, actionable, difficile da ignorare.
 *
 * A differenza del warning sui certificati (che fa fallback a HTTP), qui NON
 * esiste un fallback sensato: se il bind fallisce il server non può servire.
 * La funzione si limita a spiegare il problema; la decisione di terminare il
 * processo (process.exit) spetta al chiamante (onListenError in start()).
 *
 * @param {number} port - Porta su cui il bind è fallito (es. 80, 443)
 * @param {string} role - Ruolo del server, per il messaggio (es. 'HTTP', 'HTTPS')
 */
function warnPrivilegedPort(port, role) {
  const line = '[SERVER] ' + '═'.repeat(58);
  const lines = [
    '',
    line,
    `[SERVER]  🔴  Impossibile avviare il server ${role}: porta ${port} riservata`,
    line,
    `[SERVER]    La porta ${port} è privilegiata (< 1024): il sistema operativo`,
    '[SERVER]    ne consente il bind solo a processi con privilegi elevati (root)',
    '[SERVER]    o con la capability CAP_NET_BIND_SERVICE.',
    '[SERVER]    Errore di sistema: EACCES (permission denied).',
    '[SERVER]',
    '[SERVER]  Opzione A — usa una porta ≥ 1024 + reverse proxy (consigliato):',
    '[SERVER]',
    '[SERVER]    in ital8Config.json5:  "httpPort": 3000',
    '[SERVER]    poi metti nginx/Caddy davanti a servire su 80/443.',
    '[SERVER]',
    '[SERVER]  Opzione B — concedi a Node il bind sulle porte basse (Linux):',
    '[SERVER]',
    "[SERVER]    sudo setcap 'cap_net_bind_service=+ep' $(which node)",
    '[SERVER]    (da rieseguire dopo ogni aggiornamento di Node)',
    '[SERVER]',
    '[SERVER]  Opzione C — avvia con privilegi elevati (sconsigliato in produzione):',
    '[SERVER]',
    '[SERVER]    sudo npm start',
    '[SERVER]',
    '[SERVER]  ▶ Avvio interrotto (impossibile servire senza il bind della porta).',
    line,
    '',
  ];
  console.error(lines.join('\n'));
}


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// ERRORE DI BIND — PORTA GIÀ OCCUPATA (EADDRINUSE)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Emette un box ASCII prominente quando un server non riesce a mettersi in
 * ascolto perché la porta è già occupata da un altro processo (errore di
 * sistema EADDRINUSE). Gemella di warnPrivilegedPort(): stessa filosofia,
 * prominente e actionable.
 *
 * Mostra come individuare il processo che occupa la porta (lsof/ss/fuser),
 * come liberarla, e come cambiare porta in ital8Config.json5. Come per la
 * porta privilegiata, NON esiste fallback: la decisione di terminare il
 * processo (process.exit) spetta al chiamante (onListenError in start()).
 *
 * @param {number} port - Porta su cui il bind è fallito (già in uso)
 * @param {string} role - Ruolo del server, per il messaggio (es. 'HTTP', 'HTTPS')
 */
function warnPortInUse(port, role) {
  const line = '[SERVER] ' + '═'.repeat(58);
  const lines = [
    '',
    line,
    `[SERVER]  🔴  Impossibile avviare il server ${role}: porta ${port} già in uso`,
    line,
    `[SERVER]    Un altro processo è già in ascolto sulla porta ${port}. Due strade:`,
    '[SERVER]    liberare quella porta, oppure avviare ital8cms su una porta diversa.',
    '[SERVER]',
    '[SERVER]  Opzione A — scopri quale processo occupa la porta (Linux/macOS):',
    '[SERVER]',
    `[SERVER]    sudo lsof -i :${port}`,
    `[SERVER]    sudo ss -ltnp 'sport = :${port}'`,
    `[SERVER]    sudo fuser ${port}/tcp`,
    '[SERVER]',
    '[SERVER]  Opzione B — libera la porta terminando quel processo:',
    '[SERVER]',
    `[SERVER]    sudo fuser -k ${port}/tcp        # oppure: kill <PID> trovato sopra`,
    '[SERVER]    (verifica prima che non sia un\'altra istanza di ital8cms da fermare)',
    '[SERVER]',
    '[SERVER]  Opzione C — usa un\'altra porta in ital8Config.json5:',
    '[SERVER]',
    '[SERVER]    "httpPort": 3001            // oppure  "https": { "port": ... }',
    '[SERVER]',
    '[SERVER]  ▶ Avvio interrotto (porta non disponibile).',
    line,
    '',
  ];
  console.error(lines.join('\n'));
}


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// FUNZIONE PRINCIPALE
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Avvia l'infrastruttura server HTTP/HTTPS di ital8cms.
 * Sostituisce il blocco START/END HTTP/HTTPS SERVER SETUP di index.js.
 *
 * Scenari gestiti:
 *   1. https.enabled = false          → HTTP puro su httpPort
 *   2. https.enabled = true (cert OK) → HTTPS su https.port
 *       + AutoRedirectHttpPortToHttpsPort = true  → HTTP su httpPort redirige 301 a HTTPS
 *       + AutoRedirectHttpPortToHttpsPort = false → HTTP su httpPort serve l'app completa
 *   3. https.enabled = true (cert KO) → console.error + fallback a HTTP puro su httpPort
 *
 * Funzionalità aggiuntive (configurabili in ital8Config.json5):
 *   - Analisi certificato TLS all'avvio (scadenza, warning, critical)
 *   - Hot reload certificati senza riavvio
 *   - Endpoint ACME HTTP-01 challenge per rinnovo Let's Encrypt
 *
 * @param {import('koa')} app          - Istanza Koa
 * @param {import('@koa/router')} router - Router Koa (priority middleware)
 * @param {object} ital8Conf           - Configurazione principale ital8cms
 * @returns {Array<http.Server|https.Server>} Array dei server creati (per graceful shutdown)
 */
function start(app, router, ital8Conf) {

  // Array dei server creati, restituito al chiamante per il graceful shutdown
  const servers = [];

  // ── Handler comune per gli errori di bind (evento 'error' di listen) ──────
  // Senza un handler 'error' esplicito, un fallimento di listen() — porta
  // privilegiata senza permessi (EACCES), porta già occupata (EADDRINUSE),
  // indirizzo non valido, ecc. — verrebbe rilanciato da Node come eccezione
  // NON catturata, crashando il processo con uno stack trace grezzo. Qui lo
  // trasformiamo in un messaggio chiaro e in un'uscita pulita (process.exit(1)):
  // un bind fallito non ha fallback sensato (senza porta non si può servire).
  const onListenError = (err, port, role) => {
    if (err && err.code === 'EACCES') {
      warnPrivilegedPort(port, role);
    } else if (err && err.code === 'EADDRINUSE') {
      warnPortInUse(port, role);
    } else {
      console.error(`[SERVER] 🔴 Server ${role}: impossibile mettersi in ascolto sulla porta ${port} — ${(err && (err.code || err.message)) || 'errore sconosciuto'}`);
    }
    process.exit(1);
  };

  // Registra la route ACME challenge nel router (prioritaria su koa-classic-server)
  setupAcmeChallengeRoute(router, ital8Conf);

  if (ital8Conf.https && ital8Conf.https.enabled) {

    // ── Risoluzione percorsi certificati ─────────────────────────────────────
    const certPath = path.resolve(PROJECT_ROOT, ital8Conf.https.certFile);
    const keyPath  = path.resolve(PROJECT_ROOT, ital8Conf.https.keyFile);
    const caPath   = ital8Conf.https.caFile
      ? path.resolve(PROJECT_ROOT, ital8Conf.https.caFile)
      : null;

    // ── Verifica esistenza file certificati (pre-emptiva, distingue i casi) ──
    const missingCertFiles = [];
    if (!fs.existsSync(certPath)) missingCertFiles.push('certFile');
    if (!fs.existsSync(keyPath))  missingCertFiles.push('keyFile');

    if (missingCertFiles.length > 0) {
      warnMissingCertificates(
        missingCertFiles,
        ital8Conf.https.certFile,
        ital8Conf.https.keyFile,
        ital8Conf.httpPort
      );
      const httpServer = http.createServer(app.callback());
      httpServer.on('error', (err) => onListenError(err, ital8Conf.httpPort, 'HTTP'));
      httpServer.listen(ital8Conf.httpPort, () => {
        console.log('server started on port: ' + ital8Conf.httpPort);
      });
      servers.push(httpServer);
      return servers;
    }

    // ── Caricamento certificati TLS ───────────────────────────────────────────
    let tlsConfig = null;
    try {
      tlsConfig = {
        ...(ital8Conf.https.tlsOptions || {}),
        cert: fs.readFileSync(certPath),
        key:  fs.readFileSync(keyPath),
      };
      if (caPath) tlsConfig.ca = fs.readFileSync(caPath);
    } catch (certError) {
      console.error('[HTTPS] Errore nel caricamento dei certificati: ' + certError.message);
      console.error('[HTTPS] Fallback: avvio in HTTP puro sulla porta ' + ital8Conf.httpPort);
      const httpServer = http.createServer(app.callback());
      httpServer.on('error', (err) => onListenError(err, ital8Conf.httpPort, 'HTTP'));
      httpServer.listen(ital8Conf.httpPort, () => {
        console.log('server started on port: ' + ital8Conf.httpPort + '  (HTTP - HTTPS fallback)');
      });
      servers.push(httpServer);
      return servers;
    }

    // ── Analisi certificato (solo se caricato con successo) ───────────────────
    analyzeCert(certPath, ital8Conf);

    // ── Avvio server HTTPS ────────────────────────────────────────────────────
    const httpsServer = https.createServer(tlsConfig, app.callback());
    httpsServer.on('error', (err) => onListenError(err, ital8Conf.https.port, 'HTTPS'));
    httpsServer.listen(ital8Conf.https.port, () => {
      console.log('server started on HTTPS port: ' + ital8Conf.https.port);
    });
    servers.push(httpsServer);

    // ── Hot reload certificati ────────────────────────────────────────────────
    if (ital8Conf.https.hotReload && ital8Conf.https.hotReload.enabled) {
      setupHotReload(httpsServer, certPath, keyPath, caPath, ital8Conf);
    }

    // ── Server HTTP ───────────────────────────────────────────────────────────
    if (ital8Conf.https.AutoRedirectHttpPortToHttpsPort) {
      // Server HTTP minimale: redirect 301 → HTTPS (con gestione ACME challenge)
      const httpRedirectServer = createHttpRedirectServer(ital8Conf.https.port, ital8Conf);
      httpRedirectServer.on('error', (err) => onListenError(err, ital8Conf.httpPort, 'HTTP (redirect 301)'));
      httpRedirectServer.listen(ital8Conf.httpPort, () => {
        console.log('HTTP port ' + ital8Conf.httpPort + ' → redirect 301 to HTTPS port ' + ital8Conf.https.port);
      });
      servers.push(httpRedirectServer);
    } else {
      // Server HTTP completo in parallelo all'HTTPS
      const httpServer = http.createServer(app.callback());
      httpServer.on('error', (err) => onListenError(err, ital8Conf.httpPort, 'HTTP'));
      httpServer.listen(ital8Conf.httpPort, () => {
        console.log('server started on HTTP port: ' + ital8Conf.httpPort);
      });
      servers.push(httpServer);
    }

  } else {

    // ── HTTPS disabilitato: HTTP puro (comportamento originale) ───────────────
    const httpServer = http.createServer(app.callback());
    httpServer.on('error', (err) => onListenError(err, ital8Conf.httpPort, 'HTTP'));
    httpServer.listen(ital8Conf.httpPort, () => {
      console.log('server started on port: ' + ital8Conf.httpPort);
    });
    servers.push(httpServer);
  }

  return servers;
}


// `start` è la superficie usata da index.js. Gli altri tre sono esportati per i
// presìdi di REVIEW.md → A7: un handler esposto a Internet senza Koa davanti
// deve essere verificabile in isolamento, senza certificati né spawn.
module.exports = { start, createHttpRedirectServer, readAcmeToken, resolveRedirectHost };
