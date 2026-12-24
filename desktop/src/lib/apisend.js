'use strict';
// Sends one HTTP request from the main process: variables resolved, auth applied, timeout, cancel, a size cap on the answer,
// redirects on or off and a TLS-verify switch. Nothing here logs a header or a body.
const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');
const { buildUrl, substitute, REF_ONLY } = require('./apiformat');

const LIMITS = { timeoutMs: [1000, 300000], maxBytes: [1024, 50 * 1024 * 1024] };
const DEFAULTS = { timeoutMs: 30000, maxBytes: 5 * 1024 * 1024, followRedirects: true, verifyTls: true };
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/;
const TEXTUAL = /^(text\/|application\/(json|xml|javascript|x-www-form-urlencoded|yaml|x-yaml|graphql|problem\+json|.*\+(json|xml)))|image\/svg\+xml/i;

class SendError extends Error {}
const clamp = (v, [lo, hi], d) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);
function options(o) {
  const x = o && typeof o === 'object' ? o : {};
  return { timeoutMs: clamp(x.timeoutMs, LIMITS.timeoutMs, DEFAULTS.timeoutMs), maxBytes: clamp(x.maxBytes, LIMITS.maxBytes, DEFAULTS.maxBytes), followRedirects: x.followRedirects !== false, verifyTls: x.verifyTls !== false };
}

