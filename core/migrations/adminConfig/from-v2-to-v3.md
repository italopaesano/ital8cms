# adminConfig · da v2 a v3 — sezione admin dei redirect URL

## Cosa cambia

Il plugin `adminUrlRedirect` introduce la sezione admin `urlRedirectManagement`,
che va dichiarata in due posti di `core/admin/adminConfig.json5`:

- `sections.urlRedirectManagement` — i metadata della sezione (label, icona,
  plugin che la gestisce);
- `menuOrder` — l'ordine con cui le voci compaiono nel menu.

## Perché serve una migrazione e non basta il boot

È la stessa causa dello step [v1 → v2](./from-v1-to-v2.md), e vale la pena
ripeterla perché si ripresenterà a ogni sezione admin nuova.

Il merge additivo eseguito al boot (`reconcileSchemaVersions`) scende
ricorsivamente negli oggetti e aggiunge le chiavi nuove a qualsiasi profondità:
**`sections.urlRedirectManagement` arriva da solo**.

Gli **array** però sono trattati come valori, non come contenitori da fondere —
il modulo lo dichiara nei propri commenti (`core/reconcileSchemaVersion.js`: «gli
array sono trattati come valori, non come contenitori navigabili»). È la scelta
giusta, perché fondere array vorrebbe dire indovinare la posizione e
sovrascrivere un ordine che l'amministratore può aver personalizzato.

La conseguenza qui è precisa, e **misurata** su `getMenuSections()` in
`core/admin/adminSystem.js`: la funzione itera soltanto `menuOrder` e **non ha
alcun fallback** per le sezioni che non vi compaiono — una sezione presente in
`sections` e assente da `menuOrder` viene saltata senza una parola.

Senza questo passo, su un'installazione già esistente la sezione dei redirect
sarebbe **raggiungibile scrivendo l'URL a mano e invisibile nel pannello**.
Nessun errore, niente nei log.

## Cosa fa lo script

`from-v2-to-v3.js` accoda `"urlRedirectManagement"` a `menuOrder`, e solo questo:

- **idempotente** — se la voce c'è già, non fa nulla;
- **rispettoso dell'ordine** — non riordina le voci presenti, aggiunge in coda;
- usa `setJson5Key` e non `saveJson5` dell'oggetto intero, che perderebbe i
  commenti del config vivo.

## Come si applica

```bash
npm run cli -- migrate adminConfig --dry-run   # mostra cosa farebbe
npm run cli -- migrate adminConfig             # applica
```

Il boot **rileva** la migrazione pendente e la segnala con un box `[MIGRATE]`, ma
non la applica da solo a meno che `ital8Config.json5 → migrations.autoApply` sia
`true`. Un backup del file toccato viene creato prima dell'esecuzione.

## Come verificare l'esito

```bash
npm run cli -- status          # il server risponde
```

Poi nel pannello admin: la voce **↪️ Redirect URL** compare nel menu. In
alternativa, a mano:

```bash
grep -A 20 'menuOrder' core/admin/adminConfig.json5
```

`urlRedirectManagement` deve comparire nell'elenco.

## Se qualcosa va storto

Il file è git-ignored e rigenerabile dal proprio `.default`:

```bash
rm core/admin/adminConfig.json5     # rigenerato al boot successivo
```

Le personalizzazioni fatte a mano su quel file andrebbero però perse: prima di
farlo, controlla il backup creato automaticamente dal runner.
