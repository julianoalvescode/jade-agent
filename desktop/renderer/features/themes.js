/* Jade Desktop: themes in the main window. Applies the saved theme at start and on every change (also from another window),
   and draws the picker: live preview cards (a mini app in each theme), Follow system with a light/dark pair, an accent color,
   font choices, import and export of theme files, and the import of a VS Code color theme with a report of what did not map.
   The picker is used by Settings > Appearance and by the Studio page. The command palette gets one "Theme: ..." entry per theme.
   Every node is built with textContent. Colors only travel as validated values; nothing here injects CSS. */
(function () {
  'use strict';
  const core = window.jadeThemesCore;
  const applyLib = window.jadeThemeApply;
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!core || !applyLib || !api) return;

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const button = (text, cls, fn) => { const b = el('button', 'btn ' + (cls || 'btn-ghost'), text); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; };
  async function call(name, payload) {
    if (typeof api[name] !== 'function') throw new Error('not available yet');
    const r = await api[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }

  const S = { state: null, msg: '', warn: [], report: null };
  const mounts = new Set(); // { box, paint } of the pickers on screen

  function setState(st) {
    if (!st || !Array.isArray(st.themes)) return;
    S.state = st;
    applyLib.apply(st);
    mounts.forEach((m) => { if (m.box.isConnected) m.paint(); else mounts.delete(m); });
  }
  async function run(fn) {
    try { const r = await fn(); if (r && r.themes) setState(r); return r; } catch (e) { S.msg = e.message; S.warn = []; repaint(); return null; }
  }
  const repaint = () => mounts.forEach((m) => { if (m.box.isConnected) m.paint(); });

  api.onTheme((st) => setState(st));
  call('themesState').then(setState).catch(() => {});

  // -- the Monaco theme of the editor frame --------------------------------------------------------
  /** { data, vars }: what the editor frame needs (see editor/host.js defineTheme). null until a theme is applied. */
  function monaco() {
    const cur = applyLib.current();
    if (!cur) return null;
    return { data: core.monacoTheme(cur.colors, cur.mode), vars: { win: core.toHex(cur.colors.win), text: core.toHex(cur.colors.text), muted: core.toHex(cur.colors.muted) } };
  }

  // -- preview cards ---------------------------------------------------------------------------------
  /** A tiny app drawn in the colors of `t`: the variables are set on the mock only, so it shows that theme and not the app's. */
  function mock(t) {
    const m = el('span', 'th-mock');
    m.setAttribute('aria-hidden', 'true');
    const vars = core.themeVars(t, { accent: null });
    for (const k of core.COLOR_TOKENS) m.style.setProperty('--' + k, vars['--' + k]);
    const side = el('span', 'th-side');
    for (let i = 0; i < 3; i += 1) side.appendChild(el('span', 'th-line' + (i === 0 ? ' on' : '')));
    const main = el('span', 'th-main');
    main.appendChild(el('span', 'th-bar'));
    main.appendChild(el('span', 'th-msg th-user'));
    const bot = el('span', 'th-msg th-bot');
    bot.appendChild(el('span', 'th-ln'));
    bot.appendChild(el('span', 'th-ln short'));
    main.appendChild(bot);
    const code = el('span', 'th-code');
    ['k', 's', 'n', 'f'].forEach((c) => code.appendChild(el('span', 'th-' + c)));
    main.appendChild(code);
    const foot = el('span', 'th-foot');
    foot.appendChild(el('span', 'th-field'));
    foot.appendChild(el('span', 'th-btn'));
    main.appendChild(foot);
    m.appendChild(side);
    m.appendChild(main);
    return m;
  }

  function card(t, st) {
    const shown = st.follow.on ? (t.id === st.follow.light || t.id === st.follow.dark) : t.id === st.current;
    const c = el('button', 'st-theme th-card');
    c.type = 'button';
    c.setAttribute('role', 'radio');
    c.setAttribute('aria-checked', String(shown));
    c.dataset.theme = t.id;
    c.appendChild(mock(t));
    c.appendChild(el('span', 'st-theme-name', t.name));
    const slot = st.follow.on ? (t.id === st.follow.light ? 'light slot' : t.id === st.follow.dark ? 'dark slot' : '') : (st.current === t.id ? 'in use' : '');
    c.appendChild(el('span', 'st-theme-meta', [t.mode, t.builtin ? '' : 'imported', slot].filter(Boolean).join(' \u00b7 ')));
    c.addEventListener('click', () => { S.msg = ''; S.warn = []; run(() => call('themesSelect', { id: t.id })); });
    return c;
  }

  // -- the picker ------------------------------------------------------------------------------------
  function row(label, hint, control) {
    const r = el('div', 'set-row');
    const t = el('div', 'set-text');
    t.appendChild(el('p', 'set-label', label));
    if (hint) t.appendChild(el('p', 'set-hint muted small', hint));
    r.appendChild(t);
    r.appendChild(control);
    return r;
  }
  const slotSelect = (label, themes, value, mode) => {
    const s = el('select', 'field th-select');
    s.setAttribute('aria-label', label);
    themes.filter((t) => t.mode === mode).forEach((t) => { const o = el('option', '', t.name); o.value = t.id; s.appendChild(o); });
    s.value = value;
    s.addEventListener('change', () => run(() => call('themesFollow', { [mode]: s.value })));
    return s;
  }
  function followRow(st) {
    const box = el('div', 'th-follow');
    const l = el('label', 'check');
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = st.follow.on;
    cb.addEventListener('change', () => run(() => call('themesFollow', { on: cb.checked })));
    l.appendChild(cb); l.appendChild(el('span', '', 'On'));
    box.appendChild(l);
    if (st.follow.on) {
      box.appendChild(slotSelect('Theme when the system is light', st.themes, st.follow.light, 'light'));
      box.appendChild(slotSelect('Theme when the system is dark', st.themes, st.follow.dark, 'dark'));
    }
    return box;
  }
  function accentRow(st) {
    const box = el('div', 'th-accent');
    const color = el('input', 'th-color'); color.type = 'color'; color.setAttribute('aria-label', 'Accent color');
    const cur = core.themeVars(st.themes.find((t) => t.id === st.effective) || st.themes[0], { accent: st.accent })['--blue'];
    color.value = core.toHex(cur) || core.NAVY.blue;
    const text = el('input', 'field th-hex'); text.type = 'text'; text.maxLength = 7; text.placeholder = 'hex color'; text.value = st.accent || ''; text.setAttribute('aria-label', 'Accent color as hex');
    const save = (v) => run(() => call('themesAccent', { color: v }));
    color.addEventListener('change', () => { text.value = color.value; save(color.value); });
    text.addEventListener('change', () => save(text.value.trim()));
    box.appendChild(color); box.appendChild(text);
    box.appendChild(button('Reset', 'btn-ghost btn-sm', () => { S.msg = ''; save(null); }));
    return box;
  }
  function fontsRow(st) {
    const box = el('div', 'th-fonts');
    [['body', 'UI font', 'Inter'], ['mono', 'Code font', 'JetBrains Mono']].forEach(([slot, label, ph]) => {
      const f = el('label', 'th-font');
      f.appendChild(el('span', 'small muted', label));
      const i = el('input', 'field'); i.type = 'text'; i.maxLength = 160; i.placeholder = ph; i.value = (st.fonts[slot] || '').replace(/"/g, '');
      i.addEventListener('change', () => run(() => call('themesFonts', { [slot]: i.value.trim() })));
      f.appendChild(i);
      box.appendChild(f);
    });
    box.appendChild(button('Reset', 'btn-ghost btn-sm', () => run(() => call('themesFonts', { body: '', mono: '' }))));
    return box;
  }
  function reportBox() {
    const r = S.report;
    if (!r) return null;
    const d = el('details', 'th-report');
    d.open = true;
    d.appendChild(el('summary', '', `VS Code import: ${r.mapped.length} mapped, ${r.unmappedCount} not used`));
    if (r.unmapped.length) {
      d.appendChild(el('p', 'small muted', 'Not mapped (no Jade token for them)' + (r.unmappedCount > r.unmapped.length ? `, first ${r.unmapped.length} of ${r.unmappedCount}` : '') + ':'));
      d.appendChild(el('p', 'small th-keys', r.unmapped.slice(0, 60).join(', ')));
    }
    r.ignored.forEach((x) => d.appendChild(el('p', 'small muted', 'Ignored: ' + x)));
    return d;
  }

  /** Draws the whole picker into `box` and keeps it current. */
  function renderPicker(box) {
    const m = { box, paint: null };
    m.paint = () => {
      const st = S.state;
      box.textContent = '';
      if (!st) { box.appendChild(el('p', 'panel-note', 'Loading\u2026')); return; }
      box.appendChild(el('p', 'page-lead', 'Pick a theme: it applies at once in every window. The preview shows each theme as a small copy of the app.'));
      const grid = el('div', 'st-themes th-grid');
      grid.setAttribute('role', 'radiogroup');
      grid.setAttribute('aria-label', 'Themes');
      st.themes.forEach((t) => grid.appendChild(card(t, st)));
      box.appendChild(grid);
      box.appendChild(row('Follow system', 'Switch between a light and a dark theme with your operating system.', followRow(st)));
      box.appendChild(row('Accent color', 'Replaces the blue of buttons and highlights in any theme. The text on it stays readable.', accentRow(st)));
      box.appendChild(row('Fonts', 'Names of fonts installed on this computer, comma separated. Empty keeps the theme\u2019s font.', fontsRow(st)));
      const bar = el('div', 'set-actions st-actions');
      bar.appendChild(button('Import a theme\u2026', 'btn-ghost', async () => {
        const r = await run(() => call('themesImport'));
        if (r && r.canceled === false) { S.warn = r.warnings || []; S.report = null; S.msg = 'Theme imported and applied.'; }
        if (r && r.state) setState(r.state); else repaint();
      }));
      bar.appendChild(button('Import a VS Code theme\u2026', 'btn-ghost', async () => {
        const r = await run(() => call('themesImportVSCode'));
        if (r && r.canceled === false) { S.warn = r.warnings || []; S.report = r.report; S.msg = 'VS Code theme imported and applied.'; }
        if (r && r.state) setState(r.state); else repaint();
      }));
      bar.appendChild(button('Export the current theme\u2026', 'btn-ghost', async () => {
        try { const r = await call('themesExport', { id: st.effective }); S.msg = r.canceled ? '' : `Saved ${r.name}.`; } catch (e) { S.msg = e.message; }
        repaint();
      }));
      const eff = st.themes.find((t) => t.id === st.effective);
      if (eff && !eff.builtin) bar.appendChild(button('Delete this theme', 'btn-ghost', () => { S.msg = 'Theme deleted.'; run(() => call('themesDelete', { id: eff.id })); }));
      box.appendChild(bar);
      const status = el('p', 'muted small st-status', S.msg);
      status.setAttribute('role', 'status');
      box.appendChild(status);
      S.warn.forEach((w) => box.appendChild(el('p', 'muted small st-warn', 'Heads up: ' + w)));
      const rb = reportBox();
      if (rb) box.appendChild(rb);
    };
    mounts.add(m);
    m.paint();
  }

  // -- command palette -------------------------------------------------------------------------------
  (hub.paletteSources = hub.paletteSources || []).push(() => {
    const st = S.state;
    if (!st) return [];
    const list = st.themes.map((t) => ({ label: 'Theme: ' + t.name, group: 'Theme', hint: (st.follow.on ? '' : st.current === t.id ? 'in use' : t.mode), run: () => run(() => call('themesSelect', { id: t.id })) }));
    list.push({ label: 'Theme: ' + (st.follow.on ? 'Stop following the system' : 'Follow the system (light and dark pair)'), group: 'Theme', hint: '', run: () => run(() => call('themesFollow', { on: !st.follow.on })) });
    list.push({ label: 'Theme: Settings and import\u2026', group: 'Theme', hint: '', run: () => { if (typeof hub.openPage === 'function') hub.openPage('settings', { tab: 'appearance' }); } });
    return list;
  });

  hub.themes = { state: () => S.state, monaco, renderPicker, select: (id) => run(() => call('themesSelect', { id })) };
}());
