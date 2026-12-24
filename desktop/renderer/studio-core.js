/* Jade Desktop: pure helpers of the Studio features, shared by the renderer and the main process (UMD, no DOM, no Node).
   Preview file types, CSV/TSV parsing, the JSON tree model, theme pack re-exports (see themes-core.js) and plugin manifests. */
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

  // -- theme packs: the engine lives in themes-core.js (tokens, built-ins, validator, VS Code importer) -----------------
  const themes = typeof module === 'object' && module && module.exports ? require('./themes-core') : window.jadeThemesCore;
  const { COLOR_TOKENS, BUILTIN_THEMES, validateTheme, themeVars, themeFile, contrast } = themes;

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
