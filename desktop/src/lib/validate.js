'use strict';
// Every payload that comes from the renderer is validated here before it reaches the engine or the OS.
const path = require('node:path');
const { parsePreviewInput, checkCommand } = require('./verify');
const BACKENDS = ['claude', 'codex', 'kiro', 'gemini', 'opencode', 'copilot', 'aider', 'goose', 'amp', 'qwen', 'grok', 'custom', 'api']; // the bridge CLIs + the API key path
const ACCESS = ['read', 'edit', 'yolo'];
const AGENT_MODES = ['single', 'parallel'];
const MAX_TEXT = 200000;

class ValidationError extends Error {}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (m) => { throw new ValidationError(m); };

function str(v, name, { min = 0, max = 1024, optional = false } = {}) {
  if (v === undefined || v === null) { if (optional) return undefined; bad(`${name} is required`); }
  if (typeof v !== 'string') bad(`${name} must be a string`);
  if (v.length < min || v.length > max) bad(`${name} has a bad length`);
  if (/[\u0000]/.test(v)) bad(`${name} has a NUL character`);
  return v;
}

function folder(v, name, optional = false) {
  const s = str(v, name, { min: 1, max: 1024, optional });
  if (s !== undefined && /[\u0001-\u001f]/.test(s)) bad(`${name} has control characters`);
  return s;
}

function oneOf(v, list, name, optional = false) {
  if (v === undefined || v === null) { if (optional) return undefined; bad(`${name} is required`); }
  if (!list.includes(v)) bad(`${name} is not allowed`);
  return v;
}

// Parallel agents: how many sub-agents may run at once (2..4).
function agentsMax(v) {
  if (!Number.isInteger(v) || v < 2 || v > 4) bad('agentsMax must be 2, 3 or 4');
  return v;
}

function startSession(p) {
  if (!isObj(p)) bad('payload must be an object');
  const access = oneOf(p.access ?? 'read', ACCESS, 'access');
  if (access === 'yolo' && p.yoloConfirmed !== true) bad('yolo needs an explicit confirmation');
  const out = { root: folder(p.root, 'root'), access, memory: p.memory !== false };
  const backend = oneOf(p.backend ?? undefined, BACKENDS, 'backend', true);
  if (backend) out.backend = backend;
  const account = str(p.account, 'account', { max: 40, optional: true });
  if (account) { if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/.test(account)) bad('account has a bad format'); out.account = account; }
  const model = str(p.model, 'model', { max: 100, optional: true });
  if (model) out.model = model;
  const am = oneOf(p.agentsMode ?? undefined, AGENT_MODES, 'agentsMode', true);
  if (am) { out.agents_mode = am; out.agents_max = agentsMax(p.agentsMax ?? 3); }
  const title = str(p.title, 'title', { max: 200, optional: true });
  if (title) out.title = title;
  if (p.resume !== undefined && p.resume !== null) {
    out.resume = str(p.resume, 'resume', { min: 1, max: 40 });
    if (!/^[0-9A-Za-z_-]+$/.test(out.resume)) bad('resume has a bad format');
  }
  return out;
}

function send(p) {
  if (!isObj(p)) bad('payload must be an object');
  const text = str(p.text, 'text', { min: 1, max: MAX_TEXT });
  if (!text.trim()) bad('text is empty');
  return { text, team: p.team === true };
}

function approve(p) {
  if (!isObj(p)) bad('payload must be an object');
  if (!Number.isInteger(p.approvalId) || p.approvalId < 1) bad('approvalId must be a positive integer');
  return { approval_id: p.approvalId, answer: str(p.answer, 'answer', { max: 2000 }) };
}

function backend(p) {
  if (!isObj(p)) bad('payload must be an object');
  return { backend: oneOf(p.backend, BACKENDS, 'backend') };
}

function remember(p) {
  if (!isObj(p)) bad('payload must be an object');
  return { backend: oneOf(p.backend, [...BACKENDS, 'auto'], 'backend') };
}

