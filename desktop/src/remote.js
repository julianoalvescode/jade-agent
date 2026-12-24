'use strict';
// Remote hosts (main process). A host is an alias from the user's ssh config (plus optional user and port). The desktop never sees
// keys: ssh uses the ssh agent. Jade's engine is copied to ~/.jade/engine on the host with scp (no curl | bash), and a remote project is
// opened by running `ssh host env PYTHONPATH=... python3 -m jade_cli serve --jsonl`, the same Engine class as the local one, over stdio.
// While a remote project is open, the code editor, the terminal and the chat go through that engine and only touch files inside the
// remote root (the engine checks the paths again, see cli/jade_cli/remotefs.py).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { Engine } = require('./lib/engine');
const sh = require('./lib/sshhosts');
const { redact } = require('./lib/redact');

const MAX_HOSTS = 30;
const MAX_PROJECTS = 60;
// Requests of a chat session that go to the remote engine while a remote project is the open one.
const SESSION_TYPES = new Set(['start_session', 'send', 'approve', 'cancel', 'history', 'changes', 'ls', 'context', 'set_access', 'set_backend',
  'rename_session', 'delete_session', 'pin_session', 'set_agents', 'cancel_agent', 'board', 'checkpoints', 'rewind', 'steer', 'side_ask', 'compare',
  'editor_search', 'editor_head', 'doctor', 'uplinks', 'remember_backend', 'set_auto_review']);

/** execFile as a promise that always resolves: { code, stdout, stderr }. No shell. */
function defaultRun(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: opts.timeout || 30000, windowsHide: true, maxBuffer: 4 << 20, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err && (err.code === 'ENOENT' || err.code === 'EACCES')) { resolve({ code: 127, stdout: '', stderr: `${cmd} was not found. Install the OpenSSH client.` }); return; }
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

/** Copies the engine to a clean staging folder without caches, so scp sends only source files. */
function stageEngine(enginePath, into) {
  const src = path.join(enginePath, 'jade_cli');
  if (!fs.existsSync(src)) throw new Error('The engine folder was not found next to the app.');
  const dst = path.join(into, 'jade_cli');
  fs.cpSync(src, dst, { recursive: true, filter: (p) => !/__pycache__|\.pyc$/.test(p) });
  return dst;
}

function localEngineVersion(enginePath) {
  try { return /__version__\s*=\s*"([\d.]+)"/.exec(fs.readFileSync(path.join(enginePath, 'jade_cli', '__init__.py'), 'utf8'))[1]; } catch { return '0.0.0'; }
}

