'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const v = require('../src/lib/validate');
const sh = require('../src/lib/sshhosts');
const { register, stageEngine } = require('../src/remote');
const ui = require('../renderer/features/remote.js');

const bad = (fn, ...a) => assert.throws(() => fn(...a), v.ValidationError);

test('ssh config: aliases with user and port, wildcards skipped', () => {
  const text = 'Host *\n  User root\nHost build-box\n  HostName 10.0.0.5\n  User juliano\n  Port 2222\n# c\nHost a b\n  User x\nHost bad;rm\nHost gpu\n  HostName gpu.example.com';
  const list = sh.parseSshConfig(text);
  assert.deepEqual(list.map((h) => h.alias), ['build-box', 'a', 'b', 'gpu']);
  assert.deepEqual(list[0], { alias: 'build-box', hostName: '10.0.0.5', user: 'juliano', port: 2222 });
  assert.equal(list[1].user, '');
});

test('host payloads: option injection, bad port and bad paths are refused', () => {
  assert.deepEqual(sh.hostSave({ alias: 'box', user: 'me', port: '2200' }), { alias: 'box', user: 'me', port: 2200 });
  bad(sh.hostSave, { alias: '-oProxyCommand=x' });
  bad(sh.hostSave, { alias: 'a b' });
  bad(sh.hostSave, { alias: 'box', user: '-x' });
  bad(sh.hostSave, { alias: 'box', port: 70000 });
  assert.equal(sh.remoteRoot('/home/me//app/'), '/home/me/app');
  for (const p of ['relative', '~/x', '/a/../b', '/a/./b', '/a\nb', 5]) bad(sh.remoteRoot, p);
});

test('ssh command lines: no shell, keys never named, alias after --', () => {
  const argv = sh.sshArgv({ alias: 'box', user: 'me', port: 22 }, ['echo']);
  assert.deepEqual(argv.slice(-3), ['--', 'box', 'echo']);
  assert.ok(argv.includes('BatchMode=yes'));
  assert.ok(!argv.some((a) => /^-i$|IdentityFile/i.test(a)));
  const eng = sh.engineCommand({ alias: 'box' });
  assert.equal(eng.cmd, 'ssh');
  assert.equal(eng.args[eng.args.length - 1], 'python3');
});

test('check output is understood', () => {
  assert.deepEqual(sh.parseCheck('PY=3.11.2\nJADE=2.5.0\n', '2.6.0'), { python: '3.11.2', pythonOk: true, engine: '2.5.0', local: '2.6.0', upToDate: false });
  assert.equal(sh.parseCheck('PY=3.8.1\nJADE=none', '2.6.0').pythonOk, false);
  assert.equal(sh.parseCheck('PY=none\nJADE=none', '2.6.0').python, null);
  assert.match(sh.explainSsh('Host key verification failed.', 255), /host key/i);
});

function memory(initial = {}) { let d = { ...initial }; return { read: () => d, write: (p) => { d = { ...d, ...p }; return d; } }; }
function fakeEngineFactory(log, { failStart } = {}) {
  return (host) => {
    const e = new EventEmitter();
    e.ready = false; e.stderrTail = '';
    e.start = async () => { if (failStart) { e.stderrTail = 'Permission denied (publickey).'; throw new Error('the engine exited before it was ready'); } e.ready = true; };
    e.request = async (type, payload) => { log.push({ host: host.alias, type, payload }); if (type === 'remote_fs') return { result: { path: '', entries: [], truncated: false, op: payload.op } }; if (type === 'remote_run') return { code: 0, output: 'hi\n', timedOut: false }; return {}; };
    e.stop = async () => { e.ready = false; };
    return e;
  };
}
function setup(over = {}) {
  const store = memory();
  const handlers = {}; const events = []; const log = []; const runs = [];
  const api = register({
    handle: (n, fn) => { handlers[n] = fn; }, send: (c, p) => events.push(p), readSettings: store.read, writeSettings: store.write,
    enginePath: () => path.join(__dirname, '..', '..', 'cli'),
    run: over.run || (async (cmd, args) => { runs.push([cmd, args]); return { code: 0, stdout: 'PY=3.11.2\nJADE=none\n', stderr: '' }; }),
    makeEngine: over.makeEngine || fakeEngineFactory(log), sshConfigText: () => 'Host build-box\n  User me\n',
  });
  return { api, handlers, events, log, runs, store };
}

