'use strict';
// Bring your own agent (Usage page, accounts, Custom CLI) and the `jade app` channel: pure helpers of the renderer module, the validators,
// the channel's authentication (a real server on 127.0.0.1), the wiring and the static rules for the new files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const lib = require('../renderer/features/anyagent.js');
const av = require('../src/lib/anyagents');
const ch = require('../src/lib/appchannel');
const v = require('../src/lib/validate');
const { ValidationError } = v;

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const throws = (fn, msg) => assert.throws(fn, ValidationError, msg);

test('number, cost and limit text', () => {
  assert.equal(lib.fmtNum(950), '950');
  assert.equal(lib.fmtNum(12345), '12.3k');
  assert.equal(lib.fmtNum(2400000), '2.4M');
  assert.equal(lib.fmtNum(undefined), '0');
  assert.equal(lib.fmtCost(0), '$0');
  assert.equal(lib.fmtCost(1.234), '$1.23');
  assert.equal(lib.tokensText({ in: 1500, out: 300, estimated: true }), '1.5k in / 300 out est.');
  assert.equal(lib.limitText({ exposed: false, text: 'not exposed by this CLI' }), 'not exposed by this CLI');
  assert.equal(lib.limitText(null), 'not exposed by this CLI');
  assert.equal(lib.limitText({ exposed: true, text: 'none seen yet' }), 'none seen yet');
  const t = lib.limitText({ exposed: true, status: 'allowed', rateLimitType: 'five_hour', resetsAt: 1800000000, utilization: 0.42 }, 'en-US');
  assert.match(t, /five hour/);
  assert.match(t, /allowed/);
  assert.match(t, /42% used/);
  assert.match(t, /resets/);
});

test('day bars are relative to the busiest day; empty days stay empty', () => {
  assert.deepEqual(lib.barPercents([{ in: 0, out: 0 }, { in: 50, out: 0 }, { in: 100, out: 100 }]), [0, 25, 100]);
  assert.deepEqual(lib.barPercents([{ in: 1, out: 0 }, { in: 1000, out: 0 }]), [6, 100]);
  assert.deepEqual(lib.barPercents(undefined), []);
});

test('the Custom CLI form becomes a spec; a bad env line is reported', () => {
  const spec = lib.specFromForm({ command: ' my-agent ', args: '--print\n\n{prompt}\n', output: 'jsonl', field: 'data.text', where: 'type=msg', cwd: '', env: 'MY_MODE=headless\nA=b=c',
    acc_read: '--ro', acc_edit: '', acc_yolo: '' });
  assert.deepEqual(spec, { command: 'my-agent', args: ['--print', '{prompt}'], output: 'jsonl', cwd: '', env: { MY_MODE: 'headless', A: 'b=c' }, join: 'line', field: 'data.text', where: 'type=msg', access_args: { read: ['--ro'] } });
  assert.deepEqual(lib.specFromForm({ command: 'x', output: 'text', env: '' }), { command: 'x', args: [], output: 'text', cwd: '', env: {}, join: 'line' });
  assert.throws(() => lib.envFromText('NOEQUALS'), /NAME=value/);
  assert.equal(lib.envToText({ A: '1', B: '2' }), 'A=1\nB=2');
  assert.equal(lib.loginHint('CLAUDE_CONFIG_DIR', '/h/work', 'claude auth login', 'posix'), 'CLAUDE_CONFIG_DIR="/h/work" claude auth login');
  assert.match(lib.loginHint('CODEX_HOME', 'C:\\w', 'codex login', 'win32'), /^\$env:CODEX_HOME="C:\\w"; codex login$/);
  // what the page builds must pass the validator in the main process
  assert.doesNotThrow(() => av.customSpec({ spec }));
});

test('usage and account validators', () => {
  assert.deepEqual(av.usage(undefined), {});
  assert.deepEqual(av.usage({ days: 7, weeks: 4 }), { days: 7, weeks: 4 });
  for (const bad of [{ days: 0 }, { days: 61 }, { days: 1.5 }, { weeks: 27 }, 'x', [], { days: '7' }]) throws(() => av.usage(bad), JSON.stringify(bad));
  const dir = path.resolve(os.tmpdir(), 'acc');
  assert.deepEqual(av.accountSave({ backend: 'claude', name: 'work', dir }), { backend: 'claude', name: 'work', dir });
  for (const bad of [null, { backend: 'grok', name: 'a', dir }, { backend: 'claude', name: '../x', dir }, { backend: 'claude', name: '', dir }, { backend: 'claude', name: 'a', dir: 'rel' },
    { backend: 'claude', name: 'a', dir: dir + '/../x' }, { backend: 'claude', name: 'a', dir: 5 }, { backend: 'claude', name: 'a', dir: dir + '\n' }, { backend: 'claude', name: 'x'.repeat(41), dir }]) {
    throws(() => av.accountSave(bad), JSON.stringify(bad));
  }
  assert.deepEqual(av.accountDefault({ backend: 'codex', name: '' }), { backend: 'codex', name: '' });
  assert.deepEqual(av.setAccount({ account: 'work' }), { account: 'work' });
  assert.deepEqual(av.setAccount({}), { account: '' });
  throws(() => av.setAccount({ account: 'a/b' }));
});

