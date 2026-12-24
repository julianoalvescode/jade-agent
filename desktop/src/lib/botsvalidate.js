'use strict';
// Payloads for the Bots page. Same rules as cli/jade_cli/bots.py (which checks again). A bot never runs yolo: access is read or edit.
const { ValidationError } = require('./validate');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (m) => { throw new ValidationError(m); };
const SOURCES = ['email', 'telegram', 'schedule'];
const BACKENDS = ['', 'claude', 'codex', 'kiro', 'api'];
const ACCESS = ['read', 'edit']; // read = plan mode
const ADDRESS = /^[A-Za-z0-9._%+'-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}$/;
const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/;
const PREFIX = /^[\x20-\x7e]{1,24}$/;
const ID = /^b[0-9a-f]{8}$/;
const MAX_RULES = 20;
const MAX_PROMPT = 4000;

function text(v, name, max, { min = 1 } = {}) {
  if (typeof v !== 'string' || v.length > max || v.length < min || /[\u0000-\u0008\u000b-\u001f]/.test(v)) bad(`${name} is not valid`);
  return v.trim();
}
const oneOf = (v, list, name) => { if (!list.includes(v)) bad(`${name} is not allowed`); return v; };
const flag = (v, name) => { if (typeof v !== 'boolean') bad(`${name} must be true or false`); return v; };

/** When a schedule rule runs: the same shape lib/schedules.js reads (days of the week + time, or every N hours). */
function validSchedule(s) {
  if (!isObj(s)) bad('schedule must be an object');
  const mode = oneOf(s.mode, ['days', 'hours'], 'schedule mode');
  if (mode === 'hours') {
    if (!Number.isInteger(s.everyHours) || s.everyHours < 1 || s.everyHours > 168) bad('everyHours must be a whole number from 1 to 168');
    return { mode, everyHours: s.everyHours };
  }
  if (!Array.isArray(s.days) || !s.days.length || s.days.length > 7 || !s.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) bad('days must list weekdays 0 to 6');
  if (typeof s.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time)) bad('time must look like 09:30');
  return { mode, days: [...new Set(s.days)].sort((a, b) => a - b), time: s.time };
}

/** One rule from the page. Returns the clean rule (without id / createdAt: the store adds them). */
function rule(p) {
  if (!isObj(p)) bad('payload must be an object');
  const source = oneOf(p.source, SOURCES, 'source');
  if (typeof p.access === 'string' && p.access === 'yolo') bad('a bot never runs in yolo mode');
  const out = {
    name: text(p.name, 'name', 40),
    enabled: p.enabled === undefined ? true : flag(p.enabled, 'enabled'),
    source,
    root: text(p.root, 'root', 1024),
    backend: oneOf(p.backend === undefined ? '' : p.backend, BACKENDS, 'backend'),
    access: oneOf(p.access === undefined ? 'read' : p.access, ACCESS, 'access'),
    perHour: 4,
    openPr: p.openPr === true,
    allow: [],
  };
  if (p.perHour !== undefined) { if (!Number.isInteger(p.perHour) || p.perHour < 1 || p.perHour > 30) bad('perHour must be 1 to 30'); out.perHour = p.perHour; }
  if (out.openPr && out.access !== 'edit') bad('opening a PR needs the edit access (plan mode changes nothing)');
  if (source === 'email') {
    if (!Array.isArray(p.allow) || !p.allow.length || p.allow.length > 20) bad('add 1 to 20 allowed sender addresses');
    out.allow = [...new Set(p.allow.map((a) => { const s = text(a, 'allowed sender', 254).toLowerCase(); if (!ADDRESS.test(s)) bad(`"${s}" is not an email address`); return s; }))];
    const prefix = text(p.prefix === undefined ? '[jade]' : p.prefix, 'prefix', 24);
    if (!PREFIX.test(prefix) || /["\\]/.test(prefix)) bad('the subject prefix must be plain characters, without quotes');
    out.prefix = prefix;
  } else if (source === 'telegram') {
    if (p.allow !== undefined) {
      if (!Array.isArray(p.allow) || p.allow.length > 20 || !p.allow.every((n) => Number.isInteger(n) && n > 0)) bad('allow lists Telegram user ids');
      out.allow = [...new Set(p.allow)];
    }
  } else {
    out.prompt = text(p.prompt, 'prompt', MAX_PROMPT);
    out.schedule = validSchedule(p.schedule);
  }
  return out;
}

const ruleId = (p) => { if (!isObj(p) || typeof p.id !== 'string' || !ID.test(p.id)) bad('id is not a rule id'); return p.id; };

/** Mail account settings. Passwords are optional here (empty keeps the saved one). */
function mail(p) {
  if (!isObj(p)) bad('payload must be an object');
  const out = { secrets: {}, clear: [] };
  const server = (o, name) => {
    if (!isObj(o)) bad(`${name} must be an object`);
    if (typeof o.host !== 'string' || !HOST.test(o.host)) bad(`${name} host is not valid`);
    if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) bad(`${name} port is not valid`);
    return { host: o.host, port: o.port, user: text(o.user, `${name} user`, 254) };
  };
  if (p.imap !== undefined) { out.imap = server(p.imap, 'IMAP'); out.imap.mailbox = p.imap.mailbox === undefined ? 'INBOX' : text(p.imap.mailbox, 'mailbox', 100); }
  if (p.smtp !== undefined) {
    out.smtp = server(p.smtp, 'SMTP');
    const from = p.smtp.from === undefined || p.smtp.from === '' ? out.smtp.user.toLowerCase() : text(p.smtp.from, 'from', 254).toLowerCase();
    if (!ADDRESS.test(from)) bad('the From address is not valid');
    out.smtp.from = from;
  }
  if (p.pollMinutes !== undefined) { if (!Number.isInteger(p.pollMinutes) || p.pollMinutes < 2 || p.pollMinutes > 60) bad('pollMinutes must be 2 to 60'); out.pollMinutes = p.pollMinutes; }
  if (p.imapPassword) out.secrets.imapPassword = text(p.imapPassword, 'IMAP password', 300);
  if (p.smtpPassword) out.secrets.smtpPassword = text(p.smtpPassword, 'SMTP password', 300);
  if (p.clear !== undefined) {
    if (!Array.isArray(p.clear) || p.clear.length > 2 || !p.clear.every((c) => ['imapPassword', 'smtpPassword'].includes(c))) bad('clear lists secret names');
    out.clear = [...new Set(p.clear)];
  }
  return out;
}

function mailCheck(p) { if (!isObj(p) || !['imap', 'smtp'].includes(p.kind)) bad('kind must be imap or smtp'); return { kind: p.kind }; }

module.exports = { rule, ruleId, mail, mailCheck, SOURCES, ACCESS, MAX_RULES, ID };
