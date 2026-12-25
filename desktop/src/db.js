'use strict';
// Main-process side of the Database page: connections per project, sessions, schema, queries, edits, export and "Ask Jade".
// The page sends small validated requests (lib/dbvalidate.js). Passwords are read from the keychain store here and handed to a driver
// only; they never go back to the page, into a log or into an error message (everything that leaves is passed through sql.redact).
// Drivers: SQLite (node:sqlite in a worker), PostgreSQL (pg), MySQL / MariaDB (mysql2), SQL Server (tedious). Oracle, MongoDB and
// Redis are not included (shortcut: they need heavier drivers; add one under db/drivers/ with the same connect() shape when needed).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const dv = require('./lib/dbvalidate');
const sql = require('./db/sql');
const edits = require('./db/edits');
const askMod = require('./db/ask');
const introspect = require('./db/introspect');
const { createStore } = require('./db/store');

const DRIVERS = {
  sqlite: () => require('./db/drivers/sqlite'),
  postgres: () => require('./db/drivers/postgres'),
  mysql: () => require('./db/drivers/mysql'),
  mssql: () => require('./db/drivers/mssql'),
};
const DEFAULT_LIMIT = 200; // added to a SELECT that has no limit of its own
const DEFAULT_MAX_ROWS = 1000; // rows fetched at most, whatever the query says
const KEEP_RESULTS = 24;

