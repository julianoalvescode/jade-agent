'use strict';
// App control: the typed action registry that lets the Jade agent drive Jade Desktop (open a page, run a query, start a container...).
// No Electron here, so it is unit tested. This module is the authority on three things:
//   * WHAT an action is: a name, a JSON schema for its arguments, a risk level and a one-line summary for the approval card;
//   * WHETHER it may run: the settings toggle, the stop button, plan mode and the approval flag (decide);
//   * WHAT leaves the app: results are scrubbed of secrets and capped, and every action lands in the audit log.
// The page code that performs an action lives in the renderer (renderer/features/appctl.js); it only ever receives arguments that
// passed validate() here. A page (or a later feature such as the API client) adds an action by adding one entry to ACTIONS.
const fs = require('node:fs');
const path = require('node:path');
const { ValidationError } = require('./validate');
const { scrub } = require('./redact');

const RISKS = ['nav', 'read', 'write', 'danger'];
const MODES = ['plan', 'ask', 'auto', 'yolo'];
const MAX_RESULT = 12000;
const AUDIT_KEEP = 500;
const AUDIT_TRIM_AT = 700;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/;
const SECRET_KEY = /pass(word|wd)?|secret|token|authorization|api[_-]?key|cookie|credential|private[_-]?key/i;

const PAGES = ['chat', 'memory', 'skills', 'code', 'board', 'connections', 'mcp', 'schedules', 'cli', 'gateway', 'remote', 'bots', 'nano', 'reports', 'workspaces',
  'recall', 'usage', 'studio', 'envs', 'db', 'api', 'devices', 'sessions', 'shortcuts', 'settings', 'themes'];
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const PANEL_TABS = ['changes', 'team', 'context', 'files', 'agents', 'pr', 'preview'];

const bad = (m) => { throw new ValidationError(m); };
const str = (max, extra) => ({ type: 'string', maxLength: max, ...(extra || {}) });
const int = (min, max) => ({ type: 'integer', minimum: min, maximum: max });
const obj = (properties, required) => ({ type: 'object', properties, required: required || [], additionalProperties: false });
const FILE_PATH = str(1024, { minLength: 1 });
const NAME = str(120, { minLength: 1 });

/** Highest risk of a SQL script: read, write or danger. Uses the Database page's own classifier. */
function sqlRisk(text) {
  const sql = require('../db/sql');
  const statements = sql.splitStatements(String(text), 'postgres');
  if (!statements.length) return 'read';
  if (sql.destructiveOf(statements, 'postgres').length) return 'danger';
  return sql.readOnlyViolation(statements, 'postgres') ? 'write' : 'read';
}

