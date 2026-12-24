<!-- ital8doc v1-1 · tipo: decision · lang: it · ref -->
# Decisione: la cartella dati dei plugin (`/data/<plugin>/`)

> **Stato: IMPLEMENTATO (v4.0.0, 2026-12-24)** — standard discusso e approvato dal
> maintainer il 2026-12-23. Come è stato realizzato:
> [`plugin-data-folder-implementation.it.md`](./plugin-data-folder-implementation.it.md).

**Il principio in una riga:** in `plugins/<nome>/` c'è solo codice, identico al
repository; tutto ciò che nasce o cambia sul posto sta in `/data/<nome>/`.

---

## Contesto

Com'era prima: ogni plugin decideva da sé dove scrivere, e nessuno lo controllava.
Misurato il 2026-12-23 su un'installazione avviata da zero:

- con `dbApi` spento (il default), **nessuna** scrittura finisce in `/data`: vanno
  tutte in `plugins/`, `themes/`, `core/` e `www/`;
- la regola che già esiste — dichiarare le cartelle dati con `getWritablePaths()` —
  è rispettata da **5** plugin; `rateLimiter`, `mailer`, `urlRedirect` e altri
  scrivono senza dichiararlo;
- il `.gitignore` va aggiornato a mano per ogni plugin, e **ne mancano già**: la
  coda, il log e la posta di prova di `mailer`, e i `backups/` di `adminSeo`,
  `adminAnalytics`, `adminRateLimiter` e `adminCsrfProtection` non sono ignorati;
- otto plugin raggiungono i file di un altro plugin. Uno di essi,
  `adminBootstrapNavbar`, legge `userRole.json5` di `adminUsers` con il percorso
  scritto a mano e un `catch` che restituisce `null`: se il file si sposta, il
  controllo dei ruoli sparisce **senza alcun errore**.

---

## Decisione

```
/data/
  seo/
    pluginConfig.json5      configurazione
    seoPages.json5          configurazione
    backups/                dati di seo
    dbApi/seo.db            scritto da dbApi per seo
  adminSeo/
    pluginConfig.json5
```

### Struttura

1. **Una cartella per plugin.** Ogni plugin, admin compresi, ha `/data/<nome>/`,
   con lo stesso nome della sua cartella in `plugins/`. In `plugins/<nome>/` resta
   solo codice, `.default.json5` compresi.
2. **Le configurazioni stanno al primo livello**, col nome del loro originale senza
   `.default`: `plugins/seo/seoPages.default.json5` → `/data/seo/seoPages.json5`.
   È così che il CMS sa quali file sono configurazioni: esiste il loro `.default`.
3. **Il resto è libero.** Il plugin organizza i propri dati come vuole, con due
   divieti: un file di dati non può avere il nome di una configurazione, e una
   sottocartella propria non può avere il nome di un altro plugin.
4. **I nomi che iniziano con `_` sono riservati al CMS.** Il nome di un plugin
   installato da Git deve iniziare con una lettera (`plugins/admin/pluginsInstall.js`),
   quindi non può collidere. I temi restano dove sono e non usano questo spazio.

### Accesso

5. **Un plugin non legge né scrive i dati di un altro.** Usa una funzione offerta
   dal proprietario, che valida, salva e ricarica. Vale anche per i plugin admin e
   anche per la sola lettura. La configurazione del CMS (`ital8Config.json5`) non è
   il dato di un plugin: leggerla resta lecito.
6. **Un plugin può scrivere per un altro solo in una sottocartella col proprio
   nome.** Oggi è il solo caso di `dbApi`: `/data/seo/dbApi/`. I dati restano del
   plugin che **ospita** la sottocartella, non di chi la scrive: rimuovere `dbApi`
   non cancella i database degli altri.
7. **Il percorso lo fornisce il core.** Nessun plugin lo costruisce a mano.
   Spariscono le impostazioni `SQLitePath` (`dbApi`) e `dataPath` (`analytics`,
   `sentinel`, `exampleComplete`).
8. **`/data` è privata:** mai servita via web, ignorata da git, leggibile solo
   dall'utente che esegue il CMS, e quindi solo da lui si lanciano i comandi che la
   leggono. Un gruppo ci entra se qualcuno glielo apre apposta. Contiene hash di password.

### Passaggio allo standard

9. **Un flag dichiara che il plugin segue lo standard:** `usesDataFolder: true` in
   `pluginDescription.json5`. Se manca, il plugin funziona nel vecchio modo, con un
   avviso al boot.
10. **I vecchi file vengono SPOSTATI, mai persi.** La migrazione è **centralizzata
    nel core**, vale per tutti i plugin e riguarda tutto: configurazioni, dati e
    copie di backup. In ogni momento ogni file esiste in almeno uno dei due posti.
