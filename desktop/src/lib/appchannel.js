'use strict';
// The local channel `jade app ...` uses to drive the running desktop app. No Electron here, so it is unit tested.
//
//   * A plain HTTP server on 127.0.0.1 only, an ephemeral port, one route: POST /v1/action.
//   * A random token per run (32 bytes) in <config dir>/app-channel.json, mode 0600 where the OS has modes.
//     The file is removed on quit. Without the file, nothing can talk to the app.
//   * Every request needs `Authorization: Bearer <token>`, a Host of 127.0.0.1:<port> (blocks DNS rebinding) and no Origin header
//     (a web page cannot add the token, and browsers always send Origin on a cross-site POST).
//   * The body is validated by the same validators as the UI (anyagents.appAction); handlers get clean data only.
//   * Ten bad tokens in a row lock the channel for 30 seconds.
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { ValidationError } = require('./validate');
const { appAction } = require('./anyagents');

const MAX_BODY = 300000;
const LOCK_AFTER = 10;
const LOCK_MS = 30000;
const FILE = 'app-channel.json';

/** The same folder the engine uses (cli/jade_cli/config.py config_dir). */
function configDir(env = process.env, platform = process.platform) {
  if (env.JADE_CONFIG_DIR) return env.JADE_CONFIG_DIR;
  if (platform === 'win32') return path.join(env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'jade');
  return path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'jade');
}

const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();
const sameToken = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));

function createChannel({ dir, handlers, version = '', now = Date.now }) {
  let server = null;
  let token = '';
  let port = 0;
  let failures = 0;
  let lockedUntil = 0;
  const file = () => path.join(dir, FILE);

  function reply(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' });
    res.end(body);
  }

  async function onRequest(req, res) {
    if (req.headers.host !== `127.0.0.1:${port}`) return reply(res, 403, { ok: false, error: 'bad host' });
    if (req.headers.origin !== undefined) return reply(res, 403, { ok: false, error: 'browsers are not allowed' });
    if (now() < lockedUntil) return reply(res, 429, { ok: false, error: 'too many bad tokens; wait 30 seconds' });
    const m = /^Bearer (.{1,200})$/.exec(String(req.headers.authorization || ''));
    if (!m || !sameToken(m[1], token)) {
      failures += 1;
      if (failures >= LOCK_AFTER) { lockedUntil = now() + LOCK_MS; failures = 0; }
      return reply(res, 401, { ok: false, error: 'unauthorized' });
    }
    failures = 0;
    if (req.url !== '/v1/action') return reply(res, 404, { ok: false, error: 'not found' });
    if (req.method !== 'POST') return reply(res, 405, { ok: false, error: 'POST only' });
    if (!/^application\/json(;|$)/i.test(String(req.headers['content-type'] || ''))) return reply(res, 415, { ok: false, error: 'send application/json' });
    let size = 0;
    const chunks = [];
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) { req.destroy(); return undefined; }
      chunks.push(c);
    }
    let action;
    try {
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new ValidationError('body is not JSON'); }
      action = appAction(body);
    } catch (e) {
      return reply(res, 400, { ok: false, error: `invalid request: ${e.message}` });
    }
    try {
      const { action: name, ...params } = action;
      const value = await handlers[name](params);
      return reply(res, 200, { ok: true, value: value === undefined ? null : value });
    } catch (e) {
      return reply(res, 409, { ok: false, error: String((e && e.message) || e).slice(0, 500) });
    }
  }

  return {
    file,
    port: () => port,
    async start() {
      token = crypto.randomBytes(32).toString('hex');
      server = http.createServer((req, res) => { onRequest(req, res).catch(() => { try { reply(res, 500, { ok: false, error: 'internal error' }); } catch { /* socket gone */ } }); });
      server.maxHeadersCount = 40;
      server.requestTimeout = 15000;
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
      port = server.address().port;
      fs.mkdirSync(dir, { recursive: true });
      const tmp = file() + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, host: '127.0.0.1', port, token, pid: process.pid, app: version, started: new Date(now()).toISOString() }), { mode: 0o600 });
      fs.renameSync(tmp, file());
      return { port, file: file() };
    },
    async stop() {
      const s = server;
      server = null;
      try {
        const cur = JSON.parse(fs.readFileSync(file(), 'utf8'));
        if (cur.token === token) fs.unlinkSync(file()); // a newer run owns the file now: leave it
      } catch { /* already gone */ }
      token = '';
      if (s) await new Promise((resolve) => { s.close(() => resolve()); if (s.closeAllConnections) s.closeAllConnections(); });
    },
  };
}

module.exports = { createChannel, configDir, FILE, MAX_BODY, LOCK_AFTER, LOCK_MS };
