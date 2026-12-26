/**
 * What happens to the pages when the navbar file changes, breaks or disappears, with real
 * files. And whatever a person can write in one: no page may break because of its menu.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const navbarRenderer = require('../../lib/navbarRenderer');

let dir;
let file;
let cache;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'navbar-'));
  file = path.join(dir, 'navbar.main.json5');
  cache = new Map();
  for (const method of ['log', 'warn', 'error']) jest.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const menu = (label) => `{ settings: { id: 'x' }, sections: { left: [ { label: '${label}', href: '/' } ] } }`;
/** As the panel saves: a new file that takes the place of the old one. */
const save = (content) => { fs.writeFileSync(`${file}.tmp`, content); fs.renameSync(`${file}.tmp`, file); };
const draw = (href = 'http://localhost/') => navbarRenderer.render({ name: 'main' }, { filePath: path.join(dir, 'page.ejs'), href, ctx: {} }, false, cache);

describe('in production', () => {
  test('a saved menu is on the site at the next page', () => {
    save(menu('VECCHIA'));
    expect(draw()).toContain('VECCHIA');
    save(menu('NUOVA!!')); // same length, same instant
    expect(draw()).toContain('NUOVA!!');
    fs.writeFileSync(file, menu('scritta a mano, sul posto'));
    expect(draw()).toContain('scritta a mano');
  });

  test('if it did not change, it is not read again', () => {
    save(menu('A'));
    draw();
    const read = jest.spyOn(fs, 'readFileSync');
    for (let i = 0; i < 20; i += 1) draw();
    expect(read).not.toHaveBeenCalled();
  });

  test('a file that breaks does not take the menu away, and is told once', () => {
    save(menu('BUONA'));
    draw();
    save('{ settings: ');
    for (let i = 0; i < 5; i += 1) expect(draw()).toContain('BUONA');
    expect(console.error).toHaveBeenCalledTimes(1);
    save(menu('RIPARATA'));
    expect(draw()).toContain('RIPARATA');
  });

  test('broken since the beginning, or gone: no menu, no error', () => {
    save('{');
    expect([draw(), draw()]).toEqual(['', '']);
    save(menu('A'));
    draw();
    fs.unlinkSync(file);
    expect(draw()).toBe('');
    save(menu('TORNATA'));
    expect(draw()).toContain('TORNATA');
  });
});

test('the current page is recognised also when its address has accents', () => {
  save("{ settings: {}, sections: { left: [ { label: 'P', href: '/perché no' } ] } }");
  expect(draw('http://localhost/perch%C3%A9%20no')).toContain('nav-link active');
  expect(draw('http://localhost/altro')).not.toContain('nav-link active');
});

describe('whatever is in the file, a menu comes out', () => {
  // Every kind of value in every place where the renderer looks for something.
  const STRANGE = [null, undefined, 0, 1, true, '', 'testo', [], [null], {}, { items: null }, { length: 3 }, [[1]]];
  const PLACES = {
    'the whole file': (v) => v,
    settings: (v) => ({ settings: v, sections: { left: [{ label: 'OK', href: '/' }] } }),
    sections: (v) => ({ settings: {}, sections: v }),
    'sections.left': (v) => ({ settings: {}, sections: { left: v } }),
    'an item': (v) => ({ settings: {}, sections: { left: [v, { label: 'OK', href: '/' }] } }),
    'the items of a dropdown': (v) => ({ settings: {}, sections: { right: [{ type: 'dropdown', label: 'D', items: v }, { label: 'OK', href: '/' }] } }),
    'an item of a dropdown': (v) => ({ settings: {}, sections: { left: [{ type: 'dropdown', label: 'D', items: [v, { label: 'OK', href: '/' }] }] } }),
    ...Object.fromEntries(['type', 'label', 'href', 'icon', 'target', 'showWhen', 'requiresAuth', 'allowedRoles', 'items'].map((field) => [`${field} of an item`,
      (v) => ({ settings: {}, sections: { left: [{ label: 'X', href: '/', requiresAuth: true, [field]: v }, { type: 'dropdown', label: 'D', items: [{ label: 'Y', href: '/y', requiresAuth: true, [field]: v }] }, { label: 'OK', href: '/' }] } })])),
    ...Object.fromEntries(['type', 'colorScheme', 'bgClass', 'expandAt', 'containerClass', 'autoActive', 'offcanvasAlways', 'position', 'id'].map((field) => [`settings.${field}`,
      (v) => ({ settings: { [field]: v }, sections: { left: [{ label: 'OK', href: '/' }] } })])),
  };
  const session = { authenticated: true, user: { roleIds: [0] } };

  test.each(Object.entries(PLACES))('strange values as %s', (_place, build) => {
    for (const type of ['horizontal', 'vertical', 'offcanvas']) {
      for (const value of STRANGE) {
        const config = build(value);
        cache.set(file, { version: 'x', config });
        jest.spyOn(fs, 'statSync').mockReturnValue({ mtimeMs: 1, size: 1, ino: 1 });
        cache.set(file, { version: '1-1-1', config });
        const html = navbarRenderer.render({ name: 'main', settingsOverrides: { type } }, { filePath: path.join(dir, 'p.ejs'), href: 'http://localhost/', ctx: { session } }, false, cache);
        fs.statSync.mockRestore();
        // The healthy item next to the strange one is still there.
        if (JSON.stringify(config || null).includes('OK')) expect([value, type, html.includes('>OK</a>')]).toEqual([value, type, true]);
      }
    }
  });
});
