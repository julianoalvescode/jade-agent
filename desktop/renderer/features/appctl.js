/* Jade Desktop: "Jade is driving" (app control, docs/adr/0004-app-control.md). The main process sends each validated action of the agent
   (src/appctl.js); this file shows it live and performs it with the page handlers of appctl-core.js:
     * the target page opens in place of the chat, a banner "Jade is using the Database page" with Back to chat and Stop stays on top;
     * the element Jade touched is outlined for a moment;
     * every action appears in the chat as a compact card (action, arguments, result, "Show me");
     * Settings > Security has the "Let Jade control the app" switch, a per-project override and the audit log.
   Every node is built with textContent, never HTML. */
(function () {
  'use strict';
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  const core = window.jadeAppCtlCore;
  if (!api || !core || typeof api.onAppCtl !== 'function') return;
  const doc = document;
  const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const toast = (t) => { if (hub.toast) hub.toast(t); };
  const LABEL = { chat: 'Chat', memory: 'Memory', skills: 'Skills', code: 'Code', board: 'Board', connections: 'Connections', mcp: 'MCP servers', schedules: 'Schedules', cli: 'Jade CLI', gateway: 'Gateway', remote: 'Remote hosts', bots: 'Bots', nano: 'Nano bots', reports: 'Reports', workspaces: 'Workspaces', recall: 'Search', usage: 'Usage', studio: 'Studio', envs: 'Environments', db: 'Database', api: 'API client', devices: 'Devices', sessions: 'Sessions', shortcuts: 'Shortcuts', settings: 'Settings' };
  const TITLE = { app_state: 'Read app state', screenshot: 'Screenshot', open_page: 'Open page', back_to_chat: 'Back to chat', editor_open_file: 'Open file', editor_show_diff: 'Show diff', side_panel: 'Side panel', preview_open: 'Preview', db_connections: 'List connections', db_connect: 'Connect', db_open_table: 'Open table', db_run_query: 'Run SQL', db_results: 'Read results', api_list: 'List endpoints', api_open: 'Load endpoint', api_fill: 'Fill request', api_send: 'Send request', api_response: 'Read response', env_list: 'List environments', env_logs: 'Read logs', env_start: 'Start environment', env_stop: 'Stop environment', nano_list: 'List nano bots', nano_run: 'Run nano bot', nano_result: 'Read nano result', workspace_list: 'List workspaces', workspace_open: 'Open workspace', workspace_create: 'Create workspace', palette_list: 'List commands', palette_run: 'Run command', ui_tree: 'Read page', ui_click: 'Click', ui_type: 'Type', ui_select: 'Choose', ui_scroll: 'Scroll', ui_key: 'Press key', settings_set: 'Change setting' };

  // -- highlight -------------------------------------------------------------------------------------------------------------
  let hlTimer = 0;
  let hlEl = null;
  function highlight(target) {
    const e = typeof target === 'string' ? Array.from(doc.querySelectorAll(target)).find((x) => !x.hidden && x.getClientRects().length) : target;
    if (!e || !e.classList) return;
    if (hlEl) hlEl.classList.remove('appctl-hl');
    hlEl = e;
    e.classList.add('appctl-hl');
    if (e.scrollIntoView) e.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    clearTimeout(hlTimer);
    hlTimer = setTimeout(() => { if (hlEl) hlEl.classList.remove('appctl-hl'); hlEl = null; }, 2600);
  }

  const { handlers } = core.create({ hub, api, doc, win: window, highlight });

  // -- the banner ------------------------------------------------------------------------------------------------------------
  const B = { stopped: false, page: '', timer: 0, active: 0, root: null };
  function banner() {
    if (B.root) return B.root;
    const b = el('div', 'appctl-banner');
    b.setAttribute('role', 'status');
    b.hidden = true;
    B.text = el('span', 'appctl-text');
    B.back = el('button', 'btn btn-ghost btn-sm', 'Back to chat'); B.back.type = 'button';
    B.stop = el('button', 'btn btn-danger btn-sm', 'Stop'); B.stop.type = 'button';
    B.again = el('button', 'btn btn-ghost btn-sm', 'Let Jade continue'); B.again.type = 'button';
    B.again.hidden = true;
    B.back.addEventListener('click', () => { if (hub.closePage) hub.closePage(); });
    B.stop.addEventListener('click', stop);
    B.again.addEventListener('click', resume);
    const dot = el('span', 'appctl-dot'); dot.setAttribute('aria-hidden', 'true');
    [dot, B.text, B.back, B.stop, B.again].forEach((n) => b.appendChild(n));
    doc.body.appendChild(b);
    B.root = b;
    return b;
  }
  function showBanner(page) {
    const b = banner();
    B.page = page || (hub.currentPage ? hub.currentPage() : 'chat');
    B.text.textContent = B.stopped ? 'You took back control. Jade is paused.' : `Jade is using the ${LABEL[B.page] || B.page} page`;
    B.back.hidden = B.stopped || B.page === 'chat' || !(hub.currentPage && hub.currentPage() !== 'chat');
    B.stop.hidden = B.stopped;
    B.again.hidden = !B.stopped;
    b.classList.toggle('stopped', B.stopped);
    b.hidden = false;
    clearTimeout(B.timer);
    if (!B.stopped) B.timer = setTimeout(() => { if (!B.active && !(hub.getState && hub.getState().busy)) b.hidden = true; else showBanner(B.page); }, 6000);
  }
  async function stop() {
    B.stopped = true;
    try { await api.appctlStop(); } catch { /* the main process went away */ }
    try { await api.cancel(); } catch { /* nothing was running */ }
    showBanner(B.page);
    toast('Stopped. Jade cannot use the app until you let it.');
  }
  async function resume() {
    B.stopped = false;
    try { await api.appctlResume(); } catch { /* ignore */ }
    clearTimeout(B.timer);
    banner().hidden = true;
  }
  if (hub.on) hub.on('page', (p) => { if (p === 'chat' && !B.active && !B.stopped && B.root) B.root.hidden = true; }); // back in the chat: nothing is being driven
  if (hub.on) hub.on('user:send', () => { if (B.stopped) resume(); }); // a new message from the user lets Jade continue

  // -- performing an action ---------------------------------------------------------------------------------------------------
  const PAGE_FIRST = new Set(['db', 'api', 'envs', 'nano', 'workspaces', 'code']);
  api.onAppCtl(async (m) => {
    let reply;
    B.active += 1;
    try {
      if (B.stopped) throw new Error('The user pressed Stop.');
      const fn = handlers[m.name];
      if (!fn) throw new Error('This build has no page handler for that action.');
      if (m.page && PAGE_FIRST.has(m.page) && hub.currentPage && hub.currentPage() !== m.page && hub.openPage) hub.openPage(m.page);
      showBanner(m.page || (m.name === 'open_page' && m.args ? m.args.page : ''));
      const value = await fn(m.args || {});
      if (m.name === 'open_page' || m.name === 'back_to_chat') showBanner(value && value.page);
      reply = { id: m.id, ok: true, value };
    } catch (e) {
      reply = { id: m.id, ok: false, error: String((e && e.message) || e).slice(0, 300) };
    } finally { B.active -= 1; }
    try { await api.appctlReply(reply); } catch { /* the main process went away */ }
  });

  // -- the chat card -----------------------------------------------------------------------------------------------------------
  /** ev: { event: 'app_action', name, summary, args, status: 'done'|'failed'|'denied'|'declined', result, page } */
  function card(ev) {
    const c = el('div', 'card appctl-card');
    c.dataset.state = ev.status || 'done';
    const head = el('div', 'appctl-card-head');
    head.appendChild(el('span', 'st ' + (ev.status === 'done' ? 'st-ok' : (ev.status === 'failed' || ev.status === 'denied' ? 'st-blocked' : 'st-idle')), ev.status === 'done' ? 'done' : (ev.status || 'done')));
    head.appendChild(el('strong', 'appctl-card-title', TITLE[ev.name] || ev.name));
    const page = ev.page || '';
    if (page) head.appendChild(el('span', 'muted small', LABEL[page] || page));
    c.appendChild(head);
    c.appendChild(el('p', 'appctl-card-sum small', ev.summary || ''));
    if (ev.result) c.appendChild(el('p', 'appctl-card-res muted small', ev.result));
    const row = el('div', 'appctl-card-row');
    const show = el('button', 'btn btn-ghost btn-sm', 'Show me'); show.type = 'button';
    const target = page || (ev.name === 'open_page' && ev.args ? ev.args.page : '');
    show.addEventListener('click', () => { if (target && hub.openPage) hub.openPage(target === 'themes' ? 'settings' : target); else if (hub.closePage) hub.closePage(); });
    if (target) row.appendChild(show);
    c.appendChild(row);
    return c;
  }

  // -- Settings > Security --------------------------------------------------------------------------------------------------------
  const S = { on: true, per: {}, loaded: false };
  const rootOf = () => (hub.getState ? hub.getState().root : '') || '';
  async function loadSettings() {
    try { const r = await api.settingsGet(); const v = r && r.ok ? r.value : r; S.on = !(v && v.appControl === false); S.per = (v && v.appControlProjects) || {}; S.loaded = true; } catch { /* defaults */ }
  }
  async function save(patch) {
    const r = await api.settingsSet(patch);
    if (r && r.ok === false) { toast(r.error || 'Could not save the setting.'); return false; }
    return true;
  }
  function settingRow() {
    const wrap = el('div', 'set-row appctl-set');
    const t = el('div', 'set-text');
    t.appendChild(el('p', 'set-label', 'Let Jade control the app'));
    t.appendChild(el('p', 'set-hint muted small', 'On by default. Jade can open pages, run queries in the Database page, start environments and click through the app, and you see it happen with a Stop button. Plan mode only reads and navigates; in auto mode changes ask first. Passwords and keys are never shown to Jade.'));
    wrap.appendChild(t);
    const col = el('div', 'appctl-set-col');
    const l = el('label', 'check');
    const i = el('input'); i.type = 'checkbox'; i.checked = S.on;
    i.addEventListener('change', async () => { if (await save({ appControl: i.checked })) S.on = i.checked; else i.checked = S.on; });
    l.appendChild(i); l.appendChild(doc.createTextNode(' On'));
    col.appendChild(l);
    const root = rootOf();
    if (root) {
      const l2 = el('label', 'appctl-proj');
      l2.appendChild(el('span', 'small muted', 'This project'));
      const sel = el('select', 'sel');
      [['', 'Same as above'], ['on', 'Always on'], ['off', 'Off']].forEach(([v, name]) => { const o = el('option', '', name); o.value = v; sel.appendChild(o); });
      sel.value = typeof S.per[root] === 'boolean' ? (S.per[root] ? 'on' : 'off') : '';
      sel.setAttribute('aria-label', 'Let Jade control the app in this project');
      sel.addEventListener('change', async () => {
        const next = { ...S.per };
        if (sel.value === '') delete next[root]; else next[root] = sel.value === 'on';
        if (await save({ appControlProjects: next })) S.per = next;
      });
      l2.appendChild(sel);
      col.appendChild(l2);
    }
    const log = el('button', 'btn btn-ghost btn-sm', 'Show recent actions'); log.type = 'button';
    const list = el('ul', 'appctl-audit'); list.hidden = true;
    log.addEventListener('click', async () => {
      list.hidden = !list.hidden;
      if (list.hidden) return;
      list.textContent = '';
      try {
        const r = await api.appctlAudit();
        const items = (r && r.ok ? r.value : r).items || [];
        if (!items.length) list.appendChild(el('li', 'muted small', 'Jade has not used the app yet.'));
        items.slice(0, 30).forEach((x) => list.appendChild(el('li', 'small', `${String(x.t).slice(11, 19)} ${x.status} ${x.name} ${x.args || ''}`.trim())));
      } catch (e) { list.appendChild(el('li', 'muted small', e.message)); }
    });
    col.appendChild(log);
    col.appendChild(list);
    wrap.appendChild(col);
    return wrap;
  }
  loadSettings();

  hub.appctl = {
    card, settingRow, handlers, highlight, stop, resume, state: B,
    /** A page that loads later registers its own action here (the main registry must list the same name: lib/appctl.js addAction). */
    register(name, fn) { if (typeof name === 'string' && typeof fn === 'function' && !handlers[name]) handlers[name] = fn; },
  };
}());
