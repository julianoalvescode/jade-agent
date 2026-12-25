'use strict';
// Main-process side of the API client: a built-in HTTP client for the project's back end. Requests are sent from here (never from the
// page), with the secrets held in the encrypted store and injected for one send only. Nothing is sent unless the user presses Send.
// Project data lives under Jade's data folder (see lib/apistore.js), not in the repository.
const fs = require('node:fs');
const path = require('node:path');
const fsx = require('./lib/editorfs');
const f = require('./lib/apiformat');
const scanner = require('./lib/apiscan');
const sender = require('./lib/apisend');
const av = require('./lib/apivalidate');
const { createStore, rootKey, forHistory, LIMITS } = require('./lib/apistore');

const ENC = 'enc:';
const MAX_IMPORT = 10 * 1024 * 1024;

/** deps: { handle, readSettings, writeSettings, safeStorage, userData: () => folder, dialog, getWin } */
function register(deps) {
  const { handle, readSettings, writeSettings, safeStorage, userData, dialog, getWin } = deps;
  const store = () => createStore(userData());
  const inflight = new Map();
  const detectCache = new Map();

  const root = () => {
    const r = readSettings().lastRoot;
    if (typeof r !== 'string' || !r || !fs.existsSync(r)) throw new Error('Open a project folder first. The API client works on the current project.');
    return r;
  };
  const canEncrypt = () => { try { return !!safeStorage && safeStorage.isEncryptionAvailable() && !(process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function' && safeStorage.getSelectedStorageBackend() === 'basic_text'); } catch { return false; } };

  // -- secrets: encrypted with the OS keychain; the names are public, the values never leave this file --------------------------------
  const secrets = () => { const s = readSettings().apiSecrets; return s && typeof s === 'object' && !Array.isArray(s) ? s : {}; };
  function readSecret(r, name) {
    const v = (secrets()[rootKey(r)] || {})[name];
    if (typeof v !== 'string' || !v.startsWith(ENC)) return undefined;
    try { return safeStorage.decryptString(Buffer.from(v.slice(ENC.length), 'base64')); } catch { return undefined; }
  }
  function putSecret(r, name, value) {
    if (!canEncrypt()) throw new Error('Secure storage is not available on this computer, so Jade cannot save secret values. On Linux, install and unlock a keyring (gnome-keyring or kwallet), then restart Jade. You can still type the value for one send.');
    const all = { ...secrets() }; const k = rootKey(r);
    all[k] = { ...(all[k] || {}), [name]: ENC + safeStorage.encryptString(value).toString('base64') };
    writeSettings({ apiSecrets: all });
  }
  function dropSecrets(r, match) {
    const all = { ...secrets() }; const k = rootKey(r);
    if (!all[k]) return;
    const keep = Object.fromEntries(Object.entries(all[k]).filter(([n]) => !match(n)));
    if (Object.keys(keep).length) all[k] = keep; else delete all[k];
    writeSettings({ apiSecrets: all });
  }

  // -- environments ------------------------------------------------------------------------------------------------------------------
  function varsOf(r, data, envId) {
    const env = data.envs.find((e) => e.id === (envId || data.activeEnv));
    const plain = {}; const hidden = [];
    for (const v of (env ? env.vars : [])) {
      if (v.secret) { const s = readSecret(r, `env.${env.id}.${v.key}`); if (s !== undefined) { plain[v.key] = s; hidden.push(s); } } else plain[v.key] = v.value;
    }
    return { plain, hidden, env };
  }
  function publicEnvs(r, data) {
    return data.envs.map((e) => ({ id: e.id, name: e.name, vars: e.vars.map((v) => ({ key: v.key, secret: v.secret, value: v.secret ? '' : v.value, set: v.secret ? readSecret(r, `env.${e.id}.${v.key}`) !== undefined : true })) }));
  }
  function addVar(data, key, value) { // a variable the user will need (such as baseUrl) is added when no environment defines it yet
    if (!data.envs.length) { data.envs.push({ id: f.newId(), name: 'local', vars: [] }); data.activeEnv = data.envs[0].id; }
    const env = data.envs.find((e) => e.id === data.activeEnv) || data.envs[0];
    if (!env.vars.some((v) => v.key === key)) env.vars.push({ key, secret: false, value });
  }

  function detectFor(r, force) {
    const hit = detectCache.get(r);
    if (!force && hit && Date.now() - hit.at < 30000) return hit.value;
    const value = scanner.detect(r);
    detectCache.set(r, { at: Date.now(), value });
    return value;
  }
  const stateOf = (r, data) => ({
    root: r, name: path.basename(r), detect: detectFor(r), endpoints: data.endpoints, saved: data.saved, envs: publicEnvs(r, data), activeEnv: data.activeEnv, history: data.history, prefs: data.prefs,
    encryption: canEncrypt(), limits: { endpoints: LIMITS.endpoints },
  });
  const mutate = (fn) => { const r = root(); const st = store(); const data = st.load(r); const extra = fn(r, data); st.save(r, data); return { ...stateOf(r, data), ...(extra || {}) }; };

  // -- handlers ----------------------------------------------------------------------------------------------------------------------
  handle('jade:apiDetect', async () => { const r = readSettings().lastRoot; if (typeof r !== 'string' || !r || !fs.existsSync(r)) return { backend: false, frameworks: [], specs: [], testHint: '' }; return detectFor(r, true); });
  handle('jade:apiState', async () => { const r = root(); return stateOf(r, store().load(r)); });

  handle('jade:apiScan', async () => mutate((r, data) => {
    const found = scanner.scan(r);
    data.endpoints = [...data.endpoints.filter((e) => e.source.startsWith('openapi:')), ...found.endpoints].slice(0, LIMITS.endpoints);
    if (found.endpoints.length) addVar(data, 'baseUrl', 'http://localhost:8080');
    return { scanned: { files: found.files, found: found.endpoints.length, capped: found.capped } };
  }));

  handle('jade:apiImport', async (p) => {
    const q = av.apiImport(p);
    let text; let label;
    if (q.kind === 'text') { text = q.text; label = 'pasted text'; } else if (q.kind === 'project') {
      const r = root(); const { abs, rel } = fsx.resolveIn(r, q.path);
      if (fs.statSync(abs).size > MAX_IMPORT) throw new Error('That file is larger than 10 MB.');
      text = fs.readFileSync(abs, 'utf8'); label = rel;
    } else if (q.kind === 'file') {
      const pick = await dialog.showOpenDialog(getWin(), { title: 'Import an API description', properties: ['openFile'], filters: [{ name: 'OpenAPI, Swagger or Postman', extensions: ['json', 'yaml', 'yml'] }, { name: 'All files', extensions: ['*'] }] });
      if (pick.canceled || !pick.filePaths[0]) return { cancelled: true };
      if (fs.statSync(pick.filePaths[0]).size > MAX_IMPORT) throw new Error('That file is larger than 10 MB.');
      text = fs.readFileSync(pick.filePaths[0], 'utf8'); label = path.basename(pick.filePaths[0]);
    } else {
      const res = await sender.send({ method: 'GET', url: q.url, headers: [['Accept', 'application/json, application/yaml, text/yaml, */*'], ['User-Agent', 'Jade-API-Client']], body: null }, { timeoutMs: 20000, maxBytes: MAX_IMPORT });
      if (res.error) throw new Error(res.error);
      if (res.status < 200 || res.status > 299) throw new Error(`The server answered ${res.status}.`);
      if (res.truncated || res.binary) throw new Error('The answer is too large or is not text.');
      text = res.body; const u = new URL(q.url); label = u.origin + u.pathname;
    }
    const result = f.importText(text, label);
    const out = mutate((r, data) => {
      if (result.kind === 'openapi') {
        const src = `openapi: ${label}`.slice(0, 300);
        for (const e of result.endpoints) e.source = src;
        data.endpoints = [...data.endpoints.filter((e) => e.source !== src), ...result.endpoints].slice(0, LIMITS.endpoints);
        if (result.baseUrl) addVar(data, 'baseUrl', result.baseUrl);
      } else if (result.kind === 'postman') {
        data.saved = [...data.saved, ...result.saved].slice(0, LIMITS.saved);
        for (const v of result.variables) addVar(data, v.key, v.value);
      }
      return { imported: { kind: result.kind, count: result.endpoints ? result.endpoints.length : (result.saved ? result.saved.length : 1), title: result.title || '' } };
    });
    if (result.kind === 'curl') out.imported = { kind: 'curl', count: 1, title: '', request: result.request, authValue: result.authValue };
    return out;
  });

  handle('jade:apiSave', async (p) => {
    const q = av.apiSave(p);
    return mutate((r, data) => {
      const req = q.request;
      if (!req.id) req.id = f.newId();
      const old = data.saved.find((x) => x.id === req.id);
      let secret = false; // a literal credential goes to the encrypted store; only a {{variable}} reference may stay in the file
      if (req.auth.type !== 'none' && !q.clearSecret) {
        if (q.authValue && f.REF_ONLY.test(q.authValue.trim())) req.auth.value = q.authValue.trim();
        else if (q.authValue) { putSecret(r, `auth.${req.id}`, q.authValue); secret = true; } else if (!req.auth.value && old && old.auth.secret) secret = true;
      }
      if (!secret) dropSecrets(r, (n) => n === `auth.${req.id}`);
      req.auth.secret = secret;
      data.saved = old ? data.saved.map((x) => (x.id === req.id ? req : x)) : [...data.saved, req].slice(0, LIMITS.saved);
      return { savedId: req.id };
    });
  });

  handle('jade:apiDelete', async (p) => {
    const q = av.apiDelete(p);
    return mutate((r, data) => {
      if (q.list === 'saved') {
        const ids = q.all ? data.saved.map((x) => x.id) : [q.id];
        data.saved = data.saved.filter((x) => !ids.includes(x.id));
        dropSecrets(r, (n) => ids.some((id) => n === `auth.${id}`));
      } else if (q.list === 'history') data.history = q.all ? [] : data.history.filter((x) => x.id !== q.id);
      else data.endpoints = q.all ? [] : data.endpoints.filter((x) => x.id !== q.id);
    });
  });

  handle('jade:apiEnvSave', async (p) => {
    const q = av.apiEnvSave(p).env;
    return mutate((r, data) => {
      const old = q.id ? data.envs.find((e) => e.id === q.id) : null;
      if (!old && data.envs.length >= LIMITS.envs) throw new Error('There are too many environments. Delete one first.');
      const id = old ? old.id : f.newId();
      const names = new Set(q.vars.map((v) => v.key));
      const next = { id, name: q.name, vars: q.vars.map((v) => {
        if (!v.secret) return { key: v.key, secret: false, value: v.value };
        if (v.value !== '') putSecret(r, `env.${id}.${v.key}`, v.value);
        else if (!(v.keep && readSecret(r, `env.${id}.${v.key}`) !== undefined)) dropSecrets(r, (n) => n === `env.${id}.${v.key}`);
        return { key: v.key, secret: true, value: '' };
      }) };
      dropSecrets(r, (n) => n.startsWith(`env.${id}.`) && !names.has(n.slice(`env.${id}.`.length)));
      for (const v of q.vars) if (!v.secret) dropSecrets(r, (n) => n === `env.${id}.${v.key}`);
      data.envs = old ? data.envs.map((e) => (e.id === id ? next : e)) : [...data.envs, next];
      if (!data.activeEnv || !old) data.activeEnv = id;
      return { envId: id };
    });
  });
  handle('jade:apiEnvDelete', async (p) => {
    const { id } = av.apiEnvId(p);
    return mutate((r, data) => { data.envs = data.envs.filter((e) => e.id !== id); if (data.activeEnv === id) data.activeEnv = data.envs[0] ? data.envs[0].id : ''; dropSecrets(r, (n) => n.startsWith(`env.${id}.`)); });
  });
  handle('jade:apiEnvActive', async (p) => { const { id } = av.apiEnvId(p, true); return mutate((r, data) => { if (id && !data.envs.some((e) => e.id === id)) throw new Error('That environment does not exist.'); data.activeEnv = id; }); });
  handle('jade:apiPrefs', async (p) => { const { prefs } = av.apiPrefs(p); return mutate((r, data) => { data.prefs = prefs; }); });

  handle('jade:apiSend', async (p) => {
    const q = av.apiSend(p);
    const r = root(); const st = store(); const data = st.load(r);
    const { plain, hidden, env } = varsOf(r, data, q.envId);
    const auth = q.authValue || (q.request.auth.secret && q.request.id ? readSecret(r, `auth.${q.request.id}`) || '' : '');
    let spec;
    try { spec = sender.prepare(q.request, plain, auth); } catch (e) { if (e instanceof sender.SendError) return { error: e.message, notSent: true }; throw e; }
    const ctl = new AbortController();
    inflight.set(q.sendId, ctl);
    let res;
    try { res = await sender.send(spec, { timeoutMs: data.prefs.timeoutMs, maxBytes: data.prefs.maxMb * 1024 * 1024, followRedirects: data.prefs.followRedirects, verifyTls: data.prefs.verifyTls }, ctl.signal); } finally { inflight.delete(q.sendId); }
    const hide = [...hidden, ...(auth ? [auth] : [])];
    const fresh = st.load(r);
    fresh.history = [{ id: f.newId(), at: Date.now(), method: q.request.method, url: q.request.url, status: res.status || 0, ms: res.ms || 0, size: res.size || 0, env: env ? env.name : '', error: res.error ? f.scrubText(res.error, hide).slice(0, 300) : '', request: forHistory(q.request) }, ...fresh.history].slice(0, LIMITS.history);
    st.save(r, fresh);
    return { ...res, error: res.error ? f.scrubText(res.error, hide) : undefined, url: f.scrubText(res.url || spec.url, hide), sentUrl: f.scrubText(spec.url, hide), history: fresh.history };
  });
  handle('jade:apiCancel', async (p) => { const { sendId } = av.apiCancel(p); const c = inflight.get(sendId); if (c) c.abort(); return { cancelled: !!c }; });

  handle('jade:apiCurl', async (p) => {
    const q = av.apiCurl(p);
    const r = root(); const { plain } = varsOf(r, store().load(r), q.envId);
    const nonSecret = {}; const data = store().load(r); const env = data.envs.find((e) => e.id === (q.envId || data.activeEnv));
    for (const v of (env ? env.vars : [])) if (!v.secret && Object.prototype.hasOwnProperty.call(plain, v.key)) nonSecret[v.key] = plain[v.key];
    return { curl: f.toCurl(q.request, nonSecret) };
  });

  handle('jade:apiAsk', async (p) => {
    const q = av.apiAsk(p);
    const r = root(); const data = store().load(r);
    const { plain, hidden } = varsOf(r, data, q.envId);
    const auth = q.authValue || (q.request.auth.secret && q.request.id ? readSecret(r, `auth.${q.request.id}`) || '' : '');
    const hide = [...hidden, ...(auth ? [auth] : [])];
    let resolved;
    try { const s = sender.prepare(q.request, plain, auth); resolved = { url: s.url, headers: s.headers, body: s.body }; } catch { resolved = { url: q.request.url, headers: q.request.headers.filter((h) => h.enabled !== false && h.key).map((h) => [h.key, h.value]), body: q.request.body.text }; }
    return { text: f.askText({ mode: q.mode, request: q.request, resolved, response: q.response, secretValues: hide, testHint: detectFor(r).testHint }) };
  });

  handle('jade:apiExport', async () => {
    const r = root(); const data = store().load(r);
    if (!data.saved.length) throw new Error('There are no saved requests to export yet.');
    const pick = await dialog.showSaveDialog(getWin(), { title: 'Export saved requests', defaultPath: `${path.basename(r)}.postman_collection.json`, filters: [{ name: 'Postman collection', extensions: ['json'] }] });
    if (pick.canceled || !pick.filePath) return { cancelled: true };
    fs.writeFileSync(pick.filePath, JSON.stringify(f.toPostman(path.basename(r), data.saved), null, 2));
    return { path: pick.filePath, count: data.saved.length };
  });
}

module.exports = { register };
