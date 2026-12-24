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
  const ago = (sec, now, lang) => C.relTime(sec, now, lang);
  const AGENTS = { claude: 'Claude', codex: 'Codex', kiro: 'Kiro', jade: 'Jade' };
  const agentOf = (b) => { const k = String(b || '').toLowerCase().split(/[^a-z]/)[0]; return AGENTS[k] ? k : 'jade'; };
  /** Hint under a project: "Ocultando 2 worktrees descobertas" (pt) / "Hiding 2 discovered worktrees" (en). */
  const hintText = (n, lang) => (/^pt/i.test(lang || '')
    ? `Ocultando ${n} worktree${n === 1 ? '' : 's'} descoberta${n === 1 ? '' : 's'}`
    : `Hiding ${n} discovered worktree${n === 1 ? '' : 's'}`);
  const pillText = (n, lang) => (/^pt/i.test(lang || '') ? `${n} worktree${n === 1 ? '' : 's'} ocultas` : `${n} hidden worktree${n === 1 ? '' : 's'}`);
  // 16px line icons, one entry per icon: [tag, attributes]. Drawn with createElementNS, so no markup string is ever parsed.
  const ICONS = {
    branch: [['circle', { cx: 4.5, cy: 3.5, r: 1.6 }], ['circle', { cx: 4.5, cy: 12.5, r: 1.6 }], ['circle', { cx: 11.5, cy: 5.5, r: 1.6 }], ['path', { d: 'M4.5 5.1v5.8M11.5 7.1c0 3-7 1.6-7 3.8' }]],
    home: [['path', { d: 'M2.5 7.5 8 2.8l5.5 4.7M4 6.8v6.2h8V6.8M6.8 13V9.5h2.4V13' }]],
    folder: [['path', { d: 'M1.8 4.6c0-.6.4-1 1-1h3l1.5 1.6h5c.6 0 1 .4 1 1v5.6c0 .6-.4 1-1 1H2.8c-.6 0-1-.4-1-1z' }]],
    chevron: [['path', { d: 'm6 3.5 4.5 4.5L6 12.5' }]],
    dots: [['circle', { cx: 3.5, cy: 8, r: 0.9 }], ['circle', { cx: 8, cy: 8, r: 0.9 }], ['circle', { cx: 12.5, cy: 8, r: 0.9 }]],
    plus: [['path', { d: 'M8 3v10M3 8h10' }]],
    check: [['path', { d: 'm3.5 8.5 3 3 6-7' }]],
    x: [['path', { d: 'm4 4 8 8M12 4l-8 8' }]],
    gear: [['circle', { cx: 8, cy: 8, r: 2.2 }], ['path', { d: 'M8 1.8v1.9M8 12.3v1.9M1.8 8h1.9M12.3 8h1.9M3.6 3.6l1.3 1.3M11.1 11.1l1.3 1.3M12.4 3.6l-1.3 1.3M4.9 11.1l-1.3 1.3' }]],
    help: [['circle', { cx: 8, cy: 8, r: 6 }], ['path', { d: 'M6.3 6.2a1.8 1.8 0 1 1 2.6 1.6c-.6.4-.9.8-.9 1.5M8 11.4v.1' }]],
    refresh: [['path', { d: 'M13 5.5A5.2 5.2 0 0 0 3.4 6M3 2.8V6h3.2M3 10.5A5.2 5.2 0 0 0 12.6 10M13 13.2V10H9.8' }]],
    layout: [['rect', { x: 2.5, y: 3, width: 11, height: 10, rx: 1.5 }], ['path', { d: 'M2.5 6.5h11M2.5 9.8h11' }]],
    // the four agents: small original marks, not the vendors' logos
    claude: [['path', { d: 'M8 2v12M2 8h12M3.8 3.8l8.4 8.4M12.2 3.8l-8.4 8.4' }]],
    codex: [['path', { d: 'M8 1.8 13.4 5v6L8 14.2 2.6 11V5z' }], ['path', { d: 'm6 6.6 1.8 1.4L6 9.4M8.8 9.6h1.7' }]],
    kiro: [['path', { d: 'M3.5 13.5V7a4.5 4.5 0 0 1 9 0v6.5l-1.8-1.3-1.4 1.3-1.3-1.3-1.3 1.3-1.4-1.3z' }], ['path', { d: 'M6.4 7v1.2M9.6 7v1.2' }]],
    jade: [['path', { d: 'M8 1.8 13.5 8 8 14.2 2.5 8z' }], ['path', { d: 'M8 5.2 10.4 8 8 10.8 5.6 8z' }]],
  };
  /** "2 up 1 down" as arrows: ahead and behind its base. Empty when both are 0. */
  const aheadBehind = (w) => [w.ahead ? '\u2191' + w.ahead : '', w.behind ? '\u2193' + w.behind : ''].filter(Boolean).join(' ');
  const railWidth = (rail) => (rail.collapsed ? 40 : (rail.density === 'compact' ? 264 : 320));

  const lib = { ago, aheadBehind, railWidth, STATUS_TEXT, agentOf, hintText, pillText, ICONS };

  lib.mount = function mount(win, doc) {
    const api = win.jade;
    const hub = win.jadeApp = win.jadeApp || {};
    const app = doc.getElementById('app');
    if (!app) return;
    const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
    const toast = (t) => { if (hub.toast) hub.toast(t); };
    const lang = () => (P.demo && P.demo.lang) || (win.navigator && win.navigator.language) || doc.documentElement.lang || 'en';
    const NS = 'http://www.w3.org/2000/svg';
    const ico = (name, cls) => {
      const s = doc.createElementNS(NS, 'svg');
      s.setAttribute('viewBox', '0 0 16 16'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'pr-ico' + (cls ? ' ' + cls : ''));
      (ICONS[name] || []).forEach(([tag, at]) => { const n = doc.createElementNS(NS, tag); Object.keys(at).forEach((k) => n.setAttribute(k, String(at[k]))); s.appendChild(n); });
      return s;
    };
    async function call(name, p) {
      const r = await api[name](p);
      if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
      return r.value;
    }
    const P = { state: C.initial(), trees: {}, filter: '', focus: '', expanded: new Set(), asked: new Set(), asking: false, demo: null, rows: [], loaded: false, err: '' };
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
    const foot = el('div', 'pr-foot');
    rail.appendChild(strip); rail.appendChild(head); rail.appendChild(filter); rail.appendChild(list); rail.appendChild(foot);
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
        .catch((e) => { P.err = e.message; }).then(() => { loading = null; P.loaded = true; paint(); offerConversion(); });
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
    // A workspace folder is a folder that is not a repository but holds some: it becomes a group (named after the folder) with one
    // project per repository. A repository, or a folder with none, is added as one project as before.
    const scanFolder = (p, depth) => call('projectsScan', { root: p, depth });
    const repoWord = (n) => n + ' repositor' + (n === 1 ? 'y' : 'ies');
    /** Confirm which repositories to add. Resolves { repos, depth } or null when cancelled. */
    async function pickRepos(root, found, depth, o) {
      const ask = hub.workspaces && hub.workspaces.ask;
      if (o.yes || !ask) return { repos: found.repos, depth };
      const fields = found.repos.map((r, i) => ({ id: 'r' + i, type: 'check', cls: 'ws-repo', value: true,
        label: r.name + (r.branch ? ' (' + r.branch + ')' : '') + (r.isWorktree ? ' - worktree' : '') }));
      if (depth === 1) fields.push({ id: 'deeper', type: 'check', value: false, label: 'Also look inside sub-folders (depth 2)' });
      const r = await ask({ title: 'Add workspace folder', lead: root, ok: 'Add workspace', fields,
        notes: [{ text: repoWord(found.repos.length) + ' found. Each one becomes a project under this folder. Your files are not touched.' }].concat(found.truncated ? [{ text: 'The list stops at ' + found.repos.length + ' repositories.' }] : []) });
      if (!r) return null;
      if (r.deeper) { const deep = await scanFolder(root, 2); return pickRepos(root, deep, 2, o); }
      const repos = found.repos.filter((x, i) => r['r' + i]);
      return repos.length ? { repos, depth } : null;
    }
    async function addWorkspaceFolder(p, found, o) {
      const pick = await pickRepos(p, found, 1, o);
      if (!pick) return null;
      const s = await dispatch({ type: 'addWorkspace', root: p, depth: pick.depth, repos: pick.repos });
      if (s) loadTrees();
      return s;
    }
    async function addFolder(p, o) {
      o = o || {};
      if (!o.plain) {
        const found = await scanFolder(p, 1).catch(() => null); // no engine, or an unreadable folder: add it as one project, as before
        if (found && !found.isRepo && found.repos.length) return addWorkspaceFolder(p, found, o);
      }
      const s = await dispatch({ type: 'addProject', path: p }); if (s) loadTrees(); return s;
    }
    async function pickAndAdd(o) {
      const f = await call('pickFolder').catch((e) => { toast(e.message); return null; });
      if (f) addFolder(f, o);
    }
    const addProject = () => pickAndAdd({ plain: true });
    const addWorkspaceFlow = () => pickAndAdd({});
    async function rescanWorkspace(g) {
      if (P.demo) return;
      try {
        const found = await scanFolder(g.root, g.depth === 2 ? 2 : 1);
        if (found.isRepo) { toast('That folder is now a repository.'); return; }
        const before = cur().projects.filter((x) => x.group === g.id);
        const s = await dispatch({ type: 'rescanWorkspace', id: g.id, repos: found.repos });
        if (!s) return;
        const after = s.projects.filter((x) => x.group === g.id);
        const added = after.filter((x) => !before.some((b) => b.id === x.id)).length;
        const gone = after.filter((x) => x.missing).length;
        toast(added || gone ? (added ? 'Added ' + repoWord(added) + '. ' : '') + (gone ? gone + ' no longer in the folder.' : '') : 'Nothing changed in ' + g.name + '.');
        loadTrees();
      } catch (e) { toast(e.message); }
    }
    async function removeWorkspace(g) {
      const ask = hub.workspaces && hub.workspaces.ask;
      const ok = ask ? await ask({ title: 'Remove ' + g.name + ' from the list?', lead: 'The workspace and its repositories leave the list. Your files, branches and worktrees are not touched.', ok: 'Remove from list', fields: [] }) : null;
      if (ok) dispatch({ type: 'removeWorkspace', id: g.id });
    }
    async function chatAtRoot(g) {
      if (P.demo) { toast('Demo data: nothing to open.'); return; }
      if (hub.closePage && hub.currentPage && hub.currentPage() !== 'chat') hub.closePage();
      if (hub.actions && hub.actions.newChatIn) await hub.actions.newChatIn(g.root); // the session root is the workspace folder, so the agent sees every repository
    }
    async function worktreeEverywhere(g) { if (hub.workspaces) { await hub.workspaces.create(g.root); loadTrees(); if (hub.workspaces.refresh) hub.workspaces.refresh(); } }
    /** Saved projects that are a parent folder of repositories: offer to turn each into a workspace folder, once per start. */
    async function offerConversion() {
      const ask = hub.workspaces && hub.workspaces.ask;
      if (P.demo || P.asking || !ask) return;
      const p = C.convertible(P.state, P.trees).find((x) => !P.asked.has(x.id));
      if (!p) return;
      P.asking = true; P.asked.add(p.id);
      try {
        const r = await ask({ title: 'Turn ' + p.name + ' into a workspace folder?', lead: p.path, ok: 'Scan and convert',
          notes: [{ text: 'This folder is not a repository but holds some. As a workspace folder it shows each repository on its own, with its worktrees and chats. Cancel keeps it as one project.' }], fields: [] });
        if (r) await addFolder(p.path, {}); else await dispatch({ type: 'setProject', id: p.id, plain: true });
      } finally { P.asking = false; }
      offerConversion();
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
      ...((treesNow()[p.path] || {}).multi ? [{ label: 'Scan as a workspace folder', run: () => addFolder(p.path, {}) }] : []),
      ...((n) => (n ? [{ label: (p.showHidden ? 'Hide' : 'Show') + ' discovered worktrees (' + n + ')', run: () => dispatch({ type: 'hidden', id: p.id, open: !p.showHidden }) }] : []))(C.hiddenOf(treesNow()[p.path]).length),
      ...(hub.projectMenu || []).map((f) => f(p)).filter(Boolean), // features/knowledge.js adds "Project settings"
      { label: 'Reveal in folder', run: () => call('projectReveal', { path: p.path }).catch((e) => toast(e.message)) }, '-', { label: 'Remove from list', danger: true, run: () => removeProject(p) },
    ];
    const groupMenu = (g) => (g.root ? [
      { label: 'Rescan folder', run: () => rescanWorkspace(g) }, { label: 'Rename (F2)', run: () => renameGroup(g) },
      { label: 'Reveal in folder', run: () => call('projectReveal', { path: g.root }).catch((e) => toast(e.message)) }, '-',
      { label: 'Remove workspace from list', danger: true, run: () => removeWorkspace(g) }]
      : [{ label: 'Rename group (F2)', run: () => renameGroup(g) }, { label: 'Delete group', danger: true, run: () => removeGroup(g) }]);
    const groupPlus = (g) => [{ label: 'New chat at the workspace root', run: () => chatAtRoot(g) }, { label: 'New worktree in every repository', run: () => worktreeEverywhere(g) }];

    // -- drawing -----------------------------------------------------------------------------------------------------------------
    // `glyph` is a text glyph or the name of an icon in ICONS
    const iconBtn = (glyph, label, fn, cls) => {
      const b = el('button', 'pr-btn' + (cls ? ' ' + cls : '')); b.type = 'button'; b.title = label; b.setAttribute('aria-label', label);
      if (ICONS[glyph]) b.appendChild(ico(glyph)); else b.textContent = glyph;
      b.addEventListener('click', (e) => { e.stopPropagation(); fn(e); }); return b;
    };
    function paintFoot() {
      const r = cur().rail;
      foot.textContent = '';
      foot.appendChild(iconBtn('gear', 'Settings', () => { if (hub.openPage) hub.openPage('settings'); }));
      foot.appendChild(iconBtn('help', 'Keyboard shortcuts and help', () => { if (hub.openPage) hub.openPage('shortcuts'); }));
      foot.appendChild(el('span', 'pr-grow'));
      foot.appendChild(iconBtn('refresh', 'Refresh projects and worktrees', () => { if (P.demo) return; loadTrees(); }));
      const dens = iconBtn('layout', r.density === 'compact' ? 'Comfortable density' : 'Compact density', () => dispatch({ type: 'rail', density: r.density === 'compact' ? 'comfortable' : 'compact' }), r.density === 'compact' ? 'on' : '');
      dens.setAttribute('aria-pressed', String(r.density === 'compact')); foot.appendChild(dens);
    }
    function paintHead() {
      const r = cur().rail;
      head.textContent = '';
      head.appendChild(el('span', 'pr-title', 'Projects'));
      const acts = el('span', 'pr-acts');
      acts.appendChild(iconBtn('+', 'Add a project or a workspace folder (or drop a folder here)', (e) => showMenu(e.currentTarget, [
        { label: 'Add workspace folder\u2026', run: addWorkspaceFlow }, { label: 'Add project folder\u2026', run: addProject }]), 'pr-add'));
      acts.appendChild(iconBtn('\u25a4', 'New group', newGroup));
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
        b.classList.toggle('closed', !open);
        b.appendChild(ico(r.ws ? 'folder' : 'branch', 'pr-gico' + (r.ws ? ' pr-wsico' : '')));
        const gn = el('span', 'pr-gname', r.label); if (r.ws) gn.title = r.g.root; b.appendChild(gn);
        const cnt = el('span', 'pr-count', r.count); if (r.ws) cnt.title = repoWord(r.count); b.appendChild(cnt);
        if (r.waiting) { const w = el('span', 'pr-badge', r.waiting); w.title = r.waiting + ' waiting on you'; b.appendChild(w); }
        const hov = el('span', 'pr-hov');
        hov.appendChild(iconBtn('dots', r.ws ? 'Workspace menu' : 'Group menu', (e) => showMenu(e.currentTarget, groupMenu(r.g))));
        if (r.ws) hov.appendChild(iconBtn('plus', 'New chat or worktree in ' + r.label, (e) => showMenu(e.currentTarget, groupPlus(r.g)), 'pr-plus'));
        hov.appendChild(iconBtn('chevron', open ? 'Collapse the group ' + r.label : 'Expand the group ' + r.label, () => r.act(), 'pr-chev'));
        b.appendChild(hov);
        r.act = () => dispatch({ type: 'collapse', id: r.g.id, collapsed: open });
        r.rename = () => renameGroup(r.g);
        b.draggable = true;
      } else if (r.kind === 'project') {
        const open = !r.p.collapsed;
        b.setAttribute('aria-expanded', String(open));
        b.classList.toggle('closed', !open);
        const chip = el('span', 'pr-chip'); chip.style.background = C.badgeColor(r.p);
        const icon = r.tree && typeof r.tree.icon === 'string' && /^data:image\/(png|x-icon|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(r.tree.icon) ? r.tree.icon : '';
        if (icon) { chip.classList.add('img'); const im = doc.createElement('img'); im.alt = ''; im.src = icon; im.draggable = false; chip.appendChild(im); } else chip.textContent = C.badgeLetter(r.p.name);
        b.appendChild(chip);
        const nm = el('span', 'pr-pname', r.label); nm.title = r.p.path; b.appendChild(nm);
        if (r.missing) { li.classList.add('missing'); const ms = el('span', 'pr-missing', 'missing'); ms.title = 'This folder is no longer in the workspace folder. Rescan, or remove it from the list.'; b.appendChild(ms); }
        if (r.waiting) { const w = el('span', 'pr-badge', r.waiting); w.title = r.waiting + ' waiting on you'; b.appendChild(w); }
        if (r.many) {
          const pill = el('button', 'pr-pill' + (r.p.showHidden ? ' on' : ''), pillText(r.hidden, lang())); pill.type = 'button';
          pill.setAttribute('aria-pressed', String(!!r.p.showHidden)); pill.title = r.p.showHidden ? 'Hide the discovered worktrees' : 'Show the discovered worktrees';
          pill.addEventListener('click', (e) => { e.stopPropagation(); dispatch({ type: 'hidden', id: r.p.id, open: !r.p.showHidden }); });
          b.appendChild(pill);
        }
        (hub.railBadges || []).forEach((fn) => { try { fn(r.p, b); } catch (e) { /* a badge must not break the rail */ } }); // environment state (features/envs-live.js)
        const hov = el('span', 'pr-hov');
        hov.appendChild(iconBtn('chevron', open ? 'Collapse ' + r.p.name : 'Expand ' + r.p.name, () => r.act(), 'pr-chev'));
        hov.appendChild(iconBtn('dots', 'Project menu', (e) => showMenu(e.currentTarget, projMenu(r.p))));
        hov.appendChild(iconBtn('plus', 'New workspace in ' + r.p.name + ' (worktree, branch and chat)', () => newWorkspace(r.p), 'pr-plus'));
        b.appendChild(hov);
        r.act = () => dispatch({ type: 'collapse', id: r.p.id, collapsed: open });
        r.rename = () => editProject(r.p);
        b.draggable = true;
        if (r.tree && r.tree.error && !P.demo) li.title = r.tree.error;
      } else if (r.kind === 'worktree') {
        const w = r.wt;
        const live = liveInfo();
        if (C.norm(live.path) === C.norm(w.path)) b.classList.add('current');
        if (r.stale) b.classList.add('stale');
        const bi = ico('branch', 'pr-bico s-' + r.status); bi.setAttribute('role', 'img'); bi.removeAttribute('aria-hidden'); bi.setAttribute('aria-label', STATUS_TEXT[r.status]);
        b.appendChild(bi);
        const label = C.wtLabel(w);
        const nm = el('span', 'pr-wname', label); nm.title = [label, w.branch && w.branch !== label ? w.branch : '', w.changed ? `${w.changed} changed` : '', aheadBehind(w), STATUS_TEXT[r.status]].filter(Boolean).join(' \u00b7 ');
        b.appendChild(nm);
        if (w.main) { const h = ico('home', 'pr-home'); h.setAttribute('role', 'img'); h.removeAttribute('aria-hidden'); h.setAttribute('aria-label', 'Main checkout'); b.appendChild(h); }
        if (w.ahead > 0) { const ab = el('span', 'pr-ahead'); ab.appendChild(ico('branch')); ab.appendChild(el('span', '', w.ahead)); ab.title = w.ahead + ' commit' + (w.ahead === 1 ? '' : 's') + ' ahead of ' + (w.base || 'base'); b.appendChild(ab); }
        const tm = ago(w.last, undefined, lang());
        if (tm) b.appendChild(el('span', 'pr-time', tm));
        const hov = el('span', 'pr-hov');
        hov.appendChild(iconBtn('dots', 'Worktree menu', (e) => showMenu(e.currentTarget, wtMenu(w))));
        b.appendChild(hov);
        r.act = () => openWt(w);
        b.setAttribute('aria-label', `${label}, ${w.branch}, ${STATUS_TEXT[r.status]}, ${w.changed} changed files${w.main ? ', main checkout' : ''}${w.ahead > 0 ? ', ' + w.ahead + ' ahead' : ''}`);
      } else if (r.kind === 'hint') {
        li.classList.add('k-hint');
        b.classList.add('pr-hint-row');
        b.setAttribute('aria-expanded', String(r.open));
        const ch = ico('chevron', 'pr-hchev' + (r.open ? ' open' : ''));
        const txt = el('span', 'pr-htext', r.open ? (/^pt/i.test(lang()) ? `Mostrando ${r.hidden} worktree${r.hidden === 1 ? '' : 's'} descoberta${r.hidden === 1 ? '' : 's'}` : `Showing ${r.hidden} discovered worktree${r.hidden === 1 ? '' : 's'}`) : hintText(r.hidden, lang()));
        b.appendChild(txt); b.appendChild(ch);
        const x = iconBtn('x', 'Dismiss this hint', () => dispatch({ type: 'hidden', id: r.p.id, dismissed: true, open: false }), 'pr-hx');
        if (!r.open) b.appendChild(x);
        r.act = () => dispatch({ type: 'hidden', id: r.p.id, open: !r.open });
        b.setAttribute('aria-label', txt.textContent + (r.open ? ' (press Enter to hide them)' : ' (press Enter to show them)'));
      } else if (r.kind === 'session') {
        const h = r.session;
        const ag = agentOf(h.backend);
        const mark = ico(h.live ? 'dots' : 'check', 'pr-smark' + (h.live ? ' live' : '')); b.appendChild(mark);
        const ai = ico(ag, 'pr-agent a-' + ag); ai.setAttribute('role', 'img'); ai.removeAttribute('aria-hidden'); ai.setAttribute('aria-label', AGENTS[ag]); b.appendChild(ai);
        const t = el('span', 'pr-sess'); t.appendChild(doc.createTextNode(r.label)); t.appendChild(el('span', 'pr-sagent', ' - ' + AGENTS[ag])); b.appendChild(t);
        if (h.model) b.appendChild(el('span', 'pr-chipm', h.model)).title = h.model;
        const tm = ago(C.toSec(h.time), undefined, lang());
        if (tm) b.appendChild(el('span', 'pr-time', tm));
        b.setAttribute('aria-label', `${r.label}, ${AGENTS[ag]}${h.model ? ', ' + h.model : ''}${h.live ? ', open' : ''}`);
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
      paintFoot();
      const rs = C.rows(cur(), { trees: treesNow(), history: historyNow(), live: liveInfo(), filter: P.filter, onlyActive: cur().rail.onlyActive, expanded: P.expanded });
      P.rows = rs;
      if (!rs.some((r) => r.id === P.focus)) P.focus = rs.length ? rs[0].id : '';
      const had = doc.activeElement && rail.contains(doc.activeElement) && doc.activeElement.dataset ? doc.activeElement.dataset.rid : null;
      list.textContent = '';
      if (!cur().projects.length) {
        const e = el('li', 'pr-empty');
        e.appendChild(el('p', '', 'Add the folders you work in. Each project shows its worktrees, their status and their chats.'));
        e.appendChild(el('p', 'pr-hint', 'Choose a folder, or drag one here.'));
        const b = el('button', 'btn btn-primary btn-sm', 'Add project'); b.type = 'button'; b.addEventListener('click', addWorkspaceFlow); e.appendChild(b);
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
      settingRows, state: () => cur(), rows: () => P.rows, refresh: loadTrees, add: addFolder, rescan: rescanWorkspace, toggle: () => dispatch({ type: 'rail', collapsed: !cur().rail.collapsed }),
      demo: (d) => { P.demo = d || null; P.focus = ''; paint(); }, repaint: paint,
    };
    (hub.paletteSources = hub.paletteSources || []).push(() => [
      { label: 'Add workspace folder\u2026', group: 'Projects', hint: '', run: addWorkspaceFlow },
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
