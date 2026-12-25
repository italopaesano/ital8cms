<!-- ital8doc v1-1 · tipo: reference · lang: it -->
# Changelog delle migrazioni — dbApi

- **v2 → v3** (2026-12-15): `better-sqlite3` esce da `nodeModuleDependency`.
  Automatica, idempotente, tocca il solo `pluginConfig.json5`.
  Chiude un difetto trovato in revisione: senza, chi **aggiorna** si ritrova
  `dbApi` `incomplete` proprio quando il ripiego su `node:sqlite` dovrebbe
  entrare in azione. → [`from-v2-to-v3.md`](./from-v2-to-v3.md)
- **v1 → v2** (dichiarata il 2026-12-25): nasce il blocco `custom`. Automatica,
  senza script. Mancava dalla catena, e chi aggiornava da una versione pubblicata
  perdeva anche lo step qui sopra. → [`from-v1-to-v2.md`](./from-v1-to-v2.md)
