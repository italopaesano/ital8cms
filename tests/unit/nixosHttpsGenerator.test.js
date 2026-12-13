'use strict';

// Unit tests for the NixOS HTTPS deploy generator (scripts/nixos/httpsGenerator.js).
// They exercise the pure rendering/validation functions (no prompts) and act as
// an anti-drift guard against the recipes in docs/EXPLAIN-https.it.md.

const gen = require('../../scripts/nixos/httpsGenerator');

describe('nixos httpsGenerator — validators', () => {
  test('domain', () => {
    expect(gen.isValidDomain('example.com')).toBe(true);
    expect(gen.isValidDomain('sub.example.co.uk')).toBe(true);
    expect(gen.isValidDomain('bad domain')).toBe(false);
    expect(gen.isValidDomain('nodot')).toBe(false);
  });
  test('email', () => {
    expect(gen.isValidEmail('you@example.com')).toBe(true);
    expect(gen.isValidEmail('nope')).toBe(false);
  });
  test('user / absolute path', () => {
    expect(gen.isValidUser('web')).toBe(true);
    expect(gen.isValidUser('1bad')).toBe(false);
    expect(gen.isAbsolutePath('/var/lib/ital8cms')).toBe(true);
    expect(gen.isAbsolutePath('relative/path')).toBe(false);
  });
});

