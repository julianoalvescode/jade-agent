/* Jade Desktop: cross-session recall. A Search page (Ctrl+Shift+F) over every saved session: filters (project, AI, dates), ranked
   hits with highlighted snippets, "open at that message" and "Summarize these" (a short summary by the AI you are using).
   The sidebar session search can also switch to full text. Setting: "Recall past sessions" (the first turn of a new chat gets the
   top 3 relevant snippets). The engine does the indexing (recall_search, recall_summary); this file only draws. Every node is built
   with textContent, never HTML. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  if (typeof document !== 'undefined' && root.jade) lib.mount(root, document);
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const DEBOUNCE_MS = 300;
  const BACKENDS = [['', 'Any AI'], ['claude', 'Claude Code'], ['codex', 'Codex'], ['kiro', 'Kiro'], ['gemini', 'Gemini CLI'], ['opencode', 'OpenCode'], ['copilot', 'Copilot CLI'], ['aider', 'Aider'], ['goose', 'Goose'], ['amp', 'Amp'], ['qwen', 'Qwen Code'], ['grok', 'Grok Build'], ['custom', 'Custom CLI'], ['api', 'API key']];

  /** [{text, mark}] pieces of a snippet, from the [start, end] ranges the engine sends. Out-of-range or overlapping ranges are ignored. */
  function segments(text, marks) {
    const s = String(text || '');
    const out = [];
    let at = 0;
    (Array.isArray(marks) ? marks : []).slice().sort((a, b) => a[0] - b[0]).forEach(([a, b]) => {
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < at || b <= a || b > s.length) return;
      if (a > at) out.push({ text: s.slice(at, a), mark: false });
      out.push({ text: s.slice(a, b), mark: true });
      at = b;
    });
    if (at < s.length) out.push({ text: s.slice(at), mark: false });
    return out;
  }

  /** The request for the engine from the page state. Empty fields are left out. */
  function payload(S, limit) {
    const p = { query: S.query.trim(), limit: limit || 30 };
    if (S.project.trim()) p.project = S.project.trim();
    if (S.backend) p.backend = S.backend;
    if (S.since) p.since = S.since;
    if (S.until) p.until = S.until;
    return p;
  }

  /** A short piece of the hit's text, to find the message again in the opened chat. */
  const needle = (hit) => String((hit && hit.snippet) || '').replace(/^\u2026/, '').replace(/\u2026$/, '').trim().slice(0, 40);

  const metaLine = (h) => [h.date, h.project, h.backend, h.role === 'title' ? 'title' : h.role].filter(Boolean).join(' \u00b7 ');
  const statusText = (S) => {
    if (S.loading) return 'Searching\u2026';
    if (S.err) return S.err;
    if (!S.query.trim()) return S.sessions ? `${S.sessions} sessions indexed. Type to search every message.` : 'Type to search every message of every saved session.';
    const n = S.hits.length;
    return `${n} ${n === 1 ? 'session matches' : 'sessions match'}` + (S.mode ? ` (${S.mode === 'fts5' ? 'full text' : 'simple search'})` : '');
  };

  const lib = { segments, payload, needle, metaLine, statusText, DEBOUNCE_MS };

  lib.mount = function mount(win, doc) {
    const api = win.jade;
    const hub = win.jadeApp = win.jadeApp || {};
    const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
    const toast = (t) => { if (typeof hub.toast === 'function') hub.toast(t); else if (hub.actions && hub.actions.toast) hub.actions.toast(t); };
    async function call(name, p) {
      const r = await api[name](p);
      if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
      return r.value;
    }
    const btn = (text, fn, cls) => { const b = el('button', cls || 'btn btn-ghost', text); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; };

    const S = { query: '', project: '', backend: '', since: '', until: '', hits: [], mode: '', sessions: 0, loading: false, err: '',
      summary: '', sumErr: '', summarizing: false, demo: null, seq: 0, rebuilt: '' };
    const ui = {};
    let timer = null;

    // -- opening a hit in the chat -------------------------------------------------------
    function flash(hit) {
      const chat = doc.getElementById('chat');
      const n = needle(hit);
      if (!chat || !n) return false;
      const node = Array.from(chat.children).find((c) => (c.textContent || '').includes(n));
      if (!node) return false;
      node.scrollIntoView({ block: 'center' });
      node.classList.add('rcl-flash');
      setTimeout(() => node.classList.remove('rcl-flash'), 2600);
      return true;
    }
    async function openHit(hit) {
      if (S.demo) { toast('Demo data: nothing to open.'); return; }
      try {
        if (hub.openPage && hub.currentPage && hub.currentPage() !== 'chat') hub.openPage('chat');
        await (hub.actions && hub.actions.openSession ? hub.actions.openSession(hit.session_id) : call('history', { sessionId: hit.session_id }));
        for (let i = 0; i < 20 && hit.index >= 0; i += 1) { if (flash(hit)) return; await new Promise((r) => setTimeout(r, 100)); }
      } catch (e) { toast(e.message); }
    }

    // -- searching -------------------------------------------------------------------------
    function run() {
      clearTimeout(timer);
      if (S.demo) return;
      const seq = ++S.seq;
      if (!S.query.trim()) { S.hits = []; S.loading = false; S.err = ''; S.summary = ''; S.sumErr = ''; paint(); return; }
      S.loading = true; S.err = ''; paint();
      call('recallSearch', payload(S)).then((r) => {
        if (seq !== S.seq) return;
        S.hits = r.hits || []; S.mode = r.mode || ''; S.sessions = r.sessions || 0; S.loading = false; S.summary = ''; S.sumErr = ''; paint();
      }).catch((e) => { if (seq !== S.seq) return; S.loading = false; S.hits = []; S.err = e.message; paint(); });
    }
    const later = () => { clearTimeout(timer); timer = setTimeout(run, DEBOUNCE_MS); };

    async function summarize() {
      if (!S.hits.length || S.summarizing) return;
      S.summarizing = true; S.summary = ''; S.sumErr = ''; paint();
      try {
        if (S.demo) S.summary = S.demo.summary || '';
        else S.summary = (await call('recallSummary', { sessionIds: S.hits.slice(0, 8).map((h) => h.session_id), query: S.query.trim() })).summary || '(no summary)';
      } catch (e) { S.sumErr = e.message; }
      S.summarizing = false; paint();
    }
    async function rebuild() {
      if (S.demo) return;
      S.rebuilt = 'Rebuilding\u2026'; paint();
      try { const r = await call('recallRebuild'); S.sessions = r.sessions; S.rebuilt = `Index rebuilt: ${r.sessions} sessions, ${r.messages} messages.`; run(); } catch (e) { S.rebuilt = e.message; }
      paint();
    }

    // -- drawing -----------------------------------------------------------------------------
    function snippetNode(h) {
      const p = el('p', 'rcl-snip');
      segments(h.snippet, h.marks).forEach((s) => { p.appendChild(s.mark ? el('mark', 'rcl-mark', s.text) : doc.createTextNode(s.text)); });
      return p;
    }
    function hitNode(h, onOpen) {
      const li = el('li', 'rcl-item');
      const b = el('button', 'rcl-hit'); b.type = 'button';
      b.appendChild(el('span', 'rcl-title', h.title || 'Untitled'));
      b.appendChild(el('span', 'rcl-meta', metaLine(h)));
      b.appendChild(snippetNode(h));
      b.addEventListener('click', () => onOpen(h));
      li.appendChild(b);
      return li;
    }
    function paint() {
      if (!ui.list) return;
      ui.status.textContent = S.rebuilt && !S.query.trim() ? S.rebuilt : statusText(S);
      ui.status.className = 'rcl-status' + (S.err ? ' err' : '');
      ui.sum.disabled = !S.hits.length || S.summarizing;
      ui.sum.textContent = S.summarizing ? 'Summarizing\u2026' : 'Summarize these';
      ui.list.textContent = '';
      if (S.query.trim() && !S.loading && !S.err && !S.hits.length) ui.list.appendChild(el('li', 'rcl-empty', 'No session matches. Try fewer words, or clear the filters.'));
      S.hits.forEach((h) => ui.list.appendChild(hitNode(h, openHit)));
      ui.box.hidden = !(S.summary || S.sumErr || S.summarizing);
      ui.boxText.textContent = S.summarizing ? 'Asking your AI for a short summary\u2026' : (S.sumErr || S.summary);
      ui.boxText.className = 'rcl-sum-text' + (S.sumErr ? ' err' : '');
    }

    function field(label, node, id) {
      const w = el('div', 'rcl-field');
      const l = el('label', 'rcl-label', label); l.htmlFor = id;
      w.appendChild(l); w.appendChild(node);
      return w;
    }
    function render(frame) {
      frame.textContent = '';
      const body = el('div', 'rcl-page'); frame.appendChild(body);
      const c = el('section', 'rcl-controls'); c.setAttribute('aria-label', 'Search settings');
      ui.q = el('input', 'rcl-input rcl-q'); ui.q.type = 'search'; ui.q.id = 'rcl-q'; ui.q.placeholder = 'Words to find in any message'; ui.q.autocomplete = 'off'; ui.q.value = S.query;
      ui.q.addEventListener('input', () => { S.query = ui.q.value; later(); });
      ui.q.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); run(); }
        if (e.key === 'ArrowDown') { const f = ui.list.querySelector('.rcl-hit'); if (f) { e.preventDefault(); f.focus(); } }
      });
      c.appendChild(field('Search', ui.q, 'rcl-q'));
      ui.project = el('input', 'rcl-input'); ui.project.id = 'rcl-project'; ui.project.placeholder = 'Any project'; ui.project.value = S.project; ui.project.setAttribute('list', 'rcl-projects');
      const dl = el('datalist'); dl.id = 'rcl-projects';
      const st = hub.getState ? hub.getState() : null;
      Array.from(new Set(((st && st.history) || []).map((h) => h.project).filter(Boolean))).sort().forEach((p) => { const o = el('option'); o.value = p; dl.appendChild(o); });
      ui.project.addEventListener('input', () => { S.project = ui.project.value; later(); });
      c.appendChild(field('Project', ui.project, 'rcl-project')); c.appendChild(dl);
      ui.backend = el('select', 'rcl-input'); ui.backend.id = 'rcl-backend';
      BACKENDS.forEach(([v, t]) => { const o = el('option', '', t); o.value = v; ui.backend.appendChild(o); });
      ui.backend.value = S.backend; ui.backend.addEventListener('change', () => { S.backend = ui.backend.value; run(); });
      c.appendChild(field('AI', ui.backend, 'rcl-backend'));
      [['since', 'From'], ['until', 'To']].forEach(([k, t]) => {
        const i = el('input', 'rcl-input'); i.type = 'date'; i.id = 'rcl-' + k; i.value = S[k];
        i.addEventListener('change', () => { S[k] = i.value; run(); });
        c.appendChild(field(t, i, 'rcl-' + k));
      });
      body.appendChild(c);

      const bar = el('div', 'rcl-bar');
      ui.status = el('p', 'rcl-status'); ui.status.setAttribute('role', 'status'); bar.appendChild(ui.status);
      ui.sum = btn('Summarize these', summarize, 'btn btn-primary'); bar.appendChild(ui.sum);
      bar.appendChild(btn('Rebuild index', rebuild));
      body.appendChild(bar);
      ui.box = el('section', 'rcl-sum'); ui.box.setAttribute('aria-label', 'Summary');
      ui.box.appendChild(el('p', 'rcl-label', 'Summary of these sessions'));
      ui.boxText = el('p', 'rcl-sum-text'); ui.box.appendChild(ui.boxText);
      ui.box.appendChild(el('p', 'rcl-note', 'Written by the AI you are using now, from the matching messages only.'));
      body.appendChild(ui.box);
      ui.list = el('ul', 'rcl-list'); ui.list.setAttribute('aria-label', 'Matching sessions'); body.appendChild(ui.list);
      paint();
      if (S.query.trim() && !S.hits.length && !S.demo) run();
    }
    function renderPage() {
      const frame = hub.pageFrame && hub.pageFrame('Search', 'Search sessions', 'Full-text search over every saved session. Open a result at the message, or ask your AI for a short summary of the matches.');
      if (frame) { render(frame); setTimeout(() => { if (ui.q && !S.demo) ui.q.focus(); }, 0); }
    }
    function openSearch(text) {
      if (typeof text === 'string') { S.query = text; }
      if (hub.openPage) hub.openPage('recall');
    }

    // Ctrl/Cmd+Shift+F opens the page from anywhere (unless a dialog is open)
    win.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || String(e.key).toLowerCase() !== 'f') return;
      if (doc.querySelector('dialog[open]')) return;
      e.preventDefault();
      if (hub.currentPage && hub.currentPage() === 'recall' && ui.q) { ui.q.focus(); ui.q.select(); return; }
      openSearch();
    });

    // -- sidebar: switch the session search to full text -------------------------------------
    function sidebar() {
      const search = doc.querySelector('.sx-search');
      const hist = doc.getElementById('history');
      if (!search || !hist || !search.parentNode) return;
      const side = { on: false, hits: [], seq: 0, timer: null };
      const toggle = btn('Full text', null, 'rcl-toggle'); toggle.setAttribute('aria-pressed', 'false');
      toggle.title = 'Search inside every message of every session';
      const list = el('ul', 'rcl-side'); list.hidden = true; list.setAttribute('aria-label', 'Full-text results');
      search.parentNode.insertBefore(toggle, search.nextSibling);
      toggle.parentNode.insertBefore(list, toggle.nextSibling);
      function draw(msg) {
        list.textContent = '';
        if (msg) list.appendChild(el('li', 'rcl-empty', msg));
        side.hits.forEach((h) => list.appendChild(hitNode(h, (x) => { openHit(x); })));
      }
      function go() {
        const q = search.value.trim();
        const seq = ++side.seq;
        if (!q) { side.hits = []; draw('Type to search every message.'); return; }
        call('recallSearch', { query: q, limit: 15 }).then((r) => { if (seq === side.seq) { side.hits = r.hits || []; draw(side.hits.length ? '' : 'No session matches.'); } })
          .catch((e) => { if (seq === side.seq) { side.hits = []; draw(e.message); } });
      }
      toggle.addEventListener('click', () => {
        side.on = !side.on;
        toggle.setAttribute('aria-pressed', String(side.on));
        toggle.classList.toggle('on', side.on);
        search.placeholder = side.on ? 'Search every message' : 'Search sessions';
        search.setAttribute('aria-label', search.placeholder);
        list.hidden = !side.on; hist.hidden = side.on;
        if (side.on) go();
      });
      search.addEventListener('input', () => { if (!side.on) return; clearTimeout(side.timer); side.timer = setTimeout(go, DEBOUNCE_MS); });
      lib.side = side;
    }

    // -- setting: Recall past sessions ---------------------------------------------------------
    const R = { on: false };
    const syncEngine = () => call('recallSet', { enabled: R.on }).catch(() => {});
    function setRecall(on) {
      R.on = !!on; syncEngine();
      call('settingsSet', { recallPast: R.on }).catch((e) => toast(e.message));
    }
    call('settingsGet').then((s) => { R.on = !!(s && s.recallPast === true); if (R.on) syncEngine(); }).catch(() => {});
    function settingRow() {
      const r = el('div', 'set-row');
      const t = el('div', 'set-text');
      t.appendChild(el('p', 'set-label', 'Recall past sessions'));
      t.appendChild(el('p', 'set-hint muted small', 'Off by default. When on, the first message of a new chat also carries the 3 most relevant snippets from earlier sessions of the same project, as data. Stored text is redacted; nothing leaves your computer except through the AI you chose. The Search page works either way.'));
      r.appendChild(t);
      const l = el('label', 'check');
      const i = el('input'); i.type = 'checkbox'; i.checked = R.on;
      i.addEventListener('change', () => setRecall(i.checked));
      l.appendChild(i); l.appendChild(doc.createTextNode(' On'));
      r.appendChild(l);
      return r;
    }
    if (hub.on) hub.on('event', (ev) => { if (ev && ev.event === 'session' && R.on) syncEngine(); });

    // Evidence tour only: fixed sample data instead of an engine request.
    function demo(sample) {
      S.demo = sample || null;
      if (sample) { Object.assign(S, { query: sample.query, hits: sample.hits, mode: 'fts5', sessions: sample.sessions || 0, summary: '', sumErr: '', err: '', loading: false }); }
    }

    hub.extraPages = hub.extraPages || {};
    hub.extraPages.recall = renderPage;
    hub.recall = { demo, settingRow, openSearch, state: S };
    sidebar();
  };

  return lib;
}));
