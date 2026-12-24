/* Jade Desktop: Gateway page. Control Jade from your phone (Telegram, Slack and Teams, two-way) and send results to Discord.
   Secrets are typed here and sent to the main process; they never come back (the page only learns "saved" and the last 4 characters).
   Every node is built with textContent. Pure helpers are exported for node tests; the DOM part only runs in the renderer. */
(function () {
  'use strict';

  const PLATFORMS = [
    ['telegram', 'Telegram', 'Chat with Jade from your phone. Approvals arrive as buttons.'],
    ['slack', 'Slack', 'Control Jade from the Slack app on your phone, from anywhere. Needs no public address (Socket Mode).'],
    ['teams', 'Microsoft Teams', 'Control Jade from a Teams chat with your own account. Some company tenants block this.'],
    ['discord', 'Discord', 'Schedule results and notifications in a channel (webhook).'],
  ];
  const PHONE = ['telegram', 'slack', 'teams'];
  const LABEL = { telegram: 'Telegram', slack: 'Slack', teams: 'Teams' };
  /** Paste this in Slack (api.slack.com/apps, Create New App, From a manifest). Kept equal to docs/slack-app-manifest.json by a test. */
  const SLACK_MANIFEST = JSON.stringify({
    display_information: { name: 'Jade', description: 'Control Jade from your phone', background_color: '#1a1a1a' }, // color-lint-allow: the Slack app manifest asks for its own color
    features: { bot_user: { display_name: 'Jade', always_online: true }, app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false } },
    oauth_config: { scopes: { bot: ['app_mentions:read', 'chat:write', 'im:history', 'im:write', 'files:read'] } },
    settings: {
      event_subscriptions: { bot_events: ['app_mention', 'message.im'] },
      interactivity: { is_enabled: true },
      org_deploy_enabled: false, socket_mode_enabled: true, token_rotation_enabled: false,
    },
  }, null, 2);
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
      } else if (id === 'slack' || id === 'teams') {
        const ch = (d && d.channels && d.channels[id]) || { state: 'stopped', bot: '', detail: '' };
        const set = id === 'slack' ? !!(d && d.slack && d.slack.botSet && d.slack.appSet) : !!(d && d.teams && d.teams.signedIn && d.teams.chatId);
        const h = d && d.hooks && d.hooks[id];
        if (ch.state === 'running') { chip = { label: 'Running', kind: 'pass' }; detail = id === 'slack' ? (ch.bot ? '@' + ch.bot : '') : (d.teams.chatLabel || ''); }
        else if (ch.state === 'starting') chip = { label: 'Starting', kind: 'warn' };
        else if (ch.state === 'error') { chip = { label: 'Error', kind: 'fail' }; detail = ch.detail || ''; }
        else if (set) { chip = { label: 'Stopped', kind: 'idle' }; detail = ch.detail || (id === 'teams' ? d.teams.chatLabel || '' : ''); }
        else if (h && h.set) { chip = { label: 'Webhook', kind: 'pass' }; detail = 'Notifications only \u00b7 ' + h.host; }
        else chip = { label: 'Not set', kind: 'idle' };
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

  /** Slack tokens: the page only checks the prefixes (the main process and the engine check again). */
  function slackForm(f) {
    const bot = String(f.bot || '').trim(); const app = String(f.app || '').trim();
    if (!bot && !app) return { error: 'Paste the bot token (xoxb-...) and the app-level token (xapp-...).' };
    if (bot && !/^xoxb-[\w-]{10,200}$/.test(bot)) return { error: 'The bot token starts with xoxb-. Find it in the Slack app under OAuth & Permissions.' };
    if (app && !/^xapp-[\w-]{10,300}$/.test(app)) return { error: 'The app-level token starts with xapp-. Create it in the Slack app under Basic Information, with the connections:write scope.' };
    const value = {};
    if (bot) value.slackBot = bot;
    if (app) value.slackApp = app;
    return { value };
  }

  function teamsForm(f) {
    const tenant = String(f.tenant || '').trim() || 'organizations';
    const client = String(f.clientId || '').trim();
    if (!/^(?:organizations|common|consumers|[0-9a-fA-F-]{36}|(?:[\w-]+\.)+[A-Za-z]{2,})$/.test(tenant)) return { error: 'The tenant is your company domain, a tenant ID, or "organizations".' };
    if (client && !/^[0-9a-fA-F-]{36}$/.test(client)) return { error: 'The Application (client) ID is a GUID like 11111111-2222-3333-4444-555555555555.' };
    return { value: { teamsTenant: tenant, teamsClientId: client } };
  }

  /** Which channels Away mode may use: the ones that are set up. */
  function awayChoices(d) {
    const slack = !!(d && d.slack && d.slack.botSet && d.slack.appSet);
    const teams = !!(d && d.teams && d.teams.signedIn && d.teams.chatId);
    const tg = !!(d && d.telegram && d.telegram.tokenSet);
    return [['telegram', 'Telegram', tg], ['slack', 'Slack', slack], ['teams', 'Teams', teams]];
  }

  const HOOK_HOST = { slack: /^https:\/\/hooks\.slack\.com\/services\/.+/, discord: /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/webhooks\/.+/, teams: /^https:\/\/[\w.-]+\/.+/ };
  function hookForm(id, url) {
    const u = String(url || '').trim();
    if (!u) return { error: 'Paste the webhook URL.' };
    if (!HOOK_HOST[id] || !HOOK_HOST[id].test(u)) return { error: id === 'slack' ? 'A Slack webhook starts with https://hooks.slack.com/services/' : (id === 'discord' ? 'A Discord webhook starts with https://discord.com/api/webhooks/' : 'Paste the https URL of your Teams Workflows webhook.') };
    return { value: { [id]: u } };
  }

  const pure = { cards, pairAge, telegramForm, hookForm, slackForm, teamsForm, awayChoices, fmtTime, PLATFORMS, BACKENDS, SLACK_MANIFEST };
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

  // ---- Slack dialog ----
  const sk = mkDialog('gw-dlg', 'Slack settings');
  const sf = {};
  (function () {
    const form = el('form', 'modal-body');
    form.method = 'dialog';
    sf.form = form;
    form.appendChild(el('h2', 'modal-title', 'Slack'));
    form.appendChild(el('p', 'muted small', 'Jade connects out to Slack (Socket Mode), so you need no public address and it works from anywhere. Steps: create the app from the manifest, paste the two tokens, Start, then Pair.'));
    const row = el('div', 'gw-actions');
    row.appendChild(button('Copy app manifest', 'btn-ghost btn-sm', async () => {
      try { await navigator.clipboard.writeText(SLACK_MANIFEST); toast('Manifest copied. In Slack: api.slack.com/apps, Create New App, From a manifest, paste.'); }
      catch { toast('Could not copy. The manifest is in docs/slack-app-manifest.json.'); }
    }));
    form.appendChild(row);
    sf.bot = el('input', 'field'); sf.bot.type = 'password'; sf.bot.autocomplete = 'off'; sf.bot.spellcheck = false;
    form.appendChild(labelled('Bot token (xoxb-...)', sf.bot, 'Slack app, OAuth & Permissions, Install to Workspace, then Bot User OAuth Token.'));
    sf.app = el('input', 'field'); sf.app.type = 'password'; sf.app.autocomplete = 'off'; sf.app.spellcheck = false;
    form.appendChild(labelled('App-level token (xapp-...)', sf.app, 'Slack app, Basic Information, App-Level Tokens, Generate with the connections:write scope.'));
    sf.msg = el('p', 'cmp-msg'); sf.msg.setAttribute('role', 'alert');
    form.appendChild(sf.msg);
    const acts = el('div', 'modal-actions');
    sf.remove = button('Remove tokens', 'btn-ghost', async () => {
      try { S.data = await call('gatewaySave', { clear: ['slackBot', 'slackApp'] }); sk.close('removed'); paint(); toast('Slack tokens removed.'); } catch (err) { sf.msg.textContent = err.message; }
    });
    const cancel = el('button', 'btn btn-ghost', 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', () => sk.close('cancel'));
    sf.save = el('button', 'btn btn-primary', 'Save'); sf.save.type = 'submit';
    acts.appendChild(sf.remove); acts.appendChild(cancel); acts.appendChild(sf.save);
    form.appendChild(acts);
    sk.appendChild(form);
  }());
  sf.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = slackForm({ bot: sf.bot.value, app: sf.app.value });
    if (r.error) { sf.msg.textContent = r.error; return; }
    sf.save.disabled = true;
    try { S.data = await call('gatewaySave', r.value); sk.close('saved'); paint(); toast('Slack tokens saved. Press Start.'); }
    catch (err) { sf.msg.textContent = err.message; }
    finally { sf.save.disabled = false; }
  });
  function openSlack() {
    const s = (S.data && S.data.slack) || {};
    sf.bot.value = ''; sf.app.value = '';
    sf.bot.placeholder = s.botSet ? 'Saved \u2022\u2022\u2022\u2022' + (s.botHint || '') + ' (leave empty to keep)' : 'xoxb-...';
    sf.app.placeholder = s.appSet ? 'Saved \u2022\u2022\u2022\u2022' + (s.appHint || '') + ' (leave empty to keep)' : 'xapp-...';
    sf.remove.hidden = !(s.botSet || s.appSet);
    sf.msg.textContent = '';
    sk.showModal();
    sf.bot.focus();
  }

  // ---- Teams dialog ----
  const tm = mkDialog('gw-dlg', 'Microsoft Teams settings');
  const mf = {};
  (function () {
    const form = el('form', 'modal-body');
    form.method = 'dialog';
    mf.form = form;
    form.appendChild(el('h2', 'modal-title', 'Microsoft Teams'));
    mf.note = el('p', 'mcp-banner warn', 'Jade signs in with your own Microsoft account (device code) and reads one chat you choose. Some company tenants block apps you register yourself or ask an admin to consent. If yours does, use Slack or Telegram instead.');
    form.appendChild(mf.note);
    mf.tenant = el('input', 'field'); mf.tenant.type = 'text'; mf.tenant.placeholder = 'organizations'; mf.tenant.autocomplete = 'off'; mf.tenant.spellcheck = false;
    form.appendChild(labelled('Tenant', mf.tenant, 'Your company domain (contoso.onmicrosoft.com), a tenant ID, or organizations.'));
    mf.client = el('input', 'field'); mf.client.type = 'text'; mf.client.placeholder = '11111111-2222-3333-4444-555555555555'; mf.client.autocomplete = 'off'; mf.client.spellcheck = false;
    form.appendChild(labelled('Application (client) ID', mf.client, 'From the public client app you register in Entra ID (see docs/gateway.md).'));
    mf.status = el('div', 'gw-box'); mf.status.setAttribute('aria-live', 'polite');
    form.appendChild(mf.status);
    mf.msg = el('p', 'cmp-msg'); mf.msg.setAttribute('role', 'alert');
    form.appendChild(mf.msg);
    const acts = el('div', 'modal-actions');
    const close = el('button', 'btn btn-ghost', 'Close'); close.type = 'button'; close.addEventListener('click', () => tm.close('cancel'));
    mf.save = el('button', 'btn btn-primary', 'Save'); mf.save.type = 'submit';
    acts.appendChild(close); acts.appendChild(mf.save);
    form.appendChild(acts);
    tm.appendChild(form);
  }());
  mf.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = teamsForm({ tenant: mf.tenant.value, clientId: mf.client.value });
    if (r.error) { mf.msg.textContent = r.error; return; }
    mf.save.disabled = true;
    try { S.data = await call('gatewaySave', r.value); mf.msg.textContent = ''; paint(); paintTeams(); toast('Teams settings saved.'); }
    catch (err) { mf.msg.textContent = err.message; }
    finally { mf.save.disabled = false; }
  });
  async function teamsAct(fn) { try { const r = await fn(); if (r && r.run) S.data = r; mf.msg.textContent = ''; } catch (err) { mf.msg.textContent = err.message; } paint(); paintTeams(); }
  function paintTeams() {
    const d = S.data || {};
    const t = d.teams || {};
    const login = d.login || { state: 'idle' };
    const box = mf.status;
    box.textContent = '';
    box.appendChild(el('h4', 'gw-sub', '1. Sign in'));
    if (t.signedIn) {
      box.appendChild(el('p', 'gw-pair-who', 'Signed in' + (t.meName ? ' as ' + t.meName : '') + '.'));
      box.appendChild(button('Sign out', 'btn-ghost btn-sm', () => teamsAct(() => call('gatewaySave', { signOut: true }))));
    } else if (login.state === 'code') {
      box.appendChild(el('p', 'muted small', 'Open this page on any device and enter the code:'));
      box.appendChild(el('p', 'gw-detail', login.url));
      box.appendChild(el('p', 'gw-pair-code', login.userCode));
    } else {
      if (login.state === 'error') box.appendChild(el('p', 'mcp-banner warn', login.detail || 'The sign-in failed.'));
      const go = button(login.state === 'starting' ? 'Contacting Microsoft\u2026' : 'Sign in with Microsoft', 'btn-primary btn-sm', () => teamsAct(() => call('gatewayTeamsLogin')));
      go.disabled = !t.clientId || login.state === 'starting';
      go.title = t.clientId ? '' : 'Save the Application (client) ID first';
      box.appendChild(go);
    }
    box.appendChild(el('h4', 'gw-sub', '2. Choose the chat Jade listens to'));
    box.appendChild(el('p', 'muted small', 'A chat with yourself (Notes) works, or a 1:1 chat with a second account. Only this chat is read.'));
    box.appendChild(el('p', 'gw-pair-who', t.chatId ? 'Chat: ' + (t.chatLabel || t.chatId) : 'No chat chosen yet.'));
    const list = el('button', 'btn btn-ghost btn-sm', 'Load my chats'); list.type = 'button'; list.disabled = !t.signedIn;
    list.addEventListener('click', () => teamsAct(() => call('gatewayTeamsChats')));
    box.appendChild(list);
    if (d.chatsError) box.appendChild(el('p', 'mcp-banner warn', d.chatsError));
    (d.chats || []).forEach((c) => {
      const row = el('div', 'gw-user');
      row.appendChild(el('span', 'gw-user-name', c.label));
      row.appendChild(el('span', 'muted small', c.type));
      row.appendChild(button(t.chatId === c.id ? 'Chosen' : 'Choose', 'btn-ghost btn-sm', () => teamsAct(() => call('gatewayTeamsPick', { id: c.id, label: c.label }))));
      box.appendChild(row);
    });
  }
  function openTeams() {
    const t = (S.data && S.data.teams) || {};
    mf.tenant.value = t.tenant || ''; mf.client.value = t.clientId || '';
    mf.msg.textContent = '';
    paintTeams();
    tm.showModal();
    mf.client.focus();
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
    } else if (c.id === 'slack' || c.id === 'teams') {
      const ch = (d.channels && d.channels[c.id]) || { state: 'stopped' };
      const live = ch.state === 'running' || ch.state === 'starting';
      const isSlack = c.id === 'slack';
      const set = isSlack ? !!(d.slack && d.slack.botSet && d.slack.appSet) : !!(d.teams && d.teams.signedIn && d.teams.chatId);
      const hook = !!(d.hooks && d.hooks[c.id] && d.hooks[c.id].set);
      if (live) row.appendChild(button('Stop', 'btn-primary btn-sm', () => act(() => call('gatewayChannelStop', { platform: c.id }), c.label + ' stopped.')));
      else {
        const start = button('Start', 'btn-primary btn-sm', () => act(() => call('gatewayChannelStart', { platform: c.id })));
        start.disabled = !set;
        start.title = set ? '' : (isSlack ? 'Save both Slack tokens first' : 'Sign in and choose a chat first');
        row.appendChild(start);
      }
      row.appendChild(button('Settings', 'btn-ghost btn-sm', isSlack ? openSlack : openTeams));
      row.appendChild(button(hook ? 'Webhook \u2713' : 'Webhook', 'btn-ghost btn-sm', () => openHook(c.id, c.label)));
      const test = button('Send test', 'btn-ghost btn-sm', () => sendTest(c.id, test));
      const people = isSlack ? !!(d.slack && d.slack.allow && d.slack.allow.length) : !!(d.teams && d.teams.signedIn && d.teams.chatId);
      test.disabled = !((set && people) || hook);
      test.title = test.disabled ? (set ? 'Pair a person first' : 'Set up the channel first') : 'Send a message';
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
    ['slack', 'teams'].forEach((p) => {
      const ch = (d.channels && d.channels[p]) || { state: 'stopped' };
      if (ch.state !== 'running') return;
      const code = (d.codes || []).find((c) => c.platform === p);
      const r = el('div', 'gw-pair');
      r.dataset.platform = p;
      if (code) {
        r.appendChild(el('p', 'gw-pair-code', code.code));
        const info = el('div', 'gw-pair-info');
        info.appendChild(el('p', 'gw-pair-who', p === 'slack' ? 'In Slack, send the Jade app this message in a DM: pair ' + code.code : 'In the Teams chat, the other person sends: pair ' + code.code));
        info.appendChild(el('p', 'muted small', 'The code works once and expires in 10 minutes.'));
        r.appendChild(info);
      } else {
        const info = el('div', 'gw-pair-info');
        info.appendChild(el('p', 'gw-pair-who', 'Pair a person in ' + LABEL[p]));
        info.appendChild(el('p', 'muted small', p === 'teams' ? 'You, the signed-in account, are always allowed. Pair someone else only if they share the chat.' : 'Create a code here, then send pair <code> to the Jade app in a Slack DM.'));
        r.appendChild(info);
        r.appendChild(button('Create pairing code', 'btn-primary btn-sm', () => act(() => call('gatewayPairStart', { platform: p }))));
      }
      box.appendChild(r);
    });
    PHONE.forEach((p) => {
      const allow = (d[p] && d[p].allow) || [];
      if (p !== 'telegram' && !allow.length && !(d.channels && d.channels[p] && d.channels[p].state === 'running')) return;
      box.appendChild(el('h4', 'gw-sub', LABEL[p] + ' users'));
      if (!allow.length) box.appendChild(el('p', 'muted small', p === 'teams' ? 'Only you (the signed-in account). Only paired users can talk to Jade.' : 'Nobody yet. Only paired users can talk to Jade.'));
      allow.forEach((a) => {
        const r = el('div', 'gw-user');
        r.appendChild(el('span', 'gw-user-name', a.name || (LABEL[p] + ' user')));
        r.appendChild(el('span', 'muted small', 'id ' + a.id));
        const rm = button('Remove', 'btn-ghost btn-sm', () => act(() => call('gatewayUnpair', { userId: a.id, platform: p }), 'Removed.'));
        rm.setAttribute('aria-label', 'Remove ' + (a.name || a.id));
        r.appendChild(rm);
        box.appendChild(r);
      });
    });
    return box;
  }

  function awayBox() {
    const d = S.data || {};
    const a = d.away || { on: false, channels: [] };
    const box = el('section', 'gw-box gw-away');
    box.setAttribute('aria-label', 'Away mode');
    box.appendChild(el('h3', 'gw-box-title', 'Away mode'));
    const on = el('label', 'check'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = a.on === true; cb.id = 'gw-away-on';
    on.appendChild(cb);
    on.appendChild(document.createTextNode(' When I am away, send approvals and finished runs to my phone first.'));
    box.appendChild(on);
    const choices = awayChoices(d);
    const picked = new Set(a.channels);
    const boxes = [];
    const save = () => act(() => call('gatewaySave', { away: { on: cb.checked, channels: boxes.filter((b) => b.cb.checked).map((b) => b.id) } }));
    cb.addEventListener('change', save);
    const row = el('div', 'gw-actions');
    choices.forEach(([id, label, ready]) => {
      const l = el('label', 'check'); const c = el('input'); c.type = 'checkbox'; c.checked = picked.has(id) && ready; c.disabled = !ready;
      c.addEventListener('change', save);
      l.appendChild(c); l.appendChild(document.createTextNode(' ' + label + (ready ? '' : ' (not set up)')));
      boxes.push({ id, cb: c });
      row.appendChild(l);
    });
    box.appendChild(row);
    box.appendChild(el('p', 'muted small', a.on ? 'Approvals show Approve once / Reject buttons in Slack, and "approve d<n>" in Teams. Telegram gets a note to open Jade.' : 'Off: notifications stay in the app. Phone chats you start from Slack, Teams or Telegram always answer on your phone.'));
    return box;
  }

  function messagesBox() {
    const d = S.data || {};
    const box = el('section', 'gw-box');
    box.setAttribute('aria-label', 'Last messages');
    box.appendChild(el('h3', 'gw-box-title', 'Last messages'));
    const list = d.messages || [];
    if (!list.length) { box.appendChild(el('p', 'muted small', 'Messages show here while the gateway runs. Chats are saved to your sessions, tagged telegram, slack or teams.')); return box; }
    const ul = el('ul', 'gw-msgs');
    list.slice().reverse().slice(0, 12).forEach((m) => {
      const li = el('li', 'gw-msg ' + (m.direction === 'out' ? 'out' : 'in'));
      li.appendChild(el('span', 'gw-msg-meta', `${fmtTime(m.at)} \u00b7 ${LABEL[m.platform] || 'Telegram'} \u00b7 ${m.direction === 'out' ? 'Jade' : m.who}`));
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
    box.appendChild(awayBox());
    box.appendChild(lower);
    const foot = el('p', 'muted small', d.auto ? 'Auto mode is allowed from phone chats. Approvals still arrive as buttons or "approve <n>".' : 'Phone chats run in plan mode (read only). Allow auto mode in Telegram settings if you want mode auto.');
    box.appendChild(foot);
  }

  function renderPage() {
    const body = hub.pageFrame('Gateway', 'Messaging gateway', 'Control Jade from your phone, even far from this computer: Telegram, Slack or Teams. Tokens and webhook URLs are encrypted on this computer and never shown again.');
    const bar = el('div', 'page-toolbar');
    bar.appendChild(button('Refresh', 'btn-ghost', load));
    body.appendChild(bar);
    S.box = el('div', 'gw-root');
    body.appendChild(S.box);
    paint();
    load();
  }

  hub.on('event', (ev) => {
    if (ev.event === 'gateway_update' && ev.gateway && !S.demo) { S.data = ev.gateway; if (tm.open) paintTeams(); if (hub.currentPage && hub.currentPage() === 'gateway' && !tg.open && !hk.open && !sk.open && !tm.open) paint(); }
    else if (ev.event === 'schedule_delivery') toast(ev.ok ? `Schedule result sent to ${ev.target}.` : `Could not send the schedule result to ${ev.target}: ${ev.error || 'failed'}`);
  });

  hub.gateway = {
    renderPage, reload: load,
    // tour / test hooks
    demo: (d) => { S.demo = !!d; if (d) { S.data = d; S.error = ''; } paint(); },
    openTelegram,
    openSlack, openTeams,
    closeDialogs: () => { [tg, hk, sk, tm].forEach((dlg) => { if (dlg.open) dlg.close('x'); }); },
  };
  hub.extraPages = hub.extraPages || {};
  hub.extraPages.gateway = renderPage;
}());
