'use strict';
// SQLite runs in a worker thread because node:sqlite is synchronous: a long query must never freeze the app, and the only way to
// stop one is to end the thread. The driver (drivers/sqlite.js) owns this worker and talks to it with small request / reply messages.
const { parentPort } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const { toCell } = require('./values');

let db = null;

const bind = (params) => (params || []).map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : p));

function runOne(sql, params, maxRows) {
  const st = db.prepare(sql);
  if (typeof st.setReturnArrays === 'function') st.setReturnArrays(true);
  const cols = typeof st.columns === 'function' ? st.columns() : [];
  if (!cols.length) {
    const r = st.run(...bind(params));
    return { columns: [], rows: [], truncated: false, affected: Number(r.changes) };
  }
  const rows = [];
  let truncated = false;
  for (const row of st.iterate(...bind(params))) {
    if (rows.length >= maxRows) { truncated = true; break; }
    rows.push(Array.from(row, toCell));
  }
  return { columns: cols.map((c) => ({ name: c.name, type: c.type || '' })), rows, truncated, affected: null };
}

const ops = {
  open({ file, readOnly }) {
    db = new DatabaseSync(file, { readOnly: !!readOnly, timeout: 3000 });
    db.exec('PRAGMA foreign_keys = ON');
    return {};
  },
  query({ sql, params, maxRows }) { return runOne(sql, params, maxRows || 1000); },
  batch({ items }) {
    db.exec('BEGIN');
    try {
      const results = items.map((it) => runOne(it.sql, it.params, 0));
      db.exec('COMMIT');
      return { results: results.map((r) => ({ affected: r.affected })) };
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch { /* nothing open */ }
      throw e;
    }
  },
  close() { if (db) { db.close(); db = null; } return {}; },
};

parentPort.on('message', (m) => {
  try { parentPort.postMessage({ id: m.id, ok: true, result: ops[m.op](m) }); } catch (e) { parentPort.postMessage({ id: m.id, ok: false, error: String((e && e.message) || e) }); }
});
