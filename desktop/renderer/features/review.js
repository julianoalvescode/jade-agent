/* Jade Desktop: review. Line comments on diffs, per-file Accept and Reject, Merge and Discard for write sub-agents, and the Board page.
   Pure helpers (line numbers, message format, board reducer) also load from Node for tests.
   Every node is built with createElement/textContent; no innerHTML. */
(function (root) {
  'use strict';

  // -- pure helpers --------------------------------------------------------------
  const MAX_COMMENTS = 50;
  const MAX_TEXT = 2000;
  const slash = (p) => String(p || '').replace(/\\/g, '/');

  /** Per diff line: kind and the line numbers it has. Comments use the new-file number, so only add and context lines have one. */
  function parseLines(lines) {
    let oldNo = 0;
    let newNo = 0;
    let inHunk = false;
    return (lines || []).map((raw) => {
      const ln = String(raw);
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(ln);
      if (hunk) { oldNo = Number(hunk[1]); newNo = Number(hunk[2]); inHunk = true; return { kind: 'hunk', old: null, new: null }; }
      if (ln.startsWith('+++')) { if (/\(new file\)/.test(ln)) { newNo = 1; inHunk = true; } return { kind: 'meta', old: null, new: null }; }
      if (ln.startsWith('---') || !inHunk) return { kind: 'meta', old: null, new: null };
      if (ln.startsWith('+')) { const r = { kind: 'add', old: null, new: newNo }; newNo += 1; return r; }
      if (ln.startsWith('-')) { const r = { kind: 'del', old: oldNo, new: null }; oldNo += 1; return r; }
      if (ln.startsWith('\\')) return { kind: 'meta', old: null, new: null }; // "\ No newline at end of file"
      const r = { kind: 'ctx', old: oldNo, new: newNo };
      oldNo += 1; newNo += 1;
      return r;
    });
  }

  /** The one message Jade gets: same text the engine builds from the comments. */
  function formatReview(comments) {
    return ['Review comments:'].concat((comments || []).map((c) => `${c.file}:${c.line}: ${String(c.text).trim().split(/\r?\n/).map((s) => s.replace(/\s+$/, '')).join('\n  ')}`)).join('\n');
  }

  /** Add or replace the comment of one file line. Returns the new list; refuses past the limit or an empty text. */
  function putComment(list, file, line, text) {
    const t = String(text || '').trim();
    if (!t || t.length > MAX_TEXT) return list;
    const rest = list.filter((c) => !(c.file === file && c.line === line));
    if (rest.length >= MAX_COMMENTS) return list;
    return rest.concat([{ file, line, text: t }]);
  }

  /** A path as the engine lists it: forward slashes, relative to the project folder when it is inside it. */
  function relTo(rootDir, name) {
    let p = slash(name).replace(/^\.\//, '');
    const r = slash(rootDir).replace(/\/+$/, '');
    if (r && p.toLowerCase().startsWith(r.toLowerCase() + '/')) p = p.slice(r.length + 1);
    return p.replace(/^\/+/, '');
  }

  /** A write sub-agent with files in its own worktree that nobody merged or discarded yet. */
  const reviewState = (a) => (a && a.review && a.review.state) || '';
  function reviewable(a) {
    return !!(a && a.write && a.status !== 'running' && Array.isArray(a.files) && a.files.length && a.workdir && !['merged', 'discarded'].includes(reviewState(a)));
  }

  /** Engine snapshot rows ({agent_id, review: 'merged'}) and renderer rows ({id, review: {state}}) in one shape. */
  function normAgent(a) {
    const r = a.review;
    return { id: a.id || a.agent_id, label: a.label || a.id || a.agent_id, status: a.status, write: !!a.write, files: a.files || [], workdir: a.workdir || '',
      review: r && typeof r === 'object' ? r : (r ? { state: r, files: [], detail: '' } : null), task: a.task || '', ms: a.ms || 0 };
  }

  const MAX_DONE = 20;
  /** Board columns from sessions history, live agents and pending approvals. */
  function buildBoard(input) {
    const d = input || {};
    const live = new Map();
    (d.snapshot || []).forEach((a) => { const n = normAgent(a); if (n.id) live.set(n.id, n); });
    (d.agents || []).forEach((a) => { const n = normAgent(a); if (n.id) live.set(n.id, n); }); // renderer events win over the engine snapshot
    const cols = { running: [], waiting: [], review: [], done: [] };
    const resolved = new Set(d.resolved || []);
    const seen = new Set();
    (d.approvals || []).forEach((p) => {
      if (!p || seen.has(p.approval_id) || resolved.has(p.approval_id)) return;
      seen.add(p.approval_id);
      const who = p.agent_id && live.get(p.agent_id) ? live.get(p.agent_id).label : '';
      cols.waiting.push({ kind: 'approval', id: 'p' + p.approval_id, title: String(p.prompt || 'Approval needed').replace(/\s+\[y\]es.*$/, ''), meta: who ? 'Agent: ' + who : 'Main chat' });
    });
    if (d.busy && d.session) cols.running.push({ kind: 'chat', id: 'chat', title: d.session.title || d.session.project || 'Current chat', meta: 'Jade is working' });
    live.forEach((a) => {
      if (a.status === 'running') cols.running.push({ kind: 'agent', id: a.id, title: a.label, meta: a.write ? 'Writes files' : 'Read only', agent: a });
      else if (reviewable(a)) cols.review.push({ kind: 'agent', id: a.id, title: a.label, meta: `${a.files.length} changed ${a.files.length === 1 ? 'file' : 'files'}`, tag: reviewState(a) === 'conflict' ? 'CONFLICT' : '', agent: a });
      else cols.done.push({ kind: 'agent', id: a.id, title: a.label, meta: reviewState(a) === 'merged' ? 'Merged' : (reviewState(a) === 'discarded' ? 'Discarded' : a.status), agent: a });
    });
    (d.sessions || []).slice(0, MAX_DONE).forEach((s) => cols.done.push({ kind: 'session', id: s.id, title: s.title || 'Untitled', meta: [String(s.time || '').replace('T', ' ').slice(0, 16), s.project].filter(Boolean).join(' \u00b7 '), tag: s.status && s.status !== 'done' ? String(s.status).toUpperCase() : '' }));
    return cols;
  }

  const pure = { MAX_COMMENTS, parseLines, formatReview, putComment, relTo, reviewable, normAgent, buildBoard };
  if (typeof document === 'undefined') { if (typeof module !== 'undefined' && module.exports) module.exports = pure; return; }

  // -- DOM -----------------------------------------------------------------------
  const api = root.jade;
  const hub = root.jadeApp = root.jadeApp || {};
  if (!hub.on) {
    const subs = {};
    hub.on = (n, f) => { (subs[n] = subs[n] || []).push(f); };
    hub.emit = (n, d) => { (subs[n] = subs[n] || []).forEach((f) => { try { f(d); } catch (e) { console.warn('listener failed:', n); } }); };
  }
  const doc = document;
  const $ = (id) => doc.getElementById(id);
  const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const toast = (t) => (typeof hub.toast === 'function' ? hub.toast(t) : undefined);
  async function call(name, payload) {
    const r = await api[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const button = (text, cls, fn, label) => {
    const b = el('button', cls || 'btn btn-ghost btn-sm', text);
    b.type = 'button';
    if (label) b.setAttribute('aria-label', label);
    if (fn) b.addEventListener('click', fn);
    return b;
  };
  const appState = () => (hub.state || (typeof hub.getState === 'function' ? hub.getState() : {})) || {};

  const S = { comments: [], reviewed: new Map(), deco: [], approvals: new Map(), resolved: new Set(), board: null, boardBody: null, boardErr: '' };

  // ---- comments: editor, notes and the tray above the composer
  function closeEditors() { doc.querySelectorAll('.rv-editor').forEach((e) => e.remove()); }
  function refreshAll() {
    S.deco = S.deco.filter((d) => d.pre.isConnected);
    S.deco.forEach(refreshOne);
    paintTray();
  }
  function refreshOne(d) {
    d.pre.querySelectorAll('.rv-note').forEach((n) => n.remove());
    d.spans.forEach((s) => s.classList.remove('rv-has'));
    S.comments.filter((c) => c.file === d.file).forEach((c) => {
      const i = d.nums.indexOf(c.line);
      if (i < 0) return;
      const span = d.spans[i];
      span.classList.add('rv-has');
      const note = el('div', 'rv-note');
      note.appendChild(el('span', 'rv-note-text', c.text));
      note.appendChild(button('\u00d7', 'rv-x', () => { S.comments = S.comments.filter((x) => x !== c); refreshAll(); }, `Remove the comment on ${c.file} line ${c.line}`));
      span.after(note);
    });
  }
  function openEditor(d, i) {
    closeEditors();
    const n = d.nums[i];
    const old = S.comments.find((c) => c.file === d.file && c.line === n);
    const ed = el('div', 'rv-editor');
    ed.setAttribute('role', 'group');
    ed.setAttribute('aria-label', `Comment on ${d.file} line ${n}`);
    const ta = el('textarea', 'rv-text');
    ta.rows = 3;
    ta.maxLength = MAX_TEXT;
    ta.placeholder = 'What should change on this line?';
    ta.setAttribute('aria-label', `Comment on ${d.file} line ${n}`);
    ta.value = old ? old.text : '';
    const row = el('div', 'rv-editor-row');
    row.appendChild(el('span', 'rv-hint', 'Ctrl+Enter adds it. Esc cancels.'));
    const add = button(old ? 'Update comment' : 'Add comment', 'btn btn-primary btn-sm', () => commit());
    const cancel = button('Cancel', 'btn btn-ghost btn-sm', () => { closeEditors(); d.spans[i].querySelector('.rv-num').focus(); });
    row.appendChild(cancel);
    row.appendChild(add);
    ed.appendChild(ta);
    ed.appendChild(row);
    const existing = d.spans[i].nextElementSibling;
    if (existing && existing.classList.contains('rv-note')) existing.after(ed); else d.spans[i].after(ed);
    function commit() {
      const next = putComment(S.comments, d.file, n, ta.value);
      if (next === S.comments) { toast(S.comments.length >= MAX_COMMENTS ? `At most ${MAX_COMMENTS} comments in one review.` : 'Write a comment first.'); ta.focus(); return; }
      S.comments = next;
      closeEditors();
      refreshAll();
      const num = d.spans[i].querySelector('.rv-num');
      if (num) num.focus();
    }
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commit(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel.click(); }
    });
    ta.focus();
  }
  /** Puts a clickable line number on every add and context line of a diff block whose children are one element per line. */
  function decorate(pre, file, lines) {
    const info = parseLines(lines);
    const spans = Array.from(pre.children).slice(0, info.length);
    const d = { pre, file: relTo(appState().root, file), spans, nums: info.map((x) => x.new) };
    spans.forEach((span, i) => {
      span.classList.add('rv-line');
      const n = info[i].new;
      if (n === null) { if (info[i].old !== null) span.appendChild(el('span', 'rv-old', info[i].old)); return; }
      const b = el('button', 'rv-num', n);
      b.type = 'button';
      b.setAttribute('aria-label', `Comment on line ${n} of ${d.file}`);
      b.title = 'Comment on this line';
      b.addEventListener('click', () => openEditor(d, i));
      span.insertBefore(b, span.firstChild);
    });
    pre.classList.add('rv-on');
    S.deco.push(d);
    refreshOne(d);
  }

  const tray = el('div', 'rv-tray');
  tray.hidden = true;
  tray.setAttribute('role', 'region');
  tray.setAttribute('aria-label', 'Review comments');
  let trayOpen = false;
  function paintTray() {
    tray.textContent = '';
    const n = S.comments.length;
    tray.hidden = n === 0;
    if (!n) return;
    const head = el('div', 'rv-tray-head');
    const toggle = button(`${n} review comment${n === 1 ? '' : 's'}`, 'btn btn-ghost btn-sm rv-tray-toggle', () => { trayOpen = !trayOpen; paintTray(); });
    toggle.setAttribute('aria-expanded', String(trayOpen));
    head.appendChild(toggle);
    head.appendChild(el('span', 'rv-spacer'));
    head.appendChild(button('Clear', 'btn btn-ghost btn-sm', () => { S.comments = []; refreshAll(); }));
    const send = button('Send review to Jade', 'btn btn-primary btn-sm', sendReview);
    send.disabled = !!appState().busy;
    send.title = send.disabled ? 'Jade is working. Send the review when the run ends.' : 'Send all comments as one message';
    head.appendChild(send);
    tray.appendChild(head);
    if (trayOpen) {
      const ul = el('ul', 'rv-list');
      S.comments.forEach((c) => {
        const li = el('li', 'rv-item');
        li.appendChild(el('code', 'rv-where', `${c.file}:${c.line}`));
        li.appendChild(el('span', 'rv-what', c.text));
        li.appendChild(button('\u00d7', 'rv-x', () => { S.comments = S.comments.filter((x) => x !== c); refreshAll(); }, `Remove the comment on ${c.file} line ${c.line}`));
        ul.appendChild(li);
      });
      tray.appendChild(ul);
    }
  }
  async function sendReview() {
    const st = appState();
    if (!st.session) { toast('Start a chat first.'); return; }
    if (st.busy) { toast('Jade is working. Send the review when the run ends.'); return; }
    const comments = S.comments.slice();
    if (!comments.length) return;
    if (typeof hub.addUser === 'function') hub.addUser(formatReview(comments), []);
    st.busy = true;
    if (typeof hub.renderTop === 'function') hub.renderTop();
    try {
      await call('reviewCommentSend', { comments });
      S.comments = [];
      trayOpen = false;
      refreshAll();
    } catch (e) {
      st.busy = false;
      if (typeof hub.renderTop === 'function') hub.renderTop();
      toast(e.message);
    }
  }
  const composer = $('composer');
  if (composer && composer.parentNode) composer.parentNode.insertBefore(tray, composer);
  hub.on('state', () => { if (S.comments.length) paintTray(); });

  // ---- confirm step shared by Reject, Merge and Discard
  /** Replaces the buttons of `box` with a question and Confirm/Cancel. Returns nothing; `again` rebuilds the buttons. */
  function askConfirm(box, text, confirmText, danger, run, again) {
    box.textContent = '';
    box.setAttribute('role', 'group');
    box.appendChild(el('span', 'rv-ask', text));
    const yes = button(confirmText, danger ? 'btn btn-danger btn-sm' : 'btn btn-primary btn-sm', async () => {
      yes.disabled = true; no.disabled = true;
      try { await run(); } catch (e) { toast(e.message); }
      again();
    });
    const no = button('Cancel', 'btn btn-ghost btn-sm', again);
    box.appendChild(yes);
    box.appendChild(no);
    no.focus();
  }

  // ---- per-file Accept and Reject
  function fileActions(f) {
    const file = relTo(appState().root, f.path);
    const box = el('div', 'rv-actions');
    const untracked = f.letter === '?';
    let rejected = false;
    function paint() {
      box.textContent = '';
      box.removeAttribute('role');
      if (rejected) { box.appendChild(el('span', 'rv-chip', untracked ? 'DELETED' : 'RESTORED')); return; }
      const done = S.reviewed.get(file) || (f.staged ? 'accepted' : '');
      if (done === 'accepted') box.appendChild(el('span', 'rv-chip', 'ACCEPTED'));
      else {
        box.appendChild(button('Accept', 'btn btn-ghost btn-sm', async (ev) => {
          ev.currentTarget.disabled = true;
          try { await call('fileAccept', { file }); S.reviewed.set(file, 'accepted'); hub.emit('review:change', { file, state: 'accepted' }); paint(); } catch (e) { toast(e.message); ev.currentTarget.disabled = false; }
        }, 'Accept ' + file + ' (marks it reviewed and stages it)'));
      }
      box.appendChild(button('Reject', 'btn btn-ghost btn-sm', () => askConfirm(box,
        untracked ? 'Delete this new file?' : 'Restore this file from HEAD?', untracked ? 'Delete file' : 'Restore file', true,
        async () => { await call('fileReject', { file }); S.reviewed.delete(file); rejected = true; hub.emit('review:change', { file, state: 'rejected' }); }, paint), 'Reject ' + file + ' (restores it from HEAD)'));
    }
    paint();
    return box;
  }

  // ---- merge and discard of a write sub-agent
  function paintAgent(box, a) {
    const st = reviewState(a);
    const can = reviewable(a);
    const sig = [a.id, a.status, st, can, a.files.length, a.review && a.review.detail].join('|');
    if (box.dataset.asking || box.dataset.sig === sig) return; // a confirm question is open, or nothing changed
    box.dataset.sig = sig;
    paint();
    function paint() {
      box.textContent = '';
      box.removeAttribute('role');
      box.hidden = !can && !st;
      box.className = 'rv-agent' + (box.hidden ? '' : ' on');
      if (st === 'merged' || st === 'discarded') {
        box.appendChild(el('span', 'rv-chip', st.toUpperCase()));
        if (a.review.detail) box.appendChild(el('span', 'rv-detail', a.review.detail));
        return;
      }
      if (!can) return;
      if (st === 'conflict') {
        box.appendChild(el('span', 'rv-chip rv-chip-warn', 'CONFLICT'));
        box.appendChild(el('span', 'rv-detail', 'Nothing was changed in your project. Conflicts: ' + ((a.review.files || []).join(', ') || a.review.detail || 'see the files below')));
      }
      const row = el('span', 'rv-agent-btns');
      const n = a.files.length;
      const again = () => { delete box.dataset.asking; paint(); };
      row.appendChild(button(st === 'conflict' ? 'Try merge again' : 'Merge', 'btn btn-primary btn-sm', () => {
        box.dataset.asking = '1';
        askConfirm(box, `Apply ${n} changed ${n === 1 ? 'file' : 'files'} from ${a.label} to your project?`, 'Merge', false, () => call('agentMerge', { agentId: a.id }), again);
      }, `Merge ${a.label} into the project`));
      row.appendChild(button('Discard', 'btn btn-ghost btn-sm', () => {
        box.dataset.asking = '1';
        askConfirm(box, `Delete the worktree of ${a.label}? Its changes are lost.`, 'Discard', true, () => call('agentDiscard', { agentId: a.id }), again);
      }, `Discard the worktree of ${a.label}`));
      box.appendChild(row);
    }
  }

  // ---- Board page
  const COLS = [['running', 'Running', 'Nothing is running.'], ['waiting', 'Waiting on you', 'No approval is waiting.'], ['review', 'To review', 'No sub-agent is waiting for a merge.'], ['done', 'Done', 'Finished chats and agents show here.']];
  function liveAgents() { return hub.agents && hub.agents.list ? hub.agents.list() : []; }
  function boardData() {
    const b = S.board || {};
    const st = appState();
    return { sessions: b.sessions || [], snapshot: b.agents || [], agents: liveAgents(), busy: !!st.busy, session: st.session ? { project: String(st.root || '').split(/[\\/]/).filter(Boolean).pop() || '', title: '' } : null,
      approvals: [...S.approvals.values(), ...(b.approvals || [])], resolved: [...S.resolved] };
  }
  function openCard(c) {
    if (typeof hub.closePage === 'function') hub.closePage();
    if (c.kind === 'session' && hub.actions && hub.actions.openSession) hub.actions.openSession(c.id).catch((e) => toast(e.message));
    else if (c.kind === 'agent') hub.emit('panel:tab', 'agents');
    else if (hub.actions && hub.actions.focusComposer) hub.actions.focusComposer();
  }
  function paintBoard() {
    const host = S.boardBody;
    if (!host || !host.isConnected) { S.boardBody = null; return; }
    host.textContent = '';
    if (S.boardErr) host.appendChild(el('p', 'rv-board-err', S.boardErr));
    const bar = el('div', 'rv-board-bar');
    bar.appendChild(button('Refresh', 'btn btn-ghost', () => loadBoard()));
    host.appendChild(bar);
    const cols = buildBoard(boardData());
    const grid = el('div', 'bd-grid');
    COLS.forEach(([key, label, none]) => {
      const col = el('section', 'bd-col');
      col.setAttribute('aria-labelledby', 'bd-h-' + key);
      const h = el('h2', 'bd-head');
      h.id = 'bd-h-' + key;
      h.appendChild(el('span', '', label));
      h.appendChild(el('span', 'bd-count', cols[key].length));
      col.appendChild(h);
      const ul = el('ul', 'bd-list');
      if (!cols[key].length) ul.appendChild(el('li', 'bd-empty', none));
      cols[key].forEach((c) => {
        const li = el('li', 'bd-card bd-' + c.kind);
        const open = el('button', 'bd-open');
        open.type = 'button';
        open.appendChild(el('span', 'bd-title', c.title));
        open.appendChild(el('span', 'bd-meta', c.meta));
        if (c.tag) open.appendChild(el('span', 'rv-chip rv-chip-warn', c.tag));
        open.setAttribute('aria-label', `${c.title}. ${c.meta}. Open`);
        open.addEventListener('click', () => openCard(c));
        li.appendChild(open);
        if (key === 'review' && c.agent) { const box = el('div', 'rv-agent'); li.appendChild(box); paintAgent(box, c.agent); }
        ul.appendChild(li);
      });
      col.appendChild(ul);
      grid.appendChild(col);
    });
    host.appendChild(grid);
  }
  async function loadBoard() {
    try { S.board = await call('board'); S.boardErr = ''; } catch (e) { S.boardErr = e.message; }
    paintBoard();
  }
  let boardTimer = null;
  const boardSoon = () => { if (!S.boardBody) return; clearTimeout(boardTimer); boardTimer = setTimeout(paintBoard, 150); };
  hub.boardPage = (body) => { S.boardBody = body; paintBoard(); loadBoard(); };

  // ---- events from the engine and other modules
  hub.on('event', (ev) => {
    if (ev.event === 'approval_request' && Number.isInteger(ev.approval_id)) { S.approvals.set(ev.approval_id, { approval_id: ev.approval_id, prompt: ev.prompt, agent_id: ev.agent_id || '' }); boardSoon(); }
    else if (ev.event === 'file_review' && typeof ev.file === 'string') { if (ev.state === 'accepted') S.reviewed.set(ev.file, 'accepted'); else S.reviewed.delete(ev.file); }
    else if (ev.event === 'done') { S.approvals.clear(); S.resolved.clear(); if (S.boardBody) loadBoard(); }
    else if (ev.event === 'agent_review') { refreshAll(); boardSoon(); }
  });
  hub.on('approval:resolved', (id) => { S.approvals.delete(id); S.resolved.add(id); boardSoon(); });
  hub.on('agents:change', boardSoon);
  hub.on('state', boardSoon);
  hub.on('chat:clear', () => { S.comments = []; S.reviewed.clear(); S.approvals.clear(); S.resolved.clear(); S.board = null; refreshAll(); });

  hub.review = { decorate, fileActions, paintAgent, comments: () => S.comments.slice(), sendReview, clear: () => { S.comments = []; closeEditors(); refreshAll(); } };
}(typeof window !== 'undefined' ? window : globalThis));
