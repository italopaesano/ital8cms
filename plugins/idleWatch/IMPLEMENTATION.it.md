<!-- ital8doc v1-1 · tipo: guide · lang: it · rev: 1 -->
> ⚠️ **File di lavoro TRANSITORIO.** Traccia l'implementazione in corso di `idleWatch`
> per poterla riprendere dopo un'interruzione. Alla chiusura dello step 8 va **eliminato**
> (ciò che merita di sopravvivere finisce in `README.it.md` / `EXPLAIN.it.md`). Per la
> stessa ragione **non ha lo stub inglese**: non è un documento pubblicato.

# idleWatch — stato dell'implementazione e checklist di ripresa

## Dove siamo

**TUTTI E 9 GLI STEP CHIUSI** (2026-12-08). Suite completa verde: 205 suite, 5868 test.

> Questo file ha esaurito il suo scopo (era transitorio: vedi l'avviso in testa).
> Resta in piedi solo perché la sua eliminazione è una decisione del maintainer —
> `git rm plugins/idleWatch/IMPLEMENTATION.it.md` quando vuoi. Ciò che meritava di
> sopravvivere è già in `README.it.md`, `EXPLAIN.it.md`, `CHANGELOG.md` e `TODO.md`.

**Due scambi d'ordine dichiarati durante l'esecuzione:** `getStats()` è stato
anticipato dallo step 4 allo step 3 (il cancello dello step 3 chiede di osservare
`inVolo > 0` durante una richiesta, e l'unico osservatore legittimo era quello —
l'alternativa era inventare un accessore di test, cioè un nome nuovo da approvare);
e lo **step 6 è stato eseguito prima dello step 4**, perché `getVerdict()` consuma
la sonda dei lavori interni e senza di essa avrebbe risposto sempre
`internal_jobs_unknown`.

## Che cosa fa questo plugin

Risponde a **una** domanda sul socket del control plane: *« il sito è abbastanza
quieto da riavviare la macchina adesso? »*. Serve a un'unità systemd su NixOS che
deve attivare un aggiornamento già costruito (`nixos-rebuild boot --upgrade`) senza
troncare la visita di nessuno.

**Non** riavvia, **non** manda mail, **non** scrive su disco, **non** conosce gli
aggiornamenti, **non** legge l'orologio, **non** ritarda alcuna richiesta, **non**
ha rotte HTTP. Politica, privilegio e finestra oraria stanno nel chiamante.

**Scenario reale di destinazione:** una sola istanza, utente di sistema `ital8cms`,
`system.autoUpgrade` con `operation = "boot"` alle 02:00, finestra di tentativi
02:00–06:00, nessun rinvio massimo (solo una mail all'amministratore), il CMS
riparte da sé dopo il reboot.

## Decisioni approvate — NON riaprirle

| Decisione | Esito |
|---|---|
| Direzione | **Pull, non push**: il plugin risponde, non notifica |
| Interfaccia | **solo socket CLI**, verbo unico `idle` con `--json`. File di stato **scartato** (il client già distingue i tre errori di trasporto) |
| Exit code | `0` via libera · `1` rinvia (col motivo) · `3` nessuno può rispondere (CMS non raggiungibile **o** plugin non caricato) → chi chiede decide, e per il reboot `3` vale **via libera** (a CMS giù non ci sono visitatori) |
| Oggetto condiviso | `getVerdict()` + `getStats()` + `getConfig()` + `reloadConfig()` — giudizio e misura **separati** di proposito |
| Finestra verdetto↔riavvio | **idle continuo**, nessun lease, nessun 503 |
| Mail | resta in **NixOS** (msmtp + `postStop` già funzionanti), non nel plugin `mailer` |
| Età del rinvio | gratis da `stat -c %Y /nix/var/nix/profiles/system` — **nessuno stato persistito**, da nessuna delle due parti |
| Finestra oraria | di **systemd** (`OnCalendar`). `allowedWindow` nel config è una cintura opzionale, vuota di default |
| Ordine di lavoro | il **giudizio puro** si scrive e si prova **prima** del misuratore |
| Veto « backup in corso » | **non implementato**, esenzione dichiarata (vedi *Limiti dichiarati*) |
| Twin `adminIdleWatch` | **dopo**, fuori da questi 9 step |

## Nomi approvati dal maintainer (regola 3 soddisfatta)

Plugin `idleWatch` · verbo CLI `idle` · metodi `getVerdict()` / `getStats()`

Chiavi di `custom`: `quietForSeconds` (900) · `adminQuietForSeconds` (3600) ·
`countBotsAsTraffic` (false) · `vetoOnRequestsInFlight` (true) ·
`vetoOnInternalJobs` (true) · `allowedWindow` ("")

Moduli: `lib/verdictResolver.js` · `lib/requestQualifier.js` · `lib/internalJobsProbe.js`

Esempio NixOS: `scripts/nixos/autoRebootIfQuiet.nix`

> ⚠️ Qualunque nome **nuovo** oltre questi va proposto al maintainer con 2-3
> alternative, e si attende l'approvazione prima di scrivere (CLAUDE.md regola 3).

## Checklist degli step

### Fase A — Il plugin da solo

- [x] **Step 1 · Scheletro inerte** — `main.js`, `pluginConfig.default.json5`
      (`schemaVersion: 1`, `weight: -9`, 6 chiavi), `pluginDescription.json5`
      (`0.1.0`). *Cancello verificato:* config parsato, boot lo carica **2°** fra
      `simpleI18n` (-10) e `analytics` (-8), nessuna voce nuova nel box `[WEIGHT]`,
      32 test verdi su `middlewareOrder` + `routeContract` + `pluginLoading`, vivo
      materializzato e coperto da `.gitignore:91`.
- [x] **Step 2 · `lib/verdictResolver.js` puro + test** — funzione
      `(stato, soglie) → verdetto`; **nessun `Date.now()` dentro** (l'istante entra
      come argomento), nessuna lettura di file. Test:
      `tests/unit/idleWatch/verdictResolver.test.js`.
      *Cancello:* i cinque veti nell'ordine dichiarato, il primo che scatta vince,
      evidenza completa; confini provati a ±1s; il caso
      `max(ultimoTraffico, avviatoIl)`. **Mutazione:** spostare un confine di un
      secondo → rosso, e il messaggio deve nominare **quale** soglia; invertire due
      veti → rosso, e deve dire quale si aspettava.
      *Cancello verificato:* 32 test verdi; mutazione `>=`→`>` sul confine della
      quiete e inversione dei primi due veti, **entrambe rosse con il messaggio che
      nomina la causa**. ⚠ La prima stesura NON passava il proprio cancello: le
      asserzioni di confine erano `expect(v.quiet).toBe(true)` e stampavano solo
      « Expected: true / Received: false ». Corretto con `esigiVerdetto()`, un
      `Error` costruito a mano che riporta motivo atteso/ottenuto, evidenza e
      soglie — **non** `toMatchObject`, che stampa solo le chiavi differenti.
- [x] **Step 3 · Il misuratore** — middleware + 4 variabili di modulo
      (`startedAt`, `ultimoTraffico`, `ultimaAttivitaAdmin`, `inVolo`) +
      `lib/requestQualifier.js`. **Classificare `idleWatch` in
      `tests/integration/middlewareOrder.test.js`**: `OSSERVANO` (riga 87) e
      `CONTRIBUISCONO` (riga 143).
      *Cancello:* `inVolo > 0` **durante** una richiesta che resta aperta (serve una
      rotta lenta di prova, altrimenti il contatore non si vede mai diverso da zero);
      l'orologio si muove su una pagina e su `/api/*`, **non** su uno User-Agent di
      bot; il `finally` decrementa anche quando l'handler lancia.
- [x] **Step 4 · Oggetto condiviso** — `getVerdict` / `getStats` / `getConfig` /
      `reloadConfig`. Leggere le variabili di modulo **al momento della chiamata**,
      non catturate al mount (la lezione di `plugins/urlRedirect/main.js:122`:
      altrimenti `reloadConfig()` è una bugia).
      *Cancello:* muovere lo stato con richieste vere, poi `getVerdict()`; cambiare
      una soglia + `reloadConfig()` → il verdetto cambia senza riavvio. È la
      **cucitura** dove né lo step 2 né lo step 3 arrivano.

### Fase B — Il canale

- [x] **Step 5 · Verbo `idle` sul socket** — `index.js` (hook via
      `getSharedObject('idleWatch')`, schema della **riga 372**),
      `core/cliBridge/handlers.js` (comando `idle`), `bin/ital8cms-cli.js` (riga
      leggibile + `--json` + exit `0`/`1`/`3`).
      *Cancello:* test d'integrazione che pretende **exit code E output**, col
      fallimento che stampa la risposta JSON intera e l'uscita del processo
      (principio 2). **Niente `toMatchObject`**: `Error` costruito a mano, come
      `expectBootListening` in `tests/integration/bootLifecycle.test.js`.
- [x] **Step 6 · `lib/internalJobsProbe.js`** — `pendingQueueCount()` di
      `core/json5UpdateQueue` + `existsSync` su `.update.lock`.

### Fase C — Presidi e documentazione

- [x] **Step 7 · Censimento** — classe: *« tutto ciò che rende non sicuro un
      riavvio »*. Enumera le fonti di veto (candidato concreto: gli script di
      `scripts/` che toccano i file dell'installazione), ciascuna classificata
      « deve vetare » o « esente, perché… ». **Mutazione:** aggiungere un membro
      non classificato → rosso, e il messaggio deve **nominarlo**.
- [x] **Step 8 · Documentazione** — `README.it.md` + `EXPLAIN.it.md` + stub
      inglesi; puntatore in CLAUDE.md; verbo `idle` in
      `docs/cli-control-plane.it.md` e nel blocco di riferimento rapido di
      CLAUDE.md; `CHANGELOG.md`; riga in `TODO.md` per il lock di backup/restore;
      **allargare `scripts/nixos/README.it.md`**, che oggi si dichiara solo
      « Generatore deploy HTTPS »; **eliminare questo file**.

### Fase D — Il campo

- [x] **Step 9 · Le due unità NixOS** — `scripts/nixos/autoRebootIfQuiet.nix`
      (materiale da rivedere, mai installato da noi: precedente di
      `httpsGenerator.js`) + la ricetta nell'`EXPLAIN.it.md`. Due unità separate:
      il tentativo ogni N minuti nella finestra, la mail del mattino **una volta
      sola** (un tentativo al minuto che manda mail = 120 mail a notte).
      *Cancello:* `systemctl start` a mano nelle due condizioni — **prova che
      spetta al maintainer sulla macchina**, non verificabile da qui.

## Fatti già verificati sul codice — non rifare la verifica

| Fatto | Dove |
|---|---|
| Il core **nomina già** un plugin opzionale e ne passa le funzioni al bridge: precedente esatto per lo step 5 | `index.js:372` (`getSharedObject('sentinel')`), opzioni del bridge a `index.js:201-231` |
| Il client CLI distingue già **tre** errori di trasporto: `not_running`, `connection_refused`, `permission_denied` | `bin/ital8cms-cli.js:320-343` |
| Il client risolve `--config` dalla **cwd** e il `socketPath` dalla **cartella del config** → da systemd serve `--socket` **assoluto** | `bin/ital8cms-cli.js:164-180` |
| Socket `0660` di proprietà dell'utente del CMS; root scavalca i permessi | `core/cliBridge/server.js:137-220`, `ital8Config → cli.socketMode` |
| La coda di scrittura **è interrogabile**: `pendingQueueCount()` già esportata | `core/json5UpdateQueue.js:143-147` |
| L'aggiornamento del CMS **lascia un lock** su disco | `scripts/update.js:42` (`.update.lock`) |
| `backup.js` / `restore.js` **non** lasciano traccia (processi separati) | assenza verificata in `scripts/` |
| Il censimento dei middleware è **testuale**: `/\bgetMiddlewareToAdd\b/` sul sorgente di ogni plugin **attivo** → finché il metodo non serve, la stringa non deve comparire **nemmeno in un commento** | `tests/integration/middlewareOrder.test.js:143-158` |
| Le sessioni sono **solo cookie firmati, senza store** → non esiste alcun elenco delle sessioni attive | `core/priorityMiddlewares/koaSession.default.json5` (nessuna chiave `store`) |
| `analytics` riconosce i bot (`isBot`, `botName`) ed **esclude** `/api/` e le risorse dei temi — `idleWatch` invece le **conta** | `plugins/analytics/lib/eventCollector.js:117`, `plugins/analytics/main.js:88-100` |
| Convenzione test: unitari in `tests/unit/<plugin>/`, integrazione in `tests/integration/` in piano | `tests/unit/`, `tests/integration/` |
| 17 plugin su 28 hanno una `lib/` propria; quelli senza sono plugin da un solo file | sweep su `plugins/*/lib` |

## Derive di documentazione aperte (da chiudere allo step 3/8)

1. **`adminAccessControl` passa da 6° a 7°** nell'ordine di caricamento: CLAUDE.md
   afferma « carica 6°, subito dopo la sua dipendenza », e il box `[WEIGHT]` al boot
   ora dice posizione 7. Nella stessa frase cresce di uno il totale degli installabili.
2. **« sei » diventa sette**: CLAUDE.md elenca i sei plugin che contribuiscono
   davvero un middleware, e lo stesso numero è nel **nome del test**
   `'CHI contribuisce davvero un middleware — sei, non nove'`.
3. **Deriva preesistente, non causata da noi:** l'intestazione di
   `plugins/analytics/main.js:20` dichiara `WEIGHT: 5`, mentre il `.default` ha `-8`
   dalla migrazione `from-v1-to-v2`. Segnalata al maintainer, non toccata.

## Limiti dichiarati (vanno nel doc, non taciuti)

1. **Backup e restore sono invisibili.** `idleWatch` vede la coda di scrittura
   in-process e il lock dell'update del CMS, ma non un `npm run backup` / `npm run
   restore`: girano come processi separati e non lasciano traccia. **L'esenzione vale
   perché** quei comandi li lancia a mano lo stesso amministratore, fuori dalla
   finestra notturna, e l'aggiornamento del CMS è manuale e non si sovrappone a
   quello automatico di NixOS. **Scade** il giorno che il backup diventa schedulato o
   parte da un'altra mano → allora `backup.js` e `restore.js` vanno dotati dello
   stesso lock di `update.js`. Riga da mettere in `TODO.md` allo step 8.
2. **« Admin al lavoro » è un indizio, non un fatto** (nessuno store di sessione):
   chi scrive in una `textarea` per cinquanta minuti senza salvare non genera
   richieste.
3. **Un processo appena avviato non è « quieto da sempre »**: la quiete si misura da
   `max(ultimoTraffico, avviatoIl)`.
4. **« Bot » è un'euristica** sullo User-Agent; l'errore cade nella direzione
   prudente (rinvii un riavvio che potevi fare).

## Prompt di ripresa

Da incollare in una sessione nuova dopo un'interruzione:

```
Riprendi l'implementazione del plugin idleWatch di ital8cms.

Leggi PRIMA plugins/idleWatch/IMPLEMENTATION.it.md: contiene le decisioni già
approvate dal maintainer (non riproporle), i nomi già approvati, la checklist dei
9 step con quelli chiusi, i fatti già verificati sul codice con file:riga (non
rifare quelle verifiche) e le derive di documentazione aperte.

Riprendi dal primo step NON spuntato e rispetta il suo cancello: ogni step si
chiude con una verifica ESEGUITA, non dedotta, e dove previsto con la mutazione
del presidio (reintrodurre il difetto, vederlo diventare rosso, e leggere il
messaggio: se non nomina la causa, la diagnostica non c'è ancora).

Vincoli del progetto che valgono sempre: nessun nome nuovo senza propormi 2-3
alternative e attendere la mia approvazione (CLAUDE.md regola 3); loadJson5() per
leggere i .json5 e scritture atomiche; commenti del codice in inglese, commenti
dei file di configurazione in italiano.

Alla fine dello step aggiorna la checklist di quel file con il cancello
verificato, poi FERMATI e aspetta il mio via per lo step successivo.
```
