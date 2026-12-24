/* Jade Desktop: the Projects rail as plain data. `reduce` is the store (projects, groups, rail preferences) and throws a plain Error on
   any invalid action, so the main process can run the very same code to validate what the page asks for and to load the saved file.
   `rows` turns the store plus the worktrees the engine reported into the flat list the rail draws (filter, only-active, collapsed).
   No DOM here: it is tested without a window. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else root.jadeProjects = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const MAX_PROJECTS = 100;
  const MAX_GROUPS = 20;
  const COLORS = ['#9d9dff', '#6fb7e9', '#7fd1ae', '#f2c14e', '#ef8354', '#d77fa1', '#c3c3d9', '#ffffff'];
  const SIDES = ['left', 'right'];
  const DENSITY = ['compact', 'comfortable'];
  const ID = /^[pg]\d{1,5}$/;
  const SESSIONS_SHOWN = 4;

  const fail = (m) => { throw new Error(m); };
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

  function initial() { return { v: 1, groups: [], projects: [], seq: 0, rail: { side: 'right', collapsed: false, density: 'comfortable', onlyActive: false } }; }

  function name(v, what) {
    if (typeof v !== 'string') fail(`${what} must be text`);
    const s = v.trim();
    if (!s || s.length > 40 || /[\u0000-\u001f]/.test(s)) fail(`${what} must be 1 to 40 characters`);
    return s;
  }
  function folderPath(v) {
    if (typeof v !== 'string' || !v.trim() || v.length > 1024 || /[\u0000-\u001f]/.test(v)) fail('path must be a folder path');
    return v.trim();
  }
  const bool = (v, what) => { if (typeof v !== 'boolean') fail(`${what} must be true or false`); return v; };
  const pick = (v, list, what) => { if (!list.includes(v)) fail(`${what} is not allowed`); return v; };
  const idOf = (s, id, kind) => {
    if (typeof id !== 'string' || !ID.test(id)) fail('bad id');
    if (kind && id[0] !== kind) fail('wrong kind of id');
    const list = id[0] === 'p' ? s.projects : s.groups;
    if (!list.some((x) => x.id === id)) fail('that item no longer exists');
    return id;
  };
  const groupOf = (s, g) => { if (g === '' || g === undefined || g === null) return ''; idOf(s, g, 'g'); return g; };

  /** The one reducer. Returns a new state, or throws an Error with a message fit for the user. */
  function reduce(state, a) {
    if (!a || typeof a !== 'object' || typeof a.type !== 'string') fail('bad action');
    const s = state;
    switch (a.type) {
      case 'addProject': {
        const path = folderPath(a.path);
        if (s.projects.some((p) => norm(p.path) === norm(path))) fail('That folder is already in the list.');
        if (s.projects.length >= MAX_PROJECTS) fail(`You can keep up to ${MAX_PROJECTS} projects.`);
        const base = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
        const proj = { id: 'p' + (s.seq + 1), path, name: a.name !== undefined ? name(a.name, 'name') : base.slice(0, 40), group: groupOf(s, a.group), color: COLORS[s.projects.length % COLORS.length], collapsed: false };
        return { ...s, seq: s.seq + 1, projects: [...s.projects, proj] };
      }
      case 'removeProject': { const id = idOf(s, a.id, 'p'); return { ...s, projects: s.projects.filter((p) => p.id !== id) }; }
      case 'setProject': {
        const id = idOf(s, a.id, 'p');
        return { ...s, projects: s.projects.map((p) => (p.id !== id ? p : {
          ...p, ...(a.name !== undefined ? { name: name(a.name, 'name') } : {}), ...(a.color !== undefined ? { color: pick(a.color, COLORS, 'color') } : {}), ...(a.group !== undefined ? { group: groupOf(s, a.group) } : {}) })) };
      }
      case 'moveProject': { // before: '' = to the end of the group; otherwise just before that project (and into its group)
        const id = idOf(s, a.id, 'p');
        const me = s.projects.find((p) => p.id === id);
        const rest = s.projects.filter((p) => p.id !== id);
        if (a.before) {
          const b = idOf(s, a.before, 'p');
          if (b === id) return s;
          const at = rest.findIndex((p) => p.id === b);
          const moved = { ...me, group: rest[at].group };
          return { ...s, projects: [...rest.slice(0, at), moved, ...rest.slice(at)] };
        }
        const g = groupOf(s, a.group);
        const moved = { ...me, group: g };
        let last = -1;
        rest.forEach((p, i) => { if (p.group === g) last = i; });
        const at = last < 0 ? rest.length : last + 1;
        return { ...s, projects: [...rest.slice(0, at), moved, ...rest.slice(at)] };
      }
      case 'addGroup': {
        const n = name(a.name, 'name');
        if (s.groups.length >= MAX_GROUPS) fail(`You can keep up to ${MAX_GROUPS} groups.`);
        if (s.groups.some((g) => g.name.toLowerCase() === n.toLowerCase())) fail('A group with that name exists.');
        return { ...s, seq: s.seq + 1, groups: [...s.groups, { id: 'g' + (s.seq + 1), name: n, collapsed: false }] };
      }
      case 'renameGroup': {
        const id = idOf(s, a.id, 'g'); const n = name(a.name, 'name');
        if (s.groups.some((g) => g.id !== id && g.name.toLowerCase() === n.toLowerCase())) fail('A group with that name exists.');
        return { ...s, groups: s.groups.map((g) => (g.id === id ? { ...g, name: n } : g)) };
      }
      case 'removeGroup': { // its projects stay, ungrouped
        const id = idOf(s, a.id, 'g');
        return { ...s, groups: s.groups.filter((g) => g.id !== id), projects: s.projects.map((p) => (p.group === id ? { ...p, group: '' } : p)) };
      }
      case 'moveGroup': {
        const id = idOf(s, a.id, 'g');
        const me = s.groups.find((g) => g.id === id);
        const rest = s.groups.filter((g) => g.id !== id);
        const at = a.before ? rest.findIndex((g) => g.id === idOf(s, a.before, 'g')) : rest.length;
        return { ...s, groups: [...rest.slice(0, at), me, ...rest.slice(at)] };
      }
      case 'collapse': {
        const id = idOf(s, a.id); const c = bool(a.collapsed, 'collapsed');
        return id[0] === 'p' ? { ...s, projects: s.projects.map((p) => (p.id === id ? { ...p, collapsed: c } : p)) } : { ...s, groups: s.groups.map((g) => (g.id === id ? { ...g, collapsed: c } : g)) };
      }
      case 'rail': {
        const r = { ...s.rail };
        if (a.side !== undefined) r.side = pick(a.side, SIDES, 'side');
        if (a.collapsed !== undefined) r.collapsed = bool(a.collapsed, 'collapsed');
        if (a.density !== undefined) r.density = pick(a.density, DENSITY, 'density');
        if (a.onlyActive !== undefined) r.onlyActive = bool(a.onlyActive, 'onlyActive');
        return { ...s, rail: r };
      }
      default: return fail('unknown action');
    }
  }

  /** Read a saved store. Anything invalid is dropped item by item; the result is always a valid store. */
  function sanitize(raw) {
    let s = initial();
    if (!raw || typeof raw !== 'object') return s;
    const keep = (a) => { try { s = reduce(s, a); return true; } catch { return false; } };
    if (raw.rail && typeof raw.rail === 'object') {
      ['side', 'collapsed', 'density', 'onlyActive'].forEach((k) => { if (raw.rail[k] !== undefined) keep({ type: 'rail', [k]: raw.rail[k] }); });
    }
    const gmap = {};
    (Array.isArray(raw.groups) ? raw.groups : []).forEach((g) => {
      if (g && typeof g === 'object' && keep({ type: 'addGroup', name: g.name })) { gmap[g.id] = s.groups[s.groups.length - 1].id; if (g.collapsed === true) keep({ type: 'collapse', id: gmap[g.id], collapsed: true }); }
    });
    (Array.isArray(raw.projects) ? raw.projects : []).forEach((p) => {
      if (!p || typeof p !== 'object') return;
      if (keep({ type: 'addProject', path: p.path, name: p.name, group: gmap[p.group] || '' })) {
        const id = s.projects[s.projects.length - 1].id;
        if (COLORS.includes(p.color)) keep({ type: 'setProject', id, color: p.color });
        if (p.collapsed === true) keep({ type: 'collapse', id, collapsed: true });
      }
    });
    return s;
  }

  /** dot status of one worktree row: waiting / running (the open chat is there) / review / done / idle. `live` = { path, busy, waiting }. */
  function wtStatus(w, live) {
    if (live && live.path && norm(live.path) === norm(w.path)) { if (live.waiting) return 'waiting'; if (live.busy) return 'running'; }
    if (w.missing) return 'idle';
    if (w.changed > 0 || (!w.main && w.ahead > 0)) return 'review';
    return !w.main && w.mergedAt ? 'done' : 'idle';
  }
  const ACTIVE = new Set(['waiting', 'running', 'review']);

  /** The flat list the rail draws. data = { trees: {path: tree}, history: [...], live, filter, onlyActive }. */
  function rows(state, data) {
    const out = [];
    const f = String((data && data.filter) || '').trim().toLowerCase();
    const only = !!(data && data.onlyActive);
    const trees = (data && data.trees) || {};
    const hist = (data && data.history) || [];
    const live = data && data.live;
    const hit = (...xs) => !f || xs.some((x) => String(x || '').toLowerCase().includes(f));
    const sections = [{ group: null, projects: state.projects.filter((p) => !p.group) }].concat(state.groups.map((g) => ({ group: g, projects: state.projects.filter((p) => p.group === g.id) })));
    sections.forEach((sec) => {
      const body = [];
      sec.projects.forEach((p) => {
        const tree = trees[p.path];
        const wts = (tree && tree.worktrees) || [];
        const wrows = [];
        wts.forEach((w) => {
          const st = wtStatus(w, live);
          const sess = hist.filter((h) => h.root && norm(h.root) === norm(w.path));
          const wHit = hit(p.name, w.name, w.branch) || sess.some((h) => hit(h.title));
          if (!wHit || (only && !ACTIVE.has(st))) return;
          wrows.push({ kind: 'worktree', id: 'w:' + w.path, depth: 2, project: p.id, wt: w, status: st, label: w.name });
          {
            const shown = sess.filter((h) => hit(h.title, p.name, w.name, w.branch)).slice(0, data && data.expanded && data.expanded.has(w.path) ? 200 : SESSIONS_SHOWN);
            shown.forEach((h) => wrows.push({ kind: 'session', id: 's:' + h.id, depth: 3, project: p.id, wt: w, session: h, label: h.title || 'Untitled' }));
            const more = sess.length - shown.length;
            if (more > 0) wrows.push({ kind: 'more', id: 'm:' + w.path, depth: 3, project: p.id, wt: w, label: `${more} more chat${more === 1 ? '' : 's'}` });
          }
        });
        const waiting = wts.filter((w) => wtStatus(w, live) === 'waiting').length;
        const pHit = hit(p.name);
        if (f && !pHit && !wrows.length) return;
        if (only && !wrows.length) return;
        body.push({ kind: 'project', id: p.id, depth: 1, project: p.id, p, waiting, tree, label: p.name });
        if (!p.collapsed) wrows.forEach((r) => body.push(r));
        else if (waiting) body[body.length - 1].collapsedWaiting = true;
      });
      if (sec.group) {
        if (f && !body.length && !hit(sec.group.name)) return;
        if (only && !body.length) return;
        out.push({ kind: 'group', id: sec.group.id, depth: 0, g: sec.group, label: sec.group.name, count: sec.projects.length, waiting: body.reduce((n, r) => n + (r.kind === 'project' ? r.waiting : 0), 0) });
        if (!sec.group.collapsed) body.forEach((r) => out.push(r));
      } else body.forEach((r) => out.push(r));
    });
    return out;
  }

  return { initial, reduce, sanitize, rows, wtStatus, norm, COLORS, MAX_PROJECTS, MAX_GROUPS, ACTIVE };
}));
