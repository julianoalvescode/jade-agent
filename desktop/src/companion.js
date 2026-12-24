'use strict';
// Mobile companion (main process): a small web page for a phone on the same Wi-Fi, no app store. OFF by default.
//  - Binds to ONE private IPv4 address of this computer that the user picks (never 0.0.0.0) on a random port, over HTTPS with a
//    self-signed certificate made by node:crypto. The phone shows a certificate warning once; the QR code carries the address.
//  - Pairing: the QR code holds a one-time token (5 minutes) in the URL fragment, so it never reaches a server log. The phone trades
//    it for its own token in an HttpOnly cookie. Paired phones stay until they are revoked on the Remote page; unused pairing codes die when the server stops.
//  - The page can list sessions and workspaces, answer approvals, send a message to the open chat and read the latest answer.
//    Nothing else: no files, no commands, no settings, no yolo.
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { selfSigned } = require('./lib/selfcert');
const { createAuth, isPrivateAddress, lanAddresses } = require('./lib/companionauth');
const qr = require('./lib/qr');
const { redact, scrub } = require('./lib/redact');

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const FILES = { '/': ['index.html', 'text/html; charset=utf-8'], '/companion.js': ['companion.js', 'text/javascript; charset=utf-8'], '/companion.css': ['companion.css', 'text/css; charset=utf-8'] };
const MAX_BODY = 8 * 1024;
const MAX_TEXT = 4000;
const MAX_PENDING = 10;
const PENDING_TTL_MS = 15 * 60000;
const COOKIE = 'jc';

