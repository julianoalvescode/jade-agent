'use strict';
// PostgreSQL through `pg` (pure JavaScript). One connection per open database tab; a second short connection sends the cancel.
const { toCell } = require('../values');

const sslOf = (mode) => (mode === 'verify' ? { rejectUnauthorized: true } : mode === 'require' ? { rejectUnauthorized: false } : false);

async function connect(cfg, password) {
  const { Client } = require('pg');
  const base = { host: cfg.host, port: cfg.port, database: cfg.database || undefined, user: cfg.user || undefined, password: password || undefined, ssl: sslOf(cfg.ssl), connectionTimeoutMillis: 10000, application_name: 'Jade' };
  const client = new Client(base);
  client.on('error', () => { /* a dropped idle connection is reported by the next query */ });
  await client.connect();
  let timeoutSet = -1;
  const setTimeoutMs = async (ms) => {
    const v = Math.max(0, Math.floor(Number(ms) || 0));
    if (v !== timeoutSet) { await client.query(`SET statement_timeout = ${v}`); timeoutSet = v; }
  };

  async function exec(sql, params, opts) {
    await setTimeoutMs(opts.timeoutMs);
    const r = await client.query({ text: sql, values: params && params.length ? params : undefined, rowMode: 'array' });
    const res = Array.isArray(r) ? r[r.length - 1] : r;
    const fields = res.fields || [];
    const all = res.rows || [];
    const max = opts.maxRows || 1000;
    const rows = all.slice(0, max).map((row) => row.map(toCell));
    return { columns: fields.map((f) => ({ name: f.name, type: '' })), rows, truncated: all.length > max, affected: fields.length ? null : (res.rowCount === null ? null : Number(res.rowCount)) };
  }

  return {
    dialect: 'postgres',
    async run(sql, params, opts = {}) {
      const t0 = Date.now();
      let r;
      if (opts.readOnly) { // a read-only connection also asks the server to refuse writes
        await client.query('BEGIN READ ONLY');
        try { r = await exec(sql, params, opts); } finally { await client.query('ROLLBACK').catch(() => {}); }
      } else r = await exec(sql, params, opts);
      return { ...r, ms: Date.now() - t0 };
    },
    async batch(items, opts = {}) {
      await client.query('BEGIN');
      try {
        const results = [];
        for (const it of items) { const r = await exec(it.sql, it.params, { ...opts, maxRows: 1 }); results.push({ affected: r.affected }); }
        await client.query('COMMIT');
        return { results };
      } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    },
    async cancel() {
      if (!client.processID) return;
      const other = new (require('pg').Client)({ ...base });
      try { await other.connect(); await other.query('SELECT pg_cancel_backend($1)', [client.processID]); } finally { await other.end().catch(() => {}); }
    },
    async close() { await client.end().catch(() => {}); },
    explainSql: (sql) => 'EXPLAIN ' + sql,
  };
}

module.exports = { connect, name: 'postgres' };
