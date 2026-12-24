'use strict';
// Pure helpers of the Studio features (main process, no Electron): the design-mode picker script and what is accepted back from the page,
// the preview-file path check, the dictation request, the microphone permission rule and the plugin folder reader.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const core = require('../../renderer/studio-core');

// ---------------------------------------------------------------- design mode: picker (runs in the preview page, isolated world)
/** A short CSS selector that matches exactly this element. Self-contained: it is also sent to the page as source text. */
function buildSelector(el) {
  const doc = el.ownerDocument;
  const esc = (s) => String(s).split('').map((c, i) => (i === 0 && /\d/.test(c) ? '\\3' + c + ' ' : (/[a-zA-Z0-9_\u00a0-\uffff-]/.test(c) ? c : '\\' + c))).join('');
  const unique = (sel) => { try { return doc.querySelectorAll(sel).length === 1; } catch (e) { return false; } };
  const classes = (n) => Array.from(n.classList || []).filter((c) => c.length <= 40 && !/\d{3,}|^(css|jsx|sc|svelte)-/.test(c)).slice(0, 2);
  if (el.id && unique('#' + esc(el.id))) return '#' + esc(el.id);
  const parts = [];
  let node = el;
  while (node && node.nodeType === 1 && String(node.tagName).toLowerCase() !== 'html') {
    const tag = String(node.tagName).toLowerCase();
    if (tag === 'body') { parts.unshift('body'); break; }
    if (node.id && unique('#' + esc(node.id))) { parts.unshift('#' + esc(node.id)); break; }
    let part = tag + classes(node).map((c) => '.' + esc(c)).join('');
    const parent = node.parentElement;
    if (parent) {
      const same = Array.from(parent.children).filter((s) => String(s.tagName).toLowerCase() === tag);
      if (same.length > 1) {
        const mine = classes(node);
        const alike = same.filter((s) => mine.every((c) => Array.from(s.classList || []).includes(c)));
        if (alike.length > 1) part += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
      }
    }
    parts.unshift(part);
    if (unique(parts.join(' > '))) return parts.join(' > ');
    node = parent;
  }
  return parts.join(' > ');
}

const STYLE_KEYS = ['display', 'position', 'width', 'height', 'margin', 'padding', 'border', 'border-radius', 'color', 'background-color', 'font-family', 'font-size', 'font-weight',
  'line-height', 'letter-spacing', 'text-align', 'opacity', 'box-shadow', 'gap', 'flex-direction', 'justify-content', 'align-items', 'overflow'];