function access(p) {
  if (!isObj(p)) bad('payload must be an object');
  const a = oneOf(p.access, ACCESS, 'access');
  if (a === 'yolo' && p.yoloConfirmed !== true) bad('yolo needs an explicit confirmation');
  return { access: a };
}

function setAgents(p) {
  if (!isObj(p)) bad('payload must be an object');
  return { mode: oneOf(p.mode, AGENT_MODES, 'mode'), max: agentsMax(p.max ?? 3) };
}

function cancelAgent(p) {
  if (!isObj(p)) bad('payload must be an object');
  const id = str(p.agentId, 'agentId', { min: 2, max: 4 });
  if (!/^a[0-9]{1,3}$/.test(id)) bad('agentId has a bad format');
  return { agent_id: id };
}

// Review: line comments (sent as one message), per-file accept or reject, merge or discard of a sub-agent worktree.
function reviewFile(p) {
  if (!isObj(p)) bad('payload must be an object');
  return { file: relPath(p.file, 'file') };
}
function reviewComments(p) {
  if (!isObj(p) || !Array.isArray(p.comments)) bad('comments must be a list');
  if (p.comments.length < 1 || p.comments.length > 50) bad('send 1 to 50 comments');
  return {
    comments: p.comments.map((c) => {
      if (!isObj(c)) bad('each comment must be an object');
      if (!Number.isInteger(c.line) || c.line < 1 || c.line > 10000000) bad('line must be a positive integer');
      const text = str(c.text, 'text', { min: 1, max: 2000 });
      if (!text.trim()) bad('text is empty');
      return { file: relPath(c.file, 'file'), line: c.line, text };
    }),
  };
}
function agentRef(p) { return cancelAgent(p); }
function rootOnly(p) {
  if (p === undefined || p === null) return {};
  if (!isObj(p)) bad('payload must be an object');
  const root = folder(p.root, 'root', true);
  return root ? { root } : {};
}

