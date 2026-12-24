'use strict';
// Claude-Desktop-style features: project knowledge, artifacts, conversation branches, quick entry and capture, the session manager
// and the shortcuts. Every validator and reducer is tested here without Electron.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const R = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(R, p), 'utf8');
const K = require('../src/lib/knowledge');
const AL = require('../src/lib/artifacts');
const AC = require('../renderer/features/artifacts-core');
const BR = require('../renderer/features/branches-core');
const SC = require('../renderer/features/shortcuts-core');
const SV = require('../renderer/features/sessions-core');
const CP = require('../src/lib/capture');
const CC = require('../renderer/features/capture-core');
const CL = require('../src/claude');
const { idFromUrl } = require('../src/artifacts');

// -- project knowledge ---------------------------------------------------------------------------------------------------------
test('knowledge: instructions and files are limited and replaced by name', () => {
  let e = K.reduce(undefined, { type: 'setInstructions', text: 'Answer in Portuguese.' });
  assert.equal(e.instructions, 'Answer in Portuguese.');
  assert.throws(() => K.reduce(e, { type: 'setInstructions', text: 'x'.repeat(K.LIMITS.instructions + 1) }), /limited/);
  assert.throws(() => K.reduce(e, { type: 'setInstructions', text: 5 }), /text/);
  e = K.reduce(e, { type: 'addFile', id: 'aaaa1111', name: 'spec.md', text: 'one' });
  e = K.reduce(e, { type: 'addFile', id: 'bbbb2222', name: 'spec.md', text: 'two' });
  assert.deepEqual(e.files.map((f) => [f.id, f.text]), [['bbbb2222', 'two']]);
  assert.throws(() => K.reduce(e, { type: 'addFile', id: '../x', name: 'a', text: 'b' }), /id/);
  assert.throws(() => K.reduce(e, { type: 'addFile', id: 'cccc3333', name: ' ', text: 'b' }), /name/);
  assert.throws(() => K.reduce(e, { type: 'addFile', id: 'cccc3333', name: 'a', text: '  ' }), /empty/);
  assert.throws(() => K.reduce(e, { type: 'nope' }), /unknown/);
  for (let i = 0; i < K.LIMITS.files - 1; i += 1) e = K.reduce(e, { type: 'addFile', id: 'f' + String(i).padStart(7, '0'), name: 'f' + i, text: 't' });
  assert.throws(() => K.reduce(e, { type: 'addFile', id: 'zzzz9999', name: 'extra', text: 't' }), /at most/);
  e = K.reduce(e, { type: 'toggleFile', id: 'bbbb2222', value: false });
  assert.equal(e.files[0].enabled, false);
  e = K.reduce(e, { type: 'removeFile', id: 'bbbb2222' });
  assert.ok(!e.files.some((f) => f.id === 'bbbb2222'));
});

test('knowledge: file text rejects binary, huge and empty files', () => {
  assert.equal(K.cleanFileText(Buffer.from('\ufeffa\r\nb')), 'a\nb');
  assert.throws(() => K.cleanFileText(Buffer.from([65, 0, 66])), /binary/);
  assert.throws(() => K.cleanFileText(Buffer.alloc(K.LIMITS.fileBytes + 1, 65)), /larger/);
  assert.throws(() => K.cleanFileText(Buffer.from('  \n ')), /empty/);
  assert.throws(() => K.cleanFileText('text'), /read/);
});

