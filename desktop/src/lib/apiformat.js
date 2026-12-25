'use strict';
// The API client's data shapes and the formats it reads and writes: OpenAPI / Swagger (JSON or YAML), Postman collection v2.1, cURL
// commands, variable substitution and the redaction used before anything leaves the client. Pure functions, no Electron, no network.
const crypto = require('node:crypto');
const { parseYaml } = require('./apiyaml');
const { redact, REDACTED } = require('./redact');

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const MAX_ENDPOINTS = 5000;
const SENSITIVE = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|apikey|x-auth-token|x-access-token|x-csrf-token|x-xsrf-token)$/i;
const VAR = /\{\{\s*([A-Za-z0-9_.-]{1,64})\s*\}\}/g;
const REF_ONLY = /^\{\{\s*[A-Za-z0-9_.-]{1,64}\s*\}\}$/;
const SAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const newId = () => crypto.randomBytes(5).toString('hex');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v, max = 4000) => (typeof v === 'string' ? v.slice(0, max) : (typeof v === 'number' || typeof v === 'boolean' ? String(v) : ''));
const rows = (list) => (Array.isArray(list) ? list : []).filter(isObj).slice(0, 200).map((r) => ({ key: str(r.key, 200), value: str(r.value, 8000), enabled: r.enabled !== false }));

function blankRequest(over) {
  return { id: '', name: '', method: 'GET', url: '', pathParams: [], query: [], headers: [], auth: { type: 'none', username: '', keyName: '', keyIn: 'header', value: '', secret: false },
    body: { type: 'none', text: '', form: [] }, collection: '', group: '', description: '', source: '', ...over };
}

/** A request from untrusted input: the exact shape the client stores, every field bounded. */
function normRequest(r) {
  const o = isObj(r) ? r : {};
  const a = isObj(o.auth) ? o.auth : {};
  const b = isObj(o.body) ? o.body : {};
  const method = METHODS.includes(String(o.method).toUpperCase()) ? String(o.method).toUpperCase() : 'GET';
  return {
    id: /^[a-f0-9]{10}$/.test(o.id) ? o.id : '', name: str(o.name, 200), method, url: str(o.url, 4000), pathParams: rows(o.pathParams), query: rows(o.query), headers: rows(o.headers),
    auth: { type: ['none', 'bearer', 'basic', 'apikey'].includes(a.type) ? a.type : 'none', username: str(a.username, 300), keyName: str(a.keyName, 200), keyIn: a.keyIn === 'query' ? 'query' : 'header',
      value: REF_ONLY.test(str(a.value, 100)) ? str(a.value, 100) : '', secret: a.secret === true },
    body: { type: ['none', 'json', 'form', 'raw'].includes(b.type) ? b.type : 'none', text: str(b.text, 2000000), form: rows(b.form) },
    collection: str(o.collection, 200), group: str(o.group, 200), description: str(o.description, 2000), source: str(o.source, 300),
  };
}

// -- variables ------------------------------------------------------------------------------------------------------------------------
function varsIn(text) { return [...new Set([...String(text || '').matchAll(VAR)].map((m) => m[1]))]; }
/** Replaces {{name}} with vars[name]; names with no value stay as they are and are listed in `missing`. */
function substitute(text, vars) {
  const missing = new Set();
  const out = String(text || '').replace(VAR, (m, n) => {
    if (Object.prototype.hasOwnProperty.call(vars || {}, n) && typeof vars[n] === 'string') return vars[n];
    missing.add(n);
    return m;
  });
  return { text: out, missing: [...missing] };
}
const PATH_PARAM = /(?<!\{)\{([A-Za-z0-9_.-]{1,64})\}(?!\})/g;
const enc = (s) => encodeURIComponent(s);

