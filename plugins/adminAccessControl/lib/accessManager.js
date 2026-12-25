/**
 * ACCESS MANAGER
 *
 * Gestisce la logica di controllo accessi per pagine e route.
 *
 * Funzionalità:
 * - Carica regole da accessControl.json5
 * - Verifica permessi per URL richiesto
 * - Gestisce redirect per accesso negato
 * - Integrazione con sistema ruoli adminUsers
 * - Cache delle regole (reload al boot + on save)
 */

const PatternMatcher = require('../../../core/patternMatcher');
const AccessDeniedError = require('../../../core/accessDeniedError');
const { sessionUser } = require('../../../core/isAuthenticated');
const loadJson5 = require('../../../core/loadJson5');
const getPluginDataFolder = require('../../../core/pluginDataFolder');
const {
  resolvePathZones,
  resolveRuleset,
  zoneForPath,
  pageNames,
  tightenAccess,
  pathWithoutPrefix,
} = require('../../../core/pathZoneResolver');
const {
  checkAccessInvariants,
  formatAccessProblemsBox,
} = require('../../../core/accessInvariantCheck');
const RuleValidator = require('./ruleValidator');
const path = require('path');

/**
 * La `defaultPolicy` dichiarata è usabile? Ritorna il difetto, o `null`.
 *
 * DELEGA a `RuleValidator.validateDefaultPolicy`, che è il punto unico in cui la
 * forma della policy viene decisa. Reimplementarla qui significava avere due
 * validatori sulla stessa chiave: la prima stesura della Fase 3 li ha fatti
 * divergere subito — questo dichiarava `redirectOnDenied` obbligatorio mentre
 * quello la dichiarava opzionale, così il percorso GUI dava prima un via libera e
 * poi un rifiuto. È la stessa classe di difetto che CLAUDE.md registra come già
 * avvenuta su `access`.
 *
 * Qui resta solo la TRADUZIONE: dall'elenco di errori del validatore al difetto
 * singolo che il box `[ACCESS]` mostra.
 */
function describeDefaultPolicyDefect(policy) {
  const errors = RuleValidator.validateDefaultPolicy(policy);
  if (errors.length === 0) return null;

  // Il primo errore basta: sono tutti sulla stessa chiave, e un messaggio chiaro
  // vale più di tre accurati (criterio del box `[ACCESS]`).
  return `${errors[0]} — senza una policy usabile un rifiuto non ha un esito su cui agire`;
}

class AccessManager {
  constructor(pluginSys, pathPluginFolder) {
    this.pluginSys = pluginSys;
    this.pathPluginFolder = pathPluginFolder;
    this.patternMatcher = new PatternMatcher();

    // Cache regole
    this.rules = null;
    this.defaultPolicy = null;

    // globalPrefix (deploy-wide path prefix): serve per (a) normalizzare il path da
    // confrontare con i pattern — che sono logici, SENZA prefix — e (b) prefissare i
    // redirect verso pagine interne. Letto una volta (non cambia a runtime); default
    // "" se il config non è leggibile.
    this.globalPrefix = '';
    let ital8Conf = {};
    try {
      ital8Conf = loadJson5(path.join(pathPluginFolder, '..', '..', 'ital8Config.json5'));
      this.globalPrefix = ital8Conf.globalPrefix || '';
    } catch (_) { /* default "" */ }

    // Mappa delle zone dello spazio URL (`pathZones`). Costruita QUI, prima di
    // loadRules(), perché la risoluzione dei segnaposti nei pattern ne ha bisogno.
    // I prefissi non cambiano a runtime (richiedono un riavvio), quindi la mappa si
    // costruisce una volta sola, come globalPrefix.
    // → docs/decisions/path-zones.it.md
    this.pathZones = resolvePathZones(ital8Conf);

    // Problemi rilevati al caricamento del ruleset: risoluzione, collisioni,
    // violazioni del baseline, e le invarianti (le sonde). Al BOOT un problema è
    // fatale; a runtime il ruleset nuovo è rifiutato e resta in vigore il vecchio.
    this.rulesetProblems = [];

    // Il primo `loadRules()` è quello del boot. Serve a distinguere i due
    // comportamenti di D7: al boot si lancia (e `pluginSys`, per cui questo plugin
    // è `essential`, fa `[FATAL]` + exit), a runtime si rifiuta tenendo il vecchio.
    this.bootCompleted = false;

    // Carica regole all'inizializzazione. Se qui qualcosa non torna, `loadRules`
    // LANCIA: `pluginSys` lo tratta come fallimento di un `essentialPlugin` →
    // `[FATAL]` + exit. Vedi #reportProblems.
    this.loadRules();

    // Da qui in avanti ogni ricarica è « a runtime »: rifiuta e conserva.
    this.bootCompleted = true;
  }

