'use strict';
// Automation: validation of the new IPC payloads, schedule maths (local time), the scheduler with a fake engine, and the renderer's pure helpers.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');
const v = require('../src/lib/validate');
const S = require('../src/lib/schedules');
const { createScheduler } = require('../src/lib/scheduler');
const A = require('../renderer/features/auto');

const throwsValidation = (fn) => assert.throws(fn, v.ValidationError);

// -- validation ------------------------------------------------------------------------------------
test('compare needs a message and 2 or 3 known targets', () => {
  const ok = v.compare({ text: 'Add tests', targets: [{ backend: 'claude', model: ' opus ' }, { backend: 'codex' }] });
  assert.deepEqual(ok, { text: 'Add tests', targets: [{ backend: 'claude', model: 'opus' }, { backend: 'codex' }] });
  assert.deepEqual(v.compare({ text: 'x', targets: [{ backend: 'kiro', model: '  ' }, { backend: 'api' }, { backend: 'codex' }] }).targets[0], { backend: 'kiro' });
  for (const bad of [null, {}, { text: '', targets: [] }, { text: '  ', targets: [{ backend: 'claude' }, { backend: 'codex' }] },
    { text: 'x', targets: [{ backend: 'claude' }] }, { text: 'x', targets: Array(4).fill({ backend: 'claude' }) },
    { text: 'x', targets: [{ backend: 'claude' }, { backend: 'gemini' }] }, { text: 'x', targets: [{ backend: 'claude' }, { backend: 'codex', model: 5 }] },
    { text: 'x', targets: [{ backend: 'claude' }, { backend: 'codex', model: 'a\nb' }] }, { text: 'x', targets: [{ backend: 'claude' }, 'codex'] }]) throwsValidation(() => v.compare(bad));
});

test('autoReview and the UI setting take only booleans', () => {
  assert.deepEqual(v.autoReview({ enabled: true }), { enabled: true });
  for (const bad of [null, {}, { enabled: 'yes' }, { enabled: 1 }]) throwsValidation(() => v.autoReview(bad));
  assert.deepEqual(v.uiSettings({ autoReview: false }), { autoReview: false });
  throwsValidation(() => v.uiSettings({ autoReview: 'on' }));
});

const base = { title: ' Standup ', prompt: 'Review the open changes.', root: 'C:\\work\\app', backend: 'codex', access: 'read', mode: 'days', days: [5, 1, 1, 3], time: '09:30' };
test('a schedule is checked field by field and yolo is refused', () => {
  const ok = v.schedule(base);
  assert.deepEqual(ok, { title: 'Standup', prompt: base.prompt, root: base.root, backend: 'codex', access: 'read', deliver: 'desktop', mode: 'days', enabled: true, days: [1, 3, 5], time: '09:30' });
  assert.deepEqual(v.schedule({ ...base, mode: 'hours', everyHours: 6, access: 'edit', enabled: false, id: 'abcdef12-3456' }),
    { title: 'Standup', prompt: base.prompt, root: base.root, backend: 'codex', access: 'edit', deliver: 'desktop', mode: 'hours', enabled: false, everyHours: 6, id: 'abcdef12-3456' });
  const bads = [
    { access: 'yolo' }, { access: 'admin' }, { backend: 'auto' }, { backend: 'gemini' }, { title: '' }, { title: 'a'.repeat(81) }, { title: 'a\nb' }, { prompt: '   ' },
    { prompt: 'x'.repeat(20001) }, { root: '' }, { root: 'a\u0001b' }, { mode: 'monthly' }, { days: [] }, { days: [7] }, { days: [1.5] }, { days: 'mon' },
    { time: '9:30' }, { time: '24:00' }, { time: '09:60' }, { time: undefined }, { id: '../etc' }, { id: 5 },
  ];
  for (const b of bads) throwsValidation(() => v.schedule({ ...base, ...b }));
  for (const h of [0, 169, 1.5, '6', undefined]) throwsValidation(() => v.schedule({ ...base, mode: 'hours', everyHours: h }));
  throwsValidation(() => v.schedule(null));
  assert.deepEqual(v.scheduleId({ id: 'abcdef12-3456' }), { id: 'abcdef12-3456' });
  for (const bad of [{}, { id: 'x' }, { id: 'ABC/../' }, null]) throwsValidation(() => v.scheduleId(bad));
});