test('knowledge: the block is compact, says what was trimmed or left out and respects the total', () => {
  const big = 'x'.repeat(30000);
  const e = { instructions: 'Be brief.', enabled: true, files: [1, 2, 3, 4].map((n) => ({ id: 'file000' + n, name: 'doc' + n + '.md', text: big, enabled: true })) };
  const c = K.compose(e);
  assert.ok(c.text.startsWith('Project instructions'));
  assert.ok(c.text.length <= K.LIMITS.total + 200, String(c.text.length));
  assert.equal(c.items[0].state, 'full');
  assert.equal(c.items[1].state, 'trimmed');
  assert.ok(c.items.some((i) => i.state === 'omitted'), 'the last file has no room');
  assert.match(c.text, /\[\.\.\. cut/);
  assert.equal(K.compose({ ...e, enabled: false }).text, '');
  assert.equal(K.compose({ instructions: '', files: [] }).text, '');
  const off = K.compose({ instructions: '', files: [{ id: 'aaaa1111', name: 'a', text: 'hello', enabled: false }] });
  assert.equal(off.text, '');
});

test('knowledge: a damaged settings value is repaired, never thrown', () => {
  assert.deepEqual(K.sanitize('x'), {});
  const s = K.sanitize({ a: { instructions: 5, files: [{ id: 'bad id', text: 't' }, { id: 'good1234', name: 'n', text: 't' }, { id: 'good1234', name: 'dup', text: 't' }] }, b: 7 });
  assert.equal(s.a.instructions, '');
  assert.deepEqual(s.a.files.map((f) => f.id), ['good1234']);
  assert.equal(s.b.enabled, true);
  assert.equal(K.norm('C:\\Work\\App\\'), 'c:/work/app');
});

// -- artifacts -----------------------------------------------------------------------------------------------------------------------
const PAGE = '<!doctype html><html><head><title>Cart demo</title></head><body><h1>Cart</h1><script>document.title="x"</script>' + '<p>row</p>'.repeat(30) + '</body></html>';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>Dot</title><circle cx="5" cy="5" r="3"/>' + '<rect width="1" height="1"/>'.repeat(5) + '</svg>';
const fence = (lang, body) => '```' + lang + '\n' + body + '\n```';

test('artifacts: a full page, an svg, a diagram and a long document are found; code snippets are not', () => {
  const found = AC.extract('Here:\n\n' + fence('html', PAGE) + '\n\nand\n\n' + fence('svg', SVG) + '\n\n' + fence('mermaid', 'graph TD\n  A-->B'));
  assert.deepEqual(found.map((a) => [a.kind, a.title]), [['html', 'Cart demo'], ['svg', 'Dot'], ['mermaid', 'Diagram (Mermaid)']]);
  assert.deepEqual(AC.extract(fence('html', '<div>small</div>')), []);
  assert.deepEqual(AC.extract(fence('js', 'const a = 1;')), []);
  const doc = '# Plan\n\n' + 'line of text\n'.repeat(60);
  assert.deepEqual(AC.extract(fence('markdown', doc)).map((a) => [a.kind, a.title]), [['markdown', 'Plan']]);
  assert.equal(AC.extract(fence('md', '# short\ntext')).length, 0);
  const prose = '# One\n\n' + 'word '.repeat(10) + '\n\n## Two\n\n' + 'more text here\n'.repeat(80);
  assert.equal(AC.extract(prose).length, 1);
  assert.equal(AC.extract('Short answer with `code`.').length, 0);
});

test('artifacts: the same artifact updated later becomes the next version, an identical one adds none', () => {
  const store = AC.createStore();
  let r = AC.add(store, AC.extract(fence('html', PAGE)));
  assert.deepEqual([r[0].n, r[0].isNew], [1, true]);
  r = AC.add(store, AC.extract(fence('html', PAGE)));
  assert.deepEqual([r[0].n, r[0].changed], [1, false]);
  r = AC.add(store, AC.extract(fence('html', PAGE.replace('<h1>Cart</h1>', '<h1>Cart total</h1><p>new</p>'))));
  assert.deepEqual([r[0].n, r[0].isNew, r[0].changed], [2, false, true]);
  const v2 = AC.latest(store, r[0].key);
  assert.ok(v2.delta.added >= 1 && v2.delta.removed >= 1);
  assert.equal(AC.version(store, r[0].key, 1).n, 1);
  r = AC.add(store, AC.extract(fence('html', PAGE.replace('Cart demo', 'Another page'))));
  assert.equal(r[0].isNew, true); // another title is another artifact
  assert.equal(AC.fileName({ kind: 'html', title: 'Cart demo!' }), 'cart-demo.html');
});

test('artifacts: the store keeps at most 20 versions and 40 artifacts', () => {
  const store = AC.createStore();
  for (let i = 0; i < 25; i += 1) AC.add(store, [{ kind: 'html', title: 'T', untitled: false, content: 'v' + i }]);
  assert.equal(store.items.get('html:t').versions.length, 20);
  for (let i = 0; i < 45; i += 1) AC.add(store, [{ kind: 'html', title: 'N' + i, untitled: false, content: 'c' }]);
  assert.equal(store.items.size, 40);
});

test('artifacts: the main process accepts only known kinds, 1 MB at most, and answers with a CSP that has no network', () => {
  assert.throws(() => AL.validate({ kind: 'exe', content: 'x' }), /kind/);
  assert.throws(() => AL.validate({ kind: 'html', content: '  ' }), /text/);
  assert.throws(() => AL.validate({ kind: 'html', content: 'x'.repeat(AL.MAX_BYTES + 1) }), /1 MB/);
  assert.throws(() => AL.validate(null), /object/);
  let n = 0;
  const store = AL.createStore(() => (n += 1).toString(16).padStart(24, '0'));
  const id = store.put({ kind: 'html', content: '<p>a</p>' });
  assert.ok(AL.isId(id) && store.get(id).content === '<p>a</p>');
  assert.equal(store.get('../etc/passwd'), null);
  assert.equal(store.get('0'.repeat(24)), null);
  const r = AL.respond(store.get(id));
  assert.equal(r.status, 200);
  const csp = r.headers['content-security-policy'];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /sandbox allow-scripts/);
  assert.ok(!/https?:|unsafe-eval/.test(csp));
  const svg = AL.respond({ kind: 'svg', content: SVG });
  assert.equal(svg.headers['content-type'].startsWith('image/svg+xml'), true);
  assert.ok(!/script-src/.test(svg.headers['content-security-policy']), 'an svg never runs script');
  assert.equal(AL.respond({ kind: 'markdown', content: 'x' }).status, 404);
  assert.equal(AL.respond(null).status, 404);
  for (let i = 0; i < AL.MAX_ITEMS + 5; i += 1) store.put({ kind: 'svg', content: SVG });
  assert.equal(store.size(), AL.MAX_ITEMS);
  assert.equal(AL.fileName('a/b:c?', 'svg'), 'a-b-c.svg');
  assert.equal(AL.fileName('', 'markdown'), 'artifact.md');
});

