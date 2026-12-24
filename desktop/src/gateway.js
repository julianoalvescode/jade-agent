'use strict';
// Gateway (main process): the Telegram gateway process, pairing, saved settings and delivery of schedule results to
// Telegram / Slack / Discord / Teams. Registered from main.js like verify.js and reports.js; the renderer gets public views only.
const { createStore } = require('./lib/gatewaystore');
const { GatewayProc, deliverOnce } = require('./lib/gatewayproc');
const gv = require('./lib/gatewayvalidate');
const { redact } = require('./lib/redact');

const MAX_MESSAGES = 30;

function register({ handle, send, readSettings, writeSettings, safeStorage, crypto, getPython, enginePath, home, folderExists, makeProc, deliver }) {
  const cr = crypto || {
      available: () => safeStorage.isEncryptionAvailable() && !(process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function' && safeStorage.getSelectedStorageBackend() === 'basic_text'),
      encrypt: (s) => safeStorage.encryptString(s).toString('base64'),
      decrypt: (b) => safeStorage.decryptString(Buffer.from(b, 'base64')),
  };
  const store = createStore({ read: readSettings, write: writeSettings, crypto: cr });
  const live = { state: 'stopped', bot: '', detail: '', pending: [], messages: [], errors: 0 };
  let proc = null;
  const run = deliver || deliverOnce;

  const snapshot = () => ({ ...store.view(), run: { state: live.state, bot: live.bot, detail: live.detail }, pending: live.pending, messages: live.messages, python: !!getPython() });
  const changed = () => send('jade:event', { event: 'gateway_update', gateway: snapshot() });
  const lastRoot = () => readSettings().lastRoot || '';

  const listeners = [];
  function onEvent(ev) {
    listeners.forEach((fn) => { try { fn(ev); } catch { /* a listener must not stop the gateway */ } }); // Bots reads `gateway_task` here
    if (ev.event === 'gateway_status') {
      live.state = ev.state === 'running' ? 'running' : (ev.state === 'error' ? 'error' : 'stopped');
      live.bot = ev.bot || live.bot;
      live.detail = ev.detail || '';
    } else if (ev.event === 'gateway_error') {
      live.detail = String(ev.message || '').slice(0, 200);
    } else if (ev.event === 'pair_request') {
      live.pending = [...live.pending.filter((p) => p.code !== ev.code), { code: ev.code, userId: ev.user_id, name: ev.name, at: ev.at }].slice(-5);
    } else if (ev.event === 'pair_done' || ev.event === 'pair_gone') {
      live.pending = live.pending.filter((p) => p.code !== ev.code);
    } else if (ev.event === 'allow_changed') {
      store.setAllow(ev.allow.map((a) => ({ id: a.id, name: a.name })));
    } else if (ev.event === 'gateway_message') {
      live.messages = [...live.messages, { direction: ev.direction, who: ev.who, text: ev.text, at: ev.at }].slice(-MAX_MESSAGES);
    } else return;
    changed();
  }

  async function start() {
    if (proc && proc.running) return snapshot();
    const python = getPython();
    if (!python) throw new Error('Python 3.10+ was not found, so the gateway cannot start.');
    const cfg = store.config(lastRoot());
    if (!cfg.telegram.token) throw new Error('Add the Telegram bot token first.');
    if (!cfg.telegram.root || !folderExists(cfg.telegram.root)) throw new Error('Choose a project folder for the gateway first.');
    proc = makeProc ? makeProc({ python }) : new GatewayProc({ enginePath: enginePath(), python, cwd: home() });
    proc.on('event', onEvent);
    proc.on('exit', ({ code, detail }) => {
      if (live.state !== 'error') live.state = 'stopped';
      if (code && !live.detail) live.detail = detail || `the gateway stopped (code ${code})`;
      live.pending = [];
      changed();
    });
    live.state = 'starting'; live.detail = ''; live.bot = '';
    changed();
    proc.start(cfg);
    store.setAutostart(true);
    return snapshot();
  }

  async function stop() {
    store.setAutostart(false);
    if (proc) await proc.stop();
    live.state = 'stopped'; live.pending = [];
    changed();
    return snapshot();
  }

  /** Sends one notification: target is telegram, slack, discord or teams. Never throws. */
  async function deliverTo(target, title, text) {
    const python = getPython();
    if (!python) return { ok: false, sent: 0, error: 'Python 3.10+ was not found.' };
    return run({ enginePath: enginePath(), python, cwd: home(), config: store.config(lastRoot()), target, title: redact(title), text: redact(text) });
  }

  handle('jade:gatewayState', async () => snapshot());
  handle('jade:gatewaySave', async (p) => {
    const r = gv.gatewaySave(p);
    if (r.root !== undefined && r.root !== '' && !folderExists(r.root)) throw new Error('That folder does not exist.');
    store.save(r);
    if (r.auto !== undefined && proc && proc.running) proc.command({ type: 'set_auto', auto: r.auto });
    changed();
    return snapshot();
  });
  handle('jade:gatewayStart', async () => start());
  handle('jade:gatewayStop', async () => stop());
  handle('jade:gatewayPair', async (p) => {
    const r = gv.gatewayPair(p);
    if (!proc || !proc.running) throw new Error('The gateway is not running.');
    proc.command({ type: r.accept ? 'pair_confirm' : 'pair_reject', code: r.code });
    return true;
  });
  handle('jade:gatewayUnpair', async (p) => {
    const r = gv.gatewayUnpair(p);
    if (proc && proc.running) proc.command({ type: 'unpair', user_id: r.userId }); // the process answers with allow_changed
    else store.setAllow(store.allow().filter((a) => a.id !== r.userId));
    changed();
    return snapshot();
  });
  handle('jade:gatewayTest', async (p) => {
    const r = gv.gatewayTest(p);
    return deliverTo(r.target, 'Jade', 'Test message from Jade Desktop. If you can read this, the gateway works.');
  });

  return {
    store, deliverTo, start, stop, snapshot,
    onEvent: (fn) => { listeners.push(fn); },
    /** The same safeStorage wrapper the gateway uses, for other main-process secret stores (Bots mail passwords). */
    cryptoFor: () => cr,
    running: () => !!(proc && proc.running),
    /** App quit: stop the process (it saves the chat transcripts) but keep "start with the app" as it was. */
    shutdown: async () => { if (proc) await proc.stop(); },
    /** App start-up: bring the gateway back if it was running when the app closed. */
    init: () => { if (store.view().autostart && store.hasToken()) start().catch((e) => { live.state = 'error'; live.detail = redact(String(e.message || e)).slice(0, 200); }); },
    /** Test and tour hook: feeds an engine event as if the process had sent it. */
    feed: onEvent,
  };
}

module.exports = { register };
