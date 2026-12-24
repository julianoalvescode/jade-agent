/* Jade Desktop: the Environments page. A list of every project's environment (status, containers, CPU, memory, actions), a detail view
   per project (Overview, Services, Logs, Stats, Settings), and Images and Volumes like Docker Desktop. The Settings tab, the template
   gallery and secrets live in envs-edit.js. Every node is built with textContent, so nothing a container prints is ever read as markup. */
(function () {
  'use strict';
  const core = window.jadeEnvsCore;
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  const store = hub.envs;
  if (!core || !api || !store) return;

  const S = store.S;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const button = (text, cls, fn) => { const b = el('button', 'btn ' + (cls || 'btn-ghost') + ' btn-sm', text); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; };
  const toast = (t) => (typeof hub.toast === 'function' ? hub.toast(t) : undefined);
  const demoCalls = () => (S.demo && S.demo.calls) || null;
  async function call(name, payload) {
    const d = demoCalls();
    if (d) { if (typeof d[name] === 'function') return d[name](payload); throw new Error('Not available in the sample view.'); }
    return store.call(name, payload);
  }

  // P: the page. view: list | detail | templates | images | volumes
  const P = { view: 'list', root: '', tab: 'overview', host: null, detail: null, stats: {}, hist: {}, statsByRoot: {}, poll: 0, log: null, error: '' };
  const VIEWS = [['list', 'Environments'], ['templates', 'Templates'], ['images', 'Images'], ['volumes', 'Volumes']];
  const TABS = [['overview', 'Overview'], ['services', 'Services'], ['logs', 'Logs'], ['stats', 'Stats'], ['settings', 'Settings']];

  const dot = (tone, label) => { const d = el('span', 'env-dot env-t-' + tone); d.setAttribute('role', 'img'); d.setAttribute('aria-label', label); d.title = label; return d; };
  function pill(state, busy) { const s = core.stateInfo(state, busy); const p = el('span', 'env-pill env-t-' + s.tone); p.appendChild(dot(s.tone, s.label)); p.appendChild(el('span', '', s.label)); return p; }
  function note(cls, text) { const p = el('p', 'env-note ' + cls, text); if (cls === 'bad') p.setAttribute('role', 'alert'); return p; }
  function section(title, lead) { const s = el('section', 'env-sec'); s.appendChild(el('h2', 'env-h', title)); if (lead) s.appendChild(el('p', 'muted small', lead)); return s; }
  async function guard(fn) { try { return await fn(); } catch (e) { toast(e.message); return null; } }

  function ask(title, body, okText, extra) {
    return new Promise((resolve) => {
      const d = el('dialog', 'modal env-dialog');
      const f = el('form', 'modal-body'); f.method = 'dialog';
      f.appendChild(el('h2', 'modal-title', title));
      (Array.isArray(body) ? body : [body]).forEach((t) => f.appendChild(el('p', '', t)));
      let box = null;
      if (extra) { const l = el('label', 'check'); box = el('input'); box.type = 'checkbox'; l.appendChild(box); l.appendChild(document.createTextNode(' ' + extra)); f.appendChild(l); }
      const row = el('div', 'modal-actions');
      const no = el('button', 'btn btn-ghost', 'Cancel'); no.value = 'cancel'; no.autofocus = true;
      const yes = el('button', 'btn btn-danger', okText); yes.value = 'yes';
      row.appendChild(no); row.appendChild(yes); f.appendChild(row); d.appendChild(f);
      d.addEventListener('close', () => { const ok = d.returnValue === 'yes'; const checked = !!(box && box.checked); d.remove(); resolve({ ok, checked }); });
      document.body.appendChild(d);
      if (typeof d.showModal === 'function') d.showModal(); else { d.setAttribute('open', ''); }
    });
  }

  // ---------------------------------------------------------------- engine banner
  function banner() {
    const wrap = el('div', 'env-engine');
    const d = S.detect;
    if (!d) {
      wrap.appendChild(note('', S.detectError ? 'Could not check for Docker or Podman: ' + S.detectError : 'Checking for Docker and Podman\u2026'));
      if (!S.detectError && !S.demo) store.loadDetect();
      return wrap;
    }
    const active = d.engines.find((e) => e.kind === d.active);
    if (d.ready && active) {
      const line = el('p', 'env-ok');
      line.appendChild(dot('ok', 'Engine ready'));
      line.appendChild(el('span', '', ` ${active.kind === 'docker' ? (active.desktop ? 'Docker Desktop' : 'Docker Engine') : 'Podman'} ${active.server || active.client} \u00b7 Compose ${active.compose}`));
      if (d.wsl) line.appendChild(el('span', 'muted', d.wsl.wsl2 ? ' \u00b7 WSL 2 ready' : (d.wsl.available ? ' \u00b7 WSL 1 only' : ' \u00b7 WSL not installed')));
      wrap.appendChild(line);
      const others = d.engines.filter((e) => e.kind !== d.active && e.installed && e.running && e.compose);
      if (others.length) {
        const b = button('Use ' + others[0].kind, 'btn-ghost', () => guard(async () => { await call('envSettings', { root: P.root || currentRoot(), engine: others[0].kind }); await store.loadDetect(); store.refresh(); }));
        wrap.appendChild(b);
      }
      return wrap;
    }
    const box = el('div', 'env-setup'); box.setAttribute('role', 'region'); box.setAttribute('aria-label', 'Set up a container engine');
    box.appendChild(el('h2', 'env-h', 'Set up a container engine'));
    box.appendChild(el('p', 'muted', 'Environments run in Docker or Podman. Jade does not install anything for you. Follow the official steps, then press Check again.'));
    d.engines.forEach((e) => {
      const s = !e.installed ? 'not installed' : (!e.running ? 'installed, not running' : (!e.compose ? 'running, Compose v2 missing' : 'ready'));
      const r = el('p', 'env-eng'); r.appendChild(dot(e.installed && e.running ? 'warn' : 'idle', e.kind + ' ' + s)); r.appendChild(el('span', '', ` ${e.kind}: ${s}`)); box.appendChild(r);
    });
    if (d.wsl) box.appendChild(el('p', 'muted small', `WSL: ${d.wsl.available ? (d.wsl.wsl2 ? 'installed, WSL 2 ready' : 'installed, WSL 2 not set up') : 'not installed'}`));
    (d.guidance || []).forEach((g) => {
      const c = el('div', 'env-guide env-t-' + (g.level === 'error' ? 'bad' : (g.level === 'warn' ? 'warn' : 'idle')));
      c.appendChild(el('strong', '', g.title)); c.appendChild(el('p', '', g.text));
      const a = button('Open the official page', 'btn-ghost', () => api.openExternal({ url: g.url }).then((r) => { if (r && !r.ok) toast(r.error); }));
      a.title = g.url; c.appendChild(a); box.appendChild(c);
    });
    box.appendChild(button('Check again', 'btn-primary', async () => { S.detect = null; paint(); await store.loadDetect(); store.refresh(); }));
    wrap.appendChild(box);
    return wrap;
  }

  // ---------------------------------------------------------------- tables
  function containersTable(containers, stats) {
    if (!containers.length) return note('muted', 'No containers yet. Press Start to create them.');
    const t = el('table', 'env-table'); t.setAttribute('aria-label', 'Containers');
    const hr = el('tr'); ['Name', 'Image', 'Status', 'Ports', 'CPU', 'Memory'].forEach((h) => { const th = el('th', '', h); th.scope = 'col'; hr.appendChild(th); });
    const head = el('thead'); head.appendChild(hr); t.appendChild(head);
    const tb = el('tbody');
    containers.forEach((c) => {
      const st = (stats || {})[c.name];
      const tr = el('tr');
      tr.appendChild(el('td', 'env-mono', c.name));
      tr.appendChild(el('td', 'env-mono', c.image));
      const s = el('td'); const tone = c.health === 'unhealthy' ? 'bad' : (c.state === 'running' ? (c.health === 'starting' ? 'busy' : 'ok') : (c.state === 'paused' ? 'warn' : (c.exit_code ? 'bad' : 'idle')));
      s.appendChild(dot(tone, c.state)); s.appendChild(el('span', '', ' ' + (c.status || c.state))); tr.appendChild(s);
      const p = el('td', 'env-mono');
      if (c.ports.length) c.ports.forEach((q, i) => {
        if (i) p.appendChild(document.createTextNode(', '));
        if ((q.proto || 'tcp') === 'tcp' && c.state === 'running') { const a = el('button', 'env-link', core.portText(q)); a.type = 'button'; a.title = 'Open ' + core.portUrl(q) + ' in the Preview pane'; a.addEventListener('click', () => openPort(q)); p.appendChild(a); } else p.appendChild(document.createTextNode(core.portText(q)));
      }); else p.textContent = '-';
      tr.appendChild(p);
      tr.appendChild(el('td', 'env-num', st ? core.fmtPct(st.cpu) : '-'));
      tr.appendChild(el('td', 'env-num', st ? `${core.fmtBytes(st.mem_used)} / ${core.fmtBytes(st.mem_limit)}` : '-'));
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    const w = el('div', 'env-scroll'); w.appendChild(t);
    return w;
  }
  function openPort(p) {
    const url = core.portUrl(p);
    if (hub.verify && hub.verify.openInPreview) hub.verify.openInPreview(url); else toast('The Preview pane is not available.');
  }

  // ---------------------------------------------------------------- actions
  const currentRoot = () => { try { return (hub.getState && hub.getState().root) || ''; } catch { return ''; } };
  async function runAction(root, action, extra) {
    const row = store.rowFor(root);
    if (action === 'remove') {
      const r = await ask('Remove this environment?', ['The containers and the project network are deleted. Your project files are never touched.', 'Named volumes (database data) are kept unless you tick the box.'], 'Remove', 'Also delete the data (named volumes)');
      if (!r.ok) return;
      extra = { delete_data: r.checked };
    }
    if (action === 'up' || action === 'rebuild') {
      const g = demoCalls() ? null : await guard(() => call('envGet', { root }));
      const risky = ((g && g.warnings) || []).filter((w) => /privileged|host network/.test(w));
      if (risky.length) { const r = await ask('This environment is not isolated', risky.concat('Start it only if you trust everything in the image.'), 'Start anyway'); if (!r.ok) return; }
      const need = demoCalls() ? [] : ((await guard(() => call('envSecretsState', { root }))) || { rows: [] }).rows.filter((x) => !x.set && !x.generatable);
      if (need.length) { toast('Set a value for ' + need.map((x) => x.name).join(', ') + ' first.'); openDetail(root, 'settings'); return; }
    }
    store.S.busy[root] = action; store.paintAll(); paint();
    try { await call('envAction', { root, action, ...(extra || {}) }); toast('Done.'); } catch (e) { toast(e.message); P.error = e.message; } finally { delete store.S.busy[root]; await store.refresh(); if (P.root === root) await loadDetail(); paint(); }
    return row;
  }
  function actionBar(root, row, compact) {
    const bar = el('div', 'env-actions'); bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', 'Actions for ' + row.name);
    const busy = S.busy[root];
    const a = core.actionsFor(row.state, row.exists);
    const add = (label, action, show, cls) => { if (!show) return; const b = button(label, cls || 'btn-ghost', () => runAction(root, action)); b.disabled = !!busy || (!S.detect || !S.detect.ready) && !S.demo; bar.appendChild(b); };
    add('Start', 'up', a.up, 'btn-primary');
    add('Stop', 'stop', a.stop);
    add('Restart', 'restart', a.restart);
    if (!compact) { add('Rebuild', 'rebuild', a.rebuild); add('Pause', 'pause', a.pause); add('Resume', 'unpause', a.resume); add('Remove\u2026', 'remove', a.remove, 'btn-ghost env-danger'); }
    return bar;
  }

  // ---------------------------------------------------------------- the list
  function listView(box) {
    box.appendChild(banner());
    if (!S.loaded) { box.appendChild(note('', 'Loading your projects\u2026')); return; }
    const rows = S.rows;
    const head = el('p', 'muted small env-sum', core.summarize(rows)); box.appendChild(head);
    if (!rows.length) { box.appendChild(note('muted', 'Add a project folder in the Projects rail, then create its environment here.')); return; }
    const list = el('ul', 'env-list');
    rows.forEach((row) => {
      const li = el('li', 'env-card');
      const top = el('div', 'env-card-top');
      const name = el('button', 'env-name', row.name); name.type = 'button'; name.title = row.root; name.addEventListener('click', () => openDetail(row.root));
      top.appendChild(name); top.appendChild(pill(row.state, S.busy[row.root]));
      if (row.agent) { const c = el('span', 'env-tag', 'Jade runs commands here'); top.appendChild(c); }
      li.appendChild(top);
      if (row.state === 'unconfigured') {
        li.appendChild(el('p', 'muted small', 'No environment for this project yet.'));
        const r = el('div', 'env-actions');
        r.appendChild(button('Create from a template', 'btn-primary', () => { P.root = row.root; setView('templates'); }));
        (row.sources || []).forEach((s) => r.appendChild(button('Use ' + s.file, 'btn-ghost', () => useSource(row.root, s))));
        li.appendChild(r);
      } else if (row.state === 'missing') li.appendChild(note('bad', 'This folder no longer exists.'));
      else if (row.state === 'error' && row.error) { li.appendChild(note('bad', row.error)); li.appendChild(button('Open', 'btn-ghost', () => openDetail(row.root))); } else {
        li.appendChild(containersTable(row.containers || [], P.statsByRoot[row.root]));
        const r = actionBar(row.root, row, true); r.appendChild(button('Details', 'btn-ghost', () => openDetail(row.root))); li.appendChild(r);
      }
      list.appendChild(li);
    });
    box.appendChild(list);
  }
  async function useSource(root, src) {
    const r = await guard(() => call('envImport', { root, source: src }));
    if (!r) return;
    if (!demoCalls()) await guard(() => call('envSave', { root, env: r.env }));
    toast((r.notes || []).length ? 'Imported. ' + r.notes[0] : 'Environment created from ' + src.file + '.');
    await store.refresh(); openDetail(root, 'settings');
  }

  // ---------------------------------------------------------------- the detail
  async function loadDetail() {
    const root = P.root; if (!root) return;
    const g = await guard(() => call('envGet', { root }));
    if (g) P.detail = { ...(P.detail || {}), get: g };
    if (g && g.exists && !g.errors.length) {
      const st = await guard(() => call('envStatus', { root }));
      if (st) { P.detail.status = st.status; P.detail.conflicts = st.conflicts; }
      if (st && ['running', 'starting', 'partial', 'unhealthy'].includes(st.status.state)) {
        const s = await guard(() => call('envStats', { root }));
        if (s) {
          P.stats = Object.fromEntries(s.stats.map((x) => [x.name, x]));
          P.hist = core.pushStats(P.hist, s.stats);
          if (S.demo) for (let i = 0; i < 24; i += 1) P.hist = core.pushStats(P.hist, s.stats.map((x) => ({ ...x, cpu: Math.max(0.1, x.cpu * (0.6 + 0.8 * Math.abs(Math.sin(i / 3 + x.cpu)))), mem_pct: x.mem_pct * (0.9 + 0.1 * Math.sin(i / 5)) })));
        }
      }
    }
  }
  function openDetail(root, tab) {
    P.root = root; P.view = 'detail'; P.tab = tab || 'overview'; P.detail = null; P.hist = {}; P.error = '';
    paint(); loadDetail().then(paint); startPoll();
  }
  function startPoll() {
    const id = ++P.poll;
    (async function tick() {
      while (id === P.poll && hub.currentPage && hub.currentPage() === 'envs' && !S.demo) {
        await new Promise((r) => setTimeout(r, P.view === 'detail' && P.tab === 'stats' ? 3000 : 6000));
        if (id !== P.poll) return;
        try {
          if (P.view === 'detail' && P.root && !S.busy[P.root]) {
            const st = await call('envStatus', { root: P.root }); if (P.detail) { P.detail.status = st.status; P.detail.conflicts = st.conflicts; }
            if (st.status.state !== 'none' && st.status.state !== 'stopped') { const s = await call('envStats', { root: P.root }); P.stats = Object.fromEntries(s.stats.map((x) => [x.name, x])); P.hist = core.pushStats(P.hist, s.stats); }
            if (P.tab === 'overview' || P.tab === 'stats' || P.tab === 'services') paint();
          } else if (P.view === 'list') {
            for (const r of S.rows.filter((x) => x.state === 'running').slice(0, 6)) { const s = await call('envStats', { root: r.root }); P.statsByRoot[r.root] = Object.fromEntries(s.stats.map((x) => [x.name, x])); }
            paint();
          }
        } catch { /* the next tick tries again */ }
      }
    }());
  }

  function detailView(box) {
    const row = store.rowFor(P.root) || { root: P.root, name: P.root.split(/[\\/]/).pop(), state: 'none', exists: false, containers: [] };
    const d = P.detail;
    const head = el('div', 'env-dhead');
    head.appendChild(button('\u2190 All environments', 'btn-ghost', () => { stopLogs(); setView('list'); }));
    head.appendChild(el('h2', 'env-title', row.name));
    const status = d && d.status ? d.status : null;
    const state = status ? status.state : row.state;
    head.appendChild(pill(state, S.busy[P.root]));
    box.appendChild(head);
    box.appendChild(el('p', 'muted small env-mono', P.root));
    if (!d) { box.appendChild(note('', 'Loading\u2026')); return; }
    const g = d.get;
    if (!g.exists) { box.appendChild(note('muted', 'This project has no environment yet.')); box.appendChild(button('Create from a template', 'btn-primary', () => setView('templates'))); return; }
    if (g.errors && g.errors.length) {
      box.appendChild(note('bad', 'The environment file has problems. Fix them in Settings.'));
      g.errors.slice(0, 6).forEach((e) => box.appendChild(note('bad small', e)));
    }
    box.appendChild(actionBar(P.root, { ...row, state, exists: true }, false));
    const tabs = el('div', 'tabs'); tabs.setAttribute('role', 'tablist');
    TABS.forEach(([id, label]) => {
      const t = el('button', 'tab', label); t.type = 'button'; t.setAttribute('role', 'tab'); t.setAttribute('aria-selected', String(P.tab === id)); t.id = 'envtab-' + id;
      t.addEventListener('click', () => { if (P.tab === 'logs') stopLogs(); P.tab = id; paint(); });
      tabs.appendChild(t);
    });
    box.appendChild(tabs);
    const panel = el('div', 'tab-panel'); panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', 'envtab-' + P.tab); box.appendChild(panel);
    if (P.tab === 'overview') overviewTab(panel, d, state);
    else if (P.tab === 'services') servicesTab(panel, d);
    else if (P.tab === 'logs') logsTab(panel, d);
    else if (P.tab === 'stats') statsTab(panel, d);
    else if (hub.envs.settingsTab) hub.envs.settingsTab(panel, { root: P.root, get: g, call, reload: async () => { await loadDetail(); await store.refresh(); paint(); }, toast, ask });
  }

  function overviewTab(panel, d, state) {
    const st = d.status;
    if (P.error) panel.appendChild(note('bad', P.error));
    (d.get.warnings || []).forEach((w) => panel.appendChild(note('warn', w)));
    (d.conflicts || []).forEach((c) => panel.appendChild(note('warn', `Port ${c.port} (${c.service}) is used by ${c.with}. Change it in Settings before starting.`)));
    panel.appendChild(containersTable(st ? st.containers : [], P.stats));
    const web = core.webPorts(st ? st.containers : []);
    if (web.length && state !== 'stopped') {
      const s = section('Open in Preview', 'Published ports of running containers.'); const r = el('div', 'env-actions');
      web.forEach((p) => r.appendChild(button(`${p.service} \u00b7 :${p.host}`, 'btn-ghost', () => openPort(p))));
      s.appendChild(r); panel.appendChild(s);
    }
    const cons = core.copyable(d.get.connections);
    if (cons.length) {
      const s = section('Connection strings', 'Copying puts the real password on your clipboard only. It is never shown here.');
      cons.forEach((c) => {
        const r = el('div', 'env-conn'); r.appendChild(el('span', 'env-mono', `${c.label}: ${c.url}`));
        r.appendChild(button('Copy', 'btn-ghost', () => guard(async () => { const x = await call('envCopyConnection', { root: P.root, service: c.service }); toast(x.withPassword ? 'Copied, with the password.' : 'Copied.'); })));
        s.appendChild(r);
      });
      panel.appendChild(s);
    }
    const s = section('Jade and this environment');
    const l = el('label', 'check env-check'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!d.get.agent;
    cb.addEventListener('change', () => guard(async () => { await call('envSettings', { root: P.root, agent: cb.checked }); d.get.agent = cb.checked; await store.refresh(); toast(cb.checked ? 'New chats run their commands inside the environment.' : 'New chats run commands on this computer.'); }));
    l.appendChild(cb); l.appendChild(document.createTextNode(" Run Jade's commands inside the environment"));
    s.appendChild(l);
    s.appendChild(el('p', 'muted small', 'Applies to new chats. With an API key, shell commands use the main container. A Claude Code, Codex or Kiro CLI runs there only if it is installed in the image; otherwise it stays on this computer and the chat says so.'));
    panel.appendChild(s);
    const missing = (d.get.dotenv || []);
    if (missing.length) panel.appendChild(note('muted small', `.env is read, never changed: ${missing.length} variable${missing.length === 1 ? '' : 's'} (${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ', \u2026' : ''}).`));
  }

  async function terminal(service) {
    const r = await guard(() => call('envExec', { root: P.root, ...(service ? { service } : {}) }));
    if (!r) return;
    if (hub.selectPanelTab) hub.selectPanelTab('terminal');
    const inp = hub.verify && hub.verify.termInput;
    if (inp) { inp.value = r.text; inp.focus(); toast('Type the command after the prefix and press Enter. The Terminal pane has no keyboard TTY, so run one command at a time.'); } else toast('The Terminal pane is not available.');
  }
  function servicesTab(panel, d) {
    const env = d.get.env || {};
    const cs = (d.status && d.status.containers) || [];
    const names = ['app'].concat((env.services || []).map((s) => s.name));
    if (env.compose) { cs.forEach((c) => { if (!names.includes(c.service)) names.push(c.service); }); }
    const ul = el('ul', 'env-list');
    names.forEach((n) => {
      const c = cs.find((x) => x.service === n);
      const def = n === 'app' ? { image: env.image || env.dockerfile || (env.compose && env.compose.file) } : (env.services || []).find((s) => s.name === n) || {};
      const li = el('li', 'env-card');
      const top = el('div', 'env-card-top'); top.appendChild(el('strong', '', n));
      top.appendChild(pill(c ? (c.health === 'unhealthy' ? 'unhealthy' : (c.state === 'running' ? 'running' : (c.state === 'paused' ? 'paused' : 'stopped'))) : 'none'));
      if (def.template) top.appendChild(el('span', 'env-tag', def.template));
      li.appendChild(top);
      li.appendChild(el('p', 'muted small env-mono', c ? c.image : (def.image || def.template || '')));
      const r = el('div', 'env-actions');
      r.appendChild(button('Open in Terminal', 'btn-ghost', () => terminal(n)));
      r.appendChild(button('Logs', 'btn-ghost', () => { P.logService = n; P.tab = 'logs'; paint(); }));
      li.appendChild(r); ul.appendChild(li);
    });
    panel.appendChild(ul);
    panel.appendChild(el('p', 'muted small', 'Add or change services in Settings (PostgreSQL, Redis, MySQL, MongoDB, RabbitMQ, LocalStack).'));
  }

  // ---------------------------------------------------------------- logs
  function stopLogs() {
    const L = P.log;
    if (L && L.stream && !demoCalls()) call('envLogsStop', { stream: L.stream }).catch(() => {});
    P.log = null;
  }
  async function startLogs(service) {
    stopLogs();
    const L = { service: service || '', lines: [], query: '', level: '', follow: true, stream: '', paused: false };
    P.log = L;
    if (demoCalls()) { L.lines = (await call('envLogs', { root: P.root })).lines; return; }
    const r = await guard(() => call('envLogsStart', { root: P.root, tail: 200, ...(service ? { service } : {}) }));
    if (r && P.log === L) L.stream = r.stream;
  }
  hub.on('event', (ev) => {
    const L = P.log;
    if (!L || !ev) return;
    if (ev.event === 'env_log' && ev.stream === L.stream && !L.paused) { L.lines = core.appendLogs(L.lines, ev.lines); scheduleLogPaint(); }
    else if (ev.event === 'env_log_end' && ev.stream === L.stream) { L.ended = true; scheduleLogPaint(); }
  });
  hub.on('page', () => { if (!hub.currentPage || hub.currentPage() !== 'envs') { stopLogs(); P.poll += 1; } });
  let logRaf = 0;
  function scheduleLogPaint() { if (!logRaf) logRaf = requestAnimationFrame(() => { logRaf = 0; paintLogLines(); }); }
  function paintLogLines() {
    const L = P.log; const out = document.getElementById('env-log-out');
    if (!L || !out) return;
    const shown = core.filterLogs(L.lines, { query: L.query, level: L.level });
    const stick = out.scrollHeight - out.scrollTop - out.clientHeight < 40;
    out.textContent = '';
    const frag = document.createDocumentFragment();
    shown.slice(-1000).forEach((l) => {
      const r = el('div', 'env-logline env-lv-' + l.level);
      if (!L.service && l.service) r.appendChild(el('span', 'env-logsvc', l.service));
      r.appendChild(el('span', 'env-logts', l.ts ? l.ts.slice(11, 19) : ''));
      r.appendChild(el('span', 'env-logtext', l.text));
      frag.appendChild(r);
    });
    out.appendChild(frag);
    const c = document.getElementById('env-log-count'); if (c) c.textContent = `${shown.length} of ${L.lines.length} lines${L.ended ? ' \u00b7 stream ended' : ''}`;
    if (L.follow && stick) out.scrollTop = out.scrollHeight;
  }
  function logsTab(panel, d) {
    const env = d.get.env || {};
    const names = ['app'].concat((env.services || []).map((s) => s.name));
    if (env.compose && d.status) d.status.containers.forEach((c) => { if (!names.includes(c.service)) names.push(c.service); });
    if (!P.log) { const first = P.logService || ''; P.logService = ''; startLogs(first).then(paintLogLines); }
    const L = P.log || { service: '', lines: [], query: '', level: '', follow: true };
    const bar = el('div', 'env-logbar');
    const sel = el('select', 'rt-input env-sel'); sel.setAttribute('aria-label', 'Service');
    [['', 'All services']].concat(names.map((n) => [n, n])).forEach(([v, t]) => { const o = el('option', '', t); o.value = v; if (v === L.service) o.selected = true; sel.appendChild(o); });
    sel.addEventListener('change', () => { startLogs(sel.value).then(() => paintLogLines()); });
    const q = el('input', 'rt-input env-search'); q.type = 'search'; q.placeholder = 'Search the log'; q.value = L.query; q.setAttribute('aria-label', 'Search the log');
    q.addEventListener('input', () => { if (P.log) { P.log.query = q.value; paintLogLines(); } });
    const lv = el('select', 'rt-input env-sel'); lv.setAttribute('aria-label', 'Level');
    [['', 'All levels'], ['warn', 'Warnings and errors'], ['error', 'Errors only']].forEach(([v, t]) => { const o = el('option', '', t); o.value = v; if (v === L.level) o.selected = true; lv.appendChild(o); });
    lv.addEventListener('change', () => { if (P.log) { P.log.level = lv.value; paintLogLines(); } });
    const fol = button(L.follow ? 'Following' : 'Follow', 'btn-ghost', () => { if (!P.log) return; P.log.follow = !P.log.follow; fol.textContent = P.log.follow ? 'Following' : 'Follow'; fol.setAttribute('aria-pressed', String(P.log.follow)); paintLogLines(); }); fol.setAttribute('aria-pressed', String(L.follow));
    const pa = button(L.paused ? 'Resume stream' : 'Pause stream', 'btn-ghost', () => { if (!P.log) return; P.log.paused = !P.log.paused; pa.textContent = P.log.paused ? 'Resume stream' : 'Pause stream'; });
    const clr = button('Clear', 'btn-ghost', () => { if (P.log) { P.log.lines = []; paintLogLines(); } });
    const cp = button('Copy', 'btn-ghost', () => guard(async () => { await api.copy({ text: core.logText(core.filterLogs(L.lines, { query: L.query, level: L.level })) }); toast('Log copied.'); }));
    [sel, q, lv, fol, pa, clr, cp].forEach((n) => bar.appendChild(n));
    panel.appendChild(bar);
    const out = el('div', 'env-logout'); out.id = 'env-log-out'; out.tabIndex = 0; out.setAttribute('role', 'log'); out.setAttribute('aria-label', 'Container log'); panel.appendChild(out);
    const cnt = el('p', 'muted small'); cnt.id = 'env-log-count'; panel.appendChild(cnt);
    panel.appendChild(el('p', 'muted small', 'Key-like text and this environment\u2019s secret values are hidden. Clear only empties this view.'));
    paintLogLines();
  }

  // ---------------------------------------------------------------- stats
  function statsTab(panel, d) {
    const cs = (d.status && d.status.containers) || [];
    const running = cs.filter((c) => c.state === 'running');
    if (!running.length) { panel.appendChild(note('muted', 'Start the environment to see CPU, memory and network.')); return; }
    const t = el('table', 'env-table'); const hr = el('tr');
    ['Container', 'CPU', 'Memory', 'Network in / out'].forEach((h) => { const th = el('th', '', h); th.scope = 'col'; hr.appendChild(th); });
    const th = el('thead'); th.appendChild(hr); t.appendChild(th);
    const tb = el('tbody');
    running.forEach((c) => {
      const s = P.stats[c.name]; const h = P.hist[c.name] || { cpu: [], mem: [] };
      const tr = el('tr'); tr.appendChild(el('td', 'env-mono', c.name));
      tr.appendChild(statCell(s ? core.fmtPct(s.cpu) : '-', h.cpu, 'CPU'));
      tr.appendChild(statCell(s ? `${core.fmtBytes(s.mem_used)} / ${core.fmtBytes(s.mem_limit)} (${core.fmtPct(s.mem_pct)})` : '-', h.mem, 'Memory', 100));
      tr.appendChild(el('td', 'env-num', s ? `${core.fmtBytes(s.net_in)} / ${core.fmtBytes(s.net_out)}` : '-'));
      tb.appendChild(tr);
    });
    t.appendChild(tb); const w = el('div', 'env-scroll'); w.appendChild(t); panel.appendChild(w);
    panel.appendChild(el('p', 'muted small', 'Refreshed every 3 seconds while this tab is open. The charts show the last 3 minutes.'));
  }
  function statCell(text, series, label, ceil) {
    const td = el('td'); td.appendChild(el('span', 'env-num', text));
    const NS = 'http://www.w3.org/2000/svg'; const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 120 28'); svg.setAttribute('width', '120'); svg.setAttribute('height', '28'); svg.setAttribute('class', 'env-spark'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label + ' history');
    const pl = document.createElementNS(NS, 'polyline'); pl.setAttribute('points', core.sparkPoints(series, 120, 28, ceil)); pl.setAttribute('fill', 'none'); pl.setAttribute('stroke', 'currentColor'); pl.setAttribute('stroke-width', '1.5');
    svg.appendChild(pl); td.appendChild(svg);
    return td;
  }

  // ---------------------------------------------------------------- images and volumes
  const R = { images: null, volumes: null, err: '' };
  async function loadImages() { R.err = ''; const r = await guard(() => call('envImages', {})); R.images = r ? r.images : []; paint(); }
  async function loadVolumes() {
    R.err = ''; const out = [];
    for (const row of S.rows.filter((x) => x.exists)) { const r = await guard(() => call('envVolumes', { root: row.root })); if (r) r.volumes.forEach((v) => out.push({ ...v, project: row.name, root: row.root, running: ['running', 'starting', 'partial', 'paused'].includes(row.state) })); }
    R.volumes = out; paint();
  }
  function imagesView(box) {
    box.appendChild(banner());
    if (!R.images) { box.appendChild(note('', 'Loading images\u2026')); return; }
    const total = R.images.reduce((a, i) => a + i.size, 0); const unused = R.images.filter((i) => !i.in_use);
    box.appendChild(el('p', 'muted small', `${R.images.length} images, ${core.fmtBytes(total)} in total, ${unused.length} not used by any container.`));
    const bar = el('div', 'env-actions');
    bar.appendChild(button('Refresh', 'btn-ghost', loadImages));
    const pr = button('Prune unused images\u2026', 'btn-ghost env-danger', async () => {
      const r = await ask('Prune unused images?', [`This deletes ${unused.length} image${unused.length === 1 ? '' : 's'} that no container uses (${core.fmtBytes(unused.reduce((a, i) => a + i.size, 0))}), including images from other tools on this computer.`, 'Docker downloads them again when needed. Running containers and volumes are not affected.'], 'Prune');
      if (!r.ok) return; const x = await guard(() => call('envImagesPrune', {})); if (x) toast(x.result); loadImages();
    });
    pr.disabled = !unused.length; bar.appendChild(pr); box.appendChild(bar);
    const t = el('table', 'env-table'); const hr = el('tr'); ['Image', 'Tag', 'ID', 'Size', 'Created', 'In use'].forEach((h) => { const th = el('th', '', h); th.scope = 'col'; hr.appendChild(th); });
    const th = el('thead'); th.appendChild(hr); t.appendChild(th); const tb = el('tbody');
    R.images.forEach((i) => { const tr = el('tr'); [i.name, i.tag, i.id, i.size_text || core.fmtBytes(i.size), i.created].forEach((x, n) => tr.appendChild(el('td', n < 3 ? 'env-mono' : '', x))); const u = el('td'); u.appendChild(dot(i.in_use ? 'ok' : 'idle', i.in_use ? 'In use' : 'Not used')); u.appendChild(el('span', '', i.in_use ? ' yes' : ' no')); tr.appendChild(u); tb.appendChild(tr); });
    t.appendChild(tb); const w = el('div', 'env-scroll'); w.appendChild(t); box.appendChild(w);
  }
  function volumesView(box) {
    box.appendChild(banner());
    if (!R.volumes) { box.appendChild(note('', 'Loading volumes\u2026')); return; }
    box.appendChild(el('p', 'muted small', 'Named volumes that belong to your projects\u2019 environments (database data, caches). Deleting one cannot be undone.'));
    box.appendChild(button('Refresh', 'btn-ghost', loadVolumes));
    if (!R.volumes.length) { box.appendChild(note('muted', 'No volumes yet.')); return; }
    const t = el('table', 'env-table'); const hr = el('tr'); ['Volume', 'Project', 'Size', ''].forEach((h) => { const th = el('th', '', h); th.scope = 'col'; hr.appendChild(th); });
    const th = el('thead'); th.appendChild(hr); t.appendChild(th); const tb = el('tbody');
    R.volumes.forEach((v) => {
      const tr = el('tr'); tr.appendChild(el('td', 'env-mono', v.name)); tr.appendChild(el('td', '', v.project)); tr.appendChild(el('td', 'env-num', v.size === null || v.size === undefined ? 'unknown' : core.fmtBytes(v.size)));
      const a = el('td'); const del = button('Delete\u2026', 'btn-ghost env-danger', async () => {
        const r = await ask('Delete this volume?', [`${v.name} and everything stored in it will be deleted for good.`], 'Delete'); if (!r.ok) return;
        const x = await guard(() => call('envVolumeRm', { root: v.root, name: v.name })); if (x) { toast('Deleted.'); loadVolumes(); }
      });
      del.disabled = v.running; if (v.running) del.title = 'Stop the environment first.'; a.appendChild(del); tr.appendChild(a); tb.appendChild(tr);
    });
    t.appendChild(tb); const w = el('div', 'env-scroll'); w.appendChild(t); box.appendChild(w);
  }

  // ---------------------------------------------------------------- page
  function setView(v) {
    stopLogs(); P.view = v; if (v !== 'detail') P.detail = null;
    if (v === 'images' && !R.images) loadImages();
    if (v === 'volumes') loadVolumes();
    if (v === 'list') { store.refresh(); startPoll(); }
    paint();
  }
  function paint() {
    const host = P.host;
    if (!host || !host.isConnected) return;
    const keep = document.activeElement && host.contains(document.activeElement) ? document.activeElement.id : '';
    host.textContent = '';
    const nav = el('div', 'seg env-nav'); nav.setAttribute('role', 'radiogroup'); nav.setAttribute('aria-label', 'Environments views');
    VIEWS.forEach(([id, label]) => { const b = el('button', 'seg-btn', label); b.type = 'button'; b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String((P.view === id) || (P.view === 'detail' && id === 'list'))); b.addEventListener('click', () => setView(id)); nav.appendChild(b); });
    const bar = el('div', 'page-toolbar env-bar'); bar.appendChild(nav); bar.appendChild(button('Refresh', 'btn-ghost', () => { store.loadDetect(); store.refresh(); if (P.view === 'detail') loadDetail().then(paint); }));
    host.appendChild(bar);
    const box = el('div', 'env-body'); host.appendChild(box);
    if (P.view === 'list') listView(box);
    else if (P.view === 'detail') detailView(box);
    else if (P.view === 'templates') { box.appendChild(banner()); if (hub.envs.templatesView) hub.envs.templatesView(box, { root: P.root || currentRoot(), rows: S.rows, call, toast, ask, done: async (root) => { await store.refresh(); openDetail(root, 'overview'); } }); }
    else if (P.view === 'images') imagesView(box);
    else if (P.view === 'volumes') volumesView(box);
    if (keep) { const f = document.getElementById(keep); if (f) f.focus(); }
  }
  store.subscribe(() => { if (hub.currentPage && hub.currentPage() === 'envs' && !document.querySelector('dialog[open]') && !(P.view === 'detail' && P.tab === 'settings')) paint(); });

  function renderPage(opts) {
    const body = hub.pageFrame('Environments', 'Environments', 'A Docker or Podman environment for each project: databases, ports, logs and a shell, in one place.');
    P.host = el('div', 'env-root'); body.appendChild(P.host);
    if (opts && opts.root) { const r = store.rowFor(opts.root); P.root = opts.root; if (r && r.exists) { openDetail(opts.root); return; } if (opts.view) P.view = opts.view; }
    P.view = (opts && opts.view) || 'list'; P.detail = null;
    if (!S.demo) { store.refresh(); store.loadDetect(); } else S.rows.filter((r) => r.state === 'running').forEach((r) => call('envStats', { root: r.root }).then((s) => { P.statsByRoot[r.root] = Object.fromEntries(s.stats.map((x) => [x.name, x])); paint(); }));
    paint(); startPoll();
  }
  hub.extraPages = hub.extraPages || {};
  hub.extraPages.envs = renderPage;
  hub.envsPage = { P, R, paint, openDetail, setView, ask, set: (patch) => Object.assign(P, patch), setR: (patch) => Object.assign(R, patch) };
}());
