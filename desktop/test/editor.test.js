'use strict';
// Code editor: the path validator and file operations (lib/editorfs.js), the jade-editor: scheme mapping, the quick-open matcher,
// file mentions and hunk revert (renderer/editor/core.js), and the static rules for the editor frame.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fsx = require('../src/lib/editorfs');
const editor = require('../src/editor');
const core = require('../renderer/editor/core.js');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jade-ed-')));
const throwsPath = (fn, re) => assert.throws(fn, (e) => e instanceof fsx.PathError && (!re || re.test(e.message)));

test('cleanRel accepts project paths and refuses everything else', () => {
  assert.equal(fsx.cleanRel('src\\a.js'), 'src/a.js');
  assert.equal(fsx.cleanRel('./a/./b.txt'), 'a/b.txt');
  assert.equal(fsx.cleanRel('', { allowEmpty: true }), '');
  for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'C:\\x', 'C:/x', 'a\u0000b', 'a\nb', '', 'x'.repeat(1100), 5, null]) {
    throwsPath(() => fsx.cleanRel(bad), undefined);
  }
});

test('resolveIn keeps paths inside the project, also through links', () => {
  const root = tmp();
  const outside = tmp();
  fs.writeFileSync(path.join(outside, 's.txt'), 'secret');
  try { fs.symlinkSync(outside, path.join(root, 'link'), 'junction'); } catch { /* links may be unavailable */ }
  assert.equal(fsx.resolveIn(root, 'a/b.txt').rel, 'a/b.txt');
  if (fs.existsSync(path.join(root, 'link'))) {
    throwsPath(() => fsx.resolveIn(root, 'link/s.txt'), /link/);
    throwsPath(() => fsx.readFile(root, 'link/s.txt'));
    throwsPath(() => fsx.writeFile(root, 'link/new.txt', 'x'));
    assert.ok(!fs.existsSync(path.join(outside, 'new.txt')));
  }
  throwsPath(() => fsx.resolveIn(root, '.git/config', { noGit: true }), /\.git/);
  throwsPath(() => fsx.resolveIn('', 'a'));
});