test('artifacts: the scheme maps only its own ids', () => {
  const id = 'a'.repeat(24);
  assert.equal(idFromUrl(`jade-artifact://a/${id}`), id);
  for (const bad of ['jade-artifact://b/' + id, 'jade-artifact://a/' + id + '?x=1', 'file:///x', 'jade-artifact://a/short', 'nope']) assert.equal(idFromUrl(bad), null, bad);
});

// -- branches ------------------------------------------------------------------------------------------------------------------------------
test('branches: editing keeps the old continuation as version 1 and the edit becomes version 2', () => {
  let s = BR.initial();
  s = BR.reduce(s, { type: 'fork', turn: 1, oldText: 'two', newText: 'two, edited' });
  s = BR.reduce(s, { type: 'tail', turn: 1, index: 0, tail: 'b1' });
  assert.equal(BR.label(s, 1), '2/2');
  assert.equal(BR.label(s, 0), '');
  assert.deepEqual([BR.canMove(s, 1, -1), BR.canMove(s, 1, 1)], [true, false]);
  assert.equal(BR.parkedTail(s, 1, 0), 'b1');
  s = BR.reduce(s, { type: 'select', turn: 1, to: 0 });
  s = BR.reduce(s, { type: 'tail', turn: 1, index: 1, tail: 'b2' });
  s = BR.reduce(s, { type: 'taken', turn: 1, index: 0 });
  assert.equal(BR.label(s, 1), '1/2');
  assert.equal(BR.parkedTail(s, 1, 0), null);
  assert.equal(BR.parkedTail(s, 1, 1), 'b2');
});

test('branches: groups of later messages travel with their version', () => {
  let s = BR.reduce(BR.initial(), { type: 'fork', turn: 0, oldText: 'a', newText: 'a2' });
  s = BR.reduce(s, { type: 'tail', turn: 0, index: 0, tail: 'b1' });
  s = BR.reduce(s, { type: 'fork', turn: 2, oldText: 'c', newText: 'c2' }); // inside version 2 of message 0
  assert.equal(BR.label(s, 2), '2/2');
  s = BR.reduce(s, { type: 'select', turn: 0, to: 0 });
  assert.equal(BR.label(s, 2), '', 'the later group went away with its version');
  s = BR.reduce(s, { type: 'select', turn: 0, to: 1 });
  assert.equal(BR.label(s, 2), '2/2', 'and came back with it');
});

