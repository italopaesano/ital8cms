<!-- ital8doc v1-1 · tipo: reference · lang: it -->
# Changelog delle migrazioni — rateLimiter

Storico degli step di migrazione dei config di questo pacchetto (dal più recente).

- **v3 → v4** — *si dichiara quanti proxy ci sono davanti*
  Nuova chiave `custom.trustedProxyCount`: il visitatore si conta da destra in
  `X-Forwarded-For`. Dettaglio e verifica → [`from-v3-to-v4.md`](./from-v3-to-v4.md).
- **v2 → v3** — *il tetto delle voci tracciate diventa configurabile*
  Dettaglio e verifica → [`from-v2-to-v3.md`](./from-v2-to-v3.md).
- **v1 → v2** — *exemptPaths passa ai segnaposti di percorso*
  I percorsi distribuiti in `custom.enforcement.exemptPaths` passano dai letterali ai **segnaposti di
  percorso** (`{{admin}}`, `{{api}}`, …), così seguono i prefissi configurati
  invece di descrivere un comportamento diverso da quello in vigore.
  Fase 5 di [`path-zones.it.md`](../../../docs/decisions/path-zones.it.md).
  Dettaglio e verifica → [`from-v1-to-v2.md`](./from-v1-to-v2.md).