function history(p) {
  if (p === undefined || p === null) return {};
  if (!isObj(p)) bad('payload must be an object');
  if (p.sessionId === undefined || p.sessionId === null) return {};
  const id = str(p.sessionId, 'sessionId', { min: 1, max: 40 });
  if (!/^[0-9A-Za-z_-]+$/.test(id)) bad('sessionId has a bad format');
  return { session_id: id };
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;
function imagePath(p) {
  if (!isObj(p)) bad('payload must be an object');
  const path = folder(p.path, 'path');
  if (!IMAGE_EXT.test(path)) bad('path is not an image');
  return path;
}
function sessionId(p) {
  if (!isObj(p)) bad('payload must be an object');
  const id = str(p.sessionId, 'sessionId', { min: 1, max: 40 });
  if (!/^[0-9A-Za-z_-]+$/.test(id)) bad('sessionId has a bad format');
  return id;
}
function renameSession(p) {
  if (!isObj(p)) bad('payload must be an object');
  const title = str(p.title, 'title', { min: 1, max: 200 });
  if (/[\u0000-\u001f]/.test(title) || !title.trim()) bad('title has bad characters');
  return { session_id: sessionId(p), title: title.trim() };
}
function deleteSession(p) { return { session_id: sessionId(p) }; }
function pinSession(p) {
  if (!isObj(p) || typeof p.pinned !== 'boolean') bad('pinned must be true or false');
  return { session_id: sessionId(p), pinned: p.pinned };
}
// A desktop notification: plain text only, short, no markup.
function notify(p) {
  if (!isObj(p)) bad('payload must be an object');
  const clean = (v, name, max) => str(v, name, { min: 1, max }).replace(/[\u0000-\u001f]/g, ' ').trim();
  return { title: clean(p.title, 'title', 80), body: clean(p.body, 'body', 200) };
}

// Side panel: a relative path inside the project (never absolute, never `..`), a tree depth, and an optional file to diff.
function relPath(v, name, optional = false) {
  const s = str(v, name, { min: 1, max: 1024, optional });
  if (s === undefined) return undefined;
  if (/[\u0001-\u001f]/.test(s)) bad(`${name} has control characters`);
  if (/^([\\/]|[A-Za-z]:)/.test(s)) bad(`${name} must be relative`);
  if (s.split(/[\\/]/).includes('..')) bad(`${name} must stay inside the project`);
  return s;
}

function changes(p) {
  if (p === undefined || p === null) return {};
  if (!isObj(p)) bad('payload must be an object');
  const file = relPath(p.file, 'file', true);
  return file ? { file } : {};
}

function ls(p) {
  if (p === undefined || p === null) return { depth: 1 };
  if (!isObj(p)) bad('payload must be an object');
  const depth = p.depth === undefined ? 1 : p.depth;
  if (depth !== 1 && depth !== 2) bad('depth must be 1 or 2');
  return { depth };
}

function showFolder(p) {
  if (p === undefined || p === null) return {};
  if (!isObj(p)) bad('payload must be an object');
  const file = relPath(p.file, 'file', true);
  return file ? { file } : {};
}

const SETTINGS_KEYS = { pythonPath: (v) => str(v, 'pythonPath', { max: 1024 }), lastRoot: (v) => folder(v, 'lastRoot') };
function settings(p) {
  if (!isObj(p)) bad('payload must be an object');
  const out = {};
  for (const [k, v] of Object.entries(p)) {
    if (!Object.prototype.hasOwnProperty.call(SETTINGS_KEYS, k)) bad(`unknown setting: ${k.slice(0, 30)}`);
    out[k] = SETTINGS_KEYS[k](v);
  }
  return out;
}

// -- pages: memory, skills and UI preferences ----------------------------------------
const MEMORY_KINDS = ['project', 'decision', 'lesson', 'glossary', 'question', 'flow', 'handoff', 'example'];
const UI_SETTINGS = {
  fontSize: (v) => oneOf(v, ['s', 'm', 'l'], 'fontSize'),
  density: (v) => oneOf(v, ['compact', 'comfortable'], 'density'),
  reduceMotion: (v) => { if (typeof v !== 'boolean') bad('reduceMotion must be true or false'); return v; },
  rememberChoice: (v) => { if (typeof v !== 'boolean') bad('rememberChoice must be true or false'); return v; },
  agentsMode: (v) => oneOf(v, AGENT_MODES, 'agentsMode'),
  agentsMax: (v) => agentsMax(v),
  defaultAccess: (v) => oneOf(v, ['read', 'edit'], 'defaultAccess'), // yolo is never a default: it always needs the confirm modal
  // Connections: only the NAME of the environment variable that holds the Azure DevOps token is stored, never the token
  adoPatEnv: (v) => envName(v, 'adoPatEnv'),
  adoOrg: (v) => plainLine(v, 'adoOrg', 200),
  adoProject: (v) => plainLine(v, 'adoProject', 100),
  autoReview: (v) => { if (typeof v !== 'boolean') bad('autoReview must be true or false'); return v; },
  recallPast: (v) => { if (typeof v !== 'boolean') bad('recallPast must be true or false'); return v; },
  // "Let Jade control the app" (app control, docs/adr/0004-app-control.md): on by default; appControlProjects is a per-project override
  appControl: (v) => { if (typeof v !== 'boolean') bad('appControl must be true or false'); return v; },
  appControlProjects: (v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) bad('appControlProjects must be an object');
    const keys = Object.keys(v);
    if (keys.length > 200) bad('appControlProjects has too many entries');
    const out = {};
    for (const k of keys) {
      if (typeof k !== 'string' || k.length > 1024 || /[\u0000-\u001f]/.test(k) || !(path.isAbsolute(k))) bad('appControlProjects keys must be absolute paths');
      if (typeof v[k] !== 'boolean') bad('appControlProjects values must be true or false');
      out[k] = v[k];
    }
    return out;
  },
};

function memoryList(p) {
  if (p === undefined || p === null) return {};
  if (!isObj(p)) bad('payload must be an object');
  const out = rootOnly({ root: p.root });
  const kind = oneOf(p.kind || undefined, MEMORY_KINDS, 'kind', true);
  if (kind) out.kind = kind;
  if (p.all === true) out.all = true;
  return out;
}

