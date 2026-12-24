/**
 * MODULO INSTALLAZIONE PLUGIN DA REPO GIT REMOTO
 *
 * Installa un plugin ital8cms clonando un repository Git pubblico.
 *
 * Vincolo principale: il repository remoto DEVE avere un nome che inizia con
 * il prefisso configurato in `pluginConfig.json5` (default: "ital8cms-plugin-").
 * Quanto segue il prefisso diventa il nome del plugin e DEVE combaciare con il
 * campo "name" in `pluginDescription.json5` del repo clonato.
 *
 * Flusso (fasi):
 *   1. Parse e validazione URL
 *   2. Verifica che la cartella di destinazione non esista
 *   3. Acquisizione lock globale (una sola installazione alla volta)
 *   4. Clone via `git clone`
 *   5. Materializzazione dei config vivi dai `.default` del repo clonato
 *   6. Validazione file richiesti, parsing JSON5
 *   7. Controlli incrociati (name coincide, admin convention, require main.js)
 *   8. Decisione `active` finale, scrittura `pluginConfig.json5` aggiornato
 *   9. Audit log
 *
 * CICLO DI VITA DEI CONFIG (docs/decisions/config-lifecycle.it.md): il repo di un
 * plugin distribuibile committa i soli sidecar `x.default.json5` (fonte di
 * verità); i `x.json5` vivi sono generati — qui in fase di installazione, al boot
 * da `materializeMissingConfigs` — e sono git-ignored. Un repo che pubblica anche
 * i vivi non è conforme: quelli sovrapposti a un `.default` vengono scartati e
 * rigenerati (warning), perché la fonte di verità è una sola.
 *
 * Su QUALUNQUE fallimento dopo lo step 4 (clone riuscito) la cartella appena
 * creata viene rimossa per non lasciare uno stato sporco.
 *
 * I job sono asincroni: il client riceve subito un installId e fa polling
 * sull'endpoint di stato. Lo stato vive in una Map in memoria (FIFO eviction).
 *
 * ROUTE ESPOSTE (verranno prefissate con `/api/admin/`):
 *   POST /plugins/install                       avvia un'installazione
 *   GET  /plugins/install/:installId/status     stato di un job
 *   GET  /plugins/install/restart-info          info per il bottone "Riavvia"
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const loadJson5 = require('../../core/loadJson5');
const setJson5Key = require('../../core/setJson5Key');
const removeJson5Key = require('../../core/removeJson5Key');
const materializeDirDefaults = require('../../core/materializeDirDefaults');
const resetConfigsToDefault = require('../../core/resetConfigsToDefault');
const getPluginDataFolder = require('../../core/pluginDataFolder');

// ----- COSTANTI / PATH -------------------------------------------------------

const ADMIN_PLUGIN_DIR = __dirname;
const PLUGINS_PATH = path.join(ADMIN_PLUGIN_DIR, '../../plugins');
const AUDIT_LOG_PATH = path.join(getPluginDataFolder(ADMIN_PLUGIN_DIR), 'pluginInstallLog.json5');

const JOB_STATUS = Object.freeze({
    PENDING: 'pending',
    RUNNING: 'running',
    SUCCESS: 'success',
    FAILED: 'failed',
});

// ----- STATE STORE -----------------------------------------------------------

const installJobs = new Map();
let isInstalling = false;

function loadInstallConfig() {
    const adminConfig = loadJson5(path.join(getPluginDataFolder(ADMIN_PLUGIN_DIR), 'pluginConfig.json5'));
    return (adminConfig.custom && adminConfig.custom.install) || {};
}

// Legge debugMode da ital8Config.json5. Usato per gating del dry-run:
// il dry-run è uno strumento di diagnostica per testare la UI senza
// dipendere da rete o repository esterni, quindi viene esposto solo
// quando il sistema è in modalità debug.
function isDryRunEnabled() {
    try {
        const projectRoot = path.resolve(__dirname, '..', '..');
        const ital8Conf = loadJson5(path.join(projectRoot, 'ital8Config.json5'));
        return Number(ital8Conf.debugMode || 0) >= 1;
    } catch (e) {
        return false;
    }
}

function pruneJobHistory(maxJobHistory) {
    if (installJobs.size <= maxJobHistory) return;
    const overflow = installJobs.size - maxJobHistory;
    const keys = installJobs.keys();
    for (let i = 0; i < overflow; i++) {
        const key = keys.next().value;
        const job = installJobs.get(key);
        if (job && (job.status === JOB_STATUS.PENDING || job.status === JOB_STATUS.RUNNING)) {
            continue;
        }
        installJobs.delete(key);
    }
}

function newInstallId() {
    return `inst_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function snapshotJob(job) {
    return {
        installId: job.installId,
        status: job.status,
        repoUrl: job.repoUrl,
        branchOrTag: job.branchOrTag || null,
        wantActive: job.wantActive,
        pluginName: job.pluginName || null,
        phases: job.phases.slice(),
        currentPhase: job.currentPhase || null,
        error: job.error || null,
        warnings: job.warnings.slice(),
        result: job.result || null,
        progress: job.progress || null,
        progressHistory: job.progressHistory ? job.progressHistory.slice() : [],
        startedAt: job.startedAt,
        finishedAt: job.finishedAt || null,
    };
}

// ----- PURE VALIDATORS -------------------------------------------------------

// HTTPS classico (anche con credenziali inline `https://user:token@host/...`).
const URL_REGEX_HTTPS = /^https:\/\/[^\s]+\.git$/i;
// SSH in formato scp-like: `git@host:owner/repo.git`.
const URL_REGEX_SSH_SCP = /^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+:[^\s:]+\.git$/;
// SSH come URL: `ssh://[user@]host[:port]/path/repo.git`.
const URL_REGEX_SSH_URL = /^ssh:\/\/[^\s]+\.git$/i;

// Riconosce il protocollo di un URL di repository git supportato. La
// distinzione fra `https` e `ssh` è fondamentale per la policy di accesso:
// SSH usa la chiave del server (`~/.ssh/`) ed è ristretta al ruolo root,
// HTTPS no (le credenziali, se servono, le porta l'admin inline).
function validateRepoUrl(repoUrl) {
    if (typeof repoUrl !== 'string' || !repoUrl.trim()) {
        return { ok: false, error: 'URL del repository mancante.' };
    }
    const trimmed = repoUrl.trim();
    if (URL_REGEX_HTTPS.test(trimmed)) {
        return { ok: true, value: trimmed, protocol: 'https' };
    }
    if (URL_REGEX_SSH_SCP.test(trimmed) || URL_REGEX_SSH_URL.test(trimmed)) {
        return { ok: true, value: trimmed, protocol: 'ssh' };
    }
    return {
        ok: false,
        error: 'URL non valido: deve essere HTTPS (es. "https://host/repo.git") oppure SSH (es. "git@host:owner/repo.git" o "ssh://git@host/owner/repo.git") e terminare con ".git".',
    };
}

// Estrae il path "logico" del repository (la parte dopo l'host) per i tre
// formati supportati. `new URL()` non sa parsare lo scp-like `git@host:path`
// perché non è un URL valido secondo RFC 3986, quindi va trattato a parte.
// Ritorna una stringa che inizia con `/` (per uniformità con `URL.pathname`),
// o null se il parsing fallisce.
function parseRepoPath(repoUrl) {
    const scpMatch = repoUrl.match(/^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+:(.+)$/);
    if (scpMatch) {
        const tail = scpMatch[1];
        return tail.startsWith('/') ? tail : '/' + tail;
    }
    try {
        const parsed = new URL(repoUrl);
        return parsed.pathname;
    } catch (e) {
        return null;
    }
}

function extractPluginNameFromUrl(repoUrl, repoPrefix) {
    const repoPath = parseRepoPath(repoUrl);
    if (repoPath === null) {
        return { ok: false, error: 'URL non parsificabile.' };
    }
    const segments = repoPath.split('/').filter(Boolean);
    const lastSegment = segments[segments.length - 1] || '';
    if (!lastSegment.toLowerCase().endsWith('.git')) {
        return { ok: false, error: 'URL non valido: il path deve terminare con ".git".' };
    }
    const repoName = lastSegment.slice(0, -4);
    if (!repoName.startsWith(repoPrefix)) {
        return {
            ok: false,
            error: `Nome repo "${repoName}" non valido: deve iniziare con "${repoPrefix}".`,
        };
    }
    const pluginName = repoName.slice(repoPrefix.length);
    if (!pluginName) {
        return {
            ok: false,
            error: `Nome plugin vuoto: il repo deve essere "${repoPrefix}<nomePlugin>".`,
        };
    }
    if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(pluginName)) {
        return {
            ok: false,
            error: `Nome plugin "${pluginName}" non valido: deve iniziare con una lettera e contenere solo lettere, cifre, "_" e "-".`,
        };
    }
    return { ok: true, value: pluginName };
}

function validateBranchOrTag(branchOrTag) {
    if (branchOrTag === undefined || branchOrTag === null || branchOrTag === '') {
        return { ok: true, value: null };
    }
    if (typeof branchOrTag !== 'string') {
        return { ok: false, error: 'Branch/Tag non valido.' };
    }
    const trimmed = branchOrTag.trim();
    if (!trimmed) {
        return { ok: true, value: null };
    }
    if (!/^[A-Za-z0-9._\/\-]+$/.test(trimmed) || trimmed.startsWith('-')) {
        return {
            ok: false,
            error: 'Branch/Tag non valido: ammessi lettere, cifre, ".", "_", "/", "-".',
        };
    }
    return { ok: true, value: trimmed };
}

// ----- FILESYSTEM HELPERS ----------------------------------------------------

function targetPluginDir(pluginName) {
    return path.join(PLUGINS_PATH, pluginName);
}

function pluginDirExists(pluginName) {
    return fs.existsSync(targetPluginDir(pluginName));
}

// I dati lasciati da un plugin con lo stesso nome, che può essere di un altro
// autore: installarci sopra glieli consegnerebbe. Quindi lo decide chi installa
// (regola 16 di docs/decisions/plugin-data-folder.it.md).
// Ritorna la spiegazione da mostrare, o null se non c'è nulla da decidere.
function leftoverDataProblem(pluginName, reuseData) {
    const dir = getPluginDataFolder.dataFolderOf(targetPluginDir(pluginName));
    if (reuseData || !fs.existsSync(dir) || fs.readdirSync(dir).length === 0) return null;
    return `In data/${pluginName}/ ci sono i dati di un plugin con lo stesso nome, forse di un altro autore. `
        + 'Per consegnarli a questo, ripeti l\'installazione scegliendo « Riusa i dati rimasti ». '
        + `Per ripartire da zero, cancellali prima dal terminale, a CMS fermo: npm run cli -- purge ${pluginName}`;
}

// Annulla un'installazione fallita: il codice clonato e i file vivi nati con lui. Se si
// stavano riusando dei dati la cartella c'era già, e torna com'era.
function rollbackPluginDir(pluginName, { reuseData, createdFiles, reusedDescriptor }) {
    const code = targetPluginDir(pluginName);
    const born = reuseData ? createdFiles : [getPluginDataFolder.dataFolderOf(code)];
    for (const target of [...born, code]) fs.rmSync(target, { recursive: true, force: true });
    if (reusedDescriptor) fs.writeFileSync(reusedDescriptor.file, reusedDescriptor.content);
}

// Con i dati riusati c'è anche il descrittore di prima, scritto per un'altra versione del
// codice. Queste chiavi non sono scelte di chi usa il plugin: descrivono il codice, e vale
// quello che si sta installando. Con una sezione che non esiste più il CMS non partirebbe.
const KEYS_OF_THE_CODE = ['adminSections', 'dependency', 'nodeModuleDependency', 'dbEngines'];

async function alignReusedDescriptor(packageDir) {
    const file = path.join(getPluginDataFolder(packageDir), 'pluginConfig.json5');
    const content = fs.readFileSync(file);
    const shipped = loadJson5(path.join(packageDir, 'pluginConfig.default.json5'));
    for (const key of KEYS_OF_THE_CODE) {
        if (key in shipped) await setJson5Key(file, key, shipped[key]);
        else await removeJson5Key(file, key);
    }
    return { file, content };
}

function writeJson5Atomic(filePath, dataObj, headerComment) {
    const header = headerComment || '// This file follows the JSON5 standard - comments and trailing commas are supported';
    const content = `${header}\n${JSON.stringify(dataObj, null, 2)}\n`;
    const tmp = filePath + '.tmp';
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, filePath);
}

// ----- GIT CLONE -------------------------------------------------------------

// Parser delle righe di progress emesse da `git clone --progress` su stderr.
// Riconosce tre stadi: 'receiving' (download oggetti), 'resolving' (risoluzione
// delta) e 'updatingFiles' (checkout dei file sul working tree).
// Ritorna null se la riga non è un progress riconosciuto.
//
// Stessa implementazione di themesInstall.js — i due moduli sono volutamente
// paralleli e duplicare il parser (poche righe) evita di accoppiarli.
function parseGitProgressLine(line) {
    if (typeof line !== 'string') return null;

    // Receiving objects:  45% (123/270), 1.20 MiB | 800.00 KiB/s
    let m = line.match(/Receiving objects:\s+(\d+)%\s+\((\d+)\/(\d+)\)(?:,\s+([\d.]+\s+[KMGT]?i?B))?(?:\s*\|\s*([\d.]+\s+[KMGT]?i?B\/s))?/);
    if (m) {
        return {
            stage: 'receiving',
            percent: parseInt(m[1], 10),
            current: parseInt(m[2], 10),
            total: parseInt(m[3], 10),
            bytes: m[4] || null,
            rate: m[5] || null,
        };
    }

    // Resolving deltas:  60% (50/83)
    m = line.match(/Resolving deltas:\s+(\d+)%\s+\((\d+)\/(\d+)\)/);
    if (m) {
        return {
            stage: 'resolving',
            percent: parseInt(m[1], 10),
            current: parseInt(m[2], 10),
            total: parseInt(m[3], 10),
            bytes: null,
            rate: null,
        };
    }

    // Updating files:  80% (40/50)
    m = line.match(/Updating files:\s+(\d+)%\s+\((\d+)\/(\d+)\)/);
    if (m) {
        return {
            stage: 'updatingFiles',
            percent: parseInt(m[1], 10),
            current: parseInt(m[2], 10),
            total: parseInt(m[3], 10),
            bytes: null,
            rate: null,
        };
    }

    return null;
}

function runGitClone({ repoUrl, branchOrTag, destDir, timeoutMs, onProgress }) {
    return new Promise((resolve) => {
        // `--progress` forza l'emissione dei progress su stderr anche senza TTY.
        const args = ['clone', '--progress', '--depth', '1'];
        if (branchOrTag) {
            args.push('--branch', branchOrTag);
        }
        args.push('--', repoUrl, destDir);

        const env = Object.assign({}, process.env, {
            GIT_TERMINAL_PROMPT: '0',
            GIT_ASKPASS: 'echo',
        });

        let stderrBuf = '';
        let stdoutBuf = '';
        let timedOut = false;
        let partialLine = '';

        const child = spawn('git', args, { env });

        const killer = setTimeout(() => {
            timedOut = true;
            try { child.kill('SIGKILL'); } catch (e) { /* noop */ }
        }, timeoutMs);

        child.stdout.on('data', (d) => { stdoutBuf += d.toString(); });
        child.stderr.on('data', (d) => {
            const chunk = d.toString();
            stderrBuf += chunk;
            if (typeof onProgress !== 'function') return;
            // git emette progress separati da \r (ridisegno della stessa riga)
            // oppure \n alla fine. Splittiamo su entrambi e ricostruiamo le righe.
            const tokens = (partialLine + chunk).split(/[\r\n]+/);
            partialLine = tokens.pop() || '';
            for (const token of tokens) {
                if (!token) continue;
                const ev = parseGitProgressLine(token);
                if (ev) {
                    try { onProgress(ev); } catch (e) { /* noop: callback safety */ }
                }
            }
        });

        child.on('error', (err) => {
            clearTimeout(killer);
            resolve({ ok: false, error: `Impossibile eseguire git: ${err.message}`, stderr: stderrBuf });
        });

        child.on('close', (code) => {
            clearTimeout(killer);
            // Flush eventuale ultimo frammento di riga.
            if (partialLine && typeof onProgress === 'function') {
                const ev = parseGitProgressLine(partialLine);
                if (ev) {
                    try { onProgress(ev); } catch (e) { /* noop */ }
                }
            }
            if (timedOut) {
                resolve({ ok: false, error: 'Timeout durante il clone del repository.', stderr: stderrBuf });
                return;
            }
            if (code !== 0) {
                resolve({ ok: false, error: `git clone ha terminato con codice ${code}.`, stderr: stderrBuf, stdout: stdoutBuf });
                return;
            }
            resolve({ ok: true, stderr: stderrBuf, stdout: stdoutBuf });
        });
    });
}

