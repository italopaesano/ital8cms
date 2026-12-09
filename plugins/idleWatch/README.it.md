<!-- ital8doc v1-1 · tipo: README · lang: it · rev: 1 · ref -->
> 🌐 Italian reference edition (always up to date). English `README.md` is a stub until release.
# idleWatch

Risponde a **una** domanda sul socket del control plane: *« il sito è abbastanza quieto da riavviare la macchina adesso? »*. Serve a un riavvio **non presidiato** — tipicamente un'unità systemd su NixOS che deve attivare un aggiornamento già costruito — senza troncare la visita di nessuno. Il plugin misura e giudica; la decisione, il privilegio e la finestra oraria restano a chi chiede.

> 📖 Deep-dive tecnico: vedi [`EXPLAIN.it.md`](./EXPLAIN.it.md)

## Cosa fa

- Tiene in memoria **quattro** numeri: quando è partito, l'ultima richiesta che conta come traffico, l'ultima richiesta autenticata, e quali richieste sono in volo **adesso**.
- Risponde al comando **`ital8cms-cli idle`** con un verdetto e la sua **evidenza**: non solo « sì/no », ma quale veto è scattato e con quali numeri.
- Espone **tre codici d'uscita** distinti, perché è l'unica cosa che `ExecCondition=` di systemd legge.
- Filtra i **bot** dal conteggio del traffico (configurabile): senza questo filtro un crawler che passa ogni cinque minuti rinvia il riavvio per sempre, e in silenzio.
- Veta il riavvio mentre una **scrittura di configurazione** o un **self-update del CMS** sono in corso.

E, altrettanto importante, **cosa non fa**: non riavvia nulla (gira come utente non privilegiato), non sa che esistono gli aggiornamenti, non manda mail, **non scrive su disco** (nessuna data dir, nessuna retention), non ritarda né altera alcuna richiesta, non ha rotte HTTP.

## Uso / Quick start

### Chiedere a mano

```bash
npm run cli -- idle            # dentro la cartella dell'installazione
ital8cms-cli idle              # se installato globalmente
ital8cms-cli --json idle       # per chi automatizza
```

```
✗ rinvio — quiete insufficiente: 1m 12s su 15m 0s richiesti
   quiete: 1m 12s · admin: 6h 02m 11s · in volo: 0 · processo su da: 2h 14m 9s
```

### I tre codici d'uscita

| Exit | Significato | Cosa dovrebbe fare il chiamante |
|---|---|---|
| **0** | via libera: sito quieto, niente in volo, nessun lavoro interno | riavviare |
| **1** | rinvia: un veto è scattato, e il motivo è su stdout | riprovare più tardi |
| **3** | nessuno ha risposto: CMS non raggiungibile **oppure** plugin non caricato | **guardare perché** (vedi sotto) |

`3` non è un rifiuto, e tenerlo separato è deliberato. Se il CMS è **giù** non ci sono visitatori da disturbare, quindi il riavvio è gratuito — e rinviare creerebbe un anello cattivo: *il CMS è rotto → nessun riavvio → l'aggiornamento che forse lo ripara non si attiva mai*. Ma `3` copre anche il caso opposto — CMS **vivo** che non sa rispondere (plugin assente, timeout, permessi sul socket) — e lì un riavvio taglierebbe visite reali. Con `--json` il campo `error` distingue: `not_running`/`connection_refused` = giù; qualsiasi altro = vivo ma muto.

### Riavvio automatico su NixOS

Caso d'uso primario. Esempio completo e commentato: **[`scripts/nixos/autoRebootIfQuiet.nix`](../../scripts/nixos/autoRebootIfQuiet.nix)** — da rivedere e adattare, non da importare alla cieca.

Lo schema è questo:

```nix
# Due ExecCondition: c'è qualcosa da attivare, e la build non sta girando.
# Un fallimento SALTA l'unità senza marcarla `failed`.
ExecCondition = [
  "${generazionePendente}"   # readlink /run/current-system != /nix/var/nix/profiles/system
  "${pkgs.bash}/bin/sh -c '! systemctl is-active --quiet nixos-upgrade.service'"
];
ExecStart = "${tentativo}";  # chiede a idleWatch e, se può, `systemctl reboot`
```

Tre punti che l'esempio risolve e che è facile sbagliare:

1. **`--socket` assoluto.** Il client risolve `--config` dalla **CWD** e il socket dalla cartella del config; da un'unità systemd la CWD è `/`, quindi senza `--socket` il client esce con « config non trovato ». Passando il socket si salta del tutto la lettura del config, e root non legge file dell'utente del CMS.
2. **La mail va in un'unità separata.** Un tentativo ogni cinque minuti che manda posta produce **48 mail a notte**. L'esempio tenta ogni 5 minuti e manda **una** mail alle 06:05, solo se la generazione è ancora pendente.
3. **Nessun contatore da persistere.** « Da quante notti sto rinviando » è l'età della generazione in attesa: `stat -c %Y /nix/var/nix/profiles/system`.