test('hosts: save, list from ssh config, check and install use scp without a shell', async () => {
  const s = setup();
  await s.handlers['jade:remoteHostSave']({ alias: 'build-box', user: 'me' });
  assert.equal((await s.handlers['jade:remoteSshConfig']()).hosts.length, 0); // already added
  const c = await s.handlers['jade:remoteCheck']({ alias: 'build-box' });
  assert.equal(c.pythonOk, true);
  assert.equal(c.engine, null);
  await s.handlers['jade:remoteInstall']({ alias: 'build-box' });
  const scp = s.runs.find(([cmd]) => cmd === 'scp');
  assert.ok(scp, 'scp was used');
  assert.ok(scp[1].includes('--'));
  assert.ok(scp[1].some((a) => /^build-box:\.jade\/engine\.new\/$/.test(a)));
  assert.ok(!s.runs.some(([cmd, args]) => /curl|wget|bash/.test([cmd, ...args].join(' '))), 'no download-and-run');
});

test('install refuses a host without python 3.10', async () => {
  const s = setup({ run: async () => ({ code: 0, stdout: 'PY=3.8.0\nJADE=none', stderr: '' }) });
  await s.handlers['jade:remoteHostSave']({ alias: 'old' });
  await assert.rejects(s.handlers['jade:remoteInstall']({ alias: 'old' }), /3\.10/);
});

test('open: the engine is the ssh command, the project is remembered, editor and chat requests route to it', async () => {
  const s = setup();
  await s.handlers['jade:remoteHostSave']({ alias: 'build-box' });
  const view = await s.handlers['jade:remoteOpen']({ alias: 'build-box', root: '/home/me/app' });
  assert.equal(view.active.root, '/home/me/app');
  assert.equal(view.projects[0].host, 'build-box');
  assert.equal(s.api.active(), true);
  assert.equal(s.api.routes('send'), true);
  assert.equal(s.api.routes('gh_status'), false);
  assert.equal(s.api.owns('/home/me/app'), true);
  assert.equal(s.api.owns('/elsewhere'), false);
  const r = await s.api.fs('list', { path: 'src' });
  assert.equal(r.op, 'list');
  const sent = s.log.filter((l) => l.type === 'remote_fs').pop();
  assert.equal(sent.payload.root, '/home/me/app'); // the root always comes from main, never from the page
  s.api.useLocal();
  assert.equal(s.api.routes('send'), false);
  await s.handlers['jade:remoteClose']();
  assert.equal(s.api.active(), false);
  await assert.rejects(s.api.fs('read', { path: 'x' }), /No remote project/);
});

test('open: a refused ssh shows a plain reason and leaves nothing connected', async () => {
  const s = setup({ makeEngine: fakeEngineFactory([], { failStart: true }) });
  await s.handlers['jade:remoteHostSave']({ alias: 'box' });
  await assert.rejects(s.handlers['jade:remoteOpen']({ alias: 'box', root: '/srv/x' }), /refused|ssh agent/i);
  assert.equal(s.api.active(), false);
});

test('terminal: output comes back as the same term events', async () => {
  const s = setup();
  await s.handlers['jade:remoteHostSave']({ alias: 'box' });
  await s.handlers['jade:remoteOpen']({ alias: 'box', root: '/srv/x' });
  const got = [];
  await s.api.runCommand('echo hi', (e) => got.push(e));
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(got.map((e) => e.type), ['start', 'out', 'end']);
  assert.deepEqual(got[1].lines, ['hi']);
});

test('staging the engine leaves out caches', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-'));
  try {
    const dst = stageEngine(path.join(__dirname, '..', '..', 'cli'), tmp);
    assert.ok(fs.existsSync(path.join(dst, '__init__.py')));
    assert.ok(!fs.readdirSync(dst).includes('__pycache__'));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('page helpers', () => {
  assert.equal(ui.hostLabel({ alias: 'b', user: 'me', port: 2222 }), 'me@b:2222');
  assert.equal(ui.hostChip({ state: 'connected' }).kind, 'pass');
  assert.equal(ui.hostChip({ error: 'x' }).kind, 'fail');
  assert.equal(ui.checkText({ python: '3.11.2', pythonOk: true, engine: null }).install, true);
  assert.equal(ui.checkText({ python: '3.11.2', pythonOk: true, engine: '2.6.0', upToDate: true, local: '2.6.0' }).install, false);
  assert.equal(ui.validRemotePath('/a/b'), true);
  assert.equal(ui.validRemotePath('a/b'), false);
  assert.equal(ui.validRemotePath('/a/../b'), false);
  assert.equal(ui.left(10000 + 65000, 10000), '1 min 05 s');
});
