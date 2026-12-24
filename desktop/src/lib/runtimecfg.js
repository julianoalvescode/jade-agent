'use strict';
// Validation for Settings > Engine > Run commands in, and for the trajectory export. Pure functions, tested without Electron.
// The same rules are enforced again by the engine (cli/jade_cli/runtime.py): this is the first gate, not the only one.
const { ValidationError } = require('./validate');

const KINDS = ['local', 'docker', 'ssh'];
const FORMATS = ['jsonl', 'sharegpt'];
const IMAGE_RE = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,199}$/;
const HOST_RE = /^[A-Za-z0-9_][A-Za-z0-9._@-]{0,99}$/;
const PATH_RE = /^\/[A-Za-z0-9._/+@%=,:~-]{0,299}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[A-Za-z0-9._-]{1,63}$/;

const bad = (m) => { throw new ValidationError(m); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** {kind:'local'} | {kind:'docker', image} | {kind:'ssh', host, path}. Anything else is refused. */
function runtimeCfg(p) {
  if (!isObj(p)) bad('runtime must be an object');
  if (!KINDS.includes(p.kind)) bad('kind must be local, docker or ssh');
  if (p.kind === 'local') return { kind: 'local' };
  if (p.kind === 'docker') {
    if (typeof p.image !== 'string' || !IMAGE_RE.test(p.image)) bad('the Docker image looks wrong (example: python:3.12)');
    return { kind: 'docker', image: p.image };
  }
  if (typeof p.host !== 'string' || !HOST_RE.test(p.host)) bad('the SSH host must be a Host name from your ssh config');
  if (typeof p.path !== 'string' || !PATH_RE.test(p.path) || p.path.split('/').includes('..')) bad('the remote folder must be an absolute path without spaces or ..');
  return { kind: 'ssh', host: p.host, path: p.path.length > 1 ? p.path.replace(/\/+$/, '') : p.path };
}

function rootOf(p) {
  if (typeof p.root !== 'string' || !p.root || p.root.length > 1024 || /[\u0000-\u001f]/.test(p.root)) bad('root is required');
  return p.root;
}

function runtimeSet(p) {
  if (!isObj(p)) bad('payload must be an object');
  return { root: rootOf(p), runtime: runtimeCfg(p.runtime) };
}

function runtimeGet(p) {
  if (!isObj(p)) bad('payload must be an object');
  return { root: rootOf(p) };
}

function runtimeTest(p) {
  if (!isObj(p)) bad('payload must be an object');
  return { runtime: runtimeCfg(p.runtime) };
}

function date(v, name) {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || !DATE_RE.test(v) || Number.isNaN(Date.parse(v + 'T00:00:00Z'))) bad(`${name} must look like 2026-12-31`);
  return v;
}

/** Trajectory export request. The renderer never sends a path: the user picks it in the Save dialog. */
function exportReq(p) {
  if (!isObj(p)) bad('payload must be an object');
  if (!FORMATS.includes(p.format)) bad('format must be jsonl or sharegpt');
  const out = { format: p.format };
  const from = date(p.from, 'from'); const to = date(p.to, 'to');
  if (from) out.from = from;
  if (to) out.to = to;
  if (from && to && from > to) bad('from is after to');
  if (p.ids !== undefined) {
    if (!Array.isArray(p.ids) || p.ids.length < 1 || p.ids.length > 500 || !p.ids.every((i) => typeof i === 'string' && ID_RE.test(i))) bad('ids must be a list of session ids');
    out.ids = p.ids;
  }
  return out;
}

module.exports = { runtimeCfg, runtimeSet, runtimeGet, runtimeTest, exportReq, KINDS, FORMATS };
