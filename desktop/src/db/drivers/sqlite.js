'use strict';
// SQLite through node:sqlite (built into Electron's Node, so there is no native module to ship), in a worker thread.
const path = require('node:path');
const { Worker } = require('node:worker_threads');

const WORKER = path.join(__dirname, '..', 'sqlite-worker.js');

function available() { try { require('node:sqlite'); return true; } catch { return false; } }

async function connect(cfg) {
  if (!available()) throw new Error('SQLite is not available in this version of Jade.');
  let worker = null;
  let seq = 0;
  const waiting = new Map();
  let opened = null;

  const fail = (e) => { for (const w of waiting.values()) w.reject(e); waiting.clear(); };
  function start() {
    worker = new Worker(WORKER);
    worker.on('message', (m) => { const w = waiting.get(m.id); if (!w) return; waiting.delete(m.id); if (m.ok) w.resolve(m.result); else w.reject(new Error(m.error)); });
    worker.on('error', (e) => fail(e));
    worker.on('exit', () => { worker = null; fail(new Error('The query was stopped.')); });
  }
  const send = (op, body, timeoutMs) => new Promise((resolve, reject) => {
    if (!worker) { start(); opened = null; }
    const id = ++seq;
    let timer = null;
    const done = (fn) => (v) => { if (timer) clearTimeout(timer); fn(v); };
    waiting.set(id, { resolve: done(resolve), reject: done(reject) });
    if (timeoutMs > 0) timer = setTimeout(() => { // the only way to stop a synchronous query is to end its thread
      const w = worker; worker = null; opened = null;
      if (w) w.terminate();
      waiting.delete(id);
      reject(new Error(`The statement took longer than ${Math.round(timeoutMs / 1000)} s and was stopped.`));
    }, timeoutMs);
    worker.postMessage({ id, op, ...body });
  });
  const ensureOpen = () => { if (!opened) opened = send('open', { file: cfg.file, readOnly: !!cfg.readOnly }).catch((e) => { opened = null; throw e; }); return opened; };

  await ensureOpen();
  return {
    dialect: 'sqlite',
    async run(sql, params, opts = {}) {
      await ensureOpen();
      const t0 = Date.now();
      const r = await send('query', { sql, params: params || [], maxRows: opts.maxRows }, opts.timeoutMs);
      return { ...r, ms: Date.now() - t0 };
    },
    async batch(items, opts = {}) { await ensureOpen(); return send('batch', { items }, opts.timeoutMs); },
    async cancel() { const w = worker; worker = null; opened = null; if (w) await w.terminate(); },
    async close() { try { if (worker) await send('close', {}, 2000).catch(() => {}); } finally { const w = worker; worker = null; if (w) await w.terminate(); } },
    explainSql: (sql) => 'EXPLAIN QUERY PLAN ' + sql,
  };
}

module.exports = { connect, available, name: 'sqlite' };