// -- schedule maths (local time) ------------------------------------------------------------------------
const d = (y, mo, day, h = 0, mi = 0) => new Date(y, mo - 1, day, h, mi, 0, 0);
// 2026-12-23 is a Wednesday
const days = (extra) => ({ id: 'abcdef12', enabled: true, mode: 'days', days: [1, 2, 3, 4, 5], time: '09:00', createdAt: d(2026, 12, 21, 8).getTime(), ...extra });

test('next run: today when the time has not come, else the next chosen day', () => {
  const s = days({ lastRun: { at: d(2026, 12, 22, 9).getTime() } });
  assert.equal(S.nextRun(s, d(2026, 12, 23, 8, 59)), d(2026, 12, 23, 9).getTime());
  const after = days({ lastRun: { at: d(2026, 12, 23, 9, 0).getTime() } });
  assert.equal(S.nextRun(after, d(2026, 12, 23, 9, 30)), d(2026, 12, 24, 9).getTime());
  const fri = days({ lastRun: { at: d(2026, 12, 25, 9).getTime() } });
  assert.equal(S.nextRun(fri, d(2026, 12, 25, 10)), d(2026, 12, 28, 9).getTime(), 'Friday to Monday');
  assert.equal(S.nextRun({ ...fri, days: [3] }, d(2026, 12, 25, 10)), d(2026, 12, 30, 9).getTime());
  assert.equal(S.nextRun({ ...fri, enabled: false }, d(2026, 12, 25, 10)), null);
});

test('due: one catch-up run for any number of missed slots, none before the schedule exists', () => {
  const s = days({ createdAt: d(2026, 12, 14, 8).getTime(), lastRun: { at: d(2026, 12, 15, 9).getTime() } });
  assert.equal(S.isDue(s, d(2026, 12, 23, 10)), true, 'missed a week');
  assert.equal(S.nextRun(s, d(2026, 12, 23, 10)), d(2026, 12, 23, 10).getTime(), 'due means now');
  const ran = { ...s, lastRun: { at: d(2026, 12, 23, 10).getTime() } };
  assert.equal(S.isDue(ran, d(2026, 12, 23, 10, 1)), false, 'after the catch-up nothing else is due');
  assert.equal(S.isDue(days({ createdAt: d(2026, 12, 23, 9, 30).getTime() }), d(2026, 12, 23, 10)), false, 'created after the slot');
  assert.equal(S.isDue(days({ createdAt: d(2026, 12, 23, 8, 0).getTime() }), d(2026, 12, 23, 9, 0)), true, 'exactly on the minute');
  assert.equal(S.isDue(days({ createdAt: d(2026, 12, 19, 8).getTime() }), d(2026, 12, 20, 12)), false, 'a weekend with weekday-only days');
  assert.equal(S.isDue({ ...s, enabled: false }, d(2026, 12, 23, 10)), false);
});

test('every N hours counts from the last run, or from creation', () => {
  const s = { id: 'abcdef12', enabled: true, mode: 'hours', everyHours: 6, createdAt: d(2026, 12, 23, 6).getTime() };
  assert.equal(S.nextRun(s, d(2026, 12, 23, 7)), d(2026, 12, 23, 12).getTime());
  assert.equal(S.isDue(s, d(2026, 12, 23, 11, 59)), false);
  assert.equal(S.isDue(s, d(2026, 12, 23, 12)), true);
  const ran = { ...s, lastRun: { at: d(2026, 12, 23, 12, 5).getTime() } };
  assert.equal(S.isDue(ran, d(2026, 12, 23, 13)), false);
  assert.equal(S.nextRun(ran, d(2026, 12, 23, 13)), d(2026, 12, 23, 18, 5).getTime());
  assert.equal(S.isDue(ran, d(2026, 12, 30, 13)), true, 'a closed week is one catch-up run');
});

