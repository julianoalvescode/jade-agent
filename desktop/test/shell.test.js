'use strict';
// Pure helpers of the shell module (fuzzy search, date groups) and the validators of the session and notification requests.
const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../renderer/features/shell.js');
const v = require('../src/lib/validate');

const NOW = new Date(2026, 5, 17, 15, 0); // Wed 17 Jun 2026, local time

test('fuzzy score matches subsequences and ranks tighter matches first', () => {
  assert.equal(lib.fuzzyScore('xyz', 'New chat'), 0);
  assert.ok(lib.fuzzyScore('nc', 'New chat') > 0);
  assert.ok(lib.fuzzyScore('set', 'Open Settings') > lib.fuzzyScore('sgs', 'Open Settings'));
  assert.ok(lib.fuzzyScore('', 'anything') > 0);
  const ranked = lib.rankActions([{ label: 'Toggle sidebar' }, { label: 'Open Settings' }, { label: 'New chat' }], 'side').map((a) => a.label);
  assert.deepEqual(ranked, ['Toggle sidebar']);
});

test('sessions group into Today, Yesterday, This week and Older', () => {
  const at = (d, h = 9) => `2026-06-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00`;
  assert.equal(lib.dayGroup(at(17, 1), NOW), 'Today');
  assert.equal(lib.dayGroup(at(16, 23), NOW), 'Yesterday');
  assert.equal(lib.dayGroup(at(11), NOW), 'This week');
  assert.equal(lib.dayGroup(at(10), NOW), 'Older');
  assert.equal(lib.dayGroup('garbage', NOW), 'Older');
  const list = [{ id: 'a', time: at(17) }, { id: 'b', time: at(16) }, { id: 'c', time: at(1), pinned: true }, { id: 'd', time: at(2) }];
  assert.deepEqual(lib.groupSessions(list, NOW).map((g) => [g.name, g.items.map((i) => i.id)]),
    [['Pinned', ['c']], ['Today', ['a']], ['Yesterday', ['b']], ['Older', ['d']]]);
});

test('session search looks at the title and the project', () => {
  const list = [{ title: 'Fix login', project: 'web' }, { title: 'Docs', project: 'Site' }];
  assert.equal(lib.filterSessions(list, 'LOGIN').length, 1);
  assert.equal(lib.filterSessions(list, 'site').length, 1);
  assert.equal(lib.filterSessions(list, '  ').length, 2);
});

test('rename, delete and pin payloads are validated', () => {
  assert.deepEqual(v.renameSession({ sessionId: '20260101-100000', title: '  Plan  ' }), { session_id: '20260101-100000', title: 'Plan' });
  for (const bad of [null, {}, { sessionId: '../x', title: 't' }, { sessionId: 'a/b', title: 't' }, { sessionId: 'ok', title: '' }, { sessionId: 'ok', title: '   ' },
    { sessionId: 'ok', title: 'a\nb' }, { sessionId: 'ok', title: 'x'.repeat(201) }, { sessionId: 'x'.repeat(41), title: 't' }]) {
    assert.throws(() => v.renameSession(bad), v.ValidationError);
  }
  assert.throws(() => v.deleteSession({ sessionId: '..\\x' }), v.ValidationError);
  assert.deepEqual(v.pinSession({ sessionId: 'ok-1', pinned: true }), { session_id: 'ok-1', pinned: true });
  assert.throws(() => v.pinSession({ sessionId: 'ok', pinned: 'yes' }), v.ValidationError);
});

test('continuing a session passes a plain history id as resume', () => {
  const base = { root: __dirname, access: 'read' };
  assert.equal(v.startSession({ ...base, resume: '20260101-100000' }).resume, '20260101-100000');
  assert.equal('resume' in v.startSession(base), false);
  for (const bad of ['../x', 'a/b', '', 'x'.repeat(41), 5]) assert.throws(() => v.startSession({ ...base, resume: bad }), v.ValidationError);
});

test('the page has a separate past-session view next to the live chat', () => {
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '../renderer/index.html'), 'utf8');
  for (const id of ['chat', 'past', 'past-body', 'past-continue', 'past-back']) assert.ok(html.includes(`id="${id}"`), id);
  const app = require('node:fs').readFileSync(require('node:path').join(__dirname, '../renderer/app.js'), 'utf8');
  const fn = app.slice(app.indexOf('function showTranscript'), app.indexOf('$(\'past-back\')'));
  assert.ok(!/clearChat\(|resetTools\(/.test(fn), 'reading a past session must not wipe the live chat');
  const shell = require('node:fs').readFileSync(require('node:path').join(__dirname, '../renderer/features/shell.js'), 'utf8');
  assert.ok(!shell.includes('.then(renderSessions)'), 'the reply of a click must not replace the session list');
});

test('desktop notifications are short plain text', () => {
  assert.deepEqual(v.notify({ title: 'Run finished', body: 'Jade\ncompleted' }), { title: 'Run finished', body: 'Jade completed' });
  assert.throws(() => v.notify({ title: '', body: 'x' }), v.ValidationError);
  assert.throws(() => v.notify({ title: 'x'.repeat(81), body: 'x' }), v.ValidationError);
  assert.throws(() => v.notify('hi'), v.ValidationError);
});
