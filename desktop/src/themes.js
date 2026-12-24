'use strict';
// Main-process side of themes: the saved choice (theme, follow system, accent, fonts), import and export of theme files, and the
// broadcast that recolors every window at once. The page only sends small validated requests; theme files are untrusted input
// (themes-core.js accepts only known keys, hex/rgb colors and font names, so a theme can carry no CSS).
const { BrowserWindow, nativeTheme, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../renderer/themes-core');
const T = require('./lib/themestate');

const MAX_JADE_FILE = 40 * 1024;
const MAX_VSCODE_FILE = 2 * 1024 * 1024;
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

/** ctx: { handle, getWin, readSettings, writeSettings, dialog } */
function register(ctx) {
  const { handle, getWin, readSettings, writeSettings, dialog } = ctx;
  const state = () => T.resolveState(readSettings(), nativeTheme.shouldUseDarkColors);

  // The native side (scrollbars, dialogs, menus) follows the theme: its own mode, or the system when "Follow system" is on.
  function syncNative() {
    const st = state();
    nativeTheme.themeSource = st.follow.on ? 'system' : st.mode;
    return state();
  }
  function broadcast() {
    const st = syncNative();
    for (const w of BrowserWindow.getAllWindows()) {
      if (w.isDestroyed()) continue;
      w.webContents.send('jade:theme', st);
      w.webContents.send('quick:theme', st);
    }
    return st;
  }
  nativeTheme.on('updated', () => { if (state().follow.on) broadcast(); });
  syncNative();

  const set = (patch) => { writeSettings(patch); return broadcast(); };
  const readFile = (file, max) => {
    if (fs.statSync(file).size > max) throw new Error(`A theme file is at most ${Math.round(max / 1024)} KB.`);
    return fs.readFileSync(file, 'utf8');
  };
  const pickFile = async (title) => {
    const r = await dialog.showOpenDialog(getWin(), { title, properties: ['openFile'], filters: [{ name: 'Theme', extensions: ['json', 'jsonc'] }] });
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
  };
  const store = (theme) => {
    const added = T.addCustom(readSettings(), theme);
    return { id: added.id, st: set({ studioThemes: added.studioThemes, ...T.selectPatch({ ...readSettings(), studioThemes: added.studioThemes }, added.id) }) };
  };

  // the quick-entry window has its own preload: it may only read the state, from its own page
  ipcMain.handle('quick:themesState', async (event) => { if (!/\/quick\.html$/.test(String(event.senderFrame && event.senderFrame.url).split('?')[0])) throw new Error('blocked sender'); return state(); });

  handle('jade:themesState', async () => state());
  handle('jade:themesSelect', async (p) => { if (!isObj(p)) throw new T.ThemeError('invalid request'); return set(T.selectPatch(readSettings(), p.id)); });
  handle('jade:themesFollow', async (p) => set(T.followPatch(readSettings(), p)));
  handle('jade:themesAccent', async (p) => set(T.accentPatch(p)));
  handle('jade:themesFonts', async (p) => set(T.fontsPatch(readSettings(), p)));
  handle('jade:themesImport', async () => {
    const f = await pickFile('Import a Jade theme');
    if (!f) return { canceled: true };
    let data;
    try { data = JSON.parse(readFile(f, MAX_JADE_FILE)); } catch (e) { throw new Error(/at most/.test(e.message) ? e.message : 'That file is not valid JSON.'); }
    const ok = core.validateTheme(data);
    if (!ok.ok) throw new Error(ok.error);
    const { id, st } = store(ok.theme);
    return { canceled: false, id, warnings: ok.warnings, state: st };
  });
  handle('jade:themesImportVSCode', async () => {
    const f = await pickFile('Import a VS Code color theme');
    if (!f) return { canceled: true };
    const r = core.importVSCode(readFile(f, MAX_VSCODE_FILE));
    if (!r.ok) throw new Error(r.error);
    const { id, st } = store(r.theme);
    return { canceled: false, id, warnings: r.warnings, report: r.report, state: st };
  });
  handle('jade:themesExport', async (p) => {
    if (!isObj(p) || typeof p.id !== 'string') throw new T.ThemeError('id must be a string');
    const t = state().themes.find((x) => x.id === T.canon(p.id));
    if (!t) throw new T.ThemeError('unknown theme');
    const slug = t.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'theme';
    const r = await dialog.showSaveDialog(getWin(), { title: 'Export this theme', defaultPath: path.join(readSettings().lastReportDir || require('electron').app.getPath('documents'), `${slug}.jade-theme.json`), filters: [{ name: 'Theme', extensions: ['json'] }] });
    if (r.canceled || !r.filePath) return { canceled: true };
    const file = /\.json$/i.test(r.filePath) ? r.filePath : r.filePath + '.json';
    fs.writeFileSync(file, JSON.stringify(core.themeFile({ ...t, colors: core.resolveColors(t) }), null, 2));
    return { canceled: false, name: path.basename(file) };
  });
  handle('jade:themesDelete', async (p) => set(T.deletePatch(readSettings(), isObj(p) ? p.id : undefined)));
  return { state, broadcast };
}

module.exports = { register };
