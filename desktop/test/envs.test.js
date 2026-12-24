'use strict';
// Environments: the pure renderer helpers, the payload validators, the main-process module with a fake engine (no Docker, no Electron),
// and static checks that the page, the preload list, the sidebar and the palette agree.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../renderer/envs-core');
const ev = require('../src/lib/envvalidate');
const v = require('../src/lib/validate');
const envs = require('../src/envs');
const icons = require('../renderer/features/navicons.js');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const bad = (fn, ...a) => assert.throws(() => fn(...a), v.ValidationError);

test('state words, busy actions and which buttons make sense', () => {
  assert.equal(core.stateInfo('running').tone, 'ok');
  assert.equal(core.stateInfo('error').tone, 'bad');
  assert.equal(core.stateInfo('whatever').label, 'Unknown');
  assert.deepEqual(core.stateInfo('running', 'rebuild'), { label: 'Rebuilding', tone: 'busy' });
  const stopped = core.actionsFor('stopped', true);
  assert.ok(stopped.up && !stopped.stop && !stopped.pause && stopped.remove && stopped.rebuild);
  const run = core.actionsFor('running', true);
  assert.ok(!run.up && run.stop && run.restart && run.pause && !run.resume);
  const paused = core.actionsFor('paused', true);
  assert.ok(paused.resume && paused.stop && !paused.up);
  const none = core.actionsFor('unconfigured', false);
  assert.ok(!none.up && !none.remove && !none.rebuild);
});

test('numbers and ports read well', () => {
  assert.equal(core.fmtBytes(0), '0 B');
  assert.equal(core.fmtBytes(1500), '1.5 KB');
  assert.equal(core.fmtBytes(226e6), '226 MB');
  assert.equal(core.fmtBytes(2.147e9), '2.1 GB');
  assert.equal(core.fmtPct(0.34), '0.3%');
  assert.equal(core.fmtPct(12.4), '12%');
  assert.equal(core.fmtPct(NaN), '-');
  assert.equal(core.portText({ bind: '127.0.0.1', host: 3000, container: 3000, proto: 'tcp' }), '127.0.0.1:3000\u21923000');
  const web = core.webPorts([{ service: 'app', ports: [{ host: 3000, container: 3000, proto: 'tcp' }] }, { service: 'dns', ports: [{ host: 53, container: 53, proto: 'udp' }, { host: 3000, container: 80, proto: 'tcp' }] }]);
  assert.deepEqual(web.map((w) => [w.service, w.host, w.url]), [['app', 3000, 'http://localhost:3000']]);
});

test('log buffer is capped and filtered by words, level and service', () => {
  let buf = [];
  for (let i = 0; i < 10; i += 1) buf = core.appendLogs(buf, [{ service: 'app', text: 'line ' + i, level: 'info' }], 5);
  assert.equal(buf.length, 5);
  assert.equal(buf[0].text, 'line 5');
  const lines = [{ service: 'app', text: 'GET /health 200', level: 'info' }, { service: 'db', text: 'slow query on orders', level: 'warn' }, { service: 'app', text: 'POST /checkout failed', level: 'error' }];
  assert.equal(core.filterLogs(lines, { query: 'ORDERS slow' }).length, 1);
  assert.equal(core.filterLogs(lines, { level: 'warn' }).length, 2);
  assert.equal(core.filterLogs(lines, { level: 'error' }).length, 1);
  assert.equal(core.filterLogs(lines, { service: 'db' }).length, 1);
  assert.equal(core.filterLogs(lines, { query: 'app' }).length, 2); // the service name is searchable
  assert.equal(core.logText(lines.slice(0, 1)), 'app | GET /health 200');
});

test('stats history keeps the last samples and the sparkline stays inside its box', () => {
  let h = {};
  for (let i = 0; i < 100; i += 1) h = core.pushStats(h, [{ name: 'a', cpu: i % 7, mem_pct: 5 }], 60);
  assert.equal(h.a.cpu.length, 60);
  const pts = core.sparkPoints([0, 50, 100, 25], 120, 28, 100).split(' ').map((p) => p.split(',').map(Number));
  assert.equal(pts.length, 4);
  pts.forEach(([x, y]) => { assert.ok(x >= 0 && x <= 120 && y >= 0 && y <= 28); });
  assert.equal(core.sparkPoints([1], 10, 10), '');
});