// ----- POST-CLONE CONFIG MATERIALIZATION -------------------------------------

// Prepara i config vivi del pacchetto appena clonato a partire dai suoi sidecar
// `x.default.json5`, che sono la sola fonte di verità ammessa in un repo
// distribuibile (config-lifecycle §1). Fa tre cose, in quest'ordine:
//
//   1. pretende il descrittore `<descriptorName>.default.json5` — senza di esso
//      il pacchetto non è conforme e l'installazione si ferma qui;
//   2. scarta gli eventuali vivi committati per errore (ogni `x.json5` che ha un
//      `x.default.json5` accanto), così il default resta l'unica sorgente e
//      l'admin non eredita valori arbitrari lasciati nel repo dall'autore;
//   3. materializza TUTTI i vivi mancanti (descrittore + eventuali config
//      secondari del pacchetto: mappe, regole, store JSON5...).
//
// Volutamente identica per plugin e temi: cambia solo `descriptorName`. È
// duplicata in themesInstall.js seguendo il parallelismo già in essere fra i due
// moduli (parser di progress, audit log, gestione job), che li tiene disaccoppiati.
//
// I passi 2 e 3 delegano ai moduli core del ciclo di vita: resetConfigsToDefault
// rimuove esattamente i vivi che hanno un default (mai i file senza sidecar, es.
// contenuto iniziale o log di runtime), materializeDirDefaults li rigenera.
async function materializeConfigFile(packageDir, descriptorName) {
    const warnings = [];
    const descriptorDefaultName = `${descriptorName}.default.json5`;

    if (!fs.existsSync(path.join(packageDir, descriptorDefaultName))) {
        return {
            ok: false,
            error: `Struttura non valida: manca ${descriptorDefaultName}. Il repo deve committare il sidecar di default (fonte di verità); il ${descriptorName}.json5 vivo è generato dall'installazione e non va pubblicato.`,
        };
    }

    // I vivi committati nel repo violano il ciclo di vita: via, si riparte dai default.
    // `liveDir` esplicito: si scarta SOLO ciò che è arrivato col clone. Senza,
    // per un plugin con `usesDataFolder` si cancellerebbero i vivi in `/data`.
    const discarded = await resetConfigsToDefault(packageDir, { liveDir: packageDir });
    if (discarded.removed.length > 0) {
        warnings.push(
            `Il repo pubblica ${discarded.removed.length} file di config vivo/i (${discarded.removed.join(', ')}) che duplicano un ".default": scartati e rigenerati dai rispettivi default.`,
        );
    }
    for (const failure of discarded.errors) {
        warnings.push(`Impossibile rimuovere il config vivo "${failure.file}": ${failure.message}`);
    }

    const materialized = await materializeDirDefaults(packageDir);
    const createdFiles = materialized.created.map((name) => path.join(getPluginDataFolder(packageDir), name));
    if (materialized.errors.length > 0) {
        const detail = materialized.errors.map(e => `${e.file}: ${e.message}`).join('; ');
        return { ok: false, error: `Materializzazione dei config fallita -> ${detail}`, createdFiles };
    }

    return { ok: true, value: { created: materialized.created, warnings }, createdFiles };
}

