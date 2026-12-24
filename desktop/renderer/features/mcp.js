/* Jade Desktop: MCP servers (catalog, configure, custom servers, "use these servers in" for Claude Code, Codex, Kiro and the Jade API).
   Values are typed here and sent to the main process; they never come back. The renderer only learns "saved" and the last 4 characters
   of a secret. Every node is built with textContent. Pure helpers are exported for node tests; the DOM part only runs in the renderer. */
(function () {
  'use strict';

  const TARGETS = [
    ['claude', 'Claude Code', 'Added with the official `claude mcp` command (user scope).'],
    ['codex', 'Codex', 'Written to ~/.codex/config.toml, only in tables marked "# managed by Jade".'],
    ['kiro', 'Kiro', 'Written to ~/.kiro/settings/mcp.json, only entries Jade added.'],
    ['api', 'Jade API', 'Passed to the Jade API backend when a session starts.'],
  ];
  const CHIP = { 'not set': ['Not set', 'idle'], ready: ['Ready', 'blocked'], error: ['Error', 'fail'], enabled: ['Enabled', 'pass'] };
  const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
  const HEADER_RE = /^[A-Za-z0-9-]{1,64}$/;

  // -- pure helpers ------------------------------------------------------------------
  const statusChip = (s) => { const c = CHIP[s] || CHIP['not set']; return { label: c[0], kind: c[1] }; };

  /** Servers matching `query` (name, vendor, category, description), grouped by category; "Custom" last. */
  function groupServers(servers, query) {
    const q = String(query || '').trim().toLowerCase();
    const hit = (s) => !q || [s.name, s.vendor, s.category, s.description, s.id].some((x) => String(x || '').toLowerCase().includes(q));
    const map = new Map();
    for (const s of servers || []) if (hit(s)) { const k = s.category || 'Other'; if (!map.has(k)) map.set(k, []); map.get(k).push(s); }
    const cats = [...map.keys()].sort((a, b) => (a === 'Custom') - (b === 'Custom') || a.localeCompare(b));
    return cats.map((c) => ({ category: c, servers: map.get(c).sort((a, b) => a.name.localeCompare(b.name)) }));
  }

  const savedText = (f) => (f.set ? 'Saved' + (f.hint ? ' \u2022\u2022\u2022\u2022' + f.hint : '') : 'Not set');

  /** One line per argument; blank lines are dropped. */
  const parseArgs = (text) => String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  /** Checks the custom form before it is sent; the main process checks again. Returns {error} or {value}. */
  function customForm(f) {
    const name = String(f.name || '').trim();
    if (!name) return { error: 'Give the server a name.' };
    if (!/[A-Za-z0-9]/.test(name)) return { error: 'The name needs letters or digits.' };
    const out = { name, transport: f.transport, enabled: f.enabled === true, rows: [] };
    if (f.id) out.id = f.id;
    if (f.transport === 'stdio') {
      if (!String(f.command || '').trim()) return { error: 'Enter the command that starts the server, for example npx.' };
      out.command = String(f.command).trim();
      out.args = parseArgs(f.args);
    } else if (f.transport === 'http') {
      const url = String(f.url || '').trim();
      let u = null;
      try { u = new URL(url); } catch { /* handled below */ }
      if (!u || !(u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)))) return { error: 'The address must start with https:// (http:// only for localhost).' };
      if (u.username || u.password) return { error: 'Do not put a user name or password in the address. Add a header instead.' };
      out.url = url;
    } else return { error: 'Pick stdio or http.' };
    const seen = new Set();
    for (const r of f.rows || []) {
      const key = String(r.key || '').trim();
      if (!key && !r.value) continue;
      if (!(f.transport === 'stdio' ? ENV_RE : HEADER_RE).test(key)) return { error: f.transport === 'stdio' ? `"${key}" is not a valid variable name (letters, digits and _).` : `"${key}" is not a valid header name (letters, digits and -).` };
      if (seen.has(key.toLowerCase())) return { error: `${key} is listed twice.` };
      seen.add(key.toLowerCase());
      out.rows.push({ key, value: String(r.value || ''), secret: r.secret === true });
    }
    return { value: out };
  }

  const lineClass = (t) => (t === '+' ? 'add' : t === '-' ? 'del' : 'ctx');
  const opWord = { add: 'Add', update: 'Update', remove: 'Remove' };

  const pure = { TARGETS, statusChip, groupServers, savedText, parseArgs, customForm, lineClass, opWord };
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
    const wrap = el('div', 'mcp-field');
    uid += 1;
    input.id = 'mcp-f-' + uid;
    const l = el('label', 'mcp-label', text);
    l.htmlFor = input.id;
    wrap.appendChild(l);
    wrap.appendChild(input);
    if (hint) { const h = el('p', 'muted small', hint); h.id = input.id + '-h'; input.setAttribute('aria-describedby', h.id); wrap.appendChild(h); }
    return wrap;
  }

  const S = { data: null, loading: false, error: '', q: '', picks: { claude: false, codex: false, kiro: false, api: false }, refs: false, hosts: new Set(), demoTest: null };

  async function load(refresh) {
    S.loading = true; S.error = '';
    paintAll();
    try {
      S.data = await call('mcpState', refresh ? { refresh: true } : {});
      S.picks = { ...S.picks, ...S.data.targets };
    } catch (e) { S.error = e.message; }
    S.loading = false;
    paintAll();
  }
  const byId = (id) => (S.data ? S.data.servers.find((s) => s.id === id) : null);
  function replaceServer(next) {
    if (!S.data) return;
    const i = S.data.servers.findIndex((s) => s.id === next.id);
    if (i >= 0) S.data.servers[i] = next; else S.data.servers.push(next);
  }

  // -- the page / settings tab ---------------------------------------------------------
  function renderInto(host) {
    host.textContent = '';
    const root = el('div', 'mcp-root');
    host.appendChild(root);
    const view = { root, grid: null };
    S.hosts.add(view);
    paintView(view);
    if (!S.data && !S.loading) load(false);
  }
  function paintAll() { for (const v of [...S.hosts]) { if (!v.root.isConnected) { S.hosts.delete(v); continue; } paintView(v); } }

  function paintView(view) {
    const root = view.root;
    root.textContent = '';
    const bar = el('div', 'page-toolbar');
    const sl = el('label', 'sr-only', 'Search MCP servers');
    const search = el('input', 'field'); search.type = 'search'; search.placeholder = 'Search MCP servers\u2026'; search.value = S.q; search.maxLength = 100; search.autocomplete = 'off';
    sl.htmlFor = search.id = 'mcp-search-' + (++uid);
    bar.append(sl, search, button('Add custom server', 'btn-ghost', () => openCustom(null)), button('Refresh', 'btn-ghost', () => load(true)));
    root.appendChild(bar);
    const notes = el('div', 'mcp-notes');
    root.appendChild(notes);
    if (S.data && S.data.source === 'fallback') {
      const n = el('p', 'mcp-banner', 'Built-in examples: the engine\u2019s catalog could not be loaded' + (S.data.error ? ' (' + S.data.error + ')' : '') + ', so only three example servers are shown. Refresh to try again.');
      n.setAttribute('role', 'status');
      notes.appendChild(n);
    }
    if (S.data && !S.data.encryption) notes.appendChild(el('p', 'mcp-banner warn', 'Secure storage is not available on this computer, so Jade cannot save secret values (API keys, tokens). Servers without secrets still work. On Linux, install and unlock a keyring, then restart Jade.'));
    const grid = el('div', 'mcp-groups');
    root.appendChild(grid);
    view.grid = grid;
    const paintGrid = () => {
      grid.textContent = '';
      if (S.error) { const p = el('p', 'mcp-banner warn', 'Could not load MCP servers: ' + S.error); p.setAttribute('role', 'alert'); grid.appendChild(p); return; }
      if (!S.data) { grid.appendChild(el('p', 'muted', 'Loading the catalog\u2026')); return; }
      const groups = groupServers(S.data.servers, S.q);
      if (!groups.length) grid.appendChild(el('p', 'muted', 'No server matches \u201c' + S.q + '\u201d.'));
      for (const g of groups) {
        const sec = el('section', 'mcp-group');
        const h = el('h2', 'mcp-group-title', g.category);
        sec.appendChild(h);
        const cards = el('div', 'mcp-grid');
        for (const s of g.servers) cards.appendChild(card(s));
        sec.appendChild(cards);
        grid.appendChild(sec);
      }
    };
    search.addEventListener('input', () => { S.q = search.value; paintGrid(); });
    paintGrid();
    if (S.focusId && S.data) {
      const target = grid.querySelector('.mcp-card[data-id="' + S.focusId.replace(/[^A-Za-z0-9_-]/g, '') + '"]');
      if (target) {
        S.focusId = null;
        target.classList.add('mcp-focus');
        target.scrollIntoView({ block: 'center' });
        const b = target.querySelector('button'); if (b) b.focus({ preventScroll: true });
      }
    }
    if (S.data) root.appendChild(applySection());
  }

  function card(s) {
    const c = el('article', 'mcp-card');
    c.dataset.id = s.id;
    const head = el('div', 'mcp-card-head');
    head.appendChild(el('h3', 'mcp-card-title', s.name));
    const ch = statusChip(s.status);
    const chip = el('span', 'pn-chip c-' + ch.kind, ch.label);
    chip.title = s.status === 'error' && s.error ? s.error : '';
    head.appendChild(chip);
    c.appendChild(head);
    c.appendChild(el('p', 'mcp-vendor', (s.vendor || 'Unknown vendor') + ' \u00b7 ' + (s.transport === 'http' ? 'remote (http)' : 'local (stdio)')));
    c.appendChild(el('p', 'mcp-desc', s.description || 'No description.'));
    const row = el('div', 'mcp-card-actions');
    row.appendChild(button(s.saved ? 'Configure' : 'Set up', 'btn-primary btn-sm', () => (s.custom ? openCustom(s) : openConfigure(s))));
    if (s.docs_url) { const d = el('button', 'link-btn', 'Docs'); d.type = 'button'; d.setAttribute('aria-label', 'Documentation for ' + s.name); d.addEventListener('click', () => call('mcpDocs', { id: s.id }).catch((e) => toast(e.message))); row.appendChild(d); }
    c.appendChild(row);
    return c;
  }

  // -- configure dialog ---------------------------------------------------------------
  const cfg = mkDialog('mcp-dlg modal-wide', 'Configure MCP server');
  function testBox() {
    const box = el('div', 'mcp-test');
    box.setAttribute('role', 'status');
    return box;
  }
  function showTest(box, r) {
    box.textContent = '';
    box.className = 'mcp-test ' + (r.ok ? 'ok' : 'bad');
    if (!r.ok) { box.appendChild(el('p', 'mcp-test-head', 'Connection failed')); box.appendChild(el('p', 'mcp-test-msg', r.error || 'The server did not answer.')); return; }
    box.appendChild(el('p', 'mcp-test-head', `Connected: ${r.tools.length} tool${r.tools.length === 1 ? '' : 's'}`));
    const ul = el('ul', 'mcp-tools');
    r.tools.slice(0, 60).forEach((t) => { const li = el('li'); li.appendChild(el('span', 'mono', t.name)); if (t.description) li.appendChild(el('span', 'muted small', ' \u2014 ' + t.description.slice(0, 120))); ul.appendChild(li); });
    box.appendChild(ul);
  }
  async function runTest(box, btn, payload, pre) {
    btn.disabled = true;
    box.className = 'mcp-test'; box.textContent = 'Connecting\u2026 (up to 20 seconds)';
    try {
      if (pre) await pre();
      const r = S.demoTest || await call('mcpTest', payload());
      showTest(box, r);
    } catch (e) { showTest(box, { ok: false, error: e.message }); }
    btn.disabled = false;
  }
  function removeButton(s, after) {
    const b = button('Remove', 'btn-ghost', async () => {
      if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Click again to remove'; return; }
      try { await call('mcpRemove', { id: s.id }); cfg.close('removed'); toast(s.name + ' removed. Apply again to remove it from your AI tools.'); await load(false); } catch (e) { toast(e.message); }
      if (after) after();
    });
    return b;
  }

  function openConfigure(s) {
    cfg.textContent = '';
    const form = el('form', 'modal-body');
    form.method = 'dialog';
    form.appendChild(el('p', 'label', s.vendor || 'MCP server'));
    form.appendChild(el('h2', 'modal-title', s.name));
    form.appendChild(el('p', 'modal-lead', s.description));
    if (s.notes) form.appendChild(el('p', 'muted small', s.notes));
    const inputs = {};
    const secretsBlocked = S.data && !S.data.encryption;
    if (!(s.fields || []).length) form.appendChild(el('p', 'muted', 'This server needs no settings.'));
    for (const f of s.fields || []) {
      const wrap = el('div', 'mcp-field');
      const inp = el('input', 'field');
      inp.type = f.secret ? 'password' : 'text';
      inp.autocomplete = 'off'; inp.spellcheck = false; inp.maxLength = 4000;
      if (f.secret) { inp.placeholder = f.set ? savedText(f) + ' (leave empty to keep)' : 'Not set'; if (secretsBlocked) inp.disabled = true; } else if (f.value !== undefined) inp.value = f.value;
      inputs[f.name] = inp;
      const lw = labelled(f.label + (f.required ? ' *' : ''), inp, f.help);
      wrap.appendChild(lw);
      if (f.secret && f.set) {
        const cl = el('label', 'check'); const cb = el('input'); cb.type = 'checkbox'; cb.dataset.clear = f.name; cl.append(cb, document.createTextNode(' Clear the saved value'));
        wrap.appendChild(cl);
      }
      form.appendChild(wrap);
    }
    const en = el('label', 'check'); const enBox = el('input'); enBox.type = 'checkbox'; enBox.checked = s.enabled; en.append(enBox, document.createTextNode(' Enabled (included when you apply)'));
    form.appendChild(en);
    const box = testBox();
    const msg = el('p', 'cmp-msg'); msg.setAttribute('role', 'alert');
    const collect = () => {
      const values = {}; const clear = [];
      for (const f of s.fields || []) {
        const cb = form.querySelector('input[data-clear="' + f.name + '"]');
        if (cb && cb.checked) clear.push(f.name);
        values[f.name] = inputs[f.name].value;
      }
      return { values, clear };
    };
    const test = button('Test connection', 'btn-ghost', () => runTest(box, test, () => ({ id: s.id, values: collect().values })));
    const actions = el('div', 'modal-actions');
    if (s.saved) actions.appendChild(removeButton(s));
    const cancel = button('Cancel', 'btn-ghost', () => cfg.close('cancel'));
    const save = button('Save', 'btn-primary');
    save.type = 'submit';
    actions.append(test, cancel, save);
    form.append(box, msg, actions);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const miss = (s.fields || []).filter((f) => f.required && !inputs[f.name].value && !(f.set && !(form.querySelector('input[data-clear="' + f.name + '"]') || {}).checked));
      if (miss.length) { msg.textContent = 'Fill in: ' + miss.map((f) => f.label).join(', ') + '.'; return; }
      save.disabled = true;
      try {
        const c = collect();
        replaceServer(await call('mcpSave', { id: s.id, enabled: enBox.checked, values: c.values, clear: c.clear }));
        cfg.close('saved'); toast(s.name + ' saved.'); paintAll();
      } catch (err) { msg.textContent = err.message; }
      save.disabled = false;
    });
    cfg.appendChild(form);
    cfg.showModal();
  }

  // -- custom server dialog -------------------------------------------------------------
  function openCustom(s) {
    cfg.textContent = '';
    const form = el('form', 'modal-body');
    form.method = 'dialog';
    form.appendChild(el('p', 'label', 'Custom server'));
    form.appendChild(el('h2', 'modal-title', s ? s.name : 'Add a server'));
    form.appendChild(el('p', 'modal-lead', 'Run a local program (stdio) or connect to a remote address (http). Secret values are encrypted and never shown again.'));
    const name = el('input', 'field'); name.maxLength = 80; name.value = s ? s.name : ''; if (s) name.disabled = true;
    const transport = el('select', 'field'); [['stdio', 'Local program (stdio)'], ['http', 'Remote address (http)']].forEach(([v, t]) => { const o = el('option', '', t); o.value = v; transport.appendChild(o); });
    transport.value = s ? s.transport : 'stdio'; if (s) transport.disabled = true;
    const command = el('input', 'field'); command.placeholder = 'npx'; command.maxLength = 300; command.value = s && s.command ? s.command : '';
    const args = el('textarea', 'field mcp-args'); args.rows = 3; args.placeholder = '-y\n@scope/server-name'; args.value = s && s.args ? s.args.join('\n') : '';
    const url = el('input', 'field'); url.placeholder = 'https://example.com/mcp'; url.maxLength = 500; url.value = s && s.url ? s.url : '';
    const stdioBox = el('div', 'mcp-sub'); stdioBox.append(labelled('Command', command, 'The program that starts the server.'), labelled('Arguments (one per line)', args));
    const httpBox = el('div', 'mcp-sub'); httpBox.appendChild(labelled('Address', url, 'Must be https. Put keys in a header, not in the address.'));
    form.append(labelled('Name', name), labelled('Type', transport), stdioBox, httpBox);
    const rowsTitle = el('p', 'mcp-label');
    const rowsBox = el('div', 'mcp-rows');
    const rows = [];
    const addRow = (r) => {
      const wrap = el('div', 'mcp-row');
      const key = el('input', 'field'); key.maxLength = 64; key.value = r.key || ''; key.setAttribute('aria-label', 'Name');
      const val = el('input', 'field'); val.type = r.secret ? 'password' : 'text'; val.autocomplete = 'off'; val.maxLength = 4000; val.setAttribute('aria-label', 'Value');
      if (r.secret && r.set) val.placeholder = savedText(r) + ' (empty keeps it)'; else { val.placeholder = 'Value'; val.value = r.value || ''; }
      const sec = el('label', 'check'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!r.secret; sec.append(cb, document.createTextNode(' Secret'));
      cb.addEventListener('change', () => { val.type = cb.checked ? 'password' : 'text'; });
      const del = button('Remove', 'btn-ghost btn-sm', () => { wrap.remove(); rows.splice(rows.indexOf(rec), 1); });
      del.setAttribute('aria-label', 'Remove this row');
      wrap.append(key, val, sec, del);
      const rec = { key, val, cb, set: r.set };
      rows.push(rec);
      rowsBox.appendChild(wrap);
    };
    const paintType = () => {
      const http = transport.value === 'http';
      stdioBox.hidden = http; httpBox.hidden = !http;
      rowsTitle.textContent = http ? 'Headers (for example Authorization)' : 'Environment variables';
    };
    transport.addEventListener('change', paintType);
    paintType();
    if (s) (s.fields || []).forEach((f) => addRow({ key: f.label, secret: f.secret, set: f.set, hint: f.hint, value: f.value || '' }));
    form.append(rowsTitle, rowsBox, button('Add row', 'btn-ghost btn-sm', () => addRow({})));
    const en = el('label', 'check'); const enBox = el('input'); enBox.type = 'checkbox'; enBox.checked = s ? s.enabled : true; en.append(enBox, document.createTextNode(' Enabled (included when you apply)'));
    form.appendChild(en);
    const box = testBox();
    const msg = el('p', 'cmp-msg'); msg.setAttribute('role', 'alert');
    const read = () => customForm({ id: s ? s.id : undefined, name: name.value, transport: transport.value, command: command.value, args: args.value, url: url.value, enabled: enBox.checked,
      rows: rows.map((r) => ({ key: r.key.value, value: r.val.value, secret: r.cb.checked })) });
    const persist = async () => {
      const f = read();
      if (f.error) throw new Error(f.error);
      replaceServer(await call('mcpCustomSave', f.value));
      if (!s) { const made = S.data.servers.find((x) => x.custom && x.name === f.value.name); if (made) s = made; }
      paintAll();
    };
    const test = button('Save and test', 'btn-ghost', () => runTest(box, test, () => ({ id: s.id, values: {} }), persist));
    const actions = el('div', 'modal-actions');
    if (s) actions.appendChild(removeButton(s));
    const cancel = button('Cancel', 'btn-ghost', () => cfg.close('cancel'));
    const save = button('Save', 'btn-primary'); save.type = 'submit';
    actions.append(test, cancel, save);
    form.append(box, msg, actions);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      save.disabled = true;
      try { await persist(); cfg.close('saved'); toast('Custom server saved.'); } catch (err) { msg.textContent = err.message; }
      save.disabled = false;
    });
    cfg.appendChild(form);
    cfg.showModal();
  }

  // -- apply to AIs ------------------------------------------------------------------------
  const prev = mkDialog('mcp-dlg modal-wide', 'Review changes');
  function applySection() {
    const sec = el('section', 'mcp-apply');
    sec.appendChild(el('h2', 'mcp-group-title', 'Use these servers in'));
    sec.appendChild(el('p', 'muted', 'Choose the AIs that should use your enabled servers. You see exactly what changes before anything is written.'));
    const list = el('div', 'mcp-targets');
    for (const [id, label, hint] of TARGETS) {
      const row = el('label', 'mcp-target');
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!S.picks[id]; cb.dataset.target = id;
      cb.addEventListener('change', () => { S.picks[id] = cb.checked; });
      const t = el('span', 'mcp-target-text'); t.appendChild(el('span', 'mcp-target-name', label)); t.appendChild(el('span', 'muted small', hint));
      row.append(cb, t);
      list.appendChild(row);
    }
    sec.appendChild(list);
    const refs = el('label', 'check'); const rb = el('input'); rb.type = 'checkbox'; rb.checked = S.refs;
    rb.addEventListener('change', () => { S.refs = rb.checked; });
    refs.append(rb, document.createTextNode(' Write secrets as environment-variable references (you must set those variables in your shell). Off: the real value is written to the tool\u2019s own config file.'));
    sec.appendChild(refs);
    const msg = el('p', 'cmp-msg'); msg.setAttribute('role', 'alert');
    const go = button('Review changes\u2026', 'btn-primary', async () => {
      go.disabled = true; msg.textContent = '';
      try { openPreview(await call('mcpPlan', { targets: S.picks, refs: S.refs })); } catch (e) { msg.textContent = e.message; }
      go.disabled = false;
    });
    sec.append(go, msg);
    return sec;
  }

  function diffBlock(c) {
    const wrap = el('div', 'mcp-change');
    wrap.appendChild(el('p', 'mcp-change-head', (opWord[c.op] || c.op) + ' ' + c.name));
    const pre = el('pre', 'mcp-diff'); pre.tabIndex = 0;
    pre.setAttribute('aria-label', (opWord[c.op] || c.op) + ' ' + c.name + ' changes');
    for (const l of c.lines) { const line = el('span', 'mcp-line ' + lineClass(l.t), (l.t === ' ' ? '  ' : l.t + ' ') + l.s); pre.appendChild(line); pre.appendChild(document.createTextNode('\n')); }
    wrap.appendChild(pre);
    return wrap;
  }

  function openPreview(plan) {
    prev.textContent = '';
    const form = el('form', 'modal-body'); form.method = 'dialog';
    form.appendChild(el('p', 'label', 'Review'));
    form.appendChild(el('h2', 'modal-title', 'What will change'));
    form.appendChild(el('p', 'modal-lead', 'Secret values are hidden in this preview. Nothing is written until you press Apply.'));
    if (!plan.targets.length) form.appendChild(el('p', 'muted', 'Pick at least one AI first.'));
    let anyChange = !plan.targets.length ? false : plan.targets.some((t) => t.available !== false);
    for (const t of plan.targets) {
      const sec = el('section', 'mcp-plan');
      sec.appendChild(el('h3', 'mcp-card-title', t.label + (t.mode === 'remove' ? ' (remove Jade\u2019s entries)' : '')));
      if (t.file) sec.appendChild(el('p', 'mono muted', t.file));
      if (t.note) sec.appendChild(el('p', t.available === false ? 'mcp-banner warn' : 'muted small', t.note));
      for (const w of t.warnings || []) { const p = el('p', 'mcp-banner warn', w); p.setAttribute('role', 'note'); sec.appendChild(p); }
      if (t.error) { const p = el('p', 'mcp-banner warn', t.error); p.setAttribute('role', 'alert'); sec.appendChild(p); }
      (t.changes || []).forEach((c) => sec.appendChild(diffBlock(c)));
      (t.skipped || []).forEach((k) => sec.appendChild(el('p', 'mcp-banner', 'Skipped ' + k.name + ': ' + k.reason + '.')));
      if (t.available !== false && !(t.changes || []).length && !t.error && t.target !== 'api') sec.appendChild(el('p', 'muted small', 'Nothing to change.'));
      form.appendChild(sec);
    }
    const res = el('div', 'mcp-results'); res.setAttribute('role', 'status');
    const actions = el('div', 'modal-actions');
    const cancel = button('Close', 'btn-ghost', () => prev.close('cancel'));
    const apply = button('Apply', 'btn-primary'); apply.type = 'submit';
    apply.disabled = !anyChange;
    actions.append(cancel, apply);
    form.append(res, actions);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      apply.disabled = true; res.textContent = 'Applying\u2026';
      try {
        const r = await call('mcpApply', { targets: S.picks, refs: S.refs, confirm: true });
        res.textContent = '';
        for (const x of r.results) {
          const p = el('p', x.ok ? 'mcp-result ok' : 'mcp-result bad');
          const bits = [x.ok ? 'Done' : 'Failed', x.wrote && x.wrote.length ? 'wrote ' + x.wrote.join(', ') : '', x.removed && x.removed.length ? 'removed ' + x.removed.join(', ') : '', x.backup ? 'backup ' + x.backup : '', x.error || '', (x.errors || []).join('; ')].filter(Boolean);
          p.textContent = x.label + ': ' + bits.join('. ') + '.';
          res.appendChild(p);
        }
        cancel.focus();
        S.picks = { ...S.picks, ...r.targets };
        paintAll();
      } catch (err) { res.textContent = err.message; apply.disabled = false; }
    });
    prev.appendChild(form);
    prev.showModal();
  }

  hub.mcp = {
    renderInto,
    renderPage: () => { const b = hub.pageFrame('MCP servers', 'MCP servers', 'Give your AIs more tools. Pick a server, enter its settings, test it, then choose which AIs use it. Secret values are encrypted on this computer and never shown again.'); renderInto(b); },
    // tour / test hooks
    demo: (o) => { S.demoTest = o && o.test ? o.test : null; },
    reload: () => load(true),
    // Called by the Connections page after it opened this page: scroll to the server's card, mark it and focus its button.
    focus: (id) => { S.focusId = id || null; S.q = ''; paintAll(); },
    openConfigure: (id) => { const s = byId(id); if (s) (s.custom ? openCustom(s) : openConfigure(s)); },
    openCustom: () => openCustom(null),
    openPreview: async (targets) => { S.picks = { ...S.picks, ...targets }; openPreview(await call('mcpPlan', { targets: S.picks, refs: S.refs })); },
    closeDialogs: () => { cfg.open && cfg.close('x'); prev.open && prev.close('x'); },
  };
  hub.extraPages = hub.extraPages || {};
  hub.extraPages.mcp = () => hub.mcp.renderPage();
}());
