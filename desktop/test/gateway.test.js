'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const v = require('../src/lib/validate');
const gv = require('../src/lib/gatewayvalidate');
const { createStore } = require('../src/lib/gatewaystore');
const { GatewayProc, deliverOnce } = require('../src/lib/gatewayproc');
const { register } = require('../src/gateway');
const ui = require('../renderer/features/gateway.js');
const { createScheduler } = require('../src/lib/scheduler');

const bad = (fn, ...a) => assert.throws(() => fn(...a), v.ValidationError);
const TOKEN = '123456789:AAH-fake_token_for_tests_0123456789';
const SLACK = 'https://hooks.slack.com/services/T000/B000/abcdefgh';

const fakeCrypto = { available: () => true, encrypt: (s) => Buffer.from('X' + s).toString('base64'), decrypt: (b) => Buffer.from(b, 'base64').toString().slice(1) };
function memory(initial = {}) {
  let data = { ...initial };
  return { read: () => data, write: (p) => { data = { ...data, ...p }; return data; }, dump: () => data };
}

// -- validators ----------------------------------------------------------------------
test('gatewaySave accepts what the page sends and rejects junk', () => {
  const r = gv.gatewaySave({ telegramToken: TOKEN, root: 'C:\\proj', auto: true, backend: 'codex', slack: SLACK, voiceKey: 'sk-abc', voiceBaseUrl: 'https://api.example.test/v1/' });
  assert.equal(r.secrets.telegramToken, TOKEN);
  assert.equal(r.voiceBaseUrl, 'https://api.example.test/v1');
  assert.deepEqual(gv.gatewaySave({ clear: ['slack', 'slack'] }).clear, ['slack']);
  bad(gv.gatewaySave, null);
  bad(gv.gatewaySave, { telegramToken: 'nope' });
  bad(gv.gatewaySave, { auto: 'yes' });
  bad(gv.gatewaySave, { backend: 'gemini' });
  bad(gv.gatewaySave, { clear: ['root'] });
  bad(gv.gatewaySave, { slack: 'https://evil.test/services/a' });
  bad(gv.gatewaySave, { slack: 'http://hooks.slack.com/services/a' });
  bad(gv.gatewaySave, { slack: 'https://hooks.slack.com.evil.test/services/a' });
  bad(gv.gatewaySave, { discord: 'https://discord.com/other' });
  bad(gv.gatewaySave, { voiceBaseUrl: 'http://api.example.test/v1' });
  assert.equal(gv.gatewaySave({ voiceBaseUrl: 'http://localhost:8080/v1' }).voiceBaseUrl, 'http://localhost:8080/v1');
  bad(gv.gatewaySave, { root: 'a\u0001b' });
});

test('pair, unpair and test payloads', () => {
  assert.deepEqual(gv.gatewayPair({ code: '012345', accept: false }), { code: '012345', accept: false });
  for (const p of [{ code: '1234', accept: true }, { code: 'abcdef', accept: true }, { code: '123456' }, null]) bad(gv.gatewayPair, p);
  assert.deepEqual(gv.gatewayUnpair({ userId: 7 }), { userId: 7, platform: 'telegram' });
  for (const p of [{ userId: 0 }, { userId: '7' }, { userId: 1.5 }]) bad(gv.gatewayUnpair, p);
  assert.deepEqual(gv.gatewayTest({ target: 'teams' }), { target: 'teams' });
  bad(gv.gatewayTest, { target: 'fax' });
});

test('schedules carry a validated deliver target', () => {
  const base = { title: 't', prompt: 'p', root: 'C:\\x', backend: 'codex', mode: 'hours', everyHours: 2 };
  assert.equal(v.schedule(base).deliver, 'desktop');
  assert.equal(v.schedule({ ...base, deliver: 'slack' }).deliver, 'slack');
  bad(v.schedule, { ...base, deliver: 'fax' });
});