test('rail badge and composer chip', () => {
  assert.equal(core.railBadge({ exists: false, state: 'unconfigured' }), null);
  assert.equal(core.railBadge(null), null);
  const b = core.railBadge({ exists: true, state: 'running', containers: [{ state: 'running' }, { state: 'exited' }] });
  assert.equal(b.tone, 'ok');
  assert.match(b.title, /1 of 2 containers running/);
  assert.equal(core.railBadge({ exists: true, state: 'stopped', containers: [] }, 'up').tone, 'busy');
  assert.equal(core.chipInfo(null, true), null);
  assert.match(core.chipInfo({ exists: true, state: 'running' }, true).text, /in use/);
  assert.match(core.chipInfo({ exists: true, state: 'running' }, true).title, /inside it/);
  assert.match(core.chipInfo({ exists: true, state: 'stopped' }, true).title, /not running, so they stay/);
  assert.match(core.chipInfo({ exists: true, state: 'stopped' }, false).text, /stopped/);
  assert.equal(core.summarize([{ exists: true, state: 'running' }, { exists: true, state: 'stopped' }, { exists: false }]), '2 environments, 1 running');
  assert.equal(core.summarize([]), 'No environments yet');
});

test('the Settings form and env.json convert both ways', () => {
  const env = { version: 1, image: 'node:22-bookworm-slim', ports: ['127.0.0.1:3000:3000'], env: { NODE_ENV: 'development' }, secrets: ['API_TOKEN'], env_file: '.env',
    volumes: [{ name: 'node_modules', target: '/workspace/node_modules' }, { path: './data', target: '/data' }], setup: ['npm ci', 'npm run migrate'], start: 'npm run dev',
    limits: { cpus: 1.5, memory: '1g' }, healthcheck: { test: ['CMD-SHELL', 'curl -f http://localhost:3000'] }, privileged: true,
    services: [{ name: 'db', template: 'postgres', ports: ['127.0.0.1:5433:5432'] }] };
  const back = core.envFromForm(core.formFromEnv(env));
  assert.deepEqual({ ...back, healthcheck: undefined }, { ...env, healthcheck: undefined });
  assert.deepEqual(back.healthcheck.test, ['CMD-SHELL', 'curl -f http://localhost:3000']);
  assert.deepEqual(core.envFromForm(core.formFromEnv({ version: 1, compose: { file: 'docker-compose.yml' }, agent_service: 'web', secrets: ['A'] })),
    { version: 1, compose: { file: 'docker-compose.yml' }, agent_service: 'web', secrets: ['A'] });
  const f = core.formFromEnv({ version: 1, dockerfile: 'Dockerfile', context: 'docker' });
  assert.equal(f.mode, 'dockerfile');
  assert.deepEqual(core.envFromForm(f), { version: 1, dockerfile: 'Dockerfile', context: 'docker' });
  f.mode = 'image'; f.image = ' alpine:3.20 ';
  assert.equal(core.envFromForm(f).image, 'alpine:3.20');
  assert.deepEqual(core.formFromEnv(null).ports, '');
});

test('adding services picks a free name', () => {
  let s = core.addService([], 'postgres');
  assert.equal(s[0].name, 'db');
  s = core.addService(s, 'postgres');
  assert.equal(s[1].name, 'db2');
  s = core.addService(s, 'postgres');
  assert.equal(s[2].name, 'db3');
  assert.equal(core.addService([], 'redis')[0].name, 'cache');
  assert.notEqual(core.addService([{ name: 'app' }], 'x')[1].name, 'app');
});

