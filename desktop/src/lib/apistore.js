'use strict';
// One JSON file per project under Jade's own data folder (never inside the repository): imported endpoints, saved requests,
// environments (plain values only), history and the send options. Secret values are not here; they live in the encrypted store.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { normRequest, SENSITIVE, REF_ONLY } = require('./apiformat');
const { redact } = require('./redact');

const LIMITS = { endpoints: 5000, saved: 1000, history: 100, envs: 20 };
const PREFS = { timeoutMs: 30000, maxMb: 5, followRedirects: true, verifyTls: true };

const rootKey = (root) => crypto.createHash('sha1').update(path.resolve(String(root)).toLowerCase()).digest('hex').slice(0, 16);

function blank(root) {
  return { version: 1, root: String(root), endpoints: [], saved: [], envs: [], activeEnv: '', history: [], prefs: { ...PREFS } };
}

function createStore(dataDir) {
  const dir = path.join(dataDir, 'api');
  const file = (root) => path.join(dir, `${rootKey(root)}.json`);
  function load(root) {
    const out = blank(root);
    let raw;
    try { raw = JSON.parse(fs.readFileSync(file(root), 'utf8')); } catch { return out; }
    if (!raw || typeof raw !== 'object') return out;
    out.endpoints = (Array.isArray(raw.endpoints) ? raw.endpoints : []).slice(0, LIMITS.endpoints).map(normRequest);
    out.saved = (Array.isArray(raw.saved) ? raw.saved : []).slice(0, LIMITS.saved).map(normRequest);
    out.envs = (Array.isArray(raw.envs) ? raw.envs : []).slice(0, LIMITS.envs).filter((e) => e && /^[a-f0-9]{10}$/.test(e.id)).map((e) => ({
      id: e.id, name: String(e.name || '').slice(0, 40), vars: (Array.isArray(e.vars) ? e.vars : []).slice(0, 200).filter((v) => v && /^[A-Za-z0-9_.-]{1,64}$/.test(v.key)).map((v) => ({ key: v.key, secret: v.secret === true, value: v.secret === true ? '' : String(v.value || '').slice(0, 8000) })),
    }));
    out.activeEnv = out.envs.some((e) => e.id === raw.activeEnv) ? raw.activeEnv : (out.envs[0] ? out.envs[0].id : '');
    out.history = (Array.isArray(raw.history) ? raw.history : []).slice(0, LIMITS.history).filter((h) => h && typeof h === 'object').map((h) => ({
      id: String(h.id || '').slice(0, 10), at: Number(h.at) || 0, method: String(h.method || 'GET').slice(0, 8), url: String(h.url || '').slice(0, 1000), status: Number(h.status) || 0, ms: Number(h.ms) || 0, size: Number(h.size) || 0,
      env: String(h.env || '').slice(0, 40), error: String(h.error || '').slice(0, 300), request: normRequest(h.request),
    }));
    const p = raw.prefs && typeof raw.prefs === 'object' ? raw.prefs : {};
    out.prefs = { timeoutMs: Number.isFinite(p.timeoutMs) ? p.timeoutMs : PREFS.timeoutMs, maxMb: Number.isFinite(p.maxMb) ? p.maxMb : PREFS.maxMb, followRedirects: p.followRedirects !== false, verifyTls: p.verifyTls !== false };
    return out;
  }
  function save(root, data) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = file(root) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file(root));
  }
  return { load, save, file, dir };
}

/** A request as it is kept in history: credential-looking header values that are not {{variable}} references are hidden. */
function forHistory(req) {
  const r = normRequest(req);
  r.headers = r.headers.map((h) => (SENSITIVE.test(h.key) && !REF_ONLY.test(h.value.trim()) ? { ...h, value: '[REDACTED]' } : h));
  r.query = r.query.map((q) => (/^(api[_-]?key|token|access[_-]?token|key|secret|password)$/i.test(q.key) && !REF_ONLY.test(q.value.trim()) ? { ...q, value: '[REDACTED]' } : q));
  r.body.text = redact(r.body.text);
  r.body.form = r.body.form.map((x) => (/^(password|secret|token|api[_-]?key)$/i.test(x.key) && !REF_ONLY.test(x.value.trim()) ? { ...x, value: '[REDACTED]' } : x));
  return r;
}

module.exports = { createStore, rootKey, forHistory, LIMITS, PREFS };
