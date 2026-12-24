#!/usr/bin/env node

const net = require('net');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { Command } = require('commander');
const loadJson5 = require('../core/loadJson5');
const resetConfigsToDefault = require('../core/resetConfigsToDefault');
const pkg = require('../package.json');

const DEFAULT_TIMEOUT_MS = 2000;
const DEFAULT_SOCKET_FILENAME = 'ital8cms.sock';

const program = new Command();

program
  .name('ital8cms-cli')
  .description('Control plane client for a running ital8cms instance')
  .version(pkg.version)
  .option('--json', 'output raw JSON instead of human-readable text')
  .option('--config <path>', 'path to ital8Config.json5 (default: ./ital8Config.json5)')
  .option('--socket <path>', 'unix socket path (overrides config)')
  .option('--timeout <ms>', 'connect/read timeout in milliseconds', String(DEFAULT_TIMEOUT_MS))
  .option('--no-wait', 'do not wait for the server to come back after a restart');

// With --json the output is for a program: what the modules of the core tell while they
// work (saveJson5 names every file) goes with the errors.
program.hook('preAction', () => { if (program.opts().json) console.log = console.error; });

program
  .command('status')
  .description('show current ital8cms server status')
  .action(() => sendCommand('status'));

/**
 * `idle` — read-only: may the machine reboot right now?
 *
 * THE EXIT CODE IS THE POINT. This verb exists to be driven by systemd, where
 * `ExecCondition=` reads the exit status and nothing else:
 *
 *   0  go ahead        the site is quiet, nothing in flight, no internal job
 *   1  defer           a veto fired; the reason is on stdout and in the journal
 *   3  nobody answered ital8cms unreachable, or the idleWatch plugin not loaded
 *
 * 3 is NOT a refusal, and keeping it separate is deliberate. If the CMS is down
 * there are no visitors to disturb, so a reboot is free — but the caller must
 * decide that for itself, because « the site is busy » and « I could not ask »
 * are different facts and the second one deserves a line in the nightly mail.
 * Collapsing them would also create a bad loop: a crashed CMS would defer the
 * reboot that might activate the update which repairs it.
 */
const IDLE_EXIT = { GO: 0, DEFER: 1, UNANSWERED: 3 };

function idleExitCodeFor(payload, kind) {
  if (kind !== 'response') return IDLE_EXIT.UNANSWERED;
  if (!payload || payload.ok !== true) {
    return payload && payload.error === 'plugin_unavailable' ? IDLE_EXIT.UNANSWERED : 2;
  }
  return payload.data && payload.data.quiet ? IDLE_EXIT.GO : IDLE_EXIT.DEFER;
}

program
  .command('idle')
  .description('may the machine reboot now? exit 0 = go, 1 = defer, 3 = nobody could answer')
  .action(() => sendCommand('idle', {}, { exitCodeFor: idleExitCodeFor }));

const admin = program.command('admin').description('admin section control (triggers a process restart)');
admin.command('start').description('enable admin section and restart the process').action(() => sendCommand('admin.start'));
admin.command('stop').description('disable admin section and restart the process').action(() => sendCommand('admin.stop'));

const pub = program.command('public').description('public section control (no restart, soft maintenance gate)');
pub.command('start').description('serve public pages normally').action(() => sendCommand('public.start'));
pub.command('stop').description('serve a "be right back" page on all public routes').action(() => sendCommand('public.stop'));

// Superficie riservata: tutto cio che sta dietro l'autenticazione (rotte con
// requiresAuth, varchi isAuthEntryPoint, pannello admin e risorse del tema admin).
// Come `public`, e un gate a runtime: nessun riavvio.
const reserved = program.command('reserved').description('reserved surface control — everything behind authentication (no restart)');
reserved.command('start').description('serve the reserved surface normally').action(() => sendCommand('reserved.start'));
reserved.command('stop').description('answer 404 on login, authenticated routes and the admin panel').action(() => sendCommand('reserved.stop'));

// Filtro delle richieste in ingresso (plugin `sentinel`). Gate a runtime come
// public e reserved: nessun riavvio. Tre stati invece di due — `monitor` e la via
// di fuga da usare quando una regola promossa si rivela sbagliata: ferma
// l'enforcement ma NON perde i dati che servono a capire cosa e andato storto.
const sentinel = program.command('sentinel').description('request filter control — the sentinel plugin (no restart)');
sentinel.command('start').description('filter according to the rules as configured').action(() => sendCommand('sentinel.start'));
sentinel.command('monitor').description('observe and log, but apply no action (back to phase 1)').action(() => sendCommand('sentinel.monitor'));
sentinel.command('stop').description('kill switch: the engine is not even consulted').action(() => sendCommand('sentinel.stop'));

// Prova una richiesta contro le regole in vigore, senza inviarla davvero.
// La domanda che risolve — «perche questa regola non scatta?» — arriva
// tipicamente in SSH mentre si sta scrivendo il file, non dal pannello.
sentinel
  .command('test <path>')
  .description('try a request against the live rules and explain the outcome')
  .option('-X, --method <method>', 'HTTP method', 'GET')
  .option('-A, --user-agent <ua>', 'User-Agent header')
  .option('-H, --header <name:value>', 'extra header (repeatable)', collectHeader, {})
  .option('--ip <address>', 'client IP address')
  .option('--query <string>', 'query string (without the leading ?)')
  .option('--authenticated', 'simulate an authenticated request')
  .option('--roles <ids>', 'comma-separated role ids (implies --authenticated)')
  .option('--status <code>', 'response status, to try outcome rules', (v) => parseInt(v, 10))
  .option('--session-anomaly <kinds>', 'comma-separated session anomalies to simulate '
    + '(uaChanged, fingerprintChanged, networkChanged, ipChanged, scriptClient); implies --authenticated')
  .option('--browser', 'add the headers a real browser sends (Accept, Sec-Fetch-*, sec-ch-ua, ...)')
  .option('-v, --verbose', 'show every rule evaluated, not just the matching one')
  .action((reqPath, cmdOpts) => {
    const headers = { ...cmdOpts.header };
    if (cmdOpts.userAgent) headers['User-Agent'] = cmdOpts.userAgent;

    const roles = cmdOpts.roles
      ? String(cmdOpts.roles).split(',').map((r) => parseInt(r.trim(), 10)).filter(Number.isInteger)
      : undefined;

    // Le anomalie di sessione si DICHIARANO: la domanda è «se questa sessione
    // avesse cambiato User-Agent, la mia regola la prenderebbe?», e non c'è modo
    // di riprodurre la storia di una sessione vera in una prova sintetica.
    const sessionAnomalies = cmdOpts.sessionAnomaly
      ? String(cmdOpts.sessionAnomaly).split(',').map((k) => k.trim()).filter(Boolean)
      : undefined;

    sendCommand('sentinel.test', {
      spec: {
        path: reqPath,
        method: cmdOpts.method,
        headers,
        ip: cmdOpts.ip,
        query: cmdOpts.query,
        authenticated: !!cmdOpts.authenticated || Array.isArray(roles) || Array.isArray(sessionAnomalies),
        roleIds: roles,
        sessionAnomalies,
        status: cmdOpts.status,
        browserProfile: !!cmdOpts.browser,
      },
      verbose: !!cmdOpts.verbose,
    });
  });

