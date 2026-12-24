'use strict';
// Evidence only (--capture-dir and --tour): the Reports page on fixed sample data (no engine request, no network),
// a real PDF through the real Export PDF button, and the print page captured at A4 width.
const fs = require('node:fs');
const path = require('node:path');

function sample() {
  const days = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'];
  const azure = [['Task', 'Closed', 'Add the shipping line to the summary', 3], ['Task', 'Active', 'Round totals to two decimals', 2], ['Bug', 'Resolved', 'Coupon field accepts spaces', 1.5],
    ['Task', 'Closed', 'Write unit tests for the totals helper', 2.5], ['User Story', 'Active', 'Checkout shows the order total with shipping', 0.5]];
  const jade = ['Fix the login redirect', 'Review the billing PR', 'Plan the API migration', 'Tidy the docs site'];
  const rows = [];
  days.forEach((date, d) => {
    azure.slice(0, 3 + (d % 3)).forEach(([type, state, title, hours], i) => rows.push({ date, source: 'azure', id: String(4800 + d * 6 + i), title, type, state, project: 'Web Store', hours: hours + (d % 2) * 0.5,
      link: `https://dev.azure.com/acme/Web%20Store/_workitems/edit/${4800 + d * 6 + i}`, pr: '', notes: i === 0 ? 'Parent US 4700' : '' }));
    rows.push({ date, source: 'jade', id: `s-${d + 1}`, title: jade[d % jade.length], type: 'Session', state: 'done', project: d % 2 ? 'billing' : 'web-app', hours: 0, link: '', pr: '', notes: '3 files changed' });
    if (d % 2 === 0) rows.push({ date, source: 'github', id: String(30 + d), title: `Show the order total at checkout (part ${d / 2 + 1})`, type: 'Pull request', state: 'merged', project: 'acme/web-store', hours: 0,
      link: `https://github.com/acme/web-store/pull/${30 + d}`, pr: String(30 + d), notes: '' });
  });
  return { rows, totals: {}, meta: { from: '2026-12-14', to: '2026-12-20', generated_at: '2026-12-21T09:30:00', user: 'Juliano Campos Alves Pereira', sources: ['jade', 'azure', 'github'],
    warnings: ['Jade: the history of one project could not be read, so its sessions are not in this report.'] } };
}

async function tourReports({ reports, js, until, shot, shotDir }) {
  const fail = (m) => console.error('[tour] failed reports:', m);
  try {
    const data = sample();
    await js(`window.jadeApp.reports.demo(${JSON.stringify(data)})`);
    await js("window.jadeApp.openPage('reports')");
    if (!(await until("document.querySelectorAll('.rpt-table tbody tr').length > 10", 5000))) fail('the preview table did not draw');
    await shot('reports-page');
    await js("document.getElementById('page-host').scrollTop = 520");
    await shot('reports-table');
    await js("document.getElementById('page-host').scrollTop = 0");
    // a real PDF through the real button (the save dialog is replaced by a temp path in the tour)
    await js("Array.from(document.querySelectorAll('.rpt-actions .btn')).find((b) => b.textContent === 'Export PDF').click()");
    if (!(await until("/^Saved jade-report_.*\\.pdf/.test(document.querySelector('.rpt-status').textContent)", 60000))) { fail('the PDF was not saved: ' + await js("document.querySelector('.rpt-status').textContent")); return; }
    const out = path.join(require('node:os').tmpdir(), 'jade-report-tour', 'jade-report_2026-12-14_2026-12-20.pdf');
    const buf = fs.readFileSync(out);
    const pages = (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
    if (buf.subarray(0, 5).toString() !== '%PDF-') fail('the file is not a PDF');
    else console.log(`[tour] reports pdf ok: ${buf.length} bytes, ${pages} pages`);
    if (!(await js("document.querySelectorAll('.rpt-status .btn').length === 2"))) fail('Open file / Show in folder did not appear');
    await capturePng(reports, data, shotDir);
  } catch (e) { fail(e && e.message); } finally {
    await js("window.jadeApp.reports.demo(null)").catch(() => {});
    await js("window.jadeApp.closePage()").catch(() => {});
    try { fs.rmSync(path.join(require('node:os').tmpdir(), 'jade-report-tour'), { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

async function capturePng(reports, data, shotDir) {
  fs.mkdirSync(shotDir, { recursive: true });
  const r = await reports.capturePage(data, 'day', path.join(shotDir, 'reports-pdf.png'));
  console.log(`[tour] reports print page captured, ${r.height} px tall at A4 width`);
}

module.exports = { tourReports, sample };
