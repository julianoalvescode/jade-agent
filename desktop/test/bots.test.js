'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const v = require('../src/lib/validate');
const bv = require('../src/lib/botsvalidate');
const { createStore } = require('../src/lib/botsstore');
const { register } = require('../src/bots');
const ui = require('../renderer/features/bots.js');

const bad = (fn, ...a) => assert.throws(() => fn(...a), v.ValidationError);
const fakeCrypto = { available: () => true, encrypt: (s) => Buffer.from('X' + s).toString('base64'), decrypt: (b) => Buffer.from(b, 'base64').toString().slice(1) };
const memory = () => { let d = {}; return { read: () => d, write: (p) => { d = { ...d, ...p }; return d; }, dump: () => d }; };

const EMAIL = { name: 'Fixes', source: 'email', root: '/p', allow: ['Boss@Example.com'], prefix: '[jade]' };

test('rule validation: yolo never, allow-list needed, PR only with edit, schedule shape', () => {
  const ok = bv.rule(EMAIL);
  assert.equal(ok.access, 'read');
  assert.deepEqual(ok.allow, ['boss@example.com']);
  bad(bv.rule, { ...EMAIL, access: 'yolo' });
  bad(bv.rule, { ...EMAIL, access: 'root' });
  bad(bv.rule, { ...EMAIL, allow: [] });
  bad(bv.rule, { ...EMAIL, allow: ['not-an-address'] });
  bad(bv.rule, { ...EMAIL, prefix: '"] OR ALL' });
  bad(bv.rule, { ...EMAIL, openPr: true }); // plan mode changes nothing
  assert.equal(bv.rule({ ...EMAIL, access: 'edit', openPr: true }).openPr, true);
  bad(bv.rule, { ...EMAIL, perHour: 31 });
  bad(bv.rule, { name: 'S', source: 'schedule', root: '/p', prompt: 'x', schedule: { mode: 'days', days: [9], time: '09:00' } });
  assert.deepEqual(bv.rule({ name: 'S', source: 'schedule', root: '/p', prompt: 'x', schedule: { mode: 'hours', everyHours: 6 } }).schedule, { mode: 'hours', everyHours: 6 });
  assert.deepEqual(bv.rule({ name: 'T', source: 'telegram', root: '/p', allow: [5, 5] }).allow, [5]);
  bad(bv.mail, { imap: { host: 'a b', port: 993, user: 'u' } });
  assert.equal(bv.mail({ imap: { host: 'imap.example.com', port: 993, user: 'u' }, imapPassword: 'pw' }).secrets.imapPassword, 'pw');
});

test('store: passwords are encrypted, the page view never has them', () => {
  const m = memory();
  const s = createStore({ read: m.read, write: m.write, crypto: fakeCrypto });
  s.saveMail({ imap: { host: 'h.example.com', port: 993, user: 'u' }, secrets: { imapPassword: 'hunter2' }, clear: [] });
  assert.ok(!JSON.stringify(m.dump()).includes('hunter2'));
  assert.ok(!JSON.stringify(s.view()).includes('hunter2'));
  assert.equal(s.view().mail.imapSet, true);
  assert.equal(s.mailConfig().imap.password, 'hunter2');
  const off = createStore({ read: m.read, write: m.write, crypto: { available: () => false } });
  assert.throws(() => off.saveMail({ secrets: { smtpPassword: 'x' } }), /Secure storage/);
});

function fakeEngine(script) {
  const e = new EventEmitter();
  e.proc = {};
  e.calls = [];
  e.start = async () => {};
  e.request = async (type, payload) => {
    e.calls.push({ type, payload });
    if (type === 'workspace_create') return { workspace: { id: 'a1b2c3d4e5f6', name: payload.name, branch: 'jade/' + payload.name, path: '/ws/' + payload.name, changed: script.changed ?? 0 } };
    if (type === 'send') setTimeout(() => { if (script.approval) e.emit('event', { event: 'approval_request', approval_id: 3, prompt: 'rm -rf' }); e.emit('event', { event: 'done', status: script.status || 'done', text: script.text || 'All good.' }); }, 5);
    return {};
  };
  return e;
}