function collectHeader(value, previous) {
  const at = value.indexOf(':');
  if (at === -1) bail('client_error', `header non valido: ${value} (attesa la forma "Nome: valore")`);
  return { ...previous, [value.slice(0, at).trim()]: value.slice(at + 1).trim() };
}

// Macro: compone le leve esistenti nell'assetto "sito vetrina".
const publicOnly = program.command('publicOnly').description('showcase preset: public site only (macro over reserved + admin)');
publicOnly.command('on').description('reserved stop + admin stop (restarts)').action(() => sendCommand('publicOnly.on'));
publicOnly.command('off').description('reserved start + admin start (restarts)').action(() => sendCommand('publicOnly.off'));

program
  .command('reset <target>')
  .description('reset a plugin/theme config to defaults (offline: deletes live x.json5, regenerated at next boot)')
  .option('-y, --yes', 'skip the confirmation prompt')
  .option('--theme', 'target is a theme under themes/ (default: a plugin under plugins/)')
  .option('--dry-run', 'show what would be removed without deleting anything')
  .option('--online', 'reset via the running server (hot; triggers a restart) instead of offline filesystem')
  .action(async (target, cmdOpts) => {
    if (cmdOpts.online) {
      if (cmdOpts.dryRun) {
        bail('client_error', '--dry-run non è supportato con --online (il reset online agisce sul server in esecuzione)');
      }
      answerableOrBail(cmdOpts);
      if (!cmdOpts.yes) {
        const onlineEssential = !cmdOpts.theme && loadEssentialPlugins().includes(target);
        if (onlineEssential) {
          process.stdout.write(`\n⚠  "${target}" è ESSENZIALE. Reset ONLINE: rimuove i config vivi e RIAVVIA il server.\n`);
          const typed = await promptLine(`   Per confermare, digita il nome esatto del plugin (${target}): `);
          if (typed.trim() !== target) cancelled('Reset annullato (nome non confermato).');
        } else {
          process.stdout.write(`Reset ONLINE di ${cmdOpts.theme ? 'themes' : 'plugins'}/${target}: rimuove i config vivi e RIAVVIA il server.\n`);
          if (!await confirm('Procedere? [y/N] ')) cancelled('Reset annullato.');
        }
      }
      return sendCommand('reset', { target, theme: !!cmdOpts.theme });
    }
    return doReset(target, cmdOpts);
  });

program
  .command('migrate <target>')
  .description('run pending config migrations for a plugin/theme (or a core config: ital8Config, adminConfig, koaSession)')
  .option('--theme', 'target is a theme under themes/ (default: a plugin under plugins/)')
  .option('--dry-run', 'show which steps would run, without touching anything')
  .option('--confirm-manual', 'mark the current MANUAL step as done by hand and resume the chain')
  .option('-y, --yes', 'skip the confirmation prompt')
  .action(async (target, cmdOpts) => doMigrate(target, cmdOpts));

program
  .command('relocate <plugin>')
  .description('choose which configuration to keep when a plugin has two different ones, in plugins/ and in /data/ (offline)')
  .requiredOption('--keep <copy>', 'data = the one in /data/<plugin>/, plugin = the one in plugins/<plugin>/')
  .action(async (plugin, cmdOpts) => doRelocate(plugin, cmdOpts));

program
  .command('uninstall <plugin>')
  .description('remove the code of a plugin installed from a repository; its data stay in /data/<plugin>/ (offline)')
  .option('-y, --yes', 'skip the confirmation prompt')
  .option('--dry-run', 'show what would be removed without deleting anything')
  .action(async (plugin, cmdOpts) => doRemovePlugin(plugin, cmdOpts, { data: false }));

program
  .command('purge [plugin]')
  .description('remove a plugin AND its data; one that comes with the CMS loses only its data (offline)')
  .option('-y, --yes', 'skip the confirmation prompt')
  .option('--dry-run', 'show what would be removed without deleting anything')
  .option('--list', 'list the data left by plugins that are not installed any more')
  .action(async (plugin, cmdOpts) => {
    if (cmdOpts.list) return doListLeftoverData();
    if (!plugin) bail('client_error', 'quale plugin? (purge <plugin>, oppure purge --list per vedere i dati rimasti senza plugin)');
    return doRemovePlugin(plugin, cmdOpts, { data: true });
  });

program.parseAsync(process.argv).catch((err) => {
  bail('client_error', err.message || String(err));
});

function resolveSocketPath() {
  const opts = program.opts();
  if (opts.socket) return path.resolve(opts.socket);

  const configPath = path.resolve(opts.config || './ital8Config.json5');
  if (!fs.existsSync(configPath)) {
    bail('client_error', `config non trovato: ${configPath} (usa --config <path> o --socket <path>)`);
  }
  let cfg;
  try {
    cfg = loadJson5(configPath);
  } catch (err) {
    bail('client_error', `errore leggendo ${configPath}: ${err.message}`);
  }
  const rawSocketPath = (cfg && cfg.cli && cfg.cli.socketPath) || `./${DEFAULT_SOCKET_FILENAME}`;
  const configDir = path.dirname(configPath);
  return path.isAbsolute(rawSocketPath) ? rawSocketPath : path.resolve(configDir, rawSocketPath);
}

