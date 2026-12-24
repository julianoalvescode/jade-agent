'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../src/lib/verify');
const v = require('../src/lib/validate');
const R = require('../renderer/features/verify');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('preview URL allowlist: only local http with a port', () => {
  for (const ok of ['http://localhost:3000', 'http://127.0.0.1:5173/app?x=1', 'http://[::1]:8080/', 'http://LOCALHOST:80/', 'http://localhost/']) assert.ok(L.allowPreviewUrl(ok), ok);
  const no = ['https://localhost:3000', 'http://localhost:0', 'http://localhost:70000', 'http://127.0.0.2:3000', 'http://0.0.0.0:3000',
    'http://localhost.evil.com:3000', 'http://evil.com:3000', 'http://user:pw@localhost:3000', 'http://localhost@evil.com:3000', 'http://localhost:3000@evil.com',
    'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,hi', 'ftp://localhost:21', 'http://localhost:3000/ a', '', 'localhost:3000', 42, null, undefined, 'http://' + 'a'.repeat(3000)];
  for (const bad of no) assert.equal(L.allowPreviewUrl(bad), null, String(bad).slice(0, 40));
});

test('URL bar input is normalized, then checked by the same allowlist', () => {
  assert.equal(L.parsePreviewInput('3000'), 'http://localhost:3000/');
  assert.equal(L.parsePreviewInput(':5173'), 'http://localhost:5173/');
  assert.equal(L.parsePreviewInput('localhost:3000/x'), 'http://localhost:3000/x');
  
  for (const bad of ['evil.com', 'http://evil.com:3000', '99999', 'https://localhost:3000', '', '   ', null]) assert.equal(L.parsePreviewInput(bad), null, String(bad));
});

test('preview sub-requests: local http and ws only', () => {
  for (const ok of ['http://localhost:3000/a.js', 'ws://127.0.0.1:5173/hmr', 'data:image/png;base64,AA==', 'blob:http://localhost:3000/x']) assert.ok(L.allowPreviewRequest(ok), ok);
  for (const bad of ['https://cdn.example.com/x.js', 'http://example.com/x', 'wss://localhost:3000/', 'https://localhost:3000/', 'http://localhost.evil.com/', 'file:///c:/x', 'ftp://localhost/']) assert.ok(!L.allowPreviewRequest(bad), bad);
});

test('command validator accepts one typed line only', () => {
  assert.deepEqual(L.checkCommand('  npm run dev  '), { ok: true, command: 'npm run dev' });
  assert.ok(L.checkCommand('echo "a\tb"').ok);
  for (const bad of ['', '   ', 'a\nb', 'a\r\nb', 'a\u0000b', 'a\u001b[31mb', 'x'.repeat(4001), 5, null, {}]) assert.equal(L.checkCommand(bad).ok, false, JSON.stringify(bad).slice(0, 30));
});

test('payload validators reject bad previews and commands', () => {
  assert.deepEqual(v.previewOpen({ url: '3000' }), { url: 'http://localhost:3000/' });
  assert.throws(() => v.previewOpen({ url: 'https://example.com' }), v.ValidationError);
  assert.throws(() => v.previewOpen('http://localhost:3000'), v.ValidationError);
  assert.deepEqual(v.previewBounds({ visible: true, x: 1.4, y: 2, width: 300, height: 200 }), { visible: true, x: 1, y: 2, width: 300, height: 200 });
  assert.throws(() => v.previewBounds({ visible: 'yes', x: 0, y: 0, width: 1, height: 1 }), v.ValidationError);
  assert.throws(() => v.previewBounds({ visible: true, x: -1, y: 0, width: 1, height: 1 }), v.ValidationError);
  assert.throws(() => v.previewBounds({ visible: true, x: NaN, y: 0, width: 1, height: 1 }), v.ValidationError);
  assert.deepEqual(v.previewNav({ action: 'reload' }), { action: 'reload' });
  assert.throws(() => v.previewNav({ action: 'goto' }), v.ValidationError);
  assert.deepEqual(v.runCommand({ command: ' git status ' }), { command: 'git status' });
  assert.throws(() => v.runCommand({ command: 'a\nb' }), v.ValidationError);
  assert.throws(() => v.runCommand({}), v.ValidationError);
  assert.throws(() => v.runCommand(null), v.ValidationError);
});