/** The final URL: variables, then {path} parameters, then the enabled query rows. */
function buildUrl(req, vars, extraQuery) {
  const miss = new Set();
  const sub = (t) => { const r = substitute(t, vars); r.missing.forEach((m) => miss.add(m)); return r.text; };
  const pp = Object.fromEntries(req.pathParams.filter((p) => p.enabled !== false && p.key).map((p) => [p.key, sub(p.value)]));
  let url = sub(req.url).replace(PATH_PARAM, (m, n) => (Object.prototype.hasOwnProperty.call(pp, n) && pp[n] !== '' ? enc(pp[n]) : m));
  const pairs = req.query.filter((q) => q.enabled !== false && q.key).map((q) => `${enc(sub(q.key))}=${enc(sub(q.value))}`);
  if (extraQuery) pairs.push(extraQuery);
  const hash = url.indexOf('#');
  const frag = hash >= 0 ? url.slice(hash) : '';
  if (hash >= 0) url = url.slice(0, hash);
  if (pairs.length) url += (url.includes('?') ? (/[?&]$/.test(url) ? '' : '&') : '?') + pairs.join('&');
  return { url: url + frag, missing: [...miss], unfilled: [...url.matchAll(PATH_PARAM)].map((m) => m[1]) };
}

// -- helpers shared by the importers ----------------------------------------------------------------------------------------------------
const clean = (o) => { const out = {}; for (const [k, v] of Object.entries(o)) if (!SAFE_KEYS.has(k)) out[k] = v; return out; };

function resolveRef(doc, node, depth = 0) {
  let cur = node;
  for (let i = 0; i < 8 && isObj(cur) && typeof cur.$ref === 'string'; i += 1) {
    if (!cur.$ref.startsWith('#/')) return {};
    let t = doc;
    for (const part of cur.$ref.slice(2).split('/')) t = isObj(t) || Array.isArray(t) ? t[decodeURIComponent(part).replace(/~1/g, '/').replace(/~0/g, '~')] : undefined;
    cur = t;
  }
  return depth > 8 ? {} : (cur === undefined ? {} : cur);
}

/** A short example value for a schema: the declared example, else a typed placeholder. */
function sample(doc, schema, depth = 0) {
  const s = resolveRef(doc, schema);
  if (!isObj(s) || depth > 5) return null;
  if (s.example !== undefined) return s.example;
  if (s.default !== undefined) return s.default;
  if (Array.isArray(s.enum) && s.enum.length) return s.enum[0];
  if (Array.isArray(s.allOf)) return Object.assign({}, ...s.allOf.map((x) => { const v = sample(doc, x, depth + 1); return isObj(v) ? v : {}; }));
  if (Array.isArray(s.oneOf) && s.oneOf.length) return sample(doc, s.oneOf[0], depth + 1);
  if (Array.isArray(s.anyOf) && s.anyOf.length) return sample(doc, s.anyOf[0], depth + 1);
  const type = s.type || (s.properties ? 'object' : (s.items ? 'array' : ''));
  if (type === 'object') { const o = {}; for (const [k, v] of Object.entries(s.properties || {}).slice(0, 40)) if (!SAFE_KEYS.has(k)) o[k] = sample(doc, v, depth + 1); return o; }
  if (type === 'array') return [sample(doc, s.items || {}, depth + 1)];
  if (type === 'integer' || type === 'number') return 0;
  if (type === 'boolean') return false;
  if (type === 'string') return s.format === 'date-time' ? '2026-01-01T00:00:00Z' : (s.format === 'date' ? '2026-01-01' : (s.format === 'uuid' ? '00000000-0000-0000-0000-000000000000' : 'string'));
  return null;
}

function parseDoc(text) {
  const t = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!t) throw new Error('The file is empty.');
  if (t[0] === '{' || t[0] === '[') { try { return JSON.parse(t); } catch (e) { throw new Error('This is not valid JSON: ' + e.message); } }
  return parseYaml(t);
}

