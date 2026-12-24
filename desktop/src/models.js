'use strict';
// Main-process side of the model picker and Settings > Models: IPC handlers and what a new session gets (provider, model, keys, routes).
const M = require('./lib/models');

function defaultCrypto() {
  const { safeStorage } = require('electron');
  return {
    available: () => safeStorage.isEncryptionAvailable() && !(process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function' && safeStorage.getSelectedStorageBackend() === 'basic_text'),
    encrypt: (s) => safeStorage.encryptString(s).toString('base64'),
    decrypt: (b) => safeStorage.decryptString(Buffer.from(b, 'base64')),
  };
}

function register({ handle, call, readSettings, writeSettings, crypto }) {
  const store = M.createStore({ read: readSettings, write: writeSettings, crypto: crypto || defaultCrypto() });
  const state = () => store.view();

  handle('jade:modelsState', async () => state());
  handle('jade:modelsSave', async (p) => { store.saveProvider(M.save(p)); return state(); });
  // Engine request: installed or available models of every provider, plus each one's status. Keys go in; they never come back.
  handle('jade:modelsList', async () => {
    const r = await call('models_list', { providers: store.providerList().map((x) => ({ id: x.id, ...(x.key ? { key: x.key } : {}), ...(x.base_url ? { base_url: x.base_url } : {}) })) }, 30000);
    return { providers: r.providers || [], recents: r.recents || [], state: state() };
  });
  handle('jade:modelsTest', async (p) => {
    const t = M.test(p);
    const key = store.secret(t.provider), base = store.baseOf(t.provider);
    return call('models_test', { provider: t.provider, ...(key ? { key } : {}), ...(base ? { base_url: base } : {}), ...(t.model ? { model: t.model } : {}) }, 90000);
  });
  // Switch the model: remembered for new sessions and, when a session is running (live), changed there at once without a restart.
  handle('jade:modelsPick', async (p) => {
    const t = M.pick(p);
    if (t.live) {
      const key = store.secret(t.provider), base = store.baseOf(t.provider);
      await call('set_model', { provider: t.provider, model: t.model, ...(key ? { key } : {}), ...(base ? { base_url: base } : {}) }, 30000);
    }
    store.setCurrent(t.provider, t.model);
    return state();
  });
  handle('jade:modelsRoutes', async (p) => {
    store.setRoutes(M.routes(p));
    try { await call('set_routes', { routes: store.engineRoutes() }, 10000); } catch { /* no session yet: the next one starts with these routes */ }
    return state();
  });

  /** Extra start_session fields. `payload` is the renderer's own object (provider/model are validated here). */
  function sessionExtras(req, payload) {
    const out = {};
    const chosen = payload && payload.provider ? M.providerId(payload.provider) : '';
    const cur = state().current;
    const useApi = req.backend === 'api' || !!chosen;
    const provider = chosen || (useApi && cur ? cur.provider : '');
    if (provider) {
      out.provider = provider;
      const model = (payload && typeof payload.model === 'string' && payload.model.trim()) || (cur && cur.provider === provider ? cur.model : '');
      if (model) out.model = model.slice(0, 100);
      const key = store.secret(provider), base = store.baseOf(provider);
      if (key) out.keys = { [provider]: key };
      if (base) out.base_url = base;
    }
    const routes = store.engineRoutes();
    if (Object.keys(routes).length) out.routes = routes;
    return out;
  }
  return { store, sessionExtras };
}

module.exports = { register };
