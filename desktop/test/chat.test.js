'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const chat = require('../renderer/features/chat.js');
const v = require('../src/lib/validate');

test('parseOptions pulls a trailing OPTIONS line out of the answer', () => {
  const r = chat.parseOptions('Pick one.\n[OPTIONS: Yes | No | Later ]\n');
  assert.equal(r.text, 'Pick one.');
  assert.deepEqual(r.options, ['Yes', 'No', 'Later']);
});
test('parseOptions only reads the last line and hides a half-streamed one', () => {
  assert.deepEqual(chat.parseOptions('[OPTIONS: a | b]\nmore text').options, []);
  assert.equal(chat.parseOptions('[OPTIONS: a | b]\nmore text').text, '[OPTIONS: a | b]\nmore text');
  const half = chat.parseOptions('Hi\n[OPTIONS: a | ');
  assert.equal(half.text, 'Hi');
  assert.deepEqual(half.options, []);
  assert.equal(chat.parseOptions('plain').text, 'plain');
});
test('parseOptions caps the number and length of options', () => {
  const many = Array.from({ length: 20 }, (_, i) => 'o' + i).join(' | ');
  assert.equal(chat.parseOptions(`x\n[OPTIONS: ${many}]`).options.length, 8);
  assert.equal(chat.parseOptions(`x\n[OPTIONS: ${'z'.repeat(500)}]`).options[0].length, 120);
});
test('toolKind, fmtDuration, diffStats and image paths', () => {
  assert.equal(chat.toolKind('grep'), 'search');
  assert.equal(chat.toolKind('bash'), 'term');
  assert.equal(chat.toolKind('edit_file'), 'edit');
  assert.equal(chat.toolKind('read_file'), 'file');
  assert.equal(chat.toolKind('mystery'), 'gear');
  assert.equal(chat.fmtDuration(420), '420 ms');
  assert.equal(chat.fmtDuration(1500), '1.5 s');
  assert.equal(chat.fmtDuration(75000), '1 m 15 s');
  assert.deepEqual(chat.diffStats(['--- a', '+++ b', '@@ -1 +1 @@', '-old', '+new', '+more', ' ctx']), { add: 2, del: 1 });
  assert.equal(chat.diffLineKind('+x'), 'add');
  assert.equal(chat.isImagePath('C:\\a\\Shot.PNG'), true);
  assert.equal(chat.isImagePath('notes.txt'), false);
  assert.deepEqual(chat.orderChoices(['n', 'a', 'y']), ['y', 'a', 'n']);
});
test('imagePath validator only accepts image files', () => {
  assert.equal(v.imagePath({ path: 'C:\\x\\a.jpeg' }), 'C:\\x\\a.jpeg');
  assert.throws(() => v.imagePath({ path: 'C:\\x\\a.exe' }), v.ValidationError);
  assert.throws(() => v.imagePath({}), v.ValidationError);
  assert.throws(() => v.imagePath('a.png'), v.ValidationError);
});