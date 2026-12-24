'use strict';
// The themed select: its rules (filter, keys, typeahead, placement) as plain functions, and static checks that it is wired in for every select.
// The real behavior in a window (open, filter, pick, change event, attributes) is driven by src/select-tour.js during `npm run smoke`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../renderer/features/select-core');

const RENDERER = path.join(__dirname, '..', 'renderer');
const read = (p) => fs.readFileSync(path.join(RENDERER, p), 'utf8');
const items = (...labels) => labels.map((l) => (typeof l === 'string' ? { label: l } : l));

test('a search box appears only for long lists', () => {
  assert.equal(C.needsSearch(8), false);
  assert.equal(C.needsSearch(9), true);
  assert.equal(C.needsSearch(0), false);
});

test('filter matches every word, in the label or the secondary text, ignoring case', () => {
  const list = items({ label: 'feat/login-form', sub: 'local' }, { label: 'main', sub: 'current' }, { label: 'origin/feat/login', sub: 'remote' }, 'fix/typo');
  assert.deepEqual(C.filterItems(list, ''), [0, 1, 2, 3]);
  assert.deepEqual(C.filterItems(list, 'LOGIN'), [0, 2]);
  assert.deepEqual(C.filterItems(list, 'feat remote'), [2]);
  assert.deepEqual(C.filterItems(list, 'current'), [1]);
  assert.deepEqual(C.filterItems(list, 'nothing'), []);
  assert.deepEqual(C.filterItems(list, '   '), [0, 1, 2, 3]);
});

test('arrow keys stop at the ends and skip disabled rows', () => {
  const list = items('a', { label: 'b', disabled: true }, 'c', 'd');
  assert.equal(C.move(list, 0, 'ArrowDown'), 2);
  assert.equal(C.move(list, 3, 'ArrowDown'), 3);
  assert.equal(C.move(list, 2, 'ArrowUp'), 0);
  assert.equal(C.move(list, 0, 'ArrowUp'), 0);
  assert.equal(C.move(list, -1, 'ArrowDown'), 0);
  assert.equal(C.move(list, -1, 'ArrowUp'), 3);
  assert.equal(C.move([], 0, 'ArrowDown'), -1);
});

test('Home, End, PageUp and PageDown jump', () => {
  const list = items(...Array.from({ length: 30 }, (_, i) => 'item ' + i));
  assert.equal(C.move(list, 12, 'Home'), 0);
  assert.equal(C.move(list, 12, 'End'), 29);
  assert.equal(C.move(list, 12, 'PageDown'), 12 + C.PAGE);
  assert.equal(C.move(list, 12, 'PageUp'), 12 - C.PAGE);
  assert.equal(C.move(list, 28, 'PageDown'), 29);
  assert.equal(C.move(list, 2, 'PageUp'), 0);
  const dis = items({ label: 'x', disabled: true }, 'y', { label: 'z', disabled: true });
  assert.equal(C.move(dis, 1, 'Home'), 1);
  assert.equal(C.move(dis, 1, 'End'), 1);
});

test('typeahead builds a word while keys are quick and starts over after a pause', () => {
  const t = C.typeahead(500);
  assert.equal(t.push('f', 1000), 'f');
  assert.equal(t.push('e', 1200), 'fe');
  assert.equal(t.push('a', 1900), 'a');
  t.reset();
  assert.equal(t.push('B', 2000), 'b');
});

test('typeahead finds the next label that starts with the word, wrapping', () => {
  const list = items('alpha', 'beta', 'bravo', 'charlie', { label: 'bolt', disabled: true });
  assert.equal(C.matchPrefix(list, 0, 'b'), 1);
  assert.equal(C.matchPrefix(list, 1, 'b'), 2); // the same letter again walks on
  assert.equal(C.matchPrefix(list, 2, 'b'), 1); // wraps; the disabled bolt is skipped
  assert.equal(C.matchPrefix(list, 0, 'br'), 2);
  assert.equal(C.matchPrefix(list, 0, 'bb'), 1);
  assert.equal(C.matchPrefix(list, 0, 'zz'), -1);
  assert.equal(C.matchPrefix(list, 0, ''), -1);
});

