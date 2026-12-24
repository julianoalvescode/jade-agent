'use strict';
// Payload checks for the workspace and drop requests. The renderer never sends a path to merge, archive or delete: only a workspace id.
const { ValidationError } = require('./validate');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (m) => { throw new ValidationError(m); };
const ID = /^[0-9a-f]{12}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,59}$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

function obj(p) { if (!isObj(p)) bad('payload must be an object'); return p; }
function flag(p, k) { if (p[k] !== undefined && typeof p[k] !== 'boolean') bad(`${k} must be true or false`); return p[k] === true; }
function folder(v, name) {
  if (typeof v !== 'string' || !v || v.length > 1024 || /[\u0000-\u001f]/.test(v)) bad(`${name} must be a folder path`);
  return v;
}
function id(p) { obj(p); if (typeof p.id !== 'string' || !ID.test(p.id)) bad('id is not a workspace id'); return p.id; }

const rootOnly = (p) => ({ root: folder(obj(p).root, 'root') });
function create(p) {
  obj(p);
  if (typeof p.name !== 'string' || !NAME.test(p.name.trim())) bad('name must be 1 to 60 letters, digits, spaces, dots, dashes or underscores');
  const out = { root: folder(p.root, 'root'), name: p.name.trim() };
  if (p.base !== undefined && p.base !== null && p.base !== '') {
    if (typeof p.base !== 'string' || !REF.test(p.base) || p.base.includes('..') || p.base.endsWith('/') || p.base.endsWith('.lock')) bad('base is not a valid branch name');
    out.base = p.base;
  }
  return out;
}
const idOnly = (p) => ({ id: id(p) });
const merge = (p) => ({ id: id(p), confirm: flag(p, 'confirm'), commit: flag(p, 'commit') });
const force = (p) => ({ id: id(p), force: flag(p, 'force') });
function pr(p) {
  const out = { id: id(p), draft: flag(p, 'draft') };
  if (typeof p.title !== 'string' || !p.title.trim() || p.title.length > 256 || /[\u0000-\u001f]/.test(p.title)) bad('title must be one line of text');
  out.title = p.title.trim();
  out.body = typeof p.body === 'string' ? p.body : '';
  if (out.body.length > 20000 || out.body.includes('\u0000')) bad('body is too long');
  if (p.base !== undefined && p.base !== null && p.base !== '') {
    if (typeof p.base !== 'string' || !/^[A-Za-z0-9._/@+-]{1,200}$/.test(p.base) || p.base.startsWith('-')) bad('base is not a valid branch name');
    out.base = p.base;
  }
  return out;
}
function drop(p) {
  obj(p);
  if (!Array.isArray(p.paths) || p.paths.length > 200) bad('paths must be a list of up to 200 files');
  p.paths.forEach((x) => { if (typeof x !== 'string') bad('each path must be a string'); });
  return { root: folder(p.root, 'root'), paths: p.paths };
}
const dropCopy = (p) => ({ ...drop(p), confirm: p.confirm === true });
function scan(p) { // which repositories a folder holds: a folder path and a depth of 1 or 2
  obj(p);
  if (p.depth !== undefined && p.depth !== 1 && p.depth !== 2) bad('depth must be 1 or 2');
  return { root: folder(p.root, 'root'), depth: p.depth === 2 ? 2 : 1 };
}

module.exports = { scan, rootOnly, create, idOnly, merge, force, pr, drop, dropCopy };
