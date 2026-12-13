<!-- ital8doc v1-1 · tipo: README · lang: it · rev: 1 · ref -->
> 🌐 Italian reference edition (always up to date). The English `README.md` is a stub until release.

# dbApi

Integrazione SQLite per ital8cms, basata su
[`better-sqlite3`](https://github.com/WiseLibs/better-sqlite3). Darebbe a ogni
plugin un database riservato e al motore di template un database dedicato al
web.

## ⚠️ Stato: SEGNAPOSTO, non una funzionalità

Questo plugin è **un segnaposto** di una capacità che l'architettura dichiara —
«un database si aggiunge via plugin quando serve» — e **non una funzionalità
pronta**. Spedito `active: 0`, e `better-sqlite3` **non è installato** in
un'installazione standard.

Va **riscritto da capo** quando servirà davvero. Nel frattempo resta qui per una
ragione sola: dichiarare che il posto esiste, e dove sta.

**Cosa sapere prima di toccarlo:**

- **`main.js` fa `require('better-sqlite3')` a livello di modulo.** È la stessa
  forma che ha reso il plugin `ccxt` non installabile dal pannello admin:
  l'installer carica `main.js` per validarlo **prima** di installare le
  dipendenze npm, quindi la validazione fallisce. In una riscrittura il
  `require` va dentro `loadPlugin()`.
- **La dipendenza è dichiarata in `nodeModuleDependency`** (modello legacy), non
  in un `package.json` proprio. Una riscrittura dovrebbe passare al modello
  self-contained (pilota: `plugins/adminMedia`).
- **`EXPLAIN.md` sono appunti di lavoro**, con refusi inclusi (`adApi` per
  `dbApi`): va riscritto con il plugin, non prima.

## 🔧 `better-sqlite3`: perché non si aggiorna alla leggera

> Questo avviso **viveva nella regola 12 di `CLAUDE.md`** come eccezione globale
> agli aggiornamenti di routine. La regola è stata ritirata perché la sua parte
> operativa era diventata inerte — `better-sqlite3` non è nel `package.json` di
> root, non è nel lock e non è installato, quindi l'`ignore` di Dependabot
> agiva su un pacchetto che Dependabot non vede. L'**avviso**, però, resta
> valido, e il suo posto è qui: accanto al plugin che lo riguarda, invece che in
> una regola globale che parla di un pacchetto assente.

`better-sqlite3` ha una **build nativa**: compila codice C++ contro l'ABI di
Node, quindi un aggiornamento non è mai solo un numero che cambia. Un bump può
richiedere una toolchain di compilazione presente, rompersi su un cambio di major
di Node, o fallire su architetture per cui non esistono binari precompilati.

Quando si riattiverà il plugin: il range dichiarato è `^9.2.2`, mentre l'ultima
versione è nella serie **12.x**, con cambi di ABI nel mezzo. Va valutata con un
install e dei test mirati, in un **intervento dedicato** — non in un giro di
routine delle dipendenze.

## Come si attiverebbe

```bash
# 1. installa la dipendenza nativa
npm install better-sqlite3

# 2. attiva il plugin nel suo pluginConfig.json5 VIVO
#    { "active": 1 }

# 3. riavvia
npm start
```

Se la dipendenza manca, il plugin resta `incomplete` e il boot prosegue
(comportamento graceful già previsto, box `[PLUGINS]`): non toglie il sito a
nessuno.

## File

```
main.js                     # logica del plugin — require('better-sqlite3') a livello di modulo
functionality.js            # funzioni di supporto
dbFile/                     # dove vivrebbero i .db (git-ignored)
pluginConfig.default.json5  # descrittore (sidecar committato)
pluginDescription.json5     # metadata
EXPLAIN.md                  # appunti di lavoro, da riscrivere col plugin
```

## Dipendenze

| Dipendenza | Tipo | Nota |
|---|---|---|
| `better-sqlite3` `^9.2.2` | npm, **obbligatoria** | build nativa — vedi l'avviso sopra. Non installata di default |
| ital8cms | host | usa `core/loadJson5` |

> Nessun plugin del repository dipende da `dbApi`. Fino alla v3.63.0 lo faceva
> `exampleComplete`, con una dipendenza **dura** che lo rendeva `incomplete`
> appena qualcuno lo attivava per studiarlo: ora è opzionale
> (`plugins/exampleComplete/migrations/from-v2-to-v3.md`).
