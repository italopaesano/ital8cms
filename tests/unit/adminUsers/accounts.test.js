/**
 * Deleting an account, and the races around it: what the file of the users contains at the
 * end, on a real file, when several requests arrive together.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const json5 = require('json5');

const PASSWORD = 'Zx9-montagna-Lenta';
let dir;
let accounts;

const account = (...roleIds) => ({ email: `${roleIds.join('')}@example.com`, hashPassword: 'HASH', roleIds });
const save = (users) => fs.writeFileSync(path.join(dir, 'userAccount.json5'), JSON.stringify({ schemaVersion: 1, users }));
const onDisk = () => json5.parse(fs.readFileSync(path.join(dir, 'userAccount.json5'), 'utf8'));
const by = (username) => ({ username, roleIds: onDisk().users[username].roleIds });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'accounts-'));
  jest.resetModules();
  jest.doMock('../../../core/pluginDataFolder', () => () => dir);
  accounts = require('../../../plugins/adminUsers/userManagement');
  jest.spyOn(console, 'log').mockImplementation(() => {});
  save({ capo: account(0), vice: account(0), anna: account(1), bruno: account(1, 100), carla: account(2) });
});
afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('deleteUser', () => {
  test.each([
    ['capo', 'carla'], ['capo', 'bruno'], ['capo', 'vice'], // a root deletes anybody else, roots too
    ['anna', 'carla'], ['anna', 'bruno'], // role 1 deletes whoever is not root
  ])('%s deletes %s, and nobody else', async (actor, target) => {
    const { [target]: _gone, ...others } = onDisk().users;
    expect(await accounts.deleteUser(target, by(actor))).toEqual({ success: expect.stringContaining(target) });
    expect(onDisk()).toEqual({ schemaVersion: 1, users: others });
  });

  test.each([
    ['anna', 'capo', 'Solo un utente root'],
    ['anna', 'anna', 'account con cui sei collegato'],
    ['capo', 'capo', 'account con cui sei collegato'],
    ['capo', 'nessuno', 'non esiste'],
    ['capo', '', 'non esiste'],
    ['capo', undefined, 'non esiste'],
    ['capo', '__proto__', 'non esiste'],
    ['capo', 'constructor', 'non esiste'],
    ['capo', { username: 'carla' }, 'non esiste'],
  ])('%s cannot delete %j', async (actor, target, why) => {
    const before = fs.readFileSync(path.join(dir, 'userAccount.json5'), 'utf8');
    expect(await accounts.deleteUser(target, by(actor))).toEqual({ error: expect.stringContaining(why), errorType: 'username' });
    expect(fs.readFileSync(path.join(dir, 'userAccount.json5'), 'utf8')).toBe(before);
  });

  // Each of them is allowed when it is asked: only together would they leave nobody.
  test('two roots deleting each other at the same time: one remains', async () => {
    const results = await Promise.all([accounts.deleteUser('vice', by('capo')), accounts.deleteUser('capo', by('vice'))]);
    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.find((r) => r.error).error).toContain('ultimo utente root');
    expect(Object.values(onDisk().users).filter((u) => u.roleIds.includes(0))).toHaveLength(1);
  });
});

describe('who is being edited or created while something else happens', () => {
  test('an account deleted while it was being edited does not come back', async () => {
    const [edit] = await Promise.all([
      accounts.userUsert('carla', PASSWORD, 'nuova@example.com', [2], false, [0]), // hashing takes a while...
      accounts.deleteUser('carla', by('capo')), // ...and this overtakes it
    ]);
    expect(edit).toEqual({ error: expect.stringContaining('non esiste'), errorType: 'username' });
    expect(onDisk().users).not.toHaveProperty('carla');
  });

  test('two people creating the same username: the second is told, the first keeps the account', async () => {
    const results = await Promise.all(['prima', 'seconda'].map((who) => accounts.userUsert('nuovo', PASSWORD, `${who}@example.com`, [2], true, [0])));
    expect(results.map((r) => Object.keys(r)[0]).sort()).toEqual(['error', 'success']);
    const winner = results[0].success ? 'prima' : 'seconda';
    expect(onDisk().users.nuovo.email).toBe(`${winner}@example.com`);
  });

  test('the last root cannot stop being one, not even if they ask twice', async () => {
    save({ capo: account(0), anna: account(1) });
    const results = await Promise.all([1, 2].map((role) => accounts.userUsert('capo', PASSWORD, 'c@example.com', [role], false, [0])));
    expect(results.map((r) => r.errorType)).toEqual(['roleIds', 'roleIds']);
    expect(onDisk().users.capo.roleIds).toEqual([0]);
  });

  test('without races everything goes as before', async () => {
    expect(await accounts.userUsert('nuovo', PASSWORD, 'n@example.com', [2], true, [1])).toHaveProperty('success');
    expect(await accounts.userUsert('nuovo', PASSWORD, 'altra@example.com', [3], false, [1])).toHaveProperty('success');
    expect(onDisk().users.nuovo).toMatchObject({ email: 'altra@example.com', roleIds: [3] });
    expect(await accounts.userUsert('nuovo', PASSWORD, 'n@example.com', [2], true, [1])).toMatchObject({ errorType: 'username' });
    expect(await accounts.userUsert('anna', PASSWORD, 'a@example.com', [0], false, [1])).toMatchObject({ errorType: 'roleIds' });
  });
});
