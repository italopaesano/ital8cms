<!-- ital8doc v1-1 · tipo: guide · lang: it · rev: 4 · ref -->
> 🌐 Italian reference edition (always up to date). English `deployment.md` is a stub until release.
# Deployment — ital8cms

## ⚠️ Una sola istanza per cartella (single-process)

**ital8cms va eseguito come UN processo per installazione.** Non è una
raccomandazione di prudenza: è un vincolo dell'architettura, e dalla v3.49.0 il
boot lo **rileva**.

I dati stanno su **file** — account, ruoli, configurazioni, stato del rate
limiter, contatori dei redirect — e non c'è alcun lock fra processi. La coda di
`core/json5UpdateQueue.js` serializza il ciclo leggi-modifica-scrivi, ma vive
**in memoria**: copre un processo solo. Due istanze sulla stessa cartella si
sovrascrivono le modifiche a vicenda, **in silenzio**.

```bash
pm2 start index.js -i max      # ❌ NO: avvia N processi sulle stesse cartelle
pm2 start index.js             # ✅ un processo solo
```

Il **cluster mode** di pm2 è esattamente il motivo per cui molti usano pm2, ed è
la trappola: una riga di documentazione non ferma chi non la legge. Per questo al
boot il secondo processo si ferma con un box `[LOCK]` che nomina il PID già
attivo e dice come procedere, invece di partire e corrompere i dati.

**Per servire più traffico:** un reverse proxy davanti a **una** istanza (il
collo di bottiglia è quasi sempre il TLS o gli asset statici, non Node), oppure
più installazioni con **cartelle dati separate**.

**Il lock in pratica.** `ital8cms.lock` nella radice del progetto (git-ignored)
contiene il PID, la radice e il momento in cui quel processo è partito:

| Situazione | Esito |
|---|---|
| nessun lock | si parte |
| PID nel lock **non più vivo** (crash) | lock orfano → si parte, nessun intervento manuale |
| PID vivo ma di **un altro programma** (blackout: i numeri si riusano) | lock orfano → si parte |
| lock con una **radice diversa** | file copiato (succede coi test) → si ignora |
| il processo che ha scritto il lock è **ancora vivo** | box `[LOCK]` + uscita |

Se un lock resta dopo un `kill -9` o un blackout, il boot successivo lo riconosce come
orfano da sé: non c'è niente da cancellare a mano. Su Linux il confronto è esatto; altrove
si va per date.

> **La decisione architetturale resta aperta:** lo storage con lock fra processi
> è lavoro grosso, e dichiarare « single-process per sempre » vincolerebbe il
> futuro del progetto. Quello che non resta aperto è il **silenzio**
> (`REVIEW.md` → B7).

---

## Scopo

Guida al rilascio in produzione di ital8cms: checklist pre-produzione, avvio dell'applicazione, process manager e reverse proxy.

## Checklist pre-produzione

- [ ] Cambiare le chiavi di sessione in `core/priorityMiddlewares/koaSession.json5` (il wizard `npm run start-configure` le genera casuali; un warning al boot avvisa se restano i placeholder)
- [ ] Impostare una `httpPort` adeguata o abilitare HTTPS
- [ ] Rivedere e proteggere il path admin (`adminPrefix`)
- [ ] Abilitare l'autenticazione per le rotte admin
- [ ] Impostare `debugMode: 0` in produzione
- [ ] Rivedere ruoli e permessi utente
- [ ] Includere nelle copie di sicurezza **`/data`** (account, ruoli, configurazioni e dati dei plugin, database SQLite), `/www`, `/themes`, `ital8Config.json5` e i due config del core. `npm run backup` copia tutta l'installazione
- [ ] Lasciare scrivibile `/data` a chi esegue il CMS: con systemd va fra i `ReadWritePaths=`, in un container va su un volume, o gli account spariscono col container
- [ ] Lanciare `npm run update`, `backup`, `restore` e i comandi `cli` con lo stesso utente del CMS: `/data` è chiusa agli altri ([`self-update.it.md`](./self-update.it.md))
- [ ] Configurare un logging adeguato
- [ ] Configurare il reverse proxy (nginx/Apache)
- [ ] Configurare i certificati SSL se si usa HTTPS

