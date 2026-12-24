// Questo file segue lo standard del progetto ital8cms
'use strict';

/**
 * Test per plugins/adminUsers/userManagement.js — creazione e aggiornamento utenti.
 *
 * PERCHÉ
 * ------
 * `userUsert()` è il punto in cui nascono gli account: decide quali username sono
 * ammessi, quali email, e come viene hashata la password. Era a **0% di funzioni**
 * — mai invocata da nessun test — pur essendo la porta d'ingresso dell'unico
 * sistema di identità del CMS.
 *
 * ISOLAMENTO — LEGGERE PRIMA DI AGGIUNGERE CASI
 * --------------------------------------------
 * Il modulo scrive su `/data/adminUsers/userAccount.json5`, cioè il file VERO
 * degli account: `usersFilePath` è cablato su `__dirname`. Questi test esercitano
 * quindi **soltanto** i rami che ritornano PRIMA di qualunque scrittura.
 *
 * L'ordine dentro `userUsert()` lo consente: tutte le validazioni precedono sia
 * `bcryptjs.hash()` sia `loadJson5(usersFilePath)`. Un solo caso arriva a LEGGERE
 * il file (utente inesistente con `isNewUser: false`) e ritorna comunque prima di
 * scrivere.
 *
 * La promessa non è affidata alla lettura del codice: un `afterAll` confronta
 * l'hash dei due file di dati con quello fotografato all'inizio. Se un caso
 * futuro scrivesse davvero, il test lo dice invece di lasciare il repository
 * sporco. Coprire i rami che scrivono richiede di rendere il path iniettabile,
 * come già fatto per `pluginSys` (`pluginsRootPath`) e `themeSys`
 * (`themesRootPath`) — vedi TODO.md §5.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/**
 * Password che supera la policy condivisa (`core/passwordPolicy.js`).
 *
 * I fixture usavano la stringa `'password'`, che dalla v3.48.0 è **rifiutata**:
 * `userUsert` non controllava NULLA sulla password — ed è il punto che crea
 * l'utente più privilegiato del sistema, incluso il primo root — mentre il
 * wizard pretendeva 8 caratteri con maiuscola, minuscola e cifra e il profilo
 * utente 6. Tre regole per la stessa cosa (REVIEW.md → C4), ora una.
 *
 * Qui serve una password *valida*, perché l'oggetto di questi test è lo
 * username: l'ordine dentro `userUsert` mette tutte le validazioni di forma
 * prima dei controlli di stato, quindi una password non conforme mascherebbe
 * l'errore che si vuole osservare.
 */
const PASSWORD_VALIDA = 'Zx9-montagna-Lenta';

const { userUsert } = require('../../userManagement');

// Where the accounts of whoever runs the tests really are.
const DATA_DIR = require('../../../../core/pluginDataFolder')(path.join(__dirname, '..', '..'));
const DATA_FILES = [
  path.join(DATA_DIR, 'userAccount.json5'),
  path.join(DATA_DIR, 'userRole.json5'),
];

const digest = (file) => (fs.existsSync(file)
  ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  : 'ASSENTE');

let dataDigests = null;

beforeAll(() => {
  dataDigests = DATA_FILES.map(digest);
});

afterAll(() => {
  // Rete di sicurezza sull'isolamento: nessuno di questi test deve aver toccato
  // i file di dati reali del plugin.
  DATA_FILES.forEach((file, i) => {
    expect({ file: path.basename(file), digest: digest(file) })
      .toEqual({ file: path.basename(file), digest: dataDigests[i] });
  });
});

/** Argomenti validi, da cui ogni caso devia per un campo solo. */
const validArgs = () => ['nuovoUtente', 'password-lunga-abbastanza', 'nuovo@example.com', [2]];

describe('userUsert() — argomenti obbligatori', () => {
  test.each([
    ['username', 0],
    [PASSWORD_VALIDA, 1],
    ['email', 2],
    ['roleIds', 3],
  ])('%s mancante → errore con errorType "all"', async (_campo, index) => {
    const args = validArgs();
    args[index] = undefined;

    const res = await userUsert(...args);
    expect(res.error).toBeDefined();
    expect(res.errorType).toBe('all');
    expect(res.success).toBeUndefined();
  });

  test('stringa vuota conta come mancante (non come valore valido)', async () => {
    const res = await userUsert('', PASSWORD_VALIDA, 'a@b.co', [2]);
    expect(res.errorType).toBe('all');
  });
});

describe('userUsert() — roleIds', () => {
  test('roleIds non array → rifiutato', async () => {
    // Un numero singolo è l'errore naturale di chi non conosce il modello
    // multi-ruolo: deve essere respinto, non interpretato.
    const res = await userUsert('utente', PASSWORD_VALIDA, 'a@b.co', 2);
    expect(res.errorType).toBe('roleIds');
  });

  test('roleIds stringa → rifiutato', async () => {
    const res = await userUsert('utente', PASSWORD_VALIDA, 'a@b.co', '2');
    expect(res.errorType).toBe('roleIds');
  });
});

