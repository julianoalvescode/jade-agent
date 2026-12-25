/* Jade Desktop renderer. Talks only to window.jade (the preload bridge). Builds every node with textContent. */
(function () {
  'use strict';
  const api = window.jade;
  const md = window.JadeMarkdown;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };

  const PHASES = ['CONTEXT 360', 'INTAKE', 'FUNCTIONAL', 'TECHNICAL', 'DESIGN', 'BUILD', 'REVIEW', 'CLOSE'];
  const LABEL = { claude: 'CLAUDE CODE', codex: 'CODEX', kiro: 'KIRO', api: 'API', gemini: 'GEMINI', opencode: 'OPENCODE', copilot: 'COPILOT', aider: 'AIDER', goose: 'GOOSE', amp: 'AMP', qwen: 'QWEN', grok: 'GROK', custom: 'CUSTOM' };
  const NICE = { claude: 'Claude Code', codex: 'Codex', kiro: 'Kiro', api: 'API key', gemini: 'Gemini CLI', opencode: 'OpenCode', copilot: 'Copilot CLI', aider: 'Aider', goose: 'Goose', amp: 'Amp', qwen: 'Qwen Code', grok: 'Grok Build', custom: 'Custom CLI' };
  const NICE_LABEL = { 'CLAUDE CODE': 'Claude Code', CODEX: 'Codex', KIRO: 'Kiro', 'GEMINI CLI': 'Gemini CLI', 'API KEY': 'API key', OPENCODE: 'OpenCode', 'COPILOT CLI': 'Copilot CLI', AIDER: 'Aider', GOOSE: 'Goose', AMP: 'Amp', 'QWEN CODE': 'Qwen Code', 'GROK BUILD': 'Grok Build', 'CUSTOM CLI': 'Custom CLI' };
  const STATE_CLASS = { PASS: 'st-pass', FAIL: 'st-fail', BLOCKED: 'st-blocked', 'NOT RUN': 'st-idle', 'N/A': 'st-idle' };

  const state = {
    root: null, backend: null, access: 'read', session: false, busy: false, uplinks: [], selected: null, saved: null,
    liveId: null, viewing: null, pendingResume: null, attachments: [], answer: null, answerText: '', phase: null, history: [], engine: 'starting', pendingNewChat: false,
  };

  // Small shared hook object (additive: other modules add to it too). Events: on(name, fn) / emit(name, data).
  const hooks = window.jadeApp = window.jadeApp || {};
  if (!hooks.on) {
    const listeners = {};
    hooks.on = (name, fn) => { (listeners[name] = listeners[name] || []).push(fn); };
    hooks.emit = (name, data) => { (listeners[name] || []).forEach((fn) => { try { fn(data); } catch (e) { console.warn('hook failed:', name, e.message); } }); };
  }
  hooks.state = state;
  // -- hook for feature modules (renderer/features/*.js). Additive: other areas may already have defined jadeApp. --
  const hub = window.jadeApp = window.jadeApp || {};
  if (!hub.on) {
    const subs = {};
    hub.on = (name, fn) => { (subs[name] = subs[name] || []).push(fn); };
    hub.emit = (name, data) => { (subs[name] || []).forEach((fn) => { try { fn(data); } catch (e) { console.warn('jadeApp listener failed:', name); } }); };
  }
  hub.getState = () => ({ root: state.root, backend: state.backend, access: state.access, session: state.session, busy: state.busy, attachments: state.attachments.slice() });

  // -- small helpers ---------------------------------------------------------
  function toast(text) {
    const t = $('toast');
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('show'), 3200);
  }
  async function call(name, payload) {
    const r = await api[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const chat = $('chat');
  function scrollDown(force) { if (force || JadeChat.isPinned()) chat.scrollTop = chat.scrollHeight; }
  function append(node) { $('empty').hidden = true; chat.appendChild(node); scrollDown(); return node; }
  function copyText(text, btn) {
    call('copy', { text }).then(() => { if (btn) { btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = 'Copy'; }, 1600); } }).catch((e) => toast(e.message));
  }
  hub.toast = toast;
  function wireLinks(root) {
    root.querySelectorAll('a[data-href]').forEach((a) => a.addEventListener('click', (ev) => {
      ev.preventDefault();
      call('openExternal', { url: a.dataset.href }).catch((e) => toast(e.message));
    }));
  }

  // -- stepper ---------------------------------------------------------------
  function renderStepper() {
    const s = $('stepper');
    s.textContent = '';
    PHASES.forEach((name, i) => {
      const li = el('li');
      const now = state.phase === i;
      if (state.phase !== null && i < state.phase) li.classList.add('done');
      if (now) { li.classList.add('now'); li.setAttribute('aria-current', 'step'); }
      li.appendChild(el('span', 'n', i));
      li.appendChild(document.createTextNode(' ' + name));
      s.appendChild(li);
    });
  }

  // -- top bar ---------------------------------------------------------------
  function renderTop(usage) {
    $('backend-name').textContent = state.backend ? NICE[state.backend] || state.backend : 'Choose an AI';
    const dot = $('backend-dot');
    dot.className = 'dot ' + (state.busy ? 'busy' : (state.session ? 'on' : 'off'));
    document.querySelectorAll('.access-btn').forEach((b) => {
      b.setAttribute('aria-checked', String(b.dataset.access === state.access));
      b.disabled = state.busy || (b.dataset.access === 'yolo' && state.backend === 'api');
      b.tabIndex = b.dataset.access === state.access ? 0 : -1;
    });
    if (usage) {
      if (usage.model) $('model-name').textContent = usage.model;
      const cost = usage.usage_text ? usage.usage_text : (usage.cost ? `~$${Number(usage.cost).toFixed(4)} est.` : '');
      $('usage-text').textContent = `${usage.tokens_in || 0} in · ${usage.tokens_out || 0} out${cost ? ' · ' + cost : ''}`;
      if (usage.memory) $('memory-state').textContent = usage.memory;
    }
    $('send').textContent = state.busy ? 'Steer' : 'Send';
    $('send').title = state.busy ? 'Steer: send a correction now; Jade continues from where it stopped' : 'Send';
    $('stop').hidden = !state.busy;
    const queued = JadeChat.queueSize();
    hub.emit('state');
    $('composer-hint').textContent = state.busy ? (queued ? `Jade is working…  queued` : 'Jade is working… type a correction and press Steer.') : (state.root ? '' : 'Choose a project folder first.');
  }

  // -- project and history -----------------------------------------------------
  function setRoot(root) {
    state.root = root;
    const name = root ? root.split(/[\\/]/).filter(Boolean).pop() : 'Choose a folder';
    $('project-name').textContent = name || root;
    $('project-path').textContent = root || '';
    renderTop();
  }
  async function loadHistory() {
    try { await call('history'); } catch (e) { /* engine not ready yet */ }
  }
  function renderHistory() {
    if (hooks.shell && hooks.shell.renderSessions) { hooks.shell.renderSessions(state.history); return; }
    const ul = $('history');
    ul.textContent = '';
    if (!state.history.length) { ul.appendChild(el('li', 'h-empty', 'No sessions yet')); return; }
    state.history.slice(0, 40).forEach((h) => {
      const li = el('li');
      const b = el('button');
      b.type = 'button';
      b.appendChild(el('span', 'h-title', h.title || 'Untitled'));
      b.appendChild(el('span', 'h-meta', `${(h.time || '').replace('T', ' ').slice(0, 16)} · ${h.project || ''} · ${h.status || ''}`));
      b.addEventListener('click', () => { call('history', { sessionId: h.id }).catch((e) => toast(e.message)); });
      li.appendChild(b);
      ul.appendChild(li);
    });
  }
  // A saved transcript as plain nodes. It never touches the live chat, so reading a past session cannot disturb the running one.
  function transcriptNodes(s) {
    const nodes = [];
    (s.transcript || []).forEach((m) => {
      let content = m.content;
      try { content = JSON.parse(m.content); } catch { /* plain text */ }
      if (m.role === 'user' && typeof content === 'string') nodes.push(JadeChat.userMessage(content, [], { plain: true }));
      else if (m.role === 'assistant') {
        const text = typeof content === 'string' ? content : (Array.isArray(content) ? content.filter((b) => b.type === 'text').map((b) => b.text).join('') : '');
        if (!text) return;
        const wrap = el('div', 'msg msg-jade');
        const img = window.jadeHalftone && window.jadeHalftone.face ? window.jadeHalftone.face(40) : el('img', 'avatar');
        if (img.tagName === 'IMG') { img.src = 'assets/jade-avatar.svg'; img.alt = ''; }
        const body = el('div', 'answer');
        md.render(document, md.parse(JadeChat.parseOptions(text).text), body, { copy: copyText });
        wireLinks(body);
        wrap.appendChild(img);
        wrap.appendChild(body);
        nodes.push(wrap);
      } else if (m.role === 'tool' && content && content.name) nodes.push(el('p', 'status-line', 'Tool: ' + content.name));
    });
    return nodes;
  }
  // The live chat stays in #chat (hidden, never emptied) while a past session is shown in #past.
  function showLive() {
    $('past').hidden = true;
    chat.hidden = false;
    state.viewing = null;
    $('past-body').textContent = '';
    hooks.emit('view', { id: state.liveId });
    scrollDown(true);
  }
  function showTranscript(s) {
    if (s.live || (s.id && s.id === state.liveId)) { showLive(); return; }
    state.viewing = s;
    $('past-note').textContent = `${s.title || 'Untitled'} (${s.status || 'done'}). This is a saved copy.`;
    $('past-back').hidden = !state.session;
    const body = $('past-body');
    body.textContent = '';
    transcriptNodes(s).forEach((n) => body.appendChild(n));
    if (!body.children.length) body.appendChild(el('p', 'status-line', 'This session has no saved messages.'));
    chat.hidden = true;
    $('past').hidden = false;
    $('past').scrollTop = 0;
    hooks.emit('view', { id: s.id });
  }
  $('past-back').addEventListener('click', showLive);
  $('past-continue').addEventListener('click', () => { if (state.viewing) continueSession(state.viewing); });

  // -- chat items --------------------------------------------------------------
  function clearChat() {
    $('past').hidden = true;
    chat.hidden = false;
    state.viewing = null;
    Array.from(chat.children).forEach((c) => { if (c.id !== 'empty') c.remove(); });
    $('empty').hidden = false;
    if (window.jadeHalftone) window.jadeHalftone();
    state.answer = null;
    state.phase = null;
    JadeChat.resetTools();
    renderTop();
    renderStepper();
    hub.emit('chat:clear');
  }
  function addUser(text, files, plain) {
    closeAnswer();
    const node = append(JadeChat.userMessage(text, files || [], { plain }));
    hooks.emit('user', { node, plain: !!plain }); // features/branches.js numbers the messages
    scrollDown(true);
  }
  function addAnswer(plain) {
    JadeChat.settle('done');
    const wrap = el('div', 'msg msg-jade');
    const img = window.jadeHalftone && window.jadeHalftone.face ? window.jadeHalftone.face(40) : el('img', 'avatar');
    if (img.tagName === 'IMG') { img.src = 'assets/jade-avatar.svg'; img.alt = ''; }
    const body = el('div', 'answer');
    wrap.appendChild(img);
    wrap.appendChild(body);
    const a = { body, text: '' };
    if (!plain) JadeChat.answerActions(wrap, () => JadeChat.parseOptions(a.text).text);
    append(wrap);
    a.wrap = wrap;
    return a;
  }
  let renderQueued = false;
  function renderAnswer(a, streaming) {
    const parsed = JadeChat.parseOptions(a.text);
    md.render(document, md.parse(parsed.text), a.body, { copy: copyText });
    wireLinks(a.body);
    if (!streaming && !a.noOptions) JadeChat.renderOptions(a.wrap || a.body.parentElement, parsed.options);
    if (!streaming) hooks.emit('answer', { body: a.body, text: parsed.text }); // features/artifacts.js turns full pages and documents into cards
    a.body.classList.toggle('caret', !!streaming);
    scrollDown();
  }
  function onText(text) {
    if (!state.answer) state.answer = addAnswer();
    state.answer.text += text;
    if (!renderQueued) { renderQueued = true; requestAnimationFrame(() => { renderQueued = false; if (state.answer) renderAnswer(state.answer, true); }); }
  }
  function closeAnswer() { if (state.answer) { renderAnswer(state.answer, false); state.answer = null; } }
  function addTool(name, detail) { closeAnswer(); JadeChat.toolCall(name, detail); }
  function addStatus(text, level) { closeAnswer(); append(el('p', 'status-line ' + (level || ''), text)); }
  function addDiff(ev) { closeAnswer(); JadeChat.settle('done'); append(JadeChat.diffBlock(ev)); }
  function addApproval(ev) { closeAnswer(); JadeChat.approvalCard(ev); }
  function addCritique(ev) {
    closeAnswer();
    const c = el('div', 'card critique');
    c.appendChild(el('p', 'card-title', 'Team critique'));
    const dl = el('dl');
    (ev.items || []).forEach((it) => { dl.appendChild(el('dt', '', it.question)); dl.appendChild(el('dd', '', it.answer)); });
    c.appendChild(dl);
    append(c);
  }
  function addVerdict(ev) {
    closeAnswer();
    const c = el('div', 'card verdict');
    c.appendChild(el('p', 'card-title', 'Team verdict'));
    const t = el('table');
    t.appendChild(el('caption', 'sr-only', 'Team verdict'));
    const head = el('tr');
    ['Role', 'Question', 'Verdict', 'Evidence', 'State'].forEach((h) => { const th = el('th', '', h); th.setAttribute('scope', 'col'); head.appendChild(th); });
    const thead = el('thead'); thead.appendChild(head); t.appendChild(thead);
    const tb = el('tbody');
    (ev.rows || []).forEach((r) => {
      const tr = el('tr');
      const th = el('th', '', r.role); th.setAttribute('scope', 'row'); tr.appendChild(th);
      tr.appendChild(el('td', '', r.question));
      const vd = el('td'); vd.appendChild(el('span', 'st ' + (STATE_CLASS[String(r.verdict).toUpperCase()] || 'st-idle'), r.verdict)); tr.appendChild(vd);
      tr.appendChild(el('td', '', r.evidence));
      const sd = el('td'); sd.appendChild(el('span', 'st ' + (STATE_CLASS[String(r.state).toUpperCase()] || 'st-idle'), r.state)); tr.appendChild(sd);
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    c.appendChild(t);
    append(c);
  }

  // -- engine events -------------------------------------------------------------
  function handleEvent(ev) {
    hooks.emit('event', ev);
    switch (ev.event) {
      case 'text_delta': onText(ev.text); break;
      case 'tool_call': addTool(ev.name, ev.detail); break;
      case 'diff': addDiff(ev); break;
      case 'approval_request': addApproval(ev); break;
      case 'app_action': closeAnswer(); JadeChat.settle('done'); if (hooks.appctl) append(hooks.appctl.card(ev)); break; // Jade used the app (features/appctl.js)
      case 'agents_plan': closeAnswer(); JadeChat.settle('done'); if (hooks.agents && !ev.compare) append(hooks.agents.card()); break; // a compare has its own card (features/auto.js)
      case 'critique': JadeChat.settle('done'); addCritique(ev); break;
      case 'verdict': JadeChat.settle('done'); addVerdict(ev); break;
      case 'phase': state.phase = ev.phase; renderStepper(); break;
      case 'usage': renderTop(ev); break;
      case 'status': if (ev.level !== 'info') addStatus(ev.text, ev.level); break;
      case 'error': JadeChat.settle('failed', 'error'); addStatus(ev.message, 'err'); break;
      case 'session':
        state.session = true; state.backend = ev.backend; state.access = ev.access;
        if (ev.history_id) { state.liveId = ev.history_id; hooks.emit('view', { id: ev.history_id }); loadHistory(); }
        $('model-name').textContent = ev.model || '-';
        $('memory-state').textContent = ev.memory || 'off';
        renderTop();
        break;
      case 'done':
        closeAnswer();
        JadeChat.settle(ev.status === 'done' ? 'done' : 'failed', ev.status);
        JadeChat.expireApprovals();
        state.busy = false;
        if (ev.status !== 'done') addStatus(ev.status === 'interrupted' ? 'Stopped.' : `Stopped: ${ev.detail || ev.status}`, 'warn');
        renderTop();
        loadHistory();
        const steer = JadeChat.takeQueue();
        if (steer) deliver(steer.text, steer.files, $('team-only').checked);
        else $('composer-input').focus();
        break;
      case 'uplinks': state.uplinks = ev.uplinks || []; state.saved = ev.saved; state.selected = ev.default; renderUplinks(); break;
      case 'history':
        if (ev.sessions) { state.history = ev.sessions; renderHistory(); } else if (ev.session) showTranscript(ev.session);
        break;
      default: break;
    }
  }
  api.onEvent(handleEvent);
  api.onEngine((s) => {
    state.engine = s.state;
    if (s.state === 'python-missing') showSetup('Python 3.10+ was not found (tried the saved path, JADE_PYTHON, py -3 and python).');
    else if (s.state === 'failed' || s.state === 'stopped') { state.session = false; state.busy = false; renderTop(); if (s.state === 'failed') showSetup(s.detail || 'The engine did not start.'); else addStatus('The engine stopped. Open Settings and press Restart engine.', 'err'); }
    else if (s.state === 'ready') { $('setup').hidden = true; afterReady(); }
  });

  // -- uplinks modal ---------------------------------------------------------------
  const STATUS_CLASS = { ONLINE: 'st st-ok', OFFLINE: 'st st-blocked', 'NOT INSTALLED': 'st st-idle', DETECTED: 'st st-idle', UNKNOWN: 'st st-warn' };
  function renderUplinks() {
    $('uplinks-scan').textContent = state.uplinks.length ? 'Online means installed and logged in. Your plan or credits are used; Jade bills nothing.' : 'Checking your AIs…';
    const box = $('uplinks');
    box.textContent = '';
    state.uplinks.forEach((u) => {
      const b = el('button', 'uplink');
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(u.name === state.selected));
      b.tabIndex = u.name === state.selected ? 0 : -1;
      if (!u.usable) b.setAttribute('aria-disabled', 'true');
      b.dataset.name = u.name;
      b.appendChild(el('span', 'u-slot', `[${u.slot}]`));
      b.appendChild(el('span', 'u-label', NICE_LABEL[u.label] || u.label));
      b.appendChild(el('span', 'u-ver', u.version || '-'));
      const st = el('span');
      st.appendChild(el('i', STATUS_CLASS[u.status] || 'st st-idle', u.status));
      b.appendChild(st);
      b.appendChild(el('span', 'u-note', u.note || ''));
      b.setAttribute('aria-label', `${NICE_LABEL[u.label] || u.label}, ${u.status}${u.note ? ', ' + u.note : ''}`);
      b.addEventListener('click', () => pickUplink(u));
      b.addEventListener('keydown', (e) => {
        const items = Array.from(box.querySelectorAll('.uplink'));
        const i = items.indexOf(b);
        const next = { ArrowDown: i + 1, ArrowRight: i + 1, ArrowUp: i - 1, ArrowLeft: i - 1, Home: 0, End: items.length - 1 }[e.key];
        if (next === undefined) return;
        e.preventDefault();
        const target = items[(next + items.length) % items.length];
        target.focus();
        pickUplink(state.uplinks.find((x) => x.name === target.dataset.name), true);
      });
      box.appendChild(b);
    });
    const sel = box.querySelector('[aria-checked="true"]');
    $('uplinks-ok').disabled = !state.selected;
    if (sel && document.activeElement && document.activeElement.closest('#uplinks-modal')) sel.focus();
  }
  function pickUplink(u, viaKeys) {
    const msg = $('uplinks-msg');
    msg.textContent = '';
    if (!u) return;
    if (!u.usable) {
      msg.textContent = u.name === 'gemini' ? 'Gemini CLI is detected only; Jade cannot drive it yet.'
        : (!u.installed ? `${u.label} is not installed.` : `${u.label} is offline. Log in with: ${u.login_cmd}, then press Scan again.`);
      if (!viaKeys) return;
      return;
    }
    state.selected = u.name;
    renderUplinks();
  }
  async function openUplinks() {
    state.uplinks = [];
    renderUplinks();
    $('uplinks-msg').textContent = '';
    $('uplinks-remember').checked = false;
    const d = $('uplinks-modal');
    if (!d.open) d.showModal();
    try { await call('uplinks', state.root ? { root: state.root } : {}); } catch (e) { $('uplinks-msg').textContent = e.message; }
  }
  $('uplinks-rescan').addEventListener('click', () => openUplinks());
  $('uplinks-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.selected) return;
    const remember = $('uplinks-remember').checked;
    $('uplinks-modal').close();
    if (remember) call('rememberBackend', { backend: state.selected }).catch((err) => toast(err.message));
    await useBackend(state.selected);
  });
  $('backend-chip').addEventListener('click', () => openUplinks());

  // -- sessions ---------------------------------------------------------------------
  async function startSession(backend) {
    if (!state.root) { await chooseProject(); if (!state.root) return false; }
    const access = backend === 'api' && state.access === 'yolo' ? 'read' : state.access;
    const resume = state.pendingResume;
    state.pendingResume = null;
    clearChat();
    try {
      await call('startSession', { root: state.root, backend, access, yoloConfirmed: access === 'yolo', ...(resume ? { resume: resume.id } : {}), ...(hooks.agents ? hooks.agents.startArgs() : {}) });
      state.backend = backend;
      if (resume) {
        transcriptNodes(resume).forEach((n) => append(n));
        addStatus(`Continued from "${resume.title || 'Untitled'}". Jade keeps the earlier context.`);
      }
      return true;
    } catch (e) { console.warn('startSession failed:', e.message); toast(e.message); addStatus(e.message, 'err'); return false; }
  }
  async function useBackend(name) {
    if (state.session && !state.pendingNewChat) {
      clearChat();
      try { await call('setBackend', { backend: name }); toast(`Now using ${NICE[name] || name}. The conversation starts fresh.`); return; }
      catch (e) { toast(e.message); return; }
    }
    state.pendingNewChat = false;
    await startSession(name);
  }
  // Continue a saved session: a new live session seeded with it (the engine resumes the CLI thread, or sends a summary).
  async function continueSession(s) {
    if (state.busy) { toast('Jade is working. Stop it first.'); return; }
    if (s.root && s.root !== state.root) setRoot(s.root);
    const backend = (s.backend && NICE[s.backend]) ? s.backend : state.backend;
    state.pendingResume = s;
    if (!backend) { state.pendingNewChat = true; openUplinks(); return; }
    const ok = await startSession(backend);
    if (!ok) state.pendingResume = null;
  }
  async function chooseProject() {
    const folder = await call('pickFolder').catch((e) => { toast(e.message); return null; });
    if (folder) { setRoot(folder); if (state.session) { state.pendingNewChat = true; openUplinks(); } }
  }
  $('project').addEventListener('click', chooseProject);
  $('new-chat').addEventListener('click', () => { state.pendingNewChat = true; openUplinks(); });

  // -- permission modes ---------------------------------------------------------------
  async function setAccess(access) {
    if (access === state.access) return;
    let confirmed = false;
    if (access === 'yolo') {
      const d = $('yolo-modal');
      d.returnValue = '';
      d.showModal();
      await new Promise((res) => d.addEventListener('close', res, { once: true }));
      if (d.returnValue !== 'yes') { renderTop(); return; }
      confirmed = true;
    }
    if (!state.session) { state.access = access; renderTop(); return; }
    try { await call('setAccess', { access, yoloConfirmed: confirmed }); state.access = access; renderTop(); if (access === 'yolo') addStatus('yolo is on: the AI runs tools without approvals or a sandbox.', 'warn'); }
    catch (e) { toast(e.message); renderTop(); }
  }
  document.querySelectorAll('.access-btn').forEach((b) => {
    b.addEventListener('click', () => setAccess(b.dataset.access));
    b.addEventListener('keydown', (e) => {
      const all = Array.from(document.querySelectorAll('.access-btn'));
      const i = all.indexOf(b);
      const n = { ArrowRight: i + 1, ArrowLeft: i - 1 }[e.key];
      if (n === undefined) return;
      e.preventDefault();
      const t = all[(n + all.length) % all.length];
      t.focus();
    });
  });

  // -- composer ----------------------------------------------------------------------
  const input = $('composer-input');
  function autosize() { const max = window.jadeResp ? window.jadeResp.composerMax(window.innerHeight) : 240; input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, max) + 'px'; input.style.overflowY = input.scrollHeight > max ? 'auto' : 'hidden'; }
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('composer').requestSubmit(); }
  });
  function renderAttachments() {
    const box = $('attachments');
    box.textContent = '';
    hub.emit('state');
    state.attachments.forEach((p, i) => {
      const a = el('span', 'att', p);
      a.dataset.path = p; // Studio: click to preview the file
      const x = el('button', '', '×');
      x.type = 'button';
      x.setAttribute('aria-label', 'Remove ' + p);
      x.addEventListener('click', () => { state.attachments.splice(i, 1); renderAttachments(); });
      a.appendChild(x);
      box.appendChild(a);
    });
  }
  $('attach').addEventListener('click', async () => {
    const files = await call('pickFiles').catch((e) => { toast(e.message); return []; });
    files.forEach((f) => { if (!state.attachments.includes(f)) state.attachments.push(f); });
    renderAttachments();
  });
  // Sends now, or queues as a steering message while a run is busy.
  async function deliver(text, files, team) {
    const paths = files || [];
    hooks.emit('user:send');
    const body = paths.length ? text + '\n\nFiles (paths only):\n' + paths.map((p) => '- ' + p).join('\n') : text;
    addUser(text, paths);
    state.last = { text, files: paths, team: !!team };
    state.busy = true;
    renderTop();
    try { await call('send', { text: body, team: !!team }); }
    catch (err) { state.busy = false; renderTop(); addStatus(err.message, 'err'); }
  }
  async function sendText(text, files, team) {
    if (!text || !text.trim()) return;
    if (!state.session) { state.pendingNewChat = true; await openUplinks(); toast('Choose an AI first.'); return; }
    if (state.viewing) showLive();
    if (state.busy) {
      if (hooks.control && await hooks.control.steer(text, files || [])) { renderTop(); return; } // live steer first; the queue is the fallback
      JadeChat.enqueue(text, files || [], null); renderTop(); return;
    }
    await deliver(text, files, team);
  }
  $('composer').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    if (!state.session) { state.pendingNewChat = true; await openUplinks(); toast('Choose an AI first.'); return; }
    const files = state.attachments.slice();
    const team = $('team-only').checked;
    input.value = '';
    autosize();
    state.attachments = [];
    renderAttachments();
    await sendText(text, files, team);
  });
  $('stop').addEventListener('click', () => call('cancel').catch((e) => toast(e.message)));
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.busy && !document.querySelector('dialog[open]')) call('cancel').catch(() => {}); });

  // -- setup screen ---------------------------------------------------------------------
  function showSetup(detail) {
    $('setup').hidden = false;
    $('setup-detail').textContent = detail || '';
    $('setup-retry').focus();
  }
  $('setup-download').addEventListener('click', () => call('openExternal', { url: 'https://www.python.org/downloads/' }).catch((e) => toast(e.message)));
  $('setup-pick').addEventListener('click', () => call('pickPython').then((p) => { if (p) call('restartEngine'); }).catch((e) => toast(e.message)));
  $('setup-retry').addEventListener('click', () => call('restartEngine').catch((e) => toast(e.message)));

  // Actions other modules (shell, palette) may call. Additive: nothing here changes app behavior.
  hooks.actions = Object.assign(hooks.actions || {}, {
    newChat: () => { state.pendingNewChat = true; openUplinks(); },
    chooseAI: () => openUplinks(),
    // a new chat whose project folder is `root` (a workspace worktree): same AI as now, no picker when one is already chosen
    newChatIn: async (root) => {
      if (state.busy) { toast('Jade is working. Stop it first.'); return false; }
      setRoot(root);
      if (state.backend) return startSession(state.backend);
      state.pendingNewChat = true; openUplinks(); return true;
    },
    useBackend, setAccess, toast, loadHistory,
    openSettings: () => { if (hooks.openPage) hooks.openPage('settings'); },
    openSession: (id) => (id === state.liveId && state.session ? Promise.resolve(showLive()) : call('history', { sessionId: id })),
    focusComposer: () => $('composer-input').focus(),
    attachPath: (p) => { if (!state.attachments.includes(p)) state.attachments.push(p); renderAttachments(); },
    setRoot,
    // `jade app new-chat`: start a chat on the folder in the window (or the one given), with the AI in use or the saved one, then send the prompt.
    appNewChat: async (p) => {
      if (state.busy) throw new Error('Jade is working. Stop it first.');
      if (p.root && p.root !== state.root) setRoot(p.root);
      if (!state.root) throw new Error('Open a folder first (jade app open <folder>).');
      const backend = p.backend || state.backend || (state.saved && state.saved !== 'auto' ? state.saved : null);
      if (!backend) throw new Error('Choose an AI once in the app first, or pass --backend.');
      state.pendingNewChat = false;
      if (!(await startSession(backend))) throw new Error('The chat did not start. See the app for the reason.');
      if (p.prompt) await sendText(p.prompt, Array.isArray(p.files) ? p.files : [], false);
      return { root: state.root, backend: state.backend, sent: !!p.prompt };
    },
    sendText: (text, files) => sendText(text, files || [], false),
    appendComposer: (text) => { input.value = (input.value ? input.value + '\n\n' : '') + text; autosize(); input.focus(); },
  });

  // -- debug capture (only works when the app runs with --capture-dir) --------------------
  window.jadeCapture = (name) => call('capture', { name });

  JadeChat.init({
    chat, call, toast, append, scrollDown, copy: (text) => copyText(text),
    sendText: (text) => sendText(text, [], false),
    resend: () => { if (state.busy) toast('Jade is working. Use Steer to send a correction.'); else if (state.last) sendText(state.last.text, state.last.files, state.last.team); },
    editLast: (text, node) => { if (hooks.branches && node && hooks.branches.edit(node, text)) return; input.value = text; autosize(); input.focus(); },
    queueChanged: () => renderTop(),
  });
  window.jadeApp = window.jadeApp || {};
  Object.assign(window.jadeApp, { handleEvent, addUser, sendText, state, renderTop, useBackend }); // the evidence tour drives the chat through these
  // -- hooks for feature modules (additive: other modules may add their own keys to window.jadeApp) --
  window.jadeApp = window.jadeApp || {};
  window.jadeApp.getState = window.jadeApp.getState || (() => state);

  // -- start -------------------------------------------------------------------------
  let started = false;
  async function afterReady() {
    if (started) return;
    started = true;
    const st = await call('status').catch(() => ({}));
    if (st.lastRoot) setRoot(st.lastRoot);
    loadHistory();
    state.pendingNewChat = true;
    openUplinks();
  }
  renderStepper();
  renderTop();
  renderHistory();
  call('status').then((st) => {
    if (st.version) $('app-version').textContent = 'v' + st.version;
    if (st.engine === 'ready') afterReady();
    else if (st.engine === 'python-missing') showSetup('Python 3.10+ was not found.');
  }).catch(() => {});
}());
