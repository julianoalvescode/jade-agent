'use strict';
// Validators for Pacing requests (the engine validates and clamps again: cli/jade_cli/pacing.py clean_settings).
const { ValidationError } = require('./validate');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (m) => { throw new ValidationError(m); };
const KEY = /^[A-Za-z0-9_-]{1,30}:[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$|^[A-Za-z0-9_-]{1,30}:$/;
const PLANS = ['', 'pro', 'max5x', 'max20x', 'team', 'manual'];

function pacing(p) {
  const o = p === undefined || p === null ? {} : p;
  if (!isObj(o)) bad('payload must be an object');
  const out = {};
  if (o.lang !== undefined) { if (typeof o.lang !== 'string' || o.lang.length > 16) bad('lang must be a short string'); out.lang = o.lang; }
  if (o.quiet !== undefined) { if (typeof o.quiet !== 'boolean') bad('quiet must be true or false'); out.quiet = o.quiet; }
  return out;
}
function pacingSave(p) {
  if (!isObj(p) || !isObj(p.settings)) bad('settings must be an object');
  if (JSON.stringify(p.settings).length > 8000) bad('settings is too large');
  return { settings: p.settings };
}
function pacingPlan(p) {
  if (!isObj(p)) bad('payload must be an object');
  if (typeof p.key !== 'string' || !KEY.test(p.key)) bad('key must look like backend:account');
  const out = { key: p.key };
  if (p.plan !== undefined) { if (!PLANS.includes(p.plan)) bad('unknown plan'); out.plan = p.plan; }
  if (p.budget_tokens !== undefined) { if (!Number.isFinite(p.budget_tokens) || p.budget_tokens < 0 || p.budget_tokens > 1e12) bad('budget_tokens is 0 to 1e12'); out.budget_tokens = Math.round(p.budget_tokens); }
  if (p.used_percent !== undefined) { if (!Number.isFinite(p.used_percent) || p.used_percent < 0 || p.used_percent > 100) bad('used_percent is 0 to 100'); out.used_percent = p.used_percent; }
  return out;
}
function pacingAway(p) {
  if (!isObj(p)) bad('payload must be an object');
  const clean = (v, name, max) => { if (typeof v !== 'string' || !v.trim()) bad(`${name} must be text`); return v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max); };
  return { title: clean(p.title, 'title', 120), text: clean(p.text, 'text', 400) };
}

module.exports = { pacing, pacingSave, pacingPlan, pacingAway };
