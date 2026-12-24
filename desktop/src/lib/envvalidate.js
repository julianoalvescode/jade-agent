'use strict';
// Validation for the Environments page: every payload the page sends to the main process. Pure, tested without Electron.
// First gate only: the engine (cli/jade_cli/envs.py) validates the environment file strictly again.
const { ValidationError } = require('./validate');

const ENGINES = ['docker', 'podman'];
const ACTIONS = ['up', 'start', 'stop', 'restart', 'rebuild', 'pause', 'unpause', 'remove'];
const NAME_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const CNAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const VAR_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TEMPLATE_RE = /^[a-z][a-z0-9-]{0,31}$/;
const FILE_RE = /^[A-Za-z0-9._][A-Za-z0-9._/-]{0,199}$/;
const SOURCE_KINDS = ['devcontainer', 'compose', 'dockerfile'];
const MAX_ENV_JSON = 100000;

const bad = (m) => { throw new ValidationError(m); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function root(p) {
  if (!isObj(p)) bad('payload must be an object');
  if (typeof p.root !== 'string' || !p.root || p.root.length > 1024 || /[\u0000-\u001f]/.test(p.root)) bad('root is required');
  return p.root;
}
function engine(p) {
  if (p.engine === undefined || p.engine === null || p.engine === '') return undefined;
  if (!ENGINES.includes(p.engine)) bad('engine must be docker or podman');
  return p.engine;
}
function service(p) {
  if (p.service === undefined || p.service === null || p.service === '') return undefined;
  if (typeof p.service !== 'string' || !CNAME_RE.test(p.service)) bad('service looks wrong');
  return p.service;
}
const withRoot = (p) => ({ root: root(p), ...(engine(p) ? { engine: engine(p) } : {}) });

const envRoot = (p) => withRoot(p);
const envDetect = (p) => (isObj(p) && engine(p) ? { engine: engine(p) } : {});

function envAction(p) {
  const out = withRoot(p);
  if (!ACTIONS.includes(p.action)) bad('action is not allowed');
  out.action = p.action;
  if (p.delete_data !== undefined) {
    if (typeof p.delete_data !== 'boolean') bad('delete_data must be true or false');
    if (p.delete_data && p.action !== 'remove') bad('delete_data is only for remove');
    out.delete_data = p.delete_data;
  }
  return out;
}

function envLogs(p) {
  const out = withRoot(p);
  const s = service(p);
  if (s) out.service = s;
  if (p.tail !== undefined) {
    if (!Number.isInteger(p.tail) || p.tail < 0 || p.tail > 5000) bad('tail must be 0 to 5000');
    out.tail = p.tail;
  }
  return out;
}

function envLogsStop(p) {
  if (!isObj(p) || typeof p.stream !== 'string' || !/^log\d{1,9}$/.test(p.stream)) bad('stream is required');
  return { stream: p.stream };
}

function envExec(p) {
  const out = withRoot(p);
  const s = service(p);
  if (s) out.service = s;
  return out;
}

function envEnv(p) {
  const out = withRoot(p);
  if (!isObj(p.env)) bad('env must be an object');
  if (JSON.stringify(p.env).length > MAX_ENV_JSON) bad('env is too large');
  out.env = p.env;
  return out;
}

function envValidate(p) {
  if (!isObj(p)) bad('payload must be an object');
  if (!isObj(p.env)) bad('env must be an object');
  if (JSON.stringify(p.env).length > MAX_ENV_JSON) bad('env is too large');
  return { env: p.env, ...(typeof p.root === 'string' && p.root ? { root: root(p) } : {}) };
}

function envInit(p) {
  const out = withRoot(p);
  if (typeof p.template !== 'string' || !TEMPLATE_RE.test(p.template)) bad('template looks wrong');
  out.template = p.template;
  if (p.overwrite !== undefined) { if (typeof p.overwrite !== 'boolean') bad('overwrite must be true or false'); out.overwrite = p.overwrite; }
  return out;
}

function envImport(p) {
  const out = withRoot(p);
  if (!isObj(p.source) || !SOURCE_KINDS.includes(p.source.kind) || typeof p.source.file !== 'string' || !FILE_RE.test(p.source.file) || p.source.file.split('/').includes('..')) bad('source looks wrong');
  out.source = { kind: p.source.kind, file: p.source.file };
  return out;
}

function envSecret(p) {
  const out = { root: root(p) };
  if (typeof p.name !== 'string' || !VAR_RE.test(p.name)) bad('the secret name may use letters, digits and _');
  out.name = p.name;
  if (p.value !== undefined) {
    if (typeof p.value !== 'string' || p.value.length < 1 || p.value.length > 4096 || /\u0000/.test(p.value)) bad('the secret value has a bad length');
    out.value = p.value;
  }
  return out;
}

function envVolume(p) {
  const out = withRoot(p);
  if (typeof p.name !== 'string' || !CNAME_RE.test(p.name)) bad('volume name looks wrong');
  out.name = p.name;
  return out;
}

function envSettings(p) {
  const out = { root: root(p) };
  if (p.agent !== undefined) { if (typeof p.agent !== 'boolean') bad('agent must be true or false'); out.agent = p.agent; }
  if (p.engine !== undefined) { if (p.engine !== '' && !ENGINES.includes(p.engine)) bad('engine must be docker or podman'); out.engine = p.engine; }
  return out;
}

function envOpen(p) {
  if (!isObj(p)) bad('payload must be an object');
  if (!Number.isInteger(p.port) || p.port < 1 || p.port > 65535) bad('port must be 1 to 65535');
  return { port: p.port };
}

function envConnection(p) {
  const out = withRoot(p);
  if (typeof p.service !== 'string' || !CNAME_RE.test(p.service)) bad('service looks wrong');
  out.service = p.service;
  return out;
}

module.exports = { ENGINES, ACTIONS, envRoot, envDetect, envAction, envLogs, envLogsStop, envExec, envEnv, envValidate, envInit, envImport, envSecret, envVolume, envSettings, envOpen, envConnection };
