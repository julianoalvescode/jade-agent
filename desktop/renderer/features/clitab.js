/* Jade Desktop: the Jade CLI page. Runs the interactive `jade` of the bundled engine over pipes (no pseudo-terminal), paints its output
   with Jade tokens, and completes slash commands from the CLI's own list (`jade commands --json`).
   Also the "Install the jade command" switch for Settings and the two palette entries.
   Every node is built with textContent. The state logic lives in cli-core.js (tested in node). */
(function () {
  'use strict';
  if (typeof document === 'undefined') return;
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  const core = window.jadeCliCore;
  if (!api || !core) return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const button = (text, cls, fn) => { const b = el('button', 'btn ' + (cls || 'btn-ghost'), text); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; };
  const toast = (t) => (typeof hub.toast === 'function' ? hub.toast(t) : undefined);
  async function call(name, payload) {
    if (typeof api[name] !== 'function') throw new Error('not available yet');
    const r = await api[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }

  let S = core.initial();
  const D = { out: null, input: null, sugg: null, chip: null, hint: null, start: null, stop: null, demo: false };
  const dispatch = (action) => { S = core.reduce(S, action); paint(); };

  function lineNode(segs) {
    const d = el('div', 'cli-line');
    if (!segs.length) { d.appendChild(document.createTextNode('\u200b')); return d; }
    segs.forEach((s) => { const sp = el('span', s.c, s.t); d.appendChild(sp); });
    return d;
  }

  function paint() {
    if (!D.out || !D.out.isConnected) return;
    const stick = D.out.scrollHeight - D.out.scrollTop - D.out.clientHeight < 48;
    D.out.textContent = '';
    const all = S.cur.length ? S.lines.concat([S.cur]) : S.lines;
    if (!all.length) D.out.appendChild(el('p', 'cli-empty muted', S.status === 'running' ? 'Waiting for the CLI\u2026' : 'Press Start to open the same `jade` you get in a terminal, in this project.'));
    all.forEach((segs) => D.out.appendChild(lineNode(segs)));
    if (stick) D.out.scrollTop = D.out.scrollHeight;
    const labels = { stopped: 'Stopped', starting: 'Starting', running: 'Running', exited: 'Ended' };
    D.chip.textContent = labels[S.status] || S.status;
    D.chip.className = 'chip cli-chip ' + ({ running: 'pass', starting: 'warn', exited: 'idle', stopped: 'idle' }[S.status] || 'idle');
    const live = S.status === 'running';
    D.input.disabled = !live;
    D.send.disabled = !live;
    D.start.textContent = live ? 'Restart' : 'Start';
    D.stop.disabled = !live;
    D.hint.textContent = S.error || (live ? 'Enter sends. Up and Down recall earlier lines. Tab completes a slash command.' : 'The CLI is not running.');
    D.hint.className = 'muted small cli-hint' + (S.error ? ' warn' : '');
    if (D.input.value !== S.input) D.input.value = S.input;
    D.sugg.textContent = '';
    D.sugg.hidden = !S.sugg.length;
    D.input.setAttribute('aria-expanded', S.sugg.length ? 'true' : 'false');
    S.sugg.forEach((s, i) => {
      const li = el('li', 'cli-sugg' + (i === S.suggIndex ? ' on' : ''));
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', i === S.suggIndex ? 'true' : 'false');
      li.appendChild(el('span', 'cli-sugg-name', s.name));
      if (s.summary) li.appendChild(el('span', 'cli-sugg-sum muted', s.summary));
      li.addEventListener('mousedown', (e) => { e.preventDefault(); S = { ...S, suggIndex: i }; dispatch({ type: 'suggAccept' }); D.input.focus(); });
      D.sugg.appendChild(li);
    });
  }

  async function start() {
    if (D.demo) return;
    dispatch({ type: 'status', status: 'starting' });
    try {
      if (S.status === 'running') await call('cliStop');
      await call('cliStart', { root: (hub.state && hub.state.root) || undefined });
      dispatch({ type: 'status', status: 'running' });
      if (!S.commands) call('cliCommands').then((c) => dispatch({ type: 'commands', commands: c })).catch(() => {});
      D.input.focus();
    } catch (e) { dispatch({ type: 'status', status: 'stopped', error: e.message }); }
  }

  async function submit() {
    const text = S.input;
    if (!text.trim() || S.status !== 'running') return;
    dispatch({ type: 'submit' });
    try { await call('cliSend', { line: text }); } catch (e) { dispatch({ type: 'status', status: S.status, error: e.message }); }
  }

  function renderPage() {
    const body = hub.pageFrame('Jade CLI', 'Terminal', 'The same `jade` you run in a terminal, inside the app: same project folder, same sessions, same commands. Sessions you start here appear in the sidebar, and the other way round.');
    const bar = el('div', 'page-toolbar cli-bar');
    D.chip = el('span', 'chip cli-chip idle', 'Stopped');
    D.start = button('Start', 'btn-primary', start);
    D.stop = button('Stop', 'btn-ghost', () => { if (!D.demo) call('cliStop').catch((e) => toast(e.message)); });
    bar.appendChild(D.chip); bar.appendChild(D.start); bar.appendChild(D.stop);
    bar.appendChild(button('Clear', 'btn-ghost', () => dispatch({ type: 'clear' })));
    bar.appendChild(button('Copy output', 'btn-ghost', () => { call('copy', { text: core.toText(S) }).then(() => toast('Copied.')).catch((e) => toast(e.message)); }));
    const inst = button('Install the jade command\u2026', 'btn-ghost', () => installToggle());
    inst.classList.add('cli-install');
    bar.appendChild(inst);
    body.appendChild(bar);
    D.out = el('div', 'cli-out');
    D.out.setAttribute('role', 'log');
    D.out.setAttribute('aria-label', 'Jade CLI output');
    D.out.tabIndex = 0;
    body.appendChild(D.out);
    D.sugg = el('ul', 'cli-suggs');
    D.sugg.setAttribute('role', 'listbox');
    D.sugg.setAttribute('aria-label', 'Slash commands');
    D.sugg.id = 'cli-suggs';
    D.sugg.hidden = true;
    body.appendChild(D.sugg);
    const row = el('div', 'cli-row');
    D.input = el('input', 'field cli-input');
    D.input.type = 'text';
    D.input.setAttribute('aria-label', 'Jade CLI input');
    D.input.setAttribute('role', 'combobox');
    D.input.setAttribute('aria-controls', 'cli-suggs');
    D.input.setAttribute('aria-autocomplete', 'list');
    D.input.setAttribute('aria-expanded', 'false');
    D.input.autocomplete = 'off';
    D.input.spellcheck = false;
    D.input.placeholder = 'Type a task or a /command';
    D.input.addEventListener('input', () => dispatch({ type: 'input', text: D.input.value }));
    D.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
      else if (e.key === 'Tab' && S.sugg.length) { e.preventDefault(); dispatch({ type: 'suggAccept' }); }
      else if (e.key === 'ArrowDown' && S.sugg.length) { e.preventDefault(); dispatch({ type: 'suggMove', dir: 'down' }); }
      else if (e.key === 'ArrowUp' && S.sugg.length) { e.preventDefault(); dispatch({ type: 'suggMove', dir: 'up' }); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); dispatch({ type: 'hist', dir: 'up' }); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); dispatch({ type: 'hist', dir: 'down' }); }
      else if (e.key === 'Escape' && S.sugg.length) { e.preventDefault(); S = { ...S, sugg: [], suggIndex: -1 }; paint(); }
    });
    D.send = button('Send', 'btn-primary', submit);
    row.appendChild(D.input); row.appendChild(D.send);
    body.appendChild(row);
    D.hint = el('p', 'muted small cli-hint', '');
    body.appendChild(D.hint);
    paint();
  }

  // -- the jade command -----------------------------------------------------------------
  async function installToggle() {
    try {
      const st = await call('cliInstallState');
      const next = st.installed ? await call('cliUninstall') : await call('cliInstall');
      toast(next.installed ? 'The jade command is installed. Open a new terminal and type: jade' : 'The jade command was removed.');
      return next;
    } catch (e) { toast(e.message); return null; }
  }

  /** Settings > Engine: the switch row. */
  function settingsRows() {
    const r = el('div', 'set-row');
    const t = el('div', 'set-text');
    t.appendChild(el('p', 'set-label', 'Install the jade command'));
    const hint = el('p', 'set-hint muted small', 'Lets you type `jade` in any terminal. It runs the engine bundled with this app. On Windows it adds a folder to your user PATH; you confirm first, and turning it off undoes it.');
    t.appendChild(hint);
    r.appendChild(t);
    const lab = el('label', 'check');
    const cb = el('input'); cb.type = 'checkbox'; cb.setAttribute('aria-label', 'Install the jade command'); cb.disabled = true;
    lab.appendChild(cb); lab.appendChild(document.createTextNode(' On'));
    r.appendChild(lab);
    const note = el('p', 'muted small cli-note');
    note.setAttribute('role', 'status');
    r.appendChild(note);
    const show = (st) => {
      cb.disabled = !st.supported || !st.python;
      cb.checked = !!st.installed;
      note.textContent = st.installed ? `Installed: ${st.file}${st.onPath ? '' : ' (its folder is not on your PATH yet)'}` : (st.python ? '' : 'Python 3.10+ was not found.');
    };
    (hub.cli && hub.cli.demoInstall ? Promise.resolve(hub.cli.demoInstall) : call('cliInstallState')).then(show).catch((e) => { note.textContent = e.message; });
    cb.addEventListener('change', async () => {
      cb.disabled = true;
      const want = cb.checked;
      try { show(want ? await call('cliInstall') : await call('cliUninstall')); } catch (e) { note.textContent = e.message; cb.checked = !want; }
      cb.disabled = false;
    });
    return [r];
  }

  function paletteActions() {
    return [
      { label: 'Open Jade CLI', group: 'App', icon: 'cli', run: () => hub.openPage && hub.openPage('cli') },
      { label: 'Install the jade command\u2026', group: 'App', run: () => installToggle() },
    ];
  }

  hub.on('event', (ev) => {
    if (D.demo || ev.event !== 'cli') return;
    if (ev.type === 'output') dispatch({ type: 'output', data: ev.data });
    else if (ev.type === 'exit') dispatch({ type: 'status', status: 'exited', error: ev.error || (ev.code ? `The CLI ended with code ${ev.code}.` : '') });
  });

  hub.cli = {
    renderPage, settingsRows, paletteActions, installToggle,
    // tour and test hooks
    demo: (on) => { D.demo = !!on; S = core.initial(); },
    feed: (data) => dispatch({ type: 'output', data }),
    setStatus: (status) => dispatch({ type: 'status', status }),
    setCommands: (c) => dispatch({ type: 'commands', commands: c }),
    type: (text) => dispatch({ type: 'input', text }),
    text: () => core.toText(S),
  };
  hub.extraPages = hub.extraPages || {};
  hub.extraPages.cli = renderPage;
}());
