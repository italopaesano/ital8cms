# Changelog delle migrazioni di `exampleComplete`

Storico degli step dichiarati in [`migrations.json5`](./migrations.json5), dal
più recente.

Il clock è la `schemaVersion` del **descrittore** (`pluginConfig.default.json5`),
che è la versione di struttura dell'intero pacchetto.

---

## v2 → v3 — la dipendenza da `dbApi` diventa opzionale

**Automatica**, con script. → [`from-v2-to-v3.md`](./from-v2-to-v3.md)

Rimuove `dependency.dbApi` dal descrittore vivo. Con quel vincolo in vigore e
`dbApi` spedito `active: 0`, chi attivava questo plugin per studiarlo lo trovava
`incomplete` (`reason: dep-missing`): non si caricava, non registrava rotte, non
dimostrava niente. Il codice era già a prova di assenza — era il descrittore a
promettere un requisito che `main.js` non chiedeva.

È anche il **primo step di migrazione che tocca il descrittore stesso** invece di
un config secondario: ammesso dal runner, che per quel file salta
`alignTouchedSchemaVersions()` perché la ricevuta la scrive il chiamante.
