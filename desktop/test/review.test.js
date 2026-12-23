'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const v = require('../src/lib/validate');
const R = require('../renderer/features/review');
const A = require('../renderer/features/agents');

const bad = (fn, ...a) => assert.throws(() => fn(...a), v.ValidationError);

// -- validators --------------------------------------------------------------
test('reviewFile needs a relative path inside the project', () => {
  assert.deepEqual(v.reviewFile({ file: 'src/a.js' }), { file: 'src/a.js' });
  for (const p of [undefined, null, 'x', {}, { file: '' }, { file: 5 }, { file: '../x' }, { file: 'a/../../x' }, { file: '/etc/passwd' }, { file: 'C:\\x' }, { file: 'a\nb' }, { file: 'a\u0000b' }, { file: 'x'.repeat(1025) }]) bad(v.reviewFile, p);
});

test('reviewComments accepts 1 to 50 well formed comments only', () => {
  const ok = { file: 'a.js', line: 3, text: ' rename ' };
  assert.deepEqual(v.reviewComments({ comments: [ok] }), { comments: [{ file: 'a.js', line: 3, text: ' rename ' }] });
  assert.equal(v.reviewComments({ comments: Array(50).fill(ok) }).comments.length, 50);
  for (const p of [undefined, {}, { comments: 'x' }, { comments: [] }, { comments: Array(51).fill(ok) }, { comments: [null] }, { comments: [{ ...ok, line: 0 }] },
    { comments: [{ ...ok, line: 1.5 }] }, { comments: [{ ...ok, line: '3' }] }, { comments: [{ ...ok, text: '   ' }] }, { comments: [{ ...ok, text: 'x'.repeat(2001) }] },
    { comments: [{ ...ok, file: '../x' }] }, { comments: [{ ...ok, file: undefined }] }]) bad(v.reviewComments, p);
});

test('agentRef takes only an agent id like a1', () => {
  assert.deepEqual(v.agentRef({ agentId: 'a3' }), { agent_id: 'a3' });
  for (const p of [null, {}, { agentId: 'a' }, { agentId: 'A1' }, { agentId: '../a1' }, { agentId: 'a1;x' }, { agentId: 7 }]) bad(v.agentRef, p);
});

// -- diff line numbers ---------------------------------------------------------
test('parseLines numbers add and context lines from the hunk header', () => {
  const lines = ['--- a/a.js', '+++ b/a.js', '@@ -1,3 +1,4 @@', ' one', '-two', '+2', '+2b', ' three', '@@ -10,2 +11,2 @@', ' ten', '-x', '+y'];
  const got = R.parseLines(lines);
  assert.deepEqual(got.map((x) => x.kind), ['meta', 'meta', 'hunk', 'ctx', 'del', 'add', 'add', 'ctx', 'hunk', 'ctx', 'del', 'add']);
  assert.deepEqual(got.map((x) => x.new), [null, null, null, 1, null, 2, 3, 4, null, 11, null, 12]);
  assert.equal(got[4].old, 2);
});

test('parseLines handles new files without a hunk and "no newline" markers', () => {
  const got = R.parseLines(['+++ b/n.txt (new file)', '+a', '+b']);
  assert.deepEqual(got.map((x) => x.new), [null, 1, 2]);
  assert.equal(R.parseLines(['@@ -1 +1 @@', '-a', '\\ No newline at end of file', '+b'])[2].kind, 'meta');
  assert.deepEqual(R.parseLines(['Binary file']).map((x) => x.new), [null]);
  assert.deepEqual(R.parseLines(null), []);
});

// -- review message ------------------------------------------------------------
test('formatReview builds the same message the engine builds', () => {
  assert.equal(R.formatReview([{ file: 'src/a.py', line: 3, text: 'rename this' }, { file: 'b.js', line: 10, text: 'why?\nsecond line' }]),
    'Review comments:\nsrc/a.py:3: rename this\nb.js:10: why?\n  second line');
});

test('putComment adds, replaces the same line, ignores empty text and stops at the limit', () => {
  let l = R.putComment([], 'a.js', 3, '  fix  ');
  assert.deepEqual(l, [{ file: 'a.js', line: 3, text: 'fix' }]);
  l = R.putComment(l, 'a.js', 3, 'better');
  assert.deepEqual(l, [{ file: 'a.js', line: 3, text: 'better' }]);
  assert.equal(R.putComment(l, 'a.js', 4, '   '), l);
  let full = [];
  for (let i = 1; i <= R.MAX_COMMENTS; i += 1) full = R.putComment(full, 'a.js', i, 'x');
  assert.equal(full.length, R.MAX_COMMENTS);
  assert.equal(R.putComment(full, 'a.js', 99, 'x'), full);
  assert.equal(R.putComment(full, 'a.js', 1, 'changed').length, R.MAX_COMMENTS);
});

test('relTo makes project-relative forward-slash paths', () => {
  assert.equal(R.relTo('C:\\proj', 'C:\\proj\\src\\a.js'), 'src/a.js');
  assert.equal(R.relTo('/p', './src/a.js'), 'src/a.js');
  assert.equal(R.relTo('', 'src/a.js'), 'src/a.js');
});

