/* Jade Desktop: "Jump anywhere" (Ctrl+E). One box that finds workspaces, sessions, open panes, pages and files by fuzzy match, most
   recently used first. The ranking is pure and tested (rank, fuzzy); the dialog only draws it. Other feature files add their own
   things with window.jadeApp.jump.registerSource(name, () => [{ id, kind, label, sub?, recent?, run }]). Every node uses textContent. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  if (typeof document !== 'undefined' && root.jade) lib.mount(root, document);
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const KIND_ORDER = { pane: 0, workspace: 1, session: 2, page: 3, file: 4 };
  const KIND_NAME = { pane: 'Pane', workspace: 'Workspace', session: 'Session', page: 'Page', file: 'File' };
  const DAY = 86400000;
  const MAX_SHOWN = 12;
  const MAX_RECENT = 200;

  /** Fuzzy score of `query` in `text`, or -1 when its letters do not appear in order. Prefix, word starts and runs score higher. */
  function fuzzy(query, text) {
    const q = String(query || '').toLowerCase().replace(/\s+/g, '');
    const t = String(text || '').toLowerCase();
    if (!q) return 0;
    if (!t) return -1;
    let score = 0;
    let at = 0;
    let run = 0;
    for (let i = 0; i < q.length; i += 1) {
      const found = t.indexOf(q[i], at);
      if (found < 0) return -1;
      const start = found === 0 || /[\s/\\._:-]/.test(t[found - 1]);
      run = found === at && i > 0 ? run + 1 : 0;
      score += 10 + (start ? 20 : 0) + run * 15 - Math.min(found - at, 10);
      at = found + 1;
    }
    const sub = t.indexOf(q);
    if (sub === 0) score += 60; else if (sub > 0) score += 30;
    return score;
  }

  const recentBoost = (ts, now) => (ts ? 25 * Math.exp(-Math.max(0, now - ts) / (3 * DAY)) : 0);
  const stamp = (it, recents) => Math.max(Number(recents && recents[it.id]) || 0, Number(it.recent) || 0);

  /** Items matching `query`, best first. With no query: most recent first. `recents` maps an item id to the time it was last used. */
  function rank(items, query, recents, now) {
    const t = now || Date.now();
    const q = String(query || '').trim();
    const rows = [];
    (items || []).forEach((it) => {
      if (!it || typeof it.label !== 'string') return;
      const ts = stamp(it, recents);
      if (!q) { rows.push({ it, score: ts, ts }); return; }
      const a = fuzzy(q, it.label);
      const b = it.sub ? fuzzy(q, it.sub) * 0.4 : -1;
      const s = Math.max(a, b);
      if (s < 0) return;
      rows.push({ it, score: s + recentBoost(ts, t), ts });
    });
    rows.sort((x, y) => y.score - x.score || (KIND_ORDER[x.it.kind] || 9) - (KIND_ORDER[y.it.kind] || 9) || x.it.label.length - y.it.label.length || x.it.label.localeCompare(y.it.label));
    return rows.map((r) => r.it);
  }

  /** Remember that `id` was used now; keeps the newest MAX_RECENT. */
  function touch(recents, id, now) {
    const out = { ...(recents || {}), [id]: now || Date.now() };
    const keys = Object.keys(out);
    if (keys.length > MAX_RECENT) keys.sort((a, b) => out[b] - out[a]).slice(MAX_RECENT).forEach((k) => { delete out[k]; });
    return out;
  }

  const lib = { fuzzy, rank, touch, KIND_ORDER, MAX_SHOWN };

  lib.mount = function mount(win, doc) {
    const hub = win.jadeApp = win.jadeApp || {};
    const api = win.jade;
    const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
    const RKEY = 'jade.jump.recent';
    const sources = {};
    let recents = {};
    try { recents = JSON.parse(win.localStorage.getItem(RKEY) || '{}') || {}; } catch { recents = {}; }
    const saveRecents = () => { try { win.localStorage.setItem(RKEY, JSON.stringify(recents)); } catch { /* optional */ } };

    // -- sources ---------------------------------------------------------------------------------------------------------------
    sources.panes = () => {
      if (!hub.panes || !hub.panes.active()) return [];
      const lay = hub.panes.layout();
      return lib.leavesOf(lay).map((l) => ({ id: 'pane:' + l.id, kind: 'pane', label: (l.kind === 'chat' ? 'Chat' : l.kind.charAt(0).toUpperCase() + l.kind.slice(1)) + ' pane', sub: 'Focus this pane', recent: lay.focus === l.id ? Date.now() : 0, run: () => hub.panes.focus(l.id) }));
    };
    sources.workspaces = () => ((hub.workspaces && hub.workspaces.list && hub.workspaces.list()) || []).filter((w) => !w.archived).map((w) => ({
      id: 'ws:' + w.id, kind: 'workspace', label: w.name, sub: `${w.projectName} \u00b7 ${w.branch}`, recent: (w.last || 0) * 1000, run: () => hub.workspaces.open(w.id) }));
    sources.sessions = () => (((hub.state && hub.state.history) || []).slice(0, 200)).map((h) => ({
      id: 'session:' + h.id, kind: 'session', label: h.title || 'Untitled', sub: h.project || '', recent: Date.parse(h.time) || 0,
      run: () => (hub.actions && hub.actions.openSession ? hub.actions.openSession(h.id) : null) }));
    sources.pages = () => {
      const nav = (win.jadeNavIcons && win.jadeNavIcons.NAV) || {};
      return Object.keys(nav).map((p) => ({ id: 'page:' + p, kind: 'page', label: nav[p].name, sub: 'Open this page', run: () => { if (hub.openPage) hub.openPage(p); } }));
    };
    let fileCache = [];
    sources.files = () => fileCache.concat(((hub.getState && hub.getState().attachments) || []).map((p) => ({ id: 'file:' + p, kind: 'file', label: p.split(/[\\/]/).pop(), sub: p, run: () => openFile(p) })));
    function openFile(p) {
      if (typeof hub.openFile === 'function') { hub.openFile(p); return; }
      const root = (hub.getState && hub.getState().root) || '';
      const rel = root && p.toLowerCase().startsWith(root.toLowerCase()) ? p.slice(root.length).replace(/^[\\/]/, '').replace(/\\/g, '/') : p;
      api.showFolder({ file: rel }).catch(() => {});
    }
    async function loadFiles() {
      const r = await api.changes({}).catch(() => null);
      fileCache = r && r.ok ? (r.value.files || []).map((f) => ({ id: 'file:' + f.path, kind: 'file', label: f.path.split('/').pop(), sub: f.path + ' \u00b7 ' + f.status, run: () => openFile(f.path) })) : [];
    }
    const allItems = () => Object.keys(sources).reduce((acc, k) => { try { return acc.concat(sources[k]() || []); } catch { return acc; } }, []);

    // -- dialog -----------------------------------------------------------------------------------------------------------------
    const dlg = el('dialog', 'modal sx-palette jmp');
    dlg.setAttribute('aria-label', 'Jump anywhere');
    const input = el('input', 'sx-pal-input');
    input.type = 'text'; input.placeholder = 'Jump to a workspace, session, pane, page or file'; input.autocomplete = 'off';
    input.setAttribute('role', 'combobox'); input.setAttribute('aria-expanded', 'true'); input.setAttribute('aria-controls', 'jmp-list'); input.setAttribute('aria-label', 'Jump anywhere');
    const list = el('ul', 'sx-pal-list'); list.id = 'jmp-list'; list.setAttribute('role', 'listbox');
    const hint = el('p', 'sx-pal-hint', '\u2191\u2193 to move \u00b7 Enter to jump \u00b7 Esc to close \u00b7 recent first');
    dlg.appendChild(input); dlg.appendChild(list); dlg.appendChild(hint);
    doc.body.appendChild(dlg);
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    let shown = [];
    let idx = 0;
    function paint() {
      shown = rank(allItems(), input.value, recents).slice(0, MAX_SHOWN);
      idx = Math.min(idx, Math.max(0, shown.length - 1));
      list.textContent = '';
      if (!shown.length) list.appendChild(el('li', 'sx-pal-empty', 'No match'));
      shown.forEach((it, i) => {
        const li = el('li', 'sx-pal-item' + (i === idx ? ' on' : ''));
        li.id = 'jmp-' + i; li.setAttribute('role', 'option'); li.setAttribute('aria-selected', String(i === idx));
        li.appendChild(el('span', 'sx-pal-group', KIND_NAME[it.kind] || it.kind));
        const lab = el('span', 'sx-pal-label');
        lab.appendChild(el('span', 'sx-pal-text', it.label));
        if (it.sub) lab.appendChild(el('span', 'jmp-sub', it.sub));
        li.appendChild(lab);
        li.addEventListener('click', () => go(i));
        li.addEventListener('pointermove', () => { if (idx !== i) { idx = i; mark(); } });
        list.appendChild(li);
      });
      input.setAttribute('aria-activedescendant', shown.length ? 'jmp-' + idx : '');
    }
    function mark() {
      list.querySelectorAll('.sx-pal-item').forEach((li, i) => { li.classList.toggle('on', i === idx); li.setAttribute('aria-selected', String(i === idx)); });
      input.setAttribute('aria-activedescendant', 'jmp-' + idx);
      const cur = list.children[idx];
      if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
    }
    function go(i) {
      const it = shown[i];
      if (!it) return;
      recents = touch(recents, it.id);
      saveRecents();
      dlg.close();
      setTimeout(() => { try { const r = it.run(); if (r && r.catch) r.catch((e) => hub.toast && hub.toast(e.message)); } catch (e) { if (hub.toast) hub.toast(e.message); } }, 0);
    }
    function open() {
      if (dlg.open) { dlg.close(); return; }
      if (doc.querySelector('dialog[open]')) return;
      input.value = ''; idx = 0;
      if (hub.workspaces && hub.workspaces.refresh) hub.workspaces.refresh().then(paint).catch(() => {});
      loadFiles().then(() => { if (dlg.open) paint(); });
      paint();
      dlg.showModal();
      input.focus();
    }
    input.addEventListener('input', () => { idx = 0; paint(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!shown.length) return; idx = (idx + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length; mark(); }
      else if (e.key === 'Enter') { e.preventDefault(); go(idx); }
    });
    win.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'e') { e.preventDefault(); open(); }
    });

    hub.jump = { open, rank: (items, q) => rank(items, q, recents), registerSource: (name, fn) => { if (typeof name === 'string' && typeof fn === 'function') sources['x-' + name] = fn; }, recents: () => recents };
    (hub.paletteSources = hub.paletteSources || []).push(() => [{ label: 'Jump anywhere\u2026', group: 'View', hint: 'Ctrl+E', run: open }]);
  };

  lib.leavesOf = (layout) => {
    const out = [];
    (function walk(n) { if (!n) return; if (n.t === 'leaf') out.push(n); else { walk(n.a); walk(n.b); } }(layout && layout.tree));
    return out;
  };
  return lib;
}));
