'use strict';
// Slack and Teams in the Gateway: validators, the encrypted store, IPC wiring, Away mode and the page helpers. No network, no Electron.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const v = require('../src/lib/validate');
const gv = require('../src/lib/gatewayvalidate');
const { createStore } = require('../src/lib/gatewaystore');
const { GatewayProc } = require('../src/lib/gatewayproc');
const { register } = require('../src/gateway');
const ui = require('../renderer/features/gateway.js');

const bad = (fn, ...a) => assert.throws(() => fn(...a), v.ValidationError);
const BOT = 'xoxb-' + '1234567890-abcdefghijklmnop';
const APP = 'xapp-' + '1-A0123456789-1234567890-abcdef0123';
const CLIENT = '11111111-2222-3333-4444-555555555555';
const RT = 'refresh-token-abcdefghijklmnopqrstuvwxyz';
const fakeCrypto = { available: () => true, encrypt: (s) => Buffer.from('X' + s).toString('base64'), decrypt: (b) => Buffer.from(b, 'base64').toString().slice(1) };
function memory(initial = {}) {
  let data = { ...initial };
  return { read: () => data, write: (p) => { data = { ...data, ...p }; return data; }, dump: () => data };
}

// -- validators ------------------------------------------------------------------------
test('slack tokens, teams settings and away mode are validated', () => {
  const r = gv.gatewaySave({ slackBot: BOT, slackApp: APP, teamsTenant: 'contoso.onmicrosoft.com', teamsClientId: CLIENT, away: { on: true, channels: ['slack', 'teams', 'slack'] } });
  assert.equal(r.secrets.slackBot, BOT);
  assert.equal(r.secrets.slackApp, APP);
  assert.equal(r.teamsTenant, 'contoso.onmicrosoft.com');
  assert.deepEqual(r.away, { on: true, channels: ['slack', 'teams'] });
  bad(gv.gatewaySave, { slackBot: APP });                   // the two token kinds cannot be swapped
  bad(gv.gatewaySave, { slackApp: BOT });
  bad(gv.gatewaySave, { slackBot: 'xoxb-short' });
  bad(gv.gatewaySave, { teamsClientId: 'not-a-guid' });
  bad(gv.gatewaySave, { teamsTenant: 'evil.test/../x' });
  bad(gv.gatewaySave, { teamsChatId: 'a b' });
  bad(gv.gatewaySave, { away: { on: 'yes', channels: [] } });
  bad(gv.gatewaySave, { away: { on: true, channels: ['fax'] } });
  assert.deepEqual(gv.gatewaySave({ clear: ['slackBot', 'slackApp'] }).clear, ['slackBot', 'slackApp']);
  bad(gv.gatewaySave, { clear: ['teamsRefresh'] });          // signing out has its own switch
  assert.equal(gv.gatewaySave({ signOut: true }).signOut, true);
});

test('channel, unpair and chat-pick payloads', () => {
  assert.deepEqual(gv.gatewayChannel({ platform: 'slack' }), { platform: 'slack' });
  bad(gv.gatewayChannel, { platform: 'discord' });
  assert.deepEqual(gv.gatewayUnpair({ userId: 'U05DEMO123', platform: 'slack' }), { userId: 'U05DEMO123', platform: 'slack' });
  bad(gv.gatewayUnpair, { userId: 5, platform: 'slack' });
  bad(gv.gatewayUnpair, { userId: 'a b', platform: 'teams' });
  bad(gv.gatewayUnpair, { userId: 'U1', platform: 'telegram' });
  assert.deepEqual(gv.gatewayTeamsPick({ id: '19:abc@unq.gbl.spaces', label: 'Jade' }), { id: '19:abc@unq.gbl.spaces', label: 'Jade' });
  bad(gv.gatewayTeamsPick, { id: '../../x y' });
});