// page: the page the action works on (the banner says "Jade is using the <page> page"); main: handled in the main process.
const ACTIONS = {
  app_state: { page: 'chat', risk: 'read', title: 'Read the app state', schema: obj({}), summary: () => 'read the current page and project' },
  screenshot: { page: '', risk: 'read', main: true, title: 'Take a screenshot of the app', schema: obj({}), summary: () => 'take a screenshot of the app window' },
  open_page: { page: '', risk: 'nav', title: 'Open a page', schema: obj({ page: { type: 'string', enum: PAGES }, tab: str(40) }, ['page']), summary: (a) => `open the ${a.page} page` },
  back_to_chat: { page: 'chat', risk: 'nav', title: 'Go back to the chat', schema: obj({}), summary: () => 'go back to the chat' },
  editor_open_file: { page: 'code', risk: 'nav', title: 'Open a file in the editor', schema: obj({ path: FILE_PATH, line: int(1, 10000000) }, ['path']), summary: (a) => `open ${a.path}${a.line ? ':' + a.line : ''} in the editor` },
  editor_show_diff: { page: 'code', risk: 'nav', title: 'Show the diff of a file', schema: obj({ path: FILE_PATH }, ['path']), summary: (a) => `show the diff of ${a.path}` },
  side_panel: { page: 'chat', risk: 'nav', title: 'Open the side panel', schema: obj({ tab: { type: 'string', enum: PANEL_TABS } }, ['tab']), summary: (a) => `open the ${a.tab} tab of the side panel` },
  preview_open: { page: 'chat', risk: 'nav', title: 'Open a local address in Preview', schema: obj({ url: str(2048, { minLength: 1 }) }, ['url']), summary: (a) => `preview ${a.url}` },
  db_connections: { page: 'db', risk: 'read', title: 'List database connections', schema: obj({}), summary: () => 'list the database connections' },
  db_connect: { page: 'db', risk: 'read', title: 'Open a database connection', schema: obj({ connection: NAME }, ['connection']), summary: (a) => `open the database connection "${a.connection}"` },
  db_open_table: { page: 'db', risk: 'read', title: 'Open a table', schema: obj({ table: NAME, schema: str(120) }, ['table']), summary: (a) => `open the table ${a.schema ? a.schema + '.' : ''}${a.table}` },
  db_run_query: { page: 'db', risk: (a) => sqlRisk(a.sql), title: 'Run SQL on the open connection', schema: obj({ sql: str(100000, { minLength: 1 }), connection: NAME }, ['sql']),
    summary: (a) => `run SQL on the Database page: ${String(a.sql).replace(/\s+/g, ' ').slice(0, 160)}` },
  db_results: { page: 'db', risk: 'read', title: 'Read the last query result', schema: obj({ max_rows: int(1, 100) }), summary: () => 'read the last query result' },
  env_list: { page: 'envs', risk: 'read', title: 'List environments', schema: obj({}), summary: () => 'list the environments' },
  env_logs: { page: 'envs', risk: 'read', title: 'Read environment logs', schema: obj({ project: NAME, lines: int(1, 500) }), summary: (a) => `read the logs of ${a.project || 'the current environment'}` },
  env_start: { page: 'envs', risk: 'write', title: 'Start an environment', schema: obj({ project: NAME }, ['project']), summary: (a) => `start the containers of "${a.project}"` },
  env_stop: { page: 'envs', risk: 'write', title: 'Stop an environment', schema: obj({ project: NAME }, ['project']), summary: (a) => `stop the containers of "${a.project}"` },
  nano_list: { page: 'nano', risk: 'read', title: 'List nano bots and tasks', schema: obj({}), summary: () => 'list the nano bots and their tasks' },
  nano_run: { page: 'nano', risk: 'write', title: 'Run a nano bot task', schema: obj({ bot: NAME, prompt: str(20000, { minLength: 1 }) }, ['bot', 'prompt']), summary: (a) => `run the nano bot "${a.bot}" (this uses AI credits)` },
  nano_result: { page: 'nano', risk: 'read', title: 'Read a nano task result', schema: obj({ task: str(80, { minLength: 1 }) }, ['task']), summary: () => 'read a nano task result' },
  workspace_list: { page: 'workspaces', risk: 'read', title: 'List workspaces', schema: obj({}), summary: () => 'list the workspaces' },
  workspace_open: { page: 'workspaces', risk: 'nav', title: 'Open a workspace', schema: obj({ workspace: NAME }, ['workspace']), summary: (a) => `open the workspace "${a.workspace}"` },
  workspace_create: { page: 'workspaces', risk: 'write', title: 'Create a workspace', schema: obj({ name: str(60, { minLength: 1, pattern: '^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,59}$' }) }, ['name']), summary: (a) => `create the workspace "${a.name}" (a git worktree and branch)` },
  api_list: { page: 'api', risk: 'read', title: 'List API endpoints', schema: obj({}), summary: () => 'list the endpoints, saved requests and environments of the API client' },
  api_open: { page: 'api', risk: 'nav', title: 'Load an endpoint into the request', schema: obj({ endpoint: str(300, { minLength: 1 }) }, ['endpoint']), summary: (a) => `load "${a.endpoint}" into the API client` },
  api_fill: { page: 'api', risk: 'nav', title: 'Fill the request', schema: obj({ method: { type: 'string', enum: METHODS }, url: str(2048), body: str(200000), body_type: { type: 'string', enum: ['none', 'json', 'raw'] }, header_name: str(120), header_value: str(2000) }), summary: (a) => `fill the API request${a.method ? ' (' + a.method + ')' : ''}${a.url ? ' ' + a.url : ''}` },
  // The method is part of the call so the gate knows what will be sent: the page refuses when the request on screen has another method.
  api_send: { page: 'api', risk: (a) => (SAFE_METHODS.includes(a.method) ? 'read' : 'write'), title: 'Send the request', schema: obj({ method: { type: 'string', enum: METHODS } }, ['method']), summary: (a) => `send the ${a.method} request on screen from the API client` },
  api_response: { page: 'api', risk: 'read', title: 'Read the last API response', schema: obj({ max_chars: int(100, 20000) }), summary: () => 'read the last API response' },
  // Full coverage. Every palette command (every page and feature registers its commands there) and every control of the window are reachable.
  palette_list: { page: '', risk: 'read', title: 'List the command palette', schema: obj({ query: str(120) }), summary: (a) => `list the commands of the palette${a.query ? ' matching "' + a.query + '"' : ''}` },
  palette_run: { page: '', risk: 'write', title: 'Run a command palette entry', schema: obj({ label: str(200, { minLength: 1 }) }, ['label']), summary: (a) => `run the palette command "${a.label}"` },
  ui_tree: { page: '', risk: 'read', title: 'Read the page as an accessible tree', schema: obj({ scope: str(200), max: int(1, 400) }), summary: () => 'read the current page as an accessible tree' },
  ui_click: { page: '', risk: 'write', title: 'Click an element', schema: obj({ ref: str(40, { minLength: 1 }) }, ['ref']), summary: (a) => `click element ${a.ref}` },
  ui_type: { page: '', risk: 'write', title: 'Type into a field', schema: obj({ ref: str(40, { minLength: 1 }), text: str(20000), submit: { type: 'boolean' } }, ['ref', 'text']), summary: (a) => `type into element ${a.ref}` },
  ui_select: { page: '', risk: 'write', title: 'Choose an option in a list or toggle a box', schema: obj({ ref: str(40, { minLength: 1 }), value: str(500) }, ['ref']), summary: (a) => `choose in element ${a.ref}` },
  ui_scroll: { page: '', risk: 'nav', title: 'Scroll an element or the page', schema: obj({ ref: str(40), dy: int(-100000, 100000) }), summary: () => 'scroll the page' },
  ui_key: { page: '', risk: 'write', title: 'Press a key in the window', schema: obj({ key: str(30, { minLength: 1, pattern: '^[A-Za-z0-9+ _-]{1,30}$' }), ref: str(40) }, ['key']), summary: (a) => `press ${a.key}` },
  settings_set: { page: 'settings', risk: 'danger', title: 'Change a setting', schema: obj({ key: { type: 'string', enum: ['appControl'] }, value: { type: 'boolean' } }, ['key', 'value']), summary: (a) => `change the setting ${a.key} to ${a.value}` },
};

