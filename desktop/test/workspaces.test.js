'use strict';
// Workspaces, split panes, Jump anywhere, file drops and the Projects rail: the pure parts (layout reducer, switcher ranking, drop
// validator, projects store, payload validators) plus the wiring and the static rules for the new files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const L = require('../renderer/features/layout-core.js');
const split = require('../renderer/features/split.js');
const jump = require('../renderer/features/jump.js');
const wsl = require('../renderer/features/workspaces.js');
const dropUi = require('../renderer/features/workspaces-drop.js');
const P = require('../renderer/features/projects-core.js');
const rail = require('../renderer/features/projects.js');
const drop = require('../src/lib/dropfiles');
const wv = require('../src/lib/wsvalidate');
const icons = require('../renderer/features/navicons.js');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const tmpDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'jade-ws-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

// -- layout reducer ------------------------------------------------------------------------------------------------------
test('layout: split, focus, close and the chat pane that cannot be closed', () => {
  let s = L.initial();
  assert.equal(L.count(s), 1);
  s = L.reduce(s, { type: 'split', kind: 'terminal' });
  assert.equal(L.count(s), 2);
  assert.equal(L.find(s.tree, s.focus).kind, 'terminal');
  assert.equal(s.tree.dir, 'row');
  s = L.reduce(s, { type: 'split', leaf: 'p1', kind: 'changes', edge: 'bottom' });
  assert.equal(L.count(s), 3);
  assert.equal(L.reduce(s, { type: 'close', leaf: 'p1' }), s, 'the chat pane stays');
  const term = L.leaves(s.tree).find((l) => l.kind === 'terminal');
  const closed = L.reduce(s, { type: 'close', leaf: term.id });
  assert.equal(L.count(closed), 2);
  assert.ok(L.find(closed.tree, closed.focus));
  assert.equal(L.reduce(L.initial(), { type: 'close', leaf: 'p1' }).tree.kind, 'chat');
});

test('layout: single kinds focus the existing pane, the pane count and depth are capped', () => {
  let s = L.reduce(L.initial(), { type: 'split', kind: 'terminal' });
  const again = L.reduce(L.reduce(s, { type: 'focus', leaf: 'p1' }), { type: 'split', kind: 'terminal' });
  assert.equal(L.count(again), 2);
  assert.equal(again.focus, L.leaves(again.tree).find((l) => l.kind === 'terminal').id);
  for (let i = 0; i < 10; i += 1) s = L.reduce(s, { type: 'split', kind: 'changes', edge: i % 2 ? 'bottom' : 'right' });
  assert.ok(L.count(s) <= L.MAX_LEAVES);
  const ids = L.leaves(s.tree).map((l) => l.id);
  assert.equal(new Set(ids).size, ids.length, 'leaf ids are unique');
  assert.equal(L.reduce(L.initial(), { type: 'nonsense' }).tree.kind, 'chat');
  assert.equal(L.reduce(L.initial(), null).focus, 'p1');
});

test('layout: resize is clamped, kind changes respect single kinds, move re-docks a pane', () => {
  let s = L.reduce(L.initial(), { type: 'split', kind: 'changes' });
  s = L.reduce(s, { type: 'resize', split: s.tree.id, ratio: 5 });
  assert.equal(s.tree.ratio, L.MAX_RATIO);
  s = L.reduce(s, { type: 'resize', split: s.tree.id, ratio: -1 });
  assert.equal(s.tree.ratio, L.MIN_RATIO);
  const ch = L.leaves(s.tree).find((l) => l.kind === 'changes');
  assert.equal(L.reduce(s, { type: 'kind', leaf: ch.id, kind: 'chat' }), s, 'a second chat pane is refused');
  assert.equal(L.find(L.reduce(s, { type: 'kind', leaf: ch.id, kind: 'preview' }).tree, ch.id).kind, 'preview');
  const moved = L.reduce(s, { type: 'move', leaf: ch.id, target: 'p1', edge: 'top' });
  assert.equal(moved.tree.dir, 'col');
  assert.equal(moved.tree.a.id, ch.id);
  assert.equal(L.count(moved), 2);
  const swapped = L.reduce(s, { type: 'move', leaf: ch.id, target: 'p1', edge: 'center' });
  assert.equal(L.find(swapped.tree, 'p1').kind, 'changes');
  assert.equal(L.reduce(s, { type: 'move', leaf: 'p1', target: 'p1', edge: 'left' }), s);
});

test('layout: neighbours by arrow key and the drop zone of a point', () => {
  let s = L.reduce(L.initial(), { type: 'split', kind: 'terminal' }); // p1 | p3
  const term = L.leaves(s.tree).find((l) => l.kind === 'terminal').id;
  s = L.reduce(s, { type: 'split', leaf: term, kind: 'changes', edge: 'bottom' }); // chat | (terminal over changes)
  const chg = L.leaves(s.tree).find((l) => l.kind === 'changes').id;
  const at = (id) => ({ ...s, focus: id });
  assert.ok([term, chg].includes(L.neighbor(at('p1'), 'right')));
  assert.equal(L.neighbor(at('p1'), 'left'), null);
  assert.equal(L.neighbor(at(term), 'left'), 'p1');
  assert.equal(L.neighbor(at(term), 'down'), chg);
  assert.equal(L.neighbor(at(chg), 'up'), term);
  assert.equal(L.neighbor(at(chg), 'down'), null);
  assert.equal(L.dropEdge(0.05, 0.5), 'left');
  assert.equal(L.dropEdge(0.95, 0.5), 'right');
  assert.equal(L.dropEdge(0.5, 0.02), 'top');
  assert.equal(L.dropEdge(0.5, 0.97), 'bottom');
  assert.equal(L.dropEdge(0.5, 0.5), 'center');
});

