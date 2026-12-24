'use strict';
// The responsive rules (renderer/features/resp-core.js) and the pure helpers of the responsive audit (audit-core.js).
// The live check at five window sizes is `npm run smoke` (src/resp-tour.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../renderer/features/resp-core.js');
const A = require('../renderer/features/audit-core.js');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const base = { sideWanted: 'full', panelOpen: false, panelW: 360, railState: 'none', railW: 320 };

test('breakpoints: xl 1600, lg 1280, md 1024, sm below', () => {
  assert.deepEqual([1920, 1600, 1599, 1280, 1279, 1024, 1023, 880].map(R.breakpoint), ['xl', 'xl', 'lg', 'lg', 'md', 'md', 'sm', 'sm']);
});

test('plan: a wide window docks the panel and the rail next to the chat', () => {
  const p = R.plan({ ...base, width: 1920, panelOpen: true, railState: 'open' });
  assert.deepEqual([p.side, p.panel, p.rail, p.docked], ['full', 'docked', 'docked', 3]);
  assert.ok(p.chat >= R.CHAT_MIN);
});

test('plan: the rail gives way first, then the sidebar, then the panel; the chat keeps 520 px', () => {
  const a = R.plan({ ...base, width: 1440, panelOpen: true, railState: 'open' }); // 1440 - 256 - 360 - 320 = 504
  assert.deepEqual([a.side, a.panel, a.rail], ['full', 'docked', 'strip']);
  const b = R.plan({ ...base, width: 1290, panelOpen: true, panelW: 640, railState: 'open' });
  assert.deepEqual([b.side, b.panel, b.rail], ['rail', 'docked', 'strip']);
  const c = R.plan({ ...base, width: 1280, panelOpen: true, panelW: 720, railState: 'open' });
  assert.equal(c.panel, 'drawer');
  for (const w of [880, 1000, 1100, 1280, 1440, 1600, 1920]) for (const panelOpen of [false, true]) for (const railState of ['none', 'collapsed', 'open']) {
    const p = R.plan({ ...base, width: w, panelOpen, railState });
    assert.ok(p.chat >= R.CHAT_MIN, `${w} ${panelOpen} ${railState}: chat ${p.chat}`);
    if (w < 1280) assert.ok(p.docked <= 2 && p.panel !== 'docked' && p.rail !== 'docked', `${w}: at most two docked columns`);
  }
});

test('plan: under 1024 the sidebar is an icon rail; a wanted rail stays a rail', () => {
  assert.equal(R.plan({ ...base, width: 900 }).side, 'rail');
  assert.equal(R.plan({ ...base, width: 1100 }).side, 'full');
  assert.equal(R.plan({ ...base, width: 1900, sideWanted: 'rail' }).side, 'rail');
});

test('fitChips hides the least important first, never a pinned one, and keeps the original order', () => {
  const items = [{ id: 'a', w: 100, prio: 0 }, { id: 'b', w: 100, prio: 4 }, { id: 'c', w: 100, prio: 2 }, { id: 'd', w: 100, prio: 7 }];
  assert.deepEqual(R.fitChips(items, 1000, 32, 8), { shown: ['a', 'b', 'c', 'd'], hidden: [] });
  const one = R.fitChips(items, 400, 32, 8); // 4 x 100 + 3 x 8 = 424 > 400: drop d (prio 7), then it fits next to "..."
  assert.deepEqual(one, { shown: ['a', 'b', 'c'], hidden: ['d'] });
  const tight = R.fitChips(items, 150, 32, 8);
  assert.deepEqual(tight.shown, ['a']);
  assert.deepEqual(tight.hidden.sort(), ['b', 'c', 'd']);
});

test('phasePill: "Phase 5/7 BUILD" and the empty state', () => {
  const phases = ['CONTEXT 360', 'INTAKE', 'FUNCTIONAL', 'TECHNICAL', 'DESIGN', 'BUILD', 'REVIEW', 'CLOSE'];
  assert.equal(R.phasePill(phases, 5), 'Phase 5/7 BUILD');
  assert.equal(R.phasePill(phases, null), 'Phase -/7');
  assert.equal(R.phasePill(phases, 99), 'Phase -/7');
});

test('readMemory keeps only known breakpoints and booleans', () => {
  assert.deepEqual(R.readMemory('{"md":{"panel":true},"zz":{"panel":true},"sm":5}'), { md: { panel: true, rail: false } });
  assert.deepEqual(R.readMemory('not json'), {});
  assert.deepEqual(R.readMemory(null), {});
});

test('composerMax is 40% of the window height, at least one row', () => {
  assert.equal(R.composerMax(600), 240);
  assert.equal(R.composerMax(1080), 432);
  assert.equal(R.composerMax(0), 48);
});

test('audit helpers: overlap, sticking out, small targets, clipped text', () => {
  const r = (left, top, w, h) => ({ left, top, right: left + w, bottom: top + h, width: w, height: h });
  assert.equal(A.rectsOverlap(r(0, 0, 100, 32), r(50, 0, 100, 32)), true);
  assert.equal(A.rectsOverlap(r(0, 0, 100, 32), r(100, 0, 100, 32)), false); // touching is not overlapping
  assert.equal(A.rectsOverlap(r(0, 0, 100, 32), r(99, 0, 100, 32)), false);   // 1 px of shared edge is within the tolerance
  assert.equal(A.sticksOutX(r(0, 0, 120, 10), r(0, 0, 100, 10)), true);
  assert.equal(A.sticksOutX(r(0, 0, 101, 10), r(0, 0, 100, 10)), false);
  assert.equal(A.isSmallTarget(r(0, 0, 80, 28), true), true);
  assert.equal(A.isSmallTarget(r(0, 0, 80, 32), true), false);
  assert.equal(A.isSmallTarget(r(0, 0, 24, 32), false), true); // an icon-only control must be 32 wide too
  assert.equal(A.isSmallTarget(r(0, 0, 24, 32), true), false);
  const cut = { scrollWidth: 200, clientWidth: 100, overflowX: 'hidden', textOverflow: 'clip', lineClamp: false };
  assert.equal(A.isClippedText(cut), true);
  assert.equal(A.isClippedText({ ...cut, textOverflow: 'ellipsis' }), false);
  assert.equal(A.isClippedText({ ...cut, overflowX: 'auto' }), false);
  assert.equal(A.isClippedText({ ...cut, scrollWidth: 100 }), false);
});

test('wiring: the page loads the rules before app.js and the controller last, without innerHTML', () => {
  const html = read('renderer/index.html');
  assert.ok(html.indexOf('features/resp-core.js') < html.indexOf('app.js'));
  assert.ok(html.indexOf('features/responsive.js') > html.indexOf('features/sidenav.js'));
  assert.ok(html.indexOf('features/responsive.css') > html.indexOf('features/claude.css'));
  assert.ok(!/\.innerHTML|outerHTML|insertAdjacentHTML|\beval\(|new Function/.test(read('renderer/features/responsive.js')));
  assert.ok(!/\.innerHTML|outerHTML|insertAdjacentHTML|\beval\(|new Function/.test(read('renderer/features/audit-core.js')));
});
