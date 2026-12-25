/* Jade Desktop shell: sessions sidebar (search, date groups, pins, rename, delete, menu), collapsible sidebar,
   command palette (Ctrl+K), notification center, shortcut help (Ctrl+/).
   Builds every node with textContent; talks to the app only through window.jadeApp and window.jade. */
(function () {
  'use strict';

  // -- pure helpers (also exported for the node tests) ---------------------------------------
  const GROUPS = ['Today', 'Yesterday', 'This week', 'Older'];

  /** Subsequence match score. 0 = no match; higher is better (consecutive letters and word starts count more). */
  function fuzzyScore(query, text) {
    const q = String(query || '').toLowerCase().replace(/\s+/g, '');
    const t = String(text || '').toLowerCase();
    if (!q) return 1;
    let qi = 0, score = 0, last = -2;
    for (let i = 0; i < t.length && qi < q.length; i += 1) {
      if (t[i] !== q[qi]) continue;
      score += i === last + 1 ? 3 : 1;
      if (i === 0 || ' -_/.:'.includes(t[i - 1])) score += 2;
      last = i;
      qi += 1;
    }
    return qi === q.length ? score : 0;
  }

  function parseTime(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(String(s || ''));
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)) : null;
  }

  function dayGroup(time, now) {
    const d = parseTime(time);
    if (!d) return 'Older';
    const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((start(now) - start(d)) / 86400000);
    if (days <= 0) return 'Today';
    if (days === 1) return 'Yesterday';
    return days <= 6 ? 'This week' : 'Older';
  }

  function filterSessions(list, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return list.slice();
    return list.filter((h) => `${h.title || ''} ${h.project || ''}`.toLowerCase().includes(q));
  }

  /** [{name, items}] with Pinned first, then Today / Yesterday / This week / Older. Empty groups are dropped. */
  function groupSessions(list, now) {
    const out = [];
    const pinned = list.filter((h) => h.pinned);
    if (pinned.length) out.push({ name: 'Pinned', items: pinned });
    const rest = list.filter((h) => !h.pinned);
    GROUPS.forEach((g) => {
      const items = rest.filter((h) => dayGroup(h.time, now) === g);
      if (items.length) out.push({ name: g, items });
    });
    return out;
  }

  function rankActions(actions, query) {
    return actions.map((a, i) => ({ a, i, s: fuzzyScore(query, a.label + ' ' + (a.group || '')) })).filter((x) => x.s > 0)
      .sort((x, y) => y.s - x.s || x.i - y.i).map((x) => x.a);
  }

  const lib = { fuzzyScore, parseTime, dayGroup, filterSessions, groupSessions, rankActions };
  if (typeof module === 'object' && module && module.exports) module.exports = lib;
  if (typeof document === 'undefined') return;

  // -- DOM ---------------------------------------------------------------------------------
  const api = window.jade;
  const hooks = window.jadeApp = window.jadeApp || {};
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const btn = (cls, text, label) => { const b = el('button', cls, text); b.type = 'button'; if (label) b.setAttribute('aria-label', label); return b; };
  const MAC = /mac/i.test(navigator.platform || '');
  const MOD = MAC ? '\u2318' : 'Ctrl';
  const act = () => hooks.actions || {};
  const appState = () => hooks.state || {};
  const toast = (t) => (act().toast ? act().toast(t) : undefined);
  async function call(name, payload) {
    const r = await api[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  function otherModalOpen(except) {
    return Array.from(document.querySelectorAll('dialog[open]')).some((d) => d !== except);
  }

  // ---- sessions sidebar
  const sx = { list: [], query: '', editing: null, pending: null, current: null, menu: null };
  const ul = $('history');
  const search = el('input', 'sx-search');
  search.type = 'search';
  search.placeholder = 'Search sessions';
  search.setAttribute('aria-label', 'Search sessions');
  search.autocomplete = 'off';
  ul.parentNode.insertBefore(search, ul);
  search.addEventListener('input', () => { sx.query = search.value; renderSessions(); });
  search.addEventListener('keydown', (e) => { if (e.key === 'Escape' && search.value) { e.stopPropagation(); search.value = ''; sx.query = ''; renderSessions(); } });

  function fmtTime(s) {
    const d = parseTime(s);
    if (!d) return '';
    const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    return dayGroup(s, new Date()) === 'Today' || dayGroup(s, new Date()) === 'Yesterday' ? hm : `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${hm}`;
  }

  async function reload() { try { await act().loadHistory(); } catch (e) { toast(e.message); } }
  async function setPinned(h, pinned) {
    try { await call('pinSession', { sessionId: h.id, pinned }); await reload(); } catch (e) { toast(e.message); }
  }

  function startEdit(h) { sx.editing = h.id; renderSessions(); const i = ul.querySelector('.sx-edit'); if (i) { i.focus(); i.select(); } }
  async function finishEdit(h, input, save) {
    if (sx.editing !== h.id) return;
    sx.editing = null;
    const title = input.value.trim();
    if (save && title && title !== h.title) {
      try { await call('renameSession', { sessionId: h.id, title }); toast('Renamed.'); await reload(); return; } catch (e) { toast(e.message); }
    }
    renderSessions();
  }

  const confirmDlg = el('dialog', 'modal modal-danger');
  confirmDlg.setAttribute('aria-labelledby', 'sx-del-title');
  (function () {
    const form = el('form', 'modal-body');
    form.method = 'dialog';
    const t = el('h2', 'modal-title', 'Delete this session?');
    t.id = 'sx-del-title';
    form.appendChild(t);
    form.appendChild(el('p', '', ''));
    form.lastChild.id = 'sx-del-text';
    const row = el('div', 'modal-actions');
    const no = el('button', 'btn btn-ghost', 'Keep it');
    no.value = 'cancel';
    no.autofocus = true;
    const yes = el('button', 'btn btn-danger', 'Delete');
    yes.value = 'yes';
    row.appendChild(no);
    row.appendChild(yes);
    form.appendChild(row);
    confirmDlg.appendChild(form);
    document.body.appendChild(confirmDlg);
  }());
  async function askDelete(h) {
    $('sx-del-text').textContent = `"${h.title || 'Untitled'}" is removed from this computer. This cannot be undone.`;
    confirmDlg.returnValue = '';
    confirmDlg.showModal();
    await new Promise((res) => confirmDlg.addEventListener('close', res, { once: true }));
    if (confirmDlg.returnValue !== 'yes') return;
    try {
      await call('deleteSession', { sessionId: h.id });
      if (sx.current === h.id) sx.current = null;
      toast('Session deleted.');
      await reload();
    } catch (e) { toast(e.message); }
  }

  function closeMenu() {
    if (!sx.menu) return;
    const { node, opener } = sx.menu;
    node.remove();
    sx.menu = null;
    document.removeEventListener('pointerdown', onDocDown, true);
    if (opener && opener.isConnected) opener.focus();
  }
  function onDocDown(e) { if (sx.menu && !sx.menu.node.contains(e.target)) closeMenu(); }
  function openMenu(h, x, y, opener) {
    closeMenu();
    const m = el('div', 'sx-menu');
    m.setAttribute('role', 'menu');
    m.setAttribute('aria-label', 'Session actions');
    const items = [
      ['Rename', () => startEdit(h)],
      [h.pinned ? 'Unpin' : 'Pin to top', () => setPinned(h, !h.pinned)],
      ...(hooks.runtime && hooks.runtime.exportSession ? [['Export trajectory', () => hooks.runtime.exportSession(h)]] : []),
      ['Delete\u2026', () => askDelete(h), 'danger'],
    ];
    items.forEach(([label, fn, cls]) => {
      const b = btn('sx-item' + (cls ? ' ' + cls : ''), label);
      b.setAttribute('role', 'menuitem');
      b.addEventListener('click', () => { closeMenu(); fn(); });
      m.appendChild(b);
    });
    m.addEventListener('keydown', (e) => {
      const all = Array.from(m.querySelectorAll('.sx-item'));
      const i = all.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length].focus(); }
      else if (e.key === 'Tab') { e.preventDefault(); closeMenu(); }
    });
    document.body.appendChild(m);
    const r = m.getBoundingClientRect();
    m.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
    m.style.top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + 'px';
    sx.menu = { node: m, opener };
    document.addEventListener('pointerdown', onDocDown, true);
    m.querySelector('.sx-item').focus();
  }

  function sessionRow(h) {
    const li = el('li', 'sx-row' + (h.pinned ? ' pinned' : ''));
    if (sx.editing === h.id) {
      const input = el('input', 'sx-edit');
      input.type = 'text';
      input.value = h.title || '';
      input.maxLength = 200;
      input.setAttribute('aria-label', 'Session name. Enter saves, Escape cancels.');
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); finishEdit(h, input, true); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finishEdit(h, input, false); }
      });
      input.addEventListener('blur', () => finishEdit(h, input, false));
      li.appendChild(input);
      return li;
    }
    const main = btn('sx-main');
    main.appendChild(el('span', 'h-title', h.title || 'Untitled'));
    if (h.live) main.appendChild(el('span', 'st st-ok sx-tag', 'live'));
    if ((h.tags || []).includes('scheduled')) main.appendChild(el('span', 'st st-idle sx-tag', 'scheduled'));
    if ((h.tags || []).includes('telegram')) main.appendChild(el('span', 'st st-idle sx-tag', 'telegram'));
    main.appendChild(el('span', 'h-meta', [fmtTime(h.time), h.project, h.status].filter(Boolean).join(' \u00b7 ')));
    if (sx.current === h.id) main.setAttribute('aria-current', 'true');
    main.addEventListener('click', () => { act().openSession(h.id).then(() => renderSessions()).catch((e) => toast(e.message)); });
    main.addEventListener('dblclick', () => startEdit(h));
    main.addEventListener('keydown', (e) => { if (e.key === 'F2') { e.preventDefault(); startEdit(h); } });
    const star = btn('sx-star' + (h.pinned ? ' on' : ''), h.pinned ? '\u2605' : '\u2606', (h.pinned ? 'Unpin ' : 'Pin ') + (h.title || 'session'));
    star.setAttribute('aria-pressed', String(!!h.pinned));
    star.addEventListener('click', () => setPinned(h, !h.pinned));
    const more = btn('sx-more', '\u2026', 'Actions for ' + (h.title || 'session'));
    more.setAttribute('aria-haspopup', 'menu');
    more.addEventListener('click', () => { const r = more.getBoundingClientRect(); openMenu(h, r.left, r.bottom + 4, more); });
    li.addEventListener('contextmenu', (e) => { e.preventDefault(); openMenu(h, e.clientX, e.clientY, main); });
    li.appendChild(main);
    li.appendChild(star);
    li.appendChild(more);
    return li;
  }

  function renderSessions(list) {
    if (list) { sx.list = list; if (sx.editing) { sx.pending = true; return; } }
    sx.pending = null;
    ul.textContent = '';
    if (!sx.list.length) { ul.appendChild(el('li', 'h-empty', 'No sessions yet')); return; }
    const shown = filterSessions(sx.list, sx.query);
    if (!shown.length) { ul.appendChild(el('li', 'h-empty', 'No session matches')); return; }
    groupSessions(shown, new Date()).forEach((g) => {
      const head = el('li', 'sx-group', g.name);
      head.setAttribute('role', 'presentation');
      ul.appendChild(head);
      g.items.forEach((h) => ul.appendChild(sessionRow(h)));
    });
  }
  ul.addEventListener('focusout', () => { if (sx.pending && !sx.editing) renderSessions(); });

  // ---- collapsible sidebar
  const appRoot = $('app');
  const KEY_SIDE = 'jade.sidebar.collapsed';
  const top = document.querySelector('.top');
  const sideBtn = btn('icon-btn sx-side-btn', '\u2630', 'Hide sidebar');
  sideBtn.setAttribute('aria-controls', 'sidebar');
  document.querySelector('.side').id = 'sidebar';
  function setSidebar(collapsed, remember) {
    appRoot.classList.toggle('side-collapsed', collapsed);
    sideBtn.setAttribute('aria-expanded', String(!collapsed));
    sideBtn.setAttribute('aria-label', collapsed ? 'Show sidebar' : 'Hide sidebar');
    sideBtn.title = (collapsed ? 'Show' : 'Hide') + ' sidebar (' + MOD + '+B)';
    if (remember) { try { localStorage.setItem(KEY_SIDE, collapsed ? '1' : '0'); } catch (e) { /* storage off */ } }
  }
  function toggleSidebar() { setSidebar(!appRoot.classList.contains('side-collapsed'), true); }
  top.insertBefore(sideBtn, top.firstChild);
  sideBtn.addEventListener('click', toggleSidebar);
  let saved = false;
  try { saved = localStorage.getItem(KEY_SIDE) === '1'; } catch (e) { /* storage off */ }
  setSidebar(saved, false);

  // ---- notification center
  const notes = [];
  let noteSeq = 0;
  const bell = btn('icon-btn sx-bell', '', 'Notifications');
  bell.setAttribute('aria-haspopup', 'dialog');
  bell.setAttribute('aria-expanded', 'false');
  const SVG = 'http://www.w3.org/2000/svg';
  const bellIcon = document.createElementNS(SVG, 'svg');
  bellIcon.setAttribute('viewBox', '0 0 24 24');
  bellIcon.setAttribute('width', '16');
  bellIcon.setAttribute('height', '16');
  bellIcon.setAttribute('aria-hidden', 'true');
  const bellPath = document.createElementNS(SVG, 'path');
  bellPath.setAttribute('d', 'M12 3a6 6 0 0 0-6 6v4l-2 3h16l-2-3V9a6 6 0 0 0-6-6zm-2 15a2 2 0 0 0 4 0');
  bellPath.setAttribute('fill', 'none');
  bellPath.setAttribute('stroke', 'currentColor');
  bellPath.setAttribute('stroke-width', '1.8');
  bellPath.setAttribute('stroke-linejoin', 'round');
  bellIcon.appendChild(bellPath);
  const badge = el('span', 'sx-badge');
  badge.hidden = true;
  bell.appendChild(bellIcon);
  bell.appendChild(badge);
  const kbdBtn = btn('sx-kbd', MOD + ' K', 'Open the command palette');
  kbdBtn.title = 'Command palette (' + MOD + '+K)';
  const right = el('div', 'sx-top-right');
  right.appendChild(kbdBtn);
  right.appendChild(bell);
  top.appendChild(right);

  const pop = el('div', 'sx-pop');
  pop.hidden = true;
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Notifications');
  document.body.appendChild(pop);

  const unread = () => notes.filter((n) => !n.read).length;
  function renderBell() {
    const n = unread();
    badge.hidden = n === 0;
    badge.textContent = n > 99 ? '99+' : String(n);
    bell.setAttribute('aria-label', n ? `Notifications, ${n} unread` : 'Notifications');
  }
  function renderPop() {
    pop.textContent = '';
    const head = el('div', 'sx-pop-head');
    head.appendChild(el('p', 'label', 'Notifications'));
    const read = btn('sx-link', 'Mark all read');
    read.addEventListener('click', () => { notes.forEach((n) => { n.read = true; }); renderBell(); renderPop(); });
    const clear = btn('sx-link', 'Clear');
    clear.addEventListener('click', () => { notes.length = 0; renderBell(); renderPop(); });
    head.appendChild(read);
    head.appendChild(clear);
    pop.appendChild(head);
    if (!notes.length) { pop.appendChild(el('p', 'sx-empty', 'Nothing yet. Finished runs, errors and approvals show up here.')); return; }
    const list = el('ul', 'sx-notes');
    notes.forEach((n) => {
      const li = el('li');
      const b = btn('sx-note ' + n.kind + (n.read ? '' : ' unread'));
      b.appendChild(el('span', 'sx-note-kind', { done: 'FINISHED', error: 'ERROR', approval: 'APPROVAL' }[n.kind] || 'INFO'));
      b.appendChild(el('span', 'sx-note-title', n.title));
      if (n.body) b.appendChild(el('span', 'sx-note-body', n.body));
      b.appendChild(el('span', 'sx-note-time', n.time + (n.project ? ' \u00b7 ' + n.project : '')));
      b.addEventListener('click', () => { n.read = true; renderBell(); closePop(); jumpTo(n); });
      li.appendChild(b);
      list.appendChild(li);
    });
    pop.appendChild(list);
  }
  function openPop() {
    renderPop();
    pop.hidden = false;
    bell.setAttribute('aria-expanded', 'true');
    const first = pop.querySelector('.sx-note, .sx-link');
    if (first) first.focus();
  }
  function closePop(focusBell) {
    if (pop.hidden) return;
    pop.hidden = true;
    bell.setAttribute('aria-expanded', 'false');
    if (focusBell) bell.focus();
  }
  bell.addEventListener('click', () => (pop.hidden ? openPop() : closePop(true)));
  pop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePop(true); } });
  document.addEventListener('pointerdown', (e) => { if (!pop.hidden && !pop.contains(e.target) && !bell.contains(e.target)) closePop(); }, true);

  // A running session is written to history only when it closes, so a note jumps to the live chat
  // (or to the saved session when it already has an id).
  function jumpTo(n) {
    if (n.sessionId) { sx.current = n.sessionId; renderSessions(); act().openSession(n.sessionId).catch((e) => toast(e.message)); return; }
    const a = act();
    if (a.focusComposer) a.focusComposer();
  }
  function notify(kind, title, body) {
    const d = new Date();
    const s = appState();
    const n = { id: ++noteSeq, kind, title, body: String(body || '').slice(0, 200), read: false, project: s.root ? s.root.split(/[\\/]/).filter(Boolean).pop() : '',
      time: String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'), sessionId: null };
    notes.unshift(n);
    if (notes.length > 50) notes.pop();
    renderBell();
    if (!pop.hidden) renderPop();
    if (!document.hasFocus() && api.notify) api.notify({ title, body: n.body || title }).catch(() => {});
  }
  hooks.on('event', (ev) => {
    if (ev.event === 'done') {
      if (ev.status === 'done') notify('done', 'Run finished', 'Jade completed the task.');
      else if (ev.status !== 'interrupted') notify('error', 'Run stopped', ev.detail || ev.status);
    } else if (ev.event === 'error' && ev.reply_to === undefined) notify('error', 'Error', ev.message);
    else if (ev.event === 'approval_request') notify('approval', 'Approval needed', String(ev.prompt || '').replace(/\s+/g, ' ').slice(0, 140));
  });
  renderBell();

  // ---- dialogs: palette and shortcut help
  function mkDialog(cls, label) {
    const d = el('dialog', cls);
    d.setAttribute('aria-label', label);
    document.body.appendChild(d);
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
    return d;
  }
  const palette = mkDialog('modal sx-palette', 'Command palette');
  const pInput = el('input', 'sx-pal-input');
  pInput.type = 'text';
  pInput.placeholder = 'Type a command or a session name';
  pInput.autocomplete = 'off';
  pInput.setAttribute('role', 'combobox');
  pInput.setAttribute('aria-expanded', 'true');
  pInput.setAttribute('aria-controls', 'sx-pal-list');
  pInput.setAttribute('aria-label', 'Command palette');
  const pList = el('ul', 'sx-pal-list');
  pList.id = 'sx-pal-list';
  pList.setAttribute('role', 'listbox');
  const pHint = el('p', 'sx-pal-hint', '\u2191\u2193 to move \u00b7 Enter to run \u00b7 Esc to close');
  palette.appendChild(pInput);
  palette.appendChild(pList);
  palette.appendChild(pHint);
  let pActions = [];
  let pShown = [];
  let pIndex = 0;

  function buildActions() {
    const a = act();
    const s = appState();
    const list = [
      { label: 'New chat', group: 'Chat', hint: '', icon: 'chat', run: () => a.newChat() },
      { label: 'Choose the AI\u2026', group: 'AI', run: () => a.chooseAI() },
    ];
    [['claude', 'Claude Code'], ['codex', 'Codex'], ['kiro', 'Kiro'], ['gemini', 'Gemini CLI'], ['opencode', 'OpenCode'], ['copilot', 'Copilot CLI'], ['aider', 'Aider'], ['goose', 'Goose'], ['amp', 'Amp'], ['qwen', 'Qwen Code'], ['grok', 'Grok Build'], ['custom', 'Custom CLI'], ['api', 'API key']].forEach(([name, nice]) => {
      list.push({ label: 'Use ' + nice, group: 'AI', hint: s.backend === name ? 'current' : '', run: () => a.useBackend(name) });
    });
    [['read', 'plan (read only)'], ['edit', 'auto (edits files)'], ['yolo', 'yolo (no approvals)']].forEach(([mode, nice]) => {
      list.push({ label: 'Permission mode: ' + nice, group: 'Mode', hint: s.access === mode ? 'current' : '', run: () => a.setAccess(mode) });
    });
    ['single', 'parallel'].forEach((mode) => {
      list.push({ label: 'Agents: ' + mode, group: 'Agents', hint: hooks.agents && hooks.agents.mode() === mode ? 'current' : '', run: () => a.setAgents(mode) });
    });
    list.push({ label: 'Open Settings', group: 'App', hint: '', icon: 'settings', run: () => a.openSettings() });
    [['memory', 'Memory'], ['skills', 'Skills'], ['board', 'Board'], ['connections', 'Connections'], ['mcp', 'MCP servers'], ['schedules', 'Schedules'], ['gateway', 'Gateway'], ['cli', 'Jade CLI'], ['reports', 'Reports'], ['recall', 'Search sessions'], ['usage', 'Usage and accounts'], ['devices', 'Devices'], ['envs', 'Environments'], ['db', 'Database'], ['remote', 'Remote hosts and phone'], ['bots', 'Bots'], ['chat', 'Chat']].forEach(([page, nice]) => {
      list.push({ label: 'Open ' + nice, group: 'App', hint: '', icon: page, run: () => { if (hooks.openPage) hooks.openPage(page); } });
    });
    if (hooks.cli && hooks.cli.paletteActions) hooks.cli.paletteActions().slice(1).forEach((a) => list.push(a)); // 'Open Jade CLI' comes from the page list above
    if (hooks.editor && hooks.editor.paletteActions) hooks.editor.paletteActions().forEach((a) => list.push(a));
    if (hooks.control) {
      list.push({ label: 'Rewind\u2026', group: 'Chat', hint: 'Esc Esc', run: () => hooks.control.openRewind() });
      list.push({ label: 'Side question', group: 'Chat', hint: 'Ctrl+Shift+Enter', run: () => hooks.control.openSide() });
    }
    if (hooks.auto) {
      list.push({ label: 'Compare on\u2026 (run the message on 2 or 3 AIs)', group: 'Chat', hint: '', run: () => hooks.auto.openCompare() });
      list.push({ label: 'Auto-review safe steps: ' + (hooks.auto.autoReview() ? 'turn off' : 'turn on'), group: 'Mode', hint: hooks.auto.autoReview() ? 'on' : 'off', run: () => hooks.auto.setAutoReview(!hooks.auto.autoReview()) });
    }
    (hooks.paletteSources || []).forEach((src) => { try { list.push(...src()); } catch (e) { /* one source must not break the palette */ } });
    list.push({ label: 'Toggle sidebar', group: 'View', hint: MOD + '+B', run: toggleSidebar });
    list.push({ label: 'Toggle right panel', group: 'View', hint: '', run: () => hooks.emit('panel:toggle') });
    list.push({ label: 'Show notifications', group: 'View', hint: '', run: () => openPop() });
    list.push({ label: 'Keyboard shortcuts', group: 'Help', hint: MOD + '+/', run: () => openHelp() });
    sx.list.slice(0, 100).forEach((h) => list.push({ label: 'Session: ' + (h.title || 'Untitled'), group: 'Session', hint: fmtTime(h.time), run: () => { sx.current = h.id; renderSessions(); a.openSession(h.id).catch((e) => toast(e.message)); } }));
    return list;
  }
  hooks.palette = { list: () => buildActions() }; // every command of the palette; app control (features/appctl.js) lists and runs them for the agent
  function renderPalette() {
    pShown = rankActions(pActions, pInput.value).slice(0, 12);
    pIndex = Math.min(pIndex, Math.max(0, pShown.length - 1));
    pList.textContent = '';
    if (!pShown.length) pList.appendChild(el('li', 'sx-pal-empty', 'No match'));
    pShown.forEach((a, i) => {
      const li = el('li', 'sx-pal-item' + (i === pIndex ? ' on' : ''));
      li.id = 'sx-pal-' + i;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === pIndex));
      li.appendChild(el('span', 'sx-pal-group', a.group));
      const lab = el('span', 'sx-pal-label');
      if (a.icon && window.jadeNavIcons) lab.appendChild(window.jadeNavIcons.icon(a.icon));
      lab.appendChild(el('span', 'sx-pal-text', a.label));
      li.appendChild(lab);
      if (a.hint) li.appendChild(el('span', 'sx-pal-key', a.hint));
      li.addEventListener('click', () => runPalette(i));
      li.addEventListener('pointermove', () => { if (pIndex !== i) { pIndex = i; markPalette(); } });
      pList.appendChild(li);
    });
    pInput.setAttribute('aria-activedescendant', pShown.length ? 'sx-pal-' + pIndex : '');
  }
  function markPalette() {
    pList.querySelectorAll('.sx-pal-item').forEach((li, i) => { li.classList.toggle('on', i === pIndex); li.setAttribute('aria-selected', String(i === pIndex)); });
    pInput.setAttribute('aria-activedescendant', 'sx-pal-' + pIndex);
    const cur = pList.children[pIndex];
    if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
  }
  function runPalette(i) {
    const a = pShown[i];
    if (!a) return;
    palette.close();
    setTimeout(() => { try { const r = a.run(); if (r && r.catch) r.catch((e) => toast(e.message)); } catch (e) { toast(e.message); } }, 0);
  }
  function openPalette() {
    if (palette.open) { palette.close(); return; }
    if (otherModalOpen(palette)) return;
    closePop();
    pActions = buildActions();
    pInput.value = '';
    pIndex = 0;
    renderPalette();
    palette.showModal();
    pInput.focus();
  }
  pInput.addEventListener('input', () => { pIndex = 0; renderPalette(); });
  pInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!pShown.length) return;
      pIndex = (pIndex + (e.key === 'ArrowDown' ? 1 : -1) + pShown.length) % pShown.length;
      markPalette();
    } else if (e.key === 'Enter') { e.preventDefault(); runPalette(pIndex); }
  });
  kbdBtn.addEventListener('click', openPalette);

  const help = mkDialog('modal sx-help', 'Keyboard shortcuts');
  (function () {
    const body = el('div', 'modal-body');
    body.appendChild(el('p', 'label', 'Keyboard'));
    body.appendChild(el('h2', 'modal-title', 'Shortcuts'));
    const dl = el('dl', 'sx-keys');
    [[MOD + '+K', 'Command palette'], [MOD + '+B', 'Show or hide the sidebar'], [MOD + '+/', 'This help'], [MOD + '+Shift+F', 'Search every saved session'], [MOD + '+E', 'Jump to a workspace, session, pane, page or file'], [MOD + '+\\', 'Split the focused pane (add Shift to split below)'], [MOD + '+Alt+Arrows', 'Move the focus between panes'], ['Enter', 'Send the message'], ['Shift+Enter', 'New line in the message'],
      ['Alt+Shift+A', 'Switch between single and parallel agents'], ['Esc', 'Stop the running task, or close a window'], ['Esc Esc', 'Rewind to a checkpoint (empty message box)'], ['Ctrl+Shift+Enter', 'Side question'], ['F2', 'Rename the focused session'], ['Right-click', 'Session menu (rename, pin, delete)']].forEach(([k, v]) => {
      dl.appendChild(el('dt', '', k));
      dl.appendChild(el('dd', '', v));
    });
    body.appendChild(dl);
    const row = el('div', 'modal-actions');
    const close = el('button', 'btn btn-primary', 'Close');
    close.type = 'button';
    close.addEventListener('click', () => help.close());
    row.appendChild(close);
    body.appendChild(row);
    help.appendChild(body);
  }());
  function openHelp() {
    if (help.open) { help.close(); return; }
    if (otherModalOpen(help)) return;
    help.showModal();
  }

  // ---- global shortcuts
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    const k = e.key.toLowerCase();
    if (k === 'k') { e.preventDefault(); openPalette(); }
    else if (k === 'b') { if (otherModalOpen()) return; e.preventDefault(); toggleSidebar(); }
    else if (k === '/') { e.preventDefault(); openHelp(); }
  });
  window.addEventListener('keydown', (e) => {
    // Esc closes an open session menu or the notification popover before anything else sees it
    if (e.key === 'Escape' && (sx.menu || !pop.hidden)) { e.stopPropagation(); if (sx.menu) closeMenu(); else closePop(true); }
  }, true);

  hooks.shell = { renderSessions, toggleSidebar, openPalette, openHelp, notify, lib };
  renderSessions(appState().history || []);
  hooks.on('view', (v) => { sx.current = v && v.id ? v.id : null; renderSessions(); });
}());
