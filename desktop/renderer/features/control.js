/* Jade run control: checkpoints and rewind, live steer, side question drawer.
   Classic script. Pure helpers also load from Node for tests. Every node is built with createElement/textContent.
   Engine requests: checkpoints, rewind, steer, side_ask (cli/jade_cli/serve_control.py). */
(function (root) {
  'use strict';

  // -- pure helpers ----------------------------------------------------------------
  const MODES = [
    { id: 'both', label: 'Code and conversation', note: 'Restore the files and continue the chat from that message.' },
    { id: 'code', label: 'Code only', note: 'Restore the files. The conversation stays as it is.' },
    { id: 'conversation', label: 'Conversation only', note: 'Continue the chat from that message. Files stay as they are.' },
  ];
  const DOUBLE_ESC_MS = 600;

  /** Counts for the confirm dialog: files that will be restored and files that will be deleted. */
  function describePlan(files) {
    const list = Array.isArray(files) ? files : [];
    return { restore: list.filter((f) => f.action === 'restore').length, remove: list.filter((f) => f.action === 'delete').length };
  }
  const confirmLabel = (mode) => (mode === 'code' ? 'Rewind code' : mode === 'conversation' ? 'Rewind conversation' : 'Rewind both');
  const isDoubleEsc = (prev, now) => Number.isFinite(prev) && now - prev <= DOUBLE_ESC_MS;
  /** The text sent for a steer: attached file paths ride along as in a normal message. */
  const steerBody = (text, files) => (files && files.length ? text + '\n\nFiles (paths only):\n' + files.map((p) => '- ' + p).join('\n') : text);

  const pure = { MODES, describePlan, confirmLabel, isDoubleEsc, steerBody };
  if (typeof document === 'undefined') { if (typeof module !== 'undefined' && module.exports) module.exports = pure; return; }

  // -- DOM ---------------------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const hub = root.jadeApp = root.jadeApp || {};
  const appState = () => (hub.state || (hub.getState && hub.getState()) || {});
  const toast = (t) => { if (hub.toast) hub.toast(t); };
  async function call(name, payload) {
    const r = await root.jade[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const SVGNS = 'http://www.w3.org/2000/svg';
  function icon(paths) {
    const s = document.createElementNS(SVGNS, 'svg');
    ['viewBox:0 0 16 16', 'width:16', 'height:16', 'fill:none', 'stroke:currentColor', 'stroke-width:1.5', 'stroke-linecap:round', 'stroke-linejoin:round', 'aria-hidden:true', 'class:ico'].forEach((kv) => { const i = kv.indexOf(':'); s.setAttribute(kv.slice(0, i), kv.slice(i + 1)); });
    paths.forEach((d) => { const p = document.createElementNS(SVGNS, 'path'); p.setAttribute('d', d); s.appendChild(p); });
    return s;
  }
  const REWIND_ICON = ['M3 8a5 5 0 1 1 1.5 3.5', 'M3 12V8h4'];
  const SIDE_ICON = ['M2 3h12v8H7l-3 3v-3H2z'];

  const S = { cps: [], selected: null, mode: 'both', plan: [], planFor: '', lastEsc: NaN, sideId: null, sideText: '' };

  // -- checkpoints ---------------------------------------------------------------------
  async function refresh() {
    try { S.cps = (await call('checkpoints')).checkpoints || []; } catch { S.cps = []; }
    return S.cps;
  }
  /** A new checkpoint belongs to the user message just added: give that message a Rewind button. */
  function tagLastUser(cp) {
    const chat = $('chat');
    const msgs = chat ? chat.querySelectorAll('.msg-user') : [];
    const wrap = msgs.length ? msgs[msgs.length - 1] : null;
    if (!wrap || wrap.dataset.cp) return;
    wrap.dataset.cp = String(cp.n);
    const bar = wrap.querySelector('.msg-actions');
    if (!bar) return;
    const b = el('button', 'act ctl-rewind-btn');
    b.type = 'button';
    b.title = 'Rewind to before this message';
    b.setAttribute('aria-label', 'Rewind to before this message');
    b.appendChild(icon(REWIND_ICON));
    b.appendChild(el('span', '', 'Rewind'));
    b.addEventListener('click', () => openRewind(cp.n));
    bar.appendChild(b);
  }

  // -- rewind dialog ---------------------------------------------------------------------
  let dlg = null;
  const D = {};
  function build() {
    if (dlg) return;
    dlg = el('dialog', 'modal ctl-dialog');
    dlg.setAttribute('aria-labelledby', 'ctl-title');
    const body = el('div', 'modal-body');
    body.appendChild(el('p', 'label', 'Checkpoints'));
    const h = el('h2', 'modal-title', 'Rewind');
    h.id = 'ctl-title';
    body.appendChild(h);
    body.appendChild(el('p', 'modal-lead', 'Each message you send saves a checkpoint of your files first. Pick one to go back to the state before that message.'));
    D.list = el('ul', 'ctl-cps');
    D.list.setAttribute('role', 'radiogroup');
    D.list.setAttribute('aria-label', 'Checkpoints');
    D.modes = el('div', 'ctl-modes');
    D.modes.setAttribute('role', 'radiogroup');
    D.modes.setAttribute('aria-label', 'What to rewind');
    D.note = el('p', 'ctl-note');
    D.files = el('ul', 'ctl-files');
    D.files.setAttribute('aria-label', 'Files that will change');
    D.warn = el('p', 'ctl-warn');
    D.warn.setAttribute('role', 'status');
    body.append(D.list, D.modes, D.note, D.files, D.warn);
    const row = el('div', 'modal-actions');
    D.cancel = el('button', 'btn btn-ghost', 'Cancel');
    D.cancel.type = 'button';
    D.cancel.addEventListener('click', () => dlg.close());
    D.ok = el('button', 'btn btn-primary', 'Rewind');
    D.ok.type = 'button';
    D.ok.addEventListener('click', confirm);
    row.append(D.cancel, D.ok);
    body.appendChild(row);
    dlg.appendChild(body);
    document.body.appendChild(dlg);
    MODES.forEach((m) => {
      const b = el('button', 'ctl-mode', m.label);
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.dataset.mode = m.id;
      b.addEventListener('click', () => { S.mode = m.id; paintModes(); loadPlan(); });
      D.modes.appendChild(b);
    });
  }
  function paintModes() {
    D.modes.querySelectorAll('.ctl-mode').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === S.mode)));
    D.note.textContent = (MODES.find((m) => m.id === S.mode) || MODES[0]).note;
  }
  function paintList() {
    D.list.textContent = '';
    if (!S.cps.length) {
      D.list.appendChild(el('li', 'ctl-empty', 'No checkpoints yet. They are saved when the project is a git repository with at least one commit.'));
      return;
    }
    S.cps.slice().reverse().forEach((c) => {
      const li = el('li');
      const b = el('button', 'ctl-cp');
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(c.n === S.selected));
      b.dataset.n = String(c.n);
      b.appendChild(el('span', 'ctl-cp-n', '#' + c.n));
      b.appendChild(el('span', 'ctl-cp-title', c.title || '(empty message)'));
      b.appendChild(el('span', 'ctl-cp-time', c.time));
      b.addEventListener('click', () => { S.selected = c.n; paintList(); loadPlan(); });
      li.appendChild(b);
      D.list.appendChild(li);
    });
  }
  function paintPlan() {
    D.files.textContent = '';
    const { restore, remove } = describePlan(S.plan);
    const code = S.mode !== 'conversation';
    if (code && !S.plan.length) D.files.appendChild(el('li', 'ctl-empty', 'No file differs from that checkpoint.'));
    if (!code) D.files.appendChild(el('li', 'ctl-empty', 'No files change.'));
    S.plan.slice(0, 200).forEach((f) => {
      const li = el('li', 'ctl-file');
      li.appendChild(el('span', 'ctl-tag ctl-tag-' + f.action, f.action === 'delete' ? 'delete' : 'restore'));
      li.appendChild(el('span', 'ctl-path', f.path));
      D.files.appendChild(li);
    });
    if (S.plan.length > 200) D.files.appendChild(el('li', 'ctl-empty', `\u2026 and ${S.plan.length - 200} more`));
    D.warn.textContent = code && S.plan.length ? `${restore} restored to the checkpoint, ${remove} created after it deleted. Ignored files are never touched.` : '';
    const busy = !!appState().busy;
    if (busy) D.warn.textContent = 'Jade is working. Stop the run before rewinding.';
    D.ok.disabled = busy || S.selected === null;
    D.ok.textContent = confirmLabel(S.mode);
  }
  async function loadPlan() {
    S.plan = [];
    if (S.selected === null) { paintPlan(); return; }
    const key = S.selected + ':' + S.mode;
    S.planFor = key;
    if (S.mode !== 'conversation') {
      try {
        const r = await call('rewind', { checkpoint: S.selected, mode: S.mode, dryRun: true });
        if (S.planFor !== key) return;
        S.plan = r.files || [];
      } catch (e) { if (S.planFor === key) { D.warn.textContent = e.message; D.ok.disabled = true; } return; }
    }
    paintPlan();
  }
  async function openRewind(n) {
    build();
    if (dlg.open) return;
    if (!appState().session) { toast('Start a chat first.'); return; }
    await refresh();
    S.selected = (n && S.cps.some((c) => c.n === n)) ? n : (S.cps.length ? S.cps[S.cps.length - 1].n : null);
    S.mode = 'both';
    paintList();
    paintModes();
    paintPlan();
    dlg.showModal();
    loadPlan();
    const first = D.list.querySelector('[aria-checked="true"]') || D.cancel;
    first.focus();
  }
  async function confirm() {
    if (S.selected === null) return;
    D.ok.disabled = true;
    try {
      await call('rewind', { checkpoint: S.selected, mode: S.mode });
      dlg.close();
      toast('Rewound to checkpoint #' + S.selected);
    } catch (e) { D.warn.textContent = e.message; D.ok.disabled = false; }
  }
  /** The engine finished a rewind: bring the chat back to that message and put its text back in the box. */
  function onRewound(ev) {
    const chat = $('chat');
    const note = el('p', 'status-line ctl-rewound', `Rewound to checkpoint #${ev.checkpoint} (${ev.mode === 'both' ? 'code and conversation' : ev.mode}).`);
    if (ev.mode !== 'code') {
      const target = chat ? chat.querySelector('.msg-user[data-cp="' + ev.checkpoint + '"]') : null;
      if (target) {
        while (target.nextSibling) target.nextSibling.remove();
        target.remove();
        if (root.JadeChat) root.JadeChat.resetTools();
        if (hub.state) hub.state.answer = null;
      }
      const input = $('composer-input');
      if (input && !input.value) { input.value = ev.text || ''; input.dispatchEvent(new Event('input')); input.focus(); }
    }
    if (chat) { chat.appendChild(note); chat.scrollTop = chat.scrollHeight; }
    refresh();
  }

  // -- live steer ------------------------------------------------------------------------
  /** Sends a correction to the running turn. Resolves true when the engine took it, false when the caller should queue it. */
  async function steer(text, files) {
    try {
      const r = await call('steer', { text: steerBody(text, files) });
      if (!r.delivered) { toast('Cannot steer now (' + (r.reason || 'unavailable') + '). Queued instead.'); return false; }
    } catch (e) { toast('Cannot steer (' + e.message.replace(/[.;]\s*$/, '') + '). Queued instead.'); return false; }
    showSteered(text, files);
    return true;
  }
  function showSteered(text, files) {
    if (!hub.addUser) return;
    hub.addUser(text, files || [], true);
    const chat = $('chat');
    const last = chat && chat.lastElementChild;
    if (last && last.classList.contains('msg-user')) {
      last.classList.add('ctl-steered');
      const col = last.querySelector('.msg-col');
      if (col) col.appendChild(el('div', 'ctl-steer-note', 'Steer sent. Jade will continue with your correction.'));
    }
  }

  // -- side question drawer --------------------------------------------------------------
  let drawer = null;
  const SD = {};
  function buildDrawer() {
    if (drawer) return;
    drawer = el('aside', 'ctl-side');
    drawer.id = 'ctl-side';
    drawer.hidden = true;
    drawer.setAttribute('aria-label', 'Side question');
    const head = el('div', 'ctl-side-head');
    head.appendChild(el('p', 'label', 'Side question'));
    const x = el('button', 'icon-btn', '\u00d7');
    x.type = 'button';
    x.title = 'Close (Esc)';
    x.setAttribute('aria-label', 'Close side question');
    x.addEventListener('click', closeDrawer);
    head.appendChild(x);
    SD.input = el('textarea', 'ctl-side-input');
    SD.input.rows = 3;
    SD.input.maxLength = 20000;
    SD.input.placeholder = 'Ask something on the side\u2026 (Enter to ask)';
    SD.input.setAttribute('aria-label', 'Side question');
    SD.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeDrawer(); }
    });
    SD.ask = el('button', 'btn btn-primary', 'Ask');
    SD.ask.type = 'button';
    SD.ask.addEventListener('click', ask);
    SD.state = el('p', 'ctl-side-state', 'One-shot and read only. The answer is not added to the conversation.');
    SD.out = el('div', 'answer ctl-side-out');
    SD.out.setAttribute('aria-live', 'polite');
    drawer.append(head, SD.input, SD.ask, SD.state, SD.out);
    const main = $('main') || document.body;
    main.appendChild(drawer);
  }
  function openDrawer() {
    buildDrawer();
    if (!appState().session) { toast('Start a chat first.'); return; }
    const composer = $('composer-input');
    drawer.hidden = false;
    if (composer && composer.value.trim() && !SD.input.value) { SD.input.value = composer.value.trim(); composer.value = ''; composer.dispatchEvent(new Event('input')); }
    SD.input.focus();
  }
  function closeDrawer() {
    if (!drawer) return;
    drawer.hidden = true;
    const c = $('composer-input');
    if (c) c.focus();
  }
  async function ask() {
    const text = SD.input.value.trim();
    if (!text || SD.ask.disabled) return;
    SD.ask.disabled = true;
    SD.out.textContent = '';
    SD.sideText = '';
    SD.state.textContent = 'Asking\u2026';
    try {
      const r = await call('sideAsk', { text });
      S.sideId = r.side_id;
    } catch (e) { SD.ask.disabled = false; SD.state.textContent = e.message; }
  }
  // the same markdown renderer as the chat answer (DOM only); a half-received table shows as text until it completes
  function showSide(text) {
    const md = window.JadeMarkdown;
    if (!md) { SD.out.textContent = text; return; }
    md.render(document, md.parse(text), SD.out, { copy: (t) => call('copy', { text: t }).catch(() => {}) });
    SD.out.querySelectorAll('a[data-href]').forEach((x) => x.addEventListener('click', (e) => { e.preventDefault(); call('openExternal', { url: x.dataset.href }).catch((er) => toast(er.message)); }));
  }
  function onSideText(ev) {
    if (!drawer || ev.side_id !== S.sideId) return;
    SD.sideText += ev.text;
    SD.out.textContent = SD.sideText;
    SD.state.textContent = 'Answering\u2026';
  }
  function onSideDone(ev) {
    if (!drawer || ev.side_id !== S.sideId) return;
    SD.out.textContent = ev.error ? '' : (ev.text || SD.sideText);
    SD.state.textContent = ev.error ? 'Side question failed: ' + ev.error : 'Done. Not added to the conversation.';
    SD.ask.disabled = false;
    S.sideId = null;
  }

  // -- wiring --------------------------------------------------------------------------------
  function addComposerButton() {
    const row = document.querySelector('.composer-row');
    if (!row || $('side-open')) return;
    const b = el('button', 'btn btn-ghost ctl-side-btn');
    b.id = 'side-open';
    b.type = 'button';
    b.title = 'Ask a side question without touching this conversation (Ctrl+Shift+Enter)';
    b.appendChild(icon(SIDE_ICON));
    b.appendChild(el('span', '', 'Side question'));
    b.addEventListener('click', openDrawer);
    row.insertBefore(b, $('stop') || null);
  }

  hub.control = { steer, showSteered, openRewind, openSide: openDrawer, closeSide: closeDrawer, refresh, ...pure };
  addComposerButton();
  hub.on('event', (ev) => {
    switch (ev.event) {
      case 'checkpoint': S.cps.push(ev); tagLastUser(ev); break;
      case 'rewound': onRewound(ev); break;
      case 'session': refresh(); break;
      case 'side_text': onSideText(ev); break;
      case 'side_done': onSideDone(ev); break;
      case 'status':
        if (ev.level === 'info' && ev.text === 'steer delivered') {
          const chat = $('chat');
          if (chat) chat.appendChild(el('p', 'status-line ctl-steered-line', 'Steer delivered.'));
        }
        break;
      default: break;
    }
  });
  hub.on('chat:clear', () => { S.cps = []; });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.ctrlKey && e.shiftKey && !e.altKey) { e.preventDefault(); openDrawer(); return; }
    if (e.key !== 'Escape') return;
    const input = $('composer-input');
    if (document.querySelector('dialog[open]') || appState().busy || !input || input.value || (document.activeElement !== input && document.activeElement !== document.body)) { S.lastEsc = NaN; return; }
    if (drawer && !drawer.hidden) { closeDrawer(); return; }
    const now = Date.now();
    if (isDoubleEsc(S.lastEsc, now)) { S.lastEsc = NaN; openRewind(); } else S.lastEsc = now;
  });
}(typeof window !== 'undefined' ? window : globalThis));