// -- store -----------------------------------------------------------------------------------
test('store keeps Slack tokens and the Teams refresh token encrypted, and the view never shows them', () => {
  const m = memory();
  const s = createStore({ ...m, crypto: fakeCrypto });
  s.save({ root: 'C:\\proj', teamsTenant: 'organizations', teamsClientId: CLIENT, teamsChatId: '48:notes', teamsChatLabel: 'Notes', teamsMeId: 'ME', secrets: { slackBot: BOT, slackApp: APP }, clear: [] });
  s.setTeamsRefresh(RT);
  s.setAllowFor('slack', [{ id: 'U1', name: 'ju' }, { id: 'bad id', name: 'x' }]);
  s.setAllowFor('teams', [{ id: 'COLLEAGUE', name: 'c' }]);
  const raw = JSON.stringify(m.dump());
  for (const secret of [BOT, APP, RT]) assert.ok(!raw.includes(secret), 'secret stored in clear text');
  const view = JSON.stringify(s.view());
  for (const secret of [BOT, APP, RT]) assert.ok(!view.includes(secret), 'secret in the public view');
  assert.deepEqual(s.view().slack, { botSet: true, botHint: 'mnop', appSet: true, appHint: 'ef0123'.slice(-4), allow: [{ id: 'U1', name: 'ju' }] });
  assert.equal(s.view().teams.signedIn, true);
  assert.deepEqual(s.view().teams.allow, [{ id: 'COLLEAGUE', name: 'c' }]);
  const cfg = s.config('', [{ name: 'shop', root: 'C:\\shop' }]);
  assert.equal(cfg.slack.bot_token, BOT);
  assert.equal(cfg.slack.app_token, APP);
  assert.equal(cfg.teams.refresh_token, RT);
  assert.equal(cfg.teams.chat_id, '48:notes');
  assert.equal(cfg.slack.root, 'C:\\proj');
  assert.equal(cfg.slack.auto, false, 'plan mode unless the owner turns auto on');
  assert.deepEqual(cfg.workspaces, [{ name: 'shop', root: 'C:\\shop' }]);
  s.setTeamsRefresh('rotated-token-abcdefghijklmnopqrstu');
  assert.equal(s.config('').teams.refresh_token, 'rotated-token-abcdefghijklmnopqrstu');
  s.save({ signOut: true, secrets: {}, clear: ['teamsRefresh'] });
  assert.equal(s.view().teams.signedIn, false);
  assert.equal(s.view().teams.chatId, '');
  s.save({ away: { on: true, channels: ['slack', 'fax'] }, secrets: {}, clear: [] });
  assert.deepEqual(s.away(), { on: true, channels: ['slack'] });
});

// -- IPC wiring with a stub process ---------------------------------------------------------------
const STUB = path.join(os.tmpdir(), 'jade-gw-remote-stub.js');
fs.writeFileSync(STUB, `
const rl = require('node:readline').createInterface({ input: process.stdin });
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
rl.on('line', (l) => {
  const m = JSON.parse(l);
  if (m.type === 'config') (m.channels || []).forEach((p) => out({ event: 'gateway_status', platform: p, state: 'running', bot: 'stub_' + p, sawSlackToken: !!(m.config.slack && m.config.slack.bot_token) }));
  else if (m.type === 'stop') { out({ event: 'gateway_status', platform: 'telegram', state: 'stopped' }); process.exit(0); }
  else if (m.type === 'channel_start') out({ event: 'gateway_status', platform: m.platform, state: 'running', bot: 'stub_' + m.platform });
  else if (m.type === 'channel_stop') out({ event: 'gateway_status', platform: m.platform, state: 'stopped' });
  else out({ event: 'gateway_message', platform: 'slack', direction: 'in', who: 'x', text: l, at: 1 });
});
`);
const stubPython = { cmd: process.execPath, args: [STUB] };
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i += 1) await new Promise((r) => setTimeout(r, 30)); };

function wire() {
  const m = memory({ lastRoot: 'C:\\last', projects: { projects: [{ path: 'C:\\shop', name: 'shop' }, { path: 'C:\\blog' }] } });
  const handlers = {};
  const sent = []; const procs = []; const delivered = []; const approved = [];
  const api = register({
    handle: (ch, fn) => { handlers[ch] = fn; }, send: (ch, p) => sent.push(p), readSettings: m.read, writeSettings: m.write, crypto: fakeCrypto,
    getPython: () => stubPython, enginePath: () => __dirname, home: () => __dirname, folderExists: () => true,
    makeProc: () => { const p = new GatewayProc({ enginePath: __dirname, python: stubPython, args: [STUB], stopWaitMs: 5000 }); procs.push(p); return p; },
    deliver: async (o) => { delivered.push(o); return { ok: true, sent: 1, error: '', refreshToken: o.target === 'teams' ? 'rotated-after-delivery-0123456789' : undefined }; },
    approve: async (id, answer) => { approved.push([id, answer]); },
  });
  return { api, call: (n, p) => handlers['jade:' + n](p), sent, procs, delivered, approved, m, handlers };
}

