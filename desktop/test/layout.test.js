'use strict';
// Layout regression checks that need no browser: the sidebar budget (fixed heights must leave the sessions list real room),
// no fixed container heights on text blocks, the composer limits, visible keyboard focus, the pinned-pages logic and the
// halftone banner wiring. The live check (overlaps, clipped text, contrast at 1264x781, 1440x900, 1920x1080) is `npm run polish`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const nav = require('../renderer/features/sidenav.js');

const R = path.resolve(__dirname, '..', 'renderer');
const read = (p) => fs.readFileSync(path.join(R, p), 'utf8');
const cssFiles = [path.join(R, 'styles.css'), ...fs.readdirSync(path.join(R, 'features')).filter((f) => f.endsWith('.css')).map((f) => path.join(R, 'features', f))];
const POLISH = read('features/polish.css');
const HTML = read('index.html');

/** Flat list of { sel, body } for the top-level rules of a css text (at-rule bodies are descended into). */
function rules(css) {
  const out = [];
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const walk = (s) => {
    const re = /([^{}]+)\{([^{}]*)\}/g; let m;
    while ((m = re.exec(s))) out.push({ sel: m[1].trim(), body: m[2] });
    // @media / @container wrappers: their inner rules are matched above because the regex skips the wrapper's own opening brace
  };
  walk(clean);
  return out;
}
const px = (body, prop) => { const m = new RegExp('(?:^|[;\\s])' + prop + '\\s*:\\s*(\\d+)px').exec(body); return m ? Number(m[1]) : null; };
const all = cssFiles.flatMap((f) => rules(fs.readFileSync(f, 'utf8')).map((r) => ({ ...r, file: path.basename(f) })));
/** First value in polish.css when it sets one (media overrides come later and are not the default), else the last one anywhere. */
const last = (sel, prop) => { let v = null; const mine = all.filter((r) => r.file === 'polish.css' && r.sel.split(',').map((s) => s.trim()).includes(sel)).map((r) => px(r.body, prop)).filter((x) => x !== null); if (mine.length) return mine[0]; all.filter((r) => r.sel.split(',').map((s) => s.trim()).includes(sel)).forEach((r) => { const x = px(r.body, prop); if (x !== null) v = x; }); return v; };

test('sidebar fixed heights leave at least 240 px for the sessions list at 781 px of window height', () => {
  const pad = 16 * 2, gaps = 12 * 4;
  const brand = 56;
  const actions = last('.side-actions .btn', 'min-height');
  const project = last('.side .project', 'min-height');
  const searchRow = last('.side .sx-search', 'min-height');
  const linkH = last('.side nav.side-nav .side-link', 'min-height');
  const rows = Math.ceil((nav.DEFAULT_PINS.length + 2) / 2); // pinned + More + Settings, two columns
  assert.equal(actions, 40); assert.equal(project, 40); assert.equal(searchRow, 32); assert.equal(linkH, 32);
  const fixed = pad + gaps + brand + actions + project + 24 /* label */ + 8 + searchRow + 8 /* nav padding */ + rows * linkH + (rows - 1) * 2;
  assert.ok(781 - fixed >= 240, `only ${781 - fixed}px left for the sessions list`);
});

test('the sessions block owns the leftover space and the sidebar never scrolls as a whole', () => {
  const grow = all.find((r) => r.file === 'polish.css' && r.sel === '.side .side-grow');
  assert.ok(grow && /minmax\(0, 1fr\)/.test(grow.body) && /min-height:\s*0/.test(grow.body));
  const side = all.find((r) => r.file === 'polish.css' && r.sel === '.side');
  assert.ok(/overflow:\s*hidden/.test(side.body));
  const list = all.find((r) => r.file === 'polish.css' && r.sel.includes('.side .side-grow > .history'));
  assert.ok(list && /overflow-y:\s*auto/.test(list.body));
});

test('the Full text switch sits beside the search box, not over the page links', () => {
  const grow = all.find((r) => r.file === 'polish.css' && r.sel === '.side .side-grow');
  assert.ok(/grid-template-columns:\s*minmax\(0, 1fr\) auto/.test(grow.body));
  const tog = all.find((r) => r.file === 'polish.css' && r.sel === '.side .rcl-toggle');
  assert.ok(tog && !/position:\s*(absolute|fixed)/.test(tog.body));
  assert.equal(last('.side .rcl-toggle', 'height'), 32);
});

