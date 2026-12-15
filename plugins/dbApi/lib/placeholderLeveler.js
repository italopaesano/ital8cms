/**
 * placeholderLeveler — levels SQL parameter placeholders across engines.
 *
 * PERCHÉ ESISTE (SPEC.it.md §2). `dbApi` NON traduce SQL fra dialetti: la
 * differenza fra motori è di CAPACITÀ, non di sintassi, e tradurre significherebbe
 * reimplementare semantica — fallendo in silenzio dove non si può.
 *
 * I segnaposto dei parametri sono l'UNICA eccezione approvata, perché sono
 * l'unica differenza puramente GRAFICA fra i tre motori:
 *
 *   SQLite    SELECT ... WHERE a = ?   AND b = ?
 *   MariaDB   SELECT ... WHERE a = ?   AND b = ?
 *   Postgres  SELECT ... WHERE a = $1  AND b = $2
 *
 * Stessa semantica, stesso risultato, nessuna capacità in mezzo: convertirla non
 * può produrre il guasto silenzioso descritto in SPEC §2. Il plugin scrive sempre
 * la forma con `?`, e questo modulo la porta a `$n` quando il motore è PostgreSQL.
 *
 * MODULO PURO: nessuna dipendenza, nessun I/O, nessuno stato.
 *
 * ⚠ NON È UN PARSER SQL. Riconosce e SALTA ciò che in SQL può contenere un `?`
 * senza esserne un segnaposto — stringhe, identificatori citati, commenti, cast
 * `::`, e gli operatori JSON di PostgreSQL che contengono `?`. Tutto il resto è
 * trattato come codice. Vedi `KNOWN LIMITS` in fondo.
 */

'use strict';

/**
 * Operatori di PostgreSQL che CONTENGONO un punto interrogativo e non sono
 * segnaposto: esistenza di chiave JSON(B) e contenimento geometrico.
 *
 * ⚠ ORDINATI DAL PIÙ LUNGO AL PIÙ CORTO, e l'ordine conta: il riconoscimento è
 * greedy, quindi `?-|` deve essere provato prima di `?-`, altrimenti il secondo
 * corrisponderebbe e la barra resterebbe fuori. La prima stesura aveva `?&` e
 * `?|` prima di `?-|`, cioè un ordine solo parzialmente corretto.
 */
const QUESTION_MARK_OPERATORS = ['?-|', '?&', '?|', '?#', '?-', '?'];

/**
 * Converte i segnaposto `?` nella forma numerata `$1, $2, ...` di PostgreSQL.
 *
 * È IDEMPOTENTE sui `$n` già presenti: uno SQL scritto direttamente per
 * PostgreSQL attraversa la funzione senza essere toccato (non contiene `?`).
 *
 * @param {string} sql - SQL con segnaposto `?`
 * @returns {{ sql: string, count: number }} SQL convertito e quanti segnaposto
 *   sono stati sostituiti. `count` serve ai chiamanti per verificare che il
 *   numero di parametri passati corrisponda.
 * @throws {TypeError} se `sql` non è una stringa
 */
