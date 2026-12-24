'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../src/lib/models');
const { register } = require('../src/models');
const R = require('../renderer/features/models');
const { ValidationError } = require('../src/lib/validate');

const KEY = 'sk-or-v1-abcdef0123456789abcdef';
const fakeCrypto = { available: () => true, encrypt: (s) => Buffer.from('X' + s).toString('base64'), decrypt: (b) => Buffer.from(b, 'base64').toString().slice(1) };

function memory() {
  let data = {};
  return { read: () => data, write: (p) => { data = { ...data, ...p }; return data; }, raw: () => data };
}

test('validators accept good payloads and reject bad ones', () => {
  assert.deepEqual(M.save({ id: 'openrouter', key: KEY }), { id: 'openrouter', clearKey: false, key: KEY });
  assert.equal(M.save({ id: 'ollama', baseUrl: 'http://127.0.0.1:11434/' }).baseUrl, 'http://127.0.0.1:11434');
  for (const bad of [null, { id: 'nope' }, { id: 'custom', key: 'has space' }, { id: 'custom', baseUrl: 'ftp://x' }, { id: 'custom', baseUrl: 'http://u:p@x' }, { id: 'custom', key: 5 }]) {
    assert.throws(() => M.save(bad), ValidationError);
  }
  assert.deepEqual(M.pick({ provider: 'gemini', model: 'gemini-2.5-flash', live: true }), { provider: 'gemini', model: 'gemini-2.5-flash', live: true });
  assert.throws(() => M.pick({ provider: 'gemini', model: '' }), ValidationError);
  assert.throws(() => M.test({ provider: 'x' }), ValidationError);
  assert.deepEqual(M.routes({ helper: { provider: 'ollama', model: 'tiny', maxCost: '0.5' }, subagents: { maxParallel: 2 }, compare: {} }),
    { subagents: { provider: '', model: '', maxParallel: 2 }, helper: { provider: 'ollama', model: 'tiny', maxCost: 0.5 } });
  for (const bad of [{ helper: { model: 'm' } }, { helper: { provider: 'ollama', maxParallel: 99 } }, { helper: { provider: 'ollama', maxCost: -1 } }, { compare: 'x' }]) {
    assert.throws(() => M.routes(bad), ValidationError);
  }
});

test('the store encrypts keys and the renderer view never contains one', () => {
  const m = memory();
  const s = M.createStore({ ...m, crypto: fakeCrypto });
  s.saveProvider({ id: 'openrouter', key: KEY, baseUrl: undefined });
  assert.ok(!JSON.stringify(m.raw()).includes(KEY), 'the key is not on disk in clear');
  assert.equal(s.secret('openrouter'), KEY);
  const v = s.view();
  assert.ok(!JSON.stringify(v).includes(KEY));
  assert.deepEqual([v.providers.openrouter.keySet, v.providers.openrouter.hint, v.providers.gemini.keySet], [true, 'cdef', false]);
  s.saveProvider({ id: 'openrouter', clearKey: true });
  assert.equal(s.secret('openrouter'), '');
  assert.throws(() => M.createStore({ ...memory(), crypto: { ...fakeCrypto, available: () => false } }).saveProvider({ id: 'gemini', key: KEY }), /Secure storage/);
});

test('routes keep keys out of the saved settings and come back with keys for the engine', () => {
  const m = memory();
  const s = M.createStore({ ...m, crypto: fakeCrypto });
  s.saveProvider({ id: 'ollama', baseUrl: 'http://127.0.0.1:11434' });
  s.saveProvider({ id: 'openrouter', key: KEY });
  s.setRoutes(M.routes({ subagents: { provider: 'openrouter', model: 'x/y', maxParallel: 2, maxCost: 1 }, helper: { provider: 'ollama', model: 'tiny' } }));
  assert.ok(!JSON.stringify(m.raw()).includes(KEY));
  const e = s.engineRoutes();
  assert.deepEqual(e.subagents, { provider: 'openrouter', model: 'x/y', key: KEY, max_cost: 1, max_parallel: 2 });
  assert.deepEqual(e.helper, { provider: 'ollama', model: 'tiny', base_url: 'http://127.0.0.1:11434' });
  assert.ok(!JSON.stringify(s.view()).includes(KEY));
  s.setCurrent('ollama', 'a'); s.setCurrent('gemini', 'b'); s.setCurrent('ollama', 'a');
  assert.deepEqual(s.view().recent, [{ provider: 'ollama', model: 'a' }, { provider: 'gemini', model: 'b' }]);
});

