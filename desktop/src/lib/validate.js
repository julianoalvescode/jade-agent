'use strict';
// Every payload that comes from the renderer is validated here before it reaches the engine or the OS.
const BACKENDS = ['claude', 'codex', 'kiro', 'api'];
const ACCESS = ['read', 'edit', 'yolo'];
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

function startSession(p) {
  if (!isObj(p)) bad('payload must be an object');
  const access = oneOf(p.access ?? 'read', ACCESS, 'access');
  if (access === 'yolo' && p.yoloConfirmed !== true) bad('yolo needs an explicit confirmation');
  const out = { root: folder(p.root, 'root'), access, memory: p.memory !== false };
  const backend = oneOf(p.backend ?? undefined, BACKENDS, 'backend', true);
  if (backend) out.backend = backend;
  const model = str(p.model, 'model', { max: 100, optional: true });
  if (model) out.model = model;
  const title = str(p.title, 'title', { max: 200, optional: true });
  if (title) out.title = title;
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

module.exports = { ValidationError, startSession, send, approve, backend, remember, access, rootOnly, history, settings, changes, ls, showFolder, BACKENDS, ACCESS };