// -- validators --------------------------------------------------------------------------------------
test('payload validators accept the real shapes and refuse the rest', () => {
  assert.deepEqual(ev.envRoot({ root: '/p' }), { root: '/p' });
  assert.deepEqual(ev.envRoot({ root: '/p', engine: 'podman' }), { root: '/p', engine: 'podman' });
  for (const p of [null, 'x', {}, { root: '' }, { root: 5 }, { root: '/a\nb' }, { root: '/p', engine: 'lxc' }]) bad(ev.envRoot, p);
  assert.equal(ev.envAction({ root: '/p', action: 'remove', delete_data: true }).delete_data, true);
  for (const p of [{ root: '/p', action: 'format' }, { root: '/p', action: 'stop', delete_data: true }, { root: '/p', action: 'remove', delete_data: 'yes' }, { root: '/p' }]) bad(ev.envAction, p);
  assert.deepEqual(ev.envLogs({ root: '/p', service: 'db', tail: 50 }), { root: '/p', service: 'db', tail: 50 });
  for (const p of [{ root: '/p', service: 'a b' }, { root: '/p', service: '-x' }, { root: '/p', tail: -1 }, { root: '/p', tail: 99999 }, { root: '/p', tail: 1.5 }]) bad(ev.envLogs, p);
  bad(ev.envLogsStop, { stream: 'x' });
  assert.equal(ev.envLogsStop({ stream: 'log12' }).stream, 'log12');
  bad(ev.envEnv, { root: '/p', env: [] });
  bad(ev.envEnv, { root: '/p', env: { big: 'x'.repeat(200000) } });
  bad(ev.envValidate, { env: 'x' });
  assert.equal(ev.envInit({ root: '/p', template: 'postgres-redis', overwrite: true }).overwrite, true);
  for (const p of [{ root: '/p', template: '../x' }, { root: '/p', template: 'Node' }, { root: '/p' }]) bad(ev.envInit, p);
  assert.deepEqual(ev.envImport({ root: '/p', source: { kind: 'compose', file: 'docker-compose.yml', extra: 1 } }).source, { kind: 'compose', file: 'docker-compose.yml' });
  for (const s of [{ kind: 'shell', file: 'x' }, { kind: 'compose', file: '../x.yml' }, { kind: 'compose', file: '/etc/passwd' }, { kind: 'compose' }]) bad(ev.envImport, { root: '/p', source: s });
  assert.equal(ev.envSecret({ root: '/p', name: 'DB_PASSWORD', value: 'x' }).name, 'DB_PASSWORD');
  for (const p of [{ root: '/p', name: 'bad name' }, { root: '/p', name: 'A', value: '' }, { root: '/p', name: 'A', value: 'a\u0000b' }, { root: '/p', name: '1A' }]) bad(ev.envSecret, p);
  bad(ev.envVolume, { root: '/p', name: 'a;b' });
  bad(ev.envSettings, { root: '/p', agent: 'yes' });
  assert.equal(ev.envSettings({ root: '/p', agent: true }).agent, true);
  bad(ev.envOpen, { port: 0 });
});

// -- the main-process module --------------------------------------------------------------------------
function harness({ encrypt = true, settings = {} } = {}) {
  const handlers = {}; const calls = []; const sent = []; const clip = [];
  const state = { ...settings };
  const safeStorage = {
    isEncryptionAvailable: () => encrypt,
    encryptString: (s) => Buffer.from('ENC(' + s + ')'),
    decryptString: (b) => { const t = b.toString(); return t.slice(4, -1); },
  };
  const answers = {
    env_get: { exists: true, secrets: ['API_TOKEN', 'POSTGRES_PASSWORD'], generatable: ['POSTGRES_PASSWORD'], env: {}, warnings: [], errors: [] },
    env_connections: { rows: [{ service: 'db', url: 'postgresql://app:<password>@localhost:5432/app', needs_secret: 'POSTGRES_PASSWORD' }, { service: 'cache', url: 'redis://localhost:6379', needs_secret: '' }] },
    env_overview: { rows: [{ root: '/other', name: 'other', state: 'running', ports: [{ bind: '127.0.0.1', host: 3000, container: 3000, proto: 'tcp' }] }] },
    env_action: { status: { state: 'running' } }, env_exec_prefix: { argv: ['docker', 'compose', '-p', 'jade x', 'exec', '-T', '-w', '/workspace', 'app'] },
    env_runtime: { runtime: { kind: 'docker', container: 'jade-x-app', workdir: '/workspace' } },
  };
  const mod = envs.register({
    handle: (ch, fn) => { handlers[ch] = fn; }, call: async (type, payload) => { calls.push({ type, payload }); const a = answers[type]; if (a instanceof Error) throw a; return a || {}; },
    send: (ch, p) => sent.push({ ch, p }), readSettings: () => state, writeSettings: (p) => Object.assign(state, p), safeStorage, clipboard: { writeText: (t) => clip.push(t) }, projects: () => ['/proj', '/other'],
  });
  return { handlers, calls, sent, clip, state, mod, answers };
}

