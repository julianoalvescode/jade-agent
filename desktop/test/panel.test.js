'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../renderer/features/panel');
const v = require('../src/lib/validate');

test('clampWidth keeps the panel between 280 px and what leaves the chat 360 px', () => {
  assert.equal(P.clampWidth(100, 1600), 280);
  assert.equal(P.clampWidth(9999, 1600), 720);
  assert.equal(P.clampWidth(500, 1000), 384); // 1000 - 256 sidebar - 360 chat
  assert.equal(P.clampWidth(500, 880), 280); // never below the minimum, even in a small window
  assert.equal(P.clampWidth('abc', 1600), 360);
  assert.equal(P.clampWidth(null, 1600), 360);
});

test('countDiff ignores file headers', () => {
  assert.deepEqual(P.countDiff(['--- a/x', '+++ b/x', '@@ -1 +1 @@', '-old', '+new', '+more', ' ctx']), { added: 2, deleted: 1 });
  assert.deepEqual(P.countDiff(undefined), { added: 0, deleted: 0 });
});

test('normPath makes project-relative, slash-separated keys', () => {
  assert.equal(P.normPath('C:\\proj\\src\\a.js', 'C:\\proj'), 'src/a.js');
  assert.equal(P.normPath('c:\\PROJ\\a.js', 'C:\\proj\\'), 'a.js');
  assert.equal(P.normPath('./src/a.js', '/home/p'), 'src/a.js');
  assert.equal(P.normPath('/home/p/src/a.js', '/home/p'), 'src/a.js');
});

test('mergeChanges prefers git and adds files only seen in diff events', () => {
  const git = [{ path: 'src/a.js', letter: 'M', status: 'modified', added: 5, deleted: 1 }];
  const diffs = { 'src\\a.js': { lines: ['+x'] }, 'docs/b.md': { lines: ['+++ b', '+1', '+2', '-3'] } };
  const out = P.mergeChanges(git, diffs, '');
  assert.equal(out.length, 2);
  assert.equal(out[0].added, 5);
  assert.deepEqual([out[1].path, out[1].source, out[1].added, out[1].deleted, out[1].key], ['docs/b.md', 'session', 2, 1, 'docs/b.md']);
  assert.deepEqual(P.totals(out), { added: 7, deleted: 2 });
});

test('fmtNum and inShare', () => {
  assert.equal(P.fmtNum(999), '999');
  assert.equal(P.fmtNum(1250), '1.3k');
  assert.equal(P.fmtNum(12400), '12k');
  assert.equal(P.fmtNum(2500000), '2.5M');
  assert.equal(P.inShare({ tokens_in: 3, tokens_out: 1 }), 0.75);
  assert.equal(P.inShare({}), 0);
});

test('chipKind and phaseState', () => {
  assert.deepEqual(['PASS', 'fail', 'Blocked', 'NOT RUN', 'N/A', '', undefined].map(P.chipKind), ['pass', 'fail', 'blocked', 'idle', 'idle', 'idle', 'idle']);
  assert.deepEqual([0, 1, 2].map((i) => P.phaseState(i, 1)), ['done', 'now', 'todo']);
  assert.equal(P.phaseState(0, null), 'todo');
});

test('diffLineKind', () => {
  assert.deepEqual(['+++ b/x', '--- a/x', '@@ -1 +1 @@', '+a', '-b', ' c'].map(P.diffLineKind), ['meta-l', 'meta-l', 'hunk', 'add', 'del', '']);
});

test('treeRows shows second level only under expanded folders', () => {
  const entries = [
    { path: 'src', name: 'src', dir: true, depth: 1 }, { path: 'src/a.js', name: 'a.js', dir: false, depth: 2 },
    { path: 'docs', name: 'docs', dir: true, depth: 1 }, { path: 'docs/x.md', name: 'x.md', dir: false, depth: 2 }, { path: 'README.md', name: 'README.md', dir: false, depth: 1 },
  ];
  assert.deepEqual(P.treeRows(entries, new Set()).map((e) => e.path), ['src', 'docs', 'README.md']);
  assert.deepEqual(P.treeRows(entries, new Set(['docs'])).map((e) => e.path), ['src', 'docs', 'docs/x.md', 'README.md']);
});

test('panel request validators accept project-relative paths only', () => {
  assert.deepEqual(v.changes(undefined), {});
  assert.deepEqual(v.changes({ file: 'src/a.js' }), { file: 'src/a.js' });
  for (const file of ['../x', 'a/../../x', '/etc/passwd', 'C:\\Windows\\x', '\\\\srv\\share', 'a\u0000b', '', 5]) {
    assert.throws(() => v.changes({ file }), v.ValidationError, String(file));
    assert.throws(() => v.showFolder({ file }), v.ValidationError, String(file));
  }
  assert.deepEqual(v.showFolder(null), {});
  assert.throws(() => v.changes('x'), v.ValidationError);
  assert.deepEqual(v.ls({ depth: 2 }), { depth: 2 });
  assert.deepEqual(v.ls(undefined), { depth: 1 });
  for (const depth of [0, 3, '1', 1.5]) assert.throws(() => v.ls({ depth }), v.ValidationError);
});