// ----- POST-CLONE VALIDATION -------------------------------------------------

// Da invocare DOPO materializeConfigFile(): il descrittore richiesto nel repo è
// il `.default`, mentre i controlli di merito girano sul vivo appena generato —
// è quello che il boot leggerà e che finalizePluginConfig aggiornerà.
function validateClonedPlugin(pluginDir, expectedPluginName) {
    const warnings = [];

    const mainPath = path.join(pluginDir, 'main.js');
    const configDefaultPath = path.join(pluginDir, 'pluginConfig.default.json5');
    const descriptionPath = path.join(pluginDir, 'pluginDescription.json5');

    const missingFiles = [];
    if (!fs.existsSync(mainPath)) missingFiles.push('main.js');
    if (!fs.existsSync(configDefaultPath)) missingFiles.push('pluginConfig.default.json5');
    if (!fs.existsSync(descriptionPath)) missingFiles.push('pluginDescription.json5');

    if (missingFiles.length > 0) {
        return {
            ok: false,
            error: `Struttura plugin non valida: file mancanti -> ${missingFiles.join(', ')}.`,
        };
    }

    let configPath;
    try {
        configPath = path.join(getPluginDataFolder(pluginDir), 'pluginConfig.json5');
    } catch (e) {
        return { ok: false, error: `pluginDescription.json5 non parsificabile: ${e.message}` };
    }
    if (!fs.existsSync(configPath)) {
        return {
            ok: false,
            error: 'pluginConfig.json5 vivo assente: la validazione va eseguita dopo la materializzazione dei config dal .default.',
        };
    }

    let config;
    let description;
    try {
        config = loadJson5(configPath);
    } catch (e) {
        return { ok: false, error: `pluginConfig.json5 non parsificabile: ${e.message}` };
    }

    // `isInstalled` è stato runtime (lo scrive pluginSys al boot): nel .default non ci
    // va. Non è bloccante — finalizePluginConfig lo toglie.
    if (typeof loadJson5(configDefaultPath).isInstalled !== 'undefined') {
        warnings.push('Il pluginConfig.default.json5 dichiara "isInstalled": è uno stato runtime e non appartiene al default (valore ignorato).');
    }
    try {
        description = loadJson5(descriptionPath);
    } catch (e) {
        return { ok: false, error: `pluginDescription.json5 non parsificabile: ${e.message}` };
    }

    if (!description.name || typeof description.name !== 'string') {
        return { ok: false, error: 'Campo "name" mancante o non stringa in pluginDescription.json5.' };
    }
    if (description.name !== expectedPluginName) {
        return {
            ok: false,
            error: `Nome plugin incongruente: il repo implica "${expectedPluginName}" ma pluginDescription.json5 dichiara "${description.name}".`,
        };
    }

    if (expectedPluginName.startsWith('admin')) {
        if (!Array.isArray(config.adminSections)) {
            return {
                ok: false,
                error: 'Il plugin admin deve dichiarare "adminSections" (array) in pluginConfig.json5.',
            };
        }
        if (config.adminSections.length === 0) {
            warnings.push('Plugin admin con "adminSections" vuoto: nessuna sezione verrà esposta.');
        }
    }

    try {
        require(mainPath);
    } catch (e) {
        return { ok: false, error: `main.js non caricabile (require fallito): ${e.message}` };
    }

    const nodeDeps = config.nodeModuleDependency || {};
    const nodeDepsList = Object.keys(nodeDeps);
    if (nodeDepsList.length > 0) {
        warnings.push(
            `Il plugin dichiara ${nodeDepsList.length} dipendenza/e npm: ${nodeDepsList.join(', ')}.`,
        );
    }

    return {
        ok: true,
        value: {
            config,
            description,
            configPath,
            nodeModuleDependency: nodeDeps,
            warnings,
        },
    };
}