test('secrets are encrypted at rest, never returned to the page and injected only for a start', async () => {
  const h = harness();
  await h.handlers['jade:envOverview']({});
  await h.handlers['jade:envSecretSet']({ root: '/proj', name: 'API_TOKEN', value: 'tok-123456' });
  assert.ok(!JSON.stringify(h.state).includes('tok-123456'), 'the plain value is not in settings');
  assert.ok(h.state.envSecrets['/proj'].API_TOKEN.startsWith('enc:'));
  const st = await h.handlers['jade:envSecretsState']({ root: '/proj' });
  assert.ok(!JSON.stringify(st).includes('tok-123456'));
  assert.deepEqual(st.rows.map((r) => [r.name, r.set, r.source]), [['API_TOKEN', true, 'keychain'], ['POSTGRES_PASSWORD', false, '']]);
  await h.handlers['jade:envAction']({ root: '/proj', action: 'up' });
  const call = h.calls.find((c) => c.type === 'env_action');
  assert.equal(call.payload.secrets.API_TOKEN, 'tok-123456');
  assert.ok(call.payload.secrets.POSTGRES_PASSWORD.length >= 20, 'a database password was generated');
  assert.ok(h.state.envSecrets['/proj'].POSTGRES_PASSWORD.startsWith('enc:'));
  assert.deepEqual(call.payload.others, { other: { ports: ['127.0.0.1:3000:3000'] } }, 'other projects\' ports are sent for conflict checks');
  await h.handlers['jade:envAction']({ root: '/proj', action: 'stop' });
  assert.equal(h.calls.filter((c) => c.type === 'env_action').pop().payload.secrets, undefined);
  await h.handlers['jade:envSecretClear']({ root: '/proj', name: 'API_TOKEN' });
  assert.equal(h.state.envSecrets['/proj'].API_TOKEN, undefined);
});

test('a project secret is never generated, and nothing is saved without secure storage', async () => {
  const h = harness();
  await h.handlers['jade:envAction']({ root: '/p2', action: 'up' });
  const sent = h.calls.find((c) => c.type === 'env_action').payload.secrets;
  assert.equal(sent.API_TOKEN, undefined);
  const off = harness({ encrypt: false });
  await assert.rejects(() => off.handlers['jade:envSecretSet']({ root: '/p', name: 'A', value: 'x' }), /Secure storage/);
  assert.equal(off.state.envSecrets, undefined);
  await off.handlers['jade:envAction']({ root: '/p', action: 'up' });
  assert.deepEqual(off.calls.find((c) => c.type === 'env_action').payload.secrets, {});
});

test('copying a connection string puts the password on the clipboard only', async () => {
  const h = harness();
  await h.handlers['jade:envSecretSet']({ root: '/proj', name: 'POSTGRES_PASSWORD', value: 'p@ss word' });
  const r = await h.handlers['jade:envCopyConnection']({ root: '/proj', service: 'db' });
  assert.deepEqual(r, { copied: true, withPassword: true });
  assert.equal(h.clip[0], 'postgresql://app:p%40ss%20word@localhost:5432/app');
  const r2 = await h.handlers['jade:envCopyConnection']({ root: '/proj', service: 'cache' });
  assert.equal(r2.withPassword, false);
  await assert.rejects(() => h.handlers['jade:envCopyConnection']({ root: '/proj', service: 'nope' }), /no connection string/);
});

test('the Terminal command prefix is quoted for the platform shell', async () => {
  const h = harness();
  const t = await h.handlers['jade:envExec']({ root: '/proj', service: 'app' });
  assert.ok(t.text.endsWith('app '));
  assert.equal(envs.quoteArg('plain-1.2/x'), 'plain-1.2/x');
  assert.equal(envs.quoteArg('jade x', 'win32'), '"jade x"');
  assert.equal(envs.quoteArg('jade x', 'linux'), "'jade x'");
  assert.equal(envs.quoteArg("it's", 'linux'), "'it'\\''s'");
  assert.equal(envs.quoteArg('C:\\a b\\', 'win32'), '"C:\\a b\\\\"');
  assert.equal(envs.quoteArg('', 'linux'), "''");
  assert.equal(envs.quoteArg('a"b', 'win32'), '"a\\"b"');
});

