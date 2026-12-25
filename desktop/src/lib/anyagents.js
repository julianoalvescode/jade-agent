'use strict';
// Validators for the Usage page (usage, accounts, Custom CLI) and for the actions of `jade app` (the local channel).
// Same style as validate.js. The engine validates again (serve_agents.py, providers/bridge_plain.py); this is the first gate.
const path = require('node:path');
const { ValidationError } = require('./validate');
const { allowPreviewUrl, parsePreviewInput } = require('./verify');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (m) => { throw new ValidationError(m); };
const ACCOUNT_BACKENDS = ['claude', 'codex', 'copilot']; // the CLIs that document a config-dir variable
const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const SECRETISH = /(key|token|secret|passw|credential|auth)/i;
const FIELD = /^[A-Za-z0-9_-]{1,40}(\.[A-Za-z0-9_-]{1,40}){0,9}$/;
const NO_CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/;

function text(v, name, max, optional) {
  if (v === undefined || v === null || v === '') { if (optional) return undefined; bad(`${name} is required`); }
  if (typeof v !== 'string' || v.length > max || NO_CTRL.test(v)) bad(`${name} is not valid`);
  return v;
}
function name(v, label, optional) {
  if ((v === undefined || v === null || v === '') && optional) return '';
  if (typeof v !== 'string' || !NAME.test(v)) bad(`${label} must be 1 to 40 letters, digits, space, dot, dash or underscore`);
  return v;
}
function accountBackend(v) { if (!ACCOUNT_BACKENDS.includes(v)) bad('accounts exist for ' + ACCOUNT_BACKENDS.join(', ')); return v; }
function absDir(v) {
  const s = text(v, 'dir', 500);
  if (/[\n\r]/.test(s) || !path.isAbsolute(s) || s.split(/[\\/]/).includes('..')) bad('dir must be an absolute path without ..');
  return s;
}

function usage(p) {
  const o = p === undefined || p === null ? {} : p;
  if (!isObj(o)) bad('payload must be an object');
  const out = {};
  if (o.days !== undefined) { if (!Number.isInteger(o.days) || o.days < 1 || o.days > 60) bad('days is 1 to 60'); out.days = o.days; }
  if (o.weeks !== undefined) { if (!Number.isInteger(o.weeks) || o.weeks < 1 || o.weeks > 26) bad('weeks is 1 to 26'); out.weeks = o.weeks; }
  return out;
}
function accountSave(p) { if (!isObj(p)) bad('payload must be an object'); return { backend: accountBackend(p.backend), name: name(p.name, 'name'), dir: absDir(p.dir) }; }
function usageLive(p) { const o = p === undefined || p === null ? {} : p; if (!isObj(o)) bad('payload must be an object'); return { force: o.force === true, identities: o.identities === true }; }
function accountRename(p) { if (!isObj(p)) bad('payload must be an object'); return { backend: accountBackend(p.backend), name: name(p.name, 'name'), new_name: name(p.new_name, 'new_name') }; }
function accountRemove(p) { if (!isObj(p)) bad('payload must be an object'); return { backend: accountBackend(p.backend), name: name(p.name, 'name'), delete: p.delete === true }; }
function accountRef(p) { if (!isObj(p)) bad('payload must be an object'); return { backend: accountBackend(p.backend), name: name(p.name, 'name') }; }
function accountDefault(p) { if (!isObj(p)) bad('payload must be an object'); return { backend: accountBackend(p.backend), name: name(p.name, 'name', true) }; }
function setAccount(p) { if (!isObj(p)) bad('payload must be an object'); return { account: name(p.account, 'account', true) }; }