test('slack channel: needs both tokens, starts with them over stdin, pairs, stops', async () => {
  const w = wire();
  await assert.rejects(() => w.call('gatewayChannelStart', { platform: 'slack' }), /Slack bot token/);
  await w.call('gatewaySave', { slackBot: BOT, slackApp: APP });
  await assert.rejects(() => w.call('gatewayChannelStart', { platform: 'fax' }), v.ValidationError);
  await assert.rejects(() => w.call('gatewayPairStart', { platform: 'slack' }), /Start the channel/);
  await w.call('gatewayChannelStart', { platform: 'slack' });
  await until(() => w.api.snapshot().channels.slack.state === 'running');
  const snap = w.api.snapshot();
  assert.equal(snap.channels.slack.bot, 'stub_slack');
  assert.equal(w.api.snapshot().run.state, 'stopped', 'starting Slack does not start Telegram');
  assert.ok(!JSON.stringify(snap).includes(BOT) && !JSON.stringify(snap).includes(APP));
  assert.equal(w.m.dump().gateway.slackOn, true);
  await w.call('gatewayPairStart', { platform: 'slack' });
  w.api.feed({ event: 'pair_code', platform: 'slack', code: '604182', at: 1 });
  assert.deepEqual(w.api.snapshot().codes, [{ platform: 'slack', code: '604182', at: 1 }]);
  w.api.feed({ event: 'allow_changed', platform: 'slack', allow: [{ id: 'U05DEMO123', name: 'U05DEMO123' }] });
  w.api.feed({ event: 'pair_done', platform: 'slack', code: '604182', user_id: 'U05DEMO123' });
  assert.deepEqual(w.api.snapshot().slack.allow, [{ id: 'U05DEMO123', name: 'U05DEMO123' }]);
  assert.deepEqual(w.api.snapshot().codes, []);
  assert.deepEqual(w.api.snapshot().telegram.allow, [], 'a Slack allow-list never mixes with Telegram ids');
  w.api.feed({ event: 'gateway_message', platform: 'slack', direction: 'in', who: 'U05DEMO123', text: 'status', at: 2 });
  assert.equal(w.api.snapshot().messages.at(-1).platform, 'slack');
  await w.call('gatewayUnpair', { userId: 'U05DEMO123', platform: 'slack' });
  await w.call('gatewayChannelStop', { platform: 'slack' });
  assert.equal(w.api.snapshot().channels.slack.state, 'stopped');
  await until(() => !w.api.running());
  assert.equal(w.api.running(), false, 'the process ends when the last channel stops');
});

test('teams: sign-in code, chat list and pick; the refresh token rotates into the encrypted store only', async () => {
  const w = wire();
  await assert.rejects(() => w.call('gatewayTeamsLogin'), /Application \(client\) ID/);
  await w.call('gatewaySave', { teamsClientId: CLIENT, teamsTenant: 'organizations' });
  await w.call('gatewayTeamsLogin');
  w.api.feed({ event: 'teams_login', state: 'code', user_code: 'ABCD-1234', verification_uri: 'https://microsoft.com/devicelogin', expires_in: 900 });
  assert.equal(w.api.snapshot().login.userCode, 'ABCD-1234');
  w.api.feed({ event: 'teams_tokens', refresh_token: RT });
  w.api.feed({ event: 'teams_me', me_id: 'ME', name: 'Juliano' });
  w.api.feed({ event: 'teams_login', state: 'done', name: 'Juliano' });
  const snap = w.api.snapshot();
  assert.equal(snap.teams.signedIn, true);
  assert.equal(snap.teams.meName, 'Juliano');
  assert.ok(!JSON.stringify(snap).includes(RT));
  assert.ok(!JSON.stringify(w.sent).includes(RT), 'the token is never sent to the renderer');
  assert.ok(!JSON.stringify(w.m.dump()).includes(RT));
  await assert.rejects(() => w.call('gatewayChannelStart', { platform: 'teams' }), /choose a chat/);
  await w.call('gatewayTeamsChats');
  w.api.feed({ event: 'teams_chats', chats: [{ id: '48:notes', label: 'Notes (chat with yourself)', type: 'self' }] });
  assert.equal(w.api.snapshot().chats[0].id, '48:notes');
  await w.call('gatewayTeamsPick', { id: '48:notes', label: 'Notes (chat with yourself)' });
  assert.equal(w.api.snapshot().teams.chatId, '48:notes');
  const r = await w.api.deliverTo('teams', 'Bot', 'run done');
  assert.deepEqual(r, { ok: true, sent: 1, error: '' }, 'the rotated token is kept, not returned');
  assert.equal(w.api.store.config('').teams.refresh_token, 'rotated-after-delivery-0123456789');
  assert.equal(w.delivered[0].config.teams.chat_id, '48:notes');
  await w.call('gatewaySave', { signOut: true });
  assert.equal(w.api.snapshot().teams.signedIn, false);
  await w.api.shutdown();
});

