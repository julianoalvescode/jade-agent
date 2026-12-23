/* Jade Desktop: single or parallel agents. The top-bar switch, the Agents card in the chat and the data for the side panel tab.
   Pure helpers (event reducer, formatting) also load from Node for tests. Every node is built with createElement/textContent. */
(function (root) {
  'use strict';

  // -- pure helpers --------------------------------------------------------------
  const MODES = ['single', 'parallel'];
  const MAXES = [2, 3, 4];
  const STATUS = { running: 'RUNNING', done: 'DONE', failed: 'FAILED', stopped: 'STOPPED' };
  const END = { done: 'done', error: 'failed', interrupted: 'stopped' };

  const cleanMode = (m) => (MODES.includes(m) ? m : 'single');
  const cleanMax = (n) => (MAXES.includes(Number(n)) ? Number(n) : 3);

  /** 0:07, 1:05, 1:02:03. Anything that is not a non-negative number shows as 0:00. */
  function fmtElapsed(ms) {
    const s = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  }

  const MAX_TEXT = 20000; // a card keeps the tail of a very long stream; the final answer arrives whole in agent_done
  const MAX_FILES = 200;

  const create = () => ({ agents: [], runs: 0 });

  const find = (st, id) => { for (let i = st.agents.length - 1; i >= 0; i -= 1) if (st.agents[i].id === id) return st.agents[i]; return null; };

  /** Folds one engine event into the state. Returns true when something changed. */
  function apply(st, ev, now) {
    const t = Number.isFinite(now) ? now : Date.now();
    if (!ev || typeof ev !== 'object') return false;
    if (ev.event === 'agents_plan') {
      st.runs += 1;
      (Array.isArray(ev.agents) ? ev.agents : []).slice(0, 8).forEach((a) => {
        if (!a || typeof a.agent_id !== 'string') return;
        st.agents.push({ id: a.agent_id, run: st.runs, label: String(a.label || a.agent_id).slice(0, 80), task: String(a.task || ''), write: !!a.write, status: 'running',
          workdir: '', text: '', tool: '', t0: t, ms: 0, files: [], detail: '' });
      });
      return true;
    }
    if (ev.event === 'agents_done') { st.summary = { count: ev.count, ok: ev.ok, failed: ev.failed }; return true; }
    if (ev.event === 'done') {
      let any = false;
      st.agents.forEach((a) => { if (a.status === 'running') { a.status = 'stopped'; a.ms = t - a.t0; any = true; } });
      return any;
    }
    if (typeof ev.agent_id !== 'string') return false;
    const a = find(st, ev.agent_id);
    if (!a) return false;
    if (ev.event === 'agent_start') { a.t0 = t; if (typeof ev.workdir === 'string') a.workdir = ev.workdir; if (ev.label) a.label = String(ev.label).slice(0, 80); return true; }
    if (ev.event === 'agent_text') { a.text = (a.text + String(ev.text || '')).slice(-MAX_TEXT); return true; }
    if (ev.event === 'agent_tool') { a.tool = [ev.name, ev.detail].filter(Boolean).join(' ').slice(0, 200); return true; }
    if (ev.event === 'agent_review') {
      a.review = { state: String(ev.state || ''), files: Array.isArray(ev.files) ? ev.files.filter((f) => typeof f === 'string').slice(0, MAX_FILES) : [], detail: String(ev.detail || '') };
      return true;
    }
    if (ev.event === 'agent_done') {
      a.status = END[ev.status] || 'failed';
      a.ms = Number.isFinite(ev.elapsed_ms) ? ev.elapsed_ms : t - a.t0;
      if (typeof ev.text === 'string' && ev.text) a.text = ev.text.slice(0, MAX_TEXT);
      a.detail = String(ev.detail || '');
      a.files = Array.isArray(ev.changed_files) ? ev.changed_files.filter((f) => typeof f === 'string').slice(0, MAX_FILES) : [];
      a.tool = '';
      return true;
    }
    return false;
  }

  const runAgents = (st, run) => st.agents.filter((a) => a.run === run);
  const doneCount = (list) => list.filter((a) => a.status !== 'running').length;
  const elapsedOf = (a, now) => (a.status === 'running' ? Math.max(0, now - a.t0) : a.ms);
  const headerText = (list) => `${list.length} ${list.length === 1 ? 'agent' : 'agents'} \u00b7 ${list.filter((a) => a.status === 'done').length} done`;

  const pure = { MODES, MAXES, STATUS, cleanMode, cleanMax, fmtElapsed, create, apply, runAgents, doneCount, elapsedOf, headerText };
  if (typeof document === 'undefined') { if (typeof module !== 'undefined' && module.exports) module.exports = pure; return; }

  // -- DOM -----------------------------------------------------------------------
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!hub.on) {
    const subs = {};
    hub.on = (n, f) => { (subs[n] = subs[n] || []).push(f); };
    hub.emit = (n, d) => { (subs[n] = subs[n] || []).forEach((f) => { try { f(d); } catch (e) { console.warn('listener failed:', n); } }); };
  }
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const toast = (t) => (typeof hub.toast === 'function' ? hub.toast(t) : undefined);
  async function call(name, payload) {
    const r = await api[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const md = window.JadeMarkdown;

  const st = create();
  const A = { mode: 'single', max: 3 };
  const cards = [];
  let timer = null;

  // ---- top-bar switch
  const sw = $('agents-switch');
  const modeBtns = Array.from(sw.querySelectorAll('[data-agents-mode]'));
  const maxBox = $('agents-max');
  const maxBtns = Array.from(maxBox.querySelectorAll('[data-agents-max]'));
  const busy = () => !!(hub.state && hub.state.busy);
  const hasSession = () => !!(hub.state && hub.state.session);

  function paintSwitch() {
    modeBtns.forEach((b) => { const on = b.dataset.agentsMode === A.mode; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; b.disabled = busy(); });
    maxBtns.forEach((b) => { const on = Number(b.dataset.agentsMax) === A.max; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; b.disabled = busy(); });
    maxBox.hidden = A.mode !== 'parallel';
  }
  async function setAgents(mode, max) {
    const next = { mode: cleanMode(mode || A.mode), max: cleanMax(max || A.max) };
    if (next.mode === A.mode && next.max === A.max) return;
    if (busy()) { toast('Jade is working. Change agents when the run ends.'); return; }
    if (hasSession()) {
      try { await call('setAgents', next); } catch (e) { toast(e.message); paintSwitch(); return; }
    }
    A.mode = next.mode; A.max = next.max;
    paintSwitch();
    if (!hasSession()) toast(next.mode === 'parallel' ? `Parallel agents (up to ${A.max}) for the next chat.` : 'Single agent for the next chat.');
  }
  function roving(btns, key) {
    btns.forEach((b, i) => {
      b.addEventListener('click', () => setAgents(...(key === 'mode' ? [b.dataset.agentsMode] : [null, Number(b.dataset.agentsMax)])));
      b.addEventListener('keydown', (e) => {
        const n = { ArrowRight: i + 1, ArrowLeft: i - 1 }[e.key];
        if (n === undefined) return;
        e.preventDefault();
        btns[(n + btns.length) % btns.length].focus();
      });
    });
  }
  roving(modeBtns, 'mode');
  roving(maxBtns, 'max');

  // ---- chat card
  function row(a) {
    const r = { a, open: false };
    r.el = el('div', 'ag-row');
    r.head = el('div', 'ag-head');
    r.toggle = el('button', 'ag-toggle');
    r.toggle.type = 'button';
    r.toggle.setAttribute('aria-expanded', 'false');
    r.chip = el('span', 'ag-chip');
    r.spin = el('span', 'spin');
    r.spin.setAttribute('aria-hidden', 'true');
    r.chipText = el('span', 'ag-chip-text');
    r.chip.appendChild(r.spin);
    r.chip.appendChild(r.chipText);
    r.name = el('span', 'ag-name');
    r.time = el('span', 'ag-time');
    r.tool = el('span', 'ag-tool');
    r.toggle.appendChild(r.chip);
    r.toggle.appendChild(r.name);
    r.toggle.appendChild(r.time);
    r.toggle.appendChild(r.tool);
    r.stop = el('button', 'btn btn-ghost btn-sm ag-stop', 'Stop');
    r.stop.type = 'button';
    r.stop.addEventListener('click', () => { r.stop.disabled = true; call('cancelAgent', { agentId: a.id }).catch((e) => { r.stop.disabled = false; toast(e.message); }); });
    r.head.appendChild(r.toggle);
    r.head.appendChild(r.stop);
    r.body = el('div', 'ag-body');
    r.body.hidden = true;
    r.task = el('p', 'ag-task');
    r.out = el('div', 'answer ag-out');
    r.out.tabIndex = 0;
    r.files = el('ul', 'ag-files');
    r.rv = el('div', 'rv-agent');
    r.body.appendChild(r.task);
    r.body.appendChild(r.out);
    r.body.appendChild(r.files);
    r.el.appendChild(r.head);
    r.el.appendChild(r.rv);
    r.el.appendChild(r.body);
    r.toggle.addEventListener('click', () => {
      r.open = !r.open;
      r.toggle.setAttribute('aria-expanded', String(r.open));
      r.body.hidden = !r.open;
      r.el.classList.toggle('open', r.open);
      if (r.open) { r.shown = null; paintBody(r); }
    });
    return r;
  }
  function paintBody(r) {
    const a = r.a;
    if (!r.open) return;
    r.task.textContent = a.task ? `Task: ${a.task}` : '';
    const key = a.text.length + ':' + a.status;
    if (r.shown !== key) {
      r.shown = key;
      if (a.text && md) md.render(document, md.parse(a.text), r.out, { copy: (text) => call('copy', { text }).catch(() => {}) });
      else { r.out.textContent = ''; r.out.appendChild(el('p', 'ag-wait', a.status === 'running' ? 'Waiting for output\u2026' : (a.detail || 'No output.'))); }
      r.out.querySelectorAll('a[data-href]').forEach((x) => x.addEventListener('click', (ev) => { ev.preventDefault(); call('openExternal', { url: x.dataset.href }).catch((e) => toast(e.message)); }));
    }
    r.files.textContent = '';
    a.files.forEach((f) => r.files.appendChild(el('li', 'ag-file', f)));
    if (a.detail && a.text) r.files.appendChild(el('li', 'ag-note', a.detail));
  }
  function paintRow(r, now) {
    const a = r.a;
    r.el.dataset.status = a.status;
    r.chipText.textContent = STATUS[a.status];
    r.chip.dataset.status = a.status;
    r.spin.hidden = a.status !== 'running';
    r.name.textContent = a.label;
    r.name.title = a.task;
    r.time.textContent = fmtElapsed(elapsedOf(a, now));
    r.tool.textContent = a.status === 'running' ? (a.tool || 'starting\u2026') : (a.files.length ? `${a.files.length} changed ${a.files.length === 1 ? 'file' : 'files'}` : (a.detail || ''));
    r.stop.hidden = a.status !== 'running';
    r.stop.setAttribute('aria-label', 'Stop agent ' + a.label);
    if (hub.review) hub.review.paintAgent(r.rv, a);
    r.toggle.setAttribute('aria-label', `${a.label}, ${STATUS[a.status].toLowerCase()}`);
    paintBody(r);
  }
  function card(run) {
    const c = { run, rows: [] };
    c.el = el('div', 'card ag-card');
    c.el.setAttribute('role', 'group');
    const head = el('div', 'ag-card-head');
    c.title = el('p', 'card-title ag-card-title');
    c.stopAll = el('button', 'btn btn-ghost btn-sm', 'Stop all');
    c.stopAll.type = 'button';
    c.stopAll.addEventListener('click', () => { c.stopAll.disabled = true; call('cancel').catch((e) => { c.stopAll.disabled = false; toast(e.message); }); });
    head.appendChild(c.title);
    head.appendChild(c.stopAll);
    c.list = el('div', 'ag-list');
    c.foot = el('p', 'ag-foot');
    c.el.appendChild(head);
    c.el.appendChild(c.list);
    c.el.appendChild(c.foot);
    cards.push(c);
    return c;
  }
  function paintCard(c, now) {
    const list = runAgents(st, c.run);
    list.forEach((a) => {
      let r = c.rows.find((x) => x.a === a);
      if (!r) { r = row(a); c.rows.push(r); c.list.appendChild(r.el); }
      paintRow(r, now);
    });
    c.title.textContent = headerText(list);
    c.el.setAttribute('aria-label', c.title.textContent);
    const running = list.length - doneCount(list);
    c.stopAll.hidden = running === 0;
    const failed = list.filter((a) => a.status === 'failed').length;
    c.foot.textContent = running === 0 && list.length ? (failed ? `${failed} failed. Jade checks the results and writes the answer.` : 'All finished. Jade checks the results and writes the answer.') : '';
    c.foot.hidden = !c.foot.textContent;
  }
  function paintAll() {
    const now = Date.now();
    cards.forEach((c) => paintCard(c, now));
    const live = st.agents.some((a) => a.status === 'running');
    if (live && !timer) timer = setInterval(() => { const n = Date.now(); cards.forEach((c) => c.rows.forEach((r) => { if (r.a.status === 'running') { r.time.textContent = fmtElapsed(elapsedOf(r.a, n)); } })); hub.emit('agents:tick'); }, 500);
    else if (!live && timer) { clearInterval(timer); timer = null; }
    hub.emit('agents:change');
  }
  let queued = false;
  const schedule = () => { if (queued) return; queued = true; setTimeout(() => { queued = false; paintAll(); }, 120); };

  // ---- events
  hub.on('event', (ev) => {
    if (ev.event === 'session') {
      if (ev.agents_mode) { A.mode = cleanMode(ev.agents_mode); A.max = cleanMax(ev.agents_max); }
      paintSwitch();
      return;
    }
    if (apply(st, ev, Date.now())) { if (ev.event === 'agents_plan' || ev.event === 'agent_done' || ev.event === 'done' || ev.event === 'agents_done') paintAll(); else schedule(); }
  });
  hub.on('state', paintSwitch);
  hub.on('chat:clear', () => { st.agents = []; st.runs = 0; st.summary = null; cards.length = 0; if (timer) { clearInterval(timer); timer = null; } hub.emit('agents:change'); });

  window.addEventListener('keydown', (e) => {
    if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== 'KeyA') return;
    if (document.querySelector('dialog[open]')) return;
    e.preventDefault();
    setAgents(A.mode === 'parallel' ? 'single' : 'parallel');
  });

  hub.agents = {
    /** The card for the latest plan; app.js puts it into the chat. */
    card: () => { const c = card(st.runs); paintCard(c, Date.now()); return c.el; },
    list: () => st.agents.slice(),
    labelOf: (id) => { const a = find(st, id); return a ? a.label : ''; },
    elapsed: (a) => elapsedOf(a, Date.now()),
    fmtElapsed,
    mode: () => A.mode,
    max: () => A.max,
    /** Arguments for start_session. Single is the engine default, so it sends nothing. */
    startArgs: () => (A.mode === 'parallel' ? { agentsMode: 'parallel', agentsMax: A.max } : {}),
    /** Settings page default: only applies before a session exists. */
    setDefault: (mode, max) => { if (hasSession()) return; A.mode = cleanMode(mode); A.max = cleanMax(max); paintSwitch(); },
  };
  hub.actions = Object.assign(hub.actions || {}, { setAgents: (mode) => setAgents(mode) });
  paintSwitch();
}(typeof window !== 'undefined' ? window : globalThis));