/** Registers one more action (a page that loads later, such as the API client). Names are lower_snake_case and cannot be replaced. */
function addAction(name, def) {
  if (!/^[a-z][a-z0-9_]{1,40}$/.test(name) || ACTIONS[name]) throw new Error('bad or duplicate action name');
  if (!def || !def.schema || !(RISKS.includes(def.risk) || typeof def.risk === 'function') || typeof def.summary !== 'function') throw new Error('incomplete action');
  ACTIONS[name] = def;
}

// -- a small JSON-schema checker: string, integer, boolean, object, enum, length, range, pattern, required, no extra keys --
function check(schema, value, where) {
  if (schema.type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) bad(`${where} must be an object`);
    const out = {};
    for (const k of Object.keys(value)) if (!Object.prototype.hasOwnProperty.call(schema.properties, k)) bad(`${where}: unknown field ${String(k).slice(0, 30)}`);
    for (const k of schema.required) if (value[k] === undefined || value[k] === null) bad(`${where}: ${k} is required`);
    for (const [k, sub] of Object.entries(schema.properties)) if (value[k] !== undefined && value[k] !== null) out[k] = check(sub, value[k], k);
    return out;
  }
  if (schema.type === 'string') {
    if (typeof value !== 'string') bad(`${where} must be text`);
    if (CONTROL.test(value)) bad(`${where} has control characters`);
    if (value.length > schema.maxLength) bad(`${where} is too long (max ${schema.maxLength})`);
    if (schema.minLength && !value.trim().length) bad(`${where} is empty`);
    if (schema.enum && !schema.enum.includes(value)) bad(`${where} must be one of: ${schema.enum.join(', ')}`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) bad(`${where} has a form that is not allowed`);
    return value;
  }
  if (schema.type === 'integer') {
    if (!Number.isInteger(value) || value < schema.minimum || value > schema.maximum) bad(`${where} must be a whole number from ${schema.minimum} to ${schema.maximum}`);
    return value;
  }
  if (schema.type === 'boolean') { if (typeof value !== 'boolean') bad(`${where} must be true or false`); return value; }
  return bad(`${where}: unsupported schema`);
}

