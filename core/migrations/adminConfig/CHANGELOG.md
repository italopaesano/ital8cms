# adminConfig — changelog delle migrazioni

Storico dei cambi di struttura di `core/admin/adminConfig.json5`, dal più recente.

- **v2 → v3** (2026-11-30) — Sezione admin dei redirect URL (`adminUrlRedirect`).
  Aggiunge `sections.urlRedirectManagement` (propagata dal merge additivo del
  boot) e accoda `urlRedirectManagement` a `menuOrder` (che il merge non tocca,
  perché è un array). Vedi [`from-v2-to-v3.md`](./from-v2-to-v3.md).

- **v1 → v2** (2026-08-08) — Sezione admin del filtro `sentinel`.
  Aggiunge `sections.sentinelManagement` (propagata dal merge additivo del boot)
  e accoda `sentinelManagement` a `menuOrder` (che il merge non tocca, perché è
  un array). Vedi [`from-v1-to-v2.md`](./from-v1-to-v2.md).
