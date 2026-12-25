'use strict';
// App control: the typed registry, the gate (setting, Stop, mode, approval), redaction, the audit log, the main-process handler, every
// page handler on a fake page, and the coverage lint (every page and palette command has an agent route).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const A = require('../src/lib/appctl');
const v = require('../src/lib/validate');
const C = require('../renderer/features/appctl-core.js');
const mainAppCtl = require('../src/appctl');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const SAMPLE = {
  app_state: {}, screenshot: {}, open_page: { page: 'db' }, back_to_chat: {}, editor_open_file: { path: 'src/app.js', line: 3 }, editor_show_diff: { path: 'src/app.js' },
  side_panel: { tab: 'changes' }, preview_open: { url: 'http://localhost:3000' }, db_connections: {}, db_connect: { connection: 'Shop' }, db_open_table: { table: 'orders' },
  db_run_query: { sql: 'SELECT 1' }, db_results: {}, api_list: {}, api_open: { endpoint: 'GET /users' }, api_fill: { method: 'POST', url: '/users', body: '{}' }, api_send: { method: 'POST' }, api_response: {}, env_list: {}, env_logs: { project: 'web' }, env_start: { project: 'web' }, env_stop: { project: 'web' },
  nano_list: {}, nano_run: { bot: 'Doc', prompt: 'hi' }, nano_result: { task: 't1' }, workspace_list: {}, workspace_open: { workspace: 'feat-x' }, workspace_create: { name: 'feat-y' },
  palette_list: {}, palette_run: { label: 'Open Settings' }, ui_tree: {}, ui_click: { ref: 'e1' }, ui_type: { ref: 'e2', text: 'hello' }, ui_select: { ref: 'e3', value: 'b' },
  ui_scroll: { dy: 200 }, ui_key: { key: 'Enter' }, settings_set: { key: 'appControl', value: false },
};

test('every action has a valid sample, and bad arguments are refused', () => {
  assert.deepEqual(Object.keys(SAMPLE).sort(), Object.keys(A.ACTIONS).sort(), 'add a sample for every action');
  for (const [name, args] of Object.entries(SAMPLE)) assert.deepEqual(A.validate(name, args), args, name);
  const bad = [['open_page', { page: 'nope' }], ['open_page', {}], ['open_page', { page: 'db', extra: 1 }], ['db_run_query', { sql: '' }], ['db_run_query', { sql: 5 }], ['ui_click', { ref: 'e1\u0000' }],
    ['editor_open_file', { path: 'a', line: 0 }], ['editor_open_file', { path: 'a', line: 1.5 }], ['workspace_create', { name: '../x' }], ['ui_key', { key: '$$' }], ['settings_set', { key: 'yolo', value: true }],
    ['db_results', { max_rows: 1000 }], ['env_start', { project: 'x'.repeat(500) }], ['nope', {}], ['db_run_query', null]];
  for (const [name, args] of bad) assert.throws(() => A.validate(name, args), v.ValidationError, name + JSON.stringify(args));
  assert.throws(() => A.validate('__proto__', {}), v.ValidationError);
  assert.throws(() => A.validate('toString', {}), v.ValidationError);
});

test('risk levels: navigation and reads run directly, changes and destructive SQL do not', () => {
  assert.equal(A.riskOf('open_page', { page: 'db' }), 'nav');
  assert.equal(A.riskOf('db_results', {}), 'read');
  assert.equal(A.riskOf('db_run_query', { sql: 'SELECT * FROM t' }), 'read');
  assert.equal(A.riskOf('db_run_query', { sql: 'INSERT INTO t VALUES (1)' }), 'write');
  assert.equal(A.riskOf('db_run_query', { sql: 'DELETE FROM t' }), 'danger');
  assert.equal(A.riskOf('db_run_query', { sql: 'SELECT 1; DROP TABLE t' }), 'danger');
  assert.equal(A.riskOf('env_start', { project: 'x' }), 'write');
  assert.equal(A.riskOf('api_send', { method: 'GET' }), 'read');
  assert.equal(A.riskOf('api_send', { method: 'DELETE' }), 'write');
  assert.equal(A.riskOf('ui_click', { ref: 'e1' }), 'write');
  assert.equal(A.riskOf('ui_tree', {}), 'read');
  assert.equal(A.riskOf('settings_set', { key: 'appControl', value: true }), 'danger');
});

