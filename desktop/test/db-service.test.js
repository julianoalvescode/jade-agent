'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dv = require('../src/lib/dbvalidate');
const { ValidationError } = require('../src/lib/validate');
const { register } = require('../src/db');
const sqliteDriver = require('../src/db/drivers/sqlite');

const HAS_SQLITE = sqliteDriver.available() && (() => { try { return typeof new (require('node:sqlite').DatabaseSync)(':memory:').prepare('select 1').columns === 'function'; } catch { return false; } })();
const lite = { skip: HAS_SQLITE ? false : 'node:sqlite with columns() is not available in this Node' };

const fakeSafe = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(String(s).split('').reverse().join(''), 'utf8'),
  decryptString: (b) => Buffer.from(b).toString('utf8').split('').reverse().join(''),
};

function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jade-db-'));
  let settings = {};
  const handlers = new Map();
  const calls = [];
  const api = register({
    handle: (ch, fn) => handlers.set(ch, fn),
    call: async (type, payload) => { calls.push({ type, payload }); if (type === 'db_export_xlsx') fs.writeFileSync(payload.path, 'xlsx'); return {}; }, // the engine writes the workbook
    readSettings: () => settings,
    writeSettings: (patch) => { settings = { ...settings, ...patch }; },
    safeStorage: fakeSafe,
    userData: () => dir,
    autoPath: (name) => path.join(dir, name),
    ...extra,
  });
  const run = (ch, payload) => handlers.get('jade:' + ch)(payload);
  const file = path.join(dir, 'sample.db');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE orgs (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, org_id INTEGER REFERENCES orgs(id), note TEXT);
    CREATE UNIQUE INDEX users_name ON users(name);
    CREATE VIEW v_users AS SELECT id, name FROM users;
    CREATE TABLE nopk (a TEXT, b TEXT);
    INSERT INTO orgs VALUES (1, 'Acme'), (2, 'Globex');`);
  for (let i = 1; i <= 350; i++) db.prepare('INSERT INTO users (name, org_id, note) VALUES (?, ?, ?)').run(`user${i}`, 1 + (i % 2), i % 5 === 0 ? null : `n${i}`);
  db.close();
  return { dir, run, api, file, calls, settings: () => settings, cleanup: async () => { await api.closeAll(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
const ROOT = path.join(os.tmpdir(), 'project-x');
async function newConn(t, over = {}) {
  const r = await t.run('dbSave', { root: ROOT, conn: { name: 'Sample', kind: 'sqlite', file: t.file, ...over } });
  return r.conn;
}

test('validation: connection shapes, ports, hosts and ids', () => {
  const ok = dv.conn({ name: 'Local', kind: 'postgres', host: 'localhost', database: 'app', user: 'me', tag: 'dev' });
  assert.equal(ok.port, 5432);
  assert.equal(ok.ssl, 'disable');
  assert.equal(dv.conn({ name: 'M', kind: 'mysql', host: 'db.example.com', port: '3307', ssh: 'bastion' }).port, 3307);
  assert.equal(dv.conn({ name: 'S', kind: 'mssql', host: '10.0.0.5' }).port, 1433);
  assert.throws(() => dv.conn({ name: 'x', kind: 'oracle', host: 'h' }), ValidationError);
  assert.throws(() => dv.conn({ name: 'x', kind: 'postgres', host: 'h h' }), /host/);
  assert.throws(() => dv.conn({ name: 'x', kind: 'postgres', host: 'h', port: 70000 }), /port/);
  assert.throws(() => dv.conn({ name: 'x', kind: 'postgres', host: 'h', ssl: 'maybe' }), /ssl/);
  assert.throws(() => dv.conn({ name: 'x', kind: 'postgres', host: 'h', tag: 'staging' }), /tag/);
  assert.throws(() => dv.conn({ name: 'x', kind: 'postgres', host: 'h', ssh: '-oProxyCommand=x' }), /ssh/);
  assert.throws(() => dv.conn({ name: '', kind: 'sqlite', file: 'a' }), /name/);
  assert.throws(() => dv.conn({ name: 'x', kind: 'sqlite' }), /file/);
  assert.throws(() => dv.conn({ name: 'x', kind: 'sqlite', file: 'a\u0000b' }), /file/);
  assert.throws(() => dv.dbRun({ root: '/p', id: 'zz', sql: 'select 1' }), /id/);
  assert.throws(() => dv.dbRun({ root: '/p', id: 'abcdef12', sql: '' }), /sql is required/);
  assert.throws(() => dv.dbRun({ root: '/p', id: 'abcdef12', sql: 'select 1', maxRows: 0 }), /maxRows/);
  assert.throws(() => dv.dbRun({ root: '/p', id: 'abcdef12', sql: 'select 1', page: { limit: 5, offset: -1 } }), /page/);
  assert.throws(() => dv.dbEdit({ root: '/p', id: 'abcdef12', table: 't', changes: [{ op: 'update', key: { id: { x: 1 } }, set: { a: 1 } }] }), /value/);
  assert.throws(() => dv.dbEdit({ root: '/p', id: 'abcdef12', table: 't', changes: [{ op: 'truncate' }] }), /op must/);
  assert.throws(() => dv.dbExport({ resultId: 'abc', format: 'csv' }), /resultId/);
  assert.throws(() => dv.dbExport({ resultId: 'abcdef12', format: 'pdf' }), /format/);
  assert.throws(() => dv.dbAsk({ root: '/p', id: 'abcdef12', task: 'delete' }), /task/);
  assert.throws(() => dv.dbSave({ root: '/p', conn: { name: 'x', kind: 'sqlite', file: 'a' }, password: 5 }), /password/);
  assert.equal(dv.dbSave({ root: '/p', conn: { name: 'x', kind: 'sqlite', file: 'a' }, password: 'pw' }).password, 'pw');
});

test('connections are per project, passwords go to the secure store only', lite, async (t) => {
  const h = setup();
  try {
    const c = await h.run('dbSave', { root: ROOT, conn: { name: 'Prod', kind: 'postgres', host: 'db.example.com', database: 'app', user: 'me', tag: 'prod' }, password: 'hunter2-secret' });
    assert.equal(c.conn.readOnly, true, 'prod defaults to read-only');
    assert.equal(c.conn.hasPassword, true);
    const settings = JSON.stringify(h.settings());
    assert.ok(!settings.includes('hunter2-secret'), 'the password is not in the settings in clear');
    assert.ok(settings.includes('enc:'));
    const list = await h.run('dbList', { root: ROOT });
    assert.equal(list.conns.length, 1);
    assert.ok(!JSON.stringify(list).includes('hunter2'), 'a list never carries the password');
    assert.deepEqual((await h.run('dbList', { root: path.join(os.tmpdir(), 'other') })).conns, []);
    const dev = await h.run('dbSave', { root: ROOT, conn: { name: 'Dev', kind: 'postgres', host: 'localhost', tag: 'dev' } });
    assert.equal(dev.conn.readOnly, false);
    const kept = await h.run('dbSave', { root: ROOT, conn: { name: 'Prod', kind: 'postgres', host: 'db.example.com', tag: 'uat', readOnly: false, id: c.conn.id } });
    assert.equal(kept.conn.readOnly, false, 'turning read-only off on purpose is kept');
    assert.equal(kept.conn.hasPassword, true, 'editing a connection keeps its password');
    await h.run('dbSecretClear', { root: ROOT, id: c.conn.id });
    assert.equal((await h.run('dbList', { root: ROOT })).conns.find((x) => x.id === c.conn.id).hasPassword, false);
    await h.run('dbDelete', { root: ROOT, id: dev.conn.id });
    assert.equal((await h.run('dbList', { root: ROOT })).conns.length, 1);
  } finally { await h.cleanup(); }
});

test('without secure storage a password is refused instead of saved in clear', lite, async () => {
  const h = setup({ safeStorage: { isEncryptionAvailable: () => false } });
  try {
    await assert.rejects(h.run('dbSave', { root: ROOT, conn: { name: 'x', kind: 'sqlite', file: h.file }, password: 'pw' }), /Secure storage/);
    assert.equal(JSON.stringify(h.settings()).includes('pw'), false);
  } finally { await h.cleanup(); }
});

test('SQLite end to end: schema, columns, indexes, run, limit, paging, sort of results', lite, async () => {
  const h = setup();
  try {
    const c = await newConn(h);
    assert.deepEqual(await h.run('dbTest', { root: ROOT, conn: { name: 'x', kind: 'sqlite', file: h.file } }).then((r) => r.ok), true);
    const schema = await h.run('dbSchema', { root: ROOT, id: c.id });
    assert.deepEqual(schema.tables.map((x) => `${x.name}:${x.type}`), ['nopk:table', 'orgs:table', 'users:table', 'v_users:view']);
    const t = await h.run('dbTable', { root: ROOT, id: c.id, schema: 'main', table: 'users' });
    assert.deepEqual(t.columns.map((x) => [x.name, x.pk, x.nullable]), [['id', true, false], ['name', false, true], ['org_id', false, true], ['note', false, true]]);
    assert.deepEqual(t.columns[2].fk, { schema: 'main', table: 'orgs', column: 'id' });
    assert.deepEqual(t.indexes.find((x) => x.name === 'users_name'), { name: 'users_name', unique: true, columns: ['name'] });

    const r1 = await h.run('dbRun', { root: ROOT, id: c.id, sql: 'SELECT * FROM users ORDER BY id' });
    const res = r1.results[0];
    assert.equal(res.rowCount, 200, 'LIMIT 200 is added to a SELECT without a limit');
    assert.equal(res.limited, true);
    assert.equal(res.more, true);
    assert.deepEqual(res.columns.map((x) => x.name), ['id', 'name', 'org_id', 'note']);
    assert.equal(res.rows[4][3], null, 'NULL stays null');
    const own = await h.run('dbRun', { root: ROOT, id: c.id, sql: 'SELECT id FROM users LIMIT 3' });
    assert.equal(own.results[0].limited, false);
    assert.equal(own.results[0].more, false);
    const off = await h.run('dbRun', { root: ROOT, id: c.id, sql: 'SELECT id FROM users', autoLimit: 0, maxRows: 50 });
    assert.equal(off.results[0].rowCount, 50);
    assert.equal(off.results[0].more, true, 'the fetch cap is reported');
    const page = await h.run('dbRun', { root: ROOT, id: c.id, sql: 'SELECT id FROM users ORDER BY id', page: { limit: 200, offset: 200 } });
    assert.equal(page.results[0].rowCount, 150);
    assert.equal(page.results[0].rows[0][0], 201);
    assert.equal(page.results[0].more, false);
    const multi = await h.run('dbRun', { root: ROOT, id: c.id, sql: 'SELECT 1 AS a; SELECT name FROM orgs ORDER BY id; SELECT * FROM nope; SELECT 3' });
    assert.equal(multi.results.length, 3, 'a script stops at the first error');
    assert.equal(multi.results[1].rows.length, 2);
    assert.match(multi.results[2].error, /no such table/);
    const hist = await h.run('dbHistory', { root: ROOT, id: c.id });
    assert.equal(hist.items[0].ok, false);
    assert.ok(hist.items.length >= 4);
    await h.run('dbHistoryClear', { root: ROOT, id: c.id });
    assert.deepEqual((await h.run('dbHistory', { root: ROOT, id: c.id })).items, []);
    const ex = await h.run('dbExplain', { root: ROOT, id: c.id, sql: 'SELECT * FROM users WHERE id = 1' });
    assert.ok(ex.rows.length >= 1);
  } finally { await h.cleanup(); }
});

test('destructive statements need the confirm token from the first answer', lite, async () => {
  const h = setup();
  try {
    const c = await newConn(h);
    const sqlText = 'DELETE FROM users';
    const first = await h.run('dbRun', { root: ROOT, id: c.id, sql: sqlText });
    assert.equal(first.needsConfirm, true);
    assert.deepEqual(first.items[0].reasons, ['DELETE without WHERE']);
    assert.equal((await h.run('dbRun', { root: ROOT, id: c.id, sql: 'SELECT count(*) FROM users' })).results[0].rows[0][0], 350, 'nothing ran yet');
    const wrong = await h.run('dbRun', { root: ROOT, id: c.id, sql: sqlText, token: 'f'.repeat(32) });
    assert.equal(wrong.needsConfirm, true, 'a made-up token does not pass');
    const other = await h.run('dbRun', { root: ROOT, id: c.id, sql: 'DELETE FROM orgs' });
    const mixed = await h.run('dbRun', { root: ROOT, id: c.id, sql: 'DELETE FROM users WHERE id = 1', token: other.token });
    assert.equal(mixed.results[0].affected, 1, 'a statement with a WHERE needs no token');
    const bad = await h.run('dbRun', { root: ROOT, id: c.id, sql: 'DELETE FROM nopk', token: other.token });
    assert.equal(bad.needsConfirm, true, 'the token only fits the text it was issued for');
    const done = await h.run('dbRun', { root: ROOT, id: c.id, sql: 'DELETE FROM nopk', token: bad.token });
    assert.equal(done.results[0].affected, 0);
    const drop = await h.run('dbRun', { root: ROOT, id: c.id, sql: 'DROP TABLE nopk' });
    assert.deepEqual(drop.items[0].reasons, ['DROP']);
    await h.run('dbRun', { root: ROOT, id: c.id, sql: 'DROP TABLE nopk', token: drop.token });
    assert.ok(!(await h.run('dbSchema', { root: ROOT, id: c.id })).tables.some((x) => x.name === 'nopk'));
  } finally { await h.cleanup(); }
});

test('read-only connections refuse writes before anything runs', lite, async () => {
  const h = setup();
  try {
    const c = await newConn(h, { readOnly: true });
    assert.equal(c.readOnly, true);
    await assert.rejects(h.run('dbRun', { root: ROOT, id: c.id, sql: 'SELECT 1; UPDATE users SET name = 1 WHERE id = 1' }), /read-only/);
    await assert.rejects(h.run('dbRun', { root: ROOT, id: c.id, sql: 'CREATE TABLE z (a int)' }), /read-only/);
    await assert.rejects(h.run('dbRun', { root: ROOT, id: c.id, sql: 'DROP TABLE users' }), /read-only/);
    await assert.rejects(h.run('dbEditApply', { root: ROOT, id: c.id, schema: 'main', table: 'users', changes: [{ op: 'delete', key: { id: 1 } }] }), /read-only/);
    assert.equal((await h.run('dbRun', { root: ROOT, id: c.id, sql: 'SELECT count(*) FROM users' })).results[0].rows[0][0], 350);
    // even a statement the check missed cannot write: the file itself is opened read-only
    const s = await h.api.sessions.values().next().value;
    await assert.rejects(s.conn.run('INSERT INTO orgs VALUES (9, \'x\')', [], {}), /readonly|read-only|attempt to write/i);
  } finally { await h.cleanup(); }
});

test('pending edits: preview first, then one transaction, and a failure changes nothing', lite, async () => {
  const h = setup();
  try {
    const c = await newConn(h);
    const base = { root: ROOT, id: c.id, schema: 'main', table: 'users' };
    const changes = [
      { op: 'update', key: { id: 1 }, set: { name: "x'; DROP TABLE users;--", note: null } },
      { op: 'insert', values: { name: 'newbie', org_id: 2 } },
      { op: 'delete', key: { id: 2 } },
    ];
    const pre = await h.run('dbEditPreview', { ...base, changes });
    assert.equal(pre.statements.length, 3);
    assert.match(pre.statements[0].preview, /^UPDATE "main"."users" SET "name" = 'x''; DROP TABLE users;--', "note" = NULL WHERE "id" = 1;$/);
    await assert.rejects(h.run('dbEditApply', { ...base, changes }), /Review the changes first/);
    await assert.rejects(h.run('dbEditApply', { ...base, changes, token: 'a'.repeat(32) }), /Review the changes first/);
    const applied = await h.run('dbEditApply', { ...base, changes, token: pre.token });
    assert.equal(applied.applied, 3);
    const rows = (await h.run('dbRun', { root: ROOT, id: c.id, sql: 'SELECT id, name, note FROM users WHERE id IN (1, 2) OR name = \'newbie\' ORDER BY id', autoLimit: 0 })).results[0].rows;
    assert.deepEqual(rows.map((r) => r[1]), ["x'; DROP TABLE users;--", 'newbie']);
    assert.ok((await h.run('dbSchema', { root: ROOT, id: c.id })).tables.some((x) => x.name === 'users'), 'the injected text was only data');
    // the second change breaks a unique index, so the first must be rolled back too
    const bad = [{ op: 'update', key: { id: 3 }, set: { name: 'renamed-3' } }, { op: 'update', key: { id: 4 }, set: { name: 'user5' } }];
    const preBad = await h.run('dbEditPreview', { ...base, changes: bad });
    await assert.rejects(h.run('dbEditApply', { ...base, changes: bad, token: preBad.token }), /Nothing was changed.*UNIQUE/i);
    assert.equal((await h.run('dbRun', { root: ROOT, id: c.id, sql: 'SELECT name FROM users WHERE id = 3' })).results[0].rows[0][0], 'user3');
    // views, tables without a key and unknown columns are refused
    await assert.rejects(h.run('dbEditPreview', { ...base, table: 'v_users', changes: [{ op: 'delete', key: { id: 1 } }] }), /Views cannot be edited/);
    await assert.rejects(h.run('dbEditPreview', { ...base, table: 'nopk', changes: [{ op: 'delete', key: { a: 'x' } }] }), /no primary key/);
    await assert.rejects(h.run('dbEditPreview', { ...base, changes: [{ op: 'update', key: { id: 1 }, set: { ghost: 1 } }] }), /no column "ghost"/);
    await assert.rejects(h.run('dbEditPreview', { ...base, table: 'ghosts', changes: [{ op: 'delete', key: { id: 1 } }] }), /not found/);
  } finally { await h.cleanup(); }
});

test('a statement that runs too long is stopped and the connection still works', lite, async () => {
  const h = setup();
  try {
    const c = await newConn(h, { timeoutSec: 1 });
    const slow = 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 2000000000) SELECT count(*) FROM c';
    const r = await h.run('dbRun', { root: ROOT, id: c.id, sql: slow });
    assert.match(r.results[0].error, /longer than 1 s|stopped/);
    const again = await h.run('dbRun', { root: ROOT, id: c.id, sql: 'SELECT 1' });
    assert.equal(again.results[0].rows[0][0], 1);
  } finally { await h.cleanup(); }
});

test('cancel stops a running statement', lite, async () => {
  const h = setup();
  try {
    const c = await newConn(h, { timeoutSec: 60 });
    const slow = 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 2000000000) SELECT count(*) FROM c';
    const running = h.run('dbRun', { root: ROOT, id: c.id, sql: slow });
    await new Promise((r) => setTimeout(r, 400));
    assert.equal((await h.run('dbCancel', { root: ROOT, id: c.id })).cancelled, true);
    assert.equal((await running).results[0].error, 'Cancelled.');
    assert.equal((await h.run('dbCancel', { root: ROOT, id: c.id })).cancelled, false);
    assert.equal((await h.run('dbRun', { root: ROOT, id: c.id, sql: 'SELECT 2' })).results[0].rows[0][0], 2);
  } finally { await h.cleanup(); }
});

test('export writes CSV, JSON and XLSX of a result and keeps NULL, quotes and commas right', lite, async () => {
  const h = setup();
  try {
    const c = await newConn(h);
    const r = await h.run('dbRun', { root: ROOT, id: c.id, sql: `SELECT 1 AS id, 'a,b' AS t, 'say "hi"' AS q, NULL AS n, 1 AS id` });
    const rid = r.results[0].resultId;
    const csv = await h.run('dbExport', { resultId: rid, format: 'csv' });
    assert.equal(fs.readFileSync(csv.path, 'utf8'), '\ufeffid,t,q,n,id\r\n1,"a,b","say ""hi""",,1\r\n');
    const json = await h.run('dbExport', { resultId: rid, format: 'json' });
    assert.deepEqual(JSON.parse(fs.readFileSync(json.path, 'utf8')), [{ id: 1, t: 'a,b', q: 'say "hi"', n: null, id_2: 1 }]);
    await h.run('dbExport', { resultId: rid, format: 'xlsx' });
    assert.equal(h.calls.at(-1).type, 'db_export_xlsx');
    assert.deepEqual(h.calls.at(-1).payload.columns, ['id', 't', 'q', 'n', 'id']);
    await assert.rejects(h.run('dbExport', { resultId: 'abcdef123456', format: 'csv' }), /no longer available/);
  } finally { await h.cleanup(); }
});

test('export refuses folders inside the app', lite, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jade-db-app-'));
  const h = setup({ autoPath: (name) => path.join(dir, name), forbidden: () => [dir] });
  try {
    const c = await newConn(h);
    const r = await h.run('dbRun', { root: ROOT, id: c.id, sql: 'SELECT 1' });
    await assert.rejects(h.run('dbExport', { resultId: r.results[0].resultId, format: 'csv' }), /outside the Jade app folder/);
  } finally { await h.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('saved queries are per project and history is per connection', lite, async () => {
  const h = setup();
  try {
    const a = await h.run('dbSavedSave', { root: ROOT, name: 'Top users', sql: 'select 1' });
    assert.equal(a.items.length, 1);
    const id = a.items[0].id;
    const b = await h.run('dbSavedSave', { root: ROOT, id, name: 'Top users v2', sql: 'select 2' });
    assert.deepEqual(b.items.map((x) => x.name), ['Top users v2']);
    assert.deepEqual((await h.run('dbSaved', { root: path.join(os.tmpdir(), 'elsewhere') })).items, []);
    assert.deepEqual((await h.run('dbSavedDelete', { root: ROOT, id })).items, []);
    assert.ok(!fs.readFileSync(path.join(h.dir, 'db-data.json'), 'utf8').includes('Top users'));
  } finally { await h.cleanup(); }
});

test('Ask Jade: schema only by default, samples only when asked, and nothing is sent anywhere', lite, async () => {
  const h = setup();
  try {
    const c = await newConn(h);
    const plain = await h.run('dbAsk', { root: ROOT, id: c.id, task: 'write', request: 'users per org' });
    assert.match(plain.text, /- main\.users \(id INTEGER PK NOT NULL/);
    assert.match(plain.text, /org_id INTEGER -> orgs\.id/);
    assert.doesNotMatch(plain.text, /user1\b/);
    assert.equal(plain.samples, 0);
    const withSamples = await h.run('dbAsk', { root: ROOT, id: c.id, task: 'explain', sql: 'select 1', samples: true, tables: [{ schema: 'main', name: 'users' }] });
    assert.equal(withSamples.samples, 1);
    assert.match(withSamples.text, /Sample rows/);
    assert.match(withSamples.text, /user1/);
    assert.equal(h.calls.length, 0, 'no engine or network call was made');
  } finally { await h.cleanup(); }
});

test('errors never carry the password', lite, async () => {
  const bad = { connect: async () => { throw new Error('FATAL: password authentication failed for user "me" (password=topsecret99) at postgres://me:topsecret99@h/db'); } };
  const h = setup({ drivers: { postgres: bad } });
  try {
    await assert.rejects(h.run('dbTest', { root: ROOT, conn: { name: 'x', kind: 'postgres', host: 'h' }, password: 'topsecret99' }), (e) => !/topsecret99/.test(e.message) && /\*\*\*/.test(e.message));
    const c = await h.run('dbSave', { root: ROOT, conn: { name: 'x', kind: 'postgres', host: 'h' }, password: 'topsecret99' });
    await assert.rejects(h.run('dbOpen', { root: ROOT, id: c.conn.id }), (e) => !/topsecret99/.test(e.message));
  } finally { await h.cleanup(); }
});

test('a missing SQLite file is an error, not a new empty database', lite, async () => {
  const h = setup();
  try {
    const missing = path.join(h.dir, 'typo.db');
    await assert.rejects(h.run('dbTest', { root: ROOT, conn: { name: 'x', kind: 'sqlite', file: missing } }), /does not exist/);
    assert.equal(fs.existsSync(missing), false);
  } finally { await h.cleanup(); }
});

test('through an SSH tunnel the driver sees the local end, and closing the connection closes the tunnel', lite, async () => {
  let closed = 0;
  const seen = [];
  const h = setup({
    tunnel: { open: async (o) => { seen.push(o); return { localPort: 15432, close: () => { closed += 1; } }; } },
    drivers: { postgres: { connect: async (cfg) => { seen.push(cfg); return { run: async () => ({ columns: [], rows: [], ms: 1 }), close: async () => {}, cancel: async () => {} }; } } },
  });
  try {
    const c = await h.run('dbSave', { root: ROOT, conn: { name: 'T', kind: 'postgres', host: 'db.internal', port: 5432, ssh: 'bastion' } });
    await h.run('dbOpen', { root: ROOT, id: c.conn.id });
    assert.deepEqual([seen[0].alias, seen[0].host, seen[0].port], ['bastion', 'db.internal', 5432]);
    assert.deepEqual([seen[1].host, seen[1].port], ['127.0.0.1', 15432]);
    await h.run('dbClose', { root: ROOT, id: c.conn.id });
    assert.equal(closed, 1);
  } finally { await h.cleanup(); }
});