  /**
   * Carica regole da accessControl.json5
   * Chiamato al boot e quando admin salva modifiche
   */
  loadRules() {
    try {
      const configPath = path.join(getPluginDataFolder(this.pathPluginFolder), 'accessControl.json5');
      const config = loadJson5(configPath);

      // Combina hardcodedRules e customRules in un unico oggetto
      // (hardcodedRules hanno priorità se ci sono duplicati, ma non dovrebbero esserci)
      const declared = {
        ...config.customRules,
        ...config.hardcodedRules // Hardcoded sovrascrive custom se conflitto
      };

      // Risolve i segnaposti di percorso (`{{admin}}` → il prefisso configurato),
      // deriva le forme con/senza estensione quando hideExtension è attivo, e
      // rileva collisioni e violazioni del baseline di zona.
      // `resolveRuleset` SCARTA i pattern che non ha capito: un segnaposto non
      // risolto non diventa mai un letterale (contratto fail-closed, D2).
      const resolved = resolveRuleset(declared, this.pathZones);

      // ⚠ NIENTE viene assegnato a `this` finché i controlli non sono passati.
      // A runtime un candidato rifiutato deve lasciare in vigore il ruleset
      // PRECEDENTE (D7): committare prima e rifiutare dopo lo avrebbe già distrutto,
      // ottenendo l'opposto di ciò che la regola vuole — un sito con MENO protezioni
      // di quelle che aveva un istante prima.
      const candidate = {
        rules: resolved.rules,
        pathZones: this.pathZones,
        defaultPolicy: config.defaultPolicy,
      };

      // La forma della `defaultPolicy` va controllata PRIMA delle sonde: altrimenti
      // una chiave mancante arriva a `checkAccess`, che dereferenzia `undefined`, e
      // la diagnosi finale è un `TypeError` interno invece della causa.
      const policyDefect = describeDefaultPolicyDefect(config.defaultPolicy);
      const policyProblems = policyDefect
        ? [{ kind: 'default-policy-invalid', detail: policyDefect }]
        : [];

      // Le INVARIANTI: non si guarda com'è scritto il file, si guarda cosa
      // risponderebbe il sistema. Le sonde girano sul CANDIDATO, non sul ruleset
      // vivo — che a runtime è ancora il precedente, cioè proprio quello che non
      // vogliamo misurare.
      // Le sonde girano SOLO se la policy è usabile: contro una policy difettosa non
      // potrebbero dare un verdetto sensato, e aggiungerebbero diciannove righe di
      // rumore sopra l'unico messaggio che spiega la causa. Un problema chiaro vale
      // più di venti accurati — è il criterio deciso per il box `[ACCESS]`.
      const invariants = policyDefect
        ? { problems: [], probed: 0 }
        : checkAccessInvariants(
          (url, user) => this.checkAccess(url, user, candidate),
          this.pathZones,
          { loginUrl: candidate.defaultPolicy.redirectOnDenied }
        );

      const problems = [
        ...this.pathZones.problems,
        ...policyProblems,
        ...resolved.problems,
        ...invariants.problems,
      ];

      if (problems.length > 0) {
        // Al boot lancia; a runtime stampa e si esce da qui senza committare.
        this.#reportProblems(problems);
        console.warn('[AccessManager] ruleset candidato SCARTATO: resta in vigore il precedente'
          + ` (${this.rules ? Object.keys(this.rules).length : 0} pattern)`);
        return { accepted: false, problems };
      }

      // Controlli superati: adesso si committa.
      this.rules = candidate.rules;
      this.defaultPolicy = candidate.defaultPolicy;
      this.rulesetProblems = [];

      console.log(`[AccessManager] Rules loaded: ${Object.keys(this.rules).length} patterns`
        + (resolved.derived.length > 0 ? ` (${resolved.derived.length} derivate)` : '')
        + ` · ${invariants.probed} invarianti verificate`);

      return { accepted: true, problems: [] };
    } catch (err) {
      // Un problema delle invarianti non è un errore di lettura: va rilanciato così
      // com'è, altrimenti il fallback qui sotto lo trasformerebbe in « file
      // illeggibile » e il boot proseguirebbe con zero regole.
      if (err && err.ital8AccessProblems) throw err;

      console.error('[AccessManager] Failed to load accessControl.json5', err);

      // Fallback: nessuna regola — e solo al BOOT, perché a runtime un file
      // diventato illeggibile non deve far perdere il ruleset che sta funzionando.
      if (this.bootCompleted) {
        console.warn('[AccessManager] file illeggibile: resta in vigore il ruleset precedente');
        return { accepted: false, problems: [{ kind: 'config-unreadable', detail: err.message }] };
      }

      // NON è più un fallback aperto: il `baseline` delle zone chiuse vive in codice
      // (`core/pathZoneResolver.js`), quindi con zero regole il pannello admin resta
      // comunque protetto. È il punto dell'intera decisione — prima di essa un
      // accessControl.json5 illeggibile apriva il pannello a chiunque.
      this.rules = {};
      this.defaultPolicy = { action: 'allow', redirectOnDenied: '/pluginPages/adminUsers/login.ejs' };
      this.rulesetProblems = [{ kind: 'config-unreadable', detail: err.message }];
      return { accepted: false, problems: this.rulesetProblems };
    }
  }

