'use strict';
// Main-process side of the Preview pane (a sandboxed WebContentsView for a local dev server) and the Terminal pane
// (one user-typed shell command at a time). Both only ever act on what the USER types: the AI cannot reach either.
const { WebContentsView, session, shell } = require('electron');
const { spawn, spawnSync } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const fs = require('node:fs');
const path = require('node:path');
const v = require('./lib/validate');
const L = require('./lib/verify');
const { redact } = require('./lib/redact');

const PARTITION = 'persist:jade-preview';
const MAX_LOG = 200;
const MAX_SHOTS = 20;

let previewSession = null;
/** The preview's own session: never the app's. Called early so the global navigation guard can recognise its pages. */
function getPreviewSession() {
  if (previewSession) return previewSession;
  previewSession = session.fromPartition(PARTITION);
  previewSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  previewSession.setPermissionCheckHandler(() => false);
  if (previewSession.setDevicePermissionHandler) previewSession.setDevicePermissionHandler(() => false);
  previewSession.on('will-download', (e) => e.preventDefault());
  return previewSession;
}
const isPreviewSession = (s) => !!previewSession && s === previewSession;

/**
 * ctx: { handle, getWin, send, readSettings, pickedFiles, userData }.
 * handle(channel, fn) is main.js's validated IPC wrapper (sender must be the app window).
 */
