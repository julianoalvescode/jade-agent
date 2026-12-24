'use strict';
// SQL Server through `tedious` (pure JavaScript). There is no server-side read-only transaction here, so read-only connections rely on
// the statement check in sql.js (and on the database login's own permissions).
const { toCell } = require('../values');

async function connect(cfg, password) {
  const { Connection, Request, TYPES } = require('tedious');
  const connection = new Connection({
    server: cfg.host,
    authentication: { type: 'default', options: { userName: cfg.user || undefined, password: password || undefined } },
    options: {
      port: cfg.port, database: cfg.database || undefined, encrypt: cfg.ssl !== 'disable', trustServerCertificate: cfg.ssl !== 'verify',
      connectTimeout: 10000, rowCollectionOnRequestCompletion: false, useUTC: true, appName: 'Jade', camelCaseColumns: false,
    },
  });
  await new Promise((resolve, reject) => { connection.on('error', () => {}); connection.connect((err) => (err ? reject(err) : resolve())); });

  const typeOf = (v) => {
    if (typeof v === 'boolean') return TYPES.Bit;
    if (typeof v === 'number') return Number.isInteger(v) ? (Math.abs(v) < 2147483648 ? TYPES.Int : TYPES.BigInt) : TYPES.Float;
    return TYPES.NVarChar;
  };

  function request(sql, params, opts) {
    return new Promise((resolve, reject) => {
      const columns = [];
      const rows = [];
      const req = new Request(sql, (err, rowCount) => {
        if (err) return reject(err);
        const max = opts.maxRows || 1000;
        return resolve({ columns, rows: rows.slice(0, max), truncated: rows.length > max, affected: columns.length ? null : (rowCount === undefined ? null : Number(rowCount)) });
      });
      req.on('columnMetadata', (cols) => { columns.length = 0; (Array.isArray(cols) ? cols : Object.values(cols)).forEach((c) => columns.push({ name: c.colName, type: (c.type && c.type.name) || '' })); });
      req.on('row', (cells) => rows.push((Array.isArray(cells) ? cells : Object.values(cells)).map((c) => toCell(c.value))));
      (params || []).forEach((v, i) => req.addParameter('p' + (i + 1), typeOf(v), v === undefined ? null : v));
      if (opts.timeoutMs > 0) req.setTimeout(opts.timeoutMs);
      connection.execSql(req);
    });
  }
  const batchText = (sql) => new Promise((resolve, reject) => { const r = new Request(sql, (err) => (err ? reject(err) : resolve())); connection.execSqlBatch(r); });
  const tx = (name) => new Promise((resolve, reject) => connection[name]((err) => (err ? reject(err) : resolve())));

  return {
    dialect: 'mssql',
    async run(sql, params, opts = {}) {
      const t0 = Date.now();
      const r = await request(sql, params, opts);
      return { ...r, ms: Date.now() - t0 };
    },
    async batch(items, opts = {}) {
      await tx('beginTransaction');
      try {
        const results = [];
        for (const it of items) { const r = await request(it.sql, it.params, { ...opts, maxRows: 1 }); results.push({ affected: r.affected }); }
        await tx('commitTransaction');
        return { results };
      } catch (e) { await tx('rollbackTransaction').catch(() => {}); throw e; }
    },
    async cancel() { connection.cancel(); },
    async close() { try { connection.close(); } catch { /* already closed */ } },
    /** The estimated plan as text: SHOWPLAN has to be switched on in its own batch and off again afterwards. */
    async explain(sql, opts = {}) {
      await batchText('SET SHOWPLAN_TEXT ON');
      try { return await request(sql, [], { ...opts, maxRows: 2000 }); } finally { await batchText('SET SHOWPLAN_TEXT OFF').catch(() => {}); }
    },
  };
}

module.exports = { connect, name: 'mssql' };
