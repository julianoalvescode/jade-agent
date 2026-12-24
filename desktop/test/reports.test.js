'use strict';
// Reports: request validators, save-path rules, print options, the pure helpers and the static rules for the new files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const rv = require('../src/lib/reports');
const C = require('../renderer/report-core');
const page = require('../renderer/features/reports');
const { sample } = require('../src/reports-tour');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const ok = { from: '2026-12-01', to: '2026-12-31', sources: ['azure', 'jade'], group_by: 'item' };

test('report_data request: dates, sources and grouping are checked', () => {
  assert.deepEqual(rv.reportData(ok), { from: '2026-12-01', to: '2026-12-31', sources: ['jade', 'azure'], group_by: 'item' });
  assert.equal(rv.reportData({ ...ok, group_by: undefined }).group_by, 'day');
  for (const bad of [null, [], { ...ok, from: '2026-02-30' }, { ...ok, from: '12/01/2026' }, { ...ok, to: '2026-11-30' }, { ...ok, to: '2028-06-01' }, { ...ok, sources: [] },
    { ...ok, sources: ['jira'] }, { ...ok, sources: 'jade' }, { ...ok, group_by: 'week' }]) assert.throws(() => rv.reportData(bad), rv.ReportError);
  assert.equal(rv.reportData({ ...ok, project: '/etc' }).project, undefined, 'the renderer cannot choose the project folder');
});

const goodRow = { date: '2026-12-02', source: 'azure', id: 12, title: 'T', type: 'Task', state: 'Closed', project: 'P', hours: 1.234, link: 'https://dev.azure.com/x', pr: '', notes: 'n' };
test('rows are rebuilt field by field and links keep only http(s)', () => {
  const r = rv.row({ ...goodRow, extra: 'x', link: 'javascript:alert(1)' });
  assert.equal(r.link, ''); assert.equal(r.hours, 1.23); assert.equal(r.id, '12'); assert.ok(!('extra' in r));
  assert.equal(rv.row(goodRow).link, 'https://dev.azure.com/x');
  assert.equal(rv.safeLink('file:///c:/secret'), '');
  assert.equal(rv.row({ ...goodRow, hours: null }).hours, 0);
  for (const bad of [{ ...goodRow, hours: -1 }, { ...goodRow, hours: 'abc' }, { ...goodRow, hours: 5000 }, { ...goodRow, source: 'svn' }, { ...goodRow, date: 'today' }, 5]) assert.throws(() => rv.row(bad), rv.ReportError);
});

test('report_save payload: format, data, separator', () => {
  const d = { rows: [goodRow], totals: { a: 1 }, meta: { from: '2026-12-01', to: '2026-12-07', user: 'Ana', sources: ['azure', 'x'], warnings: ['w'] } };
  const r = rv.reportSave({ format: 'csv', data: d, separator: ';' });
  assert.equal(r.separator, ';'); assert.deepEqual(r.data.meta.sources, ['azure']); assert.equal(r.group_by, 'day');
  assert.equal(rv.reportSave({ format: 'xlsx', data: d }).separator, undefined);
  assert.throws(() => rv.reportSave({ format: 'exe', data: d }), rv.ReportError);
  assert.throws(() => rv.reportSave({ format: 'csv', data: d, separator: '|' }), rv.ReportError);
  assert.throws(() => rv.reportSave({ format: 'pdf', data: { ...d, rows: 'x' } }), rv.ReportError);
  assert.throws(() => rv.reportSave({ format: 'pdf', data: { ...d, rows: new Array(rv.MAX_ROWS + 1).fill(goodRow) } }), rv.ReportError);
  assert.throws(() => rv.reportSave({ format: 'pdf', data: { ...d, meta: {} } }), rv.ReportError);
  assert.throws(() => rv.reportSave({ format: 'pdf', path: 'C:\\x.pdf', data: null }), rv.ReportError);
  assert.ok(!('path' in rv.reportSave({ format: 'pdf', path: 'C:\\x.pdf', data: d })), 'a path from the renderer is ignored');
});

test('open / reveal take a path string only (the main process checks it was saved here)', () => {
  assert.equal(rv.reportPath({ path: 'C:\\a\\b.pdf' }).path, 'C:\\a\\b.pdf');
  for (const bad of [null, {}, { path: '' }, { path: 5 }, { path: 'a\u0000b' }, { path: 'x'.repeat(2000) }]) assert.throws(() => rv.reportPath(bad), rv.ReportError);
});

