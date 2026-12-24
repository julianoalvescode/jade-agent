'use strict';
// Cross-session recall: pure helpers of the renderer module, the validators of the four requests, the wiring (preload, main,
// setting) and the static rules for the new files (no innerHTML, no inline script).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const lib = require('../renderer/features/recall.js');
const rc = require('../src/lib/recall');
const v = require('../src/lib/validate');
const tour = require('../src/recall-tour');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('segments split a snippet at the marks and ignore bad ranges', () => {
  assert.deepEqual(lib.segments('fix the coupon total', [[8, 14]]), [{ text: 'fix the ', mark: false }, { text: 'coupon', mark: true }, { text: ' total', mark: false }]);
  assert.deepEqual(lib.segments('abc', []), [{ text: 'abc', mark: false }]);
  assert.deepEqual(lib.segments('abc', [[2, 99], [-1, 2], [1, 1], ['a', 2], [0, 1]]).map((s) => s.text), ['a', 'bc']);
  assert.deepEqual(lib.segments('aaaa', [[0, 3], [1, 2]]).map((s) => s.text), ['aaa', 'a']); // overlapping range is skipped
  assert.deepEqual(lib.segments(undefined, undefined), []);
  tour.sample().hits.forEach((h) => assert.ok(h.marks.length && lib.segments(h.snippet, h.marks).some((s) => s.mark)));
});

test('payload leaves empty filters out; needle strips the ellipsis', () => {
  assert.deepEqual(lib.payload({ query: ' coupon ', project: '', backend: '', since: '', until: '' }), { query: 'coupon', limit: 30 });
  assert.deepEqual(lib.payload({ query: 'a', project: 'shop', backend: 'codex', since: '2026-12-01', until: '2026-12-31' }, 15),
    { query: 'a', limit: 15, project: 'shop', backend: 'codex', since: '2026-12-01', until: '2026-12-31' });
  assert.equal(lib.needle({ snippet: '\u2026Rounded the coupon total to two decimals in cart.py\u2026' }), 'Rounded the coupon total to two decimals');
  assert.equal(lib.needle(null), '');
});

test('status line and meta line', () => {
  const S = { query: '', hits: [], sessions: 0, mode: '', loading: false, err: '' };
  assert.match(lib.statusText(S), /Type to search/);
  assert.equal(lib.statusText({ ...S, query: 'x', hits: [{}], mode: 'fts5' }), '1 session matches (full text)');
  assert.equal(lib.statusText({ ...S, query: 'x', hits: [{}, {}], mode: 'like' }), '2 sessions match (simple search)');
  assert.equal(lib.statusText({ ...S, query: 'x', err: 'boom' }), 'boom');
  assert.equal(lib.metaLine({ date: '2026-12-10', project: 'shop', backend: 'api', role: 'title' }), '2026-12-10 \u00b7 shop \u00b7 api \u00b7 title');
});

test('validators accept good requests and reject bad ones', () => {
  assert.deepEqual(rc.recallSearch({ query: 'coupon', limit: 5, project: 'shop', backend: 'codex', since: '2026-12-01', until: '2026-12-31' }),
    { query: 'coupon', limit: 5, project: 'shop', backend: 'codex', since: '2026-12-01', until: '2026-12-31' });
  assert.deepEqual(rc.recallSearch({ query: 'x', backend: '', project: '' }), { query: 'x' });
  for (const bad of [null, {}, { query: '' }, { query: '   ' }, { query: 'x'.repeat(301) }, { query: 5 }, { query: 'a', limit: 0 }, { query: 'a', limit: 51 }, { query: 'a', limit: 1.5 },
    { query: 'a', backend: 'gemini' }, { query: 'a', since: '12/01/2026' }, { query: 'a', since: '2026-13-45' }, { query: 'a', since: '2026-12-31', until: '2026-12-01' }, { query: 'a\u0000b' }]) {
    assert.throws(() => rc.recallSearch(bad), v.ValidationError, JSON.stringify(bad));
  }
  assert.deepEqual(rc.recallSummary({ sessionIds: ['20261210-100000', 'abc_1'], query: 'coupon' }), { hits: [{ session_id: '20261210-100000' }, { session_id: 'abc_1' }], query: 'coupon' });
  assert.deepEqual(rc.recallSummary({ sessionId: 'abc' }), { hits: [{ session_id: 'abc' }] });
  for (const bad of [{}, { sessionIds: [] }, { sessionIds: ['../x'] }, { sessionIds: Array(9).fill('a') }, { sessionId: 5 }, { sessionId: 'a', query: 'x'.repeat(301) }]) {
    assert.throws(() => rc.recallSummary(bad), v.ValidationError, JSON.stringify(bad));
  }
  assert.deepEqual(rc.recallEnabled({ enabled: true }), { enabled: true });
  assert.throws(() => rc.recallEnabled({ enabled: 'yes' }), v.ValidationError);
  assert.deepEqual(v.uiSettings({ recallPast: true }), { recallPast: true });
  assert.throws(() => v.uiSettings({ recallPast: 1 }), v.ValidationError);
});

test('the four handlers are registered, exposed and forward to the right engine requests', async () => {
  const calls = [];
  const handlers = {};
  require('../src/recall').register({ handle: (ch, fn) => { handlers[ch] = fn; }, call: async (type, p) => { calls.push([type, p]); return { ok: true }; } });
  await handlers['jade:recallSearch']({ query: 'coupon' });
  await handlers['jade:recallSummary']({ sessionId: 'abc' });
  await handlers['jade:recallRebuild']();
  await handlers['jade:recallSet']({ enabled: false });
  assert.deepEqual(calls.map((c) => c[0]), ['recall_search', 'recall_summary', 'recall_rebuild', 'set_recall']);
  await assert.rejects(handlers['jade:recallSearch']({ query: '' }), v.ValidationError);
  const preload = read('src/preload.js');
  for (const ch of Object.keys(handlers)) assert.ok(preload.includes(`'${ch.slice(5)}'`), ch);
  assert.ok(read('src/main.js').includes("require('./recall').register({ handle, call })"));
  assert.ok(read('src/main.js').includes('tourRecall'));
});

test('the page, the shortcut, the sidebar switch and the setting are wired', () => {
  const html = read('renderer/index.html');
  assert.ok(html.includes('features/recall.css') && html.includes('features/recall.js') && html.includes('data-page="recall"'));
  assert.ok(html.indexOf('features/recall.js') > html.indexOf('features/pages.js') && html.indexOf('features/recall.js') > html.indexOf('features/shell.js'));
  const js = read('renderer/features/recall.js');
  assert.ok(/shiftKey/.test(js) && /'f'/.test(js), 'Ctrl+Shift+F');
  assert.ok(js.includes("hub.extraPages.recall") && js.includes('aria-pressed') && js.includes("recallSet"));
  assert.ok(read('renderer/features/pages.js').includes('J.recall.settingRow'));
  assert.ok(read('scripts/smoke.js').includes("'recall-search', 'recall-summary'"));
});

test('new renderer files never use innerHTML or eval and are clean UTF-8', () => {
  for (const f of ['renderer/features/recall.js', 'renderer/features/recall.css', 'src/recall.js', 'src/lib/recall.js', 'src/recall-tour.js']) {
    const t = read(f);
    assert.ok(!/\.innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(t), f);
    assert.ok(!t.startsWith('\ufeff'), f + ' has a BOM');
  }
});