function setup(script = {}, extra = {}) {
  const m = memory(); const sent = []; const calls = []; const handlers = {}; const engines = [];
  const deps = {
    handle: (n, fn) => { handlers[n] = fn; }, send: () => {}, readSettings: m.read, writeSettings: m.write, crypto: fakeCrypto, timers: false,
    call: async (type, payload) => { calls.push({ type, payload }); if (type === 'bots_poll') return extra.poll || { mails: [] }; if (type === 'workspace_pr') return { url: 'https://github.com/o/r/pull/9' }; return {}; },
    makeEngine: () => { const e = fakeEngine(script); engines.push(e); return e; },
    deliverTelegram: async (t, text) => { sent.push({ t, text }); return { ok: true }; }, folderExists: () => true, now: extra.now,
  };
  const api = register(deps);
  return { api, m, sent, calls, handlers, engines };
}

const mailRule = (s, over = {}) => { const clean = { ...bv.rule({ ...EMAIL, ...over }) }; return s.api.store.saveRule(clean); };

test('an accepted mail makes a workspace, runs in plan mode, and replies by email', async () => {
  const s = setup();
  s.api.store.saveMail({ smtp: { host: 's.example.com', port: 465, user: 'bot@example.com', from: 'bot@example.com' }, secrets: { smtpPassword: 'pw' }, clear: [] });
  const rule = mailRule(s);
  const r = s.api.submit(rule, { source: 'email', from: 'boss@example.com', subject: '[jade] fix', text: 'Fix the footer', messageId: '<a@b>' });
  assert.equal(r.ok, true);
  await s.api.idle();
  const e = s.engines[0];
  assert.equal(e.calls.find((c) => c.type === 'workspace_create').payload.root, '/p');
  const start = e.calls.find((c) => c.type === 'start_session').payload;
  assert.equal(start.access, 'read');
  assert.ok(start.root.startsWith('/ws/bot-fixes-'));
  assert.ok(e.calls.find((c) => c.type === 'send').payload.text.includes('Fix the footer'));
  const reply = s.calls.find((c) => c.type === 'bots_reply').payload;
  assert.equal(reply.to, 'boss@example.com');
  assert.match(reply.body, /All good\./);
  assert.match(reply.body, /Plan mode/);
  assert.equal(s.api.store.runs()[0].status, 'done');
});

test('rate limit: the fifth task in an hour is not started', async () => {
  const s = setup();
  const rule = mailRule(s, { perHour: 2 });
  assert.equal(s.api.submit(rule, { source: 'email', from: 'boss@example.com', text: 'a' }).ok, true);
  assert.equal(s.api.submit(rule, { source: 'email', from: 'boss@example.com', text: 'b' }).ok, true);
  const third = s.api.submit(rule, { source: 'email', from: 'boss@example.com', text: 'c' });
  assert.equal(third.ok, false);
  assert.match(third.reason, /rate limit/);
  await s.api.idle();
  assert.equal(s.engines.length, 2);
});

test('approvals nobody can answer are refused; a failed run still replies', async () => {
  const s = setup({ approval: true, status: 'error', text: '' });
  const rule = mailRule(s, { access: 'edit' });
  s.api.submit(rule, { source: 'email', from: 'boss@example.com', text: 'do it' });
  await s.api.idle();
  const denied = s.engines[0].calls.find((c) => c.type === 'approve');
  assert.deepEqual(denied.payload, { approval_id: 3, answer: 'n' });
  assert.equal(s.api.store.runs()[0].status, 'error');
});

test('edit mode with openPr opens a draft PR and puts the link in the reply', async () => {
  const s = setup({ changed: 2 });
  s.api.store.saveMail({ smtp: { host: 's.example.com', port: 465, user: 'bot@example.com', from: 'bot@example.com' }, secrets: { smtpPassword: 'pw' }, clear: [] });
  const rule = mailRule(s, { access: 'edit', openPr: true });
  s.api.submit(rule, { source: 'email', from: 'boss@example.com', subject: 's', text: 'change it' });
  await s.api.idle();
  const pr = s.calls.find((c) => c.type === 'workspace_pr').payload;
  assert.equal(pr.draft, true);
  assert.match(s.calls.find((c) => c.type === 'bots_reply').payload.body, /pull\/9/);
});