function def(name) {
  if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(ACTIONS, name)) bad('unknown action');
  return ACTIONS[name];
}
function validate(name, args) {
  const d = def(name);
  return check(d.schema, args === undefined ? {} : args, 'arguments');
}
/** Risk of a validated call: nav, read, write or danger. */
function riskOf(name, args) {
  const d = def(name);
  const r = typeof d.risk === 'function' ? d.risk(args) : d.risk;
  return RISKS.includes(r) ? r : 'danger';
}
const summaryOf = (name, args) => String(def(name).summary(args)).slice(0, 300);
const pageOf = (name) => def(name).page;

/**
 * May this call run now? { allow: true } or { allow: false, code, reason, needsApproval? }.
 * enabled: the "Let Jade control the app" setting for this project; stopped: the user pressed Stop; approved: the engine asked the user
 * (or its own mode, auto or yolo, covers it). Plan mode never runs anything that changes something, approved or not.
 */
function decide({ risk, mode, approved, enabled, stopped }) {
  if (!enabled) return { allow: false, code: 'disabled', reason: 'The user turned off "Let Jade control the app" for this project.' };
  if (stopped) return { allow: false, code: 'stopped', reason: 'The user pressed Stop and took back control. Ask them before using the app again.' };
  if (!RISKS.includes(risk)) return { allow: false, code: 'risk', reason: 'Unknown risk level.' };
  if (risk === 'nav' || risk === 'read') return { allow: true };
  if (mode === 'plan') return { allow: false, code: 'plan', reason: 'Plan mode is read-only: this action changes something.' };
  if (mode === 'yolo' && risk === 'write') return { allow: true }; // the user chose to run without asking; danger (destructive SQL, settings) still asks
  if (approved !== true) return { allow: false, code: 'approval', needsApproval: true, reason: 'This action needs the user\'s approval.' };
  return { allow: true };
}

/** "Let Jade control the app": on by default; a per-project entry wins over the global value. */
function isEnabled(settings, root) {
  const s = settings || {};
  const per = s.appControlProjects && typeof s.appControlProjects === 'object' && root ? s.appControlProjects[root] : undefined;
  if (typeof per === 'boolean') return per;
  return s.appControl !== false;
}

/** Secrets never leave: keys that look like a secret are replaced, strings pass through the redactor, the whole is capped. */
function scrubKeys(value, depth = 0) {
  if (depth > 12) return null;
  if (Array.isArray(value)) return value.slice(0, 200).map((v) => scrubKeys(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) ? '[REDACTED]' : scrubKeys(v, depth + 1);
    return out;
  }
  return value;
}
function safeResult(value) {
  const clean = scrub(scrubKeys(value === undefined ? null : value));
  let text = JSON.stringify(clean);
  if (text && text.length > MAX_RESULT) return { truncated: true, text: text.slice(0, MAX_RESULT) };
  return clean === undefined ? null : clean;
}