describe('nixos httpsGenerator — default del percorso di progetto', () => {
  // The prompts' defaults were untested until v3.66.0: a wrong default shipped
  // green, because every generateDeployment() case passes projectRoot explicitly.
  test('layout B → /srv/<sito>, il nome della cartella è il sito', () => {
    expect(gen.defaultProjectRoot('B', { domain: 'example.com' })).toBe('/srv/example.com');
  });

  test('layout A → nella home dell\'utente di login, stessa convenzione', () => {
    expect(gen.defaultProjectRoot('A', { user: 'web', domain: 'example.com' }))
      .toBe('/home/web/example.com');
  });

  test('il default è un percorso assoluto valido per il prompt stesso', () => {
    // The prompt validates with isAbsolutePath: a default it would reject is a bug.
    expect(gen.isAbsolutePath(gen.defaultProjectRoot('B', { domain: 'example.com' }))).toBe(true);
    expect(gen.isAbsolutePath(gen.defaultProjectRoot('A', { user: 'web', domain: 'example.com' }))).toBe(true);
  });

  test('i due prompt di projectRoot derivano il default, non lo scrivono a mano', () => {
    // Small census: the members are the projectRoot prompts (one per layout).
    // Anchored to the invariant ("the project default is DERIVED"), not to the
    // helper's name: renaming defaultProjectRoot keeps this green, typing a path
    // back into a default brings it down and the message names the line.
    // DECLARED EXEMPTION: the DNS credentials file (envFile) keeps a literal
    // /var/lib/secrets/acme.env — it is a NixOS convention for a secret, not a
    // project path, and nothing in the answers can derive it.
    const src = require('fs').readFileSync(
      require('path').join(__dirname, '../../scripts/nixos/httpsGenerator.js'), 'utf8');
    const prompts = src.split('\n')
      .map((line, i) => ({ n: i + 1, line }))
      .filter(({ line }) => /name:\s*'projectRoot'/.test(line));

    if (prompts.length !== 2) {
      throw new Error(
        `Attesi 2 prompt di projectRoot (uno per layout), trovati ${prompts.length}.\n` +
        'Se la chiave è stata rinominata o un layout è stato aggiunto, questo presidio\n' +
        'non sta più guardando ciò che crede: aggiornalo invece di allargare il conteggio.\n' +
        prompts.map(({ n, line }) => `  riga ${n}: ${line.trim()}`).join('\n'));
    }

    const offenders = prompts.filter(
      ({ line }) => /default\s*:\s*['"`]\//.test(line));
    if (offenders.length) {
      throw new Error(
        'Il default di projectRoot è scritto a mano invece che derivato dalle risposte:\n' +
        offenders.map(({ n, line }) => `  riga ${n}: ${line.trim()}`).join('\n'));
    }
  });
});

describe('nixos httpsGenerator — Opzione A + HTTP-01', () => {
  const { files } = gen.generateDeployment({
    layout: 'A', challenge: 'http01',
    domain: 'example.com', email: 'you@example.com',
    user: 'web', projectRoot: '/home/web/site',
  });

  test('genera due .nix + snippet + istruzioni', () => {
    expect(Object.keys(files).sort()).toEqual([
      'ISTRUZIONI.txt',
      'ital8Config.https.snippet.json5',
      'ital8cms-https.nix',
      'ital8cms-web.nix',
    ]);
  });

  test('web service: utente, capability, gruppo acme, nodejs_22 letterale', () => {
    const web = files['ital8cms-web.nix'];
    expect(web).toContain('User = "web";');
    expect(web).toContain('CAP_NET_BIND_SERVICE');
    expect(web).toContain('SupplementaryGroups   = [ "acme" ];');
    // l'interpolazione Nix deve restare letterale nel file generato
    expect(web).toContain('${pkgs.nodejs_22}/bin/node /home/web/site/index.js');
  });

  test('https.nix: webroot, ordine acme, reload del web service', () => {
    const nix = files['ital8cms-https.nix'];
    expect(nix).toContain('systemd.tmpfiles.rules');
    expect(nix).toContain('webroot = "/var/lib/acme-challenge";');
    expect(nix).toContain('reloadServices = [ "ital8cms-web.service" ];');
    expect(nix).toContain('systemd.services."acme-example.com"');
    expect(nix).not.toContain('dnsProvider');
  });

  test('snippet ital8Config: percorsi cert e acmeChallenge attivo', () => {
    const snip = files['ital8Config.https.snippet.json5'];
    expect(snip).toContain('"certFile": "/var/lib/acme/example.com/fullchain.pem"');
    expect(snip).toContain('"keyFile":  "/var/lib/acme/example.com/key.pem"');
    expect(snip).toContain('"acmeChallenge": { "enabled": true, "webroot": "/var/lib/acme-challenge" }');
  });
});

describe('nixos httpsGenerator — Opzione B + DNS-01', () => {
  const { files } = gen.generateDeployment({
    layout: 'B', challenge: 'dns01',
    domain: 'example.org', email: 'you@example.org',
    projectRoot: '/var/lib/ital8cms',
    dnsProvider: 'cloudflare', envFile: '/var/lib/secrets/acme.env',
  });

  test('genera un solo .nix all-in-one (+ snippet + istruzioni)', () => {
    expect(Object.keys(files).sort()).toEqual([
      'ISTRUZIONI.txt',
      'ital8Config.https.snippet.json5',
      'ital8cms-https.nix',
    ]);
  });

  test('https.nix: utente dedicato, dnsProvider, niente webroot/ordine HTTP-01, hardening', () => {
    const nix = files['ital8cms-https.nix'];
    expect(nix).toContain('users.users.ital8cms');
    expect(nix).toContain('group = "ital8cms";');
    expect(nix).toContain('dnsProvider = "cloudflare";');
    expect(nix).toContain('environmentFile = "/var/lib/secrets/acme.env";');
    expect(nix).toContain('systemd.services.ital8cms =');
    expect(nix).toContain('ProtectSystem = "strict";');
    expect(nix).not.toContain('tmpfiles');           // DNS-01: nessuna cartella challenge
    expect(nix).not.toContain('acme-example.org');    // DNS-01: nessun ordine HTTP-01
  });

  test('snippet ital8Config: acmeChallenge disattivo', () => {
    expect(files['ital8Config.https.snippet.json5'])
      .toContain('"acmeChallenge": { "enabled": false, "webroot": "" }');
  });
});

describe('nixos httpsGenerator — input non validi', () => {
  test('dominio non valido → throw', () => {
    expect(() => gen.generateDeployment({
      layout: 'A', challenge: 'http01', domain: 'bad domain',
      email: 'you@example.com', user: 'web', projectRoot: '/home/web/site',
    })).toThrow(/Input non validi/);
  });
  test('DNS-01 senza dnsProvider → throw', () => {
    expect(() => gen.generateDeployment({
      layout: 'B', challenge: 'dns01', domain: 'example.com',
      email: 'you@example.com', projectRoot: '/var/lib/ital8cms',
      dnsProvider: '', envFile: '/var/lib/secrets/acme.env',
    })).toThrow(/dnsProvider/);
  });
});
