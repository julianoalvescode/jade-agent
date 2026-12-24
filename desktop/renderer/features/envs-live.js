/* Jade Desktop: Environments, the live part that is always loaded. One shared store (engine detection, one row per project, busy actions),
   the container badge in the Projects rail, the environment chip above the composer, and the command palette entries.
   Every node is built with textContent. The Environments page itself is features/envs.js. */
(function () {
  'use strict';
  const core = window.jadeEnvsCore;
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!core || !api) return;

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  async function call(name, payload) {
    if (typeof api[name] !== 'function') throw new Error('not available yet');
    const r = await api[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }

  // rows: one per project folder { root, name, exists, state, containers, ports, error, agent, sources }
  const S = { detect: null, detectError: '', rows: [], busy: {}, loaded: false, loading: false, demo: null, subs: new Set(), timer: 0 };
  const notify = () => { S.subs.forEach((fn) => { try { fn(); } catch { /* one listener must not break the others */ } }); };
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const rowFor = (root) => S.rows.find((r) => norm(r.root) === norm(root)) || null;
  const currentRoot = () => { try { return (hub.getState && hub.getState().root) || ''; } catch { return ''; } };

  async function loadDetect() {
    if (S.demo) return;
    try { S.detect = await call('envDetect', {}); S.detectError = ''; } catch (e) { S.detectError = e.message; }
    notify();
  }
  async function refresh() {
    if (S.demo || S.loading) return;
    S.loading = true;
    try { S.rows = (await call('envOverview', {})).rows || []; S.loaded = true; } catch (e) { S.loaded = true; S.error = e.message; } finally { S.loading = false; }
    paintAll();
    notify();
  }
  function setRow(root, patch) {
    const r = rowFor(root);
    if (r) Object.assign(r, patch);
    else S.rows.push({ root, name: String(root).split(/[\\/]/).pop(), exists: true, ports: [], containers: [], state: 'none', ...patch });
    paintAll();
    notify();
  }

  hub.on('event', (ev) => {
    if (S.demo || !ev) return;
    if (ev.event === 'env_busy') { S.busy[ev.root] = ev.action; paintAll(); notify(); }
    else if (ev.event === 'env_update') {
      delete S.busy[ev.root];
      if (ev.status) setRow(ev.root, { state: ev.status.state, containers: ev.status.containers, exists: true }); else { paintAll(); notify(); }
    }
  });

  // -- Projects rail: a small container icon with the state -----------------------------------
  const SVG = 'http://www.w3.org/2000/svg';
  function boxIcon() {
    const s = document.createElementNS(SVG, 'svg');
    s.setAttribute('viewBox', '0 0 16 16'); s.setAttribute('width', '12'); s.setAttribute('height', '12'); s.setAttribute('fill', 'none');
    s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '1.5'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', 'M8 1.5l5.5 3v6L8 13.5l-5.5-3v-6zM2.5 4.5L8 7.5l5.5-3M8 7.5v6');
    s.appendChild(p);
    return s;
  }
  (hub.railBadges = hub.railBadges || []).push((project, rowEl) => {
    const b = core.railBadge(rowFor(project.path), S.busy[project.path]);
    if (!b) return;
    const chip = el('button', 'env-rail env-t-' + b.tone); chip.type = 'button'; chip.title = b.title + '. Open Environments.';
    chip.setAttribute('aria-label', b.title);
    chip.appendChild(boxIcon());
    chip.addEventListener('click', (e) => { e.stopPropagation(); open(project.path); });
    chip.addEventListener('keydown', (e) => e.stopPropagation());
    rowEl.appendChild(chip);
  });
  function paintAll() { if (hub.projects && hub.projects.repaint) hub.projects.repaint(); paintChip(); }

  // -- Composer chip -----------------------------------------------------------------------------
  let chip = null;
  function paintChip() {
    const row = rowFor(currentRoot());
    const info = core.chipInfo(row, row && row.agent, row && S.busy[row.root]);
    if (!info) { if (chip) chip.hidden = true; return; }
    if (!chip) {
      const host = document.querySelector('#composer .composer-row');
      if (!host) return;
      chip = el('button', 'env-chip'); chip.type = 'button';
      chip.addEventListener('click', () => open(currentRoot()));
      host.insertBefore(chip, document.getElementById('composer-hint'));
    }
    chip.hidden = false;
    chip.className = 'env-chip env-t-' + info.tone;
    chip.textContent = info.text; chip.title = info.title; chip.setAttribute('aria-label', info.title + ' Open Environments.');
  }

  function open(root) { hub.openPage('envs', { root }); }

  hub.on('state', () => paintChip());
  (hub.paletteSources = hub.paletteSources || []).push(() => {
    const list = [{ label: 'Open Environments', group: 'App', hint: '', icon: 'envs', run: () => hub.openPage('envs') }];
    const row = rowFor(currentRoot());
    if (row && row.exists) list.push({ label: `Environment: open ${row.name}`, group: 'App', hint: core.stateInfo(row.state).label, run: () => open(row.root) });
    return list;
  });

  function start() {
    if (S.demo) return;
    refresh();
    clearInterval(S.timer);
    S.timer = setInterval(() => { if (!document.hidden && !S.demo) refresh(); }, 20000);
  }
  setTimeout(start, 2500);

  hub.envs = {
    S, call, refresh, loadDetect, rowFor, open, setRow, subscribe: (fn) => { S.subs.add(fn); return () => S.subs.delete(fn); }, paintAll,
    // tour hook: fixed sample data, no docker and no engine call
    demo(d) { S.demo = d || null; if (d) { S.detect = d.detect; S.rows = d.rows; S.busy = d.busy || {}; S.loaded = true; } else { start(); } paintAll(); notify(); },
  };
}());