test('the environment of a command has no Jade or cloud secrets', () => {
  const env = L.cleanEnv({
    PATH: '/bin', HOME: '/h', Path: 'C:\\x', USERPROFILE: 'C:\\u', TEMP: 'C:\\t', NODE_ENV: 'dev', SystemRoot: 'C:\\Windows',
    JADE_CONFIG_DIR: 'x', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--x', ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'k', GITHUB_TOKEN: 't', GH_TOKEN: 't',
    AZURE_DEVOPS_EXT_PAT: 'p', AWS_SECRET_ACCESS_KEY: 's', MY_SECRET: 's', DB_PASSWORD: 'p', NPM_TOKEN: 't', SSH_AUTH_SOCK: 'x', SYSTEM_ACCESSTOKEN: 't', CLAUDE_CODE_OAUTH_TOKEN: 't',
    SOME_API_KEY: 'k', GIT_ASKPASS: 'x',
  });
  assert.deepEqual(Object.keys(env).sort(), ['GIT_ASKPASS', 'HOME', 'NODE_ENV', 'PATH', 'Path', 'SystemRoot', 'TEMP', 'USERPROFILE']);
});

test('output buffer keeps the last 5000 lines and handles \\r and \\r\\n', () => {
  const b = new L.OutputBuffer();
  const big = Array.from({ length: 6000 }, (_, i) => 'line' + i).join('\n') + '\n';
  const r = b.push(big);
  assert.equal(b.lines.length, 5000);
  assert.equal(b.lines[0], 'line1000');
  assert.equal(b.lines[4999], 'line5999');
  assert.equal(r.over, 1000);
  assert.equal(r.done.length, 6000);

  const p = new L.OutputBuffer();
  p.push('10%\r50%\r100%');
  assert.equal(p.cur, '100%');
  p.push('\r\nnext\r');
  p.push('\nend');
  assert.deepEqual(p.lines, ['100%', 'next']);
  assert.equal(p.cur, 'end');
  assert.equal(p.text(), '100%\nnext\nend');

  const long = new L.OutputBuffer();
  long.push('x'.repeat(10000));
  assert.equal(long.cur.length, 4000);
});

test('ANSI is stripped for the AI and mapped to classes for the screen', () => {
  assert.equal(L.stripAnsi('\u001b[31mred\u001b[0m \u001b]0;title\u0007ok \u001b[2K\u001b[1Gdone'), 'red ok done');
  assert.equal(L.tailText('a\nb\nc\nd', 2), 'c\nd');
  assert.equal(L.tailText('x'.repeat(100), 10, 10), 'x'.repeat(10));
  assert.deepEqual(R.parseAnsi('plain'), [{ text: 'plain', cls: '' }]);
  assert.deepEqual(R.parseAnsi('\u001b[1;31mERR\u001b[0m ok'), [{ text: 'ERR', cls: 'an-1 an-b' }, { text: ' ok', cls: '' }]);
  assert.deepEqual(R.parseAnsi('\u001b[92mgo\u001b[39m!\u001b[K'), [{ text: 'go', cls: 'an-10' }, { text: '!', cls: '' }]);
  assert.deepEqual(R.parseAnsi('\u001b[38;5;200mpink\u001b[0m'), [{ text: 'pink', cls: '' }]);
  assert.deepEqual(R.parseAnsi(''), []);
});

