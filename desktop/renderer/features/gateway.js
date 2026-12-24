/* Jade Desktop: Gateway page. Talk to Jade from your phone (Telegram, two-way) and send results to Slack, Discord or Teams.
   Secrets are typed here and sent to the main process; they never come back (the page only learns "saved" and the last 4 characters).
   Every node is built with textContent. Pure helpers are exported for node tests; the DOM part only runs in the renderer. */
(function () {
  'use strict';

  const PLATFORMS = [
    ['telegram', 'Telegram', 'Chat with Jade from your phone. Approvals arrive as buttons.'],
    ['slack', 'Slack', 'Schedule results and notifications in a channel (incoming webhook).'],
    ['discord', 'Discord', 'Schedule results and notifications in a channel (webhook).'],
    ['teams', 'Microsoft Teams', 'Schedule results and notifications in a channel (Workflows webhook).'],
  ];
  const BACKENDS = [['', 'Automatic'], ['claude', 'Claude Code'], ['codex', 'Codex'], ['kiro', 'Kiro'], ['api', 'Jade API']];

  // -- pure helpers ------------------------------------------------------------------
  /** One row per platform: { id, label, blurb, chip: { label, kind }, detail }. `d` is the state from the main process. */
  function cards(d) {
    const out = [];
    for (const [id, label, blurb] of PLATFORMS) {
      let chip; let detail = '';
      if (id === 'telegram') {
        const st = d && d.run ? d.run.state : 'stopped';
        const set = !!(d && d.telegram && d.telegram.tokenSet);
        if (st === 'running') { chip = { label: 'Running', kind: 'pass' }; detail = d.run.bot ? '@' + d.run.bot : ''; }
        else if (st === 'starting') chip = { label: 'Starting', kind: 'warn' };
        else if (st === 'error') { chip = { label: 'Error', kind: 'fail' }; detail = (d.run && d.run.detail) || ''; }
        else if (!set) chip = { label: 'Not set', kind: 'idle' };
        else { chip = { label: 'Stopped', kind: 'idle' }; detail = (d.run && d.run.detail) || ''; }
      } else {
        const h = d && d.hooks && d.hooks[id];
        if (h && h.set) { chip = { label: 'Ready', kind: 'pass' }; detail = h.host + (h.hint ? ' \u2022\u2022\u2022\u2022' + h.hint : ''); }
        else chip = { label: 'Not set', kind: 'idle' };
      }
      out.push({ id, label, blurb, chip, detail });
    }
    return out;
  }

  /** "6 minutes left" style text for a pairing request (they expire after 10 minutes). */
  function pairAge(at, now) {
    const left = Math.max(0, 10 - Math.floor((now - at) / 60000));
    return left <= 1 ? 'expires within a minute' : `expires in ${left} minutes`;
  }

  const fmtTime = (at) => { const d = new Date(at); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

  /** Checks the Telegram form before it is sent; the main process and the engine check again. Returns { error } or { value }. */
  function telegramForm(f) {
    const token = String(f.token || '').trim();
    if (token && !/^\d{3,15}:[\w-]{20,80}$/.test(token)) return { error: 'That does not look like a bot token. It looks like 123456789:ABC... and comes from @BotFather.' };
    const value = { root: String(f.root || ''), auto: f.auto === true, backend: f.backend || '' };
    if (token) value.telegramToken = token;
    if (String(f.voiceKey || '').trim()) value.voiceKey = String(f.voiceKey).trim();
    value.voiceBaseUrl = String(f.voiceBaseUrl || '').trim();
    return { value };
  }

  const HOOK_HOST = { slack: /^https:\/\/hooks\.slack\.com\/services\/.+/, discord: /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/webhooks\/.+/, teams: /^https:\/\/[\w.-]+\/.+/ };
  function hookForm(id, url) {
    const u = String(url || '').trim();
    if (!u) return { error: 'Paste the webhook URL.' };
    if (!HOOK_HOST[id] || !HOOK_HOST[id].test(u)) return { error: id === 'slack' ? 'A Slack webhook starts with https://hooks.slack.com/services/' : (id === 'discord' ? 'A Discord webhook starts with https://discord.com/api/webhooks/' : 'Paste the https URL of your Teams Workflows webhook.') };
    return { value: { [id]: u } };
  }

  const pure = { cards, pairAge, telegramForm, hookForm, fmtTime, PLATFORMS, BACKENDS };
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
  function mkDialog(cls, label) {
    const d = el('dialog', 'modal ' + cls);
    d.setAttribute('aria-label', label);
    document.body.appendChild(d);
    return d;
  }
  let uid = 0;
  function labelled(text, input, hint) {
    const wrap = el('div', 'gw-field');
    uid += 1;
    input.id = 'gw-f-' + uid;
    const l = el('label', 'gw-label', text);
    l.htmlFor = input.id;
    wrap.appendChild(l);
    wrap.appendChild(input);
    if (hint) { const h = el('p', 'muted small', hint); h.id = input.id + '-h'; input.setAttribute('aria-describedby', h.id); wrap.appendChild(h); }
    return wrap;
  }

  const S = { data: null, error: '', box: null, demo: false };

  async function load() {
    if (S.demo) { paint(); return; } // the evidence tour shows fixed sample data
    try { S.data = await call('gatewayState'); S.error = ''; } catch (e) { S.error = e.message; }
    paint();
  }

  // ---- Telegram dialog ----
  const tg = mkDialog('gw-dlg', 'Telegram settings');
  const tf = {};
  (function () {
    const form = el('form', 'modal-body');
    form.method = 'dialog';
    tf.form = form;
    form.appendChild(el('h2', 'modal-title', 'Telegram'));
    form.appendChild(el('p', 'muted small', 'Create a bot with @BotFather in Telegram, then paste its token here. Jade reads messages with long polling, so you do not need a public address.'));
    tf.token = el('input', 'field'); tf.token.type = 'password'; tf.token.autocomplete = 'off'; tf.token.spellcheck = false;
    form.appendChild(labelled('Bot token', tf.token));
    const row = el('div', 'gw-folder');
    tf.root = el('input', 'field'); tf.root.type = 'text'; tf.root.readOnly = true; tf.root.placeholder = 'No folder chosen'; tf.root.setAttribute('aria-label', 'Project folder');
    row.appendChild(tf.root);
    row.appendChild(button('Choose folder\u2026', 'btn-ghost', async () => { const f = await call('pickFolder').catch((e) => { toast(e.message); return null; }); if (f) tf.root.value = f; }));
    const wf = el('div', 'gw-field');
    wf.appendChild(el('p', 'gw-label', 'Project folder'));
    wf.appendChild(row);
    wf.appendChild(el('p', 'muted small', 'Chats can only work inside this folder.'));
    form.appendChild(wf);
    tf.backend = el('select', 'field');
    BACKENDS.forEach(([v, n]) => { const o = el('option', '', n); o.value = v; tf.backend.appendChild(o); });
    form.appendChild(labelled('AI', tf.backend));
    const au = el('label', 'check'); tf.auto = el('input'); tf.auto.type = 'checkbox'; au.appendChild(tf.auto);
    au.appendChild(document.createTextNode(' Allow auto mode from Telegram (/mode auto). Off means plan mode only: Jade reads and plans, and never edits files.'));
    form.appendChild(au);
    tf.voiceKey = el('input', 'field'); tf.voiceKey.type = 'password'; tf.voiceKey.autocomplete = 'off'; tf.voiceKey.spellcheck = false;
    form.appendChild(labelled('Voice messages key (optional)', tf.voiceKey, 'An OpenAI-compatible speech-to-text key. Without it, Jade answers a voice note by asking for text.'));
    tf.voiceUrl = el('input', 'field'); tf.voiceUrl.type = 'text'; tf.voiceUrl.placeholder = 'https://api.openai.com/v1'; tf.voiceUrl.autocomplete = 'off';
    form.appendChild(labelled('Speech-to-text URL (optional)', tf.voiceUrl));
    tf.msg = el('p', 'cmp-msg'); tf.msg.setAttribute('role', 'alert');
    form.appendChild(tf.msg);
    const acts = el('div', 'modal-actions');
    const cancel = el('button', 'btn btn-ghost', 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', () => tg.close('cancel'));
    tf.save = el('button', 'btn btn-primary', 'Save'); tf.save.type = 'submit';
    acts.appendChild(cancel); acts.appendChild(tf.save);
    form.appendChild(acts);
    tg.appendChild(form);
  }());
  tf.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = telegramForm({ token: tf.token.value, root: tf.root.value, auto: tf.auto.checked, backend: tf.backend.value, voiceKey: tf.voiceKey.value, voiceBaseUrl: tf.voiceUrl.value });
    if (r.error) { tf.msg.textContent = r.error; return; }
    tf.save.disabled = true;
    try { S.data = await call('gatewaySave', r.value); tg.close('saved'); paint(); toast('Telegram settings saved.'); }
    catch (err) { tf.msg.textContent = err.message; }
    finally { tf.save.disabled = false; }
  });
  function openTelegram() {
    const d = S.data || {};
    const t = d.telegram || {};
    tf.token.value = ''; tf.voiceKey.value = '';
    tf.token.placeholder = t.tokenSet ? 'Saved \u2022\u2022\u2022\u2022' + (t.tokenHint || '') + ' (leave empty to keep)' : '123456789:ABC...';
    tf.voiceKey.placeholder = d.voice && d.voice.keySet ? 'Saved \u2022\u2022\u2022\u2022' + (d.voice.keyHint || '') + ' (leave empty to keep)' : 'sk-...';
    tf.root.value = d.root || ''; tf.backend.value = d.backend || ''; tf.auto.checked = d.auto === true;
    tf.voiceUrl.value = (d.voice && d.voice.baseUrl) || '';
    tf.msg.textContent = '';
    tg.showModal();
    tf.token.focus();
  }

  // ---- webhook dialog ----
  const hk = mkDialog('gw-dlg', 'Webhook');
  const hf = { id: 'slack' };
  (function () {
    const form = el('form', 'modal-body');
    form.method = 'dialog';
    hf.form = form;
    hf.title = el('h2', 'modal-title', 'Webhook');
    form.appendChild(hf.title);
    hf.help = el('p', 'muted small', '');
    form.appendChild(hf.help);
    hf.url = el('input', 'field'); hf.url.type = 'password'; hf.url.autocomplete = 'off'; hf.url.spellcheck = false;
    form.appendChild(labelled('Webhook URL', hf.url));
    hf.msg = el('p', 'cmp-msg'); hf.msg.setAttribute('role', 'alert');
    form.appendChild(hf.msg);
    const acts = el('div', 'modal-actions');
    const cancel = el('button', 'btn btn-ghost', 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', () => hk.close('cancel'));
    hf.remove = button('Remove', 'btn-ghost', async () => {
      try { S.data = await call('gatewaySave', { clear: [hf.id] }); hk.close('removed'); paint(); toast('Webhook removed.'); } catch (err) { hf.msg.textContent = err.message; }
    });
    hf.save = el('button', 'btn btn-primary', 'Save'); hf.save.type = 'submit';
    acts.appendChild(hf.remove); acts.appendChild(cancel); acts.appendChild(hf.save);
    form.appendChild(acts);
    hk.appendChild(form);
  }());
  hf.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = hookForm(hf.id, hf.url.value);
    if (r.error) { hf.msg.textContent = r.error; return; }
    hf.save.disabled = true;
    try { S.data = await call('gatewaySave', r.value); hk.close('saved'); paint(); toast('Webhook saved. Use Send test to check it.'); }
    catch (err) { hf.msg.textContent = err.message; }
    finally { hf.save.disabled = false; }
  });
  const HOOK_HELP = {
    slack: 'In Slack: Apps, Incoming Webhooks, Add to a channel, then copy the URL (https://hooks.slack.com/services/...).',
    discord: 'In Discord: channel settings, Integrations, Webhooks, New webhook, Copy URL.',
    teams: 'In Teams: the channel menu, Workflows, "Post to a channel when a webhook request is received", then copy the URL.',
  };
  function openHook(id, label) {
    hf.id = id;
    hf.title.textContent = label + ' webhook';
    hf.help.textContent = HOOK_HELP[id] + ' The URL is encrypted on this computer and never shown again.';
    const h = S.data && S.data.hooks && S.data.hooks[id];
    hf.url.value = '';
    hf.url.placeholder = h && h.set ? 'Saved ' + h.host + ' (paste a new URL to replace)' : 'https://...';
    hf.remove.hidden = !(h && h.set);
    hf.msg.textContent = '';
    hk.showModal();
    hf.url.focus();
  }

  // ---- page ----
  async function act(fn, ok) {
    try { const r = await fn(); if (r && r.run) S.data = r; if (ok) toast(ok); } catch (e) { toast(e.message); }
    paint();
  }
  async function sendTest(id, btn) {
    btn.disabled = true;
    try {
      const r = await call('gatewayTest', { target: id });
      toast(r.ok ? 'Test message sent.' : 'Test failed: ' + (r.error || 'unknown error'));
    } catch (e) { toast(e.message); }
    btn.disabled = false;
  }

  function platformCard(c) {
    const d = S.data || {};
    const card = el('article', 'gw-card');
    card.dataset.platform = c.id;
    const top = el('div', 'gw-card-top');
    top.appendChild(el('h3', 'gw-card-title', c.label));
    top.appendChild(el('span', 'st st-' + c.chip.kind, c.chip.label.toUpperCase()));
    card.appendChild(top);
    card.appendChild(el('p', 'gw-blurb', c.blurb));
    if (c.detail) card.appendChild(el('p', 'gw-detail', c.detail));
    const row = el('div', 'gw-actions');
    if (c.id === 'telegram') {
      const st = d.run ? d.run.state : 'stopped';
      const live = st === 'running' || st === 'starting';
      if (live) row.appendChild(button('Stop', 'btn-primary btn-sm', () => act(() => call('gatewayStop'), 'Gateway stopped.')));
      else {
        const start = button('Start', 'btn-primary btn-sm', () => act(() => call('gatewayStart')));
        start.disabled = !(d.telegram && d.telegram.tokenSet);
        row.appendChild(start);
      }
      row.appendChild(button('Settings', 'btn-ghost btn-sm', openTelegram));
      const test = button('Send test', 'btn-ghost btn-sm', () => sendTest('telegram', test));
      test.disabled = !(d.telegram && d.telegram.tokenSet && d.telegram.allow.length);
      test.title = test.disabled ? 'Pair a user first' : 'Send a message to every paired user';
      row.appendChild(test);
    } else {
      const set = d.hooks && d.hooks[c.id] && d.hooks[c.id].set;
      row.appendChild(button(set ? 'Change' : 'Set up', set ? 'btn-ghost btn-sm' : 'btn-primary btn-sm', () => openHook(c.id, c.label)));
      const test = button('Send test', 'btn-ghost btn-sm', () => sendTest(c.id, test));
      test.disabled = !set;
      row.appendChild(test);
    }
    card.appendChild(row);
    return card;
  }

  function pairingBox() {
    const d = S.data || {};
    const box = el('section', 'gw-box');
    box.setAttribute('aria-label', 'Pairing');
    box.appendChild(el('h3', 'gw-box-title', 'Pair your phone'));
    const pend = d.pending || [];
    if (pend.length) {
      pend.forEach((p) => {
        const r = el('div', 'gw-pair');
        r.dataset.code = p.code;
        r.appendChild(el('p', 'gw-pair-code', p.code));
        const info = el('div', 'gw-pair-info');
        info.appendChild(el('p', 'gw-pair-who', `${p.name} (Telegram id ${p.userId}) wants to talk to Jade`));
        info.appendChild(el('p', 'muted small', `Approve only if Telegram shows the same code to you. ${pairAge(p.at, Date.now())}.`));
        r.appendChild(info);
        const acts = el('div', 'gw-actions');
        acts.appendChild(button('Approve', 'btn-primary btn-sm', () => act(() => call('gatewayPair', { code: p.code, accept: true }), 'Paired.')));
        acts.appendChild(button('Decline', 'btn-ghost btn-sm', () => act(() => call('gatewayPair', { code: p.code, accept: false }))));
        r.appendChild(acts);
        box.appendChild(r);
      });
    } else {
      const running = d.run && d.run.state === 'running';
      box.appendChild(el('p', 'muted', running ? 'Open your bot in Telegram and send /start. A code appears here and in the chat.' : 'Start the Telegram gateway, then send /start to your bot. A code appears here and in the chat.'));
    }
    const allow = (d.telegram && d.telegram.allow) || [];
    box.appendChild(el('h4', 'gw-sub', 'Paired users'));
    if (!allow.length) box.appendChild(el('p', 'muted small', 'Nobody yet. Only paired users can talk to Jade.'));
    allow.forEach((a) => {
      const r = el('div', 'gw-user');
      r.appendChild(el('span', 'gw-user-name', a.name || 'Telegram user'));
      r.appendChild(el('span', 'muted small', 'id ' + a.id));
      const rm = button('Remove', 'btn-ghost btn-sm', () => act(() => call('gatewayUnpair', { userId: a.id }), 'Removed.'));
      rm.setAttribute('aria-label', 'Remove ' + (a.name || a.id));
      r.appendChild(rm);
      box.appendChild(r);
    });
    return box;
  }

  function messagesBox() {
    const d = S.data || {};
    const box = el('section', 'gw-box');
    box.setAttribute('aria-label', 'Last messages');
    box.appendChild(el('h3', 'gw-box-title', 'Last messages'));
    const list = d.messages || [];
    if (!list.length) { box.appendChild(el('p', 'muted small', 'Messages show here while the gateway runs. Chats are saved to your sessions, tagged telegram.')); return box; }
    const ul = el('ul', 'gw-msgs');
    list.slice().reverse().slice(0, 12).forEach((m) => {
      const li = el('li', 'gw-msg ' + (m.direction === 'out' ? 'out' : 'in'));
      li.appendChild(el('span', 'gw-msg-meta', `${fmtTime(m.at)} \u00b7 ${m.direction === 'out' ? 'Jade' : m.who}`));
      li.appendChild(el('span', 'gw-msg-text', m.text));
      ul.appendChild(li);
    });
    box.appendChild(ul);
    return box;
  }

  function paint() {
    const box = S.box;
    if (!box || !box.isConnected) return;
    box.textContent = '';
    const d = S.data;
    if (S.error && !d) { box.appendChild(el('p', 'mcp-banner warn', S.error)); return; }
    if (!d) { box.appendChild(el('p', 'muted', 'Loading\u2026')); return; }
    const notes = el('div', 'gw-notes');
    if (!d.encryption) notes.appendChild(el('p', 'mcp-banner warn', 'Secure storage is not available on this computer, so Jade cannot save tokens or webhook URLs. On Linux, install and unlock a keyring (gnome-keyring or kwallet), then restart Jade.'));
    if (!d.python) notes.appendChild(el('p', 'mcp-banner warn', 'Python 3.10+ was not found, so the gateway cannot run.'));
    if (d.run && d.run.state === 'error' && d.run.detail) notes.appendChild(el('p', 'mcp-banner warn', d.run.detail));
    box.appendChild(notes);
    const grid = el('div', 'gw-grid');
    cards(d).forEach((c) => grid.appendChild(platformCard(c)));
    box.appendChild(grid);
    const lower = el('div', 'gw-lower');
    lower.appendChild(pairingBox());
    lower.appendChild(messagesBox());
    box.appendChild(lower);
    const foot = el('p', 'muted small', d.auto ? 'Auto mode is allowed from Telegram. Approvals still arrive as buttons.' : 'Telegram chats run in plan mode (read only). Allow auto mode in Telegram settings if you want /mode auto.');
    box.appendChild(foot);
  }

  function renderPage() {
    const body = hub.pageFrame('Gateway', 'Messaging gateway', 'Talk to Jade from your phone and get schedule results in Slack, Discord or Teams. Tokens and webhook URLs are encrypted on this computer and never shown again.');
    const bar = el('div', 'page-toolbar');
    bar.appendChild(button('Refresh', 'btn-ghost', load));
    body.appendChild(bar);
    S.box = el('div', 'gw-root');
    body.appendChild(S.box);
    paint();
    load();
  }

  hub.on('event', (ev) => {
    if (ev.event === 'gateway_update' && ev.gateway && !S.demo) { S.data = ev.gateway; if (hub.currentPage && hub.currentPage() === 'gateway' && !tg.open && !hk.open) paint(); }
    else if (ev.event === 'schedule_delivery') toast(ev.ok ? `Schedule result sent to ${ev.target}.` : `Could not send the schedule result to ${ev.target}: ${ev.error || 'failed'}`);
  });

  hub.gateway = {
    renderPage, reload: load,
    // tour / test hooks
    demo: (d) => { S.demo = !!d; if (d) { S.data = d; S.error = ''; } paint(); },
    openTelegram,
    closeDialogs: () => { tg.open && tg.close('x'); hk.open && hk.close('x'); },
  };
  hub.extraPages = hub.extraPages || {};
  hub.extraPages.gateway = renderPage;
}());
