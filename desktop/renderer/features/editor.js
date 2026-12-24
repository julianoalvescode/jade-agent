/* Jade Desktop: the code editor. A page (Code, openPage('code')) and a tab of the side panel, both showing the same editor:
   file explorer, tabs, Monaco in its own frame (editor/host.html), quick open, project search, diff against HEAD, save.
   The editor is one element (the "dock") that follows an empty slot in the page or in the panel, so moving it between the two never
   reloads Monaco. All file access goes through the editor* calls of the preload bridge; this file never builds HTML from file text. */
(function () {
  'use strict';
  const win = window;
  const doc = document;
  const api = win.jade;
  const Core = win.JadeEditorCore;
  const hub = (win.jadeApp = win.jadeApp || {});
  if (!api || !Core) return;

  const FRAME_URL = 'jade-editor://app/editor/host.html';
  const FRAME_ORIGIN = 'jade-editor://app';
  const SVG = 'http://www.w3.org/2000/svg';
  const POLL_MS = 2500;
  const MOD = /Mac|iPhone|iPad/.test(win.navigator.platform) ? '\u2318' : 'Ctrl';
  const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const toast = (t) => { if (typeof hub.toast === 'function') hub.toast(t); };
  async function call(name, payload) {
    const r = await api[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const appState = () => (typeof hub.getState === 'function' ? hub.getState() : {}) || {};

  // -- small drawn icons (stroke 1.5, 16x16) ---------------------------------------------------------
  const ICONS = {
    file: 'M4 1.75h5l3 3v9.5H4z M9 1.75v3h3',
    folder: 'M1.75 4h4.5l1.5 1.75h6.5v7.5H1.75z',
    chevron: 'M6 3.5L10.5 8 6 12.5',
    newFile: 'M4 1.75h5l3 3v9.5H4z M8 7v4M6 9h4',
    newFolder: 'M1.75 4h4.5l1.5 1.75h6.5v7.5H1.75z M8 7.5v4M6 9.5h4',
    refresh: 'M13 8a5 5 0 1 1-1.6-3.7 M13 2.5v3h-3',
    collapse: 'M3 6l5-3.5L13 6 M3 10l5 3.5 5-3.5',
    search: 'M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9z M10.4 10.4L14 14',
    diff: 'M5 2.5v11 M11 2.5v11 M2.5 6h5M3.5 10h3 M9 5h4M11 7V3',
    format: 'M2.5 4h11M2.5 7h7M2.5 10h11M2.5 13h7',
    gear: 'M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4',
    close: 'M4 4l8 8M12 4l-8 8',
    up: 'M4 9.5L8 5.5l4 4', down: 'M4 6.5L8 10.5l4-4',
    undo: 'M3.5 6.5h6a3 3 0 0 1 0 6H6 M6 3.5L3.5 6.5 6 9.5',
    eye: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z M8 6.25a1.75 1.75 0 1 0 0 3.5 1.75 1.75 0 0 0 0-3.5z',
    sidebar: 'M2 2.5h12v11H2z M6 2.5v11',
    changes: 'M4 2.5v8 M4 13.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z M12 2.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z M12 5.5v3.5a2.5 2.5 0 0 1-2.5 2.5H8',
    wide: 'M2 5l-1 3 1 3 M14 5l1 3-1 3 M4.5 8h7',
  };
  function icon(name, size) {
    const svg = doc.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', String(size || 16));
    svg.setAttribute('height', String(size || 16));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.5');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const p = doc.createElementNS(SVG, 'path');
    p.setAttribute('d', ICONS[name] || '');
    svg.appendChild(p);
    return svg;
  }
  function iconBtn(name, label, fn, cls) {
    const b = el('button', 'ed-ib' + (cls ? ' ' + cls : ''));
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.appendChild(icon(name));
    if (fn) b.addEventListener('click', fn);
    return b;
  }
  function textBtn(text, fn, cls) {
    const b = el('button', 'ed-tb' + (cls ? ' ' + cls : ''), text);
    b.type = 'button';
    if (fn) b.addEventListener('click', fn);
    return b;
  }

  // -- state -------------------------------------------------------------------------------------------
  const SETTINGS_KEY = 'jade.editor.settings';
  const DEFAULTS = { fontSize: 13, wordWrap: false, tabSize: 2, minimap: true, ignored: false, reveal: true };
  function loadSettings() {
    try { const o = JSON.parse(win.localStorage.getItem(SETTINGS_KEY) || '{}'); return { ...DEFAULTS, ...(o && typeof o === 'object' ? o : {}) }; } catch { return { ...DEFAULTS }; }
  }
  const S = {
    settings: loadSettings(), rootPath: '', rootName: '', tabs: [], active: null, mru: [], view: 'files', sideOpen: null, preferPane: false,
    children: new Map(), expanded: new Set(), selected: null, git: {}, gitFiles: [], gitOn: false, treeErr: '',
    frame: null, ready: false, outbox: [], waiters: new Map(), rid: 0, mode: null, slot: null, visible: false, cursor: null,
    files: null, filesAt: 0, search: { q: '', regex: false, case: false, word: false, include: '', hits: [], files: 0, truncated: false, loading: false, err: '', done: false },
    polling: null,
  };
  const saveSettings = () => { try { win.localStorage.setItem(SETTINGS_KEY, JSON.stringify(S.settings)); } catch { /* storage may be off */ } };
  const tabOf = (p) => S.tabs.find((t) => t.path === p) || null;
  const activeTab = () => tabOf(S.active);

  // -- the frame ---------------------------------------------------------------------------------------
  function postFrame(msg) {
    if (S.ready && S.frame && S.frame.contentWindow) S.frame.contentWindow.postMessage(msg, FRAME_ORIGIN); else S.outbox.push(msg);
  }
  function hostValue(path) {
    return new Promise((resolve) => {
      S.rid += 1;
      const rid = S.rid;
      const timer = setTimeout(() => { S.waiters.delete(rid); resolve(null); }, 8000);
      S.waiters.set(rid, (v) => { clearTimeout(timer); resolve(v); });
      postFrame({ t: 'value', path, rid });
    });
  }
  function onFrameMessage(ev) {
    if (!S.frame || ev.source !== S.frame.contentWindow || ev.origin !== FRAME_ORIGIN) return;
    const m = ev.data;
    if (!m || typeof m !== 'object') return;
    switch (m.t) {
      case 'ready': S.ready = true; S.outbox.splice(0).forEach((x) => S.frame.contentWindow.postMessage(x, FRAME_ORIGIN)); pushSettings(); pushTheme(); break;
      case 'dirty': { const t = tabOf(m.path); if (t) { t.dirty = m.dirty === true; if (t.dirty) t.preview = false; paintTabs(); } break; }
      case 'cursor': S.cursor = m; paintStatus(); break;
      case 'save': if (m.path) save(m.path); break;
      case 'value': { const w = S.waiters.get(m.rid); if (w) { S.waiters.delete(m.rid); w(typeof m.value === 'string' ? m.value : null); } break; }
      case 'cmd': command(m.name); break;
      case 'key': win.dispatchEvent(new win.KeyboardEvent('keydown', { key: m.key, ctrlKey: !!m.ctrlKey, metaKey: !!m.metaKey, shiftKey: !!m.shiftKey, altKey: !!m.altKey, bubbles: true, cancelable: true })); break;
      case 'ask': askJade(m); break;
      case 'toast': toast(String(m.text || '')); break;
      case 'diffInfo': { const t = tabOf(m.path); if (t) { t.hunks = m.hunks; paintCrumb(); } break; }
      case 'error': toast('Editor: ' + String(m.text || 'error').slice(0, 200)); break;
      default: break;
    }
  }
  win.addEventListener('message', onFrameMessage);
  // the Monaco colors come from the active theme (features/themes.js); the frame has none of its own
  function pushTheme() {
    const th = win.jadeApp && win.jadeApp.themes && win.jadeApp.themes.monaco();
    if (th) postFrame({ t: 'theme', monaco: th.data, vars: th.vars });
  }
  win.addEventListener('jade-theme', pushTheme);
  function pushSettings() {
    const s = S.settings;
    postFrame({ t: 'settings', settings: { fontSize: s.fontSize, wordWrap: s.wordWrap ? 'on' : 'off', tabSize: s.tabSize, minimap: s.minimap } });
  }
  function command(name) {
    if (name === 'quickOpen') openQuickOpen();
    else if (name === 'search') showSearch();
    else if (name === 'closeTab' && S.active) closeTab(S.active);
  }

  // -- dock (the editor's element) ---------------------------------------------------------------------
  const D = {};
  function build() {
    if (D.dock) return;
    const dock = el('section', 'ed');
    dock.setAttribute('aria-label', 'Code editor');
    dock.hidden = true;
    D.dock = dock;

    D.side = el('div', 'ed-side');
    const viewTabs = el('div', 'ed-views');
    viewTabs.setAttribute('role', 'tablist');
    viewTabs.setAttribute('aria-label', 'Sidebar view');
    D.viewBtns = {};
    [['files', 'Files'], ['search', 'Search'], ['changes', 'Changes']].forEach(([id, label]) => {
      const b = el('button', 'ed-view', label);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.addEventListener('click', () => setView(id));
      D.viewBtns[id] = b;
      viewTabs.appendChild(b);
    });
    D.changeBadge = el('span', 'ed-badge');
    D.viewBtns.changes.appendChild(D.changeBadge);
    D.side.appendChild(viewTabs);

    D.filesView = el('div', 'ed-pane');
    const bar = el('div', 'ed-sidebar');
    D.rootLabel = el('span', 'ed-root', 'No project');
    bar.appendChild(D.rootLabel);
    bar.appendChild(iconBtn('newFile', 'New file', () => newEntry('file')));
    bar.appendChild(iconBtn('newFolder', 'New folder', () => newEntry('folder')));
    bar.appendChild(iconBtn('refresh', 'Refresh', () => refreshAll()));
    bar.appendChild(iconBtn('collapse', 'Collapse all folders', () => { S.expanded.clear(); paintTree(); }));
    D.ignBtn = iconBtn('eye', 'Show hidden folders (.git, node_modules, build output)', () => { S.settings.ignored = !S.settings.ignored; saveSettings(); S.children.clear(); S.files = null; loadDir('').then(paintTree); paintToggles(); });
    D.ignBtn.setAttribute('aria-pressed', 'false');
    bar.appendChild(D.ignBtn);
    D.filesView.appendChild(bar);
    D.tree = el('div', 'ed-tree');
    D.tree.setAttribute('role', 'tree');
    D.tree.setAttribute('aria-label', 'Project files');
    D.tree.addEventListener('keydown', treeKey);
    D.filesView.appendChild(D.tree);
    D.side.appendChild(D.filesView);

    D.searchView = el('div', 'ed-pane');
    D.searchView.hidden = true;
    buildSearch();
    D.side.appendChild(D.searchView);

    D.changesView = el('div', 'ed-pane');
    D.changesView.hidden = true;
    D.changesList = el('ul', 'ed-changes');
    D.changesView.appendChild(D.changesList);
    D.side.appendChild(D.changesView);

    D.main = el('div', 'ed-main');
    const head = el('div', 'ed-head');
    D.sideBtn = iconBtn('sidebar', 'Show or hide the explorer', () => { S.sideOpen = D.side.hidden; layoutSide(); }, 'ed-sidebtn');
    head.appendChild(D.sideBtn);
    D.tabs = el('div', 'ed-tabs');
    D.tabs.setAttribute('role', 'tablist');
    D.tabs.setAttribute('aria-label', 'Open files');
    head.appendChild(D.tabs);
    const tools = el('div', 'ed-tools');
    tools.appendChild(iconBtn('search', `Quick open (${MOD}+P)`, () => openQuickOpen()));
    D.wideBtn = iconBtn('wide', 'Make the side panel wider or narrower', () => togglePanelWidth());
    tools.appendChild(D.wideBtn);
    D.gearBtn = iconBtn('gear', 'Editor settings', () => toggleSettings());
    D.gearBtn.setAttribute('aria-haspopup', 'dialog');
    tools.appendChild(D.gearBtn);
    head.appendChild(tools);
    D.main.appendChild(head);

    D.crumb = el('div', 'ed-crumb');
    D.main.appendChild(D.crumb);
    D.banner = el('div', 'ed-banner');
    D.banner.hidden = true;
    D.banner.setAttribute('role', 'alert');
    D.main.appendChild(D.banner);
    D.stage = el('div', 'ed-stage');
    D.note = el('div', 'ed-note');
    D.note.hidden = true;
    D.stage.appendChild(D.note);
    D.main.appendChild(D.stage);
    D.status = el('div', 'ed-status');
    D.main.appendChild(D.status);

    dock.appendChild(D.side);
    dock.appendChild(D.main);
    doc.body.appendChild(dock);

    D.settings = el('div', 'ed-pop');
    D.settings.hidden = true;
    D.settings.setAttribute('role', 'dialog');
    D.settings.setAttribute('aria-label', 'Editor settings');
    dock.appendChild(D.settings);

    D.menu = el('ul', 'ed-menu');
    D.menu.hidden = true;
    D.menu.setAttribute('role', 'menu');
    dock.appendChild(D.menu);
    doc.addEventListener('pointerdown', (e) => { if (!D.menu.hidden && !D.menu.contains(e.target)) closeMenu(); if (!D.settings.hidden && !D.settings.contains(e.target) && !D.gearBtn.contains(e.target)) D.settings.hidden = true; }, true);

    paintToggles();
    layoutSide();
    paintTabs();
    paintStatus();
    paintCrumb();
    setView('files', true);
  }

  function ensureFrame() {
    if (S.frame) return;
    build();
    const f = el('iframe', 'ed-frame');
    f.title = 'Code editor';
    f.setAttribute('referrerpolicy', 'no-referrer');
    f.src = FRAME_URL;
    S.frame = f;
    D.stage.insertBefore(f, D.note);
  }

  // -- placing the dock over a slot --------------------------------------------------------------------
  let ro = null;
  let lastRect = '';
  function place() {
    if (!D.dock || !S.slot || !doc.contains(S.slot)) { if (D.dock) D.dock.hidden = true; S.visible = false; return; }
    const r = S.slot.getBoundingClientRect();
    if (r.width < 40 || r.height < 40 || S.slot.offsetParent === null) { D.dock.hidden = true; S.visible = false; return; }
    const key = [r.left, r.top, r.width, r.height].map(Math.round).join(',');
    if (D.dock.hidden) { D.dock.hidden = false; S.visible = true; onShown(); }
    if (key === lastRect) return;
    lastRect = key;
    Object.assign(D.dock.style, { left: Math.round(r.left) + 'px', top: Math.round(r.top) + 'px', width: Math.round(r.width) + 'px', height: Math.round(r.height) + 'px' });
    D.dock.classList.toggle('ed-narrow', r.width < 620);
    layoutSide();
  }
  function attach(slot, mode) {
    ensureFrame();
    S.slot = slot;
    S.mode = mode;
    lastRect = '';
    if (!ro && win.ResizeObserver) ro = new win.ResizeObserver(() => place());
    if (ro) { ro.disconnect(); ro.observe(slot); }
    D.wideBtn.hidden = mode !== 'pane';
    place();
  }
  function detach(mode) {
    if (mode && S.mode !== mode) return;
    S.slot = null;
    S.mode = null;
    if (ro) ro.disconnect();
    if (D.dock) D.dock.hidden = true;
    S.visible = false;
  }
  win.addEventListener('resize', () => place());
  setInterval(() => { if (S.slot) place(); }, 400); // the panel can move without changing size (sidebar collapse)

  function onShown() {
    ensureRoot().then(() => { paintTree(); refreshGit(); });
    startPolling();
    if (S.tabs.length && S.active) postFrame({ t: 'focus' });
  }

  // -- project root and tree ---------------------------------------------------------------------------
  async function ensureRoot() {
    try {
      const r = await call('editorTree', { path: '', showIgnored: S.settings.ignored });
      const rootPath = appState().root || r.root;
      if (S.rootPath && S.rootPath !== rootPath) resetProject();
      S.rootPath = rootPath;
      S.rootName = r.root;
      S.children.set('', r.entries);
      S.treeErr = '';
      D.rootLabel.textContent = r.root;
      D.rootLabel.title = rootPath;
    } catch (e) { S.treeErr = e.message; }
  }
  function resetProject() {
    const dirty = S.tabs.filter((t) => t.dirty).length;
    S.tabs.slice().forEach((t) => postFrame({ t: 'close', path: t.path }));
    S.tabs = []; S.active = null; S.mru = []; S.children.clear(); S.expanded.clear(); S.selected = null; S.git = {}; S.gitFiles = []; S.files = null;
    if (dirty) toast(`Closed ${dirty} unsaved ${dirty === 1 ? 'file' : 'files'} of the previous project.`);
    postFrame({ t: 'empty' });
    paintTabs(); paintCrumb(); paintStatus(); paintNote();
  }
  async function loadDir(p) {
    try {
      const r = await call('editorTree', { path: p, showIgnored: S.settings.ignored });
      S.children.set(p, r.entries);
      if (!p) { S.rootName = r.root; D.rootLabel.textContent = r.root; }
      S.treeErr = '';
    } catch (e) { if (!p) S.treeErr = e.message; else { S.children.delete(p); S.expanded.delete(p); toast(e.message); } }
  }
  async function refreshAll() {
    await ensureRoot();
    await Promise.all([...S.expanded].map((p) => loadDir(p)));
    S.files = null;
    paintTree();
    refreshGit();
  }
  async function refreshGit() {
    if (!appState().session) { S.git = {}; S.gitFiles = []; S.gitOn = false; paintTree(); paintChanges(); return; }
    try {
      const r = await call('changes', {});
      S.gitOn = r.git !== false;
      S.gitFiles = r.files || [];
      const map = {};
      S.gitFiles.forEach((f) => { map[f.path] = f.letter; });
      S.git = map;
    } catch { S.git = {}; S.gitFiles = []; }
    paintTree(); paintChanges(); paintCrumb();
  }

  const LETTER_SHOWN = { M: 'M', A: 'A', '?': 'U', D: 'D', R: 'R', U: '!' };
  const LETTER_CLASS = { M: 'm', A: 'a', '?': 'u', D: 'd', R: 'm', U: 'x' };
  function rows() {
    const out = [];
    (function walk(dirPath, level) {
      for (const e of S.children.get(dirPath) || []) {
        out.push({ ...e, level });
        if (e.dir && S.expanded.has(e.path) && S.children.has(e.path)) walk(e.path, level + 1);
      }
    }('', 1));
    return out;
  }
  let focusPath = null;
  function paintTree() {
    if (!D.tree) return;
    const hadFocus = D.tree.contains(doc.activeElement);
    D.tree.textContent = '';
    if (S.treeErr) { D.tree.appendChild(el('p', 'ed-empty', S.treeErr)); return; }
    const list = rows();
    if (!list.length) { D.tree.appendChild(el('p', 'ed-empty', S.children.has('') ? 'This folder is empty.' : 'Loading\u2026')); return; }
    const focus = focusPath && list.some((r) => r.path === focusPath) ? focusPath : (S.selected && list.some((r) => r.path === S.selected) ? S.selected : list[0].path);
    for (const r of list) {
      const row = el('div', 'ed-row');
      row.setAttribute('role', 'treeitem');
      row.setAttribute('aria-level', String(r.level));
      row.setAttribute('aria-selected', String(S.selected === r.path));
      row.dataset.path = r.path;
      row.tabIndex = r.path === focus ? 0 : -1;
      row.style.paddingLeft = (8 + (r.level - 1) * 12) + 'px';
      const letter = Core.gitLetter(S.git, r.path, r.dir);
      if (r.dir) {
        const open = S.expanded.has(r.path);
        row.setAttribute('aria-expanded', String(open));
        const ch = icon('chevron', 12); ch.classList.add('ed-chev'); if (open) ch.classList.add('open');
        row.appendChild(ch);
      } else {
        row.appendChild(el('span', 'ed-chev-gap'));
      }
      const ic = icon(r.dir ? 'folder' : 'file', 14);
      ic.classList.add('ed-fico');
      row.appendChild(ic);
      const name = el('span', 'ed-name', r.name);
      row.appendChild(name);
      if (r.link) row.title = r.path + ' (link)'; else row.title = r.path;
      if (letter) {
        row.classList.add('g-' + (LETTER_CLASS[letter] || 'm'));
        row.appendChild(el('span', 'ed-gl', r.dir ? '\u2022' : (LETTER_SHOWN[letter] || letter)));
      }
      if (S.active === r.path) row.classList.add('active');
      row.addEventListener('click', (e) => { focusPath = r.path; treeClick(r, e.detail >= 2); });
      row.addEventListener('contextmenu', (e) => { e.preventDefault(); focusPath = r.path; openTreeMenu(r, e.clientX, e.clientY); });
      D.tree.appendChild(row);
    }
    if (hadFocus) { const n = D.tree.querySelector('[tabindex="0"]'); if (n) n.focus(); }
  }
  function treeClick(r, dbl) {
    S.selected = r.path;
    if (r.dir) { toggleDir(r.path); return; }
    openFile(r.path, { preview: !dbl });
  }
  async function toggleDir(p) {
    if (S.expanded.has(p)) S.expanded.delete(p); else { S.expanded.add(p); if (!S.children.has(p)) { await loadDir(p); } }
    paintTree();
  }
  function treeKey(e) {
    const list = rows();
    const i = list.findIndex((r) => r.path === (doc.activeElement && doc.activeElement.dataset ? doc.activeElement.dataset.path : null));
    if (i < 0) return;
    const r = list[i];
    const focusAt = (n) => { const t = list[Math.max(0, Math.min(list.length - 1, n))]; focusPath = t.path; S.selected = t.path; paintTree(); const node = D.tree.querySelector(`[data-path="${CSS.escape(t.path)}"]`); if (node) node.focus(); };
    if (e.key === 'ArrowDown') { e.preventDefault(); focusAt(i + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); focusAt(i - 1); }
    else if (e.key === 'ArrowRight' && r.dir) { e.preventDefault(); if (!S.expanded.has(r.path)) toggleDir(r.path).then(() => focusAt(i)); else focusAt(i + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); if (r.dir && S.expanded.has(r.path)) toggleDir(r.path).then(() => focusAt(i)); else { const up = list.findIndex((x) => x.path === Core.dirName(r.path)); if (up >= 0) focusAt(up); } }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); treeClick(r, e.key === 'Enter'); }
    else if (e.key === 'F2') { e.preventDefault(); renameEntry(r); }
    else if (e.key === 'Delete') { e.preventDefault(); deleteEntry(r); }
    else if (e.key === 'Home') { e.preventDefault(); focusAt(0); }
    else if (e.key === 'End') { e.preventDefault(); focusAt(list.length - 1); }
  }
  /** Expand every folder above `p`, then select and scroll to it. */
  async function revealInTree(p) {
    const parts = p.split('/');
    for (let i = 1; i < parts.length; i += 1) {
      const dir = parts.slice(0, i).join('/');
      if (!S.children.has(dir)) await loadDir(dir);
      S.expanded.add(dir);
    }
    S.selected = p;
    focusPath = p;
    paintTree();
    const node = D.tree && D.tree.querySelector(`[data-path="${CSS.escape(p)}"]`);
    if (node && node.scrollIntoView) node.scrollIntoView({ block: 'nearest' });
  }

  // -- context menus -----------------------------------------------------------------------------------
  function closeMenu() { D.menu.hidden = true; D.menu.textContent = ''; }
  function openMenu(items, x, y) {
    D.menu.textContent = '';
    for (const it of items) {
      if (it === '-') { const sep = el('li', 'ed-sep'); sep.setAttribute('role', 'separator'); D.menu.appendChild(sep); continue; }
      const li = el('li');
      li.setAttribute('role', 'none');
      const b = el('button', 'ed-mi' + (it.danger ? ' danger' : ''), it.label);
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      if (it.disabled) b.disabled = true;
      b.addEventListener('click', () => { closeMenu(); it.run(); });
      li.appendChild(b);
      D.menu.appendChild(li);
    }
    D.menu.hidden = false;
    const host = D.dock.getBoundingClientRect();
    const w = D.menu.offsetWidth || 200;
    const h = D.menu.offsetHeight || 160;
    D.menu.style.left = Math.max(4, Math.min(x - host.left, host.width - w - 4)) + 'px';
    D.menu.style.top = Math.max(4, Math.min(y - host.top, host.height - h - 4)) + 'px';
    const first = D.menu.querySelector('button:not([disabled])');
    if (first) first.focus();
  }
  doc.addEventListener('keydown', (e) => {
    if (!D.menu || D.menu.hidden) return;
    const items = [...D.menu.querySelectorAll('button:not([disabled])')];
    const i = items.indexOf(doc.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
  }, true);
  function openTreeMenu(r, x, y) {
    const dirOf = r.dir ? r.path : Core.dirName(r.path);
    openMenu([
      ...(r.dir ? [] : [{ label: 'Open', run: () => openFile(r.path, { preview: false }) }, ...(S.git[r.path] ? [{ label: 'Open changes', run: () => openDiff(r.path) }] : [])]),
      { label: 'New file\u2026', run: () => newEntry('file', dirOf) },
      { label: 'New folder\u2026', run: () => newEntry('folder', dirOf) },
      '-',
      { label: 'Rename\u2026', run: () => renameEntry(r) },
      { label: 'Delete\u2026', danger: true, run: () => deleteEntry(r) },
      '-',
      { label: 'Copy relative path', run: () => call('copy', { text: r.path }).then(() => toast('Path copied.')).catch((e) => toast(e.message)) },
      { label: 'Show in the file manager', run: () => call('showFolder', { file: r.path }).catch((e) => toast(e.message)) },
    ], x, y);
  }

  // -- dialogs (native <dialog>: Esc and focus are handled by the browser, and pages.js leaves open dialogs alone) ------------
  const dlg = el('dialog', 'modal ed-dialog');
  doc.body.appendChild(dlg);
  /** { title, text?, input?: {value, placeholder}, buttons: [{id, label, primary?, danger?}] } -> { id, value } (id null on Esc). */
  function ask(spec) {
    return new Promise((resolve) => {
      dlg.textContent = '';
      const form = el('form', 'modal-body ed-dlg-body');
      form.method = 'dialog';
      form.appendChild(el('h2', 'ed-dlg-title', spec.title));
      if (spec.text) form.appendChild(el('p', 'modal-lead', spec.text));
      let input = null;
      if (spec.input) {
        input = el('input', 'field ed-dlg-input');
        input.type = 'text';
        input.value = spec.input.value || '';
        input.placeholder = spec.input.placeholder || '';
        input.maxLength = 400;
        input.setAttribute('aria-label', spec.title);
        form.appendChild(input);
      }
      const actions = el('div', 'modal-actions');
      let result = { id: null, value: '' };
      for (const b of spec.buttons) {
        const btn = el('button', 'btn ' + (b.primary ? 'btn-primary' : (b.danger ? 'btn-danger' : 'btn-ghost')), b.label);
        btn.type = b.primary && input ? 'submit' : 'button';
        btn.addEventListener('click', () => { result = { id: b.id, value: input ? input.value : '' }; dlg.close(); });
        actions.appendChild(btn);
      }
      form.appendChild(actions);
      if (input) form.addEventListener('submit', (e) => { e.preventDefault(); const p = spec.buttons.find((b) => b.primary); result = { id: p ? p.id : null, value: input.value }; dlg.close(); });
      dlg.appendChild(form);
      dlg.addEventListener('close', () => resolve(result), { once: true });
      dlg.showModal();
      if (input) { input.focus(); const dot = input.value.lastIndexOf('.'); input.setSelectionRange(0, dot > 0 && spec.input.stem ? dot : input.value.length); } else { const p = actions.querySelector('.btn-primary, .btn-danger') || actions.lastChild; if (p) p.focus(); }
    });
  }

  // -- explorer actions --------------------------------------------------------------------------------
  const joinPath = (dir, name) => (dir ? dir + '/' + name : name);
  const validName = (n) => typeof n === 'string' && n.trim() && !/[\\:*?"<>|\u0000-\u001f]/.test(n) && n !== '.' && n !== '..';
  async function newEntry(kind, dirArg) {
    let dir = dirArg;
    if (dir === undefined) { const sel = S.selected; const row = sel ? rows().find((r) => r.path === sel) : null; dir = row ? (row.dir ? row.path : Core.dirName(row.path)) : ''; }
    const r = await ask({ title: kind === 'file' ? 'New file' : 'New folder', text: dir ? `In ${dir}` : 'In the project folder', input: { placeholder: kind === 'file' ? 'name.ext, or folder/name.ext' : 'folder name' }, buttons: [{ id: 'no', label: 'Cancel' }, { id: 'ok', label: 'Create', primary: true }] });
    if (r.id !== 'ok') return;
    const rel = r.value.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!rel || !rel.split('/').every(validName)) { toast('That name is not allowed.'); return; }
    try {
      const parts = rel.split('/');
      let at = dir;
      for (let i = 0; i < parts.length - 1; i += 1) { at = joinPath(at, parts[i]); try { await call('editorCreate', { path: at, kind: 'folder' }); } catch { /* already there */ } }
      const full = joinPath(dir, rel);
      await call('editorCreate', { path: full, kind });
      await refreshAll();
      await revealInTree(full);
      if (kind === 'file') openFile(full, { preview: false });
    } catch (e) { toast(e.message); }
  }
  async function renameEntry(r) {
    const res = await ask({ title: 'Rename', text: r.path, input: { value: r.name, stem: true }, buttons: [{ id: 'no', label: 'Cancel' }, { id: 'ok', label: 'Rename', primary: true }] });
    if (res.id !== 'ok') return;
    const name = res.value.trim();
    if (!validName(name) || name.includes('/')) { toast('That name is not allowed.'); return; }
    const to = joinPath(Core.dirName(r.path), name);
    if (to === r.path) return;
    try {
      await call('editorRename', { from: r.path, to });
      // open files inside the renamed path follow it, with their unsaved text
      for (const t of S.tabs.slice()) {
        if (t.path === r.path || t.path.startsWith(r.path + '/')) {
          const next = to + t.path.slice(r.path.length);
          postFrame({ t: 'retarget', from: t.path, to: next, dirty: t.dirty });
          if (S.active === t.path) S.active = next;
          S.mru = S.mru.map((p) => (p === t.path ? next : p));
          t.path = next;
        }
      }
      if (S.expanded.has(r.path)) { S.expanded.delete(r.path); S.expanded.add(to); }
      S.children.delete(r.path);
      await refreshAll();
      await revealInTree(to);
      paintTabs(); paintCrumb();
    } catch (e) { toast(e.message); }
  }
  async function deleteEntry(r) {
    const inside = S.tabs.filter((t) => t.path === r.path || t.path.startsWith(r.path + '/'));
    const dirty = inside.filter((t) => t.dirty).length;
    const res = await ask({
      title: r.dir ? 'Delete folder?' : 'Delete file?',
      text: `${r.path} goes to the recycle bin when the system has one; otherwise it is deleted for good.` + (dirty ? ` ${dirty} open ${dirty === 1 ? 'file has' : 'files have'} unsaved changes that will be lost.` : ''),
      buttons: [{ id: 'no', label: 'Cancel' }, { id: 'del', label: 'Delete', danger: true }],
    });
    if (res.id !== 'del') return;
    try {
      await call('editorDelete', { path: r.path });
      inside.forEach((t) => dropTab(t.path));
      S.children.delete(r.path); S.expanded.delete(r.path);
      await refreshAll();
      toast(`Deleted ${r.name}.`);
    } catch (e) { toast(e.message); }
  }

  // -- tabs and files ----------------------------------------------------------------------------------
  function touch(path) { S.mru = [path, ...S.mru.filter((p) => p !== path)].slice(0, 50); }
  async function openFile(path, o) {
    const opts = o || {};
    build();
    if (!S.visible && !opts.silent) showEditor();
    let t = tabOf(path);
    if (t) {
      if (opts.preview === false) t.preview = false;
      if (t.diff && !opts.diff) t.diff = false;
      activate(path);
      if (opts.line) postFrame({ t: 'reveal', path, line: opts.line, col: opts.col || 1, length: opts.length || 0 });
      return t;
    }
    let r;
    try { r = await call('editorRead', { path }); } catch (e) { toast(e.message); return null; }
    t = { path: r.path, preview: opts.preview !== false, dirty: false, mtime: r.mtimeMs, size: r.size, bom: !!r.bom, eol: r.eol || 'lf', blocked: r.binary ? 'binary' : (r.tooLarge ? 'large' : (r.notUtf8 ? 'encoding' : '')), diff: false, hunks: null, deleted: false };
    if (t.preview) { const old = S.tabs.find((x) => x.preview && !x.dirty); if (old) dropTab(old.path); }
    S.tabs.push(t);
    if (!t.blocked) postFrame({ t: 'open', path: t.path, value: r.content, eol: t.eol, show: false });
    activate(t.path);
    if (opts.line) postFrame({ t: 'reveal', path: t.path, line: opts.line, col: opts.col || 1, length: opts.length || 0 });
    return t;
  }
  function activate(path) {
    const t = tabOf(path);
    if (!t) return;
    S.active = path;
    touch(path);
    if (t.blocked) postFrame({ t: 'empty' });
    else if (t.diff) openDiffNow(t); else postFrame({ t: 'show', path });
    paintTabs(); paintCrumb(); paintStatus(); paintNote(); paintTree();
    if (S.settings.reveal && S.view === 'files') revealInTree(path);
  }
  function dropTab(path) {
    const i = S.tabs.findIndex((t) => t.path === path);
    if (i < 0) return;
    S.tabs.splice(i, 1);
    postFrame({ t: 'close', path });
    S.mru = S.mru.filter((p) => p !== path);
    if (S.active === path) {
      S.active = null;
      const next = S.mru.find((p) => tabOf(p)) || (S.tabs[Math.min(i, S.tabs.length - 1)] || {}).path;
      if (next) activate(next); else { postFrame({ t: 'empty' }); S.cursor = null; }
    }
    paintTabs(); paintCrumb(); paintStatus(); paintNote();
  }
  async function closeTab(path, force) {
    const t = tabOf(path);
    if (!t) return true;
    if (t.dirty && !force) {
      const r = await ask({ title: 'Save changes?', text: `${Core.baseName(path)} has changes that are not saved.`, buttons: [{ id: 'no', label: 'Cancel' }, { id: 'drop', label: 'Don\u2019t save', danger: true }, { id: 'save', label: 'Save', primary: true }] });
      if (r.id === 'save') { if (!(await save(path))) return false; } else if (r.id !== 'drop') return false;
    }
    dropTab(path);
    return true;
  }
  async function closeOthers(path) {
    for (const t of S.tabs.slice()) { if (t.path !== path && !(await closeTab(t.path))) return; }
    activate(path);
  }
  async function closeAll() { for (const t of S.tabs.slice()) { if (!(await closeTab(t.path))) return; } }
  function moveTab(from, to) {
    const i = S.tabs.findIndex((t) => t.path === from);
    const j = S.tabs.findIndex((t) => t.path === to);
    if (i < 0 || j < 0 || i === j) return;
    const [t] = S.tabs.splice(i, 1);
    S.tabs.splice(j, 0, t);
    paintTabs();
  }
  function paintTabs() {
    if (!D.tabs) return;
    D.tabs.textContent = '';
    for (const t of S.tabs) {
      const tab = el('div', 'ed-tab' + (S.active === t.path ? ' active' : '') + (t.preview ? ' preview' : '') + (t.dirty ? ' dirty' : ''));
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(S.active === t.path));
      tab.tabIndex = S.active === t.path ? 0 : -1;
      tab.draggable = true;
      tab.title = t.path + (t.dirty ? ' (unsaved)' : '');
      tab.dataset.path = t.path;
      const letter = S.git[t.path];
      if (letter) tab.classList.add('g-' + (LETTER_CLASS[letter] || 'm'));
      const name = el('span', 'ed-tab-name', Core.baseName(t.path));
      tab.appendChild(name);
      if (t.diff) tab.appendChild(el('span', 'ed-tab-tag', 'diff'));
      const x = el('button', 'ed-tab-x');
      x.type = 'button';
      x.setAttribute('aria-label', `Close ${Core.baseName(t.path)}`);
      x.appendChild(el('span', 'ed-dot'));
      x.appendChild(icon('close', 12));
      x.addEventListener('click', (e) => { e.stopPropagation(); closeTab(t.path); });
      tab.appendChild(x);
      tab.addEventListener('click', () => activate(t.path));
      tab.addEventListener('dblclick', () => { t.preview = false; paintTabs(); });
      tab.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); closeTab(t.path); } });
      tab.addEventListener('contextmenu', (e) => { e.preventDefault(); openMenu([
        { label: 'Close', run: () => closeTab(t.path) },
        { label: 'Close others', disabled: S.tabs.length < 2, run: () => closeOthers(t.path) },
        { label: 'Close all', run: closeAll },
        '-',
        { label: 'Reveal in explorer', run: () => { setView('files'); revealInTree(t.path); } },
        { label: 'Copy relative path', run: () => call('copy', { text: t.path }).then(() => toast('Path copied.')).catch((er) => toast(er.message)) },
      ], e.clientX, e.clientY); });
      tab.addEventListener('keydown', (e) => {
        const i = S.tabs.indexOf(t);
        if (e.key === 'ArrowRight' && !e.shiftKey && S.tabs[i + 1]) { e.preventDefault(); activate(S.tabs[i + 1].path); focusActiveTab(); }
        else if (e.key === 'ArrowLeft' && !e.shiftKey && S.tabs[i - 1]) { e.preventDefault(); activate(S.tabs[i - 1].path); focusActiveTab(); }
        else if (e.key === 'ArrowRight' && e.shiftKey && S.tabs[i + 1]) { e.preventDefault(); moveTab(t.path, S.tabs[i + 1].path); focusActiveTab(); }
        else if (e.key === 'ArrowLeft' && e.shiftKey && S.tabs[i - 1]) { e.preventDefault(); moveTab(t.path, S.tabs[i - 1].path); focusActiveTab(); }
        else if (e.key === 'Delete' || (e.key === 'w' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); closeTab(t.path); }
      });
      tab.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', t.path); e.dataTransfer.effectAllowed = 'move'; });
      tab.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; tab.classList.add('drop'); });
      tab.addEventListener('dragleave', () => tab.classList.remove('drop'));
      tab.addEventListener('drop', (e) => { e.preventDefault(); tab.classList.remove('drop'); moveTab(e.dataTransfer.getData('text/plain'), t.path); });
      D.tabs.appendChild(tab);
    }
    const act = D.tabs.querySelector('.ed-tab.active');
    if (act && act.scrollIntoView) act.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function focusActiveTab() { const a = D.tabs.querySelector('.ed-tab.active'); if (a) a.focus(); }

  function paintCrumb() {
    if (!D.crumb) return;
    D.crumb.textContent = '';
    const t = activeTab();
    D.crumb.hidden = !t;
    if (!t) return;
    const left = el('div', 'ed-path');
    const parts = t.path.split('/');
    parts.forEach((p, i) => { if (i) left.appendChild(el('span', 'ed-sep-c', '\u203a')); left.appendChild(el('span', i === parts.length - 1 ? 'ed-leaf' : '', p)); });
    D.crumb.appendChild(left);
    const right = el('div', 'ed-acts');
    if (!t.blocked) {
      if (t.diff) {
        right.appendChild(el('span', 'ed-hunks', t.hunks === null || t.hunks === undefined ? '' : (t.hunks ? `${t.hunks} ${t.hunks === 1 ? 'change' : 'changes'}` : 'No changes')));
        right.appendChild(iconBtn('up', 'Previous change', () => postFrame({ t: 'diffNav', dir: 'prev' })));
        right.appendChild(iconBtn('down', 'Next change', () => postFrame({ t: 'diffNav', dir: 'next' })));
        right.appendChild(textBtn('Undo change', () => postFrame({ t: 'diffRevert' }), 'ed-tb-undo'));
        const g = S.git[t.path];
        if (g) {
          right.appendChild(textBtn('Accept file', () => acceptFile(t.path)));
          right.appendChild(textBtn('Reject file', () => rejectFile(t.path), 'danger'));
        }
        right.appendChild(textBtn('Back to editor', () => { t.diff = false; activate(t.path); }));
      } else {
        right.appendChild(textBtn('Format', () => postFrame({ t: 'run', action: 'editor.action.formatDocument' })));
        right.appendChild(textBtn('Find', () => postFrame({ t: 'run', action: 'actions.find' })));
        right.appendChild(textBtn('Go to line', () => postFrame({ t: 'run', action: 'editor.action.gotoLine' })));
        right.appendChild(textBtn('Diff vs HEAD', () => openDiff(t.path), 'ed-tb-diff'));
      }
    }
    D.crumb.appendChild(right);
  }
  function paintNote() {
    if (!D.note) return;
    const t = activeTab();
    const msg = t && t.blocked ? { binary: 'This file is binary, so it is not shown here.', large: 'This file is larger than 2 MB, so it is not opened in the editor.', encoding: 'This file is not UTF-8 text, so the editor will not touch it.' }[t.blocked] : '';
    D.note.hidden = !msg;
    D.note.textContent = msg || '';
    if (S.frame) S.frame.style.visibility = msg ? 'hidden' : '';
  }
  function paintStatus() {
    if (!D.status) return;
    D.status.textContent = '';
    const t = activeTab();
    const c = S.cursor;
    const add = (txt, cls) => { const s = el('span', 'ed-st' + (cls ? ' ' + cls : ''), txt); D.status.appendChild(s); return s; };
    if (t && c && c.path === t.path && !t.blocked && !t.diff) {
      add(`Ln ${c.line}, Col ${c.col}` + (c.selected ? ` (${c.selected} selected)` : ''));
      add(`Spaces: ${S.settings.tabSize}`);
      add(c.eol);
      add(Core.languageLabel(t.path));
    } else if (t) add(t.diff ? 'Comparing with the last commit' : Core.languageLabel(t.path));
    const sp = el('span', 'ed-st-fill');
    D.status.appendChild(sp);
    const dirtyN = S.tabs.filter((x) => x.dirty).length;
    add(dirtyN ? `${dirtyN} unsaved` : 'All saved', dirtyN ? 'warn' : '');
    add(`Save ${MOD}+S`, 'dim');
  }
  function paintToggles() {
    if (!D.ignBtn) return;
    D.ignBtn.setAttribute('aria-pressed', String(!!S.settings.ignored));
    D.ignBtn.classList.toggle('on', !!S.settings.ignored);
  }
  function layoutSide() {
    if (!D.dock) return;
    const narrow = D.dock.classList.contains('ed-narrow');
    const showSide = S.sideOpen === null ? !narrow : S.sideOpen;
    D.side.hidden = !showSide;
    D.dock.classList.toggle('ed-noside', !showSide);
    if (D.sideBtn) D.sideBtn.setAttribute('aria-pressed', String(showSide));
  }

  function setView(id, silent) {
    S.view = id;
    D.filesView.hidden = id !== 'files';
    D.searchView.hidden = id !== 'search';
    D.changesView.hidden = id !== 'changes';
    for (const [k, b] of Object.entries(D.viewBtns)) { b.setAttribute('aria-selected', String(k === id)); b.tabIndex = k === id ? 0 : -1; b.classList.toggle('on', k === id); }
    if (id === 'changes' && !silent) refreshGit();
    if (id === 'files' && S.active && S.settings.reveal && !silent) revealInTree(S.active);
    if (id === 'search' && !silent) setTimeout(() => D.searchInput && D.searchInput.focus(), 0);
  }

  // -- saving, external changes ------------------------------------------------------------------------
  async function save(path) {
    const t = tabOf(path);
    if (!t || t.blocked) return false;
    const value = await hostValue(path);
    if (value === null) { toast('Could not read the editor text. Try again.'); return false; }
    try {
      let r = await call('editorWrite', { path, content: value, bom: t.bom, ...(t.deleted ? {} : { expectedMtime: t.mtime }) });
      if (r.conflict) {
        const a = await ask({ title: 'File changed on disk', text: `${Core.baseName(path)} was changed outside the editor after you opened it. Overwrite it with your version, or load the version on disk and drop your changes.`, buttons: [{ id: 'no', label: 'Cancel' }, { id: 'reload', label: 'Load from disk', danger: true }, { id: 'over', label: 'Overwrite', primary: true }] });
        if (a.id === 'over') r = await call('editorWrite', { path, content: value, bom: t.bom, force: true });
        else { if (a.id === 'reload') await reloadFromDisk(path); return false; }
      }
      t.mtime = r.mtimeMs; t.size = r.size; t.deleted = false; t.dirty = false; t.preview = false;
      postFrame({ t: 'saved', path });
      hideBanner(path);
      paintTabs(); paintStatus();
      refreshGit();
      hub.emit && hub.emit('editor:saved', { path });
      toast(`Saved ${Core.baseName(path)}.`);
      return true;
    } catch (e) { toast(e.message); return false; }
  }
  async function saveAll() { for (const t of S.tabs.filter((x) => x.dirty)) await save(t.path); }
  async function reloadFromDisk(path) {
    const t = tabOf(path);
    if (!t) return;
    try {
      const r = await call('editorRead', { path });
      if (r.content === undefined) { toast('That file can no longer be shown.'); return; }
      t.mtime = r.mtimeMs; t.deleted = false; t.bom = !!r.bom;
      postFrame({ t: 'reload', path, value: r.content });
      hideBanner(path);
    } catch (e) { t.deleted = true; showBanner(path, `${Core.baseName(path)} was deleted or moved on disk.`, [['Close', () => closeTab(path, true)], ['Keep and save again', () => { hideBanner(path); }]]); }
  }
  let bannerFor = null;
  function showBanner(path, text, actions) {
    bannerFor = path;
    D.banner.textContent = '';
    D.banner.appendChild(el('span', 'ed-banner-text', text));
    for (const [label, fn] of actions) D.banner.appendChild(textBtn(label, fn));
    D.banner.hidden = S.active !== path;
  }
  function hideBanner(path) { if (!path || bannerFor === path) { bannerFor = null; D.banner.hidden = true; D.banner.textContent = ''; } }
  const bannerState = new Map();
  async function pollOnce() {
    if (!S.visible || !S.tabs.length) return;
    const paths = S.tabs.filter((t) => !t.blocked).map((t) => t.path).slice(0, 50);
    if (!paths.length) return;
    let st;
    try { st = await call('editorStat', { paths }); } catch { return; }
    for (const p of paths) {
      const t = tabOf(p);
      const now = st[p];
      if (!t) continue;
      if (now === null || now === undefined) {
        if (!t.deleted) { t.deleted = true; showBanner(p, `${Core.baseName(p)} was deleted or moved on disk.`, [['Close', () => closeTab(p, true)], ['Keep', () => hideBanner(p)]]); }
        continue;
      }
      if (t.deleted) { t.deleted = false; }
      if (Math.abs(now.mtimeMs - t.mtime) <= 1) continue;
      if (bannerState.get(p) === now.mtimeMs) continue;
      if (!t.dirty) { await reloadFromDisk(p); toast(`${Core.baseName(p)} changed on disk and was reloaded.`); } else {
        bannerState.set(p, now.mtimeMs);
        showBanner(p, `${Core.baseName(p)} changed on disk, and you have unsaved changes here.`, [
          ['Reload from disk', async () => { await reloadFromDisk(p); bannerState.delete(p); }],
          ['Keep my version', () => { t.mtime = now.mtimeMs; hideBanner(p); }],
          ['Compare', () => { openDiffAgainstDisk(p); }],
        ]);
      }
    }
    refreshGitSoon();
  }
  let gitTimer = null;
  function refreshGitSoon() { clearTimeout(gitTimer); gitTimer = setTimeout(() => { if (S.visible) { refreshGit(); } }, 800); }
  function startPolling() {
    if (S.polling) return;
    S.polling = setInterval(() => { if (!doc.hidden) pollOnce(); }, POLL_MS);
    win.addEventListener('focus', () => pollOnce());
  }
  async function openDiffAgainstDisk(path) {
    try {
      const r = await call('editorRead', { path });
      const t = tabOf(path);
      if (!t || r.content === undefined) return;
      t.diff = true;
      S.active = path;
      postFrame({ t: 'diff', path, original: r.content });
      paintTabs(); paintCrumb();
    } catch (e) { toast(e.message); }
  }

  // -- diff against HEAD -------------------------------------------------------------------------------
  async function openDiff(path) {
    const t = tabOf(path) || (await openFile(path, { preview: false }));
    if (!t || t.blocked) return;
    t.diff = true;
    t.preview = false;
    if (S.active !== path) { S.active = path; touch(path); }
    await openDiffNow(t);
    paintTabs(); paintCrumb(); paintStatus(); paintNote();
  }
  async function openDiffNow(t) {
    try {
      const r = await call('editorHead', { path: t.path });
      if (r.binary || r.too_large) { toast('That file is too big or binary to compare.'); t.diff = false; postFrame({ t: 'show', path: t.path }); return; }
      postFrame({ t: 'diff', path: t.path, original: r.exists ? r.content : '' });
    } catch (e) { toast(e.message); t.diff = false; postFrame({ t: 'show', path: t.path }); }
  }
  async function acceptFile(path) {
    try { await call('fileAccept', { file: path }); toast(`${Core.baseName(path)} accepted (staged in git).`); hub.emit && hub.emit('review:change', { file: path, state: 'accepted' }); refreshGit(); } catch (e) { toast(e.message); }
  }
  async function rejectFile(path) {
    const t = tabOf(path);
    const r = await ask({ title: 'Reject this file?', text: `${path} goes back to the last commit${S.git[path] === '?' ? ' (a new file is deleted)' : ''}. ${t && t.dirty ? 'Unsaved changes in the editor are lost. ' : ''}This cannot be undone.`, buttons: [{ id: 'no', label: 'Cancel' }, { id: 'rej', label: 'Reject file', danger: true }] });
    if (r.id !== 'rej') return;
    try {
      await call('fileReject', { file: path });
      hub.emit && hub.emit('review:change', { file: path, state: 'rejected' });
      if (S.git[path] === '?') { dropTab(path); } else { if (t) { t.diff = false; } await reloadFromDisk(path); activate(path); }
      await refreshAll();
      toast(`${Core.baseName(path)} restored.`);
    } catch (e) { toast(e.message); }
  }

  // -- changes view ------------------------------------------------------------------------------------
  function paintChanges() {
    if (!D.changesList) return;
    D.changesList.textContent = '';
    const n = S.gitFiles.length;
    D.changeBadge.textContent = n ? String(n) : '';
    D.changeBadge.hidden = !n;
    if (!n) { D.changesList.appendChild(el('li', 'ed-empty', appState().session ? (S.gitOn ? 'No changes since the last commit.' : 'This folder is not a git project.') : 'Start a chat to see the changes.')); return; }
    for (const f of S.gitFiles) {
      const li = el('li');
      const b = el('button', 'ed-chg g-' + (LETTER_CLASS[f.letter] || 'm'));
      b.type = 'button';
      b.title = f.path + ' (' + (f.status || '') + ')';
      b.appendChild(el('span', 'ed-gl', LETTER_SHOWN[f.letter] || f.letter));
      const nm = el('span', 'ed-chg-name');
      nm.appendChild(el('span', 'ed-chg-base', Core.baseName(f.path)));
      const d = Core.dirName(f.path);
      if (d) nm.appendChild(el('span', 'ed-chg-dir', d));
      b.appendChild(nm);
      if (Number.isInteger(f.added) || Number.isInteger(f.deleted)) b.appendChild(el('span', 'ed-chg-num', `+${f.added || 0} \u2212${f.deleted || 0}`));
      b.addEventListener('click', () => { if (f.letter === 'D') { toast(`${Core.baseName(f.path)} was deleted. Reject it in the Changes tab to restore it.`); return; } openDiff(f.path); });
      li.appendChild(b);
      D.changesList.appendChild(li);
    }
  }

  // -- search across files -----------------------------------------------------------------------------
  function buildSearch() {
    const v = D.searchView;
    const form = el('form', 'ed-sform');
    form.addEventListener('submit', (e) => { e.preventDefault(); runSearch(); });
    D.searchInput = el('input', 'ed-input');
    D.searchInput.type = 'search';
    D.searchInput.placeholder = 'Search the project';
    D.searchInput.setAttribute('aria-label', 'Search the project');
    D.searchInput.maxLength = 200;
    const toggles = el('div', 'ed-stoggles');
    const mk = (key, label, title) => { const b = el('button', 'ed-st-toggle', label); b.type = 'button'; b.title = title; b.setAttribute('aria-pressed', 'false'); b.addEventListener('click', () => { S.search[key] = !S.search[key]; b.setAttribute('aria-pressed', String(S.search[key])); if (S.search.q) runSearch(); }); toggles.appendChild(b); return b; };
    mk('case', 'Aa', 'Match case'); mk('word', 'ab', 'Whole word'); mk('regex', '.*', 'Regular expression');
    D.searchInclude = el('input', 'ed-input ed-input-sm');
    D.searchInclude.type = 'text';
    D.searchInclude.placeholder = 'Files, e.g. *.js, src/*';
    D.searchInclude.setAttribute('aria-label', 'Only files matching');
    D.searchInclude.maxLength = 200;
    const row = el('div', 'ed-srow');
    row.appendChild(D.searchInput);
    row.appendChild(toggles);
    form.appendChild(row);
    form.appendChild(D.searchInclude);
    const go = textBtn('Search', null, 'primary');
    go.type = 'submit';
    form.appendChild(go);
    v.appendChild(form);
    D.searchStatus = el('p', 'ed-sstatus', 'Type, then press Enter.');
    D.searchStatus.setAttribute('role', 'status');
    v.appendChild(D.searchStatus);
    D.searchList = el('div', 'ed-sresults');
    v.appendChild(D.searchList);
    D.searchInput.addEventListener('input', () => { clearTimeout(D.searchTimer); D.searchTimer = setTimeout(() => { if (D.searchInput.value.trim().length >= 2) runSearch(); }, 350); });
  }
  function showSearch(query) {
    showEditor();
    build();
    setView('search');
    if (typeof query === 'string') { D.searchInput.value = query; runSearch(); } else {
      D.searchInput.focus(); D.searchInput.select();
    }
  }
  async function runSearch() {
    const s = S.search;
    s.q = D.searchInput.value.trim();
    s.include = D.searchInclude.value.trim();
    if (!s.q) { s.hits = []; s.done = false; s.err = ''; paintSearch(); return; }
    if (!appState().session) { s.err = 'Start a chat first: the search runs in the Jade engine.'; paintSearch(); return; }
    s.loading = true; s.err = ''; paintSearch();
    const seq = (S.searchSeq = (S.searchSeq || 0) + 1);
    try {
      const r = await call('editorSearch', { query: s.q, regex: s.regex, case: s.case, word: s.word, ...(s.include ? { include: s.include } : {}), limit: 300 });
      if (seq !== S.searchSeq) return;
      s.hits = r.hits || []; s.files = r.files || 0; s.truncated = !!r.truncated; s.done = true;
    } catch (e) { if (seq !== S.searchSeq) return; s.hits = []; s.err = e.message; s.done = false; }
    s.loading = false;
    paintSearch();
  }
  function paintSearch() {
    const s = S.search;
    const nFiles = new Set(s.hits.map((h) => h.path)).size;
    D.searchStatus.textContent = s.loading ? 'Searching\u2026' : (s.err || (s.done ? (s.hits.length ? `${s.hits.length}${s.truncated ? '+' : ''} ${s.hits.length === 1 ? 'result' : 'results'} in ${nFiles} ${nFiles === 1 ? 'file' : 'files'}` : 'No results.') : 'Type, then press Enter.'));
    D.searchList.textContent = '';
    const groups = new Map();
    s.hits.forEach((h) => { if (!groups.has(h.path)) groups.set(h.path, []); groups.get(h.path).push(h); });
    for (const [p, hits] of groups) {
      const g = el('div', 'ed-sgroup');
      const head = el('div', 'ed-sfile');
      head.appendChild(el('span', 'ed-sfile-name', Core.baseName(p)));
      head.appendChild(el('span', 'ed-sfile-dir', Core.dirName(p)));
      head.appendChild(el('span', 'ed-badge', hits.length));
      g.appendChild(head);
      for (const h of hits) {
        const b = el('button', 'ed-shit');
        b.type = 'button';
        b.title = `${p}:${h.line}`;
        b.appendChild(el('span', 'ed-sline', h.line));
        const txt = el('span', 'ed-stext');
        const raw = h.text.replace(/\t/g, ' ');
        const lead = raw.length - raw.trimStart().length;
        const t = raw.slice(lead);
        const a = Math.max(0, h.col - 1 - lead);
        const z = Math.min(t.length, a + h.length);
        txt.appendChild(doc.createTextNode(t.slice(0, a)));
        txt.appendChild(el('mark', '', t.slice(a, z)));
        txt.appendChild(doc.createTextNode(t.slice(z)));
        b.appendChild(txt);
        b.addEventListener('click', () => openFile(p, { preview: true, line: h.line, col: h.col, length: h.length }));
        b.addEventListener('dblclick', () => openFile(p, { preview: false, line: h.line, col: h.col, length: h.length }));
        g.appendChild(b);
      }
      D.searchList.appendChild(g);
    }
  }

  // -- quick open --------------------------------------------------------------------------------------
  const qo = el('dialog', 'modal ed-qo');
  qo.setAttribute('aria-label', 'Quick open');
  const qoInput = el('input', 'ed-qo-input');
  qoInput.type = 'text';
  qoInput.placeholder = 'Type a file name. Opens in the editor.';
  qoInput.setAttribute('aria-label', 'Go to file');
  qoInput.setAttribute('role', 'combobox');
  qoInput.setAttribute('aria-expanded', 'true');
  qoInput.setAttribute('aria-controls', 'ed-qo-list');
  const qoList = el('ul', 'ed-qo-list');
  qoList.id = 'ed-qo-list';
  qoList.setAttribute('role', 'listbox');
  const qoHint = el('p', 'ed-qo-hint', '\u2191\u2193 to move \u00b7 Enter to open \u00b7 Esc to close');
  qo.appendChild(qoInput); qo.appendChild(qoList); qo.appendChild(qoHint);
  doc.body.appendChild(qo);
  let qoShown = [];
  let qoIndex = 0;
  function qoPaint() {
    qoList.textContent = '';
    qoShown.forEach((r, i) => {
      const li = el('li', 'ed-qo-item' + (i === qoIndex ? ' on' : ''));
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === qoIndex));
      li.id = 'ed-qo-' + i;
      li.appendChild(el('span', 'ed-qo-base', Core.baseName(r.path)));
      li.appendChild(el('span', 'ed-qo-dir', Core.dirName(r.path)));
      const g = S.git[r.path];
      if (g) li.appendChild(el('span', 'ed-gl g-' + (LETTER_CLASS[g] || 'm'), LETTER_SHOWN[g] || g));
      li.addEventListener('click', () => qoPick(i));
      qoList.appendChild(li);
    });
    if (!qoShown.length) qoList.appendChild(el('li', 'ed-qo-empty', S.files ? 'No file matches.' : 'Loading files\u2026'));
    qoInput.setAttribute('aria-activedescendant', qoShown.length ? 'ed-qo-' + qoIndex : '');
    const on = qoList.querySelector('.on');
    if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest' });
  }
  function qoUpdate() {
    const q = qoInput.value;
    const paths = S.files || [];
    if (!q.trim()) {
      const recent = S.mru.filter((p) => tabOf(p) || paths.includes(p));
      const rest = paths.filter((p) => !recent.includes(p));
      qoShown = [...recent, ...rest].slice(0, 50).map((p) => ({ path: p }));
    } else {
      const loc = Core.parseLocation(q);
      qoShown = Core.rank(loc && loc.line ? loc.path : q, paths, 50);
    }
    qoIndex = 0;
    qoPaint();
  }
  async function qoLoad() {
    if (S.files && Date.now() - S.filesAt < 30000) return;
    try { const r = await call('editorFiles', { showIgnored: S.settings.ignored }); S.files = r.files; S.filesAt = Date.now(); qoUpdate(); } catch (e) { S.files = []; toast(e.message); qoUpdate(); }
  }
  function qoPick(i) {
    const r = qoShown[i];
    if (!r) return;
    const loc = Core.parseLocation(qoInput.value);
    qo.close();
    openFile(r.path, { preview: false, line: loc && loc.line ? loc.line : 0, col: loc && loc.col ? loc.col : 1 });
  }
  qoInput.addEventListener('input', qoUpdate);
  qoInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (qoShown.length) { qoIndex = (qoIndex + 1) % qoShown.length; qoPaint(); } }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (qoShown.length) { qoIndex = (qoIndex - 1 + qoShown.length) % qoShown.length; qoPaint(); } }
    else if (e.key === 'Enter') { e.preventDefault(); qoPick(qoIndex); }
  });
  qo.addEventListener('click', (e) => { if (e.target === qo) qo.close(); });
  function openQuickOpen() {
    if (!appState().root && !S.rootPath) { toast('Open a project first.'); return; }
    if (doc.querySelector('dialog[open]')) return;
    build();
    qoInput.value = '';
    qoShown = [];
    qoPaint();
    qo.showModal();
    qoInput.focus();
    qoLoad().then(qoUpdate);
    refreshGit().then(() => { if (qo.open) qoPaint(); });
  }

  // -- settings popover --------------------------------------------------------------------------------
  function toggleSettings() {
    if (!D.settings.hidden) { D.settings.hidden = true; return; }
    D.settings.textContent = '';
    const row = (label, ctl) => { const r = el('label', 'ed-prow'); r.appendChild(el('span', '', label)); r.appendChild(ctl); D.settings.appendChild(r); };
    const size = el('input', 'ed-input ed-input-sm'); size.type = 'number'; size.min = '10'; size.max = '24'; size.value = String(S.settings.fontSize);
    size.addEventListener('change', () => { S.settings.fontSize = Math.max(10, Math.min(24, Math.round(Number(size.value) || 13))); saveSettings(); pushSettings(); });
    row('Font size', size);
    const tab = el('select', 'ed-input ed-input-sm');
    [2, 4, 8].forEach((n) => { const o = el('option', '', String(n)); o.value = String(n); if (S.settings.tabSize === n) o.selected = true; tab.appendChild(o); });
    tab.addEventListener('change', () => { S.settings.tabSize = Number(tab.value); saveSettings(); pushSettings(); paintStatus(); });
    row('Tab size', tab);
    const chk = (key, label) => { const c = el('input'); c.type = 'checkbox'; c.checked = !!S.settings[key]; c.addEventListener('change', () => { S.settings[key] = c.checked; saveSettings(); pushSettings(); }); row(label, c); };
    chk('wordWrap', 'Word wrap'); chk('minimap', 'Minimap'); chk('reveal', 'Reveal the open file in the explorer');
    D.settings.hidden = false;
  }
  function togglePanelWidth() {
    if (typeof hub.setPanelWidth !== 'function') return;
    S.wide = !S.wide;
    hub.setPanelWidth(S.wide ? 720 : 360);
  }

  // -- Ask Jade ----------------------------------------------------------------------------------------
  function askJade(m) {
    if (!m.path) return;
    const input = doc.getElementById('composer-input');
    if (!input) return;
    const lang = (/\.([A-Za-z0-9]+)$/.exec(m.path) || [])[1] || '';
    let text;
    if (m.kind === 'selection') {
      if (!m.text) { toast('Select some text first.'); return; }
      const lines = m.startLine === m.endLine ? `line ${m.startLine}` : `lines ${m.startLine}-${m.endLine}`;
      text = `About \`${m.path}\` (${lines}):\n\n\`\`\`${lang}\n${m.text}\n\`\`\`\n\n`;
    } else {
      text = `Edit the file \`${m.path}\`: `;
    }
    input.value = input.value.trim() ? input.value.replace(/\s+$/, '') + '\n\n' + text : text;
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    if (S.mode === 'page' && typeof hub.closePage === 'function') hub.closePage(false);
    setTimeout(() => { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }, 0);
    toast(m.kind === 'selection' ? 'Selection added to the message. Type your question.' : 'Say what to change, then send.');
  }

  // -- showing the editor ------------------------------------------------------------------------------
  function showEditor() {
    if (S.visible) return;
    if (S.preferPane && S.paneRegistered && typeof hub.selectPanelTab === 'function') { hub.selectPanelTab('code'); return; }
    if (typeof hub.openPage === 'function') hub.openPage('code');
  }
  function renderPage() {
    const body = typeof hub.pageFrame === 'function' ? hub.pageFrame('Code', 'Code', '') : null;
    if (!body) return;
    const pg = body.parentNode;
    if (pg && pg.classList) pg.classList.add('page-code');
    const slot = el('div', 'ed-slot');
    body.appendChild(slot);
    attach(slot, 'page');
    S.preferPane = false;
  }
  hub.extraPages = hub.extraPages || {};
  hub.extraPages.code = renderPage;
  if (typeof hub.on === 'function') hub.on('page', (name) => { if (name !== 'code' && S.mode === 'page') detach('page'); });

  if (typeof hub.registerPanelTab === 'function') {
    S.paneRegistered = true;
    hub.registerPanelTab('code', 'Code', (body) => {
      body.textContent = '';
      if (hub.currentPage && hub.currentPage() === 'code') {
        body.appendChild(el('p', 'ed-pane-note', 'The editor is open on the Code page.'));
        return;
      }
      const slot = el('div', 'ed-slot ed-slot-pane');
      body.appendChild(slot);
      S.preferPane = true;
      attach(slot, 'pane');
    }, () => { detach('pane'); });
  }

  // -- keyboard ----------------------------------------------------------------------------------------
  win.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'p' && !e.shiftKey) { e.preventDefault(); openQuickOpen(); }
    else if (k === 'h' && e.shiftKey) { e.preventDefault(); showSearch(); }
    else if (k === 's' && !e.shiftKey && S.visible && S.active && !doc.querySelector('dialog[open]')) { e.preventDefault(); save(S.active); }
    else if (k === 'w' && !e.shiftKey && S.visible && S.active && !doc.querySelector('dialog[open]')) { e.preventDefault(); closeTab(S.active); }
  });

  // -- links in chat answers ---------------------------------------------------------------------------
  /** Text of a code span as a project path: an absolute path inside the project becomes relative. */
  function mentionOf(text) {
    let t = String(text || '').trim();
    const root = (appState().root || S.rootPath || '').replace(/\\/g, '/').replace(/\/+$/, '');
    const norm = t.replace(/\\/g, '/');
    if (root && norm.toLowerCase().startsWith(root.toLowerCase() + '/')) t = norm.slice(root.length + 1);
    return Core.fileMention(t);
  }
  function decorate(node) {
    const list = node.nodeType === 1 ? [...(node.matches('code') ? [node] : []), ...node.querySelectorAll('code')] : [];
    for (const c of list) {
      if (c.dataset.edLink || (c.parentElement && c.parentElement.closest('pre'))) continue;
      const m = mentionOf(c.textContent);
      c.dataset.edLink = m ? '1' : '0';
      if (!m) continue;
      c.classList.add('ed-link');
      c.tabIndex = 0;
      c.setAttribute('role', 'link');
      c.title = 'Open in the editor' + (m.line ? ` at line ${m.line}` : '');
    }
  }
  function openMention(c) {
    const m = mentionOf(c.textContent);
    if (!m) return;
    openFile(m.path, { preview: false, line: m.line || 0, col: m.col || 1 });
  }
  ['chat', 'past-body'].forEach((id) => {
    const host = doc.getElementById(id);
    if (!host) return;
    host.addEventListener('click', (e) => { const c = e.target.closest && e.target.closest('code.ed-link'); if (c) { e.preventDefault(); openMention(c); } });
    host.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches && e.target.matches('code.ed-link')) { e.preventDefault(); openMention(e.target); } });
    if (win.MutationObserver) new win.MutationObserver((recs) => { for (const r of recs) r.addedNodes.forEach((n) => { if (n.nodeType === 1) decorate(n); }); }).observe(host, { childList: true, subtree: true });
    decorate(host);
  });

  // -- engine events: changes made by the agents show up in the explorer -----------------------------------
  api.onEvent((ev) => {
    if (!S.visible || !ev) return;
    if (ev.event === 'done' || ev.event === 'diff' || ev.event === 'file_review' || ev.event === 'agent_done') { refreshGitSoon(); setTimeout(pollOnce, 600); if (ev.event === 'done') refreshAll(); }
  });

  // -- palette and public hooks ------------------------------------------------------------------------
  function paletteActions() {
    const run = (action) => () => { showEditor(); setTimeout(() => postFrame({ t: 'run', action }), 120); };
    return [
      { label: 'Open Code', group: 'Code', hint: '', icon: 'code', run: () => { if (hub.openPage) hub.openPage('code'); } },
      { label: 'Code in the side panel', group: 'Code', hint: '', run: () => { if (hub.selectPanelTab) { S.preferPane = true; if (hub.currentPage && hub.currentPage() !== 'chat' && hub.closePage) hub.closePage(false); hub.selectPanelTab('code'); } } },
      { label: 'Go to file\u2026 (quick open)', group: 'Code', hint: MOD + '+P', run: openQuickOpen },
      { label: 'Go to line\u2026', group: 'Code', hint: MOD + '+G', run: run('editor.action.gotoLine') },
      { label: 'Search in files', group: 'Code', hint: MOD + '+Shift+H', run: () => showSearch() },
      { label: 'Find and replace in the file', group: 'Code', hint: MOD + '+H', run: run('editor.action.startFindReplace') },
      { label: 'Format document', group: 'Code', hint: 'Shift+Alt+F', run: run('editor.action.formatDocument') },
      { label: 'Save file', group: 'Code', hint: MOD + '+S', run: () => { if (S.active) save(S.active); } },
      { label: 'Save all files', group: 'Code', hint: '', run: saveAll },
      { label: 'Close the file in the editor', group: 'Code', hint: MOD + '+W', run: () => { if (S.active) closeTab(S.active); } },
      { label: 'Show changes of this file (diff vs last commit)', group: 'Code', hint: '', run: () => { if (S.active) openDiff(S.active); else { showEditor(); build(); setView('changes'); } } },
      { label: 'Reveal the open file in the explorer', group: 'Code', hint: '', run: () => { if (S.active) { setView('files'); revealInTree(S.active); } } },
    ];
  }
  hub.editor = {
    openFile: (p, o) => openFile(p, o), openDiff, showSearch, openQuickOpen, save, saveAll, paletteActions,
    state: S, whenReady: () => new Promise((resolve) => { const t = setInterval(() => { if (S.ready) { clearInterval(t); resolve(true); } }, 100); setTimeout(() => { clearInterval(t); resolve(false); }, 20000); }),
    setView: (id) => { build(); setView(id); }, refreshGit, refreshAll, mentionOf, decorate, askJade,
    host: (msg) => postFrame(msg),
  };
}());