// -- store ---------------------------------------------------------------------------
test('store encrypts secrets and the public view never carries them', () => {
  const m = memory();
  const s = createStore({ ...m, crypto: fakeCrypto });
  s.save({ root: 'C:\\proj', auto: false, secrets: { telegramToken: TOKEN, slack: SLACK, voiceKey: 'sk-voice-0123456789' } });
  const raw = JSON.stringify(m.dump());
  for (const secret of [TOKEN, SLACK, 'sk-voice-0123456789']) assert.ok(!raw.includes(secret), 'secret stored in clear text');
  const view = JSON.stringify(s.view());
  for (const secret of [TOKEN, SLACK, 'sk-voice-0123456789']) assert.ok(!view.includes(secret), 'secret in the public view');
  assert.equal(s.view().telegram.tokenSet, true);
  assert.equal(s.view().telegram.tokenHint, '6789');
  assert.equal(s.view().hooks.slack.host, 'hooks.slack.com');
  assert.equal(s.view().hooks.discord.set, false);
  const cfg = s.config('');
  assert.equal(cfg.telegram.token, TOKEN);
  assert.equal(cfg.webhooks.slack, SLACK);
  s.save({ secrets: {} });                     // an empty field keeps what is saved
  assert.equal(s.config('').telegram.token, TOKEN);
  s.save({ clear: ['telegramToken'] });
  assert.equal(s.view().telegram.tokenSet, false);
});

test('store refuses to save secrets without secure storage and keeps the fallback root', () => {
  const s = createStore({ ...memory(), crypto: { available: () => false, encrypt: () => '', decrypt: () => '' } });
  assert.throws(() => s.save({ secrets: { telegramToken: TOKEN } }), /Secure storage/);
  assert.equal(s.config('C:\\last').telegram.root, 'C:\\last');
});

test('store keeps the allow-list and the autostart flag', () => {
  const s = createStore({ ...memory(), crypto: fakeCrypto });
  s.setAllow([{ id: 5, name: 'a' }, { id: -1, name: 'bad' }, { id: 'x' }]);
  assert.deepEqual(s.allow(), [{ id: 5, name: 'a' }]);
  s.setAutostart(true);
  assert.equal(s.view().autostart, true);
});

// -- process (a node stub plays the gateway) ---------------------------------------------
const STUB = path.join(os.tmpdir(), 'jade-gw-stub.js');
fs.writeFileSync(STUB, `
const rl = require('node:readline').createInterface({ input: process.stdin });
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
if (process.argv.includes('deliver')) {
  let s = ''; process.stdin.on('data', (d) => { s += d; }); process.stdin.on('end', () => { const r = JSON.parse(s); out({ ok: r.target !== 'fax', sent: 1, error: r.target === 'fax' ? 'unknown target ' + r.config.telegram.token : '' }); });
} else {
  rl.on('line', (l) => {
    const m = JSON.parse(l);
    if (m.type === 'config') (m.channels || ['telegram']).forEach((p) => out({ event: 'gateway_status', platform: p, state: 'running', bot: p === 'telegram' ? 'stub_bot' : 'stub_' + p, token_seen: m.config.telegram.token ? 'yes' : 'no' }));
    else if (m.type === 'stop') { out({ event: 'gateway_status', platform: 'telegram', state: 'stopped' }); process.exit(0); }
    else out({ event: 'gateway_message', platform: 'telegram', direction: 'in', who: 'x', text: l, at: 1 });
  });
}
`);
const stubPython = { cmd: process.execPath, args: [STUB] };

test('GatewayProc: config goes over stdin, events come back, stop is clean', async () => {
  const p = new GatewayProc({ enginePath: __dirname, python: stubPython, args: [STUB], stopWaitMs: 5000 });
  const events = [];
  p.on('event', (e) => events.push(e));
  p.start({ telegram: { token: TOKEN } });
  const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i += 1) await new Promise((r) => setTimeout(r, 50)); };
  await until(() => events.length);
  assert.equal(events[0].bot, 'stub_bot');
  assert.equal(events[0].token_seen, 'yes');
  assert.throws(() => p.start({}), /already running/);
  p.command({ type: 'pair_confirm', code: '123456' });
  await until(() => events.length > 1);
  assert.ok(events[1].text.includes('pair_confirm'));
  await p.stop();
  assert.equal(p.running, false);
  assert.throws(() => p.command({ type: 'x' }), /not running/);
});

test('deliverOnce returns the helper answer and redacts errors', async () => {
  const ok = await deliverOnce({ enginePath: __dirname, python: stubPython, config: {}, target: 'slack', title: 't', text: 'x' });
  assert.deepEqual(ok, { ok: true, sent: 1, error: '' });
  const no = await deliverOnce({ enginePath: __dirname, python: { cmd: process.execPath, args: [STUB] }, config: { telegram: { token: TOKEN } }, target: 'fax', title: 't', text: 'x' });
  assert.equal(no.ok, false);
  const gone = await deliverOnce({ enginePath: __dirname, python: { cmd: 'definitely-not-a-program-xyz', args: [] }, config: {}, target: 'slack', title: 't', text: 'x' });
  assert.equal(gone.ok, false);
});

