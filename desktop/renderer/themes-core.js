/* Jade Desktop: theme engine (UMD, no DOM, no Node). Tokens, color math, the built-in themes, the theme-file validator, the
   VS Code color theme importer, the Monaco theme and the terminal (xterm-like) ANSI mapping. Shared by the renderer, the
   editor frame's host page and the main process. Hex literals are allowed here and in themes-data.js only. */
(function (root, factory) {
  'use strict';
  const data = typeof module === 'object' && module && module.exports ? require('./themes-data') : root.jadeThemesData;
  const lib = factory(data);
  if (typeof module === 'object' && module && module.exports) module.exports = lib;
  else root.jadeThemesCore = lib;
}(typeof window !== 'undefined' ? window : globalThis, function (data) {
  'use strict';

  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

  // -- tokens ------------------------------------------------------------------------------------
  const ANSI_NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'bright-black', 'bright-red', 'bright-green', 'bright-yellow', 'bright-blue', 'bright-magenta', 'bright-cyan', 'bright-white'];
  const GROUPS = {
    surface: ['bg', 'bg-alt', 'bg-card', 'win', 'bar', 'side', 'blk', 'bubble', 'field', 'code-bg', 'chip', 'chip-hover'],
    text: ['text', 'muted', 'strong', 'link'],
    accent: ['blue', 'blue-2', 'blue-deep', 'on-blue', 'focus', 'selection'],
    line: ['line', 'scrollbar', 'scrollbar-hover', 'dot-idle'],
    status: ['success', 'warning', 'danger', 'info', 'diff-add', 'diff-del'],
    overlay: ['scrim', 'shadow'],
    media: ['paper', 'ink', 'ht-dot', 'ht-bg', 'ht-eye'],
    chart: ['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5', 'chart-6', 'chart-7', 'chart-8'], // project badges: the swatches of the Projects rail
    syntax: ['syn-comment', 'syn-keyword', 'syn-string', 'syn-number', 'syn-type', 'syn-func', 'syn-tag', 'syn-attr', 'syn-regexp', 'syn-punct'],
    ansi: ANSI_NAMES.map((n) => 'ansi-' + n),
  };
  const COLOR_TOKENS = [].concat(...Object.values(GROUPS));
  const FONT_TOKENS = { display: '--font-display', body: '--font-body', mono: '--font-mono' };
  const COLOR_RE = /^(#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d{1,3})\s*)?\))$/;
  const GENERIC = ['serif', 'sans-serif', 'monospace', 'system-ui', 'ui-monospace', 'cursive'];
  const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,39}$/u;
  const THEME_KEYS = ['name', 'version', 'mode', 'colors', 'fonts', 'radius'];

  // -- color math --------------------------------------------------------------------------------
  /** [r, g, b, a] of #rgb, #rrggbb, #rrggbbaa, rgb() or rgba(); null when it is none of those. */
  function parse(c) {
    if (typeof c !== 'string') return null;
    const s = c.trim();
    let m = /^#([0-9a-f]{3})$/i.exec(s);
    if (m) return [...m[1]].map((x) => parseInt(x + x, 16)).concat(1);
    m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(s);
    if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)).concat(m[2] ? parseInt(m[2], 16) / 255 : 1);
    m = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(s);
    if (m) return [Math.min(255, +m[1]), Math.min(255, +m[2]), Math.min(255, +m[3]), m[4] === undefined ? 1 : Math.min(1, +m[4])];
    return null;
  }
  const h2 = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  const hex = (rgb) => '#' + h2(rgb[0]) + h2(rgb[1]) + h2(rgb[2]);
  /** '#rrggbb' of any parsable color (alpha dropped); '#rrggbbaa' when `alpha` is given. */
  const toHex = (c, alpha) => { const p = parse(c); if (!p) return null; return hex(p) + (alpha === undefined ? '' : h2(alpha * 255)); };
  /** The color with a new alpha (0..1) as #rrggbbaa. */
  const withAlpha = (c, a) => toHex(c, a);
  function mix(a, b, t) {
    const x = parse(a); const y = parse(b);
    return hex([0, 1, 2].map((i) => x[i] * (1 - t) + y[i] * t));
  }
  const lumOf = (rgb) => { const f = rgb.slice(0, 3).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  function over(fg, bg) { // fg (maybe translucent) painted over an opaque bg
    const a = fg[3];
    return [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a)).concat(1);
  }
  /** WCAG contrast ratio of two colors; a translucent color is painted over `backdrop` (default white) first. Null when one is not a color. */
  function contrast(a, b, backdrop) {
    let x = parse(a); let y = parse(b);
    if (!x || !y) return null;
    const back = parse(backdrop || '#ffffff') || [255, 255, 255, 1];
    y = over(y, back); x = over(x, y);
    const l1 = lumOf(x); const l2 = lumOf(y);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }
  const ratioOk = (fg, bgs, min) => bgs.every((b) => contrast(fg, b) >= min);
  const isLight = (c) => lumOf(parse(c)) > 0.4;

  /** Moves `fg` toward `target` until it reaches `min` against every background. Returns the new color (the same one when it already passes). */
  function lift(fg, bgs, min, target) {
    if (ratioOk(fg, bgs, min)) return fg;
    for (let t = 0.02; t <= 1.0001; t += 0.02) { const c = mix(fg, target, Math.min(t, 1)); if (ratioOk(c, bgs, min)) return c; }
    return mix(fg, target, 1);
  }

  // -- deriving every token from a small palette -------------------------------------------------
  const WHITE = '#ffffff';
  const BLACK = '#000000';

  /** Builds the full token map from a palette. `explicit` tokens win and are never adjusted. Returns { colors, adjusted }. */
  function build(mode, pal, explicit) {
    const dark = mode !== 'light';
    const toward = dark ? WHITE : BLACK;
    const ex = explicit || {};
    const adjusted = [];
    const out = {};
    const put = (k, v) => { out[k] = v; };
    const want = (k, derive, fixMin, bgs, target) => { // explicit value, else the derived one lifted to `fixMin`
      if (ex[k] !== undefined) { out[k] = ex[k]; return; }
      let v = derive;
      if (fixMin) { const f = lift(v, bgs, fixMin, target || toward); if (f !== v) adjusted.push({ token: k, from: v, to: f }); v = f; }
      out[k] = v;
    };
    const bg = pal.bg;
    const dim = pal.dim || mix(bg, BLACK, dark ? 0.22 : 0.035);
    const s2 = pal.s2 || mix(bg, toward, 0.06);
    const s1 = pal.s1 || mix(bg, s2, 0.5);
    const s3 = pal.s3 || mix(s2, pal.fg, 0.12);
    want('win', bg); want('bg', dim); want('side', dim); want('field', dark ? dim : mix(bg, WHITE, 0.7));
    want('bg-alt', s1); want('bar', s1); want('bg-card', s2); want('blk', mix(s1, s2, 0.5)); want('bubble', s3);
    const S = ['win', 'bg', 'bg-alt', 'bar', 'side', 'bg-card', 'blk', 'bubble', 'field'].map((k) => out[k]);
    want('text', pal.fg, 4.5, S);
    want('muted', pal.muted || mix(pal.fg, bg, 0.35), 4.5, S);
    want('link', pal.link || pal.accent, 4.5, S);
    want('strong', mix(out.text, toward, 0.7));
    want('focus', out.strong);
    // accent fill: the text on it (on-blue) must pass on the fill and on its hover color
    let acc = ex.blue !== undefined ? ex.blue : pal.accent;
    const hoverOf = (a) => mix(a, isLight(a) ? BLACK : WHITE, 0.14);
    const onOf = (a, h) => [WHITE, bg, BLACK].find((c) => ratioOk(c, [a, h], 4.5));
    if (ex.blue === undefined && ex['on-blue'] === undefined) {
      let h = hoverOf(acc);
      if (!onOf(acc, h)) { // no readable text color: nudge the fill (darker for white text, lighter for black text), the smaller move wins
        const tryDir = (t) => { for (let k = 0.02; k <= 0.8; k += 0.02) { const a = mix(acc, t, k); if (ratioOk(t === BLACK ? WHITE : BLACK, [a, hoverOf(a)], 4.5)) return a; } return null; };
        const d = tryDir(BLACK); const l = tryDir(WHITE);
        const dd = d ? Math.abs(lumOf(parse(d)) - lumOf(parse(acc))) : 9; const ll = l ? Math.abs(lumOf(parse(l)) - lumOf(parse(acc))) : 9;
        const next = dd <= ll ? d : l;
        if (next) { adjusted.push({ token: 'blue', from: acc, to: next }); acc = next; h = hoverOf(acc); }
      }
      put('blue', acc); want('blue-2', h); want('on-blue', onOf(acc, out['blue-2']) || (isLight(acc) ? BLACK : WHITE));
    } else {
      put('blue', acc); want('blue-2', hoverOf(acc)); want('on-blue', onOf(acc, out['blue-2']) || (isLight(acc) ? BLACK : WHITE));
    }
    if (ex['blue-deep'] === undefined) {
      let d = null;
      for (const t of [0.4, 0.32, 0.25, 0.18, 0.12]) { d = mix(bg, out.blue, t); if (ratioOk(out.text, [d], 4.5) && ratioOk(out.link, [d], 4.5)) break; }
      put('blue-deep', d);
    } else put('blue-deep', ex['blue-deep']);
    want('selection', withAlpha(out.blue, 0.35));
    want('line', pal.border ? toHex(pal.border) : mix(bg, pal.fg, 0.2));
    want('code-bg', mix(dim, BLACK, dark ? 0.25 : 0.03));
    want('scrollbar', mix(bg, pal.fg, 0.22)); want('scrollbar-hover', mix(bg, pal.fg, 0.38));
    want('dot-idle', mix(bg, pal.fg, 0.45), 3, [out.win, out.bar, out.side]);
    want('chip', mix(s2, pal.fg, 0.08)); want('chip-hover', mix(s2, pal.fg, 0.16));
    want('scrim', withAlpha(dim, 0.8)); want('shadow', dark ? BLACK : mix(pal.fg, BLACK, 0.4));
    want('paper', WHITE); want('ink', BLACK);
    const stat = (k, c) => want(k, c, 4.5, S);
    stat('success', pal.green); stat('warning', pal.yellow); stat('danger', pal.red); stat('info', pal.blue);
    want('diff-add', out.success); want('diff-del', out.danger);
    want('ht-bg', out.blue);
    want('ht-dot', mix(out['on-blue'], out.blue, 0.22), 3, [out['ht-bg']], out['on-blue']);
    want('ht-eye', [pal.red, '#ff3a1e', out['on-blue']].find((c) => contrast(c, out['ht-bg']) >= 3) || out['on-blue']);
    [out.link, pal.blue, pal.green, pal.yellow, pal.orange || pal.yellow, pal.magenta, out.muted, out.strong].forEach((c, i) => want('chart-' + (i + 1), c, 3, [out.win]));
    const sy = pal.syn || {};
    const codeBgs = [out['code-bg'], out.win];
    const synDefault = { comment: pal.comment || out.muted, keyword: pal.magenta, string: pal.green, number: pal.orange || pal.yellow, type: pal.cyan, func: pal.blue, tag: pal.red, attr: pal.yellow, regexp: pal.cyan, punct: mix(pal.fg, bg, 0.25) };
    for (const k of Object.keys(synDefault)) want('syn-' + k, sy[k] || synDefault[k], 4.5, codeBgs);
    const bright = (c) => mix(c, toward, 0.2);
    const base8 = [pal.fg, pal.red, pal.green, pal.yellow, pal.blue, pal.magenta, pal.cyan, mix(pal.fg, bg, 0.15)];
    const ansi = pal.ansi || [mix(bg, pal.fg, 0.25), ...base8.slice(1, 7), base8[7], pal.comment || out.muted, ...base8.slice(1, 7).map(bright), out.strong];
    const termBgs = [out.field, out['code-bg'], out.win];
    ANSI_NAMES.forEach((n, i) => want('ansi-' + n, ansi[i], i === 0 ? 3 : 4.5, termBgs));
    const colors = {};
    for (const k of COLOR_TOKENS) colors[k] = out[k];
    return { colors, adjusted };
  }

  // -- built-in themes ---------------------------------------------------------------------------
  const BUILTIN_THEMES = data.DEFS.map((d) => {
    const r = build(d.mode, d.pal, d.colors);
    return { id: d.id, name: d.name, version: 1, mode: d.mode, colors: r.colors, fonts: {}, radius: d.radius, builtin: true, source: d.source, license: d.license, adjusted: r.adjusted };
  });
  const byId = (id) => BUILTIN_THEMES.find((t) => t.id === id) || null;
  const resolveId = (id) => (data.ALIASES[id] || id);
  const NAVY = byId('jade-navy').colors;
  const LIGHT = byId('jade-light').colors;
  const BASE_PAL = { dark: data.DEFS[0].pal, light: data.DEFS[1].pal };

  /** The palette a user theme implies: what it sets, else the Jade base of its mode. */
  function palOf(colors, mode) {
    const b = BASE_PAL[mode === 'light' ? 'light' : 'dark'];
    const g = (...ks) => { for (const k of ks) if (colors[k] !== undefined && parse(colors[k])) return toHex(colors[k]); return undefined; };
    return {
      bg: g('win', 'bg') || b.bg, dim: g('side', 'bg') || undefined, s1: g('bar', 'bg-alt'), s2: g('bg-card', 'blk'), s3: g('bubble'),
      fg: g('text') || b.fg, muted: g('muted'), border: g('line'), accent: g('blue') || b.accent, link: g('link'),
      red: g('danger', 'ansi-red') || b.red, green: g('success', 'ansi-green') || b.green, yellow: g('warning', 'ansi-yellow') || b.yellow, orange: b.orange,
      blue: g('info', 'ansi-blue') || b.blue, magenta: g('ansi-magenta') || b.magenta, cyan: g('ansi-cyan') || b.cyan, comment: g('syn-comment'),
    };
  }

  /** The full map token -> color of a theme (a validated pack or a built-in): what the file sets, every other token derived. */
  function resolveColors(theme) {
    if (theme && theme.builtin && theme.colors && COLOR_TOKENS.every((k) => theme.colors[k] !== undefined)) return { ...theme.colors };
    const colors = (theme && theme.colors) || {};
    return build(theme && theme.mode === 'light' ? 'light' : 'dark', palOf(colors, theme && theme.mode), colors).colors;
  }

  // -- accent override ---------------------------------------------------------------------------
  /** Recolors the accent fill: blue, hover, deep, selection and the halftone art follow; on-blue is picked for contrast. */
  function withAccent(colors, accent, mode) {
    const a = toHex(accent);
    if (!a || !COLOR_RE.test(String(accent).trim())) return colors;
    const dark = mode !== 'light';
    const S = ['win', 'bg', 'bg-alt', 'bar', 'side', 'bg-card', 'blk', 'bubble', 'field'].map((k) => colors[k]);
    const hoverOf = (c) => mix(c, isLight(c) ? BLACK : WHITE, 0.14);
    let blue = a;
    const onOf = (c) => [WHITE, colors.win, BLACK].find((x) => ratioOk(x, [c, hoverOf(c)], 4.5));
    if (!onOf(blue)) { const t = isLight(blue) ? BLACK : WHITE; for (let k = 0.04; k <= 0.8; k += 0.04) { const c = mix(blue, t === BLACK ? BLACK : WHITE, k); blue = c; if (onOf(c)) break; } }
    const on = onOf(blue) || (isLight(blue) ? BLACK : WHITE);
    const out = { ...colors, blue, 'blue-2': hoverOf(blue), 'on-blue': on, selection: withAlpha(blue, 0.35), 'ht-bg': blue, 'ht-dot': lift(mix(on, blue, 0.22), [blue], 3, on) };
    let d = out['blue-deep'];
    for (const t of [0.4, 0.32, 0.25, 0.18, 0.12]) { d = mix(colors.win, blue, t); if (ratioOk(colors.text, [d], 4.5) && ratioOk(colors.link, [d], 4.5)) break; }
    out['blue-deep'] = d;
    out.link = lift(colors.link, S, 4.5, dark ? WHITE : BLACK);
    return out;
  }

  // -- fonts -------------------------------------------------------------------------------------
  function fontStack(value) {
    if (typeof value !== 'string' || value.length > 160) return null;
    const parts = value.split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    if (!parts.length || parts.length > 6) return null;
    const out = [];
    for (const p of parts) {
      if (GENERIC.includes(p)) out.push(p);
      else if (NAME_RE.test(p)) out.push('"' + p + '"');
      else return null;
    }
    return out.join(', ');
  }

  // -- validation --------------------------------------------------------------------------------
  /** Checks a theme pack (parsed JSON). Returns { ok: true, theme, warnings } or { ok: false, error }.
      Only known keys, hex/rgb colors, local font names (never a URL) and a radius of 0..24 px are accepted: a theme cannot carry CSS. */
  function validateTheme(input) {
    if (!isObj(input)) return { ok: false, error: 'A theme file must be a JSON object.' };
    for (const k of Object.keys(input)) if (!THEME_KEYS.includes(k)) return { ok: false, error: `Unknown field "${String(k).slice(0, 30)}". A theme only has: ${THEME_KEYS.join(', ')}.` };
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!NAME_RE.test(name)) return { ok: false, error: 'The theme needs a name of 1 to 40 letters, digits, spaces, _ or -.' };
    if (input.version !== undefined && input.version !== 1) return { ok: false, error: 'Only theme version 1 is supported.' };
    const mode = input.mode === undefined ? 'dark' : input.mode;
    if (mode !== 'dark' && mode !== 'light') return { ok: false, error: 'mode must be "dark" or "light".' };
    const colors = {};
    if (input.colors !== undefined) {
      if (!isObj(input.colors)) return { ok: false, error: 'colors must be an object.' };
      for (const [k, v] of Object.entries(input.colors)) {
        if (!COLOR_TOKENS.includes(k)) return { ok: false, error: `Unknown color "${String(k).slice(0, 30)}".` };
        if (typeof v !== 'string' || !COLOR_RE.test(v.trim())) return { ok: false, error: `Color "${k}" must look like #1f1fff or rgba(31, 31, 255, 0.3).` };
        colors[k] = v.trim();
      }
    }
    const fonts = {};
    if (input.fonts !== undefined) {
      if (!isObj(input.fonts)) return { ok: false, error: 'fonts must be an object.' };
      for (const [k, v] of Object.entries(input.fonts)) {
        if (!FONT_TOKENS[k]) return { ok: false, error: `Unknown font slot "${String(k).slice(0, 30)}". Use display, body or mono.` };
        const stack = fontStack(v);
        if (!stack) return { ok: false, error: `Font "${k}" must be a list of installed font names (letters, digits, spaces), no URLs.` };
        fonts[k] = stack;
      }
    }
    let radius = 8;
    if (input.radius !== undefined) {
      if (typeof input.radius !== 'number' || !Number.isFinite(input.radius) || input.radius < 0 || input.radius > 24) return { ok: false, error: 'radius must be a number from 0 to 24.' };
      radius = Math.round(input.radius);
    }
    const theme = { name, version: 1, mode, colors, fonts, radius };
    const warnings = [];
    const full = resolveColors(theme);
    for (const [fg, bgk] of [['text', 'win'], ['muted', 'win'], ['link', 'win'], ['on-blue', 'blue']]) {
      const r = contrast(full[fg], full[bgk], full.win);
      if (r !== null && r < 4.5) warnings.push(`${fg} on ${bgk} has a contrast of ${r.toFixed(1)}:1 (4.5:1 is the minimum for readable text).`);
    }
    return { ok: true, theme, warnings };
  }

  /** CSS custom properties for a theme (null value = remove). Every token is set, so a theme recolors the whole app.
      opts: { accent: '#rrggbb' | null, fonts: { body, mono } } user overrides on top of the theme. */
  function themeVars(theme, opts) {
    const o = opts || {};
    let colors = resolveColors(theme);
    if (o.accent) colors = withAccent(colors, o.accent, theme.mode);
    const vars = {};
    for (const k of COLOR_TOKENS) vars['--' + k] = colors[k];
    const fonts = { ...(theme.fonts || {}) };
    for (const [k, v] of Object.entries(o.fonts || {})) { const s = fontStack(v); if (s) fonts[k] = s; }
    for (const [k, prop] of Object.entries(FONT_TOKENS)) vars[prop] = fonts[k] ? fonts[k] : null;
    vars['--radius'] = (theme.radius === undefined ? 8 : theme.radius) + 'px';
    return vars;
  }

  /** A theme file for export: the validated fields only. Built-ins export every token, so the file is a complete theme. */
  function themeFile(theme) {
    const out = { name: theme.name, version: 1, mode: theme.mode, colors: { ...theme.colors }, radius: theme.radius };
    if (theme.fonts && Object.keys(theme.fonts).length) out.fonts = { ...theme.fonts };
    return out;
  }

  // -- Monaco and terminal -----------------------------------------------------------------------
  const hx = (c) => { const h = toHex(c); return h ? h.slice(1) : undefined; };
  const a8 = (c, a) => toHex(c, a);
  /** The Monaco theme data (monaco.editor.defineTheme) for a theme's resolved colors. Pure: colors are #rrggbb or #rrggbbaa. */
  function monacoTheme(colors, mode) {
    const c = colors;
    const R = (token, k, fontStyle) => ({ token, foreground: hx(c[k]), ...(fontStyle ? { fontStyle } : {}) });
    const pl = parse(c.line); const line = toHex(c.line, pl[3] < 1 ? pl[3] : undefined);
    return {
      base: mode === 'light' ? 'vs' : 'vs-dark',
      inherit: true,
      rules: [
        R('', 'text'), R('comment', 'syn-comment', 'italic'), R('keyword', 'syn-keyword'), R('keyword.control', 'syn-keyword'), R('string', 'syn-string'),
        R('string.escape', 'syn-regexp'), R('number', 'syn-number'), R('regexp', 'syn-regexp'), R('type', 'syn-type'), R('type.identifier', 'syn-type'),
        R('identifier', 'text'), R('delimiter', 'syn-punct'), R('tag', 'syn-tag'), R('attribute.name', 'syn-attr'), R('attribute.value', 'syn-string'),
        R('metatag', 'syn-keyword'), R('variable', 'text'), R('predefined', 'syn-func'),
      ],
      colors: {
        'editor.background': toHex(c.win), 'editor.foreground': toHex(c.text),
        'editorLineNumber.foreground': toHex(c['syn-comment']), 'editorLineNumber.activeForeground': toHex(c.link),
        'editor.lineHighlightBackground': toHex(c.blk), 'editor.lineHighlightBorder': toHex(c.blk),
        'editor.selectionBackground': toHex(c.selection, 0.35), 'editor.inactiveSelectionBackground': a8(c.blue, 0.2),
        'editor.findMatchBackground': a8(c.warning, 0.33), 'editor.findMatchHighlightBackground': a8(c.link, 0.2),
        'editorCursor.foreground': toHex(c.link), 'editorIndentGuide.background1': toHex(c.bubble), 'editorIndentGuide.activeBackground1': toHex(c['scrollbar-hover']),
        'editorBracketMatch.background': a8(c.blue, 0.27), 'editorBracketMatch.border': toHex(c.link),
        'editorWidget.background': toHex(c['bg-card']), 'editorWidget.border': line,
        'editorSuggestWidget.background': toHex(c['bg-card']), 'editorSuggestWidget.selectedBackground': toHex(c.bubble), 'editorHoverWidget.background': toHex(c['bg-card']),
        'input.background': toHex(c.field), 'input.border': line, focusBorder: toHex(c['blue-2']),
        'scrollbarSlider.background': a8(c.scrollbar, 0.6), 'scrollbarSlider.hoverBackground': a8(c['scrollbar-hover'], 0.8), 'minimap.background': toHex(c.win),
        'diffEditor.insertedTextBackground': a8(c['diff-add'], 0.2), 'diffEditor.removedTextBackground': a8(c['diff-del'], 0.2),
        'diffEditor.insertedLineBackground': a8(c['diff-add'], 0.09), 'diffEditor.removedLineBackground': a8(c['diff-del'], 0.09),
      },
    };
  }

  /** An xterm.js-style theme object ({ background, foreground, cursor, selectionBackground, black ... brightWhite }) for a theme's colors. */
  function terminalTheme(colors) {
    const t = { background: toHex(colors.field), foreground: toHex(colors.text), cursor: toHex(colors.link), selectionBackground: toHex(colors.selection, 0.35) };
    ANSI_NAMES.forEach((n) => { t[n.replace(/-(\w)/g, (_m, ch) => ch.toUpperCase())] = toHex(colors['ansi-' + n]); });
    return t;
  }

  /** The eight --rp-* colors of the PDF report painted with a theme (vars = themeVars result). Solid #rrggbb values only. */
  function reportVars(vars) {
    const g = (k) => toHex(vars['--' + k]);
    return { '--rp-ink': g('text'), '--rp-muted': g('muted'), '--rp-accent': g('link'), '--rp-on-accent': g('win'), '--rp-line': g('line'), '--rp-soft': g('bg-card'), '--rp-paper': g('win'), '--rp-desk': g('side') };
  }

  // -- VS Code color themes ----------------------------------------------------------------------
  /** JSON with comments and trailing commas (what VS Code theme files are) -> a parsed value; null when it is not JSON. */
  function parseJsonc(text) {
    let out = ''; let str = false;
    const s = String(text).replace(/^\ufeff/, '');
    for (let i = 0; i < s.length; i += 1) {
      const ch = s[i];
      if (str) { out += ch; if (ch === '\\') { out += s[i + 1] || ''; i += 1; } else if (ch === '"') str = false; continue; }
      if (ch === '"') { str = true; out += ch; } else if (ch === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i += 1; out += '\n'; } else if (ch === '/' && s[i + 1] === '*') { i += 2; while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i += 1; i += 1; } else out += ch;
    }
    try { return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1')); } catch { return null; }
  }
  const VS_COLORS = {
    'editor.background': ['win'], 'editor.foreground': ['text'], foreground: ['text'], descriptionForeground: ['muted'], 'sideBar.background': ['side', 'bg'],
    'titleBar.activeBackground': ['bar'], 'activityBar.background': ['bg-alt'], 'editorWidget.background': ['bg-card'], 'input.background': ['field'],
    'list.activeSelectionBackground': ['bubble'], 'textLink.foreground': ['link'], 'textLink.activeForeground': ['link'], 'button.background': ['blue'], 'button.hoverBackground': ['blue-2'],
    'button.foreground': ['on-blue'], focusBorder: ['focus'], 'editor.selectionBackground': ['selection'], 'panel.border': ['line'], 'scrollbarSlider.background': ['scrollbar'],
    'scrollbarSlider.hoverBackground': ['scrollbar-hover'], 'terminal.background': ['code-bg'], errorForeground: ['danger'], 'editorWarning.foreground': ['warning'],
    'editorInfo.foreground': ['info'], 'editorGutter.addedBackground': ['diff-add', 'success'], 'editorGutter.deletedBackground': ['diff-del'], 'editorLineNumber.foreground': ['syn-comment'],
    'editor.lineHighlightBackground': ['blk'], 'tab.inactiveBackground': ['bar'], 'statusBar.background': ['bar'],
  };
  const VS_ANSI = {}; ['Black', 'Red', 'Green', 'Yellow', 'Blue', 'Magenta', 'Cyan', 'White'].forEach((n, i) => { VS_ANSI['terminal.ansi' + n] = 'ansi-' + ANSI_NAMES[i]; VS_ANSI['terminal.ansiBright' + n] = 'ansi-' + ANSI_NAMES[i + 8]; });
  const VS_SCOPES = [['comment', 'syn-comment'], ['keyword', 'syn-keyword'], ['storage', 'syn-keyword'], ['string.regexp', 'syn-regexp'], ['string', 'syn-string'], ['constant.numeric', 'syn-number'],
    ['entity.name.type', 'syn-type'], ['support.type', 'syn-type'], ['entity.name.class', 'syn-type'], ['entity.name.function', 'syn-func'], ['support.function', 'syn-func'],
    ['entity.name.tag', 'syn-tag'], ['entity.other.attribute-name', 'syn-attr'], ['punctuation', 'syn-punct']];

  /** Maps a VS Code color theme (text of a .json file) to a Jade theme pack, best effort.
      Returns { ok: true, theme, warnings, report: { mapped, unmapped, ignored } } or { ok: false, error }. Nothing from the file reaches the page except validated colors. */
  function importVSCode(text) {
    if (typeof text !== 'string' || text.length > 2 * 1024 * 1024) return { ok: false, error: 'A VS Code theme file is at most 2 MB.' };
    const j = parseJsonc(text);
    if (!isObj(j)) return { ok: false, error: 'This is not a JSON theme file.' };
    const colorsIn = isObj(j.colors) ? j.colors : {};
    const tokenColors = Array.isArray(j.tokenColors) ? j.tokenColors : [];
    if (!Object.keys(colorsIn).length && !tokenColors.length) return { ok: false, error: 'No "colors" or "tokenColors" found: this does not look like a VS Code color theme.' };
    const mode = j.type === 'light' || j.type === 'hc-light' ? 'light' : 'dark';
    const colors = {};
    const mapped = []; const unmapped = []; const ignored = [];
    const takeColor = (v) => { if (typeof v !== 'string') return null; const t = v.trim(); if (!/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(t)) return null; return t.length === 4 ? '#' + [...t.slice(1)].map((x) => x + x).join('') : t.toLowerCase(); };
    for (const [key, val] of Object.entries(colorsIn)) {
      const col = takeColor(val);
      const targets = VS_ANSI[key] ? [VS_ANSI[key]] : VS_COLORS[key];
      if (!targets) { unmapped.push(key); continue; }
      if (!col) { ignored.push(`${key}: not a #hex color`); continue; }
      for (const t of targets) if (colors[t] === undefined || t === targets[0]) colors[t] = col;
      mapped.push(key + ' -> ' + targets.join(', '));
    }
    const seen = new Set();
    for (const [scope, token] of VS_SCOPES) {
      if (seen.has(token)) continue;
      for (const r of tokenColors) {
        const scopes = [].concat(r && r.scope !== undefined ? r.scope : []).flatMap((x) => String(x).split(',')).map((x) => x.trim());
        const fg = r && r.settings ? takeColor(r.settings.foreground) : null;
        if (fg && scopes.some((s) => s === scope || s.startsWith(scope + '.'))) { colors[token] = fg.slice(0, 7); mapped.push(`tokenColors "${scope}" -> ${token}`); seen.add(token); break; }
      }
    }
    if (isObj(j.semanticTokenColors) && Object.keys(j.semanticTokenColors).length) unmapped.push('semanticTokenColors');
    if (j.include) ignored.push('include (a theme that extends another file): only this file was read');
    const name = typeof j.name === 'string' && NAME_RE.test(j.name.trim()) ? j.name.trim() : 'Imported VS Code theme';
    const v = validateTheme({ name, version: 1, mode, colors, radius: 8 });
    if (!v.ok) return v;
    return { ok: true, theme: v.theme, warnings: v.warnings, report: { mapped, unmapped: unmapped.slice(0, 200), unmappedCount: unmapped.length, ignored } };
  }

  return { COLOR_TOKENS, GROUPS, ANSI_NAMES, FONT_TOKENS, BUILTIN_THEMES, ALIASES: data.ALIASES, resolveId, NAVY, LIGHT, parse, toHex, mix, contrast, lift, withAlpha, build,
    resolveColors, withAccent, fontStack, validateTheme, themeVars, themeFile, monacoTheme, terminalTheme, reportVars, parseJsonc, importVSCode, COLOR_RE, NAME_RE };
}));
