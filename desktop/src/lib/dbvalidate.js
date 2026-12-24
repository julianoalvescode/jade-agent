'use strict';
// Validation for the Database page: every payload the page sends to the main process. Pure, tested without Electron.
// The first gate only checks shapes and sizes; the drivers and sql.js do the rest. No payload ever carries a password back to the page.
const { ValidationError } = require('./validate');
const { ALIAS } = require('./sshhosts');

const KINDS = ['postgres', 'mysql', 'mssql', 'sqlite'];
const DEFAULT_PORT = { postgres: 5432, mysql: 3306, mssql: 1433, sqlite: 0 };
const SSL = ['disable', 'require', 'verify'];
const TAGS = ['', 'dev', 'test', 'uat', 'prod'];
const FORMATS = ['csv', 'json', 'xlsx'];
const ASK_TASKS = ['write', 'explain', 'optimize'];
const ID_RE = /^[a-f0-9]{6,32}$/;
const HOST_RE = /^[A-Za-z0-9._:[\]-]{1,253}$/;
const MAX_SQL = 1000000;
const MAX_CHANGES = 500;

const bad = (m) => { throw new ValidationError(m); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const noCtl = (s) => !/[\u0000-\u001f]/.test(s);

function root(p) {
  if (!isObj(p)) bad('payload must be an object');
  if (typeof p.root !== 'string' || !p.root || p.root.length > 1024 || !noCtl(p.root)) bad('root is required');
  return p.root;
}
function id(p, key = 'id') {
  if (typeof p[key] !== 'string' || !ID_RE.test(p[key])) bad(`${key} looks wrong`);
  return p[key];
}
function str(v, label, max, { required = false } = {}) {
  if (v === undefined || v === null || v === '') { if (required) bad(`${label} is required`); return ''; }
  if (typeof v !== 'string' || v.length > max || !noCtl(v)) bad(`${label} looks wrong`);
  return v.trim();
}
const portOf = (v, kind) => {
  if (v === undefined || v === null || v === '') return DEFAULT_PORT[kind];
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 65535) bad('port must be between 1 and 65535');
  return n;
};

/** A saved connection as the page edits it. The password is never part of it. */
function conn(c) {
  if (!isObj(c)) bad('connection must be an object');
  if (!KINDS.includes(c.kind)) bad('kind must be postgres, mysql, mssql or sqlite');
  const out = { name: str(c.name, 'name', 60, { required: true }), kind: c.kind };
  if (c.id !== undefined && c.id !== null && c.id !== '') out.id = id(c);
  out.tag = c.tag === undefined || c.tag === null ? '' : c.tag;
  if (!TAGS.includes(out.tag)) bad('tag must be dev, test, uat, prod or empty');
  if (c.readOnly !== undefined && typeof c.readOnly !== 'boolean') bad('readOnly must be true or false');
  if (c.readOnly !== undefined) out.readOnly = c.readOnly;
  if (c.kind === 'sqlite') {
    out.file = str(c.file, 'file', 1024, { required: true });
    return out;
  }
  out.host = str(c.host, 'host', 253, { required: true });
  if (!HOST_RE.test(out.host)) bad('host looks wrong');
  out.port = portOf(c.port, c.kind);
  out.database = str(c.database, 'database', 128);
  out.user = str(c.user, 'user', 128);
  out.ssl = c.ssl === undefined || c.ssl === null || c.ssl === '' ? 'disable' : c.ssl;
  if (!SSL.includes(out.ssl)) bad('ssl must be disable, require or verify');
  out.ssh = str(c.ssh, 'ssh host', 63);
  if (out.ssh && !ALIAS.test(out.ssh)) bad('ssh host looks wrong');
  if (c.timeoutSec !== undefined && c.timeoutSec !== null && c.timeoutSec !== '') {
    const t = Number(c.timeoutSec);
    if (!Number.isInteger(t) || t < 1 || t > 3600) bad('timeout must be between 1 and 3600 seconds');
    out.timeoutSec = t;
  }
  return out;
}

