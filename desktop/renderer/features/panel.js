/* Jade Desktop: right side panel (Changes, Team, Context, Files). Resizable, collapsible, width remembered.
   Pure helpers are exported for node tests; the DOM part only runs in the renderer. Every node is built with textContent. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  if (typeof document !== 'undefined' && root.jade) lib.mount(root, document);
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const PHASES = ['Context 360', 'Intake', 'Functional', 'Technical', 'Design', 'Build', 'Review', 'Close'];
  const MIN_W = 280;
  const MAX_W = 720;
  const DEF_W = 360;
  const SIDEBAR_W = 256;
  const MIN_MAIN = 360;
  const LETTER_NAME = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', U: 'conflict', '?': 'untracked', T: 'type changed' };

  // -- pure helpers --------------------------------------------------------------
  /** Width the panel may take: never below 280 and never so wide that the chat gets under 360 px. */
  function clampWidth(w, viewport) {
    let n = w === null || w === '' ? NaN : Number(w);
    if (!Number.isFinite(n)) n = DEF_W;
    const max = Math.max(MIN_W, Math.min(MAX_W, (Number(viewport) || 1280) - SIDEBAR_W - MIN_MAIN));
    return Math.round(Math.min(max, Math.max(MIN_W, n)));
  }

  /** Added and deleted line counts of a unified diff (file header lines are not counted). */
  function countDiff(lines) {
    let added = 0;
    let deleted = 0;
    (lines || []).forEach((ln) => {
      if (ln.startsWith('+++') || ln.startsWith('---')) return;
      if (ln.startsWith('+')) added += 1;
      else if (ln.startsWith('-')) deleted += 1;
    });
    return { added, deleted };
  }

  const slash = (p) => String(p || '').replace(/\\/g, '/');

  /** A path as the panel keys it: forward slashes, relative to the project root when it is inside it. */
  function normPath(name, rootDir) {
    let p = slash(name);
    const r = slash(rootDir).replace(/\/+$/, '');
    if (r && p.toLowerCase().startsWith(r.toLowerCase() + '/')) p = p.slice(r.length + 1);
    return p.replace(/^\.\//, '').replace(/^\/+/, '');
  }

  /** Git files first (they know the real status), then files that only showed up in session diff events. */
  function mergeChanges(gitFiles, sessionDiffs, rootDir) {
    const out = [];
    const seen = new Set();
    (gitFiles || []).forEach((f) => { seen.add(f.path); out.push({ ...f, source: 'git' }); });
    Object.keys(sessionDiffs || {}).forEach((name) => {
      const path = normPath(name, rootDir);
      if (!path || seen.has(path)) return;
      seen.add(path);
      const c = countDiff(sessionDiffs[name].lines);
      out.push({ path, letter: 'M', status: 'modified', added: c.added, deleted: c.deleted, source: 'session', key: name });
    });
    return out;
  }

  function totals(files) {
    return files.reduce((t, f) => ({ added: t.added + (f.added || 0), deleted: t.deleted + (f.deleted || 0) }), { added: 0, deleted: 0 });
  }

  function fmtNum(n) {
    const v = Number(n) || 0;
    if (v >= 1e6) return (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
    if (v >= 1e4) return Math.round(v / 1e3) + 'k';
    if (v >= 1e3) return (v / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(v);
  }

  /** Share of input tokens in the total, for the meter (0..1). */
  function inShare(usage) {
    const a = Number(usage && usage.tokens_in) || 0;
    const b = Number(usage && usage.tokens_out) || 0;
    return a + b === 0 ? 0 : a / (a + b);
  }

  function diffLineKind(ln) {
    if (ln.startsWith('+++') || ln.startsWith('---')) return 'meta-l';
    if (ln.startsWith('@@')) return 'hunk';
    if (ln.startsWith('+')) return 'add';
    if (ln.startsWith('-')) return 'del';
    return '';
  }

  /** Verdict and state words to a chip class. Unknown words look idle. */
  function chipKind(word) {
    const w = String(word || '').trim().toUpperCase();
    if (w === 'PASS') return 'pass';
    if (w === 'FAIL') return 'fail';
    if (w === 'BLOCKED') return 'blocked';
    return 'idle';
  }

  function phaseState(i, current) {
    if (current === null || current === undefined) return 'todo';
    if (i < current) return 'done';
    return i === current ? 'now' : 'todo';
  }

  /** Rows of the project tree: top level always, second level only under expanded folders. */
  function treeRows(entries, expanded) {
    return (entries || []).filter((e) => e.depth === 1 || expanded.has(e.path.slice(0, e.path.lastIndexOf('/'))));
  }

  const lib = { PHASES, MIN_W, MAX_W, DEF_W, clampWidth, countDiff, normPath, mergeChanges, totals, fmtNum, inShare, diffLineKind, chipKind, phaseState, treeRows, LETTER_NAME };

  // -- DOM -----------------------------------------------------------------------
  lib.mount = function mount(win, doc) {
    const api = win.jade;
    const panel = doc.getElementById('panel');
    const toggleBtn = doc.getElementById('panel-toggle');
    const app = doc.getElementById('app');
    if (!panel || !app) return;
    const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
    const store = {
      get(k) { try { return win.localStorage.getItem(k); } catch { return null; } },
      set(k, v) { try { win.localStorage.setItem(k, String(v)); } catch { /* storage is optional */ } },
    };
    async function call(name, payload) {
      const r = await api[name](payload);
      if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
      return r.value;
    }
    const hub = win.jadeApp = win.jadeApp || {};
    if (!hub.on) {
      const subs = {};
      hub.on = (n, f) => { (subs[n] = subs[n] || []).push(f); };
      hub.emit = (n, d) => { (subs[n] || []).forEach((f) => { try { f(d); } catch { /* one listener must not stop the others */ } }); };
    }
    const appState = () => (typeof hub.getState === 'function' ? hub.getState() : {});

    const TABS = [['changes', 'Changes'], ['team', 'Team'], ['context', 'Context'], ['files', 'Files'], ['agents', 'Agents'], ['pr', 'PR']];
    const S = {
      open: store.get('jade.panel.open') === '1', width: clampWidth(store.get('jade.panel.w') || DEF_W, win.innerWidth), tab: 'changes',
      diffs: {}, git: null, changesErr: '', selected: null, detail: null, phase: null, critique: [], verdict: [],
      usage: {}, model: '', ctx: {}, tree: null, treeErr: '', expanded: new Set(), loading: {},
    };

    // -- shell: tabs, body, resize handle --------------------------------------------
    const handle = el('div', 'panel-resize');
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-label', 'Resize side panel');
    handle.tabIndex = 0;
    const head = el('div', 'panel-head');
    const tabs = el('div', 'panel-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Side panel');
    const close = el('button', 'panel-close', '\u00d7');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close side panel');
    const body = el('div', 'panel-body');
    body.id = 'panel-body';
    body.setAttribute('role', 'tabpanel');
    body.tabIndex = 0;
    head.appendChild(tabs);
    head.appendChild(close);
    panel.appendChild(handle);
    panel.appendChild(head);
    panel.appendChild(body);
    const tabBtns = {};
    const extraTabs = {}; // tabs added by other feature files through hub.registerPanelTab
    const addTabButton = ([id, label]) => {
      const b = el('button', 'panel-tab');
      b.type = 'button';
      b.id = 'panel-tab-' + id;
      b.setAttribute('role', 'tab');
      b.appendChild(el('span', '', label));
      b.appendChild(el('span', 'panel-badge'));
      b.addEventListener('click', () => selectTab(id, false));
      b.addEventListener('keydown', (e) => {
        const i = TABS.findIndex((t) => t[0] === id);
        const n = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: TABS.length - 1 }[e.key];
        if (n === undefined) return;
        e.preventDefault();
        selectTab(TABS[(n + TABS.length) % TABS.length][0], true);
      });
      tabBtns[id] = b;
      tabs.appendChild(b);
    };
    TABS.forEach(addTabButton);
    /** Another feature file adds a tab: render(body) runs on every paint, hide() when the tab or the panel goes away. */
    hub.registerPanelTab = (id, label, renderFn, hideFn) => {
      if (extraTabs[id]) return;
      extraTabs[id] = { render: renderFn, hide: hideFn || (() => {}) };
      TABS.push([id, label]);
      addTabButton([id, label]);
      tabBtns[id].setAttribute('aria-selected', 'false');
      tabBtns[id].tabIndex = -1;
    };
    hub.panelTabs = () => Object.keys(extraTabs).map((id) => ({ id, label: (TABS.find((t) => t[0] === id) || [id, id])[1], render: extraTabs[id].render, hide: extraTabs[id].hide })); // for split panes (features/split.js)
    hub.panelTab = () => (S.open ? S.tab : null);
    hub.selectPanelTab = (id) => { setOpen(true, false); selectTab(id, false); };

    function applyWidth() {
      S.width = clampWidth(S.width, win.innerWidth);
      app.style.setProperty('--panel-w', S.width + 'px');
      handle.setAttribute('aria-valuemin', String(MIN_W));
      handle.setAttribute('aria-valuemax', String(MAX_W));
      handle.setAttribute('aria-valuenow', String(S.width));
    }
    function setOpen(open, focus) {
      if (!open) hideExtra();
      S.open = !!open;
      panel.hidden = !S.open;
      app.classList.toggle('has-panel', S.open);
      if (toggleBtn) { toggleBtn.setAttribute('aria-pressed', String(S.open)); toggleBtn.setAttribute('aria-expanded', String(S.open)); }
      store.set('jade.panel.open', S.open ? '1' : '0');
      if (S.open) { applyWidth(); refreshTab(); if (focus) tabBtns[S.tab].focus(); } else if (focus && toggleBtn) toggleBtn.focus();
    }
    function toggle() { setOpen(!S.open, true); }
    const hideExtra = () => { if (extraTabs[S.tab]) extraTabs[S.tab].hide(); };
    function selectTab(id, focus) {
      if (id !== S.tab) hideExtra();
      S.tab = id;
      S.detail = null;
      S.selected = null;
      TABS.forEach(([t]) => {
        const on = t === id;
        tabBtns[t].setAttribute('aria-selected', String(on));
        tabBtns[t].tabIndex = on ? 0 : -1;
      });
      body.setAttribute('aria-labelledby', 'panel-tab-' + id);
      if (focus) tabBtns[id].focus();
      if (tabBtns[id].scrollIntoView) tabBtns[id].scrollIntoView({ block: 'nearest', inline: 'nearest' });
      refreshTab();
    }
    function refreshTab() {
      if (!S.open) return;
      if (S.tab === 'changes') loadChanges();
      else if (S.tab === 'context') loadContext();
      else if (S.tab === 'files') loadTree();
      render();
    }

    // -- resize ------------------------------------------------------------------------
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      panel.classList.add('resizing');
    });
    handle.addEventListener('pointermove', (e) => {
      if (!handle.hasPointerCapture(e.pointerId)) return;
      S.width = win.innerWidth - e.clientX;
      applyWidth();
    });
    const endDrag = (e) => {
      if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
      panel.classList.remove('resizing');
      store.set('jade.panel.w', S.width);
    };
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
    hub.setPanelWidth = (w) => { S.width = w; applyWidth(); store.set('jade.panel.w', S.width); }; // used by the Code tab
    handle.addEventListener('dblclick', () => { S.width = DEF_W; applyWidth(); store.set('jade.panel.w', S.width); });
    handle.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 64 : 16;
      const d = { ArrowLeft: step, ArrowRight: -step }[e.key];
      if (d === undefined) return;
      e.preventDefault();
      S.width += d;
      applyWidth();
      store.set('jade.panel.w', S.width);
    });
    win.addEventListener('resize', () => { if (S.open) applyWidth(); });

    // -- toggles -------------------------------------------------------------------------
    if (toggleBtn) toggleBtn.addEventListener('click', toggle);
    close.addEventListener('click', () => setOpen(false, true));
    hub.on('panel:toggle', toggle);
    win.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j') { e.preventDefault(); toggle(); }
    });

    // -- data ----------------------------------------------------------------------------
    let changesTimer = null;
    function scheduleChanges() {
      clearTimeout(changesTimer);
      changesTimer = setTimeout(() => { if (S.open && S.tab === 'changes') loadChanges(); }, 400);
    }
    async function loadChanges() {
      if (!appState().session) { S.git = null; S.changesErr = ''; return; }
      if (S.loading.changes) return;
      S.loading.changes = true;
      try { S.git = await call('changes', {}); S.changesErr = ''; } catch (e) { S.changesErr = e.message; }
      S.loading.changes = false;
      if (S.open && S.tab === 'changes') render();
      renderBadges();
    }
    async function openDetail(f) {
      S.selected = f.path;
      S.detail = { lines: [], truncated: 0, loading: f.source === 'git' };
      render();
      if (f.source !== 'git') {
        const d = S.diffs[f.key] || { lines: [] };
        S.detail = { lines: d.lines || [], truncated: d.truncated || 0 };
        render();
        return;
      }
      try {
        const r = await call('changes', { file: f.path });
        if (S.selected === f.path) S.detail = { lines: r.diff || [], truncated: r.diff_truncated || 0 };
      } catch (e) { if (S.selected === f.path) S.detail = { lines: [], truncated: 0, error: e.message }; }
      render();
    }
    async function loadContext() {
      if (!appState().session) return;
      try { const r = await call('context', {}); S.ctx = { session_id: r.session_id || '', memory: r.memory || '' }; } catch { /* keep the last value */ }
      if (S.open && S.tab === 'context') render();
    }
    async function loadTree() {
      if (!appState().session) { S.tree = null; return; }
      if (S.loading.tree) return;
      S.loading.tree = true;
      try { const r = await call('ls', { depth: 2 }); S.tree = r; S.treeErr = ''; } catch (e) { S.treeErr = e.message; }
      S.loading.tree = false;
      if (S.open && S.tab === 'files') render();
    }
    function openFolder(file) {
      call('showFolder', file ? { file } : {}).catch((e) => toastMsg(e.message));
    }
    function toastMsg(text) { if (typeof hub.toast === 'function') hub.toast(text); }
    function copy(text, btn) {
      call('copy', { text }).then(() => { btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = 'Copy'; }, 1600); }).catch((e) => toastMsg(e.message));
    }

    // -- views ---------------------------------------------------------------------------
    const empty = (title, text) => { const d = el('div', 'panel-empty'); d.appendChild(el('p', 'panel-empty-title', title)); d.appendChild(el('p', '', text)); return d; };
    const section = (label) => el('p', 'panel-label', label);
    const row = () => el('div', 'panel-row');
    const button = (text, fn, cls) => { const b = el('button', cls || 'btn btn-ghost btn-sm', text); b.type = 'button'; b.addEventListener('click', fn); return b; };
    const files = () => mergeChanges(S.git && S.git.files, S.diffs, appState().root);

    function diffView(d) {
      const pre = el('pre', 'panel-diff');
      pre.tabIndex = 0;
      pre.setAttribute('aria-label', 'Diff of ' + S.selected);
      if (d.loading) pre.appendChild(el('span', 'meta-l', 'Loading...'));
      else if (d.error) pre.appendChild(el('span', 'del', d.error));
      else if (!d.lines.length) pre.appendChild(el('span', 'meta-l', 'No diff to show (binary or empty file).'));
      d.lines.forEach((ln) => pre.appendChild(el('span', diffLineKind(ln), ln || ' ')));
      if (d.truncated) pre.appendChild(el('span', 'meta-l', '... ' + d.truncated + ' more lines'));
      if (hub.review && !d.loading && !d.error && d.lines.length) hub.review.decorate(pre, S.selected, d.lines);
      return pre;
    }

    function renderChanges() {
      const st = appState();
      if (!st.session && !Object.keys(S.diffs).length) { body.appendChild(empty('No session yet', 'Start a chat. Files the AI changes show up here.')); return; }
      const list = files();
      if (S.detail) {
        const top = row();
        top.appendChild(button('\u2190 Files', () => { S.detail = null; S.selected = null; render(); }));
        top.appendChild(el('span', 'panel-path', S.selected));
        const cur = list.find((f) => f.path === S.selected);
        if (hub.review && cur && cur.source === 'git') top.appendChild(hub.review.fileActions(cur));
        body.appendChild(top);
        body.appendChild(diffView(S.detail));
        return;
      }
      const t = totals(list);
      const top = row();
      top.appendChild(el('span', 'panel-sum', list.length ? `${list.length} file${list.length === 1 ? '' : 's'}` : 'No changes'));
      if (list.length) {
        top.appendChild(el('span', 'num-add', '+' + t.added));
        top.appendChild(el('span', 'num-del', '-' + t.deleted));
      }
      const sp = el('span', 'panel-spacer');
      top.appendChild(sp);
      top.appendChild(button('Refresh', loadChanges));
      if (st.session) top.appendChild(button('Open folder', () => openFolder(null)));
      body.appendChild(top);
      if (S.changesErr) body.appendChild(el('p', 'panel-note err', S.changesErr));
      if (S.git && S.git.git === false) body.appendChild(el('p', 'panel-note', 'This folder is not a git repository. Only edits made in this chat are listed.'));
      if (S.git && S.git.git === false && hub.workspaces && hub.workspaces.repoBlock) hub.workspaces.repoBlock(body); // a parent folder with several repositories
      if (!list.length) { if (!S.changesErr) body.appendChild(empty('Nothing changed yet', 'Edits to files in this project appear here.')); return; }
      const ul = el('ul', 'panel-list');
      list.forEach((f) => {
        const li = el('li');
        const b = el('button', 'file-row');
        b.type = 'button';
        b.setAttribute('aria-label', `${f.path}, ${LETTER_NAME[f.letter] || f.status}, ${f.added || 0} added, ${f.deleted || 0} deleted`);
        const letter = el('span', 'letter l-' + (f.letter === '?' ? 'q' : f.letter.toLowerCase()), f.letter);
        letter.title = LETTER_NAME[f.letter] || f.status;
        b.appendChild(letter);
        const i = f.path.lastIndexOf('/');
        const name = el('span', 'file-name');
        if (i >= 0) name.appendChild(el('span', 'file-dir', f.path.slice(0, i + 1)));
        name.appendChild(doc.createTextNode(f.path.slice(i + 1)));
        b.appendChild(name);
        if (f.letter === '?') b.appendChild(el('span', 'num-add', 'new'));
        else {
          b.appendChild(el('span', 'num-add', f.added === null ? 'bin' : '+' + (f.added || 0)));
          b.appendChild(el('span', 'num-del', f.deleted === null ? '' : '-' + (f.deleted || 0)));
        }
        b.addEventListener('click', () => openDetail(f));
        li.appendChild(b);
        if (hub.review && f.source === 'git') li.appendChild(hub.review.fileActions(f));
        ul.appendChild(li);
      });
      body.appendChild(ul);
      if (S.git && S.git.truncated) body.appendChild(el('p', 'panel-note', 'Only the first files are listed.'));
    }

    function renderTeam() {
      body.appendChild(section('Lifecycle'));
      const ol = el('ol', 'phase-list');
      PHASES.forEach((name, i) => {
        const s = phaseState(i, S.phase);
        const li = el('li', 'phase ' + s);
        if (s === 'now') li.setAttribute('aria-current', 'step');
        li.appendChild(el('span', 'phase-n', i));
        li.appendChild(el('span', 'phase-name', name));
        if (s === 'now') li.appendChild(el('span', 'phase-tag', 'now'));
        ol.appendChild(li);
      });
      body.appendChild(ol);
      body.appendChild(section('Critique'));
      if (!S.critique.length) body.appendChild(el('p', 'panel-note', 'No critique yet. Run a team task and the questions show here.'));
      else {
        const dl = el('dl', 'qa');
        S.critique.forEach((it) => { dl.appendChild(el('dt', '', it.question)); dl.appendChild(el('dd', '', it.answer)); });
        body.appendChild(dl);
      }
      body.appendChild(section('Verdict'));
      if (!S.verdict.length) { body.appendChild(el('p', 'panel-note', 'No verdict yet.')); return; }
      const wrap = el('div', 'verdict-wrap');
      const t = el('table', 'verdict-table');
      t.appendChild(el('caption', 'sr-only', 'Team verdict'));
      const hr = el('tr');
      ['Role', 'Verdict', 'State'].forEach((h) => { const th = el('th', '', h); th.setAttribute('scope', 'col'); hr.appendChild(th); });
      const thead = el('thead'); thead.appendChild(hr); t.appendChild(thead);
      const tb = el('tbody');
      S.verdict.forEach((r) => {
        const tr = el('tr');
        const th = el('th', '', r.role); th.setAttribute('scope', 'row'); tr.appendChild(th);
        const v = el('td'); v.appendChild(el('span', 'pn-chip c-' + chipKind(r.verdict), r.verdict)); tr.appendChild(v);
        const s = el('td'); s.appendChild(el('span', 'pn-chip c-' + chipKind(r.state), r.state)); tr.appendChild(s);
        tb.appendChild(tr);
        if (r.question || r.evidence) {
          const d = el('tr', 'detail');
          const td = el('td'); td.colSpan = 3;
          if (r.question) td.appendChild(el('span', 'v-q', r.question));
          if (r.evidence) td.appendChild(el('span', 'v-e', r.evidence));
          d.appendChild(td);
          tb.appendChild(d);
        }
      });
      t.appendChild(tb);
      wrap.appendChild(t);
      body.appendChild(wrap);
    }

    function renderContext() {
      const st = appState();
      const u = S.usage;
      body.appendChild(section('Usage'));
      const tin = Number(u.tokens_in) || 0;
      const tout = Number(u.tokens_out) || 0;
      const grid = el('div', 'stat-grid');
      [['tokens in', fmtNum(tin)], ['tokens out', fmtNum(tout)]].forEach(([k, v]) => {
        const c = el('div', 'stat'); c.appendChild(el('span', 'stat-v', v)); c.appendChild(el('span', 'stat-k', k)); grid.appendChild(c);
      });
      body.appendChild(grid);
      const meter = el('div', 'meter');
      meter.setAttribute('role', 'img');
      meter.setAttribute('aria-label', `${tin} tokens in, ${tout} tokens out`);
      const fill = el('div', 'meter-in');
      fill.style.width = Math.round(inShare(u) * 100) + '%';
      meter.appendChild(fill);
      body.appendChild(meter);
      const cost = u.usage_text ? u.usage_text : (u.cost ? `~$${Number(u.cost).toFixed(4)} est.` : 'not reported');
      body.appendChild(section('Session'));
      const dl = el('dl', 'facts panel-facts');
      const fact = (k, v) => { dl.appendChild(el('dt', '', k)); dl.appendChild(el('dd', '', v === undefined || v === null || v === '' ? '-' : v)); };
      fact('Cost or plan', cost);
      fact('Model', S.model || u.model);
      fact('AI', st.backend);
      fact('Permission mode', { read: 'plan (read only)', edit: 'auto (edits files)', yolo: 'yolo (no approvals)' }[st.access] || st.access);
      fact('Project', st.root);
      fact('Memory', S.usage.memory || S.ctx.memory || 'off');
      body.appendChild(dl);
      const idRow = row();
      idRow.appendChild(el('span', 'panel-key', 'Session id'));
      const id = S.ctx.session_id;
      idRow.appendChild(el('code', 'panel-id', id || 'not assigned yet'));
      if (id) idRow.appendChild(button('Copy', (ev) => copy(id, ev.currentTarget)));
      body.appendChild(idRow);
    }

    function renderFiles() {
      const st = appState();
      body.appendChild(section('Attached to this chat'));
      const att = st.attachments || [];
      if (!att.length) body.appendChild(el('p', 'panel-note', 'None. Use the paperclip in the message box to attach file paths.'));
      else {
        const ul = el('ul', 'panel-list att-list');
        att.forEach((p) => { const li = el('li', 'att-row'); li.appendChild(el('span', 'file-name', p)); li.title = p; ul.appendChild(li); });
        body.appendChild(ul);
      }
      const top = row();
      top.appendChild(section('Project'));
      top.appendChild(el('span', 'panel-spacer'));
      if (st.session) { top.appendChild(button('Refresh', () => { S.tree = null; loadTree(); })); top.appendChild(button('Open folder', () => openFolder(null))); }
      body.appendChild(top);
      if (!st.session) { body.appendChild(el('p', 'panel-note', 'Start a chat to browse the project folder.')); return; }
      if (S.treeErr) body.appendChild(el('p', 'panel-note err', S.treeErr));
      if (!S.tree) { if (!S.treeErr) body.appendChild(el('p', 'panel-note', 'Loading...')); return; }
      const ul = el('ul', 'tree');
      ul.setAttribute('role', 'tree');
      ul.setAttribute('aria-label', 'Project files');
      treeRows(S.tree.entries, S.expanded).forEach((e) => {
        const li = el('li', 'tree-row d' + e.depth);
        li.setAttribute('role', 'none');
        if (e.dir) {
          const b = el('button', 'tree-btn');
          b.type = 'button';
          b.setAttribute('role', 'treeitem');
          const open = S.expanded.has(e.path);
          b.setAttribute('aria-expanded', String(open));
          b.appendChild(el('span', 'tree-caret', open ? '\u25be' : '\u25b8'));
          b.appendChild(el('span', 'tree-name dir', e.name + '/'));
          if (e.depth === 1) b.addEventListener('click', () => { if (open) S.expanded.delete(e.path); else S.expanded.add(e.path); render(); });
          else b.disabled = true;
          li.appendChild(b);
        } else {
          const s = el('span', 'tree-btn leaf');
          s.setAttribute('role', 'treeitem');
          s.appendChild(el('span', 'tree-caret', ''));
          s.appendChild(el('span', 'tree-name', e.name));
          s.dataset.path = e.path; s.draggable = true; // dragged into the message box (features/workspaces-drop.js)
          if (hub.studio && hub.studio.canPreview(e.path)) { s.dataset.stFile = e.path; s.classList.add('can-open'); s.tabIndex = 0; s.title = 'Preview ' + e.name; } // Studio: Preview file tab
          li.appendChild(s);
        }
        ul.appendChild(li);
      });
      body.appendChild(ul);
      if (S.tree.truncated) body.appendChild(el('p', 'panel-note', 'Only the first 500 entries are shown.'));
    }

    function renderAgents() {
      const list = typeof hub.agents === 'object' && hub.agents ? hub.agents.list().slice().reverse() : [];
      if (!list.length) { body.appendChild(empty('No agents yet', 'Switch to parallel agents in the top bar. When Jade splits a task, each sub-agent is listed here.')); return; }
      const running = list.filter((a) => a.status === 'running').length;
      const top = row();
      top.appendChild(el('span', 'panel-sum', `${list.length} agent${list.length === 1 ? '' : 's'}`));
      top.appendChild(el('span', 'panel-spacer'));
      if (running) top.appendChild(button('Stop all', () => call('cancel').catch((e) => toastMsg(e.message))));
      body.appendChild(top);
      const ul = el('ul', 'panel-list');
      list.forEach((a) => {
        const li = el('li', 'pa-item');
        li.dataset.status = a.status;
        const h = row();
        h.appendChild(el('span', 'pa-name', a.label));
        h.appendChild(el('span', 'ag-chip pa-chip', ({ running: 'RUNNING', done: 'DONE', failed: 'FAILED', stopped: 'STOPPED' })[a.status]));
        h.appendChild(el('span', 'panel-spacer'));
        h.appendChild(el('span', 'pa-time', hub.agents.fmtElapsed(hub.agents.elapsed(a))));
        li.appendChild(h);
        if (a.task) li.appendChild(el('p', 'pa-task', a.task));
        const dl = el('dl', 'facts panel-facts');
        const fact = (k, v) => { dl.appendChild(el('dt', '', k)); dl.appendChild(el('dd', '', v)); };
        fact('Folder', a.workdir || (a.write ? 'worktree not started' : 'project (read only)'));
        fact('Access', a.write ? 'writes files' : 'read only');
        li.appendChild(dl);
        if (a.files.length) {
          const fl = el('ul', 'pa-files');
          fl.setAttribute('aria-label', 'Changed files of ' + a.label);
          a.files.forEach((f) => fl.appendChild(el('li', 'file-name', f)));
          li.appendChild(fl);
        }
        if (a.detail) li.appendChild(el('p', 'pa-detail', a.detail));
        if (hub.review) { const rb = el('div', 'rv-agent'); li.appendChild(rb); hub.review.paintAgent(rb, a); }
        if (a.status === 'running') li.appendChild(button('Stop', () => call('cancelAgent', { agentId: a.id }).catch((e) => toastMsg(e.message))));
        ul.appendChild(li);
      });
      body.appendChild(ul);
    }

    // PR tab: drawn by features/connect.js (GitHub through gh, Azure Repos through REST)
    function renderPr() {
      if (hub.connect) hub.connect.renderPrTab(body);
      else body.appendChild(empty('PR is not available', 'The Connections module did not load.'));
    }

    function renderBadges() {
      const n = files().length;
      const b = tabBtns.changes.querySelector('.panel-badge');
      b.textContent = n ? String(n) : '';
      const t = tabBtns.team.querySelector('.panel-badge');
      t.textContent = S.phase === null ? '' : String(S.phase);
      const ag = hub.agents ? hub.agents.list() : [];
      const live = ag.filter((a) => a.status === 'running').length;
      tabBtns.agents.querySelector('.panel-badge').textContent = ag.length ? String(live || ag.length) : '';
    }
    function render() {
      renderBadges();
      if (!S.open) return;
      body.textContent = '';
      const own = { changes: renderChanges, team: renderTeam, context: renderContext, files: renderFiles, agents: renderAgents, pr: renderPr }[S.tab];
      if (own) own(); else if (extraTabs[S.tab]) extraTabs[S.tab].render(body);
    }

    // -- engine events -------------------------------------------------------------------
    // Events that arrive while the user is working inside the panel must not rebuild it under their focus.
    const softRender = () => { if (!body.contains(doc.activeElement)) render(); else renderBadges(); };
    api.onEvent((ev) => {
      switch (ev.event) {
        case 'diff': S.diffs[ev.name] = { lines: ev.lines || [], truncated: ev.truncated || 0 }; scheduleChanges(); softRender(); break;
        case 'phase': S.phase = ev.phase; softRender(); break;
        case 'critique': S.critique = ev.items || []; softRender(); break;
        case 'verdict': S.verdict = ev.rows || []; softRender(); break;
        case 'usage': S.usage = { ...S.usage, ...ev }; if (ev.model) S.model = ev.model; softRender(); break;
        case 'session': if (ev.model) S.model = ev.model; loadContext(); softRender(); break;
        case 'done': scheduleChanges(); loadContext(); if (S.open && S.tab === 'files') { S.tree = null; loadTree(); } break;
        default: break;
      }
    });
    hub.on('chat:clear', () => {
      S.diffs = {}; S.git = null; S.detail = null; S.selected = null; S.phase = null; S.critique = []; S.verdict = []; S.tree = null; S.expanded = new Set();
      S.ctx = {}; S.usage = {};
      render();
      if (S.open) refreshTab();
    });
    hub.on('panel:tab', (id) => { if (TABS.some((t) => t[0] === id)) { setOpen(true, false); selectTab(id, false); } });
    hub.on('review:change', (d) => { if (d && d.state === 'rejected') { S.detail = null; S.selected = null; } S.tree = null; loadChanges(); softRender(); });
    hub.on('agents:change', () => { if (S.tab === 'agents') softRender(); else renderBadges(); });
    hub.on('agents:tick', () => { if (S.open && S.tab === 'agents') softRender(); });
    hub.on('state', () => { if (S.open && (S.tab === 'context' || S.tab === 'files')) softRender(); });

    selectTab('changes', false);
    setOpen(S.open, false);
  };

  return lib;
}));
