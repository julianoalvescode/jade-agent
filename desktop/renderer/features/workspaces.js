/* Jade Desktop: workspaces. A workspace is one task on its own git worktree and branch, so several tasks can run side by side without
   touching your checkout. "New workspace" makes the worktree (the engine puts it under the Jade config folder) and opens a new chat
   whose project folder is that worktree. The sidebar group and the Workspaces page list every workspace across projects with its
   branch, status, last activity and changed files, and offer Open, Merge into base (a real `git merge --no-ff`, after a check and a
   confirm), Open PR (pushes the branch, then `gh pr create`), Archive (removes the worktree, keeps the branch) and Delete branch.
   A parent folder that holds several repositories is one project: a workspace there has one worktree per repository, the chat root is
   the parent, and the Changes tab shows every repository's status. The git work is in the engine (workspace_*, repos_status); this
   file draws and asks. Every node is built with textContent, never HTML. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  if (typeof document !== 'undefined' && root.jade) lib.mount(root, document);
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const STATUS = {
    running: { text: 'running', cls: 'st-ok' },
    waiting: { text: 'waiting on you', cls: 'st-blocked' },
    review: { text: 'to review', cls: 'st-warn' },
    done: { text: 'done', cls: 'st-pass' },
    new: { text: 'new', cls: 'st-idle' },
    archived: { text: 'archived', cls: 'st-idle' },
  };
  const ORDER = { waiting: 0, running: 1, review: 2, new: 3, done: 4, archived: 5 };
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

  /** running / waiting on you / to review / done / new / archived. `live` = { id, busy, waiting } for the chat that is open now. */
  function statusOf(w, live) {
    if (w.archived) return 'archived';
    if (live && live.id === w.id) { if (live.waiting) return 'waiting'; if (live.busy) return 'running'; }
    if (w.changed > 0 || w.ahead > 0) return 'review';
    return w.mergedAt ? 'done' : 'new';
  }
  /** The workspace whose folder is `root`, or null. */
  const findByRoot = (list, rootPath) => (list || []).find((w) => !w.archived && norm(w.path) === norm(rootPath)) || null;

  /** [{ project, name, items }] : projects in the order of their newest workspace; inside, by status then by last activity. */
  function groupByProject(list, live) {
    const map = new Map();
    (list || []).slice().sort((a, b) => (b.last || 0) - (a.last || 0)).forEach((w) => {
      if (!map.has(w.project)) map.set(w.project, { project: w.project, name: w.projectName || w.project, items: [] });
      map.get(w.project).items.push(w);
    });
    map.forEach((g) => g.items.sort((a, b) => ORDER[statusOf(a, live)] - ORDER[statusOf(b, live)] || (b.last || 0) - (a.last || 0)));
    return [...map.values()];
  }
  /** "3 min ago", "yesterday"... from epoch seconds. */
  function ago(sec, now) {
    if (!sec) return 'never';
    const d = Math.max(0, (now || Date.now() / 1000) - sec);
    if (d < 45) return 'just now';
    if (d < 3600) return `${Math.round(d / 60)} min ago`;
    if (d < 86400) return `${Math.round(d / 3600)} h ago`;
    if (d < 172800) return 'yesterday';
    return `${Math.round(d / 86400)} days ago`;
  }
  const filesText = (n) => (n === 1 ? '1 file' : `${n} files`);

  const lib = { statusOf, findByRoot, groupByProject, ago, filesText, STATUS };

  lib.mount = function mount(win, doc) {
    const api = win.jade;
    const hub = win.jadeApp = win.jadeApp || {};
    const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
    const toast = (t) => { if (hub.toast) hub.toast(t); };
    async function call(name, p) {
      const r = await api[name](p);
      if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
      return r.value;
    }
    const btn = (text, fn, cls) => { const b = el('button', cls || 'btn btn-ghost btn-sm', text); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; };

    const W = { list: [], loaded: false, demo: null, busy: new Set(), err: '', multi: null };
    const items = () => (W.demo || W.list);
    const liveInfo = () => {
      const st = hub.getState ? hub.getState() : {};
      const w = findByRoot(items(), st.root);
      return { id: w ? w.id : null, busy: !!st.busy, waiting: !!doc.querySelector('.approval:not(.resolved)') };
    };

    // -- data --------------------------------------------------------------------------------------------------------------
    let refreshing = null;
    function refresh() {
      if (W.demo) return Promise.resolve(W.demo);
      if (refreshing) return refreshing;
      refreshing = call('workspaceList').then((r) => { W.list = r.workspaces || []; W.loaded = true; W.err = ''; }).catch((e) => { W.err = e.message; })
        .then(() => { refreshing = null; paintAll(); return W.list; });
      return refreshing;
    }
    const activeId = () => liveInfo().id;

    // -- dialogs -------------------------------------------------------------------------------------------------------------
    /** One small form dialog. Resolves with { field: value } or null when cancelled. */
    function ask({ title, lead, fields, ok, danger, notes }) {
      return new Promise((resolve) => {
        const d = el('dialog', 'modal ws-dialog');
        d.setAttribute('aria-label', title);
        const form = el('form', 'modal-body'); form.method = 'dialog';
        form.appendChild(el('h2', 'modal-title', title));
        if (lead) form.appendChild(el('p', 'modal-lead', lead));
        (notes || []).forEach((n) => form.appendChild(el('p', 'ws-note' + (n.err ? ' err' : ''), n.text || n)));
        const inputs = {};
        (fields || []).forEach((f) => {
          const row = el('div', 'ws-field' + (f.cls ? ' ' + f.cls : ''));
          const id = 'ws-f-' + f.id;
          if (f.type === 'check') {
            const l = el('label', 'check'); const c = el('input'); c.type = 'checkbox'; c.id = id; c.checked = !!f.value;
            l.appendChild(c); l.appendChild(doc.createTextNode(' ' + f.label)); row.appendChild(l); inputs[f.id] = c;
          } else {
            const l = el('label', 'ws-label', f.label); l.htmlFor = id; row.appendChild(l);
            let c;
            if (f.type === 'select') { c = el('select', 'ws-input'); (f.options || []).forEach((o) => { const op = el('option', '', o); op.value = o; if (f.sub && f.sub(o)) op.dataset.sub = f.sub(o); c.appendChild(op); }); }
            else if (f.type === 'textarea') { c = el('textarea', 'ws-input'); c.rows = 4; }
            else { c = el('input', 'ws-input'); c.type = 'text'; c.autocomplete = 'off'; }
            c.id = id; if (f.value !== undefined) c.value = f.value; if (f.max) c.maxLength = f.max; if (f.placeholder) c.placeholder = f.placeholder;
            row.appendChild(c); inputs[f.id] = c;
          }
          form.appendChild(row);
        });
        const acts = el('div', 'modal-actions');
        const cancel = el('button', 'btn btn-ghost', 'Cancel'); cancel.type = 'button';
        const go = el('button', danger ? 'btn btn-danger' : 'btn btn-primary', ok || 'OK'); go.type = 'submit';
        acts.appendChild(cancel); acts.appendChild(go); form.appendChild(acts); d.appendChild(form);
        let result = null;
        cancel.addEventListener('click', () => d.close());
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          result = {}; Object.keys(inputs).forEach((k) => { const c = inputs[k]; result[k] = c.type === 'checkbox' ? c.checked : c.value; });
          d.close();
        });
        d.addEventListener('close', () => { d.remove(); resolve(result); });
        doc.body.appendChild(d);
        d.showModal();
        const first = form.querySelector('input:not([type=checkbox]), textarea, select');
        (first || (danger ? cancel : go)).focus();
      });
    }
    const info = (title, lead, notes) => ask({ title, lead, notes, ok: 'Close', fields: [] });

    // -- actions -------------------------------------------------------------------------------------------------------------
    const guard = async (w, fn) => {
      if (W.busy.has(w.id)) return;
      W.busy.add(w.id); paintAll();
      try { await fn(); } catch (e) { toast(e.message); } finally { W.busy.delete(w.id); await refresh(); }
    };
    async function open(id) {
      const w = items().find((x) => x.id === id);
      if (!w) return;
      if (w.archived) { toast('That workspace is archived. Its branch ' + w.branch + ' is kept.'); return; }
      if (W.demo) { toast('Demo data: nothing to open.'); return; }
      if (hub.closePage) hub.closePage();
      const ok = hub.actions && hub.actions.newChatIn ? await hub.actions.newChatIn(w.path) : false;
      if (ok !== false) call('workspaceTouch', { id }).catch(() => {});
      refresh();
    }
    async function createFlow(forRoot) {
      const st = { ...(hub.getState ? hub.getState() : {}) };
      if (typeof forRoot === 'string') st.root = forRoot; // the + of a project in the Projects rail
      if (!st.root) { toast('Choose a project folder first.'); return; }
      let b;
      try { b = await call('workspaceBranches', { root: st.root }); } catch (e) { toast(e.message); return; }
      const notes = [{ text: 'A new git worktree and branch are made for this task, so your current checkout is not touched.' }];
      if (b.multi) notes.push({ text: 'This folder holds several repositories (' + b.repos.join(', ') + '). Each gets a worktree on the same new branch, and the chat works across all of them.' });
      const r = await ask({ title: 'New workspace', lead: 'Project: ' + st.root, notes, ok: 'Create and open', fields: [
        { id: 'name', label: 'Name of the task', placeholder: 'fix-login-redirect', max: 60 },
        { id: 'base', label: 'Base branch', type: 'select', options: b.branches.length ? b.branches : [b.current || 'main'], value: b.current || b.branches[0], sub: (n) => (n === b.current ? 'current' : /^origin\//.test(n) ? 'remote' : 'local') },
      ] });
      if (!r) return;
      if (!r.name.trim()) { toast('Give the workspace a name.'); return; }
      try {
        const out = await call('workspaceCreate', { root: st.root, name: r.name.trim(), base: r.base || undefined });
        toast('Workspace ' + out.workspace.name + ' created on ' + out.workspace.branch + '.');
        await refresh();
        await open(out.workspace.id);
      } catch (e) { toast(e.message); }
    }
    async function mergeFlow(w) {
      await guard(w, async () => {
        const chk = await call('workspaceMerge', { id: w.id, commit: true });
        const lines = chk.repos.map((r) => `${r.repo}: ${r.detail || (r.ok ? 'ok' : 'cannot merge')}`);
        if (!chk.ok) { await info('Cannot merge yet', 'Nothing was changed.', lines.map((t) => ({ text: t, err: true }))); return; }
        if (chk.repos.every((r) => r.merged)) { toast('Nothing to merge: ' + w.branch + ' has no new commits.'); return; }
        const notes = lines.map((t) => ({ text: t }));
        if (w.changed) notes.push({ text: `${filesText(w.changed)} not committed yet in the workspace will be committed first.` });
        const r = await ask({ title: 'Merge ' + w.name + ' into ' + w.base + '?', lead: 'This runs git merge --no-ff in your repository and makes a merge commit on ' + w.base + '. Nothing is pushed.', notes, ok: 'Merge', fields: [] });
        if (!r) return;
        const done = await call('workspaceMerge', { id: w.id, confirm: true, commit: true });
        toast(done.merged ? w.name + ' merged into ' + w.base + '.' : done.repos.map((x) => x.detail).filter(Boolean).join(' '));
      });
    }
    async function prFlow(w) {
      if (w.multi) { toast('Open a pull request from each repository: this workspace has several.'); return; }
      const r = await ask({ title: 'Open a pull request', lead: 'The branch ' + w.branch + ' is pushed to origin, then gh opens the pull request against ' + w.base + '.', ok: 'Push and open PR', fields: [
        { id: 'title', label: 'Title', value: w.name, max: 256 }, { id: 'body', label: 'Description', type: 'textarea' }, { id: 'draft', label: 'Open as a draft', type: 'check', value: true },
      ] });
      if (!r) return;
      await guard(w, async () => {
        toast('Pushing ' + w.branch + '\u2026');
        const out = await call('workspacePr', { id: w.id, title: r.title.trim() || w.name, body: r.body, draft: r.draft, base: w.base });
        toast(out.url ? 'Pull request opened: ' + out.url : 'Pull request opened.');
        if (out.url) call('copy', { text: out.url }).catch(() => {});
      });
    }
    async function archiveFlow(w) {
      const dirty = w.changed > 0;
      const r = await ask({ title: 'Archive ' + w.name + '?', ok: dirty ? 'Discard changes and archive' : 'Archive', danger: dirty,
        lead: 'The worktree folder is removed. The branch ' + w.branch + ' stays, so you can merge or restore it later.',
        notes: dirty ? [{ text: `${filesText(w.changed)} not committed will be lost.`, err: true }] : [], fields: [] });
      if (!r) return;
      await guard(w, async () => {
        const st = hub.getState ? hub.getState() : {};
        if (st.root && norm(st.root) === norm(w.path)) { toast('Switch to another chat before archiving the workspace you are in.'); return; }
        await call('workspaceArchive', { id: w.id, force: dirty });
        toast(w.name + ' archived. Branch ' + w.branch + ' kept.');
      });
    }
    async function deleteFlow(w) {
      const r = await ask({ title: 'Delete branch ' + w.branch + '?', lead: 'The branch is removed from the repository and this workspace leaves the list.', ok: 'Delete branch', danger: true, fields: [] });
      if (!r) return;
      await guard(w, async () => {
        try { await call('workspaceDeleteBranch', { id: w.id }); toast('Branch ' + w.branch + ' deleted.'); } catch (e) {
          if (!/not merged/.test(e.message)) throw e;
          const again = await ask({ title: 'The branch is not merged', lead: w.branch + ' has commits that are not in ' + w.base + '. Delete it anyway? They are lost.', ok: 'Delete anyway', danger: true, fields: [] });
          if (again) { await call('workspaceDeleteBranch', { id: w.id, force: true }); toast('Branch ' + w.branch + ' deleted.'); }
        }
      });
    }

    // -- drawing ---------------------------------------------------------------------------------------------------------------
    function chip(w) {
      const s = statusOf(w, liveInfo());
      const c = el('span', 'st ws-chip ' + STATUS[s].cls, STATUS[s].text);
      c.dataset.status = s;
      return c;
    }
    function row(w) {
      const li = el('li', 'ws-row' + (w.archived ? ' archived' : ''));
      const main = el('div', 'ws-main');
      const head = el('div', 'ws-head');
      head.appendChild(el('span', 'ws-name', w.name));
      head.appendChild(chip(w));
      main.appendChild(head);
      main.appendChild(el('p', 'ws-meta', `${w.branch} \u2192 ${w.base || '?'}  \u00b7  ${ago(w.last)}  \u00b7  ${filesText(w.changed || 0)} changed` + (w.ahead ? `  \u00b7  ${w.ahead} commit${w.ahead === 1 ? '' : 's'} ahead` : '')));
      if (w.multi) main.appendChild(el('p', 'ws-repos', 'Repositories: ' + w.repos.map((r) => `${r.name}${r.changed ? ' (' + r.changed + ')' : ''}`).join(', ')));
      li.appendChild(main);
      const acts = el('div', 'ws-acts');
      const off = W.busy.has(w.id);
      const add = (t, fn, cls) => { const b = btn(t, fn, cls); b.disabled = off; acts.appendChild(b); return b; };
      if (!w.archived) {
        add('Open', () => open(w.id), 'btn btn-primary btn-sm');
        add('Merge into ' + (w.base || 'base'), () => mergeFlow(w));
        add('Open PR', () => prFlow(w));
        add('Archive', () => archiveFlow(w));
      } else add('Delete branch', () => deleteFlow(w), 'btn btn-danger btn-sm');
      li.appendChild(acts);
      return li;
    }
    function drawPage(body) {
      body.textContent = '';
      const bar = el('div', 'ws-bar');
      bar.appendChild(btn('New workspace', createFlow, 'btn btn-primary'));
      bar.appendChild(btn('Refresh', () => refresh()));
      const st = el('p', 'ws-status', W.err || (W.loaded || W.demo ? `${items().filter((w) => !w.archived).length} active, ${items().filter((w) => w.archived).length} archived` : 'Loading\u2026'));
      st.setAttribute('role', 'status'); bar.appendChild(st);
      body.appendChild(bar);
      const groups = groupByProject(items(), liveInfo());
      if (!groups.length && (W.loaded || W.demo)) body.appendChild(el('p', 'ws-empty', 'No workspaces yet. A workspace gives one task its own git worktree and branch, so it never touches your checkout. Choose New workspace to start one.'));
      groups.forEach((g) => {
        const sec = el('section', 'ws-group');
        sec.appendChild(el('h2', 'ws-proj', g.name));
        sec.appendChild(el('p', 'ws-path', g.project));
        const ul = el('ul', 'ws-list'); ul.setAttribute('aria-label', 'Workspaces of ' + g.name);
        g.items.forEach((w) => ul.appendChild(row(w)));
        sec.appendChild(ul); body.appendChild(sec);
      });
      const repos = el('section', 'ws-group'); repos.hidden = true; body.appendChild(repos);
      repoBlock(repos, true);
    }
    let pageBody = null;
    function renderPage() {
      const frame = hub.pageFrame && hub.pageFrame('Workspaces', 'Workspaces', 'One task, one git worktree and branch. Open a workspace to chat inside it, merge it back when it is done, or open a pull request.');
      if (!frame) return;
      pageBody = frame;
      drawPage(frame);
      refresh();
    }
    hub.extraPages = hub.extraPages || {};
    hub.extraPages.workspaces = renderPage;

    // sidebar group
    const side = { box: null, ul: null, multi: null };
    function buildSidebar() {
      const grow = doc.querySelector('.side .side-grow');
      if (!grow || !grow.parentNode) return;
      const newBtn = el('button', 'btn btn-ghost side-new ws-new', 'New workspace');
      newBtn.type = 'button'; newBtn.title = 'A task on its own git worktree and branch'; newBtn.addEventListener('click', createFlow);
      const nc = doc.getElementById('new-chat');
      if (nc) nc.after(newBtn);
      const box = el('div', 'side-block ws-side');
      const head = el('div', 'ws-side-head');
      const label = el('button', 'side-label ws-side-label', 'Workspaces'); label.type = 'button'; label.title = 'Open the Workspaces page';
      label.addEventListener('click', () => { if (hub.openPage) hub.openPage('workspaces'); });
      head.appendChild(label); box.appendChild(head);
      side.ul = el('ul', 'ws-side-list'); side.ul.setAttribute('aria-label', 'Workspaces'); box.appendChild(side.ul);
      side.multi = el('p', 'ws-multi'); side.multi.hidden = true; box.appendChild(side.multi);
      grow.before(box); side.box = box;
    }
    function paintSidebar() {
      if (!side.ul) return;
      side.ul.textContent = '';
      const live = liveInfo();
      const act = items().filter((w) => !w.archived).slice().sort((a, b) => (b.last || 0) - (a.last || 0)).slice(0, 6);
      side.box.hidden = !act.length && !W.multi;
      act.forEach((w) => {
        const li = el('li');
        const b = el('button', 'ws-side-item' + (live.id === w.id ? ' on' : '')); b.type = 'button';
        if (live.id === w.id) b.setAttribute('aria-current', 'true');
        b.appendChild(el('span', 'ws-dot d-' + statusOf(w, live)));
        const t = el('span', 'ws-side-text'); t.appendChild(el('span', 'ws-side-name', w.name)); t.appendChild(el('span', 'ws-side-sub', w.branch + ' \u00b7 ' + STATUS[statusOf(w, live)].text));
        b.appendChild(t);
        b.addEventListener('click', () => open(w.id));
        li.appendChild(b); side.ul.appendChild(li);
      });
      if (items().filter((w) => !w.archived).length > act.length) {
        const li = el('li'); const more = el('button', 'ws-side-more', 'All workspaces\u2026'); more.type = 'button';
        more.addEventListener('click', () => { if (hub.openPage) hub.openPage('workspaces'); });
        li.appendChild(more); side.ul.appendChild(li);
      }
      if (W.multi) { side.multi.hidden = false; side.multi.textContent = `Multi-repo project: ${W.multi.join(', ')}`; } else side.multi.hidden = true;
    }
    function paintAll() { paintSidebar(); if (pageBody && hub.currentPage && hub.currentPage() === 'workspaces' && doc.contains(pageBody)) drawPage(pageBody); }

    // -- multi-repo status (Changes tab, page) ----------------------------------------------------------------------------------
    const R = { demo: null };
    /** Fill `box` with the status of every repository under the project folder. Hides it when the project is one repository or has none. */
    async function repoBlock(box, hideWhenSingle) {
      const st = hub.getState ? hub.getState() : {};
      let data = R.demo;
      if (!data) {
        if (!st.root) return;
        try { data = await call('reposStatus', { root: st.root }); } catch { return; }
      }
      W.multi = data.multi ? data.repos.map((r) => r.name) : null; paintSidebar();
      if (!data.multi && (hideWhenSingle || !data.repos.length)) return;
      box.hidden = false;
      const wrap = el('div', 'ws-repoblock');
      wrap.appendChild(el('p', 'panel-label ws-repohead', data.multi ? `Repositories in this project (${data.repos.length})` : 'Repository'));
      const ul = el('ul', 'ws-repolist');
      data.repos.forEach((r) => {
        const li = el('li', 'ws-repo');
        const d = el('details', 'ws-repo-d');
        const sum = el('summary', 'ws-repo-sum');
        sum.appendChild(el('span', 'ws-repo-name', r.name));
        sum.appendChild(el('span', 'ws-repo-branch', r.branch));
        sum.appendChild(el('span', 'ws-repo-n' + (r.changed ? ' dirty' : ''), r.changed ? `${r.changed} changed` : 'clean'));
        d.appendChild(sum);
        const fl = el('ul', 'ws-repo-files');
        r.files.forEach((f) => { const fi = el('li'); fi.appendChild(el('span', 'ws-repo-l', f.letter)); fi.appendChild(el('span', '', f.path)); fl.appendChild(fi); });
        if (r.truncated) fl.appendChild(el('li', 'ws-repo-more', 'and more\u2026'));
        d.appendChild(fl); li.appendChild(d); ul.appendChild(li);
      });
      wrap.appendChild(ul);
      box.textContent = ''; box.appendChild(wrap);
    }

    hub.workspaces = {
      list: () => items(), refresh, open, activeId, create: (r) => createFlow(typeof r === 'string' ? r : undefined), ask,
      flow: (kind, id) => { const w = items().find((x) => x.id === id); const fn = { merge: mergeFlow, pr: prFlow, archive: archiveFlow, delete: deleteFlow }[kind]; if (w && fn) return fn(w); toast('That workspace is not in the list yet. Refresh and try again.'); return null; }, repoBlock: (box) => { const h = el('div', 'ws-repohold'); box.appendChild(h); repoBlock(h, false); },
      demo: (list, repos) => { W.demo = list || null; R.demo = repos || null; if (!list) W.multi = null; paintAll(); if (hub.currentPage && hub.currentPage() === 'workspaces') renderPage(); },
      lib,
    };
    (hub.paletteSources = hub.paletteSources || []).push(() => {
      const out = [{ label: 'New workspace\u2026', group: 'Workspace', hint: '', run: createFlow }, { label: 'Open Workspaces', group: 'Workspace', hint: '', run: () => hub.openPage && hub.openPage('workspaces') }];
      items().filter((w) => !w.archived).forEach((w) => out.push({ label: 'Workspace: ' + w.name, group: 'Workspace', hint: w.branch, run: () => open(w.id) }));
      return out;
    });

    buildSidebar();
    refresh();
    let lastRoot = null;
    let wasBusy = false;
    hub.on('state', () => {
      const st = hub.getState();
      if (st.root !== lastRoot) { lastRoot = st.root; W.multi = null; if (st.root && !W.demo) { const b = el('div'); repoBlock(b, false).catch(() => {}); } paintSidebar(); hub.emit('workspace:active', { id: activeId() }); }
      if (wasBusy && !st.busy) refresh();
      wasBusy = !!st.busy;
      paintSidebar();
    });
    win.setInterval(() => { if (!doc.hidden && !W.demo) refresh(); }, 45000);
  };

  return lib;
}));
