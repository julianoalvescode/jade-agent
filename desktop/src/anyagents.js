'use strict';
// Main-process side of "bring your own agent": validated IPC for the Usage page (usage, accounts, Custom CLI), and the local
// channel `jade app` talks to. The engine does the work (serve_agents.py); nothing here reads a CLI's files or tokens.
const fs = require('node:fs');
const crypto = require('node:crypto');
const av = require('./lib/anyagents');
const { createChannel, configDir } = require('./lib/appchannel');

const ASK_TIMEOUT_MS = 20000;

function register({ handle, call, getWin, send, version, channelDir, extraHandlers }) {
  handle('jade:agentsInfo', async () => call('agents_info', {}, 30000));
  handle('jade:usage', async (p) => call('usage', av.usage(p), 30000));
  handle('jade:usageLive', async (p) => call('usage_live', av.usageLive(p), 60000));
  handle('jade:accountAdd', async (p) => call('account_add', av.accountRef(p), 30000));
  handle('jade:accountStatus', async (p) => call('account_status', av.accountRef(p), 30000));
  handle('jade:accountRename', async (p) => call('account_rename', av.accountRename(p), 30000));
  handle('jade:accountSave', async (p) => call('account_save', av.accountSave(p), 30000));
  handle('jade:accountRemove', async (p) => call('account_remove', av.accountRemove(p), 30000));
  handle('jade:accountDefault', async (p) => call('account_default', av.accountDefault(p), 30000));
  handle('jade:setAccount', async (p) => call('set_account', av.setAccount(p), 120000));
  handle('jade:customCliSave', async (p) => call('custom_cli_save', av.customSpec(p), 30000));
  handle('jade:customCliClear', async () => call('custom_cli_clear', {}, 30000));
  handle('jade:customCliTest', async (p) => call('custom_cli_test', av.customSpec(p), 30000));

  // -- the `jade app` channel: the CLI asks, the page does it through the same functions the buttons use, then answers --
  const pending = new Map();
  handle('jade:appReply', async (p) => {
    const e = p && typeof p === 'object' ? p : {};
    const w = typeof e.id === 'string' ? pending.get(e.id) : null;
    if (!w) return false;
    pending.delete(e.id);
    clearTimeout(w.timer);
    if (e.ok === true) w.resolve(e.value === undefined ? null : e.value);
    else w.reject(new Error(typeof e.error === 'string' ? e.error.slice(0, 300) : 'the app could not do that'));
    return true;
  });
  function ask(action, params) {
    const win = getWin();
    if (!win || win.isDestroyed()) return Promise.reject(new Error('the app window is not ready'));
    const id = crypto.randomBytes(8).toString('hex');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('the app did not answer in time')); }, ASK_TIMEOUT_MS);
      pending.set(id, { resolve, reject, timer });
      if (action !== 'status') { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
      send('jade:appaction', { id, action, ...params });
    });
  }
  const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  const needDir = (p) => { if (!isDir(p)) throw new Error('That folder does not exist.'); return p; };
  const handlers = {
    status: () => ask('status', {}),
    open: ({ folder }) => ask('open', { folder: needDir(folder) }),
    new_chat: (p) => ask('new_chat', { ...p, ...(p.root ? { root: needDir(p.root) } : {}) }),
    workspace_new: (p) => ask('workspace_new', p),
    preview: (p) => ask('preview', p),
    ...(extraHandlers || {}),
  };

  let channel = null;
  return {
    async startChannel() {
      channel = createChannel({ dir: channelDir || configDir(), handlers, version });
      return channel.start();
    },
    async stopChannel() { if (channel) await channel.stop(); channel = null; },
    channel: () => channel,
    handlers,
  };
}

module.exports = { register };