test('the save path: right extension, absolute, outside the app folders', () => {
  const forbid = ['C:\\Program Files\\Jade', 'C:\\dev\\jade-agent\\desktop'];
  const w = { win32: true };
  assert.equal(rv.savePath('C:\\Users\\a\\Documents\\r.xlsx', 'xlsx', forbid, w), 'C:\\Users\\a\\Documents\\r.xlsx');
  assert.equal(rv.savePath('C:\\Users\\a\\r', 'csv', forbid, w), 'C:\\Users\\a\\r.csv');
  assert.equal(rv.savePath('C:\\Users\\a\\R.PDF', 'pdf', forbid, w), 'C:\\Users\\a\\R.PDF');
  assert.throws(() => rv.savePath('C:\\Users\\a\\r.exe', 'xlsx', forbid, w), /must end with \.xlsx/);
  assert.throws(() => rv.savePath('C:\\Users\\a\\r.xlsx', 'csv', forbid, w), rv.ReportError);
  assert.throws(() => rv.savePath('r.xlsx', 'xlsx', forbid, w), /absolute/);
  assert.throws(() => rv.savePath('C:\\Program Files\\Jade\\resources\\r.xlsx', 'xlsx', forbid, w), /outside the Jade app folder/);
  assert.throws(() => rv.savePath('c:\\program files\\jade\\r.xlsx', 'xlsx', forbid, w), /outside/, 'case does not matter on Windows');
  assert.throws(() => rv.savePath('C:\\dev\\jade-agent\\desktop\\a\\..\\r.csv', 'csv', forbid, w), /outside/);
  assert.equal(rv.savePath('C:\\dev\\jade-agent\\desktop-notes\\r.csv', 'csv', forbid, w), 'C:\\dev\\jade-agent\\desktop-notes\\r.csv', 'a sibling with the same prefix is fine');
  assert.throws(() => rv.savePath('/opt/jade/r.pdf', 'pdf', ['/opt/jade'], { win32: false }), /outside/);
  assert.throws(() => rv.savePath('/home/a/r\u0000.pdf', 'pdf', [], { win32: false }), rv.ReportError);
  assert.throws(() => rv.savePath('/tmp/r.pdf', 'pdf', ['/opt/jade'], { win32: false, resolveReal: () => '/opt/jade/inner' }), /outside/, 'a link into the app folder is followed');
});

test('print options: A4 with backgrounds and a page-number footer; JS literal is safe', () => {
  const o = rv.pdfOptions();
  assert.equal(o.pageSize, 'A4'); assert.equal(o.printBackground, true); assert.equal(o.displayHeaderFooter, true);
  assert.ok(o.footerTemplate.includes('pageNumber') && o.footerTemplate.includes('totalPages'));
  assert.ok(!/<script|https?:/.test(o.footerTemplate));
  assert.ok(!rv.jsLiteral({ a: '\u2028\u2029</script>' }).match(/[\u2028\u2029]/));
  assert.equal(rv.defaultName('xlsx', '2026-12-01', '2026-12-31'), 'jade-report_2026-12-01_2026-12-31.xlsx');
});