// -- agent review state --------------------------------------------------------
const plan = { event: 'agents_plan', agents: [{ agent_id: 'a1', label: 'Tests', task: 't', write: true }, { agent_id: 'a2', label: 'Read', task: 't', write: false }] };

test('agent_review folds into the agent and filters the file list', () => {
  const st = A.create();
  A.apply(st, plan, 0);
  A.apply(st, { event: 'agent_start', agent_id: 'a1', label: 'Tests', workdir: 'C:\\w\\a1' }, 1);
  A.apply(st, { event: 'agent_done', agent_id: 'a1', status: 'done', changed_files: ['a.js'] }, 2);
  assert.ok(A.apply(st, { event: 'agent_review', agent_id: 'a1', state: 'conflict', files: ['a.js', 5], detail: 'x' }, 3));
  assert.deepEqual(st.agents[0].review, { state: 'conflict', files: ['a.js'], detail: 'x' });
  assert.ok(!A.apply(st, { event: 'agent_review', agent_id: 'a9', state: 'merged' }, 4));
});

test('reviewable needs a finished write agent with files, a worktree and no merge or discard yet', () => {
  const base = { write: true, status: 'done', files: ['a.js'], workdir: 'C:\\w\\a1', review: null };
  assert.ok(R.reviewable(base));
  assert.ok(R.reviewable({ ...base, status: 'failed' }));
  assert.ok(R.reviewable({ ...base, review: { state: 'conflict' } }));
  assert.ok(!R.reviewable({ ...base, status: 'running' }));
  assert.ok(!R.reviewable({ ...base, write: false }));
  assert.ok(!R.reviewable({ ...base, files: [] }));
  assert.ok(!R.reviewable({ ...base, workdir: '' }));
  assert.ok(!R.reviewable({ ...base, review: { state: 'merged' } }));
  assert.ok(!R.reviewable({ ...base, review: { state: 'discarded' } }));
  assert.ok(!R.reviewable(null));
});

// -- board reducer -------------------------------------------------------------
const agent = (id, over) => ({ id, label: 'Agent ' + id, status: 'done', write: true, files: ['a.js'], workdir: 'C:\\w\\' + id, review: null, ...over });
const titles = (col) => col.map((c) => c.title);

test('board sorts agents, approvals and sessions into the four columns', () => {
  const cols = R.buildBoard({
    agents: [agent('a1', { status: 'running' }), agent('a2'), agent('a3', { review: { state: 'conflict' } }), agent('a4', { review: { state: 'merged' } }), agent('a5', { write: false, files: [] }), agent('a6', { review: { state: 'discarded' } })],
    approvals: [{ approval_id: 7, prompt: 'Edit a.js? [y]es [n]o', agent_id: 'a1' }, { approval_id: 8, prompt: 'Run tests?' }],
    sessions: [{ id: '20260101-100000', title: 'Old chat', status: 'done', project: 'proj', time: '2026-01-01T10:00:00' }, { id: 's2', title: '', status: 'error' }],
  });
  assert.deepEqual(titles(cols.running), ['Agent a1']);
  assert.deepEqual(titles(cols.waiting), ['Edit a.js?', 'Run tests?']);
  assert.equal(cols.waiting[0].meta, 'Agent: Agent a1');
  assert.equal(cols.waiting[1].meta, 'Main chat');
  assert.deepEqual(titles(cols.review), ['Agent a2', 'Agent a3']);
  assert.equal(cols.review[1].tag, 'CONFLICT');
  assert.deepEqual(titles(cols.done), ['Agent a4', 'Agent a5', 'Agent a6', 'Old chat', 'Untitled']);
  assert.equal(cols.done[0].meta, 'Merged');
  assert.equal(cols.done[3].meta, '2026-01-01 10:00 \u00b7 proj');
  assert.equal(cols.done[4].tag, 'ERROR');
});

test('board prefers live renderer events over the engine snapshot and drops answered approvals', () => {
  const cols = R.buildBoard({
    snapshot: [{ agent_id: 'a1', label: 'Old', status: 'running', write: true, files: [], workdir: '', review: '' }, { agent_id: 'a2', label: 'Snap', status: 'done', write: true, files: ['x'], workdir: '/w/a2', review: 'merged' }],
    agents: [agent('a1', { label: 'Live', status: 'done' })],
    approvals: [{ approval_id: 1, prompt: 'A' }, { approval_id: 1, prompt: 'A again' }, { approval_id: 2, prompt: 'B' }], resolved: [2],
  });
  assert.deepEqual(titles(cols.review), ['Live']);
  assert.deepEqual(titles(cols.running), []);
  assert.deepEqual(titles(cols.done), ['Snap']);
  assert.equal(cols.done[0].meta, 'Merged');
  assert.deepEqual(titles(cols.waiting), ['A']);
});

test('board shows the busy chat as running, caps done and survives empty input', () => {
  const cols = R.buildBoard({ busy: true, session: { project: 'proj' }, sessions: Array.from({ length: 50 }, (_v, i) => ({ id: 's' + i, title: 't' + i, status: 'done' })) });
  assert.deepEqual(titles(cols.running), ['proj']);
  assert.equal(cols.done.length, 20);
  assert.deepEqual(R.buildBoard(), { running: [], waiting: [], review: [], done: [] });
  assert.deepEqual(R.buildBoard({ busy: true }).running, []);
});
