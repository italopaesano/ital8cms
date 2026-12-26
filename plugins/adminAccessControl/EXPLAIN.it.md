<!-- ital8doc v1-1 · tipo: EXPLAIN · lang: it · rev: 3 · ref -->
> 🌐 Italian reference edition (always up to date). English `EXPLAIN.md` is a stub until release.
# adminAccessControl — Deep-dive tecnico

> Guida d'uso (config, pattern, campo `access`, API): vedi [`README.it.md`](./README.it.md).

## Perché è fatto così

L'autorizzazione in ital8cms è ibrida: le **rotte dei plugin** si proteggono nel codice (campo `access`, wrappato da `pluginSys`), mentre le **pagine** (che cadono attraverso il router) si proteggono con un **middleware** basato su regole. `adminAccessControl` unisce i due mondi: regole JSON per le pagine + enforcement del campo `access` per le rotte, con un unico modello di pattern e priorità.

## Architettura

| Componente | File | Ruolo |
|-----------|------|-------|
| **AccessManager** | `lib/accessManager.js` | Logica core, creazione del middleware, caricamento regole |
| **PatternMatcher** | `core/patternMatcher.js` | Motore di matching + calcolo automatico della priorità |
| **RuleValidator** | `lib/ruleValidator.js` | Validazione (sintassi, ruoli, pattern, regole senza effetto) e collaudo delle rotte `/api/…` |
| **accessControl.json5** | — | Config centrale (regole hardcoded + custom) |
| **Admin UI** | `adminWebSections/adminAccessControl/index.ejs` | Editor visuale |
| **Access Denied** | `webPages/access-denied.ejs` | Pagina 403 per autenticati senza permesso |

**Flusso:**

```
Richiesta → pathWithoutPrefix (l'indirizzo come lo legge il server dei file)
          → i file che quell'indirizzo può aprire, ciascuno con tutti i suoi nomi
          → per ogni file, la regola più forte fra quelle che ne riconoscono un nome
                          ↓ sì                      ↓ nessuna
       controllo auth → controllo ruoli        defaultPolicy / baseline di zona
                          ↓
             consenti solo se TUTTE consentono
```

**Perché i nomi e non l'indirizzo.** Il server dei file apre la stessa pagina per molti
indirizzi: decodifica `%61`, toglie `/./`, dà il file indice a chi chiede la cartella,
aggiunge l'estensione con `hideExtension`. Confrontare il testo ricevuto protegge un modo
di scrivere, ed è successo: fino alla v4.0.4 `/riservat%61/x` passava accanto a una regola
su `/riservata/**`. Che la nostra lettura e quella
del modulo coincidano non è scritto a mano: lo verifica `tests/integration/addressReading.test.js`,
che manda al modulo vero migliaia di indirizzi e confronta il file che ne esce.

## Sistema di validazione

**Al boot** (`RuleValidator`) — se fallisce, **il server NON parte** (errori a console):
1. Sintassi JSON5 valida.
2. Campi obbligatori (`requiresAuth`, `allowedRoles`) presenti in ogni regola.
3. Pattern validi (niente caratteri invalidi, regex che compila).
4. Esistenza ruoli: tutti gli ID esistono fra i ruoli di `adminUsers` (`getRoles()` del suo oggetto condiviso).
5. Regole hardcoded con `editable: false`.

Una regola scritta solo per rotte `/api/…` al boot è **segnalata** e non fatale: non ha effetto, ma un sito che ce l'ha ci ha sempre girato.

**A runtime (admin UI)** — oltre alle verifiche di boot:
1. **Immutabilità hardcoded:** le `hardcodedRules` inviate coincidono con le originali (confronto JSON byte-per-byte).
2. **Nessuna regola senza effetto:** quelle scritte solo per rotte `/api/…` sono rifiutate, dicendo perché.

Se fallisce: modifica respinta, file invariato.

## Pagina Access Denied

