/* Jade Desktop: automation. (1) Compare: one task on 2 or 3 AIs side by side, pick one. (2) Schedules page: tasks that run
   on their own while the app is open. (3) Auto-review of approvals: the setting and the note on the approval card.
   Pure helpers also load from Node for tests. Every node is built with createElement/textContent. */
(function (root) {
  'use strict';

  // -- pure helpers --------------------------------------------------------------
  const BACKENDS = ['claude', 'codex', 'kiro', 'api'];
  const NICE = { claude: 'Claude Code', codex: 'Codex', kiro: 'Kiro', api: 'API key' };
  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MAX_TEXT = 20000;
  const END = { done: 'done', error: 'failed', interrupted: 'stopped' };

  /** Rows from the dialog [{ backend, model, on }] to targets for the engine. Needs 2 or 3 chosen. */
  function cleanTargets(rows) {
    const chosen = (Array.isArray(rows) ? rows : []).filter((r) => r && r.on && BACKENDS.includes(r.backend));
    if (chosen.length < 2) return { error: 'Choose at least 2 AIs.', targets: [] };
    if (chosen.length > 3) return { error: 'Choose at most 3 AIs.', targets: [] };
    const targets = chosen.map((r) => {
      const model = String(r.model || '').trim().slice(0, 100);
      return model ? { backend: r.backend, model } : { backend: r.backend };
    });
    return { error: '', targets };
  }

  const createCompare = () => ({ agents: [], done: false, picked: null });
  const cmpFind = (st, id) => st.agents.find((a) => a.id === id) || null;

  /** Folds one engine event into the compare state. Returns true when something changed. */
  function compareApply(st, ev, now) {
    const t = Number.isFinite(now) ? now : Date.now();
    if (!ev || typeof ev !== 'object') return false;
    if (ev.event === 'agents_plan' && ev.compare === true) {
      st.agents = (Array.isArray(ev.agents) ? ev.agents : []).slice(0, 3).filter((a) => a && typeof a.agent_id === 'string').map((a) => ({
        id: a.agent_id, label: String(a.label || a.agent_id).slice(0, 80), backend: String(a.backend || ''), model: String(a.model || ''),
        status: 'running', text: '', t0: t, ms: 0, files: [], stat: null, diff: [], detail: '' }));
      st.done = false; st.picked = null;
      return true;
    }
    if (ev.event === 'done') {
      let any = false;
      st.agents.forEach((a) => { if (a.status === 'running') { a.status = 'stopped'; a.ms = t - a.t0; any = true; } });
      if (st.agents.length && !st.done) { st.done = true; any = true; }
      return any;
    }
    if (ev.event === 'compare_done') {
      (Array.isArray(ev.agents) ? ev.agents : []).forEach((x) => {
        const a = x && cmpFind(st, x.agent_id);
        if (!a) return;
        a.files = Array.isArray(x.changed_files) ? x.changed_files.filter((f) => typeof f === 'string').slice(0, 200) : a.files;
        a.stat = x.diffstat && typeof x.diffstat === 'object' ? { files: +x.diffstat.files || 0, additions: +x.diffstat.additions || 0, deletions: +x.diffstat.deletions || 0 } : null;
        a.diff = Array.isArray(x.diff) ? x.diff.filter((l) => typeof l === 'string').slice(0, 300) : [];
        if (x.detail && !a.detail) a.detail = String(x.detail);
        if (END[x.status]) a.status = END[x.status];
        if (Number.isFinite(x.elapsed_ms)) a.ms = x.elapsed_ms;
      });
      st.done = true;
      return true;
    }
    if (st.done || typeof ev.agent_id !== 'string') return false; // after the compare ends, a1, a2... belong to a later run
    const a = cmpFind(st, ev.agent_id);
    if (!a) return false;
    if (ev.event === 'agent_start') { a.t0 = t; return true; }
    if (ev.event === 'agent_text') { a.text = (a.text + String(ev.text || '')).slice(-MAX_TEXT); return true; }
    if (ev.event === 'agent_done') {
      a.status = END[ev.status] || 'failed';
      a.ms = Number.isFinite(ev.elapsed_ms) ? ev.elapsed_ms : t - a.t0;
      if (typeof ev.text === 'string' && ev.text) a.text = ev.text.slice(0, MAX_TEXT);
      a.detail = String(ev.detail || '');
      a.files = Array.isArray(ev.changed_files) ? ev.changed_files.filter((f) => typeof f === 'string').slice(0, 200) : [];
      return true;
    }
    return false;
  }

  /** "3 files +12 -4", "no changes" */
  function fmtStat(stat, files) {
    const n = stat ? stat.files : (files ? files.length : 0);
    if (!n) return 'no changes';
    return `${n} ${n === 1 ? 'file' : 'files'}` + (stat ? ` +${stat.additions} -${stat.deletions}` : '');
  }

  const two = (n) => String(n).padStart(2, '0');
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  /** Local time: "Today 09:00", "Tomorrow 09:00", "Thu 24 Dec 09:00". */
  function fmtWhen(ms, now) {
    if (!Number.isFinite(ms)) return '-';
    const d = new Date(ms);
    const n = now instanceof Date ? now : new Date();
    const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((start(d) - start(n)) / 86400000);
    const hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
    if (days === 0) return `Today ${hm}`;
    if (days === 1) return `Tomorrow ${hm}`;
    if (days === -1) return `Yesterday ${hm}`;
    return `${DAY_NAMES[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${hm}`;
  }

  /** "Every weekday at 09:00", "Mon, Wed at 08:30", "Every 6 hours" (same wording as src/lib/schedules.js). */
  function describeSchedule(s) {
    if (s.mode === 'hours') return s.everyHours === 1 ? 'Every hour' : `Every ${s.everyHours} hours`;
    const days = [...s.days].sort((a, b) => a - b);
    const label = days.length === 7 ? 'Every day' : (days.join() === '1,2,3,4,5' ? 'Every weekday' : days.map((d) => DAY_NAMES[d]).join(', '));
    return `${label} at ${s.time}`;
  }

  const RUN_WORD = { running: 'RUNNING', done: 'DONE', error: 'FAILED', interrupted: 'STOPPED' };
  /** Status chip text for a schedule row. */
  function scheduleChip(s) {
    if (s.running) return 'RUNNING';
    if (!s.enabled) return 'OFF';
    return s.lastRun ? RUN_WORD[s.lastRun.status] || 'ON' : 'ON';
  }

  /** The line on an approval card after the reviewer looked at it. */
  function reviewLine(ev) {
    if (!ev || typeof ev.reason !== 'string') return '';
    const reason = ev.reason.trim().replace(/[.\s]+$/, '').slice(0, 200);
    if (ev.decision === 'APPROVE') return `Auto-approved: ${reason}`;
    if (ev.decision === 'ASK') return `Reviewer asks you: ${reason}`;
    return '';
  }

  /** Form values to the payload the main process validates. Returns { error } for the first problem. */
  const DELIVER = [['desktop', 'This computer (notification)'], ['telegram', 'Telegram'], ['slack', 'Slack'], ['discord', 'Discord'], ['teams', 'Microsoft Teams']];
  function scheduleForm(f) {
    const title = String(f.title || '').trim();
    if (!title) return { error: 'Give the schedule a title.' };
    if (!String(f.prompt || '').trim()) return { error: 'Write the prompt Jade should run.' };
    if (!f.root) return { error: 'Choose the project folder.' };
    if (!BACKENDS.includes(f.backend)) return { error: 'Choose an AI.' };
    const out = { title, prompt: String(f.prompt), root: f.root, backend: f.backend, access: f.access === 'edit' ? 'edit' : 'read', deliver: DELIVER.some((d) => d[0] === f.deliver) ? f.deliver : 'desktop', mode: f.mode === 'hours' ? 'hours' : 'days', enabled: f.enabled !== false };
    if (f.id) out.id = f.id;
    if (out.mode === 'days') {
      const days = [...(f.days || [])].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
      if (!days.length) return { error: 'Pick at least one day.' };
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(f.time || ''))) return { error: 'Set a time like 09:30.' };
      out.days = days; out.time = f.time;
    } else {
      const n = Number(f.everyHours);
      if (!Number.isInteger(n) || n < 1 || n > 168) return { error: 'Hours must be a whole number from 1 to 168.' };
      out.everyHours = n;
    }
    return { value: out };
  }

  const pure = { BACKENDS, NICE, cleanTargets, createCompare, compareApply, fmtStat, fmtWhen, describeSchedule, scheduleChip, reviewLine, scheduleForm };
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
  const button = (text, cls, fn) => { const b = el('button', 'btn ' + (cls || 'btn-ghost'), text); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; };
  const toast = (t) => (typeof hub.toast === 'function' ? hub.toast(t) : undefined);
  async function call(name, payload) {
    if (typeof api[name] !== 'function') throw new Error('not available yet');
    const r = await api[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const md = window.JadeMarkdown;
  const chat = $('chat');
  const stateOf = () => hub.state || {};
  function mkDialog(cls, label) {
    const d = el('dialog', 'modal ' + cls);
    d.setAttribute('aria-label', label);
    document.body.appendChild(d);
    return d;
  }
  function choose(d) { return new Promise((res) => d.addEventListener('close', () => res(d.returnValue), { once: true })); }

  // ---- 1. Compare -----------------------------------------------------------------
  const cmp = createCompare();
  let cmpCard = null;
  let cmpTimer = null;

  function colFor(a) {
    const c = { a };
    c.el = el('section', 'cmp-col');
    c.el.setAttribute('aria-label', a.label);
    const head = el('div', 'cmp-head');
    c.name = el('h3', 'cmp-name', a.label);
    c.chip = el('span', 'cmp-chip');
    c.spin = el('span', 'spin');
    c.spin.setAttribute('aria-hidden', 'true');
    c.chipText = el('span');
    c.chip.appendChild(c.spin);
    c.chip.appendChild(c.chipText);
    head.appendChild(c.name);
    head.appendChild(c.chip);
    c.meta = el('p', 'cmp-meta');
    c.stat = el('p', 'cmp-stat');
    c.diffLabel = el('p', 'cmp-sub', 'Changes');
    c.diff = el('pre', 'cmp-diff');
    c.diff.tabIndex = 0;
    c.diff.setAttribute('aria-label', 'Diff preview, ' + a.label);
    c.textLabel = el('p', 'cmp-sub', 'Answer');
    c.text = el('div', 'answer cmp-text');
    c.text.tabIndex = 0;
    c.pick = button('Pick this one', 'btn-primary btn-sm cmp-pick');
    c.pick.addEventListener('click', () => pickOne(a.id));
    [head, c.meta, c.stat, c.diffLabel, c.diff, c.textLabel, c.text, c.pick].forEach((n) => c.el.appendChild(n));
    return c;
  }
  const WORD = { running: 'RUNNING', done: 'DONE', failed: 'FAILED', stopped: 'STOPPED' };
  function paintCol(c, now) {
    const a = c.a;
    c.el.dataset.status = a.status;
    c.chip.dataset.status = a.status;
    c.chipText.textContent = WORD[a.status];
    c.spin.hidden = a.status !== 'running';
    const ms = a.status === 'running' ? Math.max(0, now - a.t0) : a.ms;
    const fmt = hub.agents && hub.agents.fmtElapsed ? hub.agents.fmtElapsed : (x) => `${Math.floor(x / 1000)}s`;
    c.meta.textContent = `${a.backend}${a.model ? ' \u00b7 ' + a.model : ' \u00b7 default model'} \u00b7 ${fmt(ms)}`;
    c.stat.textContent = a.status === 'running' ? 'Working\u2026' : fmtStat(a.stat, a.files) + (a.detail ? ` \u00b7 ${a.detail}` : '');
    const key = a.diff.length + ':' + a.status;
    if (c.shownDiff !== key) {
      c.shownDiff = key;
      c.diff.textContent = '';
      if (!a.diff.length) c.diff.appendChild(el('span', 'cmp-none', a.status === 'running' ? 'Waiting for the run to finish\u2026' : 'No file changes.'));
      a.diff.forEach((ln) => {
        const kind = ln.startsWith('+++') || ln.startsWith('---') || ln.startsWith('diff ') || ln.startsWith('index ') ? 'meta' : (ln.startsWith('@@') ? 'hunk' : (ln[0] === '+' ? 'add' : (ln[0] === '-' ? 'del' : '')));
        c.diff.appendChild(el('span', 'cmp-ln ' + kind, ln || ' '));
      });
    }
    const tkey = a.text.length + ':' + a.status;
    if (c.shownText !== tkey) {
      c.shownText = tkey;
      if (a.text && md) md.render(document, md.parse(a.text), c.text, { copy: (t) => call('copy', { text: t }).catch(() => {}) });
      else { c.text.textContent = ''; c.text.appendChild(el('p', 'cmp-none', a.status === 'running' ? 'Waiting for output\u2026' : 'No answer.')); }
    }
    const locked = !cmp.done || cmp.picked !== null;
    c.pick.disabled = locked || a.status !== 'done';
    c.pick.hidden = cmp.picked !== null && cmp.picked !== a.id;
    c.pick.textContent = cmp.picked === a.id ? 'Picked' : 'Pick this one';
    c.pick.setAttribute('aria-label', `Pick ${a.label}: merge its changes and discard the others`);
    c.el.classList.toggle('picked', cmp.picked === a.id);
  }
  function buildCard() {
    const card = { cols: [] };
    card.el = el('div', 'card cmp-card');
    card.el.setAttribute('role', 'group');
    card.el.setAttribute('aria-label', 'Compare');
    const head = el('div', 'cmp-card-head');
    head.appendChild(el('p', 'card-title cmp-title', 'Compare'));
    card.stop = button('Stop all', 'btn-ghost btn-sm', () => { card.stop.disabled = true; call('cancel').catch((e) => { card.stop.disabled = false; toast(e.message); }); });
    head.appendChild(card.stop);
    card.grid = el('div', 'cmp-grid');
    card.foot = el('p', 'cmp-foot');
    card.el.appendChild(head);
    card.el.appendChild(card.grid);
    card.el.appendChild(card.foot);
    return card;
  }
  function paintCard() {
    if (!cmpCard) return;
    const now = Date.now();
    cmp.agents.forEach((a) => {
      let c = cmpCard.cols.find((x) => x.a === a);
      if (!c) { c = colFor(a); cmpCard.cols.push(c); cmpCard.grid.appendChild(c.el); }
      paintCol(c, now);
    });
    cmpCard.grid.style.setProperty('--cmp-cols', String(Math.max(1, cmp.agents.length)));
    const running = cmp.agents.filter((a) => a.status === 'running').length;
    cmpCard.stop.hidden = running === 0;
    cmpCard.foot.textContent = cmp.picked ? `Merged ${(cmp.agents.find((a) => a.id === cmp.picked) || {}).label || 'the pick'}. The other runs were discarded.`
      : (cmp.done ? 'Pick the run to keep. Its changes are merged into your project; the others are discarded.' : `${cmp.agents.length - running} of ${cmp.agents.length} finished`);
    const live = running > 0;
    if (live && !cmpTimer) cmpTimer = setInterval(paintCard, 1000);
    else if (!live && cmpTimer) { clearInterval(cmpTimer); cmpTimer = null; }
  }
  function showCard() {
    cmpCard = buildCard();
    const empty = $('empty');
    if (empty) empty.hidden = true;
    chat.appendChild(cmpCard.el);
    paintCard();
    chat.scrollTop = chat.scrollHeight;
  }

  const pickDlg = mkDialog('modal-danger cmp-pick-dlg', 'Pick a run');
  (function () {
    const form = el('form', 'modal-body');
    form.method = 'dialog';
    form.appendChild(el('h2', 'modal-title', 'Keep this run?'));
    pickDlg.text = el('p');
    form.appendChild(pickDlg.text);
    const row = el('div', 'modal-actions');
    const no = el('button', 'btn btn-ghost', 'Cancel'); no.value = 'cancel'; no.autofocus = true;
    const yes = el('button', 'btn btn-danger', 'Merge and discard the others'); yes.value = 'yes';
    row.appendChild(no); row.appendChild(yes);
    form.appendChild(row);
    pickDlg.appendChild(form);
  }());

  async function pickOne(id) {
    const a = cmp.agents.find((x) => x.id === id);
    if (!a || cmp.picked) return;
    const others = cmp.agents.filter((x) => x.id !== id);
    pickDlg.text.textContent = `The changes of ${a.label} (${fmtStat(a.stat, a.files)}) are merged into your project. The worktrees of ${others.map((x) => x.label).join(' and ')} are deleted. This cannot be undone.`;
    pickDlg.returnValue = '';
    pickDlg.showModal();
    if (await choose(pickDlg) !== 'yes') return;
    // the merge and discard requests belong to the review feature; until it is installed there is nothing to call
    if (typeof api.agentMerge !== 'function' || typeof api.agentDiscard !== 'function') { toast('Merge not available yet.'); return; }
    try {
      await call('agentMerge', { agentId: id });
    } catch (e) { toast(e.message); return; }
    cmp.picked = id;
    paintCard();
    for (const o of others) { try { await call('agentDiscard', { agentId: o.id }); } catch (e) { toast(`Could not discard ${o.label}: ${e.message}`); } }
    toast(`Merged ${a.label}.`);
  }

  // composer button + dialog
  const dlg = mkDialog('cmp-dlg', 'Compare on');
  const dlgBody = el('form', 'modal-body');
  dlgBody.method = 'dialog';
  dlgBody.appendChild(el('p', 'label', 'Compare'));
  dlgBody.appendChild(el('h2', 'modal-title', 'Compare on\u2026'));
  dlgBody.appendChild(el('p', 'modal-lead', 'Run the message in the box on 2 or 3 AIs at once. Each works in its own git worktree, so your project stays untouched until you pick one.'));
  const rowsBox = el('div', 'cmp-rows');
  dlgBody.appendChild(rowsBox);
  const dlgMsg = el('p', 'cmp-msg');
  dlgMsg.setAttribute('role', 'alert');
  dlgBody.appendChild(dlgMsg);
  const dlgRow = el('div', 'modal-actions');
  const dlgCancel = el('button', 'btn btn-ghost', 'Cancel'); dlgCancel.value = 'cancel'; dlgCancel.type = 'button';
  dlgCancel.addEventListener('click', () => dlg.close('cancel'));
  const dlgRun = el('button', 'btn btn-primary', 'Run compare'); dlgRun.type = 'submit'; dlgRun.value = 'run';
  dlgRow.appendChild(dlgCancel); dlgRow.appendChild(dlgRun);
  dlgBody.appendChild(dlgRow);
  dlg.appendChild(dlgBody);
  let rows = [];

  function drawRows() {
    rowsBox.textContent = '';
    const ups = (stateOf().uplinks || []).filter((u) => BACKENDS.includes(u.name));
    const list = ups.length ? ups : BACKENDS.map((n) => ({ name: n, usable: true, status: '' }));
    rows = list.map((u, i) => rows.find((r) => r.backend === u.name) || { backend: u.name, model: '', on: false });
    list.forEach((u, i) => {
      const r = rows[i];
      const line = el('div', 'cmp-row');
      const lab = el('label', 'check cmp-pickbox');
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = r.on && u.usable !== false; cb.disabled = u.usable === false;
      cb.addEventListener('change', () => { r.on = cb.checked; dlgMsg.textContent = ''; });
      lab.appendChild(cb);
      lab.appendChild(document.createTextNode(' ' + NICE[u.name]));
      line.appendChild(lab);
      const note = el('span', 'cmp-note', u.usable === false ? (u.status || 'not available') : (u.status || ''));
      line.appendChild(note);
      const model = el('input', 'field cmp-model');
      model.type = 'text'; model.maxLength = 100; model.value = r.model; model.placeholder = 'default model'; model.autocomplete = 'off';
      model.setAttribute('aria-label', `Model for ${NICE[u.name]} (optional)`);
      model.disabled = u.usable === false;
      model.addEventListener('input', () => { r.model = model.value; });
      line.appendChild(model);
      rowsBox.appendChild(line);
    });
  }
  async function openCompare() {
    const s = stateOf();
    if (!s.session) { toast('Choose an AI first.'); if (hub.actions && hub.actions.chooseAI) hub.actions.chooseAI(); return; }
    if (s.busy) { toast('Jade is working. Compare when the run ends.'); return; }
    const text = $('composer-input').value.trim();
    if (!text) { toast('Type the task in the message box first.'); $('composer-input').focus(); return; }
    dlgMsg.textContent = '';
    drawRows();
    if (!(stateOf().uplinks || []).length) api.uplinks(stateOf().root ? { root: stateOf().root } : {});
    if (!dlg.open) dlg.showModal();
  }
  dlgBody.addEventListener('submit', async (e) => {
    e.preventDefault();
    const { error, targets } = cleanTargets(rows);
    if (error) { dlgMsg.textContent = error; return; }
    const input = $('composer-input');
    const text = input.value.trim();
    if (!text) { dlgMsg.textContent = 'The message box is empty.'; return; }
    dlg.close('run');
    input.value = '';
    input.dispatchEvent(new Event('input'));
    if (hub.addUser) hub.addUser(text, []);
    stateOf().busy = true;
    if (hub.renderTop) hub.renderTop();
    try { await call('compare', { text, targets }); } catch (err) { stateOf().busy = false; if (hub.renderTop) hub.renderTop(); toast(err.message); }
  });
  const cmpBtn = $('compare-btn');
  if (cmpBtn) cmpBtn.addEventListener('click', openCompare);
  hub.on('event', (ev) => { if (ev.event === 'uplinks' && dlg.open) setTimeout(drawRows, 0); });

  hub.on('event', (ev) => {
    if (ev.event === 'agents_plan' && ev.compare === true) { compareApply(cmp, ev); showCard(); return; }
    if (!cmpCard) return;
    if (compareApply(cmp, ev)) paintCard();
  });
  hub.on('chat:clear', () => { cmp.agents = []; cmp.done = false; cmp.picked = null; cmpCard = null; if (cmpTimer) { clearInterval(cmpTimer); cmpTimer = null; } });

  // ---- 2. Schedules page ------------------------------------------------------------
  let sched = [];
  let listBox = null;
  let pageBody = null;

  const schedForm = mkDialog('sch-dlg', 'Schedule');
  const sf = {};
  (function () {
    const form = el('form', 'modal-body');
    form.method = 'dialog';
    sf.form = form;
    sf.heading = el('h2', 'modal-title', 'New schedule');
    form.appendChild(sf.heading);
    const field = (label, node, hint) => {
      const w = el('div', 'sch-field');
      const l = el('label', 'sch-label', label);
      node.id = node.id || 'sch-' + label.toLowerCase().replace(/[^a-z]+/g, '-');
      l.htmlFor = node.id;
      w.appendChild(l);
      w.appendChild(node);
      if (hint) w.appendChild(el('p', 'sch-hint', hint));
      form.appendChild(w);
      return w;
    };
    sf.title = el('input', 'field'); sf.title.type = 'text'; sf.title.maxLength = 80; sf.title.autocomplete = 'off';
    field('Title', sf.title);
    sf.prompt = el('textarea', 'field sch-prompt'); sf.prompt.rows = 4; sf.prompt.maxLength = MAX_TEXT;
    field('Prompt', sf.prompt, 'It runs on its own, so write it as a complete task. Do not put keys or passwords here: the schedule is stored in plain text.');
    const folderRow = el('div', 'sch-folder');
    sf.root = el('input', 'field'); sf.root.type = 'text'; sf.root.readOnly = true; sf.root.placeholder = 'No folder chosen';
    folderRow.appendChild(sf.root);
    folderRow.appendChild(button('Choose folder\u2026', 'btn-ghost', async () => {
      const f = await call('pickFolder').catch((e) => { toast(e.message); return null; });
      if (f) sf.root.value = f;
    }));
    const wf = el('div', 'sch-field');
    wf.appendChild(el('label', 'sch-label', 'Project folder'));
    sf.root.setAttribute('aria-label', 'Project folder');
    wf.appendChild(folderRow);
    form.appendChild(wf);
    sf.backend = el('select', 'field');
    BACKENDS.forEach((n) => { const o = el('option', '', NICE[n]); o.value = n; sf.backend.appendChild(o); });
    field('AI', sf.backend);
    sf.deliver = el('select', 'field');
    DELIVER.forEach(([v, n]) => { const o = el('option', '', n); o.value = v; sf.deliver.appendChild(o); });
    field('Deliver to', sf.deliver, 'The result is always saved to your sessions. To also send it to a chat app, set that app up on the Gateway page first.');
    sf.access = seg('Permission', [['read', 'plan', 'Reads and plans only'], ['edit', 'auto', 'May edit files in the project']]);
    const wa = el('div', 'sch-field');
    wa.appendChild(el('p', 'sch-label', 'Permission'));
    wa.appendChild(sf.access.node);
    wa.appendChild(el('p', 'sch-hint', 'plan only reads. auto may edit files; any command that needs approval is refused because nobody is watching. yolo is not available here.'));
    form.appendChild(wa);
    sf.mode = seg('When', [['days', 'On days', 'Chosen weekdays at a time'], ['hours', 'Every N hours', 'A repeating interval']], () => paintMode());
    const wm = el('div', 'sch-field');
    wm.appendChild(el('p', 'sch-label', 'When'));
    wm.appendChild(sf.mode.node);
    form.appendChild(wm);
    sf.daysBox = el('div', 'sch-days');
    sf.dayBtns = DAY_NAMES.map((n, i) => {
      const b = el('button', 'sch-day', n); b.type = 'button'; b.setAttribute('aria-pressed', 'false'); b.dataset.day = String(i);
      b.addEventListener('click', () => { b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')); });
      sf.daysBox.appendChild(b);
      return b;
    });
    sf.time = el('input', 'field sch-time'); sf.time.type = 'time'; sf.time.id = 'sch-time'; sf.time.setAttribute('aria-label', 'Time (your local time)');
    sf.daysBox.appendChild(sf.time);
    form.appendChild(sf.daysBox);
    sf.hoursBox = el('div', 'sch-hours');
    sf.hours = el('input', 'field sch-num'); sf.hours.type = 'number'; sf.hours.min = '1'; sf.hours.max = '168'; sf.hours.step = '1'; sf.hours.setAttribute('aria-label', 'Hours between runs');
    sf.hoursBox.appendChild(el('span', 'muted', 'Every'));
    sf.hoursBox.appendChild(sf.hours);
    sf.hoursBox.appendChild(el('span', 'muted', 'hours'));
    form.appendChild(sf.hoursBox);
    form.appendChild(el('p', 'sch-hint', 'Times use this computer\u2019s local time. A run starts only while Jade is open; after a closed period it catches up with one run.'));
    const en = el('label', 'check'); sf.enabled = el('input'); sf.enabled.type = 'checkbox'; en.appendChild(sf.enabled); en.appendChild(document.createTextNode(' Enabled'));
    form.appendChild(en);
    sf.msg = el('p', 'cmp-msg'); sf.msg.setAttribute('role', 'alert');
    form.appendChild(sf.msg);
    const row = el('div', 'modal-actions');
    const cancel = el('button', 'btn btn-ghost', 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', () => schedForm.close('cancel'));
    sf.save = el('button', 'btn btn-primary', 'Save schedule'); sf.save.type = 'submit';
    row.appendChild(cancel); row.appendChild(sf.save);
    form.appendChild(row);
    schedForm.appendChild(form);
  }());
  function seg(label, options, onPick) {
    const g = el('div', 'seg');
    g.setAttribute('role', 'radiogroup');
    g.setAttribute('aria-label', label);
    const items = options.map(([v, text, title]) => { const b = el('button', 'seg-btn', text); b.type = 'button'; b.setAttribute('role', 'radio'); b.dataset.value = v; if (title) b.title = title; return b; });
    const api2 = { node: g, value: options[0][0] };
    const paint = () => items.forEach((b) => { const on = b.dataset.value === api2.value; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; });
    items.forEach((b, i) => {
      b.addEventListener('click', () => { api2.value = b.dataset.value; paint(); if (onPick) onPick(api2.value); });
      b.addEventListener('keydown', (e) => {
        const n = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1 }[e.key];
        if (n === undefined) return;
        e.preventDefault();
        const t = items[(n + items.length) % items.length];
        t.focus(); t.click();
      });
      g.appendChild(b);
    });
    api2.set = (v) => { api2.value = v; paint(); };
    paint();
    return api2;
  }
  function paintMode() {
    sf.daysBox.hidden = sf.mode.value !== 'days';
    sf.hoursBox.hidden = sf.mode.value !== 'hours';
  }
  function openForm(s) {
    const editing = !!s;
    const v = s || { title: '', prompt: '', root: stateOf().root || '', backend: stateOf().backend && BACKENDS.includes(stateOf().backend) ? stateOf().backend : 'codex', access: 'read', mode: 'days', days: [1, 2, 3, 4, 5], time: '09:00', everyHours: 6, enabled: true };
    sf.id = s ? s.id : null;
    sf.heading.textContent = editing ? 'Edit schedule' : 'New schedule';
    sf.title.value = v.title; sf.prompt.value = v.prompt; sf.root.value = v.root || ''; sf.backend.value = v.backend;
    sf.access.set(v.access); sf.mode.set(v.mode); sf.deliver.value = v.deliver || 'desktop';
    sf.dayBtns.forEach((b) => b.setAttribute('aria-pressed', String((v.days || []).includes(Number(b.dataset.day)))));
    sf.time.value = v.time || '09:00'; sf.hours.value = String(v.everyHours || 6); sf.enabled.checked = v.enabled !== false;
    sf.msg.textContent = '';
    paintMode();
    schedForm.showModal();
    sf.title.focus();
  }
  sf.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const days = sf.dayBtns.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => Number(b.dataset.day));
    const r = scheduleForm({ id: sf.id, title: sf.title.value, prompt: sf.prompt.value, root: sf.root.value, backend: sf.backend.value, access: sf.access.value, deliver: sf.deliver.value,
      mode: sf.mode.value, days, time: sf.time.value, everyHours: sf.hours.value, enabled: sf.enabled.checked });
    if (r.error) { sf.msg.textContent = r.error; return; }
    sf.save.disabled = true;
    try { sched = await call('scheduleSave', r.value); schedForm.close('saved'); drawList(); toast('Schedule saved.'); }
    catch (err) { sf.msg.textContent = err.message; }
    finally { sf.save.disabled = false; }
  });

  const delDlg = mkDialog('modal-danger', 'Delete schedule');
  (function () {
    const form = el('form', 'modal-body');
    form.method = 'dialog';
    form.appendChild(el('h2', 'modal-title', 'Delete this schedule?'));
    delDlg.text = el('p');
    form.appendChild(delDlg.text);
    const row = el('div', 'modal-actions');
    const no = el('button', 'btn btn-ghost', 'Keep it'); no.value = 'cancel'; no.autofocus = true;
    const yes = el('button', 'btn btn-danger', 'Delete'); yes.value = 'yes';
    row.appendChild(no); row.appendChild(yes);
    form.appendChild(row);
    delDlg.appendChild(form);
  }());

  function card(s) {
    const c = el('article', 'sch-card');
    c.dataset.id = s.id;
    const top = el('div', 'sch-top');
    top.appendChild(el('h3', 'sch-title', s.title));
    const chip = scheduleChip(s);
    top.appendChild(el('span', 'st ' + (chip === 'DONE' || chip === 'ON' ? 'st-pass' : (chip === 'FAILED' ? 'st-fail' : (chip === 'RUNNING' ? 'st-warn' : 'st-idle'))), chip));
    c.appendChild(top);
    c.appendChild(el('p', 'sch-when', describeSchedule(s)));
    const project = String(s.root || '').split(/[\\/]/).filter(Boolean).pop() || s.root;
    c.appendChild(el('p', 'sch-meta', `${project} \u00b7 ${NICE[s.backend] || s.backend} \u00b7 ${s.access === 'edit' ? 'auto' : 'plan'}${s.deliver && s.deliver !== 'desktop' ? ' \u00b7 to ' + s.deliver : ''}`));
    const facts = el('dl', 'sch-facts');
    const fact = (k, v) => { facts.appendChild(el('dt', '', k)); facts.appendChild(el('dd', '', v)); };
    fact('Last run', s.lastRun ? `${fmtWhen(s.lastRun.at)} \u00b7 ${RUN_WORD[s.lastRun.status] || s.lastRun.status}${s.lastRun.detail ? ' \u00b7 ' + s.lastRun.detail : ''}` : 'never');
    fact('Next run', !s.enabled ? 'off' : (s.running ? 'running now' : (s.nextRun ? (s.nextRun <= Date.now() ? 'on the next check' : fmtWhen(s.nextRun)) : '-')));
    c.appendChild(facts);
    const row = el('div', 'sch-actions');
    const run = button('Run now', 'btn-primary btn-sm', async () => { run.disabled = true; try { sched = await call('scheduleRunNow', { id: s.id }); toast('Started. The transcript is saved in your sessions when it ends.'); drawList(); } catch (e) { toast(e.message); run.disabled = false; } });
    run.disabled = !!s.running;
    run.setAttribute('aria-label', 'Run ' + s.title + ' now');
    const edit = button('Edit', 'btn-ghost btn-sm', () => openForm(s));
    edit.setAttribute('aria-label', 'Edit ' + s.title);
    const del = button('Delete', 'btn-ghost btn-sm', async () => {
      delDlg.text.textContent = `"${s.title}" stops running. Sessions it already saved stay in your history.`;
      delDlg.returnValue = ''; delDlg.showModal();
      if (await choose(delDlg) !== 'yes') return;
      try { sched = await call('scheduleDelete', { id: s.id }); drawList(); toast('Schedule deleted.'); } catch (e) { toast(e.message); }
    });
    del.setAttribute('aria-label', 'Delete ' + s.title);
    [run, edit, del].forEach((b) => row.appendChild(b));
    c.appendChild(row);
    return c;
  }
  function drawList() {
    if (!listBox || !listBox.isConnected) return;
    listBox.textContent = '';
    if (!sched.length) {
      const b = el('div', 'page-state');
      b.appendChild(el('h2', 'page-state-title', 'No schedules yet'));
      b.appendChild(el('p', 'muted', 'Schedule a prompt to run on its own, for example a weekday review of your open changes. It runs while Jade is open and saves its transcript to your sessions.'));
      b.appendChild(button('New schedule', 'btn-primary', () => openForm()));
      listBox.appendChild(b);
      return;
    }
    sched.forEach((s) => listBox.appendChild(card(s)));
  }
  async function loadList() {
    try { sched = await call('schedulesList'); } catch (e) { toast(e.message); }
    drawList();
  }
  function renderSchedulesPage() {
    pageBody = hub.pageFrame('Schedules', 'Scheduled tasks', 'Prompts that run on their own while Jade is open. Each run uses its own engine, saves a transcript to your sessions (tagged scheduled) and notifies you when it ends.');
    const bar = el('div', 'page-toolbar');
    bar.appendChild(button('New schedule', 'btn-primary', () => openForm()));
    bar.appendChild(button('Refresh', 'btn-ghost', loadList));
    pageBody.appendChild(bar);
    listBox = el('div', 'sch-list');
    pageBody.appendChild(listBox);
    drawList();
    loadList();
  }
  hub.extraPages = hub.extraPages || {};
  hub.extraPages.schedules = renderSchedulesPage;

  hub.on('event', (ev) => {
    if (ev.event === 'schedule_update' && ev.schedule) {
      const i = sched.findIndex((s) => s.id === ev.schedule.id);
      if (i >= 0) sched[i] = ev.schedule; else if (hub.currentPage && hub.currentPage() === 'schedules') { loadList(); return; }
      if (hub.currentPage && hub.currentPage() === 'schedules' && !schedForm.open) drawList();
    } else if (ev.event === 'schedule_run' && hub.shell && hub.shell.notify) {
      hub.shell.notify(ev.status === 'done' ? 'done' : 'error', ev.title, ev.body);
    }
  });

  // ---- 3. Auto-review of approvals ----------------------------------------------------
  const A = { autoReview: false };
  function syncEngine() { call('setAutoReview', { enabled: A.autoReview }).catch(() => {}); }
  function setAutoReview(on, remember) {
    A.autoReview = !!on;
    syncEngine();
    if (remember !== false) call('settingsSet', { autoReview: A.autoReview }).catch((e) => toast(e.message));
  }
  call('settingsGet').then((s) => { A.autoReview = s && s.autoReview === true; if (A.autoReview) syncEngine(); }).catch(() => {});

  function securityRow() {
    const r = el('div', 'set-row');
    const t = el('div', 'set-text');
    t.appendChild(el('p', 'set-label', 'Auto-review safe steps'));
    t.appendChild(el('p', 'set-hint muted small', 'Off by default. A fixed rule check always asks you for deletes, git push/reset/clean, network commands, files outside the project, package installs and sudo. For the rest, a separate read-only reviewer on the same AI answers APPROVE (approved once) or ASK (you decide).'));
    r.appendChild(t);
    const l = el('label', 'check');
    const i = el('input'); i.type = 'checkbox'; i.checked = A.autoReview;
    i.addEventListener('change', () => setAutoReview(i.checked));
    l.appendChild(i);
    l.appendChild(document.createTextNode(' On'));
    r.appendChild(l);
    return r;
  }

  hub.on('event', (ev) => {
    if (ev.event === 'session' && A.autoReview) syncEngine();
    if (ev.event !== 'auto_review') return;
    const line = reviewLine(ev);
    const card2 = document.querySelector(`.card.approval[data-approval-id="${Number(ev.approval_id)}"]`);
    if (!line || !card2) return;
    const old = card2.querySelector('.approval-review');
    if (old) old.remove();
    const p = el('p', 'approval-review ' + (ev.decision === 'APPROVE' ? 'ok' : 'ask'), line);
    const row = card2.querySelector('.row');
    card2.insertBefore(p, row || null);
    if (ev.decision === 'APPROVE' && !card2.classList.contains('resolved')) {
      card2.classList.add('resolved');
      card2.querySelectorAll('button, input').forEach((b) => { b.disabled = true; });
    }
  });

  hub.auto = { securityRow, openCompare, setAutoReview: (on) => setAutoReview(on), autoReview: () => A.autoReview };
}(typeof window !== 'undefined' ? window : globalThis));
