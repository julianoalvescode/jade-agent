'use strict';
// Nano bots in the desktop: the pure view model, the request validators, the IPC wiring and the page source. The queue, the cap, cancel and
// retry are tested where they live (tests/test_cli_nano.py); here the renderer must only draw what the engine returns.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../renderer/features/nano-core.js');
const nv = require('../src/lib/nano');
const v = require('../src/lib/validate');
const { register } = require('../src/nano');
const { sample } = require('../src/nano-tour');

const R = path.resolve(__dirname, '..', 'renderer');
const S = path.resolve(__dirname, '..', 'src');
const read = (p) => fs.readFileSync(p, 'utf8');
const bad = (fn, ...a) => assert.throws(() => fn(...a), v.ValidationError);

test('every element has an icon shape and a theme tone, and unknown ones fall back to spark', () => {
  const tones = ['warning', 'danger', 'info', 'success', 'muted', 'link'];
  assert.equal(Object.keys(core.ELEMENTS).length, 8);
  for (const [k, e] of Object.entries(core.ELEMENTS)) { assert.ok(e.d.length > 10, k); assert.ok(tones.includes(e.tone), k); }
  assert.equal(core.elementOf('nope'), core.ELEMENTS.spark);
});

test('status labels, tones and the actions each status allows', () => {
  assert.equal(core.statusLabel('queued'), 'Queued');
  assert.equal(core.statusTone('failed'), 'danger');
  assert.equal(core.statusLabel('weird'), 'Unknown');
  for (const s of ['queued', 'running']) { assert.ok(core.canCancel({ status: s })); assert.ok(!core.canRetry({ status: s })); }
  for (const s of ['done', 'failed', 'cancelled']) { assert.ok(!core.canCancel({ status: s })); assert.ok(core.canRetry({ status: s })); }
});

test('duration counts from the start while running, stops at the end, and is empty while queued', () => {
  assert.equal(core.duration({ status: 'running', started: 100, created: 90 }, 174), '1m 14s');
  assert.equal(core.duration({ status: 'done', started: 100, finished: 112 }, 999), '12s');
  assert.equal(core.duration({ status: 'queued', started: 0, created: 90 }, 120), '');
  assert.equal(core.duration({ status: 'cancelled', started: 0, created: 90, finished: 95 }, 120), '5s');
});

test('usage text: tokens (estimate marked), credits, nothing when the AI reported nothing', () => {
  assert.equal(core.usageText({ usage: { in_tokens: 5400, out_tokens: 620 } }), '5.4k in / 620 out tokens');
  assert.equal(core.usageText({ usage: { in_tokens: 40, out_tokens: 7 }, estimated: true }), '40 in / 7 out tokens (estimate)');
  assert.equal(core.usageText({ usage: { credits: 0.35 } }), '0.35 credits');
  assert.equal(core.usageText({ usage: {} }), '');
  assert.equal(core.usageText({}), '');
});

test('the sample is ordered running first (oldest first), then queued, then finished newest first', () => {
  const d = sample(1000);
  const ids = core.order(d.tasks).map((t) => t.id);
  assert.equal(ids.length, 6);
  assert.deepEqual(core.order(d.tasks).slice(0, 3).map((t) => t.status), ['running', 'running', 'queued']);
  const fin = core.order(d.tasks).slice(3);
  assert.ok(fin.every((t, i) => i === 0 || (fin[i - 1].finished || fin[i - 1].created) >= (t.finished || t.created)));
});

test('filters and counts', () => {
  const t = sample(1000).tasks;
  assert.deepEqual(core.counts(t), { all: 6, active: 3, done: 1, failed: 2 });
  assert.equal(core.filter(t, 'active').length, 3);
  assert.equal(core.filter(t, 'failed').length, 2);
  assert.equal(core.filter(t, 'all', 'fixer').length, 2);
});

test('a live event replaces its task or adds a new one; other events and bad tasks are ignored', () => {
  const t = [{ id: 'a', status: 'queued' }];
  assert.deepEqual(core.merge(t, { event: 'nano_task', task: { id: 'a', status: 'running' } }), [{ id: 'a', status: 'running' }]);
  assert.equal(core.merge(t, { event: 'nano_task', task: { id: 'b', status: 'queued' } })[0].id, 'b');
  assert.equal(core.merge(t, { event: 'done' }), t);
  assert.equal(core.merge(t, { event: 'nano_task', task: { id: 'c', status: 'nonsense' } }), t);
  assert.equal(core.merge(t, { event: 'nano_task', task: { status: 'done' } }), t);
});

test('the AI line names the CLI, model and account, or the default AI', () => {
  const bk = [{ name: 'claude', label: 'Claude Code' }];
  assert.equal(core.aiText({ backend: '', model: '' }, bk), 'Default AI');
  assert.equal(core.aiText({ backend: 'claude', model: 'm', account: 'work' }, bk), 'Claude Code \u00b7 m \u00b7 work');
  assert.equal(core.aiText({ backend: 'x', model: '' }, bk), 'x');
});

