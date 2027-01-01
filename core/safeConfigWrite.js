/**
 * safeConfigWrite.js — sostituire un file di configurazione senza perderlo.
 *
 * Tre operazioni, pensate per essere usate in quest'ordine dalle GUI admin che
 * salvano un file di configurazione di un plugin di servizio, e una per chi trova
 * illeggibile un file che sta per riscrivere:
 *
 *   readRaw(file)                      leggi il testo così com'è
 *   backup(file, dir, maxBackups)      mettilo da parte, con rotazione
 *   writeAtomic(file, content)         scrivi su temporaneo, poi rinomina
 *   setAside(file)                     toglilo di mezzo intero, senza riscriverlo
 *
 * ─── COSA QUESTO MODULO NON GARANTISCE ───────────────────────────────────────
 * Il nome dice «safe», e va delimitato, perché una garanzia creduta e non data
 * è peggio di una garanzia assente.
 *
 * Quello che dà:  la scrittura è atomica — un lettore concorrente vede il file
 *                 vecchio o quello nuovo, mai un file troncato a metà; e la
 *                 versione precedente resta recuperabile dal backup.
 *
 * Quello che NON dà: **nessuna serializzazione fra scrittori**. Due salvataggi
 *                 sovrapposti sullo stesso file si sovrascrivono a vicenda, e
 *                 chi legge-modifica-scrive con un `await` in mezzo perde una
 *                 modifica in silenzio. Per quel problema serve
 *                 `core/json5UpdateQueue.js → updateJson5Serialized()`, ed è
 *                 una scelta diversa, non un dettaglio di implementazione.
 *
 * Non contiene **nessuna logica di validazione**: quella appartiene al plugin
 * di servizio che possiede il file, e le GUI la riusano tramite il suo oggetto
 * condiviso (`validateRules` / `validateConfig`).
 *
 * ─── PERCHE STA IN CORE ──────────────────────────────────────────────────────
 * È nato due volte, identico byte per byte, in `adminRateLimiter` e
 * `adminCsrfProtection`. `adminUrlRedirect` sarebbe stata la terza copia: il
 * punto in cui tre GUI diverse avrebbero potuto correggere un bug di scrittura
 * in tre posti, o in due. Promosso qui, con i tre plugin che lo richiedono come
 * già fanno con loadJson5, editJson5 ed escapeHtml.
 */

'use strict';

const fs = require('fs');
const path = require('path');

/** Legge il contenuto grezzo di un file (stringa). Lancia se assente. */
function readRaw(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

/**
 * Crea un backup timestamped del file in backupDir e applica la retention
 * (mantiene al massimo `maxBackups` backup per file base).
 *
 * @returns {string|null} il nome della copia, `null` se il file non esisteva
 */
function backup(filePath, backupDir, maxBackups = 10) {
  if (!fs.existsSync(filePath)) return null;
  fs.mkdirSync(backupDir, { recursive: true });
  const base = path.basename(filePath);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  // Due salvataggi nello stesso millisecondo: senza un suffisso la seconda copia
  // sostituirebbe la prima, cioè proprio l'originale. `_` ordina dopo il punto, quindi
  // la rotazione qui sotto continua a togliere le più vecchie.
  let copy = `${base}.${stamp}.bak`;
  for (let n = 1; fs.existsSync(path.join(backupDir, copy)); n += 1) copy = `${base}.${stamp}_${n}.bak`;
  fs.copyFileSync(filePath, path.join(backupDir, copy));

  // Retention: tieni solo gli ultimi maxBackups per questo file base
  const prefix = base + '.';
  const backups = fs.readdirSync(backupDir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.bak'))
    .sort(); // i timestamp ISO ordinano cronologicamente
  while (backups.length > maxBackups) {
    const oldest = backups.shift();
    try { fs.unlinkSync(path.join(backupDir, oldest)); } catch (e) { /* ignora */ }
  }
  return copy;
}

/**
 * Scrittura atomica: scrive su file temporaneo e poi rinomina. Se fallisce lancia, il
 * file di prima resta intatto e il temporaneo non rimane in giro.
 */
function writeAtomic(filePath, content) {
  const tmp = filePath + '.tmp';
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (_) { /* mai creato */ }
    throw err;
  }
}

/**
 * Moves an unreadable file out of the way, whole, beside itself. For who keeps its data in
 * a file and is about to write it again from scratch: "I cannot read it" is not "it is
 * empty", and one missing quote must not cost everything else that is in there.
 *
 * @param {string} filePath
 * @returns {string} where it is now. Throws if it cannot be moved
 */
function setAside(filePath) {
  const base = `${filePath}.unreadable-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  let target = base;
  for (let n = 1; fs.existsSync(target); n += 1) target = `${base}_${n}`;
  fs.renameSync(filePath, target);
  return target;
}

module.exports = { readRaw, backup, writeAtomic, setAside };