/** deps: { handle, readSettings, writeSettings, safeStorage, userData, call, dialog?, getWin?, autoPath?, drivers?, tunnel?, onQuit?, forbidden? } */
function register(deps) {
  const { handle, call, dialog, getWin, autoPath } = deps;
  const store = createStore(deps);
  const driverOf = (kind) => (deps.drivers && deps.drivers[kind]) || DRIVERS[kind]();
  const tunnelMod = () => deps.tunnel || require('./db/tunnel');
  const sessions = new Map();
  const results = new Map(); // resultId -> { columns, rows, name }
  const salt = crypto.randomBytes(16).toString('hex');
  const tokenOf = (...parts) => crypto.createHash('sha256').update([salt, ...parts].join('\u0000')).digest('hex').slice(0, 32);
  const keyOf = (root, id) => root + '\u0000' + id;

  const clean = (e, ...secrets) => new Error(sql.redact((e && e.message) || String(e), secrets));
  const publicConn = (root, c) => ({ ...c, hasPassword: store.hasSecret(root, c.id) });
  const sig = (c) => JSON.stringify([c.kind, c.host, c.port, c.database, c.user, c.file, c.ssl, c.ssh, c.readOnly, c.timeoutSec]);

  // -- sessions ------------------------------------------------------------------------------
  async function connectWith(cfg, password) {
    let tun = null;
    let host = cfg;
    try {
      if (cfg.kind === 'sqlite') {
        if (!fs.existsSync(cfg.file) || !fs.statSync(cfg.file).isFile()) throw new Error('That SQLite file does not exist.');
      } else if (cfg.ssh) {
        tun = await tunnelMod().open({ alias: cfg.ssh, host: cfg.host, port: cfg.port });
        host = { ...cfg, host: '127.0.0.1', port: tun.localPort };
      }
      const conn = await driverOf(cfg.kind).connect({ ...host, readOnly: !!cfg.readOnly }, password);
      return { conn, tun };
    } catch (e) {
      if (tun) tun.close();
      throw clean(e, password);
    }
  }
  async function closeSession(key) {
    const s = sessions.get(key);
    if (!s) return;
    sessions.delete(key);
    try { await s.conn.close(); } catch { /* already gone */ }
    if (s.tun) s.tun.close();
  }
  async function session(root, id) {
    const cfg = store.get(root, id);
    if (!cfg) throw new Error('That connection no longer exists.');
    const key = keyOf(root, id);
    const have = sessions.get(key);
    if (have && have.sig === sig(cfg)) return have;
    if (have) await closeSession(key);
    const { conn, tun } = await connectWith(cfg, store.readSecret(root, id));
    const s = { key, cfg, conn, tun, sig: sig(cfg), kind: cfg.kind, readOnly: !!cfg.readOnly, cols: new Map(), running: false, cancelled: false };
    s.intro = introspect.forDialect(cfg.kind, async (text, params) => (await conn.run(text, params, { maxRows: 100000, timeoutMs: 30000 })).rows);
    sessions.set(key, s);
    return s;
  }
  const timeoutMs = (s) => (s.cfg.timeoutSec || 30) * 1000;

  function keepResult(r) {
    const id = crypto.randomBytes(8).toString('hex');
    results.set(id, { columns: r.columns, rows: r.rows });
    while (results.size > KEEP_RESULTS) results.delete(results.keys().next().value);
    return id;
  }

  // -- running statements --------------------------------------------------------------------
  async function runScript(root, id, p) {
    const s = await session(root, id);
    const dialect = s.kind;
    const statements = sql.splitStatements(p.sql, dialect);
    if (!statements.length) throw new Error('There is nothing to run.');
    if (s.readOnly) { const why = sql.readOnlyViolation(statements, dialect); if (why) throw new Error(why); }
    const risky = sql.destructiveOf(statements, dialect);
    if (risky.length) {
      const token = tokenOf(root, id, p.sql);
      if (p.token !== token) return { needsConfirm: true, items: risky, token };
    }
    if (s.running) throw new Error('A statement is still running on this connection. Wait for it or cancel it.');
    const autoLimit = p.autoLimit === undefined ? DEFAULT_LIMIT : p.autoLimit;
    const maxRows = p.maxRows || DEFAULT_MAX_ROWS;
    const out = [];
    s.running = true;
    s.cancelled = false;
    const t0 = Date.now();
    try {
      for (const st of statements) {
        let text = st.text;
        let limited = false;
        if (p.page) text = sql.pageSql(text, dialect, p.page.limit, p.page.offset);
        else if (autoLimit > 0) { const r = sql.injectLimit(text, dialect, autoLimit); text = r.sql; limited = r.limited; }
        try {
          const r = await s.conn.run(text, [], { maxRows, timeoutMs: timeoutMs(s), readOnly: s.readOnly });
          const more = !!r.truncated || (limited && r.rows.length >= autoLimit) || (!!p.page && r.rows.length >= p.page.limit);
          const item = { sql: st.text, columns: r.columns, rows: r.rows, rowCount: r.rows.length, affected: r.affected, ms: r.ms, limited, more };
          if (r.columns.length) item.resultId = keepResult(r);
          out.push(item);
        } catch (e) {
          out.push({ sql: st.text, error: s.cancelled ? 'Cancelled.' : clean(e, store.readSecret(root, id)).message });
          break;
        }
        if (s.cancelled) break;
      }
    } finally { s.running = false; }
    if (!p.page) {
      const last = out[out.length - 1];
      store.addHistory(id, { sql: p.sql, ms: Date.now() - t0, ok: !last.error, rows: last.rowCount === undefined ? null : last.rowCount, affected: last.affected === undefined ? null : last.affected, error: last.error || '' });
    }
    return { results: out, readOnly: s.readOnly };
  }

  // -- table edits ---------------------------------------------------------------------------
  async function tableMeta(s, schema, name) {
    const all = await s.intro.tables();
    const t = all.find((x) => x.name === name && (!schema || x.schema === schema));
    if (!t) throw new Error('That table was not found.');
    if (t.type === 'view') throw new Error('Views cannot be edited.');
    const cols = await s.intro.columns(t.schema, t.name);
    return { schema: t.schema, name: t.name, columns: cols.map((c) => c.name), pk: cols.filter((c) => c.pk).map((c) => c.name) };
  }
  async function planEdits(p) {
    const s = await session(p.root, p.id);
    const meta = await tableMeta(s, p.schema, p.table);
    const stmts = edits.build(s.kind, meta, p.changes);
    return { s, meta, stmts, token: tokenOf(p.root, p.id, JSON.stringify([meta.schema, meta.name, p.changes])) };
  }

  // -- export --------------------------------------------------------------------------------
  const csvCell = (v) => { if (v === null || v === undefined) return ''; const t = String(v); return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
  const toCsv = (r) => '\ufeff' + [r.columns.map((c) => csvCell(c.name)).join(','), ...r.rows.map((row) => row.map(csvCell).join(','))].join('\r\n') + '\r\n';
  function toJson(r) {
    const seen = new Map();
    const names = r.columns.map((c) => { const n = seen.get(c.name) || 0; seen.set(c.name, n + 1); return n ? `${c.name}_${n + 1}` : c.name; });
    return JSON.stringify(r.rows.map((row) => Object.fromEntries(names.map((n, i) => [n, row[i]]))), null, 2);
  }
  function exportPath(chosen, ext) {
    if (typeof chosen !== 'string' || !chosen || chosen.length > 1024 || /[\u0000-\u001f]/.test(chosen)) throw new Error('The chosen path is not valid.');
    if (!path.isAbsolute(chosen)) throw new Error('The chosen path must be absolute.');
    const have = path.extname(chosen).toLowerCase();
    if (have && have !== '.' + ext) throw new Error(`The file name must end with .${ext}`);
    const file = have ? chosen : chosen + '.' + ext;
    let dir = path.dirname(file);
    try { dir = fs.realpathSync(dir); } catch { /* the folder is checked by the write */ }
    for (const f of (deps.forbidden ? deps.forbidden() : []).filter(Boolean)) {
      let base = path.resolve(f);
      try { base = fs.realpathSync(base); } catch { /* compare the plain path */ } // macOS: /var is a link to /private/var
      const rel = path.relative(base, dir);
      if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) throw new Error('Choose a folder outside the Jade app folder.');
    }
    return file;
  }

  // -- requests ------------------------------------------------------------------------------
  handle('jade:dbList', async (p) => {
    const { root } = dv.dbRoot(p);
    return { conns: store.conns(root).map((c) => publicConn(root, c)), encryption: store.canEncrypt(), kinds: dv.KINDS, ports: dv.DEFAULT_PORT };
  });
  handle('jade:dbSave', async (p) => {
    const r = dv.dbSave(p);
    if (r.password !== undefined && !store.canEncrypt()) throw new Error('Secure storage is not available on this computer, so Jade cannot save passwords.');
    const saved = store.save(r.root, r.conn);
    if (r.password !== undefined) store.putSecret(r.root, saved.id, r.password);
    await closeSession(keyOf(r.root, saved.id)); // the next request connects with the new settings
    return { conn: publicConn(r.root, saved) };
  });
  handle('jade:dbDelete', async (p) => { const r = dv.dbConnRef(p); await closeSession(keyOf(r.root, r.id)); store.remove(r.root, r.id); return { deleted: true }; });
  handle('jade:dbSecretSet', async (p) => { const r = dv.dbSecret(p); if (r.value === undefined) throw new Error('invalid request: value is required'); if (!store.get(r.root, r.id)) throw new Error('That connection no longer exists.'); store.putSecret(r.root, r.id, r.value); await closeSession(keyOf(r.root, r.id)); return { hasPassword: true }; });
  handle('jade:dbSecretClear', async (p) => { const r = dv.dbSecret(p); store.dropSecret(r.root, r.id); await closeSession(keyOf(r.root, r.id)); return { hasPassword: false }; });

  handle('jade:dbTest', async (p) => {
    const r = dv.dbTest(p);
    const password = r.password !== undefined ? r.password : (r.conn.id ? store.readSecret(r.root, r.conn.id) : undefined);
    const t0 = Date.now();
    const { conn, tun } = await connectWith({ ...r.conn, readOnly: true }, password);
    try {
      await conn.run('SELECT 1', [], { maxRows: 1, timeoutMs: 15000, readOnly: true });
      return { ok: true, ms: Date.now() - t0 };
    } catch (e) { throw clean(e, password); } finally {
      try { await conn.close(); } catch { /* closed */ }
      if (tun) tun.close();
    }
  });
  handle('jade:dbOpen', async (p) => { const r = dv.dbConnRef(p); const s = await session(r.root, r.id); return { kind: s.kind, readOnly: s.readOnly }; });
  handle('jade:dbClose', async (p) => { const r = dv.dbConnRef(p); await closeSession(keyOf(r.root, r.id)); return { closed: true }; });

  handle('jade:dbSchema', async (p) => {
    const r = dv.dbConnRef(p);
    const s = await session(r.root, r.id);
    s.cols.clear();
    const tables = await s.intro.tables();
    return { tables, kind: s.kind };
  });
  handle('jade:dbTable', async (p) => {
    const r = dv.dbTable(p);
    const s = await session(r.root, r.id);
    const [columns, indexes] = await Promise.all([s.intro.columns(r.schema, r.table), s.intro.indexes(r.schema, r.table)]);
    return { columns, indexes };
  });
  handle('jade:dbRun', async (p) => { const r = dv.dbRun(p); return runScript(r.root, r.id, r); });
  handle('jade:dbCancel', async (p) => {
    const r = dv.dbConnRef(p);
    const s = sessions.get(keyOf(r.root, r.id));
    if (!s || !s.running) return { cancelled: false };
    s.cancelled = true;
    await s.conn.cancel();
    return { cancelled: true };
  });
  handle('jade:dbEditPreview', async (p) => {
    const r = dv.dbEdit(p);
    const { meta, stmts, token } = await planEdits(r);
    return { table: { schema: meta.schema, name: meta.name }, statements: stmts.map((x) => ({ op: x.op, preview: x.preview })), token };
  });
  handle('jade:dbEditApply', async (p) => {
    const r = dv.dbEdit(p);
    const { s, meta, stmts, token } = await planEdits(r);
    if (s.readOnly) throw new Error('This connection is read-only, so changes cannot be applied.');
    if (r.token !== token) throw new Error('Review the changes first, then apply them.');
    if (s.running) throw new Error('A statement is still running on this connection.');
    const t0 = Date.now();
    s.running = true;
    try {
      const res = await s.conn.batch(stmts.map((x) => ({ sql: x.sql, params: x.params })), { timeoutMs: timeoutMs(s) });
      store.addHistory(r.id, { sql: stmts.map((x) => x.preview).join('\n'), ms: Date.now() - t0, ok: true, rows: null, affected: stmts.length, error: '' });
      return { applied: stmts.length, table: { schema: meta.schema, name: meta.name }, results: res.results };
    } catch (e) {
      const err = clean(e, store.readSecret(r.root, r.id));
      store.addHistory(r.id, { sql: stmts.map((x) => x.preview).join('\n'), ms: Date.now() - t0, ok: false, rows: null, affected: null, error: err.message });
      throw new Error(`Nothing was changed. ${err.message}`);
    } finally { s.running = false; }
  });
  handle('jade:dbExplain', async (p) => {
    const r = dv.dbExplain(p);
    const s = await session(r.root, r.id);
    const first = sql.splitStatements(r.sql, s.kind)[0];
    if (!first) throw new Error('There is nothing to explain.');
    if (s.running) throw new Error('A statement is still running on this connection.');
    s.running = true;
    try {
      const res = typeof s.conn.explain === 'function' ? await s.conn.explain(first.text, { timeoutMs: timeoutMs(s) }) : await s.conn.run(s.conn.explainSql(first.text), [], { maxRows: 2000, timeoutMs: timeoutMs(s), readOnly: true });
      return { columns: res.columns, rows: res.rows, statement: first.text };
    } catch (e) { throw clean(e, store.readSecret(r.root, r.id)); } finally { s.running = false; }
  });

  handle('jade:dbHistory', async (p) => { const r = dv.dbConnRef(p); return { items: store.history(r.id) }; });
  handle('jade:dbHistoryClear', async (p) => { const r = dv.dbConnRef(p); store.clearHistory(r.id); return { items: [] }; });
  handle('jade:dbSaved', async (p) => ({ items: store.saved(dv.dbRoot(p).root) }));
  handle('jade:dbSavedSave', async (p) => { const r = dv.dbSaved(p); store.saveQuery(r.root, r); return { items: store.saved(r.root) }; });
  handle('jade:dbSavedDelete', async (p) => { const r = dv.dbSavedDelete(p); store.deleteQuery(r.root, r.id); return { items: store.saved(r.root) }; });
  handle('jade:dbHints', async (p) => { const { root } = dv.dbRoot(p); return call('db_hints', { root }, 30000); });

  handle('jade:dbExport', async (p) => {
    const r = dv.dbExport(p);
    const res = results.get(r.resultId);
    if (!res) throw new Error('That result is no longer available. Run the query again.');
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const name = `query-${stamp}.${r.format}`;
    let chosen;
    if (autoPath) chosen = autoPath(name);
    else {
      const d = await dialog.showSaveDialog(getWin(), { title: 'Export the result', defaultPath: name, filters: [{ name: r.format.toUpperCase(), extensions: [r.format] }] });
      if (d.canceled || !d.filePath) return { canceled: true };
      chosen = d.filePath;
    }
    const file = exportPath(chosen, r.format);
    if (r.format === 'csv') fs.writeFileSync(file, toCsv(res));
    else if (r.format === 'json') fs.writeFileSync(file, toJson(res));
    else {
      await call('db_export_xlsx', { path: file, columns: res.columns.map((c) => c.name), rows: res.rows }, 120000);
      if (!fs.existsSync(file)) throw new Error('The engine did not write the file.');
    }
    return { canceled: false, path: file, name: path.basename(file), bytes: fs.statSync(file).size, rows: res.rows.length };
  });

  handle('jade:dbAsk', async (p) => {
    const r = dv.dbAsk(p);
    const s = await session(r.root, r.id);
    const all = await s.intro.tables();
    const wanted = r.tables && r.tables.length ? all.filter((t) => r.tables.some((w) => w.name === t.name && (!w.schema || w.schema === t.schema))) : all;
    const picked = wanted.slice(0, 25);
    const tables = [];
    for (const t of picked) tables.push({ ...t, columns: await s.intro.columns(t.schema, t.name).catch(() => []) });
    const samples = [];
    if (r.samples) {
      for (const t of picked.slice(0, 5)) {
        try {
          const q = s.kind === 'mssql' ? `SELECT TOP 3 * FROM ${sql.qualified(s.kind, t.schema, t.name)}` : `SELECT * FROM ${sql.qualified(s.kind, t.schema, t.name)} LIMIT 3`;
          const res = await s.conn.run(q, [], { maxRows: 3, timeoutMs: 10000, readOnly: true });
          samples.push({ table: t.name, columns: res.columns.map((c) => c.name), rows: askMod.redactRows(res.columns.map((c) => c.name), res.rows) });
        } catch { /* a table that cannot be read just has no sample */ }
      }
    }
    return { text: askMod.build({ task: r.task, kind: s.kind, connName: s.cfg.name, tables, sql: r.sql, request: r.request, samples }), tables: tables.length, samples: samples.length };
  });

  async function closeAll() { for (const k of [...sessions.keys()]) await closeSession(k); }
  if (deps.onQuit) deps.onQuit(() => { closeAll().catch(() => {}); });

  return { store, closeAll, sessions, results, DEFAULT_LIMIT, toCsv, toJson };
}

module.exports = { register, DEFAULT_LIMIT, DEFAULT_MAX_ROWS };
