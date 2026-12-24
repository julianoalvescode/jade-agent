'use strict';
// Reports: validators for every payload the Reports page sends to the main process, the save-path rules and the
// print options. Pure functions (no Electron), so they run under node --test.
const path = require('node:path');

class ReportError extends Error {}
const bad = (m) => { throw new ReportError(m); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const SOURCES = ['jade', 'azure', 'github'];
const GROUPS = ['day', 'item', 'project'];
const FORMATS = ['xlsx', 'csv', 'pdf'];
const SEPARATORS = [',', ';'];
const MAX_ROWS = 5000;
const MAX_RANGE_DAYS = 400;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ROW_TEXT = { id: 40, title: 500, type: 60, state: 60, project: 200, pr: 120, notes: 1000, link: 1000 };

function date(v, name) {
  if (typeof v !== 'string' || !DATE.test(v)) bad(`${name} must look like 2026-05-31`);
  const d = new Date(v + 'T00:00:00Z');
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) bad(`${name} is not a real date`);
  return v;
}

const days = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

function period(p) {
  const from = date(p.from, 'from');
  const to = date(p.to, 'to');
  if (days(from, to) < 0) bad('from must not be after to');
  if (days(from, to) > MAX_RANGE_DAYS) bad(`the period is longer than ${MAX_RANGE_DAYS} days`);
  return { from, to };
}

function sources(v) {
  if (!Array.isArray(v) || !v.length || v.length > SOURCES.length || !v.every((s) => SOURCES.includes(s))) bad('sources must list jade, azure or github');
  return SOURCES.filter((s) => v.includes(s));
}

function groupBy(v) {
  if (!GROUPS.includes(v)) bad('group_by must be day, item or project');
  return v;
}

/** report_data request. The project folder always comes from the main process, never from the renderer. */
function reportData(p) {
  if (!isObj(p)) bad('payload must be an object');
  return { ...period(p), sources: sources(p.sources), group_by: groupBy(p.group_by ?? 'day') };
}

const clip = (v, n) => String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, n);

/** Only http(s) links survive; anything else (file:, javascript:, data:) becomes an empty string. */
function safeLink(v) {
  const s = clip(v, ROW_TEXT.link).trim();
  return /^https?:\/\/[^\s]+$/i.test(s) ? s : '';
}

function row(r) {
  if (!isObj(r)) bad('a row must be an object');
  const hours = r.hours === null || r.hours === undefined || r.hours === '' ? 0 : Number(r.hours);
  if (!Number.isFinite(hours) || hours < 0 || hours > 1000) bad('hours must be a number from 0 to 1000');
  const out = { date: date(r.date, 'row date'), source: SOURCES.includes(r.source) ? r.source : bad('row source is not allowed') };
  for (const k of ['id', 'title', 'type', 'state', 'project', 'pr', 'notes']) out[k] = clip(r[k], ROW_TEXT[k]);
  out.hours = Math.round(hours * 100) / 100;
  out.link = safeLink(r.link);
  return out;
}

/** The engine result as the page holds it: rows, totals and meta. Rebuilt field by field, so extra keys never pass. */
function data(d) {
  if (!isObj(d)) bad('data must be an object');
  if (!Array.isArray(d.rows)) bad('data.rows must be a list');
  if (d.rows.length > MAX_ROWS) bad(`a report holds at most ${MAX_ROWS} rows`);
  const m = isObj(d.meta) ? d.meta : {};
  const meta = { ...period({ from: m.from, to: m.to }), generated_at: clip(m.generated_at, 40), user: clip(m.user, 120),
    sources: Array.isArray(m.sources) ? m.sources.filter((s) => SOURCES.includes(s)) : [],
    warnings: Array.isArray(m.warnings) ? m.warnings.slice(0, 20).map((w) => clip(w, 300)) : [] };
  let totals = {};
  if (isObj(d.totals)) { const t = JSON.stringify(d.totals); if (t.length <= 100000) totals = JSON.parse(t); }
  return { rows: d.rows.map(row), totals, meta };
}

function reportSave(p) {
  if (!isObj(p)) bad('payload must be an object');
  if (!FORMATS.includes(p.format)) bad('format must be xlsx, csv or pdf');
  const out = { format: p.format, data: data(p.data), group_by: groupBy(p.group_by ?? 'day') };
  if (p.paper !== undefined && p.paper !== 'print' && p.paper !== 'theme') bad('paper must be print or theme');
  out.paper = p.paper || 'print';
  if (p.format === 'csv') { if (p.separator !== undefined && !SEPARATORS.includes(p.separator)) bad('separator must be , or ;'); out.separator = p.separator || ','; }
  return out;
}

/** Open / show in folder: only a path this app itself saved in this session, so the value is looked up, not trusted. */
function reportPath(p) {
  if (!isObj(p) || typeof p.path !== 'string' || !p.path || p.path.length > 1024 || /[\u0000-\u001f]/.test(p.path)) bad('path is required');
  return { path: p.path };
}

const inside = (child, parent) => { const r = path.relative(parent, child); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

/**
 * The file the user chose in the save dialog. Must be absolute, carry the right extension (added when missing)
 * and must not sit inside the app folders. `forbidden` is a list of folders; `resolveReal` follows links when it can.
 */
function savePath(chosen, format, forbidden, { win32 = process.platform === 'win32', resolveReal = (x) => x } = {}) {
  if (!FORMATS.includes(format)) bad('format must be xlsx, csv or pdf');
  if (typeof chosen !== 'string' || !chosen || chosen.length > 1024 || /[\u0000-\u001f]/.test(chosen)) bad('the chosen path is not valid');
  const api = win32 ? path.win32 : path.posix;
  if (!api.isAbsolute(chosen)) bad('the chosen path must be absolute');
  const ext = api.extname(chosen).toLowerCase();
  let file = chosen;
  if (!ext) file = chosen + '.' + format;
  else if (ext !== '.' + format) bad(`the file name must end with .${format}`);
  const norm = (x) => { const r = api.resolve(x); return win32 ? r.toLowerCase() : r; };
  const real = norm(resolveReal(api.dirname(file)));
  for (const f of forbidden.filter(Boolean)) {
    const dir = norm(f);
    const rel = api.relative(dir, real);
    if (rel === '' || (!rel.startsWith('..') && !api.isAbsolute(rel))) bad('choose a folder outside the Jade app folder');
  }
  return file;
}

/** Print options for webContents.printToPDF: A4, backgrounds on, a footer with the page number. */
function pdfOptions() {
  const footer = '<div style="width:100%;font:8px Arial,sans-serif;color:#555570;padding:0 14mm;display:flex;justify-content:space-between">'
    + '<span>JADE AGENT report</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>';
  return { pageSize: 'A4', printBackground: true, landscape: false, displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: footer,
    margins: { top: 0.45, bottom: 0.65, left: 0.45, right: 0.45 } };
}

/** JSON that is safe inside an executeJavaScript string: no line-separator surprises. */
const jsLiteral = (v) => JSON.stringify(v).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/** `jade-report_2026-05-01_2026-05-31.xlsx` */
const defaultName = (format, from, to) => `jade-report_${from}_${to}.${format}`;

module.exports = { ReportError, SOURCES, GROUPS, FORMATS, MAX_ROWS, reportData, reportSave, reportPath, data, row, safeLink, savePath, pdfOptions, jsLiteral, defaultName, inside };
