/* Jade Desktop: the Database page. Connections per project, a schema tree, a SQL editor (the same Monaco frame the Code page uses), a
   virtualized results grid, staged data edits with a SQL preview, and "Ask Jade". The main process owns the drivers, the passwords and
   every safety check (src/db.js); this page only draws and sends small requests. Passwords are typed into a write-only box and never
   come back. Every node is built with textContent, never HTML. */
(function () {
  'use strict';
  const core = window.jadeDb;
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!core || !api) return;
  const doc = document;
  const FRAME_URL = 'jade-editor://app/editor/host.html';
  const FRAME_ORIGIN = 'jade-editor://app';
  const PAGE = 200;
  const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const toast = (t) => { if (hub.toast) hub.toast(t); };
  const rootOf = () => { const s = hub.getState ? hub.getState() : {}; return (s && s.root) || ''; };
  const onPage = () => !!(hub.currentPage && hub.currentPage() === 'db');

  async function call(name, p) {
    const r = await api[name](p);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const S = {
    root: '', conns: [], kinds: core.KIND_LABEL, encryption: true, ports: {}, hints: [], view: 'list', conn: null, session: null, tables: [], filter: '', open: new Set(),
    table: null, info: null, tab: 'results', out: null, active: 0, sort: { idx: -1, dir: '' }, running: false, pending: core.newPending(), editable: null, preview: null,
    history: [], saved: [], plan: null, texts: {}, frame: null, ready: false, outbox: [], waiters: new Map(), rid: 0, msg: '', err: '', demo: null, loaded: false,
  };
  let body = null;
  let gridApi = null;

  // -- the SQL editor frame (the Code page's Monaco frame, in SQL mode) ---------------------------------------------------------------
  const modelPath = () => `query/${(S.conn && S.conn.id) || 'scratch'}.sql`;
  function postFrame(m) { if (S.ready && S.frame && S.frame.contentWindow) S.frame.contentWindow.postMessage(m, FRAME_ORIGIN); else S.outbox.push(m); }
  function ask(m) {
    return new Promise((resolve) => {
      S.rid += 1;
      const rid = S.rid;
      const t = setTimeout(() => { S.waiters.delete(rid); resolve(null); }, 6000);
      S.waiters.set(rid, (v) => { clearTimeout(t); resolve(v); });
      postFrame({ ...m, rid });
    });
  }
  function pushTheme() {
    const th = hub.themes && hub.themes.monaco && hub.themes.monaco();
    if (th) postFrame({ t: 'theme', monaco: th.data, vars: th.vars });
  }
  function openModel() {
    const path = modelPath();
    const have = S.texts[path] !== undefined ? S.texts[path] : '-- Ctrl+Enter runs the statement at the cursor, Ctrl+Shift+Enter runs everything.\n';
    postFrame({ t: 'open', path, value: have, eol: 'lf' });
    postFrame({ t: 'settings', settings: { fontSize: 13, wordWrap: 'off', tabSize: 2, minimap: false } });
  }
  window.addEventListener('message', (ev) => {
    if (!S.frame || ev.source !== S.frame.contentWindow || ev.origin !== FRAME_ORIGIN) return;
    const m = ev.data;
    if (!m || typeof m !== 'object') return;
    if (m.t === 'ready') { S.ready = true; S.outbox.splice(0).forEach((x) => S.frame.contentWindow.postMessage(x, FRAME_ORIGIN)); pushTheme(); openModel(); }
    else if (m.t === 'text' && typeof m.path === 'string') S.texts[m.path] = String(m.value || '');
    else if (m.t === 'selection') { const w = S.waiters.get(m.rid); if (w) { S.waiters.delete(m.rid); w(m); } }
    else if (m.t === 'sql' && onPage()) { if (m.name === 'run') run('cursor'); else if (m.name === 'runAll') run('all'); }
    else if (m.t === 'save' && onPage()) saveQueryDialog();
  });
  window.addEventListener('jade-theme', pushTheme);
  function makeFrame() {
    S.ready = false;
    S.outbox = [];
    const f = el('iframe', 'db-frame');
    f.title = 'SQL editor';
    f.setAttribute('referrerpolicy', 'no-referrer');
    f.src = FRAME_URL;
    S.frame = f;
    return f;
  }
  function setText(text) {
    S.texts[modelPath()] = text;
    postFrame({ t: 'reload', path: modelPath(), value: text });
  }

  // -- loading -----------------------------------------------------------------------------------------------------------------------
  async function loadConns() {
    if (S.demo) return;
    S.root = rootOf();
    if (!S.root) { S.err = 'Open a project first: connections belong to a project.'; return; }
    try {
      const r = await call('dbList', { root: S.root });
      S.conns = r.conns || [];
      S.encryption = r.encryption !== false;
      S.ports = r.ports || {};
      S.err = '';
      S.loaded = true;
      hintsLoad();
    } catch (e) { S.err = e.message; }
  }
  async function hintsLoad() {
    try { const r = await call('dbHints', { root: S.root }); S.hints = Array.isArray(r.hints) ? r.hints : (Array.isArray(r) ? r : []); } catch { S.hints = []; }
    if (onPage() && S.view === 'list') paint();
  }
  async function act(fn, ok) {
    try { const r = await fn(); if (ok) toast(ok); return r; } catch (e) { toast(e.message); return null; }
  }

  async function connect(c) {
    S.conn = c;
    S.table = null; S.info = null; S.out = null; S.pending = core.newPending(); S.editable = null; S.plan = null; S.tab = 'results'; S.tables = [];
    S.view = 'work';
    S.msg = 'Connecting\u2026';
    paint();
    try {
      S.session = await call('dbOpen', { root: S.root, id: c.id });
      await loadSchema();
      S.msg = '';
      const [h, sv] = await Promise.all([call('dbHistory', { root: S.root, id: c.id }), call('dbSaved', { root: S.root })]);
      S.history = h.items || [];
      S.saved = sv.items || [];
    } catch (e) { S.msg = ''; S.err = e.message; S.session = null; }
    paint();
  }
  async function loadSchema() {
    const r = await call('dbSchema', { root: S.root, id: S.conn.id });
    S.tables = r.tables || [];
    S.open = new Set(core.tree(S.tables, '').slice(0, 3).map((g) => g.schema));
  }

  // -- connection list and form --------------------------------------------------------------------------------------------------------
  function btn(text, cls, fn, label) {
    const b = el('button', 'btn ' + (cls || 'btn-ghost'), text);
    b.type = 'button';
    if (label) b.setAttribute('aria-label', label);
    b.addEventListener('click', fn);
    return b;
  }
  function chip(text, cls) { return el('span', 'db-chip' + (cls ? ' ' + cls : ''), text); }
  function dialog(title, lead, cls) {
    const dlg = el('dialog', 'db-dialog' + (cls ? ' ' + cls : ''));
    const f = el('form'); f.method = 'dialog';
    f.appendChild(el('h2', 'db-dtitle', title));
    if (lead) f.appendChild(el('p', 'muted small', lead));
    dlg.appendChild(f);
    doc.body.appendChild(dlg);
    dlg.addEventListener('close', () => dlg.remove());
    return { dlg, f };
  }
  function field(label, node, hint) {
    const l = el('label', 'db-field');
    l.appendChild(el('span', 'db-flabel', label));
    l.appendChild(node);
    if (hint) l.appendChild(el('span', 'muted small', hint));
    return l;
  }
  function input(value, ph, type) {
    const i = el('input', 'db-input');
    i.type = type || 'text';
    i.value = value === undefined || value === null ? '' : String(value);
    if (ph) i.placeholder = ph;
    i.autocomplete = 'off';
    i.spellcheck = false;
    return i;
  }
  function select(options, value) {
    const s = el('select', 'db-input');
    options.forEach(([v, label]) => { const o = el('option', '', label); o.value = v; if (v === value) o.selected = true; s.appendChild(o); });
    return s;
  }

  function connDialog(c, prefill) {
    const base = c || prefill || { kind: 'postgres', name: '', tag: 'dev', ssl: 'disable' };
    const { dlg, f } = dialog(c ? 'Edit connection' : 'New connection', 'Saved for this project. The password goes to the encrypted secret store of this computer, never to a file in the project.');
    const kind = select(Object.keys(S.kinds).map((k) => [k, S.kinds[k]]), base.kind);
    const name = input(base.name, 'For example: orders (local)');
    const host = input(base.host, 'localhost');
    const port = input(base.port, '');
    const dbn = input(base.database, 'Database name');
    const user = input(base.user, 'User');
    const pw = input('', c && c.hasPassword ? 'Stored. Type to replace.' : 'Password', 'password');
    pw.autocomplete = 'new-password';
    const file = input(base.file, 'Path to the .db / .sqlite file');
    const ssl = select([['disable', 'Off'], ['require', 'On (encrypt)'], ['verify', 'On (verify certificate)']], base.ssl || 'disable');
    const ssh = input(base.ssh, 'SSH host alias (optional)');
    const tag = select([['', 'No tag'], ['dev', 'dev'], ['test', 'test'], ['uat', 'uat'], ['prod', 'prod']], base.tag || '');
    const ro = el('input'); ro.type = 'checkbox'; ro.checked = typeof base.readOnly === 'boolean' ? base.readOnly : core.defaultReadOnly(base.tag);
    const timeout = input(base.timeoutSec || 30, '30');
    const net = el('div', 'db-fields');
    [field('Host', host), field('Port', port), field('Database', dbn), field('User', user), field('Password', pw, S.encryption ? 'Write only: it is never shown again.' : 'Secure storage is not available here, so passwords cannot be saved.'),
      field('SSL', ssl), field('SSH tunnel', ssh, 'An alias from your SSH config. The tunnel opens when you connect.')].forEach((n) => net.appendChild(n));
    const lite = el('div', 'db-fields'); lite.appendChild(field('SQLite file', file));
    const sync = () => {
      const sq = kind.value === 'sqlite';
      net.hidden = sq; lite.hidden = !sq;
      if (!c && !port.value) port.placeholder = String(S.ports[kind.value] || '');
    };
    kind.addEventListener('change', sync);
    tag.addEventListener('change', () => { if (!c) ro.checked = core.defaultReadOnly(tag.value); });
    const top = el('div', 'db-fields');
    top.appendChild(field('Type', kind)); top.appendChild(field('Name', name)); top.appendChild(field('Tag', tag, 'prod and uat start read-only.'));
    f.appendChild(top); f.appendChild(net); f.appendChild(lite);
    const rl = el('label', 'db-check'); rl.appendChild(ro); rl.appendChild(el('span', '', 'Read-only: block everything except reading'));
    f.appendChild(rl);
    f.appendChild(field('Statement timeout (seconds)', timeout));
    const out = el('p', 'db-test muted small'); out.setAttribute('role', 'status');
    f.appendChild(out);
    const payload = () => {
      const o = { kind: kind.value, name: name.value.trim(), tag: tag.value, readOnly: ro.checked };
      if (c) o.id = c.id;
      if (o.kind === 'sqlite') o.file = file.value.trim();
      else Object.assign(o, { host: host.value.trim(), port: port.value ? Number(port.value) : undefined, database: dbn.value.trim(), user: user.value.trim(), ssl: ssl.value, ssh: ssh.value.trim() });
      if (timeout.value) o.timeoutSec = Number(timeout.value);
      return o;
    };
    const row = el('div', 'db-actions');
    row.appendChild(btn('Test connection', 'btn-ghost', async () => {
      out.textContent = 'Testing\u2026';
      try {
        const r = await call('dbTest', { root: S.root, conn: payload(), ...(pw.value ? { password: pw.value } : {}) });
        out.textContent = `Connected in ${core.duration(r.ms)}.`;
      } catch (e) { out.textContent = e.message; }
    }));
    row.appendChild(el('span', 'db-grow'));
    row.appendChild(btn('Cancel', 'btn-ghost', () => dlg.close()));
    row.appendChild(btn('Save', 'btn-primary', async () => {
      const r = await act(() => call('dbSave', { root: S.root, conn: payload(), ...(pw.value ? { password: pw.value } : {}) }), 'Connection saved.');
      if (!r) return;
      dlg.close();
      await loadConns();
      paint();
    }));
    f.appendChild(row);
    sync();
    dlg.showModal();
    name.focus();
  }

  function hintToConn(h) {
    return { kind: h.kind, name: h.label || h.database || h.kind, host: h.host || '', port: h.port || undefined, database: h.database || '', user: h.user || '', file: h.file || '', tag: 'dev', ssl: 'disable' };
  }

  function listView() {
    const wrap = el('div', 'db-list');
    const head = el('div', 'db-sec-head');
    head.appendChild(el('h2', 'db-h2', 'Connections'));
    head.appendChild(btn('New connection', 'btn-primary', () => connDialog(null)));
    wrap.appendChild(head);
    if (!S.conns.length) wrap.appendChild(el('p', 'muted', 'No connection in this project yet. Add one, or start from a hint found in the project below.'));
    const grid = el('div', 'db-cards');
    S.conns.forEach((c) => {
      const card = el('div', 'db-card');
      const top = el('div', 'db-card-top');
      top.appendChild(el('strong', 'db-card-name', c.name));
      if (c.tag) top.appendChild(chip(c.tag, 'db-tag-' + c.tag));
      if (c.readOnly) top.appendChild(chip('read-only', 'db-ro'));
      card.appendChild(top);
      card.appendChild(el('p', 'db-card-meta', `${S.kinds[c.kind] || c.kind} \u00b7 ${c.kind === 'sqlite' ? c.file : `${c.host}:${c.port}${c.database ? '/' + c.database : ''}`}`));
      const meta = [c.ssl && c.ssl !== 'disable' ? 'SSL' : '', c.ssh ? 'SSH ' + c.ssh : '', c.kind !== 'sqlite' ? (c.hasPassword ? 'password stored' : 'no password') : ''].filter(Boolean);
      if (meta.length) card.appendChild(el('p', 'db-card-meta muted', meta.join(' \u00b7 ')));
      const acts = el('div', 'db-actions');
      acts.appendChild(btn('Open', 'btn-primary', () => connect(c), 'Open ' + c.name));
      acts.appendChild(btn('Edit', 'btn-ghost', () => connDialog(c), 'Edit ' + c.name));
      acts.appendChild(btn('Delete', 'btn-ghost', () => confirmDelete(c), 'Delete ' + c.name));
      card.appendChild(acts);
      grid.appendChild(card);
    });
    wrap.appendChild(grid);
    const hints = S.hints.filter((h) => !S.conns.some((c) => c.kind === h.kind && (c.file || '') === (h.file || '') && (c.host || '') === (h.host || '') && (c.database || '') === (h.database || '')));
    if (hints.length) {
      wrap.appendChild(el('h2', 'db-h2', 'Found in this project'));
      wrap.appendChild(el('p', 'muted small', 'Read from docker-compose, application.yml, .env.example and SQLite files. Real .env files are never read, so you type the password yourself.'));
      const ul = el('ul', 'db-hints');
      hints.slice(0, 12).forEach((h) => {
        const li = el('li', 'db-hint');
        li.appendChild(el('span', 'db-hint-main', `${S.kinds[h.kind] || h.kind} \u00b7 ${h.file || `${h.host || '?'}:${h.port || '?'}/${h.database || ''}`}`));
        li.appendChild(el('span', 'muted small', h.source || ''));
        li.appendChild(btn('Use', 'btn-ghost', () => connDialog(null, hintToConn(h)), 'Use this hint'));
        ul.appendChild(li);
      });
      wrap.appendChild(ul);
    }
    return wrap;
  }
  function confirmDelete(c) {
    const { dlg, f } = dialog('Delete connection?', `"${c.name}" and its stored password are removed from this computer. The database itself is not touched.`);
    const row = el('div', 'db-actions');
    row.appendChild(el('span', 'db-grow'));
    row.appendChild(btn('Cancel', 'btn-ghost', () => dlg.close()));
    row.appendChild(btn('Delete', 'btn-danger', async () => { await act(() => call('dbDelete', { root: S.root, id: c.id }), 'Connection deleted.'); dlg.close(); await loadConns(); paint(); }));
    f.appendChild(row);
    dlg.showModal();
  }

  // -- the working view --------------------------------------------------------------------------------------------------------------
  function workView() {
    const wrap = el('div', 'db-work');
    wrap.appendChild(explorer());
    const main = el('div', 'db-main');
    main.appendChild(editorBox());
    main.appendChild(outBox());
    wrap.appendChild(main);
    return wrap;
  }

  function explorer() {
    const box = el('aside', 'db-side');
    box.setAttribute('aria-label', 'Schema explorer');
    const q = input(S.filter, 'Search tables\u2026');
    q.setAttribute('aria-label', 'Search tables');
    q.addEventListener('input', () => { S.filter = q.value; paintTree(treeBox); });
    box.appendChild(q);
    const treeBox = el('div', 'db-tree');
    treeBox.setAttribute('role', 'tree');
    box.appendChild(treeBox);
    paintTree(treeBox);
    return box;
  }
  function paintTree(box) {
    box.textContent = '';
    const groups = core.tree(S.tables, S.filter);
    if (!groups.length) { box.appendChild(el('p', 'muted small db-pad', S.tables.length ? 'No table matches.' : 'This database has no tables.')); return; }
    groups.forEach((g) => {
      const open = S.filter ? true : S.open.has(g.schema);
      const gh = el('button', 'db-tree-group', `${open ? '\u25be' : '\u25b8'} ${g.schema || '(default)'}  (${g.items.length})`);
      gh.type = 'button'; gh.setAttribute('aria-expanded', String(open));
      gh.addEventListener('click', () => { if (S.open.has(g.schema)) S.open.delete(g.schema); else S.open.add(g.schema); paintTree(box); });
      box.appendChild(gh);
      if (!open) return;
      g.items.forEach((t) => {
        const b = el('button', 'db-tree-item' + (S.table && S.table.name === t.name && S.table.schema === t.schema ? ' db-sel' : ''), t.name);
        b.type = 'button'; b.setAttribute('role', 'treeitem');
        b.title = `${t.type === 'view' ? 'View' : 'Table'} ${t.schema ? t.schema + '.' : ''}${t.name}`;
        if (t.type === 'view') b.prepend(el('span', 'db-view-mark', 'v '));
        b.addEventListener('click', () => openTable(t));
        box.appendChild(b);
      });
    });
  }

  async function openTable(t) {
    if (core.countPending(S.pending) && !(S.table && S.table.name === t.name && S.table.schema === t.schema)) { toast('Apply or discard the pending changes first.'); return; }
    S.table = t; S.pending = core.newPending(); S.preview = null;
    try {
      S.info = await call('dbTable', { root: S.root, id: S.conn.id, schema: t.schema, table: t.name });
      await loadTableData(0);
      S.tab = 'data';
    } catch (e) { toast(e.message); }
    paint();
  }
  async function loadTableData(offset) {
    const t = S.table;
    const r = await call('dbRun', { root: S.root, id: S.conn.id, sql: core.selectAll(S.conn.kind, t), page: { limit: PAGE, offset }, autoLimit: 0 });
    const item = (r.results || [])[0];
    if (!item || item.error) throw new Error(item ? item.error : 'No data.');
    const pk = (S.info.columns || []).filter((c) => c.pk).map((c) => c.name);
    if (offset === 0 || !S.editable) S.editable = { columns: item.columns, rows: item.rows, pk, resultId: item.resultId, offset: 0, more: item.more, ms: item.ms };
    else { S.editable.rows = S.editable.rows.concat(item.rows); S.editable.more = item.more; S.editable.offset = offset; S.editable.resultId = item.resultId; }
    S.sort = { idx: -1, dir: '' };
  }

  function editorBox() {
    const box = el('section', 'db-editor');
    const bar = el('div', 'db-bar');
    const rb = btn('Run', 'btn-primary', () => run('cursor'), 'Run the selection or the statement at the cursor (Ctrl+Enter)');
    rb.disabled = S.running;
    bar.appendChild(rb);
    bar.appendChild(btn('Run all', 'btn-ghost', () => run('all'), 'Run the whole script (Ctrl+Shift+Enter)'));
    bar.appendChild(btn('Explain', 'btn-ghost', explain, 'Show the execution plan'));
    const cancel = btn('Cancel', 'btn-ghost', cancelRun); cancel.hidden = !S.running;
    bar.appendChild(cancel);
    bar.appendChild(el('span', 'db-grow'));
    bar.appendChild(btn('Ask Jade', 'btn-ghost', () => askDialog(), 'Write, explain or optimize SQL with Jade'));
    bar.appendChild(btn('Save query', 'btn-ghost', saveQueryDialog));
    box.appendChild(bar);
    const slot = el('div', 'db-frame-slot');
    slot.appendChild(makeFrame());
    box.appendChild(slot);
    return box;
  }

  async function sqlToRun(mode) {
    const sel = await ask({ t: 'selection', path: modelPath() });
    if (!sel) return '';
    if (mode === 'all') return sel.selected || sel.all;
    return sel.selected || core.statementAt(sel.all, sel.offset);
  }
  async function run(mode, opts) {
    if (S.running || !S.conn) return;
    const sql = opts && opts.sql ? opts.sql : await sqlToRun(mode);
    if (!sql || !sql.trim()) { toast('Write a statement first.'); return; }
    S.running = true; S.msg = 'Running\u2026'; S.tab = 'results'; paintOut();
    try {
      const r = await call('dbRun', { root: S.root, id: S.conn.id, sql, ...(opts && opts.token ? { token: opts.token } : {}), ...(opts && opts.unlimited ? { autoLimit: 0 } : {}) });
      S.running = false; S.msg = '';
      if (r.needsConfirm) { S.lastSql = sql; confirmDialog(sql, r); paint(); return; }
      S.out = { results: r.results || [], sql, unlimited: !!(opts && opts.unlimited) };
      S.active = 0; S.sort = { idx: -1, dir: '' };
      const last = S.out.results[S.out.results.length - 1];
      if (last && !last.error && (!last.columns || !last.columns.length)) S.msg = `${last.affected === null || last.affected === undefined ? 'Done' : last.affected + ' row(s) affected'} in ${core.duration(last.ms || 0)}.`;
      refreshHistory();
      if (last && !last.error && /^\s*(create|drop|alter)\b/i.test(sql)) loadSchema().then(() => { if (onPage()) paint(); });
    } catch (e) { S.running = false; S.msg = ''; S.out = { results: [{ sql, error: e.message }], sql }; S.active = 0; }
    paint();
  }
  async function refreshHistory() { try { S.history = (await call('dbHistory', { root: S.root, id: S.conn.id })).items || []; } catch { /* the list stays as it was */ } }
  async function cancelRun() { await act(() => call('dbCancel', { root: S.root, id: S.conn.id })); }
  async function explain() {
    const sql = await sqlToRun('cursor');
    if (!sql) { toast('Write a statement first.'); return; }
    S.running = true; S.msg = 'Planning\u2026'; paintOut();
    try { S.plan = await call('dbExplain', { root: S.root, id: S.conn.id, sql }); S.tab = 'plan'; } catch (e) { toast(e.message); }
    S.running = false; S.msg = '';
    paint();
  }

  function confirmDialog(sql, r) {
    const { dlg, f } = dialog('This changes or removes data', 'Review it before it runs. This cannot be undone from here' + (S.session && S.session.readOnly ? '.' : ', unless you have a backup.'), 'db-confirm');
    const ul = el('ul', 'db-risks');
    (r.items || []).forEach((it) => {
      const li = el('li', 'db-risk');
      li.appendChild(el('code', 'db-code', it.statement.length > 300 ? it.statement.slice(0, 300) + '\u2026' : it.statement));
      li.appendChild(el('span', 'db-risk-why', (it.reasons || []).join('; ')));
      ul.appendChild(li);
    });
    f.appendChild(ul);
    const row = el('div', 'db-actions');
    row.appendChild(el('span', 'db-grow'));
    row.appendChild(btn('Cancel', 'btn-ghost', () => dlg.close()));
    row.appendChild(btn('Run anyway', 'btn-danger', () => { dlg.close(); run('cursor', { sql, token: r.token }); }));
    f.appendChild(row);
    dlg.showModal();
    row.querySelector('.btn-ghost').focus(); // the safe choice has the focus
  }

  // -- results -----------------------------------------------------------------------------------------------------------------------
  function outBox() {
    const box = el('section', 'db-out');
    box.setAttribute('aria-label', 'Results');
    const tabs = el('div', 'db-tabs'); tabs.setAttribute('role', 'tablist');
    const n = core.countPending(S.pending);
    [['results', 'Results'], ['data', S.table ? 'Table: ' + S.table.name : 'Table'], ['structure', 'Structure'], ['pending', n ? `Pending changes (${n})` : 'Pending changes'], ['plan', 'Plan'], ['history', 'History'], ['saved', 'Saved queries']].forEach(([id, label]) => {
      if ((id === 'data' || id === 'structure') && !S.table) return;
      const b = el('button', 'db-tab' + (S.tab === id ? ' db-on' : ''), label);
      b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(S.tab === id));
      b.addEventListener('click', () => { S.tab = id; if (id === 'pending') loadPreview(); paintOut(); });
      tabs.appendChild(b);
    });
    box.appendChild(tabs);
    const content = el('div', 'db-out-body');
    box.appendChild(content);
    box.dataset.slot = 'out';
    fillOut(content);
    return box;
  }
  function paintOut() {
    const cur = body && body.querySelector('[data-slot="out"]');
    if (!cur) return;
    const fresh = outBox();
    cur.replaceWith(fresh);
  }
  function fillOut(c) {
    gridApi = null;
    if (S.msg && !(S.out && S.tab === 'results' && S.out.results.length && !S.running)) c.appendChild(el('p', 'db-status muted', S.msg));
    if (S.tab === 'results') resultsPane(c);
    else if (S.tab === 'data') dataPane(c);
    else if (S.tab === 'structure') structurePane(c);
    else if (S.tab === 'pending') pendingPane(c);
    else if (S.tab === 'plan') planPane(c);
    else if (S.tab === 'history') historyPane(c);
    else savedPane(c);
  }

  function statusLine(parts) { const p = el('p', 'db-foot muted small', parts.filter(Boolean).join(' \u00b7 ')); p.setAttribute('role', 'status'); return p; }

  function resultsPane(c) {
    if (!S.out) { if (!S.msg) c.appendChild(el('p', 'muted db-pad', 'Run a query to see rows here. A SELECT without LIMIT shows the first 200 rows.')); return; }
    const list = S.out.results;
    if (list.length > 1) {
      const strip = el('div', 'db-strip');
      list.forEach((r, i) => { const b = el('button', 'db-chip db-pick' + (i === S.active ? ' db-on' : '') + (r.error ? ' db-bad' : ''), `${i + 1}. ${(r.sql || '').replace(/\s+/g, ' ').slice(0, 28)}`); b.type = 'button'; b.addEventListener('click', () => { S.active = i; S.sort = { idx: -1, dir: '' }; paintOut(); }); strip.appendChild(b); });
      c.appendChild(strip);
    }
    const r = list[Math.min(S.active, list.length - 1)];
    if (r.error) { const e = el('p', 'db-error', r.error); e.setAttribute('role', 'alert'); c.appendChild(e); return; }
    if (!r.columns || !r.columns.length) { c.appendChild(el('p', 'db-pad', r.affected === null || r.affected === undefined ? 'Done.' : `${r.affected} row(s) affected.`)); c.appendChild(statusLine([core.duration(r.ms || 0)])); return; }
    const tools = el('div', 'db-bar db-bar-tight');
    tools.appendChild(btn('Copy all', 'btn-ghost', () => copy(core.toTsv(r.columns.map((x) => x.name), core.sortRows(r.rows, S.sort.idx, S.sort.dir)), 'Rows copied.')));
    [['csv', 'CSV'], ['json', 'JSON'], ['xlsx', 'XLSX']].forEach(([f, label]) => tools.appendChild(btn('Export ' + label, 'btn-ghost', () => exportResult(r, f))));
    if (r.limited && r.more && !S.out.unlimited) tools.appendChild(btn('Show up to 1000 rows', 'btn-ghost', () => run('cursor', { sql: r.sql, unlimited: true })));
    c.appendChild(tools);
    c.appendChild(makeGrid({ columns: r.columns, rows: r.rows }));
    c.appendChild(statusLine([`${r.rowCount} row${r.rowCount === 1 ? '' : 's'}`, r.limited && r.more ? 'limited to the first ' + r.rowCount : '', r.more && !r.limited ? 'more rows exist than were loaded' : '', core.duration(r.ms || 0)]));
  }
  async function exportResult(r, format) {
    if (!r.resultId) { toast('Run the query again to export it.'); return; }
    const x = await act(() => call('dbExport', { resultId: r.resultId, format }));
    if (x && !x.canceled) toast(`Saved ${x.name} (${x.rows} rows).`);
  }
  async function exportTable(format) { // the whole table (up to 100000 rows), not only the page on screen
    const r = await act(() => call('dbRun', { root: S.root, id: S.conn.id, sql: core.selectAll(S.conn.kind, S.table), autoLimit: 0, maxRows: 100000 }));
    const item = r && r.results && r.results[0];
    if (!item || item.error || !item.resultId) { if (item && item.error) toast(item.error); return; }
    await exportResult(item, format);
  }
  function copy(text, ok) {
    const done = () => toast(ok);
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, () => toast('Copy failed.'));
    else toast('Copy is not available here.');
  }

  /** The virtualized grid: only the rows in view are in the DOM. opts.edit = { pk, info } makes cells editable. */
  function makeGrid(opts) {
    const columns = opts.columns.map((c) => (typeof c === 'string' ? { name: c } : c));
    const names = columns.map((c) => c.name);
    const box = el('div', 'db-grid');
    box.tabIndex = 0;
    box.setAttribute('role', 'grid');
    box.setAttribute('aria-label', 'Query results');
    box.style.setProperty('--cols', String(columns.length));
    const head = el('div', 'db-hrow');
    head.setAttribute('role', 'row');
    if (opts.edit) head.appendChild(el('span', 'db-c db-c-act', ''));
    columns.forEach((c, i) => {
      const h = el('button', 'db-c db-h', '');
      h.type = 'button';
      h.setAttribute('role', 'columnheader');
      const arrow = S.sort.idx === i ? (S.sort.dir === 'asc' ? ' \u25b2' : ' \u25bc') : '';
      h.appendChild(el('span', 'db-h-name', c.name + arrow));
      const t = c.type || (opts.edit && opts.edit.info.find((x) => x.name === c.name) || {}).type;
      if (t) h.appendChild(el('span', 'db-h-type', t));
      h.addEventListener('click', () => { S.sort = S.sort.idx === i ? { idx: i, dir: S.sort.dir === 'asc' ? 'desc' : '' } : { idx: i, dir: 'asc' }; if (!S.sort.dir) S.sort.idx = -1; paintOut(); });
      head.appendChild(h);
    });
    box.appendChild(head);
    const rows = core.sortRows(opts.rows, S.sort.idx, S.sort.dir);
    const spacer = el('div', 'db-spacer');
    spacer.style.height = rows.length * core.ROW_H + 'px';
    const layer = el('div', 'db-layer');
    spacer.appendChild(layer);
    box.appendChild(spacer);
    let sel = null;
    function draw() {
      const w = core.windowOf(box.scrollTop, box.clientHeight || 360, rows.length);
      layer.textContent = '';
      for (let i = w.first; i < w.last; i += 1) {
        const row = rows[i];
        const rk = opts.edit ? core.rowKeyOf(core.keyOf(names, row, opts.edit.pk)) : '';
        const gone = opts.edit && S.pending.deletes.has(rk);
        const upd = opts.edit && S.pending.updates.get(rk);
        const rowEl = el('div', 'db-row' + (gone ? ' db-del' : '') + (i % 2 ? ' db-alt' : ''));
        rowEl.setAttribute('role', 'row');
        rowEl.style.top = i * core.ROW_H + 'px';
        if (opts.edit) {
          const a = el('span', 'db-c db-c-act');
          if (opts.edit.canEdit) {
            const x = el('button', 'db-x', gone ? '\u21ba' : '\u00d7');
            x.type = 'button'; x.title = gone ? 'Keep this row' : 'Delete this row'; x.setAttribute('aria-label', x.title);
            x.addEventListener('click', () => { core.stageDelete(S.pending, names, row, opts.edit.pk); afterStage(); });
            a.appendChild(x);
          }
          rowEl.appendChild(a);
        }
        row.forEach((v, j) => {
          const edited = upd && Object.prototype.hasOwnProperty.call(upd.set, names[j]);
          const shown = core.cell(edited ? upd.set[names[j]] : v);
          const cEl = el('span', 'db-c db-v-' + shown.kind + (edited ? ' db-dirty' : '') + (sel === i + ':' + j ? ' db-cur' : ''), shown.text);
          cEl.setAttribute('role', 'gridcell');
          if (shown.kind === 'long') cEl.title = 'Truncated here. Copy the cell to get the whole value.';
          cEl.addEventListener('click', () => { sel = i + ':' + j; box.dataset.copy = typeof v === 'object' && v !== null ? JSON.stringify(v) : (v === null || v === undefined ? '' : String(v)); draw(); });
          if (opts.edit && opts.edit.canEdit && !gone) cEl.addEventListener('dblclick', () => editCell(cEl, row, names, j, opts.edit, edited ? upd.set[names[j]] : v));
          rowEl.appendChild(cEl);
        });
        layer.appendChild(rowEl);
      }
    }
    box.addEventListener('scroll', draw, { passive: true });
    box.addEventListener('keydown', (ev) => { if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'c' && box.dataset.copy !== undefined) { ev.preventDefault(); copy(box.dataset.copy, 'Cell copied.'); } });
    box.appendChild(el('span', 'db-sr', ''));
    gridApi = { draw };
    setTimeout(draw, 0);
    return box;
  }
  function editCell(cEl, row, names, j, edit, current) {
    const col = names[j];
    const info = edit.info.find((x) => x.name === col) || {};
    const i = input(current === null || current === undefined ? '' : String(current));
    i.className = 'db-cell-input';
    i.setAttribute('aria-label', 'Value of ' + col);
    cEl.textContent = '';
    cEl.appendChild(i);
    i.focus(); i.select();
    let done = false;
    const finish = (commit) => {
      if (done) return; done = true;
      if (commit) core.stageEdit(S.pending, names, row, edit.pk, col, core.parseInput(i.value, info.type, info.nullable));
      afterStage();
    };
    i.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') finish(true); else if (ev.key === 'Escape') finish(false); });
    i.addEventListener('blur', () => finish(true));
  }
  function afterStage() { S.preview = null; paintOut(); }

  // -- table data, structure, pending -------------------------------------------------------------------------------------------------
  function dataPane(c) {
    const e = S.editable;
    if (!e) return;
    const can = e.pk.length > 0 && !(S.session && S.session.readOnly) && S.table.type !== 'view';
    const tools = el('div', 'db-bar db-bar-tight');
    tools.appendChild(btn('Refresh', 'btn-ghost', async () => { if (core.countPending(S.pending)) { toast('Apply or discard the pending changes first.'); return; } await act(() => loadTableData(0)); paintOut(); }));
    if (can) tools.appendChild(btn('Add row', 'btn-ghost', addRowDialog));
    tools.appendChild(btn('Copy all', 'btn-ghost', () => copy(core.toTsv(e.columns.map((x) => x.name), core.sortRows(e.rows, S.sort.idx, S.sort.dir)), 'Rows copied.')));
    [['csv', 'CSV'], ['json', 'JSON'], ['xlsx', 'XLSX']].forEach(([f, label]) => tools.appendChild(btn('Export ' + label, 'btn-ghost', () => exportTable(f))));
    c.appendChild(tools);
    let why = '';
    if (S.table.type === 'view') why = 'This is a view, so it is read only.';
    else if (S.session && S.session.readOnly) why = 'This connection is read-only. Edit the connection to change data.';
    else if (!e.pk.length) why = 'This table has no primary key, so rows cannot be edited safely.';
    else why = 'Double-click a cell to edit it. Changes are staged: nothing is written until you apply them.';
    c.appendChild(el('p', 'muted small db-hintline', why));
    c.appendChild(makeGrid({ columns: e.columns, rows: e.rows, edit: { pk: e.pk, info: S.info.columns, canEdit: can } }));
    const staged = core.countPending(S.pending);
    c.appendChild(statusLine([`${e.rows.length} row${e.rows.length === 1 ? '' : 's'} loaded`, e.more ? 'more rows exist' : '', staged ? staged + ' pending change' + (staged === 1 ? '' : 's') : '']));
    if (e.more) c.appendChild(btn('Load 200 more rows', 'btn-ghost', async () => { await act(() => loadTableData(e.offset + PAGE)); paintOut(); }));
    if (staged) c.appendChild(btn('Review pending changes', 'btn-primary', () => { S.tab = 'pending'; loadPreview(); paintOut(); }));
  }
  function addRowDialog() {
    const { dlg, f } = dialog('Add a row', 'Leave a box empty to use the column default. Type NULL for an empty value where the column allows it.');
    const boxes = [];
    S.info.columns.forEach((col) => {
      const i = input('', col.default ? 'default: ' + col.default : (col.nullable ? 'NULL' : ''));
      boxes.push([col, i]);
      f.appendChild(field(`${col.name}  \u00b7 ${col.type}${col.pk ? ' \u00b7 key' : ''}`, i));
    });
    const row = el('div', 'db-actions');
    row.appendChild(el('span', 'db-grow'));
    row.appendChild(btn('Cancel', 'btn-ghost', () => dlg.close()));
    row.appendChild(btn('Stage row', 'btn-primary', () => {
      const values = {};
      boxes.forEach(([col, i]) => { if (i.value !== '') values[col.name] = core.parseInput(i.value, col.type, col.nullable); });
      if (!Object.keys(values).length) { toast('Fill at least one value.'); return; }
      S.pending.inserts.push({ values });
      dlg.close(); S.tab = 'pending'; afterStage(); loadPreview();
    }));
    f.appendChild(row);
    dlg.showModal();
  }
  async function loadPreview() {
    if (!S.table || !core.countPending(S.pending)) { S.preview = null; return; }
    try {
      S.preview = await call('dbEditPreview', { root: S.root, id: S.conn.id, schema: S.table.schema, table: S.table.name, changes: core.toChanges(S.pending) });
    } catch (e) { S.preview = { error: e.message }; }
    if (onPage() && S.tab === 'pending') paintOut();
  }
  function pendingPane(c) {
    const n = core.countPending(S.pending);
    if (!n) { c.appendChild(el('p', 'muted db-pad', 'No pending changes. Double-click a cell in the Table tab to stage an edit.')); return; }
    const sum = el('p', 'db-hintline', `${S.pending.updates.size} update, ${S.pending.inserts.length} insert, ${S.pending.deletes.size} delete on ${S.table.name}. They run in one transaction: all or nothing.`);
    c.appendChild(sum);
    if (!S.preview) { c.appendChild(el('p', 'muted small', 'Building the SQL\u2026')); loadPreview(); }
    else if (S.preview.error) { const e = el('p', 'db-error', S.preview.error); e.setAttribute('role', 'alert'); c.appendChild(e); }
    else {
      const pre = el('pre', 'db-sqlprev');
      pre.setAttribute('aria-label', 'SQL preview');
      pre.textContent = S.preview.statements.map((x) => x.preview).join('\n');
      c.appendChild(pre);
    }
    const row = el('div', 'db-actions');
    const apply = btn('Apply in a transaction', 'btn-primary', applyPending);
    apply.disabled = !S.preview || !!S.preview.error;
    row.appendChild(apply);
    row.appendChild(btn('Discard', 'btn-ghost', () => { S.pending = core.newPending(); S.preview = null; toast('Pending changes discarded.'); paintOut(); }));
    c.appendChild(row);
  }
  async function applyPending() {
    const p = S.preview;
    if (!p || p.error) return;
    const r = await act(() => call('dbEditApply', { root: S.root, id: S.conn.id, schema: S.table.schema, table: S.table.name, changes: core.toChanges(S.pending), token: p.token }));
    if (!r) return;
    toast(`Applied ${r.applied} change${r.applied === 1 ? '' : 's'}.`);
    S.pending = core.newPending(); S.preview = null; S.tab = 'data';
    await act(() => loadTableData(0));
    refreshHistory();
    paintOut();
  }

  function structurePane(c) {
    const i = S.info;
    if (!i) return;
    const t = el('table', 'db-table');
    const th = el('thead'); const hr = el('tr');
    ['Column', 'Type', 'Null', 'Key', 'Default', 'References'].forEach((h) => hr.appendChild(el('th', '', h)));
    th.appendChild(hr); t.appendChild(th);
    const tb = el('tbody');
    i.columns.forEach((col) => {
      const tr = el('tr');
      [col.name, col.type, col.nullable ? 'yes' : 'no', col.pk ? 'PK' : '', col.default === null ? '' : col.default, col.fk ? `${col.fk.table}.${col.fk.column}` : ''].forEach((v, k) => tr.appendChild(el('td', k === 0 ? 'db-mono db-strong' : 'db-mono', v)));
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    const wrap = el('div', 'db-scroll'); wrap.appendChild(t);
    c.appendChild(wrap);
    c.appendChild(el('h3', 'db-h3', 'Indexes'));
    if (!i.indexes.length) c.appendChild(el('p', 'muted small', 'No indexes.'));
    const ul = el('ul', 'db-hints');
    i.indexes.forEach((x) => { const li = el('li', 'db-hint'); li.appendChild(el('span', 'db-mono', x.name)); li.appendChild(el('span', 'muted small', (x.unique ? 'unique \u00b7 ' : '') + x.columns.join(', '))); ul.appendChild(li); });
    c.appendChild(ul);
    c.appendChild(btn('Select this table in the editor', 'btn-ghost', () => setText(core.selectAll(S.conn.kind, S.table) + ';\n')));
  }
  function planPane(c) {
    if (!S.plan) { c.appendChild(el('p', 'muted db-pad', 'Press Explain to see how the database would run the statement at the cursor. Nothing is executed.')); return; }
    c.appendChild(el('p', 'db-hintline', 'Plan for: ' + S.plan.statement.replace(/\s+/g, ' ').slice(0, 160)));
    c.appendChild(makeGrid({ columns: S.plan.columns, rows: S.plan.rows }));
  }
  function historyPane(c) {
    const bar = el('div', 'db-bar db-bar-tight');
    bar.appendChild(btn('Clear history', 'btn-ghost', async () => { await act(() => call('dbHistoryClear', { root: S.root, id: S.conn.id })); S.history = []; paintOut(); }));
    c.appendChild(bar);
    if (!S.history.length) { c.appendChild(el('p', 'muted db-pad', 'Nothing has run on this connection yet.')); return; }
    const ul = el('ul', 'db-hints');
    S.history.forEach((h) => {
      const li = el('li', 'db-hint db-hist');
      li.appendChild(chip(h.ok ? 'ok' : 'failed', h.ok ? '' : 'db-bad'));
      li.appendChild(el('code', 'db-code db-hint-main', String(h.sql).replace(/\s+/g, ' ').slice(0, 200)));
      li.appendChild(el('span', 'muted small', [h.rows !== null && h.rows !== undefined ? h.rows + ' rows' : '', core.duration(h.ms || 0)].filter(Boolean).join(' \u00b7 ')));
      li.appendChild(btn('Load', 'btn-ghost', () => { setText(h.sql); toast('Loaded into the editor.'); }, 'Load this query into the editor'));
      ul.appendChild(li);
    });
    c.appendChild(ul);
  }
  function savedPane(c) {
    if (!S.saved.length) { c.appendChild(el('p', 'muted db-pad', 'No saved queries in this project. Press Save query to keep one.')); return; }
    const ul = el('ul', 'db-hints');
    S.saved.forEach((q) => {
      const li = el('li', 'db-hint');
      li.appendChild(el('strong', '', q.name));
      li.appendChild(el('code', 'db-code db-hint-main', String(q.sql).replace(/\s+/g, ' ').slice(0, 160)));
      li.appendChild(btn('Load', 'btn-ghost', () => { setText(q.sql); toast('Loaded into the editor.'); }, 'Load ' + q.name));
      li.appendChild(btn('Delete', 'btn-ghost', async () => { const r = await act(() => call('dbSavedDelete', { root: S.root, id: q.id })); if (r) { S.saved = r.items; paintOut(); } }, 'Delete ' + q.name));
      ul.appendChild(li);
    });
    c.appendChild(ul);
  }
  async function saveQueryDialog() {
    const sel = await ask({ t: 'selection', path: modelPath() });
    const sql = sel ? (sel.selected || sel.all) : '';
    if (!sql.trim()) { toast('Write a query first.'); return; }
    const { dlg, f } = dialog('Save this query', 'Saved for this project, on this computer only.');
    const name = input('', 'A short name'); name.maxLength = 80;
    f.appendChild(field('Name', name));
    const row = el('div', 'db-actions');
    row.appendChild(el('span', 'db-grow'));
    row.appendChild(btn('Cancel', 'btn-ghost', () => dlg.close()));
    row.appendChild(btn('Save', 'btn-primary', async () => {
      if (!name.value.trim()) { toast('Give the query a name.'); return; }
      const r = await act(() => call('dbSavedSave', { root: S.root, name: name.value.trim(), sql, connId: S.conn.id }), 'Query saved.');
      if (r) { S.saved = r.items; dlg.close(); S.tab = 'saved'; paintOut(); }
    }));
    f.appendChild(row);
    dlg.showModal(); name.focus();
  }

  // -- Ask Jade ------------------------------------------------------------------------------------------------------------------------
  async function askDialog() {
    const sel = await ask({ t: 'selection', path: modelPath() });
    const sql = sel ? (sel.selected || sel.all) : '';
    const { dlg, f } = dialog('Ask Jade', 'Jade sees the table and column names, never your data, unless you tick the box below. The text goes into the chat box and you press Send.');
    const task = select([['write', 'Write a query'], ['explain', 'Explain this SQL'], ['optimize', 'Optimize this SQL']], 'write');
    const req = el('textarea', 'db-input db-ta'); req.rows = 3; req.maxLength = 2000; req.placeholder = 'What do you want to know? For example: orders per customer last month';
    const sample = el('input'); sample.type = 'checkbox';
    const sl = el('label', 'db-check'); sl.appendChild(sample); sl.appendChild(el('span', '', 'Also send up to 3 sample rows per table (emails, long numbers and columns named like password or token are masked)'));
    f.appendChild(field('What for', task)); f.appendChild(field('Request', req)); f.appendChild(sl);
    const row = el('div', 'db-actions');
    row.appendChild(el('span', 'db-grow'));
    row.appendChild(btn('Cancel', 'btn-ghost', () => dlg.close()));
    row.appendChild(btn('Put it in the chat box', 'btn-primary', async () => {
      const r = await act(() => call('dbAsk', { root: S.root, id: S.conn.id, task: task.value, sql: task.value === 'write' ? '' : sql, request: req.value.trim(), samples: sample.checked, ...(S.table ? { tables: [{ schema: S.table.schema, name: S.table.name }] } : {}) }));
      if (!r) return;
      const box = doc.getElementById('composer-input');
      if (!box) { toast('The chat box is not available.'); return; }
      box.value = box.value.trim() ? box.value.replace(/\s+$/, '') + '\n\n' + r.text : r.text;
      box.dispatchEvent(new window.Event('input', { bubbles: true }));
      dlg.close();
      if (hub.closePage) hub.closePage(false);
      toast(`Added to the message with ${r.tables} table${r.tables === 1 ? '' : 's'}${r.samples ? ' and sample rows' : ''}. Review it, then send.`);
    }));
    f.appendChild(row);
    dlg.showModal(); req.focus();
  }

  // -- the page ----------------------------------------------------------------------------------------------------------------------------
  function toolbar() {
    const bar = el('div', 'page-toolbar db-top');
    if (S.view === 'work' && S.conn) {
      bar.appendChild(btn('\u2190 Connections', 'btn-ghost', () => { if (core.countPending(S.pending)) { toast('Apply or discard the pending changes first.'); return; } S.view = 'list'; paint(); }));
      const c = S.conn;
      bar.appendChild(el('strong', 'db-conn-name', c.name));
      bar.appendChild(chip(S.kinds[c.kind] || c.kind));
      if (c.tag) bar.appendChild(chip(c.tag, 'db-tag-' + c.tag));
      bar.appendChild(chip(S.session && S.session.readOnly ? 'read-only' : 'read and write', S.session && S.session.readOnly ? 'db-ro' : 'db-rw'));
      bar.appendChild(btn('Reload schema', 'btn-ghost', async () => { await act(loadSchema); paint(); }));
      bar.appendChild(btn('Disconnect', 'btn-ghost', async () => { await act(() => call('dbClose', { root: S.root, id: c.id })); S.view = 'list'; paint(); }));
    }
    return bar;
  }
  function paint() {
    if (!body || !body.isConnected) return;
    body.textContent = '';
    body.appendChild(toolbar());
    if (S.err) { const e = el('p', 'db-error', S.err); e.setAttribute('role', 'alert'); body.appendChild(e); }
    if (S.view === 'work' && S.conn && S.session) body.appendChild(workView());
    else if (S.view === 'work' && S.msg) body.appendChild(el('p', 'muted', S.msg));
    else body.appendChild(listView());
  }
  async function renderPage() {
    const frame = hub.pageFrame('Database', 'Database', 'Browse, query and edit the databases of this project. Passwords stay in the encrypted secret store.');
    if (!frame) return;
    frame.parentNode.classList.add('page-db');
    body = frame;
    S.err = '';
    if (!S.demo) S.root = rootOf();
    paint();
    if (!S.demo) { await loadConns(); if (S.view === 'work' && S.conn && !S.conns.some((c) => c.id === S.conn.id)) S.view = 'list'; paint(); }
  }

  hub.db = { renderPage, state: S, core, connect, run, openTable, paint, loadConns, setText, demo: (d) => { S.demo = d || null; } };
  hub.extraPages = hub.extraPages || {};
  hub.extraPages.db = renderPage;
  (hub.paletteSources = hub.paletteSources || []).push(() => [{ label: 'Open Database', group: 'App', hint: '', icon: 'db', run: () => hub.openPage('db') }]);
}());