test('no fixed height on a block that holds text (only controls, icons and art may have one)', () => {
  const ok = /(icon|btn|ico|dot|thumb|avatar|art|face|spin|badge|bell|toggle|check|swatch|chip|input|search|kbd|tab|close|star|more|pin|caret|bar|line|handle|resizer|sep|gap|mic|menu-ico|nav|stat|bubble-dot|rail|tree|row-ico|glyph|logo|mark)/i;
  const bad = [];
  for (const r of all) {
    if (!/\b(side|composer|history|sx-|rcl-|project|pr-|ws-side)/.test(r.sel)) continue;
    const h = px(r.body, 'height');
    if (h !== null && h > 48 && !ok.test(r.sel)) bad.push(`${r.file}: ${r.sel} height ${h}px`);
  }
  assert.deepEqual(bad, []);
});

test('composer: one auto-growing row up to 240 px and a 32 px tool row', () => {
  assert.equal(last('.composer textarea', 'max-height'), 240);
  assert.ok(last('.composer textarea', 'min-height') <= 48);
  assert.match(HTML, /<textarea id="composer-input" rows="1"/);
  assert.ok(!/placeholder="[^"]{40,}"/.test(HTML.match(/<textarea[^>]*>/)[0]), 'a long placeholder wraps inside the one-row box');
  assert.equal(last('.composer-row > .btn', 'min-height'), 32);
  const grow = read('app.js').match(/function autosize\(\)[^\n]*/)[0];
  assert.ok(grow.includes('240'));
});

test('controls sit on the 8 pt grid: 24, 32, 40 or 48 px (4 px steps only for tiny badges)', () => {
  const sizes = ['.btn', '.btn-sm', '.icon-btn', '.side .sx-search', '.side nav.side-nav .side-link', '.chip', '.opt'];
  for (const s of sizes) { const h = last(s, 'min-height') || last(s, 'height') || last(s, 'width'); assert.ok([24, 32, 40, 48].includes(h), `${s}: ${h}`); }
});

test('keyboard focus is never removed without a replacement', () => {
  const bad = [];
  for (const r of all) {
    if (/outline\s*:\s*(none|0)\b/.test(r.body) && !/(box-shadow|border-color|background)/.test(r.body) && !/::-|:not\(:focus-visible\)|h1:focus|-resize:focus-visible/.test(r.sel)) bad.push(`${r.file}: ${r.sel}`);
  }
  assert.deepEqual(bad, []);
  assert.match(POLISH, /:focus-visible \{ outline: 2px solid var\(--focus\)/);
});

test('pinned pages: defaults, unknown names, Chat stays, toggling', () => {
  const known = ['chat', 'code', 'board', 'workspaces', 'connections', 'recall', 'memory', 'skills', 'mcp', 'settings'];
  assert.deepEqual(nav.resolvePins(null, known), nav.DEFAULT_PINS);
  assert.deepEqual(nav.resolvePins(['memory', 'nope', 'memory', 'settings'], known), ['chat', 'memory']);
  assert.deepEqual(nav.resolvePins('x', known), nav.DEFAULT_PINS);
  assert.ok(nav.DEFAULT_PINS.length <= 6);
  let p = nav.resolvePins(null, known);
  p = nav.togglePin(p, 'memory', known); assert.ok(p.includes('memory'));
  p = nav.togglePin(p, 'memory', known); assert.ok(!p.includes('memory'));
  assert.ok(nav.togglePin(p, 'chat', known).includes('chat'));
  assert.deepEqual(nav.togglePin(p, 'zzz', known), p);
});

test('every page link in the markup can be reached: pinned, or through the More menu (the links stay in the DOM)', () => {
  const links = [...HTML.matchAll(/<button class="side-link"[^>]*data-page="(\w+)"/g)].map((m) => m[1]);
  assert.ok(links.length >= 15);
  assert.ok(nav.DEFAULT_PINS.every((p) => links.includes(p)));
  assert.match(HTML, /features\/sidenav\.js/);
  assert.match(HTML, /features\/polish\.css/);
  assert.ok(HTML.indexOf('polish.css') > HTML.indexOf('workspaces.css'), 'polish.css loads after the feature files');
  assert.match(read('features/sidenav.js'), /createElement|el\(/);
  assert.ok(!/innerHTML/.test(read('features/sidenav.js')));
});

test('halftone banner heals itself: it is drawn again when it gets a size or is added later', () => {
  const src = read('halftone.js');
  assert.match(src, /ResizeObserver/);
  assert.match(src, /MutationObserver/);
  assert.match(HTML, /data-art="avatar-wide"[\s\S]{0,80}<canvas>/);
  assert.match(HTML, /assets\/avatar-data\.js[\s\S]*halftone\.js/);
});