describe('userUsert() — regole sullo username', () => {
  // Lo username diventa una CHIAVE dentro userAccount.json5: i vincoli non sono
  // estetici, tengono insieme il formato del file.
  test.each([
    ['con spazio in mezzo', 'utente rotto'],
    ['con spazio iniziale', ' utente'],
    ['con spazio finale', 'utente '],
  ])('%s → rifiutato', async (_caso, username) => {
    const res = await userUsert(username, PASSWORD_VALIDA, 'a@b.co', [2]);
    expect(res.errorType).toBe('username');
  });

  test.each([
    ['punto',          'ut.ente'],
    ['chiocciola',     'ut@ente'],
    ['slash',          'ut/ente'],
    ['accento',        'utentè'],
    ['parentesi',      'utente(1)'],
    ['virgolette',     'ut"ente'],
  ])('carattere non ammesso (%s) → rifiutato', async (_caso, username) => {
    const res = await userUsert(username, PASSWORD_VALIDA, 'a@b.co', [2]);
    expect(res.errorType).toBe('username');
  });

  test('meno di 3 caratteri → rifiutato', async () => {
    const res = await userUsert('ab', PASSWORD_VALIDA, 'a@b.co', [2]);
    expect(res.errorType).toBe('username');
    expect(res.error).toMatch(/3/);
  });

  test('underscore e trattino sono ammessi (non devono essere respinti)', async () => {
    // Caso a specchio: verifica che la regex non sia più stretta di quanto dichiara.
    // Si ferma comunque prima di scrivere, perché l'email qui è invalida.
    const res = await userUsert('utente_con-trattino', PASSWORD_VALIDA, 'email-non-valida', [2]);
    expect(res.errorType).toBe('email');   // superato il controllo sullo username
  });
});

describe('userUsert() — formato dell\'email', () => {
  test.each([
    ['senza chiocciola',     'utente.example.com'],
    ['senza dominio',        'utente@'],
    ['senza parte locale',   '@example.com'],
    ['senza TLD',            'utente@example'],
    ['con spazio',           'ut ente@example.com'],
    ['solo spazi',           '   '],
  ])('%s → rifiutata', async (_caso, email) => {
    const res = await userUsert('utenteValido', PASSWORD_VALIDA, email, [2]);
    expect(res.errorType).toBe('email');
  });
});

describe('userUsert() — aggiornamento di un utente inesistente', () => {
  test('isNewUser: false su username assente → errore, senza scrivere', async () => {
    // Unico caso che arriva a LEGGERE userAccount.json5. Ritorna prima della
    // scrittura, e l'afterAll verifica che il file sia rimasto intatto.
    const res = await userUsert('utenteCheNonEsisteDavvero', PASSWORD_VALIDA, 'x@y.co', [2], false);
    expect(res.errorType).toBe('username');
    expect(res.error).toMatch(/non esiste/);
  });
});

describe('userUsert() — solo un root tocca i root', () => {
  // Before this check a role-1 user could create a root, promote itself, or change
  // the root's password and log in as root (measured on a running instance).
  const accounts = () => ({
    users: {
      capo: { email: 'capo@example.com', hashPassword: 'HASH-CAPO', roleIds: [0] },
      admin1: { email: 'admin1@example.com', hashPassword: 'HASH-ADMIN', roleIds: [1] },
    },
  });

  /** Runs userUsert on in-memory accounts: the real data file is never touched. */
  async function runOn(store, ...args) {
    let isolated;
    jest.isolateModules(() => {
      jest.doMock('../../../../core/loadJson5', () => () => JSON.parse(JSON.stringify(store)));
      jest.doMock('../../../../core/json5UpdateQueue', () => ({
        updateJson5Serialized: async (_file, mutator) => {
          const next = mutator(JSON.parse(JSON.stringify(store)));
          if (next) store.users = next.users;
          return next;
        },
      }));
      isolated = require('../../userManagement');
    });
    jest.dontMock('../../../../core/loadJson5');
    jest.dontMock('../../../../core/json5UpdateQueue');
    return isolated.userUsert(...args);
  }

  const ROOT = [0];
  const ADMIN = [1];
  const P = PASSWORD_VALIDA;

  test.each([
    ['crea un root', ['nuovo', P, 'n@example.com', [0], true, ADMIN]],
    ['crea un root, id come stringa', ['nuovo', P, 'n@example.com', ['0', 1], true, ADMIN]],
    ['promuove sé stesso', ['admin1', P, 'admin1@example.com', [0, 1], false, ADMIN]],
    ['cambia la password del root', ['capo', P, 'capo@example.com', [0], false, ADMIN]],
    ['degrada il root', ['capo', P, 'capo@example.com', [1], false, ADMIN]],
    ['crea un root senza dire chi è', ['nuovo', P, 'n@example.com', [0]]],
  ])('un admin (ruolo 1) che %s → rifiutato, nulla viene scritto', async (_caso, args) => {
    const store = accounts();
    const res = await runOn(store, ...args);
    expect(res).toEqual({ error: expect.stringMatching(/Solo un utente root/), errorType: 'roleIds' });
    expect(store).toEqual(accounts());
  });

  test('un admin continua a gestire gli utenti non root', async () => {
    const store = accounts();
    expect(await runOn(store, 'editor1', P, 'e@example.com', [2], true, ADMIN)).toHaveProperty('success');
    expect(store.users.editor1.roleIds).toEqual([2]);
  });

  test('un root può promuovere un altro utente', async () => {
    const store = accounts();
    expect(await runOn(store, 'admin1', P, 'admin1@example.com', [0, 1], false, ROOT)).toHaveProperty('success');
    expect(store.users.admin1.roleIds).toEqual([0, 1]);
  });

  test('l\'ultimo root non può perdere il ruolo; se ce n\'è un altro, sì', async () => {
    const store = accounts();
    const args = ['capo', P, 'capo@example.com', [1], false, ROOT];
    expect((await runOn(store, ...args)).error).toMatch(/ultimo utente root/);
    expect(store).toEqual(accounts());

    store.users.admin1.roleIds = [0];
    expect(await runOn(store, ...args)).toHaveProperty('success');
    expect(store.users.capo.roleIds).toEqual([1]);
  });
});
