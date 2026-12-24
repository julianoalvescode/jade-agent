'use strict';
// Payload validators for the learning loop (Skills > Learned, Memory > You, the "Save to memory?" card).
// Every payload that comes from the renderer is checked here before it reaches the engine (cli/jade_cli/serve_learn.py checks again).
const { ValidationError } = require('./validate');

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ID_RE = /^[0-9a-f]{12}$/;
const KINDS = ['decision', 'lesson', 'preference'];
const FIELDS = ['language', 'style', 'tools', 'notes'];
const SCOPES = ['project', 'user'];
const MAX_SKILL = 60000;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (m) => { throw new ValidationError(m); };

function text(v, name, max, { min = 0, optional = false } = {}) {
  if (v === undefined || v === null) { if (optional) return undefined; bad(`${name} is required`); }
  if (typeof v !== 'string') bad(`${name} must be a string`);
  if (v.length < min || v.length > max) bad(`${name} has a bad length`);
  if (/\u0000/.test(v)) bad(`${name} has a NUL character`);
  return v;
}

function root(p) {
  const r = text(p.root, 'root', 1024, { min: 1, optional: true });
  if (r !== undefined && /[\u0001-\u001f]/.test(r)) bad('root has control characters');
  return r === undefined ? {} : { root: r };
}

function payload(p) {
  if (p === undefined || p === null) return {};
  if (!isObj(p)) bad('payload must be an object');
  return p;
}

function scope(p) {
  const s = p.scope === undefined || p.scope === null ? 'project' : p.scope;
  if (!SCOPES.includes(s)) bad('scope must be project or user');
  return s;
}

function skillName(p) {
  const n = text(p.name, 'name', 64, { min: 1 });
  if (!NAME_RE.test(n) || n === 'candidates' || n === 'patches') bad('name has a bad format');
  return n;
}

const rootOnly = (p) => { p = payload(p); return root(p); };
const candidate = (p) => { p = payload(p); return { ...root(p), scope: scope(p), name: skillName(p) }; };
const candidateEdit = (p) => { const c = candidate(p); return { ...c, text: text(p.text, 'text', MAX_SKILL, { min: 1 }) }; };
const patchId = (p) => { p = payload(p); const id = text(p.id, 'id', 12, { min: 12 }); if (!ID_RE.test(id)) bad('id has a bad format'); return { ...root(p), id }; };

function memorySave(p) {
  p = payload(p);
  if (!KINDS.includes(p.kind)) bad('kind must be decision, lesson or preference');
  const out = { ...root(p), kind: p.kind, title: text(p.title, 'title', 200, { min: 1 }), body: text(p.body, 'body', 2000, { optional: true }) || '' };
  if (!out.title.trim()) bad('title is empty');
  if (p.field !== undefined && p.field !== null && p.field !== '') {
    if (!FIELDS.includes(p.field)) bad('field is not allowed');
    out.field = p.field;
    out.value = text(p.value, 'value', 200, { min: 1 });
  }
  return out;
}

function profile(p) {
  p = payload(p);
  const q = isObj(p.profile) ? p.profile : bad('profile must be an object');
  const list = (v, name, count, n) => {
    if (!Array.isArray(v) || v.length > count) bad(`${name} must be a short list`);
    return v.map((x) => { const s = text(x, name, n); if (/[\r\n]/.test(s)) bad(`${name} items are one line`); return s.trim(); }).filter(Boolean);
  };
  const one = (v, name, n) => { const s = text(v === undefined ? '' : v, name, n); if (/[\r\n]/.test(s)) bad(`${name} is one line`); return s.trim(); };
  return { profile: { language: one(q.language, 'language', 40), style: one(q.style, 'style', 80), tools: list(q.tools || [], 'tools', 20, 40), notes: list(q.notes || [], 'notes', 20, 200) } };
}

function settings(p) {
  p = payload(p);
  const out = {};
  if (p.auto_skills !== undefined) { if (typeof p.auto_skills !== 'boolean') bad('auto_skills must be true or false'); out.auto_skills = p.auto_skills; }
  if (p.nudge_every !== undefined) { if (!Number.isInteger(p.nudge_every) || p.nudge_every < 0 || p.nudge_every > 50) bad('nudge_every must be 0 to 50'); out.nudge_every = p.nudge_every; }
  if (p.save === true) out.save = true;
  return out;
}

module.exports = { rootOnly, candidate, candidateEdit, patchId, memorySave, profile, settings, KINDS, FIELDS };