function memorySearch(p) {
  if (!isObj(p)) bad('payload must be an object');
  const out = memoryList({ root: p.root, kind: p.kind });
  out.query = str(p.query, 'query', { min: 1, max: 300 });
  if (!out.query.trim()) bad('query is empty');
  return out;
}

function skillRead(p) {
  if (!isObj(p)) bad('payload must be an object');
  const name = str(p.name, 'name', { min: 1, max: 64 });
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) bad('name has a bad format');
  return { ...rootOnly({ root: p.root }), name };
}

function uiSettings(p) {
  if (!isObj(p)) bad('payload must be an object');
  const out = {};
  for (const [k, val] of Object.entries(p)) {
    if (!Object.prototype.hasOwnProperty.call(UI_SETTINGS, k)) bad(`unknown setting: ${k.slice(0, 30)}`);
    out[k] = UI_SETTINGS[k](val);
  }
  return out;
}

// -- run control: rewind to a checkpoint, steer a running turn, ask a side question ---------------
const REWIND_MODES = ['code', 'conversation', 'both'];
function rewind(p) {
  if (!isObj(p)) bad('payload must be an object');
  if (!Number.isInteger(p.checkpoint) || p.checkpoint < 1 || p.checkpoint > 100000) bad('checkpoint must be a positive integer');
  const out = { checkpoint: p.checkpoint, mode: oneOf(p.mode ?? 'both', REWIND_MODES, 'mode') };
  if (p.dryRun === true) out.dry_run = true;
  return out;
}
function textOnly(p) {
  if (!isObj(p)) bad('payload must be an object');
  const text = str(p.text, 'text', { min: 1, max: MAX_TEXT });
  if (!text.trim()) bad('text is empty');
  return { text };
}

// -- verify: preview pane and terminal pane ------------------------------------------
function previewOpen(p) {
  if (!isObj(p)) bad('payload must be an object');
  const url = parsePreviewInput(str(p.url, 'url', { min: 1, max: 2048 }));
  if (!url) bad('only http://localhost:<port>, http://127.0.0.1:<port> and http://[::1]:<port> can be previewed');
  return { url };
}
function previewBounds(p) {
  if (!isObj(p)) bad('payload must be an object');
  const n = (v, name) => { if (!Number.isFinite(v) || v < 0 || v > 20000) bad(`${name} is out of range`); return Math.round(v); };
  if (typeof p.visible !== 'boolean') bad('visible must be true or false');
  return { visible: p.visible, x: n(p.x ?? 0, 'x'), y: n(p.y ?? 0, 'y'), width: n(p.width ?? 0, 'width'), height: n(p.height ?? 0, 'height') };
}
function previewNav(p) {
  if (!isObj(p)) bad('payload must be an object');
  return { action: oneOf(p.action, ['back', 'forward', 'reload', 'stop'], 'action') };
}
function runCommand(p) {
  if (!isObj(p)) bad('payload must be an object');
  if (typeof p.command !== 'string') bad('command must be a string');
  const r = checkCommand(p.command);
  if (!r.ok) bad(r.error);
  return { command: r.command };
}

