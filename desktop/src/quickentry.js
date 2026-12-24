'use strict';
// Quick entry and screen capture, main-process side.
//   * A global shortcut (default Ctrl+Alt+Space, rebindable on the Shortcuts page) opens a small always-on-top prompt window.
//     The shortcut is registered with the OS only while Jade runs (it is released on quit). The prompt goes to the open chat or a
//     new one: this file sends one validated message to the main window, which does the sending as if it were typed.
//   * Capture screen: desktopCapturer lists the screens and windows (small previews), the page picks one, gets the full picture,
//     crops it in a canvas and sends the PNG back to be saved in the app's data folder. The saved file is the attachment.
// The quick window has its own preload (quick-preload.js), its own CSP (renderer/quick.html) and no access to the main window API.
const fs = require('node:fs');
const path = require('node:path');
const S = require('../renderer/features/shortcuts-core');
const cap = require('./lib/capture');

const MAX_PROMPT = 20000;

function register({ handle, getWin, send, readSettings, writeSettings, app, BrowserWindow, globalShortcut, desktopCapturer, screen, ipcMain, pickedFiles, tour }) {
  let quickWin = null;
  let registered = '';
  let regError = '';
  let lastSources = new Set();
  const savedShortcuts = () => S.sanitize(readSettings().shortcuts);
  const quickCombo = () => S.effective(savedShortcuts()).quick;
  const capturesDir = () => path.join(app.getPath('userData'), 'captures');

  // -- the prompt window ------------------------------------------------------------------------------------------------------------
  const SMALL = { width: 560, height: 196 };
  const BIG = { width: 820, height: 600 };
  function place(size) {
    const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const wa = d.workArea;
    quickWin.setBounds({ x: Math.round(wa.x + (wa.width - size.width) / 2), y: Math.round(wa.y + Math.max(40, wa.height * 0.18)), width: size.width, height: size.height });
  }
  function ensureWindow() {
    if (quickWin && !quickWin.isDestroyed()) return quickWin;
    quickWin = new BrowserWindow({
      ...SMALL, show: false, frame: false, alwaysOnTop: true, skipTaskbar: true, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      backgroundColor: '#0e0e26', title: 'Jade quick entry',
      webPreferences: { preload: path.join(__dirname, 'quick-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, spellcheck: false, devTools: false },
    });
    quickWin.setAlwaysOnTop(true, 'floating');
    quickWin.loadFile(path.join(__dirname, '..', 'renderer', 'quick.html'));
    quickWin.on('blur', () => { if (!tour && quickWin && !quickWin.isDestroyed() && quickWin.isVisible() && !quickWin.webContents.isDevToolsOpened()) quickWin.hide(); });
    quickWin.on('closed', () => { quickWin = null; });
    quickWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    quickWin.webContents.on('will-navigate', (e) => e.preventDefault());
    return quickWin;
  }
  function showQuick() {
    const w = ensureWindow();
    place(SMALL);
    const go = () => { w.show(); w.focus(); w.webContents.send('quick:shown', { combo: quickCombo() }); };
    if (w.webContents.isLoading()) w.webContents.once('did-finish-load', go); else go();
  }
  const toggleQuick = () => { if (quickWin && !quickWin.isDestroyed() && quickWin.isVisible()) quickWin.hide(); else showQuick(); };

  function applyShortcut() {
    if (registered) { try { globalShortcut.unregister(registered); } catch { /* already gone */ } registered = ''; }
    regError = '';
    if (tour) return; // evidence runs never take a real shortcut away from the user
    const accel = S.toAccelerator(quickCombo());
    try {
      if (!accel || !globalShortcut.register(accel, toggleQuick)) regError = quickCombo() + ' is used by another program. Choose a different combination.';
      else registered = accel;
    } catch (e) { regError = String(e.message || e).slice(0, 200); }
  }
  app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch { /* quitting */ } });

  // -- shortcuts page (main window) --------------------------------------------------------------------------------------------------
  const shortcutsState = () => ({ saved: savedShortcuts(), effective: S.effective(savedShortcuts()), global: { id: 'quick', registered: !!registered, error: regError, off: !!tour } });
  handle('jade:shortcutsGet', async () => shortcutsState());
  handle('jade:shortcutsSet', async (p) => {
    if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !S.REBINDABLE.includes(p.id)) throw new Error('invalid request: id must be a shortcut that can be changed');
    const cur = savedShortcuts();
    if (p.combo === null || p.combo === undefined || p.combo === '') delete cur[p.id];
    else {
      const r = S.check(p.combo, { global: !!S.BY_ID[p.id].global });
      if (!r.ok) throw new Error(r.reason);
      const other = S.conflict(cur, p.id, r.combo);
      if (other) throw new Error(`${r.combo} is already used for "${S.BY_ID[other].label}".`);
      cur[p.id] = r.combo;
    }
    writeSettings({ shortcuts: cur });
    if (p.id === 'quick') applyShortcut();
    return shortcutsState();
  });
  handle('jade:quickOpen', async () => { showQuick(); return true; });

  // -- capture (used by the main window and by the quick window) -----------------------------------------------------------------------
  async function sources() {
    const list = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: cap.THUMB, fetchWindowIcons: false });
    lastSources = new Set(list.map((s) => s.id));
    return cap.publicSources(list.map((s) => ({ id: s.id, name: s.name, thumb: s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL() })));
  }
  async function pick(p) {
    if (!p || !cap.isSourceId(p.id) || !lastSources.has(p.id)) throw new Error('invalid request: choose a screen or window from the list');
    const d = screen.getPrimaryDisplay();
    const list = await desktopCapturer.getSources({ types: [p.id.startsWith('screen') ? 'screen' : 'window'], thumbnailSize: cap.fullSize(d), fetchWindowIcons: false });
    const hit = list.find((s) => s.id === p.id);
    if (!hit || hit.thumbnail.isEmpty()) throw new Error('That screen or window cannot be captured right now.');
    const size = hit.thumbnail.getSize();
    return { dataUrl: hit.thumbnail.toDataURL(), width: size.width, height: size.height };
  }
  async function save(p) {
    const buf = cap.decodePng(p && p.dataUrl);
    fs.mkdirSync(capturesDir(), { recursive: true });
    const file = path.join(capturesDir(), cap.captureName(Date.now()));
    fs.writeFileSync(file, buf);
    pickedFiles.add(path.resolve(file)); // so the attachment thumbnail (imageData) may show it
    return { path: file };
  }
  handle('jade:captureSources', async () => sources());
  handle('jade:capturePick', async (p) => pick(p));
  handle('jade:captureSave', async (p) => save(p));

  // -- the quick window's own channel -----------------------------------------------------------------------------------------------------
  function qhandle(name, fn) {
    ipcMain.handle('quick:' + name, async (event, payload) => {
      if (!quickWin || quickWin.isDestroyed() || event.sender !== quickWin.webContents) throw new Error('blocked sender');
      try { return { ok: true, value: await fn(payload) }; } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 300) }; }
    });
  }
  qhandle('captureSources', async () => sources());
  qhandle('capturePick', async (p) => pick(p));
  qhandle('captureSave', async (p) => save(p));
  qhandle('resize', async (p) => { if (!p || !['small', 'big'].includes(p.mode)) throw new Error('invalid request'); place(p.mode === 'big' ? BIG : SMALL); return true; });
  qhandle('close', async () => { if (quickWin) quickWin.hide(); return true; });
  qhandle('submit', async (p) => {
    if (!p || typeof p !== 'object') throw new Error('invalid request: payload must be an object');
    if (typeof p.text !== 'string' || !p.text.trim() || p.text.length > MAX_PROMPT) throw new Error(`Write a message (up to ${MAX_PROMPT} characters).`);
    const files = Array.isArray(p.files) ? p.files : [];
    if (files.length > 5 || files.some((f) => typeof f !== 'string' || !pickedFiles.has(path.resolve(f)))) throw new Error('invalid request: attachments must be captures made here');
    const w = getWin();
    if (!w || w.isDestroyed()) throw new Error('The main window is closed.');
    send('jade:quick', { text: p.text.trim(), newChat: p.newChat === true, files: files.map((f) => path.resolve(f)) });
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
    if (quickWin) quickWin.hide();
    return true;
  });

  applyShortcut();
  return {
    shortcuts: shortcutsState,
    // evidence only: open the quick window with some text and save a picture of it
    async tourShot(file, text) {
      const w = ensureWindow();
      place(SMALL);
      if (w.webContents.isLoading()) await new Promise((r) => w.webContents.once('did-finish-load', r));
      w.show();
      await w.webContents.executeJavaScript(`(() => { const t = document.getElementById('q-text'); t.value = ${JSON.stringify(text || '')}; t.dispatchEvent(new Event('input')); })()`);
      await new Promise((r) => setTimeout(r, 700));
      const img = await w.webContents.capturePage();
      fs.writeFileSync(file, img.toPNG());
      w.hide();
    },
    destroy() { if (quickWin && !quickWin.isDestroyed()) quickWin.destroy(); },
  };
}

module.exports = { register };