test('the Custom CLI validator is strict', () => {
  assert.equal(av.customSpec({ spec: { command: 'x' } }).spec.output, 'text');
  const base = { command: 'x' };
  for (const bad of [null, {}, { spec: null }, { spec: { command: '' } }, { spec: { command: 'a\nb' } }, { spec: { ...base, args: 'x' } }, { spec: { ...base, args: Array(65).fill('a') } },
    { spec: { ...base, output: 'yaml' } }, { spec: { ...base, output: 'json' } }, { spec: { ...base, output: 'jsonl', field: 'a b' } }, { spec: { ...base, output: 'jsonl', field: 'a', where: 'nope' } },
    { spec: { ...base, env: { 'BAD NAME': 'x' } } }, { spec: { ...base, env: { JADE_X: 'x' } } }, { spec: { ...base, env: { MY_API_KEY: 'sk' } } }, { spec: { ...base, env: { A: 5 } } },
    { spec: { ...base, access_args: { admin: [] } } }, { spec: { ...base, access_args: { read: 'x' } } }, { spec: { ...base, join: 'x' } }, { spec: { ...base, cwd: 5 } }]) {
    throws(() => av.customSpec(bad), JSON.stringify(bad).slice(0, 80));
  }
});

test('startSession accepts the new CLIs and a named account; setBackend too', () => {
  for (const b of ['gemini', 'opencode', 'copilot', 'aider', 'goose', 'amp', 'qwen', 'grok', 'custom']) {
    assert.equal(v.startSession({ root: 'C:\\p', backend: b }).backend, b);
    assert.equal(v.backend({ backend: b }).backend, b);
  }
  assert.equal(v.startSession({ root: 'p', backend: 'claude', account: 'work' }).account, 'work');
  throws(() => v.startSession({ root: 'p', backend: 'claude', account: '../x' }));
  throws(() => v.startSession({ root: 'p', backend: 'nope' }));
  throws(() => v.backend({ backend: 'nope' }));
});

test('app actions are validated like the UI does', () => {
  const abs = path.resolve(os.tmpdir());
  assert.deepEqual(av.appAction({ action: 'status' }), { action: 'status' });
  assert.deepEqual(av.appAction({ action: 'open', folder: abs }), { action: 'open', folder: path.normalize(abs) });
  assert.deepEqual(av.appAction({ action: 'new_chat', prompt: 'hi', root: abs, backend: 'grok' }), { action: 'new_chat', prompt: 'hi', root: path.normalize(abs), backend: 'grok' });
  assert.deepEqual(av.appAction({ action: 'new_chat' }), { action: 'new_chat' });
  assert.deepEqual(av.appAction({ action: 'workspace_new', name: 'login-fix' }), { action: 'workspace_new', name: 'login-fix' });
  assert.deepEqual(av.appAction({ action: 'preview', url: '3000' }), { action: 'preview', url: 'http://localhost:3000/' });
  for (const bad of [null, [], {}, { action: 'rm' }, { action: 'open' }, { action: 'open', folder: 'rel' }, { action: 'open', folder: abs + '\u0001' }, { action: 'new_chat', prompt: '   ' },
    { action: 'new_chat', backend: 'nope' }, { action: 'new_chat', root: 'rel' }, { action: 'workspace_new', name: '../x' }, { action: 'workspace_new', name: '' }, { action: 'workspace_new', name: 'a..b' },
    { action: 'preview', url: 'https://example.com' }, { action: 'preview', url: 'http://10.0.0.1:3000' }, { action: 'preview', url: 'file:///etc/passwd' }, { action: 'preview' }]) {
    throws(() => av.appAction(bad), JSON.stringify(bad));
  }
});