test('readFile reports text, BOM, line endings, binary, big and non-UTF-8 files', () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\r\ntwo\r\n');
  fs.writeFileSync(path.join(root, 'b.txt'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hi\n')]));
  fs.writeFileSync(path.join(root, 'c.bin'), Buffer.from([1, 2, 0, 3]));
  fs.writeFileSync(path.join(root, 'd.txt'), Buffer.from([0xff, 0xfe, 0x41, 0x80]));
  fs.writeFileSync(path.join(root, 'big.txt'), Buffer.alloc(fsx.MAX_READ + 1, 97));
  const a = fsx.readFile(root, 'a.txt');
  assert.equal(a.content, 'one\r\ntwo\r\n'); assert.equal(a.eol, 'crlf'); assert.equal(a.bom, false);
  const b = fsx.readFile(root, 'b.txt');
  assert.equal(b.content, 'hi\n'); assert.equal(b.bom, true); assert.equal(b.eol, 'lf');
  assert.equal(fsx.readFile(root, 'c.bin').binary, true);
  assert.equal(fsx.readFile(root, 'd.txt').notUtf8, true);
  assert.equal(fsx.readFile(root, 'big.txt').tooLarge, true);
  throwsPath(() => fsx.readFile(root, 'missing.txt'), /no longer exists/);
});

test('writeFile keeps the BOM and line endings, caps the size and detects outside changes', () => {
  const root = tmp();
  const file = path.join(root, 'a.txt');
  fs.writeFileSync(file, 'old\r\n');
  const before = fs.statSync(file).mtimeMs;
  const r = fsx.writeFile(root, 'a.txt', 'new\r\nline\r\n', { bom: true, expectedMtime: before });
  assert.equal(fs.readFileSync(file).toString('hex').startsWith('efbbbf'), true);
  assert.equal(fs.readFileSync(file, 'utf8').slice(1), 'new\r\nline\r\n');
  assert.ok(r.mtimeMs > 0);
  const c = fsx.writeFile(root, 'a.txt', 'mine', { expectedMtime: before - 5000 });
  assert.equal(c.conflict, true);
  assert.equal(fs.readFileSync(file, 'utf8').slice(1), 'new\r\nline\r\n');
  assert.equal(fsx.writeFile(root, 'a.txt', 'mine', { expectedMtime: before - 5000, force: true }).path, 'a.txt');
  assert.equal(fs.readFileSync(file, 'utf8'), 'mine');
  throwsPath(() => fsx.writeFile(root, 'big.txt', 'x'.repeat(fsx.MAX_WRITE + 1)), /too large/);
  throwsPath(() => fsx.writeFile(root, 'nodir/x.txt', 'x'), /no longer exists/);
  throwsPath(() => fsx.writeFile(root, '.git/HEAD', 'x'), /\.git/);
  throwsPath(() => fsx.writeFile(root, '../x.txt', 'x'));
  assert.throws(() => fsx.writeFile(root, 'a.txt', 5));
});

test('create, rename, delete, list and stat stay inside the project', async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'node_modules')); fs.mkdirSync(path.join(root, '.git')); fs.mkdirSync(path.join(root, 'src'));
  assert.deepEqual(fsx.create(root, 'src/a.js', 'file'), { path: 'src/a.js' });
  fsx.create(root, 'src/sub', 'folder');
  throwsPath(() => fsx.create(root, 'src/a.js', 'file'), /already exists/);
  throwsPath(() => fsx.create(root, 'nope/x.js', 'file'), /parent/);
  const top = fsx.listDir(root, '');
  assert.deepEqual(top.entries.map((e) => e.name), ['src']);
  assert.ok(fsx.listDir(root, '', { showIgnored: true }).entries.some((e) => e.name === 'node_modules'));
  assert.deepEqual(fsx.listDir(root, 'src').entries.map((e) => [e.name, e.dir]), [['sub', true], ['a.js', false]]);
  assert.deepEqual(fsx.listFiles(root).files, ['src/a.js']);
  assert.equal(fsx.rename(root, 'src/a.js', 'src/b.js').path, 'src/b.js');
  throwsPath(() => fsx.rename(root, 'src/b.js', '../out.js'));
  throwsPath(() => fsx.rename(root, 'src/b.js', 'src/sub'), /already exists/);
  const st = fsx.stat(root, ['src/b.js', 'src/gone.js']);
  assert.ok(st['src/b.js'].mtimeMs > 0); assert.equal(st['src/gone.js'], null);
  assert.throws(() => fsx.stat(root, new Array(51).fill('a')), fsx.PathError);
  assert.equal((await fsx.remove(root, 'src', async () => { throw new Error('no bin'); })).trashed, false);
  assert.ok(!fs.existsSync(path.join(root, 'src')));
  await assert.rejects(() => fsx.remove(root, '.git'), fsx.PathError);
  await assert.rejects(() => fsx.remove(root, '../x'), fsx.PathError);
});

test('the jade-editor: scheme serves only editor/ and assets/ of the renderer folder', () => {
  const dir = path.resolve(__dirname, '..', 'renderer');
  const f = (u) => editor.fileFor(dir, u);
  assert.equal(f('jade-editor://app/editor/host.html'), path.join(dir, 'editor', 'host.html'));
  assert.equal(f('jade-editor://app/assets/monaco/vs/loader.js'), path.join(dir, 'assets', 'monaco', 'vs', 'loader.js'));
  for (const bad of ['jade-editor://app/app.js', 'jade-editor://app/editor/../app.js', 'jade-editor://app/editor/%2e%2e/app.js', 'jade-editor://evil/editor/host.html', 'https://app/editor/host.html',
    'jade-editor://app/editor/..%5Capp.js', 'jade-editor://app/editor//host.html', 'jade-editor://app/editor/host.html?x=1', 'jade-editor://app/', 'nonsense']) {
    assert.equal(f(bad), null, bad);
  }
});