## Deployment in produzione

1. **Installare le dipendenze:**
```bash
npm ci --omit=dev
```

2. **Avviare l'applicazione:**
```bash
node index.js
```

3. **Usare un process manager (consigliato):**
```bash
# Installa PM2
npm install -g pm2

# Avvia l'applicazione. Senza --kill-timeout pm2 la uccide dopo 1,6 secondi: bastano a
# salvare i dati, non a finire una richiesta lunga (il CMS ne chiede al più 10)
pm2 start index.js --name ital8cms --kill-timeout 15000

# Riavvio automatico al reboot
pm2 startup
pm2 save
```

4. **Reverse proxy (esempio nginx):**
```nginx
server {
  listen 80;
  server_name example.com;

  location / {
    proxy_pass http://localhost:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection 'upgrade';
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_cache_bypass $http_upgrade;
  }
}
```

Con un proxy davanti va acceso `trustProxy` in `rateLimiter` e `sentinel`, o per il CMS i
visitatori hanno tutti lo stesso indirizzo: [`https.it.md`](./https.it.md) → *Dopo aver
messo il proxy*.

## Gestire l'istanza in produzione (control plane CLI)

A deploy avvenuto, l'istanza **in esecuzione** si pilota da terminale (tipicamente
in SSH) tramite un socket UNIX locale, senza modificare i config a mano. Guida
completa: [`cli-control-plane.it.md`](./cli-control-plane.it.md).

```bash
cd /percorso/di/ital8cms

npm run cli -- status          # pid, uptime, porte, stato admin/reserved/public
npm run cli -- public stop     # finestra di manutenzione: 503 + Retry-After (nessun riavvio)
npm run cli -- public start    # sito pubblico di nuovo online
npm run cli -- admin stop      # disattiva l'area admin (riscrive enableAdmin + riavvia)
npm run cli -- admin start     # la riattiva
npm run cli -- reserved stop   # chiude tutto cio che sta dietro l'autenticazione: 404 (nessun riavvio)
npm run cli -- reserved start  # la riapre
npm run cli -- publicOnly on   # assetto "sito vetrina": reserved stop + admin stop (riavvia)
```

Note rilevanti in produzione:

- **`public start|stop` non riavvia** il processo: è il modo corretto per una
  finestra di manutenzione breve. `admin start|stop` **riavvia**: sotto
  systemd/PM2 il processo esce e il supervisor lo rimette in piedi (il campo
  `supervisor` di `status` mostra la variabile d'ambiente rilevata, es.
  `INVOCATION_ID`).
- **Il socket è il perimetro di sicurezza:** nessuna porta di rete esposta, il
  controllo d'accesso sono i permessi del file (`cli.socketMode`, default `0660`).
  Chi può scrivere sul socket può fermare il sito pubblico.
- **Durante la manutenzione** restano raggiungibili l'area admin e — per default —
  la pagina di login e l'endpoint di autenticazione
  (`maintenance.exemptPaths`), così un amministratore sloggato può rientrare.
  Impostando `exemptPaths: []` ottieni la chiusura totale, ma allora autenticati
  **prima** di fermare il pubblico.
- **Il `--` con `npm run` va sempre messo:** senza, npm scarta i flag (`--json`,
  `--theme`, …) **senza errori**.

## Configurazione via variabili d'ambiente (sviluppo futuro)

Valutare l'uso di variabili d'ambiente:

```javascript
// Caricamento da file .env
const httpPort = process.env.HTTP_PORT || 3000
const debugMode = process.env.DEBUG_MODE === 'true' ? 1 : 0
```

## Riferimenti

- Configurazione HTTPS: vedi la sezione HTTPS in `CLAUDE.md` (futura guida `docs/https.it.md`)
- Sicurezza delle chiavi di sessione: `core/sessionSecurity.js`
- Control plane CLI (gestione dell'istanza in esecuzione, manutenzione, reset):
  [`cli-control-plane.it.md`](./cli-control-plane.it.md)
- Aggiornamento e backup da terminale: [`self-update.it.md`](./self-update.it.md)