test('layout: saved layouts round-trip and bad ones fall back', () => {
  let s = L.reduce(L.initial(), { type: 'split', kind: 'terminal' });
  s = L.reduce(s, { type: 'split', kind: 'changes', edge: 'bottom' });
  const back = L.parse(L.serialize(s), (k) => ['chat', 'terminal', 'changes', 'preview'].includes(k));
  assert.deepEqual(back.tree, s.tree);
  assert.equal(back.focus, s.focus);
  const next = L.reduce(back, { type: 'split', kind: 'preview' });
  const ids = L.leaves(next.tree).map((l) => l.id);
  assert.equal(new Set(ids).size, ids.length, 'ids stay unique after loading');
  for (const bad of ['', '{', 'null', '{"v":2}', JSON.stringify({ v: 1, tree: { t: 'leaf', id: 'x', kind: 'chat' } }),
    JSON.stringify({ v: 1, tree: { t: 'leaf', id: 'p1', kind: 'terminal' } }), JSON.stringify({ v: 1, tree: { t: 'split', id: 's1', dir: 'row', ratio: 0.5, a: { t: 'leaf', id: 'p1', kind: 'chat' }, b: { t: 'leaf', id: 'p1', kind: 'chat' } } })]) {
    assert.equal(L.parse(bad).tree.kind, 'chat', bad.slice(0, 30));
    assert.equal(L.count(L.parse(bad)), 1);
  }
  const unknown = L.parse(L.serialize(s), (k) => k === 'chat' || k === 'changes'); // the terminal pane is not registered any more
  assert.equal(L.count(unknown), 2);
  assert.ok(!L.leaves(unknown.tree).some((l) => l.kind === 'terminal'));
});

test('split helpers: next kind and layout key', () => {
  const s = L.reduce(L.initial(), { type: 'split', kind: 'terminal' });
  assert.equal(split.nextKind(L.initial(), ['chat', 'terminal', 'changes']), 'terminal');
  assert.equal(split.nextKind(s, ['chat', 'terminal', 'changes', 'preview']), 'changes');
  assert.equal(split.nextKind(s, ['chat', 'terminal']), null);
  assert.equal(split.layoutKey('abc', '/x'), 'jade.layout.ws:abc');
  assert.equal(split.layoutKey(null, 'C:\\Proj'), 'jade.layout.root:c:\\proj');
  assert.equal(split.shape(s.tree), split.shape(L.reduce(s, { type: 'resize', split: s.tree.id, ratio: 0.3 }).tree), 'a resize keeps the shape');
});

// -- Jump anywhere ranking ---------------------------------------------------------------------------------------------------
test('jump: fuzzy needs the letters in order and prefers prefixes and word starts', () => {
  assert.equal(jump.fuzzy('xyz', 'workspace'), -1);
  assert.ok(jump.fuzzy('wsp', 'workspace') > 0);
  assert.ok(jump.fuzzy('work', 'workspace') > jump.fuzzy('work', 'my network'));
  assert.ok(jump.fuzzy('fl', 'fix-login') > jump.fuzzy('fl', 'an offline'));
  assert.equal(jump.fuzzy('', 'anything'), 0);
  assert.equal(jump.fuzzy('a', ''), -1);
});

test('jump: with no query the most recent come first, with a query the better match wins and recency breaks near ties', () => {
  const now = Date.parse('2026-12-23T12:00:00Z');
  const items = [
    { id: 'a', kind: 'session', label: 'Fix login redirect', recent: now - 5 * 86400000 },
    { id: 'b', kind: 'workspace', label: 'fix-logout', recent: now - 60000 },
    { id: 'c', kind: 'page', label: 'Settings' },
    { id: 'd', kind: 'file', label: 'login.js', sub: 'src/login.js', recent: now - 3600000 },
  ];
  assert.deepEqual(jump.rank(items, '', {}, now).map((i) => i.id), ['b', 'd', 'a', 'c']);
  assert.deepEqual(jump.rank(items, '', { c: now }, now).map((i) => i.id)[0], 'c', 'a recently used item jumps up');
  assert.equal(jump.rank(items, 'zzz', {}, now).length, 0);
  const q = jump.rank(items, 'login', {}, now).map((i) => i.id);
  assert.deepEqual(new Set(q), new Set(['a', 'd']));
  assert.equal(jump.rank(items, 'settings', {}, now)[0].id, 'c');
  assert.equal(jump.rank(items, 'src/log', {}, now)[0].id, 'd', 'the sub line matches too');
  assert.equal(jump.rank([null, { id: 'x' }, { id: 'y', kind: 'page', label: 'Y' }], 'y', {}, now).length, 1);
});

test('jump: touch keeps the newest entries only', () => {
  let r = {};
  for (let i = 0; i < 230; i += 1) r = jump.touch(r, 'k' + i, 1000 + i);
  assert.equal(Object.keys(r).length, 200);
  assert.ok(r.k229 && !r.k0);
});

// -- drop validator ------------------------------------------------------------------------------------------------------------
test('drop: files inside the root are attached, outside ones need a copy, bad ones are rejected', (t) => {
  const d = tmpDir(t);
  const root = path.join(d, 'proj'); const out = path.join(d, 'elsewhere');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true }); fs.mkdirSync(out);
  const inside = path.join(root, 'src', 'a.js'); fs.writeFileSync(inside, 'x');
  const png = path.join(root, 'shot.PNG'); fs.writeFileSync(png, 'png');
  const outside = path.join(out, 'notes.txt'); fs.writeFileSync(outside, 'hello');
  const secret = path.join(out, '.env'); fs.writeFileSync(secret, 'K=1');
  const key = path.join(out, 'server.pem'); fs.writeFileSync(key, 'k');
  const big = path.join(out, 'big.bin'); fs.writeFileSync(big, Buffer.alloc(drop.MAX_COPY_BYTES + 1));
  const c = drop.classify([inside, png, outside, secret, key, big, path.join(d, 'missing.txt'), 'relative/x.txt', '', 5, inside, path.join(root, 'src')], root);
  const by = Object.fromEntries(c.items.map((i) => [path.basename(i.path), i]));
  assert.equal(by['a.js'].inside, true); assert.equal(by['a.js'].kind, 'file');
  assert.equal(by['shot.PNG'].kind, 'image');
  assert.equal(by['notes.txt'].inside, false);
  assert.equal(by.src.kind, 'dir');
  assert.equal(c.items.filter((i) => i.name === 'a.js').length, 1, 'duplicates are dropped');
  assert.equal(c.needsCopy, true);
  const why = c.rejected.map((r) => r.reason).join('|');
  for (const w of ['secret', 'larger than 25 MB', 'does not exist', 'not an absolute']) assert.ok(why.includes(w), w);
  assert.ok(!c.items.some((i) => ['.env', 'server.pem', 'big.bin'].includes(i.name)));
  assert.equal(drop.classify([], root).items.length, 0);
  assert.throws(() => drop.classify([inside], 'relative'), /absolute/);
  assert.equal(drop.classify('nope', root).rejected.length, 1);
});