  /**
   * Verifica un ruleset CANDIDATO — una stringa JSON5 non ancora su disco — con gli
   * stessi controlli che girano al boot: risoluzione dei segnaposti, collisioni,
   * monotonia del `baseline`, e le invarianti (le sonde).
   *
   * Non tocca `this.rules`: la valutazione gira contro il candidato grazie al terzo
   * parametro di `checkAccess`. Senza di esso si potrebbe sondare solo il ruleset
   * già in vigore, cioè accorgersi del guasto dopo averlo installato.
   *
   * @param {string} jsonString - Contenuto JSON5 proposto.
   * @returns {{valid: boolean, problems: object[]}}
   */
  validateCandidate(jsonString) {
    let parsed;
    try {
      parsed = require('json5').parse(jsonString);
    } catch (err) {
      return { valid: false, problems: [{ kind: 'json5-syntax', detail: err.message }] };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { valid: false, problems: [{ kind: 'json5-syntax', detail: 'il contenuto non è un oggetto' }] };
    }

    const declared = { ...parsed.customRules, ...parsed.hardcodedRules };

    // ⚠ NESSUN fallback sullo stato vivo. Prima si ricadeva su `this.defaultPolicy`
    // quando il candidato non la dichiarava: così si validava una configurazione
    // DIVERSA da quella che si stava per scrivere, e un file privo di
    // `defaultPolicy` passava il controllo per poi non far partire il CMS al riavvio
    // successivo — cioè esattamente « un file che non farebbe ripartire il CMS » che
    // veniva salvato. Si valida ciò che finirebbe su disco, e nient'altro.
    const defaultPolicy = parsed.defaultPolicy;
    const policyDefect = describeDefaultPolicyDefect(defaultPolicy);
    if (policyDefect) {
      return { valid: false, problems: [{ kind: 'default-policy-invalid', detail: policyDefect }] };
    }

    let resolved;
    try {
      resolved = resolveRuleset(declared, this.pathZones);
    } catch (err) {
      return { valid: false, problems: [{ kind: 'ruleset-unusable', detail: err.message }] };
    }

    const candidate = { rules: resolved.rules, pathZones: this.pathZones, defaultPolicy };
    const invariants = checkAccessInvariants(
      (url, user) => this.checkAccess(url, user, candidate),
      this.pathZones,
      { loginUrl: defaultPolicy && defaultPolicy.redirectOnDenied }
    );

    const problems = [...resolved.problems, ...invariants.problems];
    return { valid: problems.length === 0, problems };
  }

