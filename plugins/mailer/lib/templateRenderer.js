'use strict';

const fs   = require('fs');
const path = require('path');
const ejs  = require('ejs');

/**
 * TemplateRenderer — Rendering template EJS per email
 *
 * I template si cercano in due cartelle, prima quella di chi usa il sito:
 *   /data/mailer/templates/     i tuoi, mai toccati da un aggiornamento
 *   plugins/mailer/templates/   forniti col plugin
 * Per cambiarne uno fornito basta copiarlo fra i tuoi con lo stesso nome.
 *
 * Le variabili disponibili nel template sono SOLO quelle passate
 * dal chiamante in vars (nessuna variabile iniettata automaticamente).
 *
 * Utilizzo:
 *   const html = await renderer.render('welcome', {
 *     subject:        'Benvenuto!',
 *     username:       'Mario',
 *     activationLink: 'https://...',
 *   });
 */
class TemplateRenderer {
  /**
   * @param {string} pluginFolder - Path root del plugin
   * @param {string} [dataFolder] - Cartella dei file vivi del plugin, se è un'altra
   */
  constructor(pluginFolder, dataFolder) {
    this._templatesDirs = [...new Set([dataFolder || pluginFolder, pluginFolder])].map((folder) => path.join(folder, 'templates'));
  }

  /**
   * Renderizza un template EJS e restituisce l'HTML
   * @param {string} templateName - Nome del template (senza .ejs)
   * @param {object} vars         - Variabili da iniettare nel template
   * @returns {Promise<string>}   - HTML renderizzato
   * @throws {Error} se il template non esiste
   * @throws {Error} se il rendering EJS fallisce
   */
  async render(templateName, vars) {
    const candidates = this._templatesDirs.map((dir) => path.join(dir, `${templateName}.ejs`));
    const templatePath = candidates.find((file) => fs.existsSync(file));

    if (!templatePath) {
      throw new Error(
        `[mailer/templateRenderer] Template "${templateName}" non trovato. ` +
        `Percorso atteso: ${candidates.join(' oppure ')}`
      );
    }

    try {
      return await ejs.renderFile(templatePath, vars || {}, { async: true });
    } catch (err) {
      throw new Error(
        `[mailer/templateRenderer] Errore nel rendering del template "${templateName}": ${err.message}`
      );
    }
  }

  /**
   * Restituisce la lista dei template disponibili (senza estensione .ejs)
   * @returns {string[]}
   */
  list() {
    const found = this._templatesDirs.flatMap((dir) => {
      try { return fs.readdirSync(dir); } catch (_) { return []; }
    });
    return [...new Set(found.filter(f => f.endsWith('.ejs')).map(f => path.basename(f, '.ejs')))].sort();
  }
}

module.exports = TemplateRenderer;