function register(ctx) {
  const { handle, getWin, send, readSettings, pickedFiles, userData } = ctx;
  const ses = getPreviewSession();

  // ---------- preview ----------
  let view = null;
  let current = '';
  let logs = [];
  let bounds = { visible: false, x: 0, y: 0, width: 0, height: 0 };

  const wc = () => (view && !view.webContents.isDestroyed() ? view.webContents : null);
  const canGo = (dir) => { const c = wc(); if (!c) return false; const h = c.navigationHistory; return h ? (dir < 0 ? h.canGoBack() : h.canGoForward()) : (dir < 0 ? c.canGoBack() : c.canGoForward()); };
  function nav(extra) {
    const c = wc();
    send('jade:preview', { type: 'nav', url: c ? c.getURL() : current, title: c ? c.getTitle() : '', loading: !!c && c.isLoading(), canGoBack: canGo(-1), canGoForward: canGo(1), ...extra });
  }
  function log(kind, level, text) {
    const entry = { t: Date.now(), kind, level, text: redact(String(text)).slice(0, 2000) };
    logs.push(entry);
    if (logs.length > MAX_LOG) logs.splice(0, logs.length - MAX_LOG);
    send('jade:preview', { type: 'log', entry });
  }

  // Sub-resources: local http/ws only, and failures are logged for the pane.
  ses.webRequest.onBeforeRequest((d, cb) => {
    const ok = L.allowPreviewRequest(d.url);
    if (!ok) log('fail', 'error', `blocked: ${d.url.slice(0, 200)} (the preview only loads local pages)`);
    cb({ cancel: !ok });
  });
  ses.webRequest.onCompleted((d) => { if (d.statusCode >= 400) log('fail', 'error', `${d.method} ${d.url} -> ${d.statusCode}`); });
  ses.webRequest.onErrorOccurred((d) => { if (d.error !== 'net::ERR_ABORTED') log('fail', 'error', `${d.method} ${d.url} failed: ${d.error}`); });

  function ensureView() {
    const win = getWin();
    if (!win) throw new Error('The window is not ready.');
    if (view && !view.webContents.isDestroyed()) return view;
    view = new WebContentsView({
      webPreferences: {
        partition: PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
        allowRunningInsecureContent: false, webviewTag: false, spellcheck: false, devTools: false, navigateOnDragDrop: false,
      },
    });
    const c = view.webContents;
    c.setBackgroundThrottling(false); // an unfocused window must still paint the preview, or capturePage() comes back empty
    const guard = (e, url) => { if (!L.allowPreviewUrl(url)) { e.preventDefault(); log('fail', 'warn', `blocked navigation to ${String(url).slice(0, 200)}`); } };
    c.on('will-navigate', (e, url) => guard(e, url));
    c.on('will-redirect', (e, url) => guard(e, url));
    c.on('will-attach-webview', (e) => e.preventDefault());
    c.setWindowOpenHandler(({ url }) => {
      const ok = L.allowPreviewUrl(url);
      if (ok) setImmediate(() => { const x = wc(); if (x) x.loadURL(ok).catch(() => {}); });
      return { action: 'deny' };
    });
    c.on('console-message', (e, ...rest) => {
      const levels = ['verbose', 'info', 'warning', 'error'];
      const level = typeof e.level === 'string' ? e.level : levels[rest[0]] || 'info';
      const message = typeof e.message === 'string' ? e.message : rest[1];
      if (/^%?c?Electron Security Warning/.test(String(message))) return; // Electron's own dev-only notice, not the user's page
      log('console', level === 'warning' ? 'warn' : level, message);
    });
    c.on('did-fail-load', (_e, code, desc, url, isMain) => { if (code !== -3) log('fail', 'error', `${isMain ? 'page' : 'frame'} ${url} failed: ${desc} (${code})`); nav({ loading: false }); });
    c.on('render-process-gone', (_e, d) => log('fail', 'error', `the page crashed: ${d.reason}`));
    for (const ev of ['did-start-loading', 'did-stop-loading', 'did-navigate', 'did-navigate-in-page', 'page-title-updated']) c.on(ev, () => nav());
    win.contentView.addChildView(view);
    applyBounds();
    return view;
  }
  function applyBounds() {
    if (!view) return;
    const b = bounds;
    const show = b.visible && b.width > 8 && b.height > 8;
    view.setVisible(show);
    if (show) view.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
  }

  handle('jade:previewOpen', async (p) => {
    const { url } = v.previewOpen(p);
    ensureView();
    current = url;
    try { await wc().loadURL(url); } catch (e) { /* did-fail-load already logged it */ }
    nav();
    return url;
  });
  handle('jade:previewBounds', async (p) => { bounds = v.previewBounds(p); applyBounds(); return true; });
  handle('jade:previewNav', async (p) => {
    const { action } = v.previewNav(p);
    const c = wc();
    if (!c) return false;
    const h = c.navigationHistory;
    if (action === 'back') { if (canGo(-1)) (h ? h.goBack() : c.goBack()); }
    else if (action === 'forward') { if (canGo(1)) (h ? h.goForward() : c.goForward()); }
    else if (action === 'reload') c.reload();
    else c.stop();
    return true;
  });
  handle('jade:previewExternal', async () => {
    const c = wc();
    const url = L.allowPreviewUrl(c ? c.getURL() : current);
    if (!url) throw new Error('There is no local page to open.');
    await shell.openExternal(url);
    return true;
  });
  handle('jade:previewLog', async () => ({ entries: logs.slice() }));
  handle('jade:previewClear', async () => { logs = []; return true; });
  handle('jade:previewShot', async () => {
    const c = wc();
    if (!c || !L.allowPreviewUrl(c.getURL())) throw new Error('There is no preview to capture. Open a local page first.');
    let img;
    for (let i = 0; i < 4; i += 1) { // the compositor can answer "UnknownVizError" right after a layout change or a window capture
      try { c.invalidate(); img = await c.capturePage(); if (!img.isEmpty()) break; } catch (e) { if (i === 3) throw new Error('Could not capture the preview: ' + e.message); }
      await new Promise((r) => setTimeout(r, 300));
    }
    if (!img || img.isEmpty()) throw new Error('The preview is empty.');
    const dir = path.join(userData(), 'preview-shots');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `preview-${new Date().toISOString().replace(/[:.]/g, '-')}.png`);
    fs.writeFileSync(file, img.toPNG());
    pickedFiles.add(path.resolve(file)); // the composer may now show this file as a thumbnail
    try { fs.readdirSync(dir).filter((f) => /^preview-.*\.png$/.test(f)).sort().slice(0, -MAX_SHOTS).forEach((f) => fs.unlinkSync(path.join(dir, f))); } catch { /* best effort */ }
    const lines = logs.filter((e) => e.kind === 'console').slice(-50).map((e) => `[${e.level}] ${e.text}`);
    return { path: file, url: c.getURL(), console: lines.join('\n') };
  });

  // ---------- terminal: one user-typed command at a time ----------
  let run = null; // { child, buf, started, timer, pending, id }
  let runSeq = 0;
  let lastOutput = '';

  function emit(payload) { send('jade:term', payload); }
  handle('jade:runCommand', async (p) => {
    const { command } = v.runCommand(p);
    if (ctx.remote && ctx.remote() && ctx.remote().active()) return ctx.remote().runCommand(command, emit); // a remote project is open: run it on the host
    if (run) throw new Error('A command is already running. Stop it first.');
    const root = readSettings().lastRoot;
    if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error('There is no project folder. Start a chat first.');
    const id = ++runSeq;
    // shell:true only here: the line is typed by the user, in their own project folder, without Jade secrets in the environment
    const child = spawn(command, { shell: true, cwd: root, env: L.cleanEnv(process.env), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    const r = { child, id, buf: new L.OutputBuffer(), started: Date.now(), pending: { done: [], over: 0 }, timer: null, stopped: false };
    run = r;
    lastOutput = '';
    emit({ type: 'start', id, command: redact(command), cwd: root });
    const flush = () => {
      r.timer = null;
      const out = { type: 'out', id, lines: r.pending.done.map((l) => redact(l)), cur: redact(r.buf.cur), over: r.pending.over };
      r.pending = { done: [], over: 0 };
      emit(out);
    };
    const feed = (d) => {
      const res = r.buf.push(d);
      r.pending.done.push(...res.done);
      r.pending.over += res.over;
      if (r.pending.done.length > L.MAX_LINES) { r.pending.over += r.pending.done.length - L.MAX_LINES; r.pending.done = r.pending.done.slice(-L.MAX_LINES); }
      if (!r.timer) r.timer = setTimeout(flush, 40);
    };
    for (const s of [child.stdout, child.stderr]) { const dec = new StringDecoder('utf8'); s.on('data', (b) => feed(dec.write(b))); s.on('end', () => feed(dec.end())); }
    let ended = false;
    const finish = (code, signal, error) => {
      if (ended) return;
      ended = true;
      if (r.timer) { clearTimeout(r.timer); flush(); }
      lastOutput = r.buf.text();
      if (run === r) run = null;
      emit({ type: 'end', id, code: code === null || code === undefined ? null : code, signal: signal || null, ms: Date.now() - r.started, stopped: r.stopped, error: error ? redact(String(error)) : '' });
    };
    child.on('error', (e) => finish(null, null, e.message));
    child.on('close', (code, signal) => finish(code, signal));
    return { id };
  });
  handle('jade:runCancel', async () => {
    if (!run) return false;
    const r = run;
    r.stopped = true;
    const pid = r.child.pid;
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 10000 });
    else { try { process.kill(-pid, 'SIGTERM'); } catch { try { r.child.kill('SIGTERM'); } catch { /* already gone */ } } }
    return true;
  });
  handle('jade:runOutput', async () => ({ text: redact(L.tailText(run ? run.buf.text() : lastOutput)), running: !!run }));

  return {
    /** The preview page's webContents (Studio design mode injects its picker here), or null. */
    webContents: () => wc(),
    /** Tour only: makes the preview paint once, so a window capture right after shows it. */
    async paint() {
      const c = wc();
      if (!c) return null;
      for (let i = 0; i < 6; i += 1) {
        c.invalidate();
        try { const img = await c.capturePage(); if (!img.isEmpty()) return img.toDataURL(); } catch { /* the compositor was busy */ }
        await new Promise((r) => setTimeout(r, 300));
      }
      return null;
    },
    destroy() {
      if (run) { try { if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(run.child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 }); else process.kill(-run.child.pid, 'SIGTERM'); } catch { /* exiting anyway */ } }
      const win = getWin();
      if (view && win && !win.isDestroyed()) { try { win.contentView.removeChildView(view); } catch { /* window is closing */ } }
      if (view && !view.webContents.isDestroyed()) view.webContents.close();
      view = null;
    },
  };
}

module.exports = { register, getPreviewSession, isPreviewSession, PARTITION };
