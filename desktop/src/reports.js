'use strict';
// Reports in the main process: the engine request for the data, the Save dialog, the PDF (printToPDF from a hidden window
// that loads renderer/report.html with the same strict CSP) and Open file / Show in folder. The renderer never gives
// a path to write: the user picks it here, the extension is checked and the app folders are refused.
const fs = require('node:fs');
const path = require('node:path');
const rv = require('./lib/reports');
const core = require('../renderer/report-core');

const REPORT_HTML = path.join(__dirname, '..', 'renderer', 'report.html');
const FILTERS = { xlsx: [{ name: 'Excel workbook', extensions: ['xlsx'] }], csv: [{ name: 'CSV (comma separated)', extensions: ['csv'] }], pdf: [{ name: 'PDF document', extensions: ['pdf'] }] };
const PDF_TIMEOUT_MS = 60000;

/**
 * deps: { handle, getWin, call, readSettings, writeSettings, app, dialog, shell, BrowserWindow, autoPath? }
 * autoPath(name) replaces the Save dialog; only the evidence tour (--capture-dir) passes it.
 */
function register(deps) {
  const { handle, getWin, call, readSettings, writeSettings, app, dialog, shell, BrowserWindow, autoPath } = deps;
  const saved = new Set(); // paths this app wrote in this session: the only ones Open / Show may touch

  const forbidden = () => [app.getAppPath(), path.dirname(process.execPath), process.resourcesPath, path.join(__dirname, '..')];
  const realDir = (d) => { try { return fs.realpathSync(d); } catch { return d; } };

  /** A hidden window that renders report.html. Not the app window: no preload, no IPC, same CSP in the page. */
  async function withReportWindow(fn) {
    const w = new BrowserWindow({
      show: false, width: 794, height: 1123, useContentSize: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, spellcheck: false, devTools: false, navigateOnDragDrop: false },
    });
    try {
      w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      await w.loadFile(REPORT_HTML);
      return await fn(w);
    } finally {
      if (!w.isDestroyed()) w.destroy();
    }
  }

  async function paint(w, data, group_by) {
    await w.webContents.executeJavaScript(`window.renderReport(${rv.jsLiteral(data)}, ${rv.jsLiteral({ group_by })})`);
    await w.webContents.executeJavaScript('document.fonts.ready.then(() => true)');
  }

  /** The report's colors: the light print palette (report-paper.css), or the colors of the theme shown now. */
  async function paintPaper(w, paper) {
    if (paper !== 'theme') return;
    const st = require('./lib/themestate').resolveState(readSettings(), require('electron').nativeTheme.shouldUseDarkColors);
    const t = st.themes.find((x) => x.id === st.effective);
    const v = require('../renderer/themes-core').reportVars(require('../renderer/themes-core').themeVars(t, { accent: st.accent }));
    await w.webContents.executeJavaScript(`window.setPaper(${rv.jsLiteral(v)})`);
  }

  async function makePdf(data, group_by, paper) {
    const job = withReportWindow(async (w) => { await paintPaper(w, paper); await paint(w, data, group_by); return w.webContents.printToPDF(rv.pdfOptions()); });
    let timer;
    const limit = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('The PDF took too long to build.')), PDF_TIMEOUT_MS); });
    try { return await Promise.race([job, limit]); } finally { clearTimeout(timer); }
  }

  /** Evidence only: the print page as it looks at A4 width, saved as a PNG. */
  async function capturePage(data, group_by, outFile) {
    return withReportWindow(async (w) => {
      await paint(w, data, group_by);
      const h = await w.webContents.executeJavaScript('Math.ceil(document.documentElement.scrollHeight)');
      w.setContentSize(794, Math.min(Math.max(h, 400), 4000));
      await new Promise((r) => setTimeout(r, 400));
      const img = await w.webContents.capturePage();
      fs.writeFileSync(outFile, img.toPNG());
      return { height: h };
    });
  }

  async function choose(req) {
    const name = rv.defaultName(req.format, req.data.meta.from, req.data.meta.to);
    if (autoPath) { const f = autoPath(name); fs.mkdirSync(path.dirname(f), { recursive: true }); return f; }
    const dir = readSettings().lastReportDir;
    const start = path.join(dir && fs.existsSync(dir) ? dir : app.getPath('documents'), name);
    const r = await dialog.showSaveDialog(getWin(), { title: 'Save the report', defaultPath: start, filters: FILTERS[req.format] });
    return r.canceled || !r.filePath ? null : r.filePath;
  }

  handle('jade:reportData', async (p) => {
    const req = rv.reportData(p);
    const root = readSettings().lastRoot;
    const out = await call('report_data', { ...req, ...(root ? { project: root } : {}) }, 180000);
    if (!out || !Array.isArray(out.rows)) throw new Error('The engine answered the report request in an unexpected shape.');
    return out;
  });

  handle('jade:reportSave', async (p) => {
    const req = rv.reportSave(p);
    const chosen = await choose(req);
    if (!chosen) return { canceled: true };
    const file = rv.savePath(chosen, req.format, forbidden(), { resolveReal: realDir });
    const data = { ...req.data, rows: core.exportOrder(req.data.rows, req.group_by) };
    if (req.format === 'pdf') {
      fs.writeFileSync(file, await makePdf(data, req.group_by, req.paper));
    } else {
      await call('report_export', { format: req.format, data, path: file, group_by: req.group_by, ...(req.separator ? { separator: req.separator } : {}) }, 120000);
      if (!fs.existsSync(file)) throw new Error('The engine did not write the file.');
    }
    saved.add(file);
    writeSettings({ lastReportDir: path.dirname(file) });
    return { canceled: false, path: file, name: path.basename(file), bytes: fs.statSync(file).size };
  });

  const known = (p) => { const f = rv.reportPath(p).path; if (!saved.has(f) || !fs.existsSync(f)) throw new Error('That report file is not available.'); return f; };
  handle('jade:reportOpen', async (p) => { const err = await shell.openPath(known(p)); if (err) throw new Error(err); return true; });
  handle('jade:reportReveal', async (p) => { shell.showItemInFolder(known(p)); return true; });

  return { capturePage, makePdf };
}

module.exports = { register, REPORT_HTML };