function headers(extra) {
  return { 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store', 'x-frame-options': 'DENY',
    'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin', 'permissions-policy': 'camera=(), microphone=(), geolocation=()', ...extra };
}
const json = (res, status, body, extra) => { res.writeHead(status, headers({ 'content-type': 'application/json; charset=utf-8', ...extra })); res.end(JSON.stringify(body)); };
const cookieOf = (req) => { const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{20,100})`).exec(req.headers.cookie || ''); return m ? m[1] : ''; };

function readBody(req) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', (c) => { n += c.length; if (n > MAX_BODY) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { const o = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); resolve(o && typeof o === 'object' && !Array.isArray(o) ? o : {}); } catch { reject(Object.assign(new Error('bad json'), { status: 400 })); } });
    req.on('error', reject);
  });
}

/**
 * deps: { handle, send, readSettings, writeSettings, call(type, payload, ms), validate: { send(p), approve(p) }, rendererDir, interfaces?, now?, listen? }
 */
function register(deps) {
  const { handle, send, readSettings, writeSettings, call } = deps;
  const now = deps.now || Date.now;
  const interfaces = deps.interfaces || (() => os.networkInterfaces());
  const dir = path.join(deps.rendererDir, 'companion');
  const stored = () => { const c = readSettings().companion; return c && typeof c === 'object' ? c : {}; };
  const auth = createAuth({
    read: () => (Array.isArray(stored().devices) ? stored().devices : []),
    write: (devices) => writeSettings({ companion: { ...stored(), devices } }),
    now,
  });

  const live = { server: null, host: '', port: 0, fingerprint: '', pairing: null, sessions: [], approvals: new Map(), latest: null, error: '' };

  // -- what the phone may see ---------------------------------------------------------------------------------
  function feed(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.event === 'approval_request' && Number.isInteger(ev.approval_id)) {
      live.approvals.set(ev.approval_id, { id: ev.approval_id, prompt: redact(String(ev.prompt || '')).slice(0, 600), choices: Array.isArray(ev.choices) ? ev.choices.filter((c) => c === 'y' || c === 'n') : ['y', 'n'], at: now() });
      while (live.approvals.size > MAX_PENDING) live.approvals.delete(live.approvals.keys().next().value);
    } else if (ev.event === 'done') {
      live.approvals.clear();
      live.latest = { text: redact(String(ev.text || ev.detail || '')).slice(0, 4000), status: String(ev.status || 'done').slice(0, 20), at: now() };
    } else if (ev.event === 'history' && Array.isArray(ev.sessions)) {
      live.sessions = ev.sessions.slice(0, 20).map((s) => ({ id: String(s.id || '').slice(0, 40), title: String(s.title || '').slice(0, 80), status: String(s.status || '').slice(0, 20), project: String(s.project || '').slice(0, 60), live: s.live === true }));
    }
  }

  async function snapshot() {
    if (live.demo) return live.demo; // the evidence tour shows fixed sample data
    for (const [id, a] of live.approvals) if (now() - a.at > PENDING_TTL_MS) live.approvals.delete(id);
    call('history', {}, 15000).catch(() => {}); // the answer arrives as an event and refreshes the next poll
    let workspaces = [];
    try { workspaces = ((await call('workspace_list', {}, 15000)).workspaces || []).slice(0, 20).map((w) => ({ id: String(w.id || ''), name: String(w.name || '').slice(0, 60), branch: String(w.branch || '').slice(0, 80), status: String(w.status || (w.changed ? 'changed' : 'clean')).slice(0, 20) })); } catch { /* the page shows an empty list */ }
    return scrub({
      sessions: live.sessions, workspaces, approvals: [...live.approvals.values()].map(({ id, prompt, choices }) => ({ id, prompt, choices })),
      latest: live.latest, session: { live: live.sessions.some((s) => s.live) },
    });
  }

  // -- the server ---------------------------------------------------------------------------------------------------
  function origin() { return `https://${live.host}:${live.port}`; }

  async function onRequest(req, res) {
    try {
      const addr = req.socket.remoteAddress || '';
      if (!isPrivateAddress(addr)) return json(res, 403, { error: 'Local network only.' });
      const url = new URL(req.url, 'https://placeholder.invalid');
      const hostOk = req.headers.host === `${live.host}:${live.port}` || req.headers.host === `localhost:${live.port}`;
      if (!hostOk) return json(res, 400, { error: 'Unknown host.' });
      if (req.method === 'GET' && FILES[url.pathname]) {
        const [file, type] = FILES[url.pathname];
        res.writeHead(200, headers({ 'content-type': type }));
        return res.end(fs.readFileSync(path.join(dir, file)));
      }
      if (!url.pathname.startsWith('/api/')) return json(res, 404, { error: 'Not found.' });
      if (req.method === 'POST') {
        if (req.headers['x-jade-companion'] !== '1') return json(res, 403, { error: 'Missing header.' });
        if (req.headers.origin && req.headers.origin !== origin() && req.headers.origin !== `https://localhost:${live.port}`) return json(res, 403, { error: 'Wrong origin.' });
      }
      if (req.method === 'POST' && url.pathname === '/api/pair') {
        const b = await readBody(req);
        const r = auth.redeem(b.token, b.name, addr);
        if (r.error) return json(res, r.status, { error: r.error });
        send('jade:event', { event: 'companion_update', companion: view() });
        return json(res, 200, { ok: true }, { 'set-cookie': `${COOKIE}=${r.token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${60 * 60 * 24 * 30}` });
      }
      const dev = auth.verify(cookieOf(req));
      if (!dev) return json(res, 401, { error: 'Not paired.' });
      if (!auth.allow(dev.id)) return json(res, 429, { error: 'Slow down.' });
      if (req.method === 'GET' && url.pathname === '/api/state') return json(res, 200, await snapshot());
      if (req.method === 'POST' && url.pathname === '/api/send') {
        const b = await readBody(req);
        const p = deps.validate.send({ text: b.text });
        if (p.text.length > MAX_TEXT) return json(res, 400, { error: 'Too long.' });
        await call('send', { text: p.text, team: false }, 30000);
        return json(res, 200, { ok: true });
      }
      if (req.method === 'POST' && url.pathname === '/api/approve') {
        const b = await readBody(req);
        if (b.answer !== 'y' && b.answer !== 'n') return json(res, 400, { error: 'Answer must be y or n.' });
        const p = deps.validate.approve({ approvalId: b.approvalId, answer: b.answer });
        if (!live.approvals.has(p.approval_id)) return json(res, 404, { error: 'That request is no longer open.' });
        await call('approve', p, 15000);
        live.approvals.delete(p.approval_id);
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: 'Not found.' });
    } catch (e) {
      const bad = e.status || (e.constructor.name === 'ValidationError' ? 400 : 500);
      return json(res, bad, { error: e.status ? e.message : redact(String(e.message || e)).slice(0, 200) });
    }
  }

  async function start(hostChoice) {
    if (live.server) return view();
    const host = String(hostChoice || '');
    const allowed = lanAddresses(interfaces()).map((a) => a.address);
    if (!allowed.includes(host)) throw new Error('Pick one of the network addresses listed for this computer.');
    const { key, cert } = selfSigned(host);
    const server = https.createServer({ key, cert, minVersion: 'TLSv1.2' }, (rq, rs) => { onRequest(rq, rs); });
    server.headersTimeout = 15000; server.requestTimeout = 30000; server.keepAliveTimeout = 5000;
    server.maxHeadersCount = 40;
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, host, resolve); });
    live.server = server; live.host = host; live.port = server.address().port; live.error = '';
    live.fingerprint = new (require('node:crypto').X509Certificate)(cert).fingerprint256;
    writeSettings({ companion: { ...stored(), host } });
    server.on('error', (e) => { live.error = redact(String(e.message || e)); });
    changed();
    return view();
  }

  async function stop() {
    const s = live.server;
    live.server = null; live.pairing = null; auth.dropPairings();
    if (s) { await new Promise((resolve) => { s.close(() => resolve()); if (s.closeAllConnections) s.closeAllConnections(); }); }
    changed();
    return view();
  }

  function newPairing() {
    if (!live.server) throw new Error('Turn the companion on first.');
    const p = auth.newPairing();
    const url = `${origin()}/#${p.token}`;
    live.pairing = { url, expiresAt: p.expiresAt };
    changed();
    return live.pairing;
  }

  function view() {
    const p = live.pairing && live.pairing.expiresAt > now() ? live.pairing : null;
    return {
      running: !!live.server, host: live.server ? live.host : (stored().host || ''), port: live.port, fingerprint: live.fingerprint, error: live.error,
      addresses: lanAddresses(interfaces()).map((a) => ({ address: a.address, name: a.name, loopback: a.loopback })),
      devices: auth.list(), pending: live.approvals.size,
      pairing: p ? { url: p.url, expiresAt: p.expiresAt, qr: qrOf(p.url) } : null,
    };
  }
  function qrOf(text) { const m = qr.encode(text); return { size: m.length, path: qr.toPath(m) }; }
  const changed = () => send('jade:event', { event: 'companion_update', companion: view() });

  handle('jade:companionState', async () => view());
  handle('jade:companionStart', async (p) => start(p && p.host));
  handle('jade:companionStop', async () => stop());
  handle('jade:companionPair', async () => { newPairing(); return view(); });
  handle('jade:companionRevoke', async (p) => {
    if (!p || typeof p.id !== 'string' || !/^[0-9a-f]{12}$/.test(p.id)) throw new Error('invalid request: id is required');
    auth.revoke(p.id); changed(); return view();
  });
  handle('jade:companionRevokeAll', async () => { auth.revokeAll(); changed(); return view(); });

  return { demo: (s) => { live.demo = s; }, feed, start, stop, newPairing, view, auth, state: () => live, snapshot, shutdown: stop };
}

module.exports = { register, CSP, headers };
