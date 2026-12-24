'use strict';
// Database page, pure part: the statement under the cursor, cell display, sorting, the virtual window and staged edits.
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../renderer/features/db-core');

test('split ignores ; inside quotes, comments and dollar quotes', () => {
  const s = "SELECT ';' AS a;\nSELECT 2 -- not; a split\n; /* x; y */ SELECT $$a;b$$; SELECT \"c;d\"";
  assert.deepEqual(core.split(s).map((x) => x.text), ["SELECT ';' AS a", 'SELECT 2 -- not; a split', '/* x; y */ SELECT $$a;b$$', 'SELECT "c;d"']);
});

test('statementAt picks the statement the cursor is in', () => {
  const text = 'SELECT 1;\nSELECT 2;\nSELECT 3';
  assert.equal(core.statementAt(text, 3), 'SELECT 1');
  assert.equal(core.statementAt(text, 12), 'SELECT 2');
  assert.equal(core.statementAt(text, text.length), 'SELECT 3');
  assert.equal(core.statementAt('  \n ', 1), '');
});

test('cell shows NULL apart from an empty string and cuts huge values', () => {
  assert.deepEqual(core.cell(null), { text: 'NULL', kind: 'null' });
  assert.deepEqual(core.cell(''), { text: '', kind: 'text' });
  assert.equal(core.cell(0).kind, 'num');
  assert.equal(core.cell(false).text, 'false');
  assert.equal(core.cell('x'.repeat(1000)).kind, 'long');
  assert.equal(core.cell({ a: 1 }).text, '{"a":1}');
});

test('sortRows puts NULL last in both directions and compares numbers as numbers', () => {
  const rows = [[10], [null], [2], [1]];
  assert.deepEqual(core.sortRows(rows, 0, 'asc').map((r) => r[0]), [1, 2, 10, null]);
  assert.deepEqual(core.sortRows(rows, 0, 'desc').map((r) => r[0]), [10, 2, 1, null]);
  assert.deepEqual(core.sortRows([['a10'], ['a2']], 0, 'asc').map((r) => r[0]), ['a2', 'a10']);
  assert.equal(core.sortRows(rows, 0, ''), rows);
});

test('toTsv writes NULL as empty and flattens tabs and new lines', () => {
  assert.equal(core.toTsv(['a', 'b'], [[1, null], ['x\ty', 'l1\nl2']]), 'a\tb\n1\t\nx y\tl1 l2');
});

test('windowOf draws only the visible rows plus a margin', () => {
  const w = core.windowOf(2800, 280, 10000);
  assert.equal(w.first, 94);
  assert.equal(w.last, 116);
  assert.equal(w.height, 10000 * core.ROW_H);
  assert.deepEqual(core.windowOf(0, 280, 3), { first: 0, last: 3, height: 3 * core.ROW_H });
});

test('staged edits: a cell back to its original value is no change; a delete drops the updates of that row', () => {
  const p = core.newPending();
  const cols = ['id', 'name', 'note'];
  const row = [7, 'Ana', null];
  core.stageEdit(p, cols, row, ['id'], 'name', 'Bia');
  core.stageEdit(p, cols, row, ['id'], 'note', 'x');
  assert.deepEqual(core.toChanges(p), [{ op: 'update', key: { id: 7 }, set: { name: 'Bia', note: 'x' } }]);
  core.stageEdit(p, cols, row, ['id'], 'name', 'Ana');
  core.stageEdit(p, cols, row, ['id'], 'note', null);
  assert.equal(core.countPending(p), 0);
  core.stageEdit(p, cols, row, ['id'], 'name', 'Bia');
  core.stageDelete(p, cols, row, ['id']);
  assert.deepEqual(core.toChanges(p), [{ op: 'delete', key: { id: 7 } }]);
  core.stageDelete(p, cols, row, ['id']); // toggles back
  assert.equal(core.countPending(p), 0);
  p.inserts.push({ values: { name: 'Cris' } }, { values: {} });
  assert.deepEqual(core.toChanges(p), [{ op: 'insert', values: { name: 'Cris' } }]);
});

test('parseInput keeps numbers numeric for numeric columns and turns an empty nullable box into NULL', () => {
  assert.equal(core.parseInput('12.5', 'REAL', true), 12.5);
  assert.equal(core.parseInput('12', 'varchar(10)', true), '12');
  assert.equal(core.parseInput('', 'text', true), null);
  assert.equal(core.parseInput('', 'text', false), '');
  assert.equal(core.parseInput('true', 'boolean', false), true);
});

test('tree groups by schema and filters by name', () => {
  const t = [{ schema: 'a', name: 'users' }, { schema: 'a', name: 'orders' }, { schema: 'b', name: 'orders_old' }];
  assert.equal(core.tree(t, '').length, 2);
  assert.deepEqual(core.tree(t, 'ord').map((g) => g.items.length), [1, 1]);
  assert.deepEqual(core.tree(t, 'zzz'), []);
});

test('selectAll quotes names for each dialect and doubles the quote character', () => {
  assert.equal(core.selectAll('postgres', { schema: 'public', name: 'we"ird' }), 'SELECT * FROM "public"."we""ird"');
  assert.equal(core.selectAll('mysql', { schema: 'shop', name: 'a`b' }), 'SELECT * FROM `shop`.`a``b`');
  assert.equal(core.selectAll('mssql', { schema: 'dbo', name: 'a]b' }), 'SELECT * FROM [dbo].[a]]b]');
  assert.equal(core.selectAll('sqlite', { schema: 'main', name: 't' }), 'SELECT * FROM "t"');
});

test('read-only defaults on for prod and uat', () => {
  assert.deepEqual(['', 'dev', 'test', 'uat', 'prod'].map(core.defaultReadOnly), [false, false, false, true, true]);
});
