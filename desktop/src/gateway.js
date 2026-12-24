'use strict';
// Gateway (main process): the gateway process (Telegram, Slack and Teams, two-way), pairing, saved settings, Away mode and delivery of
// schedule results to Telegram / Slack / Discord / Teams. Registered from main.js like verify.js and reports.js; the renderer gets
// public views only. Tokens (Telegram, Slack, the Teams refresh token) live in the encrypted store and travel to the gateway process over
// stdin only; they are never logged, never emitted to the renderer.
const { createStore } = require('./lib/gatewaystore');
const { GatewayProc, deliverOnce } = require('./lib/gatewayproc');
const gv = require('./lib/gatewayvalidate');
const { redact } = require('./lib/redact');

const MAX_MESSAGES = 30;
const CHANNELS = ['telegram', 'slack', 'teams'];
const PR_RE = /https?:\/\/[^\s)>\]]+\/pull(?:s|-requests)?\/\d+/;

function register({ handle, send, readSettings, writeSettings, safeStorage, crypto, getPython, enginePath, home, folderExists, makeProc, deliver, approve }) {
  const cr = crypto || {
      available: () => safeStorage.isEncryptionAvailable() && !(process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function' && safeStorage.getSelectedStorageBackend() === 'basic_text'),
      encrypt: (s) => safeStorage.encryptString(s).toString('base64'),
      decrypt: (b) => safeStorage.decryptString(Buffer.from(b, 'base64')),
  };
  const store = createStore({ read: readSettings, write: writeSettings, crypto: cr });
  const blank = () => ({ state: 'stopped', bot: '', detail: '' });
  const live = {
    state: 'stopped', bot: '', detail: '', pending: [], messages: [], errors: 0,
    channels: { slack: blank(), teams: blank() },
    codes: [],                                   // pairing codes shown on the computer (Slack and Teams): { platform, code, at }
    login: { state: 'idle', userCode: '', url: '', detail: '' },
    chats: [], chatsError: '',
  };
  let proc = null;
  const run = deliver || deliverOnce;
  const openApprovals = new Set();                // approval ids of desktop sessions that were sent to the phone (Away mode)

  const workspaces = () => {
    const list = readSettings().projects && Array.isArray(readSettings().projects.projects) ? readSettings().projects.projects : [];
    return list.filter((p) => p && typeof p.path === 'string').slice(0, 100).map((p) => ({ name: String(p.name || p.path.split(/[\\/]/).filter(Boolean).pop() || '').slice(0, 80), root: p.path }));
  };
  const lastRoot = () => readSettings().lastRoot || '';
  const fullConfig = () => store.config(lastRoot(), workspaces());
  const snapshot = () => ({
    ...store.view(),
    run: { state: live.state, bot: live.bot, detail: live.detail },
    channels: live.channels, pending: live.pending, codes: live.codes, login: live.login, chats: live.chats, chatsError: live.chatsError,
    messages: live.messages, python: !!getPython(),
  });
  const changed = () => send('jade:event', { event: 'gateway_update', gateway: snapshot() });

  const listeners = [];
  const platformOf = (ev) => (CHANNELS.includes(ev.platform) ? ev.platform : 'telegram');
  const stateOf = (s) => (s === 'running' ? 'running' : (s === 'error' ? 'error' : 'stopped'));

  function onEvent(ev) {
    if (ev.event === 'teams_tokens') { // a rotated refresh token: encrypt it, and stop here (it is not forwarded to anything)
      if (typeof ev.refresh_token === 'string' && ev.refresh_token) { try { store.setTeamsRefresh(ev.refresh_token); } catch { /* no secure storage: the next start asks to sign in again */ } }
      return;
    }
    listeners.forEach((fn) => { try { fn(ev); } catch { /* a listener must not stop the gateway */ } }); // Bots reads `gateway_task` here
    const p = platformOf(ev);
    if (ev.event === 'gateway_status') {
      if (p === 'telegram') {
        live.state = stateOf(ev.state);
        live.bot = ev.bot || live.bot;
        live.detail = ev.detail || '';
      } else {
        live.channels[p] = { state: stateOf(ev.state), bot: ev.bot || '', detail: redact(String(ev.detail || '')).slice(0, 200) };
        if (ev.state === 'stopped' || ev.state === 'error') maybeStopProc();
      }
    } else if (ev.event === 'gateway_error') {
      if (p === 'telegram') live.detail = String(ev.message || '').slice(0, 200);
      else live.channels[p] = { ...live.channels[p], detail: redact(String(ev.message || '')).slice(0, 200) };
    } else if (ev.event === 'pair_request') {
      live.pending = [...live.pending.filter((x) => x.code !== ev.code), { code: ev.code, userId: ev.user_id, name: ev.name, at: ev.at }].slice(-5);
    } else if (ev.event === 'pair_code') {
      live.codes = [...live.codes.filter((c) => c.platform !== p), { platform: p, code: String(ev.code), at: ev.at }];
    } else if (ev.event === 'pair_done' || ev.event === 'pair_gone') {
      live.pending = live.pending.filter((x) => x.code !== ev.code);
      live.codes = live.codes.filter((c) => c.code !== ev.code);
    } else if (ev.event === 'allow_changed') {
      const list = ev.allow.map((a) => ({ id: a.id, name: a.name }));
      if (p === 'telegram') store.setAllow(list); else store.setAllowFor(p, list);
    } else if (ev.event === 'gateway_message') {
      live.messages = [...live.messages, { direction: ev.direction, who: ev.who, text: ev.text, at: ev.at, platform: p }].slice(-MAX_MESSAGES);
    } else if (ev.event === 'teams_login') {
      live.login = { state: String(ev.state), userCode: String(ev.user_code || ''), url: String(ev.verification_uri || ''), detail: redact(String(ev.detail || '')).slice(0, 200) };
      if (ev.state === 'done' || ev.state === 'error') maybeStopProc();
    } else if (ev.event === 'teams_me') {
      store.save({ teamsMeId: String(ev.me_id || ''), teamsMeName: String(ev.name || '').slice(0, 80), secrets: {}, clear: [] });
    } else if (ev.event === 'teams_chats') {
      live.chats = Array.isArray(ev.chats) ? ev.chats.slice(0, 60).map((c) => ({ id: String(c.id), label: String(c.label || '').slice(0, 80), type: String(c.type || '') })) : [];
      live.chatsError = redact(String(ev.error || '')).slice(0, 200);
    } else if (ev.event === 'desktop_approval') {
      if (openApprovals.delete(ev.approval_id) && approve) approve(ev.approval_id, ev.answer === 'y' ? 'y' : 'n').catch(() => {});
      return;
    } else return;
    changed();
  }

  const channelsUp = () => CHANNELS.filter((c) => (c === 'telegram' ? live.state : live.channels[c].state) !== 'stopped' && (c === 'telegram' ? live.state : live.channels[c].state) !== 'error');
  /** The process lives while a channel runs or a sign-in is waiting; when nothing is left it is stopped (that saves the chat transcripts). */
  function maybeStopProc() {
    if (proc && proc.running && !channelsUp().length && live.login.state !== 'code') proc.stop().then(changed);
  }

  /** Makes sure the gateway process runs (starting `channel` with it) and returns it. */
  function ensureProc(channel) {
    const python = getPython();
    if (!python) throw new Error('Python 3.10+ was not found, so the gateway cannot start.');
    if (proc && proc.running) return false;
    proc = makeProc ? makeProc({ python }) : new GatewayProc({ enginePath: enginePath(), python, cwd: home() });
    proc.on('event', onEvent);
    proc.on('exit', ({ code, detail }) => {
      live.state = live.state === 'error' ? 'error' : 'stopped';
      for (const c of ['slack', 'teams']) if (live.channels[c].state !== 'error') live.channels[c] = { ...live.channels[c], state: 'stopped' };
      if (code && !live.detail) live.detail = detail || `the gateway stopped (code ${code})`;
      live.pending = []; live.codes = [];
      if (live.login.state === 'code') live.login = { state: 'idle', userCode: '', url: '', detail: '' };
      openApprovals.clear();
      changed();
    });
    proc.start(fullConfig(), channel ? [channel] : []);
    return true;
  }

  async function start() { // Telegram (kept as it was)
    const python = getPython();
    if (!python) throw new Error('Python 3.10+ was not found, so the gateway cannot start.');
    const cfg = fullConfig();
    if (!cfg.telegram.token) throw new Error('Add the Telegram bot token first.');
    if (!cfg.telegram.root || !folderExists(cfg.telegram.root)) throw new Error('Choose a project folder for the gateway first.');
    if (live.state === 'running' || live.state === 'starting') return snapshot();
    live.state = 'starting'; live.detail = ''; live.bot = '';
    changed();
    if (!ensureProc('telegram')) proc.command({ type: 'channel_start', platform: 'telegram', config: cfg });
    store.setAutostart(true);
    return snapshot();
  }

  async function stop() {
    store.setAutostart(false);
    if (proc && proc.running && live.state !== 'stopped') proc.command({ type: 'channel_stop', platform: 'telegram' });
    live.state = 'stopped'; live.pending = [];
    changed();
    maybeStopProc();
    return snapshot();
  }

  async function startChannel(platform) {
    if (platform === 'telegram') return start();
    const cfg = fullConfig();
    if (platform === 'slack' && !(cfg.slack.bot_token && cfg.slack.app_token)) throw new Error('Add the Slack bot token and the app-level token first.');
    if (platform === 'teams' && !(cfg.teams.refresh_token && cfg.teams.chat_id)) throw new Error('Sign in to Microsoft and choose a chat first.');
    if (!cfg.telegram.root || !folderExists(cfg.telegram.root)) throw new Error('Choose a project folder for the gateway first.');
    if (['running', 'starting'].includes(live.channels[platform].state)) return snapshot();
    live.channels[platform] = { state: 'starting', bot: '', detail: '' };
    changed();
    try {
      if (!ensureProc(platform)) proc.command({ type: 'channel_start', platform, config: cfg });
    } catch (e) { live.channels[platform] = { state: 'error', bot: '', detail: String(e.message || e).slice(0, 200) }; changed(); throw e; }
    store.save({ [platform + 'On']: true, secrets: {}, clear: [] });
    return snapshot();
  }

  async function stopChannel(platform) {
    if (platform === 'telegram') return stop();
    if (proc && proc.running) proc.command({ type: 'channel_stop', platform });
    live.channels[platform] = blank();
    live.codes = live.codes.filter((c) => c.platform !== platform);
    changed();
    maybeStopProc();
    return snapshot();
  }

  /** Sends one notification: target is telegram, slack, discord or teams. Never throws. */
  async function deliverTo(target, title, text) {
    const python = getPython();
    if (!python) return { ok: false, sent: 0, error: 'Python 3.10+ was not found.' };
    const r = await run({ enginePath: enginePath(), python, cwd: home(), config: fullConfig(), target, title: redact(title), text: redact(text) });
    if (r && r.refreshToken) { try { store.setTeamsRefresh(r.refreshToken); } catch { /* signing in again fixes it */ } }
    const { refreshToken, ...pub } = r || {};
    void refreshToken;
    return pub;
  }

  // -- Away mode: approvals and run-finished notices go to the chosen phone channels first
  const readyChannels = () => {
    const a = store.away();
    if (!a.on) return [];
    return a.channels.filter((c) => (c === 'telegram' ? store.hasToken() && store.allow().length : (c === 'slack' ? store.hasSlack() && store.view().slack.allow.length : store.hasTeams())));
  };

  /** Pacing alerts: to the Away-mode phone channels that are set up. Resolves {sent}. Never throws. */
  async function deliverAway(title, text) {
    const targets = readyChannels();
    await Promise.all(targets.map((c) => deliverTo(c, title, text).catch(() => null)));
    return { sent: targets.length };
  }

  function onEngineEvent(ev) {
    const targets = readyChannels();
    if (!targets.length || !ev) return;
    if (ev.event === 'approval_request' && Number.isInteger(ev.approval_id)) {
      const prompt = redact(String(ev.prompt || '').replace(/\s*\[y\]es.*$/s, '')).slice(0, 600);
      openApprovals.add(ev.approval_id);
      const live_ = targets.filter((c) => c !== 'telegram' && live.channels[c] && live.channels[c].state === 'running');
      if (proc && proc.running && live_.length) proc.command({ type: 'notify', targets: live_, text: '\u23f8 Waiting on you in Jade (computer): ' + prompt, approval_id: ev.approval_id });
      for (const c of targets.filter((x) => !live_.includes(x))) deliverTo(c, 'Jade is waiting on you', prompt + '\n\nOpen Jade on the computer to approve or reject.').catch(() => {});
    } else if (ev.event === 'done') {
      openApprovals.clear();
      const text = redact(String(ev.text || '')).trim();
      const pr = PR_RE.exec(text);
      const body = (ev.status && ev.status !== 'done' ? `Stopped (${ev.status}). ${String(ev.detail || '').slice(0, 200)}` : (text.slice(0, 300) + (text.length > 300 ? '\u2026\nFull answer in the Jade app.' : ''))) + (pr ? '\nPR: ' + pr[0] : '');
      for (const c of targets) deliverTo(c, ev.status && ev.status !== 'done' ? '\u26a0 Jade stopped' : '\u2705 Jade finished', body).catch(() => {});
    }
  }

  const needProc = () => { if (!proc || !proc.running) throw new Error('The gateway is not running.'); return proc; };

  handle('jade:gatewayState', async () => snapshot());
  handle('jade:gatewaySave', async (p) => {
    const r = gv.gatewaySave(p);
    if (r.root !== undefined && r.root !== '' && !folderExists(r.root)) throw new Error('That folder does not exist.');
    if (r.signOut) r.clear = [...new Set([...(r.clear || []), 'teamsRefresh'])];
    store.save(r);
    if (r.signOut) live.chats = [];
    if (r.auto !== undefined && proc && proc.running) proc.command({ type: 'set_auto', auto: r.auto });
    changed();
    return snapshot();
  });
  handle('jade:gatewayStart', async () => start());
  handle('jade:gatewayStop', async () => stop());
  handle('jade:gatewayChannelStart', async (p) => startChannel(gv.gatewayChannel(p).platform));
  handle('jade:gatewayChannelStop', async (p) => stopChannel(gv.gatewayChannel(p).platform));
  handle('jade:gatewayPair', async (p) => {
    const r = gv.gatewayPair(p);
    needProc().command({ type: r.accept ? 'pair_confirm' : 'pair_reject', code: r.code });
    return true;
  });
  handle('jade:gatewayPairStart', async (p) => { // Slack / Teams: the computer shows a code, the person sends `pair <code>`
    const { platform } = gv.gatewayChannel(p);
    if (platform === 'telegram') throw new Error('Telegram pairs from the bot: send /start to it.');
    if (!proc || !proc.running || live.channels[platform].state !== 'running') throw new Error('Start the channel first.');
    proc.command({ type: 'pair_start', platform });
    return true;
  });
  handle('jade:gatewayUnpair', async (p) => {
    const r = gv.gatewayUnpair(p);
    if (proc && proc.running) proc.command({ type: 'unpair', platform: r.platform, user_id: r.userId }); // the process answers with allow_changed
    else if (r.platform === 'telegram') store.setAllow(store.allow().filter((a) => a.id !== r.userId));
    else store.setAllowFor(r.platform, store.view()[r.platform].allow.filter((a) => a.id !== r.userId));
    changed();
    return snapshot();
  });
  handle('jade:gatewayTest', async (p) => {
    const r = gv.gatewayTest(p);
    return deliverTo(r.target, 'Jade', 'Test message from Jade Desktop. If you can read this, the gateway works.');
  });
  handle('jade:gatewayTeamsLogin', async () => {
    const v = store.view().teams;
    if (!v.clientId) throw new Error('Paste the Application (client) ID of your Entra app first.');
    live.login = { state: 'starting', userCode: '', url: '', detail: '' };
    ensureProc('');
    proc.command({ type: 'teams_login', config: fullConfig() });
    changed();
    return snapshot();
  });
  handle('jade:gatewayTeamsChats', async () => {
    if (!store.view().teams.signedIn) throw new Error('Sign in to Microsoft first.');
    live.chats = []; live.chatsError = '';
    ensureProc('');
    proc.command({ type: 'teams_chats', config: fullConfig() });
    return snapshot();
  });
  handle('jade:gatewayTeamsPick', async (p) => {
    const r = gv.gatewayTeamsPick(p);
    store.save({ teamsChatId: r.id, teamsChatLabel: r.label, secrets: {}, clear: [] });
    changed();
    return snapshot();
  });

  return {
    store, deliverTo, deliverAway, start, stop, startChannel, stopChannel, snapshot, onEngineEvent,
    onEvent: (fn) => { listeners.push(fn); },
    /** The same safeStorage wrapper the gateway uses, for other main-process secret stores (Bots mail passwords). */
    cryptoFor: () => cr,
    running: () => !!(proc && proc.running),
    /** App quit: stop the process (it saves the chat transcripts) but keep "start with the app" as it was. */
    shutdown: async () => { if (proc) await proc.stop(); },
    /** App start-up: bring the channels back that were running when the app closed. */
    init: () => {
      const fail = (c) => (e) => { const m = redact(String((e && e.message) || e)).slice(0, 200); if (c === 'telegram') { live.state = 'error'; live.detail = m; } else live.channels[c] = { state: 'error', bot: '', detail: m }; };
      const v = store.view();
      if (v.autostart && store.hasToken()) start().catch(fail('telegram'));
      for (const c of ['slack', 'teams']) if (readSettings().gateway && readSettings().gateway[c + 'On'] === true && (c === 'slack' ? store.hasSlack() : store.hasTeams())) startChannel(c).catch(fail(c));
    },
    /** Test and tour hook: feeds an engine event as if the process had sent it. */
    feed: onEvent,
  };
}

module.exports = { register };