// -- main-process wiring (fake IPC) ----------------------------------------------------------
function wire(extra = {}) {
  const m = memory({ lastRoot: 'C:\\last' });
  const handlers = {};
  const sent = [];
  const procs = [];
  const delivered = [];
  const api = register({
    handle: (ch, fn) => { handlers[ch] = fn; }, send: (ch, p) => sent.push(p), readSettings: m.read, writeSettings: m.write, crypto: fakeCrypto,
    getPython: () => stubPython, enginePath: () => __dirname, home: () => __dirname, folderExists: (f) => f !== 'C:\\missing',
    makeProc: () => { const p = new GatewayProc({ enginePath: __dirname, python: stubPython, args: [STUB], stopWaitMs: 5000 }); procs.push(p); return p; },
    deliver: async (o) => { delivered.push(o); return { ok: true, sent: 1, error: '' }; }, ...extra,
  });
  return { api, call: (n, p) => handlers['jade:' + n](p), sent, procs, delivered, m };
}

test('gateway IPC: needs a token and a folder, starts, pairs, stops', async () => {
  const w = wire();
  await assert.rejects(() => w.call('gatewayStart'), /bot token/);
  await w.call('gatewaySave', { telegramToken: TOKEN, root: 'C:\\proj', slack: SLACK });
  await assert.rejects(() => w.call('gatewaySave', { root: 'C:\\missing' }), /does not exist/);
  const snap = await w.call('gatewayState');
  assert.equal(snap.telegram.tokenSet, true);
  assert.ok(!JSON.stringify(snap).includes(TOKEN));
  await assert.rejects(() => w.call('gatewayPair', { code: '123456', accept: true }), /not running/);
  await w.call('gatewayStart');
  for (let i = 0; i < 100 && w.api.snapshot().run.state !== 'running'; i += 1) await new Promise((r) => setTimeout(r, 50));
  assert.equal(w.api.snapshot().run.bot, 'stub_bot');
  assert.equal(w.m.dump().gateway.autostart, true);
  w.api.feed({ event: 'pair_request', code: '482913', user_id: 99, name: 'maria', at: 1 });
  assert.equal(w.api.snapshot().pending[0].code, '482913');
  w.api.feed({ event: 'allow_changed', allow: [{ id: 99, name: 'maria' }] });
  w.api.feed({ event: 'pair_done', code: '482913', user_id: 99 });
  assert.deepEqual(w.api.snapshot().telegram.allow, [{ id: 99, name: 'maria' }]);
  assert.equal(w.api.snapshot().pending.length, 0);
  w.api.feed({ event: 'gateway_message', platform: 'telegram', direction: 'in', who: 'maria', text: 'hi', at: 2 });
  assert.equal(w.api.snapshot().messages[0].text, 'hi');
  await w.call('gatewayPair', { code: '482913', accept: true });
  await w.call('gatewaySave', { auto: true });
  await w.call('gatewayStop');
  assert.equal(w.api.snapshot().run.state, 'stopped');
  assert.equal(w.m.dump().gateway.autostart, false);
  assert.ok(w.sent.some((e) => e.event === 'gateway_update'));
});

test('gateway IPC: test messages and schedule delivery go through deliver with redacted text', async () => {
  const w = wire();
  await w.call('gatewaySave', { telegramToken: TOKEN, slack: SLACK });
  const r = await w.call('gatewayTest', { target: 'slack' });
  assert.equal(r.ok, true);
  assert.equal(w.delivered[0].target, 'slack');
  assert.equal(w.delivered[0].config.webhooks.slack, SLACK);
  await w.api.deliverTo('telegram', 'Nightly', 'key sk-ant-ABCDEFGH12345678 done');
  assert.ok(!w.delivered[1].text.includes('sk-ant-ABCDEFGH12345678'));
  await assert.rejects(() => w.call('gatewayTest', { target: 'fax' }), v.ValidationError);
});

test('unpair while stopped edits the saved allow-list', async () => {
  const w = wire();
  w.api.store.setAllow([{ id: 5, name: 'a' }, { id: 6, name: 'b' }]);
  const snap = await w.call('gatewayUnpair', { userId: 5 });
  assert.deepEqual(snap.telegram.allow, [{ id: 6, name: 'b' }]);
});

