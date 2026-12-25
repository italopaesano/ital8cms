<!-- ital8doc v1-1 · tipo: guide · lang: it · rev: 4 · ref -->
> 🌐 Italian reference edition (always up to date). English `self-update.md` is a stub until release.
# Self-update, backup & restore — ital8cms

Sistema di **aggiornamento del CMS** e di **backup/restore**, guidato da terminale
(script esterni al processo del server). Uno script esterno non è il server:
può fermarlo, allineare i file, reinstallare le dipendenze e lasciare che tu lo
riavvii — senza il problema di un processo che tenta di aggiornare se stesso.

## Comandi

```bash
npm run update            # aggiorna all'ultima release GitHub (o --tag <v>)
npm run backup            # crea uno snapshot dell'installazione in backups/
npm run backup-list       # elenca gli snapshot
npm run backup-manager    # gestisce gli snapshot (elimina/pruna; interattivo)
npm run restore           # ripristina da uno snapshot (--latest | --name <n>)
npm run deps-sync         # riconcilia le dipendenze npm di plugin/temi
```

> ⚠️ **Si lanciano con l'utente che esegue il CMS** — `sudo -u <utente> npm run backup` — e
> così i comandi di `npm run cli` che lavorano sui file. `/data` è chiusa a tutti gli altri:
> chi non può leggerla riceve un errore che lo dice. Per darla anche a un gruppo, per esempio
> a quello che fa le copie: `chgrp -R <gruppo> data && chmod -R g+rX,o= data`. Le cartelle
> che nasceranno dopo saranno aperte allo stesso gruppo, purché l'utente che esegue il CMS ne
> faccia parte (`usermod -aG <gruppo> <utente>`): altrimenti restano chiuse, e il log lo dice.

Tutti accettano `--help`. Gli script di backup/restore usano **solo built-in di
Node** (niente dipendenze npm): restano usabili anche se `node_modules` è rotto —
esattamente quando serve un restore.

## `npm run update` — flusso

Strategia **B (git)**: `git fetch --tags && git checkout <tag>` allinea i file
**tracciati** alla release (gestisce aggiunte/rinomine/rimozioni) e **non tocca**
i file untracked/ignored — i tuoi dati (tutto `/data`, `www/`, media,
`node_modules`, plugin installati a mano). Rete di sicurezza in stile C: backup
pre-update + `node_modules` vecchio conservato per un **rollback offline**.

