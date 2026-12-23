'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../renderer/features/agents');

const plan = { event: 'agents_plan', agents: [{ agent_id: 'a1', label: 'Renderer', task: 'Read the renderer', write: false }, { agent_id: 'a2', label: 'Tests', task: 'Write tests', write: true }] };

test('fmtElapsed shows m:ss and h:mm:ss', () => {
  assert.equal(A.fmtElapsed(0), '0:00');
  assert.equal(A.fmtElapsed(7400), '0:07');
  assert.equal(A.fmtElapsed(65000), '1:05');
  assert.equal(A.fmtElapsed(3723000), '1:02:03');
  for (const bad of [-5, NaN, undefined, null, 'x']) assert.equal(A.fmtElapsed(bad), '0:00');
});

test('cleanMode and cleanMax fall back to single and 3', () => {
  assert.equal(A.cleanMode('parallel'), 'parallel');
  assert.equal(A.cleanMode('x'), 'single');
  assert.equal(A.cleanMax(4), 4);
  assert.equal(A.cleanMax('2'), 2);
  assert.equal(A.cleanMax(9), 3);
});

test('a plan creates running agents, events fold into them and done freezes the timer', () => {
  const st = A.create();
  assert.ok(A.apply(st, plan, 1000));
  assert.equal(A.headerText(A.runAgents(st, 1)), '2 agents \u00b7 0 done');
  A.apply(st, { event: 'agent_start', agent_id: 'a1', label: 'Renderer', workdir: 'C:\\w\\a1' }, 2000);
  A.apply(st, { event: 'agent_text', agent_id: 'a1', text: 'Hel' }, 2100);
  A.apply(st, { event: 'agent_text', agent_id: 'a1', text: 'lo' }, 2200);
  A.apply(st, { event: 'agent_tool', agent_id: 'a1', name: 'read_file', detail: 'app.js' }, 2300);
  const a1 = st.agents[0];
  assert.equal(a1.text, 'Hello');
  assert.equal(a1.tool, 'read_file app.js');
  assert.equal(A.elapsedOf(a1, 5000), 3000);
  A.apply(st, { event: 'agent_done', agent_id: 'a1', status: 'done', text: 'Final', elapsed_ms: 4200, changed_files: ['a.js', 7] }, 9000);
  assert.equal(a1.status, 'done');
  assert.equal(a1.text, 'Final');
  assert.deepEqual(a1.files, ['a.js']);
  assert.equal(A.elapsedOf(a1, 99999), 4200);
  assert.equal(A.headerText(A.runAgents(st, 1)), '2 agents \u00b7 1 done');
  A.apply(st, { event: 'agent_done', agent_id: 'a2', status: 'error', detail: 'boom' }, 9500);
  assert.equal(st.agents[1].status, 'failed');
  A.apply(st, { event: 'agent_done', agent_id: 'a9', status: 'done' }, 9500); // unknown id is ignored
  assert.equal(st.agents.length, 2);
});

test('interrupted maps to stopped and the run end stops what still runs', () => {
  const st = A.create();
  A.apply(st, plan, 0);
  A.apply(st, { event: 'agent_done', agent_id: 'a1', status: 'interrupted' }, 500);
  assert.equal(st.agents[0].status, 'stopped');
  assert.ok(A.apply(st, { event: 'done', status: 'interrupted' }, 900));
  assert.equal(st.agents[1].status, 'stopped');
  assert.equal(st.agents[1].ms, 900);
  assert.ok(!A.apply(st, { event: 'done', status: 'done' }, 1000));
});

test('a later plan reuses ids in a new run and events go to the latest', () => {
  const st = A.create();
  A.apply(st, plan, 0);
  A.apply(st, plan, 100);
  A.apply(st, { event: 'agent_text', agent_id: 'a1', text: 'x' }, 200);
  assert.equal(A.runAgents(st, 1)[0].text, '');
  assert.equal(A.runAgents(st, 2)[0].text, 'x');
});

test('hostile events do not throw or add agents', () => {
  const st = A.create();
  assert.ok(!A.apply(st, null));
  assert.ok(!A.apply(st, { event: 'agent_text', agent_id: 5, text: 'x' }));
  A.apply(st, { event: 'agents_plan', agents: [null, { agent_id: 7 }, { agent_id: 'a1', label: 'x'.repeat(500) }] }, 0);
  assert.equal(st.agents.length, 1);
  assert.equal(st.agents[0].label.length, 80);
});