/**
 * Codici d'uscita di default, invariati rispetto a prima:
 *   0 = risposta ok · 2 = il server ha risposto un errore · 1 = non raggiunto
 *       (socket assente, connessione rifiutata, timeout, risposta illeggibile)
 *
 * `kind` distingue i due casi perche il payload da solo non basta: una risposta
 * `ok:false` del server e una mancata risposta sono fallimenti diversi, e chi
 * automatizza deve poterli separare.
 */
function defaultExitCodeFor(payload, kind) {
  if (kind !== 'response') return 1;
  return payload && payload.ok ? 0 : 2;
}

function sendCommand(command, extra = {}, options = {}) {
  const exitCodeFor = options.exitCodeFor || defaultExitCodeFor;
  const opts = program.opts();
  const socketPath = resolveSocketPath();
  const timeout = parseInt(opts.timeout, 10) || DEFAULT_TIMEOUT_MS;

  const sock = new net.Socket();
  let buffer = '';
  let finished = false;

  const finish = (exitCode, payload) => {
    if (finished) return;
    finished = true;
    try { sock.destroy(); } catch (_) {}
    handleResponse(command, payload, socketPath, exitCode);
  };

  sock.setTimeout(timeout);
  sock.once('timeout', () => {
    const payload = { ok: false, error: 'timeout', message: `nessuna risposta entro ${timeout}ms (${socketPath})` };
    finish(exitCodeFor(payload, 'unreachable'), payload);
  });
  sock.once('error', (err) => {
    const payload = transportError(err, socketPath);
    finish(exitCodeFor(payload, 'unreachable'), payload);
  });
  sock.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    const nl = buffer.indexOf('\n');
    if (nl === -1) return;
    const line = buffer.slice(0, nl);
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      const payload = { ok: false, error: 'invalid_response', message: `risposta non parsabile: ${err.message}` };
      finish(exitCodeFor(payload, 'unreachable'), payload);
      return;
    }
    finish(exitCodeFor(parsed, 'response'), parsed);
  });
  sock.once('connect', () => {
    sock.write(JSON.stringify({ command, ...extra }) + '\n');
  });
  sock.connect(socketPath);
}

function handleResponse(command, payload, socketPath, exitCode) {
  const opts = program.opts();
  const restartExpected = payload && payload.ok === true && payload.restart === true;

  if (!restartExpected || opts.wait === false || opts.json) {
    // wait=false comes from --no-wait (commander negates --no-* flags into wait:false)
    emit(payload, command);
    process.exit(exitCode);
    return;
  }

  // human-readable mode + restart pending → emit initial line, then poll
  process.stdout.write(`✓ ${payload.action || command} richiesto (${payload.message || 'restart in corso'})\n`);
  process.stdout.write('⏳ in attesa del riavvio del processo...\n');

  waitForRestart(socketPath, 15000).then((statusPayload) => {
    if (statusPayload && statusPayload.ok && statusPayload.data) {
      process.stdout.write(`✓ server ripartito (pid: ${statusPayload.data.pid})\n`);
      process.exit(0);
    } else {
      // Il suggerimento rispecchia come il CLI è stato invocato: via `npm run cli`
      // (npm_lifecycle_event valorizzato) il binario globale potrebbe non esistere.
      process.stderr.write(
        `⚠ server non ripartito entro 15s, controlla manualmente con: ${process.env.npm_lifecycle_event ? 'npm run cli -- status' : 'ital8cms-cli status'}\n`
      );
      process.exit(1);
    }
  }).catch((err) => {
    process.stderr.write(`⚠ errore in attesa del riavvio: ${err.message}\n`);
    process.exit(1);
  });
}

function waitForRestart(socketPath, totalTimeoutMs) {
  const startTime = Date.now();
  const pollIntervalMs = 200;

  return new Promise((resolve) => {
    let phase = 'wait-disappear'; // first the old socket must disappear

    const tick = () => {
      const elapsed = Date.now() - startTime;
      if (elapsed > totalTimeoutMs) return resolve(null);

      if (phase === 'wait-disappear') {
        if (!fs.existsSync(socketPath)) {
          phase = 'wait-ready';
        }
        setTimeout(tick, pollIntervalMs);
        return;
      }

      // phase = 'wait-ready' : socket must reappear and respond to status
      if (!fs.existsSync(socketPath)) {
        setTimeout(tick, pollIntervalMs);
        return;
      }

      probeStatus(socketPath, 1000).then((statusPayload) => {
        if (statusPayload) return resolve(statusPayload);
        setTimeout(tick, pollIntervalMs);
      });
    };

    setTimeout(tick, pollIntervalMs);
  });
}

function probeStatus(socketPath, timeoutMs) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let buffer = '';
    let settled = false;
    const done = (val) => { if (!settled) { settled = true; try { sock.destroy(); } catch (_) {} resolve(val); } };

    sock.setTimeout(timeoutMs);
    sock.once('timeout', () => done(null));
    sock.once('error', () => done(null));
    sock.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const nl = buffer.indexOf('\n');
      if (nl === -1) return;
      try {
        done(JSON.parse(buffer.slice(0, nl)));
      } catch (_) { done(null); }
    });
    sock.once('connect', () => {
      sock.write(JSON.stringify({ command: 'status' }) + '\n');
    });
    sock.connect(socketPath);
  });
}

function transportError(err, socketPath) {
  if (err.code === 'ENOENT') {
    return {
      ok: false,
      error: 'not_running',
      message: `ital8cms non sembra in esecuzione (socket non trovato: ${socketPath})`,
    };
  }
  if (err.code === 'ECONNREFUSED') {
    return {
      ok: false,
      error: 'connection_refused',
      message: `socket presente ma il server non risponde (${socketPath}). Possibile crash dell'istanza.`,
    };
  }
  if (err.code === 'EACCES') {
    return {
      ok: false,
      error: 'permission_denied',
      message: `permessi insufficienti sul socket (${socketPath})`,
    };
  }
  return { ok: false, error: err.code || 'transport_error', message: err.message };
}

