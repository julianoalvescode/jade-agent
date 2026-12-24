'use strict';
// MySQL and MariaDB through `mysql2` (pure JavaScript). Values are escaped by the library (client side), never joined into the text by Jade.
const { toCell } = require('../values');

const sslOf = (mode) => (mode === 'verify' ? { rejectUnauthorized: true } : mode === 'require' ? { rejectUnauthorized: false } : undefined);

async function connect(cfg, password) {
  const mysql = require('mysql2/promise');
  const base = { host: cfg.host, port: cfg.port, user: cfg.user || undefined, password: password || undefined, database: cfg.database || undefined, ssl: sslOf(cfg.ssl), connectTimeout: 10000, rowsAsArray: true, supportBigNumbers: true, bigNumberStrings: true, multipleStatements: false };
  const conn = await mysql.createConnection(base);
  conn.on('error', () => { /* reported by the next query */ });

  async function exec(sql, params, opts) {
    const [rows, fields] = await conn.query({ sql, values: params && params.length ? params : undefined, timeout: opts.timeoutMs > 0 ? opts.timeoutMs : undefined });
    if (!Array.isArray(fields) || !Array.isArray(rows)) return { columns: [], rows: [], truncated: false, affected: Number((rows && rows.affectedRows) || 0) };
    const max = opts.maxRows || 1000;
    return { columns: fields.map((f) => ({ name: f.name, type: '' })), rows: rows.slice(0, max).map((r) => r.map(toCell)), truncated: rows.length > max, affected: null };
  }

  return {
    dialect: 'mysql',
    async run(sql, params, opts = {}) {
      const t0 = Date.now();
      let r;
      if (opts.readOnly) {
        await conn.query('START TRANSACTION READ ONLY');
        try { r = await exec(sql, params, opts); } finally { await conn.query('ROLLBACK').catch(() => {}); }
      } else r = await exec(sql, params, opts);
      return { ...r, ms: Date.now() - t0 };
    },
    async batch(items, opts = {}) {
      await conn.query('START TRANSACTION');
      try {
        const results = [];
        for (const it of items) { const r = await exec(it.sql, it.params, { ...opts, maxRows: 1 }); results.push({ affected: r.affected }); }
        await conn.query('COMMIT');
        return { results };
      } catch (e) { await conn.query('ROLLBACK').catch(() => {}); throw e; }
    },
    async cancel() {
      const other = await mysql.createConnection({ ...base, rowsAsArray: false });
      try { await other.query('KILL QUERY ' + Number(conn.threadId)); } finally { await other.end().catch(() => {}); }
    },
    async close() { await conn.end().catch(() => {}); },
    explainSql: (sql) => 'EXPLAIN ' + sql,
  };
}

module.exports = { connect, name: 'mysql' };
