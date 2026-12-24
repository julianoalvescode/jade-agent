'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const https = require('node:https');
const path = require('node:path');
const v = require('../src/lib/validate');
const { createAuth, isPrivateAddress, lanAddresses } = require('../src/lib/companionauth');
const { selfSigned } = require('../src/lib/selfcert');
const qr = require('../src/lib/qr');
const { register, CSP } = require('../src/companion');

const LOOP = ['127', '0', '0', '1'].join('.');

function clock(t = 1_000_000) { const c = () => t; c.add = (ms) => { t += ms; }; return c; }
function authFor(now) { let devices = []; return { auth: createAuth({ read: () => devices, write: (d) => { devices = d; }, now }), devices: () => devices }; }

test('pairing code: single use, 5 minutes, only the hash of a device token is stored', () => {
  const now = clock();
  const { auth, devices } = authFor(now);
  const p = auth.newPairing();
  const r = auth.redeem(p.token, 'My phone', '192.168.1.9');
  assert.ok(r.token && r.device.name === 'My phone');
  assert.ok(!JSON.stringify(devices()).includes(r.token));
  assert.equal(auth.redeem(p.token, 'x', '192.168.1.9').status, 401); // burned
  const p2 = auth.newPairing();
  now.add(5 * 60000 + 1);
  assert.equal(auth.redeem(p2.token, 'x', '192.168.1.10').status, 401); // expired
  assert.equal(auth.verify(r.token).id, r.device.id);
  assert.equal(auth.verify(r.token + 'x'), null);
  assert.equal(auth.verify(''), null);
});

test('wrong codes lock the address; revoke kills the token', () => {
  const now = clock();
  const { auth } = authFor(now);
  for (let i = 0; i < 5; i += 1) assert.equal(auth.redeem('nope' + i, 'x', '10.0.0.7').status, 401);
  const p = auth.newPairing();
  assert.equal(auth.redeem(p.token, 'x', '10.0.0.7').status, 429); // even the right code, from the locked address
  const ok = auth.redeem(p.token, 'x', '10.0.0.8');
  assert.ok(ok.token);
  assert.equal(auth.revoke(ok.device.id), true);
  assert.equal(auth.verify(ok.token), null);
  const a = auth.redeem(auth.newPairing().token, 'a', '10.0.0.9'); const b = auth.redeem(auth.newPairing().token, 'b', '10.0.0.9');
  auth.revokeAll();
  assert.equal(auth.verify(a.token), null); assert.equal(auth.verify(b.token), null);
});

test('request rate limit per device', () => {
  const now = clock();
  const { auth } = authFor(now);
  let ok = 0; for (let i = 0; i < 300; i += 1) if (auth.allow('d1')) ok += 1;
  assert.equal(ok, 240);
  now.add(61000);
  assert.equal(auth.allow('d1'), true);
});

test('only private addresses are served and offered', () => {
  for (const a of ['10.1.2.3', '192.168.0.4', '172.16.9.9', '172.31.0.1', '127.0.0.1', '::ffff:192.168.1.5', '::1']) assert.equal(isPrivateAddress(a), true, a);
  for (const a of ['8.8.8.8', '172.32.0.1', '100.64.0.1', '2001:db8::1', '', undefined]) assert.equal(isPrivateAddress(a), false, String(a));
  const list = lanAddresses({ eth0: [{ family: 'IPv4', address: '192.168.1.5', internal: false }, { family: 'IPv4', address: '8.8.4.4', internal: false }, { family: 'IPv4', address: '169.254.3.3', internal: false }, { family: 'IPv6', address: 'fe80::1', internal: false }] });
  assert.deepEqual(list.map((a) => a.address), ['192.168.1.5']);
});

test('self-signed certificate parses, names the address and is short lived', () => {
  const c = selfSigned('192.168.1.5');
  const x = new crypto.X509Certificate(c.cert);
  assert.match(x.subjectAltName, /IP Address:192\.168\.1\.5/);
  assert.ok(x.verify(x.publicKey));
  assert.ok(new Date(x.validTo) - Date.now() < 31 * 86400000);
  assert.throws(() => selfSigned('not-an-ip'));
});

test('qr: structure of the symbol (decoded with an external reader when it was written)', () => {
  const m = qr.encode('https://192.168.1.23:49152/#' + 'a'.repeat(43));
  assert.equal(m.length, 4 * Math.round((m.length - 17) / 4) + 17);
  const finder = (x, y) => { for (let i = 0; i < 7; i += 1) for (let j = 0; j < 7; j += 1) { const edge = i === 0 || j === 0 || i === 6 || j === 6; const core = i >= 2 && i <= 4 && j >= 2 && j <= 4; assert.equal(m[y + i][x + j], edge || core); } };
  finder(0, 0); finder(m.length - 7, 0); finder(0, m.length - 7);
  assert.equal(m[m.length - 8][8], true); // the always-dark module
  assert.ok(qr.toPath(m).startsWith('M'));
  assert.throws(() => qr.encode('x'.repeat(300)));
});

// -- the real server on the loopback address ---------------------------------------------------------------------------
function req(port, method, p, { cookie, body, headers } = {}) {
  return new Promise((resolve, reject) => {
    const r = https.request({ host: LOOP, port, method, path: p, rejectUnauthorized: false, headers: { host: `${LOOP}:${port}`, ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}), ...headers } }, (res) => {
      let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: t, json: () => JSON.parse(t) }));
    });
    r.on('error', reject); if (body) r.write(body); r.end();
  });
}