  /**
   * Stampa il box `[ACCESS]` e applica il comportamento asimmetrico di D7.
   *
   * Al BOOT **lancia**, invece di chiamare `process.exit`: la fatalità appartiene a
   * `pluginSys`, che per un plugin in `essentialPlugins` emette `[FATAL]` e termina.
   * Un `process.exit` da dentro un plugin scavalcherebbe quella macchina e
   * ignorerebbe una dichiarazione del maintainer. Il rovescio — se qualcuno togliesse
   * `adminAccessControl` da `essentialPlugins` il plugin verrebbe solo saltato, e il
   * sito servito senza guardia — è presidiato da un test, non da questo codice.
   *
   * A RUNTIME non lancia: il chiamante (`reloadRules`/`saveRules`) scarta il
   * candidato e tiene in vigore il ruleset precedente.
   * @private
   */
  #reportProblems(problems) {
    const rulesFile = path.join(getPluginDataFolder(this.pathPluginFolder), 'accessControl.json5');
    const fatal = !this.bootCompleted;

    // `rulesetProblems` descrive la configurazione IN VIGORE. A runtime un candidato
    // rifiutato non entra in vigore, quindi i suoi problemi non vanno scritti qui:
    // lo stato direbbe « la configurazione attiva ha problemi » mentre quella attiva
    // è sana. Chi ha chiesto la ricarica li riceve nel valore di ritorno.
    if (fatal) this.rulesetProblems = problems;

    const box = formatAccessProblemsBox(problems, { fatal, rulesFile });
    const emit = fatal ? console.error : console.warn;
    for (const line of box) emit(line);