// -- scheduler passes the delivery target and the answer ---------------------------------------
test('the scheduler hands deliver and the final text to notify', async () => {
  const list = [{ id: 'abcdef12', title: 'Nightly', prompt: 'p', root: '/x', backend: 'codex', access: 'read', deliver: 'slack', enabled: true, mode: 'hours', everyHours: 1, createdAt: 0 }];
  const notes = [];
  const EventEmitter = require('node:events');
  const makeEngine = () => {
    const e = new EventEmitter();
    e.proc = {};
    e.start = async () => {};
    e.request = async (type) => { if (type === 'send') setImmediate(() => e.emit('event', { event: 'done', status: 'done', text: 'the answer', detail: '' })); if (type === 'shutdown') setImmediate(() => e.emit('exit')); return {}; };
    return e;
  };
  const s = createScheduler({ read: () => list, write: () => {}, exists: () => true, makeEngine, changed: () => {}, notify: (n) => notes.push(n), now: () => new Date(2026, 0, 1, 12), stopWaitMs: 200 });
  s.runNow('abcdef12');
  await s.idle();
  assert.equal(notes[0].deliver, 'slack');
  assert.equal(notes[0].text, 'the answer');
});

// -- renderer helpers --------------------------------------------------------------------
test('cards describe each platform', () => {
  const d = { run: { state: 'running', bot: 'jade_bot', detail: '' }, telegram: { tokenSet: true }, hooks: { slack: { set: true, host: 'hooks.slack.com', hint: 'abcd' }, discord: { set: false }, teams: { set: false } } };
  const c = ui.cards(d);
  assert.deepEqual(c.map((x) => x.id), ['telegram', 'slack', 'teams', 'discord']);
  assert.deepEqual(c[0].chip, { label: 'Running', kind: 'pass' });
  assert.equal(c[0].detail, '@jade_bot');
  assert.equal(c[1].chip.label, 'Webhook');          // only the old incoming webhook: notifications, no two-way chat
  assert.equal(c[2].chip.label, 'Not set');
  assert.equal(c[3].chip.label, 'Not set');
  const two = ui.cards({ ...d, channels: { slack: { state: 'running', bot: 'jade' }, teams: { state: 'stopped' } }, slack: { botSet: true, appSet: true }, teams: { signedIn: true, chatId: '48:notes', chatLabel: 'Notes' } });
  assert.deepEqual(two[1].chip, { label: 'Running', kind: 'pass' });
  assert.equal(two[1].detail, '@jade');
  assert.deepEqual([two[2].chip.label, two[2].detail], ['Stopped', 'Notes']);
  assert.equal(ui.cards({ ...d, channels: { slack: { state: 'error', detail: 'Slack rejected the bot token.' } } })[1].chip.label, 'Error');
  assert.equal(ui.cards({ ...d, slack: { botSet: true, appSet: true }, channels: { slack: { state: 'error', detail: 'Slack rejected the bot token.' } } })[1].detail, 'Slack rejected the bot token.');
  assert.equal(ui.cards({ run: { state: 'error', detail: 'bad token' }, telegram: { tokenSet: true }, hooks: {} })[0].detail, 'bad token');
  assert.equal(ui.cards({ run: { state: 'stopped' }, telegram: { tokenSet: false }, hooks: {} })[0].chip.label, 'Not set');
});

test('forms are checked before they are sent', () => {
  assert.ok(ui.telegramForm({ token: 'abc' }).error);
  const ok = ui.telegramForm({ token: TOKEN, root: 'C:\\p', auto: true, backend: 'codex', voiceKey: ' k ', voiceBaseUrl: '' });
  assert.equal(ok.value.telegramToken, TOKEN);
  assert.equal(ok.value.voiceKey, 'k');
  assert.equal(ui.telegramForm({ token: '', root: 'C:\\p' }).value.telegramToken, undefined);
  assert.ok(ui.hookForm('slack', 'https://example.test/x').error);
  assert.deepEqual(ui.hookForm('slack', SLACK).value, { slack: SLACK });
  assert.ok(ui.hookForm('discord', '').error);
  assert.match(ui.pairAge(Date.now() - 2 * 60000, Date.now()), /expires in 8 minutes/);
});
