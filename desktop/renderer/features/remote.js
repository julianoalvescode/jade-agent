/* Jade Desktop: Remote page. (1) Remote hosts: run Jade's engine on another computer over ssh and open its projects here.
   (2) Phone companion: a web page for your phone on the same Wi-Fi, paired with a QR code.
   Keys stay in your ssh agent; Jade stores only the host alias, user and port. Every node is built with textContent.
   Pure helpers are exported for node tests; the DOM part only runs in the renderer. */
(function () {
  'use strict';

  // -- pure helpers ------------------------------------------------------------------
  const hostLabel = (h) => `${h.user ? h.user + '@' : ''}${h.alias}${h.port ? ':' + h.port : ''}`;

  /** The chip of a host card: { label, kind } from its live state. */
  function hostChip(h) {
    if (h.busy) return { label: h.busy === 'installing' ? 'Installing' : (h.busy === 'checking' ? 'Checking' : 'Connecting'), kind: 'warn' };
    if (h.state === 'connected') return { label: 'Connected', kind: 'pass' };
    if (h.error) return { label: 'Problem', kind: 'fail' };
    return { label: 'Idle', kind: 'idle' };
  }

  /** What the Check result means for the user, as one line and a flag for the Install button. */
  function checkText(c) {
    if (!c) return { text: '', install: false };
    if (!c.python) return { text: 'python3 was not found on the host. Install Python 3.10 or newer there.', install: false };
    if (!c.pythonOk) return { text: `The host has Python ${c.python}; Jade needs 3.10 or newer.`, install: false };
    if (!c.engine) return { text: `Python ${c.python} is ready. Jade's engine is not installed on the host yet.`, install: true, label: 'Install engine' };
    if (!c.upToDate) return { text: `Python ${c.python}. Engine ${c.engine} on the host, ${c.local} here.`, install: true, label: 'Update engine' };
    return { text: `Python ${c.python}. Engine ${c.engine} is up to date.`, install: false };
  }

  const validRemotePath = (v) => { const s = String(v || '').trim(); return /^\/[^\u0000-\u001f]*$/.test(s) && !s.split('/').some((p) => p === '..' || p === '.') && s.length <= 1024; };

  /** "4 min 20 s" until a pairing code expires; '' when it has. */
  function left(expiresAt, now) {
    const s = Math.max(0, Math.round((expiresAt - now) / 1000));
    if (!s) return '';
    return s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`;
  }

  function deviceLine(d, now) {
    const ago = Math.max(0, Math.round((now - d.lastSeen) / 60000));
    return ago < 1 ? 'seen just now' : (ago < 60 ? `seen ${ago} min ago` : (ago < 1440 ? `seen ${Math.round(ago / 60)} h ago` : `seen ${Math.round(ago / 1440)} d ago`));
  }

  const pure = { hostLabel, hostChip, checkText, validRemotePath, left, deviceLine };
  if (typeof document === 'undefined') { if (typeof module !== 'undefined' && module.exports) module.exports = pure; return; }

  // -- DOM -----------------------------------------------------------------------
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!api) return;
  const SVGNS = 'http://www.w3.org/2000/svg';
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const button = (text, cls, fn) => { const b = el('button', 'btn ' + (cls || 'btn-ghost'), text); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; };
  const toast = (t) => (typeof hub.toast === 'function' ? hub.toast(t) : undefined);
  async function call(name, payload) {
    if (typeof api[name] !== 'function') throw new Error('not available yet');
    const r = await api[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }

  const S = { remote: null, comp: null, ssh: [], checks: {}, box: null, demo: false, err: '', tick: null };

  async function loadRemote() {
    if (S.demo) { paint(); return; }
    try { S.remote = await call('remoteState'); S.comp = await call('companionState'); S.err = ''; } catch (e) { S.err = e.message; }
    paint();
    if (hub.projects && hub.projects.repaint) hub.projects.repaint();
  }
  async function act(fn, ok) {
    try { const r = await fn(); if (ok) toast(ok); return r; } catch (e) { toast(e.message); return null; } finally { await loadRemote(); }
  }

  // ---- dialogs ----
  function dialog(title, body, actions) {
    const d = el('dialog', 'modal rm-dlg'); d.setAttribute('aria-label', title);
    const f = el('form', 'modal-body'); f.method = 'dialog';
    f.appendChild(el('h2', 'modal-title', title));
    body.forEach((n) => f.appendChild(n));
    const msg = el('p', 'cmp-msg'); msg.setAttribute('role', 'alert'); f.appendChild(msg);
    const acts = el('div', 'modal-actions');
    const cancel = button('Cancel', 'btn-ghost', () => d.close('cancel')); acts.appendChild(cancel);
    const ok = el('button', 'btn btn-primary', actions.label); ok.type = 'submit'; acts.appendChild(ok);
    f.appendChild(acts);
    f.addEventListener('submit', async (e) => {
      e.preventDefault(); ok.disabled = true;
      try { await actions.run(); d.close('ok'); } catch (err) { msg.textContent = err.message; } finally { ok.disabled = false; }
    });
    d.appendChild(f); d.addEventListener('close', () => d.remove());
    document.body.appendChild(d); d.showModal();
    return d;
  }
  let uid = 0;
  function field(label, input, hint) {
    const w = el('div', 'rm-field'); uid += 1; input.id = 'rm-f-' + uid;
    const l = el('label', 'rm-label', label); l.htmlFor = input.id; w.appendChild(l); w.appendChild(input);
    if (hint) w.appendChild(el('p', 'muted small', hint));
    return w;
  }

  async function addHost() {
    let cfg = [];
    try { cfg = (await call('remoteSshConfig')).hosts; } catch { /* manual entry still works */ }
    const sel = el('select', 'field');
    sel.appendChild(Object.assign(el('option', '', cfg.length ? 'Choose a host from your ssh config' : 'No hosts found in ~/.ssh/config'), { value: '' }));
    cfg.forEach((h) => sel.appendChild(Object.assign(el('option', '', `${h.alias}${h.hostName ? '  (' + h.hostName + ')' : ''}`), { value: h.alias })));
    const alias = el('input', 'field'); alias.type = 'text'; alias.autocomplete = 'off'; alias.spellcheck = false; alias.placeholder = 'alias';
    const user = el('input', 'field'); user.type = 'text'; user.autocomplete = 'off'; user.placeholder = 'optional';
    const port = el('input', 'field'); port.type = 'text'; port.inputMode = 'numeric'; port.placeholder = 'optional (22)';
    sel.addEventListener('change', () => { const h = cfg.find((x) => x.alias === sel.value); if (h) { alias.value = h.alias; user.value = h.user || ''; port.value = h.port ? String(h.port) : ''; } });
    dialog('Add a remote host', [
      el('p', 'muted small', 'Jade uses your ssh setup and your ssh agent. It never asks for, reads or stores a key or a password.'),
      field('From your ssh config', sel), field('Host alias', alias), field('User', user), field('Port', port)],
    { label: 'Add host', run: async () => { await call('remoteHostSave', { alias: alias.value.trim(), user: user.value.trim(), port: port.value.trim() }); toast('Host added. Check it, then install the engine.'); await loadRemote(); } });
  }

  function openProject(h, preset) {
    const path = el('input', 'field'); path.type = 'text'; path.autocomplete = 'off'; path.spellcheck = false; path.placeholder = '/home/you/projects/app'; path.value = preset || '';
    dialog(`Open a project on ${h.alias}`, [
      el('p', 'muted small', 'Type the full path of the project folder on the host. The editor, terminal and chat only reach files inside it.'),
      field('Folder on the host', path)],
    { label: 'Open', run: async () => {
      if (!validRemotePath(path.value)) throw new Error('Use a full path that starts with /');
      await openRemote(h.alias, path.value.trim());
    } });
  }

  async function openRemote(alias, root) {
    await call('remoteOpen', { alias, root });
    if (hub.closePage) hub.closePage();
    if (hub.actions && hub.actions.newChatIn) await hub.actions.newChatIn(root);
    await loadRemote();
  }

  // ---- hosts ----
  function hostCard(h) {
    const card = el('article', 'rm-card'); card.dataset.host = h.alias;
    const top = el('div', 'rm-top');
    top.appendChild(el('h3', 'rm-title', hostLabel(h)));
    const chip = hostChip(h); top.appendChild(el('span', 'st st-' + chip.kind, chip.label.toUpperCase()));
    card.appendChild(top);
    const ck = S.checks[h.alias];
    const t = checkText(ck);
    if (t.text) card.appendChild(el('p', 'rm-detail', t.text));
    if (h.error) card.appendChild(el('p', 'mcp-banner warn', h.error));
    const projs = (S.remote.projects || []).filter((p) => p.host === h.alias);
    projs.forEach((p) => {
      const r = el('div', 'rm-proj');
      r.appendChild(el('span', 'rm-badge', h.alias));
      const nm = el('span', 'rm-pname', p.root); nm.title = p.root; r.appendChild(nm);
      r.appendChild(button(p.connected ? 'Reopen' : 'Open', 'btn-ghost btn-sm', () => act(() => openRemote(h.alias, p.root).catch((e) => { toast(e.message); }))));
      const rm = button('Forget', 'btn-ghost btn-sm', () => act(() => call('remoteProjectRemove', { id: p.id })));
      rm.setAttribute('aria-label', 'Forget ' + p.root); r.appendChild(rm);
      card.appendChild(r);
    });
    const row = el('div', 'rm-actions');
    const busy = !!h.busy;
    const check = button('Check', 'btn-ghost btn-sm', () => act(async () => { S.checks[h.alias] = await call('remoteCheck', { alias: h.alias }); }));
    check.disabled = busy; row.appendChild(check);
    if (t.install) { const inst = button(t.label, 'btn-primary btn-sm', () => act(async () => { S.checks[h.alias] = await call('remoteInstall', { alias: h.alias }); }, 'Engine installed on the host.')); inst.disabled = busy; row.appendChild(inst); }
    const open = button('Open project\u2026', 'btn-primary btn-sm', () => openProject(h)); open.disabled = busy; row.appendChild(open);
    if (h.state === 'connected') row.appendChild(button('Disconnect', 'btn-ghost btn-sm', () => act(() => call('remoteClose'), 'Disconnected.')));
    const rm = button('Remove', 'btn-ghost btn-sm', () => act(() => call('remoteHostRemove', { alias: h.alias })));
    rm.setAttribute('aria-label', 'Remove host ' + h.alias); row.appendChild(rm);
    card.appendChild(row);
    return card;
  }

  function hostsSection() {
    const sec = el('section', 'rm-section'); sec.setAttribute('aria-label', 'Remote hosts');
    const head = el('div', 'rm-head');
    head.appendChild(el('h3', 'rm-h', 'Remote hosts'));
    head.appendChild(button('Add host\u2026', 'btn-primary btn-sm', addHost));
    sec.appendChild(head);
    sec.appendChild(el('p', 'muted small', 'Work on a project that lives on another computer. Jade copies its engine to ~/.jade/engine on the host (scp, no install script) and talks to it over ssh. Needs python3 3.10+ there.'));
    const hosts = S.remote.hosts || [];
    if (!hosts.length) { const e = el('p', 'rm-empty', 'No hosts yet. Add one from your ssh config.'); sec.appendChild(e); return sec; }
    const grid = el('div', 'rm-grid'); hosts.forEach((h) => grid.appendChild(hostCard(h))); sec.appendChild(grid);
    return sec;
  }

  // ---- phone companion ----
  function qrSvg(q) {
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('viewBox', `-4 -4 ${q.size + 8} ${q.size + 8}`); svg.setAttribute('class', 'rm-qr'); svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'QR code with the one-time pairing link'); svg.setAttribute('shape-rendering', 'crispEdges');
    const bg = document.createElementNS(SVGNS, 'rect'); bg.setAttribute('x', '-4'); bg.setAttribute('y', '-4'); bg.setAttribute('width', String(q.size + 8)); bg.setAttribute('height', String(q.size + 8)); bg.style.fill = 'var(--paper)'; // a QR code is dark on light in every theme
    const p = document.createElementNS(SVGNS, 'path'); p.setAttribute('d', q.path); p.style.fill = 'var(--ink)';
    svg.appendChild(bg); svg.appendChild(p);
    return svg;
  }

  function companionSection() {
    const c = S.comp || { running: false, addresses: [], devices: [] };
    const sec = el('section', 'rm-section'); sec.setAttribute('aria-label', 'Phone companion');
    const head = el('div', 'rm-head');
    head.appendChild(el('h3', 'rm-h', 'Phone companion'));
    head.appendChild(el('span', 'st st-' + (c.running ? 'pass' : 'idle'), c.running ? 'ON' : 'OFF'));
    sec.appendChild(head);
    sec.appendChild(el('p', 'muted small', 'A small page for your phone on the same Wi-Fi: see sessions and workspaces, approve or reject requests, send a message and read the latest answer. Off by default. Nothing leaves your network, and it listens only on the address you pick.'));
    const controls = el('div', 'rm-actions');
    if (!c.running) {
      const sel = el('select', 'field rm-select'); sel.setAttribute('aria-label', 'Network address');
      (c.addresses || []).forEach((a) => sel.appendChild(Object.assign(el('option', '', `${a.address}  (${a.name}${a.loopback ? ', this computer only' : ''})`), { value: a.address })));
      if (c.host) sel.value = c.host;
      controls.appendChild(sel);
      const on = button('Turn on', 'btn-primary btn-sm', () => act(() => call('companionStart', { host: sel.value }), 'Companion is on.')); on.disabled = !(c.addresses || []).length;
      controls.appendChild(on);
      if (!(c.addresses || []).length) controls.appendChild(el('span', 'muted small', 'No private network address found. Connect to Wi-Fi first.'));
    } else {
      controls.appendChild(el('span', 'rm-addr', `https://${c.host}:${c.port}`));
      controls.appendChild(button('Pair a phone', 'btn-primary btn-sm', () => act(() => call('companionPair'))));
      controls.appendChild(button('Turn off', 'btn-ghost btn-sm', () => act(() => call('companionStop'), 'Companion is off.')));
    }
    sec.appendChild(controls);
    if (c.running && c.pairing) {
      const box = el('div', 'rm-pair');
      box.appendChild(qrSvg(c.pairing.qr));
      const info = el('div', 'rm-pair-info');
      info.appendChild(el('p', 'rm-pair-title', 'Scan with your phone camera'));
      info.appendChild(el('p', 'muted small', 'The page opens with a certificate warning because Jade made the certificate itself. Check that this fingerprint starts the same on the phone (Advanced, certificate details), then continue.'));
      info.appendChild(el('p', 'rm-fp', (c.fingerprint || '').slice(0, 29) + '\u2026'));
      const t = el('p', 'rm-left', 'Expires in ' + (left(c.pairing.expiresAt, Date.now()) || '0 s')); t.dataset.exp = String(c.pairing.expiresAt); info.appendChild(t);
      box.appendChild(info);
      sec.appendChild(box);
    }
    sec.appendChild(el('h4', 'rm-sub', 'Paired phones'));
    if (!(c.devices || []).length) sec.appendChild(el('p', 'muted small', 'None. Turn the companion on and pair a phone.'));
    (c.devices || []).forEach((d) => {
      const r = el('div', 'rm-dev');
      r.appendChild(el('span', 'rm-dev-name', d.name));
      r.appendChild(el('span', 'muted small', deviceLine(d, Date.now())));
      const rv = button('Revoke', 'btn-ghost btn-sm', () => act(() => call('companionRevoke', { id: d.id }), 'Phone revoked.')); rv.setAttribute('aria-label', 'Revoke ' + d.name); r.appendChild(rv);
      sec.appendChild(r);
    });
    if ((c.devices || []).length > 1) sec.appendChild(button('Revoke all', 'btn-ghost btn-sm', () => act(() => call('companionRevokeAll'), 'All phones revoked.')));
    if (c.error) sec.appendChild(el('p', 'mcp-banner warn', c.error));
    return sec;
  }

  function paint() {
    const box = S.box;
    if (!box || !box.isConnected) return;
    box.textContent = '';
    if (S.err && !S.remote) { box.appendChild(el('p', 'mcp-banner warn', S.err)); return; }
    if (!S.remote) { box.appendChild(el('p', 'muted', 'Loading\u2026')); return; }
    box.appendChild(hostsSection());
    box.appendChild(companionSection());
  }

  function renderPage() {
    const body = hub.pageFrame('Remote', 'Remote hosts and phone', 'Run Jade on another computer over ssh, and reach it from your phone on the same network.');
    const bar = el('div', 'page-toolbar'); bar.appendChild(button('Refresh', 'btn-ghost', loadRemote)); body.appendChild(bar);
    S.box = el('div', 'rm-root'); body.appendChild(S.box);
    paint(); loadRemote();
    clearInterval(S.tick);
    S.tick = setInterval(() => { // the countdown of the pairing code
      if (!S.box || !S.box.isConnected) { clearInterval(S.tick); return; }
      const t = S.box.querySelector('.rm-left');
      if (t) { const l = left(Number(t.dataset.exp), Date.now()); t.textContent = l ? 'Expires in ' + l : 'Expired. Press Pair a phone again.'; }
    }, 1000);
  }

  // ---- Projects rail: remote projects with a host badge ----
  function railRows() {
    if (!S.remote || !(S.remote.projects || []).length) return [];
    const out = [];
    const head = el('li', 'pr-item d0 k-remote-head'); head.setAttribute('role', 'none');
    head.appendChild(el('div', 'pr-gname rm-rail-h', 'Remote'));
    out.push(head);
    S.remote.projects.forEach((p) => {
      const li = el('li', 'pr-item d0 k-remote'); li.setAttribute('role', 'none');
      const b = el('div', 'pr-row'); b.setAttribute('role', 'treeitem'); b.tabIndex = 0; b.title = `${p.host}:${p.root}`;
      b.appendChild(el('span', 'pr-dot d-' + (p.connected ? 'running' : 'idle')));
      b.appendChild(el('span', 'pr-pname', p.name));
      b.appendChild(el('span', 'rm-badge', p.host));
      const go = () => { if (S.demo) return; openRemote(p.host, p.root).catch((e) => toast(e.message)); };
      b.addEventListener('click', go);
      b.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      li.appendChild(b); out.push(li);
    });
    return out;
  }
  (hub.railExtras = hub.railExtras || []).push(railRows);

  hub.on('event', (ev) => {
    if (S.demo) return;
    if (ev.event === 'remote_update' && ev.remote) { S.remote = ev.remote; paint(); if (hub.projects && hub.projects.repaint) hub.projects.repaint(); }
    else if (ev.event === 'companion_update' && ev.companion) { S.comp = ev.companion; if (hub.currentPage && hub.currentPage() === 'remote') paint(); }
  });
  loadRemote();

  hub.remote = {
    renderPage, reload: loadRemote,
    // tour / test hooks
    demo: (d) => { S.demo = !!d; if (d) { S.remote = d.remote; S.comp = d.comp; S.checks = d.checks || {}; S.err = ''; } paint(); if (hub.projects && hub.projects.repaint) hub.projects.repaint(); },
  };
  hub.extraPages = hub.extraPages || {};
  hub.extraPages.remote = renderPage;
}());
