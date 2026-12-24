<!-- ital8doc v1-1 · tipo: README · lang: it · rev: 1 · ref -->
> 🌐 Italian reference edition (always up to date). English `README.md` is a stub until release.
# adminUrlRedirect

GUI **admin gemella** del servizio [`urlRedirect`](../urlRedirect/README.it.md): aggiunge la sezione admin `urlRedirectManagement` per leggere le statistiche d'uso dei redirect, modificarne le regole (come testo JSON5 o in un form con riordino) e **provare un percorso** contro le regole vive. Tutte le route richiedono i ruoli root/admin `[0, 1]`. Segue le convenzioni *Twin Admin Plugin* e *The Three Views* (vedi CLAUDE.md).

> 📖 Deep-dive (coordinamento fra le due viste, commenti persi, contatori orfani, perché il reload è obbligatorio): vedi [`EXPLAIN.it.md`](./EXPLAIN.it.md).

Gira nello **stesso processo** di `urlRedirect`: tira dati, validazione e azioni via oggetto condiviso (`pluginSys.getSharedObject('urlRedirect')`) e risolve la cartella del servizio per i suoi `.json5` via `pluginSys.getPlugin('urlRedirect').pathPluginFolder`. Se il servizio è assente o disattivato la GUI mostra un banner « disattivato » e le route che scrivono rispondono **409** invece di esplodere.

## Le tre viste (una sezione, tre pagine)

| Pagina | Vista | Contenuto |
|--------|-------|-----------|
| `index.ejs` | **A — Dati** | KPI (regole per tipo, inerti, hit totali) + tabella **regole e utilizzo** (hit, primo/ultimo) + **contatori orfani** + **tester di percorso** con le catene di salti; auto-refresh |
| `rules.ejs` | **C + B** | Form con **riordino** e editor **JSON5 grezzo** di `redirectMap.json5`, coordinati sullo stesso file |
| `settings.ejs` | **B — Editor JSON5** | `pluginConfig.json5 → custom` del servizio (Valida / Salva e applica) |

## Due cose che rendono questa sezione diversa dagli altri twin

### 1. L'ordine delle regole è la semantica

`urlRedirect` applica la **prima** regola che corrisponde (*first-match-wins*). Spostare una riga non è una preferenza di presentazione: **cambia il comportamento del sito**. Una regola generica messa in alto copre tutte quelle sotto di lei.

Per questo il form ha le frecce ↑↓ come gesto di prima classe, e la pagina lo dice in cima invece che in una nota. In un editor di testo, riordinare quaranta regole a mano è esattamente il lavoro che una GUI deve togliere.

### 2. Una regola può essere valida e però inerte

Tre impostazioni non cambiano *come* si cercano le regole: ne rendono alcune **inerti**. Una regola con `regex:` quando `enableRegex` è `false`, una con `*` quando `enablePatternMatching` è `false`, una destinazione esterna quando `allowExternalRedirects` è `false` — passano la validazione, restano nel file, e `findMatch` le **salta**.

La Vista A le marca con il motivo e l'impostazione da cambiare, e ne mette il conteggio in un avviso in cima. Elencarle come « attive » sarebbe una bugia su regole che l'amministratore crede funzionanti.

## Il tester

`POST /test` risponde alla domanda « cosa farebbe il sito con questo percorso? ». Restituisce la regola vincente **con il suo indice**, il tipo di match, la destinazione, l'URL finale con la query string, e se la regola verrebbe **bloccata** da `allowExternalRedirects` — perché una regola che corrisponde e poi viene bloccata **non è un redirect**: il middleware chiama `next()`, e dire soltanto « trovata » farebbe credere a un 301 che non avverrà.

Inoltre ricostruisce la **catena di salti**, che la validazione non può vedere: `detectLoops()` coglie solo il ciclo diretto `A→B, B→A` fra regole esatte, mentre il tester cammina il percorso e trova sia `A→B→C→A` sia le catene di 301 — ogni salto in più è un giro completo per il visitatore, e i motori di ricerca contano le catene come un costo.

Il tester **non incrementa i contatori e non scrive log**: provare un percorso non deve inquinare le statistiche che la Vista A mostra.

## Route

Prefisso: `/api/adminUrlRedirect/`. Tutte con `access: { requiresAuth: true, allowedRoles: [0, 1] }`.

| Metodo | Path | Scopo |
|---|---|---|
| `GET` | `/status` | KPI, regole annotate con lo stato, contatori, orfani |
| `GET` | `/rules` | testo grezzo di `redirectMap.json5` |
| `POST` | `/validate-rules` | valida senza salvare |
| `POST` | `/rules` | salva il testo (Vista B) → backup, scrittura atomica, `reloadRules()` |
| `POST` | `/rules-form` | salva l'array (Vista C) → backup, sostituzione della sola chiave `redirects`, `reloadRules()` |
| `GET` | `/config` | blocco `custom` del servizio |
| `POST` | `/validate-config` | valida senza salvare |
| `POST` | `/config` | salva → backup, sostituzione del solo blocco `custom`, `reloadConfig()` |
| `POST` | `/test` | prova un percorso, catena compresa |
| `POST` | `/reset-counters` | azzera tutti i contatori |
| `POST` | `/forget-counter` | dimentica un singolo contatore orfano |

## Configurazione

`pluginConfig.json5 → custom`:

| Chiave | Default | Significato |
|---|---|---|
| `autoRefreshSeconds` | `10` | intervallo dell'auto-refresh della Vista A |
| `maxBackupsPerFile` | `10` | backup conservati per file modificato |
| `maxChainHops` | `10` | salti massimi seguiti dal tester; oltre, l'esito è `truncated` |

Dipende da `urlRedirect`, `bootstrap` e `simpleI18n`. I file del servizio li salva il servizio (`configStore`), e le copie di sicurezza finiscono in `/data/urlRedirect/backups/`.

## Installazione su un'installazione esistente

La sezione va dichiarata in `core/admin/adminConfig.json5` in **due** posti: `sections` (che il merge additivo del boot aggiunge da solo) e `menuOrder` (un **array**, che il merge non tocca). Serve quindi la migrazione:

```bash
npm run cli -- migrate adminConfig --dry-run
npm run cli -- migrate adminConfig
```

Senza, la sezione è raggiungibile scrivendo l'URL e **invisibile nel menu**. Dettagli: [`core/migrations/adminConfig/from-v2-to-v3.md`](../../core/migrations/adminConfig/from-v2-to-v3.md).

## Test

```bash
npx jest --config=tests/jest.config.js plugins/adminUrlRedirect
```

I test esercitano le route contro il **servizio vero** caricato su una cartella temporanea, non contro un mock: un validatore finto accetterebbe la forma che il test gli porge, e la divergenza fra ciò che la GUI salva e ciò che il servizio pretende resterebbe invisibile — che è il difetto per cui esiste `tests/unit/admin/guiConfigRoundTrip.test.js`.