    if (fatal) {
      const err = new Error(
        `[adminAccessControl] controllo accessi non applicabile: `
        + `${problems.length} problemi (vedi il box [ACCESS] sopra)`
      );
      err.ital8AccessProblems = problems;
      throw err;
    }
  }

  /**
   * Reload regole (chiamato quando admin salva modifiche)
   */
  reloadRules() {
    console.log('[AccessManager] Reloading rules...');
    // L'esito va PROPAGATO: dopo la Fase 3 una ricarica può essere rifiutata, e chi
    // l'ha chiesta deve poterlo sapere invece di presumere che sia andata.
    return this.loadRules();
  }

  /**
   * Every rule that decides for a page, whatever name the visitor called it by.
   *
   * A page has more than one name (`pageNames`), and a rule on one of them is a rule on the
   * page: otherwise it protects a way of writing the address. So, for each FILE the path may
   * open, the strongest rule among those that match any of its names; and all of them must
   * let the visitor in.
   *
   * @param {string} url - logical path
   * @param {object} zone - its zone
   * @param {object} rules
   * @returns {Array<object|null>} one or more; `null` = a file that no rule names
   */
  _decidingRules(url, zone, rules) {
    const deciding = [];
    for (const { folder, isIndex, names } of pageNames(url, zone)) {
      deciding.push(...this._strongestRules(names, rules));

      // `/area`, with no final slash, is how people write the folder too: such a rule counts,
      // and can only add a protection. Where the extension is hidden it is also the name of
      // the page `/area.ejs`: it is only that if the rule was derived from it, or if another
      // rule names the folder.
      const bare = isIndex ? rules[folder.slice(0, -1)] : undefined;
      const isAnotherPage = bare && zone?.ext && (bare.derivedFrom?.endsWith(zone.ext) || names.some((name) => rules[name]));
      if (bare && !isAnotherPage) deciding.push(bare);
    }
    return deciding;
  }

  /** The rules of highest priority among those matching any of the names, or `[null]`. */
  _strongestRules(names, rules) {
    let strongest = [null];
    let highest = -Infinity;
    for (const name of names) {
      const rule = this.patternMatcher.findMatchingRule(name, rules);
      if (!rule) continue;
      const priority = rule.priority ?? this.patternMatcher.getPatternInfo(rule.pattern).priority;
      if (priority > highest) strongest = [];
      if (priority >= highest) strongest.push(rule);
      highest = Math.max(highest, priority);
    }
    return strongest;
  }

  /**
   * Verifica se un utente può accedere a un URL
   * @param {string} url - path LOGICO: quello che `pathWithoutPrefix` ricava dalla richiesta
   * @param {object} user - Oggetto user da ctx.session.user (o null se non autenticato)
   * @returns {object} - { allowed: boolean, redirect: string|null, status: number|null, reason: string }
   */
  checkAccess(url, user = null, context = null) {
    // `context` permette di valutare la decisione contro un ruleset DATO invece che
    // contro quello vivo. Serve a due cose che prima erano impossibili:
    //   • sondare un ruleset CANDIDATO prima di scriverlo su disco (vedi saveRules),
    //     così un file che non farebbe ripartire il CMS non può essere salvato;
    //   • testare la logica di decisione senza istanziare un manager né toccare il
    //     filesystem.
    // Senza di esso le sonde potrebbero misurare solo il ruleset già in vigore —
    // cioè accorgersi del guasto dopo averlo installato.
    const rules = context ? context.rules : this.rules;
    const pathZones = context ? context.pathZones : this.pathZones;
    const defaultPolicy = context ? context.defaultPolicy : this.defaultPolicy;

    // La ZONA a cui la URL appartiene (D3). Si ricava dalla URL RICHIESTA, non dal
    // pattern: così il minimo d'accesso vale anche dove il controllo al caricamento non
    // arriva (una regola `regex:`, di cui non si sa la zona leggendone il testo).
    const zone = zoneForPath(url, pathZones.zones);

    // Tutte le regole che decidono devono consentire: il primo rifiuto vale per tutte.
    const verdicts = this._decidingRules(url, zone, rules).map((rule) => this._applyRule(rule, zone, user, defaultPolicy));
    return verdicts.find((verdict) => !verdict.allowed) || verdicts[0];
  }

  /** The verdict of ONE rule (or of none) on a user, never looser than the zone's baseline. */
  _applyRule(rule, zone, user, defaultPolicy) {
    const baseline = zone ? zone.baseline : null;

    // Nessuna regola E nessun minimo da imporre → `defaultPolicy`, come sempre.
    //
    // È il punto in cui le zone APERTE restano identiche a prima: sul sito pubblico,
    // su pluginPages e sulle risorse del tema continua a decidere la `defaultPolicy`
    // configurata dall'amministratore, che resta la sua. Il cambiamento di
    // comportamento riguarda SOLO le zone chiuse (admin, views, risorse admin), dove
    // « nessuna regola » non significa più « pubblico » — ed è esattamente il difetto
    // A1: cambiare `adminPrefix` faceva cadere il pannello qui, su `action: "allow"`.
    if (!rule && (!baseline || baseline.requiresAuth !== true)) {
      return this.applyDefaultPolicy(user, defaultPolicy);
    }

    // Requisito EFFETTIVO: il più stretto fra la regola e il baseline (D4,
    // monotonia). Una regola può solo stringere; se allenta, vince il baseline —
    // e il tentativo è già stato segnalato al caricamento.
    const effective = tightenAccess(
      rule || { requiresAuth: false, allowedRoles: [] },
      baseline
    );

    // Verifica autenticazione
    if (effective.requiresAuth && !user) {
      return {
        allowed: false,
        redirect: defaultPolicy.redirectOnDenied,
        status: null, // Redirect, non status code
        reason: rule ? 'Authentication required' : `Authentication required (zone "${zone.name}" baseline)`
      };
    }

    // Verifica ruoli
    if (effective.requiresAuth && effective.allowedRoles && effective.allowedRoles.length > 0) {
      // Gestisci sia roleIds (array) che roleId (singolo) per backward compatibility
      const userRoles = user.roleIds ||
                        (user.roleId !== undefined ? [user.roleId] : []);
      const hasRequiredRole = userRoles.some(roleId => effective.allowedRoles.includes(roleId));

      if (!hasRequiredRole) {
        // Utente autenticato ma senza ruolo necessario → 403 o redirect custom
        return {
          allowed: false,
          redirect: '/pluginPages/adminAccessControl/access-denied.ejs', // Pagina custom
          status: null,
          reason: `Required roles: ${effective.allowedRoles.join(', ')}, user has: ${userRoles.join(', ')}`
        };
      }
    }

    // Accesso consentito
    return {
      allowed: true,
      redirect: null,
      status: null,
      reason: 'Access granted'
    };
  }

  /**
   * Applica default policy quando nessuna regola matcha
   * @param {object} user - Utente (o null)
   * @returns {object} - { allowed: boolean, redirect: string|null, status: number|null, reason: string }
   */
  applyDefaultPolicy(user, defaultPolicy = null) {
    const policy = defaultPolicy || this.defaultPolicy;
    switch (policy.action) {
      case 'allow':
        // Pubblico, tutti possono accedere
        return {
          allowed: true,
          redirect: null,
          status: null,
          reason: 'Default policy: allow'
        };

      case 'deny':
        // Negato per tutti
        return {
          allowed: false,
          redirect: null,
          status: 403,
          reason: 'Default policy: deny'
        };

      case 'requireAuth':
        // Solo utenti autenticati
        if (!user) {
          return {
            allowed: false,
            redirect: policy.redirectOnDenied,
            status: null,
            reason: 'Default policy: requireAuth'
          };
        }
        return {
          allowed: true,
          redirect: null,
          status: null,
          reason: 'Default policy: requireAuth (user authenticated)'
        };

      default:
        // Fallback: allow
        return {
          allowed: true,
          redirect: null,
          status: null,
          reason: 'Unknown default policy, fallback to allow'
        };
    }
  }

  /**
   * Where to send who must log in: to the login page, told which page was asked for, so that
   * the login leads there. Only a page can be asked again: not a form that was being sent.
   */
  _loginUrl(ctx, loginPage) {
    const url = (this.globalPrefix || '') + loginPage;
    const asked = encodeURIComponent(ctx.url);
    // Beyond that the next request may be too long for the server, and answer 431.
    if (!['GET', 'HEAD'].includes(ctx.method) || asked.length > 4000) return url;
    return `${url}${url.includes('?') ? '&' : '?'}referrerTo=${asked}`;
  }

  /**
   * Middleware factory: crea middleware Koa per access control
   * @returns {function} - Middleware Koa
   */
  createMiddleware() {
    return async (ctx, next) => {
      // LAYER A (OBBLIGATORIO): la guardia decide sullo stesso path che aprirà il file
      // server, cioè decodificato, ripulito e senza globalPrefix. Chiude gli indirizzi
      // scritti in altro modo (`/riservat%61/x`, `/x/../admin/`, `//admin/`) anche senza
      // il gate opzionale B (rejectNonCanonicalPaths). Vedi core/pathZoneResolver.js.
      const url = pathWithoutPrefix(ctx.path, this.globalPrefix);
      // `sessionUser` e non `ctx.session?.user`: quella forma restituisce
      // l'oggetto anche senza il flag `authenticated`, che è la divergenza di
      // REVIEW.md → C5.
      const user = sessionUser(ctx);

      // ── Superficie riservata chiusa (CLI: `reserved stop`) ──
      // Terzo punto di enforcement, quello delle PAGINE: le rotte API le chiude il
      // route-wrap di pluginSys, i due prefissi admin li chiude il gate stesso,
      // ma le pagine servite staticamente (userProfile.ejs, login.ejs) passano
      // solo di qui, perché cadono oltre il router.
      //
      // Va PRIMA di checkAccess: altrimenti una pagina riservata risponderebbe
      // con un redirect verso il login — che a superficie chiusa è a sua volta un
      // 404. Un 302 verso il nulla è insieme brutto e rivelatore.
      const reservedGate = typeof this.pluginSys?.getReservedGate === 'function'
        ? this.pluginSys.getReservedGate()
        : null;
      if (reservedGate && reservedGate.isClosed()) {
        const deciding = this._decidingRules(url, zoneForPath(url, this.pathZones.zones), this.rules);
        if (deciding.some((rule) => rule && (rule.requiresAuth || rule.isAuthEntryPoint))) {
          reservedGate.deny(ctx);
          return;
        }
      }

      // Verifica accesso
      const accessResult = this.checkAccess(url, user);

      if (!accessResult.allowed) {
        // Accesso negato

        // Log per debugging
        console.log(`[AccessControl] Access denied: ${ctx.path} - ${accessResult.reason}`);

        // Redirect (per utenti non autenticati) — prefissato col globalPrefix
        // perché punta a una pagina interna (es. login).
        if (accessResult.redirect) {
          ctx.redirect(user ? (this.globalPrefix || '') + accessResult.redirect : this._loginUrl(ctx, accessResult.redirect));
          return;
        }

        // Status code (per utenti autenticati senza permessi)
        if (accessResult.status) {
          ctx.status = accessResult.status;
          ctx.body = { error: 'Access Denied', reason: accessResult.reason };
          return;
        }

        // ⚠ FAIL-OPEN CHIUSO QUI. Fino alla revisione della Fase 3 un rifiuto che
        // non portava né redirect né status cadeva fuori da questo `if` e finiva su
        // `await next()`: la pagina veniva SERVITA a chi era stato negato.
        //
        // Era raggiungibile con una configurazione plausibile — `defaultPolicy:
        // { action: "allow" }` senza `redirectOnDenied` — e su OGNI URL di zona
        // chiusa priva di regola. Misurato: `checkAccess` rispondeva
        // `{allowed: false, redirect: undefined, status: null}` e la pagina usciva.
        //
        // Un rifiuto senza esito applicabile è un difetto di configurazione, non
        // un permesso: qui si nega e si dice che è successo. La causa vera è
        // segnalata al caricamento (problema `default-policy-invalid`), questo è il
        // presidio di ultima istanza perché `allowed: false` non possa MAI
        // significare « servi la pagina ».
        console.error('[AccessControl] rifiuto senza esito applicabile su '
          + `${ctx.path} (${accessResult.reason}) — negato con 403. `
          + 'Causa tipica: defaultPolicy priva di redirectOnDenied.');
        ctx.status = 403;
        ctx.body = { error: 'Access Denied', reason: accessResult.reason };
        return;
      }

      // Accesso consentito, prosegui
      await next();
    };
  }

  /**
   * Valuta l'accesso per un template, SENZA effetti collaterali.
   *
   * Estratto da `checkInTemplate` perché ora serve a due chiamanti con esiti
   * diversi: la guardia che redirige e lancia (`check`) e quella che restituisce
   * un booleano (`canAccess`). Un solo posto che DECIDE, due modi di reagire —
   * invece di due copie della stessa logica che possono divergere, che è la forma
   * di difetto che questo progetto incontra più spesso.
   *
   * @param {object} ctx          - Contesto Koa
   * @param {object} requirements - { requiresAuth, allowedRoles }
   * @returns {{allowed: boolean, reason: string|null, redirectTo: string|null}}
   */
  evaluateTemplateAccess(ctx, requirements) {
    const user = sessionUser(ctx);

    // Il `baseline` della zona vale ANCHE qui. Dalla Fase 2 `checkAccess` lo
    // applica e questo metodo no: due percorsi di decisione con conoscenza diversa,
    // cioè la forma esatta del difetto che path-zones esiste per chiudere.
    //
    // Oggi la divergenza non è sfruttabile — il middleware gira prima sulla stessa
    // richiesta, quindi un template viene reso solo se il middleware ha già
    // consentito, e questo controllo può solo aggiungere restrizioni. Resta una
    // trappola: basterebbe usare la guardia su un percorso che il middleware non
    // copre perché applicasse una decisione priva del minimo di zona.
    const zone = zoneForPath(pathWithoutPrefix(ctx.path || '', this.globalPrefix), this.pathZones.zones);
    const effective = tightenAccess(
      {
        requiresAuth: requirements.requiresAuth === true,
        allowedRoles: Array.isArray(requirements.allowedRoles) ? requirements.allowedRoles : [],
      },
      zone ? zone.baseline : null
    );

    if (effective.requiresAuth && !user) {
      return {
        allowed: false,
        reason: 'auth',
        redirectTo: this._loginUrl(ctx, this.defaultPolicy.redirectOnDenied),
      };
    }

    if (effective.allowedRoles && effective.allowedRoles.length > 0) {
      // Gestisci sia roleIds (array) che roleId (singolo) per backward compatibility
      const userRoles = user?.roleIds ||
                        (user?.roleId !== undefined ? [user.roleId] : []);
      const hasRequiredRole = userRoles.some((roleId) => effective.allowedRoles.includes(roleId));

      if (!hasRequiredRole) {
        return {
          allowed: false,
          reason: 'role',
          redirectTo: (this.globalPrefix || '') + '/pluginPages/adminAccessControl/access-denied.ejs',
        };
      }
    }

    return { allowed: true, reason: null, redirectTo: null };
  }

  /**
   * Guardia per i template: redirige E FERMA IL RENDERING se l'accesso è negato.
   *
   * ⚠️ Lancia `AccessDeniedError` di proposito (REVIEW.md → A6). Prima faceva
   * `ctx.redirect(...)` e poi `return`, ma quel `return` esce dalla funzione e
   * non dal template: l'EJS proseguiva e `index.js` assegnava `ctx.body`, quindi
   * la risposta era un 302 **con la pagina protetta nel corpo**. Un browser
   * segue il redirect e non mostra niente; `curl` senza `-L` legge tutto.
   *
   * Il redirect è impostato PRIMA del lancio: chi intercetta non deve fabbricare
   * una risposta, deve solo non assegnare il corpo.
   *
   * @param {object} ctx          - Contesto Koa
   * @param {object} requirements - { requiresAuth, allowedRoles }
   * @throws {AccessDeniedError} se l'accesso è negato
   */
  checkInTemplate(ctx, requirements) {
    const verdict = this.evaluateTemplateAccess(ctx, requirements);
    if (verdict.allowed) return;

    ctx.redirect(verdict.redirectTo);
    throw new AccessDeniedError({
      reason: verdict.reason,
      redirectTo: verdict.redirectTo,
      path: ctx.path,
    });
  }

  /**
   * Ottieni regole per visualizzazione in admin UI
   * @returns {object} - { hardcodedRules, customRules, defaultPolicy }
   */
  getRulesForUI() {
    const configPath = path.join(getPluginDataFolder(this.pathPluginFolder), 'accessControl.json5');
    const config = loadJson5(configPath);

    return {
      hardcodedRules: config.hardcodedRules,
      customRules: config.customRules,
      defaultPolicy: config.defaultPolicy
    };
  }

  /**
   * Salva regole modificate da admin UI
   * @param {string} jsonString - Stringa JSON5 completa (già validata)
   * @returns {object} - { success: boolean, error: string|null }
   */
  saveRules(jsonString) {
    try {
      const fs = require('fs');
      const configPath = path.join(getPluginDataFolder(this.pathPluginFolder), 'accessControl.json5');

      // ── Gli STESSI controlli del boot, PRIMA di scrivere ──────────────────
      //
      // `saveRules` è il punto unico da cui passa ogni scrittura, quindi è qui che
      // va il presidio. Senza, la sequenza era: valida (col validatore della GUI,
      // che non conosce zone né segnaposti) → SCRIVE → ricarica → la ricarica
      // rifiuta → la GUI dice « salvato » → al riavvio successivo il CMS non parte.
      // Un salvataggio apparentemente riuscito che spegne il sito dopo.
      //
      // L'invariante che si ottiene: un file che non farebbe ripartire il CMS non
      // può essere salvato.
      //
      // I due validatori NON si sostituiscono: `ruleValidator.validateFromUI`
      // (sintassi JSON5, immutabilità delle hardcoded, esistenza dei ruoli,
      // conflitti con le rotte dei plugin) resta dove sta e conserva il suo
      // mestiere; questo aggiunge ciò che solo il motore sa. Un predicato
      // condiviso fra due percorsi, non due validatori che devono concordare —
      // il progetto ha già visto divergere validatore e dispatcher su `access`.
      const verdict = this.validateCandidate(jsonString);
      if (!verdict.valid) {
        return {
          success: false,
          error: 'Il ruleset proposto non supera i controlli del controllo accessi: '
            + 'il file NON è stato modificato.',
          problems: verdict.problems,
        };
      }

      // Scrivi file (con backup temporaneo)
      // Salva la stringa JSON5 originale per preservare commenti e formattazione
      const tempPath = configPath + '.tmp';
      fs.writeFileSync(tempPath, jsonString, 'utf8');
      fs.renameSync(tempPath, configPath);

      // Reload regole. L'esito NON si scarta: `validateCandidate` ha validato la
      // STRINGA, `loadRules` rilegge il FILE. Se la scrittura fosse parziale, o il
      // file venisse toccato fra il rename e la rilettura, la ricarica potrebbe
      // essere rifiutata — e senza questo controllo la GUI direbbe « salvato »
      // mentre in memoria restano le regole precedenti.
      const reload = this.reloadRules();
      if (reload && reload.accepted === false) {
        return {
          success: false,
          error: 'Il file è stato scritto, ma la ricarica è stata RIFIUTATA: '
            + 'restano in vigore le regole precedenti. Rileggere il file salvato.',
          problems: reload.problems,
        };
      }

      return { success: true, error: null };
    } catch (err) {
      console.error('[AccessManager] Failed to save rules', err);
      return { success: false, error: err.message };
    }
  }
}

module.exports = AccessManager;
