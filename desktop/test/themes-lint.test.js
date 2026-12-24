'use strict';
// No hard-coded colors in the renderer: every color comes from a theme variable, so a theme recolors the whole app.
// Allow-list: the theme files themselves, the phone page (separate page, own palette) and lines marked `color-lint-allow`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const RENDERER = path.join(__dirname, '..', 'renderer');
const ALLOW_FILES = new Set(['themes-data.js', 'themes-core.js', 'theme-default.css', 'report-paper.css', path.join('companion', 'companion.css')]);
const LITERAL = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/g;
const NAMED = /(?:^|[:\s,(])(?:color|background(?:-color)?|border(?:-[a-z]+)*|outline(?:-color)?|fill|stroke)\s*:\s*(?:[^;{}]*\s)?(white|black|red|green|blue|gray|grey|yellow|orange|purple|pink|cyan|magenta|navy|silver|gold)\s*[;}]/;

function files(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'assets') files(p, out); } else if (/\.(css|js|html)$/.test(e.name)) out.push(p);
  }
  return out;
}
const strip = (t, ext) => (ext === '.css' ? t.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')) : t.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|\s)\/\/[^\n]*/g, (m, a) => (m.includes('color-lint-allow') ? m : a)));

/** Lines with a color literal (outside comments, allow-list and marked lines). */
function offenders() {
  const bad = [];
  for (const f of files(RENDERER)) {
    const rel = path.relative(RENDERER, f);
    if (ALLOW_FILES.has(rel)) continue;
    const raw = fs.readFileSync(f, 'utf8');
    const lines = strip(raw, path.extname(f)).split('\n');
    const rawLines = raw.split('\n');
    lines.forEach((l, i) => { if ((l.match(LITERAL) || NAMED.test(l)) && !/color-lint-allow/.test(rawLines[i])) bad.push(`${rel}:${i + 1}: ${rawLines[i].trim().slice(0, 100)}`); });
  }
  return bad;
}

test('no hard-coded color literal in renderer CSS, JS or HTML', () => {
  assert.deepEqual(offenders(), []);
});

test('the lint catches a literal (it can fail)', () => {
  assert.ok('a { color: #fff; }'.match(LITERAL));
  assert.ok('a { background: rgba(0, 0, 0, .5); }'.match(LITERAL));
  assert.ok(NAMED.test('a { color: white; }'));
  assert.ok(!'a { color: var(--text); }'.match(LITERAL));
});

test('every var(--token) used in the renderer CSS is a known token or a local variable', () => {
  const T = require('../renderer/themes-core');
  const known = new Set([...T.COLOR_TOKENS, 'font-display', 'font-body', 'font-mono', 'radius', 'cmp-cols', 'panel-w']); // the last two are layout sizes set by script
  const defined = new Set();
  const used = new Map();
  for (const f of files(RENDERER).filter((x) => x.endsWith('.css'))) {
    const t = fs.readFileSync(f, 'utf8');
    for (const m of t.matchAll(/(--[a-z0-9-]+)\s*:/g)) defined.add(m[1].slice(2));
    for (const m of t.matchAll(/var\(--([a-z0-9-]+)/g)) if (!used.has(m[1])) used.set(m[1], path.relative(RENDERER, f));
  }
  const unknown = [...used].filter(([k]) => !known.has(k) && !defined.has(k)).map(([k, f]) => `${k} (${f})`);
  assert.deepEqual(unknown, []);
});

test('theme-default.css is in sync with Jade Navy', () => {
  const { css } = require('../scripts/gen-theme-css');
  assert.equal(fs.readFileSync(path.join(RENDERER, 'theme-default.css'), 'utf8').replace(/\r\n/g, '\n'), css());
});