function bail(error, message) {
  const opts = (program && program.opts) ? program.opts() : {};
  const payload = { ok: false, error, message };
  if (opts && opts.json) {
    process.stdout.write(JSON.stringify(payload) + '\n');
  } else {
    process.stderr.write(`ital8cms-cli: ${message}\n`);
  }
  process.exit(1);
}

function emit(payload, command) {
  const opts = program.opts();
  if (opts.json) {
    process.stdout.write(JSON.stringify(payload) + '\n');
    return;
  }
  renderHuman(payload, command);
}

function renderHuman(payload, command) {
  if (!payload || !payload.ok) {
    const msg = (payload && (payload.message || payload.error)) || 'unknown error';
    process.stderr.write(`ital8cms-cli: ${msg}\n`);
    return;
  }
  if (payload.noop) {
    process.stdout.write(`= ${payload.action || command}: ${payload.message}\n`);
    return;
  }
  if (command === 'status' && payload.data) {
    const d = payload.data;
    const lines = [
      'ital8cms running',
      `  pid:           ${d.pid}`,
      `  uptime:        ${formatUptime(d.uptime)}`,
      `  http:          ${d.httpPort}`,
      `  https:         ${d.httpsEnabled ? d.httpsPort : 'disabled'}`,
      // Il pannello admin sta DENTRO la superficie riservata: con `reserved stop`
      // e` irraggiungibile anche quando enableAdmin resta true. Senza questa nota
      // "admin state: running" accanto a un pannello che risponde 404 sarebbe una
      // trappola diagnostica.
      `  admin state:   ${d.admin && d.admin.state}${d.admin && d.admin.unreachable ? '  (irraggiungibile: reserved stopped)' : ''}`,
      `  reserved state:${d.reserved ? ' ' + d.reserved.state : ' unknown'}`,
      `  public state:  ${d.public && d.public.state}`,
      // Due condizioni indipendenti: il gate puo essere 'running' mentre il
      // motore non e stato caricato (plugin assente, disattivato o incompleto).
      // In quel caso NON si sta filtrando nulla, e dirlo evita la stessa
      // trappola diagnostica dell'admin irraggiungibile qui sopra.
      `  sentinel state:${d.sentinel ? ' ' + d.sentinel.state : ' unknown'}${d.sentinel && !d.sentinel.engine ? '  (motore non caricato: nessun filtro attivo)' : ''}`,
    ];
    if (d.supervisor) lines.push(`  supervisor:    ${d.supervisor}`);
    process.stdout.write(lines.join('\n') + '\n');
    return;
  }
  if (command === 'idle' && payload.data) {
    renderIdle(payload.data);
    return;
  }
  if (command === 'sentinel.test' && payload.data) {
    renderSentinelTest(payload.data);
    return;
  }
  // public.start / public.stop have restart:false but still need a one-line confirmation
  if (payload.action) {
    process.stdout.write(`✓ ${payload.action}: ${payload.message || 'done'}\n`);
    return;
  }
  process.stdout.write(`OK ${command}\n`);
}

/**
 * Rende leggibile il verdetto di `idle`.
 *
 * Una riga di esito piu una di contesto, e la seconda c'e anche quando la
 * risposta e « si »: un verdetto nudo non si puo usare — ne nel journal di
 * systemd alle tre di notte, ne in una mail che spiega perche quella notte non
 * si e riavviato.
 */
function renderIdle(data) {
  const e = data.evidence || {};
  const MOTIVI = {
    in_flight: 'richiesta ancora in corso',
    quiet_too_short: 'quiete insufficiente',
    admin_active: 'amministratore attivo di recente',
    internal_jobs: 'lavoro interno in corso',
    internal_jobs_unknown: 'impossibile sapere se ci sono lavori interni',
    outside_allowed_window: 'fuori dalla finestra oraria consentita',
    thresholds_invalid: 'soglie di configurazione non valide',
  };

  if (data.quiet) {
    process.stdout.write('✓ via libera — il sito e quieto\n');
  } else {
    let dettaglio = MOTIVI[data.reason] || data.reason;
    if (data.reason === 'in_flight' && e.oldestInFlightPath) {
      dettaglio += `: ${e.oldestInFlightPath} da ${formatUptime(e.oldestInFlightSeconds)}`;
    } else if (data.reason === 'quiet_too_short') {
      dettaglio += `: ${formatUptime(e.idleSeconds)} su ${formatUptime(e.requiredSeconds)} richiesti`;
    } else if (data.reason === 'admin_active') {
      dettaglio += `: ultima attivita ${formatUptime(e.adminIdleSeconds)} fa, soglia ${formatUptime(e.requiredSeconds)}`;
    } else if (data.reason === 'internal_jobs') {
      const pezzi = [];
      if (e.writeQueueDepth) pezzi.push(`${e.writeQueueDepth} scrittura/e in coda`);
      if (e.updateInProgress) pezzi.push('self-update in corso');
      if (pezzi.length) dettaglio += `: ${pezzi.join(', ')}`;
    } else if (data.reason === 'thresholds_invalid' && Array.isArray(e.problems)) {
      // I problemi si stampano TUTTI: un « soglie non valide » nudo non dice
      // quale chiave correggere, e questo verbo viene letto in un journal.
      dettaglio += `:\n` + e.problems.map((p) => `     • ${p}`).join('\n');
    } else if (e.allowedWindow !== undefined) {
      dettaglio += `: "${e.allowedWindow}"`;
    }
    process.stdout.write(`✗ rinvio — ${dettaglio}\n`);
  }

  if (data.reason === 'thresholds_invalid') {
    process.stdout.write('   (nessuna misura: senza soglie valide non si formula un verdetto)\n');
    return;
  }
  process.stdout.write(
    `   quiete: ${formatUptime(e.idleSeconds)} · ` +
    `admin: ${formatUptime(e.adminIdleSeconds)} · ` +
    `in volo: ${e.requestsInFlight} · ` +
    `processo su da: ${formatUptime(e.uptimeSeconds)}\n`
  );
}