/** One-line description of a result for the audit log and the chat card. */
function brief(value) {
  const t = typeof value === 'string' ? value : JSON.stringify(value === undefined ? null : value);
  return String(t || '').replace(/\s+/g, ' ').slice(0, 200);
}

/** The catalog the engine shows the model: name, title, risk (the highest it can reach) and the argument schema. */
function catalog() {
  return Object.entries(ACTIONS).map(([name, d]) => ({ name, title: d.title, page: d.page, risk: typeof d.risk === 'function' ? 'read|write|danger' : d.risk, schema: d.schema }));
}

/** Stop button state: while stopped every call is refused; in-flight waiters are cancelled. */
function createStopper() {
  let stopped = false;
  const waiters = new Set();
  return {
    isStopped: () => stopped,
    stop() { stopped = true; for (const fn of Array.from(waiters)) { try { fn(new Error('The user pressed Stop.')); } catch { /* ignore */ } } waiters.clear(); },
    resume() { stopped = false; },
    /** Runs a promise; rejects at once when Stop is pressed. */
    guard(promise) {
      return new Promise((resolve, reject) => {
        if (stopped) { reject(new Error('The user pressed Stop.')); return; }
        waiters.add(reject);
        Promise.resolve(promise).then((v) => { waiters.delete(reject); resolve(v); }, (e) => { waiters.delete(reject); reject(e); });
      });
    },
  };
}

/** Audit log: one JSON line per action, newest last, trimmed to the last AUDIT_KEEP lines. Args and results are scrubbed first. */
function createAudit(file, now = Date.now) {
  const read = () => {
    try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; }
  };
  return {
    file,
    add(entry) {
      const row = { t: new Date(now()).toISOString(), ...entry };
      row.args = brief(scrub(scrubKeys(row.args || {}))).slice(0, 400);
      if (row.result !== undefined) row.result = brief(scrub(scrubKeys(row.result))).slice(0, 200);
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, JSON.stringify(row) + '\n', { mode: 0o600 });
        const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
        if (lines.length > AUDIT_TRIM_AT) fs.writeFileSync(file, lines.slice(-AUDIT_KEEP).join('\n') + '\n', { mode: 0o600 });
      } catch { /* the log is best effort: an action never fails because of it */ }
      return row;
    },
    list(limit = 100) { return read().slice(-Math.max(1, Math.min(limit, AUDIT_KEEP))).reverse(); },
    clear() { try { fs.rmSync(file, { force: true }); } catch { /* gone */ } },
  };
}

/** The channel body sent by the engine: { action: 'appctl', op: 'list' | 'call', name?, args?, mode?, approved?, root? }. */
function channelBody(body) {
  const op = body.op === undefined ? 'call' : body.op;
  if (op !== 'list' && op !== 'call' && op !== 'preflight') bad('op must be list, call or preflight');
  const out = { action: 'appctl', op };
  if (body.root !== undefined && body.root !== null && body.root !== '') {
    if (typeof body.root !== 'string' || body.root.length > 1024 || CONTROL.test(body.root) || !path.isAbsolute(body.root)) bad('root must be an absolute path');
    out.root = body.root;
  }
  if (op === 'list') return out;
  out.name = (def(body.name), body.name);
  out.args = validate(body.name, body.args);
  out.mode = body.mode === undefined ? 'ask' : body.mode;
  if (!MODES.includes(out.mode)) bad('mode must be plan, ask, auto or yolo');
  out.approved = body.approved === true;
  return out;
}

module.exports = { ACTIONS, RISKS, MODES, PAGES, PANEL_TABS, MAX_RESULT, addAction, validate, riskOf, summaryOf, pageOf, decide, isEnabled, safeResult, scrubKeys, brief, catalog, createStopper, createAudit, channelBody, sqlRisk };
