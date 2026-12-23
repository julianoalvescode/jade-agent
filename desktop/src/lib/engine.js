'use strict';
// Starts `python -m jade_cli serve --jsonl` and talks to it in JSON lines. No Electron imports, so it is testable alone.
const { spawn, spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { JsonLines } = require('./jsonl');
const { redact, scrub } = require('./redact');

const PROBE = 'import sys;print("%d.%d.%d" % sys.version_info[:3])';

function parseVersion(text) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(text));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

const atLeast310 = (v) => !!v && (v[0] > 3 || (v[0] === 3 && v[1] >= 10));

/** Candidates in order: the saved path, JADE_PYTHON, then the usual launchers. */
function candidates(preferred, platform = process.platform, env = process.env) {
  const list = [];
  if (preferred) list.push([preferred]);
  if (env.JADE_PYTHON) list.push([env.JADE_PYTHON]);
  if (platform === 'win32') list.push(['py', '-3'], ['python'], ['python3']);
  else list.push(['python3'], ['python']);
  return list;
}

/** First Python 3.10+ that answers. The Windows Store stub prints nothing useful and is skipped. */
function findPython(preferred, probe = spawnSync) {
  for (const [cmd, ...args] of candidates(preferred)) {
    try {
      const r = probe(cmd, [...args, '-c', PROBE], { encoding: 'utf8', timeout: 8000, windowsHide: true });
      if (r && r.status === 0) {
        const v = parseVersion(r.stdout);
        if (atLeast310(v)) return { cmd, args, version: v.join('.') };
      }
    } catch { /* try the next one */ }
  }
  return null;
}

class Engine extends EventEmitter {
  constructor({ enginePath, python, cwd }) {
    super();
    this.enginePath = enginePath;
    this.python = python;
    this.cwd = cwd || process.cwd();
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.stderrTail = '';
    this.ready = false;
  }

  start(timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      const env = { ...process.env, PYTHONPATH: this.enginePath, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1', NO_COLOR: '1' };
      delete env.PYTHONHOME;
      this.proc = spawn(this.python.cmd, [...this.python.args, '-m', 'jade_cli', 'serve', '--jsonl'], {
        cwd: this.cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      });
      const timer = setTimeout(() => { this.stop(); reject(new Error('the engine did not start in time')); }, timeoutMs);
      const lines = new JsonLines((ev) => this.onEvent(ev, () => { clearTimeout(timer); this.ready = true; resolve(ev); }), (why) => this.emit('log', why));
      this.proc.stdout.on('data', (d) => lines.feed(d));
      this.proc.stderr.on('data', (d) => { this.stderrTail = redact((this.stderrTail + d.toString('utf8')).slice(-4000)); });
      this.proc.on('error', (e) => { clearTimeout(timer); reject(e); });
      this.proc.on('exit', (code, signal) => {
        clearTimeout(timer);
        this.ready = false;
        for (const { reject: rej, timer: t } of this.pending.values()) { clearTimeout(t); rej(new Error('the engine stopped')); }
        this.pending.clear();
        this.emit('exit', { code, signal, stderr: this.stderrTail });
        if (!this.proc) return;
        this.proc = null;
        reject(new Error('the engine exited before it was ready: ' + (this.stderrTail.trim().split('\n').pop() || `code ${code}`)));
      });
      this.proc.stdin.on('error', () => {});
    });
  }

  onEvent(ev, onReady) {
    if (ev.event === 'ready') { onReady(); this.emit('ready', ev); return; }
    const rid = ev.reply_to;
    if (rid !== undefined && rid !== null && this.pending.has(rid)) {
      const { resolve, reject, timer } = this.pending.get(rid);
      clearTimeout(timer);
      this.pending.delete(rid);
      if (ev.event === 'error') reject(new Error(String(ev.message || 'engine error').replace(/^ValueError: /, '')));
      else resolve(ev);
      return;
    }
    this.emit('event', scrub(ev));
  }

  request(type, payload = {}, timeoutMs = 60000) {
    return new Promise((resolve, reject) => {
      if (!this.proc || !this.ready) { reject(new Error('the engine is not running')); return; }
      const id = this.nextId++;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${type} timed out`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ ...payload, type, id }) + '\n');
    });
  }

  async stop() {
    const p = this.proc;
    if (!p) return;
    try { await this.request('shutdown', {}, 8000); } catch { /* kill below */ }
    this.proc = null;
    setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, 3000).unref();
    try { p.stdin.end(); } catch { /* closed */ }
  }
}

module.exports = { Engine, findPython, candidates, parseVersion, atLeast310 };
