'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const v = require('../src/lib/validate');
const rc = require('../src/lib/runtimecfg');
const ui = require('../renderer/features/runtime.js');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const bad = (fn, ...a) => assert.throws(() => fn(...a), v.ValidationError);

test('runtimeCfg accepts the three shapes and refuses anything that could reach a shell or an ssh option', () => {
  assert.deepEqual(rc.runtimeCfg({ kind: 'local', image: 'ignored' }), { kind: 'local' });
  assert.deepEqual(rc.runtimeCfg({ kind: 'docker', image: 'python:3.12' }), { kind: 'docker', image: 'python:3.12' });
  assert.deepEqual(rc.runtimeCfg({ kind: 'ssh', host: 'devbox', path: '/srv/app/' }), { kind: 'ssh', host: 'devbox', path: '/srv/app' });
  for (const p of [null, 'docker', { kind: 'x' }, { kind: 'docker' }, { kind: 'docker', image: '-v /:/h' }, { kind: 'docker', image: 'a b' }, { kind: 'docker', image: 'x;rm' },
    { kind: 'ssh', host: '-oProxyCommand=x', path: '/a' }, { kind: 'ssh', host: 'h h', path: '/a' }, { kind: 'ssh', host: 'h', path: 'rel' },
    { kind: 'ssh', host: 'h', path: '/a/../b' }, { kind: 'ssh', host: 'h', path: '/a b' }, { kind: 'ssh', host: 'h', path: '/a$(id)' }, { kind: 'ssh', host: 'h' }]) bad(rc.runtimeCfg, p);
});

test('runtimeSet, runtimeGet and runtimeTest need an object and a project folder where one is used', () => {
  assert.deepEqual(rc.runtimeSet({ root: '/p', runtime: { kind: 'docker', image: 'node:22' } }), { root: '/p', runtime: { kind: 'docker', image: 'node:22' } });
  bad(rc.runtimeSet, { runtime: { kind: 'local' } });
  bad(rc.runtimeSet, { root: '/p\u0000x', runtime: { kind: 'local' } });
  bad(rc.runtimeGet, null);
  assert.deepEqual(rc.runtimeTest({ runtime: { kind: 'local' } }), { runtime: { kind: 'local' } });
});

test('exportReq takes a format, optional days and session ids, and never a path', () => {
  assert.deepEqual(rc.exportReq({ format: 'jsonl' }), { format: 'jsonl' });
  assert.deepEqual(rc.exportReq({ format: 'sharegpt', from: '2026-12-01', to: '2026-12-31', ids: ['20261201-101010'], path: '/etc/x' }), { format: 'sharegpt', from: '2026-12-01', to: '2026-12-31', ids: ['20261201-101010'] });
  for (const p of [{}, { format: 'xml' }, { format: 'jsonl', from: '12/01/2026' }, { format: 'jsonl', from: '2026-13-45' }, { format: 'jsonl', from: '2026-12-31', to: '2026-12-01' },
    { format: 'jsonl', ids: [] }, { format: 'jsonl', ids: ['../x'] }, { format: 'jsonl', ids: 'a' }, null]) bad(rc.exportReq, p);
});

test('the form helpers say what is wrong in plain words', () => {
  assert.deepEqual(ui.readForm({ kind: 'local' }), { value: { kind: 'local' } });
  assert.deepEqual(ui.readForm({ kind: 'docker', image: ' python:3.12 ' }), { value: { kind: 'docker', image: 'python:3.12' } });
  assert.match(ui.readForm({ kind: 'docker', image: '' }).error, /Docker image/);
  assert.match(ui.readForm({ kind: 'ssh', host: 'devbox', path: 'srv' }).error, /absolute path/);
  assert.match(ui.readForm({ kind: 'ssh', host: '', path: '/srv' }).error, /Host/);
  assert.match(ui.readForm({}).error, /Pick/);
  assert.match(ui.summary({ kind: 'ssh', host: 'devbox', path: '/srv/app' }), /devbox, in \/srv\/app/);
  assert.match(ui.readExport({ format: 'jsonl', from: 'x' }).error, /From/);
  assert.match(ui.readExport({ format: 'jsonl', from: '2026-12-31', to: '2026-12-01' }).error, /after/);
  assert.deepEqual(ui.readExport({ format: 'bogus' }), { value: { format: 'jsonl' } });
  assert.match(ui.exportText({ name: 'a.jsonl', count: 1 }), /1 session\./);
  assert.match(ui.exportText({ name: 'a.jsonl', count: 0 }), /no saved session/);
});

test('wiring: IPC handlers, preload, page hooks, no innerHTML, clean UTF-8', () => {
  const main = read('src/runtime.js'); const preload = read('src/preload.js'); const mainJs = read('src/main.js'); const html = read('renderer/index.html');
  for (const n of ['runtimeGet', 'runtimeSet', 'runtimeTest', 'exportSessions']) { assert.ok(main.includes(`handle('jade:${n}'`), n); assert.ok(preload.includes(`'${n}'`), n); }
  assert.ok(mainJs.includes("require('./runtime').register") && mainJs.includes('runtimeApi.forRoot(req.root)'), 'start_session carries the runtime');
  assert.ok(html.includes('features/runtime.css') && html.includes('features/runtime.js'));
  assert.ok(read('renderer/features/pages.js').includes('J.runtime.renderInto(p)'));
  assert.ok(read('renderer/features/reports.js').includes('hub.runtime.exportCard()'));
  assert.ok(read('renderer/features/shell.js').includes('hooks.runtime.exportSession(h)'));
  assert.ok(!/path:\s*p\b|req\.path|p\.path/.test(main), 'the renderer never supplies a path to write');
  for (const f of ['renderer/features/runtime.js', 'renderer/features/runtime.css', 'src/runtime.js', 'src/lib/runtimecfg.js', 'src/runtime-tour.js']) {
    const t = read(f);
    assert.ok(!t.startsWith('\ufeff'), f + ' has a BOM');
    assert.ok(!/\.innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(t), f);
    assert.ok(!/ǟ|ǽ|����/.test(t), f + ' has mojibake');
  }
});

test('forRoot returns local for a missing or damaged value and the saved runtime otherwise', () => {
  const handlers = {};
  let settings = { runtimes: { '/p': { kind: 'docker', image: 'python:3.12' }, '/q': { kind: 'ssh', host: '-bad', path: '/x' } } };
  const api = require('../src/runtime').register({
    handle: (c, f) => { handlers[c] = f; }, getWin: () => null, call: async () => ({}), readSettings: () => settings,
    writeSettings: (patch) => { settings = { ...settings, ...patch }; }, app: {}, dialog: {},
  });
  assert.deepEqual(api.forRoot('/p'), { kind: 'docker', image: 'python:3.12' });
  assert.deepEqual(api.forRoot('/q'), { kind: 'local' });
  assert.deepEqual(api.forRoot('/none'), { kind: 'local' });
  return handlers['jade:runtimeSet']({ root: '/n', runtime: { kind: 'ssh', host: 'devbox', path: '/srv' } }).then(() => {
    assert.deepEqual(api.forRoot('/n'), { kind: 'ssh', host: 'devbox', path: '/srv' });
    return handlers['jade:runtimeSet']({ root: '/n', runtime: { kind: 'local' } });
  }).then(() => assert.deepEqual(api.forRoot('/n'), { kind: 'local' }));
});