11. **Il CMS non ricrea mai un file dal `.default` se ne esiste già uno nell'altro
    posto.** Vale nei due sensi, quindi anche tornando a una versione precedente. Se
    il file esiste in entrambi i posti, il CMS non sceglie: ferma quel plugin e
    avvisa. Fanno eccezione i casi in cui non c'è nulla da scegliere: due copie uguali,
    una configurazione mai modificata, i dati (vale la copia in uso). La copia scartata
    si conserva sempre.
12. **I plugin che condividono file si migrano nello stesso aggiornamento.**
13. **La transizione finisce con la 1.0.** Da lì un plugin senza flag non viene
    caricato.

### Vita dei dati

14. **Un aggiornamento non sposta né cancella nulla**, una volta avvenuto il
    passaggio. Il `reset` riguarda solo le configurazioni.
15. **Rimuovere un plugin ha due nomi, perché sono due cose diverse:**

    | | Codice in `plugins/<nome>/` | `/data/<nome>/` | `/www` |
    |---|---|---|---|
    | `uninstall` | rimosso | **resta** | non toccato |
    | `purge` | rimosso | rimosso, dopo elenco e conferma | non toccato |

    Entrambi si fermano se un altro plugin attivo ne resterebbe privo, e funzionano
    solo sui plugin già passati allo standard: prima, i dati stanno ancora nella
    cartella del codice e `uninstall` li cancellerebbe. Con PostgreSQL e MariaDB i
    dati stanno sul server: `purge` ne chiede la cancellazione a `dbApi`.

    **Il codice che arriva col CMS non si tocca mai:** è nel repository, e toglierlo
    bloccherebbe gli aggiornamenti. `uninstall` lo rifiuta; `purge` ne cancella i soli
    dati, e al boot il plugin riparte dai default. **Il codice che esiste solo qui**, in
    nessun repository, ferma entrambi: cancellato, non si potrebbe riavere.
16. **I dati rimasti senza plugin vengono segnalati, mai cancellati da soli**
    (`purge --list`). Se si installa un plugin con il nome di uno che ha lasciato dati,
    il CMS chiede se riusarli o ripartire da zero: potrebbe essere di un altro autore.
    Riusandoli restano le scelte di chi usa il plugin, non ciò che nel descrittore
    descriveva il codice di prima. Un plugin copiato a mano in `plugins/` li riusa senza
    domande: nessuno può farle.

### Eccezioni approvate

| Chi | Dove scrive | Perché |
|---|---|---|
| `seo`, `media`, `adminMedia`, `adminBootstrapNavbar` | `/www` | contenuti del sito |
| `admin` | `/www`, `plugins/`, `themes/`, `ital8Config.json5`, `backups/` | pagine, installazioni, impostazioni di sistema |
| `admin` | il `pluginConfig.json5` di qualsiasi plugin | è il suo mestiere: attivare e configurare plugin |
| `dbApi` | *legge* `dbEngines` nel `pluginConfig.json5` del plugin che gli chiede un database | prima di aprire lo spazio deve sapere su quali motori quel plugin è provato |

Ogni eccezione nuova va dichiarata con la sua ragione.

### Come si fa rispettare

Due presidi (vedi `CLAUDE.md` → *Metodo dei presidi*), entrambi sui plugin del
progetto e non su quelli di terzi:

- un **censimento** dei sorgenti: un file vivo si nomina solo accanto alla cartella
  data dal core, chi scrive dichiara dove, e ogni caso non dichiarato fallisce;
- un **sito di prova** avviato e usato davvero da ogni pagina, che registra chi cerca
  in `plugins/` qualcosa che non è codice. Vede ciò che i sorgenti non dicono: che cosa
  contiene davvero una variabile.

> ⚠️ **Lo standard non è una barriera di sicurezza.** I plugin condividono un solo
> processo, e lì un blocco si aggira: di 6 modi provati per leggere i dati di un
> altro plugin, un accesso ai file recintato ne ha fermato 1. Un plugin malevolo può
> ignorare queste regole. La difesa è a monte: solo root installa e attiva plugin.

---

## Come avviene lo spostamento

1. **Prima controlla tutto.** Se anche un solo spostamento non è possibile, non
   sposta nulla e dice quale e perché. Il CMS parte lo stesso, usando i file dove
   stanno.
2. **Copia di sicurezza** delle sole configurazioni, che sono piccole. I dati no: un
   log può crescere molto.
3. **Sposta.** Sullo stesso disco è una rinomina. Se `/data` è su un altro disco la
   rinomina fallisce (`EXDEV`, misurato): allora copia, verifica e solo dopo cancella
   l'originale.