test('the editor frame has its own strict CSP and the page only allows that one frame', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'editor', 'host.html'), 'utf8');
  const meta = /Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
  assert.equal(meta.replace(/ data:;/, ';'), editor.CSP.replace(/ data:;/, ';').replace(/\s+/g, ' '));
  for (const csp of [meta, editor.CSP]) {
    assert.ok(!/unsafe-eval/.test(csp));
    assert.ok(/worker-src 'self' blob:/.test(csp) && /connect-src 'none'/.test(csp) && /script-src 'self'(;|$)/.test(csp));
  }
  const index = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  const page = /Content-Security-Policy" content="([^"]+)"/.exec(index)[1];
  assert.ok(page.includes('frame-src jade-editor://app jade-artifact://a;'));
  assert.ok(!/unsafe-inline|unsafe-eval|worker-src/.test(page), 'the main window keeps its strict CSP');
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.match(pkg.devDependencies['monaco-editor'], /^\d+\.\d+\.\d+$/);
  const host = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'editor', 'host.js'), 'utf8');
  assert.ok(!/\beval\(|new Function|innerHTML/.test(host));
  assert.ok(!/https?:\/\//.test(host.replace(/\/\*[\s\S]*?\*\//g, '')));
});

test('quick open ranks file names first and needs the letters in order', () => {
  const paths = ['src/app.js', 'src/utils/apply.js', 'README.md', 'docs/app-guide.md', 'test/app.test.js', 'lib/a/p/p.js'];
  assert.equal(core.rank('app', paths)[0].path, 'src/app.js');
  assert.deepEqual(core.rank('readme', paths).map((r) => r.path), ['README.md']);
  assert.equal(core.score('zzz', 'src/app.js'), -1);
  assert.equal(core.score('ja', 'src/app.js'), -1);
  assert.ok(core.score('app.js', 'src/app.js') > core.score('app.js', 'src/utils/apply.js') || core.score('app.js', 'src/utils/apply.js') === -1);
  assert.ok(core.rank('sap', paths).every((r) => core.score('sap', r.path) >= 0));
  assert.equal(core.rank('', paths, 3).length, 3);
  assert.equal(core.rank('js', paths, 2).length, 2);
});

test('path:line parsing and file mentions in chat', () => {
  assert.deepEqual(core.parseLocation('src/a.js:12:5'), { path: 'src/a.js', line: 12, col: 5 });
  assert.deepEqual(core.parseLocation('src/a.js'), { path: 'src/a.js', line: 0, col: 0 });
  assert.deepEqual(core.fileMention('src/app.js:42'), { path: 'src/app.js', line: 42, col: 0 });
  assert.deepEqual(core.fileMention('src/app.js#L7'), { path: 'src/app.js', line: 7, col: 0 });
  assert.deepEqual(core.fileMention('README.md'), { path: 'README.md', line: 0, col: 0 });
  for (const no of ['https://x.com/a.js', '../a.js', '/etc/a.js', 'C:\\a.js', 'npm install', 'a b.js', 'foo', 'x'.repeat(400) + '.js', '']) assert.equal(core.fileMention(no), null, no);
});

test('revertHunk undoes one changed, added or deleted block', () => {
  const orig = ['a', 'b', 'c', 'd'];
  const mod = ['a', 'B', 'B2', 'c', 'x', 'd', 'e'];
  // changed: original line 2 became lines 2-3
  assert.deepEqual(core.revertHunk(mod, orig, { originalStartLineNumber: 2, originalEndLineNumber: 2, modifiedStartLineNumber: 2, modifiedEndLineNumber: 3 }), ['a', 'b', 'c', 'x', 'd', 'e']);
  // added: line 5 is new
  assert.deepEqual(core.revertHunk(mod, orig, { originalStartLineNumber: 3, originalEndLineNumber: 0, modifiedStartLineNumber: 5, modifiedEndLineNumber: 5 }), ['a', 'B', 'B2', 'c', 'd', 'e']);
  // deleted: original line 3 is gone after modified line 1
  assert.deepEqual(core.revertHunk(['a', 'b', 'd'], orig, { originalStartLineNumber: 3, originalEndLineNumber: 3, modifiedStartLineNumber: 2, modifiedEndLineNumber: 0 }), ['a', 'b', 'c', 'd']);
});

test('git letters of folders show the strongest change inside', () => {
  const g = { 'src/a.js': 'M', 'src/b.js': '?', 'docs/x.md': 'A' };
  assert.equal(core.gitLetter(g, 'src/a.js', false), 'M');
  assert.equal(core.gitLetter(g, 'src', true), 'M');
  assert.equal(core.gitLetter(g, 'docs', true), 'A');
  assert.equal(core.gitLetter(g, 'lib', true), '');
});
