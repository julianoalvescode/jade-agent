'use strict';
// Studio design mode: the selector builder, what is accepted back from the page, and the injected picker source.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const S = require('../src/lib/studio');

// A tiny DOM with just what buildSelector uses, plus a querySelectorAll for the selectors it writes (#id, tag.class:nth-of-type(n), " > ").
function mk(tag, { id = '', classes = [], children = [] } = {}) {
  const e = { nodeType: 1, tagName: tag.toUpperCase(), id, classList: classes, children, parentElement: null };
  children.forEach((c) => { c.parentElement = e; });
  return e;
}
function page(rootBody) {
  const html = mk('html', { children: [rootBody] });
  const all = [];
  (function walk(n) { all.push(n); n.children.forEach(walk); }(html));
  const doc = { querySelectorAll: (sel) => all.filter((n) => matches(n, sel)) };
  all.forEach((n) => { n.ownerDocument = doc; });
  return all;
}
function compound(n, c) {
  const m = /^(#[^\s.:]+)?([a-z][a-z0-9-]*)?((?:\.[^\s.:]+)*)(?::nth-of-type\((\d+)\))?$/.exec(c.replace(/\\(.)/g, '$1'));
  if (!m) throw new Error('bad selector ' + c);
  if (m[1] && n.id !== m[1].slice(1)) return false;
  if (m[2] && n.tagName.toLowerCase() !== m[2]) return false;
  for (const cls of (m[3] || '').split('.').filter(Boolean)) if (!n.classList.includes(cls)) return false;
  if (m[4]) { const same = n.parentElement.children.filter((s) => s.tagName === n.tagName); if (same.indexOf(n) + 1 !== Number(m[4])) return false; }
  return true;
}
function matches(n, sel) {
  const parts = sel.split(' > ');
  let cur = n;
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (!cur || !compound(cur, parts[i])) return false;
    cur = cur.parentElement;
  }
  return true;
}

test('selector: an id is enough', () => {
  const target = mk('button', { id: 'save' });
  page(mk('body', { children: [mk('div', { children: [target] })] }));
  assert.equal(S.buildSelector(target), '#save');
});

test('selector: classes, then nth-of-type only when siblings look alike', () => {
  const a = mk('li', { classes: ['item'] }); const b = mk('li', { classes: ['item'] }); const c = mk('li', { classes: ['item', 'last'] });
  const ul = mk('ul', { classes: ['list'], children: [a, b, c] });
  const lone = mk('p', { classes: ['note'] });
  const all = page(mk('body', { children: [ul, lone] }));
  for (const n of [a, b, c, lone, ul]) {
    const sel = S.buildSelector(n);
    assert.deepEqual(all.filter((x) => matches(x, sel)), [n], sel);
  }
  assert.equal(S.buildSelector(lone), 'p.note');
  assert.equal(S.buildSelector(ul), 'ul.list');
  assert.match(S.buildSelector(b), /nth-of-type\(2\)/);
});

test('selector: generated class names are skipped', () => {
  const x = mk('span', { classes: ['css-1a2b3c4', 'real'] });
  page(mk('body', { children: [mk('div', { children: [x] })] }));
  assert.ok(!/css-/.test(S.buildSelector(x)));
});

test('selector: ids that start with a digit are escaped', () => {
  const y = mk('span', { id: '1st item' });
  const all = page(mk('body', { children: [mk('div', { children: [y] })] }));
  y.ownerDocument.querySelectorAll = (sel) => (sel === '#\\31 st\\ item' ? [y] : all);
  assert.equal(S.buildSelector(y), '#\\31 st\\ item');
});

test('selector: a deep element without ids gets a path that is unique', () => {
  const t = mk('em');
  const all = page(mk('body', { children: [mk('section', { children: [mk('div', { children: [mk('p', { children: [t] }), mk('p', { children: [mk('em')] })] })] })] }));
  const sel = S.buildSelector(t);
  assert.deepEqual(all.filter((x) => matches(x, sel)), [t], sel);
});