test('slots follow the local clock in other time zones', () => {
  const code = "const S=require('./src/lib/schedules');const s={enabled:true,mode:'days',days:[0,1,2,3,4,5,6],time:'09:00',createdAt:new Date(2026,5,10,12,0).getTime()};"
    + "const n=S.nextRun(s,new Date(2026,5,10,12,0));const x=new Date(n);console.log(JSON.stringify([x.getHours(),x.getMinutes(),x.getDate(),new Date(2026,5,10).getTimezoneOffset()]));";
  const zones = ['America/Sao_Paulo', 'Asia/Kolkata', 'Australia/Lord_Howe', 'Pacific/Auckland'];
  const offsets = new Set();
  for (const tz of zones) {
    const out = JSON.parse(execFileSync(process.execPath, ['-e', code], { cwd: require('node:path').resolve(__dirname, '..'), env: { ...process.env, TZ: tz }, encoding: 'utf8' }));
    assert.deepEqual(out.slice(0, 3), [9, 0, 11], tz);
    offsets.add(out[3]);
  }
  if (offsets.size < 2) console.log('# note: TZ is not applied on this platform; ran with the local zone only');
});

test('daylight saving: a 02:30 slot on a skipped hour still lands on a real local time', () => {
  for (let day = 1; day <= 31; day += 1) {
    const s = { enabled: true, mode: 'days', days: [0, 1, 2, 3, 4, 5, 6], time: '02:30', createdAt: new Date(2026, 2, day, 12, 0).getTime() };
    const n = S.nextRun(s, new Date(2026, 2, day, 12, 0));
    assert.ok(Number.isFinite(n) && n > new Date(2026, 2, day, 12, 0).getTime());
  }
});

test('describe words the schedule', () => {
  assert.equal(S.describe(days()), 'Every weekday at 09:00');
  assert.equal(S.describe(days({ days: [3, 1] })), 'Mon, Wed at 09:00');
  assert.equal(S.describe(days({ days: [0, 1, 2, 3, 4, 5, 6] })), 'Every day at 09:00');
  assert.equal(S.describe({ mode: 'hours', everyHours: 1 }), 'Every hour');
  assert.equal(S.describe({ mode: 'hours', everyHours: 6 }), 'Every 6 hours');
});

// -- the scheduler with a fake engine -------------------------------------------------------------------
class FakeEngine extends EventEmitter {
  constructor(script) { super(); this.script = script; this.proc = null; this.requests = []; }
  async start() { this.proc = { kill: () => {} }; }
  async request(type, payload) {
    this.requests.push([type, payload]);
    if (type === 'send') setImmediate(() => this.script(this));
    if (type === 'shutdown') setImmediate(() => { this.proc = null; this.emit('exit', { code: 0 }); });
    return { ok: true };
  }
}

function harness(script, extra = {}) {
  const store = { list: [{ id: 'abcdef12', title: 'Standup', prompt: 'Review it', root: '/work/app', backend: 'codex', access: 'read', mode: 'hours', everyHours: 1, enabled: true, createdAt: 0 }] };
  const engines = [];
  const notes = [];
  const sched = createScheduler({
    read: () => JSON.parse(JSON.stringify(store.list)), write: (l) => { store.list = JSON.parse(JSON.stringify(l)); },
    exists: () => true, makeEngine: () => { const e = new FakeEngine(script); engines.push(e); return e; }, notify: (n) => notes.push(n),
    now: () => new Date(2026, 11, 23, 10, 0), stopWaitMs: 500, runTimeoutMs: 300, ...extra,
  });
  return { store, engines, notes, sched };
}

test('a due schedule runs once on a separate engine, tagged scheduled, and notifies', async () => {
  const h = harness((e) => e.emit('event', { event: 'done', status: 'done', text: 'ok', detail: '' }));
  h.sched.tick();
  h.sched.tick(); // a second tick while queued must not queue it again
  await h.sched.idle();
  assert.equal(h.engines.length, 1);
  const [start, send, shutdown] = h.engines[0].requests;
  assert.equal(start[0], 'start_session');
  assert.deepEqual([start[1].tags, start[1].access, start[1].backend, start[1].root, start[1].title], [['scheduled'], 'read', 'codex', '/work/app', 'Scheduled: Standup']);
  assert.deepEqual([send[0], send[1].text], ['send', 'Review it']);
  assert.equal(shutdown[0], 'shutdown');
  assert.equal(h.store.list[0].lastRun.status, 'done');
  assert.equal(h.notes.length, 1);
  assert.equal(h.notes[0].status, 'done');
  h.sched.tick();
  await h.sched.idle();
  assert.equal(h.engines.length, 1, 'not due again right after the run');
});

