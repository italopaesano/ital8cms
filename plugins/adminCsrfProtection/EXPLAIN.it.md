<!-- ital8doc v1-1 · tipo: EXPLAIN · lang: it · rev: 1 · ref -->
> 🌐 Italian reference edition (always up to date). English `EXPLAIN.md` is a stub until release.
# adminCsrfProtection — Deep-dive tecnico

> Guida d'uso: vedi [`README.it.md`](./README.it.md). Servizio gestito: vedi [`../csrfProtection/EXPLAIN.it.md`](../csrfProtection/EXPLAIN.it.md).

## Cos'è

Plugin **admin gemello** di `csrfProtection` (convenzione *Twin Admin Plugin*: `admin<Service>`). Il servizio resta "lean" (logica + oggetto condiviso + config `.json5`); questo plugin possiede **solo la GUI**. Implementa le *Tre Viste* nella variante a due pagine: Dati (dashboard + tester) ed Editor JSON5 delle impostazioni.

## Come comunica col servizio

`adminCsrfProtection` e `csrfProtection` girano nello **stesso processo**, quindi:
- **Dati e azioni live** → oggetto condiviso, tirato on-demand: `pluginSys.getSharedObject('csrfProtection', 'adminCsrfProtection')`. Con il servizio spento (`custom.enabled=false`) contiene il solo `configStore` — quanto basta per riaccenderlo — e la GUI mostra il banner "disattivato".
- **File di configurazione** → passa dal `configStore` del servizio (`core/configStore.js`). Il gemello non apre `pluginConfig.json5`: non sa nemmeno dov'è.

## Propagazione delle modifiche (hot vs riavvio)

- **Dati live** (stats/recent/simulate) leggono lo stato in memoria del servizio → immediato.
- **Impostazioni**: salvataggio + `reloadConfig()` → **a caldo** per la policy (metodi, originCheck, exemptPaths, failureStatus, …).
- L'unico caso che richiede **riavvio** è **abilitare il plugin da un boot disattivato** (middleware + head hook sono registrati una sola volta al boot) → usare **"Salva e riavvia"** (`pluginSys.requestRestart`).

## Note di implementazione

- Il salvataggio sostituisce solo il blocco `custom` (preservando `active`/`dependency`/commenti). Scrittura **atomica** + copia a rotazione in `/data/csrfProtection/backups/` (`maxBackupsPerFile`).
- Le POST fetch delle pagine admin (validate/save/simulate) sono a loro volta protette da CSRF: l'**interceptor** iniettato da `csrfProtection` aggiunge `X-CSRF-Token` in automatico (le pagine admin portano il `<meta>`), quindi il JS client non deve gestire il token.

## Test

I test sono in `tests/`: le route, con mock dell'oggetto condiviso e cartelle temporanee per le scritture (mai quelle reali del plugin o del servizio). Il salvataggio col servizio vero è in `tests/unit/admin/ownerSaves.test.js`.
