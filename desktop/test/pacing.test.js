'use strict';
// Pacing in the desktop: the bar model, the burn-down chart geometry, the settings patch and the validators. The math itself is tested in
// tests/test_pacing.py (the engine owns it); here the renderer must only draw what the engine returns.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../renderer/features/pacing-core.js');
const pv = require('../src/lib/pacing.js');
const { sample } = require('../src/pacing-tour.js');

const R = path.resolve(__dirname, '..', 'renderer');

test('the bar shows the engine text and a tone per level', () => {
  const d = sample();
  const m = core.barModel(d.statuses, 'claude', '', 'pt');
  assert.equal(m.tone, 'bad');
  assert.equal(m.text, 'hoje 18% de 15%');
  assert.match(m.title, /Muito acima do ritmo/);
  const ok = core.barModel([d.statuses[2]], 'claude', 'personal', 'pt');
  assert.equal(ok.tone, 'ok');
  assert.equal(core.barModel([], 'claude', '', 'en').hidden, true);
});

test('the bar picks the live session login, else the one furthest over pace', () => {
  const [week, , other] = sample().statuses;
  assert.equal(core.primary([other, week], 'claude', 'personal').account, 'personal');
  assert.equal(core.primary([other, week], 'claude', '').account, 'work');
  assert.equal(core.primary([other, week], 'codex', '').account, 'work');
});

test('an unknown limit asks for the plan instead of showing a number', () => {
  const m = core.barModel([{ key: 'codex:', backend: 'codex', account: '', window: 'week', level: 'unknown', needs_plan: true, text: { line: 'Informe seu plano' } }], 'codex', '', 'pt');
  assert.equal(m.tone, 'none');
  assert.equal(m.needsPlan, true);
  assert.equal(m.text, 'Informe seu plano');
});

test('chart geometry keeps every point inside the plot and marks today and the run-out', () => {
  const st = sample().statuses[0];
  const m = core.chartModel(st.chart, 420, 170);
  const xs = [m.ideal, m.actual, m.projected].flatMap((s) => s.split(' ').map((p) => p.split(',').map(Number)));
  xs.forEach(([x, y]) => { assert.ok(x >= m.box.x - 0.1 && x <= m.box.x + m.box.w + 0.1, 'x ' + x); assert.ok(y >= m.topY - 0.1 && y <= m.bottomY + 0.1, 'y ' + y); });
  assert.ok(m.runout && m.runout.y === m.topY);
  assert.ok(m.now.x > m.box.x && m.now.x < m.runout.x);
  assert.equal(m.days.length, 7);
  assert.ok(m.capY > m.topY && m.capY < m.bottomY);
  assert.equal(core.chartModel(sample().statuses[2].chart, 420, 170).runout, null); // lasts until the reset: no marker
});

test('settings patch becomes the engine shape', () => {
  const p = core.settingsPatch({ reserve: '15', days: ['0', '2'], holidays: true, daily: '70, 90 100', five: '85', from: '23:00', to: '07:00', desktop: true, toast: false, away: true });
  assert.deepEqual(p.work_days, [0, 2]);
  assert.deepEqual(p.alerts.daily, [70, 90, 100]);
  assert.equal(p.alerts.toast, false);
  assert.equal(p.reserve, 15);
});

test('labels follow the language, with pt-BR wording', () => {
  assert.equal(core.langOf('pt-BR'), 'pt');
  assert.equal(core.langOf('en-US'), 'en');
  assert.equal(core.labels('pt').economy, 'Modo economia');
  assert.equal(core.labels('en').economy, 'Economy mode');
});

test('validators accept the expected shapes and refuse the rest', () => {
  assert.deepEqual(pv.pacing(undefined), {});
  assert.deepEqual(pv.pacing({ lang: 'pt-BR', quiet: true }), { lang: 'pt-BR', quiet: true });
  assert.throws(() => pv.pacing({ quiet: 'yes' }));
  assert.throws(() => pv.pacingSave({ settings: 'x' }));
  assert.deepEqual(pv.pacingPlan({ key: 'claude:work', plan: 'max5x', budget_tokens: 1000, used_percent: 40 }), { key: 'claude:work', plan: 'max5x', budget_tokens: 1000, used_percent: 40 });
  assert.equal(pv.pacingPlan({ key: 'codex:' }).key, 'codex:');
  assert.throws(() => pv.pacingPlan({ key: 'no colon' }));
  assert.throws(() => pv.pacingPlan({ key: 'claude:work', plan: 'gold' }));
  assert.throws(() => pv.pacingPlan({ key: 'claude:work', used_percent: 140 }));
  assert.equal(pv.pacingAway({ title: 'a\nb', text: 'x' }).title, 'a b');
});

test('the page wires the bar, the popover, the engine calls and builds nodes with textContent only', () => {
  const html = fs.readFileSync(path.join(R, 'index.html'), 'utf8');
  assert.ok(html.indexOf('features/pacing-core.js') > 0 && html.indexOf('features/pacing-core.js') < html.indexOf('features/pacing.js'));
  assert.match(html, /features\/pacing\.css/);
  const js = fs.readFileSync(path.join(R, 'features', 'pacing.js'), 'utf8');
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML/);
  for (const f of ['pacing.js', 'pacing-core.js', 'pacing.css']) assert.doesNotMatch(fs.readFileSync(path.join(R, 'features', f), 'utf8'), /\u00c3[\u0080-\u00bf]|\u00c2[\u0080-\u00bf]/, f + ' is double-encoded');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload.js'), 'utf8');
  ['pacing', 'pacingSave', 'pacingPlan', 'pacingAway'].forEach((n) => assert.ok(preload.includes("'" + n + "'"), n));
});