// -- OpenAPI / Swagger ------------------------------------------------------------------------------------------------------------------
function importOpenAPI(doc, source) {
  if (!isObj(doc) || !(doc.openapi || doc.swagger) || !isObj(doc.paths)) throw new Error('This is not an OpenAPI or Swagger description.');
  const v2 = !!doc.swagger;
  let baseUrl = '';
  if (v2) baseUrl = doc.host ? `${(Array.isArray(doc.schemes) && doc.schemes[0]) || 'https'}://${doc.host}${str(doc.basePath, 200).replace(/\/$/, '')}` : str(doc.basePath, 200).replace(/\/$/, '');
  else if (Array.isArray(doc.servers) && isObj(doc.servers[0])) baseUrl = str(doc.servers[0].url, 500).replace(/\/$/, '');
  const schemes = (v2 ? doc.securityDefinitions : (doc.components || {}).securitySchemes) || {};
  const authOf = (op) => {
    const sec = Array.isArray(op.security) ? op.security : (Array.isArray(doc.security) ? doc.security : []);
    const name = sec.length && isObj(sec[0]) ? Object.keys(sec[0])[0] : '';
    const sc = name ? resolveRef(doc, schemes[name]) : null;
    if (!isObj(sc)) return {};
    if (sc.type === 'apiKey') return { type: 'apikey', keyName: str(sc.name, 100), keyIn: sc.in === 'query' ? 'query' : 'header' };
    if (sc.type === 'basic' || (sc.type === 'http' && /basic/i.test(sc.scheme))) return { type: 'basic' };
    if (sc.type === 'http' || sc.type === 'oauth2' || sc.type === 'openIdConnect') return { type: 'bearer' };
    return {};
  };
  const endpoints = [];
  for (const [p, item0] of Object.entries(doc.paths)) {
    const item = resolveRef(doc, item0);
    if (!isObj(item) || !p.startsWith('/')) continue;
    for (const m of METHODS) {
      const op = item[m.toLowerCase()];
      if (!isObj(op) || endpoints.length >= MAX_ENDPOINTS) continue;
      const params = [...(Array.isArray(item.parameters) ? item.parameters : []), ...(Array.isArray(op.parameters) ? op.parameters : [])].map((x) => resolveRef(doc, x)).filter(isObj);
      const pick = (where) => params.filter((x) => x.in === where && x.name);
      const ex = (x) => { const v = x.example !== undefined ? x.example : (x.schema ? sample(doc, x.schema) : x.default); return v === null || v === undefined ? '' : (isObj(v) || Array.isArray(v) ? JSON.stringify(v) : String(v)); };
      const req = blankRequest({
        id: newId(), name: str(op.summary || op.operationId || `${m} ${p}`, 200), method: m, url: '{{baseUrl}}' + p, description: str(op.description || op.summary, 2000), source: str(source, 300),
        group: str((Array.isArray(op.tags) && op.tags[0]) || 'default', 200),
        pathParams: pick('path').map((x) => ({ key: str(x.name, 100), value: ex(x), enabled: true })),
        query: pick('query').map((x) => ({ key: str(x.name, 100), value: ex(x), enabled: x.required === true })),
        headers: pick('header').filter((x) => !/^(authorization|content-type|accept)$/i.test(x.name)).map((x) => ({ key: str(x.name, 100), value: ex(x), enabled: x.required === true })),
      });
      Object.assign(req.auth, authOf(op));
      let schema = null; let ctype = '';
      const bodyParam = params.find((x) => x.in === 'body');
      if (bodyParam) { schema = bodyParam.schema; ctype = 'application/json'; } else if (isObj(op.requestBody)) {
        const content = resolveRef(doc, op.requestBody).content;
        if (isObj(content)) { ctype = Object.keys(content).find((k) => /json/i.test(k)) || Object.keys(content)[0] || ''; const c = content[ctype] || {}; schema = c.example !== undefined ? { example: c.example } : c.schema; }
      }
      if (schema && /json/i.test(ctype)) req.body = { type: 'json', text: JSON.stringify(sample(doc, schema), null, 2), form: [] };
      else if (schema && /x-www-form-urlencoded|multipart/i.test(ctype)) { const s = resolveRef(doc, schema); req.body = { type: 'form', text: '', form: Object.keys((isObj(s) && s.properties) || {}).slice(0, 40).filter((k) => !SAFE_KEYS.has(k)).map((k) => ({ key: k, value: '', enabled: true })) }; }
      endpoints.push(req);
    }
  }
  if (!endpoints.length) throw new Error('The description has no operations.');
  return { kind: 'openapi', title: str(isObj(doc.info) ? doc.info.title : '', 200) || 'API', baseUrl, endpoints };
}

