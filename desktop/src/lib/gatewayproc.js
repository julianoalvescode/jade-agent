'use strict';
// Runs `python -m jade_cli gateway run --jsonl` (the long-lived Telegram gateway) and `gateway deliver` (one notification).
// No Electron imports, so it is testable alone. The config (with secrets) goes over stdin only: never argv, never a file.
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { JsonLines } = require('./jsonl');
const { redact, scrub } = require('./redact');

const STOP_WAIT_MS = 15000;

function baseEnv(enginePath) {
  const env = { ...process.env, PYTHONPATH: enginePath, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1', NO_COLOR: '1' };
  delete env.PYTHONHOME;
  return env;
}

class GatewayProc extends EventEmitter {
  constructor({ enginePath, python, cwd, spawnFn, args, stopWaitMs }) {
    super();
    this.enginePath = enginePath;
    this.python = python;
    this.cwd = cwd || process.cwd();
    this.spawnFn = spawnFn || spawn;
    this.args = args || [...python.args, '-m', 'jade_cli', 'gateway', 'run', '--jsonl'];
    this.stopWaitMs = stopWaitMs || STOP_WAIT_MS;
    this.proc = null;
    this.stderrTail = '';
  }

  get running() { return !!this.proc; }

  /** `channels` lists what to run (telegram, slack, teams); without it the process runs every channel whose settings are complete. */
  start(config, channels) {
    if (this.proc) throw new Error('The gateway is already running.');
    const p = this.spawnFn(this.python.cmd, this.args, { cwd: this.cwd, env: baseEnv(this.enginePath), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = p;
    this.stderrTail = '';
    const lines = new JsonLines((ev) => this.emit('event', scrub(ev)), (why) => this.emit('log', why));
    p.stdout.on('data', (d) => lines.feed(d));
    p.stderr.on('data', (d) => { this.stderrTail = redact((this.stderrTail + d.toString('utf8')).slice(-2000)); });
    p.stdin.on('error', () => {});
    p.on('error', (e) => { this.proc = null; this.emit('exit', { code: -1, detail: redact(String(e.message || e)) }); });
    p.on('exit', (code) => {
      if (this.proc === p) this.proc = null;
      this.emit('exit', { code, detail: redact(this.stderrTail.trim().split('\n').slice(-2).join(' ')) });
    });
    p.stdin.write(JSON.stringify(channels ? { type: 'config', config, channels } : { type: 'config', config }) + '\n');
  }

  command(obj) {
    if (!this.proc) throw new Error('The gateway is not running.');
    this.proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  /** Asks the process to stop (it closes the chat sessions, which saves their transcripts) and kills it if it does not. */
  stop() {
    const p = this.proc;
    if (!p) return Promise.resolve();
    return new Promise((resolve) => {
      const kill = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, this.stopWaitMs);
      if (kill.unref) kill.unref();
      p.once('exit', () => { clearTimeout(kill); resolve(); });
      try { this.command({ type: 'stop' }); p.stdin.end(); } catch { try { p.kill(); } catch { /* gone */ } }
    });
  }
}

/** One notification through `gateway deliver`. Resolves { ok, sent, error }; never rejects. */
function deliverOnce({ enginePath, python, cwd, config, target, title, text, spawnFn, timeoutMs }) {
  return new Promise((resolve) => {
    const done = (r) => resolve({ ok: !!r.ok, sent: r.sent || 0, error: redact(String(r.error || '')).slice(0, 200), ...(typeof r.refresh_token === 'string' ? { refreshToken: r.refresh_token } : {}) });
    let p;
    try {
      p = (spawnFn || spawn)(python.cmd, [...python.args, '-m', 'jade_cli', 'gateway', 'deliver'], { cwd: cwd || process.cwd(), env: baseEnv(enginePath), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) { done({ ok: false, error: String(e.message || e) }); return; }
    let out = '';
    let finished = false;
    const finish = (r) => { if (!finished) { finished = true; clearTimeout(timer); done(r); } };
    const timer = setTimeout(() => { try { p.kill(); } catch { /* gone */ } finish({ ok: false, error: 'timed out' }); }, timeoutMs || 45000);
    p.stdout.on('data', (d) => { out += d.toString('utf8'); });
    p.stderr.on('data', () => {});
    p.stdin.on('error', () => {});
    p.on('error', (e) => finish({ ok: false, error: String(e.message || e) }));
    p.on('exit', () => { try { finish(JSON.parse(out.trim().split('\n').pop())); } catch { finish({ ok: false, error: 'the gateway helper gave no answer' }); } });
    p.stdin.end(JSON.stringify({ config, target, title, text }));
  });
}

module.exports = { GatewayProc, deliverOnce };