// ----- WRITE FINAL CONFIG ----------------------------------------------------

// Scrive lo stato finale nel config vivo con setJson5Key (upsert chirurgico che
// PRESERVA commenti e formattazione), non riserializzando l'intero file: il vivo
// nasce come copia fedele del .default e deve restare leggibile e commentato
// per l'admin che poi lo modifica a mano.
//
// `isInstalled` NON si scrive, e se c'è si toglie: qui il plugin è solo stato scaricato.
// È il boot che lo installa davvero — le sue dipendenze npm e la sua installPlugin() — e lo
// fa quando quel campo non è 1. Scriverlo qui significava saltare entrambe, per sempre.
async function finalizePluginConfig({ configPath, wantActive, hasNpmDeps }) {
    await setJson5Key(configPath, 'active', (wantActive && !hasNpmDeps) ? 1 : 0, { afterKey: 'schemaVersion' });
    await removeJson5Key(configPath, 'isInstalled');
    return loadJson5(configPath);
}

// ----- AUDIT LOG -------------------------------------------------------------

function appendAuditLog(entry) {
    let logData;
    try {
        if (fs.existsSync(AUDIT_LOG_PATH)) {
            logData = loadJson5(AUDIT_LOG_PATH);
        } else {
            logData = { entries: [] };
        }
    } catch (e) {
        logData = { entries: [] };
    }
    if (!Array.isArray(logData.entries)) logData.entries = [];
    logData.entries.push(entry);
    try {
        writeJson5Atomic(AUDIT_LOG_PATH, logData);
    } catch (e) {
        console.error('[pluginsInstall] Impossibile scrivere audit log:', e.message);
    }
}