test('a ticket becomes a prompt with its reference first', () => {
  assert.equal(core.ticketPrompt('AB#1', 'Fix the total'), 'Ticket AB#1\n\nFix the total');
  assert.equal(core.ticketPrompt('', 'Fix'), 'Fix');
});

test('validators: shapes and sizes, mapped to the engine names', () => {
  assert.deepEqual(nv.nanoSave({ bot: { name: 'A', id: 'fixer' } }).bot, { name: 'A', element: 'spark', instruction: '', backend: '', model: '', account: '', access: 'read', id: 'fixer' });
  for (const p of [null, {}, { bot: { name: '' } }, { bot: { name: 'x'.repeat(41) } }, { bot: { name: 'A', id: 'Bad Id' } }, { bot: { name: 'A', instruction: 'x'.repeat(2001) } }, { bot: { name: 5 } }]) bad(nv.nanoSave, p);
  assert.deepEqual(nv.nanoDelete({ botId: 'fixer' }), { bot_id: 'fixer' });
  bad(nv.nanoDelete, { botId: '../x' });
  assert.deepEqual(nv.nanoRun({ botId: 'fixer', prompt: 'do it', root: '/p', source: 'ticket', ref: 'AB#1' }), { bot_id: 'fixer', prompt: 'do it', root: '/p', source: 'ticket', ref: 'AB#1' });
  for (const p of [{ botId: 'fixer', prompt: '   ' }, { botId: 'fixer', prompt: 'x'.repeat(20001) }, { botId: 'fixer', prompt: 'x', source: 'email' }, { botId: 'F', prompt: 'x' }]) bad(nv.nanoRun, p);
  assert.deepEqual(nv.nanoTask({ taskId: 't0a1b2c3d' }), { task_id: 't0a1b2c3d' });
  bad(nv.nanoTask, { taskId: 'abc' });
  assert.deepEqual(nv.nanoSettings({ maxParallel: 3 }), { max_parallel: 3 });
  for (const n of [0, 5, 1.5, '2']) bad(nv.nanoSettings, { maxParallel: n });
});

test('IPC: each handler validates, then calls the engine request of the same name', async () => {
  const calls = []; const handlers = {};
  register({ handle: (n, fn) => { handlers[n] = fn; }, call: async (type, payload) => { calls.push([type, payload]); return { ok: true }; } });
  await handlers['jade:nanoState']();
  await handlers['jade:nanoRun']({ botId: 'fixer', prompt: 'x', root: '/p' });
  await handlers['jade:nanoCancel']({ taskId: 't0a1b2c3d' });
  await handlers['jade:nanoRetry']({ taskId: 't0a1b2c3d' });
  await handlers['jade:nanoSettings']({ maxParallel: 4 });
  await handlers['jade:nanoClear']();
  assert.deepEqual(calls.map((c) => c[0]), ['nano_state', 'nano_run', 'nano_cancel', 'nano_retry', 'nano_settings', 'nano_clear']);
  await assert.rejects(() => handlers['jade:nanoRun']({ botId: 'fixer', prompt: '' }));
  assert.equal(calls.length, 6);
});

test('every call the page makes is exposed by the preload, the page is linked, and no node is built from HTML', () => {
  const pre = read(path.join(S, 'preload.js'));
  const page = read(path.join(R, 'features', 'nano.js'));
  for (const name of new Set([...page.matchAll(/call\('(nano\w+)'/g)].map((m) => m[1]))) assert.ok(pre.includes(`'${name}'`), name + ' missing in the preload');
  for (const h of read(path.join(S, 'nano.js')).matchAll(/handle\('jade:(nano\w+)'/g)) assert.ok(pre.includes(`'${h[1]}'`), h[1]);
  const html = read(path.join(R, 'index.html'));
  for (const f of ['features/nano.css', 'features/nano-core.js', 'features/nano.js']) assert.ok(html.includes(f), f);
  assert.ok(html.indexOf('nano-core.js') < html.indexOf('features/nano.js'));
  assert.ok(/data-page="nano"/.test(html));
  assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(page));
  assert.ok(/extraPages\.nano\s*=/.test(page));
});

test('the smoke tour covers the page and both dialogs', () => {
  const smoke = read(path.resolve(__dirname, '..', 'scripts', 'smoke.js'));
  for (const s of ['nano-bots', 'nano-tasks', 'nano-run', 'nano-edit']) assert.ok(smoke.includes(`'${s}'`), s);
  const tour = read(path.join(S, 'nano-tour.js'));
  for (const s of ['nano-bots', 'nano-run', 'nano-edit']) assert.ok(tour.includes(`shot('${s}')`), s);
  assert.ok(read(path.join(S, 'main.js')).includes("require('./nano-tour').tourNano"));
  assert.ok(read(path.join(S, 'main.js')).includes("require('./nano').register"));
});