| Fase | Cosa fa |
|------|---------|
| PREFLIGHT | git disponibile · è un repo git · nessun lock · server sotto supervisor? → **stop + istruzioni** · working tree **tracciato** pulito (modifiche locali a file ufficiali → stop) |
| DISCOVER | ultima release semver via `git ls-remote` (o `--tag` esplicito) + confronto con la versione corrente |
| CONFIRM | conferma (salvo `--yes`); `--dry-run` mostra il piano ed esce |
| FETCH | `git fetch --tags` — **prima** dello stop: un errore di rete non lascia il server giù |
| BACKUP | snapshot pre-update |
| STOP | ferma il server self-managed (SIGTERM → `gracefulShutdown`) |
| BACK | **solo verso una versione che non conosce `/data`**: riporta i file dei plugin in `plugins/` (vedi [*Tornare a una versione vecchia*](#tornare-a-una-versione-vecchia)) |
| APPLY | sposta `node_modules` da parte (rollback offline) · `git checkout <tag>` |
| DEPS | `npm install` (o `--clean` → `npm ci`); il **postinstall** del target lancia `deps-sync` |
| SMOKE | `node --check index.js` + risoluzione dei moduli core |
| ROLLBACK | su errore in APPLY/DEPS/SMOKE → `git checkout <ref-vecchio>` + ripristino di `node_modules` (offline) |
| FINALIZE | successo → libera lo spazio del rollback · **istruzioni di riavvio** |

**Simmetria:** lo script **non riavvia mai** da sé. A fine update stampa
`Riavvia con: npm start`. Coerente col caso supervisor (vedi sotto).

**Flag:** `--tag <v>` (versione esplicita) · `--clean` (`npm ci`) · `--dry-run` · `--yes`.

### systemd / pm2 / supervisor

Se il server è avviato sotto un supervisor (rilevato via `status.supervisor` sul
socket del control plane), l'updater **non lo ferma** (verrebbe riavviato):
si arresta e ti chiede di fermarlo a mano —
`sudo systemctl stop <servizio>` (o `pm2 stop <app>`) — poi rilanci l'update, e a
fine lavoro riavvii con lo stesso supervisor. Solo lo scenario **self-managed**
(bare `node index.js`) viene fermato/riavviato automaticamente (v1).

### « Ci sono modifiche locali a file TRACCIATI »

L'aggiornamento si ferma se un file del progetto è stato cambiato, perché lo
sovrascriverebbe. In due casi la modifica è normale.

**L'elenco contiene solo dei `package-lock.json`.** Li ha riscritti npm, di solito quello di
Node 22. Passa a Node 24.15 o successivo, rimettili com'erano e rilancia:

```bash
git checkout HEAD -- '*package-lock.json'
npm run update
```

**L'elenco contiene `www/index.ejs`, e sei alla `0.0.1-beta.7`.** Solo in quella versione la
home era un file del progetto. Mettila da parte, aggiorna, e rimettila prima di riavviare:

```bash
cp www/index.ejs www/index.mia.ejs
git checkout HEAD -- www/index.ejs
npm run update
mv www/index.mia.ejs www/index.ejs
```

### Aggiornare da una versione vecchia

`npm run update` porta all'ultima versione in un passo solo, da qualunque versione dalla
`0.0.1-beta.3` in poi. Quale hai lo dice `git describe --tags`: fino alla beta.11 il numero
scritto in `package.json` era sbagliato.

- **Il ri-clone chiesto dalle note della beta.11 non serve:** il comando scarica da sé anche i
  tag riscritti. ⚠️ Non usare il `git reset --hard` che quelle note propongono: alla beta.7
  cancella la home del sito.
- **Se compare il box `[MIGRATE]`**, lancia i comandi che elenca e riavvia. Finché non lo fai
  il sito funziona, ma con le regole di prima. Per esempio, venendo dalla beta.7, chi ha il
  ruolo 1 vede ancora le pagine riservate a root, anche se non può usarle.
- **Venendo dalla beta.7 o da più indietro**, il CMS può non partire: rifiuta le chiavi di
  sessione di fabbrica (box `[SESSION]`) e un `accessControl.json5` sbagliato (box
  `[ACCESS]`), che prima accettava. Il box dice come rimediare.

### Il primo avvio dopo il passaggio a `/data`

Fino alla `0.0.1-beta.12` ogni plugin teneva i suoi file — configurazioni, account, log —
nella propria cartella, mescolati al codice. Dalla `0.0.1-beta.13` stanno in **`/data/<plugin>/`**, e
un'installazione che si aggiorna li sposta **da sola al primo avvio**. Non c'è nulla da
lanciare: `npm run update`, riavvio, e nel log compare il box `[RELOCATE]` con il numero di
file spostati.

- **Non si perde nulla.** Un file viene spostato, non ricreato; prima di toccare qualcosa si
  verifica che lo spostamento intero sia possibile, e se si interrompe a metà l'avvio dopo lo
  completa.
- **Il registro** è in `/data/_relocation/<data>/`: `moves.json5` dice da dove a dove,
  `before/` conserva le configurazioni com'erano.
- **Se non è possibile** — disco pieno, permessi, systemd senza `/data` fra i
  `ReadWritePaths=` — non si sposta niente: il CMS parte lo stesso, dal posto vecchio, dice
  perché e riprova all'avvio successivo.
- **Se una configurazione esiste già nei due posti**, diversa e modificata in entrambi, quel
  plugin non parte finché non si sceglie:
  [`relocate`](./cli-control-plane.it.md#relocate-plugin-due-copie-della-stessa-configurazione).
- **Una cartella dati configurata fuori dal progetto** (`dataPath` di analytics o sentinel,
  `SQLitePath` di dbApi) viene **copiata**: gli originali restano dov'erano, e si cancellano
  a mano quando si è sicuri. L'impostazione viene tolta, perché non serve più.
- **In un container `/data` dev'essere un volume**, montato **prima** di aggiornare: se il
  volume è solo `plugins/`, i file ne escono e spariscono col container.

> **Chi fa le copie di sicurezza da sé** — un `rsync`, uno script — deve aggiungere
> **`/data`** all'elenco. `npm run backup` la include già.

### Tornare a una versione vecchia

`npm run update -- --tag <versione>` funziona anche all'indietro, fino alla
`0.0.1-beta.9`. Se la versione di arrivo non conosce `/data`, lo script riporta prima i file
dei plugin in `plugins/<nome>/`: senza, quella versione non troverebbe gli account e ne
creerebbe di **vuoti**. Se non ci riesce, si ferma senza aver cambiato nulla. Un'eccezione, che
lo script elenca: i file la cui cartella di prima è fuori dal progetto restano in `/data`,
perché là fuori non si scrive.

**Prima della beta.9** il comando si rifiuta: quelle versioni non sanno leggere le
configurazioni di oggi, e non partirebbero. Si ripristina lo snapshot che `npm run update` ha
fatto prima di aggiornare, con codice, configurazioni, account e pagine di quel momento:

```bash
npm run backup-list                 # è quello che finisce per _to-<versione nuova>
npm run restore -- --name <nome>
npm install
```

Tornando alla beta.7 rimetti anche qui la tua home: `mv www/index.mia.ejs www/index.ejs`.
Quello che il sito ha scritto dopo l'aggiornamento non si perde: è nello snapshot
`_pre-restore`.

> ⚠️ **Un `git checkout` fatto a mano non lo fa.** Per tornare indietro si usa
> `npm run update -- --tag`. Se è già successo, gli account non sono persi: sono in
> `/data/adminUsers/`, e tornando alla versione nuova con lo stesso comando il CMS li
> ritrova.

### Convenzione dei tag di release

I tag `vX.Y.Z[-pre]` sono confrontati con semver. La convenzione prerelease
"parola-numero" (`beta-3`) è **normalizzata** in "parola.numero" (`beta.3`) per il
solo confronto, così i tag storici e quelli nuovi ordinano coerentemente (il tag
originale è usato per il checkout). I tag non-semver sono segnalati e ignorati nel
calcolo della latest; `--tag` esplicito bypassa la discovery.

## Backup / restore

> ⚠️ **Non è l'unico backup del progetto.** Il wizard di installazione
> (`npm run start-configure`) ne fa uno suo, automatico, in `backups/init-<timestamp>/`
> — che i comandi qui sotto **non vedono**: `backup-list`, `restore` e
> `backup-manager` filtrano per il prefisso `backup-`. I due sistemi a confronto:
> [`backup-strategie.it.md`](./backup-strategie.it.md).

Uno snapshot è una **cartella** in `backups/<timestamp>/` con `tree/` (la copia)
e `manifest.json` (versione, sha git, node, cosa include). Esclusi di default:
`node_modules` (`--with-node-modules` per includerli), `backups/`, `*.sock`. I dati utente
e i config vivi — tutta `/data` — **sono** nello snapshot: sono la parte che conta
preservare. C'è anche `.git` (`--no-git` per escluderla): è ciò che permette al ripristino di
tornare a un'altra versione.

- **`restore`** ripristina in **overlay** (i file dello snapshot sovrascrivono i
  correnti; ciò che non è nello snapshot — es. `node_modules` — resta intatto).
  Prima crea un backup di sicurezza `pre-restore`, gestisce il gate supervisor e
  ferma il server self-managed, poi stampa le istruzioni di riavvio.
  Un'eccezione alla regola dell'overlay: se lo snapshot è **di prima del passaggio a
  `/data`** e l'installazione di dopo (o viceversa), i file dei plugin di adesso vengono
  **messi da parte** in `/data/_relocation/`. Restando, ce ne sarebbero due versioni, di due
  momenti diversi, e il CMS non partirebbe.
  Se poi lo snapshot è di un'altra versione, il codice che quella versione non aveva viene
  tolto: sta in git, e lasciato lì bloccherebbe il prossimo `npm run update`.
- **`/data`, o la cartella di un plugin al suo interno, può essere un collegamento a un
  altro disco:** lo snapshot copia ciò che contiene, e il ripristino lo rimette lì. Un
  collegamento più in profondità resta un collegamento: ciò a cui porta non è nella copia.
- **`restore --latest`** salta gli snapshot interrotti a metà.
- **`backup-manager`** elimina/pruna (retention). `backup-list` è sola lettura.

## Modello delle dipendenze npm (ibrido, per-plugin)

Node risolve `require('lib')` risalendo l'albero: `plugins/x/node_modules` **prima**
della root. Questo abilita due modelli, coesistenti per costruzione:

- **Plugin/tema self-contained** — ha un proprio `package.json`; le sue deps
  vivono in `plugins/x/node_modules` (git-ignored, preservate dagli update, mai
  "pruned" dall'install di root). Installate da `npm install` **dentro** la cartella.
  Pilota: **`adminMedia`** (`@koa/multer`+`multer` come `dependencies`, `sharp`
  come `optionalDependencies`).
- **Plugin/tema legacy** — nessun `package.json`; dichiara `nodeModuleDependency`
  in `pluginConfig`; le deps vivono nel `node_modules` di **root**.

### `deps-sync` (fase 6.5 dell'update)

`npm run deps-sync` riconcilia entrambi i rami, per i soli plugin **attivi**
(mirroring del boot gate; i disabilitati come `dbApi` sono saltati):

- self-contained → `npm install` (o `--clean` → `npm ci`) dentro la cartella;
- legacy → `npm install --no-save <pkg>@<range>` a root per i moduli mancanti/
  incompatibili (il `package.json` di root è di git: un `--save` verrebbe
  sovrascritto dal prossimo checkout di release);
- **realign**: per ogni plugin/tema con config vivo, riallinea
  `nodeModuleDependency` del vivo dal `.default`. Necessario perché il merge
  additivo dello schema non tocca le chiavi esistenti: fixa il boot gate quando
  una release cambia i range o **svuota** il campo (migrazione self-contained).

Errori **warn-non-fatali** (un dep non risolto → il plugin resta `incomplete`, il
boot resta graceful). È cablato anche come **`postinstall`** di root: `npm install`
sincronizza da sé le deps plugin-local (`--postinstall` esce sempre 0, non fa mai
fallire l'install).

Il ramo self-contained di `deps-sync` e la **transizione d'installazione** del boot
(`pluginSys`, vedi spigolo #5) condividono lo stesso helper `core/installPluginNpmDeps.js`
(che a sua volta è l'unica fonte di verità della sanificazione dell'ambiente npm,
`sanitizedNpmEnv`): un unico posto dove `npm install` viene lanciato dentro la cartella
di un plugin/tema self-contained.

### Perché il `node_modules` plugin-local funziona (risoluzione di Node)

Un dubbio ricorrente: se il plugin viene `require`ato *dentro* `index.js`/`pluginSys`,
il suo `node_modules` — sepolto in una sottocartella stratificata — non viene forse
ignorato, facendo mancare le dipendenze? **No.** La risoluzione dei moduli di Node
**non** è relativa a *chi innesca* il require, ma a **dove sta fisicamente il file**
che esegue `require('lib')`: Node costruisce `module.paths` risalendo l'albero delle
cartelle a partire dalla directory del file stesso (`__dirname`) e si ferma alla
**prima** corrispondenza. Quando `plugins/adminMedia/main.js` fa
`require('@koa/multer')`, l'ordine di ricerca è:

```
plugins/adminMedia/node_modules   ← per PRIMO (priorità massima)
plugins/node_modules
node_modules                       ← root, solo come fallback
… (risale fino a /node_modules)
```

Il fatto che il caricamento sia *innescato* da `core/pluginSys.js` (via
`require(path.join(..., 'plugins', pluginName, 'main.js'))`) è irrilevante: conta solo
che `main.js` e i suoi sotto-moduli vivano **dentro** la cartella del plugin. Il
`node_modules` plugin-local ha quindi **priorità** su quello di root, non è affatto
inutile.

### Spigoli e vincoli del modello per-plugin (impatti da conoscere)

La meccanica base è solida, ma il modello ibrido introduce **7 comportamenti
spigolosi** che si rompono in silenzio se ignorati. Sono precondizioni/vincoli, non
difetti — vanno rispettati e (in prospettiva) coperti da test di regressione.

1. **Il `require` DEVE partire da un file interno al plugin.** La risoluzione risale
   da `__dirname` del file che chiama `require`. Se una dipendenza del plugin venisse
   `require`ata da un file **core** (es. `core/qualcosa.js` che fa `require('sharp')`
   per conto del plugin), Node risalirebbe da `core/` e **non** vedrebbe
   `plugins/x/node_modules`. Regola: **ogni plugin fa i propri require a casa propria**
   (in `main.js` o nei suoi `lib/*.js`), mai delegandoli al core.

2. **Doppia istanza / problema del singleton.** Se lo stesso modulo esiste sia in root
   sia nel plugin (magari a versioni diverse), Node carica **due copie distinte** in
   memoria. Innocuo per librerie "foglia" (`multer`, `sharp`: nessuna identità
   attraversa il confine), ma è un bug sottile se un plugin impacchetta la propria copia
   del **framework** (`koa`, `@koa/router`) e passa oggetti con controlli `instanceof`
   attraverso il confine plugin↔core. Regola: **i plugin non bundlano il framework** —
   lo usano da root.

3. **Nessun hoisting/dedup con root.** Il `node_modules` plugin-local non è deduplicato
   con quello di root: due versioni della stessa lib = **doppio peso su disco** +
   possibile *version-skew*. È il prezzo (voluto) dell'isolamento; va messo in conto
   nel dimensionamento del deploy.

4. **Moduli nativi (sharp, better-sqlite3).** Il binario nativo è compilato/scaricato
   **dentro** il `node_modules` del plugin. Dopo un **major di Node** l'ABI cambia e
   serve ricompilare (`npm run deps-sync -- --clean`). Per questo `sharp` è dichiarato
   in `optionalDependencies`: se il build fallisce, il boot resta **graceful** (plugin
   `incomplete`) invece di crashare.

5. **`deps-sync` tocca solo i plugin ATTIVI** (mirroring del boot gate; `dbApi`
   disabilitato è saltato). Se **attivi** un plugin self-contained *dopo* aver già
   installato, `deps-sync` da solo non lo coprirebbe fino al prossimo `npm install`/
   `npm run deps-sync`. **Rete di sicurezza:** al **primo boot** dopo l'attivazione, la
   **transizione d'installazione** in `pluginSys` (`isInstalled` non-1 → 1) esegue da
   sé `npm install` dentro la cartella del plugin (`core/installPluginNpmDeps.js`),
   prima di `require(main.js)` — così il plugin non resta `incomplete` in attesa di un
   `deps-sync` manuale. È best-effort: se `npm install` fallisce il boot resta graceful
   (`loadPlugin` resta l'arbitro → il plugin va `incomplete` come sempre). Gira una
   sola volta (alla transizione); ai boot successivi, con `isInstalled: 1`, è saltata.

6. **Landmine `npm workspaces`.** Se in `package.json` di root si aggiungesse
   `"workspaces": ["plugins/*"]`, npm farebbe **hoisting** di tutto in root e il modello
   per-plugin **salterebbe del tutto** (le deps finirebbero in root, non più isolate).
   Regola: **non abilitare workspaces** senza riprogettare consapevolmente il modello.

7. **`postinstall` = esecuzione di script arbitrari.** `deps-sync` come `postinstall`
   di root lancia `npm install` dentro ogni plugin self-contained, e ogni install
   esegue i lifecycle script delle **sue** dipendenze. È il normale rischio
   supply-chain di npm, ma con **più punti d'ingresso** (uno per plugin
   self-contained). Da considerare nella valutazione di sicurezza delle dipendenze.
   **Nota (trigger di boot):** dalla v2.60.0 anche la **transizione d'installazione**
   in `pluginSys` lancia `npm install` per un plugin self-contained (spigolo #5),
   quindi i lifecycle script possono girare **al riavvio**, non solo a
   `npm install`/`deps-sync`. Rientra nel confine di fiducia esistente (vedi
   §Sicurezza), ma il trigger "basta riavviare" è meno evidente.

## Precondizioni e limiti (v1)

- **Deploy da clone git** (per la strada B). Deploy da tarball/npm non ancora
  supportato dall'updater.
- Auto-stop/riavvio solo **self-managed**; sotto supervisor, stop/start manuali.
- `npm start` è `node index.js`; l'auto-reload da sviluppo è su `npm run dev`
  (nodemon). Se rimetti nodemon a mano, evita di aggiornare mentre è in watch.
- `restore` è **overlay** (non rimuove i file creati dopo lo snapshot).
- `.update.lock` in root impedisce update concorrenti.

> **Strumento gemello — control plane CLI:** questi script agiscono **dall'esterno**
> del processo (possono fermarlo); per pilotare l'istanza **in esecuzione** (stato,
> area admin, finestra di manutenzione, reset a caldo) si usa `npm run cli -- …`
> → [`cli-control-plane.it.md`](./cli-control-plane.it.md). Utile prima di un
> update: `npm run cli -- public stop` mette il sito in manutenzione senza riavvio.

## Sicurezza

Questi sono strumenti da **terminale** eseguiti da chi ha accesso shell al server
(non endpoint web). Note rilevanti:

- **I backup contengono segreti.** Uno snapshot include `certs/` (chiavi TLS),
  le chiavi di sessione (`koaSession.json5`), `.env` e gli hash delle password
  (`userAccount.json5`). Le cartelle di backup sono create con permessi **0700** e
  i file mantengono i loro permessi originali, ma proteggi comunque `backups/` e
  non condividere gli snapshot. `.gitignore` esclude già `backups/`. Lo stesso vale per
  `/data`, che al boot viene resa leggibile dal solo utente che esegue il CMS.
- **Integrità dell'update.** L'update si fida del trasporto **HTTPS** verso GitHub
  e dell'integrità degli oggetti git; **non** verifica firme dei tag. Un account
  GitHub compromesso o un MITM (con HTTPS rotto) potrebbe servire codice
  malevolo — come per la maggior parte degli updater. La verifica di **tag/release
  firmati** è un possibile hardening futuro.
- **`npm install` esegue script di lifecycle.** L'install di root e quelli
  plugin-local eseguono gli script (`postinstall`, ecc.) delle dipendenze e dei
  plugin self-contained — comportamento npm standard. Rientra nel confine di
  fiducia esistente (chi può scrivere in `plugins/` esegue già codice al boot);
  dalla v2.60.0 anche la transizione d'installazione a boot lancia gli install
  plugin-local (spigolo #7). I nomi/range dichiarati in `nodeModuleDependency` sono
  **validati** prima di passarli a `npm install` (no arg-injection).
- **Input.** I nomi dei backup sono risolti contro le cartelle reali (niente path
  traversal); le etichette sono sanificate; i ref di checkout sono validati; il
  lock è creato in modo atomico.

## Architettura (moduli)

```
scripts/
├── update.js            # orchestratore update
├── backup.js · backupList.js · backupManager.js · restore.js
├── depsSync.js          # entrypoint deps-sync (+ --postinstall)
└── lib/
    ├── updateEngine.js         # git + discovery/selezione release (selectLatest puro)
    ├── backupEngine.js         # snapshot/list/prune/restore (fs.cpSync)
    ├── pluginDepsReconciler.js # riconciliazione a due rami + realign (riusa checkNpmDeps)
    ├── serverControl.js        # status/stop via unix socket (no dep npm)
    └── cliArgs.js              # parser argomenti minimale
```

Riusi: `core/pluginStateResolver.checkNpmDeps` (stati npm), `core/setJson5Key`
(realign preservando i commenti), `core/installPluginNpmDeps` (`npm install` nella
cartella di un plugin/tema self-contained — condiviso con la transizione
d'installazione del boot in `pluginSys`), il control plane socket del `cliBridge`
(`status.supervisor`), `gracefulShutdown` di `index.js` (SIGTERM).

**Test** (suite dedicata, `tests/unit/updateSystem/` + `tests/integration/updateSystem/`):
`cliArgs`, `updateEngine` (versionFromTag/selectLatest/parseOwnerRepo/guard checkout),
`backupEngine` (roundtrip, esclusioni, perms 0700, symlink, humanSize),
`serverControl` (socket finto, stop self-managed con SIGTERM reale, gate supervisor,
pid non valido), `pluginDepsReconciler` (rami, gate active, realign, validazione
spec); integrazione `gitApply` (checkout reale che preserva gli untracked) e
`scriptsCli` (i veri entrypoint via child-process: backup/list/restore roundtrip,
deps-sync, guardie di update, path-traversal). Gli entrypoint accettano l'env
**`ITAL8CMS_PROJECT_ROOT`** (default = root del repo) per operare su una root
usa-e-getta: usato dai test per non toccare l'installazione reale.