/**
 * Rende leggibile l'esito di `sentinel test`.
 *
 * La parte utile non e «quale regola ha vinto» — quello si vede dal log — ma
 * PERCHE le altre non hanno matchato: per ogni condizione si stampa atteso e
 * osservato, cosi la ragione del mancato match e sotto gli occhi invece che da
 * dedurre.
 */
function renderSentinelTest(data) {
  const out = [];
  const s = data.subject;

  out.push('');
  out.push(`Richiesta:  ${s.method} ${s.path}${s.query ? '?' + s.query : ''}`);
  out.push(`  ip:         ${s.ip}`);
  out.push(`  estensione: ${s.extension || '(nessuna)'}`);
  out.push(`  user-agent: ${s.userAgent || '(assente)'}`);
  if (s.authenticated) out.push(`  autenticata: si (ruoli: ${JSON.stringify(s.roleIds)})`);
  if (s.sessionAnomalies && s.sessionAnomalies.length) {
    out.push(`  sessione:   anomalie simulate → ${s.sessionAnomalies.join(', ')}`);
  }
  if (s.canary) out.push(`  canary:     ${s.canary.token} (${s.canary.status})`);
  out.push(`  impronta:   ${s.fp}  famiglia=${s.fpClass.family} profilo=${s.fpClass.headerProfile} coerente=${s.fpClass.coherent}`);
  out.push('');

  if (data.matched) {
    out.push(`✓ MATCHA: ${data.matched.ruleName}  →  action: ${data.matched.action}  (categoria: ${data.matched.category})`);
  } else {
    out.push('✗ NESSUNA REGOLA MATCHA: la richiesta passerebbe senza essere classificata.');
  }
  out.push('');

  const verbose = programOptsVerbose();
  const rows = verbose ? data.evaluated : data.evaluated.filter((r) => r.matched);

  if (rows.length === 0 && !verbose) {
    out.push('(usa -v per vedere perche ciascuna regola non ha matchato)');
  }

  for (const rule of rows) {
    const mark = rule.matched ? '✓' : '·';
    let suffix = '';
    if (rule.skipped) suffix = `  [saltata: ${rule.skipped}]`;
    else if (rule.shortCircuited) suffix = '  [dopo la vincitrice: a runtime non verrebbe valutata]';
    out.push(`${mark} ${rule.ruleName}${suffix}`);
    if (rule.entries) out.push(...renderEntries(rule.entries, '    '));
  }

  out.push('');
  process.stdout.write(out.join('\n'));
}

function renderEntries(entries, indent) {
  const lines = [];
  for (const e of entries) {
    const mark = e.matched ? '✓' : '✗';
    if (e.children) {
      lines.push(`${indent}${mark} ${e.leaf}`);
      for (const child of e.children) lines.push(...renderEntries(child, indent + '  '));
      continue;
    }
    lines.push(`${indent}${mark} ${e.leaf}: atteso ${fmt(e.expected)} — osservato ${fmt(e.actual)}`);
  }
  return lines;
}

function fmt(value) {
  if (value === undefined) return '(assente)';
  if (value === null) return 'null';
  if (typeof value === 'string') return value === '' ? '(vuoto)' : value;
  return JSON.stringify(value);
}

function programOptsVerbose() {
  return process.argv.includes('-v') || process.argv.includes('--verbose');
}

function formatUptime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return String(seconds);
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  const mr = m % 60;
  return `${h}h ${mr}m ${s}s`;
}

// ── reset (offline, filesystem) ─────────────────────────────────────────────
// Opera direttamente sui file e funziona anche a server spento (doc §3): rimuove
// i x.json5 vivi del plugin/tema (quelli con un x.default.json5); il prossimo
// boot li rigenera dai default. NON passa per il socket.

async function doReset(target, cmdOpts) {
  const opts = program.opts();

  // Sanitize: nome semplice, niente path traversal.
  if (!/^[A-Za-z0-9_-]+$/.test(target)) {
    bail('client_error', `nome target non valido: ${JSON.stringify(target)} (ammessi lettere, numeri, _ e -)`);
  }

  const projectRoot = projectRootOrBail({ data: !cmdOpts.theme });

  const base = cmdOpts.theme ? 'themes' : 'plugins';
  const dir = path.join(projectRoot, base, target);

  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    const otherBase = cmdOpts.theme ? 'plugins' : 'themes';
    if (fs.existsSync(path.join(projectRoot, otherBase, target))) {
      bail('client_error', `"${target}" non è in ${base}/, ma esiste in ${otherBase}/ — ${cmdOpts.theme ? 'ometti --theme' : 'aggiungi --theme'}`);
    }
    bail('client_error', `target non trovato: ${base}/${target}`);
  }

  let preview;
  try {
    preview = await resetConfigsToDefault(dir, { dryRun: true });
  } catch (err) {
    bail('client_error', err.message);
  }

  if (preview.removed.length === 0) {
    const msg = `nessun config vivo da resettare (${base}/${target} è già allo stato di default)`;
    if (opts.json) process.stdout.write(JSON.stringify({ ok: true, action: 'reset', target, noop: true, message: msg }) + '\n');
    else process.stdout.write(`= reset ${target}: ${msg}\n`);
    process.exit(0);
  }

  if (cmdOpts.dryRun) {
    if (opts.json) {
      process.stdout.write(JSON.stringify({ ok: true, action: 'reset', target, dryRun: true, ...preview }) + '\n');
    } else {
      process.stdout.write(`dry-run reset ${target}: ${preview.removed.length} file verrebbero rimossi\n`);
      for (const f of preview.removed) process.stdout.write(`  - ${f}\n`);
    }
    process.exit(0);
  }

  const isEssential = !cmdOpts.theme && loadEssentialPlugins().includes(target);
  answerableOrBail(cmdOpts);

  if (isEssential && !opts.json) {
    // Conferma RAFFORZATA per i plugin essenziali (config-lifecycle §4).
    process.stdout.write(`\n⚠  "${target}" è un plugin ESSENZIALE (essentialPlugins).\n`);
    process.stdout.write(`   Resettarlo può rompere autenticazione/controllo accessi o causare lockout del root.\n`);
    process.stdout.write(`   File da rimuovere (rigenerati dai .default al prossimo boot):\n`);
    for (const f of preview.removed) process.stdout.write(`     - ${f}\n`);
    if (cmdOpts.yes) {
      process.stdout.write('   (--yes: confermato senza prompt)\n');
    } else {
      const typed = await promptLine(`   Per confermare, digita il nome esatto del plugin (${target}): `);
      if (typed.trim() !== target) cancelled('Reset annullato (nome non confermato).');
    }
  } else if (!cmdOpts.yes) {
    process.stdout.write(`Reset di ${base}/${target}: verranno rimossi ${preview.removed.length} file vivi (rigenerati dai .default al prossimo boot):\n`);
    for (const f of preview.removed) process.stdout.write(`  - ${f}\n`);
    if (preview.userDataFiles.length) {
      process.stdout.write(`\n⚠  ATTENZIONE: reset di DATI UTENTE (${preview.userDataFiles.join(', ')}). Dovrai ricreare gli account (wizard o a mano) — rischio lockout.\n`);
    }
    if (!await confirm('\nProcedere? [y/N] ')) cancelled('Reset annullato.');
  }

  let result;
  try {
    result = await resetConfigsToDefault(dir);
  } catch (err) {
    bail('client_error', err.message);
  }

  const socketPath = safeSocketPath();
  const serverUp = !!(socketPath && fs.existsSync(socketPath));

  if (opts.json) {
    process.stdout.write(JSON.stringify({ ok: result.errors.length === 0, action: 'reset', target, ...result, serverUp }) + '\n');
  } else {
    process.stdout.write(`✓ reset ${target}: ${result.removed.length} file rimossi\n`);
    for (const f of result.removed) process.stdout.write(`  - ${f}\n`);
    if (result.errors.length) {
      process.stdout.write(`⚠ ${result.errors.length} errori:\n`);
      for (const e of result.errors) process.stdout.write(`  ! ${e.file}: ${e.message}\n`);
    }
    process.stdout.write(serverUp
      ? `\nℹ il server sembra in esecuzione: i file saranno rigenerati al prossimo riavvio (o usa il reset online).\n`
      : `\nℹ i file saranno rigenerati dai .default al prossimo avvio.\n`);
  }
  process.exit(result.errors.length ? 2 : 0);
}

