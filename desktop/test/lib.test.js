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

const SHOT_TABLE = 'Resumo do dia, direto da sessão:\n| Horário | Frente | O que foi feito |\n|---|---|---|\n| 09:00 | **Chat** | Corrigi o `parse()` das tabelas |\n| 10:30 | Agentes | Cards com `markdown.js` |';
const textOf = (cs) => cs.map((c) => (c.v !== undefined ? c.v : textOf(c.c || []))).join('');

test('markdown: the GitHub table from the screenshot becomes a table (even right after a text line)', () => {
  const ast = md.parse(SHOT_TABLE);
  assert.deepEqual(ast.map((b) => b.t), ['p', 'table']);
  const t = ast[1];
  assert.deepEqual(t.head.map(textOf), ['Horário', 'Frente', 'O que foi feito']);
  assert.equal(t.rows.length, 2);
  assert.equal(t.rows[0][1][0].t, 'strong');
  assert.equal(t.rows[0][2][1].t, 'code');
  assert.equal(t.rows[0][2][1].v, 'parse()');
  assert.equal(t.rows[1][2][1].v, 'markdown.js');
});

test('markdown: table alignment, escaped pipe, missing cells and rows without outer pipes', () => {
  const t = md.parse('| a | b | c |\n|:---|:---:|---:|\n| 1 \\| x | `y` | 3 |\n| only |').find((b) => b.t === 'table');
  assert.deepEqual(t.align, ['left', 'center', 'right']);
  assert.equal(textOf(t.rows[0][0]), '1 | x');
  assert.deepEqual(t.rows[1].map(textOf), ['only', '', '']);
  const bare = md.parse('a | b\n--|--\n1 | 2')[0];
  assert.equal(bare.t, 'table');
  assert.deepEqual(bare.rows[0].map(textOf), ['1', '2']);
  assert.equal(md.parse('| a | b |\n|---|\n| 1 | 2 |')[0].t, 'p'); // column counts differ: not a table
});

test('markdown: a half-received table never throws and becomes a table once complete', () => {
  const full = SHOT_TABLE;
  for (let n = 0; n <= full.length; n += 1) assert.doesNotThrow(() => md.parse(full.slice(0, n)));
  assert.deepEqual(md.parse('| h1 | h2 |').map((b) => b.t), ['p']);
  assert.deepEqual(md.parse('| h1 | h2 |\n|---|').map((b) => b.t), ['p']);
  const part = md.parse('| h1 | h2 |\n|---|---|\n| 1 | **b');
  assert.equal(part[0].t, 'table');
  assert.deepEqual(part[0].rows[0].map(textOf), ['1', '**b']);
  assert.equal(md.parse('| h1 | h2 |\n|---|---|\n| 1 | 2 |')[0].rows.length, 1);
});

test('markdown: task lists, strike, nested and numbered lists, quotes, rules, autolinks, fences', () => {
  const l = md.parse('- [ ] todo\n- [x] done\n  - nested **b**\n\n5. five\n6. six')[0];
  assert.deepEqual(l.items.map((i) => i.task), [false, true]);
  assert.equal(l.items[1].sub[0].items.length, 1);
  assert.equal(md.parse('5. five\n6. six')[0].start, 5);
  assert.equal(md.parse('~~old~~ new')[0].c[0].t, 'del');
  const q = md.parse('> quoted\n> - a\n> - b')[0];
  assert.equal(q.t, 'quote');
  assert.deepEqual(q.b.map((b) => b.t), ['p', 'list']);
  assert.deepEqual(md.parse('###### h6\n\n***')[0].level, 6);
  assert.equal(md.parse('***')[0].t, 'hr');
  const links = md.parse('see https://example.com/a. and <https://x.dev/y> and http://bad.com and javascript:alert(1)')[0].c.filter((n) => n.t === 'link').map((n) => n.href);
  assert.deepEqual(links, ['https://example.com/a', 'https://x.dev/y']);
  assert.equal(md.parse('```c#\nint a;\n```')[0].lang, 'c#');
  assert.equal(md.parse('a\\*b\\*')[0].c[0].v, 'a*b*');
});

test('markdown: render builds a scrollable table wrapper with DOM only', () => {
  const made = [];
  const mk = (tag) => { const e = { tag, children: [], className: '', attrs: {}, dataset: {}, setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); return c; }, addEventListener() {}, get firstChild() { return this.children[0] || null; }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); } }; made.push(e); return e; };
  const doc = { createElement: mk, createTextNode: (v) => ({ text: v }) };
  const host = mk('div');
  md.render(doc, md.parse(SHOT_TABLE), host, {});
  const wrap = host.children[1];
  assert.equal(wrap.className, 'md-table');
  assert.equal(wrap.children[0].tag, 'table');
  assert.equal(made.filter((e) => e.tag === 'th').length, 3);
  assert.equal(made.filter((e) => e.tag === 'td').length, 6);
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