test('branches: bad actions are refused and the input state is never changed', () => {
  const s0 = BR.reduce(BR.initial(), { type: 'fork', turn: 0, oldText: 'a', newText: 'b' });
  const snap = JSON.stringify(s0);
  assert.throws(() => BR.reduce(s0, { type: 'fork', turn: 0, oldText: 'a', newText: '  ' }), /empty/);
  assert.throws(() => BR.reduce(s0, { type: 'fork', turn: -1, oldText: 'a', newText: 'b' }), /turn/);
  assert.throws(() => BR.reduce(s0, { type: 'select', turn: 0, to: 9 }), /No such/);
  assert.throws(() => BR.reduce(s0, { type: 'select', turn: 5, to: 0 }), /no branches/);
  assert.throws(() => BR.reduce(s0, { type: 'tail', turn: 0, index: 0, tail: '../x' }), /branch name/);
  assert.throws(() => BR.reduce(s0, { type: 'zzz', turn: 0 }), /unknown/);
  assert.throws(() => BR.reduce(s0, null), /invalid/);
  assert.equal(JSON.stringify(s0), snap);
  let s = s0;
  for (let i = 0; i < BR.MAX_VARIANTS - 2; i += 1) s = BR.reduce(s, { type: 'fork', turn: 0, oldText: 'a', newText: 'v' + i });
  assert.throws(() => BR.reduce(s, { type: 'fork', turn: 0, oldText: 'a', newText: 'more' }), /most/);
});

test('branches: the main process passes only well-formed turns, branch ids and session ids to the engine', () => {
  assert.deepEqual(CL.validators.fork({ turn: 3 }), { turn: 3 });
  for (const bad of [{ turn: -1 }, { turn: 1.5 }, { turn: '1' }, {}, null, [], { turn: 99999 }]) assert.throws(() => CL.validators.fork(bad), /turn|payload/);
  assert.deepEqual(CL.validators.switch({ turn: 0, to: 'b2' }), { turn: 0, to: 'b2' });
  for (const bad of [{ turn: 0, to: '../b' }, { turn: 0 }, { turn: 0, to: 'b' }]) assert.throws(() => CL.validators.switch(bad), /branch/);
  assert.deepEqual(CL.validators.summary({ sessionId: '20260101-100000' }), { session_id: '20260101-100000' });
  for (const bad of ['../x', 'a/b', '', 5, 'x'.repeat(41)]) assert.throws(() => CL.validators.summary({ sessionId: bad }), /session_id/);
  assert.throws(() => CL.validators.message({ sessionId: 'abc', text: ' ' }), /text/);
  assert.throws(() => CL.validators.message({ sessionId: 'abc', text: 'x'.repeat(4001) }), /text/);
  assert.deepEqual(CL.validators.archive({ sessionId: 'abc' }), { session_id: 'abc', archived: true });
  assert.deepEqual(CL.validators.archive({ sessionId: 'abc', archived: false }), { session_id: 'abc', archived: false });
  assert.deepEqual(CL.validators.overview({ archived: true }), { archived: true, limit: 200 });
});

// -- sessions ---------------------------------------------------------------------------------------------------------------------------------
test('sessions view: grouped by project and workspace, running first, filtered, counted', () => {
  const rows = [
    { id: 'a', title: 'Login', project: 'web', root: '/r', workspace: '', time: '2026-01-02T10:00:00', live: false, running: false, status: 'done' },
    { id: 'b', title: 'Billing', project: 'api', workspace: 'fix-billing', time: '2026-01-03T10:00:00', live: true, running: true, status: 'done' },
    { id: 'c', title: 'Docs', project: 'web', workspace: 'docs', time: '2026-01-04T10:00:00', inbox: 2, status: 'done' },
    { id: 'd', title: 'Old', project: 'web', archived: true, time: '2025-01-01T00:00:00' },
    { bad: true },
  ];
  const g = SV.group(rows, {});
  assert.deepEqual(g.map((x) => x.project), ['api', 'web']);
  assert.equal(g[0].running, 1);
  assert.deepEqual(g[1].workspaces.map((w) => w.name), ['', 'docs']);
  assert.deepEqual(SV.group(rows, { filter: 'running' }).map((x) => x.project), ['api']);
  assert.deepEqual(SV.group(rows, { filter: 'unread' })[0].workspaces[0].rows.map((r) => r.id), ['c']);
  assert.deepEqual(SV.group(rows, { archived: true })[0].workspaces[0].rows.map((r) => r.id), ['d']);
  assert.deepEqual(SV.group(rows, { query: 'BILL' }).map((x) => x.project), ['api']);
  assert.deepEqual(SV.counts(rows), { all: 3, running: 1, open: 1, unread: 1, archived: 1 });
  assert.equal(SV.stateOf({ running: true }), 'running');
  assert.equal(SV.stateOf({ live: true }), 'open');
  assert.deepEqual(SV.group('nope', {}), []);
});