/** The code injected into the preview page's isolated world. It queues picks; main drains them. It never talks to the network or to the app. */
function pickerSource() {
  const keys = JSON.stringify(STYLE_KEYS);
  return `(function () {
  if (window.__jadeStudio) return 'ready';
  ${buildSelector.toString()}
  var KEYS = ${keys};
  var queue = [];
  var box = document.createElement('div');
  box.setAttribute('data-jade-design', '1');
  box.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #1f1fff;background:rgba(31,31,255,.16);box-sizing:border-box;display:none;border-radius:2px';
  var tag = document.createElement('span');
  tag.style.cssText = 'position:absolute;left:-2px;top:-22px;background:#1f1fff;color:#fff;font:600 11px/18px monospace;padding:0 6px;white-space:nowrap;border-radius:2px';
  box.appendChild(tag);
  var chosen = [];
  function mark(n, r, label) {
    n.style.display = 'block';
    n.style.left = r.left + 'px'; n.style.top = r.top + 'px'; n.style.width = r.width + 'px'; n.style.height = r.height + 'px';
    if (label !== undefined && n.firstChild) n.firstChild.textContent = label;
  }
  function skip(t) { return !t || t === box || (t.getAttribute && t.getAttribute('data-jade-pick')) || t === document.documentElement; }
  function over(e) {
    var t = e.target;
    if (skip(t) || t.nodeType !== 1) return;
    mark(box, t.getBoundingClientRect(), t.tagName.toLowerCase() + (t.id ? '#' + t.id : '') + ' ' + Math.round(t.getBoundingClientRect().width) + 'x' + Math.round(t.getBoundingClientRect().height));
  }
  function describe(t) {
    var cs = getComputedStyle(t), r = t.getBoundingClientRect(), st = {};
    KEYS.forEach(function (k) {
      if (k === 'margin' || k === 'padding') st[k] = ['top', 'right', 'bottom', 'left'].map(function (s) { return cs.getPropertyValue(k + '-' + s); }).join(' ');
      else if (k === 'border') st[k] = cs.getPropertyValue('border-top-width') + ' ' + cs.getPropertyValue('border-top-style') + ' ' + cs.getPropertyValue('border-top-color');
      else st[k] = cs.getPropertyValue(k);
    });
    return { selector: buildSelector(t), html: String(t.outerHTML || '').slice(0, 30000), tag: t.tagName.toLowerCase(), styles: st,
      rect: { x: r.left, y: r.top, width: r.width, height: r.height }, vw: window.innerWidth, vh: window.innerHeight };
  }
  function stop(e) { if (e.cancelable) e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); }
  function click(e) {
    var t = e.target;
    if (skip(t) || t.nodeType !== 1) { stop(e); return; }
    stop(e);
    var d = describe(t); d.shift = !!e.shiftKey;
    queue.push(d);
    if (!e.shiftKey) { chosen.forEach(function (c) { c.remove(); }); chosen = []; }
    var m = document.createElement('div');
    m.setAttribute('data-jade-pick', '1');
    m.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;border:2px dashed #fff;outline:2px solid #1f1fff;box-sizing:border-box;display:none';
    var n = document.createElement('span'); m.appendChild(n);
    mark(m, t.getBoundingClientRect()); n.style.cssText = 'display:none';
    document.documentElement.appendChild(m); chosen.push(m);
  }
  var BLOCK = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'auxclick', 'dblclick', 'submit', 'contextmenu', 'dragstart'];
  document.addEventListener('mousemove', over, true);
  document.addEventListener('click', click, true);
  BLOCK.forEach(function (n) { document.addEventListener(n, stop, true); });
  document.documentElement.appendChild(box);
  var prevCursor = document.documentElement.style.cursor;
  document.documentElement.style.cursor = 'crosshair';
  window.__jadeStudio = {
    drain: function () { var q = queue.splice(0, queue.length); return JSON.stringify(q); },
    hide: function () { box.style.display = 'none'; chosen.forEach(function (c) { c.style.visibility = 'hidden'; }); },
    show: function () { chosen.forEach(function (c) { c.style.visibility = 'visible'; }); },
    stop: function () {
      document.removeEventListener('mousemove', over, true); document.removeEventListener('click', click, true);
      BLOCK.forEach(function (n) { document.removeEventListener(n, stop, true); });
      box.remove(); chosen.forEach(function (c) { c.remove(); });
      document.documentElement.style.cursor = prevCursor;
      delete window.__jadeStudio;
    },
  };
  return 'ready';
})()`;
}

const CTRL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
/** Compact HTML for the prompt: no scripts, styles, comments or svg guts, short attribute values, capped length. */
function trimHtml(html, max = 1800) {
  let s = String(html || '');
  s = s.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, '<$1>…</$1>')
    .replace(/<svg\b([^>]*)>[\s\S]*?<\/svg\s*>/gi, '<svg$1>…</svg>');
  s = s.replace(/\s(on\w+|srcdoc)\s*=\s*("[^"]*"|'[^']*')/gi, '');
  s = s.replace(/(\w[\w:-]*)=("([^"]*)"|'([^']*)')/g, (m, name, q, a, b) => { const v = a !== undefined ? a : b; return v.length > 80 ? `${name}="${v.slice(0, 60)}…"` : m; });
  s = s.replace(CTRL, '').replace(/\s+/g, ' ').replace(/>\s+</g, '><').trim();
  return s.length > max ? s.slice(0, max) + ' …' : s;
}

const cleanValue = (v, n) => String(v === undefined || v === null ? '' : v).replace(CTRL, '').replace(/[\r\n]+/g, ' ').trim().slice(0, n);
const num = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null; };

/** What the page sent back is untrusted data: keep known style keys only, short strings, numbers in range. Returns null for junk. */
function sanitizePick(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const selector = cleanValue(raw.selector, 300).replace(/`/g, '');
  const tag = /^[a-z][a-z0-9-]{0,30}$/.test(String(raw.tag)) ? String(raw.tag) : '';
  if (!selector || !tag) return null;
  const styles = {};
  const src = raw.styles && typeof raw.styles === 'object' ? raw.styles : {};
  for (const k of STYLE_KEYS) {
    if (typeof src[k] !== 'string') continue;
    const val = cleanValue(src[k], 160).replace(/\burl\([^)]*\)/gi, 'url(…)');
    if (val) styles[k] = val;
  }
  const r = raw.rect && typeof raw.rect === 'object' ? raw.rect : {};
  const rect = { x: num(r.x, -100000, 100000), y: num(r.y, -100000, 100000), width: num(r.width, 0, 100000), height: num(r.height, 0, 100000) };
  if (Object.values(rect).some((v) => v === null)) return null;
  return { selector, tag, html: trimHtml(raw.html), styles, rect, shift: raw.shift === true,
    vw: num(raw.vw, 1, 100000) || 0, vh: num(raw.vh, 1, 100000) || 0 };
}

/** Crop rectangle in page DIPs, clamped to the viewport; null when it is too small to see. */
function cropRect(p) {
  const x = Math.max(0, Math.floor(p.rect.x));
  const y = Math.max(0, Math.floor(p.rect.y));
  const right = Math.min(p.vw || 100000, Math.ceil(p.rect.x + p.rect.width));
  const bottom = Math.min(p.vh || 100000, Math.ceil(p.rect.y + p.rect.height));
  const width = right - x; const height = bottom - y;
  return width >= 4 && height >= 4 ? { x, y, width: Math.min(width, 4000), height: Math.min(height, 4000) } : null;
}

/** Text for one pick, as the composer receives it. */
function formatPick(p, url) {
  const st = Object.entries(p.styles).map(([k, v]) => `${k}: ${v}`).join('; ');
  const box = `${Math.round(p.rect.width)} x ${Math.round(p.rect.height)} px`;
  return [`Element \`${p.selector}\` (${box})${url ? ' on ' + url : ''}`, 'HTML:', '```html', p.html, '```', 'Computed styles:', '```css', st, '```'].join('\n');
}