test('drop: a path that climbs out with .. or a link outside the root counts as outside', (t) => {
  const d = tmpDir(t);
  const root = path.join(d, 'proj'); const out = path.join(d, 'out');
  fs.mkdirSync(root); fs.mkdirSync(out);
  const f = path.join(out, 'x.txt'); fs.writeFileSync(f, 'x');
  const climbing = path.join(root, '..', 'out', 'x.txt');
  assert.equal(drop.classify([climbing], root).items[0].inside, false);
  const link = path.join(root, 'link.txt');
  try { fs.symlinkSync(f, link); } catch { return; } // no symlink right on this machine
  const c = drop.classify([link], root);
  assert.equal(c.items[0].inside, false);
  // native: on Windows CI the temp dir is an 8.3 short name (RUNNER~1); the code resolves it to the long name
  assert.equal(c.items[0].path, fs.realpathSync.native(f));
  assert.ok(drop.isInside(path.join(root, 'a'), root) && !drop.isInside(path.join(root, '..', 'a'), root));
});

test('drop: copyInto puts files under .jade/attachments with safe names and never overwrites', (t) => {
  const d = tmpDir(t);
  const root = path.join(d, 'proj'); fs.mkdirSync(root);
  const f = path.join(d, 'my notes (1).txt'); fs.writeFileSync(f, 'hello');
  const c = drop.classify([f], root);
  const [copy] = drop.copyInto(c.items, root, 1234);
  assert.ok(copy.startsWith(path.join(fs.realpathSync.native(root), '.jade', 'attachments')));
  assert.match(path.basename(copy), /^[A-Za-z0-9._-]+$/);
  assert.equal(fs.readFileSync(copy, 'utf8'), 'hello');
  assert.throws(() => drop.copyInto(c.items, root, 1234), /EEXIST/);
});

test('drop (page side): explorer paths, drag detection, collect and wording', () => {
  assert.equal(dropUi.explorerPath('C:\\proj', 'src/a.js'), 'C:\\proj\\src\\a.js');
  assert.equal(dropUi.explorerPath('/home/p/', 'src/a.js'), '/home/p/src/a.js');
  for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'C:/x', '', 'a\nb', null]) assert.equal(dropUi.explorerPath('/p', bad), null, String(bad));
  assert.equal(dropUi.isFileDrag(['Files']), true);
  assert.equal(dropUi.isFileDrag(['application/x-jade-path']), true);
  assert.equal(dropUi.isFileDrag(['text/plain']), false);
  const dt = { files: [{ n: 1 }, { n: 2 }], getData: (t) => (t === dropUi.EXPLORER_TYPE ? 'src/b.js' : '') };
  assert.deepEqual(dropUi.collect(dt, '/p', (f) => (f.n === 1 ? '/x/a' : '')), ['/x/a', '/p/src/b.js']);
  assert.match(dropUi.copyText([{ name: 'a.txt' }]), /a\.txt is outside/);
  assert.match(dropUi.rejectText([{ path: '/x/y.pem', reason: 'looks like a secret file' }]), /y\.pem: looks like/);
});

// -- payload validators ------------------------------------------------------------------------------------------------------------
test('workspace payloads: only ids, names and flags pass', () => {
  assert.deepEqual(wv.create({ root: '/p', name: ' fix login ', base: 'main' }), { root: '/p', name: 'fix login', base: 'main' });
  for (const bad of [null, {}, { root: '/p' }, { root: '/p', name: '../x' }, { root: '/p', name: 'ok', base: '--force' }, { root: '/p', name: 'ok', base: 'a..b' }, { root: 'a\nb', name: 'ok' }]) assert.throws(() => wv.create(bad), /./, JSON.stringify(bad));
  assert.deepEqual(wv.merge({ id: 'abcdef012345', confirm: true }), { id: 'abcdef012345', confirm: true, commit: false });
  for (const bad of [{ id: '../../x' }, { id: 'ABCDEF012345' }, { id: 5 }, { id: 'abcdef012345', confirm: 'yes' }]) assert.throws(() => wv.merge(bad), /./);
  assert.throws(() => wv.pr({ id: 'abcdef012345', title: 'a\nb' }), /one line/);
  assert.equal(wv.pr({ id: 'abcdef012345', title: ' T ', draft: true }).title, 'T');
  assert.throws(() => wv.drop({ root: '/p', paths: [1] }), /string/);
  assert.equal(wv.dropCopy({ root: '/p', paths: [] }).confirm, false);
});

test('workspaces page helpers: status, grouping, relative time', () => {
  const w = (o) => ({ id: 'a', name: 'n', project: '/p', projectName: 'p', branch: 'jade/n', changed: 0, ahead: 0, mergedAt: 0, archived: false, last: 100, path: 'C:\\wt\\n', ...o });
  assert.equal(wsl.statusOf(w(), null), 'new');
  assert.equal(wsl.statusOf(w({ changed: 2 }), null), 'review');
  assert.equal(wsl.statusOf(w({ ahead: 1 }), null), 'review');
  assert.equal(wsl.statusOf(w({ mergedAt: 5 }), null), 'done');
  assert.equal(wsl.statusOf(w({ archived: true }), null), 'archived');
  assert.equal(wsl.statusOf(w(), { id: 'a', busy: true }), 'running');
  assert.equal(wsl.statusOf(w(), { id: 'a', busy: true, waiting: true }), 'waiting');
  assert.equal(wsl.statusOf(w(), { id: 'other', busy: true }), 'new');
  assert.equal(wsl.findByRoot([w()], 'c:/wt/n/').id, 'a');
  assert.equal(wsl.findByRoot([w({ archived: true })], 'C:\\wt\\n'), null);
  const g = wsl.groupByProject([w({ id: 'a', last: 1 }), w({ id: 'b', project: '/q', projectName: 'q', last: 9 }), w({ id: 'c', changed: 1, last: 0 })], null);
  assert.deepEqual(g.map((x) => x.name), ['q', 'p']);
  assert.deepEqual(g[1].items.map((x) => x.id), ['c', 'a'], 'to review before new');
  assert.equal(wsl.ago(0), 'never');
  assert.equal(wsl.ago(1000, 1010), 'just now');
  assert.equal(wsl.ago(1000, 1000 + 600), '10 min ago');
  assert.equal(wsl.ago(1000, 1000 + 3 * 86400), '3 days ago');
  assert.equal(wsl.filesText(1), '1 file');
});

