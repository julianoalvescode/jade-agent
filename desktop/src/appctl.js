'use strict';
// Main-process side of app control (docs/adr/0004-app-control.md). The engine's `app` tool talks to the `appctl` action of the local
// `jade app` channel. Here every call is validated against the registry (lib/appctl.js), gated (setting, Stop, mode, approval), run
// (in this process or by the page), scrubbed and written to the audit log. The page never receives an unchecked argument.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const A = require('./lib/appctl');

const ASK_TIMEOUT_MS = 120000;
const SHOT_KEEP = 20;

/** ctx: { handle, getWin, send, readSettings, writeSettings, userData, pickedFiles } */
function register(ctx) {
  const { handle, getWin, send, readSettings, writeSettings, userData, pickedFiles } = ctx;
  const stopper = A.createStopper();
  const audit = A.createAudit(path.join(userData(), 'appctl-audit.jsonl'));
  const pending = new Map();
  let lastRoot = '';

  const enabledFor = (root) => A.isEnabled(readSettings(), root);
  const win = () => { const w = getWin(); if (!w || w.isDestroyed()) throw new Error('The app window is not ready.'); return w; };

  /** Sends one validated action to the page and waits for its answer. */
  function askPage(name, args, risk) {
    const w = win();
    const id = crypto.randomBytes(8).toString('hex');
    return stopper.guard(new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('The app did not answer in time.')); }, ASK_TIMEOUT_MS);
      if (timer.unref) timer.unref();
      pending.set(id, { resolve, reject, timer });
      send('jade:appctl', { id, name, args, risk, page: A.pageOf(name) });
    }));
  }
  handle('jade:appctlReply', async (p) => {
    const e = p && typeof p === 'object' ? p : {};
    const w = typeof e.id === 'string' ? pending.get(e.id) : null;
    if (!w) return false;
    pending.delete(e.id);
    clearTimeout(w.timer);
    if (e.ok === true) w.resolve(e.value === undefined ? null : e.value);
    else w.reject(new Error(typeof e.error === 'string' ? e.error.slice(0, 300) : 'The app could not do that.'));
    return true;
  });

  // -- actions the main process does itself --
  function shotDir() { const d = path.join(userData(), 'appctl-shots'); fs.mkdirSync(d, { recursive: true }); return d; }
  async function screenshot() {
    const img = await win().webContents.capturePage();
    const file = path.join(shotDir(), `app-${Date.now()}.png`);
    fs.writeFileSync(file, img.toPNG());
    if (pickedFiles) pickedFiles.add(path.resolve(file));
    try { fs.readdirSync(shotDir()).filter((f) => f.startsWith('app-')).sort().slice(0, -SHOT_KEEP).forEach((f) => fs.unlinkSync(path.join(shotDir(), f))); } catch { /* best effort */ }
    const s = img.getSize();
    return { path: file, width: s.width, height: s.height };
  }
  const MAIN = {
    screenshot,
    async settings_set(a) { writeSettings({ [a.key]: a.value }); return { [a.key]: a.value }; },
  };

  /** One call from the engine. Returns { needsApproval, risk, summary } or the scrubbed value; throws a short message when refused. */
  async function call(body) {
    if (body.op === 'list') {
      return { actions: A.catalog(), enabled: enabledFor(body.root), stopped: stopper.isStopped() };
    }
    const { name, args, mode, approved, root } = body;
    if (root) lastRoot = root;
    const risk = A.riskOf(name, args);
    const summary = A.summaryOf(name, args);
    const verdict = A.decide({ risk, mode, approved, enabled: enabledFor(root || lastRoot), stopped: stopper.isStopped() });
    if (body.op === 'preflight') return { risk, summary, allow: verdict.allow, code: verdict.code || '', needsApproval: !!verdict.needsApproval };
    if (!verdict.allow) {
      if (verdict.needsApproval) return { needsApproval: true, risk, summary };
      audit.add({ name, risk, mode, status: 'denied', root, args, result: verdict.reason });
      throw new Error(verdict.reason);
    }
    try {
      const value = MAIN[name] ? await stopper.guard(MAIN[name](args)) : await askPage(name, args, risk);
      const safe = A.safeResult(value);
      audit.add({ name, risk, mode, status: 'done', root, args, result: safe });
      return { risk, summary, value: safe };
    } catch (e) {
      audit.add({ name, risk, mode, status: 'failed', root, args, result: String((e && e.message) || e) });
      throw e;
    }
  }

  handle('jade:appctlStop', async () => { stopper.stop(); for (const w of pending.values()) clearTimeout(w.timer); pending.clear(); audit.add({ name: 'stop', risk: 'nav', status: 'done', result: 'The user pressed Stop.' }); return { stopped: true }; });
  handle('jade:appctlResume', async () => { stopper.resume(); return { stopped: false }; });
  handle('jade:appctlState', async () => ({ stopped: stopper.isStopped(), enabled: enabledFor(lastRoot) }));
  handle('jade:appctlAudit', async () => ({ items: audit.list(100) }));
  handle('jade:appctlAuditClear', async () => { audit.clear(); return { items: [] }; });

  return { call, audit, stopper, handlers: { appctl: (p) => call(p) } };
}

module.exports = { register };
