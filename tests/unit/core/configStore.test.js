/**
 * core/configStore — read and change the configuration of a plugin through its owner.
 *
 * What must hold: a rejected value never reaches the disk, a saved one is always
 * backed up and in force, and two saves never interleave.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const createConfigStore = require('../../../core/configStore');

let folder;
let store;
let calls;

const file = (name) => path.join(folder, name);
const text = (name) => fs.readFileSync(file(name), 'utf8');
const backups = () => (fs.existsSync(file('backups')) ? fs.readdirSync(file('backups')).sort() : []);

const RULES = '// intestazione\n{ "schemaVersion": 1, "rules": ["a"] }\n';
const CONFIG = '{\n  "active": 1, // attivo\n  "custom": {\n    // commento interno\n    "limit": 5,\n  },\n}\n';

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ital8-configStore-'));
  fs.writeFileSync(file('rules.json5'), RULES);
  fs.writeFileSync(file('pluginConfig.json5'), CONFIG);
  calls = [];
  store = createConfigStore({
    getFolder: () => folder,
    entries: {
      rules: {
        file: 'rules.json5',
        validate: (v) => (Array.isArray(v.rules) ? { valid: true, errors: [], warnings: ['w'] } : { valid: false, errors: ['rules mancante'], warnings: [] }),
        afterSave: () => { calls.push(`rules:${text('rules.json5').length}`); return 7; },
      },
      config: {
        file: 'pluginConfig.json5',
        key: 'custom',
        validate: (v) => (v.limit > 0 ? { valid: true, errors: [], warnings: [] } : { valid: false, errors: ['limit'], warnings: [] }),
        afterSave: async () => { calls.push('config'); },
      },
    },
  });
});

afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

describe('read', () => {
  test('a whole file: text, value and mtime', () => {
    expect(store.read('rules')).toMatchObject({ ok: true, content: RULES, data: { rules: ['a'] }, mtime: expect.any(String) });
  });

  test('a key: only that key', () => {
    expect(store.read('config')).toMatchObject({ ok: true, data: { limit: 5 }, content: '{\n  "limit": 5\n}' });
  });

  test('a file that does not parse is still readable as text, and says where it is broken', () => {
    fs.writeFileSync(file('rules.json5'), '{\n  rotto');
    expect(store.read('rules')).toMatchObject({ ok: true, content: '{\n  rotto', data: undefined, error: expect.stringMatching(/^rules\.json5: .*2:\d+/) });
  });

  test('a missing file is an answer, not an exception', () => {
    fs.unlinkSync(file('rules.json5'));
    expect(store.read('rules')).toMatchObject({ ok: false, content: '' });
  });

  test('a key of a file that does not parse cannot be read', () => {
    fs.writeFileSync(file('pluginConfig.json5'), '{ rotto');
    expect(store.read('config')).toMatchObject({ ok: false, content: '', error: expect.stringMatching(/^pluginConfig\.json5: .*1:\d+/) });
  });

  test('a key that is not there reads as empty', () => {
    fs.writeFileSync(file('pluginConfig.json5'), '{ "active": 1 }');
    expect(store.read('config')).toMatchObject({ ok: true, content: '{}', data: undefined });
  });

  test('an unknown name throws and lists the known ones', () => {
    expect(() => store.read('altro')).toThrow(/rules, config/);
  });
});

describe('save — what is refused never reaches the disk', () => {
  test.each([
    ['syntax', '{ rotto', 'syntax'],
    ['validator', '{ "x": 1 }', 'invalid'],
    ['not a string', { rules: [] }, 'syntax'],
  ])('%s', async (_label, payload, status) => {
    expect(await store.save('rules', payload)).toMatchObject({ ok: false, status });
    expect(text('rules.json5')).toBe(RULES);
    expect(backups()).toEqual([]);
    expect(calls).toEqual([]);
  });

  test('the file changed since it was read', async () => {
    const { mtime } = store.read('rules');
    fs.writeFileSync(file('rules.json5'), '{ "rules": ["di un altro"] }');
    fs.utimesSync(file('rules.json5'), new Date(), new Date(Date.now() + 5000));
    const res = await store.save('rules', '{ "rules": [] }', { knownMtime: mtime });
    expect(res).toMatchObject({ ok: false, status: 'conflict', knownMtime: mtime });
    expect(text('rules.json5')).toContain('di un altro');
  });

  test('without knownMtime there is no conflict check', async () => {
    expect((await store.save('rules', '{ "rules": [] }')).ok).toBe(true);
  });
});

describe('save — what is accepted', () => {
  test('a whole file is written as it is, backed up, then reloaded', async () => {
    const next = '// mio commento\n{ "rules": ["b"], }\n';
    const res = await store.save('rules', next);
    expect(res).toMatchObject({ ok: true, status: 'saved', warnings: ['w'], reloaded: 7, backupError: null });
    expect(text('rules.json5')).toBe(next);
    expect(backups()).toHaveLength(1);
    expect(fs.readFileSync(path.join(folder, 'backups', backups()[0]), 'utf8')).toBe(RULES);
    // The reload ran AFTER the write: it saw the new text.
    expect(calls).toEqual([`rules:${next.length}`]);
  });

  test.each([['text', '{ "limit": 9 }'], ['value', { limit: 9 }]])('a key given as %s: the rest of the file stays', async (_label, payload) => {
    expect((await store.save('config', payload)).ok).toBe(true);
    expect(text('pluginConfig.json5')).toBe(CONFIG.replace('"limit": 5', '"limit": 9'));
    expect(calls).toEqual(['config']);
  });

  test('a comment that could not be kept is told to the page, once', async () => {
    fs.writeFileSync(file('pluginConfig.json5'), '{\n  "custom": {\n    "list": [\n      1, // perché uno\n      2,\n    ],\n  },\n}\n');
    const answer = (result, extra) => { const ctx = {}; createConfigStore.sendSaveResult(ctx, result, extra); return ctx.body; };
    const result = await store.save('config', '{ "limit": 1, "list": [1, 2, 3] }');
    expect(result.ok).toBe(true);
    expect(answer(result).warnings).toEqual([expect.stringContaining('perché uno')]);
    // The page that shows them by itself does not get them twice.
    expect(answer(result, { droppedComments: result.droppedComments }).warnings).toEqual([]);
  });

  test('old copies are pruned, per file', async () => {
    for (let i = 0; i < 4; i += 1) {
      await store.save('rules', `{ "rules": [${i}] }`, { maxBackups: 2 });
      await new Promise((resolve) => { setTimeout(resolve, 3); });
    }
    await store.save('config', { limit: 1 }, { maxBackups: 2 });
    expect(store.listBackups('rules')).toHaveLength(2);
    expect(store.listBackups('config')).toHaveLength(1);
  });

  test('a backup that fails does not stop the save, and is declared', async () => {
    fs.writeFileSync(file('backups'), 'a file where the folder should be');
    const res = await store.save('rules', '{ "rules": [] }');
    expect(res.ok).toBe(true);
    expect(res.backupError).toEqual(expect.any(String));
  });

  test('a file that cannot be written is reported, not thrown', async () => {
    fs.rmSync(folder, { recursive: true });
    expect(await store.save('rules', '{ "rules": [] }')).toMatchObject({ ok: false, status: 'write-failed' });
    expect(await store.save('config', { limit: 1 })).toMatchObject({ ok: false, status: 'write-failed' });
    expect(calls).toEqual([]);
  });

  test('a failed write leaves the previous file and no temporary one', async () => {
    const rename = jest.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('ENOSPC'); });
    const res = await store.save('rules', '{ "rules": [] }');
    rename.mockRestore();
    expect(res).toMatchObject({ ok: false, status: 'write-failed', error: expect.stringContaining('ENOSPC') });
    expect(text('rules.json5')).toBe(RULES);
    expect(fs.readdirSync(folder).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  test.each([[undefined], [0], [-3], ['x']])('maxBackups %p falls back to ten', async (maxBackups) => {
    fs.mkdirSync(file('backups'));
    for (let i = 10; i < 25; i += 1) fs.writeFileSync(file(`backups/rules.json5.2026-01-${i}T00-00-00-000Z.bak`), '');
    await store.save('rules', '{ "rules": [] }', { maxBackups });
    expect(store.listBackups('rules')).toHaveLength(10);
  });

  test('copies are listed newest first, foreign files ignored', async () => {
    fs.mkdirSync(file('backups'));
    for (const name of ['rules.json5.2026-01-01T00-00-00-000Z.bak', 'rules.json5.2026-01-02T00-00-00-000Z.bak', 'note.txt', 'altro.json5.2026-01-03.bak']) {
      fs.writeFileSync(file(`backups/${name}`), 'xx');
    }
    expect(store.listBackups('rules')).toEqual([
      { file: 'rules.json5.2026-01-02T00-00-00-000Z.bak', size: 2, mtime: expect.any(String) },
      { file: 'rules.json5.2026-01-01T00-00-00-000Z.bak', size: 2, mtime: expect.any(String) },
    ]);
  });

  test('a file that was missing is created, without a copy', async () => {
    fs.unlinkSync(file('rules.json5'));
    expect((await store.save('rules', '{ "rules": [] }')).ok).toBe(true);
    expect(store.listBackups('rules')).toEqual([]);
  });

  // The panel said « write failed » while the file had already changed: the site met at the
  // next start a configuration that nobody believed to have saved.
  test.each([['rules', '{ "rules": [], "stop": true }'], ['config', { limit: 9, stop: true }]])('what cannot be applied is not saved either: file and behaviour of before (%s)', async (name, wanted) => {
    let inForce = 'the old one';
    const apply = () => {
      inForce = text('rules.json5') + text('pluginConfig.json5');
      if (inForce.includes('stop')) throw new Error('boom');
    };
    const valid = () => ({ valid: true, errors: [], warnings: [] });
    const strict = createConfigStore({ getFolder: () => folder, entries: {
      rules: { file: 'rules.json5', validate: valid, afterSave: apply },
      config: { file: 'pluginConfig.json5', key: 'custom', validate: valid, afterSave: apply },
    } });
    expect(await strict.save(name, wanted)).toMatchObject({ ok: false, status: 'not-applied', error: expect.stringContaining('boom') });
    expect([text('rules.json5'), text('pluginConfig.json5'), inForce]).toEqual([RULES, CONFIG, RULES + CONFIG]);
  });

  test('a file that was missing, and cannot be applied, is missing again', async () => {
    fs.unlinkSync(file('rules.json5'));
    const strict = createConfigStore({ getFolder: () => folder, entries: { rules: { file: 'rules.json5', validate: () => ({ valid: true }), afterSave: () => { throw new Error('boom'); } } } });
    expect((await strict.save('rules', '{}')).status).toBe('not-applied');
    expect(fs.existsSync(file('rules.json5'))).toBe(false);
  });

  test('if the file of before cannot be put back, it says that the new one is there', async () => {
    const strict = createConfigStore({ getFolder: () => folder, entries: { rules: { file: 'rules.json5', validate: () => ({ valid: true }), afterSave: () => {
      jest.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('EROFS'); });
      throw new Error('boom');
    } } } });
    const res = await strict.save('rules', '{}');
    jest.restoreAllMocks();
    expect(res).toMatchObject({ status: 'write-failed', error: expect.stringMatching(/è stato scritto.*boom.*EROFS/) });
  });

  test('who changes a part gives a function, and loses nothing of what was saved in between', async () => {
    const add = (key) => store.save('config', (current) => ({ ...current, [key]: 1 }));
    await Promise.all([add('a'), add('b'), add('c')]);
    expect(store.read('config').data).toEqual({ limit: 5, a: 1, b: 1, c: 1 });
    fs.writeFileSync(file('pluginConfig.json5'), '{ rotto');
    expect(await add('d')).toMatchObject({ ok: false, error: expect.stringContaining('pluginConfig.json5') });
  });

  test('a page can save twice: the answer carries the mtime for the next one', async () => {
    const answer = async (content, knownMtime) => { const ctx = {}; createConfigStore.sendSaveResult(ctx, await store.save('config', content, { knownMtime })); return ctx; };
    const first = await answer({ limit: 1 }, store.read('config').mtime);
    await new Promise((r) => { setTimeout(r, 10); });
    const second = await answer({ limit: 2 }, first.body.mtime);
    expect(second.body).toMatchObject({ success: true });
    await new Promise((r) => { setTimeout(r, 10); });
    fs.writeFileSync(file('pluginConfig.json5'), CONFIG); // somebody else
    expect((await answer({ limit: 3 }, second.body.mtime)).status).toBe(409);
  });

  test('what could not be read has no content, and what is broken has both', () => {
    const answer = (name) => { const ctx = {}; createConfigStore.sendReadResult(ctx, store.read(name), { enabled: true }); return ctx; };
    expect(answer('rules')).toEqual({ body: { enabled: true, content: RULES, mtime: expect.any(String) } });
    fs.writeFileSync(file('rules.json5'), '{ rotto');
    expect(answer('rules').body).toMatchObject({ content: '{ rotto', error: expect.stringContaining('rules.json5') });
    fs.unlinkSync(file('rules.json5'));
    expect(answer('rules')).toEqual({ status: 500, body: { enabled: true, error: expect.stringContaining('ENOENT') } });
  });

  test('concurrent saves are queued', async () => {
    const order = [];
    const slow = createConfigStore({
      getFolder: () => folder,
      entries: { rules: { file: 'rules.json5', validate: () => ({ valid: true, errors: [], warnings: [] }),
        afterSave: async () => { const seen = text('rules.json5'); await new Promise((r) => { setTimeout(r, 15); }); order.push([seen, text('rules.json5')]); } } },
    });
    await Promise.all(['{"n":1}', '{"n":2}', '{"n":3}'].map((t) => slow.save('rules', t)));
    expect(order).toEqual([['{"n":1}', '{"n":1}'], ['{"n":2}', '{"n":2}'], ['{"n":3}', '{"n":3}']]);
  });
});
