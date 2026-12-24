/* Jade Desktop: the Sessions view, pure part. Takes the rows the engine returns (sessions_overview) and groups them by project and
   workspace, with a filter and counts. No DOM: tested in Node. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else root.jadeSessionsView = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const FILTERS = ['all', 'running', 'open', 'unread'];

  const stateOf = (r) => (r.running ? 'running' : (r.live ? 'open' : (r.status === 'done' ? 'done' : (r.status || 'saved'))));

  function sanitize(rows) {
    return (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r.id === 'string').map((r) => ({
      id: r.id, title: String(r.title || 'Untitled').slice(0, 200), status: String(r.status || ''), project: String(r.project || '') || 'No project',
      root: String(r.root || ''), workspace: String(r.workspace || ''), time: String(r.time || ''), backend: String(r.backend || ''), turns: Number(r.turns) || 0,
      live: !!r.live, running: !!r.running, archived: !!r.archived, inbox: Number(r.inbox) || 0, tags: Array.isArray(r.tags) ? r.tags : [],
    }));
  }

  const keep = (r, f) => f === 'all' || (f === 'running' && r.running) || (f === 'open' && (r.live || r.running)) || (f === 'unread' && r.inbox > 0);

  /** [{ project, count, running, workspaces: [{ name, rows }] }]; projects with something running first, then by newest row. */
  function group(rows, opts) {
    const o = opts || {};
    const f = FILTERS.includes(o.filter) ? o.filter : 'all';
    const q = String(o.query || '').trim().toLowerCase();
    const list = sanitize(rows).filter((r) => (o.archived ? r.archived : !r.archived) && keep(r, f) && (!q || (r.title + ' ' + r.project + ' ' + r.workspace).toLowerCase().includes(q)));
    const byProject = new Map();
    list.forEach((r) => {
      const p = byProject.get(r.project) || { project: r.project, count: 0, running: 0, newest: '', ws: new Map() };
      p.count += 1;
      if (r.running) p.running += 1;
      if (r.time > p.newest) p.newest = r.time;
      const w = p.ws.get(r.workspace) || [];
      w.push(r);
      p.ws.set(r.workspace, w);
      byProject.set(r.project, p);
    });
    return [...byProject.values()]
      .sort((a, b) => (b.running - a.running) || (a.newest < b.newest ? 1 : -1))
      .map((p) => ({
        project: p.project, count: p.count, running: p.running,
        workspaces: [...p.ws.entries()].sort((a, b) => (a[0] === '' ? -1 : (b[0] === '' ? 1 : a[0].localeCompare(b[0])))).map(([name, rs]) => ({ name, rows: rs.sort((a, b) => (b.running - a.running) || (a.time < b.time ? 1 : -1)) })),
      }));
  }

  function counts(rows) {
    const l = sanitize(rows).filter((r) => !r.archived);
    return { all: l.length, running: l.filter((r) => r.running).length, open: l.filter((r) => r.live || r.running).length, unread: l.filter((r) => r.inbox > 0).length, archived: sanitize(rows).filter((r) => r.archived).length };
  }

  return { FILTERS, stateOf, sanitize, group, counts };
}));
