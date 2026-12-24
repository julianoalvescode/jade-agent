'use strict';
// Remote hosts, pure part: read host entries from the user's ssh config, validate what the page sends, build the ssh/scp command
// lines. No Electron and no shell: every command is an argv array for execFile/spawn, and every value that reaches one is checked
// first. Keys are never read or stored: ssh finds them in the user's ssh agent and ~/.ssh as it always does.
const { ValidationError } = require('./validate');

const bad = (m) => { throw new ValidationError(m); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const USER = /^[A-Za-z_][A-Za-z0-9._-]{0,31}$/;
const ENGINE_DIR = '.jade/engine'; // under the remote home folder

/** Host blocks of an ssh config. Wildcard and negated patterns are skipped; Include and Match are not followed (shortcut). */
function parseSshConfig(text) {
  const out = [];
  let cur = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const m = /^(\w+)\s*(?:=|\s)\s*(.+)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim().replace(/^"(.*)"$/, '$1');
    if (key === 'host') {
      cur = null;
      const names = val.split(/\s+/).filter((n) => ALIAS.test(n) && !/[*?!]/.test(n));
      for (const alias of names) { const h = { alias, hostName: '', user: '', port: 0 }; out.push(h); cur = cur || h; }
      if (names.length > 1) cur = null; // one block for several names: no per-name details
    } else if (key === 'match') cur = null;
    else if (cur) {
      if (key === 'hostname' && /^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/.test(val)) cur.hostName = val;
      else if (key === 'user' && USER.test(val)) cur.user = val;
      else if (key === 'port' && /^\d{1,5}$/.test(val) && Number(val) >= 1 && Number(val) <= 65535) cur.port = Number(val);
    }
  }
  return out.slice(0, 200);
}

/** { alias, user?, port? } from the page. */
function hostSave(p) {
  if (!isObj(p)) bad('payload must be an object');
  if (typeof p.alias !== 'string' || !ALIAS.test(p.alias)) bad('alias must be a host name from your ssh config (letters, digits, dot, dash)');
  const out = { alias: p.alias };
  if (p.user !== undefined && p.user !== '') { if (typeof p.user !== 'string' || !USER.test(p.user)) bad('user is not valid'); out.user = p.user; }
  if (p.port !== undefined && p.port !== '' && p.port !== 0) {
    const n = typeof p.port === 'string' && /^\d{1,5}$/.test(p.port) ? Number(p.port) : p.port;
    if (!Number.isInteger(n) || n < 1 || n > 65535) bad('port must be 1 to 65535');
    out.port = n;
  }
  return out;
}

const aliasOnly = (p) => { if (!isObj(p) || typeof p.alias !== 'string' || !ALIAS.test(p.alias)) bad('alias is not valid'); return { alias: p.alias }; };

/** An absolute POSIX folder on the remote machine. `~` is not expanded: the page asks for a full path. */
function remoteRoot(v) {
  if (typeof v !== 'string' || v.length > 1024 || /[\u0000-\u001f]/.test(v) || !v.startsWith('/')) bad('the remote folder must be a full path starting with /');
  const parts = v.split('/').filter(Boolean);
  if (parts.includes('..') || parts.includes('.')) bad('the remote folder must not contain . or ..');
  return '/' + parts.join('/');
}

function openPayload(p) {
  if (!isObj(p)) bad('payload must be an object');
  return { alias: aliasOnly(p).alias, root: remoteRoot(p.root) };
}

/** Options shared by ssh and scp. BatchMode: never ask for a password here (use the ssh agent). Host keys are checked as usual. */
function baseOpts(host) {
  const o = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=20'];
  if (host.user) o.push('-o', `User=${host.user}`);
  if (host.port) o.push('-o', `Port=${host.port}`);
  return o;
}

/** ssh argv to run `remoteWords` (already safe words) on the host. */
const sshArgv = (host, remoteWords) => [...baseOpts(host), '--', host.alias, ...remoteWords];

/** The "python" the Engine class launches: `ssh ... env PYTHONPATH=... python3`, to which Engine appends `-m jade_cli serve --jsonl`. */
function engineCommand(host) {
  return { cmd: 'ssh', args: sshArgv(host, ['env', `PYTHONPATH=$HOME/${ENGINE_DIR}`, 'PYTHONIOENCODING=utf-8', 'PYTHONUNBUFFERED=1', 'python3']) };
}

const CHECK_SCRIPT = [
  "python3 -c 'import sys;print(\"PY=%d.%d.%d\" % sys.version_info[:3])' 2>/dev/null || echo PY=none",
  `PYTHONPATH=$HOME/${ENGINE_DIR} python3 -c 'import jade_cli;print("JADE="+jade_cli.__version__)' 2>/dev/null || echo JADE=none`,
].join('; ');

const cmpVersion = (a, b) => {
  const pa = String(a).split('.').map(Number); const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d; }
  return 0;
};

/** Parses the output of CHECK_SCRIPT. */
function parseCheck(stdout, localVersion) {
  const py = /^PY=(\d+\.\d+\.\d+)$/m.exec(stdout);
  const jade = /^JADE=(\d+\.\d+\.\d+)$/m.exec(stdout);
  const python = py ? py[1] : null;
  const engine = jade ? jade[1] : null;
  const [maj, min] = python ? python.split('.').map(Number) : [0, 0];
  const pythonOk = !!python && (maj > 3 || (maj === 3 && min >= 10));
  return { python, pythonOk, engine, local: localVersion, upToDate: !!engine && cmpVersion(engine, localVersion) >= 0 };
}

/** Friendly text for the common ssh failures (stderr is already redacted by the caller). */
function explainSsh(stderr, code) {
  const s = String(stderr || '');
  if (/host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(s)) return 'The host key is unknown or has changed. Connect once from a terminal (ssh <host>) to check and accept it, then try again.';
  if (/permission denied/i.test(s)) return 'ssh was refused. Add your key to the ssh agent (ssh-add) or to the host, then try again. Jade never asks for a password.';
  if (/could not resolve hostname|name or service not known/i.test(s)) return 'That host name is not known. Check the alias in your ssh config.';
  if (/timed out|connection refused|no route to host/i.test(s)) return 'Could not reach the host (timeout or refused).';
  const last = s.trim().split('\n').pop();
  return last ? last.slice(0, 200) : `ssh failed (code ${code})`;
}

module.exports = { parseSshConfig, hostSave, aliasOnly, remoteRoot, openPayload, baseOpts, sshArgv, engineCommand, CHECK_SCRIPT, parseCheck, explainSsh, cmpVersion, ENGINE_DIR, ALIAS };