const good = () => ({ selector: 'div.card > h2', tag: 'h2', html: '<h2 class="t">Hi</h2>', styles: { color: 'rgb(0, 0, 0)', 'font-size': '24px', evil: 'x' }, rect: { x: 10.5, y: 20, width: 200, height: 40 }, vw: 800, vh: 600, shift: true });

test('sanitizer keeps known style keys only, and clamps numbers', () => {
  const p = S.sanitizePick(good());
  assert.deepEqual(Object.keys(p.styles).sort(), ['color', 'font-size']);
  assert.equal(p.shift, true);
  assert.equal(p.tag, 'h2');
  const wide = S.sanitizePick({ ...good(), rect: { x: 0, y: 0, width: 1e9, height: 5 } });
  assert.equal(wide.rect.width, 100000);
});

test('sanitizer drops junk and cleans strings', () => {
  assert.equal(S.sanitizePick(null), null);
  assert.equal(S.sanitizePick([]), null);
  assert.equal(S.sanitizePick({ ...good(), tag: 'H2<script>' }), null);
  assert.equal(S.sanitizePick({ ...good(), selector: '' }), null);
  assert.equal(S.sanitizePick({ ...good(), rect: { x: 'a', y: 0, width: 1, height: 1 } }), null);
  const p = S.sanitizePick({ ...good(), selector: 'a`b\nc', styles: { 'font-family': 'x\u0007y url(http://evil/x.png)' } });
  assert.ok(!/[`\n]/.test(p.selector));
  assert.ok(!/\u0007/.test(p.styles['font-family']) && !/evil/.test(p.styles['font-family']));
});

test('trimHtml removes scripts, handlers, svg guts and long values, and caps the length', () => {
  const html = '<div onclick="x()" data-big="' + 'a'.repeat(300) + '"><script>alert(1)</script><!-- c --><svg viewBox="0 0 1 1"><path d="M0"/></svg><p>Hi   there</p></div>';
  const t = S.trimHtml(html);
  assert.ok(!/alert|onclick|<path|<!--/.test(t), t);
  assert.ok(t.includes('<p>Hi there</p>'));
  assert.ok(t.length < 400);
  assert.ok(S.trimHtml('<p>' + 'x'.repeat(5000) + '</p>', 100).length <= 102);
});

test('cropRect clamps to the viewport and refuses tiny boxes', () => {
  assert.deepEqual(S.cropRect({ rect: { x: -5, y: 10, width: 100, height: 50 }, vw: 80, vh: 600 }), { x: 0, y: 10, width: 80, height: 50 });
  assert.equal(S.cropRect({ rect: { x: 0, y: 0, width: 2, height: 50 }, vw: 80, vh: 600 }), null);
  assert.equal(S.cropRect({ rect: { x: 900, y: 0, width: 50, height: 50 }, vw: 800, vh: 600 }), null);
});

test('formatPick writes the selector, html and styles', () => {
  const t = S.formatPick(S.sanitizePick(good()), 'http://localhost:3000/');
  assert.match(t, /Element `div\.card > h2` \(200 x 40 px\) on http:\/\/localhost:3000\//);
  assert.match(t, /```html\n<h2 class="t">Hi<\/h2>\n```/);
  assert.match(t, /color: rgb\(0, 0, 0\); font-size: 24px/);
});

test('the picker source is valid JavaScript, self-contained, and only talks through its own queue', () => {
  const src = S.pickerSource();
  assert.doesNotThrow(() => new vm.Script(src));
  assert.ok(src.includes('function buildSelector'));
  assert.ok(!/fetch\(|XMLHttpRequest|WebSocket|require\(|postMessage|eval\(/.test(src));
  for (const k of ['drain', 'hide', 'show', 'stop']) assert.ok(src.includes(k + ':'), k);
});
