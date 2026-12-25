/* Jade Desktop: app control, the part that does the work (docs/adr/0004-app-control.md). The main process has already validated the
   action and its arguments (src/lib/appctl.js) and decided it may run; this file performs it through the same functions the buttons use.
   Two layers:
     * handlers: one function per registered action, working through window.jadeApp (the page APIs) and window.jade (IPC);
     * the generic fallback: ui_tree reads the page as an accessible tree with element refs, and ui_click / ui_type / ui_select / ui_scroll /
       ui_key act on those refs. It only ever touches elements of Jade's own window, and it refuses the controls that are hard safety rails
       (the destructive-SQL confirm, red danger buttons, the permission-mode switch, password fields, this feature's own banner).
   Pure enough to unit test with a fake hub, a fake api and a fake document. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else root.jadeAppCtlCore = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const INTERACTIVE = 'button,[role=button],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=switch],[role=link],input,select,textarea,summary,a[data-page],[data-page]';
  const HEADINGS = 'h1,h2,h3,[role=heading]';
  const RAILS = 'dialog.db-confirm, .btn-danger, [data-access], .appctl-banner, [data-agent-block]';
  const SECRET_FIELD = 'input[type=password], [data-secret]';
  const DEFAULT_TREE = 150;
  const str = (v, n) => String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

  const same = (a, b) => str(a, 200).toLowerCase() === str(b, 200).toLowerCase();
  const find = (list, key, ...fields) => list.find((x) => fields.some((f) => x && x[f] === key)) || list.find((x) => fields.some((f) => x && same(x[f], key))) || null;

  // -- the accessible tree --------------------------------------------------------------------------------------------------
  function visible(e) {
    if (e.hidden) return false;
    if (e.closest && e.closest('[hidden],[aria-hidden="true"]')) return false;
    return !e.getClientRects || e.getClientRects().length > 0;
  }
  function roleOf(e) {
    const r = e.getAttribute && e.getAttribute('role');
    if (r) return r;
    const t = String(e.tagName || '').toLowerCase();
    if (t === 'input') return str(e.type || 'text', 20) === 'checkbox' ? 'checkbox' : (e.type === 'radio' ? 'radio' : 'textbox');
    return { button: 'button', select: 'combobox', textarea: 'textbox', summary: 'button', a: 'link' }[t] || 'button';
  }
  function nameOf(e) {
    const g = (k) => (e.getAttribute ? e.getAttribute(k) : '');
    return str(g('aria-label') || g('title') || e.textContent || g('placeholder') || g('name') || e.id, 80);
  }
  /** Rebuilds the ref table; returns { lines, refs: Map(ref -> element), truncated }. */
  function buildTree(doc, opts) {
    const o = opts || {};
    const max = Math.max(1, Math.min(o.max || DEFAULT_TREE, 400));
    const modal = doc.querySelector('dialog[open]');
    const scope = (o.scope && doc.querySelector(o.scope)) || modal || doc.body;
    const refs = new Map();
    const lines = [];
    let n = 0;
    let truncated = false;
    const items = Array.from(scope.querySelectorAll(HEADINGS + ',' + INTERACTIVE));
    for (const e of items) {
      if (!visible(e) || (e.closest && e.closest('.appctl-banner'))) continue;
      if (lines.length >= max) { truncated = true; break; }
      if (e.matches && e.matches(HEADINGS) && !e.matches(INTERACTIVE)) { const t = str(e.textContent, 100); if (t) lines.push(`${String(e.tagName).toLowerCase()} "${t}"`); continue; }
      n += 1;
      const ref = 'e' + n;
      refs.set(ref, e);
      const role = roleOf(e);
      const secret = e.matches && e.matches(SECRET_FIELD);
      const bits = [];
      if (e.disabled || (e.getAttribute && e.getAttribute('aria-disabled') === 'true')) bits.push('disabled');
      if (e.checked === true || (e.getAttribute && ['true', 'page'].includes(e.getAttribute('aria-checked') || e.getAttribute('aria-current') || e.getAttribute('aria-selected')))) bits.push('on');
      if (e.getAttribute && e.getAttribute('aria-expanded') === 'true') bits.push('expanded');
      if (e.matches && e.matches(RAILS)) bits.push('protected');
      let value = '';
      if (secret) value = e.value ? '[hidden]' : '';
      else if (['INPUT', 'TEXTAREA', 'SELECT'].includes(String(e.tagName).toUpperCase()) && role !== 'checkbox' && role !== 'radio') value = str(e.value, 100);
      lines.push(`${ref} ${role} "${nameOf(e)}"${value ? ` value="${value}"` : ''}${bits.length ? ' [' + bits.join(',') + ']' : ''}`);
    }
    return { lines, refs, truncated };
  }

  function setNative(e, value) {
    const proto = String(e.tagName).toUpperCase() === 'TEXTAREA' ? 'HTMLTextAreaElement' : (String(e.tagName).toUpperCase() === 'SELECT' ? 'HTMLSelectElement' : 'HTMLInputElement');
    const win = e.ownerDocument && e.ownerDocument.defaultView;
    const d = win && win[proto] && Object.getOwnPropertyDescriptor(win[proto].prototype, 'value');
    if (d && d.set) d.set.call(e, value); else e.value = value;
  }

  /** env: { hub, api, doc, highlight?(target), win? }. Returns { handlers, tree } where handlers[name](args) -> value. */
  function create(env) {
    const hub = env.hub;
    const api = env.api;
    const doc = env.doc;
    const hl = (t) => { try { if (env.highlight) env.highlight(t); } catch { /* cosmetic */ } };
    const need = (cond, msg) => { if (!cond) throw new Error(msg); };
    const call = async (name, p) => {
      need(api && typeof api[name] === 'function', 'This build does not have that feature.');
      const r = await api[name](p);
      if (!r || r.ok === false) throw new Error((r && r.error) || 'The request failed.');
      return r.value !== undefined ? r.value : r;
    };
    const stateRoot = () => { const s = hub.getState ? hub.getState() : {}; return (s && s.root) || ''; };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const go = (page, opts) => { need(hub.openPage && hub.openPage(page, opts) !== false, `The ${page} page is not available.`); };
    const dbHub = () => { need(hub.db && hub.db.state, 'The Database page is not available.'); return hub.db; };
    let refs = new Map();

    async function dbEnsurePage() { go('db'); const d = dbHub(); if (!d.state.loaded) await d.loadConns(); return d; }
    const resultOf = (S) => (S.out && S.out.results ? S.out.results : []).map((r) => ({
      sql: str(r.sql, 200), error: r.error || undefined, columns: (r.columns || []).map((c) => c.name || c), rowCount: r.rowCount === undefined ? (r.rows ? r.rows.length : 0) : r.rowCount, affected: r.affected === undefined ? undefined : r.affected, ms: r.ms,
    }));

    const handlers = {
      async app_state() {
        const s = hub.getState ? hub.getState() : {};
        const out = { page: hub.currentPage ? hub.currentPage() : 'chat', root: s.root || '', backend: s.backend || '', access: s.access || '', busy: !!s.busy, session: !!s.session };
        const d = hub.db && hub.db.state;
        if (out.page === 'db' && d) out.db = { connection: d.conn ? d.conn.name : '', kind: d.conn ? d.conn.kind : '', readOnly: !!(d.session && d.session.readOnly), table: d.table ? d.table.name : '', tables: (d.tables || []).length, lastResult: resultOf(d) };
        const h = doc.querySelector && doc.querySelector('#page-title, h1');
        if (h) out.title = str(h.textContent, 80);
        return out;
      },
      async open_page({ page, tab }) {
        if (page === 'themes') go('settings', { tab: 'appearance' });
        else if (page === 'settings') go('settings', tab ? { tab } : undefined);
        else go(page, tab ? { tab } : undefined);
        hl('.side-link[aria-current="page"]');
        return { page: hub.currentPage ? hub.currentPage() : page };
      },
      async back_to_chat() { need(hub.closePage, 'The chat is not available.'); hub.closePage(); return { page: 'chat' }; },
      async editor_open_file({ path, line }) {
        need(hub.editor && hub.editor.openFile, 'The editor is not available.');
        go('code');
        if (hub.editor.whenReady) await hub.editor.whenReady();
        await hub.editor.openFile(path, line ? { line, preview: false } : { preview: false });
        hl('.ed-tabs');
        return { opened: path, line: line || 1 };
      },
      async editor_show_diff({ path }) {
        need(hub.editor && hub.editor.openDiff, 'The editor is not available.');
        go('code');
        if (hub.editor.whenReady) await hub.editor.whenReady();
        await hub.editor.openDiff(path);
        return { diff: path };
      },
      async side_panel({ tab }) {
        const known = ['changes', 'team', 'context', 'files', 'agents', 'pr'].concat(hub.panelTabs ? hub.panelTabs().map((t) => t.id) : []);
        need(known.includes(tab) && hub.selectPanelTab, `The side panel has no tab "${tab}".`);
        hub.selectPanelTab(tab);
        hl('.panel');
        return { tab };
      },
      async preview_open({ url }) {
        need(hub.verify && hub.verify.openInPreview, 'Preview is not available.');
        hub.verify.openInPreview(url);
        hl('.panel');
        return { url };
      },
      async db_connections() {
        const d = await dbEnsurePage();
        hl('.db-card');
        return { connections: d.state.conns.map((c) => ({ id: c.id, name: c.name, kind: c.kind, tag: c.tag, readOnly: !!c.readOnly })), active: d.state.conn ? d.state.conn.name : '' };
      },
      async db_connect({ connection }) {
        const d = await dbEnsurePage();
        const c = find(d.state.conns, connection, 'id', 'name');
        need(c, `No connection called "${connection}". Use db_connections to list them.`);
        await d.connect(c);
        need(d.state.session, d.state.err || 'The connection did not open.');
        hl('.db-tree');
        return { connection: c.name, kind: c.kind, readOnly: !!d.state.session.readOnly, tables: d.state.tables.length };
      },
      async db_open_table({ table, schema }) {
        const d = dbHub();
        go('db');
        need(d.state.conn && d.state.session, 'Open a connection first (db_connect).');
        const t = d.state.tables.find((x) => x.name === table && (!schema || x.schema === schema)) || d.state.tables.find((x) => same(x.name, table) && (!schema || same(x.schema, schema)));
        need(t, `No table called "${table}" on this connection.`);
        await d.openTable(t);
        hl('.db-grid, .db-out');
        const S = d.state;
        return { table: t.name, columns: ((S.info && S.info.columns) || []).map((c) => c.name), rowsLoaded: S.editable ? S.editable.rows.length : 0 };
      },
      async db_run_query({ sql, connection }) {
        const d = await dbEnsurePage();
        if (connection && !(d.state.conn && same(d.state.conn.name, connection))) await handlers.db_connect({ connection });
        need(d.state.conn && d.state.session, 'Open a connection first (db_connect).');
        d.setText(sql);
        await sleep(150);
        await d.run('all', { sql });
        hl('.db-editor');
        const dlg = doc.querySelector && doc.querySelector('dialog.db-confirm[open]');
        if (dlg) return { waitingForUser: true, note: 'This statement changes or removes data. Jade Desktop shows its own confirmation to the user; the user decides there.' };
        return { results: resultOf(d.state) };
      },
      async db_results({ max_rows }) {
        const d = dbHub();
        const out = d.state.out;
        need(out && out.results && out.results.length, 'There is no result yet.');
        const r = out.results[out.results.length - 1];
        const names = (r.columns || []).map((c) => c.name || c);
        const rows = (r.rows || []).slice(0, max_rows || 20).map((row) => Object.fromEntries(names.map((n, i) => [n, row[i]])));
        hl('.db-out');
        return { sql: str(r.sql, 200), error: r.error || undefined, columns: names, rowCount: r.rowCount === undefined ? (r.rows || []).length : r.rowCount, rows };
      },
      async env_list() {
        need(hub.envs, 'Environments are not available.');
        go('envs');
        if (hub.envs.refresh) await hub.envs.refresh();
        return { environments: (hub.envs.S.rows || []).map((r) => ({ name: r.name, state: r.state, ports: r.ports || [], exists: r.exists !== false })) };
      },
      async env_logs({ project, lines }) {
        need(hub.envs, 'Environments are not available.');
        go('envs');
        const rows = hub.envs.S.rows || [];
        const row = project ? find(rows, project, 'name', 'root') : rows[0];
        need(row, project ? `No environment called "${project}".` : 'There are no environments.');
        const r = await call('envLogs', { root: row.root });
        const all = (r && r.lines) || [];
        return { name: row.name, lines: all.slice(-(lines || 100)).map((l) => (typeof l === 'string' ? l : (l && (l.text || l.line)) || '')) };
      },
      async env_start({ project }) { return envAct(project, 'up'); },
      async env_stop({ project }) { return envAct(project, 'stop'); },
      async nano_list() {
        need(hub.nano, 'Nano bots are not available.');
        go('nano');
        if (hub.nano.refresh) await hub.nano.refresh();
        const S = hub.nano.state;
        return { bots: (S.bots || []).map((b) => ({ id: b.id, name: b.name })), tasks: (S.tasks || []).slice(0, 30).map((t) => ({ id: t.id, bot: t.bot, status: t.status })) };
      },
      async nano_run({ bot, prompt }) {
        need(hub.nano, 'Nano bots are not available.');
        go('nano');
        const b = find(hub.nano.state.bots || [], bot, 'id', 'name');
        need(b, `No nano bot called "${bot}".`);
        const r = await call('nanoRun', { botId: b.id, prompt, root: stateRoot(), source: 'prompt', ref: '' });
        if (hub.nano.refresh) await hub.nano.refresh();
        hl('.nano-task, .nano-tasks');
        return { queued: true, task: r && r.task ? r.task.id : '' };
      },
      async nano_result({ task }) {
        need(hub.nano, 'Nano bots are not available.');
        const t = (hub.nano.state.tasks || []).find((x) => x.id === task);
        need(t, 'No task with that id. Use nano_list.');
        const keep = {};
        for (const k of ['id', 'bot', 'status', 'answer', 'result', 'text', 'output', 'error']) if (t[k] !== undefined) keep[k] = typeof t[k] === 'string' ? t[k].slice(0, 6000) : t[k];
        return keep;
      },
      async workspace_list() {
        need(hub.workspaces, 'Workspaces are not available.');
        go('workspaces');
        if (hub.workspaces.refresh) await hub.workspaces.refresh();
        return { workspaces: hub.workspaces.list().map((w) => ({ id: w.id, name: w.name, branch: w.branch, archived: !!w.archived })) };
      },
      async workspace_open({ workspace }) {
        need(hub.workspaces, 'Workspaces are not available.');
        const w = find(hub.workspaces.list(), workspace, 'id', 'name', 'branch');
        need(w, `No workspace called "${workspace}".`);
        await hub.workspaces.open(w.id);
        return { opened: w.name };
      },
      async workspace_create({ name }) {
        need(stateRoot(), 'Open a folder first.');
        const out = await call('workspaceCreate', { root: stateRoot(), name });
        go('workspaces');
        if (hub.workspaces && hub.workspaces.refresh) await hub.workspaces.refresh();
        return { name, branch: out && out.workspace ? out.workspace.branch : '' };
      },
      async api_list() {
        need(hub.api && hub.api.state, 'The API client is not available.');
        go('api');
        if (hub.api.load) await hub.api.load();
        const st = hub.api.state.st;
        need(st, 'The API client has no project loaded.');
        const row = (r) => ({ id: r.id || '', name: r.name || '', method: r.method, url: r.url || r.path || '' });
        return { endpoints: (st.endpoints || []).slice(0, 150).map(row), saved: (st.saved || []).slice(0, 50).map(row), environments: (st.envs || []).map((e) => e.name || e.id), activeEnv: st.activeEnv || '' };
      },
      async api_open({ endpoint }) {
        need(hub.api && hub.api.state, 'The API client is not available.');
        go('api');
        const st = hub.api.state.st;
        need(st, 'The API client has no project loaded.');
        const all = (st.saved || []).concat(st.endpoints || []);
        const label = (r) => `${r.method} ${r.url || r.path || ''}`;
        const r = all.find((x) => x.id && x.id === endpoint) || all.find((x) => same(label(x), endpoint) || same(x.name, endpoint));
        need(r, `No endpoint "${endpoint}". Use api_list.`);
        hub.api.open(r);
        hl('.api-req, .api-main');
        return { method: r.method, url: r.url || r.path || '' };
      },
      async api_fill({ method, url, body, body_type: bodyType, header_name: hn, header_value: hv }) {
        need(hub.api && hub.api.state, 'The API client is not available.');
        go('api');
        const req = hub.api.state.req;
        if (method) req.method = method;
        if (url !== undefined) req.url = url;
        if (body !== undefined || bodyType) { req.body = req.body || {}; req.body.type = bodyType || (req.body.type && req.body.type !== 'none' ? req.body.type : 'json'); if (body !== undefined) req.body.text = body; }
        if (hn) { req.headers = req.headers || []; const h = req.headers.find((x) => same(x.key, hn)); if (h) { h.value = hv || ''; h.enabled = true; } else req.headers.push({ key: hn, value: hv || '', enabled: true }); }
        hub.api.paint();
        hl('.api-req, .api-main');
        return { method: req.method, url: req.url, bodyType: req.body ? req.body.type : 'none' };
      },
      async api_send({ method }) {
        need(hub.api && hub.api.state, 'The API client is not available.');
        go('api');
        const S = hub.api.state;
        need(S.req.method === method, `The request on screen is ${S.req.method}, not ${method}. Fill it again with api_fill.`);
        need(S.req.url, 'The request has no URL.');
        await hub.api.send();
        hl('.api-res, .api-main');
        return apiResponse(S, 1500);
      },
      async api_response({ max_chars: max }) {
        need(hub.api && hub.api.state, 'The API client is not available.');
        return apiResponse(hub.api.state, max || 4000);
      },
      async palette_list({ query }) {
        need(hub.palette, 'The command palette is not available.');
        const q = str(query, 120).toLowerCase();
        return { commands: hub.palette.list().filter((a) => !q || String(a.label).toLowerCase().includes(q) || String(a.group).toLowerCase().includes(q)).slice(0, 150).map((a) => ({ label: a.label, group: a.group, hint: a.hint || '' })) };
      },
      async palette_run({ label }) {
        need(hub.palette, 'The command palette is not available.');
        const all = hub.palette.list();
        const hits = all.filter((a) => same(a.label, label));
        need(hits.length >= 1, 'No command with that label. Use palette_list.'); // the same label twice is the same command from two sources
        need(!/^permission mode/i.test(hits[0].label), 'Jade cannot change the permission mode itself. Only the user can.');
        await hits[0].run();
        return { ran: hits[0].label };
      },
      async ui_tree({ scope, max }) {
        const t = buildTree(doc, { scope, max });
        refs = t.refs;
        return { page: hub.currentPage ? hub.currentPage() : '', tree: t.lines.join('\n'), truncated: t.truncated, note: 'Use the eN refs with ui_click, ui_type, ui_select, ui_scroll and ui_key. Refs are valid until the next ui_tree.' };
      },
      async ui_click({ ref }) { const e = target(ref); guard(e); hl(e); e.click(); await sleep(80); return { clicked: ref, name: nameOf(e) }; },
      async ui_type({ ref, text, submit }) {
        const e = target(ref);
        guard(e);
        need(!(e.matches && e.matches(SECRET_FIELD)), 'Jade does not type into password or secret fields. Ask the user to type it.');
        need(['INPUT', 'TEXTAREA'].includes(String(e.tagName).toUpperCase()) || e.isContentEditable, 'That element is not a text field.');
        hl(e);
        if (e.focus) e.focus();
        setNative(e, text);
        e.dispatchEvent(new (env.win || globalThis).Event('input', { bubbles: true }));
        e.dispatchEvent(new (env.win || globalThis).Event('change', { bubbles: true }));
        if (submit) key(e, 'Enter');
        return { typed: ref, length: text.length };
      },
      async ui_select({ ref, value }) {
        const e = target(ref);
        guard(e);
        hl(e);
        const tag = String(e.tagName).toUpperCase();
        if (tag === 'SELECT') {
          const o = Array.from(e.options || []).find((x) => x.value === value || same(x.textContent, value));
          need(o, 'That option is not in the list.');
          setNative(e, o.value);
          e.dispatchEvent(new (env.win || globalThis).Event('change', { bubbles: true }));
          return { selected: o.value };
        }
        if (tag === 'INPUT' && (e.type === 'checkbox' || e.type === 'radio')) {
          const want = value === undefined || value === '' ? !e.checked : value === 'true';
          if (e.checked !== want) e.click();
          return { checked: e.checked };
        }
        e.click();
        return { clicked: ref };
      },
      async ui_scroll({ ref, dy }) {
        const e = ref ? target(ref) : (doc.scrollingElement || doc.documentElement);
        e.scrollTop = (e.scrollTop || 0) + (dy === undefined ? 400 : dy);
        return { scrollTop: e.scrollTop };
      },
      async ui_key({ key: k, ref }) {
        const e = ref ? target(ref) : (doc.activeElement || doc.body);
        if (ref) guard(e);
        key(e, k);
        return { pressed: k };
      },
    };

    function apiResponse(S, max) {
      const r = S.res;
      need(r, 'There is no response yet.');
      return { status: r.status || 0, statusText: r.statusText || '', ms: r.ms || 0, error: r.error || undefined, truncated: !!r.truncated, body: String(r.body || '').slice(0, max) };
    }
    async function envAct(project, action) {
      need(hub.envs, 'Environments are not available.');
      go('envs');
      const row = find(hub.envs.S.rows || [], project, 'name', 'root');
      need(row, `No environment called "${project}".`);
      await call('envAction', { root: row.root, action });
      if (hub.envs.refresh) await hub.envs.refresh();
      return { name: row.name, action };
    }
    function target(ref) {
      const e = refs.get(ref);
      need(e, 'Unknown element ref. Call ui_tree first and use a ref from the latest result.');
      need(e.isConnected !== false && visible(e), 'That element is no longer on the page. Call ui_tree again.');
      return e;
    }
    function guard(e) {
      need(!(e.matches && e.matches(RAILS)) && !(e.closest && e.closest(RAILS)), 'That control is a safety rail (a destructive-action confirmation, a danger button or the permission mode). Only the user can use it.');
      need(!(e.disabled), 'That element is disabled.');
      const a = e.closest && e.closest('a[href]');
      need(!a || !/^(https?:|file:|mailto:)/i.test(a.getAttribute('href') || ''), 'Links that leave the app are not followed.');
    }
    function key(e, combo) {
      const parts = String(combo).split('+').map((p) => p.trim()).filter(Boolean);
      const k = parts.pop() || '';
      const mods = parts.map((p) => p.toLowerCase());
      const KE = (env.win || globalThis).KeyboardEvent;
      const init = { key: k, bubbles: true, cancelable: true, ctrlKey: mods.includes('ctrl') || mods.includes('control'), metaKey: mods.includes('meta') || mods.includes('cmd'), shiftKey: mods.includes('shift'), altKey: mods.includes('alt') };
      e.dispatchEvent(new KE('keydown', init));
      e.dispatchEvent(new KE('keyup', init));
    }

    return { handlers, buildTree: (o) => buildTree(doc, o) };
  }

  return { create, buildTree, INTERACTIVE, HEADINGS, RAILS, SECRET_FIELD };
}));