// -- connections: GitHub (gh) and Azure DevOps ---------------------------------------------
function envName(v, name) {
  const s = str(v, name, { max: 64 });
  if (s !== '' && !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(s)) bad(`${name} must be an environment variable name`);
  return s;
}
function plainLine(v, name, max) {
  const s = str(v, name, { max });
  if (/[\u0001-\u001f]/.test(s)) bad(`${name} has control characters`);
  return s.trim();
}
const BRANCH_RE = /^[A-Za-z0-9._/@+-]{1,200}$/;
function branchName(v, name) {
  const s = str(v, name, { min: 1, max: 200 });
  if (!BRANCH_RE.test(s) || s.startsWith('-')) bad(`${name} is not a valid branch name`);
  return s;
}
/** `gh_pr_create`: one-line title, body text, draft flag and an optional base branch. Creating the PR is always user-initiated. */
function ghPrCreate(p) {
  if (!isObj(p)) bad('payload must be an object');
  const title = str(p.title, 'title', { min: 1, max: 256 });
  if (/[\u0000-\u001f]/.test(title) || !title.trim()) bad('title must be one line of text');
  const body = str(p.body ?? '', 'body', { max: 20000 });
  if (p.draft !== undefined && typeof p.draft !== 'boolean') bad('draft must be true or false');
  const out = { ...rootOnly({ root: p.root }), title: title.trim(), body, draft: p.draft === true };
  if (p.base !== undefined && p.base !== null && p.base !== '') out.base = branchName(p.base, 'base');
  return out;
}
function adoWorkItem(p) {
  if (!isObj(p)) bad('payload must be an object');
  const n = typeof p.id === 'string' && /^#?[0-9]{1,10}$/.test(p.id.trim()) ? Number(p.id.trim().replace('#', '')) : p.id;
  if (!Number.isInteger(n) || n < 1 || n > 2000000000) bad('id must be a work item number');
  return { work_item_id: n };
}
function adoPrStatus(p) {
  if (p === undefined || p === null) return {};
  if (!isObj(p)) bad('payload must be an object');
  const out = rootOnly({ root: p.root });
  if (p.repo !== undefined && p.repo !== null && p.repo !== '') out.repo = plainLine(p.repo, 'repo', 200);
  if (p.branch !== undefined && p.branch !== null && p.branch !== '') out.branch = branchName(p.branch, 'branch');
  return out;
}

// -- compare, auto-review, scheduled tasks -------------------------------------------------
const COMPARE_BACKENDS = ['claude', 'codex', 'kiro', 'api'];
function compare(p) {
  if (!isObj(p)) bad('payload must be an object');
  const text = str(p.text, 'text', { min: 1, max: MAX_TEXT });
  if (!text.trim()) bad('text is empty');
  if (!Array.isArray(p.targets) || p.targets.length < 2 || p.targets.length > 3) bad('targets must be 2 or 3 entries');
  const targets = p.targets.map((t) => {
    if (!isObj(t)) bad('each target must be an object');
    const out = { backend: oneOf(t.backend, COMPARE_BACKENDS, 'backend') };
    const model = str(t.model, 'model', { max: 100, optional: true });
    if (model && model.trim()) {
      if (/[\u0001-\u001f]/.test(model)) bad('model has control characters');
      out.model = model.trim();
    }
    return out;
  });
  return { text, targets };
}

function autoReview(p) {
  if (!isObj(p) || typeof p.enabled !== 'boolean') bad('enabled must be true or false');
  return { enabled: p.enabled };
}

const SCHEDULE_BACKENDS = ['claude', 'codex', 'kiro', 'api'];
const SCHEDULE_ACCESS = ['read', 'edit']; // yolo is never allowed in an unattended run
const SCHEDULE_DELIVER = ['desktop', 'telegram', 'slack', 'discord', 'teams']; // where the result goes (src/gateway.js)
const MAX_SCHEDULES = 20;
const SCHEDULE_ID = /^[0-9a-f-]{8,40}$/;
function scheduleId(p) {
  if (!isObj(p)) bad('payload must be an object');
  const id = str(p.id, 'id', { min: 8, max: 40 });
  if (!SCHEDULE_ID.test(id)) bad('id has a bad format');
  return { id };
}
function schedule(p) {
  if (!isObj(p)) bad('payload must be an object');
  const title = str(p.title, 'title', { min: 1, max: 80 });
  if (/[\u0000-\u001f]/.test(title) || !title.trim()) bad('title has bad characters');
  const prompt = str(p.prompt, 'prompt', { min: 1, max: 20000 });
  if (!prompt.trim()) bad('prompt is empty');
  const out = {
    title: title.trim(), prompt, root: folder(p.root, 'root'),
    backend: oneOf(p.backend, SCHEDULE_BACKENDS, 'backend'), access: oneOf(p.access ?? 'read', SCHEDULE_ACCESS, 'access'),
    deliver: oneOf(p.deliver ?? 'desktop', SCHEDULE_DELIVER, 'deliver'),
    mode: oneOf(p.mode, ['days', 'hours'], 'mode'), enabled: p.enabled !== false,
  };
  if (out.mode === 'days') {
    if (!Array.isArray(p.days) || !p.days.length || p.days.length > 7 || !p.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) bad('days must list weekdays 0 to 6');
    out.days = [...new Set(p.days)].sort((a, b) => a - b);
    out.time = str(p.time, 'time', { min: 5, max: 5 });
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(out.time)) bad('time must look like 09:30');
  } else {
    if (!Number.isInteger(p.everyHours) || p.everyHours < 1 || p.everyHours > 168) bad('everyHours must be a whole number from 1 to 168');
    out.everyHours = p.everyHours;
  }
  if (p.id !== undefined && p.id !== null) out.id = scheduleId({ id: p.id }).id;
  return out;
}


