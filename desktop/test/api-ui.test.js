'use strict';
// API client, page side: the pure view model (tested in Node) and the page source rules (no HTML strings, text only, hidden link).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../renderer/features/api-core.js');
const icons = require('../renderer/features/navicons.js');

const R = path.resolve(__dirname, '..', 'renderer');
const read = (p) => fs.readFileSync(path.join(R, p), 'utf8');

test('path parameters follow the URL: names kept with their values, dropped when they leave, {{variables}} ignored', () => {
  const r = core.blank();
  r.url = '{{baseUrl}}/pets/{id}/toys/{toy}';
  core.syncPathParams(r);
  assert.deepEqual(r.pathParams.map((p) => p.key), ['id', 'toy']);
  r.pathParams[0].value = '7';
  r.url = '{{baseUrl}}/pets/{id}';
  core.syncPathParams(r);
  assert.deepEqual(r.pathParams, [{ key: 'id', value: '7', enabled: true }]);
});

test('a pasted URL with a query string is split into query rows', () => {
  const r = Object.assign(core.blank(), { url: 'http://h/a?x=1&y=a%20b#top' });
  core.absorbQuery(r);
  assert.equal(r.url, 'http://h/a#top');
  assert.deepEqual(r.query, [{ key: 'x', value: '1', enabled: true }, { key: 'y', value: 'a b', enabled: true }]);
});

test('the list groups and filters by method, path, name and group', () => {
  const items = [{ method: 'GET', url: '{{baseUrl}}/pets', group: 'pets' }, { method: 'POST', url: '{{baseUrl}}/pets', group: 'pets' }, { method: 'GET', url: '{{baseUrl}}/users', group: 'users', name: 'List users' }];
  assert.deepEqual(core.groupItems(items, '').map((g) => [g.name, g.items.length]), [['pets', 2], ['users', 1]]);
  assert.deepEqual(core.groupItems(items, 'post').map((g) => g.items.length), [1]);
  assert.deepEqual(core.groupItems(items, 'LIST').map((g) => g.name), ['users']);
  assert.deepEqual(core.groupItems(items, 'zzz'), []);
  assert.equal(core.label(items[0]), '/pets');
  assert.equal(core.label(items[2]), 'List users');
  assert.equal(core.toneOf('delete'), 'danger');
  assert.equal(core.toneOf('weird'), 'muted');
});

test('numbers, status tones and JSON checks', () => {
  assert.deepEqual([core.fmtBytes(512), core.fmtBytes(2048), core.fmtBytes(3 * 1024 * 1024), core.fmtMs(42), core.fmtMs(1500)], ['512 B', '2.0 KB', '3.0 MB', '42 ms', '1.50 s']);
  assert.deepEqual([200, 302, 404, 503, 0].map(core.statusTone), ['success', 'info', 'warning', 'danger', 'muted']);
  const bad = core.checkJson('{\n  "a": 1,\n  "b": }');
  assert.equal(bad.ok, false);
  assert.ok(bad.message.length > 0 && bad.line >= 0);
  assert.equal(core.checkJson('').empty, true);
  assert.equal(core.prettyJson('{"a":[1,2]}'), '{\n  "a": [\n    1,\n    2\n  ]\n}');
  assert.equal(core.prettyJson('nope'), null);
  assert.equal(core.bodyKind({ body: '{"a":1}', contentType: 'application/json' }), 'json');
  assert.equal(core.bodyKind({ body: '{bad', contentType: 'application/json' }), 'text');
  assert.equal(core.bodyKind({ body: '', contentType: '' }), 'empty');
  assert.equal(core.bodyKind({ binary: true, body: '' }), 'binary');
  assert.equal(core.bodyKind({ error: 'x' }), 'none');
  assert.ok(core.countNodes(JSON.parse('[1,[2,3],{"a":4}]'), 100) === 7);
  assert.ok(core.countNodes(new Array(50).fill(1), 10) > 10);
});

test('the page builds nodes with text only, keeps secrets out of its own state and loads the sender through IPC', () => {
  const src = read('features/api.js') + read('features/api-core.js');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(src));
  assert.ok(!/localStorage|sessionStorage/.test(src), 'nothing of a request is kept in the page storage');
  assert.ok(!/\bfetch\(|XMLHttpRequest|WebSocket/.test(src), 'the page never sends a request itself');
  assert.ok(/hub\.extraPages\.api = renderPage/.test(src));
});

test('the API page has an icon, a hidden-by-default sidebar link and a palette entry', () => {
  assert.ok(icons.NAV.api && icons.NAV.api.name === 'API client');
  assert.match(read('index.html'), /data-page="api"[^>]*\shidden>/);
  assert.match(read('features/api.js'), /paletteSources/);
  assert.match(read('features/sidenav.js'), /!b\.hidden/);
  assert.match(read('features/api.css'), /\.side-link\[hidden\]/);
});