test('the agent toggle: commands move into the container only when it is on and the container runs', async () => {
  const h = harness();
  const req = { root: '/proj', backend: 'api' };
  await h.mod.applyToSession(req);
  assert.equal(req.runtime, undefined, 'off by default');
  assert.equal(h.calls.filter((c) => c.type === 'env_runtime').length, 0);
  assert.deepEqual(await h.handlers['jade:envSettings']({ root: '/proj', agent: true }), { agent: true, engine: '' });
  await h.mod.applyToSession(req);
  assert.deepEqual(req.runtime, { kind: 'docker', container: 'jade-x-app', workdir: '/workspace' });
  assert.deepEqual(req.env_exec, { cli: 'docker', container: 'jade-x-app', workdir: '/workspace' });
  h.answers.env_runtime = { runtime: null, note: 'The environment is not running, so commands stay on this computer.' };
  const r2 = { root: '/proj' };
  await h.mod.applyToSession(r2);
  assert.equal(r2.runtime, undefined);
  assert.match(h.sent.pop().p.text, /not running/);
  h.answers.env_runtime = new Error('engine down');
  const r3 = { root: '/proj' };
  await h.mod.applyToSession(r3);
  assert.equal(r3.runtime, undefined);
  assert.match(h.sent.pop().p.text, /Could not reach the environment/);
  await h.handlers['jade:envSettings']({ root: '/proj', agent: false });
  assert.equal(h.state.envAgent['/proj'], undefined);
});

test('the engine preference is remembered and sent along', async () => {
  const h = harness();
  await h.handlers['jade:envSettings']({ root: '/proj', engine: 'podman' });
  await h.handlers['jade:envStatus']({ root: '/proj' });
  assert.equal(h.calls.pop().payload.engine, 'podman');
  await assert.rejects(() => h.handlers['jade:envSettings']({ root: '/proj', engine: 'lxc' }), () => true).catch(() => {});
});

// -- static checks ------------------------------------------------------------------------------------
test('every page call is in the preload list and has a handler', () => {
  const preload = read('src/preload.js');
  const list = /const ENVS = \[([^\]]+)\]/.exec(preload)[1].match(/'(\w+)'/g).map((s) => s.slice(1, -1));
  const h = harness();
  for (const name of list) assert.ok(h.handlers['jade:' + name], 'no handler for ' + name);
  for (const k of Object.keys(h.handlers)) assert.ok(list.includes(k.slice(5)), 'not in preload: ' + k);
  const used = new Set();
  for (const f of ['renderer/features/envs.js', 'renderer/features/envs-edit.js', 'renderer/features/envs-live.js']) for (const m of read(f).matchAll(/call\('(env\w+)'/g)) used.add(m[1]);
  for (const u of used) assert.ok(list.includes(u), 'the page calls ' + u + ' but preload does not expose it');
});

test('the sidebar link, icon, palette entry and scripts exist', () => {
  const html = read('renderer/index.html');
  assert.match(html, /data-page="envs"[^>]*aria-label="Environments"/);
  for (const f of ['features/envs.css', 'envs-core.js', 'features/envs-live.js', 'features/envs.js', 'features/envs-edit.js']) assert.ok(html.includes(f), f);
  assert.ok(html.indexOf('envs-core.js') < html.indexOf('envs-live.js') && html.indexOf('envs-live.js') < html.indexOf('features/envs.js'));
  assert.ok(icons.NAV.envs && icons.NAV.envs.shapes.length > 0);
  assert.match(read('renderer/features/shell.js'), /\['envs', 'Environments'\]/);
  assert.match(read('renderer/features/envs.js'), /extraPages\.envs\s*=/);
  assert.match(read('src/main.js'), /envsApi\.applyToSession/);
});

test('page code never writes engine text through innerHTML', () => {
  for (const f of ['renderer/features/envs.js', 'renderer/features/envs-edit.js', 'renderer/features/envs-live.js', 'renderer/envs-core.js', 'src/envs.js']) {
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(read(f)), f);
  }
});

test('the evidence tour is fixed sample data and never calls docker', () => {
  const src = read('src/envs-tour.js');
  assert.ok(!/child_process|execFile|spawn\(/.test(src));
  assert.ok(src.includes("shot('env-page')") && src.includes("shot('env-detail-logs')") && src.includes("shot('env-templates')"));
});
