/* Jade Desktop: the API client page. A built-in HTTP client for the project's back end: endpoints from an OpenAPI file, a Postman
   collection, a cURL command or a scan of the source; a request builder; environments with masked secrets; a response viewer; history.
   Every request is sent by the main process (src/api.js) when you press Send, never by this page. Every node is built with
   textContent, never HTML. */
(function () {
  'use strict';
  const core = window.jadeApi;
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!core || !api) return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const toast = (t) => { if (hub.toast) hub.toast(t); };
  async function call(name, p) {
    const r = await api[name](p);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const S = { st: null, req: core.blank(), authValue: '', side: 'endpoints', tab: 'params', resTab: 'body', res: null, sending: false, sendId: '', filter: '', err: '', jsonErr: null, closed: new Set() };
  const ui = {};
  const onPage = () => !!(hub.currentPage && hub.currentPage() === 'api');
  const rootNow = () => { const s = hub.getState ? hub.getState() : {}; return (s && s.root) || ''; };

  function btn(text, cls, fn, label) {
    const b = el('button', 'btn ' + (cls || 'btn-ghost') + ' btn-sm', text);
    b.type = 'button';
    if (label) b.setAttribute('aria-label', label);
    if (fn) b.addEventListener('click', fn);
    return b;
  }
  function input(cls, value, onInput, label, ph, type) {
    const i = el('input', 'api-input ' + (cls || ''));
    i.type = type || 'text'; i.value = value || ''; i.autocomplete = 'off'; i.spellcheck = false;
    if (label) i.setAttribute('aria-label', label);
    if (ph) i.placeholder = ph;
    if (onInput) i.addEventListener('input', () => onInput(i.value));
    return i;
  }
  function select(options, value, onChange, label) {
    const s = el('select', 'api-input');
    options.forEach(([v, t]) => { const o = el('option', '', t); o.value = v; if (v === value) o.selected = true; s.appendChild(o); });
    if (label) s.setAttribute('aria-label', label);
    s.addEventListener('change', () => onChange(s.value));
    return s;
  }
  function chip(method) { return el('span', 'api-m api-tone-' + core.toneOf(method), method); }
  async function act(fn, ok) { try { const r = await fn(); if (ok) toast(ok); return r; } catch (e) { toast(e.message); return null; } }

  // -- data --------------------------------------------------------------------------------------------------------------------------
  function apply(r) { if (r && r.root !== undefined) S.st = { root: r.root, name: r.name, detect: r.detect, endpoints: r.endpoints, saved: r.saved, envs: r.envs, activeEnv: r.activeEnv, history: r.history, prefs: r.prefs, encryption: r.encryption }; }
  async function load() {
    try { apply(await call('apiState')); S.err = ''; } catch (e) { S.err = e.message; S.st = null; }
  }
  const total = (k) => (S.st ? S.st[k].length : 0);

  // -- the left column: endpoints, saved requests, history ---------------------------------------------------------------------------
  function paintSide() {
    const box = ui.side; if (!box) return;
    box.textContent = '';
    const tabs = el('div', 'api-tabs'); tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', 'Requests');
    [['endpoints', 'Endpoints'], ['saved', 'Saved'], ['history', 'History']].forEach(([id, name]) => {
      const t = el('button', 'api-tab', `${name} ${total(id)}`); t.type = 'button'; t.setAttribute('role', 'tab'); t.setAttribute('aria-selected', String(S.side === id));
      t.addEventListener('click', () => { S.side = id; paintSide(); });
      tabs.appendChild(t);
    });
    box.appendChild(tabs);
    const f = input('api-filter', S.filter, (v) => { S.filter = v; paintList(); }, 'Filter requests', 'Filter by path, method or group', 'search');
    box.appendChild(f);
    ui.list = el('div', 'api-list');
    box.appendChild(ui.list);
    paintList();
  }
  function rowFor(r, open, extra) {
    const row = el('div', 'api-row');
    const b = el('button', 'api-item' + (S.req.id && S.req.id === r.id ? ' is-active' : ''));
    b.type = 'button';
    b.title = `${r.method} ${r.url}`;
    b.appendChild(chip(r.method));
    const t = el('span', 'api-item-text');
    t.appendChild(el('span', 'api-item-name', core.label(r)));
    if (r.name && core.pathOf(r) !== r.name) t.appendChild(el('span', 'api-item-sub', core.pathOf(r)));
    b.appendChild(t);
    b.addEventListener('click', () => open(r));
    row.appendChild(b);
    if (extra) row.appendChild(extra);
    return row;
  }
  function paintList() {
    const box = ui.list; if (!box) return;
    box.textContent = '';
    if (!S.st) return;
    if (S.side === 'history') {
      const items = core.groupItems(S.st.history.map((h) => ({ ...h.request, _h: h })), S.filter, () => 'History')[0];
      if (!S.st.history.length) { box.appendChild(el('p', 'muted small api-empty', 'Nothing sent yet. Every request you send shows up here, without credentials.')); return; }
      if (!items) { box.appendChild(el('p', 'muted small api-empty', 'No request matches.')); return; }
      const head = el('div', 'api-grouphead');
      head.appendChild(el('span', 'api-gname', `Last ${items.items.length}`));
      head.appendChild(btn('Clear', 'btn-ghost', () => act(async () => { apply(await call('apiDelete', { list: 'history', all: true })); paintSide(); }, 'History cleared.')));
      box.appendChild(head);
      items.items.forEach((r) => {
        const h = r._h;
        const row = el('div', 'api-row');
        const b = el('button', 'api-item'); b.type = 'button'; b.title = h.url;
        b.appendChild(chip(h.method));
        const t = el('span', 'api-item-text');
        t.appendChild(el('span', 'api-item-name', core.pathOf(h)));
        t.appendChild(el('span', 'api-item-sub', `${h.error ? 'failed' : h.status} \u00b7 ${core.fmtMs(h.ms)} \u00b7 ${core.ago(h.at)}${h.env ? ' \u00b7 ' + h.env : ''}`));
        b.appendChild(t);
        b.addEventListener('click', () => open(h.request));
        row.appendChild(b);
        row.appendChild(btn('\u00d7', 'btn-ghost api-x', () => act(async () => { apply(await call('apiDelete', { list: 'history', id: h.id })); paintSide(); }), 'Remove from history'));
        box.appendChild(row);
      });
      return;
    }
    const list = S.st[S.side];
    if (!list.length) {
      box.appendChild(el('p', 'muted small api-empty', S.side === 'endpoints' ? 'No endpoints yet. Import an OpenAPI file, a Postman collection or a cURL command, or scan the project.' : 'Nothing saved yet. Build a request and press Save.'));
      return;
    }
    const groups = core.groupItems(list, S.filter, S.side === 'saved' ? (r) => r.collection || 'Requests' : (r) => r.group || 'Other');
    if (!groups.length) { box.appendChild(el('p', 'muted small api-empty', 'No request matches.')); return; }
    groups.forEach((g) => {
      const d = el('details', 'api-group'); d.open = !S.closed.has(S.side + g.name) || !!S.filter;
      d.addEventListener('toggle', () => { if (!S.filter) { if (d.open) S.closed.delete(S.side + g.name); else S.closed.add(S.side + g.name); } });
      const s = el('summary', 'api-gsum');
      s.appendChild(el('span', 'api-gname', g.name)); s.appendChild(el('span', 'api-gcount', g.items.length));
      d.appendChild(s);
      g.items.forEach((r) => {
        const list = S.side;
        d.appendChild(rowFor(r, open, btn('\u00d7', 'btn-ghost api-x', () => act(async () => { apply(await call('apiDelete', { list, id: r.id })); paintSide(); }), 'Delete ' + core.label(r))));
      });
      box.appendChild(d);
    });
  }
  function open(r) {
    S.req = core.clone(r);
    S.req.id = r.id || '';
    S.authValue = ''; S.res = null; S.sending = false; S.jsonErr = null;
    if (!S.req.pathParams.length) core.syncPathParams(S.req);
    paintSide(); paintReq(); paintRes();
  }

  // -- the request builder -----------------------------------------------------------------------------------------------------------
  function kvTable(rows, label, opts) {
    const wrap = el('div', 'api-kv');
    const draw = () => {
      wrap.textContent = '';
      rows.forEach((r, i) => {
        const line = el('div', 'api-kvrow');
        const on = el('input'); on.type = 'checkbox'; on.checked = r.enabled !== false; on.setAttribute('aria-label', `Use ${label} row ${i + 1}`);
        on.addEventListener('change', () => { r.enabled = on.checked; });
        line.appendChild(on);
        if (opts && opts.fixedKeys) line.appendChild(el('span', 'api-kvkey', r.key));
        else line.appendChild(input('api-kvk', r.key, (v) => { r.key = v; }, `${label} name ${i + 1}`, 'name'));
        line.appendChild(input('api-kvv', r.value, (v) => { r.value = v; }, `${label} value ${i + 1}`, 'value or {{variable}}'));
        if (!(opts && opts.fixedKeys)) line.appendChild(btn('\u00d7', 'btn-ghost api-x', () => { rows.splice(i, 1); draw(); }, `Remove ${label} row ${i + 1}`));
        wrap.appendChild(line);
      });
      if (!(opts && opts.fixedKeys)) wrap.appendChild(btn(`Add ${label}`, 'btn-ghost', () => { rows.push({ key: '', value: '', enabled: true }); draw(); const ins = wrap.querySelectorAll('.api-kvk'); if (ins.length) ins[ins.length - 1].focus(); }));
    };
    draw();
    return wrap;
  }
  const count = (rows) => rows.filter((r) => r.enabled !== false && r.key).length;

  function tabPanel() {
    const r = S.req; const p = el('div', 'api-panel');
    if (S.tab === 'params') {
      if (r.pathParams.length) { p.appendChild(el('h3', 'api-h', 'Path parameters')); p.appendChild(kvTable(r.pathParams, 'path parameter', { fixedKeys: true })); }
      p.appendChild(el('h3', 'api-h', 'Query'));
      p.appendChild(kvTable(r.query, 'query parameter'));
    } else if (S.tab === 'headers') {
      p.appendChild(kvTable(r.headers, 'header'));
      p.appendChild(el('p', 'muted small', 'Credentials belong on the Auth tab. A header called Authorization or X-Api-Key is hidden when this request is kept in history.'));
    } else if (S.tab === 'auth') {
      const a = r.auth;
      p.appendChild(select([['none', 'No auth'], ['bearer', 'Bearer token'], ['basic', 'Basic'], ['apikey', 'API key']], a.type, (v) => { a.type = v; S.authValue = ''; paintReq(); }, 'Auth type'));
      const secretInput = (labelText, ph) => {
        const w = el('label', 'api-field'); w.appendChild(el('span', 'api-flabel', labelText));
        const i = input('', S.authValue, (v) => { S.authValue = v; }, labelText, a.secret && !S.authValue ? 'Saved in the encrypted store. Type to replace.' : ph, 'password');
        w.appendChild(i);
        return w;
      };
      if (a.type === 'bearer') p.appendChild(secretInput('Token', 'Token, or {{variable}} from the environment'));
      if (a.type === 'basic') { const u = el('label', 'api-field'); u.appendChild(el('span', 'api-flabel', 'User name')); u.appendChild(input('', a.username, (v) => { a.username = v; }, 'User name', 'user or {{variable}}')); p.appendChild(u); p.appendChild(secretInput('Password', 'Password, or {{variable}}')); }
      if (a.type === 'apikey') {
        const n = el('label', 'api-field'); n.appendChild(el('span', 'api-flabel', 'Key name')); n.appendChild(input('', a.keyName, (v) => { a.keyName = v; }, 'Key name', 'X-API-Key')); p.appendChild(n);
        const w = el('label', 'api-field'); w.appendChild(el('span', 'api-flabel', 'Send in')); w.appendChild(select([['header', 'Header'], ['query', 'Query string']], a.keyIn, (v) => { a.keyIn = v; }, 'Send the key in')); p.appendChild(w);
        p.appendChild(secretInput('Value', 'Key value, or {{variable}}'));
      }
      if (a.type !== 'none') p.appendChild(el('p', 'muted small', 'A typed value is stored encrypted by your operating system when you press Save. It is never written to the project or to history. To keep it out of Jade entirely, type {{variable}} and set the value in Environments.'));
    } else if (S.tab === 'body') {
      const b = r.body;
      p.appendChild(select([['none', 'No body'], ['json', 'JSON'], ['form', 'Form'], ['raw', 'Raw text']], b.type, (v) => { b.type = v; paintReq(); }, 'Body type'));
      if (b.type === 'json' || b.type === 'raw') {
        const ta = el('textarea', 'api-input api-ta'); ta.value = b.text; ta.rows = 9; ta.spellcheck = false; ta.setAttribute('aria-label', 'Body');
        const status = el('p', 'small api-jstatus'); status.setAttribute('role', 'status');
        const check = () => { if (b.type !== 'json') { status.textContent = ''; return; } const c = core.checkJson(b.text); status.className = 'small api-jstatus ' + (c.ok ? 'is-ok' : (c.empty ? 'muted' : 'is-bad')); status.textContent = c.ok ? 'Valid JSON' : (c.empty ? '' : `Not valid JSON: ${c.message}${c.line ? ` (line ${c.line})` : ''}`); };
        ta.addEventListener('input', () => { b.text = ta.value; check(); });
        p.appendChild(ta);
        const row = el('div', 'api-actions');
        if (b.type === 'json') row.appendChild(btn('Pretty print', 'btn-ghost', () => { const t = core.prettyJson(b.text); if (t === null) { toast('The body is not valid JSON yet.'); return; } b.text = t; ta.value = t; check(); }));
        row.appendChild(status);
        p.appendChild(row);
        check();
      } else if (b.type === 'form') p.appendChild(kvTable(b.form, 'form field'));
    } else {
      const pr = S.st ? S.st.prefs : { timeoutMs: 30000, maxMb: 5, followRedirects: true, verifyTls: true };
      const save = () => act(async () => { apply(await call('apiPrefs', { prefs: pr })); }, null);
      const num = (labelText, v, min, max, set) => { const w = el('label', 'api-field'); w.appendChild(el('span', 'api-flabel', labelText)); const i = input('api-num', String(v), null, labelText, '', 'number'); i.min = String(min); i.max = String(max); i.addEventListener('change', () => { const n = Number(i.value); if (Number.isFinite(n) && n >= min && n <= max) { set(n); save(); } else { i.value = String(v); toast(`Use a number from ${min} to ${max}.`); } }); w.appendChild(i); return w; };
      const chk = (labelText, v, set) => { const w = el('label', 'api-check'); const i = el('input'); i.type = 'checkbox'; i.checked = v; i.addEventListener('change', () => { set(i.checked); save(); paintReq(); }); w.appendChild(i); w.appendChild(el('span', '', labelText)); return w; };
      p.appendChild(num('Timeout (seconds)', Math.round(pr.timeoutMs / 1000), 1, 300, (n) => { pr.timeoutMs = n * 1000; }));
      p.appendChild(num('Largest answer kept (MB)', pr.maxMb, 1, 50, (n) => { pr.maxMb = n; }));
      p.appendChild(chk('Follow redirects', pr.followRedirects, (v) => { pr.followRedirects = v; }));
      p.appendChild(chk('Verify TLS certificates', pr.verifyTls, (v) => { pr.verifyTls = v; }));
      if (!pr.verifyTls) { const w = el('p', 'api-warn', 'TLS verification is off. Jade will accept any certificate, so a fake server could read what you send. Use this only for servers you trust, such as a local one.'); w.setAttribute('role', 'alert'); p.appendChild(w); }
      p.appendChild(el('p', 'muted small', 'These options apply to every request in this project.'));
    }
    return p;
  }

  function paintReq() {
    const box = ui.req; if (!box) return;
    box.textContent = '';
    const r = S.req;
    const name = input('api-name', r.name, (v) => { r.name = v; }, 'Request name', 'Request name (optional)');
    box.appendChild(name);
    const line = el('div', 'api-urlrow');
    line.appendChild(select(core.METHODS.map((m) => [m, m]), r.method, (v) => { r.method = v; ui.method.className = 'api-input api-method api-tone-' + core.toneOf(v); }, 'Method'));
    ui.method = line.firstChild; ui.method.classList.add('api-method', 'api-tone-' + core.toneOf(r.method));
    const url = input('api-url', r.url, (v) => { r.url = v; }, 'URL', '{{baseUrl}}/path or https://host/path');
    url.addEventListener('change', () => { core.absorbQuery(r); core.syncPathParams(r); url.value = r.url; if (S.tab === 'params') paintReq(); });
    url.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); core.absorbQuery(r); core.syncPathParams(r); send(); } });
    line.appendChild(url);
    const go = btn(S.sending ? 'Cancel' : 'Send', S.sending ? 'btn-ghost' : 'btn-primary', send);
    go.classList.add('api-send');
    line.appendChild(go);
    box.appendChild(line);
    const tabs = el('div', 'api-tabs'); tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', 'Request parts');
    [['params', 'Params', count(r.query) + r.pathParams.length], ['headers', 'Headers', count(r.headers)], ['auth', 'Auth', r.auth.type === 'none' ? 0 : 1], ['body', 'Body', r.body.type === 'none' ? 0 : 1], ['options', 'Options', 0]].forEach(([id, n, c]) => {
      const t = el('button', 'api-tab', c ? `${n} ${c}` : n); t.type = 'button'; t.setAttribute('role', 'tab'); t.setAttribute('aria-selected', String(S.tab === id));
      t.addEventListener('click', () => { core.syncPathParams(r); S.tab = id; paintReq(); });
      tabs.appendChild(t);
    });
    box.appendChild(tabs);
    box.appendChild(tabPanel());
    const row = el('div', 'api-actions');
    row.appendChild(btn('Save', 'btn-ghost', saveReq));
    row.appendChild(btn('Copy as cURL', 'btn-ghost', copyCurl));
    row.appendChild(btn('New request', 'btn-ghost', () => { S.req = core.blank(); S.authValue = ''; S.res = null; paintSide(); paintReq(); paintRes(); }));
    box.appendChild(row);
  }

  async function saveReq() {
    core.absorbQuery(S.req); core.syncPathParams(S.req);
    const r = await act(() => call('apiSave', { request: S.req, authValue: S.authValue }), null);
    if (!r) return;
    apply(r);
    S.req.id = r.savedId; S.authValue = '';
    const mine = S.st.saved.find((x) => x.id === r.savedId);
    if (mine) S.req.auth = mine.auth;
    S.side = 'saved'; toast('Saved.'); paintSide(); paintReq();
  }
  async function copyCurl() {
    const r = await act(() => call('apiCurl', { request: S.req, envId: S.st ? S.st.activeEnv : '' }), null);
    if (r) { await api.copy({ text: r.curl }); toast('cURL copied. Credentials are shown as placeholders.'); }
  }
  async function send() {
    if (S.sending) { act(() => call('apiCancel', { sendId: S.sendId }), null); return; }
    core.absorbQuery(S.req); core.syncPathParams(S.req);
    S.sending = true; S.res = null; S.sendId = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    paintReq(); paintRes();
    try {
      const r = await call('apiSend', { request: S.req, authValue: S.authValue, sendId: S.sendId, envId: S.st ? S.st.activeEnv : '' });
      S.res = r;
      if (r.history && S.st) S.st.history = r.history;
    } catch (e) { S.res = { error: e.message, notSent: true }; }
    S.sending = false;
    S.resTab = 'body';
    paintReq(); paintRes();
    if (S.side === 'history') paintSide(); else { const h = ui.side && ui.side.querySelectorAll('.api-tab')[2]; if (h && S.st) h.textContent = `History ${S.st.history.length}`; }
  }

  // -- the response viewer ---------------------------------------------------------------------------------------------------------
  function jsonNode(v, key, depth, budget) {
    const line = el('div', 'api-jn');
    const k = key === null ? null : el('span', 'api-jk', JSON.stringify(key) + ': ');
    if (v !== null && typeof v === 'object') {
      const arr = Array.isArray(v); const keys = Object.keys(v);
      const d = el('details', 'api-jd'); d.open = depth < 2;
      const s = el('summary', 'api-js');
      if (k) s.appendChild(k);
      s.appendChild(el('span', 'api-jb', (arr ? '[' : '{') + (keys.length ? '' : (arr ? ']' : '}'))));
      if (keys.length) s.appendChild(el('span', 'api-jm', arr ? ` ${keys.length} item${keys.length === 1 ? '' : 's'}` : ` ${keys.length} key${keys.length === 1 ? '' : 's'}`));
      d.appendChild(s);
      if (keys.length) {
        keys.slice(0, 500).forEach((kk) => d.appendChild(jsonNode(v[kk], arr ? null : kk, depth + 1, budget)));
        if (keys.length > 500) d.appendChild(el('div', 'api-jn muted small', `... ${keys.length - 500} more`));
        d.appendChild(el('div', 'api-jn api-jb', arr ? ']' : '}'));
      }
      line.appendChild(d);
    } else {
      if (k) line.appendChild(k);
      const t = typeof v === 'string' ? 'string' : (v === null ? 'null' : typeof v);
      line.appendChild(el('span', 'api-jv api-jv-' + t, typeof v === 'string' ? JSON.stringify(v.length > 3000 ? v.slice(0, 3000) + '...' : v) : String(v)));
    }
    return line;
  }

  function resBody(res) {
    const kind = core.bodyKind(res);
    if (kind === 'binary') return el('p', 'muted api-note', `Binary answer (${res.contentType || 'unknown type'}, ${core.fmtBytes(res.size)}). Jade shows text answers only.`);
    if (kind === 'empty') return el('p', 'muted api-note', 'The answer has no body.');
    if (kind === 'json' && S.resTab === 'body') {
      const c = core.checkJson(res.body);
      if (core.countNodes(c.value, 4000) <= 4000) { const t = el('div', 'api-tree'); t.appendChild(jsonNode(c.value, null, 0)); return t; }
      const pre = el('pre', 'api-pre', JSON.stringify(c.value, null, 2).slice(0, 400000));
      return pre;
    }
    return el('pre', 'api-pre', res.body);
  }

  function paintRes() {
    const box = ui.res; if (!box) return;
    box.textContent = '';
    box.setAttribute('aria-busy', String(S.sending));
    const res = S.res;
    if (S.sending) { const p = el('p', 'muted api-note', 'Sending...'); p.setAttribute('role', 'status'); box.appendChild(p); return; }
    if (!res) { box.appendChild(el('p', 'muted api-note', 'No response yet. Press Send. Nothing is sent until you do.')); return; }
    if (res.error) {
      const w = el('div', 'api-fail'); w.setAttribute('role', 'alert');
      w.appendChild(el('strong', '', res.notSent ? 'Not sent' : (res.cancelled ? 'Cancelled' : 'Request failed')));
      w.appendChild(el('p', '', res.error));
      if (res.ms && !res.notSent) w.appendChild(el('p', 'muted small', `After ${core.fmtMs(res.ms)}.`));
      box.appendChild(w);
      return;
    }
    const head = el('div', 'api-status');
    head.appendChild(el('span', 'api-st api-tone-' + core.statusTone(res.status), `${res.status} ${res.statusText || ''}`.trim()));
    head.appendChild(el('span', 'api-stat', core.fmtMs(res.ms)));
    head.appendChild(el('span', 'api-stat', core.fmtBytes(res.size)));
    if (res.redirects && res.redirects.length) head.appendChild(el('span', 'api-stat', `${res.redirects.length} redirect${res.redirects.length === 1 ? '' : 's'}`));
    box.appendChild(head);
    if (res.truncated) box.appendChild(el('p', 'api-warn', `The answer was cut at ${core.fmtBytes(res.size)}. Raise "Largest answer kept" in Options to see more.`));
    const tabs = el('div', 'api-tabs'); tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', 'Response parts');
    [['body', 'Body'], ['raw', 'Raw'], ['headers', `Headers ${res.headers.length}`]].forEach(([id, n]) => {
      const t = el('button', 'api-tab', n); t.type = 'button'; t.setAttribute('role', 'tab'); t.setAttribute('aria-selected', String(S.resTab === id));
      t.addEventListener('click', () => { S.resTab = id; paintRes(); });
      tabs.appendChild(t);
    });
    box.appendChild(tabs);
    if (S.resTab === 'headers') {
      const t = el('div', 'api-hdrs');
      res.headers.forEach(([k, v]) => { t.appendChild(el('span', 'api-hk', k)); t.appendChild(el('span', 'api-hv', v)); });
      box.appendChild(t);
    } else box.appendChild(resBody(res));
    const row = el('div', 'api-actions');
    row.appendChild(btn('Copy', 'btn-ghost', async () => { await api.copy({ text: res.body.slice(0, 450000) }); toast('Response copied.'); }));
    row.appendChild(btn('Ask Jade about this response', 'btn-ghost', () => askJade('ask')));
    row.appendChild(btn('Generate test', 'btn-ghost', () => askJade('test')));
    box.appendChild(row);
    box.appendChild(el('p', 'muted small', 'Ask Jade and Generate test send the request and the response to the chat with credentials hidden.'));
  }

  async function askJade(mode) {
    const st = hub.getState ? hub.getState() : {};
    if (!st.session || typeof hub.sendText !== 'function') { toast('Start a chat first, then ask Jade about this response.'); return; }
    const res = S.res ? { status: S.res.status || 0, statusText: S.res.statusText || '', ms: S.res.ms || 0, size: S.res.size || 0, truncated: !!S.res.truncated, error: S.res.error || '', body: (S.res.body || '').slice(0, 200000), headers: S.res.headers || [] } : undefined;
    const r = await act(() => call('apiAsk', { mode, request: S.req, authValue: S.authValue, envId: S.st ? S.st.activeEnv : '', response: res }), null);
    if (!r) return;
    if (typeof hub.closePage === 'function') hub.closePage(false);
    hub.sendText(r.text, []);
    toast(mode === 'test' ? 'Jade is drafting a test. You approve the file it writes.' : 'Sent to the chat without credentials.');
  }

  // -- dialogs -----------------------------------------------------------------------------------------------------------------------
  function dialog(title, lead, wide) {
    const dlg = el('dialog', 'api-dialog' + (wide ? ' is-wide' : ''));
    const f = el('form'); f.method = 'dialog';
    f.appendChild(el('h2', 'api-dtitle', title));
    if (lead) f.appendChild(el('p', 'muted small', lead));
    dlg.appendChild(f);
    document.body.appendChild(dlg);
    dlg.addEventListener('close', () => dlg.remove());
    return { dlg, f };
  }

  function envDialog() {
    if (!S.st) return;
    const { dlg, f } = dialog('Environments', 'Variables for {{name}} in URLs, headers, bodies and auth. Secret values are stored encrypted and never shown again.', true);
    let envs = core.clone(S.st.envs);
    let cur = S.st.activeEnv && envs.some((e) => e.id === S.st.activeEnv) ? S.st.activeEnv : (envs[0] ? envs[0].id : '');
    const area = el('div', 'api-envarea');
    f.appendChild(area);
    const draw = () => {
      area.textContent = '';
      const env = envs.find((e) => e.id === cur);
      const top = el('div', 'api-actions');
      top.appendChild(select(envs.map((e) => [e.id, e.name || 'Untitled']).concat(envs.length ? [] : [['', 'No environments']]), cur, (v) => { cur = v; draw(); }, 'Environment'));
      top.appendChild(btn('New environment', 'btn-ghost', () => { const e = { id: '', name: 'new', vars: [{ key: 'baseUrl', value: '', secret: false, set: true }], fresh: true }; e.id = 'new' + envs.length; envs.push(e); cur = e.id; draw(); }));
      area.appendChild(top);
      if (!env) { area.appendChild(el('p', 'muted small', 'Create an environment such as local, dev or uat.')); return; }
      const nm = el('label', 'api-field'); nm.appendChild(el('span', 'api-flabel', 'Name')); nm.appendChild(input('', env.name, (v) => { env.name = v; }, 'Environment name', 'local')); area.appendChild(nm);
      const table = el('div', 'api-kv');
      env.vars.forEach((v, i) => {
        const line = el('div', 'api-kvrow api-envrow');
        line.appendChild(input('api-kvk', v.key, (x) => { v.key = x; }, `Variable name ${i + 1}`, 'name'));
        const val = input('api-kvv', v.value, (x) => { v.value = x; }, `Variable value ${i + 1}`, v.secret && v.set ? 'Saved. Leave empty to keep.' : 'value', v.secret ? 'password' : 'text');
        line.appendChild(val);
        const sec = el('label', 'api-check'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = v.secret; cb.setAttribute('aria-label', `Secret ${i + 1}`);
        cb.addEventListener('change', () => { v.secret = cb.checked; if (!cb.checked) v.set = true; val.type = cb.checked ? 'password' : 'text'; val.placeholder = cb.checked && v.set ? 'Saved. Leave empty to keep.' : 'value'; });
        sec.appendChild(cb); sec.appendChild(el('span', '', 'Secret')); line.appendChild(sec);
        line.appendChild(btn('\u00d7', 'btn-ghost api-x', () => { env.vars.splice(i, 1); draw(); }, `Remove variable ${i + 1}`));
        table.appendChild(line);
      });
      area.appendChild(table);
      area.appendChild(btn('Add variable', 'btn-ghost', () => { env.vars.push({ key: '', value: '', secret: false, set: true }); draw(); const ins = area.querySelectorAll('.api-kvk'); if (ins.length) ins[ins.length - 1].focus(); }));
      if (!S.st.encryption) area.appendChild(el('p', 'api-warn', 'Secure storage is not available on this computer, so secret values cannot be saved.'));
    };
    draw();
    const acts = el('div', 'api-actions api-dacts');
    acts.appendChild(btn('Delete environment', 'btn-ghost', async () => {
      const env = envs.find((e) => e.id === cur); if (!env) return;
      if (!/^new\d+$/.test(env.id)) { const r = await act(() => call('apiEnvDelete', { id: env.id }), null); if (!r) return; apply(r); }
      envs = envs.filter((e) => e.id !== cur); cur = envs[0] ? envs[0].id : ''; draw(); paintBar();
    }));
    const save = btn('Save', 'btn-primary', async () => {
      let r = null;
      for (const env of envs) { // every environment shown here is saved, so edits made before switching are not lost
        const payload = { name: env.name.trim() || 'untitled', vars: env.vars.filter((v) => v.key.trim()).map((v) => ({ key: v.key.trim(), secret: v.secret, value: v.value, keep: v.secret && v.value === '' && v.set })) };
        if (!/^new\d+$/.test(env.id)) payload.id = env.id;
        r = await act(() => call('apiEnvSave', { env: payload }), null);
        if (!r) return;
      }
      if (r) { const keepActive = S.st.activeEnv; apply(r); if (keepActive && r.envs.some((e) => e.id === keepActive) && r.activeEnv !== keepActive) apply(await call('apiEnvActive', { id: keepActive })); toast('Environments saved.'); }
      paintBar(); dlg.close();
    });
    save.type = 'button';
    acts.appendChild(save);
    acts.appendChild(btn('Close', 'btn-ghost', () => dlg.close()));
    f.appendChild(acts);
    dlg.showModal();
  }

  async function doImport(p) {
    const r = await act(() => call('apiImport', p), null);
    if (!r || r.cancelled) return false;
    apply(r);
    const i = r.imported;
    if (i.kind === 'curl') { open(i.request); S.authValue = i.authValue || ''; S.tab = i.authValue ? 'auth' : 'params'; paintReq(); toast('cURL command loaded into the builder.'); } else {
      S.side = i.kind === 'postman' ? 'saved' : 'endpoints';
      toast(`Imported ${i.count} ${i.kind === 'postman' ? 'request' : 'endpoint'}${i.count === 1 ? '' : 's'}${i.title ? ' from ' + i.title : ''}.`);
      paintSide(); paintBar();
    }
    return true;
  }
  function importDialog() {
    const { dlg, f } = dialog('Import', 'An OpenAPI or Swagger file (JSON or YAML), a Postman collection (v2.1) or a cURL command. Nothing is sent to the API.', true);
    const run = async (p) => { if (await doImport(p)) dlg.close(); };
    const ta = el('textarea', 'api-input api-ta'); ta.rows = 7; ta.spellcheck = false; ta.setAttribute('aria-label', 'Paste an API description or a cURL command'); ta.placeholder = 'Paste an OpenAPI file, a Postman collection or curl ...';
    f.appendChild(ta);
    const a = el('div', 'api-actions');
    a.appendChild(btn('Import pasted text', 'btn-primary', () => { if (!ta.value.trim()) { toast('Paste something first.'); return; } run({ kind: 'text', text: ta.value }); }));
    a.appendChild(btn('Choose a file...', 'btn-ghost', () => run({ kind: 'file' })));
    f.appendChild(a);
    const u = el('div', 'api-urlrow');
    const ui2 = input('api-url', '', null, 'URL of an OpenAPI file', 'https://host/v3/api-docs');
    u.appendChild(ui2);
    u.appendChild(btn('Fetch and import', 'btn-ghost', () => { if (!/^https?:\/\//i.test(ui2.value.trim())) { toast('Enter an http:// or https:// address.'); return; } run({ kind: 'url', url: ui2.value.trim() }); }));
    f.appendChild(u);
    const specs = S.st && S.st.detect ? S.st.detect.specs : [];
    if (specs.length) {
      f.appendChild(el('h3', 'api-h', 'Found in this project'));
      const l = el('div', 'api-actions');
      specs.forEach((s) => l.appendChild(btn(s, 'btn-ghost', () => run({ kind: 'project', path: s }), 'Import ' + s)));
      f.appendChild(l);
    }
    const c = el('div', 'api-actions api-dacts'); c.appendChild(btn('Close', 'btn-ghost', () => dlg.close())); f.appendChild(c);
    dlg.showModal();
    ta.focus();
  }

  async function scan() {
    const r = await act(() => call('apiScan'), null);
    if (!r) return;
    apply(r); S.side = 'endpoints'; paintSide(); paintBar();
    const s = r.scanned;
    toast(s.found ? `Found ${s.found} route${s.found === 1 ? '' : 's'} in ${s.files} source files. It reads annotations and decorators, so routes built at run time are missed.` : `No routes found in ${s.files} source files. Try importing an OpenAPI file.`);
  }
  async function exportAll() {
    const r = await act(() => call('apiExport'), null);
    if (r && !r.cancelled) toast(`Exported ${r.count} request${r.count === 1 ? '' : 's'}. Credentials are not included.`);
  }

  // -- the page ----------------------------------------------------------------------------------------------------------------------
  function paintBar() {
    const bar = ui.bar; if (!bar) return;
    bar.textContent = '';
    const st = S.st;
    const envBox = el('label', 'api-envsel'); envBox.appendChild(el('span', 'api-flabel', 'Environment'));
    envBox.appendChild(select([['', 'None']].concat(st ? st.envs.map((e) => [e.id, e.name]) : []), st ? st.activeEnv : '', (v) => act(async () => { apply(await call('apiEnvActive', { id: v })); paintBar(); }), 'Environment'));
    bar.appendChild(envBox);
    bar.appendChild(btn('Environments...', 'btn-ghost', envDialog));
    bar.appendChild(btn('Import...', 'btn-ghost', importDialog));
    bar.appendChild(btn('Scan project', 'btn-ghost', scan));
    bar.appendChild(btn('Export saved', 'btn-ghost', exportAll));
  }
  function paintHint() {
    const h = ui.hint; if (!h) return;
    const d = S.st && S.st.detect;
    h.textContent = !d ? '' : (d.backend ? `Back end found in this project: ${d.frameworks.join(', ') || 'OpenAPI file'}.${d.specs.length ? ' OpenAPI file: ' + d.specs[0] + '.' : ''}` : 'No back end was found in this project. The client still works with any URL.');
  }
  function paint() {
    if (!ui.root) return;
    if (S.err) { ui.root.textContent = ''; ui.root.appendChild(el('p', 'muted api-note', S.err)); return; }
    paintBar(); paintHint(); paintSide(); paintReq(); paintRes();
  }

  async function renderPage() {
    const body = hub.pageFrame('API client', 'API client', 'Send requests to your back end and read the answers. Nothing is sent until you press Send.');
    const page = body.closest('.page'); if (page) page.classList.add('api-page');
    ui.root = el('div', 'api-root'); body.appendChild(ui.root);
    ui.bar = el('div', 'page-toolbar api-bar'); ui.hint = el('p', 'muted small api-hint'); ui.hint.setAttribute('role', 'status');
    const grid = el('div', 'api-grid');
    ui.side = el('aside', 'api-side'); ui.side.setAttribute('aria-label', 'Endpoints, saved requests and history');
    const main = el('section', 'api-main'); main.setAttribute('aria-label', 'Request and response');
    ui.req = el('div', 'api-req'); ui.res = el('div', 'api-res'); ui.res.setAttribute('aria-live', 'polite');
    main.appendChild(ui.req); main.appendChild(el('h2', 'api-rh', 'Response')); main.appendChild(ui.res);
    grid.appendChild(ui.side); grid.appendChild(main);
    ui.root.appendChild(ui.bar); ui.root.appendChild(ui.hint); ui.root.appendChild(grid);
    paintBar(); paintReq(); paintRes();
    await load();
    if (!onPage()) return;
    if (S.err) { paint(); return; }
    paint();
  }

  // -- sidebar link: shown for back-end projects, hidden otherwise (the page stays open to any project through the palette) --------------
  const link = document.querySelector('.side-link[data-page="api"]');
  let lastRoot = null;
  async function refreshNav() {
    const r = rootNow();
    if (r === lastRoot) return;
    lastRoot = r;
    let d = null;
    try { const x = await api.apiDetect(); d = x && x.ok ? x.value : null; } catch { d = null; }
    if (link) { link.hidden = !(d && d.backend); link.title = 'API client'; }
    if (onPage()) { S.req = core.blank(); S.res = null; await load(); paint(); }
  }
  setInterval(() => { if (!document.hidden) refreshNav(); }, 3000);
  setTimeout(refreshNav, 600);

  hub.extraPages = hub.extraPages || {};
  hub.extraPages.api = renderPage;
  hub.api = { state: S, load, paint, open, send, envDialog, importDialog, refreshNav, askJade };
  (hub.paletteSources = hub.paletteSources || []).push(() => [
    { label: 'API client: send requests to the back end', group: 'App', hint: '', icon: 'api', run: () => hub.openPage('api') },
    { label: 'API client: import OpenAPI, Postman or cURL', group: 'App', hint: '', icon: 'api', run: () => { hub.openPage('api'); setTimeout(importDialog, 150); } },
  ]);
}());