// -- shortcuts --------------------------------------------------------------------------------------------------------------------------------------
test('shortcuts: combos are read, normalized and checked', () => {
  assert.equal(SC.canonical('ctrl+shift+f'), 'Ctrl+Shift+F');
  assert.equal(SC.canonical('Shift+Ctrl+f'), 'Ctrl+Shift+F');
  assert.equal(SC.canonical('Cmd+K'), 'Ctrl+K');
  assert.equal(SC.canonical('Ctrl+ '), null);
  assert.equal(SC.canonical('Ctrl+Ctrl+K'), null);
  assert.equal(SC.canonical('Hyper+K'), null);
  assert.equal(SC.canonical('Ctrl+'), null);
  assert.equal(SC.fromEvent({ key: 'k', code: 'KeyK', ctrlKey: true }), 'Ctrl+K');
  assert.equal(SC.fromEvent({ key: ' ', code: 'Space', ctrlKey: true, altKey: true }), 'Ctrl+Alt+Space');
  assert.equal(SC.fromEvent({ key: 'Control', ctrlKey: true }), null);
  assert.equal(SC.fromEvent({ key: 'ArrowUp', ctrlKey: true }), 'Ctrl+Up');
  assert.equal(SC.check('K').ok, false, 'a bare letter would take over typing');
  assert.equal(SC.check('Shift+K').ok, false);
  assert.equal(SC.check('Ctrl+C').ok, false, 'reserved');
  assert.equal(SC.check('F5').ok, true);
  assert.equal(SC.check('Shift+Space', { global: true }).ok, false);
  assert.equal(SC.check('Ctrl+Alt+Q', { global: true }).ok, true);
  assert.equal(SC.toAccelerator('Ctrl+Alt+Space'), 'CommandOrControl+Alt+Space');
  assert.equal(SC.display('Ctrl+K', true), 'Cmd+K');
  assert.deepEqual(SC.eventInit('Ctrl+Shift+F'), { key: 'f', ctrlKey: true, altKey: false, shiftKey: true, bubbles: true, cancelable: true });
});

test('shortcuts: saved overrides are cleaned and cannot collide', () => {
  assert.deepEqual(SC.sanitize(null), {});
  const s = SC.sanitize({ palette: 'ctrl+shift+p', sidebar: 'Ctrl+Shift+P', send: 'Ctrl+X', quick: 'Ctrl+Alt+Q', help: 'x', nope: 'Ctrl+Z', jump: 5 });
  assert.deepEqual(s, { palette: 'Ctrl+Shift+P', quick: 'Ctrl+Alt+Q' });
  assert.equal(SC.effective(s).palette, 'Ctrl+Shift+P');
  assert.equal(SC.effective(s).sidebar, 'Ctrl+B');
  assert.equal(SC.conflict({}, 'sidebar', 'Ctrl+K'), 'palette');
  assert.equal(SC.conflict({}, 'sidebar', 'Ctrl+B'), '');
  assert.equal(SC.conflict({ palette: 'Ctrl+Shift+P' }, 'sidebar', 'Ctrl+K'), '');
  assert.ok(SC.REBINDABLE.includes('quick') && !SC.REBINDABLE.includes('send'));
  const ids = SC.LIST.map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length);
  const combos = SC.LIST.map((x) => SC.canonical(x.keys)).filter(Boolean);
  assert.equal(new Set(combos).size, combos.length, 'no two defaults share a combo');
});

// -- capture -----------------------------------------------------------------------------------------------------------------------------------------
test('capture: only real source ids and real PNGs pass', () => {
  assert.equal(CP.isSourceId('screen:0:0'), true);
  assert.equal(CP.isSourceId('window:123456:0'), true);
  for (const bad of ['screen', 'file:1:1', 'window:1:1; rm', '', null, 'screen:a:0']) assert.equal(CP.isSourceId(bad), false);
  const ok = { id: 'screen:0:0', name: 'Main\u0007', thumb: 'data:image/png;base64,AAAA' };
  const pub = CP.publicSources([ok, { ...ok, id: 'bad' }, { ...ok, thumb: 'http://x/y.png' }, null]);
  assert.deepEqual(pub, [{ id: 'screen:0:0', kind: 'screen', name: 'Main ', thumb: ok.thumb }]);
  assert.deepEqual(CP.fullSize({ size: { width: 1920, height: 1080 }, scaleFactor: 2 }), { width: 3840, height: 2160 });
  assert.deepEqual(CP.fullSize({ size: { width: 7680, height: 4320 }, scaleFactor: 1 }), { width: 3840, height: 2160 });
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(80)]);
  assert.equal(CP.decodePng('data:image/png;base64,' + png.toString('base64')).length, png.length);
  assert.throws(() => CP.decodePng('data:image/png;base64,' + Buffer.alloc(100, 1).toString('base64')), /PNG/);
  assert.throws(() => CP.decodePng('data:text/html;base64,AAAA'), /PNG data URL/);
  assert.throws(() => CP.decodePng(5), /PNG data URL/);
  assert.match(CP.captureName(Date.UTC(2026, 0, 2, 3, 4, 5)), /^capture-20260102-030405\.png$/);
});