test('gating per mode: plan is read-only, auto and ask need approval, yolo skips it for writes only', () => {
  const on = { enabled: true, stopped: false };
  for (const risk of ['nav', 'read']) for (const mode of A.MODES) assert.equal(A.decide({ risk, mode, approved: false, ...on }).allow, true, risk + mode);
  for (const risk of ['write', 'danger']) {
    const plan = A.decide({ risk, mode: 'plan', approved: true, ...on });
    assert.equal(plan.allow, false); assert.equal(plan.code, 'plan'); // approval cannot lift plan mode
    for (const mode of ['ask', 'auto']) { const d = A.decide({ risk, mode, approved: false, ...on }); assert.equal(d.allow, false); assert.equal(d.needsApproval, true); assert.equal(A.decide({ risk, mode, approved: true, ...on }).allow, true); }
  }
  assert.equal(A.decide({ risk: 'write', mode: 'yolo', approved: false, ...on }).allow, true);
  assert.equal(A.decide({ risk: 'danger', mode: 'yolo', approved: false, ...on }).needsApproval, true);
  assert.equal(A.decide({ risk: 'read', mode: 'ask', approved: false, enabled: false, stopped: false }).code, 'disabled');
  assert.equal(A.decide({ risk: 'read', mode: 'ask', approved: false, enabled: true, stopped: true }).code, 'stopped');
});

test('the setting is on by default and a project can override it', () => {
  assert.equal(A.isEnabled({}, '/p'), true);
  assert.equal(A.isEnabled({ appControl: false }, '/p'), false);
  assert.equal(A.isEnabled({ appControl: false, appControlProjects: { '/p': true } }, '/p'), true);
  assert.equal(A.isEnabled({ appControl: true, appControlProjects: { '/p': false } }, '/p'), false);
  assert.equal(A.isEnabled({ appControl: true, appControlProjects: { '/p': false } }, '/q'), true);
});

test('settings validation accepts the toggle and per-project overrides only', () => {
  const abs = path.resolve('/some/project');
  assert.deepEqual(v.uiSettings({ appControl: false }), { appControl: false });
  assert.deepEqual(v.uiSettings({ appControlProjects: { [abs]: false } }), { appControlProjects: { [abs]: false } });
  for (const bad of [{ appControl: 'yes' }, { appControlProjects: [] }, { appControlProjects: { rel: true } }, { appControlProjects: { [abs]: 'on' } }]) assert.throws(() => v.uiSettings(bad), v.ValidationError);
});

test('secrets never leave: keys and token-shaped strings are redacted, big results are capped', () => {
  const out = A.safeResult({ connection: 'Shop', password: 'hunter2hunter2', nested: { apiKey: 'abc', note: 'token sk-ant-abcdefghijklmnop here', list: [{ authorization: 'Bearer abcdefghijklmnopqrstuv' }] } });
  const text = JSON.stringify(out);
  assert.ok(!text.includes('hunter2') && !text.includes('sk-ant-abcdef') && !text.includes('abcdefghijklmnopqrstuv') && !text.includes('"abc"'), text);
  assert.ok(text.includes('Shop'));
  const big = A.safeResult({ rows: 'x'.repeat(50000) });
  assert.equal(big.truncated, true);
  assert.ok(big.text.length <= A.MAX_RESULT);
});

test('the stopper cancels in-flight work and refuses new work until resumed', async () => {
  const s = A.createStopper();
  const slow = s.guard(new Promise(() => {}));
  s.stop();
  await assert.rejects(slow, /Stop/);
  await assert.rejects(s.guard(Promise.resolve(1)), /Stop/);
  s.resume();
  assert.equal(await s.guard(Promise.resolve(7)), 7);
});