// ----- SUPERVISOR DETECTION --------------------------------------------------

function detectSupervisor() {
    if (process.env.PM2_HOME || process.env.pm_id) {
        return { type: 'pm2', label: 'PM2' };
    }
    if (process.env.NODEMON || process.env.NODEMON_PID) {
        return { type: 'nodemon', label: 'nodemon' };
    }
    if (process.ppid && process.ppid !== 1) {
        return { type: 'unknown', label: 'sconosciuto' };
    }
    return { type: 'none', label: 'nessun supervisor rilevato' };
}

// ----- JOB RUNNER ------------------------------------------------------------

function pushPhase(job, name, ok, detail) {
    job.phases.push({
        name,
        ok: !!ok,
        detail: detail || null,
        at: new Date().toISOString(),
    });
    job.currentPhase = name;
}

async function runInstall(job, installConfig) {
    job.status = JOB_STATUS.RUNNING;
    const auditBase = {
        installId: job.installId,
        repoUrl: job.repoUrl,
        branchOrTag: job.branchOrTag,
        wantActive: job.wantActive,
        startedAt: job.startedAt,
        user: job.user || null,
    };

    let createdDir = false;
    let createdFiles = [];
    let reusedDescriptor = null;

    try {
        // FASE 1 - URL parsing già fatto in handler; qui usiamo i valori già validati.
        pushPhase(job, 'parseUrl', true, `Plugin name: "${job.pluginName}"`);

        // FASE 2 - check destinazione
        if (pluginDirExists(job.pluginName)) {
            throw new Error(`La cartella plugins/${job.pluginName} esiste già. Rimuoverla o disinstallare il plugin esistente prima di reinstallare.`);
        }
        const problem = leftoverDataProblem(job.pluginName, job.reuseData);
        if (problem) throw new Error(problem);
        pushPhase(job, 'checkDestination', true, job.reuseData ? `con i dati già presenti in data/${job.pluginName}/` : null);

        // FASE 3 - clone
        pushPhase(job, 'cloneStart', true, job.branchOrTag ? `branch/tag: ${job.branchOrTag}` : 'default branch');

        // Throttle progress: max 1 update ogni 100ms. Cambio stage e percent===100
        // bypassano il throttle per non perdere transizioni e completamenti.
        // 100ms è coerente con un polling client a 400ms (~4 eventi catturati
        // per ogni round-trip di polling).
        const THROTTLE_MS = 100;
        const HISTORY_CAP = 500;
        let lastEmitMs = 0;
        let lastStage = null;
        const onProgress = (ev) => {
            const now = Date.now();
            const stageChanged = ev.stage !== lastStage;
            const isComplete = ev.percent === 100;
            if (!stageChanged && !isComplete && (now - lastEmitMs) < THROTTLE_MS) {
                return;
            }
            lastEmitMs = now;
            lastStage = ev.stage;
            const snapshot = Object.assign({}, ev, { at: new Date(now).toISOString() });
            job.progress = snapshot;
            job.progressHistory.push(snapshot);
            if (job.progressHistory.length > HISTORY_CAP) {
                job.progressHistory.splice(0, job.progressHistory.length - HISTORY_CAP);
            }
        };

        const cloneRes = await runGitClone({
            repoUrl: job.repoUrl,
            branchOrTag: job.branchOrTag,
            destDir: targetPluginDir(job.pluginName),
            timeoutMs: installConfig.cloneTimeoutMs || 120000,
            onProgress,
        });
        if (!cloneRes.ok) {
            const detail = installConfig.exposeGitErrors && cloneRes.stderr
                ? `${cloneRes.error}\n--- git stderr ---\n${cloneRes.stderr.trim()}`
                : cloneRes.error;
            throw new Error(detail);
        }
        createdDir = true;
        pushPhase(job, 'cloneDone', true);

        // FASE 4 - materializzazione dei config vivi dai .default del repo
        const matRes = await materializeConfigFile(targetPluginDir(job.pluginName), 'pluginConfig');
        createdFiles = matRes.createdFiles || [];
        if (!matRes.ok) {
            throw new Error(matRes.error);
        }
        pushPhase(job, 'materializeConfigs', true,
            matRes.value.created.length ? `generati: ${matRes.value.created.join(', ')}` : 'nessun config da generare');
        matRes.value.warnings.forEach(w => job.warnings.push(w));
        if (job.reuseData) reusedDescriptor = await alignReusedDescriptor(targetPluginDir(job.pluginName));

        // FASE 5 - validazione
        const valRes = validateClonedPlugin(targetPluginDir(job.pluginName), job.pluginName);
        if (!valRes.ok) {
            throw new Error(valRes.error);
        }
        pushPhase(job, 'validate', true);
        valRes.value.warnings.forEach(w => job.warnings.push(w));

        // FASE 6 - scrittura config finale
        const hasNpmDeps = Object.keys(valRes.value.nodeModuleDependency).length > 0;
        const finalConfig = await finalizePluginConfig({
            configPath: valRes.value.configPath,
            wantActive: job.wantActive,
            hasNpmDeps,
        });
        pushPhase(job, 'finalizeConfig', true, `active=${finalConfig.active}; l'installazione si completa al primo avvio con il plugin attivo`);

        // SUCCESS
        job.status = JOB_STATUS.SUCCESS;
        job.finishedAt = new Date().toISOString();
        job.result = {
            pluginName: job.pluginName,
            pluginPath: targetPluginDir(job.pluginName),
            active: finalConfig.active === 1,
            hasNpmDeps,
            nodeModuleDependency: valRes.value.nodeModuleDependency,
            description: {
                name: valRes.value.description.name,
                version: valRes.value.description.version || null,
                author: valRes.value.description.author || null,
                license: valRes.value.description.license || null,
            },
            warnings: job.warnings.slice(),
            wantedActive: job.wantActive,
            wasDeactivatedDueToNpmDeps: job.wantActive && hasNpmDeps,
        };

        appendAuditLog(Object.assign({}, auditBase, {
            outcome: 'success',
            pluginName: job.pluginName,
            finishedAt: job.finishedAt,
            warnings: job.warnings,
        }));

    } catch (err) {
        if (createdDir) {
            let rollbackOk = true;
            let rollbackErr = null;
            try {
                rollbackPluginDir(job.pluginName, { reuseData: job.reuseData, createdFiles, reusedDescriptor });
            } catch (e) {
                rollbackOk = false;
                rollbackErr = e.message;
            }
            if (rollbackOk) {
                pushPhase(job, 'rollback', true, 'Cartella rimossa.');
            } else {
                // Rollback fallito: i file restano su disco. È fondamentale che
                // l'utente sia avvisato perché altrimenti vedrebbe "failed" ma
                // troverebbe il plugin sul filesystem (potenzialmente funzionante
                // al prossimo boot), generando confusione su quale sia lo stato
                // reale.
                pushPhase(job, 'rollback', false,
                    `Rollback fallito: ${rollbackErr}. I file restano in plugins/${job.pluginName} — rimuoverli manualmente.`);
                job.warnings.push(
                    `Rollback fallito: la cartella plugins/${job.pluginName} non è stata rimossa (${rollbackErr}). ` +
                    `Verifica manualmente lo stato del filesystem prima di ritentare l'installazione.`
                );
            }
        }
        job.status = JOB_STATUS.FAILED;
        job.finishedAt = new Date().toISOString();
        job.error = err.message;

        appendAuditLog(Object.assign({}, auditBase, {
            outcome: 'failure',
            pluginName: job.pluginName || null,
            finishedAt: job.finishedAt,
            error: err.message,
        }));
    } finally {
        isInstalling = false;
        pruneJobHistory(installConfig.maxJobHistory || 50);
    }
}