/** deps: { handle, send, readSettings, writeSettings, enginePath, run?, makeEngine?, sshConfigText?, tmpdir? } */
function register(deps) {
  const { handle, send, readSettings, writeSettings, enginePath } = deps;
  const run = deps.run || defaultRun;
  const makeEngine = deps.makeEngine || ((host, cwd) => new Engine({ enginePath: '', python: sh.engineCommand(host), cwd }));
  const sshConfigText = deps.sshConfigText || (() => { try { return fs.readFileSync(path.join(os.homedir(), '.ssh', 'config'), 'utf8'); } catch { return ''; } });

  const stored = () => { const r = readSettings().remote; return r && typeof r === 'object' ? r : {}; };
  const hosts = () => (Array.isArray(stored().hosts) ? stored().hosts.filter((h) => h && sh.ALIAS.test(h.alias)) : []);
  const projects = () => (Array.isArray(stored().projects) ? stored().projects : []);
  const put = (patch) => writeSettings({ remote: { ...stored(), ...patch } });
  const findHost = (alias) => { const h = hosts().find((x) => x.alias === alias); if (!h) throw new Error('Add that host first.'); return h; };

  const live = { conn: null, armed: null, errors: {}, busy: {} }; // conn: { alias, root, engine }
  let seq = 0;

  const view = () => ({
    hosts: hosts().map((h) => ({ ...h, state: live.conn && live.conn.alias === h.alias ? 'connected' : 'idle', error: live.errors[h.alias] || '', busy: live.busy[h.alias] || '' })),
    projects: projects().map((p) => ({ ...p, connected: !!(live.conn && live.conn.alias === p.host && live.conn.root === p.root) })),
    active: live.conn ? { host: live.conn.alias, root: live.conn.root } : null,
    ssh: { available: true },
  });
  const changed = () => send('jade:event', { event: 'remote_update', remote: view() });

  const sshRun = (host, words, opts) => run('ssh', sh.sshArgv(host, words), opts);

  async function check(alias) {
    const host = findHost(alias);
    const r = await sshRun(host, [sh.CHECK_SCRIPT], { timeout: 25000 });
    if (r.code !== 0 && !/PY=/.test(r.stdout)) throw new Error(sh.explainSsh(redact(r.stderr), r.code));
    return sh.parseCheck(r.stdout, localEngineVersion(enginePath()));
  }

  async function install(alias) {
    const host = findHost(alias);
    const c = await check(alias);
    if (!c.pythonOk) throw new Error(c.python ? `The host has Python ${c.python}; Jade needs 3.10 or newer.` : 'The host has no python3. Install Python 3.10 or newer there first.');
    const tmp = fs.mkdtempSync(path.join(deps.tmpdir || os.tmpdir(), 'jade-remote-'));
    try {
      const staged = stageEngine(enginePath(), tmp);
      const prep = await sshRun(host, [`rm -rf ~/${sh.ENGINE_DIR}.new && mkdir -p ~/${sh.ENGINE_DIR}.new`], { timeout: 30000 });
      if (prep.code !== 0) throw new Error(sh.explainSsh(redact(prep.stderr), prep.code));
      const cp = await run('scp', ['-q', '-r', ...sh.baseOpts(host), '--', staged, `${host.alias}:${sh.ENGINE_DIR}.new/`], { timeout: 180000 });
      if (cp.code !== 0) throw new Error(sh.explainSsh(redact(cp.stderr), cp.code));
      const swap = await sshRun(host, [`cd ~/.jade && rm -rf engine.old && { [ ! -d engine ] || mv engine engine.old; } && mv engine.new engine && rm -rf engine.old`], { timeout: 30000 });
      if (swap.code !== 0) throw new Error(sh.explainSsh(redact(swap.stderr), swap.code));
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* temp folder */ } }
    return check(alias);
  }

  async function close() {
    const c = live.conn;
    live.conn = null; live.armed = null;
    if (c) { try { await c.engine.stop(); } catch { /* gone */ } }
    changed();
  }

  async function open(alias, root) {
    const host = findHost(alias);
    if (live.conn) await close();
    const engine = makeEngine(host, os.homedir());
    engine.on('event', (ev) => send('jade:event', { ...ev, remoteHost: alias }));
    engine.on('exit', ({ stderr }) => {
      if (live.conn && live.conn.engine === engine) { live.errors[alias] = sh.explainSsh(redact(stderr || ''), 1); live.conn = null; live.armed = null; changed(); }
    });
    live.busy[alias] = 'connecting'; changed();
    try {
      await engine.start(30000);
      await engine.request('remote_fs', { op: 'list', root, path: '' }, 30000); // proves the folder exists and is readable
    } catch (e) {
      try { await engine.stop(); } catch { /* not started */ }
      const msg = redact(String((e && e.message) || e));
      live.errors[alias] = /exited|in time|ready/.test(msg) ? sh.explainSsh(redact(engine.stderrTail || msg), 1) : msg;
      live.busy[alias] = ''; changed();
      throw new Error(live.errors[alias]);
    }
    live.busy[alias] = ''; live.errors[alias] = '';
    live.conn = { alias, root, engine };
    live.armed = { alias, root };
    const list = projects();
    if (!list.some((p) => p.host === alias && p.root === root)) put({ projects: [...list, { id: `r${Date.now().toString(36)}${(seq += 1)}`, host: alias, root, name: path.posix.basename(root) || root }].slice(-MAX_PROJECTS) });
    changed();
    return view();
  }

  const active = () => !!(live.conn && live.conn.engine.ready);
  async function fs_(op, payload) {
    if (!active()) throw new Error('No remote project is open.');
    const r = await live.conn.engine.request('remote_fs', { ...payload, op, root: live.conn.root }, 60000);
    return r.result;
  }

  // -- terminal: same events as the local one (jade:term), the output arrives when the command ends
  let running = false;
  async function runCommand(command, emit) {
    if (!active()) throw new Error('No remote project is open.');
    if (running) throw new Error('A command is already running.');
    running = true;
    const id = (seq += 1);
    const t0 = Date.now();
    emit({ type: 'start', id, command: redact(command), cwd: `${live.conn.alias}:${live.conn.root}` });
    live.conn.engine.request('remote_run', { root: live.conn.root, command, timeout: 120 }, 130000).then((r) => {
      const lines = redact(String(r.output || '')).split('\n');
      emit({ type: 'out', id, lines: lines.slice(0, -1), cur: lines[lines.length - 1] || '', over: 0 });
      emit({ type: 'end', id, code: r.code, signal: null, ms: Date.now() - t0, stopped: false, error: r.timedOut ? 'stopped after 120 seconds' : '' });
    }).catch((e) => emit({ type: 'end', id, code: null, signal: null, ms: Date.now() - t0, stopped: false, error: redact(String(e.message || e)) }))
      .finally(() => { running = false; });
    return { id };
  }

  handle('jade:remoteState', async () => view());
  handle('jade:remoteSshConfig', async () => {
    const have = new Set(hosts().map((h) => h.alias));
    return { hosts: sh.parseSshConfig(sshConfigText()).filter((h) => !have.has(h.alias)) };
  });
  handle('jade:remoteHostSave', async (p) => {
    const h = sh.hostSave(p);
    const list = hosts().filter((x) => x.alias !== h.alias);
    if (list.length >= MAX_HOSTS) throw new Error('Too many hosts.');
    put({ hosts: [...list, h] });
    changed();
    return view();
  });
  handle('jade:remoteHostRemove', async (p) => {
    const { alias } = sh.aliasOnly(p);
    if (live.conn && live.conn.alias === alias) await close();
    put({ hosts: hosts().filter((x) => x.alias !== alias), projects: projects().filter((x) => x.host !== alias) });
    changed();
    return view();
  });
  handle('jade:remoteCheck', async (p) => {
    const { alias } = sh.aliasOnly(p);
    live.busy[alias] = 'checking'; changed();
    try { const c = await check(alias); live.errors[alias] = ''; return c; } catch (e) { live.errors[alias] = String(e.message || e); throw e; } finally { live.busy[alias] = ''; changed(); }
  });
  handle('jade:remoteInstall', async (p) => {
    const { alias } = sh.aliasOnly(p);
    live.busy[alias] = 'installing'; changed();
    try { const c = await install(alias); live.errors[alias] = ''; return c; } catch (e) { live.errors[alias] = String(e.message || e); throw e; } finally { live.busy[alias] = ''; changed(); }
  });
  handle('jade:remoteOpen', async (p) => { const r = sh.openPayload(p); return open(r.alias, r.root); });
  handle('jade:remoteClose', async () => { await close(); return view(); });
  handle('jade:remoteProjectRemove', async (p) => {
    if (!p || typeof p.id !== 'string') throw new Error('invalid request: id is required');
    put({ projects: projects().filter((x) => x.id !== p.id) });
    changed();
    return view();
  });

  return {
    view, active, check, install, open, close, fs: fs_, runCommand,
    /** The open remote project's root, or null. */
    root: () => (active() ? live.conn.root : null),
    /** Should this chat request go to the remote engine? Only while a remote project is the open one. */
    routes: (type) => !!(live.armed && active() && SESSION_TYPES.has(type)),
    owns: (root) => !!(live.armed && active() && root === live.armed.root),
    useLocal: () => { live.armed = null; },
    call: async (type, payload, timeoutMs) => {
      if (!active()) throw new Error('The remote project is not connected.');
      return live.conn.engine.request(type, payload, timeoutMs);
    },
    shutdown: close,
    SESSION_TYPES,
  };
}

module.exports = { register, defaultRun, stageEngine, localEngineVersion, SESSION_TYPES };