test('a rule that somehow carries yolo never starts a session', async () => {
  const s = setup();
  const rule = { ...mailRule(s), access: 'yolo' };
  s.api.submit(rule, { source: 'email', from: 'boss@example.com', text: 'x' });
  await s.api.idle();
  assert.equal(s.engines.length, 0); // refused before any engine or workspace exists
  assert.equal(s.api.store.runs()[0].status, 'error');
});

test('mail poll: only accepted mails run, each once; ignored ones stay in the inbox log and unread', async () => {
  const poll = { mails: [
    { uid: '1', messageId: '<m1>', from: 'boss@example.com', subject: '[jade] go', status: 'accepted', rule: null, body: 'Do X' },
    { uid: '2', messageId: '<m2>', from: 'spam@evil.test', subject: '[jade] win', status: 'ignored', reason: 'not on the allow-list' },
  ] };
  const s = setup({}, { poll });
  s.api.store.saveMail({ imap: { host: 'i.example.com', port: 993, user: 'bot@example.com', mailbox: 'INBOX' }, secrets: { imapPassword: 'pw' }, clear: [] });
  const rule = mailRule(s); poll.mails[0].rule = rule.id;
  await s.api.pollMail();
  await s.api.idle();
  assert.equal(s.engines.length, 1);
  const marked = s.calls.find((c) => c.type === 'bots_mark_seen').payload.uids;
  assert.deepEqual(marked, ['1']);
  assert.equal(s.api.store.inbox().find((x) => x.key === '<m2>').status, 'ignored');
  await s.api.pollMail(); // the same mail again: not run twice
  await s.api.idle();
  assert.equal(s.engines.length, 1);
  assert.ok(!JSON.stringify(s.calls.filter((c) => c.type !== 'bots_poll' && c.type !== 'bots_mark_seen' && c.type !== 'bots_reply')).includes('pw'));
});

test('telegram: /task from a paired user runs a telegram rule and replies there; others are logged', async () => {
  const s = setup();
  s.api.store.saveRule(bv.rule({ name: 'TG', source: 'telegram', root: '/p', allow: [11] }));
  s.api.onGatewayEvent({ event: 'gateway_task', user_id: 99, name: 'stranger', text: 'rm everything' });
  assert.equal(s.engines.length, 0);
  s.api.onGatewayEvent({ event: 'gateway_task', user_id: 11, name: 'me', text: 'explain the build' });
  await s.api.idle();
  assert.equal(s.engines.length, 1);
  assert.match(s.sent[0].text, /All good\./);
  assert.equal(s.api.store.inbox().length, 2);
});

test('schedule rules run when due', async () => {
  let t = new Date(2026, 11, 23, 3, 0, 0).getTime(); // a Wednesday
  const s = setup({}, { now: () => t });
  const rule = s.api.store.saveRule(bv.rule({ name: 'Night', source: 'schedule', root: '/p', prompt: 'review deps', schedule: { mode: 'days', days: [3], time: '02:00' } }));
  t += 1000; // after the rule was created, the 02:00 slot is in the past but older than creation: not due
  s.api.tick(); await s.api.idle();
  assert.equal(s.engines.length, 0);
  t += 24 * 3600000; // the next day has no slot (Thursday); a week later it is due
  t += 6 * 24 * 3600000;
  s.api.tick(); await s.api.idle();
  assert.equal(s.engines.length, 1);
  void rule;
});

test('page helpers', () => {
  assert.deepEqual(ui.parseSenders('A@b.co, c@d.org\nA@b.co').list, ['a@b.co', 'c@d.org']);
  assert.ok(ui.parseSenders('nope').error);
  assert.ok(ui.parseSenders('').error);
  assert.ok(ui.ruleForm({ name: 'x', source: 'email', root: '/p', allow: 'a@b.co', prefix: '"x', access: 'read' }).error);
  const ok = ui.ruleForm({ name: 'x', source: 'email', root: '/p', allow: 'a@b.co', prefix: '[jade]', access: 'edit', openPr: true, perHour: '3' });
  assert.equal(ok.value.openPr, true);
  assert.equal(ui.ruleForm({ name: 'x', source: 'email', root: '/p', allow: 'a@b.co', prefix: '[jade]', access: 'read', openPr: true }).value.openPr, false);
  assert.equal(ui.chip('error').kind, 'fail');
  assert.match(ui.summary({ source: 'telegram', allow: [], access: 'read', perHour: 4 }), /plan mode/);
});