test('approvals in an unattended run are refused', async () => {
  const h = harness((e) => { e.emit('event', { event: 'approval_request', approval_id: 7 }); e.emit('event', { event: 'done', status: 'done' }); });
  h.sched.runNow('abcdef12');
  await h.sched.idle();
  const approve = h.engines[0].requests.find((r) => r[0] === 'approve');
  assert.deepEqual(approve[1], { approval_id: 7, answer: 'n' });
  assert.match(h.store.list[0].lastRun.detail, /1 approval refused/);
});

test('a failed or hung run is recorded and reported', async () => {
  const failing = harness((e) => e.emit('event', { event: 'done', status: 'error', detail: 'no usable backend' }));
  failing.sched.runNow('abcdef12');
  await failing.sched.idle();
  assert.deepEqual([failing.store.list[0].lastRun.status, failing.store.list[0].lastRun.detail], ['error', 'no usable backend']);
  assert.match(failing.notes[0].title, /did not finish/);
  const hung = harness(() => {});
  hung.sched.runNow('abcdef12');
  await hung.sched.idle();
  assert.equal(hung.store.list[0].lastRun.status, 'error');
  assert.match(hung.store.list[0].lastRun.detail, /timed out/);
  const missing = harness(() => {}, { exists: () => false });
  missing.sched.runNow('abcdef12');
  await missing.sched.idle();
  assert.match(missing.store.list[0].lastRun.detail, /no longer exists/);
  assert.equal(missing.engines.length, 0);
  assert.throws(() => missing.sched.runNow('nope'), /no longer exists/);
});

test('start-up marks a cut-off run as stopped and catches up once', async () => {
  const h = harness((e) => e.emit('event', { event: 'done', status: 'done' }));
  h.store.list[0].lastRun = { at: new Date(2026, 11, 22, 8).getTime(), status: 'running' };
  h.sched.start();
  h.sched.stop();
  await h.sched.idle();
  assert.equal(h.engines.length, 1);
  assert.equal(h.store.list[0].lastRun.status, 'done');
});

// -- renderer helpers ------------------------------------------------------------------------------------
test('compare targets: 2 or 3 chosen, model optional', () => {
  assert.equal(A.cleanTargets([{ backend: 'claude', on: true }]).error, 'Choose at least 2 AIs.');
  assert.equal(A.cleanTargets(Array(4).fill(0).map((_, i) => ({ backend: A.BACKENDS[i], on: true }))).error, 'Choose at most 3 AIs.');
  assert.deepEqual(A.cleanTargets([{ backend: 'claude', on: true, model: ' opus ' }, { backend: 'codex', on: true }, { backend: 'kiro', on: false }]).targets,
    [{ backend: 'claude', model: 'opus' }, { backend: 'codex' }]);
});

test('compare card state follows the engine events', () => {
  const st = A.createCompare();
  const plan = { event: 'agents_plan', compare: true, agents: [{ agent_id: 'a1', label: 'Claude Code', backend: 'claude', model: '' }, { agent_id: 'a2', label: 'Codex', backend: 'codex', model: 'x' }] };
  assert.equal(A.compareApply(st, { ...plan, compare: false }, 0), false, 'a normal plan is not a compare');
  assert.equal(A.compareApply(st, plan, 1000), true);
  A.compareApply(st, { event: 'agent_text', agent_id: 'a1', text: 'hi ' }, 1100);
  A.compareApply(st, { event: 'agent_done', agent_id: 'a1', status: 'done', text: 'final', detail: '', elapsed_ms: 5000, changed_files: ['a.js'] }, 6000);
  A.compareApply(st, { event: 'agent_done', agent_id: 'a2', status: 'error', text: '', detail: 'boom', elapsed_ms: 900, changed_files: [] }, 2000);
  assert.deepEqual(st.agents.map((a) => a.status), ['done', 'failed']);
  assert.equal(st.agents[0].text, 'final');
  assert.equal(st.done, false);
  A.compareApply(st, { event: 'compare_done', agents: [{ agent_id: 'a1', status: 'done', elapsed_ms: 5100, changed_files: ['a.js'], diffstat: { files: 1, additions: 3, deletions: 1 }, diff: ['@@ -1 +1 @@', '-a', '+b'] }] }, 7000);
  assert.equal(st.done, true);
  assert.equal(A.fmtStat(st.agents[0].stat, st.agents[0].files), '1 file +3 -1');
  assert.equal(A.fmtStat(null, []), 'no changes');
  assert.equal(st.agents[0].ms, 5100);
  assert.equal(A.compareApply(st, { event: 'agent_done', agent_id: 'a1', status: 'error' }, 9000), false, 'a later run reusing a1 does not touch the finished compare');
  assert.equal(st.agents[0].status, 'done');
});