test('Away mode: approvals and finished runs go to the chosen channels, and only open approvals can be answered', async () => {
  const w = wire();
  await w.call('gatewaySave', { slackBot: BOT, slackApp: APP, away: { on: true, channels: ['slack', 'teams'] }, root: 'C:\\proj' });
  w.api.store.setAllowFor('slack', [{ id: 'U1', name: 'ju' }]);
  w.api.store.setTeamsRefresh(RT);
  w.api.store.save({ teamsChatId: '48:notes', secrets: {}, clear: [] });
  await w.call('gatewayChannelStart', { platform: 'slack' });
  await until(() => w.api.snapshot().channels.slack.state === 'running');
  const feed = [];
  w.procs[0].on('event', (e) => feed.push(e));
  w.api.onEngineEvent({ event: 'approval_request', approval_id: 5, prompt: 'Run npm test? [y]es [n]o', choices: ['y', 'n'] });
  await until(() => feed.some((e) => e.event === 'gateway_message'));
  const note = JSON.parse(feed.find((e) => e.event === 'gateway_message').text);
  assert.equal(note.type, 'notify');
  assert.deepEqual(note.targets, ['slack']);
  assert.equal(note.approval_id, 5);
  assert.ok(!note.text.includes('[y]es'));
  assert.equal(w.delivered.filter((d) => d.target === 'teams').length, 1, 'Teams is not running here: it gets a plain note instead');
  assert.match(w.delivered[0].text, /Open Jade on the computer/);
  w.api.feed({ event: 'desktop_approval', approval_id: 99, answer: 'y' });   // never offered: ignored
  w.api.feed({ event: 'desktop_approval', approval_id: 5, answer: 'y' });
  w.api.feed({ event: 'desktop_approval', approval_id: 5, answer: 'y' });   // answered once only
  assert.deepEqual(w.approved, [[5, 'y']]);
  w.api.onEngineEvent({ event: 'done', status: 'done', text: 'Fixed it. See https://github.com/o/r/pull/12 for details.' });
  await until(() => w.delivered.length >= 3);
  const fin = w.delivered.filter((d) => d.title.includes('finished'));
  assert.deepEqual(fin.map((d) => d.target).sort(), ['slack', 'teams']);
  assert.match(fin[0].text, /PR: https:\/\/github.com\/o\/r\/pull\/12/);
  const off = wire();
  await off.call('gatewaySave', { away: { on: false, channels: ['slack'] } });
  off.api.onEngineEvent({ event: 'done', status: 'done', text: 'x' });
  assert.equal(off.delivered.length, 0, 'Away mode off: nothing leaves the computer');
  await w.api.shutdown();
});

// -- page helpers ----------------------------------------------------------------------------
test('slack and teams forms are checked before they are sent', () => {
  assert.ok(ui.slackForm({ bot: '', app: '' }).error);
  assert.ok(ui.slackForm({ bot: APP, app: '' }).error);
  assert.ok(ui.slackForm({ bot: BOT, app: BOT }).error);
  assert.deepEqual(ui.slackForm({ bot: ` ${BOT} `, app: APP }).value, { slackBot: BOT, slackApp: APP });
  assert.deepEqual(ui.slackForm({ bot: '', app: APP }).value, { slackApp: APP });
  assert.deepEqual(ui.teamsForm({ tenant: '', clientId: CLIENT }).value, { teamsTenant: 'organizations', teamsClientId: CLIENT });
  assert.ok(ui.teamsForm({ tenant: 'x y', clientId: '' }).error);
  assert.ok(ui.teamsForm({ tenant: 'organizations', clientId: 'nope' }).error);
});

test('away choices only offer channels that are set up', () => {
  const d = { telegram: { tokenSet: true }, slack: { botSet: true, appSet: false }, teams: { signedIn: true, chatId: '48:notes' } };
  assert.deepEqual(ui.awayChoices(d), [['telegram', 'Telegram', true], ['slack', 'Slack', false], ['teams', 'Teams', true]]);
});

test('the Slack manifest on the page equals docs/slack-app-manifest.json and asks for the minimal scopes', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'slack-app-manifest.json'), 'utf8'));
  assert.deepEqual(JSON.parse(ui.SLACK_MANIFEST), doc);
  assert.equal(doc.settings.socket_mode_enabled, true);
  assert.equal(doc.settings.interactivity.is_enabled, true);
  assert.deepEqual(doc.oauth_config.scopes.bot.sort(), ['app_mentions:read', 'chat:write', 'files:read', 'im:history', 'im:write']);
  assert.deepEqual(doc.settings.event_subscriptions.bot_events, ['app_mention', 'message.im']);
});
