/* Jade Desktop: the Projects rail, the main way to move around. A rail docked on the right (or the left, in Settings) lists every
   project you added, in groups you name, and under each project its worktrees: the main checkout, every Jade workspace and any other
   `git worktree list` entry, each with branch, status dot, changed files, ahead/behind its base and last activity, and under each worktree
   its chats. One click on a worktree opens a chat rooted there (Changes, terminal and panes follow the session root). The list is kept
   in the main process (validated by projects-core.js); removing a project never deletes files. Every node is built with textContent. */
(function (root, factory) {
  'use strict';
  const core = typeof window !== 'undefined' && window.jadeProjects ? window.jadeProjects : require('./projects-core.js');
  const lib = factory(core);
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  if (typeof document !== 'undefined' && root.jade) lib.mount(root, document);
}(typeof window !== 'undefined' ? window : globalThis, function (C) {
  'use strict';

  const STATUS_TEXT = { waiting: 'waiting on you', running: 'running', review: 'to review', done: 'done', idle: 'idle' };
  const ago = (sec, now) => {
    if (!sec) return '';
    const d = Math.max(0, (now || Date.now() / 1000) - sec);
    if (d < 45) return 'now';
    if (d < 3600) return Math.round(d / 60) + 'm';
    if (d < 86400) return Math.round(d / 3600) + 'h';
    return Math.round(d / 86400) + 'd';
  };
  /** "2 up 1 down" as arrows: ahead and behind its base. Empty when both are 0. */
  const aheadBehind = (w) => [w.ahead ? '\u2191' + w.ahead : '', w.behind ? '\u2193' + w.behind : ''].filter(Boolean).join(' ');
  const railWidth = (rail) => (rail.collapsed ? 40 : (rail.density === 'compact' ? 248 : 296));

  const lib = { ago, aheadBehind, railWidth, STATUS_TEXT };

  lib.mount = function mount(win, doc) {
    const api = win.jade;
    const hub = win.jadeApp = win.jadeApp || {};
    const app = doc.getElementById('app');
    if (!app) return;
    const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
    const toast = (t) => { if (hub.toast) hub.toast(t); };
    async function call(name, p) {
      const r = await api[name](p);
      if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
      return r.value;
    }
    const P = { state: C.initial(), trees: {}, filter: '', focus: '', expanded: new Set(), demo: null, rows: [], loaded: false, err: '' };
    const cur = () => (P.demo ? P.demo.state : P.state);
    const treesNow = () => (P.demo ? P.demo.trees : P.trees);
    const historyNow = () => (P.demo ? P.demo.history : ((hub.state && hub.state.history) || []));

    // -- shell: the rail element and where it docks ----------------------------------------------------------------------
    const rail = el('aside', 'pr-rail');
    rail.id = 'projects-rail';
    rail.setAttribute('aria-label', 'Projects');
    const head = el('div', 'pr-head');
    const list = el('ul', 'pr-tree'); list.setAttribute('role', 'tree'); list.setAttribute('aria-label', 'Projects and worktrees');
    const filter = el('input', 'pr-filter'); filter.type = 'search'; filter.placeholder = 'Filter projects, branches, chats'; filter.setAttribute('aria-label', 'Filter projects'); filter.autocomplete = 'off';
    const strip = el('div', 'pr-strip');
    rail.appendChild(strip); rail.appendChild(head); rail.appendChild(filter); rail.appendChild(list);
    app.appendChild(rail);

    function applyDock() {
      const r = cur().rail;
      app.classList.toggle('rail-right', r.side === 'right');
      app.classList.toggle('rail-left', r.side === 'left');
      app.style.setProperty('--rail-w', railWidth(r) + 'px');
      rail.classList.toggle('collapsed', r.collapsed);
      rail.classList.toggle('compact', r.density === 'compact');
      rail.dataset.side = r.side;
    }
    async function dispatch(action) {
      if (P.demo) { try { P.demo.state = C.reduce(P.demo.state, action); } catch (e) { toast(e.message); } paint(); return null; }
      try { P.state = await call('projectsDispatch', { action }); paint(); return P.state; } catch (e) { toast(e.message); return null; }
    }

    // -- data -----------------------------------------------------------------------------------------------------------------
    let loading = null;
    function loadTrees() {
      if (P.demo || loading) return loading || Promise.resolve();
      loading = call('projectsTree').then((r) => { P.trees = {}; (r.trees || []).forEach((t) => { P.trees[t.root] = t; }); P.err = ''; })
        .catch((e) => { P.err = e.message; }).then(() => { loading = null; P.loaded = true; paint(); });
      return loading;
    }
    const liveInfo = () => {
      if (P.demo && P.demo.live) return P.demo.live;
      const st = hub.getState ? hub.getState() : {};
      return { path: st.root || '', busy: !!st.busy, waiting: !!doc.querySelector('.approval:not(.resolved)') };
    };

    // -- actions ---------------------------------------------------------------------------------------------------------------
    async function openWt(w) {
      if (P.demo) { toast('Demo data: nothing to open.'); return false; }
      if (w.missing) { toast('That worktree folder is missing. Run git worktree prune or remove it from git.'); return false; }
      const st = hub.getState ? hub.getState() : {};
      if (hub.closePage && hub.currentPage && hub.currentPage() !== 'chat') hub.closePage();
      let ok = true;
      if (!(st.session && C.norm(st.root) === C.norm(w.path))) ok = hub.actions && hub.actions.newChatIn ? await hub.actions.newChatIn(w.path) : false;
      if (ok !== false && w.workspaceId) call('workspaceTouch', { id: w.workspaceId }).catch(() => {});
      loadTrees();
      return ok !== false;
    }
    async function openIn(w, what) {
      if (what === 'reveal') { call('projectReveal', { path: w.path }).catch((e) => toast(e.message)); return; }
      if (!(await openWt(w))) return;
      if (what === 'terminal') { if (hub.selectPanelTab) hub.selectPanelTab('terminal'); else toast('The terminal is not available in this window.'); return; }
      if (hub.panes && hub.panes.kinds().includes('editor')) { hub.panes.split('editor', 'right'); return; }
      if (typeof hub.openEditor === 'function') { hub.openEditor(w.path); return; }
      toast('There is no editor pane in this build yet.');
    }
    const flow = (kind, w) => { if (!w.workspaceId) { toast('Only Jade workspaces can do this. The main checkout and other worktrees are managed with git.'); return; } if (hub.workspaces) hub.workspaces.flow(kind, w.workspaceId); };
    async function addFolder(p) { const s = await dispatch({ type: 'addProject', path: p }); if (s) loadTrees(); return s; }
    async function addProject() {
      const f = await call('pickFolder').catch((e) => { toast(e.message); return null; });
      if (f) addFolder(f);
    }
    async function askGroup(title, value) {
      const ask = hub.workspaces && hub.workspaces.ask;
      if (!ask) return null;
      const r = await ask({ title, ok: 'Save', fields: [{ id: 'name', label: 'Group name', value: value || '', max: 40, placeholder: 'Riachuelo' }] });
      return r && r.name.trim() ? r.name.trim() : null;
    }
    async function newGroup() { const n = await askGroup('New group'); if (n) dispatch({ type: 'addGroup', name: n }); }
    async function renameGroup(g) { const n = await askGroup('Rename group', g.name); if (n) dispatch({ type: 'renameGroup', id: g.id, name: n }); }
    async function editProject(p) {
      const ask = hub.workspaces && hub.workspaces.ask;
      if (!ask) return;
      const groups = cur().groups;
      const r = await ask({ title: 'Edit project', lead: p.path, ok: 'Save', fields: [
        { id: 'name', label: 'Name', value: p.name, max: 40 },
        { id: 'group', label: 'Group', type: 'select', options: ['(none)'].concat(groups.map((g) => g.name)), value: (groups.find((g) => g.id === p.group) || { name: '(none)' }).name },
        { id: 'color', label: 'Color', type: 'select', options: C.COLORS, value: p.color },
      ] });
      if (!r) return;
      const g = groups.find((x) => x.name === r.group);
      await dispatch({ type: 'setProject', id: p.id, name: r.name, color: r.color, group: g ? g.id : '' });
    }
    async function removeProject(p) {
      const ask = hub.workspaces && hub.workspaces.ask;
      const ok = ask ? await ask({ title: 'Remove ' + p.name + ' from the list?', lead: 'Only the entry is removed. Your files, branches and worktrees are not touched.', ok: 'Remove from list', fields: [] }) : null;
      if (ok) dispatch({ type: 'removeProject', id: p.id });
    }
    async function removeGroup(g) {
      const ask = hub.workspaces && hub.workspaces.ask;
      const ok = ask ? await ask({ title: 'Delete the group ' + g.name + '?', lead: 'Its projects stay in the list, ungrouped.', ok: 'Delete group', fields: [] }) : null;
      if (ok) dispatch({ type: 'removeGroup', id: g.id });
    }
    async function newWorkspace(p) { if (hub.workspaces) { await hub.workspaces.create(p.path); loadTrees(); if (hub.workspaces.refresh) hub.workspaces.refresh(); } }

    // -- popup menu -----------------------------------------------------------------------------------------------------------------
    const menu = el('div', 'pr-menu'); menu.setAttribute('role', 'menu'); menu.hidden = true; doc.body.appendChild(menu);
    function closeMenu() { menu.hidden = true; menu.textContent = ''; }
    function showMenu(anchor, entries) {
      menu.textContent = '';
      entries.forEach((e) => {
        if (e === '-') { menu.appendChild(el('div', 'pr-menu-sep')); return; }
        const b = el('button', 'pr-menu-item' + (e.danger ? ' danger' : ''), e.label); b.type = 'button'; b.setAttribute('role', 'menuitem'); b.disabled = !!e.disabled;
        b.addEventListener('click', () => { closeMenu(); e.run(); });
        menu.appendChild(b);
      });
      menu.hidden = false;
      const r = anchor.getBoundingClientRect();
      const w = 208;
      menu.style.top = Math.min(win.innerHeight - menu.offsetHeight - 8, r.bottom + 4) + 'px';
      menu.style.left = Math.max(8, Math.min(win.innerWidth - w - 8, rail.dataset.side === 'right' ? r.right - w : r.left)) + 'px';
      const first = menu.querySelector('button:not(:disabled)'); if (first) first.focus();
    }
    doc.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); }, true);
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); const f = rail.querySelector(`[data-rid="${CSS.escape(P.focus)}"]`); if (f) f.focus(); return; }
      const items = [...menu.querySelectorAll('button:not(:disabled)')]; const i = items.indexOf(doc.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    });
    const wtMenu = (w) => [
      { label: 'Open', run: () => openWt(w) }, { label: 'Open in terminal', run: () => openIn(w, 'terminal') }, { label: 'Open in editor', run: () => openIn(w, 'editor') },
      { label: 'Reveal in folder', run: () => openIn(w, 'reveal') }, '-',
      { label: 'Merge into ' + (w.base || 'base'), disabled: !w.workspaceId, run: () => flow('merge', w) }, { label: 'Open PR', disabled: !w.workspaceId, run: () => flow('pr', w) },
      { label: 'Archive', disabled: !w.workspaceId, run: () => flow('archive', w) }, { label: 'Delete branch\u2026', danger: true, disabled: !w.workspaceId, run: () => flow('delete', w) },
    ];
    const projMenu = (p) => [
      { label: 'New workspace', run: () => newWorkspace(p) }, { label: 'Edit (name, group, color)', run: () => editProject(p) },
      ...(hub.projectMenu || []).map((f) => f(p)).filter(Boolean), // features/knowledge.js adds "Project settings"
      { label: 'Reveal in folder', run: () => call('projectReveal', { path: p.path }).catch((e) => toast(e.message)) }, '-', { label: 'Remove from list', danger: true, run: () => removeProject(p) },
    ];
    const groupMenu = (g) => [{ label: 'Rename group (F2)', run: () => renameGroup(g) }, { label: 'Delete group', danger: true, run: () => removeGroup(g) }];

    // -- drawing -----------------------------------------------------------------------------------------------------------------
    const iconBtn = (text, label, fn, cls) => { const b = el('button', 'pr-btn' + (cls ? ' ' + cls : ''), text); b.type = 'button'; b.title = label; b.setAttribute('aria-label', label); b.addEventListener('click', (e) => { e.stopPropagation(); fn(e); }); return b; };
    function paintHead() {
      const r = cur().rail;
      head.textContent = '';
      head.appendChild(el('span', 'pr-title', 'Projects'));
      const acts = el('span', 'pr-acts');
      acts.appendChild(iconBtn('+', 'Add project (choose a folder, or drop one here)', addProject, 'pr-add'));
      acts.appendChild(iconBtn('\u25a4', 'New group', newGroup));
      const dens = iconBtn(r.density === 'compact' ? '\u2630' : '\u2261', r.density === 'compact' ? 'Comfortable density' : 'Compact density', () => dispatch({ type: 'rail', density: r.density === 'compact' ? 'comfortable' : 'compact' }));
      acts.appendChild(dens);
      const act = iconBtn('\u25cf', 'Only active worktrees (running, waiting, to review)', () => dispatch({ type: 'rail', onlyActive: !r.onlyActive }), r.onlyActive ? 'on' : '');
      act.setAttribute('aria-pressed', String(r.onlyActive)); acts.appendChild(act);
      acts.appendChild(iconBtn(r.side === 'right' ? '\u00bb' : '\u00ab', 'Collapse the rail', () => dispatch({ type: 'rail', collapsed: true })));
      head.appendChild(acts);
      strip.textContent = '';
      const total = C.rows(cur(), { trees: treesNow(), history: historyNow(), live: liveInfo() }).filter((x) => x.kind === 'project').reduce((n, x) => n + x.waiting, 0);
      const open = iconBtn(r.side === 'right' ? '\u00ab' : '\u00bb', 'Show the Projects rail', () => dispatch({ type: 'rail', collapsed: false }));
      strip.appendChild(open);
      if (total) { const bd = el('span', 'pr-badge', total); bd.title = total + ' waiting on you'; strip.appendChild(bd); }
      strip.appendChild(el('span', 'pr-strip-label', 'Projects'));
    }
    function rowEl(r) {
      const li = el('li', 'pr-item d' + r.depth + ' k-' + r.kind);
      li.setAttribute('role', 'none');
      const b = el('div', 'pr-row'); b.dataset.rid = r.id; b.tabIndex = P.focus === r.id ? 0 : -1; b.setAttribute('role', 'treeitem'); b.setAttribute('aria-level', String(r.depth + 1));
      const sel = () => { P.focus = r.id; rail.querySelectorAll('.pr-row').forEach((x) => { x.tabIndex = x.dataset.rid === r.id ? 0 : -1; }); };
      b.addEventListener('focus', sel);
      if (r.kind === 'group') {
        const open = !r.g.collapsed;
        b.setAttribute('aria-expanded', String(open));
        b.appendChild(el('span', 'pr-caret', open ? '\u25be' : '\u25b8'));
        b.appendChild(el('span', 'pr-gname', r.label));
        b.appendChild(el('span', 'pr-count', r.count));
        if (r.waiting) { const w = el('span', 'pr-badge', r.waiting); w.title = r.waiting + ' waiting on you'; b.appendChild(w); }
        b.appendChild(iconBtn('\u22ef', 'Group menu', (e) => showMenu(e.currentTarget, groupMenu(r.g))));
        r.act = () => dispatch({ type: 'collapse', id: r.g.id, collapsed: open });
        r.rename = () => renameGroup(r.g);
        b.draggable = true;
      } else if (r.kind === 'project') {
        const open = !r.p.collapsed;
        b.setAttribute('aria-expanded', String(open));
        b.appendChild(el('span', 'pr-caret', open ? '\u25be' : '\u25b8'));
        const chip = el('span', 'pr-chip'); chip.style.background = r.p.color; b.appendChild(chip);
        const nm = el('span', 'pr-pname', r.label); nm.title = r.p.path; b.appendChild(nm);
        if (r.waiting) { const w = el('span', 'pr-badge', r.waiting); w.title = r.waiting + ' waiting on you'; b.appendChild(w); }
        b.appendChild(iconBtn('+', 'New workspace in ' + r.p.name + ' (worktree, branch and chat)', () => newWorkspace(r.p), 'pr-plus'));
        b.appendChild(iconBtn('\u22ef', 'Project menu', (e) => showMenu(e.currentTarget, projMenu(r.p))));
        r.act = () => dispatch({ type: 'collapse', id: r.p.id, collapsed: open });
        r.rename = () => editProject(r.p);
        b.draggable = true;
        if (r.tree && r.tree.error && !P.demo) li.title = r.tree.error;
      } else if (r.kind === 'worktree') {
        const w = r.wt;
        const live = liveInfo();
        if (C.norm(live.path) === C.norm(w.path)) b.classList.add('current');
        b.appendChild(el('span', 'pr-dot d-' + r.status)).title = STATUS_TEXT[r.status];
        const body = el('span', 'pr-wbody');
        const line1 = el('span', 'pr-wline');
        line1.appendChild(el('span', 'pr-wname', w.main && !w.name ? 'main checkout' : (w.main ? w.name + ' (main)' : w.name)));
        if (w.branch) line1.appendChild(el('span', 'pr-branch', w.branch));
        body.appendChild(line1);
        const meta = [w.changed ? `${w.changed} changed` : '', aheadBehind(w), ago(w.last), STATUS_TEXT[r.status]].filter(Boolean).join(' \u00b7 ');
        body.appendChild(el('span', 'pr-meta', meta));
        (w.repos || []).forEach((rp) => body.appendChild(el('span', 'pr-repo', `${rp.name} \u00b7 ${rp.branch} \u00b7 ${rp.changed ? rp.changed + ' changed' : 'clean'}`)));
        b.appendChild(body);
        b.appendChild(iconBtn('\u22ef', 'Worktree menu', (e) => showMenu(e.currentTarget, wtMenu(w))));
        r.act = () => openWt(w);
        b.setAttribute('aria-label', `${w.name || 'main checkout'}, ${w.branch}, ${STATUS_TEXT[r.status]}, ${w.changed} changed files`);
      } else if (r.kind === 'session') {
        b.appendChild(el('span', 'pr-sess', r.label));
        if (r.session.live) b.appendChild(el('span', 'pr-meta', 'open'));
        r.act = () => { if (P.demo) return; if (hub.closePage && hub.currentPage && hub.currentPage() !== 'chat') hub.closePage(); if (hub.actions && hub.actions.openSession) hub.actions.openSession(r.session.id).catch((e) => toast(e.message)); };
      } else {
        b.appendChild(el('span', 'pr-sess more', r.label));
        r.act = () => { P.expanded.add(r.wt.path); paint(); };
      }
      b.addEventListener('click', () => { sel(); if (r.act) r.act(); });
      if (r.kind === 'group' || r.kind === 'project') wireDrag(b, r);
      li.appendChild(b);
      return li;
    }
    function paint() {
      applyDock();
      paintHead();
      const rs = C.rows(cur(), { trees: treesNow(), history: historyNow(), live: liveInfo(), filter: P.filter, onlyActive: cur().rail.onlyActive, expanded: P.expanded });
      P.rows = rs;
      if (!rs.some((r) => r.id === P.focus)) P.focus = rs.length ? rs[0].id : '';
      const had = doc.activeElement && rail.contains(doc.activeElement) && doc.activeElement.dataset ? doc.activeElement.dataset.rid : null;
      list.textContent = '';
      if (!cur().projects.length) {
        const e = el('li', 'pr-empty');
        e.appendChild(el('p', '', 'Add the folders you work in. Each project shows its worktrees, their status and their chats.'));
        e.appendChild(el('p', 'pr-hint', 'Choose a folder, or drag one here.'));
        const b = el('button', 'btn btn-primary btn-sm', 'Add project'); b.type = 'button'; b.addEventListener('click', addProject); e.appendChild(b);
        const st = hub.getState ? hub.getState() : {};
        if (st.root && !P.demo) { const c = el('button', 'btn btn-ghost btn-sm', 'Add the current folder'); c.type = 'button'; c.addEventListener('click', () => addFolder(st.root)); e.appendChild(c); }
        list.appendChild(e);
      } else if (!rs.length) list.appendChild(el('li', 'pr-empty', P.filter ? 'No match.' : (cur().rail.onlyActive ? 'Nothing is running, waiting or to review.' : 'Nothing to show.')));
      rs.forEach((r) => list.appendChild(rowEl(r)));
      (hub.railExtras || []).forEach((fn) => { try { fn().forEach((li) => list.appendChild(li)); } catch { /* an extra must not break the rail */ } }); // remote projects (features/remote.js)
      if (P.err && !P.demo) list.appendChild(el('li', 'pr-empty err', P.err));
      if (had) { const f = rail.querySelector(`[data-rid="${CSS.escape(had)}"]`); if (f) f.focus({ preventScroll: true }); }
    }

    // -- keyboard ----------------------------------------------------------------------------------------------------------------------
    list.addEventListener('keydown', (e) => {
      const t = e.target.closest ? e.target.closest('.pr-row') : null;
      if (!t) return;
      const idx = P.rows.findIndex((r) => r.id === t.dataset.rid);
      const r = P.rows[idx];
      const go = (i) => { const n = P.rows[Math.max(0, Math.min(P.rows.length - 1, i))]; if (!n) return; const f = rail.querySelector(`[data-rid="${CSS.escape(n.id)}"]`); if (f) f.focus(); };
      if (e.key === 'ArrowDown') { e.preventDefault(); go(idx + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); go(idx - 1); }
      else if (e.key === 'Home') { e.preventDefault(); go(0); }
      else if (e.key === 'End') { e.preventDefault(); go(P.rows.length - 1); }
      else if (e.key === 'ArrowRight' && r && (r.kind === 'group' || r.kind === 'project')) { e.preventDefault(); const c = r.kind === 'group' ? r.g.collapsed : r.p.collapsed; if (c) r.act(); else go(idx + 1); }
      else if (e.key === 'ArrowLeft' && r) {
        e.preventDefault();
        if ((r.kind === 'group' && !r.g.collapsed) || (r.kind === 'project' && !r.p.collapsed)) r.act();
        else { for (let i = idx - 1; i >= 0; i -= 1) if (P.rows[i].depth < r.depth) { go(i); break; } }
      } else if (e.key === 'Enter' && r && e.target === t) { e.preventDefault(); if (r.act) r.act(); }
      else if (e.key === 'F2' && r && r.rename) { e.preventDefault(); r.rename(); }
      else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
        e.preventDefault(); const m = r.kind === 'worktree' ? wtMenu(r.wt) : (r.kind === 'project' ? projMenu(r.p) : (r.kind === 'group' ? groupMenu(r.g) : null)); if (m) showMenu(t, m);
      }
    });
    filter.addEventListener('input', () => { P.filter = filter.value; paint(); });
    filter.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); const f = list.querySelector('.pr-row'); if (f) f.focus(); } if (e.key === 'Escape' && filter.value) { filter.value = ''; P.filter = ''; paint(); } });

    // -- drag: reorder projects and groups; drop a folder from the OS to add it ---------------------------------------------------
    let dragId = null;
    function wireDrag(b, r) {
      b.addEventListener('dragstart', (e) => { dragId = r.id; e.dataTransfer.setData('application/x-jade-project', r.id); e.dataTransfer.effectAllowed = 'move'; });
      b.addEventListener('dragend', () => { dragId = null; rail.querySelectorAll('.drop-before, .drop-into').forEach((x) => x.classList.remove('drop-before', 'drop-into')); });
      b.addEventListener('dragover', (e) => {
        if (!dragId || dragId === r.id) return;
        if (dragId[0] === 'g' && r.kind !== 'group') return;
        e.preventDefault(); e.stopPropagation();
        b.classList.toggle('drop-into', r.kind === 'group' && dragId[0] === 'p');
        b.classList.toggle('drop-before', !(r.kind === 'group' && dragId[0] === 'p'));
      });
      b.addEventListener('dragleave', () => b.classList.remove('drop-before', 'drop-into'));
      b.addEventListener('drop', (e) => {
        if (!dragId || dragId === r.id) return;
        e.preventDefault(); e.stopPropagation();
        b.classList.remove('drop-before', 'drop-into');
        const id = dragId; dragId = null;
        if (id[0] === 'g') { if (r.kind === 'group') dispatch({ type: 'moveGroup', id, before: r.g.id }); return; }
        if (r.kind === 'group') dispatch({ type: 'moveProject', id, group: r.g.id, before: '' });
        else dispatch({ type: 'moveProject', id, before: r.p.id });
      });
    }
    list.addEventListener('dragover', (e) => { if (dragId && dragId[0] === 'p') e.preventDefault(); });
    list.addEventListener('drop', (e) => { if (dragId && dragId[0] === 'p') { e.preventDefault(); const id = dragId; dragId = null; dispatch({ type: 'moveProject', id, group: '', before: '' }); } });
    rail.addEventListener('dragover', (e) => { if (!dragId && Array.from((e.dataTransfer && e.dataTransfer.types) || []).includes('Files')) { e.preventDefault(); rail.classList.add('dropping'); } });
    rail.addEventListener('dragleave', (e) => { if (!rail.contains(e.relatedTarget)) rail.classList.remove('dropping'); });
    rail.addEventListener('drop', (e) => {
      rail.classList.remove('dropping');
      if (dragId || !e.dataTransfer || !e.dataTransfer.files.length) return;
      e.preventDefault(); e.stopPropagation();
      Array.from(e.dataTransfer.files).slice(0, 20).forEach((f) => { const p = api.pathForFile ? api.pathForFile(f) : ''; if (p) addFolder(p); else toast('That item is not a folder on this computer.'); });
    });

    // -- settings rows ---------------------------------------------------------------------------------------------------------------------
    function settingRows() {
      const mk = (label, hint, options, get, set) => {
        const r = el('div', 'set-row'); const t = el('div', 'set-text');
        t.appendChild(el('p', 'set-label', label)); t.appendChild(el('p', 'set-hint muted small', hint)); r.appendChild(t);
        const s = el('select', 'pr-select'); s.setAttribute('aria-label', label);
        options.forEach(([v, txt]) => { const o = el('option', '', txt); o.value = v; s.appendChild(o); });
        s.value = get(); s.addEventListener('change', () => set(s.value)); r.appendChild(s); return r;
      };
      return [
        mk('Projects rail: side', 'Which side of the window the Projects rail is docked on.', [['right', 'Right'], ['left', 'Left']], () => cur().rail.side, (v) => dispatch({ type: 'rail', side: v })),
        mk('Projects rail: density', 'Compact fits more worktrees on screen.', [['comfortable', 'Comfortable'], ['compact', 'Compact']], () => cur().rail.density, (v) => dispatch({ type: 'rail', density: v })),
      ];
    }

    hub.projects = {
      settingRows, state: () => cur(), rows: () => P.rows, refresh: loadTrees, add: addFolder, toggle: () => dispatch({ type: 'rail', collapsed: !cur().rail.collapsed }),
      demo: (d) => { P.demo = d || null; P.focus = ''; paint(); }, repaint: paint,
    };
    (hub.paletteSources = hub.paletteSources || []).push(() => [
      { label: 'Add project\u2026', group: 'Projects', hint: '', run: addProject },
      { label: (cur().rail.collapsed ? 'Show' : 'Hide') + ' the Projects rail', group: 'View', hint: '', run: () => dispatch({ type: 'rail', collapsed: !cur().rail.collapsed }) },
      { label: 'Dock the Projects rail on the ' + (cur().rail.side === 'right' ? 'left' : 'right'), group: 'View', hint: '', run: () => dispatch({ type: 'rail', side: cur().rail.side === 'right' ? 'left' : 'right' }) },
    ]);

    paint();
    call('projectsGet').then((s) => { P.state = s; paint(); loadTrees(); }).catch((e) => { P.err = e.message; paint(); });
    let sig = '';
    let wasBusy = false;
    hub.on('state', () => {
      const st = hub.getState();
      const h = historyNow();
      const next = [st.root, st.busy, st.session, h.length, h[0] && h[0].id, h[0] && h[0].title].join('|');
      if (wasBusy && !st.busy) loadTrees();
      wasBusy = !!st.busy;
      if (next !== sig) { sig = next; paint(); }
    });
    hub.on('workspace:active', () => paint());
    win.setInterval(() => { if (!doc.hidden && !P.demo && cur().projects.length) loadTrees(); }, 30000);
  };

  return lib;
}));
