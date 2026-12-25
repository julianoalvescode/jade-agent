'use strict';
// Validators for the API client's IPC requests. The page may only send these shapes; the main process validates again before it
// touches the disk, the secret store or the network. The project folder is never taken from the page.
const { ValidationError } = require('./validate');
const { normRequest } = require('./apiformat');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (m) => { throw new ValidationError(m); };
const ID = /^[a-f0-9]{10}$/;
const VAR_KEY = /^[A-Za-z0-9_.-]{1,64}$/;
const SEND_ID = /^[A-Za-z0-9_-]{4,40}$/;

function text(v, name, max, optional) {
  if (v === undefined || v === null || v === '') { if (optional) return ''; bad(`${name} is required`); }
  if (typeof v !== 'string' || v.length > max || /\u0000/.test(v)) bad(`${name} must be text of at most ${max} characters`);
  return v;
}
function req(p, name = 'request') {
  if (!isObj(p) || !isObj(p[name])) bad(`${name} must be an object`);
  return normRequest(p[name]);
}
const authValue = (p) => text(p.authValue, 'authValue', 4000, true);

function apiImport(p) {
  if (!isObj(p)) bad('payload must be an object');
  if (!['text', 'url', 'project', 'file'].includes(p.kind)) bad('kind is not allowed');
  const out = { kind: p.kind };
  if (p.kind === 'text') out.text = text(p.text, 'text', 20 * 1024 * 1024);
  if (p.kind === 'url') {
    out.url = text(p.url, 'url', 2048);
    let u;
    try { u = new URL(out.url); } catch { bad('url is not valid'); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') bad('url must be http or https');
  }
  if (p.kind === 'project') out.path = text(p.path, 'path', 1024);
  return out;
}

function apiSave(p) {
  if (!isObj(p)) bad('payload must be an object');
  return { request: req(p), authValue: authValue(p), clearSecret: p.clearSecret === true };
}

function apiDelete(p) {
  if (!isObj(p) || !['saved', 'history', 'endpoints'].includes(p.list)) bad('list is not allowed');
  if (p.all === true) return { list: p.list, all: true };
  if (typeof p.id !== 'string' || !ID.test(p.id)) bad('id has a bad format');
  return { list: p.list, id: p.id };
}

function apiEnvSave(p) {
  if (!isObj(p) || !isObj(p.env)) bad('env must be an object');
  const e = p.env;
  if (!Array.isArray(e.vars) || e.vars.length > 200) bad('vars must be a list of at most 200');
  const seen = new Set();
  const vars = e.vars.map((v) => {
    if (!isObj(v)) bad('each variable must be an object');
    const key = text(v.key, 'variable name', 64);
    if (!VAR_KEY.test(key)) bad('a variable name may use letters, digits, dot, dash and underscore');
    if (seen.has(key)) bad(`the variable ${key} appears twice`);
    seen.add(key);
    return { key, secret: v.secret === true, keep: v.keep === true, value: text(v.value, 'variable value', 8000, true) };
  });
  const out = { name: text(e.name, 'name', 40), vars };
  if (e.id !== undefined && e.id !== null && e.id !== '') { if (typeof e.id !== 'string' || !ID.test(e.id)) bad('id has a bad format'); out.id = e.id; }
  return { env: out };
}

function apiEnvId(p, optional) {
  if (!isObj(p)) bad('payload must be an object');
  if ((p.id === undefined || p.id === '' || p.id === null) && optional) return { id: '' };
  if (typeof p.id !== 'string' || !ID.test(p.id)) bad('id has a bad format');
  return { id: p.id };
}

function apiPrefs(p) {
  if (!isObj(p) || !isObj(p.prefs)) bad('prefs must be an object');
  const x = p.prefs;
  const num = (v, name, lo, hi) => { if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) bad(`${name} must be a number from ${lo} to ${hi}`); return Math.round(v); };
  return { prefs: { timeoutMs: num(x.timeoutMs, 'timeoutMs', 1000, 300000), maxMb: num(x.maxMb, 'maxMb', 1, 50), followRedirects: x.followRedirects !== false, verifyTls: x.verifyTls !== false } };
}

function apiSend(p) {
  if (!isObj(p)) bad('payload must be an object');
  if (typeof p.sendId !== 'string' || !SEND_ID.test(p.sendId)) bad('sendId has a bad format');
  const out = { request: req(p), authValue: authValue(p), sendId: p.sendId };
  if (p.envId !== undefined && p.envId !== '') { if (typeof p.envId !== 'string' || !ID.test(p.envId)) bad('envId has a bad format'); out.envId = p.envId; }
  return out;
}

function apiCancel(p) {
  if (!isObj(p) || typeof p.sendId !== 'string' || !SEND_ID.test(p.sendId)) bad('sendId has a bad format');
  return { sendId: p.sendId };
}

function apiCurl(p) {
  if (!isObj(p)) bad('payload must be an object');
  return { request: req(p), envId: typeof p.envId === 'string' && ID.test(p.envId) ? p.envId : '' };
}

function apiAsk(p) {
  if (!isObj(p)) bad('payload must be an object');
  if (!['ask', 'test'].includes(p.mode)) bad('mode is not allowed');
  const out = { mode: p.mode, request: req(p), authValue: authValue(p), envId: typeof p.envId === 'string' && ID.test(p.envId) ? p.envId : '' };
  if (p.response !== undefined && p.response !== null) {
    const r = p.response;
    if (!isObj(r)) bad('response must be an object');
    out.response = {
      status: Number.isInteger(r.status) ? r.status : 0, statusText: text(r.statusText, 'statusText', 200, true), ms: Number.isFinite(r.ms) ? Math.round(r.ms) : 0, size: Number.isFinite(r.size) ? Math.round(r.size) : 0,
      truncated: r.truncated === true, error: text(r.error, 'error', 2000, true), body: text(r.body, 'body', 2 * 1024 * 1024, true),
      headers: (Array.isArray(r.headers) ? r.headers : []).slice(0, 200).filter((h) => Array.isArray(h) && typeof h[0] === 'string' && typeof h[1] === 'string').map((h) => [h[0].slice(0, 200), h[1].slice(0, 4000)]),
    };
  }
  return out;
}

module.exports = { apiImport, apiSave, apiDelete, apiEnvSave, apiEnvId, apiPrefs, apiSend, apiCancel, apiCurl, apiAsk };
