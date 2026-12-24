'use strict';
// Usage bar: percent and reset formatting in pt and en, the bar text, validators of the new requests, and the wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../renderer/features/usagebar-core.js');
const av = require('../src/lib/anyagents');
const { ValidationError } = require('../src/lib/validate');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const NOW = 1800000000;
const codex = { name: 'codex', label: 'CODEX', live: true, windows: [{ id: '5h', used_percent: 0, resets_at: NOW + 17940 }, { id: 'week', used_percent: 6.4, resets_at: NOW + 3 * 86400 + 3 * 3600 }] };

test('reset time: 4h 59min in the bar, 4 h 59 min in the popover, 3d 3h from a day on', () => {
  assert.equal(core.fmtReset(NOW + 17940, NOW, true), '4h 59min');
  assert.equal(core.fmtReset(NOW + 17940, NOW, false), '4 h 59 min');
  assert.equal(core.fmtReset(NOW + 3 * 86400 + 3 * 3600, NOW, true), '3d 3h');
  assert.equal(core.fmtReset(NOW + 1200, NOW, false), '20 min');
  assert.equal(core.fmtReset(NOW - 5, NOW, true), '1min');
  assert.equal(core.fmtReset(null, NOW, true), '');
});

test('percent: used or left, clamped and rounded', () => {
  assert.equal(core.fmtPercent(6.4), '6%');
  assert.equal(core.fmtPercent(6.4, 'left'), '94%');
  assert.equal(core.fmtPercent(180), '100%');
  assert.equal(core.fmtPercent(undefined), '');
  assert.equal(core.level(10), 'ok'); assert.equal(core.level(75), 'warn'); assert.equal(core.level(95), 'high');
});

test('the bar text matches the Orca-style line, with an honest note when nothing is known', () => {
  assert.equal(core.barText(codex, NOW, 'pt', 'used'), '0% 4h 59min \u00b7 6% 3d 3h');
  assert.equal(core.barText({ name: 'claude', label: 'CLAUDE CODE', live: true, windows: [] }, NOW, 'pt'), 'Atualiza quando o Claude \u00e9 executado');
  assert.equal(core.barText({ name: 'claude', live: true, windows: [] }, NOW, 'en'), 'Updates when Claude runs');
  assert.equal(core.barText({ name: 'copilot', live: false, windows: [] }, NOW, 'pt'), 'Uso indispon\u00edvel');
  assert.equal(core.barText({ name: 'copilot', live: false, windows: [] }, NOW, 'en'), 'Usage unavailable');
});

test('popover lines and titles in pt and en', () => {
  assert.equal(core.resetLine(codex, NOW, 'pt'), 'Redefini\u00e7\u00e3o em 4 h 59 min');
  assert.equal(core.resetLine(codex, NOW, 'en'), 'Resets in 4 h 59 min');
  assert.equal(core.title({ name: 'codex', label: 'CODEX', plan: 'plus' }), 'Codex \u00b7 Plus');
  assert.equal(core.title({ name: 'copilot', label: 'COPILOT CLI', plan: 'free' }), 'Copilot \u00b7 Free');
  assert.equal(core.windowLabel('week', 'pt'), 'semana');
  assert.equal(core.windowLabel('week', 'en'), 'week');
  assert.equal(core.windowLabel('5h', 'pt'), '5h');
});

test('"updated" text', () => {
  assert.equal(core.fmtUpdated(NOW - 10, NOW, 'pt'), 'Atualizado agora mesmo');
  assert.equal(core.fmtUpdated(NOW - 10, NOW, 'en'), 'Updated just now');
  assert.equal(core.fmtUpdated(NOW - 600, NOW, 'pt'), 'Atualizado h\u00e1 10 min');
  assert.equal(core.fmtUpdated(NOW - 600, NOW, 'en'), 'Updated 10 min ago');
  assert.equal(core.fmtUpdated(NOW - 7200, NOW, 'pt'), 'Atualizado h\u00e1 2 h');
  assert.equal(core.fmtUpdated(undefined, NOW, 'pt'), 'Uso indispon\u00edvel');
  assert.equal(core.normLang('pt-BR'), 'pt'); assert.equal(core.normLang('en-US'), 'en'); assert.equal(core.normLang(''), 'en');
});

test('every pt string has an en twin', () => {
  assert.deepEqual(Object.keys(core.STR.pt).sort(), Object.keys(core.STR.en).sort());
});

test('history bars are relative to the busiest day', () => {
  assert.deepEqual(core.history([{ in: 0, out: 0 }, { in: 50, out: 50 }, { in: 1, out: 0 }, { in: 100, out: 100 }]), [0, 50, 6, 100]);
});

test('validators of the new requests', () => {
  assert.deepEqual(av.usageLive(undefined), { force: false, identities: false });
  assert.deepEqual(av.usageLive({ force: true, identities: true, x: 1 }), { force: true, identities: true });
  assert.deepEqual(av.accountRename({ backend: 'codex', name: 'a', new_name: 'b' }), { backend: 'codex', name: 'a', new_name: 'b' });
  assert.deepEqual(av.accountRemove({ backend: 'claude', name: 'a', delete: true }), { backend: 'claude', name: 'a', delete: true });
  assert.deepEqual(av.accountRemove({ backend: 'claude', name: 'a', delete: 'yes' }), { backend: 'claude', name: 'a', delete: false });
  for (const bad of [() => av.accountRename({ backend: 'kiro', name: 'a', new_name: 'b' }), () => av.accountRename({ backend: 'codex', name: 'a', new_name: '../b' }), () => av.accountRemove({ backend: 'claude', name: '' }), () => av.usageLive('x')]) {
    assert.throws(bad, ValidationError);
  }
});

test('wiring: preload, main process, page, no innerHTML', () => {
  const preload = read('src/preload.js'); const mod = read('src/anyagents.js');
  for (const n of ['usageLive', 'accountAdd', 'accountStatus', 'accountRename']) { assert.ok(preload.includes(`'${n}'`), n); assert.ok(mod.includes(`'jade:${n}'`), n); }
  const html = read('renderer/index.html');
  assert.ok(html.includes('features/usagebar.css') && html.includes('features/usagebar-core.js') && html.includes('features/usagebar.js'));
  assert.ok(html.indexOf('usagebar-core.js') < html.indexOf('features/usagebar.js'));
  assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(read('renderer/features/usagebar.js')));
  assert.ok(/token/i.test(core.STR.en.noTokens));
});