// Prompt che ritorna la riga digitata (per la conferma rafforzata: ridigitare il nome).
//
// Se non risponde nessuno — uno script, lo stdin chiuso — è un ERRORE. La domanda restava
// appesa e il processo finiva da sé con codice 0: chi lo aveva lanciato lo credeva fatto.
function promptLine(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.question(question, (answer) => { answered = true; rl.close(); resolve(String(answer)); });
    rl.on('close', () => {
      if (answered) return;
      process.stdout.write('\n');
      bail('client_error', 'nessuna risposta: non è stato toccato nulla. In uno script aggiungi --yes');
    });
  });
}

async function confirm(question) {
  return /^y(es)?$/i.test((await promptLine(question)).trim());
}

/** Con --json legge un programma, che non può rispondere: prima di qualunque domanda. */
function answerableOrBail(cmdOpts) {
  if (!cmdOpts.yes && program.opts().json) bail('client_error', 'con --json serve --yes: la domanda di conferma non può ricevere risposta');
}

/** Un « no » di chi ha lanciato il comando. Il codice non è 0: ciò che aveva chiesto non è stato fatto. */
function cancelled(message) {
  process.stdout.write(`${message}\n`);
  process.exit(1);
}

// Lista dei plugin essenziali da ital8Config.json5 (best-effort, [] se non leggibile).
function loadEssentialPlugins() {
  try {
    const opts = program.opts();
    const configPath = path.resolve(opts.config || './ital8Config.json5');
    if (!fs.existsSync(configPath)) return [];
    const cfg = loadJson5(configPath);
    return Array.isArray(cfg.essentialPlugins) ? cfg.essentialPlugins : [];
  } catch (_) {
    return [];
  }
}

// Risolve il socket path senza uscire dal processo (best-effort, per il solo
// avviso "server in esecuzione"). resolveSocketPath() invece esce con bail().
function safeSocketPath() {
  try {
    const opts = program.opts();
    if (opts.socket) return path.resolve(opts.socket);
    const configPath = path.resolve(opts.config || './ital8Config.json5');
    if (!fs.existsSync(configPath)) return null;
    const cfg = loadJson5(configPath);
    const raw = (cfg && cfg.cli && cfg.cli.socketPath) || `./${DEFAULT_SOCKET_FILENAME}`;
    return path.isAbsolute(raw) ? raw : path.resolve(path.dirname(configPath), raw);
  } catch (_) {
    return null;
  }
}

// ── relocate, uninstall, purge (offline, filesystem) ────────────────────────

/**
 * The root of the project: the folder of ital8Config.json5, not that of this program,
 * which can be installed elsewhere. Unless the command does not need it (`data: false`),
 * only for whoever can look into its `/data`.
 */
function projectRootOrBail({ data = true } = {}) {
  const configPath = path.resolve(program.opts().config || './ital8Config.json5');
  if (!fs.existsSync(configPath)) {
    bail('client_error', `config non trovato: ${configPath} (esegui dalla root del progetto o usa --config <path>)`);
  }
  const projectRoot = path.dirname(configPath);
  if (data) try { require('../core/assertDataReadable')(projectRoot); } catch (err) { bail('client_error', err.message); }
  return projectRoot;
}

/** Does something to the files that a running CMS is using: it must be off, and stay off. */
async function withCmsStopped(projectRoot, work) {
  const { acquireSingleProcessLock, releaseSingleProcessLock } = require('../core/singleProcessLock');
  const lock = acquireSingleProcessLock({ projectRoot });
  if (!lock.acquired) bail('client_error', `il CMS è in esecuzione (PID ${lock.heldBy.pid}): fermalo e ripeti il comando`);
  let failure;
  try {
    return await work();
  } catch (err) {
    failure = err;
  } finally {
    releaseSingleProcessLock({ projectRoot });
  }
  return bail('client_error', failure.message);
}

// The answer to the [RELOCATE] box « two different copies of its configuration »
// (core/relocatePluginData.js): the copy that loses is set aside, and the next boot
// completes the move.

