/* Jade Desktop: the Nano bots page. Tiny single-purpose helpers: a name, an element icon, a short instruction and the AI each one uses
   (any CLI Jade can drive, with the model and saved account you pick). Hand a bot a small task from a quick prompt, the chat draft or a
   ticket; it runs in the project, several at once up to a small cap, and the result lands in the task list with its status, output,
   usage, cancel and retry. The engine owns the bots, the queue and the runs (cli/jade_cli/nano.py); this page only draws them.
   Every node is built with textContent, never HTML. */
(function () {
  'use strict';
  const core = window.jadeNano;
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!core || !api) return;
  const SVG = 'http://www.w3.org/2000/svg';
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const toast = (t) => { if (hub.toast) hub.toast(t); };
  async function call(name, p) {
    const r = await api[name](p);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const S = { bots: [], tasks: [], backends: [], max: 2, filter: 'all', bot: '', open: new Set(), err: '', demo: false, loaded: false, timer: null };
  let body = null;
  const onPage = () => !!(hub.currentPage && hub.currentPage() === 'nano');
  const root = () => { const s = hub.getState ? hub.getState() : {}; return (s && s.root) || ''; };
  const now = () => Date.now() / 1000;
  const botOf = (id) => S.bots.find((b) => b.id === id);

  function icon(name, size) {
    const spec = core.elementOf(name);
    const s = document.createElementNS(SVG, 'svg');
    s.setAttribute('viewBox', '0 0 16 16'); s.setAttribute('width', String(size || 20)); s.setAttribute('height', String(size || 20));
    s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '1.5');
    s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false');
    const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', spec.d); s.appendChild(p);
    const wrap = el('span', 'nano-el nano-tone-' + spec.tone);
    wrap.appendChild(s);
    return wrap;
  }
  function btn(text, cls, fn, label) {
    const b = el('button', 'btn ' + (cls || 'btn-ghost'), text);
    b.type = 'button';
    if (label) b.setAttribute('aria-label', label);
    b.addEventListener('click', fn);
    return b;
  }

  // -- data ------------------------------------------------------------------------------------------------------------------------
  async function load() {
    if (S.demo) return;
    try {
      const r = await call('nanoState');
      Object.assign(S, { bots: r.bots || [], tasks: r.tasks || [], backends: r.backends || [], max: r.max_parallel || 2, err: '', loaded: true });
    } catch (e) { S.err = e.message; }
  }
  async function refresh() { await load(); if (onPage()) paint(); }
  async function act(fn, ok) {
    try { const r = await fn(); if (ok) toast(ok); return r; } catch (e) { toast(e.message); return null; }
  }

  // -- the run dialog ----------------------------------------------------------------------------------------------------------------
  function field(label, node) {
    const l = el('label', 'nano-field');
    l.appendChild(el('span', 'nano-flabel', label));
    l.appendChild(node);
    return l;
  }
  function dialog(title, lead) {
    const dlg = el('dialog', 'nano-dialog');
    const f = el('form'); f.method = 'dialog';
    f.appendChild(el('h2', 'nano-dtitle', title));
    if (lead) f.appendChild(el('p', 'muted small', lead));
    dlg.appendChild(f);
    document.body.appendChild(dlg);
    dlg.addEventListener('close', () => dlg.remove());
    return { dlg, f };
  }

  function runDialog(bot) {
    const { dlg, f } = dialog('Hand a task to a nano bot', 'It runs in the current project: ' + (root() || '(no project open)') + '. Keep it small.');
    const sel = el('select', 'nano-input'); sel.setAttribute('aria-label', 'Bot');
    S.bots.forEach((b) => { const o = el('option', '', b.name + ' \u00b7 ' + (b.access === 'edit' ? 'edits files' : 'read only')); o.value = b.id; if (bot && b.id === bot.id) o.selected = true; sel.appendChild(o); });
    f.appendChild(field('Bot', sel));
    const src = el('div', 'nano-seg'); src.setAttribute('role', 'radiogroup'); src.setAttribute('aria-label', 'Where the task comes from');
    let source = 'quick';
    const ta = el('textarea', 'nano-input nano-ta'); ta.rows = 6; ta.maxLength = 20000; ta.setAttribute('aria-label', 'Task');
    const ref = el('input', 'nano-input'); ref.type = 'text'; ref.maxLength = 80; ref.placeholder = 'Ticket reference, for example PROJ-1234'; ref.setAttribute('aria-label', 'Ticket reference');
    const refField = field('Ticket', ref); refField.hidden = true;
    const chatNote = el('p', 'muted small', 'Uses the text in the chat box right now.'); chatNote.hidden = true;
    const chips = {};
    [['quick', 'Quick prompt'], ['chat', 'Chat draft'], ['ticket', 'Ticket']].forEach(([id, label]) => {
      const c = el('button', 'nano-chip', label); c.type = 'button'; c.setAttribute('role', 'radio'); chips[id] = c;
      c.addEventListener('click', () => {
        source = id;
        Object.entries(chips).forEach(([k, x]) => x.setAttribute('aria-checked', String(k === id)));
        refField.hidden = id !== 'ticket'; chatNote.hidden = id !== 'chat';
        if (id === 'chat') { const box = document.getElementById('composer-input'); ta.value = box ? box.value : ''; }
        ta.placeholder = id === 'ticket' ? 'Paste what the ticket asks for' : 'What should the bot do?';
      });
      src.appendChild(c);
    });
    chips.quick.setAttribute('aria-checked', 'true'); chips.chat.setAttribute('aria-checked', 'false'); chips.ticket.setAttribute('aria-checked', 'false');
    ta.placeholder = 'What should the bot do?';
    f.appendChild(field('From', src)); f.appendChild(refField); f.appendChild(chatNote); f.appendChild(field('Task', ta));
    const row = el('div', 'nano-actions');
    const cancel = btn('Cancel', 'btn-ghost', () => dlg.close());
    const go = el('button', 'btn btn-primary', 'Run bot'); go.type = 'submit';
    row.append(cancel, go); f.appendChild(row);
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const prompt = source === 'ticket' ? core.ticketPrompt(ref.value.trim(), ta.value) : ta.value.trim();
      if (!prompt) { toast('Write the task first.'); return; }
      if (!root()) { toast('Open a project first.'); return; }
      go.disabled = true;
      const r = S.demo ? null : await act(() => call('nanoRun', { botId: sel.value, prompt, root: root(), source, ref: source === 'ticket' ? ref.value.trim() : '' }), 'Queued. Follow it in the task list.');
      go.disabled = false;
      if (r || S.demo) { dlg.close(); if (r && r.task) S.tasks = core.merge(S.tasks, { event: 'nano_task', task: r.task }); paint(); }
    });
    dlg.showModal(); ta.focus();
  }

  // -- the edit dialog ---------------------------------------------------------------------------------------------------------------
  function editDialog(bot) {
    const isNew = !bot;
    const b = bot || { name: '', element: 'spark', instruction: '', backend: '', model: '', account: '', access: 'read' };
    const { dlg, f } = dialog(isNew ? 'New nano bot' : 'Edit ' + b.name, 'One small job, one AI. The instruction is what the bot is told before every task.');
    const name = el('input', 'nano-input'); name.type = 'text'; name.maxLength = 40; name.value = b.name; name.required = true; name.setAttribute('aria-label', 'Name');
    const els = el('div', 'nano-seg'); els.setAttribute('role', 'radiogroup'); els.setAttribute('aria-label', 'Element');
    let element = b.element;
    Object.keys(core.ELEMENTS).forEach((k) => {
      const c = el('button', 'nano-elpick'); c.type = 'button'; c.setAttribute('role', 'radio'); c.title = core.ELEMENTS[k].name; c.setAttribute('aria-label', core.ELEMENTS[k].name);
      c.appendChild(icon(k, 18)); c.setAttribute('aria-checked', String(k === element));
      c.addEventListener('click', () => { element = k; els.querySelectorAll('.nano-elpick').forEach((x) => x.setAttribute('aria-checked', String(x === c))); });
      els.appendChild(c);
    });
    const ins = el('textarea', 'nano-input nano-ta'); ins.rows = 4; ins.maxLength = 2000; ins.value = b.instruction; ins.setAttribute('aria-label', 'Instruction');
    const ai = el('select', 'nano-input'); ai.setAttribute('aria-label', 'AI');
    const dflt = el('option', '', 'Default AI (the one Jade picks)'); dflt.value = ''; ai.appendChild(dflt);
    S.backends.forEach((x) => { const o = el('option', '', x.label); o.value = x.name; ai.appendChild(o); });
    ai.value = b.backend;
    const model = el('input', 'nano-input'); model.type = 'text'; model.maxLength = 100; model.value = b.model; model.placeholder = 'Empty = the AI\'s own default model'; model.setAttribute('aria-label', 'Model');
    const acc = el('select', 'nano-input'); acc.setAttribute('aria-label', 'Account');
    const fillAccounts = () => {
      acc.textContent = '';
      const d = el('option', '', 'Default login'); d.value = ''; acc.appendChild(d);
      const x = S.backends.find((y) => y.name === ai.value);
      ((x && x.accounts) || []).forEach((n) => { const o = el('option', '', n); o.value = n; acc.appendChild(o); });
      acc.value = ((x && x.accounts) || []).includes(b.account) ? b.account : '';
      acc.disabled = acc.options.length < 2;
    };
    ai.addEventListener('change', fillAccounts); fillAccounts();
    const access = el('select', 'nano-input'); access.setAttribute('aria-label', 'Access');
    [['read', 'Read only: it answers and never edits files'], ['edit', 'Edit files in the project']].forEach(([v, t]) => { const o = el('option', '', t); o.value = v; access.appendChild(o); });
    access.value = b.access;
    f.append(field('Name', name), field('Element', els), field('Instruction', ins), field('AI', ai), field('Model', model), field('Account', acc), field('Access', access));
    const row = el('div', 'nano-actions');
    if (!isNew) row.appendChild(btn('Delete', 'btn-ghost nano-danger', async () => {
      if (!S.demo) { const r = await act(() => call('nanoDelete', { botId: b.id }), 'Bot deleted.'); if (!r) return; }
      dlg.close(); await refresh();
    }));
    row.appendChild(el('span', 'nano-grow'));
    row.appendChild(btn('Cancel', 'btn-ghost', () => dlg.close()));
    const save = el('button', 'btn btn-primary', 'Save'); save.type = 'submit'; row.appendChild(save);
    f.appendChild(row);
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const next = { ...(isNew ? {} : { id: b.id }), name: name.value.trim(), element, instruction: ins.value, backend: ai.value, model: model.value.trim(), account: acc.value, access: access.value };
      if (!S.demo) { const r = await act(() => call('nanoSave', { bot: next }), 'Saved.'); if (!r) return; }
      dlg.close(); await refresh();
    });
    dlg.showModal(); name.focus();
  }

  // -- the page ------------------------------------------------------------------------------------------------------------------------
  function botCard(b) {
    const card = el('li', 'nano-card');
    card.appendChild(icon(b.element, 22));
    const t = el('div', 'nano-ctext');
    const head = el('div', 'nano-chead');
    head.appendChild(el('strong', 'nano-cname', b.name));
    head.appendChild(el('span', 'nano-badge' + (b.access === 'edit' ? ' is-edit' : ''), b.access === 'edit' ? 'edits files' : 'read only'));
    t.appendChild(head);
    t.appendChild(el('p', 'muted small nano-cai', core.aiText(b, S.backends)));
    t.appendChild(el('p', 'nano-cins', b.instruction || '(no instruction)'));
    card.appendChild(t);
    const acts = el('div', 'nano-cacts');
    acts.appendChild(btn('Run', 'btn-primary btn-sm', () => runDialog(b), 'Run ' + b.name));
    acts.appendChild(btn('Edit', 'btn-ghost btn-sm', () => editDialog(b), 'Edit ' + b.name));
    card.appendChild(acts);
    return card;
  }

  function taskRow(t) {
    const li = el('li', 'nano-task nano-st-' + t.status);
    const main = el('div', 'nano-tmain');
    main.appendChild(icon(t.element, 18));
    const text = el('div', 'nano-ttext');
    const head = el('div', 'nano-thead');
    head.appendChild(el('strong', '', t.bot));
    const pill = el('span', 'nano-pill nano-tone-' + core.statusTone(t.status), core.statusLabel(t.status));
    pill.setAttribute('role', 'status');
    head.appendChild(pill);
    if (t.attempt > 1) head.appendChild(el('span', 'muted small', 'attempt ' + t.attempt));
    text.appendChild(head);
    text.appendChild(el('p', 'nano-tprompt', (t.ref ? t.ref + ' \u00b7 ' : '') + t.prompt.split('\n')[0].slice(0, 140)));
    const meta = [core.duration(t, now()), t.backend, t.model, core.usageText(t)].filter(Boolean).join(' \u00b7 ');
    if (meta) text.appendChild(el('p', 'muted small', meta));
    main.appendChild(text);
    li.appendChild(main);
    const acts = el('div', 'nano-tacts');
    const open = S.open.has(t.id);
    if (t.output || t.error) acts.appendChild(btn(open ? 'Hide result' : 'Result', 'btn-ghost btn-sm', () => { if (open) S.open.delete(t.id); else S.open.add(t.id); paint(); }, 'Result of ' + t.bot));
    if (core.canCancel(t)) acts.appendChild(btn('Cancel', 'btn-ghost btn-sm', async () => { if (!S.demo) await act(() => call('nanoCancel', { taskId: t.id })); }, 'Cancel ' + t.bot));
    if (core.canRetry(t) && botOf(t.bot_id)) acts.appendChild(btn('Retry', 'btn-ghost btn-sm', async () => { if (!S.demo) await act(() => call('nanoRetry', { taskId: t.id }), 'Queued again.'); }, 'Retry ' + t.bot));
    li.appendChild(acts);
    if (open) {
      const box = el('div', 'nano-result');
      if (t.error) box.appendChild(el('p', 'nano-err', t.error));
      if (t.output) box.appendChild(el('pre', 'nano-pre', t.output));
      li.appendChild(box);
    }
    return li;
  }

  function paint() {
    if (!body) return;
    body.textContent = '';
    const bar = el('div', 'page-toolbar nano-bar');
    bar.appendChild(btn('New bot', 'btn-primary', () => editDialog(null)));
    bar.appendChild(btn('Restore starter bots', 'btn-ghost', async () => { if (!S.demo) await act(() => call('nanoRestore'), 'Starter bots restored.'); await refresh(); }));
    const cap = el('select', 'nano-input nano-cap'); cap.setAttribute('aria-label', 'Bots running at once');
    [1, 2, 3, 4].forEach((n) => { const o = el('option', '', n + (n === 1 ? ' at a time' : ' at once')); o.value = String(n); cap.appendChild(o); });
    cap.value = String(S.max);
    cap.addEventListener('change', async () => { S.max = Number(cap.value); if (!S.demo) await act(() => call('nanoSettings', { maxParallel: S.max }), 'Saved.'); });
    bar.appendChild(el('span', 'nano-grow'));
    bar.appendChild(cap);
    body.appendChild(bar);
    if (S.err) body.appendChild(el('p', 'nano-err', S.err));
    const h1 = el('h2', 'nano-h', 'Bots');
    body.appendChild(h1);
    if (!S.bots.length) body.appendChild(el('p', 'muted nano-empty', 'No bots yet. Create one, or restore the starter bots.'));
    const ul = el('ul', 'nano-grid');
    S.bots.forEach((b) => ul.appendChild(botCard(b)));
    body.appendChild(ul);
    const c = core.counts(S.tasks);
    const head = el('div', 'nano-thd');
    head.appendChild(el('h2', 'nano-h', 'Tasks'));
    const seg = el('div', 'nano-seg'); seg.setAttribute('role', 'radiogroup'); seg.setAttribute('aria-label', 'Show');
    core.FILTERS.forEach((id) => {
      const x = el('button', 'nano-chip', `${id[0].toUpperCase() + id.slice(1)} ${c[id]}`); x.type = 'button'; x.setAttribute('role', 'radio'); x.setAttribute('aria-checked', String(S.filter === id));
      x.addEventListener('click', () => { S.filter = id; paint(); });
      seg.appendChild(x);
    });
    head.appendChild(seg);
    head.appendChild(btn('Clear finished', 'btn-ghost btn-sm', async () => { if (S.demo) { S.tasks = S.tasks.filter(core.isActive); paint(); return; } await act(() => call('nanoClear'), 'Cleared.'); await refresh(); }));
    body.appendChild(head);
    const rows = core.order(core.filter(S.tasks, S.filter, S.bot));
    if (!rows.length) body.appendChild(el('p', 'muted nano-empty', S.tasks.length ? 'No tasks match.' : 'No tasks yet. Press Run on a bot and hand it something small.'));
    const tl = el('ul', 'nano-tasks');
    rows.forEach((t) => tl.appendChild(taskRow(t)));
    body.appendChild(tl);
  }

  async function renderPage() {
    body = hub.pageFrame('Nano bots', 'Nano bots', 'Tiny helpers for small jobs. Each bot has one instruction and the AI you pick, and you can run several at once.');
    clearInterval(S.timer);
    await load();
    paint();
    // durations of running tasks tick; the list itself is driven by engine events
    S.timer = setInterval(() => { if (!onPage()) { clearInterval(S.timer); return; } if (!document.hidden && S.tasks.some(core.isActive) && !document.querySelector('dialog[open]')) paint(); }, 5000);
  }

  api.onEvent && api.onEvent((ev) => {
    if (!ev || ev.event !== 'nano_task') return;
    const before = S.tasks.find((t) => t.id === ev.task.id);
    S.tasks = core.merge(S.tasks, ev);
    const t = ev.task;
    if (before && before.status !== t.status && (t.status === 'done' || t.status === 'failed')) toast(`${t.bot} ${t.status === 'done' ? 'finished' : 'failed'}.`);
    if (onPage() && !document.querySelector('dialog[open]')) paint();
  });

  hub.extraPages = hub.extraPages || {};
  hub.extraPages.nano = renderPage;
  hub.nano = {
    state: S, refresh, paint,
    demo: (d) => { if (!d) { Object.assign(S, { demo: false, bots: [], tasks: [], loaded: false, open: new Set() }); return; } Object.assign(S, { demo: true, bots: d.bots, tasks: d.tasks, backends: d.backends || [], max: d.max || 2, open: new Set(d.open || []), filter: 'all' }); },
    runDialog, editDialog,
  };
  (hub.paletteSources = hub.paletteSources || []).push(() => [
    { label: 'Nano bots: tiny helpers for small tasks', group: 'App', hint: '', icon: 'nano', run: () => hub.openPage('nano') },
    ...S.bots.slice(0, 8).map((b) => ({ label: 'Nano bot: run ' + b.name, group: 'App', hint: '', icon: 'nano', run: () => { hub.openPage('nano'); setTimeout(() => runDialog(b), 50); } })),
  ]);
}());