`webPages/access-denied.ejs` (URL `/pluginPages/adminAccessControl/access-denied.ejs`). Mostrata quando l'utente è **autenticato ma privo del ruolo richiesto** (alternativa user-friendly al 403). Contiene: info utente (username, ruoli correnti), ruoli richiesti dalla pagina, link alla home, nota per gli admin.

## Guida alla migrazione (aggiungere `access` a plugin esistenti)

Le vecchie rotte senza `access`:

```javascript
{ method: 'GET', path: '/my-route', handler: async (ctx) => { /* ... */ } }
```

vanno aggiornate aggiungendo il campo:

```javascript
{ method: 'GET', path: '/my-route',
  access: { requiresAuth: false, allowedRoles: [] },   // o true / [0,1,...]
  handler: async (ctx) => { /* ... */ } }
```

Passi: 1) identifica il tipo di rotta (pubblica/autenticata/per-ruolo); 2) aggiungi il campo `access`; 3) verifica che il server parta senza errori di validazione; 4) testa i permessi.

## Troubleshooting

| Sintomo | Causa / Soluzione |
|---------|-------------------|
| Server non parte: `Configuration validation failed … Invalid regex pattern` | Sintassi regex errata in `accessControl.json5` |
| `… access rules are for pages … would protect nothing` (dal pannello, o come avviso nel log) | Rimuovi quel pattern dalle custom rules: chi può chiamare una rotta lo dichiara il plugin, col campo `access` |
| `Cannot modify hardcodedRules section` | Modifica solo `customRules`. Nota: le hardcoded **non** sono ciò che protegge i path critici — lo fa il `baseline` di zona in codice; sono immutabili dalla UI perché documentano il minimo d'accesso |
| `Role 999 not found in userRole.json5 (WARNING)` | Assicurati che l'ID ruolo esista in `userRole.json5` |
| Pattern che non matcha | Prova l'indirizzo nel collaudo del pannello; verifica sintassi (esatto/wildcard/`regex:`) e priorità (decide il tipo, poi l'ordine nel file) |

## Best practice

1. ⚠️ **NON affidarti alle `hardcodedRules` per i path critici** — è il consiglio
   che questa guida dava fino alla v3.29.0, e che [`REVIEW.md`](../../REVIEW.md) → A1
   ha smentito: una regola scritta `/admin/**` è **testo**, mentre la posizione del
   pannello è una **variabile** (`adminPrefix`), e nessun codice teneva allineate le
   due cose. Chi cambiava prefisso credendo di irrobustire il sito finiva per servire
   le pagine admin a un anonimo. I path critici sono protetti dal **`baseline` di
   zona**, in codice (`core/pathZoneResolver.js`); le `hardcodedRules` restano nel
   file come documentazione leggibile, e vi si scrivono i **segnaposti**
   (`{{admin}}/**`), non i letterali.
2. Preferisci pattern **specifici** ai wildcard ampi.
3. **Sempre** il campo `access` nelle rotte dei plugin, esplicito.
4. Usa i **ruoli custom** (100+) per permessi granulari.
5. Documenta l'intento dei pattern con un commento.
6. Una protezione nuova si prova nel **collaudo** del pannello, anche da visitatore anonimo.
7. ⚠️ Testa la default policy (capisci il fallback, scegli l'`action` giusta).

## Test

Testabile manualmente (curl su rotte pubbliche/protette, login con/senza ruolo, editor admin) e via suite automatica (Jest/supertest: rotta pubblica 200, rotta protetta → redirect login, rotta admin per non-admin → access-denied).

## Limitazioni e sviluppi futuri

- [ ] Audit log dei tentativi/dinieghi
- [ ] Regole basate su IP / fascia oraria
- [ ] Rate limiting per-rotta
- [ ] Adozione dei segnaposti `{{…}}` negli altri consumatori di pattern (`sentinel`, `seo`, `rateLimiter`, `urlRedirect`, `csrfProtection`) → Fase 5 di [`path-zones.it.md`](../../docs/decisions/path-zones.it.md)
- [ ] Export/import delle configurazioni
- [ ] Rule builder visuale (senza editare JSON)