Su un systemd non-NixOS cambia soltanto la prima `ExecCondition`, cioè come si stabilisce che un riavvio serve davvero.

## API / Contratto

**Rotte HTTP:** nessuna, per scelta. Un endpoint sarebbe lui stesso traffico — il traffico che tiene il verdetto negativo — e andrebbe poi escluso dal proprio conteggio. Il socket rende il problema inesistente.

**Oggetto condiviso** (`pluginSys.getSharedObject('idleWatch')`):

| Metodo | Restituisce |
|---|---|
| `getVerdict()` | il **giudizio**: `{ quiet, reason, evidence, thresholds }` |
| `getStats()` | la **misura** nuda: istanti in ms, durate in secondi, `botRequestsIgnored` |
| `getConfig()` | una **copia** delle soglie in vigore |
| `reloadConfig()` | rilegge le soglie dal disco e le restituisce; **lancia** su file malformato lasciando in vigore le precedenti |

Giudizio e misura sono separati di proposito: fonderli costringerebbe ogni consumatore a riapplicare le soglie da sé, che è il modo in cui due punti del codice finiscono per decidere « quieto » con criteri diversi.

**Motivi di rifiuto** (`reason`): `in_flight` · `quiet_too_short` · `admin_active` · `internal_jobs` · `internal_jobs_unknown` · `outside_allowed_window` · `thresholds_invalid`.

## Configurazione

Riferimento canonico — blocco `custom` di `pluginConfig.json5`:

| Campo | Default | Che cosa governa |
|---|---|---|
| `quietForSeconds` | `900` | quiete continua richiesta. Misurata da `max(ultima richiesta, avvio del plugin)`: un processo appena partito **non** è « quieto da sempre » |
| `adminQuietForSeconds` | `3600` | quiete dall'ultima richiesta **autenticata**. Volutamente molto più larga: protegge un amministratore che sta lavorando |
| `countBotsAsTraffic` | `false` | se le richieste riconosciute come bot muovono l'orologio. `true` = massima prudenza, al prezzo di rinviare indefinitamente |
| `vetoOnRequestsInFlight` | `true` | se una connessione ancora aperta impedisce il via libera |
| `vetoOnInternalJobs` | `true` | se una scrittura di config in corso o un self-update del CMS impediscono il via libera |
| `allowedWindow` | `""` | cintura di sicurezza opzionale, `"HH:MM-HH:MM"` (anche a cavallo della mezzanotte), nell'**ora locale del processo** — non UTC. **Vuota = nessun vincolo**: l'orologio appartiene a chi chiede |

**Ogni chiave è validata al boot**, e un valore illeggibile **non spegne il veto**: fa rifiutare il caricamento del plugin nominando la chiave. I flag accettano sia `true`/`false` sia `1`/`0` (l'idioma del progetto: `active: 1`, `isInstalled: 1`); le durate sono secondi `>= 0`, dove `0` è l'unico modo dichiarato di disattivare un veto — un valore negativo è un errore, non uno spegnimento.

Se la validazione fallisce, il plugin resta `incomplete` nel boot graceful, il box `[PLUGINS]` lo nomina, il sito resta in piedi e `ital8cms-cli idle` risponde **exit 3** (« nessuno può rispondere »), che il chiamante è costruito per gestire.

`weight: -9` — non è un numero arbitrario: vedi [`EXPLAIN.it.md`](./EXPLAIN.it.md) → *Perché è fatto così*.

## File

```
main.js                      facciata: lifecycle, il middleware osservatore, l'oggetto condiviso
pluginConfig.default.json5   soglie (committato) · pluginConfig.json5 è il vivo, git-ignored
pluginDescription.json5      metadati
lib/verdictResolver.js       il GIUDIZIO, funzione pura (stato, soglie, istante) → verdetto
lib/requestQualifier.js      questa richiesta muove gli orologi?
lib/internalJobsProbe.js     coda di scrittura + lock del self-update
```

Cablaggio fuori dal plugin: `index.js` (hook `idleVerdict`), `core/cliBridge/server.js` (inoltro), `core/cliBridge/handlers.js` (comando `idle`), `bin/ital8cms-cli.js` (verbo e codici d'uscita).

## Dipendenze

Nessuna: né su un altro plugin, né su un pacchetto npm. Usa due moduli **del core** — `core/botDetector` (lo stesso di `analytics`) e `core/isAuthenticated` (la definizione unica di « autenticato ») — così non può divergere da loro.