test('the list opens below when it fits and flips up when there is no room', () => {
  assert.deepEqual(C.place({ top: 100, bottom: 140, viewport: 800, want: 200 }), { up: false, maxHeight: 200 });
  const low = C.place({ top: 700, bottom: 740, viewport: 800, want: 400 });
  assert.equal(low.up, true);
  assert.ok(low.maxHeight <= 400 && low.maxHeight > 300);
  const tight = C.place({ top: 20, bottom: 60, viewport: 100, want: 400 });
  assert.equal(tight.up, false);
  assert.ok(tight.maxHeight >= 96, 'never smaller than a few rows');
  assert.equal(C.place({ top: 300, bottom: 340, viewport: 600, want: 100 }).up, false);
});

test('group headings come once, before the first row of each group', () => {
  const list = items({ label: 'a' }, { label: 'b', group: 'Local' }, { label: 'c', group: 'Local' }, { label: 'd', group: 'Remote' });
  assert.deepEqual(C.rows(list, [0, 1, 2, 3]), [{ item: 0 }, { heading: 'Local' }, { item: 1 }, { item: 2 }, { heading: 'Remote' }, { item: 3 }]);
  assert.deepEqual(C.rows(list, [2, 3]), [{ heading: 'Local' }, { item: 2 }, { heading: 'Remote' }, { item: 3 }]);
});

test('it is wired in: the page loads the core, the script and the styles', () => {
  const html = read('index.html');
  assert.ok(html.indexOf('features/select-core.js') !== -1 && html.indexOf('features/select-core.js') < html.indexOf('features/select.js'));
  assert.ok(html.includes('features/select.css'));
});

test('the script keeps the native select as the source of truth and sets the combobox attributes', () => {
  const js = read('features/select.js');
  for (const s of ["'role', 'combobox'", "'aria-expanded'", "'aria-activedescendant'", "'aria-controls'", "'aria-haspopup', 'listbox'", "'role', 'listbox'", "'role', 'option'", "'aria-selected'", "'aria-disabled'"]) assert.ok(js.includes(s), s);
  for (const k of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageUp', 'PageDown', 'Enter', 'Escape', 'Tab']) assert.ok(js.includes("'" + k + "'"), k);
  assert.ok(js.includes("new Event('change', { bubbles: true })") && js.includes("new Event('input', { bubbles: true })"));
  assert.ok(js.includes('NATIVE.selectedIndex.set') && js.includes("defineProperty(sel, 'value'"), 'script writes to .value still refresh the button');
  assert.ok(!/\.innerHTML|insertAdjacentHTML|outerHTML/.test(js));
  assert.ok(js.includes("data-native"), 'a select can opt out');
});

test('the styles use theme variables and respect reduced motion', () => {
  const css = read('features/select.css');
  for (const v of ['--field', '--line', '--text', '--muted', '--win', '--chip-hover', '--shadow', '--scrollbar', '--focus', '--link']) assert.ok(css.includes('var(' + v), v);
  assert.ok(css.includes('prefers-reduced-motion: no-preference'));
  assert.ok(css.includes('.jsel-native { display: none'));
  assert.ok(css.includes('overflow-y: auto'), 'the list scrolls');
});

test('every select in the renderer is a plain single-choice select, so each one is enhanced', () => {
  const dir = path.join(RENDERER, 'features');
  let n = 0;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const t = fs.readFileSync(path.join(dir, f), 'utf8');
    n += (t.match(/el\('select'|createElement\('select'|<select/g) || []).length;
    assert.ok(!/data-native|\.multiple\s*=\s*true|setAttribute\('multiple'/.test(f === 'select.js' ? '' : t), f + ' opts out of the themed select');
    assert.ok(!/createElement\('select'\)/.test(t) || f === 'select.js', f + ' builds a select outside el()');
  }
  assert.ok(n >= 30, 'found ' + n + ' selects');
});
