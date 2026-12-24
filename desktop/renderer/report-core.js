/* Jade Desktop: Reports. Pure helpers shared by the Reports page (features/reports.js) and the print-only page
   (report.js): periods, normalising the engine result, summaries, grouping, sorting, search and the hours-per-day chart model.
   No DOM and no Electron here, so node tests load it directly. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else root.JadeReportCore = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const SOURCES = ['jade', 'azure', 'github'];
  const SOURCE_NAME = { jade: 'Jade', azure: 'Azure DevOps', github: 'GitHub' };
  const GROUPS = [['day', 'Day'], ['item', 'Item'], ['project', 'Project']];
  const PERIODS = [['this-week', 'This week'], ['last-week', 'Last week'], ['this-month', 'This month'], ['last-month', 'Last month'], ['custom', 'Custom']];
  const COLUMNS = [['date', 'Date'], ['source', 'Source'], ['id', 'Id'], ['title', 'Title'], ['type', 'Type'], ['state', 'State'], ['project', 'Project'], ['hours', 'Hours'], ['pr', 'PR']];

  const pad = (n) => String(n).padStart(2, '0');
  /** Local calendar date as YYYY-MM-DD. */
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = (s) => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

  /** from/to for a named period. Weeks run Monday to Sunday. Returns null for "custom". */
  function period(kind, now) {
    const t = now || new Date();
    const today = new Date(t.getFullYear(), t.getMonth(), t.getDate());
    const monday = addDays(today, -((today.getDay() + 6) % 7));
    if (kind === 'this-week') return { from: ymd(monday), to: ymd(addDays(monday, 6)) };
    if (kind === 'last-week') return { from: ymd(addDays(monday, -7)), to: ymd(addDays(monday, -1)) };
    if (kind === 'this-month') return { from: ymd(new Date(today.getFullYear(), today.getMonth(), 1)), to: ymd(new Date(today.getFullYear(), today.getMonth() + 1, 0)) };
    if (kind === 'last-month') return { from: ymd(new Date(today.getFullYear(), today.getMonth() - 1, 1)), to: ymd(new Date(today.getFullYear(), today.getMonth(), 0)) };
    return null;
  }

  const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
  const text = (v) => (v === undefined || v === null ? '' : String(v));
  const round2 = (n) => Math.round(n * 100) / 100;
  const fmtHours = (n) => num(n).toFixed(2);

  /** Rows as the page uses them: every field present, hours a number. Unknown rows are dropped. */
  function normalize(result) {
    const r = result && typeof result === 'object' ? result : {};
    const rows = (Array.isArray(r.rows) ? r.rows : []).filter((x) => x && typeof x === 'object' && /^\d{4}-\d{2}-\d{2}/.test(text(x.date))).map((x) => ({
      date: text(x.date).slice(0, 10), source: SOURCES.includes(x.source) ? x.source : 'jade', id: text(x.id), title: text(x.title), type: text(x.type),
      state: text(x.state), project: text(x.project), hours: round2(num(x.hours)), link: text(x.link), pr: text(x.pr), notes: text(x.notes),
    }));
    const m = r.meta && typeof r.meta === 'object' ? r.meta : {};
    const meta = { from: text(m.from), to: text(m.to), generated_at: text(m.generated_at), user: text(m.user), sources: Array.isArray(m.sources) ? m.sources : [],
      warnings: Array.isArray(m.warnings) ? m.warnings.map(text) : [] };
    return { rows, totals: r.totals && typeof r.totals === 'object' ? r.totals : {}, meta };
  }

  /** Counts and hours computed from the rows themselves, so the cards always agree with the table. */
  function summarize(rows) {
    const bySource = {}; const byState = {}; const dayHours = {};
    let hours = 0;
    for (const r of rows) {
      bySource[r.source] = (bySource[r.source] || 0) + 1;
      const st = r.state || 'No state';
      byState[st] = (byState[st] || 0) + 1;
      dayHours[r.date] = round2((dayHours[r.date] || 0) + r.hours);
      hours += r.hours;
    }
    const byDay = Object.keys(dayHours).sort().map((date) => ({ date, hours: dayHours[date] }));
    return { count: rows.length, hours: round2(hours), bySource, byState, byDay, days: byDay.filter((d) => d.hours > 0).length };
  }

  const groupKey = { day: (r) => r.date, item: (r) => `${r.source}:${r.id || r.title}`, project: (r) => r.project || 'No project' };
  const groupLabel = { day: (r) => r.date, item: (r) => (r.id ? `${r.id} ${r.title}` : r.title), project: (r) => r.project || 'No project' };

  /** Rows split into groups (in first-seen order after the sort), each with its hours. */
  function groupRows(rows, by) {
    const key = groupKey[by] || groupKey.day; const label = groupLabel[by] || groupLabel.day;
    const map = new Map();
    for (const r of rows) {
      const k = key(r);
      if (!map.has(k)) map.set(k, { key: k, label: label(r), rows: [], hours: 0 });
      const g = map.get(k); g.rows.push(r); g.hours = round2(g.hours + r.hours);
    }
    return [...map.values()];
  }

  const collator = (typeof Intl !== 'undefined' && Intl.Collator) ? new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }) : null;
  const cmp = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : collator ? collator.compare(text(a), text(b)) : text(a) < text(b) ? -1 : text(a) > text(b) ? 1 : 0);

  function sortRows(rows, key, dir) {
    const k = COLUMNS.some(([c]) => c === key) ? key : 'date';
    const sign = dir === 'desc' ? -1 : 1;
    return rows.map((r, i) => [r, i]).sort((a, b) => sign * cmp(a[0][k], b[0][k]) || a[1] - b[1]).map((x) => x[0]);
  }

  function filterRows(rows, query) {
    const q = text(query).trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => [r.date, SOURCE_NAME[r.source], r.id, r.title, r.type, r.state, r.project, r.pr, r.notes].some((v) => text(v).toLowerCase().includes(q)));
  }

  /** The order the export uses: grouped like the page, then by date. */
  function exportOrder(rows, by) {
    return groupRows(sortRows(rows, 'date', 'asc'), by).flatMap((g) => g.rows);
  }

  /** Every calendar day of a range (when it is short enough to read), so empty days show as gaps in the chart. */
  function daySeries(byDay, from, to) {
    const known = new Map(byDay.map((d) => [d.date, d.hours]));
    if (!from || !to) return byDay;
    const a = parse(from); const b = parse(to);
    const n = Math.round((b - a) / 86400000) + 1;
    if (!(n >= 1 && n <= 45)) return byDay;
    return Array.from({ length: n }, (_, i) => { const d = ymd(addDays(a, i)); return { date: d, hours: known.get(d) || 0 }; });
  }

  /** Bars for an inline SVG: viewBox 0 0 w h, plot area inside the padding. */
  function chartModel(series, w, h) {
    const pad = { l: 40, r: 8, t: 8, b: 28 };
    const max = Math.max(1, ...series.map((d) => d.hours));
    const step = max <= 4 ? 1 : max <= 10 ? 2 : max <= 20 ? 5 : 10;
    const top = Math.ceil(max / step) * step;
    const pw = w - pad.l - pad.r; const ph = h - pad.t - pad.b;
    const slot = series.length ? pw / series.length : pw;
    const bw = Math.max(2, Math.min(28, slot * 0.7));
    const bars = series.map((d, i) => { const bh = (d.hours / top) * ph; return { date: d.date, hours: d.hours, x: round2(pad.l + i * slot + (slot - bw) / 2), y: round2(pad.t + ph - bh), w: round2(bw), h: round2(bh) }; });
    const ticks = []; for (let v = 0; v <= top; v += step) ticks.push({ v, y: round2(pad.t + ph - (v / top) * ph) });
    const every = Math.max(1, Math.ceil(series.length / 12));
    const labels = bars.filter((_, i) => i % every === 0).map((b) => ({ x: round2(b.x + b.w / 2), text: b.date.slice(8) + '/' + b.date.slice(5, 7) }));
    return { w, h, pad, bars, ticks, labels, top };
  }

  const fileName = (format, from, to) => `jade-report_${from}_${to}.${format}`;

  return { SOURCES, SOURCE_NAME, GROUPS, PERIODS, COLUMNS, ymd, parse, period, normalize, summarize, groupRows, sortRows, filterRows, exportOrder, daySeries, chartModel, fmtHours, fileName };
}));
