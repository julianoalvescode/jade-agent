/* Jade Desktop: API client, pure part. The request shape, path parameters kept in step with the URL, grouping and filtering of the
   endpoint list, method tones, number formats and JSON checks for the body editor and the response viewer. No DOM: tested in Node. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else root.jadeApi = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
  const TONES = { GET: 'info', POST: 'success', PUT: 'warning', PATCH: 'warning', DELETE: 'danger', HEAD: 'muted', OPTIONS: 'muted' };
  const toneOf = (m) => TONES[String(m).toUpperCase()] || 'muted';

  function blank() {
    return { id: '', name: '', method: 'GET', url: '', pathParams: [], query: [], headers: [], auth: { type: 'none', username: '', keyName: '', keyIn: 'header', value: '', secret: false }, body: { type: 'none', text: '', form: [] }, collection: '', group: '', description: '', source: '' };
  }
  const clone = (r) => JSON.parse(JSON.stringify(r));

  /** The {name} parameters of a URL (single braces; {{variable}} is not one). */
  function pathNames(url) {
    return [...new Set([...String(url || '').matchAll(/(?<!\{)\{([A-Za-z0-9_.-]{1,64})\}(?!\})/g)].map((m) => m[1]))];
  }
  /** Rows for exactly the parameters the URL names: values kept for names that stay, rows dropped for names that left. */
  function syncPathParams(req) {
    const names = pathNames(req.url);
    req.pathParams = names.map((n) => req.pathParams.find((p) => p.key === n) || { key: n, value: '', enabled: true });
    return req;
  }

  /** Splits a typed "?a=1&b=2" off the URL into query rows (what a user expects when pasting a full URL). */
  function absorbQuery(req) {
    const q = req.url.indexOf('?');
    if (q < 0) return req;
    const h = req.url.indexOf('#');
    if (h >= 0 && h < q) return req;
    const qs = req.url.slice(q + 1, h < 0 ? undefined : h);
    req.url = req.url.slice(0, q) + (h < 0 ? '' : req.url.slice(h));
    for (const kv of qs.split('&').filter(Boolean)) {
      const i = kv.indexOf('=');
      let k = i < 0 ? kv : kv.slice(0, i); let v = i < 0 ? '' : kv.slice(i + 1);
      try { k = decodeURIComponent(k); v = decodeURIComponent(v); } catch { /* keep the text as typed */ }
      req.query.push({ key: k, value: v, enabled: true });
    }
    return req;
  }

  /** Items filtered by a text (method, url, name, group) and grouped by their group, in a stable order. */
  function groupItems(items, text, keyOf) {
    const q = String(text || '').trim().toLowerCase();
    const key = keyOf || ((r) => r.group || r.collection || 'Other');
    const match = (r) => !q || [r.method, r.url, r.name, r.group, r.collection].some((s) => String(s || '').toLowerCase().includes(q));
    const map = new Map();
    for (const r of items) { if (!match(r)) continue; const k = key(r); if (!map.has(k)) map.set(k, []); map.get(k).push(r); }
    return [...map.entries()].map(([name, list]) => ({ name, items: list }));
  }

  const fmtBytes = (n) => (!Number.isFinite(n) || n < 0 ? '-' : (n < 1024 ? `${n} B` : (n < 1024 * 1024 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)));
  const fmtMs = (n) => (!Number.isFinite(n) ? '-' : (n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(n < 10000 ? 2 : 1)} s`));
  const statusTone = (c) => (c >= 200 && c < 300 ? 'success' : (c >= 300 && c < 400 ? 'info' : (c >= 400 && c < 500 ? 'warning' : (c >= 500 ? 'danger' : 'muted'))));
  const ago = (t, now = Date.now()) => { const s = Math.max(0, Math.round((now - t) / 1000)); return s < 60 ? 'just now' : (s < 3600 ? `${Math.floor(s / 60)} min ago` : (s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`)); };

  /** { ok: true, value } or { ok: false, message, line } where line is where the JSON stops making sense. */
  function checkJson(text) {
    const t = String(text || '');
    if (!t.trim()) return { ok: false, message: 'Empty', line: 0, empty: true };
    try { return { ok: true, value: JSON.parse(t) }; } catch (e) {
      const m = /position (\d+)/.exec(e.message);
      const pos = m ? Number(m[1]) : -1;
      const ln = /\bline (\d+)/.exec(e.message);
      return { ok: false, message: String(e.message).replace(/^JSON\.parse: /, '').slice(0, 160), line: pos >= 0 ? t.slice(0, pos).split('\n').length : (ln ? Number(ln[1]) : 0) };
    }
  }
  function prettyJson(text) { const c = checkJson(text); return c.ok ? JSON.stringify(c.value, null, 2) : null; }

  /** The kind of a response body for the viewer: json (pretty tree), text, binary or empty. */
  function bodyKind(res) {
    if (!res || res.error) return 'none';
    if (res.binary) return 'binary';
    if (!res.body) return 'empty';
    const ct = String(res.contentType || '').toLowerCase();
    if (/json/.test(ct) || (!ct && /^\s*[{[]/.test(res.body))) return checkJson(res.body).ok ? 'json' : 'text';
    return 'text';
  }

  /** How many nodes a JSON value has, stopping at `cap` (a tree that large is shown as text). */
  function countNodes(v, cap) {
    let n = 0;
    const walk = (x) => { if (n > cap) return; n += 1; if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === 'object') Object.values(x).forEach(walk); };
    walk(v);
    return n;
  }

  const hasText = (s) => typeof s === 'string' && s.trim() !== '';
  /** Short label for a list row: the name, else the path of the URL. */
  function label(r) { return hasText(r.name) ? r.name : String(r.url || '').replace(/^\{\{[^}]*\}\}/, '').replace(/^https?:\/\/[^/]+/i, '') || '/'; }
  function pathOf(r) { return String(r.url || '').replace(/^\{\{[^}]*\}\}/, '').replace(/^https?:\/\/[^/]+/i, '') || '/'; }

  return { METHODS, toneOf, blank, clone, pathNames, syncPathParams, absorbQuery, groupItems, fmtBytes, fmtMs, statusTone, ago, checkJson, prettyJson, bodyKind, countNodes, label, pathOf };
}));