// -- Projects rail: store reducer ---------------------------------------------------------------------------------------------------
test('projects store: add, dedupe, rename, color, group and remove', () => {
  let s = P.initial();
  assert.equal(s.rail.side, 'right');
  s = P.reduce(s, { type: 'addProject', path: 'C:\\work\\Shop' });
  s = P.reduce(s, { type: 'addProject', path: 'C:\\work\\api', name: 'API' });
  assert.deepEqual(s.projects.map((p) => p.name), ['Shop', 'API']);
  assert.throws(() => P.reduce(s, { type: 'addProject', path: 'c:/work/shop/' }), /already/);
  for (const bad of ['', 5, 'a\nb', 'x'.repeat(2000)]) assert.throws(() => P.reduce(s, { type: 'addProject', path: bad }), /path/);
  s = P.reduce(s, { type: 'addGroup', name: 'Riachuelo' });
  s = P.reduce(s, { type: 'addGroup', name: 'Pessoal' });
  assert.throws(() => P.reduce(s, { type: 'addGroup', name: 'riachuelo' }), /exists/);
  assert.throws(() => P.reduce(s, { type: 'addGroup', name: ' ' }), /1 to 40/);
  const [g1, g2] = s.groups;
  s = P.reduce(s, { type: 'setProject', id: 'p1', group: g1.id, color: P.COLORS[2], name: 'Loja' });
  assert.deepEqual([s.projects[0].group, s.projects[0].color, s.projects[0].name], [g1.id, P.COLORS[2], 'Loja']);
  assert.throws(() => P.reduce(s, { type: 'setProject', id: 'p1', color: 'red' }), /color/);
  assert.throws(() => P.reduce(s, { type: 'setProject', id: 'p1', group: 'g99' }), /no longer/);
  assert.throws(() => P.reduce(s, { type: 'removeProject', id: 'p99' }), /no longer/);
  assert.throws(() => P.reduce(s, { type: 'removeProject', id: 'g1' }), /wrong kind/);
  s = P.reduce(s, { type: 'renameGroup', id: g2.id, name: 'Casa' });
  assert.equal(s.groups[1].name, 'Casa');
  s = P.reduce(s, { type: 'removeGroup', id: g1.id });
  assert.equal(s.projects[0].group, '', 'the project stays, ungrouped');
  s = P.reduce(s, { type: 'removeProject', id: 'p2' });
  assert.deepEqual(s.projects.map((p) => p.id), ['p1']);
  assert.throws(() => P.reduce(s, { type: 'bogus' }), /unknown/);
  assert.throws(() => P.reduce(s, null), /bad action/);
});

test('projects store: reorder by drag, collapse and rail preferences', () => {
  let s = P.initial();
  ['a', 'b', 'c'].forEach((n) => { s = P.reduce(s, { type: 'addProject', path: '/w/' + n }); });
  s = P.reduce(s, { type: 'moveProject', id: 'p3', before: 'p1' });
  assert.deepEqual(s.projects.map((p) => p.id), ['p3', 'p1', 'p2']);
  s = P.reduce(s, { type: 'addGroup', name: 'G' });
  const g = s.groups[0].id;
  s = P.reduce(s, { type: 'moveProject', id: 'p1', group: g, before: '' });
  assert.equal(s.projects.find((p) => p.id === 'p1').group, g);
  s = P.reduce(s, { type: 'moveProject', id: 'p2', before: 'p1' });
  assert.equal(s.projects.find((p) => p.id === 'p2').group, g, 'dropping before a project joins its group');
  assert.equal(P.reduce(s, { type: 'moveProject', id: 'p2', before: 'p2' }), s);
  s = P.reduce(s, { type: 'addGroup', name: 'H' });
  s = P.reduce(s, { type: 'moveGroup', id: s.groups[1].id, before: g });
  assert.deepEqual(s.groups.map((x) => x.name), ['H', 'G']);
  s = P.reduce(s, { type: 'collapse', id: g, collapsed: true });
  assert.equal(s.groups.find((x) => x.id === g).collapsed, true);
  s = P.reduce(s, { type: 'collapse', id: 'p3', collapsed: true });
  assert.equal(s.projects.find((p) => p.id === 'p3').collapsed, true);
  assert.throws(() => P.reduce(s, { type: 'collapse', id: 'p3', collapsed: 'yes' }), /true or false/);
  s = P.reduce(s, { type: 'rail', side: 'left', density: 'compact', onlyActive: true, collapsed: true });
  assert.deepEqual(s.rail, { side: 'left', collapsed: true, density: 'compact', onlyActive: true });
  for (const bad of [{ side: 'top' }, { density: 'tiny' }, { onlyActive: 1 }]) assert.throws(() => P.reduce(s, { type: 'rail', ...bad }), /./);
  let many = P.initial();
  for (let i = 0; i < P.MAX_PROJECTS; i += 1) many = P.reduce(many, { type: 'addProject', path: '/w/p' + i });
  assert.throws(() => P.reduce(many, { type: 'addProject', path: '/w/extra' }), /up to/);
});

