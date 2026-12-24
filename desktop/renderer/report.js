/* Jade Desktop: the print-only report page. Draws the report into #sheet from plain data; used by the main process
   (hidden window, then printToPDF) and by the evidence tour. Every node is built with textContent; no innerHTML. */
(function () {
  'use strict';
  const C = window.JadeReportCore;
  const sheet = document.getElementById('sheet');
  if (!C || !sheet) return;
  const SVG = 'http://www.w3.org/2000/svg';
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const svg = (tag, attrs, text) => { const e = document.createElementNS(SVG, tag); Object.entries(attrs || {}).forEach(([k, v]) => e.setAttribute(k, String(v))); if (text !== undefined) e.textContent = text; return e; };

  function card(label, value, sub) {
    const c = el('div', 'rp-card');
    c.appendChild(el('p', 'rp-card-label', label));
    c.appendChild(el('p', 'rp-card-value', value));
    if (sub) c.appendChild(el('p', 'rp-card-sub', sub));
    return c;
  }

  function chart(sum, meta) {
    const model = C.chartModel(C.daySeries(sum.byDay, meta.from, meta.to), 700, 190);
    const s = svg('svg', { class: 'rp-chart', viewBox: `0 0 ${model.w} ${model.h}`, role: 'img', 'aria-label': 'Hours per day' });
    s.appendChild(svg('title', {}, 'Hours per day'));
    model.ticks.forEach((t) => {
      s.appendChild(svg('line', { x1: model.pad.l, x2: model.w - model.pad.r, y1: t.y, y2: t.y, class: t.v === 0 ? 'rp-axis' : 'rp-grid' }));
      s.appendChild(svg('text', { x: model.pad.l - 6, y: t.y + 3, class: 'rp-tick', 'text-anchor': 'end' }, t.v + 'h'));
    });
    model.bars.forEach((b) => {
      if (b.h > 0) s.appendChild(svg('rect', { x: b.x, y: b.y, width: b.w, height: b.h, class: 'rp-bar' }));
    });
    model.labels.forEach((l) => s.appendChild(svg('text', { x: l.x, y: model.h - 10, class: 'rp-tick', 'text-anchor': 'middle' }, l.text)));
    return s;
  }

  function table(rows, by) {
    const t = el('table', 'rp-table');
    const head = el('thead'); const hr = el('tr');
    [['Date', ''], ['Source', ''], ['Id', ''], ['Title', 'wide'], ['Type', ''], ['State', ''], ['Project', ''], ['Hours', 'num']].forEach(([n, c]) => hr.appendChild(el('th', c, n)));
    head.appendChild(hr); t.appendChild(head);
    const groups = C.groupRows(C.sortRows(rows, 'date', 'asc'), by);
    groups.forEach((g) => {
      const body = el('tbody');
      const gh = el('tr', 'rp-group'); const gc = el('td', '', `${g.label}  (${g.rows.length} ${g.rows.length === 1 ? 'task' : 'tasks'})`);
      gc.colSpan = 7; gh.appendChild(gc); gh.appendChild(el('td', 'num', C.fmtHours(g.hours)));
      body.appendChild(gh);
      g.rows.forEach((r) => {
        const tr = el('tr');
        [r.date, C.SOURCE_NAME[r.source], r.id, r.title + (r.pr ? `  [PR ${r.pr}]` : ''), r.type, r.state, r.project].forEach((v, i) => tr.appendChild(el('td', i === 3 ? 'wide' : '', v)));
        tr.appendChild(el('td', 'num', r.hours ? C.fmtHours(r.hours) : ''));
        body.appendChild(tr);
      });
      t.appendChild(body);
    });
    return t;
  }

  /** Paints the sheet with the app theme instead of the print palette. vars: { '--rp-ink': '#rrggbb', ... }, only the known names and hex values. */
  const PAPER_VARS = ['--rp-ink', '--rp-muted', '--rp-accent', '--rp-on-accent', '--rp-line', '--rp-soft', '--rp-paper', '--rp-desk'];
  window.setPaper = function setPaper(vars) {
    if (!vars || typeof vars !== 'object') return;
    for (const k of PAPER_VARS) if (typeof vars[k] === 'string' && /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(vars[k])) document.documentElement.style.setProperty(k, vars[k]);
  };

  /** data: the engine result {rows, totals, meta}; options: {group_by}. */
  window.renderReport = function renderReport(result, options) {
    const d = C.normalize(result);
    const by = options && C.GROUPS.some(([k]) => k === options.group_by) ? options.group_by : 'day';
    const sum = C.summarize(d.rows);
    sheet.textContent = '';

    const head = el('header', 'rp-head');
    const mark = el('p', 'rp-mark'); mark.setAttribute('aria-label', 'Jade Agent');
    mark.appendChild(el('span', '', 'Jade')); mark.appendChild(el('span', '', 'Agent'));
    head.appendChild(mark);
    const title = el('div', 'rp-title');
    title.appendChild(el('p', 'rp-kicker', 'Tasks done report'));
    title.appendChild(el('h1', '', `${d.meta.from} to ${d.meta.to}`));
    const sub = [d.meta.user && `Author: ${d.meta.user}`, d.meta.sources.length && `Sources: ${d.meta.sources.map((s) => C.SOURCE_NAME[s] || s).join(', ')}`, d.meta.generated_at && `Generated ${d.meta.generated_at.replace('T', ' ').slice(0, 16)}`].filter(Boolean);
    sub.forEach((s) => title.appendChild(el('p', 'rp-sub', s)));
    head.appendChild(title);
    sheet.appendChild(head);

    const cards = el('section', 'rp-cards');
    cards.appendChild(card('Tasks', sum.count, `${sum.days} ${sum.days === 1 ? 'day' : 'days'} with hours`));
    cards.appendChild(card('Hours', C.fmtHours(sum.hours), sum.days ? `${C.fmtHours(sum.hours / sum.days)} per day with hours` : ''));
    C.SOURCES.filter((s) => sum.bySource[s]).forEach((s) => cards.appendChild(card(C.SOURCE_NAME[s], sum.bySource[s], 'tasks')));
    const states = Object.entries(sum.byState).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k} ${n}`).join(', ');
    if (states) cards.appendChild(card('Top states', Object.keys(sum.byState).length, states));
    sheet.appendChild(cards);

    if (d.meta.warnings.length) {
      const w = el('section', 'rp-warn');
      w.appendChild(el('p', 'rp-warn-title', 'Some sources were not included'));
      d.meta.warnings.forEach((m) => w.appendChild(el('p', '', m)));
      sheet.appendChild(w);
    }

    const ch = el('section', 'rp-block');
    ch.appendChild(el('h2', '', 'Hours per day'));
    ch.appendChild(chart(sum, d.meta));
    sheet.appendChild(ch);

    const tb = el('section', 'rp-block rp-tasks');
    tb.appendChild(el('h2', '', `Tasks, grouped by ${by}`));
    if (d.rows.length) {
      tb.appendChild(table(d.rows, by));
      const total = el('p', 'rp-total', `Total: ${sum.count} tasks, ${C.fmtHours(sum.hours)} hours`);
      tb.appendChild(total);
    } else tb.appendChild(el('p', 'rp-empty', 'No tasks in this period.'));
    sheet.appendChild(tb);
    document.documentElement.dataset.ready = '1';
    return { rows: d.rows.length };
  };
}());