// -- MCP servers ---------------------------------------------------------------------
const MCP = require('./mcp');
const MAX_VALUE = 4000;

function mcpId(p) {
  if (!isObj(p)) bad('payload must be an object');
  const id = str(p.id, 'id', { min: 1, max: 48 });
  if (!MCP.ID_RE.test(id)) bad('id has characters that are not allowed');
  return { id };
}

function mcpValues(v, name) {
  if (v === undefined || v === null) return {};
  if (!isObj(v)) bad(`${name} must be an object`);
  const keys = Object.keys(v);
  if (keys.length > 64) bad(`${name} has too many entries`);
  const out = {};
  for (const k of keys) {
    if (!MCP.ENV_RE.test(k)) bad(`${name} has a bad name`);
    out[k] = str(v[k], `${name}.${k}`, { max: MAX_VALUE });
  }
  return out;
}

function mcpSave(p) {
  const { id } = mcpId(p);
  const clear = p.clear === undefined ? [] : p.clear;
  if (!Array.isArray(clear) || clear.length > 64 || !clear.every((n) => typeof n === 'string' && MCP.ENV_RE.test(n))) bad('clear must be a list of setting names');
  return { id, enabled: p.enabled === true, values: mcpValues(p.values, 'values'), clear };
}

const mcpCommandText = (v, name) => { const s = str(v, name, { min: 1, max: 300 }).trim(); if (!s || /[\u0001-\u001f]/.test(s)) bad(`${name} is empty or has control characters`); return s; };

/** A custom server from the form: stdio (command, args, env rows) or http (url, header rows). */
function mcpCustom(p) {
  if (!isObj(p)) bad('payload must be an object');
  const name = str(p.name, 'name', { min: 1, max: 80 }).trim();
  if (!name) bad('name is empty');
  const transport = oneOf(p.transport, ['stdio', 'http'], 'transport');
  let id = p.id === undefined || p.id === null ? undefined : mcpId({ id: p.id }).id;
  if (id && !id.startsWith('custom-')) bad('a custom server id starts with custom-');
  if (!id) {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
    if (!slug) bad('name needs letters or digits');
    id = 'custom-' + slug;
  }
  const rowsIn = p.rows === undefined ? [] : p.rows;
  if (!Array.isArray(rowsIn) || rowsIn.length > 24) bad('rows must be a list of at most 24');
  const seen = new Set();
  const rows = rowsIn.map((r) => {
    if (!isObj(r)) bad('a row must be an object');
    const key = str(r.key, 'row name', { min: 1, max: 64 });
    if (!(transport === 'stdio' ? MCP.ENV_RE : MCP.HEADER_RE).test(key)) bad(transport === 'stdio' ? 'an environment variable name uses letters, digits and _' : 'a header name uses letters, digits and -');
    if (seen.has(key.toLowerCase())) bad(`${key} is listed twice`);
    seen.add(key.toLowerCase());
    return { key, secret: r.secret === true, value: str(r.value ?? '', 'row value', { max: MAX_VALUE }) };
  });
  const out = { id, name, transport, rows, enabled: p.enabled === true };
  if (transport === 'stdio') {
    out.command = mcpCommandText(p.command, 'command');
    const args = p.args === undefined ? [] : p.args;
    if (!Array.isArray(args) || args.length > 40 || !args.every((a) => typeof a === 'string' && a.length <= 500 && !/[\u0000]/.test(a))) bad('args must be a list of at most 40 short strings');
    out.args = args;
  } else {
    const url = str(p.url, 'url', { min: 1, max: 500 }).trim();
    let u;
    try { u = new URL(url); } catch { bad('url is not a valid address'); }
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))) bad('url must be https (http is only allowed for localhost)');
    if (u.username || u.password) bad('url must not contain a user name or password; use a header');
    out.url = url;
  }
  return out;
}

