/* Jade Desktop: Bots page. Rules that take a task from Telegram (/task ...), email (allow-listed senders, subject prefix) or a schedule,
   open a workspace and a chat for it, and reply with the result. Plan mode (read only) is the default; yolo does not exist here.
   Mail passwords are typed here and sent to the main process; they never come back (the page only learns "saved").
   Every node is built with textContent. Pure helpers are exported for node tests; the DOM part only runs in the renderer. */
(function () {
  'use strict';

  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const SOURCES = [['email', 'Email'], ['telegram', 'Telegram'], ['schedule', 'Schedule']];
  const BACKENDS = [['', 'Automatic'], ['claude', 'Claude Code'], ['codex', 'Codex'], ['kiro', 'Kiro'], ['api', 'Jade API']];
  const ADDRESS = /^[A-Za-z0-9._%+'-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}$/;

  // -- pure helpers ------------------------------------------------------------------
  /** One address per line or comma separated. Returns { list } or { error }. */
  function parseSenders(text) {
    const list = [...new Set(String(text || '').split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean))];
    if (!list.length) return { error: 'Add at least one allowed sender address.' };
    if (list.length > 20) return { error: 'At most 20 allowed senders.' };
    const badOne = list.find((a) => !ADDRESS.test(a));
    return badOne ? { error: `"${badOne}" is not an email address.` } : { list };
  }

  const parseIds = (text) => {
    const parts = String(text || '').split(/[\s,;]+/).filter(Boolean);
    if (parts.some((p) => !/^\d{1,15}$/.test(p) || Number(p) < 1)) return { error: 'Telegram ids are whole numbers.' };
    return { list: [...new Set(parts.map(Number))] };
  };

  function scheduleText(s) {
    if (!s) return '';
    return s.mode === 'hours' ? `every ${s.everyHours} h` : `${(s.days || []).map((d) => DAYS[d]).join(' ')} at ${s.time}`;
  }

  /** One line about what a rule does, for its card. */
  function summary(r) {
    const who = r.source === 'email' ? `from ${r.allow.join(', ')} with subject starting ${r.prefix}`
      : (r.source === 'telegram' ? (r.allow.length ? `/task from ${r.allow.length} paired user${r.allow.length === 1 ? '' : 's'}` : '/task from any paired user') : scheduleText(r.schedule));
    return `${who} \u00b7 ${r.access === 'edit' ? 'edit mode' : 'plan mode (read only)'} \u00b7 max ${r.perHour}/h`;
  }

  /** Checks the rule form before it is sent; the main process and the engine check again. Returns { error } or { value }. */
  function ruleForm(f) {
    const name = String(f.name || '').trim();
    if (!name || name.length > 40) return { error: 'Give the rule a name (up to 40 characters).' };
    if (!f.root) return { error: 'Choose the project folder.' };
    const value = { name, source: f.source, root: f.root, backend: f.backend || '', access: f.access === 'edit' ? 'edit' : 'read', perHour: Number(f.perHour) || 4, openPr: f.openPr === true && f.access === 'edit', enabled: f.enabled !== false };
    if (f.id) value.id = f.id;
    if (!Number.isInteger(value.perHour) || value.perHour < 1 || value.perHour > 30) return { error: 'Tasks per hour: 1 to 30.' };
    if (f.source === 'email') {
      const s = parseSenders(f.allow); if (s.error) return s;
      const prefix = String(f.prefix || '').trim();
      if (!/^[\x20-\x7e]{1,24}$/.test(prefix) || /["\\]/.test(prefix)) return { error: 'The subject prefix is 1 to 24 plain characters, for example [jade].' };
      value.allow = s.list; value.prefix = prefix;
    } else if (f.source === 'telegram') {
      const s = parseIds(f.allow); if (s.error) return s;
      value.allow = s.list;
    } else {
      const prompt = String(f.prompt || '').trim();
      if (!prompt || prompt.length > 4000) return { error: 'Write the task (up to 4000 characters).' };
      value.prompt = prompt;
      if (f.mode === 'hours') {
        const h = Number(f.everyHours);
        if (!Number.isInteger(h) || h < 1 || h > 168) return { error: 'Every N hours: 1 to 168.' };
        value.schedule = { mode: 'hours', everyHours: h };
      } else {
        if (!Array.isArray(f.days) || !f.days.length) return { error: 'Pick at least one weekday.' };
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(f.time))) return { error: 'Time looks like 09:30.' };
        value.schedule = { mode: 'days', days: f.days, time: f.time };
      }
    }
    return { value };
  }

  /** Chip for a run or an inbox line. */
  function chip(status) {
    return ({ done: { label: 'Done', kind: 'pass' }, running: { label: 'Running', kind: 'warn' }, queued: { label: 'Queued', kind: 'warn' }, error: { label: 'Failed', kind: 'fail' },
      accepted: { label: 'Accepted', kind: 'pass' }, ignored: { label: 'Ignored', kind: 'idle' }, waiting: { label: 'Waiting', kind: 'warn' } })[status] || { label: String(status || ''), kind: 'idle' };
  }

  const fmtTime = (at) => { const d = new Date(at); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

  const pure = { parseSenders, parseIds, summary, ruleForm, chip, scheduleText, fmtTime };
  if (typeof document === 'undefined') { if (typeof module !== 'undefined' && module.exports) module.exports = pure; return; }

  // -- DOM -----------------------------------------------------------------------
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!api) return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const button = (text, cls, fn) => { const b = el('button', 'btn ' + (cls || 'btn-ghost'), text); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; };
  const toast = (t) => (typeof hub.toast === 'function' ? hub.toast(t) : undefined);
  async function call(name, payload) {
    if (typeof api[name] !== 'function') throw new Error('not available yet');
    const r = await api[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  let uid = 0;
  function field(label, input, hint, cls) {
    const w = el('div', 'rm-field' + (cls ? ' ' + cls : '')); uid += 1; input.id = 'bt-f-' + uid;
    const l = el('label', 'rm-label', label); l.htmlFor = input.id; w.appendChild(l); w.appendChild(input);
    if (hint) w.appendChild(el('p', 'muted small', hint));
    return w;
  }
  const input = (type, value, ph) => { const i = el('input', 'field'); i.type = type; i.autocomplete = 'off'; i.spellcheck = false; if (value !== undefined && value !== null) i.value = value; if (ph) i.placeholder = ph; return i; };
  const select = (opts, value) => { const s = el('select', 'field'); opts.forEach(([v, n]) => s.appendChild(Object.assign(el('option', '', n), { value: v }))); s.value = value; return s; };

  const S = { data: null, box: null, err: '', demo: false };

  async function load() {
    if (S.demo) { paint(); return; }
    try { S.data = await call('botsState'); S.err = ''; } catch (e) { S.err = e.message; }
    paint();
  }
  async function act(fn, ok) {
    try { const r = await fn(); if (r && r.rules) S.data = r; if (ok) toast(ok); } catch (e) { toast(e.message); }
    paint();
  }

  // ---- rule dialog ----
  function ruleDialog(rule) {
    const r = rule || { source: 'email', access: 'read', perHour: 4, prefix: '[jade]', allow: [], backend: '', schedule: { mode: 'days', days: [1, 2, 3, 4, 5], time: '09:00' } };
    const d = el('dialog', 'modal rm-dlg'); d.setAttribute('aria-label', rule ? 'Edit rule' : 'New rule');
    const f = el('form', 'modal-body'); f.method = 'dialog';
    f.appendChild(el('h2', 'modal-title', rule ? 'Edit rule' : 'New rule'));
    const name = input('text', r.name || '', 'Fix small issues');
    const source = select(SOURCES, r.source); if (rule) source.disabled = true;
    const root = input('text', r.root || ''); root.readOnly = true; root.placeholder = 'Choose a project folder';
    const pick = button('Choose folder\u2026', 'btn-ghost', async () => { const p = await call('pickFolder').catch((e) => { toast(e.message); return null; }); if (p) root.value = p; });
    const rootRow = el('div', 'gw-folder'); rootRow.appendChild(root); rootRow.appendChild(pick);
    const backend = select(BACKENDS, r.backend || '');
    const access = select([['read', 'Plan mode: read only, changes nothing'], ['edit', 'Edit mode: may change files in its own workspace']], r.access);
    const perHour = input('number', r.perHour || 4); perHour.min = '1'; perHour.max = '30';
    const openPr = el('input'); openPr.type = 'checkbox'; openPr.checked = r.openPr === true;
    const prRow = el('label', 'check'); prRow.appendChild(openPr); prRow.appendChild(document.createTextNode(' Open a draft pull request when the task changed files (edit mode only)'));
    const allowMail = el('textarea', 'field'); allowMail.rows = 3; allowMail.value = (r.source === 'email' ? r.allow : []).join('\n'); allowMail.placeholder = 'you@example.com';
    const prefix = input('text', r.prefix || '[jade]');
    const allowTg = input('text', (r.source === 'telegram' ? r.allow : []).join(', '), 'empty = every paired user');
    const prompt = el('textarea', 'field'); prompt.rows = 4; prompt.value = r.prompt || '';
    const mode = select([['days', 'On weekdays at a time'], ['hours', 'Every N hours']], (r.schedule && r.schedule.mode) || 'days');
    const time = input('text', (r.schedule && r.schedule.time) || '09:00'); time.maxLength = 5;
    const every = input('number', (r.schedule && r.schedule.everyHours) || 6); every.min = '1'; every.max = '168';
    const days = el('div', 'bt-tags'); const dayBoxes = DAYS.map((n, i) => { const l = el('label', 'check'); const c = el('input'); c.type = 'checkbox'; c.checked = ((r.schedule && r.schedule.days) || [1, 2, 3, 4, 5]).includes(i); l.appendChild(c); l.appendChild(document.createTextNode(' ' + n)); days.appendChild(l); return c; });
    const sections = {
      email: [field('Allowed senders', allowMail, 'One address per line. Mail from anyone else is ignored and never marked as read.'), field('Subject starts with', prefix)],
      telegram: [field('Allowed Telegram user ids', allowTg, 'In Telegram, send /task <what to do> to your bot.')],
      schedule: [field('Task', prompt, 'What Jade should do each time.'), field('When', mode), field('Time', time), field('Weekdays', days), field('Every (hours)', every)],
    };
    const fixed = [field('Name', name), field('Source', source), field('Project folder', rootRow, 'Each task gets its own worktree and branch in this project.'), field('AI', backend), field('Access', access, 'Bots never run in yolo mode.'), field('Tasks per hour at most', perHour), prRow];
    fixed.forEach((n) => f.appendChild(n));
    const dyn = el('div', 'bt-grid-form'); f.appendChild(dyn);
    const sync = () => {
      dyn.textContent = '';
      sections[source.value].forEach((n) => dyn.appendChild(n));
      if (source.value === 'schedule') { const hours = mode.value === 'hours'; time.closest('.rm-field').hidden = hours; days.closest('.rm-field').hidden = hours; every.closest('.rm-field').hidden = !hours; }
      openPr.disabled = access.value !== 'edit'; if (openPr.disabled) openPr.checked = false;
    };
    source.addEventListener('change', sync); mode.addEventListener('change', sync); access.addEventListener('change', sync); sync();
    const msg = el('p', 'cmp-msg'); msg.setAttribute('role', 'alert'); f.appendChild(msg);
    const acts = el('div', 'modal-actions'); acts.appendChild(button('Cancel', 'btn-ghost', () => d.close('cancel')));
    const ok = el('button', 'btn btn-primary', 'Save rule'); ok.type = 'submit'; acts.appendChild(ok); f.appendChild(acts);
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = ruleForm({ id: rule && rule.id, name: name.value, source: source.value, root: root.value, backend: backend.value, access: access.value, perHour: perHour.value, openPr: openPr.checked,
        enabled: rule ? rule.enabled : true, allow: source.value === 'email' ? allowMail.value : allowTg.value, prefix: prefix.value, prompt: prompt.value, mode: mode.value, time: time.value, everyHours: every.value, days: dayBoxes.map((c, i) => (c.checked ? i : -1)).filter((i) => i >= 0) });
      if (res.error) { msg.textContent = res.error; return; }
      ok.disabled = true;
      try { S.data = await call('botsRuleSave', res.value); d.close('saved'); paint(); toast('Rule saved.'); } catch (err) { msg.textContent = err.message; } finally { ok.disabled = false; }
    });
    d.appendChild(f); d.addEventListener('close', () => d.remove()); document.body.appendChild(d); d.showModal(); name.focus();
  }

  // ---- mail dialog ----
  function mailDialog() {
    const m = (S.data && S.data.mail) || {};
    const im = m.imap || { host: '', port: 993, user: '', mailbox: 'INBOX' }; const sm = m.smtp || { host: '', port: 465, user: '', from: '' };
    const d = el('dialog', 'modal rm-dlg'); d.setAttribute('aria-label', 'Mail account');
    const f = el('form', 'modal-body'); f.method = 'dialog';
    f.appendChild(el('h2', 'modal-title', 'Mail account'));
    f.appendChild(el('p', 'muted small', 'Jade reads the mailbox with IMAP over TLS and answers with SMTP over TLS. Use an app password. Passwords are encrypted on this computer and never shown again.'));
    const g = el('div', 'bt-grid-form'); f.appendChild(g);
    const ih = input('text', im.host, 'imap.example.com'); const ip = input('number', im.port); const iu = input('text', im.user); const ipw = input('password', '', m.imapSet ? 'Saved (leave empty to keep)' : ''); const mb = input('text', im.mailbox || 'INBOX');
    const sh = input('text', sm.host, 'smtp.example.com'); const sp = input('number', sm.port); const su = input('text', sm.user); const spw = input('password', '', m.smtpSet ? 'Saved (leave empty to keep)' : ''); const sf = input('text', sm.from || '', 'defaults to the user');
    const poll = input('number', m.pollMinutes || 5); poll.min = '2'; poll.max = '60';
    [field('IMAP server', ih), field('IMAP port', ip), field('IMAP user', iu), field('IMAP password', ipw), field('Mailbox', mb), field('SMTP server', sh), field('SMTP port', sp, '465 uses TLS at once; 587 uses STARTTLS'), field('SMTP user', su), field('SMTP password', spw), field('Reply from', sf), field('Check every (minutes)', poll)].forEach((n) => g.appendChild(n));
    const msg = el('p', 'cmp-msg'); msg.setAttribute('role', 'alert'); f.appendChild(msg);
    const acts = el('div', 'modal-actions'); acts.appendChild(button('Cancel', 'btn-ghost', () => d.close('cancel')));
    const ok = el('button', 'btn btn-primary', 'Save'); ok.type = 'submit'; acts.appendChild(ok); f.appendChild(acts);
    f.addEventListener('submit', async (e) => {
      e.preventDefault(); ok.disabled = true;
      try {
        const p = { imap: { host: ih.value.trim(), port: Number(ip.value), user: iu.value.trim(), mailbox: mb.value.trim() || 'INBOX' }, smtp: { host: sh.value.trim(), port: Number(sp.value), user: su.value.trim(), from: sf.value.trim() }, pollMinutes: Number(poll.value) };
        if (ipw.value) p.imapPassword = ipw.value; if (spw.value) p.smtpPassword = spw.value;
        S.data = await call('botsMailSave', p); d.close('saved'); paint(); toast('Mail account saved. Use Test to check the logins.');
      } catch (err) { msg.textContent = err.message; } finally { ok.disabled = false; }
    });
    d.appendChild(f); d.addEventListener('close', () => d.remove()); document.body.appendChild(d); d.showModal(); ih.focus();
  }

  // ---- page ----
  function ruleCard(r) {
    const card = el('article', 'bt-card'); card.dataset.rule = r.id;
    const top = el('div', 'bt-top');
    top.appendChild(el('h3', 'bt-title', r.name));
    const tags = el('div', 'bt-tags');
    tags.appendChild(el('span', 'rm-badge', r.source));
    tags.appendChild(el('span', 'st st-' + (r.enabled ? 'pass' : 'idle'), r.enabled ? 'ON' : 'OFF'));
    top.appendChild(tags);
    card.appendChild(top);
    card.appendChild(el('p', 'bt-rule-meta', summary(r)));
    card.appendChild(el('p', 'bt-rule-meta', r.root));
    const row = el('div', 'bt-actions');
    row.appendChild(button(r.enabled ? 'Turn off' : 'Turn on', 'btn-ghost btn-sm', () => act(() => call('botsRuleToggle', { id: r.id }))));
    row.appendChild(button('Edit', 'btn-ghost btn-sm', () => ruleDialog(r)));
    if (r.source === 'schedule') row.appendChild(button('Run now', 'btn-ghost btn-sm', () => act(() => call('botsRunNow', { id: r.id }), 'Queued.')));
    const del = button('Delete', 'btn-ghost btn-sm', () => act(() => call('botsRuleDelete', { id: r.id }), 'Rule deleted.')); del.setAttribute('aria-label', 'Delete ' + r.name); row.appendChild(del);
    card.appendChild(row);
    return card;
  }

  function listBox(title, empty, items, draw) {
    const box = el('section', 'bt-section'); box.setAttribute('aria-label', title);
    box.appendChild(el('h3', 'bt-h', title));
    if (!items.length) { box.appendChild(el('p', 'muted small', empty)); return box; }
    const ul = el('ul', 'bt-list'); items.slice().reverse().slice(0, 12).forEach((x) => ul.appendChild(draw(x))); box.appendChild(ul);
    return box;
  }

  function paint() {
    const box = S.box;
    if (!box || !box.isConnected) return;
    box.textContent = '';
    const d = S.data;
    if (S.err && !d) { box.appendChild(el('p', 'mcp-banner warn', S.err)); return; }
    if (!d) { box.appendChild(el('p', 'muted', 'Loading\u2026')); return; }
    if (!d.encryption) box.appendChild(el('p', 'mcp-banner warn', 'Secure storage is not available on this computer, so Jade cannot save the mail passwords.'));
    if (d.live && d.live.pollError) box.appendChild(el('p', 'mcp-banner warn', 'Mail check failed: ' + d.live.pollError));

    const rules = el('section', 'bt-section'); rules.setAttribute('aria-label', 'Rules');
    const head = el('div', 'bt-head'); head.appendChild(el('h3', 'bt-h', 'Rules'));
    const hb = el('div', 'bt-actions'); hb.appendChild(button('Mail account\u2026', 'btn-ghost btn-sm', mailDialog));
    const test = button('Check mail now', 'btn-ghost btn-sm', () => act(() => call('botsPollNow'))); test.disabled = !(d.mail && d.mail.imap && d.mail.imapSet); hb.appendChild(test);
    hb.appendChild(button('New rule\u2026', 'btn-primary btn-sm', () => ruleDialog(null))); head.appendChild(hb);
    rules.appendChild(head);
    rules.appendChild(el('p', 'muted small', 'A bot takes a task from Telegram, email or a schedule, makes a workspace with its own branch, runs it in plan mode unless the rule says edit, and replies with the result. Only allow-listed senders count, each rule has a rate limit, and approvals nobody can answer are refused.'));
    if (!d.rules.length) rules.appendChild(el('p', 'rm-empty', 'No rules yet.'));
    else { const g = el('div', 'bt-grid'); d.rules.forEach((r) => g.appendChild(ruleCard(r))); rules.appendChild(g); }
    box.appendChild(rules);

    const two = el('div', 'bt-two');
    two.appendChild(listBox('Inbox', 'Mail and Telegram tasks that Jade looked at show here, with the reason when it ignored one.', d.inbox, (x) => {
      const li = el('li', 'bt-item'); const line = el('div', 'bt-line');
      const c = chip(x.status); line.appendChild(el('span', 'st st-' + c.kind, c.label.toUpperCase()));
      line.appendChild(el('span', 'bt-what', x.subject || '(no subject)')); li.appendChild(line);
      li.appendChild(el('p', 'bt-sub', `${fmtTime(x.at)} \u00b7 ${x.from || 'unknown'}${x.reason ? ' \u00b7 ' + x.reason : ''}`));
      return li;
    }));
    two.appendChild(listBox('Runs', 'Finished and running tasks show here with their workspace and result.', d.runs, (x) => {
      const li = el('li', 'bt-item'); const line = el('div', 'bt-line');
      const c = chip(x.status); line.appendChild(el('span', 'st st-' + c.kind, c.label.toUpperCase()));
      line.appendChild(el('span', 'bt-what', x.subject || x.ruleName)); li.appendChild(line);
      const bits = [fmtTime(x.at), x.ruleName, x.access === 'edit' ? 'edit' : 'plan', x.workspace ? x.workspace.branch : '', x.pr || '', x.detail].filter(Boolean);
      li.appendChild(el('p', 'bt-sub', bits.join(' \u00b7 ')));
      return li;
    }));
    box.appendChild(two);
  }

  function renderPage() {
    const body = hub.pageFrame('Bots', 'Bots', 'Hand Jade tasks from chat, email or a schedule. Each task runs in its own workspace and the result comes back to you.');
    const bar = el('div', 'page-toolbar'); bar.appendChild(button('Refresh', 'btn-ghost', load)); body.appendChild(bar);
    S.box = el('div', 'bt-root'); body.appendChild(S.box);
    paint(); load();
  }

  hub.on('event', (ev) => {
    if (S.demo) return;
    if (ev.event === 'bots_update' && ev.bots) { S.data = ev.bots; if (hub.currentPage && hub.currentPage() === 'bots' && !document.querySelector('dialog[open]')) paint(); }
    else if (ev.event === 'bot_run') toast(ev.title);
  });

  hub.bots = { renderPage, reload: load, demo: (d) => { S.demo = !!d; if (d) { S.data = d; S.err = ''; } paint(); } };
  hub.extraPages = hub.extraPages || {};
  hub.extraPages.bots = renderPage;
}());
