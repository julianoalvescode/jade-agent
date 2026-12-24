'use strict';
// Validators for Nano bot requests (the engine validates again: cli/jade_cli/nano.py). Only shapes and sizes are checked here.
const { ValidationError } = require('./validate');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (m) => { throw new ValidationError(m); };
const ID = /^[a-z][a-z0-9-]{1,40}$/;
const TASK = /^t[0-9a-f]{8}$/;
const SOURCES = ['quick', 'chat', 'ticket', 'cli'];

function text(v, name, max, optional) {
  if (v === undefined || v === null || v === '') { if (optional) return ''; bad(`${name} is required`); }
  if (typeof v !== 'string' || v.length > max || /\u0000/.test(v)) bad(`${name} must be text of at most ${max} characters`);
  return v;
}

function nanoSave(p) {
  if (!isObj(p) || !isObj(p.bot)) bad('bot must be an object');
  const b = p.bot;
  const out = { name: text(b.name, 'name', 40), element: text(b.element, 'element', 20, true) || 'spark', instruction: text(b.instruction, 'instruction', 2000, true),
    backend: text(b.backend, 'backend', 20, true), model: text(b.model, 'model', 100, true), account: text(b.account, 'account', 40, true), access: text(b.access, 'access', 8, true) || 'read' };
  if (b.id !== undefined && b.id !== null && b.id !== '') { if (typeof b.id !== 'string' || !ID.test(b.id)) bad('id has a bad format'); out.id = b.id; }
  return { bot: out };
}

function nanoDelete(p) {
  if (!isObj(p) || typeof p.botId !== 'string' || !ID.test(p.botId)) bad('botId has a bad format');
  return { bot_id: p.botId };
}

function nanoRun(p) {
  if (!isObj(p)) bad('payload must be an object');
  if (typeof p.botId !== 'string' || !ID.test(p.botId)) bad('botId has a bad format');
  const out = { bot_id: p.botId, prompt: text(p.prompt, 'prompt', 20000) };
  if (!out.prompt.trim()) bad('prompt is required');
  if (p.root !== undefined && p.root !== null && p.root !== '') out.root = text(p.root, 'root', 1024);
  if (p.source !== undefined) { if (!SOURCES.includes(p.source)) bad('source is not allowed'); out.source = p.source; }
  if (p.ref !== undefined) out.ref = text(p.ref, 'ref', 80, true);
  return out;
}

function nanoTask(p) {
  if (!isObj(p) || typeof p.taskId !== 'string' || !TASK.test(p.taskId)) bad('taskId has a bad format');
  return { task_id: p.taskId };
}

function nanoSettings(p) {
  if (!isObj(p) || !Number.isInteger(p.maxParallel) || p.maxParallel < 1 || p.maxParallel > 4) bad('maxParallel is 1 to 4');
  return { max_parallel: p.maxParallel };
}

module.exports = { nanoSave, nanoDelete, nanoRun, nanoTask, nanoSettings };