async function server() {
  let settings = {};
  const calls = []; const events = [];
  const api = register({
    handle: () => {}, send: (c, p) => events.push(p), readSettings: () => settings, writeSettings: (p) => { settings = { ...settings, ...p }; },
    call: async (type, payload) => { calls.push({ type, payload }); if (type === 'workspace_list') return { workspaces: [{ id: 'a1', name: 'w', branch: 'b', changed: 2 }] }; return {}; },
    validate: v, rendererDir: path.join(__dirname, '..', 'renderer'), interfaces: () => ({ lo: [{ family: 'IPv4', address: LOOP, internal: true }] }),
  });
  await api.start(LOOP);
  const port = api.state().port;
  const pair = async () => { const tok = api.newPairing().url.split('#')[1]; const r = await req(port, 'POST', '/api/pair', { body: JSON.stringify({ token: tok, name: 'T' }), headers: { 'x-jade-companion': '1' } }); return { r, cookie: (r.headers['set-cookie'] || [''])[0].split(';')[0] }; };
  return { api, port, calls, events, pair, settings: () => settings };
}

test('server: off until started, refuses addresses the user did not pick', async () => {
  const api = register({ handle: () => {}, send: () => {}, readSettings: () => ({}), writeSettings: () => {}, call: async () => ({}), validate: v, rendererDir: path.join(__dirname, '..', 'renderer'), interfaces: () => ({ lo: [{ family: 'IPv4', address: LOOP, internal: true }] }) });
  assert.equal(api.view().running, false);
  await assert.rejects(api.start('0.0.0.0'), /Pick one/);
  await assert.rejects(api.start('8.8.8.8'), /Pick one/);
});

test('server: page has a strict CSP and security headers; the API needs the cookie', async () => {
  const s = await server();
  try {
    const page = await req(s.port, 'GET', '/');
    assert.equal(page.status, 200);
    assert.equal(page.headers['content-security-policy'], CSP);
    assert.ok(!/unsafe-inline|unsafe-eval/.test(CSP));
    assert.equal(page.headers['x-content-type-options'], 'nosniff');
    assert.ok(!/<script>|onclick=|style=/.test(page.text)); // no inline code
    assert.equal((await req(s.port, 'GET', '/api/state')).status, 401);
    assert.equal((await req(s.port, 'GET', '/etc/passwd')).status, 404);
    assert.equal((await req(s.port, 'GET', '/', { headers: { host: 'evil.example' } })).status, 400);
  } finally { await s.api.stop(); }
});

test('server: pair, read state, approve, send; one-time code and CSRF checks', async () => {
  const s = await server();
  try {
    const { r, cookie } = await s.pair();
    assert.equal(r.status, 200);
    assert.match(r.headers['set-cookie'][0], /HttpOnly; Secure; SameSite=Strict/);
    s.api.feed({ event: 'approval_request', approval_id: 7, prompt: 'Run: ls', choices: ['y', 'n'] });
    s.api.feed({ event: 'history', sessions: [{ id: 's1', title: 'T', status: 'done', project: 'p', live: true }] });
    const st = (await req(s.port, 'GET', '/api/state', { cookie })).json();
    assert.equal(st.approvals[0].id, 7);
    assert.equal(st.workspaces[0].status, 'changed');
    assert.equal(st.session.live, true);
    // CSRF: no custom header, wrong origin
    assert.equal((await req(s.port, 'POST', '/api/send', { cookie, body: '{"text":"hi"}' })).status, 403);
    assert.equal((await req(s.port, 'POST', '/api/send', { cookie, body: '{"text":"hi"}', headers: { 'x-jade-companion': '1', origin: 'https://evil.example' } })).status, 403);
    const h = { 'x-jade-companion': '1' };
    assert.equal((await req(s.port, 'POST', '/api/send', { cookie, body: '{"text":"hello"}', headers: h })).status, 200);
    assert.equal((await req(s.port, 'POST', '/api/send', { cookie, body: '{"text":""}', headers: h })).status, 400);
    assert.deepEqual(s.calls.find((c) => c.type === 'send').payload, { text: 'hello', team: false });
    assert.equal((await req(s.port, 'POST', '/api/approve', { cookie, body: '{"approvalId":7,"answer":"a"}', headers: h })).status, 400); // only y or n
    assert.equal((await req(s.port, 'POST', '/api/approve', { cookie, body: '{"approvalId":99,"answer":"y"}', headers: h })).status, 404); // not an open request
    assert.equal((await req(s.port, 'POST', '/api/approve', { cookie, body: '{"approvalId":7,"answer":"y"}', headers: h })).status, 200);
    assert.deepEqual(s.calls.find((c) => c.type === 'approve').payload, { approval_id: 7, answer: 'y' });
    // the same code cannot pair a second phone
    const tok = s.api.newPairing().url.split('#')[1];
    const body = JSON.stringify({ token: tok });
    assert.equal((await req(s.port, 'POST', '/api/pair', { body, headers: h })).status, 200);
    assert.equal((await req(s.port, 'POST', '/api/pair', { body, headers: h })).status, 401);
    // revoke from the desktop side
    const id = s.api.auth.list()[0].id; s.api.auth.revoke(id);
    assert.equal((await req(s.port, 'GET', '/api/state', { cookie })).status, 401);
  } finally { await s.api.stop(); }
});

test('server: the phone can reach nothing else (no file, command or settings route)', async () => {
  const s = await server();
  try {
    const { cookie } = await s.pair();
    const h = { 'x-jade-companion': '1' };
    for (const p of ['/api/file', '/api/run', '/api/settings', '/api/yolo', '/api/access']) assert.equal((await req(s.port, 'POST', p, { cookie, body: '{}', headers: h })).status, 404, p);
  } finally { await s.api.stop(); }
});