test('periods run Monday to Sunday and whole months', () => {
  const wed = new Date(2026, 11, 23); // Wednesday
  assert.deepEqual(C.period('this-week', wed), { from: '2026-12-21', to: '2026-12-27' });
  assert.deepEqual(C.period('last-week', wed), { from: '2026-12-14', to: '2026-12-20' });
  assert.deepEqual(C.period('this-month', wed), { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(C.period('last-month', new Date(2026, 0, 10)), { from: '2025-12-01', to: '2025-12-31' });
  assert.deepEqual(C.period('last-month', new Date(2026, 2, 1)), { from: '2026-02-01', to: '2026-02-28' });
  assert.equal(C.period('custom', wed), null);
  assert.deepEqual(C.period('this-week', new Date(2026, 11, 27)), { from: '2026-12-21', to: '2026-12-27' }, 'Sunday belongs to the week that started on Monday');
});

test('summary, grouping, sorting, search and export order agree with the rows', () => {
  const d = C.normalize(sample());
  const sum = C.summarize(d.rows);
  assert.equal(sum.count, d.rows.length);
  assert.equal(sum.hours, Math.round(d.rows.reduce((a, r) => a + r.hours, 0) * 100) / 100);
  assert.equal(Object.values(sum.bySource).reduce((a, b) => a + b, 0), sum.count);
  assert.equal(sum.byDay.length, 5);
  for (const by of ['day', 'item', 'project']) {
    const g = C.groupRows(d.rows, by);
    assert.equal(g.reduce((a, x) => a + x.rows.length, 0), sum.count);
    assert.equal(Math.round(g.reduce((a, x) => a + x.hours, 0) * 100) / 100, sum.hours);
    assert.equal(C.exportOrder(d.rows, by).length, sum.count);
  }
  const byHours = C.sortRows(d.rows, 'hours', 'desc');
  assert.ok(byHours[0].hours >= byHours[1].hours);
  assert.ok(C.sortRows(d.rows, 'id', 'asc').every((r, i, a) => !i || a[i - 1].id.localeCompare(r.id, undefined, { numeric: true }) <= 0));
  assert.deepEqual(C.sortRows(d.rows, 'bogus', 'asc').map((r) => r.date), C.sortRows(d.rows, 'date', 'asc').map((r) => r.date));
  assert.ok(C.filterRows(d.rows, 'coupon').every((r) => /coupon/i.test(r.title)) && C.filterRows(d.rows, 'coupon').length > 0);
  assert.equal(C.filterRows(d.rows, 'github').every((r) => r.source === 'github'), true);
  assert.equal(C.filterRows(d.rows, '  ').length, d.rows.length);
  assert.equal(page.visibleRows(d.rows, 'bug', { key: 'date', dir: 'asc' }).every((r) => r.type === 'Bug'), true);
});

test('normalize survives a bad engine answer', () => {
  assert.deepEqual(C.normalize(null).rows, []);
  const n = C.normalize({ rows: [null, { date: 'x' }, { date: '2026-12-01', source: 'zzz', hours: '2.5', title: 7 }], meta: { warnings: [1] } });
  assert.equal(n.rows.length, 1); assert.equal(n.rows[0].source, 'jade'); assert.equal(n.rows[0].hours, 2.5); assert.equal(n.rows[0].title, '7'); assert.deepEqual(n.meta.warnings, ['1']);
  assert.equal(C.fmtHours(1), '1.00'); assert.equal(C.fmtHours('x'), '0.00');
});

test('the chart model keeps every bar inside the plot', () => {
  const series = C.daySeries([{ date: '2026-12-15', hours: 6.5 }, { date: '2026-12-17', hours: 8 }], '2026-12-14', '2026-12-18');
  assert.equal(series.length, 5); assert.equal(series[0].hours, 0);
  const m = C.chartModel(series, 700, 190);
  assert.equal(m.bars.length, 5);
  for (const b of m.bars) { assert.ok(b.x >= m.pad.l && b.x + b.w <= m.w - m.pad.r + 0.01); assert.ok(b.y >= m.pad.t - 0.01 && b.y + b.h <= m.h - m.pad.b + 0.01); }
  assert.ok(m.top >= 8 && m.ticks.length >= 2);
  assert.equal(C.chartModel([], 700, 190).bars.length, 0);
  assert.equal(C.daySeries([{ date: '2026-01-02', hours: 1 }], '2026-01-01', '2026-12-31').length, 1, 'a long range lists only the days with data');
});

test('the Reports files follow the app rules: no innerHTML, strict CSP, wired to IPC and the page', () => {
  for (const f of ['renderer/features/reports.js', 'renderer/report.js', 'renderer/report-core.js', 'src/reports.js', 'src/lib/reports.js']) {
    const t = read(f);
    assert.ok(!/\.innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(t), f);
    assert.ok(!t.startsWith('\ufeff'), f + ' has a BOM');
    assert.ok(!t.includes('\ufffd'), f + ' has a replacement character');
  }
  const csp = (h) => /Content-Security-Policy" content="([^"]+)"/.exec(h)[1].replace(' frame-src jade-editor://app jade-artifact://a;', ''); // the code editor frame and the sandboxed artifact frames are the allowed additions (test/editor.test.js, test/claude.test.js)
  assert.equal(csp(read('renderer/report.html')), csp(read('renderer/index.html')), 'the print page has the same CSP as the app');
  assert.ok(!/<script>|https?:\/\//.test(read('renderer/report.html').replace(/<meta[^>]+>/g, '')));
  const main = read('src/reports.js'); const preload = read('src/preload.js'); const html = read('renderer/index.html');
  for (const n of ['reportData', 'reportSave', 'reportOpen', 'reportReveal']) { assert.ok(main.includes(`handle('jade:${n}'`), n); assert.ok(preload.includes(`'${n}'`), n); }
  assert.ok(html.includes('features/reports.js') && html.includes('features/reports.css') && html.includes('report-core.js') && html.includes('data-page="reports"'));
  assert.ok(read('renderer/features/shell.js').includes("['reports', 'Reports']"));
  assert.ok(read('src/main.js').includes("require('./reports').register("));
  assert.ok(/devTools: false/.test(main) && /sandbox: true/.test(main) && !/preload:/.test(main), 'the PDF window is sandboxed and has no preload');
  assert.ok(/rv\.reportData\(p\)/.test(main) && /rv\.reportSave\(p\)/.test(main) && /rv\.savePath\(/.test(main), 'every handler validates its payload');
  assert.ok(!/\bpath: p\./.test(main) && !/p\.path/.test(main), 'a path is never taken from the renderer when writing');
});