test('dev server URLs in tool output are found', () => {
  assert.deepEqual(R.findDevUrls('  Local:   http://localhost:5173/\n  Network: http://192.168.1.2:5173/'), ['http://localhost:5173/']);
  assert.deepEqual(R.findDevUrls('ready on http://0.0.0.0:3000, also http://127.0.0.1:3000.'), ['http://localhost:3000', 'http://127.0.0.1:3000']);
  assert.deepEqual(R.findDevUrls('\u001b[36mhttp://localhost:8080/app\u001b[0m'), ['http://localhost:8080/app']);
  assert.deepEqual(R.findDevUrls('http://[::1]:4000/ http://localhost:99999 https://localhost:3000 http://localhost'), ['http://[::1]:4000/']);
  assert.deepEqual(R.findDevUrls(''), []);
});

test('command history walks with Up and Down and keeps the draft', () => {
  const h = R.makeHistory(3);
  assert.equal(h.prev('x'), null);
  ['a', 'b', 'b', 'c', 'd'].forEach((c) => h.add(c));
  assert.deepEqual(h.items, ['b', 'c', 'd']);
  assert.equal(h.prev('draft'), 'd');
  assert.equal(h.prev('d'), 'c');
  assert.equal(h.prev('c'), 'b');
  assert.equal(h.prev('b'), 'b');
  assert.equal(h.next(), 'c');
  assert.equal(h.next(), 'd');
  assert.equal(h.next(), 'draft');
  assert.equal(h.next(), null);
});

test('the preview view is locked down in the main process', () => {
  const src = read('src/verify.js');
  for (const flag of ["partition: PARTITION", 'contextIsolation: true', 'nodeIntegration: false', 'sandbox: true', 'webSecurity: true', 'webviewTag: false', 'allowRunningInsecureContent: false']) assert.ok(src.includes(flag), flag);
  assert.ok(src.includes("'persist:jade-preview'"));
  assert.ok(!/preload/.test(src.replace(/\/\/.*$/gm, '')), 'the preview has no preload');
  for (const h of ['setPermissionRequestHandler', 'setPermissionCheckHandler', 'setWindowOpenHandler', "'will-navigate'", "'will-redirect'", 'onBeforeRequest', 'will-download']) assert.ok(src.includes(h), h);
  const code = src.replace(/\/\/.*$/gm, '');
  assert.ok((code.match(/shell:\s*true/g) || []).length === 1, 'shell:true appears once, for the typed command');
  assert.ok(src.includes('taskkill') && src.includes("'/T'"));
  assert.ok(src.includes('cleanEnv(process.env)'));
  // every IPC of this module goes through main.js's validated handle(); none uses ipcMain directly
  assert.ok(!/ipcMain/.test(src));
  const main = read('src/main.js');
  assert.ok(main.includes('verify.isPreviewSession(contents.session)'));
});

test('the main window CSP is not loosened and the new renderer file builds nodes safely', () => {
  const html = read('renderer/index.html');
  const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)[1].replace(' frame-src jade-editor://app jade-artifact://a;', ''); // the code editor frame and the sandboxed artifact frames are the allowed additions (test/editor.test.js, test/claude.test.js)
  assert.ok(csp.includes("default-src 'none'") && csp.includes("connect-src 'none'") && !/frame-src|child-src|http:/.test(csp));
  const js = read('renderer/features/verify.js');
  assert.ok(!/\.innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(js));
  assert.ok(!js.includes('<webview') && !html.includes('<webview') && !html.includes('<iframe'));
  const pre = read('src/preload.js');
  for (const n of ['previewOpen', 'previewBounds', 'previewNav', 'previewShot', 'runCommand', 'runCancel', 'runOutput', 'onPreview', 'onTerm']) assert.ok(pre.includes(n), n);
});

test('fmtDuration and capChildren', () => {
  assert.equal(R.fmtDuration(250), '250 ms');
  assert.equal(R.fmtDuration(1500), '1.5 s');
  assert.equal(R.fmtDuration(125000), '2 min 5 s');
  const node = { childNodes: [1, 2, 3, 4], firstChild: 0, removeChild() { this.childNodes.shift(); } };
  assert.equal(R.capChildren(node, 2), 2);
});
