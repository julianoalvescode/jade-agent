'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const v = require('../src/lib/validate');
const control = require('../renderer/features/control.js');

test('rewind payloads are validated', () => {
  assert.deepEqual(v.rewind({ checkpoint: 3, mode: 'code' }), { checkpoint: 3, mode: 'code' });
  assert.deepEqual(v.rewind({ checkpoint: 1 }), { checkpoint: 1, mode: 'both' });
  assert.deepEqual(v.rewind({ checkpoint: 2, mode: 'conversation', dryRun: true }), { checkpoint: 2, mode: 'conversation', dry_run: true });
  for (const bad of [null, [], {}, { checkpoint: 0 }, { checkpoint: '1' }, { checkpoint: 1.5 }, { checkpoint: 1e9 }, { checkpoint: 1, mode: 'hard' }, { checkpoint: 1, mode: 'all' }]) {
    assert.throws(() => v.rewind(bad), v.ValidationError, JSON.stringify(bad));
  }
});

test('steer and side question text is validated', () => {
  assert.deepEqual(v.textOnly({ text: 'use tabs' }), { text: 'use tabs' });
  for (const bad of [null, {}, { text: '' }, { text: '   ' }, { text: 5 }, { text: 'a\u0000b' }, { text: 'x'.repeat(200001) }]) {
    assert.throws(() => v.textOnly(bad), v.ValidationError);
  }
});

test('plan summary counts restored and deleted files', () => {
  assert.deepEqual(control.describePlan([{ path: 'a', action: 'restore' }, { path: 'b', action: 'delete' }, { path: 'c', action: 'delete' }]), { restore: 1, remove: 2 });
  assert.deepEqual(control.describePlan(undefined), { restore: 0, remove: 0 });
  assert.equal(control.confirmLabel('code'), 'Rewind code');
  assert.equal(control.confirmLabel('both'), 'Rewind both');
});

test('Esc Esc needs two presses close together', () => {
  assert.equal(control.isDoubleEsc(NaN, 1000), false);
  assert.equal(control.isDoubleEsc(1000, 1400), true);
  assert.equal(control.isDoubleEsc(1000, 1700), false);
});

test('a steer carries attached file paths like a normal message', () => {
  assert.equal(control.steerBody('x', []), 'x');
  assert.equal(control.steerBody('x', ['/a/b.png']), 'x\n\nFiles (paths only):\n- /a/b.png');
});

test('control wiring: IPC channels, preload, page tags and no innerHTML', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  const main = read('src/main.js');
  const preload = read('src/preload.js');
  const html = read('renderer/index.html');
  for (const [name, type] of [['checkpoints', 'checkpoints'], ['rewind', 'rewind'], ['steer', 'steer'], ['sideAsk', 'side_ask']]) {
    assert.ok(main.includes(`handle('jade:${name}'`), name);
    assert.ok(main.includes(`call('${type}'`), type);
    assert.ok(preload.includes(`'${name}'`), name);
  }
  assert.ok(html.includes('features/control.js') && html.includes('features/control.css'));
  assert.ok(!/\.innerHTML|outerHTML|insertAdjacentHTML|\beval\(|new Function/.test(read('renderer/features/control.js')));
});