// -- the channel: a real server on 127.0.0.1 ------------------------------------------------------------
function request(port, { headers = {}, body, method = 'POST', url = '/v1/action', host } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? '' : (typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { Host: host || `127.0.0.1:${port}`, 'Content-Length': Buffer.byteLength(data), ...headers } }, (res) => {
      let s = '';
      res.on('data', (c) => { s += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: s ? JSON.parse(s) : null }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

async function withChannel(fn, handlers) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jade-chan-'));
  const calls = [];
  const h = handlers || { status: async () => { calls.push(['status']); return { ok: 1 }; }, open: async (p) => { calls.push(['open', p]); return p; }, new_chat: async (p) => { calls.push(['new_chat', p]); return null; },
    workspace_new: async (p) => { calls.push(['ws', p]); return { name: p.name }; }, preview: async (p) => { calls.push(['preview', p]); throw new Error('no preview here'); } };
  let t = 1000;
  const c = ch.createChannel({ dir, handlers: h, version: 'test', now: () => t });
  const info = await c.start();
  const file = JSON.parse(fs.readFileSync(c.file(), 'utf8'));
  try { await fn({ c, info, file, calls, dir, advance: (ms) => { t += ms; }, auth: { Authorization: 'Bearer ' + file.token, 'Content-Type': 'application/json' } }); } finally { await c.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
}

test('the channel writes a per-run token file for 127.0.0.1 and removes it on stop', async () => {
  await withChannel(async ({ c, info, file, dir }) => {
    assert.equal(file.host, '127.0.0.1');
    assert.equal(file.port, info.port);
    assert.match(file.token, /^[0-9a-f]{64}$/);
    assert.equal(file.pid, process.pid);
    if (process.platform !== 'win32') assert.equal(fs.statSync(c.file()).mode & 0o077, 0);
    assert.equal(path.dirname(c.file()), dir);
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jade-chan-'));
  const c1 = ch.createChannel({ dir, handlers: {} });
  await c1.start();
  const t1 = JSON.parse(fs.readFileSync(c1.file(), 'utf8')).token;
  const c2 = ch.createChannel({ dir, handlers: {} });
  await c2.start();
  const t2 = JSON.parse(fs.readFileSync(c2.file(), 'utf8')).token;
  assert.notEqual(t1, t2);
  await c1.stop(); // an older run must not delete the file of the newer one
  assert.equal(JSON.parse(fs.readFileSync(c2.file(), 'utf8')).token, t2);
  await c2.stop();
  assert.equal(fs.existsSync(c2.file()), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the channel refuses a missing or wrong token, a foreign Host, an Origin header and the wrong route', async () => {
  await withChannel(async ({ info, auth, calls }) => {
    const body = { action: 'status' };
    assert.equal((await request(info.port, { body })).status, 401);
    assert.equal((await request(info.port, { body, headers: { Authorization: 'Bearer ' + 'a'.repeat(64), 'Content-Type': 'application/json' } })).status, 401);
    assert.equal((await request(info.port, { body, headers: { Authorization: 'Basic abc', 'Content-Type': 'application/json' } })).status, 401);
    assert.equal((await request(info.port, { body, headers: auth, host: 'evil.example:' + info.port })).status, 403);
    assert.equal((await request(info.port, { body, headers: { ...auth, Origin: 'http://evil.example' } })).status, 403);
    assert.equal((await request(info.port, { body, headers: auth, url: '/other' })).status, 404);
    assert.equal((await request(info.port, { headers: auth, method: 'GET', url: '/v1/action' })).status, 405);
    assert.equal((await request(info.port, { body, headers: { Authorization: auth.Authorization, 'Content-Type': 'text/plain' } })).status, 415);
    assert.deepEqual(calls, []); // nothing reached a handler
  });
});

test('a valid request reaches the handler with clean data; invalid ones are 400 and never do', async () => {
  await withChannel(async ({ info, auth, calls }) => {
    const ok = await request(info.port, { body: { action: 'status' }, headers: auth });
    assert.deepEqual([ok.status, ok.json], [200, { ok: true, value: { ok: 1 } }]);
    const dir = path.resolve(os.tmpdir());
    const nc = await request(info.port, { body: { action: 'new_chat', prompt: 'hello', root: dir, extra: 'dropped' }, headers: auth });
    assert.equal(nc.status, 200);
    assert.deepEqual(calls.at(-1), ['new_chat', { prompt: 'hello', root: path.normalize(dir) }]); // unknown fields never get through
    const n = calls.length;
    for (const body of [{ action: 'rm' }, { action: 'open', folder: 'relative' }, { action: 'preview', url: 'https://example.com' }, { action: 'workspace_new', name: '../x' }, 'not json', '[]']) {
      const r = await request(info.port, { body, headers: auth });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.match(r.json.error, /invalid request|body is not JSON/);
    }
    assert.equal(calls.length, n);
    const refused = await request(info.port, { body: { action: 'preview', url: 'http://localhost:3000' }, headers: auth });
    assert.deepEqual([refused.status, refused.json.error], [409, 'no preview here']); // a handler error is reported, not hidden
  });
});

test('the body is capped and ten bad tokens lock the channel for 30 seconds', async () => {
  await withChannel(async ({ info, auth, advance }) => {
    const big = await request(info.port, { body: JSON.stringify({ action: 'new_chat', prompt: 'x'.repeat(ch.MAX_BODY + 10) }), headers: auth }).catch((e) => ({ status: 'closed', e }));
    assert.ok(big.status === 'closed' || big.status === 413 || big.status === 400, String(big.status)); // the connection is cut or the body is refused
    for (let i = 0; i < ch.LOCK_AFTER; i += 1) assert.equal((await request(info.port, { body: { action: 'status' }, headers: { Authorization: 'Bearer ' + 'b'.repeat(64) } })).status, 401);
    assert.equal((await request(info.port, { body: { action: 'status' }, headers: auth })).status, 429); // even the right token waits
    advance(ch.LOCK_MS + 1);
    assert.equal((await request(info.port, { body: { action: 'status' }, headers: auth })).status, 200);
  });
});

test('the channel never listens beyond loopback', async () => {
  await withChannel(async ({ c }) => {
    const srcOnly = read('src/lib/appchannel.js');
    assert.ok(srcOnly.includes("listen(0, '127.0.0.1'"));
    assert.ok(!/0\.0\.0\.0|'::'|listen\(0\)/.test(srcOnly));
    assert.ok(c.port() > 0);
  });
});

test('the config folder matches the engine (JADE_CONFIG_DIR, then APPDATA or XDG)', () => {
  assert.equal(ch.configDir({ JADE_CONFIG_DIR: '/x/cfg' }, 'linux'), '/x/cfg');
  assert.equal(ch.configDir({ APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, 'win32'), path.join('C:\\Users\\u\\AppData\\Roaming', 'jade'));
  assert.equal(ch.configDir({ XDG_CONFIG_HOME: '/x/xdg' }, 'linux'), path.join('/x/xdg', 'jade'));
});

test('the wiring: preload, main, page, icon, palette', () => {
  const preload = read('src/preload.js');
  for (const n of ['agentsInfo', 'usage', 'accountSave', 'accountRemove', 'accountDefault', 'setAccount', 'customCliSave', 'customCliClear', 'customCliTest', 'appReply']) assert.ok(preload.includes(`'${n}'`), n);
  assert.ok(preload.includes("api.onAppAction = listen('jade:appaction')"));
  const mod = read('src/anyagents.js');
  for (const n of ['agentsInfo', 'usage', 'accountSave', 'accountRemove', 'accountDefault', 'setAccount', 'customCliSave', 'customCliClear', 'customCliTest', 'appReply']) assert.ok(mod.includes(`'jade:${n}'`), n);
  const main = read('src/main.js');
  assert.ok(main.includes("require('./anyagents').register("));
  assert.ok(main.includes('anyAgents.startChannel()'));
  assert.ok(main.includes('anyAgents.stopChannel()'));
  const html = read('renderer/index.html');
  assert.ok(html.includes('features/anyagent.js') && html.includes('features/anyagent.css'));
  assert.ok(html.includes('data-page="usage"'));
  assert.ok(read('renderer/features/navicons.js').includes('usage: {'));
  assert.ok(read('renderer/features/shell.js').includes("['usage', 'Usage and accounts']"));
});

test('static rules: no innerHTML, no BOM, no remote URLs in the new files', () => {
  for (const f of ['renderer/features/anyagent.js', 'renderer/features/anyagent.css', 'src/anyagents.js', 'src/lib/anyagents.js', 'src/lib/appchannel.js', 'src/anyagents-tour.js']) {
    const raw = fs.readFileSync(path.join(ROOT, f));
    assert.ok(!(raw[0] === 0xef && raw[1] === 0xbb), f + ' has a BOM');
    const s = raw.toString('utf8');
    assert.ok(!/\.innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(s), f);
    assert.ok(!/https?:\/\/(?!localhost|127\.0\.0\.1)/.test(s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')) || f.endsWith('tour.js'), f + ' has a remote URL');
  }
});