4. **Se si interrompe a metà**, al boot successivo completa ciò che manca. Se nemmeno
   quello riesce riporta tutto indietro, e se non può ferma il plugin rimasto diviso.
5. **Ciò che sta fuori dal progetto si copia**, una volta sola, e l'originale resta: chi
   prova l'aggiornamento su una copia del sito non deve svuotare quello vero.
6. **Lascia un registro** in `/data/_relocation/<data>/` (regola 4): cosa è andato dove,
   le configurazioni com'erano, e le copie doppie che non ha usato.

**Cosa resta a chi scrive un plugin di terzi.** Il core sposta ciò che è uguale per tutti:
configurazioni, `backups/` e copie delle migrazioni. Non conosce gli altri dati di un plugin
che non è del progetto: chi adotta il flag li sposta da sé, in `upgradePlugin()`.

Deve avvenire **prima** che il boot crei i file mancanti dai `.default`: altrimenti
`userAccount.json5` rinascerebbe vuoto e nessuno potrebbe più entrare nel pannello.

**I gruppi della regola 12**, ricavati da chi tocca i file di chi:

| Gruppo | Plugin |
|---|---|
| Utenti e navbar | `adminUsers`, `adminAccessControl`, `adminBootstrapNavbar`, `bootstrapNavbar` |
| Sei coppie | `analytics`, `csrfProtection`, `rateLimiter`, `sentinel`, `seo`, `urlRedirect`, ciascuno col suo admin |
| Liberi | gli altri 11 |

`admin` e `dbApi` leggono la configurazione di qualsiasi plugin: devono chiedere il
percorso al core **prima** che il primo gruppo si sposti.

---

## Alternative scartate

- **Migrazione affidata a ogni plugin.** Il codice sarebbe ripetuto in 27 posti e
  nessuno potrebbe garantire « o tutto o niente » fra plugin intrecciati.
  Centralizzata è un modulo solo, provato una volta e rimovibile in blocco. Il
  prezzo è che il core conosce per nome i dati dei plugin del progetto: accettato
  perché temporaneo.
- **Un sistema di permessi fra plugin.** Nello stesso processo non fermerebbe un
  plugin malevolo, e a uno corretto non serve. Le relazioni sono già dichiarate in
  `dependency`.
- **`/data/settings/<plugin>/` e `/data/dbApi/<plugin>/`**, la forma precedente:
  divideva i dati di un plugin in più posti.
- **Una sottocartella `config/`.** Superflua: il `.default` dice già quali file sono
  configurazioni.
- **Il flag in `pluginConfig`.** Finirebbe nella copia che l'utente modifica, mentre
  descrive com'è scritto il codice. Inoltre una chiave nuova in un `.default` non
  raggiunge le copie vive senza alzare `schemaVersion` (misurato).

---

## Conseguenze

- Backup, spostamento e cancellazione dei dati di un plugin riguardano una cartella
  sola, e il `.gitignore` una riga sola.
- Nessun modulo può più supporre che il file vivo stia accanto al suo `.default`: chi
  scandisce le configurazioni lavora su due cartelle, quella del codice e quella dei dati.
- I database di `dbApi` passano da `/data/dbApi/<plugin>/` a `/data/<plugin>/dbApi/`.
- `uninstallPlugin()` del contratto dei plugin non viene chiamata: `uninstall` lavora a
  CMS fermo, quando non c'è un `pluginSys` da passarle.
- Chi si fa le copie di sicurezza da sé deve includere `/data`.

---

## Punti rimandati

- **Plugin rischiosi in un processo separato.** Solo un appunto: nulla da fare ora.
  È l'unico modo che nelle prove ha fermato ogni accesso (0 letture riuscite su 6,
  con i permessi di Node). Richiederebbe messaggi al posto delle chiamate dirette,
  le pagine EJS del plugin eseguite nel suo processo, il divieto di symlink verso i
  dati altrui, e circa 52 MB di memoria per plugin.
- **Temi e file del core** (`ital8Config.json5`, citato in 46 file di produzione;
  `adminConfig.json5`; `koaSession.json5`) restano dove sono.
- **Permessi di `koaSession.json5`:** oggi è leggibile da ogni utente della macchina
  (644) e contiene le chiavi di sessione. È un file del core: va corretto a parte.
- **Backup a sito acceso con un database aperto.** I dati appena scritti stanno nel
  file `-wal`: copiare i file uno a uno può produrre una copia incompleta (dedotto).
  Da risolvere prima che un plugin usi davvero `dbApi`.

---

## Storia

- **2026-12-14** — Direzione fissata durante la riscrittura di `dbApi`: i dati vivi
  escono dalle cartelle dei plugin.
- **2026-12-23** — Standard discusso e approvato in cinque bozze.
- **2026-12-24** — Realizzato (v4.0.0).
