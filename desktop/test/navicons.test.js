'use strict';
// Page icons: every page has an original line icon, every sidebar link has an icon slot and an accessible name,
// and the icon code never touches innerHTML.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const icons = require('../renderer/features/navicons.js');

const R = path.resolve(__dirname, '..', 'renderer');
const read = (p) => fs.readFileSync(path.join(R, p), 'utf8');
const HTML = read('index.html');

function allPages() {
  const base = [...(/const PAGES = \[([^\]]+)\]/.exec(read('features/pages.js'))[1].matchAll(/'(\w+)'/g))].map((m) => m[1]);
  const extra = [];
  for (const f of fs.readdirSync(path.join(R, 'features')).filter((n) => n.endsWith('.js'))) {
    for (const m of read('features/' + f).matchAll(/\bextraPages\.(\w+)\s*=/g)) extra.push(m[1]);
  }
  return [...new Set([...base, ...extra])];
}

test('every page in PAGES and extraPages has a nav icon', () => {
  const pages = allPages();
  assert.ok(pages.length >= 9, pages.join());
  for (const p of pages) {
    assert.ok(icons.NAV[p], 'no icon for page ' + p);
    assert.ok(icons.NAV[p].shapes.length > 0, p);
  }
});

test('every page link has an icon slot, a visible label and an accessible name', () => {
  const links = [...HTML.matchAll(/<button class="side-link"[^>]*>.*?<\/button>/g)].map((m) => m[0]);
  assert.equal(links.length, allPages().length);
  for (const l of links) {
    const page = /data-page="(\w+)"/.exec(l)[1];
    assert.ok(icons.NAV[page], page);
    assert.ok(l.includes('class="nav-ico" aria-hidden="true"'), page + ' has no icon slot');
    assert.ok(!l.includes('nav-mark'), page + ' still uses the old square');
    const label = /aria-label="([^"]+)"/.exec(l);
    assert.ok(label && label[1] === icons.NAV[page].name, page + ' aria-label');
    assert.ok(l.includes('title="' + label[1] + '"'), page + ' title');
    const text = /<span class="nav-label">([^<]+)<\/span>/.exec(l)[1];
    assert.ok(label[1].startsWith(text), page + ' visible label is part of the accessible name');
  }
});

test('icon geometry is original and drawn with the shared stroke style', () => {
  const src = read('features/navicons.js');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(src));
  assert.ok(src.includes("setAttribute('stroke', 'currentColor')") && src.includes("setAttribute('stroke-width', '1.5')") && src.includes("'stroke-linecap', 'round'"));
  const seen = new Set();
  for (const [page, spec] of Object.entries(icons.NAV)) {
    const key = JSON.stringify(spec.shapes);
    assert.ok(!seen.has(key), page + ' duplicates another icon');
    seen.add(key);
  }
});

test('the icon file is loaded before the shell and the CSP is unchanged', () => {
  assert.ok(HTML.indexOf('features/navicons.js') > 0 && HTML.indexOf('features/navicons.js') < HTML.indexOf('features/shell.js'));
  assert.ok(!/<svg|<use/.test(HTML), 'no inline svg or sprite in the page');
  assert.ok(/img-src 'self' data:/.test(HTML) && !/unsafe-inline/.test(HTML));
});

test('command palette entries carry the same icons', () => {
  const shell = read('features/shell.js');
  assert.ok(/icon: page/.test(shell) && /icon: 'settings'/.test(shell) && /icon: 'chat'/.test(shell));
});