test('a stopped compare marks running columns as stopped', () => {
  const st = A.createCompare();
  A.compareApply(st, { event: 'agents_plan', compare: true, agents: [{ agent_id: 'a1', label: 'X', backend: 'claude' }, { agent_id: 'a2', label: 'Y', backend: 'codex' }] }, 0);
  assert.equal(A.compareApply(st, { event: 'done' }, 3000), true);
  assert.deepEqual(st.agents.map((a) => [a.status, a.ms]), [['stopped', 3000], ['stopped', 3000]]);
});

test('auto-review text for the approval card', () => {
  assert.equal(A.reviewLine({ decision: 'APPROVE', reason: 'Runs the unit tests only.' }), 'Auto-approved: Runs the unit tests only');
  assert.equal(A.reviewLine({ decision: 'ASK', reason: 'It deletes or removes files.' }), 'Reviewer asks you: It deletes or removes files');
  assert.equal(A.reviewLine({ decision: 'MAYBE', reason: 'x' }), '');
  assert.equal(A.reviewLine({}), '');
});

test('schedule form turns into the payload, or says what is missing', () => {
  const f = { title: ' Daily ', prompt: 'Go', root: 'C:\\app', backend: 'codex', access: 'edit', mode: 'days', days: [1, 2], time: '08:15', enabled: true };
  assert.deepEqual(A.scheduleForm(f).value, { title: 'Daily', prompt: 'Go', root: 'C:\\app', backend: 'codex', access: 'edit', deliver: 'desktop', mode: 'days', enabled: true, days: [1, 2], time: '08:15' });
  assert.equal(A.scheduleForm({ ...f, id: 'abcdef12-1' }).value.id, 'abcdef12-1');
  assert.deepEqual(A.scheduleForm({ ...f, mode: 'hours', everyHours: '6' }).value.everyHours, 6);
  for (const [patch, text] of [[{ title: ' ' }, /title/], [{ prompt: '' }, /prompt/], [{ root: '' }, /folder/], [{ backend: 'x' }, /AI/], [{ days: [] }, /day/], [{ time: '8:15' }, /time/], [{ mode: 'hours', everyHours: '0' }, /Hours/]]) {
    assert.match(A.scheduleForm({ ...f, ...patch }).error, text);
  }
  assert.equal(A.scheduleForm({ ...f, access: 'yolo' }).value.access, 'read', 'anything but auto stays plan');
});

test('dates and chips', () => {
  const now = d(2026, 12, 23, 12);
  assert.equal(A.fmtWhen(d(2026, 12, 23, 9).getTime(), now), 'Today 09:00');
  assert.equal(A.fmtWhen(d(2026, 12, 24, 9).getTime(), now), 'Tomorrow 09:00');
  assert.equal(A.fmtWhen(d(2026, 12, 22, 9).getTime(), now), 'Yesterday 09:00');
  assert.equal(A.fmtWhen(d(2026, 12, 28, 9).getTime(), now), 'Mon 28 Dec 09:00');
  assert.equal(A.fmtWhen(NaN, now), '-');
  assert.equal(A.scheduleChip({ enabled: false }), 'OFF');
  assert.equal(A.scheduleChip({ enabled: true, running: true }), 'RUNNING');
  assert.equal(A.scheduleChip({ enabled: true, lastRun: { status: 'error' } }), 'FAILED');
  assert.equal(A.scheduleChip({ enabled: true }), 'ON');
  assert.equal(A.describeSchedule(days()), S.describe(days()));
});
