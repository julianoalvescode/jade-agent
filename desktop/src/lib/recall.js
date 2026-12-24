'use strict';
// Validators for the cross-session recall requests (global search, Summarize, rebuild, the setting). Same style as validate.js.
const { ValidationError } = require('./validate');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (m) => { throw new ValidationError(m); };
const BACKENDS = ['claude', 'codex', 'kiro', 'gemini', 'opencode', 'copilot', 'aider', 'goose', 'amp', 'qwen', 'grok', 'custom', 'api'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SESSION = /^[0-9A-Za-z_-]{1,40}$/;
const MAX_SESSIONS = 8;

function text(v, name, max, optional) {
  if (v === undefined || v === null || v === '') { if (optional) return undefined; bad(`${name} is required`); }
  if (typeof v !== 'string' || v.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v)) bad(`${name} is not valid`);
  return v;
}

function date(v, name) {
  const s = text(v, name, 10, true);
  if (s !== undefined && (!DATE.test(s) || Number.isNaN(Date.parse(s)))) bad(`${name} must be YYYY-MM-DD`);
  return s;
}

function recallSearch(p) {
  if (!isObj(p)) bad('payload must be an object');
  const query = text(p.query, 'query', 300);
  if (!query.trim()) bad('query is empty');
  const out = { query };
  if (p.limit !== undefined) {
    if (!Number.isInteger(p.limit) || p.limit < 1 || p.limit > 50) bad('limit must be 1 to 50');
    out.limit = p.limit;
  }
  const project = text(p.project, 'project', 100, true);
  if (project) out.project = project;
  if (p.backend !== undefined && p.backend !== '') { if (!BACKENDS.includes(p.backend)) bad('backend is not allowed'); out.backend = p.backend; }
  const since = date(p.since, 'since');
  const until = date(p.until, 'until');
  if (since) out.since = since;
  if (until) out.until = until;
  if (since && until && since > until) bad('since is after until');
  return out;
}

function recallSummary(p) {
  if (!isObj(p)) bad('payload must be an object');
  const ids = Array.isArray(p.sessionIds) ? p.sessionIds : [p.sessionId];
  if (ids.length < 1 || ids.length > MAX_SESSIONS) bad(`send 1 to ${MAX_SESSIONS} sessions`);
  ids.forEach((id) => { if (typeof id !== 'string' || !SESSION.test(id)) bad('a session id has a bad format'); });
  const out = { hits: ids.map((session_id) => ({ session_id })) };
  const query = text(p.query, 'query', 300, true);
  if (query) out.query = query;
  return out;
}

function recallEnabled(p) {
  if (!isObj(p) || typeof p.enabled !== 'boolean') bad('enabled must be true or false');
  return { enabled: p.enabled };
}

module.exports = { recallSearch, recallSummary, recallEnabled, MAX_SESSIONS };