// ---------------------------------------------------------------- rich previews
const MAX_BYTES = { image: 8 * 1024 * 1024, pdf: 40 * 1024 * 1024, markdown: 1024 * 1024, csv: 2 * 1024 * 1024, tsv: 2 * 1024 * 1024, json: 2 * 1024 * 1024 };

function inside(dir, file) {
  const rel = path.relative(dir, file);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Resolves what the user wants to preview to a real file, or throws a plain error.
 * `input` is relative to the project root (Files tab, chat links) or absolute (an attachment: `allowed` holds the picked paths).
 * Symlinks are resolved first, so a link cannot lead out of the root. Returns { file, kind, ext, size }.
 */
function resolvePreviewFile({ root, input, allowed }) {
  if (typeof input !== 'string' || !input || input.length > 1024 || /[\u0000-\u001f]/.test(input)) throw new Error('That is not a file path.');
  const kind = core.previewKind(input);
  if (!kind) throw new Error('Jade can preview images, PDF, Markdown, CSV, TSV and JSON files.');
  let rootReal = '';
  try { rootReal = root ? fs.realpathSync(root) : ''; } catch { rootReal = ''; }
  const candidate = path.isAbsolute(input) ? path.resolve(input) : (rootReal ? path.resolve(rootReal, input) : '');
  if (!candidate) throw new Error('Start a chat to choose a project folder first.');
  let real;
  try { real = fs.realpathSync(candidate); } catch { throw new Error('That file does not exist.'); }
  const picked = allowed && [...allowed].some((p) => { try { return fs.realpathSync(p) === real; } catch { return false; } });
  if (!(rootReal && inside(rootReal, real)) && !picked) throw new Error('Only files inside the project folder or files you attached can be previewed.');
  const st = fs.statSync(real);
  if (!st.isFile()) throw new Error('That is not a file.');
  if (st.size > MAX_BYTES[kind]) throw new Error(`That file is larger than ${Math.round(MAX_BYTES[kind] / 1048576)} MB.`);
  return { file: real, kind, ext: core.extOf(real), size: st.size };
}

// ---------------------------------------------------------------- dictation
const AUDIO_TYPES = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/wav': 'wav', 'audio/mpeg': 'mp3' };
const MAX_AUDIO = 20 * 1024 * 1024;
const OPENAI = 'https://api.openai.com/v1';

/** Which key transcribes: Settings > Models (OpenAI, then a custom endpoint), else the gateway voice key. null when none is set. */
function resolveVoice({ models, gateway }) {
  const m = models || {}; const g = gateway || {};
  if (m.openaiKey) return { source: 'models', key: m.openaiKey, base: OPENAI, model: m.model || 'whisper-1' };
  if (m.customBase && (m.customKey || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(m.customBase))) return { source: 'models', key: m.customKey || '', base: m.customBase, model: m.model || 'whisper-1' };
  if (g.api_key) return { source: 'gateway', key: g.api_key, base: g.base_url || OPENAI, model: g.model || 'whisper-1' };
  return null;
}

/** A multipart POST for <base>/audio/transcriptions. Refuses plain http unless the host is this computer. */
function buildTranscription({ base, key, model, audio, mime }) {
  let u;
  try { u = new URL(String(base).replace(/\/+$/, '') + '/audio/transcriptions'); } catch { throw new Error('The transcription address is not a valid URL.'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('The transcription address must be https (http only for this computer).');
  if (u.username || u.password) throw new Error('The transcription address must not contain a password.');
  const type = String(mime || '').split(';')[0].trim().toLowerCase();
  const ext = AUDIO_TYPES[type];
  if (!ext) throw new Error('This audio format is not supported.');
  if (!Buffer.isBuffer(audio) || audio.length < 100) throw new Error('The recording is empty.');
  if (audio.length > MAX_AUDIO) throw new Error('The recording is longer than 20 MB.');
  const boundary = '----jade' + Math.random().toString(16).slice(2) + Date.now().toString(16);
  const field = (n, v) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${v}\r\n`);
  const body = Buffer.concat([
    field('model', String(model || 'whisper-1').replace(/[\r\n"]/g, '')), field('response_format', 'json'),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="dictation.${ext}"\r\nContent-Type: ${type}\r\n\r\n`), audio,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const headers = { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': String(body.length) };
  if (key) headers.Authorization = 'Bearer ' + key;
  return { url: u.toString(), headers, body };
}

/** Sends the request built above; resolves to the text. Errors never contain the key. */
function postTranscription(req, { timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(req.url);
    const lib = u.protocol === 'https:' ? https : http;
    const r = lib.request(u, { method: 'POST', headers: req.headers, timeout }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => { size += c.length; if (size < 1048576) chunks.push(c); });
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode === 401 || res.statusCode === 403) return reject(new Error('The speech service refused the key. Check it in Settings > Models.'));
        if (res.statusCode < 200 || res.statusCode >= 300) {
          let why = '';
          try { const j = JSON.parse(text); why = (j.error && j.error.message) || j.message || ''; } catch { why = ''; }
          return reject(new Error(`The speech service answered ${res.statusCode}${why ? ': ' + String(why).slice(0, 160) : '.'}`));
        }
        try { const j = JSON.parse(text); resolve(String(j.text === undefined ? '' : j.text).trim()); } catch { resolve(text.trim().slice(0, 4000)); }
      });
    });
    r.on('timeout', () => r.destroy(new Error('The speech service took too long.')));
    r.on('error', (e) => reject(new Error(/^The /.test(e.message) ? e.message : 'Could not reach the speech service: ' + e.message)));
    r.end(req.body);
  });
}

