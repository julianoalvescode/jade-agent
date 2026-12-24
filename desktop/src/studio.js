'use strict';
// Main-process side of Studio: design mode in the Preview view, rich file previews (images, PDF, Markdown, CSV, JSON), dictation,
// theme packs and data-only plugins. The renderer only sends small validated requests; the page, the files and the audio are untrusted input.
const { WebContentsView, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const v = require('./lib/validate');
const S = require('./lib/studio');
const L = require('./lib/verify');
const core = require('../renderer/studio-core');

const WORLD = 1291; // the picker lives in its own JavaScript world: the page's scripts cannot see or change it
const PDF_PARTITION = 'jade-pdf';
const MAX_CUSTOM_THEMES = 10;
const bad = (m) => { throw new v.ValidationError(m); };
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

let pdfSession = null;
let pdfAllowed = ''; // the one file path the PDF view may load
/** The PDF view's own session: no permissions, no downloads, and only the one file (plus the viewer's own pages) may load. */
function getPdfSession() {
  if (pdfSession) return pdfSession;
  pdfSession = session.fromPartition(PDF_PARTITION);
  pdfSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  pdfSession.setPermissionCheckHandler(() => false);
  pdfSession.on('will-download', (e) => e.preventDefault());
  pdfSession.webRequest.onBeforeRequest((d, cb) => {
    let ok = /^(chrome-extension|chrome|blob|data|devtools):/.test(d.url);
    if (!ok && d.url.startsWith('file:')) { try { ok = !!pdfAllowed && path.resolve(fileURLToPath(d.url)) === pdfAllowed; } catch { ok = false; } }
    cb({ cancel: !ok });
  });
  return pdfSession;
}
const isPdfSession = (s) => !!pdfSession && s === pdfSession;

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'theme';

/** ctx: { handle, getWin, send, readSettings, writeSettings, pickedFiles, userData, dialog, preview, models, gateway } */
function register(ctx) {
  const { handle, getWin, send, readSettings, writeSettings, pickedFiles, userData, dialog, preview, models, gateway } = ctx;
  const root = () => readSettings().lastRoot || '';

  // ======================== design mode ========================
  const design = { on: false, timer: null, busy: false, seq: 0 };
  const pcWc = () => { const c = preview && preview.webContents ? preview.webContents() : null; return c && !c.isDestroyed() ? c : null; };
  const run = (c, code) => c.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]);

  async function stopDesign(notify) {
    design.on = false;
    if (design.timer) { clearInterval(design.timer); design.timer = null; }
    const c = pcWc();
    if (c) { try { await run(c, 'window.__jadeStudio ? (window.__jadeStudio.stop(), 1) : 0'); } catch { /* the page is gone */ } }
    if (notify) send('jade:preview', { type: 'design', on: false });
  }

  async function handlePick(c, raw) {
    const p = S.sanitizePick(raw);
    if (!p) return;
    const url = c.getURL();
    let shot = '';
    const crop = S.cropRect(p);
    if (crop) {
      try {
        await run(c, 'window.__jadeStudio && window.__jadeStudio.hide()');
        await new Promise((r) => setTimeout(r, 80));
        c.invalidate();
        const img = await c.capturePage(crop);
        await run(c, 'window.__jadeStudio && window.__jadeStudio.show()');
        if (!img.isEmpty()) {
          const dir = path.join(userData(), 'preview-shots');
          fs.mkdirSync(dir, { recursive: true });
          shot = path.join(dir, `design-${Date.now()}-${(design.seq += 1)}.png`);
          fs.writeFileSync(shot, img.toPNG());
          pickedFiles.add(path.resolve(shot));
          try { fs.readdirSync(dir).filter((f) => /^design-.*\.png$/.test(f)).sort().slice(0, -30).forEach((f) => fs.unlinkSync(path.join(dir, f))); } catch { /* best effort */ }
        }
      } catch { /* a pick without a picture is still useful */ }
    }
    send('jade:preview', { type: 'pick', pick: { selector: p.selector, tag: p.tag, shift: p.shift, shot, rect: p.rect, url, text: S.formatPick(p, url) } });
  }

  async function tick() {
    if (!design.on || design.busy) return;
    const c = pcWc();
    if (!c || !L.allowPreviewUrl(c.getURL())) { await stopDesign(true); return; }
    design.busy = true;
    try {
      const out = await run(c, 'window.__jadeStudio ? window.__jadeStudio.drain() : null');
      if (out === null || out === undefined) { if (!c.isLoading()) await run(c, S.pickerSource()); return; }
      let list = [];
      try { list = JSON.parse(out); } catch { list = []; }
      for (const raw of Array.isArray(list) ? list.slice(0, 5) : []) await handlePick(c, raw);
    } catch { /* the page is navigating: the next tick injects again */ } finally { design.busy = false; }
  }

  handle('jade:studioDesign', async (p) => {
    if (!isObj(p) || typeof p.on !== 'boolean') bad('on must be true or false');
    if (!p.on) { await stopDesign(false); return { on: false }; }
    const c = pcWc();
    if (!c || !L.allowPreviewUrl(c.getURL())) throw new Error('Open a local page in the Preview first.');
    design.on = true;
    if (!design.timer) design.timer = setInterval(() => { tick(); }, 200);
    await tick();
    return { on: true };
  });

  // ======================== file previews ========================
  let pdf = null;
  let pdfBounds = { visible: false, x: 0, y: 0, width: 0, height: 0 };
  const pdfWc = () => (pdf && !pdf.webContents.isDestroyed() ? pdf.webContents : null);
  function applyPdfBounds() {
    if (!pdf) return;
    const b = pdfBounds;
    const show = b.visible && b.width > 8 && b.height > 8;
    pdf.setVisible(show);
    if (show) pdf.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
  }
  function ensurePdf() {
    const win = getWin();
    if (!win) throw new Error('The window is not ready.');
    if (pdf && !pdf.webContents.isDestroyed()) return pdf;
    pdf = new WebContentsView({ webPreferences: { partition: PDF_PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
      allowRunningInsecureContent: false, webviewTag: false, spellcheck: false, devTools: false, plugins: true, navigateOnDragDrop: false } });
    const c = pdf.webContents;
    c.setBackgroundThrottling(false);
    c.on('will-navigate', (e) => e.preventDefault());
    c.on('will-attach-webview', (e) => e.preventDefault());
    c.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.contentView.addChildView(pdf);
    applyPdfBounds();
    return pdf;
  }
  async function closePdf() {
    pdfBounds = { ...pdfBounds, visible: false };
    applyPdfBounds();
    const c = pdfWc();
    if (c) { try { await c.loadURL('about:blank'); } catch { /* closing anyway */ } }
    pdfAllowed = '';
  }

  handle('jade:fileOpen', async (p) => {
    if (!isObj(p) || typeof p.path !== 'string') bad('path must be a string');
    const r = S.resolvePreviewFile({ root: root(), input: p.path, allowed: pickedFiles });
    const name = path.basename(r.file);
    if (r.kind === 'pdf') {
      ensurePdf();
      pdfAllowed = path.resolve(r.file);
      try { await pdfWc().loadURL(pathToFileURL(r.file).toString()); } catch { /* the viewer reports its own error */ }
      return { kind: 'pdf', name, size: r.size };
    }
    await closePdf();
    if (r.kind === 'image') return { kind: 'image', name, size: r.size, url: `data:${core.MIME[r.ext]};base64,${fs.readFileSync(r.file).toString('base64')}` };
    return { kind: r.kind, name, size: r.size, text: fs.readFileSync(r.file, 'utf8') };
  });
  handle('jade:fileBounds', async (p) => {
    if (!isObj(p)) bad('payload must be an object');
    const n = (k) => { if (typeof p[k] !== 'number' || !Number.isFinite(p[k]) || Math.abs(p[k]) > 20000) bad(k + ' must be a number'); return Math.round(p[k]); };
    pdfBounds = { visible: p.visible === true, x: n('x'), y: n('y'), width: n('width'), height: n('height') };
    applyPdfBounds();
    return true;
  });
  handle('jade:fileClose', async () => { await closePdf(); return true; });

  // ======================== dictation ========================
  function voice() {
    let g = {};
    try { g = (gateway && gateway.store.config(root()).voice) || {}; } catch { g = {}; }
    const s = models.store;
    return S.resolveVoice({ models: { openaiKey: s.secret('openai'), customKey: s.secret('custom'), customBase: s.baseOf('custom') }, gateway: g });
  }
  const NO_KEY = 'No speech key yet. Add an OpenAI key in Settings > Models, or a voice key on the Gateway page.';
  handle('jade:dictateStatus', async () => { const r = voice(); return { ready: !!r, source: r ? r.source : '', message: r ? '' : NO_KEY }; });
  handle('jade:dictateTranscribe', async (p) => {
    if (!isObj(p) || typeof p.audio !== 'string' || typeof p.mime !== 'string') bad('audio and mime are required');
    if (p.audio.length > 28 * 1024 * 1024 || !/^[A-Za-z0-9+/=]+$/.test(p.audio)) bad('the audio is not valid');
    const cfg = voice();
    if (!cfg) throw new Error(NO_KEY);
    const req = S.buildTranscription({ base: cfg.base, key: cfg.key, model: cfg.model, audio: Buffer.from(p.audio, 'base64'), mime: p.mime });
    return { text: await S.postTranscription(req) };
  });

  // ======================== themes ========================
  const customThemes = () => { const t = readSettings().studioThemes; return Array.isArray(t) ? t.filter((x) => isObj(x) && typeof x.id === 'string' && core.validateTheme(x).ok) : []; };
  function themeState() {
    const custom = customThemes().map((t) => ({ ...core.validateTheme(t).theme, id: t.id }));
    const all = [...core.BUILTIN_THEMES, ...custom];
    const cur = readSettings().studioTheme;
    return { themes: all, current: all.some((t) => t.id === cur) ? cur : 'jade-navy' };
  }
  handle('jade:themesState', async () => themeState());
  handle('jade:themesSelect', async (p) => {
    if (!isObj(p) || typeof p.id !== 'string') bad('id must be a string');
    if (!themeState().themes.some((t) => t.id === p.id)) bad('unknown theme');
    writeSettings({ studioTheme: p.id });
    return themeState();
  });
  handle('jade:themesImport', async () => {
    const r = await dialog.showOpenDialog(getWin(), { title: 'Import a Jade theme', properties: ['openFile'], filters: [{ name: 'Theme', extensions: ['json'] }] });
    if (r.canceled || !r.filePaths[0]) return { canceled: true };
    const f = r.filePaths[0];
    if (fs.statSync(f).size > 20 * 1024) throw new Error('A theme file is at most 20 KB.');
    let data;
    try { data = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { throw new Error('That file is not valid JSON.'); }
    const ok = core.validateTheme(data);
    if (!ok.ok) throw new Error(ok.error);
    const list = customThemes();
    if (list.length >= MAX_CUSTOM_THEMES) throw new Error(`You can keep ${MAX_CUSTOM_THEMES} imported themes. Delete one first.`);
    let id = 'custom-' + slug(ok.theme.name);
    const used = new Set([...core.BUILTIN_THEMES, ...list].map((t) => t.id));
    for (let i = 2; used.has(id); i += 1) id = `custom-${slug(ok.theme.name)}-${i}`;
    writeSettings({ studioThemes: [...list, { id, ...ok.theme }], studioTheme: id });
    return { canceled: false, id, warnings: ok.warnings, state: themeState() };
  });
  handle('jade:themesExport', async (p) => {
    if (!isObj(p) || typeof p.id !== 'string') bad('id must be a string');
    const t = themeState().themes.find((x) => x.id === p.id);
    if (!t) bad('unknown theme');
    const r = await dialog.showSaveDialog(getWin(), { title: 'Export this theme', defaultPath: path.join(readSettings().lastReportDir || require('electron').app.getPath('documents'), `${slug(t.name)}.jade-theme.json`), filters: [{ name: 'Theme', extensions: ['json'] }] });
    if (r.canceled || !r.filePath) return { canceled: true };
    const file = /\.json$/i.test(r.filePath) ? r.filePath : r.filePath + '.json';
    fs.writeFileSync(file, JSON.stringify(core.themeFile(t), null, 2));
    return { canceled: false, name: path.basename(file) };
  });
  handle('jade:themesDelete', async (p) => {
    if (!isObj(p) || typeof p.id !== 'string' || !p.id.startsWith('custom-')) bad('only imported themes can be deleted');
    writeSettings({ studioThemes: customThemes().filter((t) => t.id !== p.id), ...(readSettings().studioTheme === p.id ? { studioTheme: 'jade-navy' } : {}) });
    return themeState();
  });

  // ======================== plugins ========================
  const enabledFor = () => { const all = readSettings().studioPlugins; const m = isObj(all) && isObj(all[root()]) ? all[root()] : {}; return m; };
  handle('jade:pluginsList', async () => {
    if (!root()) return { root: '', plugins: [] };
    return { root: root(), plugins: S.loadPlugins(root(), enabledFor()) };
  });
  handle('jade:pluginsEnable', async (p) => {
    if (!isObj(p) || typeof p.name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(p.name) || typeof p.enabled !== 'boolean') bad('name and enabled are required');
    if (!root()) throw new Error('Start a chat to choose a project folder first.');
    const all = isObj(readSettings().studioPlugins) ? { ...readSettings().studioPlugins } : {};
    const mine = { ...(isObj(all[root()]) ? all[root()] : {}) };
    if (p.enabled) mine[p.name] = true; else delete mine[p.name];
    all[root()] = mine;
    writeSettings({ studioPlugins: all });
    return { root: root(), plugins: S.loadPlugins(root(), mine) };
  });

  return {
    /** Tour only: a data URL of the PDF view, or null. */
    async paintPdf() {
      const c = pdfWc();
      if (!c) return null;
      for (let i = 0; i < 8; i += 1) {
        c.invalidate();
        try { const img = await c.capturePage(); if (!img.isEmpty()) return img.toDataURL(); } catch { /* compositor busy */ }
        await new Promise((r) => setTimeout(r, 400));
      }
      return null;
    },
    destroy() {
      stopDesign(false);
      const win = getWin();
      if (pdf && win && !win.isDestroyed()) { try { win.contentView.removeChildView(pdf); } catch { /* closing */ } }
      if (pdf && !pdf.webContents.isDestroyed()) pdf.webContents.close();
      pdf = null;
    },
  };
}

module.exports = { register, getPdfSession, isPdfSession };