async function doRelocate(plugin, cmdOpts) {
  const opts = program.opts();
  const { keep } = cmdOpts;
  if (!/^[A-Za-z0-9_-]+$/.test(plugin)) {
    bail('client_error', `nome plugin non valido: ${JSON.stringify(plugin)} (ammessi lettere, numeri, _ e -)`);
  }
  if (keep !== 'data' && keep !== 'plugin') {
    bail('client_error', `--keep accetta "data" (la copia in /data/${plugin}/) o "plugin" (quella in plugins/${plugin}/), non ${JSON.stringify(keep)}`);
  }

  const projectRoot = projectRootOrBail();
  if (!fs.existsSync(path.join(projectRoot, 'plugins', plugin))) bail('client_error', `target non trovato: plugins/${plugin}`);
  const setAside = await withCmsStopped(projectRoot, () => require('../core/relocatePluginData').keepCopies(projectRoot, plugin, keep));

  if (opts.json) {
    process.stdout.write(JSON.stringify({ ok: true, action: 'relocate', plugin, keep, noop: setAside.length === 0, setAside }) + '\n');
  } else if (setAside.length === 0) {
    process.stdout.write(`= relocate ${plugin}: non ci sono due copie diverse, niente da scegliere\n`);
  } else {
    process.stdout.write(`✓ relocate ${plugin}: si tiene ${keep === 'data' ? `la copia in data/${plugin}/` : `quella in plugins/${plugin}/`}. L'altra è conservata in:\n`);
    for (const file of setAside) process.stdout.write(`  - ${file}\n`);
    process.stdout.write('\nℹ il prossimo avvio completa lo spostamento.\n');
  }
  process.exit(0);
}

function sizeText({ files, bytes }) {
  const size = bytes < 1024 ? `${bytes} byte` : bytes < 1024 ** 2 ? `${Math.round(bytes / 1024)} kB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${files} file, ${size}`;
}

// `uninstall` (only the code) and `purge` (the data too): core/removePlugin.js decides what
// goes and what prevents it, here it is told and asked.

async function doRemovePlugin(plugin, cmdOpts, { data }) {
  const opts = program.opts();
  const { inspectRemoval, removePlugin, sizeOf } = require('../core/removePlugin');
  const action = data ? 'purge' : 'uninstall';
  const projectRoot = projectRootOrBail();
  const relative = (folder) => `${path.relative(projectRoot, folder)}/`;

  let found;
  try { found = await inspectRemoval(projectRoot, plugin, { data }); } catch (err) { bail('client_error', err.message); }
  const { code, data: dataFolder, copies, database, obstacles } = found;
  if (obstacles.length > 0) bail('client_error', `${action} ${plugin} non è possibile:\n${obstacles.map((o) => `  • ${o}`).join('\n')}`);

  const answer = { action, plugin, code: code && relative(code), data: dataFolder && relative(dataFolder), copies: copies.map(relative), database };
  if (!code && !dataFolder && copies.length === 0 && !database) {
    if (opts.json) process.stdout.write(JSON.stringify({ ok: true, ...answer, noop: true }) + '\n');
    else process.stdout.write(`= ${action} ${plugin}: non ha dati da cancellare\n`);
    process.exit(0);
  }

  if (!opts.json) {
    process.stdout.write(`\n${action} ${plugin}: ${cmdOpts.dryRun ? 'verrebbero cancellati' : 'verranno cancellati'}\n`);
    if (code) process.stdout.write(`  codice    ${relative(code)}  (si riscarica dal suo repository)\n`);
    if (dataFolder) {
      process.stdout.write(`  dati      ${relative(dataFolder)}  (${sizeText(sizeOf(dataFolder))})\n`);
      const names = fs.readdirSync(dataFolder).sort();
      for (const name of names.slice(0, 15)) process.stdout.write(`              ${name}\n`);
      if (names.length > 15) process.stdout.write(`              … e altri ${names.length - 15}\n`);
    }
    if (copies.length > 0) process.stdout.write(`  copie     quelle conservate quando i file sono stati spostati in data/\n${answer.copies.map((folder) => `              ${folder}\n`).join('')}`);
    if (database) process.stdout.write(`  database  ${database.name} su ${database.engine}  (${database.tables} tabelle)\n`);
    if (data) process.stdout.write('Non ne resta una copia, se non quelle che hai fatto tu (npm run backup). Ciò che il plugin ha messo in /www non viene toccato.\n');
    else process.stdout.write(`I suoi dati, se ne ha, restano in data/${plugin}/.\n`);
  }
  if (cmdOpts.dryRun) {
    if (opts.json) process.stdout.write(JSON.stringify({ ok: true, ...answer, dryRun: true }) + '\n');
    process.exit(0);
  }
  answerableOrBail(cmdOpts);
  if (!cmdOpts.yes) {
    const agreed = data
      ? (await promptLine(`\nPer confermare, digita il nome del plugin (${plugin}): `)).trim() === plugin
      : await confirm('\nProcedere? [y/N] ');
    if (!agreed) cancelled('Annullato: non è stato toccato nulla.');
  }

  const { remains } = await withCmsStopped(projectRoot, () => removePlugin(projectRoot, plugin, { data }));
  if (opts.json) {
    process.stdout.write(JSON.stringify({ ok: true, ...answer, remains }) + '\n');
    process.exit(0);
  }
  process.stdout.write(`✓ ${action} ${plugin}: fatto\n`);
  if (remains) process.stdout.write(`⚠ qualcosa non si è potuto cancellare, e aspetta in data/_removed/: ${remains}\n`);
  if (!data) process.stdout.write(`ℹ i suoi dati si ritrovano reinstallandolo; per cancellarli: npm run cli -- purge ${plugin}\n`);
  else if (!code && fs.existsSync(path.join(projectRoot, 'plugins', plugin))) process.stdout.write('ℹ arriva col CMS: il prossimo avvio lo fa ripartire dai valori di default.\n');
  process.exit(0);
}