const dbRoot = (p) => ({ root: root(p) });
const dbConnRef = (p) => ({ root: root(p), id: id(p) });
function dbSave(p) {
  const out = { root: root(p), conn: conn(p.conn) };
  if (p.password !== undefined && p.password !== null && p.password !== '') { if (typeof p.password !== 'string' || p.password.length > 4096) bad('password looks wrong'); out.password = p.password; }
  return out;
}
function dbSecret(p) {
  const out = dbConnRef(p);
  if (p.value !== undefined) { if (typeof p.value !== 'string' || p.value.length > 4096 || !noCtl(p.value)) bad('value looks wrong'); out.value = p.value; }
  return out;
}
function dbTest(p) {
  const out = { root: root(p), conn: conn(p.conn) };
  if (p.password !== undefined && p.password !== null) { if (typeof p.password !== 'string' || p.password.length > 4096) bad('password looks wrong'); out.password = p.password; }
  return out;
}
function name(v, label) { // names are checked against the database catalog by the main process and always quoted
  if (typeof v !== 'string' || !v || v.length > 256 || !noCtl(v)) bad(`${label} looks wrong`);
  return v;
}
function dbTable(p) {
  const out = dbConnRef(p);
  out.schema = p.schema === undefined || p.schema === null || p.schema === '' ? '' : name(p.schema, 'schema');
  out.table = name(p.table, 'table');
  return out;
}
function sqlText(v) {
  if (typeof v !== 'string' || !v.trim()) bad('sql is required');
  if (v.length > MAX_SQL) bad('sql is too long');
  if (v.includes('\u0000')) bad('sql looks wrong');
  return v;
}
function dbRun(p) {
  const out = { ...dbConnRef(p), sql: sqlText(p.sql) };
  if (p.token !== undefined && p.token !== null && p.token !== '') { if (typeof p.token !== 'string' || p.token.length > 128) bad('token looks wrong'); out.token = p.token; }
  if (p.maxRows !== undefined) { const n = Number(p.maxRows); if (!Number.isInteger(n) || n < 1 || n > 100000) bad('maxRows must be between 1 and 100000'); out.maxRows = n; }
  if (p.autoLimit !== undefined) { const n = Number(p.autoLimit); if (!Number.isInteger(n) || n < 0 || n > 100000) bad('autoLimit must be between 0 and 100000'); out.autoLimit = n; }
  if (p.page !== undefined && p.page !== null) {
    if (!isObj(p.page)) bad('page must be an object');
    const limit = Number(p.page.limit);
    const offset = Number(p.page.offset);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100000 || !Number.isInteger(offset) || offset < 0 || offset > 100000000) bad('page looks wrong');
    out.page = { limit, offset };
  }
  return out;
}
function cellValue(v) {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  return bad('a value must be text, a number, true / false or null');
}
function row(o, label) {
  if (!isObj(o)) bad(`${label} must be an object`);
  const out = {};
  const keys = Object.keys(o);
  if (keys.length > 500) bad(`${label} has too many columns`);
  for (const k of keys) { name(k, 'column'); out[k] = cellValue(o[k]); }
  return out;
}
function dbEdit(p) {
  const out = { ...dbTable(p), changes: [] };
  if (!Array.isArray(p.changes) || !p.changes.length || p.changes.length > MAX_CHANGES) bad(`changes must have 1 to ${MAX_CHANGES} items`);
  for (const c of p.changes) {
    if (!isObj(c)) bad('a change must be an object');
    if (c.op === 'update') out.changes.push({ op: 'update', key: row(c.key, 'key'), set: row(c.set, 'set') });
    else if (c.op === 'insert') out.changes.push({ op: 'insert', values: row(c.values || {}, 'values') });
    else if (c.op === 'delete') out.changes.push({ op: 'delete', key: row(c.key, 'key') });
    else bad('op must be update, insert or delete');
  }
  if (p.token !== undefined && p.token !== null) { if (typeof p.token !== 'string' || p.token.length > 128) bad('token looks wrong'); out.token = p.token; }
  return out;
}
function dbExplain(p) { return { ...dbConnRef(p), sql: sqlText(p.sql) }; }
function dbSaved(p) {
  const out = { root: root(p), name: str(p.name, 'name', 80, { required: true }), sql: sqlText(p.sql) };
  if (p.id !== undefined && p.id !== null && p.id !== '') out.id = id(p);
  if (p.connId !== undefined && p.connId !== null && p.connId !== '') out.connId = id(p, 'connId');
  return out;
}
function dbSavedDelete(p) { return { root: root(p), id: id(p) }; }
function dbExport(p) {
  if (!isObj(p)) bad('payload must be an object');
  if (typeof p.resultId !== 'string' || !/^[a-z0-9]{6,40}$/.test(p.resultId)) bad('resultId looks wrong');
  if (!FORMATS.includes(p.format)) bad('format must be csv, json or xlsx');
  return { resultId: p.resultId, format: p.format };
}
function dbAsk(p) {
  const out = { ...dbConnRef(p) };
  if (!ASK_TASKS.includes(p.task)) bad('task must be write, explain or optimize');
  out.task = p.task;
  out.sql = p.sql === undefined || p.sql === null ? '' : (typeof p.sql === 'string' && p.sql.length <= MAX_SQL ? p.sql : bad('sql looks wrong'));
  out.request = str(p.request, 'request', 2000);
  if (p.samples !== undefined && typeof p.samples !== 'boolean') bad('samples must be true or false');
  out.samples = p.samples === true;
  if (p.tables !== undefined) {
    if (!Array.isArray(p.tables) || p.tables.length > 40) bad('tables looks wrong');
    out.tables = p.tables.map((t) => { if (!isObj(t)) bad('a table looks wrong'); return { schema: typeof t.schema === 'string' ? t.schema.slice(0, 128) : '', name: name(t.name, 'table') }; });
  }
  return out;
}

module.exports = { conn, dbRoot, dbConnRef, dbSave, dbSecret, dbTest, dbTable, dbRun, dbEdit, dbExplain, dbSaved, dbSavedDelete, dbExport, dbAsk, KINDS, DEFAULT_PORT, MAX_SQL };