// -- Postman collection v2.1 ------------------------------------------------------------------------------------------------------------
function importPostman(doc) {
  if (!isObj(doc) || !Array.isArray(doc.item) || !isObj(doc.info)) throw new Error('This is not a Postman collection.');
  const title = str(doc.info.name, 200) || 'Collection';
  const saved = [];
  const walk = (items, folder, depth) => {
    for (const it of items) {
      if (!isObj(it) || depth > 12 || saved.length >= MAX_ENDPOINTS) continue;
      if (Array.isArray(it.item)) { walk(it.item, folder ? `${folder} / ${str(it.name, 80)}` : str(it.name, 80), depth + 1); continue; }
      const r = it.request;
      if (!isObj(r)) continue;
      const u = isObj(r.url) ? r.url : { raw: str(r.url, 4000) };
      const raw = str(u.raw, 4000);
      const [base, qs = ''] = raw.split('?');
      const query = Array.isArray(u.query) ? u.query.filter(isObj).map((q) => ({ key: str(q.key, 200), value: str(q.value, 4000), enabled: q.disabled !== true })) : qs.split('&').filter(Boolean).map((kv) => { const i = kv.indexOf('='); return { key: i < 0 ? kv : kv.slice(0, i), value: i < 0 ? '' : kv.slice(i + 1), enabled: true }; });
      const req = blankRequest({ id: newId(), name: str(it.name, 200), method: METHODS.includes(String(r.method).toUpperCase()) ? String(r.method).toUpperCase() : 'GET', url: base.replace(/\/:([A-Za-z0-9_-]+)/g, '/{$1}'), collection: folder ? `${title} / ${folder}` : title, source: 'postman' });
      req.query = query.slice(0, 200);
      req.headers = (Array.isArray(r.header) ? r.header : []).filter(isObj).map((h) => ({ key: str(h.key, 200), value: str(h.value, 8000), enabled: h.disabled !== true }));
      req.pathParams = (Array.isArray(u.variable) ? u.variable : []).filter(isObj).map((v) => ({ key: str(v.key, 100), value: str(v.value, 1000), enabled: true }));
      const b = r.body;
      if (isObj(b) && b.mode === 'raw') req.body = { type: /json/i.test(str((b.options || {}).raw && b.options.raw.language)) || /^\s*[{[]/.test(str(b.raw)) ? 'json' : 'raw', text: str(b.raw, 2000000), form: [] };
      else if (isObj(b) && (b.mode === 'urlencoded' || b.mode === 'formdata')) req.body = { type: 'form', text: '', form: (Array.isArray(b[b.mode]) ? b[b.mode] : []).filter(isObj).map((f) => ({ key: str(f.key, 200), value: str(f.value, 4000), enabled: f.disabled !== true })) };
      const a = isObj(r.auth) ? r.auth : (isObj(doc.auth) ? doc.auth : null);
      if (a && ['bearer', 'basic', 'apikey'].includes(a.type)) {
        const get = (k) => { const e = (Array.isArray(a[a.type]) ? a[a.type] : []).find((x) => isObj(x) && x.key === k); return e ? str(e.value, 200) : ''; };
        req.auth.type = a.type;
        const val = get(a.type === 'bearer' ? 'token' : (a.type === 'basic' ? 'password' : 'value'));
        if (REF_ONLY.test(val)) req.auth.value = val; // only a {{variable}} reference is kept; a literal secret is never imported
        if (a.type === 'basic') req.auth.username = get('username');
        if (a.type === 'apikey') { req.auth.keyName = get('key'); req.auth.keyIn = get('in') === 'query' ? 'query' : 'header'; }
      }
      saved.push(req);
    }
  };
  walk(doc.item, '', 0);
  if (!saved.length) throw new Error('The collection has no requests.');
  const variables = (Array.isArray(doc.variable) ? doc.variable : []).filter((v) => isObj(v) && v.key).slice(0, 100).map((v) => ({ key: str(v.key, 64), value: str(v.value, 1000), secret: false }));
  return { kind: 'postman', title, saved, variables };
}

function toPostman(name, requests) {
  const item = requests.map((r) => ({
    name: r.name || `${r.method} ${r.url}`,
    request: { method: r.method, header: r.headers.filter((h) => h.key && !SENSITIVE.test(h.key)).map((h) => ({ key: h.key, value: h.value, disabled: h.enabled === false })),
      url: { raw: r.url + (r.query.length ? '?' + r.query.map((q) => `${q.key}=${q.value}`).join('&') : ''), query: r.query.map((q) => ({ key: q.key, value: q.value, disabled: q.enabled === false })) },
      ...(r.body.type === 'none' ? {} : { body: r.body.type === 'form' ? { mode: 'urlencoded', urlencoded: r.body.form.map((f) => ({ key: f.key, value: f.value, disabled: f.enabled === false })) } : { mode: 'raw', raw: r.body.text, options: { raw: { language: r.body.type === 'json' ? 'json' : 'text' } } } }),
      ...(r.auth.type === 'none' ? {} : { auth: { type: r.auth.type, [r.auth.type]: [{ key: r.auth.type === 'bearer' ? 'token' : (r.auth.type === 'basic' ? 'password' : 'value'), value: r.auth.value || '', type: 'string' }] } }) },
  }));
  return { info: { name: name || 'Jade API requests', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item };
}

// -- cURL -------------------------------------------------------------------------------------------------------------------------------
function shellWords(text) {
  const out = []; let cur = ''; let has = false; let q = '';
  const s = String(text).replace(/\\\r?\n/g, ' ').replace(/\^\r?\n/g, ' ');
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (q === "'") { if (c === "'") q = ''; else cur += c; continue; }
    if (q === '"') { if (c === '"') q = ''; else if (c === '\\' && /["\\$`]/.test(s[i + 1] || '')) { cur += s[i + 1]; i += 1; } else cur += c; continue; }
    if (c === "'" || c === '"') { q = c; has = true; } else if (c === '\\' && i + 1 < s.length) { cur += s[i + 1]; i += 1; has = true; } else if (/\s/.test(c)) { if (has || cur) out.push(cur); cur = ''; has = false; } else { cur += c; has = true; }
  }
  if (q) throw new Error('The cURL command has an unclosed quote.');
  if (has || cur) out.push(cur);
  return out;
}

/** Reads one cURL command. Returns { request, authValue } where authValue is a literal secret found in the command (never stored in the request). */
function parseCurl(text) {
  const w = shellWords(String(text || '').trim());
  if (!w.length || !/^curl(\.exe)?$/i.test(w[0])) throw new Error('This is not a cURL command (it must start with curl).');
  const req = blankRequest({ id: newId(), source: 'curl' });
  let method = ''; let url = ''; const data = []; let form = false; let get = false; let head = false; let user = '';
  const need = (i) => { if (i >= w.length) throw new Error(`The option ${w[i - 1]} needs a value.`); return w[i]; };
  for (let i = 1; i < w.length; i += 1) {
    const a = w[i];
    if (a === '-X' || a === '--request') { method = need(i += 1).toUpperCase(); } else if (/^-X./.test(a)) method = a.slice(2).toUpperCase();
    else if (a === '-H' || a === '--header') { const h = need(i += 1); const k = h.indexOf(':'); if (k > 0) req.headers.push({ key: h.slice(0, k).trim(), value: h.slice(k + 1).trim(), enabled: true }); } else if (a === '-d' || a === '--data' || a === '--data-raw' || a === '--data-binary' || a === '--data-ascii' || a === '--data-urlencode') data.push(need(i += 1));
    else if (a === '-F' || a === '--form') { form = true; const f = need(i += 1); const k = f.indexOf('='); req.body.form.push({ key: k < 0 ? f : f.slice(0, k), value: k < 0 ? '' : f.slice(k + 1), enabled: true }); } else if (a === '-u' || a === '--user') user = need(i += 1);
    else if (a === '-b' || a === '--cookie') req.headers.push({ key: 'Cookie', value: need(i += 1), enabled: true });
    else if (a === '-A' || a === '--user-agent') req.headers.push({ key: 'User-Agent', value: need(i += 1), enabled: true });
    else if (a === '-G' || a === '--get') get = true;
    else if (a === '-I' || a === '--head') head = true;
    else if (a === '--url') url = need(i += 1);
    else if (['-o', '--output', '-m', '--max-time', '--connect-timeout', '-w', '--write-out', '-e', '--referer', '--proxy', '-x', '--cacert', '--cert', '--key'].includes(a)) i += 1;
    else if (a.startsWith('-')) continue;
    else if (!url) url = a;
  }
  if (!/^https?:\/\//i.test(url) && !/^\{\{/.test(url)) url = url ? (/^[\w.-]+(:\d+)?(\/|$)/.test(url) ? 'http://' + url : url) : '';
  if (!url) throw new Error('The cURL command has no URL.');
  const q = url.indexOf('?'); const h = url.indexOf('#');
  if (q >= 0 && (h < 0 || q < h)) {
    const qs = url.slice(q + 1, h < 0 ? undefined : h);
    req.query = qs.split('&').filter(Boolean).map((kv) => { const i = kv.indexOf('='); let k = kv; let v = ''; if (i >= 0) { k = kv.slice(0, i); v = kv.slice(i + 1); } try { return { key: decodeURIComponent(k), value: decodeURIComponent(v), enabled: true }; } catch { return { key: k, value: v, enabled: true }; } });
    url = url.slice(0, q) + (h < 0 ? '' : url.slice(h));
  }
  req.url = url;
  const ct = (req.headers.find((x) => /^content-type$/i.test(x.key)) || {}).value || '';
  const joined = data.join('&');
  if (get && data.length) { req.query.push(...joined.split('&').filter(Boolean).map((kv) => { const i = kv.indexOf('='); return { key: i < 0 ? kv : kv.slice(0, i), value: i < 0 ? '' : kv.slice(i + 1), enabled: true }; })); } else if (data.length) {
    if (/json/i.test(ct) || /^\s*[{[]/.test(joined)) { let text = joined; try { text = JSON.stringify(JSON.parse(joined), null, 2); } catch { /* keep the text as typed */ } req.body = { type: 'json', text, form: [] }; } else if (/x-www-form-urlencoded/i.test(ct) || !ct) { req.body = { type: 'form', text: '', form: joined.split('&').filter(Boolean).map((kv) => { const i = kv.indexOf('='); const k = i < 0 ? kv : kv.slice(0, i); const v = i < 0 ? '' : kv.slice(i + 1); try { return { key: decodeURIComponent(k.replace(/\+/g, ' ')), value: decodeURIComponent(v.replace(/\+/g, ' ')), enabled: true }; } catch { return { key: k, value: v, enabled: true }; } }) }; } else req.body = { type: 'raw', text: joined, form: [] };
  } else if (form) req.body.type = 'form';
  req.method = head ? 'HEAD' : (METHODS.includes(method) ? method : (get ? 'GET' : (data.length || form ? 'POST' : 'GET')));
  if (req.body.type === 'form' && !req.body.form.length) req.body.type = 'none';
  // credentials found in the command: the type is kept, the value goes back to the caller and never into the request
  let authValue = '';
  const ai = req.headers.findIndex((x) => /^authorization$/i.test(x.key));
  if (user) { const k = user.indexOf(':'); req.auth.type = 'basic'; req.auth.username = k < 0 ? user : user.slice(0, k); authValue = k < 0 ? '' : user.slice(k + 1); } else if (ai >= 0) {
    const m = /^(bearer|basic)\s+(.+)$/i.exec(req.headers[ai].value);
    if (m && m[1].toLowerCase() === 'bearer') { req.auth.type = 'bearer'; authValue = m[2]; req.headers.splice(ai, 1); } else if (m) { const dec = Buffer.from(m[2], 'base64').toString('utf8'); const k = dec.indexOf(':'); req.auth.type = 'basic'; req.auth.username = k < 0 ? dec : dec.slice(0, k); authValue = k < 0 ? '' : dec.slice(k + 1); req.headers.splice(ai, 1); }
  }
  if (REF_ONLY.test(authValue)) { req.auth.value = authValue; authValue = ''; }
  req.name = `${req.method} ${req.url.replace(/^https?:\/\/[^/]+/i, '') || '/'}`.slice(0, 120);
  return { request: normRequest(req), authValue: authValue.slice(0, 4000) };
}

const sq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
/** cURL for a request. Variables with known plain values are filled in; secrets and auth values stay as placeholders. */
function toCurl(req, vars) {
  const plain = vars || {};
  const sub = (t) => substitute(t, plain).text;
  const r = { ...req, url: sub(req.url), query: req.query.map((q) => ({ ...q, key: sub(q.key), value: sub(q.value) })), pathParams: req.pathParams.map((p) => ({ ...p, value: sub(p.value) })) };
  const url = buildUrl(r, {}, req.auth.type === 'apikey' && req.auth.keyIn === 'query' && req.auth.keyName ? `${enc(req.auth.keyName)}=%3Cvalue%3E` : '').url;
  const parts = ['curl'];
  if (req.method !== 'GET') parts.push('-X', req.method);
  parts.push(sq(url));
  for (const h of req.headers.filter((x) => x.enabled !== false && x.key)) parts.push('-H', sq(`${h.key}: ${SENSITIVE.test(h.key) && !REF_ONLY.test(h.value.trim()) ? '<value>' : sub(h.value)}`));
  if (req.auth.type === 'bearer') parts.push('-H', sq('Authorization: Bearer <token>'));
  if (req.auth.type === 'basic') parts.push('-u', sq(`${sub(req.auth.username) || '<user>'}:<password>`));
  if (req.auth.type === 'apikey' && req.auth.keyIn === 'header' && req.auth.keyName) parts.push('-H', sq(`${req.auth.keyName}: <value>`));
  if (req.body.type === 'json') { if (!req.headers.some((h) => /^content-type$/i.test(h.key))) parts.push('-H', sq('Content-Type: application/json')); parts.push('--data-raw', sq(sub(req.body.text))); } else if (req.body.type === 'raw') parts.push('--data-raw', sq(sub(req.body.text)));
  else if (req.body.type === 'form') for (const f of req.body.form.filter((x) => x.enabled !== false && x.key)) parts.push('--data-urlencode', sq(`${sub(f.key)}=${sub(f.value)}`));
  return parts.join(' ');
}

/** Picks the right importer from text. Returns the importer's result. */
function importText(text, source) {
  const t = String(text || '').trim();
  if (/^curl(\.exe)?\s/i.test(t)) return { kind: 'curl', ...parseCurl(t) };
  const doc = parseDoc(t);
  if (isObj(doc) && (doc.openapi || doc.swagger)) return importOpenAPI(doc, source);
  if (isObj(doc) && isObj(doc.info) && Array.isArray(doc.item)) return importPostman(doc);
  throw new Error('Jade could not tell what this is. Paste an OpenAPI or Swagger file, a Postman collection (v2.1) or a cURL command.');
}

// -- redaction --------------------------------------------------------------------------------------------------------------------------
/** Hides every known secret value and every credential-looking header or token in a text. */
function scrubText(text, secretValues) {
  let s = String(text == null ? '' : text);
  for (const v of (secretValues || []).filter((x) => typeof x === 'string' && x.length >= 4).sort((a, b) => b.length - a.length)) s = s.split(v).join(REDACTED);
  return redact(s).replace(/(\bauthorization["']?\s*[:=]\s*["']?)(basic|bearer)?\s*[^\s"',;]{6,}/gi, `$1${REDACTED}`);
}
const headerLines = (list, secretValues) => list.map(([k, v]) => `${k}: ${SENSITIVE.test(k) ? REDACTED : scrubText(v, secretValues)}`).join('\n');

/** The text "Ask Jade" and "Generate test" send to the chat: secrets are gone before it leaves this process. */
function askText({ mode, request, resolved, response, secretValues, testHint }) {
  const cut = (t, n) => (t.length > n ? t.slice(0, n) + `\n... (${t.length - n} more characters not shown)` : t);
  const lines = [];
  if (mode === 'test') lines.push(`Write an automated test for this endpoint in this repository's own test framework${testHint ? ` (${testHint})` : ''}. Follow the style of the tests that already exist, and put the file next to them. Cover the status code and the main fields of the response. Do not put real credentials in the test.`);
  else lines.push('Look at this HTTP request and response from the API I am working on. Tell me what you see, whether it is correct, and what to check in the code if it is not.');
  lines.push('', '```http', `${request.method} ${scrubText(resolved.url, secretValues)}`);
  const hs = resolved.headers.map(([k, v]) => [k, v]);
  if (hs.length) lines.push(headerLines(hs, secretValues));
  if (resolved.body) lines.push('', cut(scrubText(resolved.body, secretValues), 6000));
  lines.push('```');
  if (response && !response.error) {
    lines.push('', `Response: ${response.status} ${response.statusText || ''} in ${response.ms} ms, ${response.size} bytes${response.truncated ? ' (cut at the size limit)' : ''}`, '', '```http', headerLines(response.headers || [], secretValues));
    if (response.body) lines.push('', cut(scrubText(response.body, secretValues), 8000));
    lines.push('```');
  } else if (response && response.error) lines.push('', `The request failed: ${scrubText(response.error, secretValues)}`);
  return lines.join('\n');
}

module.exports = { METHODS, SENSITIVE, REF_ONLY, newId, blankRequest, normRequest, varsIn, substitute, buildUrl, resolveRef, sample, parseDoc, importOpenAPI, importPostman, toPostman, parseCurl, toCurl, importText, scrubText, askText };
