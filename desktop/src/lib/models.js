'use strict';
// Model providers for the desktop app: payload validation and the saved settings. Keys are encrypted with Electron's safeStorage
// (passed in as `crypto` so tests can use a fake) and stay in the main process; the renderer only learns "key set" and the last 4 characters.
const { ValidationError } = require('./validate');

const PROVIDERS = [
  { id: 'anthropic', label: 'Anthropic', key: true, base: false },
  { id: 'openai', label: 'OpenAI', key: true, base: false },
  { id: 'openrouter', label: 'OpenRouter', key: true, base: false },
  { id: 'gemini', label: 'Google Gemini', key: true, base: false },
  { id: 'ollama', label: 'Ollama (local)', key: false, base: true, placeholder: 'http://127.0.0.1:11434' },
  { id: 'custom', label: 'Custom endpoint', key: true, base: true, placeholder: 'http://127.0.0.1:1234/v1', optionalKey: true,
    help: 'Any OpenAI-compatible server: LM Studio, vLLM, Together, Groq, DeepSeek, xAI, Mistral, Nous Portal.' },
];
const IDS = PROVIDERS.map((p) => p.id);
const ROLES = ['subagents', 'compare', 'helper'];
const ENC = 'enc:';
const MAX_KEY = 500;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (m) => { throw new ValidationError(m); };

function providerId(v, name = 'provider', optional = false) {
  if (v === undefined || v === null || v === '') { if (optional) return ''; bad(`${name} is required`); }
  if (!IDS.includes(v)) bad(`${name} is not allowed`);
  return v;
}
function text(v, name, max, optional = true) {
  if (v === undefined || v === null) { if (optional) return ''; bad(`${name} is required`); }
  if (typeof v !== 'string' || v.length > max || /[\u0000-\u001f]/.test(v)) bad(`${name} is not valid`);
  return v.trim();
}
function baseUrl(v) {
  const s = text(v, 'baseUrl', 300);
  if (!s) return '';
  let u = null;
  try { u = new URL(s); } catch { bad('baseUrl must be a web address'); }
  if (!['http:', 'https:'].includes(u.protocol)) bad('baseUrl must start with http:// or https://');
  if (u.username || u.password) bad('baseUrl must not contain a user name or password');
  return s.replace(/\/+$/, '');
}
function num(v, name, { int = false, max }) {
  if (v === undefined || v === null || v === '') return 0;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > max || (int && !Number.isInteger(n))) bad(`${name} is out of range`);
  return n;
}

function save(p) {
  if (!isObj(p)) bad('payload must be an object');
  const out = { id: providerId(p.id, 'id'), clearKey: p.clearKey === true };
  if (p.key !== undefined && p.key !== '') {
    const k = text(p.key, 'key', MAX_KEY, false);
    if (!k || /\s/.test(k)) bad('key must not contain spaces');
    out.key = k;
  }
  if (p.baseUrl !== undefined) out.baseUrl = baseUrl(p.baseUrl);
  return out;
}
function test(p) {
  if (!isObj(p)) bad('payload must be an object');
  return { provider: providerId(p.provider), model: text(p.model, 'model', 200) };
}
function pick(p) {
  if (!isObj(p)) bad('payload must be an object');
  const model = text(p.model, 'model', 200, false);
  if (!model) bad('model is required');
  return { provider: providerId(p.provider), model, live: p.live === true };
}
function route(r, role) {
  if (r === undefined || r === null) return null;
  if (!isObj(r)) bad(`${role} must be an object`);
  const out = { provider: providerId(r.provider, `${role}.provider`, true), model: text(r.model, `${role}.model`, 200) };
  if (out.model && !out.provider) bad(`${role}: choose a provider for the model`);
  const mt = num(r.maxTokens, `${role}.maxTokens`, { int: true, max: 100000000 });
  const mc = num(r.maxCost, `${role}.maxCost`, { max: 100000 });
  const mp = num(r.maxParallel, `${role}.maxParallel`, { int: true, max: 8 });
  if (mt) out.maxTokens = mt;
  if (mc) out.maxCost = mc;
  if (mp) out.maxParallel = mp;
  return out.provider || out.maxTokens || out.maxCost || out.maxParallel ? out : null;
}
function routes(p) {
  if (!isObj(p)) bad('payload must be an object');
  const out = {};
  for (const role of ROLES) { const r = route(p[role], role); if (r) out[role] = r; }
  return out;
}

