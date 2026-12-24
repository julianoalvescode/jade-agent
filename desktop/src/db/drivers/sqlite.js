'use strict';
// SQLite through node:sqlite (built into Electron's Node, so there is no native module to ship), in a child process that can be killed.
const path = require('node:path');
const { fork } = require('node:child_process');

const WORKER = path.join(__dirname, '..', 'sqlite-worker.js');

function available() { try { require('node:sqlite'); return true; } catch { return false; } }

async function connect(cfg) {
  if (!available()) throw new Error('SQLite is not available in this version of Jade.');
  let worker = null;
  let seq = 0;
  const waiting = new Map();
  let opened = null;

  const fail = (proc, e) => { for (const [id, x] of waiting) if (x.proc === proc) { waiting.delete(id); x.reject(e); } }; // only the requests of that process
  function start() {
    // In Electron the same executable runs the script as plain Node. serialization 'advanced' keeps BigInt and binary values intact.
    const proc = fork(WORKER, [], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
    worker = proc;
    proc.on('message', (m) => { const x = waiting.get(m.id); if (!x) return; waiting.delete(m.id); if (m.ok) x.resolve(m.result); else x.reject(new Error(m.error)); });
    proc.on('error', (e) => fail(proc, e));
    proc.on('exit', () => { if (worker === proc) worker = null; fail(proc, new Error('The query was stopped.')); });
  }
  const send = (op, body, timeoutMs) => new Promise((resolve, reject) => {
    if (!worker) { start(); opened = null; }
    const id = ++seq;
    let timer = null;
    const done = (fn) => (v) => { if (timer) clearTimeout(timer); fn(v); };
    waiting.set(id, { resolve: done(resolve), reject: done(reject), proc: worker });
    if (timeoutMs > 0) timer = setTimeout(() => { // the only way to stop a synchronous query is to end its thread
      const w = worker; worker = null; opened = null;
      if (w) w.kill('SIGKILL');
      waiting.delete(id);
      reject(new Error(`The statement took longer than ${Math.round(timeoutMs / 1000)} s and was stopped.`));
    }, timeoutMs);
    worker.send({ id, op, ...body });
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
    async cancel() { const w = worker; worker = null; opened = null; if (w) w.kill('SIGKILL'); },
    async close() { try { if (worker) await send('close', {}, 2000).catch(() => {}); } finally { const w = worker; worker = null; if (w) w.kill('SIGKILL'); } },
    explainSql: (sql) => 'EXPLAIN QUERY PLAN ' + sql,
  };
}

module.exports = { connect, available, name: 'sqlite' };
