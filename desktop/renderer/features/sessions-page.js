/* Jade Desktop: the Sessions page. Every saved session across your projects and workspaces, grouped by project, with the ones
   that are running or open first. Per session: read a short summary, open it, leave it a message (it reads it before its next turn)
   or archive it. The same four actions are tools Jade can use itself, and those always ask you first. Nodes are built with textContent. */
(function () {
  'use strict';
  const V = window.jadeSessionsView;
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!V || !api) return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const toast = (t) => { if (hub.toast) hub.toast(t); };
  async function call(name, p) {
    const r = await api[name](p);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const S = { rows: [], filter: 'all', query: '', archived: false, open: new Set(), summaries: {}, err: '', timer: null, demo: null };
  let body = null;

  const ago = (iso) => {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    const d = (Date.now() - t) / 1000;
    if (d < 60) return 'now';
    if (d < 3600) return Math.round(d / 60) + ' min ago';
    if (d < 86400) return Math.round(d / 3600) + ' h ago';
    return Math.round(d / 86400) + ' d ago';
  };

  async function load() {
    if (S.demo) { S.rows = S.demo; return; }
    try { const r = await call('sessionsOverview', { archived: true }); S.rows = r.sessions || []; S.err = ''; } catch (e) { S.err = e.message; }
  }
  async function refresh() { await load(); if (hub.currentPage && hub.currentPage() === 'sessions') paint(); }

  function askMessage(r) {
    const dlg = el('dialog', 'sv-dialog');
    const f = el('form'); f.method = 'dialog';
    f.appendChild(el('h2', 'kn-title', 'Message to "' + r.title + '"'));
    f.appendChild(el('p', 'muted small', 'The session reads it before its next turn. It does not start a run.'));
    const ta = el('textarea', 'kn-ins'); ta.rows = 5; ta.maxLength = 4000; ta.setAttribute('aria-label', 'Message');
    f.appendChild(ta);
    const row = el('div', 'kn-actions');
    const c = el('button', 'btn btn-ghost', 'Cancel'); c.type = 'button';
    const s = el('button', 'btn btn-primary', 'Leave message'); s.type = 'submit';
    row.appendChild(c); row.appendChild(s); f.appendChild(row); dlg.appendChild(f); document.body.appendChild(dlg);
    c.addEventListener('click', () => dlg.close());
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!ta.value.trim()) return;
      try { if (!S.demo) await call('sessionMessage', { sessionId: r.id, text: ta.value }); toast('Message left. It will be read before the next turn.'); dlg.close(); refresh(); } catch (err) { toast(err.message); }
    });
    dlg.addEventListener('close', () => dlg.remove());
    dlg.showModal(); ta.focus();
  }

  async function summary(r) {
    if (S.open.has(r.id)) { S.open.delete(r.id); paint(); return; }
    S.open.add(r.id);
    if (!S.summaries[r.id]) {
      try { S.summaries[r.id] = S.demo ? { summary: r.title, first_prompt: '' } : await call('sessionSummary', { sessionId: r.id }); } catch (e) { S.summaries[r.id] = { summary: e.message, first_prompt: '' }; }
    }
    paint();
  }
  async function archive(r) {
    try { if (!S.demo) await call('sessionArchive', { sessionId: r.id, archived: !r.archived }); toast(r.archived ? 'Restored.' : 'Archived. It is hidden from the lists; the file stays.'); await refresh(); } catch (e) { toast(e.message); }
  }

  function rowEl(r) {
    const li = el('li', 'sv-row' + (r.running ? ' is-running' : ''));
    const main = el('div', 'sv-main');
    const st = V.stateOf(r);
    main.appendChild(el('span', 'sv-dot d-' + st)).title = st;
    const t = el('span', 'sv-text');
    t.appendChild(el('span', 'sv-title', r.title));
    t.appendChild(el('span', 'sv-meta muted small', [st, r.backend, r.turns + (r.turns === 1 ? ' message' : ' messages'), ago(r.time)].filter(Boolean).join(' \u00b7 ')));
    main.appendChild(t);
    if (r.inbox) main.appendChild(el('span', 'sv-badge', r.inbox + ' unread'));
    li.appendChild(main);
    const acts = el('span', 'sv-acts');
    const b = (txt, fn, label) => { const x = el('button', 'btn btn-ghost btn-sm', txt); x.type = 'button'; x.setAttribute('aria-label', label + ': ' + r.title); x.addEventListener('click', fn); return x; };
    acts.appendChild(b(S.open.has(r.id) ? 'Hide summary' : 'Summary', () => summary(r), 'Summary'));
    if (!r.archived) {
      acts.appendChild(b('Open', () => { if (S.demo) return; if (hub.closePage) hub.closePage(); if (hub.actions && hub.actions.openSession) hub.actions.openSession(r.id).catch((e) => toast(e.message)); }, 'Open'));
      if (!r.live) acts.appendChild(b('Message', () => askMessage(r), 'Message'));
    }
    if (!r.live) acts.appendChild(b(r.archived ? 'Restore' : 'Archive', () => archive(r), r.archived ? 'Restore' : 'Archive'));
    li.appendChild(acts);
    if (S.open.has(r.id)) {
      const s = S.summaries[r.id] || { summary: 'Loading\u2026' };
      const box = el('div', 'sv-summary');
      if (s.first_prompt) box.appendChild(el('p', 'small', 'Started with: ' + s.first_prompt));
      box.appendChild(el('pre', 'sv-pre', s.summary || '(no messages saved)'));
      li.appendChild(box);
    }
    return li;
  }

  function paint() {
    if (!body) return;
    body.textContent = '';
    const c = V.counts(S.rows);
    const bar = el('div', 'page-toolbar sv-bar');
    const seg = el('div', 'sv-seg'); seg.setAttribute('role', 'radiogroup'); seg.setAttribute('aria-label', 'Show');
    [['all', 'All'], ['running', 'Running'], ['open', 'Open'], ['unread', 'With messages']].forEach(([id, label]) => {
      const x = el('button', 'sv-chip', `${label} ${c[id]}`); x.type = 'button'; x.setAttribute('role', 'radio'); x.setAttribute('aria-checked', String(S.filter === id && !S.archived));
      x.addEventListener('click', () => { S.filter = id; S.archived = false; paint(); }); seg.appendChild(x);
    });
    const ar = el('button', 'sv-chip', `Archived ${c.archived}`); ar.type = 'button'; ar.setAttribute('role', 'radio'); ar.setAttribute('aria-checked', String(S.archived));
    ar.addEventListener('click', () => { S.archived = true; paint(); }); seg.appendChild(ar);
    bar.appendChild(seg);
    const q = el('input', 'sv-q'); q.type = 'search'; q.placeholder = 'Filter by title, project or workspace'; q.value = S.query; q.setAttribute('aria-label', 'Filter sessions');
    q.addEventListener('input', () => { S.query = q.value; const pos = q.selectionStart; paint(); const n = body.querySelector('.sv-q'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } });
    bar.appendChild(q);
    body.appendChild(bar);
    if (S.err) body.appendChild(el('p', 'sv-err', S.err));
    const groups = V.group(S.rows, { filter: S.filter, query: S.query, archived: S.archived });
    if (!groups.length) body.appendChild(el('p', 'muted sv-empty', S.archived ? 'No archived sessions.' : (S.filter === 'running' ? 'Nothing is running right now.' : 'No sessions match.')));
    groups.forEach((g) => {
      const sec = el('section', 'sv-group');
      const h = el('h3', 'sv-project');
      h.appendChild(el('span', '', g.project));
      h.appendChild(el('span', 'muted small', ` ${g.count} ${g.count === 1 ? 'session' : 'sessions'}` + (g.running ? ` \u00b7 ${g.running} running` : '')));
      sec.appendChild(h);
      g.workspaces.forEach((w) => {
        if (w.name) sec.appendChild(el('p', 'sv-ws', 'Workspace ' + w.name));
        const ul = el('ul', 'sv-list');
        w.rows.forEach((r) => ul.appendChild(rowEl(r)));
        sec.appendChild(ul);
      });
      body.appendChild(sec);
    });
  }

  async function renderPage() {
    body = hub.pageFrame('Sessions', 'Sessions', 'Every session across your projects and workspaces. Running and open ones come first. Jade can also list, read, message and archive them through tools, and asks you each time.');
    clearInterval(S.timer);
    await load();
    paint();
    S.timer = setInterval(() => { if (hub.currentPage && hub.currentPage() === 'sessions' && !document.hidden && !S.demo) refresh(); else if (hub.currentPage && hub.currentPage() !== 'sessions') clearInterval(S.timer); }, 5000);
  }
  hub.extraPages = hub.extraPages || {};
  hub.extraPages.sessions = renderPage;
  hub.sessionsView = { demo: (rows) => { S.demo = rows || null; S.open.clear(); }, state: S, refresh };
  (hub.paletteSources = hub.paletteSources || []).push(() => [{ label: 'Sessions: running and saved, across workspaces', group: 'App', hint: '', icon: 'sessions', run: () => hub.openPage('sessions') }]);
}());
