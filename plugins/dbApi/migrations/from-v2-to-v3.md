<!-- ital8doc v1-1 · tipo: guide · lang: it · rev: 1 · ref -->
# dbApi — da `schemaVersion` 2 a 3

## Che cosa cambia

`nodeModuleDependency.better-sqlite3` viene **rimossa** dal
`pluginConfig.json5` vivo. Nient'altro.

## Perché

La riscrittura del plugin (v3.68.0) ha reso `better-sqlite3` una dipendenza
**opzionale**, con `node:sqlite` come ripiego automatico, e ha svuotato
`nodeModuleDependency` nel `.default`.

Ma il merge additivo del boot sa solo **aggiungere** chiavi. Su un'installazione
che esisteva prima, la vecchia `"better-sqlite3": "^9.2.2"` resta nel descrittore
vivo — e un modulo dichiarato lì rende il plugin `incomplete` quando manca
(`core/pluginStateResolver.js`).

Conseguenza: **dbApi si ferma proprio nel caso in cui il ripiego dovrebbe entrare
in azione.** Chi aggiorna si ritrova un plugin che non parte, dove
un'installazione nuova parte benissimo.

## Come si applica

Automatica. Il boot la **rileva** (box `[MIGRATE]`); si applica con:

```bash
npm run cli -- migrate dbApi
```

Oppure da sé, se `ital8Config.json5 → migrations.autoApply` è `true`
(default `false`).

## È ripetibile?

Sì. `core/removeJson5Key.js` tratta la chiave assente come **no-op**, non come
errore: rieseguirla su un vivo già migrato non rompe nulla.

## Cosa verificare dopo

```bash
node -e "console.log(require('./core/loadJson5')('./plugins/dbApi/pluginConfig.json5').nodeModuleDependency)"
```

Deve stampare `{}`. Se stampa ancora `{ 'better-sqlite3': '^9.2.2' }` lo step non
è stato applicato.
