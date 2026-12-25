/* Jade Desktop: full pages (Memory, Skills, Settings). Loaded after app.js.
   Opens from the sidebar links or from other code with window.jadeApp.openPage(name, opts).
   Talks only to window.jade (the preload bridge). Every node is built with textContent; no innerHTML. */
(function () {
  'use strict';
  const api = window.jade;
  const md = window.JadeMarkdown;
  const host = document.getElementById('page-host');
  if (!api || !host) return;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const J = (window.jadeApp = window.jadeApp || {});
  const appState = () => (typeof J.getState === 'function' ? J.getState() : {}) || {};

  const REPO = 'https://github.com/julianoalvescode/jade-agent';
  const PAGES = ['chat', 'memory', 'skills', 'board', 'settings', 'connections'];
  const NICE = { claude: 'Claude Code', codex: 'Codex', kiro: 'Kiro', api: 'API key', auto: 'Ask me every time', gemini: 'Gemini CLI', opencode: 'OpenCode', copilot: 'Copilot CLI', aider: 'Aider', goose: 'Goose', amp: 'Amp', qwen: 'Qwen Code', grok: 'Grok Build', custom: 'Custom CLI' };
  const DEFAULT_PREFS = { fontSize: 'm', density: 'comfortable', reduceMotion: false, rememberChoice: false, defaultAccess: 'read', agentsMode: 'single', agentsMax: 3 };

  let prefs = { ...DEFAULT_PREFS };
  let current = 'chat';
  let returnFocus = null;
  let seq = 0; // drops answers that arrive after the user moved on

  // -- tiny emitter (additive: another module may already provide on/emit) -----------------------
  const listeners = {};
  if (typeof J.on !== 'function') J.on = (name, fn) => { (listeners[name] = listeners[name] || []).push(fn); return () => { listeners[name] = (listeners[name] || []).filter((f) => f !== fn); }; };
  if (typeof J.emit !== 'function') J.emit = (name, data) => { (listeners[name] || []).forEach((f) => { try { f(data); } catch (e) { console.warn(e); } }); };

  // -- helpers -----------------------------------------------------------------------------------
  async function call(name, payload) {
    const r = await api[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  function toast(text) {
    const t = $('toast');
    if (!t) return;
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('show'), 3200);
  }
  const rootArg = () => { const r = appState().root; return r ? { root: r } : {}; };
  function openLink(url) { call('openExternal', { url }).catch((e) => toast(e.message)); }
  function linkButton(text, url) {
    const b = el('button', 'link-btn', text);
    b.type = 'button';
    b.addEventListener('click', () => openLink(url));
    return b;
  }

  // -- halftone art (same dot style as the chat banner, drawn from a small function) -----------------
  const tok = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim(); // --ht-dot, --ht-bg: the theme's art colors
  const arts = new Set(); // live canvases: a theme change draws them again
  const SHAPES = {
    rings: (x, y, c) => { const d = Math.hypot(x - c.x, y - c.y); return Math.max(0, (0.5 + 0.5 * Math.cos(d * 0.7)) * Math.max(0, 1 - d / (c.r * 1.2))); },
    waves: (x, y, c) => Math.max(0, (Math.sin(x * 0.45 + y * 0.25) + Math.sin(y * 0.6) + 2) / 4 * Math.max(0, 1 - Math.abs(x - c.x) / (c.r * 1.6))),
    blob: (x, y, c) => Math.max(0, 1 - Math.hypot(x - c.x, y - c.y) / c.r),
    grid: (x, y, c) => { const g = (Math.sin(x * 0.9) * Math.sin(y * 0.9) + 1) / 2; return g * Math.max(0, 1 - Math.hypot(x - c.x, (y - c.y) * 1.4) / (c.r * 1.3)); },
  };
  function art(shape, extra) {
    const wrap = el('div', 'page-art' + (extra ? ' ' + extra : ''));
    wrap.setAttribute('aria-hidden', 'true');
    const canvas = el('canvas');
    wrap.appendChild(canvas);
    canvas.dataset.shape = shape;
    paintArt(canvas);
    arts.add(canvas);
    return wrap;
  }
  function paintArt(canvas) {
    const shape = canvas.dataset.shape;
    const cell = 6, cols = 40, rows = 14, dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = cols * cell * dpr; canvas.height = rows * cell * dpr;
    const c = canvas.getContext('2d');
    if (!c) return;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = tok('--ht-bg'); c.fillRect(0, 0, cols * cell, rows * cell);
    c.fillStyle = tok('--ht-dot');
    const fn = SHAPES[shape] || SHAPES.blob;
    const ctr = { x: cols / 2, y: rows / 2, r: rows * 0.9 };
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const k = Math.min(1, fn(x, y, ctr));
        if (k < 0.06) continue;
        c.beginPath(); c.arc((x + 0.5) * cell, (y + 0.5) * cell, (cell / 2) * 1.05 * Math.sqrt(k), 0, 7); c.fill();
      }
    }
  }
  window.addEventListener('jade-theme', () => arts.forEach((cv) => { if (cv.isConnected) paintArt(cv); else arts.delete(cv); }));
  function stateBox(shape, title, text, action) {
    const box = el('div', 'page-state');
    box.appendChild(art(shape));
    box.appendChild(el('h2', 'page-state-title', title));
    if (text) box.appendChild(el('p', 'muted', text));
    if (action) box.appendChild(action);
    return box;
  }
  function loadingBox(text) {
    const b = stateBox('blob', text, '');
    b.classList.add('loading');
    b.setAttribute('role', 'status');
    return b;
  }
  function button(text, cls, fn) {
    const b = el('button', 'btn ' + (cls || 'btn-ghost'), text);
    b.type = 'button';
    if (fn) b.addEventListener('click', fn);
    return b;
  }

  // -- shell -------------------------------------------------------------------------------------
  let body = null;
  function frame(label, title, lead) {
    host.textContent = '';
    const page = el('section', 'page');
    page.setAttribute('aria-labelledby', 'page-title');
    const head = el('header', 'page-head');
    head.appendChild(el('p', 'label', label));
    const h = el('h1', '', title);
    h.id = 'page-title';
    h.tabIndex = -1;
    head.appendChild(h);
    if (lead) head.appendChild(el('p', 'page-lead', lead));
    const close = button('Back to chat', 'btn-ghost page-close', () => closePage());
    head.appendChild(close);
    page.appendChild(head);
    body = el('div', 'page-body');
    page.appendChild(body);
    host.appendChild(page);
    return body;
  }
  function markNav(name) {
    document.querySelectorAll('[data-page]').forEach((b) => {
      if (b.dataset.page === name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
  }
  function closePage(focusComposer) {
    if (current === 'chat') return;
    current = 'chat';
    seq += 1;
    host.hidden = true;
    host.textContent = '';
    const m = $('main');
    if (m) m.hidden = false;
    markNav('chat');
    const target = focusComposer === false ? null : (returnFocus && document.contains(returnFocus) ? returnFocus : $('composer-input'));
    if (target) target.focus();
    J.emit('page', 'chat');
  }
  function openPage(name, opts) {
    if (!PAGES.includes(name) && !(J.extraPages && J.extraPages[name])) return false;
    if (name === 'chat') { closePage(); return true; }
    if (current === 'chat') returnFocus = document.activeElement;
    current = name;
    seq += 1;
    host.hidden = false;
    const m = $('main');
    if (m) m.hidden = true;
    markNav(name);
    if (name === 'memory') renderMemory();
    else if (name === 'skills') renderSkills(opts && opts.skill);
    else if (name === 'board') { const b = frame('Board', 'Board', 'Chats and sub-agents by state. Click a card to open it.'); if (J.boardPage) J.boardPage(b); }
    else if (name === 'connections') renderConnections();
    else if (J.extraPages && J.extraPages[name]) J.extraPages[name](opts);
    else renderSettings(opts && opts.tab);
    const h = $('page-title');
    if (h) h.focus();
    J.emit('page', name);
    return true;
  }
  J.openPage = openPage;
  J.pageFrame = frame; // other features (features/auto.js) draw their own page into the same frame
  J.closePage = () => closePage();
  J.currentPage = () => current;

  document.addEventListener('click', (ev) => {
    const b = ev.target.closest && ev.target.closest('[data-page]');
    if (b) { ev.preventDefault(); openPage(b.dataset.page); }
  });
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || current === 'chat' || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    e.stopImmediatePropagation(); // do not let app.js treat this Esc as "stop the task"
    if (current === 'skills' && skillView) { renderSkills(); return; }
    closePage();
  }, true);

  // -- Memory ------------------------------------------------------------------------------------
  const KINDS = ['project', 'decision', 'lesson', 'glossary', 'question', 'flow', 'handoff', 'example'];
  const mem = { query: '', kind: '', all: false };
  function renderMemory() {
    const b = frame('Memory', 'Project memory', 'What Jade remembers about this project: decisions, lessons and handoffs. Jade writes entries at the end of each session; this page only reads them.');
    if (J.learn) J.learn.memoryYou(b); // Memory > You: the user profile (features/learn.js)
    const bar = el('div', 'page-toolbar');
    const sLabel = el('label', 'sr-only', 'Search memory');
    sLabel.htmlFor = 'mem-search';
    const search = el('input', 'field');
    search.type = 'search'; search.id = 'mem-search'; search.placeholder = 'Search memory\u2026'; search.value = mem.query; search.maxLength = 300; search.autocomplete = 'off';
    const kLabel = el('label', 'sr-only', 'Kind');
    kLabel.htmlFor = 'mem-kind';
    const kind = el('select', 'field');
    kind.id = 'mem-kind';
    [['', 'All kinds'], ...KINDS.map((k) => [k, k])].forEach(([v, t]) => { const o = el('option', '', t); o.value = v; kind.appendChild(o); });
    kind.value = mem.kind;
    const closedLabel = el('label', 'check');
    const closed = el('input'); closed.type = 'checkbox'; closed.checked = mem.all;
    closedLabel.appendChild(closed); closedLabel.appendChild(document.createTextNode(' Include closed'));
    const refresh = button('Refresh', 'btn-ghost', () => load());
    [sLabel, search, kLabel, kind, closedLabel, refresh].forEach((n) => bar.appendChild(n));
    b.appendChild(bar);
    const count = el('p', 'page-count muted small');
    count.setAttribute('role', 'status');
    b.appendChild(count);
    const list = el('div', 'mem-list');
    b.appendChild(list);

    let timer;
    search.addEventListener('input', () => { mem.query = search.value; clearTimeout(timer); timer = setTimeout(load, 250); });
    kind.addEventListener('change', () => { mem.kind = kind.value; load(); });
    closed.addEventListener('change', () => { mem.all = closed.checked; load(); });

    async function load() {
      const mine = ++seq;
      list.textContent = '';
      count.textContent = '';
      if (!appState().root) {
        list.appendChild(stateBox('rings', 'Choose a project first', 'Memory is stored per project. Pick a folder in the sidebar, then come back.', button('Back to chat', 'btn-primary', () => closePage())));
        return;
      }
      list.appendChild(loadingBox('Reading memory\u2026'));
      try {
        const q = mem.query.trim();
        const payload = { ...rootArg(), ...(mem.kind ? { kind: mem.kind } : {}) };
        const r = q ? await call('memorySearch', { ...payload, query: q }) : await call('memoryList', { ...payload, ...(mem.all ? { all: true } : {}) });
        if (mine !== seq) return;
        list.textContent = '';
        const rows = r.entries || [];
        count.textContent = rows.length ? `${rows.length} ${rows.length === 1 ? 'entry' : 'entries'}${q ? ` for \u201c${q}\u201d` : ''}` : '';
        if (!rows.length) {
          list.appendChild(q ? stateBox('waves', 'No match', `Nothing in memory matches \u201c${q}\u201d.`) : stateBox('rings', 'Nothing remembered yet', 'When a session ends, Jade saves what it did and what is next. It will show up here.'));
          return;
        }
        rows.forEach((e) => list.appendChild(memCard(e)));
      } catch (err) {
        if (mine !== seq) return;
        list.textContent = '';
        list.appendChild(stateBox('grid', 'Could not read memory', err.message, button('Try again', 'btn-primary', () => load())));
      }
    }
    load();
  }
  function memCard(e) {
    const card = el('article', 'mem-card');
    const top = el('div', 'mem-top');
    top.appendChild(el('span', 'st st-idle', e.kind));
    top.appendChild(el('h3', 'mem-title', e.title));
    const when = el('time', 'mem-date', (e.updated_at || e.created_at || '').replace('T', ' ').slice(0, 16));
    top.appendChild(when);
    card.appendChild(top);
    if (e.body) {
      const p = el('p', 'mem-body clamp', e.body);
      card.appendChild(p);
      if (e.body.length > 220 || e.body.includes('\n')) {
        const t = el('button', 'link-btn', 'Show more');
        t.type = 'button';
        t.setAttribute('aria-expanded', 'false');
        t.addEventListener('click', () => { const open = p.classList.toggle('clamp') === false; t.textContent = open ? 'Show less' : 'Show more'; t.setAttribute('aria-expanded', String(open)); });
        card.appendChild(t);
      }
    }
    const meta = [e.source, e.scope, e.status && e.status !== 'active' ? e.status : '', '#' + e.id].filter(Boolean).join(' \u00b7 ');
    card.appendChild(el('p', 'mem-meta', meta));
    return card;
  }

  // -- Skills ------------------------------------------------------------------------------------
  let skillList = null;
  let skillView = null;
  const skillQuery = { q: '' };
  async function renderSkills(openName) {
    skillView = null;
    const b = frame('Skills', 'Skills', 'The skills Jade can load, found in your project, your home folder and the ones that ship with Jade. Read only.');
    const mine = ++seq;
    b.appendChild(loadingBox('Looking for skills\u2026'));
    try {
      if (!skillList) skillList = (await call('skillsList', rootArg())).skills || [];
    } catch (err) {
      if (mine !== seq) return;
      b.textContent = '';
      b.appendChild(stateBox('grid', 'Could not list skills', err.message, button('Try again', 'btn-primary', () => renderSkills())));
      return;
    }
    if (mine !== seq) return;
    b.textContent = '';
    if (openName) { openSkill(openName, b); return; }
    const bar = el('div', 'page-toolbar');
    const l = el('label', 'sr-only', 'Search skills'); l.htmlFor = 'skill-search';
    const search = el('input', 'field'); search.type = 'search'; search.id = 'skill-search'; search.placeholder = 'Search skills\u2026'; search.value = skillQuery.q; search.maxLength = 100; search.autocomplete = 'off';
    bar.appendChild(l); bar.appendChild(search);
    const refresh = button('Rescan', 'btn-ghost', () => { skillList = null; renderSkills(); });
    bar.appendChild(refresh);
    b.appendChild(bar);
    const count = el('p', 'page-count muted small'); count.setAttribute('role', 'status');
    b.appendChild(count);
    const grid = el('div', 'skill-grid');
    b.appendChild(grid);
    const draw = () => {
      skillQuery.q = search.value;
      const q = search.value.trim().toLowerCase();
      const rows = skillList.filter((s) => !q || (s.name + ' ' + s.description + ' ' + s.source).toLowerCase().includes(q));
      grid.textContent = '';
      count.textContent = `${rows.length} of ${skillList.length} skills`;
      if (!rows.length) { grid.appendChild(skillList.length ? stateBox('waves', 'No match', `No skill matches \u201c${search.value.trim()}\u201d.`) : stateBox('grid', 'No skills found', 'Put a skill folder with a SKILL.md in .claude/skills or skills inside your project.')); return; }
      rows.forEach((s) => {
        const card = el('button', 'skill-card');
        card.type = 'button';
        card.setAttribute('aria-label', `Open skill ${s.name}`);
        const top = el('span', 'skill-top');
        top.appendChild(el('span', 'skill-name', s.name));
        top.appendChild(el('span', 'st st-idle', s.source));
        card.appendChild(top);
        card.appendChild(el('span', 'skill-desc', s.description || 'No description.'));
        card.appendChild(el('span', 'skill-path', s.path));
        card.addEventListener('click', () => openSkill(s.name, b));
        grid.appendChild(card);
      });
    };
    search.addEventListener('input', draw);
    draw();
    if (J.learn) J.learn.skillsTabs(b); // Installed | Learned tabs (features/learn.js)
  }
  async function openSkill(name, b) {
    const mine = ++seq;
    b.textContent = '';
    skillView = name;
    const back = button('\u2190 All skills', 'btn-ghost', () => renderSkills());
    b.appendChild(back);
    const box = el('div', 'skill-doc-wrap');
    b.appendChild(box);
    box.appendChild(loadingBox('Opening ' + name + '\u2026'));
    try {
      const r = await call('skillRead', { ...rootArg(), name });
      if (mine !== seq) return;
      box.textContent = '';
      const head = el('div', 'skill-doc-head');
      head.appendChild(el('h2', 'skill-doc-name', r.name));
      head.appendChild(el('span', 'st st-idle', r.source));
      box.appendChild(head);
      if (r.description) box.appendChild(el('p', 'muted', r.description));
      const doc = el('div', 'answer skill-doc');
      md.render(document, md.parse(r.body || ''), doc, { copy: (text) => call('copy', { text }).then(() => toast('Copied')).catch((e) => toast(e.message)) });
      doc.querySelectorAll('a[data-href]').forEach((a) => a.addEventListener('click', (ev) => { ev.preventDefault(); openLink(a.dataset.href); }));
      box.appendChild(doc);
      const h = $('page-title'); if (h) h.focus();
    } catch (err) {
      if (mine !== seq) return;
      box.textContent = '';
      box.appendChild(stateBox('grid', 'Could not open this skill', err.message, button('Back', 'btn-primary', () => renderSkills())));
    }
  }

  // -- Connections (GitHub and Azure DevOps; the page itself lives in features/connect.js) -------------------
  function renderConnections() {
    const b = frame('Connections', 'Connections', 'GitHub uses your own gh login and Azure DevOps a token from an environment variable. Jira, Figma and Datadog keep their credentials encrypted on this computer, in the same place as the MCP servers.');
    if (J.connect) J.connect.renderPage(b);
    else b.appendChild(stateBox('grid', 'Connections are not available', 'The Connections module did not load.'));
  }

  // -- Settings ----------------------------------------------------------------------------------
  const TABS = [['general', 'General'], ['appearance', 'Appearance'], ['engine', 'Engine'], ['connections', 'Connections'], ['models', 'Models'], ['mcp', 'MCP servers'], ['security', 'Security'], ['about', 'About']];
  let tab = 'general';
  let doctorRows = null;
  let doctorBox = null;

  function renderSettings(want) {
    if (want && TABS.some((t) => t[0] === want)) tab = want;
    const b = frame('Settings', 'Settings', 'How Jade starts, looks and runs on this computer. Changes apply at once.');
    const tabs = el('div', 'tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Settings sections');
    const panel = el('div', 'tab-panel');
    panel.setAttribute('role', 'tabpanel');
    panel.tabIndex = 0;
    const btns = TABS.map(([id, label]) => {
      const t = el('button', 'tab', label);
      t.type = 'button'; t.id = 'tab-' + id; t.setAttribute('role', 'tab'); t.setAttribute('aria-controls', 'tab-panel');
      t.addEventListener('click', () => select(id));
      t.addEventListener('keydown', (e) => {
        const i = TABS.findIndex((x) => x[0] === tab);
        const n = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: TABS.length - 1 }[e.key];
        if (n === undefined) return;
        e.preventDefault();
        select(TABS[(n + TABS.length) % TABS.length][0], true);
      });
      tabs.appendChild(t);
      return t;
    });
    panel.id = 'tab-panel';
    b.appendChild(tabs);
    b.appendChild(panel);
    function select(id, focus) {
      tab = id;
      seq += 1;
      doctorBox = null;
      btns.forEach((t, i) => { const on = TABS[i][0] === id; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; if (on && focus) t.focus(); });
      panel.setAttribute('aria-labelledby', 'tab-' + id);
      panel.textContent = '';
      ({ general: tabGeneral, appearance: tabAppearance, engine: tabEngine, connections: (p) => { if (J.connect) J.connect.renderSettings(p); }, models: (p) => { if (J.models) J.models.renderInto(p); else p.appendChild(el('p', 'muted', 'The models module did not load.')); }, mcp: (p) => { if (J.mcp) J.mcp.renderInto(p); else p.appendChild(el('p', 'muted', 'The MCP servers module did not load.')); }, security: tabSecurity, about: tabAbout })[id](panel);
    }
    select(tab);
  }

  function row(label, hint, control) {
    const r = el('div', 'set-row');
    const t = el('div', 'set-text');
    t.appendChild(el('p', 'set-label', label));
    if (hint) t.appendChild(el('p', 'set-hint muted small', hint));
    r.appendChild(t);
    r.appendChild(control);
    return r;
  }
  function seg(label, options, value, onPick) {
    const g = el('div', 'seg');
    g.setAttribute('role', 'radiogroup');
    g.setAttribute('aria-label', label);
    const items = options.map(([v, text, title]) => {
      const b = el('button', 'seg-btn', text);
      b.type = 'button'; b.setAttribute('role', 'radio'); b.dataset.value = v;
      if (title) b.title = title;
      return b;
    });
    const paint = (val) => items.forEach((b) => { const on = b.dataset.value === val; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; });
    items.forEach((b, i) => {
      b.addEventListener('click', () => { paint(b.dataset.value); onPick(b.dataset.value); });
      b.addEventListener('keydown', (e) => {
        const n = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1 }[e.key];
        if (n === undefined) return;
        e.preventDefault();
        const t = items[(n + items.length) % items.length];
        t.focus(); t.click();
      });
      g.appendChild(b);
    });
    paint(value);
    return g;
  }
  function check(text, checked, onChange) {
    const l = el('label', 'check');
    const i = el('input'); i.type = 'checkbox'; i.checked = checked;
    i.addEventListener('change', () => onChange(i.checked));
    l.appendChild(i);
    l.appendChild(document.createTextNode(' ' + text));
    return l;
  }
  async function savePrefs(patch) {
    const before = { ...prefs };
    prefs = { ...prefs, ...patch };
    applyPrefs();
    try { prefs = { ...DEFAULT_PREFS, ...(await call('settingsSet', patch)) }; applyPrefs(); if (J.agents && ('agentsMode' in patch || 'agentsMax' in patch)) J.agents.setDefault(prefs.agentsMode, prefs.agentsMax); }
    catch (e) { prefs = before; applyPrefs(); toast(e.message); }
  }

  function tabGeneral(p) {
    const sel = el('select', 'field');
    sel.setAttribute('aria-label', 'Default AI');
    ['auto', 'claude', 'codex', 'kiro', 'gemini', 'opencode', 'copilot', 'aider', 'goose', 'amp', 'qwen', 'grok', 'custom', 'api'].forEach((n) => { const o = el('option', '', NICE[n]); o.value = n; sel.appendChild(o); });
    sel.value = appState().saved || 'auto';
    sel.addEventListener('change', () => call('rememberBackend', { backend: sel.value }).then(() => toast('Default AI saved.')).catch((e) => { toast(e.message); sel.value = appState().saved || 'auto'; }));
    p.appendChild(row('Default AI', 'The AI Jade picks for a new chat. \u201cAsk me every time\u201d shows the picker instead.', sel));
    p.appendChild(row('Remember my choice', 'Tick \u201cRemember this choice\u201d by default in the AI picker.', check('On', prefs.rememberChoice, (v) => savePrefs({ rememberChoice: v }))));
    p.appendChild(row('Default permission mode', 'Mode a new chat starts in. yolo is never a default; it always asks for confirmation.',
      seg('Default permission mode', [['read', 'plan', 'Read and plan only'], ['edit', 'auto', 'May edit files in the project']], prefs.defaultAccess, (v) => savePrefs({ defaultAccess: v }))));
    p.appendChild(row('Agents', 'How a new chat starts. Single: one agent does everything. Parallel: Jade splits the task and runs sub-agents at the same time.',
      seg('Agents', [['single', 'single', 'One agent'], ['parallel', 'parallel', 'Sub-agents at the same time']], prefs.agentsMode, (v) => savePrefs({ agentsMode: v }))));
    p.appendChild(row('Parallel agents at most', 'The most sub-agents that run at once in parallel mode.',
      seg('Maximum parallel agents', [['2', '2'], ['3', '3'], ['4', '4']], String(prefs.agentsMax), (v) => savePrefs({ agentsMax: Number(v) }))));
    p.appendChild(row('Language', 'The interface is in English.', el('p', 'set-static', 'English')));
    if (J.learn) J.learn.settingsRows().forEach((r) => p.appendChild(r)); // learning loop settings (features/learn.js)
    if (J.projects && J.projects.settingRows) J.projects.settingRows().forEach((r) => p.appendChild(r)); // Projects rail: side, density (features/projects.js)
  }

  function tabAppearance(p) {
    if (J.themes) { const box = el('div', 'th-picker'); p.appendChild(box); J.themes.renderPicker(box); } // theme picker (features/themes.js)
    p.appendChild(row('Font size', 'Text size in the chat and on these pages.',
      seg('Font size', [['s', 'S', 'Small'], ['m', 'M', 'Medium'], ['l', 'L', 'Large']], prefs.fontSize, (v) => savePrefs({ fontSize: v }))));
    p.appendChild(row('Density', 'Compact fits more on the screen.',
      seg('Density', [['comfortable', 'Comfortable'], ['compact', 'Compact']], prefs.density, (v) => savePrefs({ density: v }))));
    p.appendChild(row('Reduce motion', 'Turns off animations. Also follows your system setting.', check('On', prefs.reduceMotion, (v) => savePrefs({ reduceMotion: v }))));
    const prev = el('div', 'set-preview');
    prev.appendChild(el('p', 'label', 'Preview'));
    prev.appendChild(el('p', '', 'Jade shows its work: each answer comes with the team\u2019s critique and a verdict.'));
    p.appendChild(prev);
  }

  function factList(pairs) {
    const dl = el('dl', 'facts');
    pairs.forEach(([k, v]) => { dl.appendChild(el('dt', '', k)); dl.appendChild(el('dd', '', v === undefined || v === null || v === '' ? '-' : v)); });
    return dl;
  }
  async function tabEngine(p) {
    const mine = seq;
    const factsBox = el('div');
    p.appendChild(factsBox);
    const paintFacts = async () => {
      const st = await call('status').catch(() => ({}));
      if (mine !== seq) return;
      factsBox.textContent = '';
      factsBox.appendChild(factList([['Engine', st.engine], ['Python', st.python ? 'version ' + st.python : 'not found'], ['Python command', st.pythonCmd], ['Jade', st.version], ['Project', appState().root]]));
    };
    await paintFacts();
    const actions = el('div', 'set-actions');
    actions.appendChild(button('Choose python.exe\u2026', 'btn-ghost', () => call('pickPython').then((x) => { if (x) { toast('Saved. Press Restart engine.'); paintFacts(); } }).catch((e) => toast(e.message))));
    actions.appendChild(button('Restart engine', 'btn-ghost', () => call('restartEngine').then((ok) => { toast(ok ? 'Engine restarted.' : 'Engine did not start.'); paintFacts(); }).catch((e) => toast(e.message))));
    actions.appendChild(button('Run doctor', 'btn-primary', runDoctor));
    p.appendChild(actions);
    doctorBox = el('div', 'doctor');
    p.appendChild(doctorBox);
    if (doctorRows) paintDoctor(doctorRows); else doctorBox.appendChild(stateBox('grid', 'No doctor run yet', 'Run doctor to check Python, memory, skills and each AI.'));
    if (J.cli) J.cli.settingsRows().forEach((r) => p.appendChild(r)); // the jade command (features/clitab.js)
    if (J.runtime) J.runtime.renderInto(p);
    p.appendChild(el('p', 'muted small', 'Logins: claude auth login \u00b7 codex login \u00b7 kiro-cli login. API keys are read only from your environment and never shown here.'));
  }
  function runDoctor() {
    if (doctorBox) { doctorBox.textContent = ''; doctorBox.appendChild(loadingBox('Running checks\u2026')); }
    call('doctor', rootArg()).catch((e) => { if (doctorBox) { doctorBox.textContent = ''; doctorBox.appendChild(stateBox('grid', 'Doctor failed', e.message)); } });
  }
  const STATE_CLASS = { PASS: 'st-pass', FAIL: 'st-fail', BLOCKED: 'st-blocked', 'NOT RUN': 'st-idle', 'N/A': 'st-idle' };
  function paintDoctor(rows) {
    if (!doctorBox) return;
    doctorBox.textContent = '';
    const t = el('table');
    t.appendChild(el('caption', 'sr-only', 'Doctor results'));
    const head = el('tr');
    ['Check', 'Evidence', 'State'].forEach((h) => { const th = el('th', '', h); th.scope = 'col'; head.appendChild(th); });
    const thead = el('thead'); thead.appendChild(head); t.appendChild(thead);
    const tb = el('tbody');
    rows.forEach((r) => {
      const tr = el('tr');
      tr.appendChild(el('td', 'mono', r.check));
      tr.appendChild(el('td', 'muted', r.evidence));
      const s = el('td'); s.appendChild(el('span', 'st ' + (STATE_CLASS[r.state] || 'st-idle'), r.state)); tr.appendChild(s);
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    doctorBox.appendChild(t);
  }
  api.onEvent((ev) => {
    if (ev.event === 'doctor') { doctorRows = ev.rows || []; paintDoctor(doctorRows); }
  });

  function tabSecurity(p) {
    const cards = [
      ['plan', 'Read and plan only', 'The AI can read the project and plan. It cannot write files or run commands. This is the default.'],
      ['auto', 'May edit files', 'The AI can edit files in the project. Writes, commands and anything that leaves your computer still ask you first.'],
      ['yolo', 'No approvals, no sandbox', 'The AI runs tools on its own: it can delete files, push code and call the network. Only for Claude Code, Codex and Kiro. Turning it on always shows a confirmation, every time.'],
    ];
    if (J.auto && J.auto.securityRow) p.appendChild(J.auto.securityRow());
    if (J.recall && J.recall.settingRow) p.appendChild(J.recall.settingRow());
    if (J.appctl && J.appctl.settingRow) p.appendChild(J.appctl.settingRow()); // Let Jade control the app (features/appctl.js)
    cards.forEach(([mode, title, text]) => {
      const c = el('article', 'sec-card' + (mode === 'yolo' ? ' sec-yolo' : ''));
      const top = el('div', 'sec-top');
      top.appendChild(el('span', 'st ' + (mode === 'yolo' ? 'st-blocked' : 'st-idle'), mode));
      top.appendChild(el('h3', 'sec-title', title));
      c.appendChild(top);
      c.appendChild(el('p', 'muted', text));
      p.appendChild(c);
    });
    p.appendChild(el('p', 'muted small', 'Jade never reads your AI login tokens. Text that looks like a key is hidden before it reaches the screen. Links open in your browser only for a short list of trusted sites.'));
  }

  function tabAbout(p) {
    const verBox = el('div');
    p.appendChild(verBox);
    call('status').then((st) => {
      verBox.appendChild(factList([['Version', st.version ? 'v' + st.version : '-'], ['Platform', st.platform], ['Auto-update', 'off']]));
    }).catch(() => {});
    const links = el('div', 'set-actions');
    links.appendChild(linkButton('GitHub repository', REPO));
    links.appendChild(linkButton('Releases', REPO + '/releases'));
    links.appendChild(linkButton('Report an issue', REPO + '/issues'));
    p.appendChild(links);
    p.appendChild(el('h2', 'set-sub', 'Fonts'));
    const t = el('ul', 'lic');
    [['Barlow Condensed', 'titles'], ['Inter', 'text'], ['JetBrains Mono', 'labels and code']].forEach(([n, use]) => {
      const li = el('li');
      li.appendChild(el('span', 'lic-name', n));
      li.appendChild(el('span', 'muted', use));
      li.appendChild(el('span', 'st st-idle', 'SIL OFL 1.1'));
      t.appendChild(li);
    });
    p.appendChild(t);
    p.appendChild(el('p', 'muted small', 'Bundled through the Fontsource packages. The SIL Open Font License 1.1 allows free use and redistribution with the font.'));
  }

  // -- preferences ---------------------------------------------------------------------------------
  function applyPrefs() {
    const r = document.documentElement;
    r.dataset.font = prefs.fontSize;
    r.dataset.density = prefs.density;
    r.dataset.motion = prefs.reduceMotion ? 'reduce' : 'full';
  }
  // The AI picker opens with "Remember this choice" ticked when the user asked for it.
  const picker = $('uplinks-modal');
  if (picker) new MutationObserver(() => { const c = $('uplinks-remember'); if (picker.open && c && prefs.rememberChoice) c.checked = true; }).observe(picker, { attributes: true, attributeFilter: ['open'] });

  function boot() {
    call('settingsGet').then((s) => {
      prefs = { ...DEFAULT_PREFS, ...s };
      applyPrefs();
      if (J.agents) J.agents.setDefault(prefs.agentsMode, prefs.agentsMax);
      const st = appState();
      if (prefs.defaultAccess === 'edit' && st.access === 'read' && !st.session) {
        const b = document.querySelector('.access-btn[data-access="edit"]');
        if (b) b.click();
      }
    }).catch(() => applyPrefs());
  }
  applyPrefs();
  boot();
}());