/** The Custom CLI template: command, args with {prompt}, output (text | jsonl | json) + field path, cwd, env, access args. */
function customSpec(p) {
  const s = isObj(p) && isObj(p.spec) ? p.spec : null;
  if (!s) bad('spec must be an object');
  const command = text(s.command, 'command', 500);
  if (/[\n\r]/.test(command)) bad('command must be one program name or path');
  const args = s.args === undefined ? [] : s.args;
  if (!Array.isArray(args) || args.length > 64 || args.some((a) => typeof a !== 'string' || a.length > 4000 || a.includes('\u0000'))) bad('args must be a list of up to 64 strings');
  const output = s.output === undefined ? 'text' : s.output;
  if (!['text', 'jsonl', 'json'].includes(output)) bad('output must be text, jsonl or json');
  const field = s.field === undefined || s.field === null ? '' : s.field;
  if (output !== 'text' && (typeof field !== 'string' || !FIELD.test(field))) bad('field must be a dotted path such as message.text');
  const where = s.where === undefined || s.where === null ? '' : s.where;
  if (where && (typeof where !== 'string' || where.length > 200 || !where.includes('=') || !FIELD.test(where.split('=')[0]))) bad('where must look like type=assistant');
  const cwd = s.cwd === undefined || s.cwd === null ? '' : s.cwd;
  if (typeof cwd !== 'string' || cwd.length > 500 || cwd.includes('\u0000')) bad('cwd must be a folder path');
  const env = s.env === undefined ? {} : s.env;
  if (!isObj(env) || Object.keys(env).length > 32) bad('env must be an object with up to 32 variables');
  Object.entries(env).forEach(([k, v]) => {
    if (!ENV_NAME.test(k) || /^JADE_/i.test(k) || SECRETISH.test(k) || typeof v !== 'string' || v.length > 2000 || v.includes('\u0000')) bad(`env variable ${k.slice(0, 30)} is not allowed (secrets stay in your shell)`);
  });
  const acc = s.access_args === undefined ? {} : s.access_args;
  if (!isObj(acc) || Object.keys(acc).some((k) => !['read', 'edit', 'yolo'].includes(k))) bad('access_args keys are read, edit, yolo');
  Object.entries(acc).forEach(([k, v]) => { if (!Array.isArray(v) || v.length > 32 || v.some((a) => typeof a !== 'string' || a.length > 500 || a.includes('\u0000'))) bad(`access_args.${k} must be a list of strings`); });
  const join = s.join === undefined ? 'line' : s.join;
  if (!['line', 'none'].includes(join)) bad('join must be line or none');
  return { spec: { command: command.trim(), args, output, field: output === 'text' ? '' : field, where, cwd: cwd.trim(), env, access_args: acc, join } };
}

// -- actions of `jade app` (the local channel). The same rules as the UI: folders must exist, the preview is local only. --
const ACTIONS = ['status', 'open', 'new_chat', 'workspace_new', 'preview', 'device', 'appctl'];
const CHANNEL_BACKENDS = ['claude', 'codex', 'kiro', 'gemini', 'opencode', 'copilot', 'aider', 'goose', 'amp', 'qwen', 'grok', 'custom', 'api'];
const WS_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,59}$/;

function appFolder(v) {
  const s = text(v, 'folder', 1024);
  if (/[\u0001-\u001f]/.test(s) || !path.isAbsolute(s)) bad('folder must be an absolute path');
  return path.normalize(s);
}
function appAction(body) {
  if (!isObj(body)) bad('body must be an object');
  const action = body.action;
  if (!ACTIONS.includes(action)) bad('unknown action');
  switch (action) {
    case 'status': return { action };
    case 'open': return { action, folder: appFolder(body.folder) };
    case 'new_chat': {
      const prompt = text(body.prompt, 'prompt', 200000, true);
      if (prompt !== undefined && !prompt.trim()) bad('prompt is empty');
      const out = { action };
      if (prompt) out.prompt = prompt;
      if (body.root !== undefined && body.root !== null && body.root !== '') out.root = appFolder(body.root);
      if (body.backend !== undefined && body.backend !== null && body.backend !== '') { if (!CHANNEL_BACKENDS.includes(body.backend)) bad('backend is not allowed'); out.backend = body.backend; }
      return out;
    }
    case 'workspace_new': {
      const n = text(body.name, 'name', 60);
      if (!WS_NAME.test(n) || n.includes('..')) bad('name must be letters, digits, space, dot, dash, slash or underscore');
      return { action, name: n };
    }
    case 'preview': {
      const url = parsePreviewInput(text(body.url, 'url', 2048));
      if (!url) bad('only local addresses can be previewed (localhost, 127.0.0.1)');
      return { action, url };
    }
    case 'appctl': return require('./appctl').channelBody(body); // the agent drives the app: typed registry (lib/appctl.js)
    case 'device': return require('./devices').agentAction(body); // Android emulator and computer use (lib/devices.js)
    default: return bad('unknown action');
  }
}

module.exports = { usage, usageLive, accountRename, accountRemove, accountSave, accountRef, accountDefault, setAccount, customSpec, appAction, ACTIONS, ACCOUNT_BACKENDS, CHANNEL_BACKENDS, allowPreviewUrl };