function doListLeftoverData() {
  const leftovers = require('../core/removePlugin').leftoverData(projectRootOrBail());
  if (program.opts().json) {
    process.stdout.write(JSON.stringify({ ok: true, action: 'purge', leftovers }) + '\n');
  } else if (leftovers.length === 0) {
    process.stdout.write('= nessun dato rimasto senza il suo plugin\n');
  } else {
    process.stdout.write('Dati di plugin che non ci sono più:\n');
    for (const { plugin, ...size } of leftovers) process.stdout.write(`  data/${plugin}/  (${sizeText(size)})\n`);
    process.stdout.write('\nSi ritrovano reinstallando il plugin. Per cancellarli: npm run cli -- purge <plugin>\n');
  }
  process.exit(0);
}

// ── migrate (offline, filesystem) ───────────────────────────────────────────
// Esegue le migrazioni di configurazione dichiarate in migrations/ del pacchetto
// (docs/decisions/config-migrations.it.md). Come `reset`, opera direttamente sui
// file e funziona anche a server spento: non passa per il socket.

async function doMigrate(target, cmdOpts) {
  const opts = program.opts();

  if (!/^[A-Za-z0-9_-]+$/.test(target)) {
    bail('client_error', `nome target non valido: ${JSON.stringify(target)} (ammessi lettere, numeri, _ e -)`);
  }

  const projectRoot = projectRootOrBail({ data: !cmdOpts.theme });

  const migrationRunner = require('../core/migrationRunner');
  const resolved = migrationRunner.resolveTarget(projectRoot, target, { theme: !!cmdOpts.theme });
  if (!resolved) {
    const otherBase = cmdOpts.theme ? 'plugins' : 'themes';
    if (fs.existsSync(path.join(projectRoot, otherBase, target))) {
      bail('client_error', `"${target}" non è in ${cmdOpts.theme ? 'themes' : 'plugins'}/, ma esiste in ${otherBase}/ — ${cmdOpts.theme ? 'ometti --theme' : 'aggiungi --theme'}`);
    }
    bail('client_error', `target non trovato: ${target}`);
  }

  const plan = migrationRunner.readPlan(resolved);

  if (plan.status === 'invalid' || plan.status === 'incomplete-chain') {
    bail('client_error', `migrazioni non valide per ${resolved.label}: ${plan.errors.join('; ')}`);
  }
  if (plan.status === 'aligned' || plan.pending.length === 0) {
    const msg = plan.status === 'no-migrations'
      ? `${resolved.label} non ha una cartella migrations/ (il merge additivo del boot copre le sole aggiunte di chiavi)`
      : `${resolved.label} è già allineato (schemaVersion v${plan.target})`;
    if (opts.json) process.stdout.write(JSON.stringify({ ok: true, action: 'migrate', target, noop: true, message: msg }) + '\n');
    else process.stdout.write(`= migrate ${target}: ${msg}\n`);
    process.exit(0);
  }
  if (plan.status !== 'ok') {
    bail('client_error', `${resolved.label}: nulla da migrare (${plan.status})`);
  }

  if (!cmdOpts.dryRun) answerableOrBail(cmdOpts);

  // Anteprima: sempre mostrata, anche senza --dry-run, così la conferma è informata. Con
  // --json va fra gli errori: sullo stdout c'è solo la risposta.
  const preview = opts.json ? process.stderr : process.stdout;
  preview.write(`Migrazioni pendenti per ${resolved.label}: v${plan.live === null ? 0 : plan.live} → v${plan.target}\n`);
  for (const step of plan.pending) {
    preview.write(`  ${step.automatic ? '[auto]  ' : '[manual]'} from-v${step.from}-to-v${step.to} — ${step.title}\n`);
    preview.write(`            motivo: ${step.reason}\n`);
    if (step.touches.length) preview.write(`            tocca: ${step.touches.join(', ')}\n`);
    if (!step.automatic && step.doc) {
      preview.write(`            guida: ${path.join('migrations', step.doc)}\n`);
    }
  }

  if (cmdOpts.dryRun) {
    const res = await migrationRunner.runMigrations(resolved, { dryRun: true });
    if (opts.json) process.stdout.write(JSON.stringify({ ok: true, action: 'migrate', target, dryRun: true, ...res }) + '\n');
    else process.stdout.write(`\ndry-run: nessuna modifica scritta su disco.\n`);
    process.exit(0);
  }

  if (!cmdOpts.yes) {
    process.stdout.write('\nI file toccati vengono salvati in backup prima di ogni step.\n');
    if (!await confirm('Procedere con la migrazione? [y/N] ')) cancelled('Migrazione annullata.');
  }

  const res = await migrationRunner.runMigrations(resolved, {
    confirmManual: !!cmdOpts.confirmManual,
    onLog: (m) => process.stdout.write(`  ${m}\n`),
  });

  if (opts.json) {
    process.stdout.write(JSON.stringify({ ok: res.errors.length === 0, action: 'migrate', target, ...res }) + '\n');
    process.exit(res.errors.length === 0 ? 0 : 1);
  }

  process.stdout.write(`\n${res.applied.length} step applicati su ${plan.pending.length}.\n`);
  if (res.stopped) {
    if (res.stopped.needs === 'manual' || res.stopped.needs === 'verify-failed') {
      process.stdout.write(`\n⏸  Fermato su ${res.stopped.step} — ${res.stopped.title}\n`);
      process.stdout.write(`   ${res.stopped.reason || ''}\n`);
      if (res.stopped.doc) {
        process.stdout.write(`   Segui le istruzioni in ${path.join(resolved.migrationsDir, res.stopped.doc)}\n`);
      }
      if (res.stopped.needs === 'verify-failed') {
        process.stdout.write(`   La verifica automatica non è passata${res.stopped.detail ? `: ${res.stopped.detail}` : ''}.\n`);
      }
      process.stdout.write(`   Poi rilancia:  npm run cli -- migrate ${target}${cmdOpts.theme ? ' --theme' : ''}\n`);
      process.stdout.write(`   Se lo step non espone una verifica automatica, aggiungi --confirm-manual.\n`);
      process.exit(0);
    }
    process.stdout.write(`\n✗ Fermato su ${res.stopped.step}: ${res.stopped.detail}\n`);
    process.stdout.write(`   La schemaVersion NON è avanzata: correggi e rilancia.\n`);
    process.exit(1);
  }
  process.stdout.write('✓ Migrazione completata.\n');
  process.exit(0);
}