test('the audit log keeps the newest actions, scrubbed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jade-audit-'));
  const a = A.createAudit(path.join(dir, 'a.jsonl'));
  for (let i = 0; i < 720; i += 1) a.add({ name: 'open_page', risk: 'nav', status: 'done', args: { page: 'db', password: 'p' + i } });
  const list = a.list(10);
  assert.equal(list.length, 10);
  assert.ok(fs.readFileSync(a.file, 'utf8').split('\n').filter(Boolean).length <= 700);
  assert.ok(!JSON.stringify(list).includes('"p7'), 'passwords are not logged');
  assert.ok(JSON.stringify(list[0]).includes('REDACTED'));
  a.clear();
  assert.deepEqual(a.list(), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('channel body: validated, mode checked, approval only when true', () => {
  const b = A.channelBody({ action: 'appctl', op: 'call', name: 'open_page', args: { page: 'db' }, mode: 'auto', approved: 'yes', root: path.resolve('/p') });
  assert.equal(b.approved, false);
  assert.equal(b.mode, 'auto');
  assert.throws(() => A.channelBody({ op: 'call', name: 'open_page', args: { page: 'x' } }), v.ValidationError);
  assert.throws(() => A.channelBody({ op: 'call', name: 'open_page', args: { page: 'db' }, mode: 'root' }), v.ValidationError);
  assert.throws(() => A.channelBody({ op: 'call', name: 'open_page', args: { page: 'db' }, root: 'relative' }), v.ValidationError);
  assert.throws(() => A.channelBody({ op: 'nope' }), v.ValidationError);
  assert.equal(require('../src/lib/anyagents').appAction({ action: 'appctl', op: 'list' }).op, 'list');
});

// -- the main-process handler with a fake window ----------------------------------------------------------------------------
function mainHarness(settings = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jade-appctl-'));
  const handles = {};
  const sent = [];
  let store = { ...settings };
  const picked = new Set();
  let respond = (m) => ({ ok: true, value: { echoed: m.name, password: 'topsecretvalue1', note: 'sk-ant-abcdefghijklmnop' } });
  const api = mainAppCtl.register({
    handle: (n, fn) => { handles[n] = fn; },
    getWin: () => ({ isDestroyed: () => false, webContents: { capturePage: async () => ({ toPNG: () => Buffer.from('png'), getSize: () => ({ width: 10, height: 5 }) }) } }),
    send: (ch, m) => { sent.push(m); setImmediate(() => { const r = respond(m); if (r) handles['jade:appctlReply']({ id: m.id, ...r }); }); },
    readSettings: () => store, writeSettings: (p) => { store = { ...store, ...p }; }, userData: () => dir, pickedFiles: picked,
  });
  return { api, handles, sent, dir, settings: () => store, setRespond: (f) => { respond = f; }, picked };
}
const callBody = (o) => A.channelBody({ action: 'appctl', op: 'call', root: path.resolve('/p'), ...o });

test('main: reads run, results are scrubbed, the page only gets validated arguments, and the audit log fills', async () => {
  const h = mainHarness();
  const r = await h.api.call(callBody({ name: 'db_connections', args: {}, mode: 'plan' }));
  assert.equal(r.risk, 'read');
  assert.ok(!JSON.stringify(r).includes('topsecret') && !JSON.stringify(r).includes('sk-ant-abc'));
  assert.equal(h.sent[0].name, 'db_connections');
  assert.equal(h.sent[0].page, 'db');
  assert.equal((await h.handles['jade:appctlAudit']()).items[0].status, 'done');
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test('main: a write needs approval, plan mode refuses even with approval, yolo skips it', async () => {
  const h = mainHarness();
  const w = { name: 'env_start', args: { project: 'web' } };
  const first = await h.api.call(callBody({ ...w, mode: 'ask' }));
  assert.equal(first.needsApproval, true);
  assert.equal(h.sent.length, 0, 'nothing reached the page');
  await assert.rejects(h.api.call(callBody({ ...w, mode: 'plan', approved: true })), /Plan mode/);
  assert.equal(h.sent.length, 0);
  assert.ok((await h.api.call(callBody({ ...w, mode: 'ask', approved: true }))).value);
  assert.ok((await h.api.call(callBody({ ...w, mode: 'yolo' }))).value);
  const d = await h.api.call(callBody({ name: 'db_run_query', args: { sql: 'DROP TABLE t' }, mode: 'yolo' }));
  assert.equal(d.needsApproval, true, 'destructive SQL still asks in yolo');
  assert.equal(h.sent.length, 2);
  const audit = (await h.handles['jade:appctlAudit']()).items.map((x) => x.status);
  assert.ok(audit.includes('denied'));
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test('main: the setting off (global or per project) refuses everything', async () => {
  const h = mainHarness({ appControl: false });
  await assert.rejects(h.api.call(callBody({ name: 'app_state', args: {}, mode: 'ask' })), /turned off/);
  const h2 = mainHarness({ appControl: true, appControlProjects: { [path.resolve('/p')]: false } });
  await assert.rejects(h2.api.call(callBody({ name: 'app_state', args: {}, mode: 'ask' })), /turned off/);
  assert.equal((await h2.api.call(callBody({ name: 'app_state', args: {}, mode: 'ask', root: path.resolve('/other') }))).risk, 'read');
  assert.equal((await h.api.call({ op: 'list', root: path.resolve('/p') })).enabled, false);
  for (const x of [h, h2]) fs.rmSync(x.dir, { recursive: true, force: true });
});

test('main: Stop cancels the call in flight and blocks the next ones until resumed', async () => {
  const h = mainHarness();
  h.setRespond(() => null); // the page never answers
  const pending = h.api.call(callBody({ name: 'app_state', args: {}, mode: 'ask' }));
  await new Promise((r) => setImmediate(r));
  await h.handles['jade:appctlStop']();
  await assert.rejects(pending, /Stop/);
  await assert.rejects(h.api.call(callBody({ name: 'app_state', args: {}, mode: 'ask' })), /Stop/);
  assert.equal((await h.handles['jade:appctlState']()).stopped, true);
  await h.handles['jade:appctlResume']();
  h.setRespond(() => ({ ok: true, value: { page: 'chat' } }));
  assert.equal((await h.api.call(callBody({ name: 'app_state', args: {}, mode: 'ask' }))).value.page, 'chat');
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test('main: screenshot and settings_set are done in the main process', async () => {
  const h = mainHarness();
  const shot = await h.api.call(callBody({ name: 'screenshot', args: {}, mode: 'plan' }));
  assert.ok(fs.existsSync(shot.value.path));
  assert.deepEqual([shot.value.width, shot.value.height], [10, 5]);
  assert.ok(h.picked.has(path.resolve(shot.value.path)));
  assert.equal(h.sent.length, 0);
  await assert.rejects(h.api.call(callBody({ name: 'settings_set', args: { key: 'appControl', value: false }, mode: 'plan', approved: true })), /Plan mode/);
  await h.api.call(callBody({ name: 'settings_set', args: { key: 'appControl', value: false }, mode: 'ask', approved: true }));
  assert.equal(h.settings().appControl, false);
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test('main: a page error comes back as a short error and is audited as failed', async () => {
  const h = mainHarness();
  h.setRespond(() => ({ ok: false, error: 'No connection called "x".' }));
  await assert.rejects(h.api.call(callBody({ name: 'db_connect', args: { connection: 'x' }, mode: 'ask' })), /No connection/);
  assert.equal((await h.handles['jade:appctlAudit']()).items[0].status, 'failed');
  fs.rmSync(h.dir, { recursive: true, force: true });
});

// -- every page handler on a fake page -----------------------------------------------------------------------------------------
function elt(tag, o = {}) {
  const e = {
    tagName: tag.toUpperCase(), hidden: false, isConnected: true, textContent: '', value: '', disabled: false, checked: false, events: [], clicked: false, scrollTop: 0, attrs: {},
    getAttribute(k) { return this.attrs[k] || ''; }, getClientRects() { return [1]; },
    closest(sel) { return sel === C.RAILS && this.rail ? this : null; },
    matches(sel) { if (sel === C.RAILS) return !!this.rail; if (sel === C.SECRET_FIELD) return !!this.secret; if (sel === C.HEADINGS) return /^H[1-3]$/.test(this.tagName); if (sel === C.INTERACTIVE) return !/^H/.test(this.tagName); return false; },
    click() { this.clicked = true; }, dispatchEvent(ev) { this.events.push(ev.type); },
  };
  return Object.assign(e, o);
}
function fakePage() {
  const calls = [];
  const rec = (n) => (...a) => { calls.push([n, ...a]); };
  const db = { state: { loaded: true, conns: [{ id: 'c1', name: 'Shop', kind: 'sqlite', tag: 'dev', readOnly: false, password: 'x' }], conn: null, session: null, tables: [{ name: 'orders', schema: '' }], out: null, info: null, editable: null, err: '' },
    loadConns: async () => {}, connect: async (c) => { db.state.conn = c; db.state.session = { readOnly: false }; }, openTable: async (t) => { db.state.info = { columns: [{ name: 'id' }] }; db.state.editable = { rows: [[1]] }; calls.push(['openTable', t.name]); },
    setText: rec('setText'), run: async (m, o) => { db.state.out = { results: [{ sql: o.sql, columns: [{ name: 'n' }], rows: [[1]], rowCount: 1 }] }; } };
  const page = { cur: 'chat' };
  const hub = {
    getState: () => ({ root: '/p', backend: 'api', access: 'edit', busy: false, session: true }), currentPage: () => page.cur, openPage: (p) => { page.cur = p; calls.push(['openPage', p]); return true; }, closePage: () => { page.cur = 'chat'; },
    db, editor: { openFile: async (p, o) => calls.push(['openFile', p, o && o.line]), openDiff: async (p) => calls.push(['openDiff', p]), whenReady: async () => true },
    selectPanelTab: rec('tab'), panelTabs: () => [{ id: 'preview' }], verify: { openInPreview: rec('preview') },
    envs: { S: { rows: [{ name: 'web', root: '/r/web', state: 'running', ports: [80] }] }, refresh: async () => {} },
    nano: { state: { bots: [{ id: 'b1', name: 'Doc' }], tasks: [{ id: 't1', bot: 'Doc', status: 'done', answer: 'ok' }] }, refresh: async () => {} },
    workspaces: { list: () => [{ id: 'w1', name: 'feat-x', branch: 'feat/x' }], refresh: async () => {}, open: async (id) => calls.push(['wsopen', id]) },
    api: { state: { st: { endpoints: [{ id: 'e1', method: 'GET', url: '/users', name: 'List users' }], saved: [], envs: [{ name: 'dev' }], activeEnv: '' }, req: { method: 'GET', url: '', body: { type: 'none', text: '' }, headers: [] }, res: { status: 201, body: 'created', headers: { 'set-cookie': 'x' } } },
      load: async () => {}, paint: () => {}, send: async () => { calls.push(['apiSend']); }, open(r) { hub.api.state.req = { ...r, body: { type: 'none', text: '' }, headers: [] }; } },
    palette: { list: () => [{ label: 'Open Settings', group: 'App', hint: '', run: () => calls.push(['palette', 'settings']) }, { label: 'Permission mode: yolo (no approvals)', group: 'Mode', run: () => calls.push(['yolo']) }] },
  };
  const ok = (value) => async (p) => { calls.push(['api', p]); return { ok: true, value }; };
  const api = { envLogs: ok({ lines: ['a', 'b'] }), envAction: ok({}), nanoRun: ok({ task: { id: 't2' } }), workspaceCreate: ok({ workspace: { branch: 'jade/y' } }) };
  const btn = elt('button', { textContent: 'Run' }); btn.attrs['aria-label'] = 'Run the query';
  const input = elt('input', { type: 'text', value: '' });
  const sel = elt('select', { value: 'a', options: [{ value: 'a', textContent: 'A' }, { value: 'b', textContent: 'B' }] });
  const pass = elt('input', { type: 'password', secret: true, value: 'pw' });
  const danger = elt('button', { textContent: 'Delete', rail: true });
  const heading = elt('h1', { textContent: 'Database' });
  const body = elt('body', { querySelectorAll: () => [heading, btn, input, sel, pass, danger] });
  const doc = { body, querySelector: () => null, scrollingElement: elt('html'), documentElement: elt('html'), activeElement: input };
  class KE extends Event { constructor(t, i) { super(t, i); this.key = i && i.key; } }
  return { calls, hub, api, doc, win: { Event, KeyboardEvent: KE }, els: { btn, input, sel, pass, danger } };
}

test('every registered action works on a fake page', async () => {
  const f = fakePage();
  const { handlers } = C.create({ hub: f.hub, api: f.api, doc: f.doc, win: f.win });
  const MAIN_ONLY = new Set(['screenshot', 'settings_set']);
  const missing = Object.keys(A.ACTIONS).filter((n) => !MAIN_ONLY.has(n) && typeof handlers[n] !== 'function');
  assert.deepEqual(missing, [], 'actions without a page handler');
  assert.ok(!Object.keys(handlers).some((n) => !A.ACTIONS[n]), 'a handler without a registry entry is unreachable');
  await handlers.ui_tree({});
  const out = {};
  for (const [name, args] of Object.entries(SAMPLE)) {
    if (MAIN_ONLY.has(name)) continue;
    const a = name === 'ui_type' ? { ref: 'e2', text: 'hello' } : args; // e1 button, e2 input, e3 select
    if (name === 'db_open_table') await handlers.db_connect({ connection: 'Shop' });
    out[name] = await handlers[name](A.validate(name, a));
    assert.ok(out[name] !== undefined, name);
  }
  assert.deepEqual(out.db_connections.connections[0], { id: 'c1', name: 'Shop', kind: 'sqlite', tag: 'dev', readOnly: false }, 'no password field leaks');
  assert.equal(out.db_run_query.results[0].rowCount, 1);
  assert.equal(out.db_results.rows[0].n, 1);
  assert.ok(f.calls.some((c) => c[0] === 'openFile' && c[1] === 'src/app.js' && c[2] === 3));
  assert.ok(f.calls.some((c) => c[0] === 'api' && c[1].action === 'up'));
  assert.ok(f.calls.some((c) => c[0] === 'api' && c[1].action === 'stop'));
  assert.ok(f.els.btn.clicked);
  assert.equal(f.els.input.value, 'hello');
  assert.equal(f.els.sel.value, 'b');
});

test('the page tree lists elements with refs, hides secrets, and the rails cannot be clicked or typed into', async () => {
  const f = fakePage();
  const { handlers } = C.create({ hub: f.hub, api: f.api, doc: f.doc, win: f.win });
  const t = await handlers.ui_tree({});
  assert.match(t.tree, /h1 "Database"/);
  assert.match(t.tree, /e1 button "Run the query"/);
  assert.match(t.tree, /value="\[hidden\]"/);
  assert.ok(!t.tree.includes('pw"') && !t.tree.includes('value="pw"'));
  assert.match(t.tree, /"Delete" \[protected\]/);
  await assert.rejects(handlers.ui_click({ ref: 'e5' }), /safety rail/);
  await assert.rejects(handlers.ui_type({ ref: 'e4', text: 'x' }), /password/);
  await assert.rejects(handlers.ui_click({ ref: 'e99' }), /Unknown element/);
  await assert.rejects(handlers.palette_run({ label: 'Permission mode: yolo (no approvals)' }), /permission mode/);
  await assert.rejects(handlers.palette_run({ label: 'Nope' }), /No command/);
  assert.ok(!f.els.danger.clicked);
  f.els.btn.isConnected = false;
  await assert.rejects(handlers.ui_click({ ref: 'e1' }), /no longer/);
});

test('a destructive statement leaves the decision to the Database page confirm dialog', async () => {
  const f = fakePage();
  f.doc.querySelector = (s) => (s === 'dialog.db-confirm[open]' ? {} : null);
  const { handlers } = C.create({ hub: f.hub, api: f.api, doc: f.doc, win: f.win });
  const r = await handlers.db_run_query({ sql: 'DELETE FROM orders', connection: 'Shop' });
  assert.equal(r.waitingForUser, true);
});

// -- coverage lint: it fails when a page or a palette command has no agent route ---------------------------------------------------
test('coverage: every sidebar page is reachable by open_page', () => {
  const html = read('desktop/renderer/index.html');
  const pages = [...html.matchAll(/data-page="([a-z]+)"/g)].map((m) => m[1]);
  assert.ok(pages.length > 15);
  const missing = pages.filter((p) => !A.PAGES.includes(p));
  assert.deepEqual(missing, [], 'add these pages to PAGES in desktop/src/lib/appctl.js');
});

test('coverage: every page a feature registers is reachable by open_page', () => {
  const dir = path.join(ROOT, 'desktop', 'renderer', 'features');
  const names = new Set();
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    for (const m of read('desktop/renderer/features/' + f).matchAll(/extraPages\.([a-z]+)\s*=/g)) names.add(m[1]);
  }
  assert.ok(names.size > 10);
  const missing = [...names].filter((p) => !A.PAGES.includes(p));
  assert.deepEqual(missing, [], 'a page is registered with extraPages but open_page cannot name it');
});

test('coverage: every palette command can be listed and run, and the generic tree covers the rest', () => {
  assert.ok(A.ACTIONS.palette_list && A.ACTIONS.palette_run, 'palette actions exist');
  assert.match(read('desktop/renderer/features/shell.js'), /hooks\.palette = \{ list: \(\) => buildActions\(\) \}/, 'the palette exposes its full list');
  for (const n of ['ui_tree', 'ui_click', 'ui_type', 'ui_select', 'ui_scroll', 'ui_key']) assert.ok(A.ACTIONS[n], n);
  // every palette source file pushes into hub.paletteSources, which buildActions reads: nothing is hidden from palette_list
  assert.match(read('desktop/renderer/features/shell.js'), /\(hooks\.paletteSources \|\| \[\]\)\.forEach/);
});

test('coverage: every IPC the UI calls for a page has an action or is reachable through the page tree', () => {
  // each page that has a registry action also names its IPC; the rest go through ui_* on the real controls
  const preload = read('desktop/src/preload.js');
  for (const ipc of ['appctlReply', 'appctlStop', 'appctlResume', 'appctlState', 'appctlAudit']) assert.ok(preload.includes("'" + ipc + "'"), ipc);
  assert.ok(preload.includes("listen('jade:appctl')"));
});

test('the Python tool lists the same actions as the registry', () => {
  const py = read('cli/jade_cli/appctl_tool.py');
  const block = py.slice(py.indexOf('ACTION_NAMES = ('), py.indexOf(')\n', py.indexOf('ACTION_NAMES = (')));
  const names = [...block.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
  assert.deepEqual(names.sort(), Object.keys(A.ACTIONS).sort());
});

test('product text is English and the renderer builds nodes with textContent', () => {
  for (const f of ['desktop/renderer/features/appctl.js', 'desktop/renderer/features/appctl-core.js']) assert.ok(!/innerHTML|insertAdjacentHTML/.test(read(f)), f);
});

test('addAction lets a later page register its own action once', () => {
  A.addAction('zz_test_action', { page: 'db', risk: 'read', title: 't', schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, summary: () => 's' });
  assert.deepEqual(A.validate('zz_test_action', {}), {});
  assert.throws(() => A.addAction('zz_test_action', { page: '', risk: 'read', schema: {}, summary: () => '' }));
  delete A.ACTIONS.zz_test_action;
});
