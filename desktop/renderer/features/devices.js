/* Jade Desktop: the Devices page. Android emulators (list, start, stop, a live screen you can click, type into and install an APK on),
   the iOS Simulator (macOS only, greyed out elsewhere) and computer use (opt-in, off by default). Every node is built with textContent.
   The screen is a data: image refreshed 3 to 4 times a second while the page is open; a press and release on it become a tap or a swipe. */
(function () {
  'use strict';
  const core = window.jadeDevicesCore;
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!core || !api) return;

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const button = (text, cls, fn) => { const b = el('button', 'btn ' + (cls || 'btn-ghost') + ' btn-sm', text); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; };
  const toast = (t) => (typeof hub.toast === 'function' ? hub.toast(t) : undefined);
  async function call(name, payload) {
    if (typeof api[name] !== 'function') throw new Error('not available yet');
    const r = await api[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }

  // demo: { state, frame: { url, w, h }, sources, shot } (evidence tour only: fixed sample data, no adb, no capture)
  const S = { state: null, error: '', serial: '', frame: null, sources: null, shot: null, msg: '', demo: null, poll: 0, last: '' };
  let root = null;
  let screen = null;

  const demoOn = () => !!S.demo;
  async function load() {
    try {
      S.state = demoOn() ? S.demo.state : await call('devicesState');
      S.error = '';
      if (S.serial && !S.state.android.devices.some((d) => d.serial === S.serial && d.state === 'device')) { S.serial = ''; S.frame = null; }
      if (!S.serial && !demoOn()) { const d = S.state.android.devices.find((x) => x.state === 'device'); if (d) S.serial = d.serial; }
      if (demoOn() && S.demo.serial) { S.serial = S.demo.serial; S.frame = S.demo.frame; }
    } catch (e) { S.error = e.message; }
    paint();
    if (S.serial && !demoOn()) startPolling();
  }
  async function run(fn, done) {
    try { const r = await fn(); if (done) S.msg = done; return r; } catch (e) { S.msg = e.message; return null; } finally { await load(); }
  }

  // ---------------------------------------------------------------- the live screen
  function startPolling() {
    const id = ++S.poll;
    (async function tick() {
      while (id === S.poll && S.serial && hub.currentPage && hub.currentPage() === 'devices' && !demoOn()) {
        const t0 = Date.now();
        try {
          const f = await call('devicesShot', { serial: S.serial });
          if (id !== S.poll) return;
          S.frame = f;
          if (screen) { screen.src = f.url; screen.hidden = false; }
        } catch (e) { if (screen && id === S.poll) { S.msg = e.message; const m = root && root.querySelector('.dv-msg'); if (m) m.textContent = e.message; } await new Promise((r) => setTimeout(r, 1500)); }
        await new Promise((r) => setTimeout(r, Math.max(120, 280 - (Date.now() - t0))));
      }
    }());
  }
  const stopPolling = () => { S.poll += 1; };
  hub.on('page', () => { if (!hub.currentPage || hub.currentPage() !== 'devices') stopPolling(); });
  if (typeof api.onDevices === 'function') {
    api.onDevices((m) => {
      if (!m || demoOn()) return;
      if (m.type === 'computer') {
        if (m.action) S.last = m.action;
        if (m.active === false) { S.shot = null; if (m.reason) S.msg = m.reason; }
        if (hub.currentPage && hub.currentPage() === 'devices') load();
      }
    });
  }

  function pointer(img) {
    let down = null;
    img.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; down = { x: e.offsetX, y: e.offsetY, t: e.timeStamp }; try { img.setPointerCapture(e.pointerId); } catch { /* synthetic event */ } e.preventDefault(); });
    img.addEventListener('pointerup', async (e) => {
      if (!down || !S.frame) { down = null; return; }
      const g = core.gesture(down, { x: e.offsetX, y: e.offsetY, t: e.timeStamp }, { w: img.clientWidth, h: img.clientHeight }, { w: S.frame.w, h: S.frame.h });
      down = null;
      if (!g || demoOn()) return;
      const { kind, ...rest } = g;
      try { await call('devicesInput', { serial: S.serial, kind, ...rest }); } catch (err) { toast(err.message); }
    });
    img.addEventListener('pointercancel', () => { down = null; });
  }
  async function key(k) { if (demoOn()) return; try { await call('devicesInput', { serial: S.serial, kind: 'key', key: k }); } catch (e) { toast(e.message); } }

  function pane() {
    const wrap = el('div', 'dv-pane');
    const stage = el('div', 'dv-phone');
    screen = el('img', 'dv-screen');
    screen.alt = 'Live screen of the Android device ' + S.serial;
    screen.draggable = false;
    screen.tabIndex = 0;
    if (S.frame) screen.src = S.frame.url; else screen.hidden = true;
    pointer(screen);
    stage.appendChild(screen);
    wrap.appendChild(stage);
    const side = el('div', 'dv-side');
    side.appendChild(el('h3', 'dv-sub', S.serial));
    side.appendChild(el('p', 'muted small', 'Click to tap. Press and drag to swipe. The screen refreshes about 3 times a second.'));
    const nav = el('div', 'dv-row');
    [['Back', 'back'], ['Home', 'home'], ['Recents', 'recents']].forEach(([t, k]) => nav.appendChild(button(t, 'btn-ghost', () => key(k))));
    side.appendChild(nav);
    const f = el('form', 'dv-type');
    const inp = el('input', 'field'); inp.type = 'text'; inp.maxLength = 500; inp.placeholder = 'Text to type on the device'; inp.setAttribute('aria-label', 'Text to type on the device'); inp.autocomplete = 'off';
    f.appendChild(inp);
    const send = button('Type', 'btn-primary'); send.type = 'submit';
    f.appendChild(send);
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!inp.value || demoOn()) return;
      try { await call('devicesInput', { serial: S.serial, kind: 'text', text: inp.value }); inp.value = ''; } catch (err) { toast(err.message); }
    });
    side.appendChild(f);
    const acts = el('div', 'dv-row');
    acts.appendChild(button('Install an APK\u2026', 'btn-ghost', async () => {
      if (demoOn()) return;
      const r = await run(() => call('devicesInstall', { serial: S.serial }));
      if (r && !r.canceled) toast('Installed ' + r.name);
    }));
    acts.appendChild(button('Close screen', 'btn-ghost', () => { stopPolling(); S.serial = ''; S.frame = null; paint(); }));
    side.appendChild(acts);
    wrap.appendChild(side);
    return wrap;
  }

  // ---------------------------------------------------------------- sections
  function section(title, lead, status, cls) {
    const box = el('section', 'dv-card' + (cls ? ' ' + cls : ''));
    const top = el('div', 'dv-top');
    top.appendChild(el('h2', 'dv-title', title));
    if (status) { const b = el('span', 'dv-badge dv-' + status.kind, status.text); top.appendChild(b); }
    box.appendChild(top);
    if (lead) box.appendChild(el('p', 'dv-lead', lead));
    return box;
  }
  function androidCard() {
    const a = S.state.android;
    const running = a.devices.filter((d) => d.state === 'device').length;
    const box = section('Android', 'Emulators from your own Android SDK. Jade never downloads or installs the SDK.',
      a.adb || a.emulator ? { kind: running ? 'on' : 'off', text: running ? running + ' running' : 'none running' } : { kind: 'off', text: 'SDK not found' });
    if (a.note) box.appendChild(el('p', 'dv-note', a.note));
    if (a.avds.length) {
      box.appendChild(el('h3', 'dv-sub', 'Virtual devices'));
      const ul = el('ul', 'dv-list');
      a.avds.forEach((n) => {
        const li = el('li', 'dv-item');
        li.appendChild(el('span', 'dv-name', n));
        li.appendChild(button('Start', 'btn-ghost', () => { if (!demoOn()) run(() => call('devicesStart', { avd: n }), n + ' is starting. It can take a minute.').then(() => setTimeout(load, 6000)); }));
        ul.appendChild(li);
      });
      box.appendChild(ul);
    } else if (a.emulator) box.appendChild(el('p', 'muted small', 'No virtual devices yet. Create one in Android Studio (Device Manager).'));
    if (a.devices.length) {
      box.appendChild(el('h3', 'dv-sub', 'Connected'));
      const ul = el('ul', 'dv-list');
      a.devices.forEach((d) => {
        const li = el('li', 'dv-item');
        li.appendChild(el('span', 'dv-name', d.serial));
        li.appendChild(el('span', 'dv-meta', [d.model, d.state, d.emulator ? 'emulator' : 'phone'].filter(Boolean).join(' \u00b7 ')));
        if (d.state === 'device') {
          li.appendChild(button(S.serial === d.serial ? 'Showing' : 'Show screen', 'btn-primary', () => { S.serial = d.serial; S.frame = null; paint(); if (!demoOn()) startPolling(); }));
          if (d.emulator) li.appendChild(button('Stop', 'btn-ghost', () => { if (!demoOn()) run(() => call('devicesStop', { serial: d.serial }), 'Stopping ' + d.serial + '.').then(() => setTimeout(load, 3000)); }));
        }
        ul.appendChild(li);
      });
      box.appendChild(ul);
    }
    if (S.serial) box.appendChild(pane());
    return box;
  }
  function iosCard() {
    const i = S.state.ios;
    const box = section('iOS Simulator', 'Boot a simulator, see its screen and open a web address in it. Needs a Mac with Xcode.', i.supported ? { kind: 'on', text: i.devices.length + ' available' } : { kind: 'off', text: 'macOS only' }, i.supported ? '' : 'dv-disabled');
    if (!i.supported) { box.setAttribute('aria-disabled', 'true'); box.appendChild(el('p', 'dv-note', i.note)); return box; }
    const ul = el('ul', 'dv-list');
    i.devices.slice(0, 30).forEach((d) => {
      const li = el('li', 'dv-item');
      li.appendChild(el('span', 'dv-name', d.name));
      li.appendChild(el('span', 'dv-meta', d.runtime + ' \u00b7 ' + d.state));
      li.appendChild(button(d.state === 'Booted' ? 'Shut down' : 'Boot', 'btn-ghost', () => run(() => call('devicesIos', { op: d.state === 'Booted' ? 'shutdown' : 'boot', udid: d.udid }))));
      if (d.state === 'Booted') li.appendChild(button('Screenshot', 'btn-ghost', async () => { const r = await run(() => call('devicesIos', { op: 'shot', udid: d.udid })); if (r) { S.iosShot = r; paint(); } }));
      ul.appendChild(li);
    });
    box.appendChild(ul);
    const booted = i.devices.find((d) => d.state === 'Booted');
    if (booted) {
      const f = el('form', 'dv-type');
      const inp = el('input', 'field'); inp.type = 'url'; inp.placeholder = 'https://example.com'; inp.setAttribute('aria-label', 'Address to open in the simulator'); inp.maxLength = 2000;
      f.appendChild(inp);
      const go = button('Open in ' + booted.name, 'btn-primary'); go.type = 'submit';
      f.appendChild(go);
      f.addEventListener('submit', (e) => { e.preventDefault(); if (inp.value) run(() => call('devicesIos', { op: 'openurl', udid: booted.udid, url: inp.value }), 'Opened.'); });
      box.appendChild(f);
    }
    if (S.iosShot) { const im = el('img', 'dv-iosshot'); im.alt = 'Simulator screenshot'; im.src = S.iosShot.url; box.appendChild(im); }
    box.appendChild(el('p', 'muted small', 'The simulator is view only here: simctl cannot tap or type.'));
    return box;
  }
  function computerCard() {
    const c = S.state.computer;
    const box = section('Computer use', '', { kind: c.active ? 'live' : c.enabled ? 'on' : 'off', text: c.active ? 'active' : c.enabled ? 'on, no window' : 'off' }, 'dv-danger');
    const warn = el('div', 'dv-warn');
    warn.setAttribute('role', 'note');
    warn.appendChild(el('strong', '', 'Be careful. This lets an AI see and control a window on this computer.'));
    warn.appendChild(el('p', '', 'It is off until you turn it on. You choose one window; the AI can only look at and act on that window. You must allow every single click, key press and screenshot in a dialog (there is no "always allow"). A red border shows while it is active, and Esc stops it at once. Do not choose a window that shows passwords, banking or private messages.'));
    box.appendChild(warn);
    const row = el('div', 'dv-row');
    row.appendChild(button(c.enabled ? 'Turn off computer use' : 'Turn on computer use\u2026', c.enabled ? 'btn-ghost' : 'btn-danger', async () => {
      if (demoOn()) return;
      await run(() => call('computerSet', { enabled: !c.enabled }));
    }));
    if (c.enabled) row.appendChild(button(c.active ? 'Choose another window' : 'Choose a window\u2026', 'btn-primary', async () => {
      if (demoOn()) return;
      const r = await run(() => call('computerSources'));
      if (r) { S.sources = r.sources; paint(); }
    }));
    if (c.active) {
      row.appendChild(button('Take a screenshot', 'btn-ghost', async () => { const r = await run(() => call('computerShot')); if (r) { S.shot = r; paint(); } }));
      row.appendChild(button('Stop (Esc)', 'btn-danger', () => { run(() => call('computerStop'), 'Stopped.'); }));
    }
    box.appendChild(row);
    const facts = el('dl', 'dv-facts');
    const fact = (k, v) => { facts.appendChild(el('dt', '', k)); facts.appendChild(el('dd', '', v)); };
    fact('Window', c.active ? `${c.window.name} (${c.window.kind})` : 'none chosen');
    fact('Helper', c.helper);
    if (S.last) fact('Last action', S.last);
    box.appendChild(facts);
    if (c.note) box.appendChild(el('p', 'muted small', c.note));
    if (S.sources && c.enabled) {
      box.appendChild(el('h3', 'dv-sub', 'Pick one window or screen'));
      const grid = el('div', 'dv-sources');
      S.sources.forEach((s) => {
        const b = el('button', 'dv-source');
        b.type = 'button';
        if (s.thumb) { const im = el('img'); im.alt = ''; im.src = s.thumb; b.appendChild(im); }
        b.appendChild(el('span', 'dv-source-name', s.name));
        b.appendChild(el('span', 'dv-meta', s.kind === 'screen' ? 'screenshots only' : 'screenshots, clicks and typing'));
        b.addEventListener('click', async () => { if (demoOn()) return; S.sources = null; await run(() => call('computerPick', { id: s.id }), 'Now limited to ' + s.name + '.'); });
        grid.appendChild(b);
      });
      box.appendChild(grid);
    }
    if (S.shot) { const im = el('img', 'dv-iosshot'); im.alt = 'Screenshot of the chosen window'; im.src = S.shot.url; box.appendChild(im); }
    return box;
  }

  function summary() {
    const s = S.state;
    const run_ = s.android.devices.filter((d) => d.state === 'device').length;
    const strip = el('ul', 'dv-strip');
    [['Android', s.android.adb || s.android.emulator ? `${s.android.avds.length} virtual, ${run_} running` : 'SDK not found'],
      ['iOS Simulator', s.ios.supported ? `${s.ios.devices.length} available` : 'macOS only'],
      ['Computer use', s.computer.active ? 'active' : s.computer.enabled ? 'on' : 'off']].forEach(([k, v]) => {
      const li = el('li', 'dv-chip');
      li.appendChild(el('span', 'dv-chip-k', k));
      li.appendChild(el('span', 'dv-chip-v', v));
      strip.appendChild(li);
    });
    return strip;
  }

  function paint() {
    if (!root || !root.isConnected) return;
    root.textContent = '';
    screen = null;
    if (S.error) root.appendChild(el('p', 'dv-note', S.error));
    if (!S.state) { root.appendChild(el('p', 'muted', 'Looking for devices\u2026')); return; }
    root.appendChild(summary());
    const msg = el('p', 'dv-msg muted small', S.msg);
    msg.setAttribute('role', 'status');
    root.appendChild(msg);
    root.appendChild(androidCard());
    root.appendChild(iosCard());
    root.appendChild(computerCard());
  }

  function renderPage() {
    const body = hub.pageFrame('Devices', 'Devices', 'Emulators, simulators and computer use. Everything the AI does here asks you first.');
    if (!body) return;
    const bar = el('div', 'page-toolbar');
    bar.appendChild(button('Refresh', 'btn-ghost', load));
    body.appendChild(bar);
    root = el('div', 'dv-root');
    body.appendChild(root);
    paint();
    load();
  }

  hub.devices = {
    renderPage, reload: load, state: S,
    // tour / test hooks
    demo: (d) => { stopPolling(); S.demo = d || null; if (!d) { S.serial = ''; S.frame = null; S.sources = null; S.shot = null; S.last = ''; } },
  };
  hub.extraPages = hub.extraPages || {};
  hub.extraPages.devices = renderPage;
}());
