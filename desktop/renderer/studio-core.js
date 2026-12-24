/* Jade Desktop: pure helpers of the Studio features, shared by the renderer and the main process (UMD, no DOM, no Node).
   Preview file types, CSV/TSV parsing, the JSON tree model, theme packs (validator, built-ins, CSS variable map) and plugin manifests. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = lib;
  else root.jadeStudioCore = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

  // -- preview file types ----------------------------------------------------------
  const KINDS = {
    png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', svg: 'image',
    pdf: 'pdf', md: 'markdown', markdown: 'markdown', csv: 'csv', tsv: 'tsv', json: 'json',
  };
  const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
  /** 'image' | 'pdf' | 'markdown' | 'csv' | 'tsv' | 'json' | null for a file name or path. */
  function previewKind(name) {
    const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(name || ''));
    const ext = m ? m[1].toLowerCase() : '';
    return Object.prototype.hasOwnProperty.call(KINDS, ext) ? KINDS[ext] : null;
  }
  const extOf = (name) => { const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(name || '')); return m ? m[1].toLowerCase() : ''; };

  // -- CSV / TSV -------------------------------------------------------------------
  const MAX_ROWS = 2000;
  const MAX_COLS = 60;
  /** RFC 4180 style: quoted cells, doubled quotes, newlines inside quotes. Returns { rows, truncated }. */
  function parseDelimited(text, delim) {
    const d = delim === '\t' ? '\t' : ',';
    const s = String(text || '').replace(/^\ufeff/, '');
    const rows = [];
    let row = [];
    let cell = '';
    let q = false;
    let truncated = false;
    const endRow = () => {
      row.push(cell); cell = '';
      if (row.length > MAX_COLS) { row = row.slice(0, MAX_COLS); truncated = true; }
      if (!(row.length === 1 && row[0] === '')) rows.push(row);
      row = [];
    };
    for (let i = 0; i < s.length && rows.length <= MAX_ROWS; i += 1) {
      const c = s[i];
      if (q) {
        if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i += 1; } else q = false; } else cell += c;
      } else if (c === '"' && cell === '') q = true;
      else if (c === d) { row.push(cell); cell = ''; } else if (c === '\n') endRow();
      else if (c === '\r') { if (s[i + 1] === '\n') i += 1; endRow(); } else cell += c;
    }
    if (cell !== '' || row.length) endRow();
    if (rows.length > MAX_ROWS) { rows.length = MAX_ROWS; truncated = true; }
    return { rows, truncated };
  }

  // -- JSON tree model ---------------------------------------------------------------
  const MAX_NODES = 3000;
  /** { key, type, value?, size?, children? } for a parsed JSON value. Depth and node count are capped. */
  function jsonModel(value) {
    let budget = MAX_NODES;
    const walk = (key, v, depth) => {
      budget -= 1;
      if (v === null) return { key, type: 'null', value: 'null' };
      if (Array.isArray(v) || isObj(v)) {
        const arr = Array.isArray(v);
        const keys = arr ? v.map((_, i) => i) : Object.keys(v);
        const node = { key, type: arr ? 'array' : 'object', size: keys.length, children: [] };
        if (depth >= 12) { node.cut = true; return node; }
        for (const k of keys) {
          if (budget <= 0) { node.cut = true; break; }
          node.children.push(walk(String(k), v[k], depth + 1));
        }
        return node;
      }
      const t = typeof v;
      return { key, type: t, value: t === 'string' ? (v.length > 400 ? v.slice(0, 400) + '\u2026' : v) : String(v) };
    };
    return walk('', value, 0);
  }

  // -- theme packs -------------------------------------------------------------------
  const COLOR_TOKENS = ['bg', 'bg-alt', 'bg-card', 'win', 'bar', 'side', 'blk', 'bubble', 'field', 'blue', 'blue-2', 'blue-deep', 'link', 'text', 'muted', 'line'];
  const FONT_TOKENS = { display: '--font-display', body: '--font-body', mono: '--font-mono' };
  const COLOR_RE = /^(#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d{1,3})\s*)?\))$/;
  const GENERIC = ['serif', 'sans-serif', 'monospace', 'system-ui', 'ui-monospace', 'cursive'];
  const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/;
  const THEME_KEYS = ['name', 'version', 'mode', 'colors', 'fonts', 'radius'];

  const NAVY = {
    bg: '#0b0b1f', 'bg-alt': '#151530', 'bg-card': '#1b1b3a', win: '#0e0e26', bar: '#1a1a30', side: '#0b0b1d', blk: '#14143a', bubble: '#26264a',
    field: '#121228', blue: '#1f1fff', 'blue-2': '#3b3bd4', 'blue-deep': '#0a0a8f', link: '#9d9dff', text: '#f1f1fa', muted: '#b7b7d0', line: 'rgba(157, 157, 255, 0.28)',
  };
  const BUILTIN_THEMES = [
    { id: 'jade-navy', name: 'Jade Navy', version: 1, mode: 'dark', colors: NAVY, fonts: {}, radius: 8, builtin: true },
    { id: 'jade-light', name: 'Jade Light', version: 1, mode: 'light', radius: 8, fonts: {}, builtin: true, colors: {
      bg: '#f4f4fb', 'bg-alt': '#ebebf7', 'bg-card': '#ffffff', win: '#fafaff', bar: '#ececf8', side: '#f0f0fa', blk: '#e4e4f5', bubble: '#dcdcf3',
      field: '#ffffff', blue: '#1f1fff', 'blue-2': '#3b3bd4', 'blue-deep': '#0a0a8f', link: '#2a2ad6', text: '#14143a', muted: '#4a4a6e', line: 'rgba(31, 31, 255, 0.28)' } },
    { id: 'high-contrast', name: 'High contrast', version: 1, mode: 'dark', radius: 4, fonts: {}, builtin: true, colors: {
      bg: '#000000', 'bg-alt': '#0a0a0a', 'bg-card': '#101010', win: '#000000', bar: '#0d0d0d', side: '#000000', blk: '#161616', bubble: '#1f1f1f',
      field: '#000000', blue: '#3d6bff', 'blue-2': '#5a82ff', 'blue-deep': '#1a3fd0', link: '#8fd0ff', text: '#ffffff', muted: '#e0e0e0', line: 'rgba(255, 255, 255, 0.7)' } },
  ];

  function hexRgb(c) {
    const m = /^#([0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-f])/i.exec(c);
    if (!m) return null;
    let h = m[1];
    if (h.length === 3) h = h.split('').map((x) => x + x).join('');
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  const lum = (rgb) => { const f = rgb.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  /** WCAG contrast ratio of two hex colors, or null when one of them is not a plain hex color. */
  function contrast(a, b) {
    const x = hexRgb(a); const y = hexRgb(b);
    if (!x || !y) return null;
    const l1 = lum(x); const l2 = lum(y);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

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

  /** Checks a theme pack (parsed JSON). Returns { ok: true, theme, warnings } or { ok: false, error }.
      Only known keys, hex/rgb colors, local font names (never a URL) and a radius of 0..24 px are accepted. */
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
    const base = mode === 'light' ? BUILTIN_THEMES[1].colors : NAVY;
    const c = (k) => colors[k] || base[k];
    for (const [fg, bg] of [['text', 'win'], ['muted', 'win'], ['link', 'win']]) {
      const r = contrast(c(fg), c(bg));
      if (r !== null && r < 4.5) warnings.push(`${fg} on ${bg} has a contrast of ${r.toFixed(1)}:1 (4.5:1 is the minimum for readable text).`);
    }
    return { ok: true, theme, warnings };
  }

  /** CSS custom properties for a validated theme (null value = remove). Missing colors fall back to the Navy base of its mode. */
  function themeVars(theme) {
    const base = theme.mode === 'light' ? BUILTIN_THEMES[1].colors : NAVY;
    const vars = {};
    for (const k of COLOR_TOKENS) vars['--' + k] = (theme.colors && theme.colors[k]) || base[k];
    for (const [k, prop] of Object.entries(FONT_TOKENS)) vars[prop] = theme.fonts && theme.fonts[k] ? theme.fonts[k] : null;
    vars['--radius'] = (theme.radius === undefined ? 8 : theme.radius) + 'px';
    return vars;
  }

  /** A theme file for export: the validated fields only. */
  function themeFile(theme) {
    const out = { name: theme.name, version: 1, mode: theme.mode, colors: { ...theme.colors }, radius: theme.radius };
    if (theme.fonts && Object.keys(theme.fonts).length) out.fonts = { ...theme.fonts };
    return out;
  }

  // -- plugin manifests --------------------------------------------------------------
  const PLUGIN_KEYS = ['name', 'version', 'description', 'panels', 'commands'];
  const ID_RE = /^[a-z0-9][a-z0-9-]{0,29}$/;
  const PLUGIN_NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
  const control = /[\u0000-\u001f\u007f]/;
  function relHtml(f) {
    if (typeof f !== 'string' || f.length > 100 || control.test(f) || f.includes('\\') || f.startsWith('/') || /^[A-Za-z]:/.test(f)) return false;
    return !f.split('/').some((s) => s === '' || s === '.' || s === '..') && /\.html?$/i.test(f);
  }
  const shortText = (v, max) => typeof v === 'string' && v.trim().length >= 1 && v.length <= max && !control.test(v.replace(/\n/g, ' '));

  /** Checks a plugin.json (parsed). A plugin is data only: a name, a version, static HTML panels and prompt templates.
      Any other field (main, scripts, url, permissions...) is refused. Returns { ok, manifest } or { ok: false, error }. */
  function validatePluginManifest(input) {
    if (!isObj(input)) return { ok: false, error: 'plugin.json must be a JSON object.' };
    for (const k of Object.keys(input)) if (!PLUGIN_KEYS.includes(k)) return { ok: false, error: `Field "${String(k).slice(0, 30)}" is not allowed. A plugin only has: ${PLUGIN_KEYS.join(', ')}.` };
    if (typeof input.name !== 'string' || !PLUGIN_NAME_RE.test(input.name)) return { ok: false, error: 'name must be lowercase letters, digits and dashes (1 to 40).' };
    if (typeof input.version !== 'string' || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(input.version)) return { ok: false, error: 'version must look like 1.0.0.' };
    if (input.description !== undefined && !shortText(input.description, 200)) return { ok: false, error: 'description must be 1 to 200 characters.' };
    const panels = [];
    if (input.panels !== undefined) {
      if (!Array.isArray(input.panels) || input.panels.length > 5) return { ok: false, error: 'panels must be a list of at most 5.' };
      for (const p of input.panels) {
        if (!isObj(p) || Object.keys(p).some((k) => !['id', 'title', 'file'].includes(k))) return { ok: false, error: 'A panel only has id, title and file.' };
        if (typeof p.id !== 'string' || !ID_RE.test(p.id)) return { ok: false, error: 'A panel id must be lowercase letters, digits and dashes.' };
        if (!shortText(p.title, 40)) return { ok: false, error: `Panel "${p.id}" needs a title of up to 40 characters.` };
        if (!relHtml(p.file)) return { ok: false, error: `Panel "${p.id}": file must be a relative .html path inside the plugin folder.` };
        if (panels.some((x) => x.id === p.id)) return { ok: false, error: `Panel id "${p.id}" is used twice.` };
        panels.push({ id: p.id, title: p.title.trim(), file: p.file });
      }
    }
    const commands = [];
    if (input.commands !== undefined) {
      if (!Array.isArray(input.commands) || input.commands.length > 10) return { ok: false, error: 'commands must be a list of at most 10.' };
      for (const c of input.commands) {
        if (!isObj(c) || Object.keys(c).some((k) => !['id', 'title', 'prompt'].includes(k))) return { ok: false, error: 'A command only has id, title and prompt.' };
        if (typeof c.id !== 'string' || !ID_RE.test(c.id)) return { ok: false, error: 'A command id must be lowercase letters, digits and dashes.' };
        if (!shortText(c.title, 40)) return { ok: false, error: `Command "${c.id}" needs a title of up to 40 characters.` };
        if (!shortText(c.prompt, 4000)) return { ok: false, error: `Command "${c.id}" needs a prompt template of up to 4000 characters.` };
        if (commands.some((x) => x.id === c.id)) return { ok: false, error: `Command id "${c.id}" is used twice.` };
        commands.push({ id: c.id, title: c.title.trim(), prompt: c.prompt });
      }
    }
    const manifest = { name: input.name, version: input.version, panels, commands };
    if (input.description !== undefined) manifest.description = input.description.trim();
    return { ok: true, manifest };
  }

  return { previewKind, extOf, MIME, parseDelimited, jsonModel, MAX_ROWS, COLOR_TOKENS, BUILTIN_THEMES, validateTheme, themeVars, themeFile, contrast, validatePluginManifest };
}));