// ----- DRY-RUN ---------------------------------------------------------------

// Simula un'installazione plugin completa emettendo finti eventi di progress
// nello stesso formato del git clone reale. Utile per:
//   - testare visivamente la progress bar senza dover pushare un plugin reale
//   - validare il client (UI, polling, rendering) end-to-end in isolamento
//   - debug rapido di modifiche all'EJS senza dipendenze esterne
//
// Disponibile SOLO con debugMode >= 1 in ital8Config.json5.
function runDryRunInstall(job, installConfig) {
    const totalDurationMs = Math.max(1000, Number(installConfig.dryRunDurationMs) || 5000);

    // Pesi delle fasi: receiving domina (~55%), seguito da updatingFiles (~30%),
    // resolving deltas è breve (~10%), il resto (5%) per validate/finalize.
    const receivingMs = totalDurationMs * 0.55;
    const resolvingMs = totalDurationMs * 0.10;
    const updatingMs  = totalDurationMs * 0.30;
    const tailMs      = totalDurationMs * 0.05;

    // Numeri plausibili per un plugin di taglia media.
    const totalObjects = 180;
    const totalDeltas  = 60;
    const totalFiles   = 120;
    const totalBytes   = 3 * 1024 * 1024;

    const startedAt = Date.now();
    job.status = JOB_STATUS.RUNNING;

    const fmtBytes = (n) => {
        if (n < 1024) return `${n} B`;
        if (n < 1024 * 1024) return `${(n / 1024).toFixed(2)} KiB`;
        return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
    };

    const emit = (ev) => {
        const snapshot = Object.assign({}, ev, { at: new Date().toISOString() });
        job.progress = snapshot;
        job.progressHistory.push(snapshot);
        if (job.progressHistory.length > 500) {
            job.progressHistory.splice(0, job.progressHistory.length - 500);
        }
    };

    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    (async () => {
        try {
            pushPhase(job, 'lockAcquired', true, 'DRY-RUN: nessun lock reale acquisito');
            pushPhase(job, 'validateInput', true, 'DRY-RUN: input simulato');
            pushPhase(job, 'checkDestination', true, 'DRY-RUN: nessuna scrittura su disco');
            pushPhase(job, 'cloneStart', true, 'DRY-RUN: clone simulato');

            // Receiving objects (con bytes e rate crescenti, come git reale).
            const receivingSteps = 50;
            for (let i = 0; i <= receivingSteps; i++) {
                const percent = Math.round((i / receivingSteps) * 100);
                const current = Math.round((i / receivingSteps) * totalObjects);
                const bytesSent = Math.round((i / receivingSteps) * totalBytes);
                const elapsedSec = Math.max(0.001, (Date.now() - startedAt) / 1000);
                const rateBps = bytesSent / elapsedSec;
                emit({
                    stage: 'receiving',
                    percent,
                    current,
                    total: totalObjects,
                    bytes: fmtBytes(bytesSent),
                    rate: `${fmtBytes(rateBps)}/s`,
                });
                if (i < receivingSteps) await sleep(receivingMs / receivingSteps);
            }

            // Resolving deltas.
            const resolvingSteps = 10;
            for (let i = 0; i <= resolvingSteps; i++) {
                emit({
                    stage: 'resolving',
                    percent: Math.round((i / resolvingSteps) * 100),
                    current: Math.round((i / resolvingSteps) * totalDeltas),
                    total: totalDeltas,
                    bytes: null,
                    rate: null,
                });
                if (i < resolvingSteps) await sleep(resolvingMs / resolvingSteps);
            }

            // Updating files (checkout).
            const updatingSteps = 40;
            for (let i = 0; i <= updatingSteps; i++) {
                emit({
                    stage: 'updatingFiles',
                    percent: Math.round((i / updatingSteps) * 100),
                    current: Math.round((i / updatingSteps) * totalFiles),
                    total: totalFiles,
                    bytes: null,
                    rate: null,
                });
                if (i < updatingSteps) await sleep(updatingMs / updatingSteps);
            }

            pushPhase(job, 'cloneDone', true, 'DRY-RUN');
            await sleep(tailMs / 4);
            pushPhase(job, 'materializeConfigs', true, 'DRY-RUN: pluginConfig.json5 generato dal .default (simulato)');
            await sleep(tailMs / 4);
            pushPhase(job, 'validate', true, 'DRY-RUN: struttura plugin simulata');
            await sleep(tailMs / 4);
            pushPhase(job, 'finalizeConfig', true,
                `DRY-RUN: active=${job.wantActive ? 1 : 0}`);
            await sleep(tailMs / 4);

            job.status = JOB_STATUS.SUCCESS;
            job.finishedAt = new Date().toISOString();
            job.result = {
                pluginName: job.pluginName,
                pluginPath: '(dry-run: nessun path reale)',
                active: !!job.wantActive,
                hasNpmDeps: false,
                nodeModuleDependency: {},
                description: {
                    name: job.pluginName,
                    version: '1.0.0-dryrun',
                    author: 'dry-run simulator',
                    license: 'N/A',
                },
                warnings: ['DRY-RUN: nessuna modifica reale al filesystem.'],
                wantedActive: !!job.wantActive,
                wasDeactivatedDueToNpmDeps: false,
                dryRun: true,
            };
            job.warnings.push('Questo è un dry-run: nessun plugin reale è stato installato.');
        } catch (err) {
            job.status = JOB_STATUS.FAILED;
            job.finishedAt = new Date().toISOString();
            job.error = `Errore durante dry-run: ${err.message}`;
        } finally {
            isInstalling = false;
            pruneJobHistory(installConfig.maxJobHistory || 50);
        }
    })();
}