/** The request as it goes on the wire. `secrets` are the values to hide later. Throws SendError for what can be fixed by the user. */
function prepare(req, vars, authValue) {
  const missing = new Set();
  const sub = (t) => { const r = substitute(t, vars); r.missing.forEach((m) => missing.add(m)); return r.text; };
  let auth = '';
  if (req.auth.type !== 'none') auth = typeof authValue === 'string' && authValue !== '' ? sub(authValue) : (req.auth.value ? sub(req.auth.value) : '');
  const keyName = sub(req.auth.keyName);
  const extra = req.auth.type === 'apikey' && req.auth.keyIn === 'query' && keyName && auth ? `${encodeURIComponent(keyName)}=${encodeURIComponent(auth)}` : '';
  const built = buildUrl(req, vars, extra);
  built.missing.forEach((m) => missing.add(m));
  if (missing.size) throw new SendError(`Define these variables first: ${[...missing].join(', ')}. Open Environments and add them.`);
  if (built.unfilled.length) throw new SendError(`Fill the path parameter${built.unfilled.length > 1 ? 's' : ''}: ${built.unfilled.join(', ')}.`);
  let u;
  try { u = new URL(built.url); } catch { throw new SendError('The URL is not valid. Start it with http:// or https://, or with a variable such as {{baseUrl}}.'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new SendError('Only http:// and https:// URLs can be sent.');
  const headers = [];
  for (const h of req.headers.filter((x) => x.enabled !== false && x.key)) {
    const k = sub(h.key).trim(); const val = sub(h.value);
    if (!HEADER_NAME.test(k) || /[\r\n\u0000]/.test(val)) throw new SendError(`The header "${k.slice(0, 40)}" is not valid.`);
    headers.push([k, val]);
  }
  const has = (n) => headers.some(([k]) => k.toLowerCase() === n);
  if (req.auth.type === 'bearer' && auth) headers.push(['Authorization', `Bearer ${auth}`]);
  else if (req.auth.type === 'basic' && (auth || req.auth.username)) headers.push(['Authorization', 'Basic ' + Buffer.from(`${sub(req.auth.username)}:${auth}`).toString('base64')]);
  else if (req.auth.type === 'apikey' && req.auth.keyIn === 'header' && keyName && auth) headers.push([keyName, auth]);
  let body = null;
  if (req.body.type === 'json') { body = sub(req.body.text); if (!has('content-type')) headers.push(['Content-Type', 'application/json']); } else if (req.body.type === 'raw') body = sub(req.body.text);
  else if (req.body.type === 'form') { body = req.body.form.filter((f) => f.enabled !== false && f.key).map((f) => `${encodeURIComponent(sub(f.key))}=${encodeURIComponent(sub(f.value))}`).join('&'); if (!has('content-type')) headers.push(['Content-Type', 'application/x-www-form-urlencoded']); }
  if (missing.size) throw new SendError(`Define these variables first: ${[...missing].join(', ')}. Open Environments and add them.`);
  if (!has('user-agent')) headers.push(['User-Agent', 'Jade-API-Client']);
  if (!has('accept-encoding')) headers.push(['Accept-Encoding', 'identity']);
  return { method: req.method, url: u.toString(), headers, body, auth };
}

const isText = (type, buf) => (type ? TEXTUAL.test(type) : !buf.subarray(0, 512).includes(0));

/** Sends the prepared request. Resolves with the answer or { error }; never rejects. `signal` cancels it. */
function send(spec, opts, signal) {
  const o = options(opts);
  const started = Date.now();
  const redirects = [];
  return new Promise((resolve) => {
    let settled = false; let req = null; let timer = null;
    const finish = (r) => { if (settled) return; settled = true; clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); resolve({ ms: Date.now() - started, redirects, ...r }); };
    const onAbort = () => { if (req) req.destroy(); finish({ error: 'Cancelled.', cancelled: true }); };
    if (signal) { if (signal.aborted) { finish({ error: 'Cancelled.', cancelled: true }); return; } signal.addEventListener('abort', onAbort); }
    timer = setTimeout(() => { if (req) req.destroy(); finish({ error: `No answer after ${Math.round(o.timeoutMs / 1000)} s. Raise the timeout in the request options if the endpoint is slow.`, timeout: true }); }, o.timeoutMs);

    const go = (url, method, headers, body, hops) => {
      let u;
      try { u = new URL(url); } catch { finish({ error: 'The redirect target is not a valid URL.' }); return; }
      if (method === 'GET' || method === 'HEAD') body = null; // a body on GET or HEAD is not sent
      const lib = u.protocol === 'https:' ? https : http;
      const h = {};
      for (const [k, v] of headers) h[k] = h[k] === undefined ? v : `${h[k]}, ${v}`;
      if (body !== null && h['content-length'] === undefined && h['Content-Length'] === undefined) h['Content-Length'] = String(Buffer.byteLength(body));
      req = lib.request(u, { method, headers: h, agent: false, ...(u.protocol === 'https:' ? { rejectUnauthorized: o.verifyTls } : {}) }, (res) => {
        const code = res.statusCode || 0;
        const loc = res.headers.location;
        if (o.followRedirects && loc && [301, 302, 303, 307, 308].includes(code)) {
          res.resume();
          if (hops >= 10) { finish({ error: 'Too many redirects (more than 10).' }); return; }
          let next;
          try { next = new URL(loc, u); } catch { finish({ error: 'The redirect target is not a valid URL.' }); return; }
          if (next.protocol !== 'http:' && next.protocol !== 'https:') { finish({ error: 'A redirect pointed to a URL that is not http or https.' }); return; }
          redirects.push(`${code} ${next.origin}${next.pathname}`);
          const toGet = code === 303 || ((code === 301 || code === 302) && method !== 'GET' && method !== 'HEAD');
          const cross = next.origin !== u.origin;
          const keep = headers.filter(([k]) => !(cross && /^(authorization|cookie|proxy-authorization)$/i.test(k)) && !(toGet && /^content-(type|length)$/i.test(k)));
          go(next.toString(), toGet ? 'GET' : method, keep, toGet ? null : body, hops + 1);
          return;
        }
        const chunks = []; let size = 0; let truncated = false;
        res.on('data', (c) => {
          if (truncated) return;
          const room = o.maxBytes - size;
          if (c.length > room) { chunks.push(c.subarray(0, Math.max(0, room))); size += Math.max(0, room); truncated = true; res.destroy(); finish(done()); return; }
          chunks.push(c); size += c.length;
        });
        res.on('end', () => finish(done()));
        res.on('error', (e) => { if (!truncated) finish({ error: e.message }); });
        res.on('close', () => { if (!settled) finish(done()); });
        function done() {
          let buf = Buffer.concat(chunks);
          const enc = String(res.headers['content-encoding'] || '').toLowerCase();
          if (!truncated && enc && enc !== 'identity') {
            try { buf = enc.includes('br') ? zlib.brotliDecompressSync(buf, { maxOutputLength: o.maxBytes }) : zlib.unzipSync(buf, { maxOutputLength: o.maxBytes }); } catch { /* shown as bytes below */ }
          }
          const type = String(res.headers['content-type'] || '');
          const text = isText(type, buf);
          const list = [];
          for (let i = 0; i < res.rawHeaders.length; i += 2) list.push([res.rawHeaders[i], res.rawHeaders[i + 1]]);
          return { status: code, statusText: res.statusMessage || '', headers: list.slice(0, 200), body: text ? buf.toString('utf8') : '', binary: !text, contentType: type, size, truncated, url: u.toString() };
        }
      });
      req.on('error', (e) => { if (!settled) finish({ error: explain(e) }); });
      if (body !== null && method !== 'GET' && method !== 'HEAD') req.write(body);
      req.end();
    };
    go(spec.url, spec.method, spec.headers, spec.body, 0);
  });
}

function explain(e) {
  const c = e && e.code;
  if (c === 'ECONNREFUSED') return 'Connection refused: nothing is listening at that address. Is the back end running?';
  if (c === 'ENOTFOUND') return 'The host name was not found. Check the URL and your network.';
  if (c === 'ECONNRESET') return 'The server closed the connection.';
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/.test(String(c))) return 'The TLS certificate could not be verified. Turn off "Verify TLS" for this request only if you trust the server.';
  return String((e && e.message) || e || 'The request failed.');
}

module.exports = { SendError, prepare, send, options, DEFAULTS, REF_ONLY };