function mcpTest(p) {
  const { id } = mcpId(p);
  return { id, values: mcpValues(p.values, 'values') };
}

function mcpTargets(t, name) {
  if (!isObj(t)) bad(`${name} must be an object`);
  const out = {};
  for (const k of Object.keys(t)) if (!MCP.TARGETS.includes(k)) bad(`${name} has an unknown tool`);
  for (const k of MCP.TARGETS) out[k] = t[k] === true;
  return out;
}

function mcpPlan(p) {
  if (!isObj(p)) bad('payload must be an object');
  return { targets: mcpTargets(p.targets, 'targets'), refs: p.refs === true };
}

function mcpApply(p) {
  const out = mcpPlan(p);
  if (p.confirm !== true) bad('apply needs an explicit confirmation');
  return out;
}
// -- Jira, Figma, Datadog (Connections page) ---------------------------------------------
const CONN = require('./connectors');
const oneLine = (v, name, max) => { const s = str(v, name, { max }); if (/[\u0001-\u001f\u007f]/.test(s)) bad(`${name} has control characters`); return s.trim(); };

function connectTool(p) {
  if (!isObj(p) || !CONN.isTool(p.tool)) bad('tool is not allowed');
  return p.tool;
}
function connectSave(p) {
  const tool = connectTool(p);
  const clear = p.clear === undefined ? [] : p.clear;
  if (!Array.isArray(clear) || clear.length > 8 || !clear.every((n) => typeof n === 'string' && MCP.ENV_RE.test(n))) bad('clear must be a list of setting names');
  return { tool, values: mcpValues(p.values, 'values'), clear };
}
function jiraIssue(p) {
  if (!isObj(p)) bad('payload must be an object');
  const key = oneLine(p.key, 'key', 40).toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,19}-[0-9]{1,9}$/.test(key)) bad('key looks like ABC-123');
  return { key };
}
function figmaFile(p) {
  if (!isObj(p)) bad('payload must be an object');
  const out = { file: oneLine(p.file, 'file', 600) };
  if (!out.file) bad('file is required');
  if (p.node !== undefined && p.node !== null && p.node !== '') {
    out.node = oneLine(p.node, 'node', 40);
    if (!/^[0-9]{1,10}[:-][0-9]{1,10}$/.test(out.node)) bad('node looks like 12:34');
  }
  return out;
}
function datadogLogs(p) {
  if (p === undefined || p === null) return {};
  if (!isObj(p)) bad('payload must be an object');
  const out = {};
  if (p.query !== undefined && p.query !== null && p.query !== '') out.query = oneLine(p.query, 'query', 500);
  if (p.from !== undefined && p.from !== null && p.from !== '') {
    out.from = oneLine(p.from, 'from', 20);
    const m = /^now-([0-9]{1,2})m$/.exec(out.from);
    if (!m || Number(m[1]) < 1 || Number(m[1]) > 15) bad('from is now-1m up to now-15m');
  }
  return out;
}
module.exports = { connectTool, connectSave, jiraIssue, figmaFile, datadogLogs, mcpId, mcpSave, mcpCustom, mcpTest, mcpPlan, mcpApply, ValidationError, reviewFile, reviewComments, agentRef, startSession, send, approve, backend, remember, access, rootOnly, history, renameSession, deleteSession, pinSession, notify, settings, imagePath, changes, ls, showFolder, memoryList, memorySearch, skillRead, uiSettings, setAgents, cancelAgent, UI_SETTINGS, AGENT_MODES, BACKENDS, ACCESS, rewind, textOnly, REWIND_MODES, previewOpen, previewBounds, previewNav, runCommand, ghPrCreate, adoWorkItem, adoPrStatus, compare, autoReview, schedule, scheduleId, MAX_SCHEDULES };