test('capture: a drag becomes a crop in real picture pixels', () => {
  const box = { w: 400, h: 200 };
  assert.deepEqual(CC.dragRect({ x: 50, y: 20 }, { x: 150, y: 120 }, box), { x: 50, y: 20, w: 100, h: 100 });
  assert.deepEqual(CC.dragRect({ x: 150, y: 120 }, { x: 50, y: 20 }, box), { x: 50, y: 20, w: 100, h: 100 });
  assert.deepEqual(CC.dragRect({ x: -50, y: -5 }, { x: 900, y: 500 }, box), { x: 0, y: 0, w: 400, h: 200 });
  assert.equal(CC.dragRect({ x: 5, y: 5 }, { x: 8, y: 9 }, box), null, 'a click is not a crop');
  assert.equal(CC.dragRect(null, { x: 1, y: 1 }, box), null);
  assert.deepEqual(CC.toPicture({ x: 50, y: 20, w: 100, h: 100 }, box, { w: 1600, h: 800 }), { x: 200, y: 80, w: 400, h: 400 });
  assert.deepEqual(CC.toPicture(null, box, { w: 1600, h: 800 }), { x: 0, y: 0, w: 1600, h: 800 });
  assert.deepEqual(CC.fit({ w: 3840, h: 2160 }, { w: 960, h: 600 }), { w: 960, h: 540 });
  assert.deepEqual(CC.fit({ w: 100, h: 50 }, { w: 960, h: 600 }), { w: 100, h: 50 });
});

// -- wiring and static rules ----------------------------------------------------------------------------------------------------------------------------
test('wiring: every new request is in the preload and handled in the main process; the quick window has its own small preload', () => {
  const preload = read('src/preload.js');
  const handled = [...(read('src/knowledge.js') + read('src/artifacts.js') + read('src/claude.js') + read('src/quickentry.js')).matchAll(/handle\('jade:(\w+)'/g)].map((m) => m[1]);
  assert.ok(handled.length >= 17, handled.join());
  for (const n of handled) assert.ok(preload.includes(`'${n}'`), n + ' is not exposed by the preload');
  const quick = read('src/quick-preload.js');
  assert.ok(!/ipcRenderer\.(send|on)\(['"](?!quick:)/.test(quick) && !/require\(['"](fs|child_process|path|os)['"]\)/.test(quick));
  const main = read('src/main.js');
  assert.ok(main.includes("registerScheme(require('electron').protocol, [artifactsApi.SCHEME_DEF])") && main.includes("startsWith('jade-artifact://a/')"));
  assert.ok(main.includes('knowledgeApi.contextFor(req.root)'));
});

test('wiring: the new renderer files build nodes safely, are in the page and the quick window has a strict CSP of its own', () => {
  const html = read('renderer/index.html');
  const files = ['branches-core', 'branches', 'artifacts-core', 'artifacts', 'knowledge', 'sessions-core', 'sessions-page', 'shortcuts-core', 'shortcuts', 'capture-core', 'capture', 'quick'];
  for (const f of files) {
    const src = read(`renderer/features/${f}.js`);
    assert.ok(html.includes(`features/${f}.js`), f + ' is not in the page');
    assert.ok(!/\.innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(src), f);
    assert.ok(!src.startsWith('\ufeff'), f + ' has a BOM');
  }
  assert.ok(html.includes('features/claude.css'));
  const q = read('renderer/quick.html');
  const csp = /Content-Security-Policy" content="([^"]+)"/.exec(q)[1];
  assert.ok(/default-src 'none'/.test(csp) && /connect-src 'none'/.test(csp) && !/unsafe-|frame-src|https?:/.test(csp));
  assert.ok(!/<script>/.test(q) && !/\.innerHTML/.test(read('renderer/quick.js')));
  // the artifact frame cannot get more than allow-scripts
  const art = read('renderer/features/artifacts.js');
  assert.ok(art.includes("'allow-scripts' : ''") && !/allow-same-origin|allow-top-navigation|allow-popups|allow-forms/.test(art));
});
