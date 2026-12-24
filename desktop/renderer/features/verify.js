/* Jade Desktop: the Preview tab (a local dev server in a sandboxed native view) and the Terminal tab (one command you type).
   Pure helpers are exported for node tests; the DOM part only runs in the renderer. Every node is built with textContent.
   The native view, the URL allowlist and the shell all live in the main process (src/verify.js); nothing here is trusted. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  if (typeof document !== 'undefined' && root.jade) lib.mount(root, document);
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const MAX_DOM_LINES = 5000;
  const HISTORY_MAX = 100;

  // -- pure helpers --------------------------------------------------------------
  /** Local dev server URLs printed in some text (http only; 0.0.0.0 becomes localhost). Order kept, duplicates dropped. */
  function findDevUrls(text) {
    const out = [];
    const re = /\bhttp:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{1,5})((?:\/[^\s"'<>`\\^{}|]*)?)/gi;
    let m;
    const s = String(text || '').replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
    while ((m = re.exec(s)) !== null) {
      const port = Number(m[2]);
      if (port < 1 || port > 65535) continue;
      const host = m[1].toLowerCase() === '0.0.0.0' ? 'localhost' : m[1].toLowerCase();
      const url = `http://${host}:${port}${m[3].replace(/[.,;:!?)\]]+$/, '')}`;
      if (!out.includes(url)) out.push(url);
    }
    return out;
  }

  const SGR_FG = { 30: 0, 31: 1, 32: 2, 33: 3, 34: 4, 35: 5, 36: 6, 37: 7, 90: 8, 91: 9, 92: 10, 93: 11, 94: 12, 95: 13, 96: 14, 97: 15 };
  const ANSI_TOKEN = /\u001b\[([0-9;]*)m|\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b/g;
  /** One line to segments [{ text, cls }]. Colors map to Jade classes (an-0..an-15, an-b, an-d, an-u); every other escape is dropped.
      shortcut: style resets at each line, so a color that spans several lines is only colored on its first line. */
  function parseAnsi(line) {
    const segs = [];
    let st = { fg: null, b: false, d: false, u: false };
    const cls = () => [st.fg === null ? '' : 'an-' + st.fg, st.b ? 'an-b' : '', st.d ? 'an-d' : '', st.u ? 'an-u' : ''].filter(Boolean).join(' ');
    const push = (t) => { if (t) segs.push({ text: t, cls: cls() }); };
    let last = 0;
    const s = String(line);
    let m;
    ANSI_TOKEN.lastIndex = 0;
    while ((m = ANSI_TOKEN.exec(s)) !== null) {
      push(s.slice(last, m.index));
      last = m.index + m[0].length;
      if (m[1] === undefined) continue;
      const codes = m[1] === '' ? [0] : m[1].split(';').map((x) => Number(x) || 0);
      for (let i = 0; i < codes.length; i += 1) {
        const c = codes[i];
        if (c === 0) st = { fg: null, b: false, d: false, u: false };
        else if (c === 1) st.b = true;
        else if (c === 2) st.d = true;
        else if (c === 4) st.u = true;
        else if (c === 22) { st.b = false; st.d = false; } else if (c === 24) st.u = false;
        else if (c === 39) st.fg = null;
        else if (c in SGR_FG) st.fg = SGR_FG[c];
        else if (c === 38 || c === 48) i += codes[i + 1] === 5 ? 2 : (codes[i + 1] === 2 ? 4 : 0); // 256/true color: skipped
      }
    }
    push(s.slice(last));
    return segs;
  }

  /** Command history with Up/Down. `draft` is what was typed before the first Up. */
  function makeHistory(max = HISTORY_MAX) {
    const items = [];
    let pos = 0;
    let draft = '';
    return {
      items,
      add(cmd) { const c = String(cmd).trim(); if (c && items[items.length - 1] !== c) items.push(c); if (items.length > max) items.shift(); pos = items.length; draft = ''; },
      prev(current) { if (!items.length) return null; if (pos === items.length) draft = current; pos = Math.max(0, pos - 1); return items[pos]; },
      next() { if (pos >= items.length) return null; pos += 1; return pos === items.length ? draft : items[pos]; },
    };
  }

  const fmtDuration = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`);
  /** Keep only the last `max` children of a node (the output cap in the DOM). Returns how many were removed. */
  function capChildren(node, max) { let n = 0; while (node.childNodes.length > max) { node.removeChild(node.firstChild); n += 1; } return n; }

  const lib = { findDevUrls, parseAnsi, makeHistory, fmtDuration, capChildren, MAX_DOM_LINES, HISTORY_MAX };

  // -- DOM -----------------------------------------------------------------------
  lib.mount = function mount(win, doc) {
    const api = win.jade;
    const hub = win.jadeApp = win.jadeApp || {};
    if (typeof hub.registerPanelTab !== 'function') return; // the side panel is not here
    const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
    const toast = (t) => { if (typeof hub.toast === 'function') hub.toast(t); };
    async function call(name, payload) {
      const r = await api[name](payload);
      if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
      return r.value;
    }
    const button = (text, label, fn, cls) => { const b = el('button', cls || 'btn btn-ghost btn-sm', text); b.type = 'button'; if (label) b.setAttribute('aria-label', label); b.addEventListener('click', fn); return b; };
    const act = () => hub.actions || {};

    // -- offer to open a dev server found in tool calls, AI text or terminal output -------
    const offered = new Set();
    const offer = el('div', 'vf-offer');
    offer.setAttribute('role', 'status');
    offer.hidden = true;
    const offerText = el('span', 'vf-offer-text');
    let offerUrl = '';
    offer.appendChild(el('span', 'vf-offer-dot'));
    offer.appendChild(offerText);
    offer.appendChild(button('Open in preview', null, () => { const u = offerUrl; offer.hidden = true; openInPreview(u); }, 'btn btn-primary btn-sm'));
    offer.appendChild(button('\u00d7', 'Dismiss', () => { offer.hidden = true; }, 'vf-offer-x'));
    const composer = doc.getElementById('composer');
    if (composer && composer.parentNode) composer.parentNode.insertBefore(offer, composer);
    function notice(text) {
      findDevUrls(text).forEach((u) => {
        if (offered.has(u)) return;
        offered.add(u);
        offerUrl = u;
        offerText.textContent = 'Dev server found at ' + u;
        offer.hidden = false;
      });
    }
    const tails = {};
    hub.on('event', (ev) => {
      if (ev.event === 'tool_call' && ev.detail) notice(ev.detail);
      else if (ev.event === 'text_delta' && ev.text) { tails.t = ((tails.t || '') + ev.text).slice(-600); notice(tails.t); }
    });

    function openInPreview(url) { hub.selectPanelTab('preview'); pv.navigate(url); }

    // ============================== Preview ==============================
    const pv = (() => {
      const S = { url: '', title: '', loading: false, back: false, fwd: false, wide: false, logs: [], active: false, loaded: false };
      const rootEl = el('div', 'vf-pane vf-preview');
      const bar = el('form', 'vf-bar');
      bar.setAttribute('role', 'search');
      bar.autocomplete = 'off';
      const bBack = button('\u2190', 'Back', () => navAct('back'), 'vf-icon');
      const bFwd = button('\u2192', 'Forward', () => navAct('forward'), 'vf-icon');
      const bReload = button('\u21bb', 'Reload', () => navAct(S.loading ? 'stop' : 'reload'), 'vf-icon');
      const urlLabel = el('label', 'sr-only', 'Local address to preview');
      urlLabel.htmlFor = 'vf-url';
      const urlIn = el('input', 'vf-url');
      urlIn.id = 'vf-url';
      urlIn.type = 'text';
      urlIn.spellcheck = false;
      urlIn.placeholder = 'localhost:3000';
      urlIn.maxLength = 2048;
      const go = el('button', 'btn btn-primary btn-sm', 'Go');
      go.type = 'submit';
      [bBack, bFwd, bReload, urlLabel, urlIn, go].forEach((n) => bar.appendChild(n));
      const bar2 = el('div', 'vf-bar vf-bar2');
      const bShot = button('Send to Jade', 'Send a screenshot and the console to Jade', sendToJade, 'btn btn-ghost btn-sm');
      const bExt = button('Browser', 'Open this page in the system browser', () => call('previewExternal').catch((e) => msg(e.message)));
      const bWide = button('Pop out', 'Make the preview larger', () => setWide(!S.wide));
      bWide.setAttribute('aria-pressed', 'false');
      const loadState = el('span', 'vf-state');
      [loadState, el('span', 'panel-spacer'), bShot, bExt, bWide].forEach((n) => bar2.appendChild(n));
      const note = el('p', 'vf-msg');
      note.setAttribute('role', 'alert');
      note.hidden = true;
      const stage = el('div', 'vf-stage');
      stage.setAttribute('role', 'region');
      stage.setAttribute('aria-label', 'Preview of the local page');
      const hint = el('div', 'vf-hint');
      hint.appendChild(el('p', 'panel-empty-title', 'Preview a local app'));
      hint.appendChild(el('p', '', 'Start your dev server in the Terminal tab, then type its address above. Only localhost, 127.0.0.1 and [::1] with a port can be shown.'));
      stage.appendChild(hint);
      const logHead = el('div', 'vf-loghead');
      const logTitle = el('span', 'vf-logtitle', 'Console');
      const logCount = el('span', 'vf-logcount');
      logHead.appendChild(logTitle);
      logHead.appendChild(logCount);
      logHead.appendChild(el('span', 'panel-spacer'));
      logHead.appendChild(button('Clear', 'Clear the preview log', () => { S.logs = []; call('previewClear').catch(() => {}); paintLog(); }));
      const logBox = el('ol', 'vf-log');
      logBox.tabIndex = 0;
      logBox.setAttribute('aria-label', 'Preview console and failed requests');
      [bar, bar2, note, stage, logHead, logBox].forEach((n) => rootEl.appendChild(n));

      function msg(text) { note.hidden = !text; note.textContent = text || ''; }
      function navAct(action) { call('previewNav', { action }).catch((e) => msg(e.message)); }
      async function navigate(text) {
        msg('');
        try {
          const url = await call('previewOpen', { url: text });
          S.loaded = true; S.url = url; urlIn.value = url;
          hint.hidden = true;
          sync();
        } catch (e) { msg(e.message); }
      }
      bar.addEventListener('submit', (e) => { e.preventDefault(); navigate(urlIn.value); });

      function paintNav() {
        bBack.disabled = !S.back; bFwd.disabled = !S.fwd; bReload.disabled = !S.loaded;
        bReload.textContent = S.loading ? '\u00d7' : '\u21bb';
        bReload.setAttribute('aria-label', S.loading ? 'Stop loading' : 'Reload');
        bShot.disabled = !S.loaded; bExt.disabled = !S.loaded;
        loadState.textContent = !S.loaded ? '' : (S.loading ? 'Loading...' : (S.title || 'Loaded'));
        loadState.title = S.title || '';
      }
      function paintLog() {
        const con = S.logs.filter((e) => e.kind === 'console').length;
        const fail = S.logs.length - con;
        logCount.textContent = `${con} console \u00b7 ${fail} failed`;
        logBox.textContent = '';
        S.logs.slice(-100).forEach((e) => {
          const li = el('li', 'vf-logrow lv-' + (e.level === 'warn' ? 'warn' : e.level === 'error' ? 'error' : 'info'));
          li.appendChild(el('span', 'vf-lvl', e.kind === 'fail' ? 'net' : e.level));
          li.appendChild(el('span', 'vf-logtext', e.text));
          logBox.appendChild(li);
        });
        logBox.scrollTop = logBox.scrollHeight;
      }
      api.onPreview((ev) => {
        if (ev.type === 'nav') {
          S.loaded = S.loaded || !!ev.url; S.loading = !!ev.loading; S.back = !!ev.canGoBack; S.fwd = !!ev.canGoForward; S.title = ev.title || '';
          if (ev.url && doc.activeElement !== urlIn) { S.url = ev.url; urlIn.value = ev.url; }
          paintNav();
        } else if (ev.type === 'log' && ev.entry) {
          S.logs.push(ev.entry);
          if (S.logs.length > 200) S.logs.shift();
          paintLog();
        }
      });

      // -- the native view sits over `stage`: keep its rectangle in sync, and hide it whenever something else must be on top
      let raf = 0;
      const overlay = () => !!doc.querySelector('dialog[open]') || !!(doc.getElementById('page-host') && !doc.getElementById('page-host').hidden);
      function sync() {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => {
          const r = stage.getBoundingClientRect();
          const visible = S.active && S.loaded && !overlay() && r.width > 8 && r.height > 8;
          call('previewBounds', { visible, x: r.left, y: r.top, width: r.width, height: r.height }).catch(() => {});
        });
      }
      if (win.ResizeObserver) new win.ResizeObserver(sync).observe(stage);
      win.addEventListener('resize', () => { if (S.wide) fitWide(); sync(); });
      if (win.MutationObserver) new win.MutationObserver(sync).observe(doc.body, { subtree: true, attributes: true, attributeFilter: ['open', 'hidden'] });

      function fitWide() { win.document.getElementById('app').style.setProperty('--panel-w', Math.max(420, Math.min(win.innerWidth - 256 - 360, Math.round(win.innerWidth * 0.6))) + 'px'); }
      function setWide(on) {
        S.wide = !!on;
        bWide.setAttribute('aria-pressed', String(S.wide));
        bWide.textContent = S.wide ? 'Shrink' : 'Pop out';
        if (S.wide) fitWide(); else win.dispatchEvent(new win.Event('resize')); // the panel puts its own width back
        sync();
      }

      async function sendToJade() {
        try {
          const r = await call('previewShot');
          if (act().attachPath) act().attachPath(r.path);
          if (r.console && act().appendComposer) act().appendComposer(`Console of the preview (${r.url}), last lines:\n\`\`\`\n${r.console}\n\`\`\``);
          toast('Screenshot attached to the message box.');
        } catch (e) { msg(e.message); }
      }

      return {
        render(body) { S.active = true; if (rootEl.parentNode !== body) body.appendChild(rootEl); paintNav(); paintLog(); sync(); },
        hide() { S.active = false; if (S.wide) setWide(false); sync(); },
        navigate, root: rootEl, state: S, sync,
      };
    })();

    // ============================== Terminal ==============================
    const tm = (() => {
      const hist = makeHistory();
      const S = { running: false, command: '', started: 0, id: 0, timer: 0, stick: true };
      const rootEl = el('div', 'vf-pane vf-term');
      const head = el('div', 'vf-bar vf-bar2');
      const chip = el('span', 'vf-chip c-idle', 'idle');
      const dur = el('span', 'vf-state');
      const bSend = button('Send output to Jade', 'Put the last output in the message box', sendOutput);
      const bClear = button('Clear', 'Clear the terminal', () => { out.textContent = ''; live = null; newLive(); });
      [chip, dur, el('span', 'panel-spacer'), bSend, bClear].forEach((n) => head.appendChild(n));
      const out = el('pre', 'vf-out');
      out.tabIndex = 0;
      out.setAttribute('role', 'log');
      out.setAttribute('aria-label', 'Terminal output');
      out.setAttribute('aria-live', 'off');
      const form = el('form', 'vf-prompt');
      form.autocomplete = 'off';
      const lab = el('label', 'sr-only', 'Command to run in the project folder');
      lab.htmlFor = 'vf-cmd';
      const input = el('input', 'vf-cmdin');
      input.id = 'vf-cmd';
      input.type = 'text';
      input.spellcheck = false;
      input.maxLength = 4000;
      input.placeholder = 'npm run dev';
      const run = el('button', 'btn btn-primary btn-sm', 'Run');
      run.type = 'submit';
      const stop = button('Stop', 'Stop the running command (Ctrl+C)', cancel, 'btn btn-danger btn-sm');
      stop.hidden = true;
      [lab, el('span', 'vf-dollar', '$'), input, run, stop].forEach((n) => form.appendChild(n));
      const note = el('p', 'vf-msg');
      note.setAttribute('role', 'alert');
      note.hidden = true;
      const foot = el('p', 'panel-note', 'One command at a time, in the project folder. Jade never runs commands here: only what you type.');
      [head, out, note, form, foot].forEach((n) => rootEl.appendChild(n));

      let live = null;
      function newLive() { live = el('div', 'vf-line vf-live'); out.appendChild(live); }
      newLive();
      function paintLine(node, text, extra) {
        node.textContent = '';
        node.className = 'vf-line' + (extra ? ' ' + extra : '');
        const segs = parseAnsi(text);
        if (!segs.length) node.appendChild(doc.createTextNode(' '));
        segs.forEach((s) => { if (s.cls) node.appendChild(el('span', s.cls, s.text)); else node.appendChild(doc.createTextNode(s.text)); });
      }
      function addLine(text, extra) {
        const keep = live;
        paintLine(keep, text, extra);
        keep.classList.remove('vf-live');
        newLive();
      }
      function scroll() { if (S.stick) out.scrollTop = out.scrollHeight; }
      out.addEventListener('scroll', () => { S.stick = out.scrollHeight - out.scrollTop - out.clientHeight < 24; });
      function msg(text) { note.hidden = !text; note.textContent = text || ''; }
      function setRunning(on) {
        S.running = on;
        run.hidden = on; stop.hidden = !on; input.disabled = on;
        chip.className = 'vf-chip ' + (on ? 'c-run' : 'c-idle');
        chip.textContent = on ? 'running' : chip.textContent;
        clearInterval(S.timer);
        if (on) S.timer = setInterval(() => { dur.textContent = fmtDuration(Date.now() - S.started); }, 500);
      }
      function cancel() { call('runCancel').catch((e) => msg(e.message)); }
      async function sendOutput() {
        try {
          const r = await call('runOutput');
          if (!r.text.trim()) { toast('There is no output yet.'); return; }
          if (act().appendComposer) act().appendComposer(`Output of \`${S.command || 'the last command'}\`:\n\`\`\`\n${r.text}\n\`\`\``);
          toast('Output added to the message box.');
        } catch (e) { msg(e.message); }
      }
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const command = input.value.trim();
        if (!command || S.running) return;
        msg('');
        try {
          await call('runCommand', { command });
          hist.add(command);
          input.value = '';
        } catch (err) { msg(err.message); }
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowUp') { const v = hist.prev(input.value); if (v !== null) { e.preventDefault(); input.value = v; } }
        else if (e.key === 'ArrowDown') { const v = hist.next(); if (v !== null) { e.preventDefault(); input.value = v; } }
      });
      rootEl.addEventListener('keydown', (e) => { if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'c' && S.running && !String(win.getSelection()).length) { e.preventDefault(); cancel(); } });

      api.onTerm((ev) => {
        if (ev.type === 'start') {
          S.command = ev.command; S.started = Date.now(); S.id = ev.id; S.stick = true;
          addLine('$ ' + ev.command + '   (' + ev.cwd + ')', 'vf-cmd');
          setRunning(true); dur.textContent = '';
        } else if (ev.type === 'out' && ev.id === S.id) {
          (ev.lines || []).forEach((l) => { addLine(l); notice(l); });
          if (live) paintLine(live, ev.cur || '', 'vf-live');
          capChildren(out, MAX_DOM_LINES + 2);
        } else if (ev.type === 'end' && ev.id === S.id) {
          if (live && live.textContent.trim()) addLine(live.textContent);
          if (live) paintLine(live, '', 'vf-live');
          const ok = ev.code === 0;
          const label = ev.error ? 'could not start' : ev.stopped ? 'stopped' : (ev.code === null ? 'ended' : 'exit ' + ev.code);
          addLine(`${label} \u00b7 ${fmtDuration(ev.ms)}${ev.error ? ' \u00b7 ' + ev.error : ''}`, ok ? 'vf-end ok' : 'vf-end bad');
          setRunning(false);
          chip.className = 'vf-chip ' + (ok ? 'c-ok' : 'c-bad'); chip.textContent = label; dur.textContent = fmtDuration(ev.ms);
          if (S.active) input.focus();
        }
        scroll();
      });

      return {
        render(body) { S.active = true; if (rootEl.parentNode !== body) body.appendChild(rootEl); scroll(); },
        hide() { S.active = false; },
        root: rootEl, state: S, input,
      };
    })();

    hub.registerPanelTab('preview', 'Preview', (body) => pv.render(body), () => pv.hide());
    hub.registerPanelTab('terminal', 'Terminal', (body) => tm.render(body), () => tm.hide());
    hub.verify = { openInPreview, notice, preview: pv, termInput: tm.input }; // Studio (features/studio.js) adds Design mode and the mic here
  };

  return lib;
}));