// ----- ROUTES ----------------------------------------------------------------

function getRoutes() {
    const routes = [];

    routes.push({
        method: 'POST',
        path: '/plugins/install',
        access: { requiresAuth: true, allowedRoles: [0] },
        handler: async (ctx) => {
            const installConfig = loadInstallConfig();
            const repoPrefix = installConfig.repoPrefix || 'ital8cms-plugin-';

            if (isInstalling) {
                ctx.status = 409;
                ctx.body = { success: false, error: 'Un\'altra installazione è già in corso. Attendere il completamento.' };
                return;
            }

            const body = ctx.request.body || {};

            const urlV = validateRepoUrl(body.repoUrl);
            if (!urlV.ok) {
                ctx.status = 400;
                ctx.body = { success: false, error: urlV.error };
                return;
            }

            // Policy SSH: il clone via SSH usa la chiave del server (~/.ssh/),
            // quindi sfrutta l'identità della macchina. Per evitare un confused
            // deputy (un admin che fa clonare repo a cui ha accesso solo la
            // chiave del server) lo riserviamo al ruolo root (0).
            // Oggi l'intera rotta è riservata a root: questo controllo resta come
            // seconda barriera, se la rotta venisse riaperta ad altri ruoli.
            if (urlV.protocol === 'ssh') {
                const roleIds = (ctx.session && ctx.session.user && ctx.session.user.roleIds) || [];
                if (!roleIds.includes(0)) {
                    ctx.status = 403;
                    ctx.body = {
                        success: false,
                        error: 'L\'installazione via SSH usa la chiave SSH del server ed è riservata al ruolo root (role 0). Usa un URL HTTPS oppure chiedi a un utente root. Vedi la sezione "Future Improvements" in CLAUDE.md per il modello di sicurezza completo.',
                    };
                    return;
                }
            }

            const branchV = validateBranchOrTag(body.branchOrTag);
            if (!branchV.ok) {
                ctx.status = 400;
                ctx.body = { success: false, error: branchV.error };
                return;
            }
            const nameV = extractPluginNameFromUrl(urlV.value, repoPrefix);
            if (!nameV.ok) {
                ctx.status = 400;
                ctx.body = { success: false, error: nameV.error };
                return;
            }
            if (pluginDirExists(nameV.value)) {
                ctx.status = 409;
                ctx.body = { success: false, error: `La cartella plugins/${nameV.value} esiste già.` };
                return;
            }
            const reuseData = body.reuseData === true;
            const problem = leftoverDataProblem(nameV.value, reuseData);
            if (problem) {
                ctx.status = 409;
                ctx.body = { success: false, error: problem, leftoverData: true };
                return;
            }

            const wantActive = body.wantActive === true || body.wantActive === 1 || body.wantActive === '1';

            isInstalling = true;
            const installId = newInstallId();
            const job = {
                installId,
                status: JOB_STATUS.PENDING,
                repoUrl: urlV.value,
                branchOrTag: branchV.value,
                wantActive: !!wantActive,
                reuseData,
                pluginName: nameV.value,
                phases: [],
                currentPhase: null,
                warnings: [],
                error: null,
                result: null,
                progress: null,
                progressHistory: [],
                startedAt: new Date().toISOString(),
                finishedAt: null,
                user: ctx.session && ctx.session.user ? ctx.session.user.username : null,
            };
            installJobs.set(installId, job);

            setImmediate(() => {
                runInstall(job, installConfig).catch((e) => {
                    console.error('[pluginsInstall] runInstall ha sollevato un errore non gestito:', e);
                });
            });

            ctx.body = { success: true, installId, status: job.status };
        },
    });

    routes.push({
        method: 'GET',
        path: '/plugins/install/restart-info',
        access: { requiresAuth: true, allowedRoles: [0] },
        handler: async (ctx) => {
            ctx.body = { success: true, supervisor: detectSupervisor() };
        },
    });

    // POST /api/admin/restart - termina il processo Node. Funziona solo se
    // un supervisor esterno (PM2, nodemon, systemd) lo fa ripartire; senza
    // supervisor il server si ferma. La UI mostra un avviso esplicito in
    // base al risultato di detectSupervisor().
    routes.push({
        method: 'POST',
        path: '/restart',
        access: { requiresAuth: true, allowedRoles: [0, 1] },
        handler: async (ctx) => {
            ctx.body = { success: true, message: 'Riavvio in corso...' };
            const supervisor = detectSupervisor();
            const user = ctx.session && ctx.session.user ? ctx.session.user.username : 'unknown';
            console.log(`[pluginsInstall] Restart richiesto da "${user}" (supervisor: ${supervisor.label}). Uscita tra 500ms.`);
            setTimeout(() => {
                process.exit(0);
            }, 500);
        },
    });

    routes.push({
        method: 'GET',
        path: '/plugins/install/:installId/status',
        access: { requiresAuth: true, allowedRoles: [0] },
        handler: async (ctx) => {
            const job = installJobs.get(ctx.params.installId);
            if (!job) {
                ctx.status = 404;
                ctx.body = { success: false, error: 'Job di installazione non trovato (potrebbe essere stato espulso dalla history).' };
                return;
            }
            ctx.body = { success: true, job: snapshotJob(job) };
        },
    });

    // Endpoint di discovery: il client lo interroga al caricamento della pagina
    // per decidere se mostrare il bottone dry-run. Restituisce semplicemente
    // se la feature è abilitata (debugMode >= 1).
    routes.push({
        method: 'GET',
        path: '/plugins/install/dryRunAvailable',
        access: { requiresAuth: true, allowedRoles: [0] },
        handler: async (ctx) => {
            ctx.body = { success: true, available: isDryRunEnabled() };
        },
    });

    // Avvia un dry-run: simula tutte le fasi di un'installazione (clone,
    // validate, finalize) emettendo eventi di progress realistici. Nessuna
    // scrittura su disco, nessuna chiamata a git. Gating: debugMode >= 1.
    routes.push({
        method: 'POST',
        path: '/plugins/install/dryRun',
        access: { requiresAuth: true, allowedRoles: [0] },
        handler: async (ctx) => {
            if (!isDryRunEnabled()) {
                ctx.status = 403;
                ctx.body = {
                    success: false,
                    error: 'Dry-run disponibile solo con debugMode >= 1 in ital8Config.json5.',
                };
                return;
            }
            if (isInstalling) {
                ctx.status = 409;
                ctx.body = { success: false, error: 'Un\'altra installazione di plugin è già in corso.' };
                return;
            }

            const installConfig = loadInstallConfig();
            const body = ctx.request.body || {};
            const wantActive = body.wantActive === true || body.wantActive === 1 || body.wantActive === '1';

            isInstalling = true;
            const installId = newInstallId();
            const pluginName = `dryRunPlugin${Math.floor(Math.random() * 10000)}`;
            const job = {
                installId,
                status: JOB_STATUS.PENDING,
                repoUrl: '(dry-run: nessun repo reale)',
                branchOrTag: null,
                wantActive: !!wantActive,
                pluginName,
                phases: [],
                currentPhase: null,
                warnings: [],
                error: null,
                result: null,
                progress: null,
                progressHistory: [],
                startedAt: new Date().toISOString(),
                finishedAt: null,
                user: ctx.session && ctx.session.user ? ctx.session.user.username : null,
                dryRun: true,
            };
            installJobs.set(installId, job);

            setImmediate(() => {
                try {
                    runDryRunInstall(job, installConfig);
                } catch (e) {
                    console.error('[pluginsInstall] runDryRunInstall ha sollevato un errore non gestito:', e);
                    job.status = JOB_STATUS.FAILED;
                    job.error = e.message;
                    isInstalling = false;
                }
            });

            ctx.body = {
                success: true,
                installId,
                status: job.status,
                pluginName,
                dryRun: true,
            };
        },
    });

    return routes;
}

module.exports = {
    getRoutes,
    // export interno per i test
    _validateRepoUrl: validateRepoUrl,
    _extractPluginNameFromUrl: extractPluginNameFromUrl,
    _validateBranchOrTag: validateBranchOrTag,
    _materializeConfigFile: materializeConfigFile,
    _validateClonedPlugin: validateClonedPlugin,
    _finalizePluginConfig: finalizePluginConfig,
    // Esposto per i test di integrazione: permette di esercitare il flusso
    // completo (clone → materialize → validate → finalize) contro un repo git
    // LOCALE, senza rete. La validazione dell'URL vive nell'handler della route,
    // quindi qui `git clone` accetta anche un path su disco.
    _runInstall: runInstall,
    _detectSupervisor: detectSupervisor,
    _parseGitProgressLine: parseGitProgressLine,
    _isDryRunEnabled: isDryRunEnabled,
    JOB_STATUS,
};
