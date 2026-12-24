/* Jade Desktop: use any model. The model chip menu (search, recent models, per-provider status, Test) and Settings > Models
   (provider keys and base URLs, routes for sub-agents, Compare and the cheap helper model).
   Keys are typed here and sent to the main process, which stores them encrypted; they never come back. This file only learns
   "key set" and the last 4 characters. Every node is built with textContent. Pure helpers are exported for node tests. */
(function () {
  'use strict';

  const ROLES = [
    ['subagents', 'Sub-agents', 'Parallel mode: the agents that work on the pieces of a task. Empty means they use the session model.', true],
    ['compare', 'Compare', 'Compare: the runs that answer the same task side by side. A model typed in the Compare dialog still wins.', true],
    ['helper', 'Cheap model for helpers', 'Short side questions and the auto-review of approvals. Pick a small, fast model to save cost.', false],
  ];
  const PER_GROUP = 40;

  // -- pure helpers ------------------------------------------------------------------
  /** One word for the status of a provider: running / not running (local servers), key set / no key. */
  function statusInfo(p) {
    if (!p) return { label: 'unknown', kind: 'idle' };
    if (p.local || p.running !== undefined) return p.running ? { label: 'running', kind: 'pass' } : { label: 'not running', kind: 'fail' };
    if (p.key_set || p.keySet) return { label: 'key set', kind: 'pass' };
    if (p.optionalKey) return { label: p.base_url || p.baseUrl ? 'ready' : 'set a URL', kind: p.base_url || p.baseUrl ? 'pass' : 'idle' };
    return { label: 'no key', kind: 'idle' };
  }

  /** Models of one provider matching `q` (substring, any case), at most `cap`; `more` counts the rest. */
  function filterModels(models, q, cap = PER_GROUP) {
    const s = String(q || '').trim().toLowerCase();
    const all = (models || []).filter((m) => !s || String(m.id).toLowerCase().includes(s));
    return { items: all.slice(0, cap), more: Math.max(0, all.length - cap) };
  }

  /** Recent models that still match the search. */
  const filterRecents = (recents, q) => { const s = String(q || '').trim().toLowerCase(); return (recents || []).filter((r) => !s || `${r.provider} ${r.model}`.toLowerCase().includes(s)).slice(0, 6); };

  /** A route form to the payload main expects; `{error}` when a number is wrong. */
  function routeForm(f) {
    const out = { provider: f.provider || '', model: String(f.model || '').trim() };
    if (out.model && !out.provider) return { error: 'Choose a provider for the model.' };
    for (const [k, label, int, max] of [['maxTokens', 'Max tokens', true, 100000000], ['maxCost', 'Max cost', false, 100000], ['maxParallel', 'Max parallel', true, 8]]) {
      const raw = String(f[k] === undefined ? '' : f[k]).trim();
      if (!raw) continue;
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > max || (int && !Number.isInteger(n))) return { error: `${label} must be a ${int ? 'whole ' : ''}number from 0 to ${max}.` };
      if (n) out[k] = n;
    }
    return { value: out };
  }

  const pure = { ROLES, statusInfo, filterModels, filterRecents, routeForm, PER_GROUP };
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

  const S = { state: null, list: null, listAt: 0, loading: false, error: '', current: { provider: '', model: '' }, demo: null, menu: null, hosts: new Set() };
  const label = (id) => { const c = S.state && S.state.catalog.find((p) => p.id === id); return c ? c.label : id; };

  async function loadState() { try { S.state = await call('modelsState', {}); if (!S.current.model && S.state.current) S.current = { ...S.state.current }; } catch (e) { S.error = e.message; } }
  async function loadList(force) {
    if (S.demo && S.demo.providers) { S.list = S.demo.providers; S.listAt = Date.now(); return; }
    if (!force && S.list && Date.now() - S.listAt < 60000) return;
    S.loading = true; S.error = '';
    try { const r = await call('modelsList', {}); S.list = r.providers; S.state = r.state; S.recents = r.recents; S.listAt = Date.now(); } catch (e) { S.error = e.message; }
    S.loading = false;
  }
  const listed = (id) => (S.list || []).find((p) => p.id === id) || null;
  const recentList = () => (S.state && S.state.recent && S.state.recent.length ? S.state.recent : S.recents || []);

  // -- the chip menu ---------------------------------------------------------------------
  const chip = document.getElementById('model-meta');
  function setChip(model) { const n = document.getElementById('model-name'); if (n && model) n.textContent = model; }
  async function pick(provider, model) {
    const live = !!(hub.state && hub.state.session);
    try {
      S.state = await call('modelsPick', { provider, model, live });
      S.current = { provider, model };
      setChip(model);
      closeMenu(true);
      if (!live && typeof hub.useBackend === 'function') await hub.useBackend('api');
      else toast(`Model: ${label(provider)} \u00b7 ${model}`);
    } catch (e) { toast(e.message); setMsg(e.message, true); }
  }

  let msgEl = null;
  function setMsg(text, bad) { if (msgEl) { msgEl.textContent = text; msgEl.className = 'mdl-msg' + (text ? (bad ? ' bad' : ' ok') : ''); } }

  function groupNode(p, q) {
    const g = el('section', 'mdl-group');
    const st = statusInfo(p);
    const head = el('div', 'mdl-group-head');
    head.appendChild(el('span', 'mdl-dot ' + st.kind));
    head.appendChild(el('span', 'mdl-group-name', p.label || label(p.id)));
    head.appendChild(el('span', 'mdl-group-state', st.label));
    g.appendChild(head);
    const usable = st.kind === 'pass' || (p.id === 'custom' && (p.base_url || '').length > 0);
    const { items, more } = filterModels(p.models, q);
    if (!usable && !items.length) {
      g.appendChild(el('p', 'mdl-hint', p.local ? 'Start the server to list its models.' : 'Add a key in Settings \u203a Models.'));
      return g;
    }
    if (!usable) g.appendChild(el('p', 'mdl-hint', p.local ? 'The server is not running. These are common models.' : 'No key yet. These are common models.'));
    if (p.error && usable) g.appendChild(el('p', 'mdl-hint', 'Could not read the list: ' + p.error));
    items.forEach((m) => {
      const b = el('button', 'mdl-item' + (S.current.provider === p.id && S.current.model === m.id ? ' on' : ''));
      b.type = 'button'; b.dataset.provider = p.id; b.dataset.model = m.id;
      b.appendChild(el('span', 'mdl-item-name', m.id));
      if (m.price) b.appendChild(el('span', 'mdl-item-price', `$${m.price[0]} / $${m.price[1]}`));
      if (S.current.provider === p.id && S.current.model === m.id) b.setAttribute('aria-current', 'true');
      b.addEventListener('click', () => pick(p.id, m.id));
      g.appendChild(b);
    });
    if (more) g.appendChild(el('p', 'mdl-hint', `${more} more. Type to search.`));
    if (!items.length && usable) g.appendChild(el('p', 'mdl-hint', q ? 'No model matches.' : 'No models listed. Type a model id in Settings \u203a Models.'));
    return g;
  }

  function paintMenu() {
    const m = S.menu; if (!m) return;
    const q = m.input.value;
    m.body.textContent = '';
    const recents = filterRecents(recentList(), q);
    if (recents.length) {
      const g = el('section', 'mdl-group');
      g.appendChild(el('div', 'mdl-group-head')).appendChild(el('span', 'mdl-group-name', 'Recent'));
      recents.forEach((r) => {
        const b = el('button', 'mdl-item');
        b.type = 'button'; b.dataset.provider = r.provider; b.dataset.model = r.model;
        b.appendChild(el('span', 'mdl-item-name', r.model));
        b.appendChild(el('span', 'mdl-item-price', label(r.provider)));
        b.addEventListener('click', () => pick(r.provider, r.model));
        g.appendChild(b);
      });
      m.body.appendChild(g);
    }
    const catalog = (S.state && S.state.catalog) || [];
    const provs = catalog.map((c) => {
      const l = listed(c.id);
      const mine = (S.state && S.state.providers[c.id]) || {};
      return { id: c.id, label: c.label, models: l ? l.models : [], ...(l || {}), keySet: mine.keySet, optionalKey: c.optionalKey, baseUrl: mine.baseUrl };
    });
    provs.forEach((p) => m.body.appendChild(groupNode(p, q)));
    if (S.loading) m.body.appendChild(el('p', 'mdl-hint', 'Reading the model lists\u2026'));
    if (S.error && !S.list) m.body.appendChild(el('p', 'mdl-hint', S.error));
  }

  async function openMenu() {
    if (S.menu || !chip) return;
    const menu = el('div', 'mdl-menu');
    menu.setAttribute('role', 'dialog'); menu.setAttribute('aria-label', 'Choose a model');
    const input = el('input', 'field mdl-search');
    input.type = 'search'; input.placeholder = 'Search models'; input.autocomplete = 'off'; input.maxLength = 100;
    input.setAttribute('aria-label', 'Search models');
    const body = el('div', 'mdl-body');
    const foot = el('div', 'mdl-foot');
    msgEl = el('p', 'mdl-msg'); msgEl.setAttribute('role', 'status');
    const testBtn = button('Test', 'btn-ghost', async () => {
      const cur = S.current.provider ? S.current : (S.state && S.state.current) || S.current; // a bridge session reports no provider
      if (!cur.provider) { setMsg('Pick a model first.', true); return; }
      testBtn.disabled = true; setMsg('Testing\u2026', false);
      try {
        const r = S.demo && S.demo.test ? S.demo.test : await call('modelsTest', { provider: cur.provider, model: cur.model });
        setMsg(r.ok ? `${label(cur.provider)} \u00b7 ${r.model || cur.model} answered in ${r.ms} ms.` : (r.error || 'The test failed.'), !r.ok);
      } catch (e) { setMsg(e.message, true); }
      testBtn.disabled = false;
    });
    foot.appendChild(testBtn);
    foot.appendChild(button('Providers\u2026', 'btn-ghost', () => { closeMenu(true); if (hub.openPage) hub.openPage('settings', { tab: 'models' }); }));
    foot.appendChild(msgEl);
    menu.append(input, body, foot);
    document.body.appendChild(menu);
    const r = chip.getBoundingClientRect();
    menu.style.top = Math.round(r.bottom + 8) + 'px';
    menu.style.left = Math.max(8, Math.min(Math.round(r.left), window.innerWidth - 408)) + 'px';
    S.menu = { node: menu, input, body };
    chip.setAttribute('aria-expanded', 'true');
    input.addEventListener('input', paintMenu);
    menu.addEventListener('keydown', onMenuKey);
    document.addEventListener('mousedown', onOutside, true);
    if (!S.state) await loadState();
    paintMenu();
    input.focus();
    await loadList(false);
    paintMenu();
  }
  function closeMenu(focus) {
    if (!S.menu) return;
    S.menu.node.remove(); S.menu = null; msgEl = null;
    document.removeEventListener('mousedown', onOutside, true);
    if (chip) { chip.setAttribute('aria-expanded', 'false'); if (focus) chip.focus(); }
  }
  function onOutside(e) { if (S.menu && !S.menu.node.contains(e.target) && !(chip && chip.contains(e.target))) closeMenu(false); }
  function onMenuKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [S.menu.input, ...S.menu.body.querySelectorAll('.mdl-item')];
    const i = items.indexOf(document.activeElement);
    const n = items[Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (n) { e.preventDefault(); n.focus(); n.scrollIntoView({ block: 'nearest' }); }
  }
  if (chip) {
    chip.setAttribute('role', 'button'); chip.tabIndex = 0; chip.setAttribute('aria-haspopup', 'dialog'); chip.setAttribute('aria-expanded', 'false');
    chip.title = 'Choose a model';
    chip.classList.add('mdl-chip');
    const caret = el('span', 'mdl-caret', '\u25be'); caret.setAttribute('aria-hidden', 'true');
    chip.appendChild(caret);
    chip.addEventListener('click', () => (S.menu ? closeMenu(false) : openMenu()));
    chip.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (S.menu) closeMenu(false); else openMenu(); } });
  }
  if (api.onEvent) api.onEvent((ev) => { if (ev && ev.event === 'session' && ev.model) S.current = { provider: ev.provider || (ev.backend === 'api' ? S.current.provider : ''), model: ev.model }; });

  // -- Settings > Models -----------------------------------------------------------------
  let uid = 0;
  function field(text, input, hint) {
    const w = el('div', 'mdl-field');
    uid += 1; input.id = 'mdl-f-' + uid;
    const l = el('label', 'mdl-label', text); l.htmlFor = input.id;
    w.append(l, input);
    if (hint) { const h = el('p', 'muted small', hint); h.id = input.id + '-h'; input.setAttribute('aria-describedby', h.id); w.appendChild(h); }
    return w;
  }
  const input = (type, value, ph, max) => { const i = el('input', 'field'); i.type = type; i.value = value || ''; if (ph) i.placeholder = ph; i.maxLength = max || 300; i.autocomplete = 'off'; i.spellcheck = false; return i; };

  function providerCard(c) {
    const mine = S.state.providers[c.id] || {};
    const card = el('section', 'mdl-card');
    const head = el('div', 'mdl-card-head');
    head.appendChild(el('h3', 'mdl-card-title', c.label));
    const l = listed(c.id) || {};
    const st = statusInfo({ ...l, keySet: mine.keySet, optionalKey: c.optionalKey, baseUrl: mine.baseUrl });
    head.appendChild(el('span', 'pn-chip c-' + st.kind, st.label));
    card.appendChild(head);
    if (c.help) card.appendChild(el('p', 'muted small', c.help));
    let key = null, base = null;
    if (c.key) {
      key = input('password', '', mine.keySet ? `Saved \u2022\u2022\u2022\u2022${mine.hint || ''}. Type to replace.` : (c.optionalKey ? 'API key (optional)' : 'API key'), 500);
      card.appendChild(field('API key', key));
    } else card.appendChild(el('p', 'muted small', 'No key needed. Jade talks to the server on this computer.'));
    if (c.base) { base = input('text', mine.baseUrl, c.placeholder, 300); card.appendChild(field('Base URL', base)); }
    const out = el('p', 'mdl-msg'); out.setAttribute('role', 'status');
    const actions = el('div', 'mdl-actions');
    const save = button('Save', 'btn-primary', async () => {
      const payload = { id: c.id };
      if (key && key.value) payload.key = key.value.trim();
      if (base) payload.baseUrl = base.value.trim();
      try { S.state = await call('modelsSave', payload); S.list = null; out.textContent = 'Saved.'; out.className = 'mdl-msg ok'; paintAll(); } catch (e) { out.textContent = e.message; out.className = 'mdl-msg bad'; }
    });
    actions.appendChild(save);
    if (c.key && mine.keySet) actions.appendChild(button('Remove key', 'btn-ghost', async () => { try { S.state = await call('modelsSave', { id: c.id, clearKey: true }); S.list = null; paintAll(); } catch (e) { out.textContent = e.message; out.className = 'mdl-msg bad'; } }));
    actions.appendChild(button('Test', 'btn-ghost', async () => {
      out.textContent = 'Testing\u2026'; out.className = 'mdl-msg';
      try {
        const r = S.demo && S.demo.test ? S.demo.test : await call('modelsTest', { provider: c.id });
        out.textContent = r.ok ? `Works. ${r.model || ''} answered in ${r.ms} ms.` : (r.error || 'The test failed.');
        out.className = 'mdl-msg ' + (r.ok ? 'ok' : 'bad');
      } catch (e) { out.textContent = e.message; out.className = 'mdl-msg bad'; }
    }));
    card.append(actions, out);
    return card;
  }

  function routeCard(role, title, help, parallel, forms) {
    const saved = (S.state.routes && S.state.routes[role]) || {};
    const f = forms[role] = { ...saved, ...(forms[role] || {}) };
    const card = el('section', 'mdl-card mdl-route');
    card.dataset.role = role;
    card.appendChild(el('h3', 'mdl-card-title', title));
    card.appendChild(el('p', 'muted small', help));
    const row = el('div', 'mdl-row');
    const sel = el('select', 'field');
    [['', 'Session model'], ...S.state.catalog.map((c) => [c.id, c.label])].forEach(([v, t]) => { const o = el('option', null, t); o.value = v; sel.appendChild(o); });
    sel.value = f.provider || '';
    const model = input('text', f.model, 'model id', 200);
    const dl = el('datalist'); uid += 1; dl.id = 'mdl-dl-' + uid; model.setAttribute('list', dl.id);
    const fill = () => { dl.textContent = ''; const l = listed(sel.value); ((l && l.models) || []).slice(0, 200).forEach((m) => { const o = el('option'); o.value = m.id; dl.appendChild(o); }); };
    fill();
    sel.addEventListener('change', () => { f.provider = sel.value; fill(); });
    model.addEventListener('input', () => { f.model = model.value; });
    const fp = field('Provider', sel); fp.style.flex = '1 1 120px';
    const fm = field('Model', model); fm.style.flex = '2 1 200px';
    row.append(fp, fm, dl);
    card.appendChild(row);
    const lim = el('div', 'mdl-row');
    const mt = input('number', f.maxTokens || '', 'no limit', 12); mt.min = '0'; mt.step = '1000';
    const mc = input('number', f.maxCost || '', 'no limit', 12); mc.min = '0'; mc.step = '0.1';
    mt.addEventListener('input', () => { f.maxTokens = mt.value; });
    mc.addEventListener('input', () => { f.maxCost = mc.value; });
    lim.append(field('Max tokens per run', mt), field('Max cost per run (USD)', mc));
    if (parallel) {
      const mp = input('number', f.maxParallel || '', '8', 2); mp.min = '1'; mp.max = '8'; mp.step = '1';
      mp.addEventListener('input', () => { f.maxParallel = mp.value; });
      lim.appendChild(field('Max parallel', mp, 'How many run at once.'));
    }
    card.appendChild(lim);
    return card;
  }

  function paintView(v) {
    const root = v.root; root.textContent = '';
    if (!S.state) { root.appendChild(el('p', 'muted', S.error || 'Loading\u2026')); return; }
    if (!S.state.encryption) root.appendChild(el('p', 'mcp-banner warn', 'Secure storage is not available here, so keys cannot be saved. Set them as environment variables instead (OPENROUTER_API_KEY, GEMINI_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY).'));
    root.appendChild(el('h2', 'mdl-h', 'Providers'));
    root.appendChild(el('p', 'muted', 'Use any model. Keys are encrypted on this computer and never shown again. The terminal app reads the same keys from environment variables.'));
    const grid = el('div', 'mdl-grid');
    S.state.catalog.forEach((c) => grid.appendChild(providerCard(c)));
    root.appendChild(grid);
    root.appendChild(el('h2', 'mdl-h', 'Subagents'));
    root.appendChild(el('p', 'muted', 'Choose which model each kind of helper uses, with its own limits. Anything left empty falls back to the session model.'));
    const forms = v.forms = v.forms || {};
    const routes = el('div', 'mdl-grid');
    ROLES.forEach(([role, title, help, parallel]) => routes.appendChild(routeCard(role, title, help, parallel, forms)));
    root.appendChild(routes);
    const out = el('p', 'mdl-msg'); out.setAttribute('role', 'status');
    const actions = el('div', 'mdl-actions');
    actions.appendChild(button('Save routes', 'btn-primary', async () => {
      const payload = {};
      for (const [role] of ROLES) {
        const r = routeForm(forms[role] || {});
        if (r.error) { out.textContent = r.error; out.className = 'mdl-msg bad'; return; }
        payload[role] = r.value;
      }
      try { S.state = await call('modelsRoutes', payload); v.forms = null; out.textContent = 'Saved. Running sessions use these routes from the next turn.'; out.className = 'mdl-msg ok'; } catch (e) { out.textContent = e.message; out.className = 'mdl-msg bad'; }
    }));
    actions.appendChild(out);
    root.appendChild(actions);
  }
  function paintAll() { for (const v of [...S.hosts]) { if (!v.root.isConnected) { S.hosts.delete(v); continue; } paintView(v); } }

  async function renderInto(host) {
    host.textContent = '';
    const root = el('div', 'mdl-root');
    host.appendChild(root);
    const view = { root, forms: null };
    S.hosts.add(view);
    paintView(view);
    if (!S.state) await loadState();
    paintView(view);
    await loadList(false);
    paintView(view);
  }

  hub.models = {
    renderInto, openMenu, closeMenu, pure,
    /** Evidence tour only: fixed provider lists and a test result, no engine request and no network. */
    demo: (d) => { S.demo = d; S.list = d && d.providers ? d.providers : null; S.listAt = 0; },
  };
})();