function toNumberedPlaceholders(sql) {
  if (typeof sql !== 'string') {
    throw new TypeError('placeholderLeveler: sql must be a string');
  }

  let out = '';
  let i = 0;
  let n = 0;
  const len = sql.length;

  while (i < len) {
    const c = sql[i];

    // --- stringhe con apice singolo: '...' con '' come escape ---------------
    if (c === "'") {
      const end = skipQuoted(sql, i, "'");
      out += sql.slice(i, end);
      i = end;
      continue;
    }

    // --- identificatori citati: "..." con "" come escape --------------------
    if (c === '"') {
      const end = skipQuoted(sql, i, '"');
      out += sql.slice(i, end);
      i = end;
      continue;
    }

    // --- identificatori MySQL/MariaDB: `...` --------------------------------
    if (c === '`') {
      const end = skipQuoted(sql, i, '`');
      out += sql.slice(i, end);
      i = end;
      continue;
    }

    // --- commento di riga: -- fino a fine riga ------------------------------
    if (c === '-' && sql[i + 1] === '-') {
      let end = sql.indexOf('\n', i);
      if (end === -1) end = len;
      out += sql.slice(i, end);
      i = end;
      continue;
    }

    // --- commento di blocco: ... (non annidato, come da standard SQL) --------
    if (c === '/' && sql[i + 1] === '*') {
      let end = sql.indexOf('*/', i + 2);
      end = end === -1 ? len : end + 2;
      out += sql.slice(i, end);
      i = end;
      continue;
    }

    // --- cast PostgreSQL `::tipo` -------------------------------------------
    // Va saltato PRIMA del ramo dei `?`, altrimenti nulla cambia; è qui per
    // simmetria con gli altri costrutti e per non spezzare `::` in futuro.
    if (c === ':' && sql[i + 1] === ':') {
      out += '::';
      i += 2;
      continue;
    }

    // --- punto interrogativo --------------------------------------------------
    if (c === '?') {
      const operator = matchQuestionMarkOperator(sql, i);
      // Un operatore JSON/geometrico di PostgreSQL che contiene `?` non è un
      // segnaposto: va copiato così com'è. `?` da solo invece lo è.
      //
      // ⚠ `?||'x'` NON è l'operatore `?|`: è un segnaposto seguito dalla
      // concatenazione `||`. La prima stesura lo leggeva come `?|` e non
      // convertiva il segnaposto né lo contava, quindi PostgreSQL rifiutava la
      // query con un errore di conteggio dei parametri — rumoroso, ma su una
      // query corretta. Il discriminante è il carattere SUCCESSIVO: se l'operatore
      // è seguito da un altro `|`, siamo davanti a `?` + `||`.
      if (operator === '?|' && sql[i + 2] === '|') {
        n += 1;
        out += '$' + n;
        i += 1;
        continue;
      }
      if (operator && operator.length > 1) {
        out += operator;
        i += operator.length;
        continue;
      }
      n += 1;
      out += '$' + n;
      i += 1;
      continue;
    }

    out += c;
    i += 1;
  }

  return { sql: out, count: n };
}

/**
 * Restituisce l'indice del carattere SUCCESSIVO alla chiusura di un letterale
 * delimitato, gestendo il raddoppio come escape (`''`, `""`, ` `` `).
 * Un delimitatore mai chiuso consuma fino a fine stringa: il motore darà
 * comunque un errore di sintassi, e non è compito nostro anticiparlo.
 *
 * @param {string} s
 * @param {number} start - indice del delimitatore di apertura
 * @param {string} quote - il carattere delimitatore
 * @returns {number}
 */
function skipQuoted(s, start, quote) {
  let i = start + 1;
  while (i < s.length) {
    if (s[i] === quote) {
      if (s[i + 1] === quote) { i += 2; continue; }  // escape per raddoppio
      return i + 1;
    }
    i += 1;
  }
  return s.length;
}

/**
 * Se in `pos` comincia uno degli operatori con `?`, lo restituisce (il più
 * lungo che corrisponde); altrimenti `null`.
 *
 * @param {string} s
 * @param {number} pos
 * @returns {string|null}
 */
function matchQuestionMarkOperator(s, pos) {
  for (const op of QUESTION_MARK_OPERATORS) {
    if (s.startsWith(op, pos)) return op;
  }
  return null;
}

/**
 * Conta i segnaposto `?` senza convertire nulla. Stessa logica di
 * riconoscimento, così le due funzioni non possono divergere.
 *
 * @param {string} sql
 * @returns {number}
 */
function countPlaceholders(sql) {
  return toNumberedPlaceholders(sql).count;
}

/*
 * KNOWN LIMITS — dichiarati, non scoperti.
 *
 * 1. Dollar-quoting di PostgreSQL ($$ ... $$, $tag$ ... $tag$) non è
 *    riconosciuto: un `?` dentro un corpo di funzione verrebbe convertito. Non è
 *    un problema oggi perché `dbApi` non espone la creazione di funzioni, e un
 *    corpo di funzione si scrive con getNativeDriver() — che NON passa di qui.
 * 2. Il riconoscimento è lessicale: non valida l'SQL e non conosce la grammatica.
 *    Un SQL malformato esce malformato, ed è il motore a dirlo.
 * 3. `::` è gestito solo per non spezzarlo; i cast non interagiscono con i `?`.
 * 4. L'escape di un apice è quello STANDARD — il raddoppio (`''`). Il backslash
 *    non ha significato, mentre MySQL/MariaDB lo accettano (finché
 *    `NO_BACKSLASH_ESCAPES` è disattivo). Non è un difetto: questo modulo gira
 *    SOLO sul percorso PostgreSQL, perché MariaDB e SQLite usano già `?` e il
 *    loro driver non lo invoca. Con `'a\'` la stringa si chiude, e ciò che segue
 *    è trattato come codice.
 */

module.exports = {
  toNumberedPlaceholders,
  countPlaceholders,
  // Esportati per i test e per chi dovesse estendere il riconoscimento.
  _internals: { skipQuoted, matchQuestionMarkOperator, QUESTION_MARK_OPERATORS },
};
