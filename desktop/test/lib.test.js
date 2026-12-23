'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { redact, scrub } = require('../src/lib/redact');
const { allowExternal, isOwnPage } = require('../src/lib/urlallow');
const { JsonLines } = require('../src/lib/jsonl');
const v = require('../src/lib/validate');
const md = require('../renderer/markdown');
const { candidates, parseVersion, atLeast310, findPython } = require('../src/lib/engine');

const KEY = 'sk-ant-' + 'A1b2C3d4E5f6G7h8I9j0';

test('redact removes key-like text and keeps the rest', () => {
  for (const s of [KEY, 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz', 'api_key=abcd1234efgh5678', 'ghp_' + 'a'.repeat(30), 'AKIA' + 'A'.repeat(16)]) {
    assert.match(redact(s), /\[REDACTED\]/);
  }
  assert.ok(!redact('my key is ' + KEY).includes(KEY));
  assert.equal(redact('plain text'), 'plain text');
});

test('scrub walks nested values', () => {
  const out = scrub({ a: [KEY, { b: 'x ' + KEY }], n: 5, ok: true });
  assert.ok(!JSON.stringify(out).includes(KEY));
  assert.equal(out.n, 5);
});

test('external URL allowlist', () => {
  assert.equal(allowExternal('https://github.com/julianoalvescode/jade-agent'), 'https://github.com/julianoalvescode/jade-agent');
  assert.equal(allowExternal('https://www.python.org/downloads/'), 'https://www.python.org/downloads/');
  for (const bad of ['http://github.com/x', 'javascript:alert(1)', 'file:///C:/Windows/system32', 'https://evil.com', 'https://github.com.evil.com/x',
    'https://user:pw@github.com/x', 'https://github.com:8443/x', 'https://127.0.0.1/', 'https://github.com/a b', '', null, 5, 'data:text/html,hi',
    'https://github.com/\u0000', 'https://' + 'a'.repeat(3000) + '.com']) {
    assert.equal(allowExternal(bad), null, String(bad).slice(0, 40));
  }
});

test('own page check', () => {
  const page = 'file:///C:/app/renderer/index.html';
  assert.equal(isOwnPage('file:///C:/app/renderer/index.html#x', page), true);
  assert.equal(isOwnPage('file:///C:/app/renderer/other.html', page), false);
  assert.equal(isOwnPage('https://github.com', page), false);
});

test('JSONL parser handles split chunks, bad lines and non-events', () => {
  const got = []; const bad = [];
  const p = new JsonLines((e) => got.push(e), (w) => bad.push(w));
  p.feed('{"event":"a","n":1}\n{"event":"b"');
  p.feed(',"n":2}\n\nnot json\n[1]\n{"x":1}\n{"event":"c"}\r\n');
  assert.deepEqual(got.map((e) => e.event), ['a', 'b', 'c']);
  assert.equal(bad.length, 3);
  const big = new JsonLines(() => assert.fail('no event'), (w) => bad.push(w));
  big.feed('x'.repeat(5 * 1024 * 1024));
  assert.ok(bad.includes('line too long'));
  const after = []; const q = new JsonLines((e) => after.push(e));
  q.dropping = true; q.feed('rest of a huge line\n{"event":"ok"}\n');
  assert.deepEqual(after.map((e) => e.event), ['ok']);
});

test('validate: start session', () => {
  assert.deepEqual(v.startSession({ root: 'C:\\p', backend: 'codex', access: 'edit' }), { root: 'C:\\p', access: 'edit', memory: true, backend: 'codex' });
  assert.throws(() => v.startSession({ root: 'C:\\p', access: 'yolo' }), v.ValidationError); // no confirmation
  assert.equal(v.startSession({ root: 'p', access: 'yolo', yoloConfirmed: true }).access, 'yolo');
  for (const bad of [null, [], 'x', { root: '' }, { root: 5 }, { root: 'p', backend: 'gemini' }, { root: 'p', access: 'root' }, { root: 'a\u0000b' }, { root: 'x'.repeat(2000) },
    { root: 'p', model: 5 }]) {
    assert.throws(() => v.startSession(bad), v.ValidationError, JSON.stringify(bad)?.slice(0, 40));
  }
});

test('validate: send, approve, backend, access, history, settings', () => {
  assert.deepEqual(v.send({ text: 'hi', team: true }), { text: 'hi', team: true });
  for (const bad of [{ text: '' }, { text: '   ' }, { text: 5 }, { text: 'x'.repeat(200001) }, null]) assert.throws(() => v.send(bad), v.ValidationError);
  assert.deepEqual(v.approve({ approvalId: 3, answer: 'y' }), { approval_id: 3, answer: 'y' });
  for (const bad of [{ approvalId: '3', answer: 'y' }, { approvalId: 0, answer: 'y' }, { approvalId: 1.5, answer: 'y' }, { approvalId: 1, answer: 5 }, { approvalId: 1, answer: 'x'.repeat(3000) }]) {
    assert.throws(() => v.approve(bad), v.ValidationError);
  }
  assert.equal(v.backend({ backend: 'kiro' }).backend, 'kiro');
  assert.throws(() => v.backend({ backend: 'gemini' }), v.ValidationError);
  assert.equal(v.remember({ backend: 'auto' }).backend, 'auto');
  assert.throws(() => v.access({ access: 'yolo' }), v.ValidationError);
  assert.equal(v.access({ access: 'yolo', yoloConfirmed: true }).access, 'yolo');
  assert.deepEqual(v.history({ sessionId: '20261223-150000' }), { session_id: '20261223-150000' });
  assert.deepEqual(v.history(undefined), {});
  assert.throws(() => v.history({ sessionId: '../../etc/passwd' }), v.ValidationError);
  assert.deepEqual(v.settings({ pythonPath: 'C:\\Python312\\python.exe' }), { pythonPath: 'C:\\Python312\\python.exe' });
  assert.throws(() => v.settings({ apiKey: KEY }), v.ValidationError);
  assert.throws(() => v.settings({ __proto__x: 1, pythonPath: 5 }), v.ValidationError);
  assert.deepEqual(v.rootOnly(undefined), {});
  assert.throws(() => v.rootOnly('x'), v.ValidationError);
});

test('markdown: raw HTML and unsafe links are never kept', () => {
  const ast = md.parse('<script>alert(1)</script> and [x](javascript:alert(1)) and [ok](https://github.com/a) and [ftp](ftp://a.b/c)');
  const json = JSON.stringify(ast);
  assert.ok(!/"t":"html"/.test(json));
  const links = [];
  (function walk(n) { if (Array.isArray(n)) n.forEach(walk); else if (n && typeof n === 'object') { if (n.t === 'link') links.push(n.href); Object.values(n).forEach(walk); } })(ast);
  assert.deepEqual(links, ['https://github.com/a']);
  assert.ok(json.includes('<script>alert(1)</script>')); // kept as text; render() uses textContent
  assert.equal(md.safeHref('https://user:pw@x.com/'), null);
  assert.equal(md.safeHref('http://x.com/'), null);
});

test('markdown: blocks', () => {
  const ast = md.parse('# T\n\nHello **bold** and `code`.\n\n- a\n- b\n\n1. x\n2. y\n\n```js\nconst a = 1;\n```\n\n| h1 | h2 |\n|----|----|\n| 1 | 2 |\n\n> q\n\n---');
  assert.deepEqual(ast.map((b) => b.t), ['h', 'p', 'list', 'list', 'codeblock', 'table', 'quote', 'hr']);
  assert.equal(ast[2].ordered, false);
  assert.equal(ast[3].ordered, true);
  assert.equal(ast[4].v, 'const a = 1;');
  assert.equal(ast[5].rows.length, 1);
});

test('markdown: an unfinished streamed code block does not break', () => {
  const ast = md.parse('text\n\n```py\nprint(1)');
  assert.equal(ast[1].t, 'codeblock');
  assert.equal(ast[1].v, 'print(1)');
});

test('python discovery order and version check', () => {
  assert.deepEqual(candidates('C:\\py.exe', 'win32', {}).slice(0, 3), [['C:\\py.exe'], ['py', '-3'], ['python']]);
  assert.deepEqual(candidates(null, 'linux', { JADE_PYTHON: '/opt/py' }), [['/opt/py'], ['python3'], ['python']]);
  assert.deepEqual(parseVersion('3.12.10\n'), [3, 12, 10]);
  assert.equal(atLeast310([3, 9, 18]), false);
  assert.equal(atLeast310([3, 10, 0]), true);
  // The first launcher on this OS that answers wins (py -3 on Windows, python3 elsewhere).
  const [first, ...firstArgs] = candidates(null)[0];
  const probe = (cmd) => (cmd === first ? { status: 0, stdout: '3.12.1\n' } : { status: 9009, stdout: '' });
  assert.deepEqual(findPython(null, probe), { cmd: first, args: firstArgs, version: '3.12.1' });
  assert.equal(findPython(null, () => ({ status: 0, stdout: 'Python was not found; run without arguments to install from the Microsoft Store' })), null);
  assert.equal(findPython(null, () => { throw new Error('ENOENT'); }), null);
  assert.equal(findPython(null, () => ({ status: 0, stdout: '3.9.7' })), null);
});
