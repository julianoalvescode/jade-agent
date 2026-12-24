/* Jade chat experience: tool step groups, diff blocks, quick replies, queued steering, message actions, approval cards,
   image thumbnails with a lightbox, jump-to-latest and hover timestamps.
   Classic script. The pure helpers also load from Node for tests. Every node is built with createElement/textContent. */
(function (root) {
  'use strict';

  // -- pure helpers ----------------------------------------------------------------
  const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;
  const isImagePath = (p) => typeof p === 'string' && IMAGE_EXT.test(p);
  const baseName = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() || String(p);

  /** A trailing `[OPTIONS: a | b | c]` line becomes buttons. A half-streamed `[OPTIONS: a |` line is hidden too. */
  function parseOptions(text) {
    const src = String(text || '');
    const lines = src.split('\n');
    let i = lines.length - 1;
    while (i >= 0 && !lines[i].trim()) i -= 1;
    if (i < 0) return { text: src, options: [] };
    const m = /^\s*\[OPTIONS:\s*(.*?)\s*\]\s*$/.exec(lines[i]);
    if (m) {
      const options = m[1].split('|').map((s) => s.trim()).filter(Boolean).map((s) => s.slice(0, 120)).slice(0, 8);
      return { text: lines.slice(0, i).join('\n').replace(/\s+$/, ''), options };
    }
    if (/^\s*\[OPTIONS:/.test(lines[i])) return { text: lines.slice(0, i).join('\n').replace(/\s+$/, ''), options: [] };
    return { text: src, options: [] };
  }

  const TOOL_KINDS = [
    ['search', /grep|search|find|query|lookup/i],
    ['term', /bash|shell|run|exec|cmd|command|terminal|test|build/i],
    ['edit', /edit|write|patch|apply|replace|create|delete|move|rename/i],
    ['web', /web|fetch|http|url|browse|download/i],
    ['file', /read|view|cat|open|list|ls|glob|tree|stat/i],
  ];
  function toolKind(name) {
    for (const [kind, re] of TOOL_KINDS) if (re.test(String(name))) return kind;
    return 'gear';
  }

  function fmtDuration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '';
    if (ms < 1000) return Math.max(1, Math.round(ms)) + ' ms';
    if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' s';
    return Math.floor(ms / 60000) + ' m ' + String(Math.round((ms % 60000) / 1000)).padStart(2, '0') + ' s';
  }

  function diffStats(lines) {
    let add = 0;
    let del = 0;
    (lines || []).forEach((l) => {
      if (l.startsWith('+++') || l.startsWith('---')) return;
      if (l.startsWith('+')) add += 1; else if (l.startsWith('-')) del += 1;
    });
    return { add, del };
  }
  const diffLineKind = (l) => (l.startsWith('+++') || l.startsWith('---') ? 'meta' : l.startsWith('@@') ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : 'ctx');

  const APPROVAL_LABEL = { y: 'Approve once', a: 'Always for this session', n: 'Reject' };
  const APPROVAL_ORDER = ['y', 'a', 'n'];
  const orderChoices = (choices) => (choices || []).slice().sort((a, b) => {
    const ia = APPROVAL_ORDER.indexOf(a); const ib = APPROVAL_ORDER.indexOf(b);
    return (ia < 0 ? 9 : ia) - (ib < 0 ? 9 : ib);
  });

  const pure = { parseOptions, toolKind, fmtDuration, diffStats, diffLineKind, isImagePath, baseName, orderChoices, APPROVAL_LABEL };
  if (typeof document === 'undefined') { if (typeof module !== 'undefined' && module.exports) module.exports = pure; return; }

  // -- DOM ---------------------------------------------------------------------------
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const SVGNS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    file: ['M4 2h5l3 3v9H4z', 'M9 2v3h3'],
    edit: ['M3 13l1-3 7-7 2 2-7 7z', 'M10 4l2 2'],
    term: ['M2 3h12v10H2z', 'M5 7l2 2-2 2', 'M9 11h3'],
    search: ['M7 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z', 'M10 10l4 4'],
    web: ['M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2z', 'M2 8h12', 'M8 2c2 2 2 10 0 12', 'M8 2c-2 2-2 10 0 12'],
    gear: ['M8 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6z', 'M8 1v2M8 13v2M1 8h2M13 8h2'],
    check: ['M3 8l3 3 7-7'],
    x: ['M4 4l8 8', 'M12 4l-8 8'],
    copy: ['M5 5h8v9H5z', 'M3 11V2h8'],
    retry: ['M13 8a5 5 0 1 1-1.5-3.5', 'M13 2v3h-3'],
    pencil: ['M3 13l1-3 7-7 2 2-7 7z'],
    chev: ['M5 6l3 3 3-3'],
    down: ['M8 3v9', 'M4 8l4 4 4-4'],
    close: ['M4 4l8 8', 'M12 4l-8 8'],
  };
  function icon(name, cls) {
    const s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('viewBox', '0 0 16 16');
    s.setAttribute('width', '16');
    s.setAttribute('height', '16');
    s.setAttribute('fill', 'none');
    s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '1.5');
    s.setAttribute('stroke-linecap', 'round');
    s.setAttribute('stroke-linejoin', 'round');
    s.setAttribute('aria-hidden', 'true');
    s.setAttribute('class', 'ico' + (cls ? ' ' + cls : ''));
    (ICONS[name] || ICONS.gear).forEach((d) => { const p = document.createElementNS(SVGNS, 'path'); p.setAttribute('d', d); s.appendChild(p); });
    return s;
  }

  let ctx = null; // { chat, call, toast, copy, scrollDown, sendText, resend, editLast, isBusy }
  const S = { group: null, running: null, approvals: [], queue: [], pinned: true, jump: null, lastUser: null, lastAnswer: null };

  function btn(cls, label, iconName, onClick, title) {
    const b = el('button', cls);
    b.type = 'button';
    if (iconName) b.appendChild(icon(iconName));
    if (label) b.appendChild(el('span', '', label));
    if (title) { b.title = title; b.setAttribute('aria-label', title); }
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  // -- hover actions and timestamp -------------------------------------------------------
  function actionBar(items) {
    const bar = el('div', 'msg-actions');
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Message actions');
    const now = new Date();
    const t = el('time', 'stamp', now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }));
    t.setAttribute('datetime', now.toISOString());
    t.title = now.toLocaleString('en-US');
    bar.appendChild(t);
    items.forEach((it) => {
      const b = btn('act' + (it.latest ? ' act-latest' : ''), it.label, it.icon, null, it.title);
      b.addEventListener('click', () => it.run(b));
      bar.appendChild(b);
    });
    return bar;
  }
  function flashLabel(b, text) {
    const s = b.querySelector('span');
    if (!s) return;
    const old = s.textContent;
    s.textContent = text;
    setTimeout(() => { s.textContent = old; }, 1400);
  }
  function mark(prev, wrap, key) { if (S[key]) S[key].classList.remove('is-latest'); wrap.classList.add('is-latest'); S[key] = wrap; return prev; }

  // -- user message (+ attachments) --------------------------------------------------------
  function attachmentRow(paths) {
    const row = el('div', 'msg-files');
    (paths || []).forEach((p) => {
      if (isImagePath(p)) {
        const b = el('button', 'thumb');
        b.type = 'button';
        b.setAttribute('aria-label', 'Open image ' + baseName(p));
        b.title = baseName(p);
        b.appendChild(el('span', 'thumb-name', baseName(p)));
        row.appendChild(b);
        ctx.call('imageData', { path: p }).then((url) => {
          const img = el('img');
          img.alt = baseName(p);
          img.src = url;
          b.textContent = '';
          b.appendChild(img);
          b.addEventListener('click', () => openLightbox(url, baseName(p), b));
        }).catch(() => { b.classList.add('thumb-missing'); });
      } else {
        const c = el('span', 'file-chip', baseName(p));
        c.title = p;
        c.dataset.path = p; // Studio: click to preview the file
        row.appendChild(c);
      }
    });
    return row;
  }
  function userMessage(text, files, opts) {
    const wrap = el('div', 'msg msg-user' + (opts && opts.pending ? ' pending' : ''));
    const col = el('div', 'msg-col');
    col.appendChild(el('div', 'bubble', text));
    if (files && files.length) col.appendChild(attachmentRow(files));
    wrap._text = text;
    if (!(opts && (opts.pending || opts.plain))) {
      col.appendChild(actionBar([
        { label: 'Copy', icon: 'copy', title: 'Copy message', run: (b) => { ctx.copy(text); flashLabel(b, 'Copied'); } },
        { label: 'Edit', icon: 'pencil', title: 'Edit and resend this message', latest: true, run: () => ctx.editLast(text, wrap) },
      ]));
      mark(null, wrap, 'lastUser');
    }
    wrap.appendChild(col);
    return wrap;
  }

  // -- answer actions ---------------------------------------------------------------------
  function answerActions(wrap, getText) {
    const bar = actionBar([
      { label: 'Copy', icon: 'copy', title: 'Copy answer', run: (b) => { ctx.copy(getText()); flashLabel(b, 'Copied'); } },
      { label: 'Retry', icon: 'retry', title: 'Send the last prompt again', latest: true, run: () => ctx.resend() },
    ]);
    wrap.appendChild(bar);
    mark(null, wrap, 'lastAnswer');
  }

  // -- quick replies -----------------------------------------------------------------------
  function renderOptions(host, options) {
    const old = host.querySelector(':scope > .options');
    if (old) old.remove();
    if (!options.length) return;
    const box = el('div', 'options');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Quick replies');
    const picked = new Set();
    let multi = false;
    const chips = [];
    const sendBtn = btn('btn btn-primary opt-send', 'Send', null, null);
    sendBtn.hidden = true;
    const multiBtn = btn('opt-multi', 'Pick several', null, null, 'Pick several replies, then send them together');
    multiBtn.setAttribute('aria-pressed', 'false');
    const sync = () => {
      chips.forEach((c) => c.setAttribute('aria-pressed', String(picked.has(c.dataset.v))));
      sendBtn.hidden = !multi;
      sendBtn.disabled = picked.size === 0;
      sendBtn.firstChild.textContent = picked.size ? `Send ${picked.size}` : 'Send';
      multiBtn.setAttribute('aria-pressed', String(multi));
    };
    const done = (text) => {
      box.classList.add('used');
      box.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      box.appendChild(el('span', 'opt-note', 'Sent: ' + text));
      ctx.sendText(text);
    };
    options.forEach((o) => {
      const c = el('button', 'opt', o);
      c.type = 'button';
      c.dataset.v = o;
      c.setAttribute('aria-pressed', 'false');
      c.addEventListener('click', (ev) => {
        if (multi || ev.ctrlKey || ev.metaKey || ev.shiftKey) {
          multi = true;
          if (picked.has(o)) picked.delete(o); else picked.add(o);
          sync();
        } else done(o);
      });
      chips.push(c);
      box.appendChild(c);
    });
    if (options.length > 1) box.appendChild(multiBtn);
    box.appendChild(sendBtn);
    multiBtn.addEventListener('click', () => { multi = !multi; if (!multi) picked.clear(); sync(); });
    sendBtn.addEventListener('click', () => { if (picked.size) done(options.filter((o) => picked.has(o)).join(', ')); });
    host.appendChild(box);
  }

  // -- tool steps -------------------------------------------------------------------------
  function newGroup() {
    const g = { steps: [] };
    g.el = el('div', 'tgroup');
    g.head = el('button', 'tgroup-head');
    g.head.type = 'button';
    g.head.setAttribute('aria-expanded', 'false');
    g.spin = el('span', 'spin');
    g.spin.setAttribute('aria-hidden', 'true');
    g.title = el('span', 'tgroup-title');
    g.info = el('span', 'tgroup-info');
    g.head.appendChild(g.spin);
    g.head.appendChild(g.title);
    g.head.appendChild(g.info);
    g.head.appendChild(icon('chev', 'tgroup-chev'));
    g.list = el('div', 'tgroup-list');
    g.list.hidden = true;
    g.head.addEventListener('click', () => {
      const open = g.head.getAttribute('aria-expanded') !== 'true';
      g.head.setAttribute('aria-expanded', String(open));
      g.list.hidden = !open;
      g.el.classList.toggle('open', open);
    });
    g.el.appendChild(g.head);
    g.el.appendChild(g.list);
    ctx.append(g.el);
    return g;
  }
  function refreshGroup(g) {
    const n = g.steps.length;
    const run = g.steps.find((s) => s.state === 'running');
    const failed = g.steps.filter((s) => s.state === 'failed').length;
    const total = g.steps.reduce((a, s) => a + (s.ms || 0), 0);
    g.title.textContent = `${n} ${n === 1 ? 'step' : 'steps'}`;
    g.info.textContent = run ? `running: ${run.name}` : (failed ? `${failed} failed` : fmtDuration(total));
    g.el.dataset.state = run ? 'running' : (failed ? 'failed' : 'done');
  }
  function toolCall(name, detail) {
    settle('done');
    if (!S.group || S.group.el !== ctx.chat.lastElementChild) S.group = newGroup();
    const g = S.group;
    const s = { name, detail: detail || '', state: 'running', t0: Date.now(), ms: 0 };
    const row = el('button', 'tstep');
    row.type = 'button';
    row.setAttribute('aria-expanded', 'false');
    row.appendChild(icon(toolKind(name), 'tstep-kind'));
    row.appendChild(el('span', 'tstep-name', name));
    row.appendChild(el('span', 'tstep-detail', s.detail));
    s.stateEl = el('span', 'tstep-state');
    s.timeEl = el('span', 'tstep-time');
    row.appendChild(s.stateEl);
    row.appendChild(s.timeEl);
    row.addEventListener('click', () => { const o = row.getAttribute('aria-expanded') !== 'true'; row.setAttribute('aria-expanded', String(o)); row.classList.toggle('open', o); });
    if (s.detail) row.title = s.detail;
    s.row = row;
    paintStep(s);
    g.steps.push(s);
    g.list.appendChild(row);
    S.running = { s, g };
    refreshGroup(g);
    ctx.scrollDown();
  }
  function paintStep(s) {
    s.row.dataset.state = s.state;
    s.stateEl.textContent = '';
    if (s.state === 'running') { const sp = el('span', 'spin'); sp.setAttribute('aria-hidden', 'true'); s.stateEl.appendChild(sp); s.stateEl.appendChild(el('span', 'sr-only', 'running')); }
    else if (s.state === 'failed') { s.stateEl.appendChild(icon('x')); s.stateEl.appendChild(el('span', 'sr-only', s.note || 'failed')); }
    else { s.stateEl.appendChild(icon('check')); s.stateEl.appendChild(el('span', 'sr-only', 'done')); }
    s.timeEl.textContent = s.state === 'running' ? '' : fmtDuration(s.ms);
  }
  /** Close the running step: 'done' when the next event proves it finished, 'failed' when the run errored or was stopped. */
  function settle(state, note) {
    const r = S.running;
    if (!r) return;
    S.running = null;
    r.s.state = state;
    r.s.note = note;
    r.s.ms = Date.now() - r.s.t0;
    paintStep(r.s);
    refreshGroup(r.g);
  }

  // -- diff block --------------------------------------------------------------------------
  const DIFF_COLLAPSE_AT = 16;
  function diffBlock(ev) {
    const lines = (ev.lines || []).map(String);
    const { add, del } = diffStats(lines);
    const box = el('div', 'dblock');
    const head = el('div', 'dblock-head');
    head.appendChild(icon('edit', 'dblock-ico'));
    head.appendChild(el('span', 'dblock-name', ev.name));
    head.lastChild.title = String(ev.name);
    const st = el('span', 'dblock-stats');
    st.appendChild(el('span', 'st-add', '+' + add));
    st.appendChild(el('span', 'st-del', '\u2212' + del));
    head.appendChild(st);
    const copy = btn('act dblock-copy', 'Copy', 'copy', () => { ctx.copy(lines.join('\n')); flashLabel(copy, 'Copied'); }, 'Copy diff');
    head.appendChild(copy);
    const long = lines.length > DIFF_COLLAPSE_AT;
    const pre = el('pre', 'dblock-body');
    pre.tabIndex = 0;
    pre.setAttribute('aria-label', 'Proposed change to ' + ev.name);
    lines.forEach((l) => { pre.appendChild(el('span', 'dl dl-' + diffLineKind(l), l + '\n')); });
    if (ev.truncated) pre.appendChild(el('span', 'dl dl-note', `\u2026 truncated ${ev.truncated} lines`));
    if (long) {
      box.classList.add('collapsed');
      const tog = btn('act dblock-toggle', `Show all ${lines.length}`, 'chev', null, 'Expand or collapse the diff');
      tog.setAttribute('aria-expanded', 'false');
      tog.addEventListener('click', () => {
        const open = box.classList.toggle('collapsed') === false;
        tog.setAttribute('aria-expanded', String(open));
        tog.querySelector('span').textContent = open ? 'Collapse' : `Show all ${lines.length}`;
      });
      head.appendChild(tog);
    }
    const rv = root.jadeApp && root.jadeApp.review;
    if (rv) { head.insertBefore(rv.fileActions({ path: String(ev.name) }), copy); rv.decorate(pre, String(ev.name), lines); }
    box.appendChild(head);
    box.appendChild(pre);
    return box;
  }

  // -- approval ------------------------------------------------------------------------------
  function approvalCard(ev) {
    const c = el('div', 'card approval');
    c.setAttribute('role', 'group');
    c.setAttribute('aria-label', 'Approval needed');
    c.dataset.approvalId = String(ev.approval_id);
    c.appendChild(el('p', 'card-title', 'Approval needed'));
    const who = ev.agent_id && root.jadeApp && root.jadeApp.agents ? root.jadeApp.agents.labelOf(ev.agent_id) : '';
    if (ev.agent_id) c.appendChild(el('p', 'approval-agent', 'Agent: ' + (who || ev.agent_id)));
    c.appendChild(el('p', 'approval-text', String(ev.prompt || '').replace(/\s+\[y\]es.*$/, '')));
    const row = el('div', 'row');
    const choices = orderChoices(ev.choices || ['y', 'n']);
    const btns = [];
    const lock = (on) => btns.forEach((x) => { x.disabled = on; });
    const resolve = (text) => { c.classList.add('resolved'); lock(true); c.appendChild(el('p', 'approval-result', text)); S.approvals = S.approvals.filter((x) => x !== c); if (root.jadeApp && root.jadeApp.emit) root.jadeApp.emit('approval:resolved', ev.approval_id); };
    const answer = async (ch, label) => {
      lock(true);
      try { await ctx.call('approve', { approvalId: ev.approval_id, answer: ch }); resolve('You chose: ' + label); }
      catch (e) { ctx.toast(e.message); lock(false); }
    };
    choices.forEach((ch) => {
      const label = APPROVAL_LABEL[ch] || ch;
      const b = el('button', ch === 'y' ? 'btn btn-primary' : 'btn btn-ghost', label);
      b.type = 'button';
      b.dataset.key = ch;
      b.addEventListener('click', () => answer(ch, label));
      btns.push(b);
      row.appendChild(b);
    });
    if (!choices.length) {
      const input = el('input');
      input.type = 'text';
      input.maxLength = 2000;
      input.setAttribute('aria-label', 'Your answer');
      const b = el('button', 'btn btn-primary', 'Answer');
      b.type = 'button';
      b.addEventListener('click', () => answer(input.value, 'answered'));
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); b.click(); } });
      btns.push(b);
      row.appendChild(input);
      row.appendChild(b);
    }
    if (choices.length) c.appendChild(el('p', 'approval-hint', 'Keys: Y approve once' + (choices.includes('a') ? ', A always' : '') + ', N reject'));
    c.addEventListener('keydown', (e) => {
      if (e.target && e.target.tagName === 'INPUT') return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const k = e.key.toLowerCase();
      const hit = btns.find((b) => b.dataset.key === k);
      if (hit && !hit.disabled) { e.preventDefault(); hit.click(); return; }
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const i = btns.indexOf(document.activeElement);
        if (i >= 0) { e.preventDefault(); btns[(i + (e.key === 'ArrowRight' ? 1 : btns.length - 1)) % btns.length].focus(); }
      }
    });
    c.appendChild(row);
    c._expire = () => { if (!c.classList.contains('resolved')) { c.classList.add('resolved'); lock(true); c.appendChild(el('p', 'approval-result', 'Expired: the run ended.')); } };
    S.approvals.push(c);
    ctx.append(c);
    if (btns[0]) btns[0].focus({ preventScroll: true });
    return c;
  }
  function expireApprovals() { S.approvals.slice().forEach((c) => c._expire()); S.approvals = []; }

  // -- queued steering ----------------------------------------------------------------------
  function enqueue(text, files, send) {
    const item = { text, files, send };
    item.el = userMessage(text, files, { pending: true });
    const col = item.el.firstChild;
    const note = el('div', 'pending-note');
    note.appendChild(el('span', '', 'Queued. Jade gets it when this run ends.'));
    const x = btn('act', 'Cancel', 'close', () => { S.queue = S.queue.filter((q) => q !== item); item.el.remove(); ctx.queueChanged(); }, 'Remove the queued message');
    note.appendChild(x);
    col.appendChild(note);
    S.queue.push(item);
    ctx.append(item.el);
    ctx.queueChanged();
  }
  /** Take every queued message as one steering message. */
  function takeQueue() {
    if (!S.queue.length) return null;
    const items = S.queue;
    S.queue = [];
    items.forEach((q) => q.el.remove());
    ctx.queueChanged();
    return { text: items.map((q) => q.text).join('\n\n'), files: items.flatMap((q) => q.files || []) };
  }
  const queueSize = () => S.queue.length;

  // -- lightbox -----------------------------------------------------------------------------
  let lb = null;
  function openLightbox(url, name, opener) {
    if (!lb) {
      lb = el('dialog', 'lightbox');
      lb.setAttribute('aria-label', 'Image preview');
      lb.appendChild(el('img', 'lightbox-img'));
      lb.appendChild(el('p', 'lightbox-cap'));
      const x = btn('lightbox-close', 'Close', 'close', () => lb.close(), 'Close preview');
      lb.appendChild(x);
      lb.addEventListener('click', (e) => { if (e.target === lb) lb.close(); });
      lb.addEventListener('close', () => { if (lb._opener && lb._opener.isConnected) lb._opener.focus(); });
      document.body.appendChild(lb);
    }
    lb.querySelector('img').src = url;
    lb.querySelector('img').alt = name;
    lb.querySelector('p').textContent = name;
    lb._opener = opener;
    lb.showModal();
  }

  // -- scrolling ----------------------------------------------------------------------------
  function initScroll() {
    const chat = ctx.chat;
    const main = chat.parentElement;
    const composer = main.querySelector('.composer');
    const jump = btn('jump', 'Jump to latest', 'down', () => { S.pinned = true; chat.scrollTo({ top: chat.scrollHeight, behavior: 'smooth' }); }, 'Jump to the latest message');
    jump.hidden = true;
    jump.setAttribute('data-audit-ignore', ''); // a floating button over the messages by design (the responsive audit skips it)
    main.appendChild(jump);
    S.jump = jump;
    const place = () => { jump.style.bottom = ((composer ? composer.offsetHeight : 96) + 16) + 'px'; };
    chat.addEventListener('scroll', () => {
      S.pinned = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 64;
      jump.hidden = S.pinned;
      place();
    }, { passive: true });
    if (window.ResizeObserver && composer) new ResizeObserver(place).observe(composer);
    place();
  }

  function init(c) { ctx = c; initScroll(); }

  root.JadeChat = Object.assign({}, pure, {
    init, userMessage, answerActions, renderOptions, toolCall, settle, diffBlock, approvalCard, expireApprovals,
    enqueue, takeQueue, queueSize, isPinned: () => S.pinned, resetTools: () => { S.group = null; S.running = null; S.lastUser = null; S.lastAnswer = null; S.queue = []; },
  });
}(typeof window !== 'undefined' ? window : globalThis));