test('projects store: a damaged saved file is repaired item by item', () => {
  const s = P.sanitize({ rail: { side: 'sideways', collapsed: true }, groups: [{ id: 'x', name: 'Work' }, { name: 5 }, null],
    projects: [{ path: '/a', name: 'A', group: 'x', color: '#ffffff', collapsed: true }, { path: '/a' }, { path: 7 }, { path: '/b', color: 'pink', group: 'nope' }] });
  assert.equal(s.rail.side, 'right'); assert.equal(s.rail.collapsed, true);
  assert.deepEqual(s.groups.map((g) => g.name), ['Work']);
  assert.deepEqual(s.projects.map((p) => [p.path, p.group === s.groups[0].id ? 'work' : p.group, p.collapsed]), [['/a', 'work', true], ['/b', '', false]]);
  assert.equal(s.projects[0].color, '#ffffff');
  assert.notEqual(s.projects[1].color, 'pink');
  assert.deepEqual(P.sanitize(null), P.initial());
  assert.deepEqual(P.sanitize('x'), P.initial());
  const again = P.sanitize(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(again.projects.map((p) => p.path), ['/a', '/b']);
});

test('projects rail rows: groups, worktrees, sessions, filter, only-active, collapsing, waiting badges', () => {
  let s = P.initial();
  s = P.reduce(s, { type: 'addGroup', name: 'Riachuelo' });
  s = P.reduce(s, { type: 'addProject', path: '/w/shop', name: 'Shop', group: 'g1' });
  s = P.reduce(s, { type: 'addProject', path: '/w/blog', name: 'Blog' });
  const wt = (o) => ({ path: '/w/shop', name: 'shop', branch: 'main', main: true, changed: 0, ahead: 0, behind: 0, last: 1, mergedAt: 0, missing: false, repos: [], ...o });
  const trees = {
    '/w/shop': { worktrees: [wt({}), wt({ path: '/wt/fix', name: 'fix login', branch: 'jade/fix', main: false, workspaceId: 'a', changed: 2, ahead: 1 }), wt({ path: '/wt/old', name: 'old', branch: 'jade/old', main: false, mergedAt: 9 })] },
    '/w/blog': { worktrees: [wt({ path: '/w/blog', name: 'blog' })] },
  };
  const history = [{ id: 's1', title: 'Fix the redirect', root: '/wt/fix', live: true }, { id: 's2', title: 'Older chat', root: '/wt/fix' }, { id: 's3', title: 'Elsewhere', root: '/w/blog' }];
  const rows = (o) => P.rows(s, { trees, history, ...o });
  const kinds = (rs) => rs.map((r) => r.kind[0] + ':' + (r.label));
  const all = rows({});
  assert.deepEqual(kinds(all).slice(0, 3), ['p:Blog', 'w:blog', 's:Elsewhere'], 'ungrouped projects come first');
  assert.ok(kinds(all).includes('g:Riachuelo'));
  assert.equal(all.find((r) => r.kind === 'worktree' && r.wt.name === 'fix login').status, 'review');
  assert.equal(all.find((r) => r.kind === 'worktree' && r.wt.name === 'old').status, 'done');
  assert.equal(all.find((r) => r.kind === 'worktree' && r.wt.name === 'shop').status, 'idle');
  const live = { path: '/wt/fix', busy: true, waiting: true };
  const w = rows({ live });
  assert.equal(w.find((r) => r.kind === 'worktree' && r.wt.name === 'fix login').status, 'waiting');
  assert.equal(w.find((r) => r.id === 'p2').waiting, 1);
  assert.equal(w.find((r) => r.kind === 'group').waiting, 1);
  assert.equal(rows({ live: { path: '/wt/fix', busy: true } }).find((r) => r.wt && r.wt.name === 'fix login').status, 'running');
  const only = rows({ onlyActive: true });
  assert.ok(!kinds(only).includes('p:Blog'), 'a project with nothing active disappears');
  assert.deepEqual(only.filter((r) => r.kind === 'worktree').map((r) => r.wt.name), ['fix login']);
  assert.deepEqual(rows({ filter: 'redirect' }).filter((r) => r.kind === 'worktree').map((r) => r.wt.name), ['fix login'], 'a chat title finds its worktree');
  assert.deepEqual(rows({ filter: 'jade/old' }).filter((r) => r.kind === 'worktree').map((r) => r.wt.name), ['old']);
  assert.equal(rows({ filter: 'zzz' }).length, 0);
  assert.equal(rows({ filter: 'riachuelo' }).some((r) => r.kind === 'group'), true);
  s = P.reduce(s, { type: 'collapse', id: 'p2', collapsed: true });
  assert.ok(!rows({}).some((r) => r.wt && r.wt.path === '/wt/fix'));
  assert.equal(rows({ live }).find((r) => r.id === 'p2').collapsedWaiting, true);
  s = P.reduce(s, { type: 'collapse', id: 'g1', collapsed: true });
  assert.ok(!rows({}).some((r) => r.id === 'p2'));
  s = P.reduce(P.reduce(s, { type: 'collapse', id: 'g1', collapsed: false }), { type: 'collapse', id: 'p2', collapsed: false });
  const many = Array.from({ length: 7 }, (_, i) => ({ id: 'h' + i, title: 'c' + i, root: '/wt/fix' }));
  const lim = P.rows(s, { trees, history: many });
  assert.equal(lim.filter((r) => r.kind === 'session').length, 4);
  assert.equal(lim.find((r) => r.kind === 'more').label, '3 more chats');
  assert.equal(P.rows(s, { trees, history: many, expanded: new Set(['/wt/fix']) }).filter((r) => r.kind === 'session').length, 7);
  assert.equal(P.rows(s).length > 0, true);
});

test('projects rail: worktree status rules and small helpers', () => {
  const w = (o) => ({ path: '/x', main: false, changed: 0, ahead: 0, mergedAt: 0, missing: false, ...o });
  assert.equal(P.wtStatus(w({ missing: true, changed: 3 }), null), 'idle');
  assert.equal(P.wtStatus(w({ main: true, ahead: 4 }), null), 'idle', 'the main checkout is not "ahead"');
  assert.equal(P.wtStatus(w({ main: true, changed: 1 }), null), 'review');
  assert.equal(P.wtStatus(w({ ahead: 1, mergedAt: 5 }), null), 'review');
  assert.equal(P.wtStatus(w({}), { path: '/X/', busy: true }), 'running');
  assert.equal(rail.aheadBehind({ ahead: 2, behind: 1 }), '\u21912 \u21931');
  assert.equal(rail.aheadBehind({}), '');
  assert.equal(rail.ago(0), '');
  assert.equal(rail.ago(1000, 1000 + 7200), '2h');
  assert.equal(rail.railWidth({ collapsed: true }), 40);
  assert.ok(rail.railWidth({ density: 'compact' }) < rail.railWidth({ density: 'comfortable' }));
});

test('projects rail: relative time reads "19h / 38d" in English and "19 h / 38 dias" in Portuguese', () => {
  const now = 1_000_000;
  const at = (s) => now - s;
  assert.equal(P.relTime(0, now, 'en'), '');
  assert.equal(P.relTime(at(10), now, 'en'), 'now');
  assert.equal(P.relTime(at(10), now, 'pt-BR'), 'agora');
  assert.equal(P.relTime(at(5 * 60), now, 'en-US'), '5m');
  assert.equal(P.relTime(at(5 * 60), now, 'pt-BR'), '5 min');
  assert.equal(P.relTime(at(19 * 3600), now, 'en'), '19h');
  assert.equal(P.relTime(at(19 * 3600), now, 'pt'), '19 h');
  assert.equal(P.relTime(at(38 * 86400), now, 'en'), '38d');
  assert.equal(P.relTime(at(38 * 86400), now, 'pt-BR'), '38 dias');
  assert.equal(P.relTime(at(56 * 86400), now, 'pt-BR'), '56 dias');
  assert.equal(P.relTime(at(86400), now, 'pt-BR'), '1 dia');
  assert.equal(P.relTime(now + 500, now, 'en'), 'now', 'a time in the future is "now", never negative');
  assert.equal(rail.ago(at(7200), now, 'pt'), '2 h');
  assert.equal(P.toSec('2026-12-24T09:32:00') > 1.7e9, true);
  assert.equal(P.toSec('nope'), 0);
  assert.equal(P.toSec(42), 42);
});

test('projects rail: badge letter and colour', () => {
  assert.equal(P.badgeLetter('mika'), 'M');
  assert.equal(P.badgeLetter('  _-3d-engine'), '3');
  assert.equal(P.badgeLetter('\u00e9cole'), '\u00c9');
  assert.equal(P.badgeLetter('...'), '?');
  assert.equal(P.badgeLetter(''), '?');
  assert.equal(P.badgeLetter(undefined), '?');
  assert.equal(P.badgeColor({ name: 'x', color: P.COLORS[2] }), P.COLORS[2], 'the project colour wins');
  const a = P.badgeColor({ name: 'checkout-web', color: 'not-a-colour' });
  assert.equal(a, P.badgeColor({ name: 'checkout-web' }), 'stable for the same name');
  assert.ok(P.COLORS.includes(a) && a !== '#ffffff');
  assert.equal(P.wtLabel({ main: true, branch: 'main', title: 'x' }), 'main');
  assert.equal(P.wtLabel({ branch: 'feat/a', title: 'feat(A-1): show currency', name: 'a' }), 'feat(A-1): show currency');
  assert.equal(P.wtLabel({ branch: 'feat/a', title: '', name: 'a' }), 'feat/a');
});

test('projects rail: worktrees Jade did not create are hidden until asked, with a hint and a pill', () => {
  let s = P.initial();
  s = P.reduce(s, { type: 'addProject', path: '/a', name: 'a' });
  const id = s.projects[0].id;
  const wt = (name, o) => ({ path: '/wt/' + name, name, branch: name, main: false, workspaceId: '', changed: 0, ahead: 0, last: 0, hidden: false, ...o });
  const tree = (n) => ({ worktrees: [wt('main', { path: '/a', main: true }), wt('mine', { workspaceId: 'w1' })].concat(Array.from({ length: n }, (_, i) => wt('found' + i, { hidden: true }))) });
  const names = (rs) => rs.filter((r) => r.kind === 'worktree').map((r) => r.wt.name);
  const kinds = (rs) => rs.map((r) => r.kind);
  assert.equal(P.hiddenOf(tree(2)).length, 2);
  assert.equal(P.hiddenOf(null).length, 0);
  let rs = P.rows(s, { trees: { '/a': tree(2) } });
  assert.deepEqual(names(rs), ['main', 'mine']);
  assert.deepEqual(kinds(rs).slice(0, 2), ['project', 'hint']);
  assert.equal(rs[0].hidden, 2); assert.equal(rs[0].many, false);
  assert.equal(rs[1].open, false);
  assert.equal(P.rows(s, { trees: { '/a': tree(P.MANY_HIDDEN) } })[0].many, true, 'many hidden worktrees add the pill');
  assert.equal(kinds(P.rows(s, { trees: { '/a': tree(0) } })).includes('hint'), false, 'nothing hidden, no hint');
  // expand
  s = P.reduce(s, { type: 'hidden', id, open: true });
  rs = P.rows(s, { trees: { '/a': tree(2) } });
  assert.deepEqual(names(rs), ['main', 'mine', 'found0', 'found1']);
  assert.equal(rs[1].open, true);
  // dismiss the hint: it goes, the worktrees stay hidden
  s = P.reduce(P.reduce(s, { type: 'hidden', id, open: false }), { type: 'hidden', id, dismissed: true });
  rs = P.rows(s, { trees: { '/a': tree(2) } });
  assert.equal(kinds(rs).includes('hint'), false);
  assert.deepEqual(names(rs), ['main', 'mine']);
  // the choice survives a save and a load; bad values are refused
  const back = P.sanitize(JSON.parse(JSON.stringify(s)));
  assert.equal(back.projects[0].hintOff, true);
  assert.throws(() => P.reduce(s, { type: 'hidden', id, open: 'yes' }), /true or false/);
  assert.throws(() => P.reduce(s, { type: 'hidden', id: 'p99', open: true }), /no longer exists/);
  // searching and "only active" never show the hint
  s = P.reduce(s, { type: 'hidden', id, dismissed: false });
  assert.equal(kinds(P.rows(s, { trees: { '/a': tree(2) }, filter: 'mine' })).includes('hint'), false);
  // stale: idle and old only
  assert.equal(P.isStale({ last: 1000 }, 'idle', 1000 + 30 * 86400), true);
  assert.equal(P.isStale({ last: 1000 }, 'review', 1000 + 30 * 86400), false);
  assert.equal(P.isStale({ last: 1000, main: true }, 'idle', 1000 + 30 * 86400), false);
  assert.equal(P.isStale({ last: 1000 }, 'idle', 1000 + 86400), false);
});

test('projects rail: hint texts, agent marks and icons', () => {
  assert.equal(rail.hintText(1, 'pt-BR'), 'Ocultando 1 worktree descoberta');
  assert.equal(rail.hintText(3, 'pt-BR'), 'Ocultando 3 worktrees descobertas');
  assert.equal(rail.hintText(2, 'en-US'), 'Hiding 2 discovered worktrees');
  assert.equal(rail.pillText(5, 'pt-BR'), '5 worktrees ocultas');
  assert.equal(rail.pillText(5, 'en'), '5 hidden worktrees');
  assert.equal(rail.agentOf('claude'), 'claude'); assert.equal(rail.agentOf('Codex-cli'), 'codex'); assert.equal(rail.agentOf(''), 'jade'); assert.equal(rail.agentOf('weird'), 'jade');
  for (const n of ['branch', 'home', 'chevron', 'dots', 'plus', 'check', 'x', 'gear', 'help', 'refresh', 'layout', 'claude', 'codex', 'kiro', 'jade']) assert.ok(rail.ICONS[n] && rail.ICONS[n].length, n);
});

// -- wiring and static rules -----------------------------------------------------------------------------------------------------------
test('every new request is exposed by the preload and handled in the main process', () => {
  const names = ['workspaceBranches', 'workspaceCreate', 'workspaceList', 'workspaceMerge', 'workspaceArchive', 'workspaceDeleteBranch', 'workspacePr', 'workspaceTouch', 'reposStatus', 'dropPrepare', 'dropCopy', 'projectsGet', 'projectsDispatch', 'projectsTree', 'projectsScan', 'projectReveal'];
  const handled = (read('src/workspaces.js') + read('src/projects.js')).match(/handle\('jade:(\w+)'/g).map((m) => /'jade:(\w+)'/.exec(m)[1]);
  const pre = read('src/preload.js');
  for (const n of names) { assert.ok(handled.includes(n), 'no handler for ' + n); assert.ok(pre.includes(`'${n}'`), 'not in the preload: ' + n); }
  assert.ok(read('src/main.js').includes("require('./workspaces').register") && read('src/main.js').includes("require('./projects').register"));
  assert.ok(pre.includes('webUtils.getPathForFile'));
});

test('the new renderer files are in the page, never use innerHTML or eval, and are clean UTF-8', () => {
  const html = read('renderer/index.html');
  const files = ['layout-core', 'split', 'jump', 'workspaces', 'workspaces-drop', 'projects-core', 'projects'];
  for (const f of files) {
    assert.ok(html.includes(`features/${f}.js`), f + '.js is not loaded');
    const src = read(`renderer/features/${f}.js`);
    assert.ok(!/\.innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(src), f);
    assert.ok(!src.startsWith('\ufeff') && !/\ufffd/.test(src), f + ' encoding');
  }
  assert.ok(html.indexOf('features/projects-core.js') < html.indexOf('features/projects.js'));
  assert.ok(html.indexOf('features/layout-core.js') < html.indexOf('features/split.js'));
  for (const c of ['split', 'workspaces']) assert.ok(html.includes(`features/${c}.css`));
  assert.ok(!/unsafe-inline|unsafe-eval/.test(/Content-Security-Policy" content="([^"]+)"/.exec(html)[1]));
});

test('the pages have icons and the shell offers the new shortcuts', () => {
  assert.ok(icons.NAV.workspaces && icons.NAV.workspaces.shapes.length);
  assert.ok(read('renderer/index.html').includes('data-page="workspaces"'));
  const shell = read('renderer/features/shell.js');
  assert.ok(shell.includes('paletteSources') && shell.includes("'+E'"));
  assert.ok(read('renderer/features/pages.js').includes('J.projects.settingRows'));
  assert.ok(read('renderer/features/panel.js').includes('hub.workspaces.repoBlock'));
});

// -- workspace folders: a group that remembers its folder, one project per repository --------------------------------------
const repo = (p, n) => ({ path: p, name: n });
const mika = () => [repo('C:\\w\\mika\\portal', 'portal'), repo('C:\\w\\mika\\services', 'services'), repo('C:\\w\\mika\\web', 'web')];

test('workspace folder: add makes a group with its root and one project per repository', () => {
  const s = P.reduce(P.initial(), { type: 'addWorkspace', root: 'C:\\w\\mika', repos: mika() });
  assert.deepEqual(s.groups.map((g) => [g.name, g.root, g.depth]), [['mika', 'C:\\w\\mika', 1]]);
  assert.deepEqual(s.projects.map((p) => [p.name, p.group]), [['portal', s.groups[0].id], ['services', s.groups[0].id], ['web', s.groups[0].id]]);
  assert.throws(() => P.reduce(s, { type: 'addWorkspace', root: 'c:/w/mika/', repos: mika() }), /already a workspace/);
  assert.throws(() => P.reduce(P.initial(), { type: 'addWorkspace', root: 'C:\\w\\x', repos: 'no' }), /repos/);
  assert.equal(P.reduce(s, { type: 'addWorkspace', root: 'C:\\o\\mika', repos: [repo('C:\\o\\mika\\a', 'a')] }).groups[1].name, 'mika 2', 'a taken name gets a number');
});

test('workspace folder: repositories already in the list are merged, never duplicated; the parent project is replaced', () => {
  let s = P.initial();
  s = P.reduce(s, { type: 'addProject', path: 'C:\\w\\mika', name: 'mika' }); // today: the parent folder as one project
  s = P.reduce(s, { type: 'addProject', path: 'c:/w/mika/web/', name: 'web' }); // same folder as a repository, other spelling
  const before = s.projects.length;
  s = P.reduce(s, { type: 'addWorkspace', root: 'C:\\w\\mika', repos: mika() });
  assert.equal(before, 2);
  assert.deepEqual(s.projects.map((p) => p.name).sort(), ['portal', 'services', 'web']);
  const g = s.groups[0].id;
  assert.ok(s.projects.every((p) => p.group === g), 'the existing web project moved into the workspace');
  assert.equal(s.projects.find((p) => p.name === 'web').id, 'p2', 'and kept its id');
  const dup = P.reduce(P.initial(), { type: 'addWorkspace', root: 'C:\\w\\mika', repos: [repo('C:\\w\\mika\\a', 'a'), repo('c:/w/mika/a', 'a')] });
  assert.equal(dup.projects.length, 1);
});

test('workspace folder: rescan adds new repositories, flags removed ones and un-flags returned ones', () => {
  let s = P.reduce(P.initial(), { type: 'addWorkspace', root: 'C:\\w\\mika', repos: mika() });
  const g = s.groups[0].id;
  s = P.reduce(s, { type: 'addProject', path: 'C:\\elsewhere\\tool', name: 'tool', group: g }); // put there by hand: outside the folder
  s = P.reduce(s, { type: 'rescanWorkspace', id: g, repos: [mika()[0], mika()[1], repo('C:\\w\\mika\\api', 'api')] });
  const by = (n) => s.projects.find((p) => p.name === n);
  assert.deepEqual([by('web').missing, by('portal').missing, by('api').group === g, by('tool').missing], [true, false, true, undefined]);
  s = P.reduce(s, { type: 'rescanWorkspace', id: g, repos: mika() });
  assert.equal(by('web').missing, false);
  assert.equal(s.projects.length, 5, 'nothing is deleted by a rescan');
  assert.throws(() => P.reduce(P.reduce(P.initial(), { type: 'addGroup', name: 'plain' }), { type: 'rescanWorkspace', id: 'g1', repos: [] }), /not a workspace folder/);
});

test('workspace folder: remove drops the group and its projects only; rename keeps the root', () => {
  let s = P.reduce(P.initial(), { type: 'addProject', path: 'C:\\w\\solo', name: 'solo' });
  s = P.reduce(s, { type: 'addWorkspace', root: 'C:\\w\\mika', repos: mika() });
  const g = s.groups[0].id;
  s = P.reduce(s, { type: 'renameGroup', id: g, name: 'Mika team' });
  assert.deepEqual([s.groups[0].name, s.groups[0].root], ['Mika team', 'C:\\w\\mika']);
  s = P.reduce(s, { type: 'removeWorkspace', id: g });
  assert.deepEqual([s.groups.length, s.projects.map((p) => p.name)], [0, ['solo']]);
});

test('workspace folder: saved settings keep roots and flags; old settings load unchanged; a bad root is dropped, not the group', () => {
  const s = P.reduce(P.initial(), { type: 'addWorkspace', root: 'C:\\w\\mika', depth: 2, repos: mika() });
  const flagged = P.reduce(s, { type: 'rescanWorkspace', id: s.groups[0].id, repos: [mika()[0]] });
  const back = P.sanitize(JSON.parse(JSON.stringify(flagged)));
  assert.deepEqual(back.groups.map((g) => [g.root, g.depth]), [['C:\\w\\mika', 2]]);
  assert.deepEqual(back.projects.map((p) => !!p.missing), [false, true, true]);
  const old = P.sanitize({ groups: [{ id: 'g1', name: 'Work' }, { id: 'g2', name: 'Bad', root: 7 }], projects: [{ path: '/a', name: 'a', group: 'g1' }, { path: '/mika', name: 'mika', group: 'g2' }] });
  assert.deepEqual(old.groups.map((g) => [g.name, g.root]), [['Work', undefined], ['Bad', undefined]]);
  assert.deepEqual(old.projects.map((p) => p.name), ['a', 'mika']);
});

test('workspace folder: a project that is a parent folder of repositories is offered for conversion until kept plain or converted', () => {
  let s = P.reduce(P.initial(), { type: 'addProject', path: 'C:\\w\\mika', name: 'mika' });
  s = P.reduce(s, { type: 'addProject', path: 'C:\\w\\solo', name: 'solo' });
  const trees = { 'C:\\w\\mika': { multi: true, worktrees: [] }, 'C:\\w\\solo': { multi: false, worktrees: [] } };
  assert.deepEqual(P.convertible(s, trees).map((p) => p.name), ['mika']);
  assert.deepEqual(P.convertible(P.reduce(s, { type: 'setProject', id: 'p1', plain: true }), trees), []);
  const done = P.reduce(s, { type: 'addWorkspace', root: 'C:\\w\\mika', repos: mika() });
  assert.deepEqual(P.convertible(done, trees), [], 'converted: the parent project is gone');
  assert.deepEqual(P.sanitize(JSON.parse(JSON.stringify(P.reduce(s, { type: 'setProject', id: 'p1', plain: true })))).projects[0].plain, true);
});

test('workspace folder: rows draw the header with its root and flag missing repositories', () => {
  let s = P.reduce(P.initial(), { type: 'addWorkspace', root: 'C:\\w\\mika', repos: mika() });
  s = P.reduce(s, { type: 'rescanWorkspace', id: s.groups[0].id, repos: [mika()[0]] });
  const rows = P.rows(s, {});
  assert.deepEqual([rows[0].kind, rows[0].ws, rows[0].count], ['group', true, 3]);
  assert.deepEqual(rows.filter((r) => r.kind === 'project').map((r) => [r.label, r.missing]), [['portal', false], ['services', true], ['web', true]]);
});

test('workspace folder: the scan payload and the main-process guards', () => {
  assert.deepEqual(wv.scan({ root: 'C:\\w\\mika' }), { root: 'C:\\w\\mika', depth: 1 });
  assert.deepEqual(wv.scan({ root: '/w/mika', depth: 2 }), { root: '/w/mika', depth: 2 });
  [{ root: '/w', depth: 3 }, { root: '/w', depth: '2' }, { root: '' }, { root: 'a\u0000b' }, { depth: 1 }, null, []].forEach((p) => assert.throws(() => wv.scan(p), /depth|root|object/));
  const src = read('src/projects.js');
  assert.ok(src.includes("handle('jade:projectsScan'") && src.includes('workspace_scan') && src.includes("existsSync(path.join(r.path, '.git'))"));
});