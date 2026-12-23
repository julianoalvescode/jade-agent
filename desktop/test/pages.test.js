'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const v = require('../src/lib/validate');

const bad = (fn, ...a) => assert.throws(() => fn(...a), v.ValidationError);

test('memoryList accepts empty, kind and all; rejects junk', () => {
  assert.deepEqual(v.memoryList(undefined), {});
  assert.deepEqual(v.memoryList({ kind: 'lesson', all: true, root: 'C:\\proj' }), { root: 'C:\\proj', kind: 'lesson', all: true });
  assert.deepEqual(v.memoryList({ kind: '' }), {});
  bad(v.memoryList, 'x');
  bad(v.memoryList, { kind: '--all' });
  bad(v.memoryList, { root: 5 });
});

test('memorySearch needs a bounded non-blank query', () => {
  assert.deepEqual(v.memorySearch({ query: 'sqlite' }), { query: 'sqlite' });
  assert.equal(v.memorySearch({ query: '--kind', kind: 'decision' }).kind, 'decision');
  for (const q of ['', '   ', 5, 'x'.repeat(301), 'a\u0000b', undefined]) bad(v.memorySearch, { query: q });
  bad(v.memorySearch, null);
});

test('skillRead only takes a plain skill name', () => {
  assert.deepEqual(v.skillRead({ name: 'jade-memory' }), { name: 'jade-memory' });
  for (const n of ['../x', 'a/b', 'A', '', '-x', 'x'.repeat(65), 5, 'a b', 'a\\b']) bad(v.skillRead, { name: n });
});

test('uiSettings allows only the UI keys with fixed values', () => {
  const ok = { fontSize: 'l', density: 'compact', reduceMotion: true, rememberChoice: false, defaultAccess: 'edit' };
  assert.deepEqual(v.uiSettings(ok), ok);
  assert.deepEqual(v.uiSettings({}), {});
  bad(v.uiSettings, { defaultAccess: 'yolo' });
  bad(v.uiSettings, { fontSize: 'xl' });
  bad(v.uiSettings, { density: 'tight' });
  bad(v.uiSettings, { reduceMotion: 'yes' });
  bad(v.uiSettings, { pythonPath: 'C:\\evil.exe' });
  bad(v.uiSettings, { lastRoot: 'C:\\x' });
  bad(v.uiSettings, { __proto__x: 1, constructor: 'x' });
  bad(v.uiSettings, []);
});

test('the pages feature files are wired, safe and brand clean', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  const js = read('renderer/features/pages.js');
  const css = read('renderer/features/pages.css');
  const html = read('renderer/index.html');
  assert.ok(html.includes('features/pages.css') && html.includes('features/pages.js'));
  assert.ok(html.includes('id="page-host"'));
  assert.ok(!/\.innerHTML|outerHTML|insertAdjacentHTML|\beval\(|new Function/.test(js));
  assert.ok(js.includes('openPage'));
  for (const t of [js, css]) assert.ok(!/kiro ?crew|\bcrew\b/i.test(t), 'no Kiro Crew strings');
  assert.ok(!/https?:\/\/(?!github\.com\/julianoalvescode\/jade-agent)/.test(js.replace(/\/\/.*$/gm, '')), 'only the repo link is hard-coded');
});