/** The microphone is the only permission ever granted, and only to the main window's own page, audio only. */
function allowPermission(permission, details, isMainWindow) {
  if (permission !== 'media' || !isMainWindow) return false;
  const d = details || {};
  const url = String(d.requestingUrl || d.securityOrigin || '');
  if (url && !url.startsWith('file:')) return false;
  if (Array.isArray(d.mediaTypes)) return d.mediaTypes.length > 0 && d.mediaTypes.every((t) => t === 'audio');
  return d.mediaType === 'audio';
}

// ---------------------------------------------------------------- plugins (data only)
const MAX_HTML = 200 * 1024;
/** Reads <root>/.jade/plugins/<name>/plugin.json for each folder. Panels are returned (html text) only when `enabled[name]`. */
function loadPlugins(root, enabled) {
  const dir = path.join(root, '.jade', 'plugins');
  let names = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().slice(0, 30); } catch { return []; }
  const on = enabled || {};
  return names.map((folder) => {
    const out = { folder, enabled: false, ok: false };
    try {
      const base = fs.realpathSync(path.join(dir, folder));
      if (!inside(fs.realpathSync(dir), base)) throw new Error('The folder leads outside the plugins folder.');
      const mf = path.join(base, 'plugin.json');
      const st = fs.statSync(mf);
      if (st.size > 20 * 1024) throw new Error('plugin.json is larger than 20 KB.');
      const v = core.validatePluginManifest(JSON.parse(fs.readFileSync(mf, 'utf8')));
      if (!v.ok) throw new Error(v.error);
      if (v.manifest.name !== folder) throw new Error('The folder name must match the plugin name.');
      out.ok = true; out.manifest = v.manifest; out.enabled = on[v.manifest.name] === true;
      if (out.enabled) {
        out.html = {};
        for (const p of v.manifest.panels) {
          const f = fs.realpathSync(path.join(base, p.file));
          if (!inside(base, f)) throw new Error(`Panel "${p.id}" leads outside the plugin folder.`);
          const s = fs.statSync(f);
          if (!s.isFile() || s.size > MAX_HTML) throw new Error(`Panel "${p.id}" is missing or larger than 200 KB.`);
          out.html[p.id] = fs.readFileSync(f, 'utf8');
        }
      }
    } catch (e) {
      out.ok = false; delete out.html; out.enabled = false;
      out.error = String(e.message || e).replace(/[A-Za-z]:\\[^\s]*|\/[^\s]*\/[^\s]*/g, '…').slice(0, 200);
    }
    return out;
  });
}

module.exports = { buildSelector, pickerSource, STYLE_KEYS, trimHtml, sanitizePick, cropRect, formatPick, resolvePreviewFile, inside, MAX_BYTES,
  resolveVoice, buildTranscription, postTranscription, allowPermission, loadPlugins, AUDIO_TYPES };