/** Last 4 characters of a secret, only when it is long enough that they reveal nothing. */
const last4 = (s) => (typeof s === 'string' && s.length >= 12 ? s.slice(-4) : '');

function createStore({ read, write, crypto }) {
  const data = () => { const m = read().models; return isObj(m) ? m : {}; };
  const put = (patch) => write({ models: { ...data(), ...patch } });
  const canEncrypt = () => { try { return !!crypto.available(); } catch { return false; } };
  const decode = (s) => { if (typeof s !== 'string' || !s.startsWith(ENC)) return ''; try { return crypto.decrypt(s.slice(ENC.length)); } catch { return ''; } };
  const prov = (id) => { const p = data().providers; return isObj(p) && isObj(p[id]) ? p[id] : {}; };

  const secret = (id) => decode(prov(id).key);
  const baseOf = (id) => (typeof prov(id).baseUrl === 'string' ? prov(id).baseUrl : '');

  function saveProvider({ id, key, clearKey, baseUrl: base }) {
    const all = isObj(data().providers) ? { ...data().providers } : {};
    const cur = { ...(isObj(all[id]) ? all[id] : {}) };
    if (clearKey) delete cur.key;
    if (key) {
      if (!canEncrypt()) throw new Error('Secure storage is not available on this computer, so Jade cannot save keys. On Linux, install and unlock a keyring (gnome-keyring or kwallet), then restart Jade. You can also set the key as an environment variable.');
      cur.key = ENC + crypto.encrypt(key);
    }
    if (base !== undefined) { if (base) cur.baseUrl = base; else delete cur.baseUrl; }
    all[id] = cur;
    put({ providers: all });
  }

  /** What the renderer may see: no key, ever. */
  function view() {
    const d = data();
    const providers = {};
    for (const p of PROVIDERS) {
      const k = secret(p.id);
      providers[p.id] = { keySet: !!k, hint: last4(k), baseUrl: baseOf(p.id) };
    }
    return {
      catalog: PROVIDERS, providers, routes: isObj(d.routes) ? d.routes : {}, recent: Array.isArray(d.recent) ? d.recent : [],
      current: isObj(d.current) && IDS.includes(d.current.provider) ? d.current : null, encryption: canEncrypt(),
    };
  }

  function setCurrent(provider, model) {
    const recent = (Array.isArray(data().recent) ? data().recent : []).filter((r) => !(r.provider === provider && r.model === model));
    recent.unshift({ provider, model });
    put({ current: { provider, model }, recent: recent.slice(0, 8) });
  }
  const setRoutes = (r) => put({ routes: r });

  /** Routes in the engine's shape, with the key of each route's provider (memory only; the engine never writes it down). */
  function engineRoutes() {
    const out = {};
    const stored = isObj(data().routes) ? data().routes : {};
    for (const role of ROLES) {
      const r = stored[role];
      if (!isObj(r)) continue;
      const e = { provider: r.provider || '', model: r.model || '' };
      if (r.provider) { const k = secret(r.provider); if (k) e.key = k; const b = baseOf(r.provider); if (b) e.base_url = b; }
      if (r.maxTokens) e.max_tokens = r.maxTokens;
      if (r.maxCost) e.max_cost = r.maxCost;
      if (r.maxParallel) e.max_parallel = r.maxParallel;
      out[role] = e;
    }
    return out;
  }
  const providerList = () => IDS.map((id) => ({ id, key: secret(id), base_url: baseOf(id) }));

  return { canEncrypt, secret, baseOf, saveProvider, view, setCurrent, setRoutes, engineRoutes, providerList };
}

module.exports = { PROVIDERS, IDS, ROLES, providerId, save, test, pick, routes, route, createStore, last4 };