test('IPC: pick switches a live session, a new session gets provider, model, key and routes', async () => {
  const m = memory();
  const handlers = {};
  const calls = [];
  const api = register({ handle: (ch, fn) => { handlers[ch] = fn; }, call: async (type, payload) => { calls.push([type, payload]); return type === 'models_list' ? { providers: [{ id: 'ollama', running: true, models: [{ id: 'a' }] }], recents: [] } : {}; },
    readSettings: m.read, writeSettings: m.write, crypto: fakeCrypto });
  for (const n of ['modelsState', 'modelsSave', 'modelsList', 'modelsTest', 'modelsPick', 'modelsRoutes']) assert.equal(typeof handlers['jade:' + n], 'function', n);
  await handlers['jade:modelsSave']({ id: 'openrouter', key: KEY });
  const list = await handlers['jade:modelsList']();
  assert.equal(list.providers[0].id, 'ollama');
  const listReq = calls.find((c) => c[0] === 'models_list')[1];
  assert.equal(listReq.providers.find((p) => p.id === 'openrouter').key, KEY, 'the key goes to the engine');
  assert.ok(!JSON.stringify(list).includes(KEY), 'and never to the page');
  await handlers['jade:modelsPick']({ provider: 'openrouter', model: 'openai/gpt-4o', live: true });
  assert.deepEqual(calls.find((c) => c[0] === 'set_model')[1], { provider: 'openrouter', model: 'openai/gpt-4o', key: KEY });
  await handlers['jade:modelsPick']({ provider: 'ollama', model: 'a' });
  assert.equal(calls.filter((c) => c[0] === 'set_model').length, 1, 'not live: only remembered');
  await handlers['jade:modelsRoutes']({ helper: { provider: 'openrouter', model: 'small' } });
  assert.equal(calls.find((c) => c[0] === 'set_routes')[1].routes.helper.key, KEY);
  await handlers['jade:modelsTest']({ provider: 'openrouter' });
  assert.equal(calls.find((c) => c[0] === 'models_test')[1].key, KEY);
  // start_session extras
  const apiReq = api.sessionExtras({ backend: 'api' }, {});
  assert.equal(apiReq.provider, 'ollama');
  assert.equal(apiReq.model, 'a');
  assert.equal(apiReq.routes.helper.key, KEY);
  const chosen = api.sessionExtras({ backend: 'api' }, { provider: 'openrouter', model: 'x/y' });
  assert.deepEqual(chosen.keys, { openrouter: KEY });
  const bridge = api.sessionExtras({ backend: 'claude' }, {});
  assert.equal(bridge.provider, undefined);
  assert.ok(bridge.routes, 'routes also apply to sub-agents of a bridge session');
  assert.throws(() => api.sessionExtras({ backend: 'api' }, { provider: 'evil' }), ValidationError);
});

test('renderer helpers: status, search, route form', () => {
  assert.deepEqual(R.statusInfo({ id: 'ollama', local: true, running: false }), { label: 'not running', kind: 'fail' });
  assert.deepEqual(R.statusInfo({ running: true }), { label: 'running', kind: 'pass' });
  assert.deepEqual(R.statusInfo({ key_set: true }), { label: 'key set', kind: 'pass' });
  assert.deepEqual(R.statusInfo({ keySet: false }), { label: 'no key', kind: 'idle' });
  const many = Array.from({ length: 100 }, (_, i) => ({ id: 'model-' + i }));
  const f = R.filterModels(many, '', 40);
  assert.deepEqual([f.items.length, f.more], [40, 60]);
  assert.deepEqual(R.filterModels(many, 'MODEL-9').items.map((m) => m.id).slice(0, 2), ['model-9', 'model-90']);
  assert.equal(R.filterRecents([{ provider: 'ollama', model: 'llama3' }, { provider: 'gemini', model: 'flash' }], 'flash').length, 1);
  assert.deepEqual(R.routeForm({ provider: 'ollama', model: ' tiny ', maxParallel: '2', maxCost: '' }), { value: { provider: 'ollama', model: 'tiny', maxParallel: 2 } });
  assert.match(R.routeForm({ provider: '', model: 'x' }).error, /provider/);
  assert.match(R.routeForm({ provider: 'ollama', maxParallel: '1.5' }).error, /whole/);
  assert.match(R.routeForm({ provider: 'ollama', maxCost: 'abc' }).error, /Max cost/);
});

test('the new renderer file builds nodes safely and the sources are clean', () => {
  const root = path.resolve(__dirname, '..');
  for (const f of ['renderer/features/models.js', 'renderer/features/models.css', 'src/models.js', 'src/lib/models.js']) {
    const b = fs.readFileSync(path.join(root, f));
    assert.ok(!(b[0] === 0xef && b[1] === 0xbb), f + ' has a BOM');
    assert.ok(!/\u00c3|\u00e2\u20ac/.test(b.toString('utf8')), f + ' has mojibake');
  }
  const js = fs.readFileSync(path.join(root, 'renderer/features/models.js'), 'utf8');
  assert.ok(!/\.innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(js));
  const html = fs.readFileSync(path.join(root, 'renderer/index.html'), 'utf8');
  assert.ok(html.includes('features/models.js') && html.includes('features/models.css'));
  assert.ok(!/console\.(log|warn|error)\([^)]*(key|Key)/.test(fs.readFileSync(path.join(root, 'src/models.js'), 'utf8')), 'keys are never logged');
});
