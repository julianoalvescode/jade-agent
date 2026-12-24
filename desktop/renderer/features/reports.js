/* Jade Desktop: the Reports page. Pick a period, the sources and a grouping, see a live preview (summary cards and a table you
   can sort and search) and export it as Excel, CSV or PDF. The data comes from the engine request report_data; the files are
   written by the main process after the user picks a place in the Save dialog. Every node is built with textContent. */
(function (root, factory) {
  'use strict';
  const lib = factory(root.JadeReportCore || require('../report-core'));
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  if (typeof document !== 'undefined' && root.jade) lib.mount(root, document);
}(typeof window !== 'undefined' ? window : globalThis, function (C) {
  'use strict';

  const MAX_SHOWN = 500;
  const DEBOUNCE_MS = 450;

  /** Text for the status line under the buttons, from a save result. */
  const savedText = (r) => `Saved ${r.name} (${r.bytes < 1024 ? r.bytes + ' bytes' : Math.round(r.bytes / 1024) + ' KB'}).`;

  /** Rows the table shows: searched, then sorted. */
  const visibleRows = (rows, query, sort) => C.sortRows(C.filterRows(rows, query), sort.key, sort.dir);

  const lib = { MAX_SHOWN, savedText, visibleRows };

  lib.mount = function mount(win, doc) {
    const api = win.jade;
    const hub = win.jadeApp = win.jadeApp || {};
    const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
    const toast = (t) => { if (typeof hub.toast === 'function') hub.toast(t); };
    async function call(name, payload) {
      const r = await api[name](payload);
      if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
      return r.value;
    }
    const btn = (text, fn, cls) => { const b = el('button', cls || 'btn btn-ghost', text); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; };

    const S = { period: 'this-week', from: '', to: '', sources: { jade: true, azure: true, github: true }, group: 'day', data: null, loading: false, err: '', query: '',
      sort: { key: 'date', dir: 'asc' }, paper: 'print', semicolon: true, busy: '', saved: null, saveErr: '', demo: false, seq: 0 };
    const setPeriod = (kind) => { S.period = kind; const p = C.period(kind); if (p) { S.from = p.from; S.to = p.to; } };
    setPeriod('this-week');
    const ui = {}; // the nodes that change while the page is open
    let timer = null;

    const picked = () => C.SOURCES.filter((s) => S.sources[s]);
    const validRange = () => /^\d{4}-\d{2}-\d{2}$/.test(S.from) && /^\d{4}-\d{2}-\d{2}$/.test(S.to) && S.from <= S.to;

    // -- data --------------------------------------------------------------------
    function load() {
      clearTimeout(timer);
      if (S.demo) return;
      if (!validRange()) { S.err = 'Choose a start date that is not after the end date.'; paintData(); return; }
      if (!picked().length) { S.err = 'Select at least one source.'; paintData(); return; }
      const seq = ++S.seq;
      S.loading = true; S.err = ''; paintData();
      call('reportData', { from: S.from, to: S.to, sources: picked(), group_by: S.group }).then((r) => {
        if (seq !== S.seq) return;
        S.data = C.normalize(r); S.loading = false; paintData();
      }).catch((e) => {
        if (seq !== S.seq) return;
        S.loading = false; S.data = null; S.err = e.message; paintData();
      });
    }
    const later = () => { clearTimeout(timer); timer = setTimeout(load, DEBOUNCE_MS); };

    // -- export ------------------------------------------------------------------
    async function exportAs(format) {
      if (!S.data || !S.data.rows.length) return;
      S.busy = format; S.saveErr = ''; paintActions();
      try {
        const r = await call('reportSave', { format, data: S.data, group_by: S.group, ...(format === 'pdf' ? { paper: S.paper } : {}), ...(format === 'csv' ? { separator: S.semicolon ? ';' : ',' } : {}) });
        if (!r.canceled) { S.saved = r; toast('Report saved.'); }
      } catch (e) { S.saveErr = e.message; }
      S.busy = ''; paintActions();
    }

    // -- controls (built once; typing in them is never interrupted by a repaint) ---------
    function field(label, node, id) {
      const wrap = el('div', 'rpt-field');
      const l = el('label', 'rpt-label', label); if (id) l.htmlFor = id;
      wrap.appendChild(l); wrap.appendChild(node);
      return wrap;
    }
    function select(id, options, value, on) {
      const s = el('select', 'rpt-input'); s.id = id;
      options.forEach(([v, t]) => { const o = el('option', '', t); o.value = v; s.appendChild(o); });
      s.value = value; s.addEventListener('change', () => on(s.value));
      return s;
    }
    function dateInput(id, value, on) {
      const i = el('input', 'rpt-input'); i.type = 'date'; i.id = id; i.value = value;
      i.addEventListener('change', () => on(i.value));
      return i;
    }

    function controls() {
      const c = el('section', 'rpt-controls');
      c.setAttribute('aria-label', 'Report settings');
      c.appendChild(field('Period', select('rpt-period', C.PERIODS, S.period, (v) => {
        setPeriod(v); ui.from.value = S.from; ui.to.value = S.to; ui.custom.hidden = v !== 'custom'; later();
      }), 'rpt-period'));
      ui.custom = el('div', 'rpt-custom'); ui.custom.hidden = S.period !== 'custom';
      ui.from = dateInput('rpt-from', S.from, (v) => { S.from = v; S.period = 'custom'; ui.period.value = 'custom'; ui.custom.hidden = false; later(); });
      ui.to = dateInput('rpt-to', S.to, (v) => { S.to = v; S.period = 'custom'; ui.period.value = 'custom'; ui.custom.hidden = false; later(); });
      ui.custom.appendChild(field('From', ui.from, 'rpt-from')); ui.custom.appendChild(field('To', ui.to, 'rpt-to'));
      c.appendChild(ui.custom);
      ui.period = c.querySelector('#rpt-period');

      const src = el('fieldset', 'rpt-sources');
      src.appendChild(el('legend', 'rpt-label', 'Sources'));
      C.SOURCES.forEach((s) => {
        const l = el('label', 'rpt-check'); const i = el('input'); i.type = 'checkbox'; i.checked = S.sources[s]; i.dataset.source = s;
        i.addEventListener('change', () => { S.sources[s] = i.checked; later(); });
        l.appendChild(i); l.appendChild(el('span', '', C.SOURCE_NAME[s])); src.appendChild(l);
      });
      c.appendChild(src);
      c.appendChild(field('PDF colors', select('rpt-paper', [['print', 'Print (light)'], ['theme', 'App theme']], S.paper, (v) => { S.paper = v; }), 'rpt-paper'));
    c.appendChild(field('Group by', select('rpt-group', C.GROUPS, S.group, (v) => { S.group = v; if (S.demo) paintData(); else later(); }), 'rpt-group'));
      c.appendChild(btn('Refresh', () => { S.demo = S.demo && !!S.data; load(); }));
      return c;
    }

    // -- preview -----------------------------------------------------------------
    function card(label, value, sub) {
      const c = el('div', 'rpt-card');
      c.appendChild(el('p', 'rpt-card-label', label)); c.appendChild(el('p', 'rpt-card-value', value));
      if (sub) c.appendChild(el('p', 'rpt-card-sub', sub));
      return c;
    }
    function paintCards(sum) {
      ui.cards.textContent = '';
      ui.cards.appendChild(card('Tasks', sum.count, `${sum.days} ${sum.days === 1 ? 'day' : 'days'} with hours`));
      ui.cards.appendChild(card('Hours', C.fmtHours(sum.hours), sum.days ? `${C.fmtHours(sum.hours / sum.days)} per day with hours` : ''));
      C.SOURCES.forEach((s) => { if (sum.bySource[s]) ui.cards.appendChild(card(C.SOURCE_NAME[s], sum.bySource[s], 'tasks')); });
      const st = Object.entries(sum.byState).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k} ${n}`).join(', ');
      if (st) ui.cards.appendChild(card('States', Object.keys(sum.byState).length, st));
    }

    function sortHead(key, label) {
      const th = el('th', key === 'hours' ? 'num' : '');
      th.scope = 'col';
      const active = S.sort.key === key;
      th.setAttribute('aria-sort', active ? (S.sort.dir === 'asc' ? 'ascending' : 'descending') : 'none');
      const b = el('button', 'rpt-sort', label + (active ? (S.sort.dir === 'asc' ? ' \u25B2' : ' \u25BC') : ''));
      b.type = 'button';
      b.addEventListener('click', () => { S.sort = { key, dir: active && S.sort.dir === 'asc' ? 'desc' : 'asc' }; paintTable(); });
      th.appendChild(b);
      return th;
    }
    function rowNode(r) {
      const tr = el('tr');
      tr.appendChild(el('td', 'rpt-mono', r.date));
      tr.appendChild(el('td', '', C.SOURCE_NAME[r.source]));
      tr.appendChild(el('td', 'rpt-mono', r.id));
      const t = el('td', 'rpt-title');
      if (r.link) { const b = el('button', 'link-btn', r.title || r.link); b.type = 'button'; b.title = r.link; b.addEventListener('click', () => call('openExternal', { url: r.link }).catch((e) => toast(e.message))); t.appendChild(b); }
      else t.appendChild(el('span', '', r.title));
      if (r.notes) t.appendChild(el('span', 'rpt-note', r.notes));
      tr.appendChild(t);
      tr.appendChild(el('td', '', r.type)); tr.appendChild(el('td', '', r.state)); tr.appendChild(el('td', '', r.project));
      tr.appendChild(el('td', 'num rpt-mono', r.hours ? C.fmtHours(r.hours) : ''));
      tr.appendChild(el('td', 'rpt-mono', r.pr));
      return tr;
    }
    function paintTable() {
      ui.table.textContent = '';
      if (!S.data) return;
      const rows = visibleRows(S.data.rows, S.query, S.sort);
      const head = el('thead'); const hr = el('tr');
      C.COLUMNS.forEach(([k, l]) => hr.appendChild(sortHead(k, l)));
      head.appendChild(hr); ui.table.appendChild(head);
      let shown = 0;
      C.groupRows(rows, S.group).forEach((g) => {
        if (shown >= MAX_SHOWN) return;
        const body = el('tbody');
        const gh = el('tr', 'rpt-group'); const gc = el('td', '', `${g.label}  (${g.rows.length})`); gc.colSpan = 7; gh.appendChild(gc);
        gh.appendChild(el('td', 'num rpt-mono', C.fmtHours(g.hours))); gh.appendChild(el('td'));
        body.appendChild(gh);
        g.rows.forEach((r) => { if (shown++ < MAX_SHOWN) body.appendChild(rowNode(r)); });
        ui.table.appendChild(body);
      });
      ui.count.textContent = rows.length === S.data.rows.length ? `${rows.length} tasks` : `${rows.length} of ${S.data.rows.length} tasks`;
      if (rows.length > MAX_SHOWN) ui.count.textContent += `, showing the first ${MAX_SHOWN} (the export has all of them)`;
      ui.none.hidden = rows.length > 0;
      ui.none.textContent = S.data.rows.length ? 'No task matches the search.' : 'No tasks in this period for the selected sources.';
      ui.tableWrap.hidden = rows.length === 0;
    }
    function paintData() {
      ui.state.hidden = !(S.loading || S.err);
      ui.state.className = 'rpt-state' + (S.err ? ' err' : '');
      ui.state.textContent = S.loading ? 'Loading the report\u2026' : S.err;
      ui.state.setAttribute('role', S.err ? 'alert' : 'status');
      ui.warn.textContent = '';
      (S.data ? S.data.meta.warnings : []).forEach((w) => ui.warn.appendChild(el('p', 'rpt-warn', w)));
      ui.warn.hidden = !ui.warn.childNodes.length;
      const has = !!S.data && !S.err;
      ui.result.hidden = !has;
      if (has) { paintCards(C.summarize(S.data.rows)); paintTable(); }
      paintActions();
    }
    function paintActions() {
      const ready = !!S.data && S.data.rows.length > 0 && !S.loading && !S.err && !S.busy;
      ui.xlsx.disabled = !ready; ui.csv.disabled = !ready; ui.pdf.disabled = !ready;
      ui.xlsx.textContent = S.busy === 'xlsx' ? 'Saving\u2026' : 'Export Excel (.xlsx)';
      ui.csv.textContent = S.busy === 'csv' ? 'Saving\u2026' : 'Export CSV';
      ui.pdf.textContent = S.busy === 'pdf' ? 'Building the PDF\u2026' : 'Export PDF';
      ui.status.textContent = '';
      if (S.saveErr) { ui.status.className = 'rpt-status err'; ui.status.setAttribute('role', 'alert'); ui.status.textContent = S.saveErr; return; }
      ui.status.className = 'rpt-status'; ui.status.setAttribute('role', 'status');
      if (S.saved) {
        ui.status.appendChild(el('span', '', savedText(S.saved) + ' '));
        ui.status.appendChild(btn('Open file', () => call('reportOpen', { path: S.saved.path }).catch((e) => toast(e.message)), 'btn btn-ghost btn-sm'));
        ui.status.appendChild(btn('Show in folder', () => call('reportReveal', { path: S.saved.path }).catch((e) => toast(e.message)), 'btn btn-ghost btn-sm'));
      }
    }

    function render(body) {
      clearTimeout(timer);
      body.textContent = '';
      body.classList.add('rpt-page');
      body.appendChild(controls());
      ui.state = el('p', 'rpt-state'); ui.state.hidden = true; body.appendChild(ui.state);
      ui.warn = el('div', 'rpt-warns'); ui.warn.hidden = true; body.appendChild(ui.warn);
      ui.result = el('div', 'rpt-result'); ui.result.hidden = true;
      ui.cards = el('div', 'rpt-cards'); ui.result.appendChild(ui.cards);
      const bar = el('div', 'rpt-bar');
      const q = el('input', 'rpt-input rpt-search'); q.type = 'search'; q.id = 'rpt-search'; q.placeholder = 'Search the tasks'; q.value = S.query; q.setAttribute('aria-label', 'Search the tasks');
      q.addEventListener('input', () => { S.query = q.value; paintTable(); });
      bar.appendChild(q);
      ui.count = el('p', 'rpt-count muted'); ui.count.setAttribute('role', 'status'); bar.appendChild(ui.count);
      ui.result.appendChild(bar);
      ui.none = el('p', 'rpt-empty muted'); ui.none.hidden = true; ui.result.appendChild(ui.none);
      ui.tableWrap = el('div', 'rpt-table-wrap'); ui.table = el('table', 'rpt-table');
      const cap = el('caption', 'sr-only', 'Tasks done in the period'); ui.table.appendChild(cap);
      ui.tableWrap.appendChild(ui.table); ui.result.appendChild(ui.tableWrap);
      body.appendChild(ui.result);

      const act = el('section', 'rpt-actions'); act.setAttribute('aria-label', 'Export');
      ui.xlsx = btn('Export Excel (.xlsx)', () => exportAs('xlsx'), 'btn btn-primary');
      ui.csv = btn('Export CSV', () => exportAs('csv'));
      const sep = el('label', 'rpt-check'); const si = el('input'); si.type = 'checkbox'; si.checked = S.semicolon; si.addEventListener('change', () => { S.semicolon = si.checked; });
      sep.appendChild(si); sep.appendChild(el('span', '', 'Semicolon separator (Excel in Brazil)'));
      ui.pdf = btn('Export PDF', () => exportAs('pdf'));
      [ui.xlsx, ui.csv, sep, ui.pdf].forEach((n) => act.appendChild(n));
      body.appendChild(act);
      ui.status = el('p', 'rpt-status'); body.appendChild(ui.status);
      if (hub.runtime && hub.runtime.exportCard) body.appendChild(hub.runtime.exportCard());
      paintData();
      if (!S.data) load();
    }

    function renderPage() {
      const frame = hub.pageFrame && hub.pageFrame('Reports', 'Reports', 'The tasks you finished, from Jade, Azure DevOps and GitHub. Export them for your manager or your timesheet.');
      if (frame) render(frame);
    }

    // Evidence tour only: fixed sample data instead of an engine request.
    function demo(sample) {
      S.demo = sample !== null && sample !== undefined;
      S.data = S.demo ? C.normalize(sample) : null; S.err = ''; S.loading = false; S.saved = null; S.saveErr = '';
      if (S.demo && S.data.meta.from) { S.period = 'custom'; S.from = S.data.meta.from; S.to = S.data.meta.to; }
    }

    hub.extraPages = hub.extraPages || {};
    hub.extraPages.reports = renderPage;
    hub.reports = { demo, state: S };
  };

  return lib;
}));
