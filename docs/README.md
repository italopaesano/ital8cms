<!-- ital8doc v1-1 · tipo: index · lang: it -->
# Documentazione ital8cms

Indice della documentazione. La guida operativa per l'AI e l'architettura in sintesi sono in [`../CLAUDE.md`](../CLAUDE.md).

## Standard

- [`ITAL8DOC-latest.md`](./ITAL8DOC-latest.md) — Standard di Documentazione del progetto (**ital8doc**, versione corrente). Le versioni passate sono archiviate come `ITAL8DOC-v<x-y>.md`.

## Architettura e scelte di progetto

- [`architettura.it.md`](./architettura.it.md) — la **mappa architetturale**: com'è fatto il sistema oggi (boot, richiesta, config, plugin, temi, admin, sicurezza, operatività), con rimandi ai deep-dive. Dichiara in testa la convenzione di scrittura STE-inspired.
- [`storia-e-albero-delle-scelte.it.md`](./storia-e-albero-delle-scelte.it.md) — il **perché**: albero delle decisioni (D0-D7) con alternative scartate, evidenze da git/CHANGELOG/ADR, e la sezione finale di critiche e suggerimenti.

## Guide

- [`deployment.it.md`](./deployment.it.md) — deploy in produzione (checklist, PM2, reverse proxy)
- [`https.it.md`](./https.it.md) — configurazione HTTPS (scenari, Let's Encrypt, Strada B/A, NixOS, self-signed)
- [`EXPLAIN-https.it.md`](./EXPLAIN-https.it.md) — deep-dive HTTPS: teoria (certificati, ACME, rinnovo periodico), ital8cms come terminatore TLS, ricette di messa in produzione NixOS (Opzione A/B/C) e reverse proxy. Generatore associato: [`scripts/nixos/httpsGenerator.js`](../scripts/nixos/httpsGenerator.js) ([README](../scripts/nixos/README.it.md))
- [`cli-control-plane.it.md`](./cli-control-plane.it.md) — control plane CLI (`ital8cms-cli`): pilotare un'istanza in esecuzione via SSH (attivare/disattivare l'area admin, manutenzione del sito pubblico, chiusura della superficie riservata per un sito vetrina, reset config)
- [`backup-strategie.it.md`](./backup-strategie.it.md) — le **due** strategie di backup che convivono sotto `backups/`: lo snapshot a comando (`npm run backup`) e il backup automatico del wizard di installazione, con i limiti noti di quest'ultimo e come recuperare a mano
- [`security-headers.it.md`](./security-headers.it.md) — header di sicurezza: i tre contesti derivati dalle zone, HSTS, il cookie `secure`, e cosa misurare prima di accendere la CSP
- [`testing.it.md`](./testing.it.md) — strategia e convenzioni di test
- [`demo-profile.it.md`](./demo-profile.it.md) — profilo di installazione demo
- [`roadmap.it.md`](./roadmap.it.md) — miglioramenti e lavori pianificati
- [`security_improvement_for_V3.md`](./security_improvement_for_V3.md) — note di sicurezza per la V3

## Lavori aperti

- [`../TODO.md`](../TODO.md) — punti rimandati e debito tracciato, con checkbox e riferimento alla fonte

## Decision record

- [`decisions/`](./decisions/) — registri di decisioni architetturali (admin plugin pages, project review, campi tema `active`/`isInstalled`, ciclo di vita dei config, migrazione dei config, cartella dati dei plugin)
  - [`config-lifecycle.it.md`](./decisions/config-lifecycle.it.md) — sidecar `x.default.json5`, stati dei plugin, boot graceful, gate di init
  - [`config-migrations.it.md`](./decisions/config-migrations.it.md) — cartella `migrations/` di plugin e temi: come si porta un'installazione da una `schemaVersion` alla successiva
  - [`plugin-data-folder.it.md`](./decisions/plugin-data-folder.it.md) — lo standard `/data/<plugin>/`: dove ogni plugin tiene configurazioni e dati (approvato, non implementato)
  - [`plugin-data-folder-implementation.it.md`](./decisions/plugin-data-folder-implementation.it.md) — le fasi, le decisioni e i nomi per realizzarlo (pronto, in attesa del via)

## Archivio (storico / spunto)

- [`archive/`](./archive/) — snapshot storici e materiale obsoleto conservato come spunto per future riscritture (non riflette lo stato attuale)

## Sottosistemi core (deep-dive)

- [`../core/EXPLAIN-pluginsSys.it.md`](../core/EXPLAIN-pluginsSys.it.md) — sistema plugin
- [`../core/EXPLAIN-themeSys.it.md`](../core/EXPLAIN-themeSys.it.md) — sistema temi
- [`../core/EXPLAIN-pluginPages.it.md`](../core/EXPLAIN-pluginPages.it.md) — Plugin Pages System
- [`../core/admin/EXPLAIN.it.md`](../core/admin/EXPLAIN.it.md) — sistema admin

## Plugin

Ogni plugin si documenta in `plugins/<nome>/README.it.md` (obbligatorio) + `EXPLAIN.it.md` (opzionale, se interni non banali). Vedi i puntatori nelle sezioni dei plugin in `CLAUDE.md`.
