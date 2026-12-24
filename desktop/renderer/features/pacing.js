/* Jade Desktop: Pacing. A colored dot and "today 18% of 20%" in the bar under the chat, a popover with the burn-down chart, alerts
   (toast, bell, system notification, phone channels in Away mode), help that acts only on a click, and the Economy mode switch.
   The engine does all the math (cli/jade_cli/pacing.py); pacing-core.js shapes it. Every node is built with textContent, never HTML. */
(function () {
  'use strict';
  const win = window;
  if (!win.jade || !win.jadePacing) return;
  const core = win.jadePacing;
  const api = win.jade;
  const doc = document;
  const hub = win.jadeApp = win.jadeApp || {};
  const SVG = 'http://www.w3.org/2000/svg';
  const $ = (id) => doc.getElementById(id);
  const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const sv = (tag, attrs) => { const e = doc.createElementNS(SVG, tag); Object.entries(attrs || {}).forEach(([k, v]) => e.setAttribute(k, String(v))); return e; };
  const toast = (t) => { if (typeof hub.toast === 'function') hub.toast(t); };
  const S = { data: null, demo: null, sel: null, open: false, timer: null, planDismissed: false };
  const lang = () => (S.data && S.data.lang) || core.langOf(win.navigator && win.navigator.language);
  const T = () => core.labels(lang());
  const view = () => S.demo || S.data;
  const session = () => (hub.getState ? hub.getState() : {}) || {};

  // -- the bar: a segment of the usage bar (usagebar.js); a footer of its own only when that bar is not in this build ---------------
  const bar = el('span', 'pacing-bar');
  bar.id = 'pacing-bar';
  bar.hidden = true;
  const chip = el('button', 'pacing-chip');
  chip.type = 'button';
  chip.id = 'pacing-chip';
  chip.setAttribute('aria-haspopup', 'dialog');
  chip.setAttribute('aria-expanded', 'false');
  const dot = el('span', 'pacing-dot pc-none');
  dot.setAttribute('aria-hidden', 'true');
  const label = el('span', 'pacing-label');
  const text = el('span', 'pacing-text');
  const eco = el('span', 'pacing-eco');
  eco.hidden = true;
  chip.append(dot, label, text, eco);
  bar.appendChild(chip);
  const note = el('p', 'pacing-note');
  note.id = 'pacing-note';
  note.hidden = true;
  note.setAttribute('role', 'status');

  function paintBar() {
    const d = view();
    const t = T();
    label.textContent = t.bar;
    if (!d) { bar.hidden = true; return; }
    const st = session();
    const m = core.barModel(d.statuses, st.backend, '', lang());
    bar.hidden = m.hidden;
    dot.className = 'pacing-dot ' + core.toneClass(m.tone);
    text.textContent = m.text + (m.estimated && !/\(/.test(m.text) ? ' (' + t.estimated + ')' : '');
    chip.title = m.title || t.open;
    chip.setAttribute('aria-label', t.open + ': ' + [label.textContent, m.text].join(' '));
    const on = !!(d.economy && d.economy.on);
    eco.hidden = !on;
    eco.textContent = on ? t.economy : '';
    paintNote();
    const sec = $('pacing-sec');
    if (sec && sec.parentNode) { const fresh = section(); if (fresh) sec.replaceWith(fresh); }
  }

  // a pacing note in the composer when the next run is likely heavy and the pace is already over
  function paintNote() {
    const d = view();
    const par = !!S.parallel;
    const msg = d && d.heavy && par ? d.heavy.parallel : '';
    note.textContent = msg || '';
    note.hidden = !msg;
  }

  // the pacing section inside the usage popover: status, what is left today, the burn-down chart and a way to the full panel
  function section() {
    const d = view();
    const t = T();
    if (!d) return null;
    const list = (d.statuses || []).filter((s) => s.level !== 'unknown');
    const main = core.primary(list, session().backend, '');
    const sec = el('section', 'pacing-sec');
    sec.id = 'pacing-sec';
    sec.setAttribute('aria-label', t.title);
    const head = el('div', 'pacing-head');
    head.append(el('span', 'pacing-dot ' + core.toneClass(main ? core.LEVELS[main.level] : 'none')), el('strong', '', t.title + (main ? ' \u00b7 ' + main.backend + (main.account ? ' ' + main.account : '') : '')),
      el('span', 'pacing-level', main && main.text ? main.text.level : ''));
    sec.appendChild(head);
    const needs = (d.statuses || []).find((s) => s.needs_plan);
    if (!main) sec.appendChild(el('p', 'pacing-help', needs ? (needs.text && needs.text.line) || t.none : t.none));
    if (main && main.window === 'week') {
      const tx = main.text || {};
      const facts = el('ul', 'pacing-facts');
      [[t.today, tx.today], ['', tx.can], ['', tx.runout]].forEach(([k, v]) => { if (v) { const x = el('li'); x.append(el('span', '', k), el('b', '', v)); facts.appendChild(x); } });
      sec.appendChild(facts);
      if (main.chart) { sec.appendChild(chartSvg(main.chart)); sec.appendChild(legend()); }
    }
    const more = el('button', 'btn btn-ghost btn-sm pacing-more', needs && !main ? t.plan : t.settings);
    more.type = 'button';
    more.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
    sec.appendChild(more);
    return sec;
  }

  // usagebar.js calls this after each paint (the bar and the popover are rebuilt every time)
  function onUsageBarPaint(ui) {
    if (!ui || !ui.bar) return;
    bar.classList.add('pacing-in-ubar');
    const rf = ui.bar.lastElementChild;
    ui.bar.insertBefore(bar, rf && rf.classList.contains('ubar-ib') ? rf : null);
    if (ui.pop) {
      const sec = section();
      if (sec) ui.pop.insertBefore(sec, ui.pop.querySelector('.ubar-foot'));
    }
  }

  // -- popover ---------------------------------------------------------------------------------------------------------------------
  const pop = el('section', 'pacing-pop');
  pop.id = 'pacing-pop';
  pop.hidden = true;
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Pacing');

  function chartSvg(chart) {
    const t = T();
    const m = core.chartModel(chart, 420, 170);
    const svg = sv('svg', { viewBox: `0 0 ${m.w} ${m.h}`, class: 'pacing-chart', role: 'img', 'aria-label': t.chart });
    m.yTicks.forEach((tk) => {
      svg.appendChild(sv('line', { x1: m.box.x, x2: m.box.x + m.box.w, y1: tk.y, y2: tk.y, class: 'pc-grid' }));
      const lb = sv('text', { x: m.box.x - 6, y: tk.y + 3, class: 'pc-axis', 'text-anchor': 'end' });
      lb.textContent = tk.v + '%';
      svg.appendChild(lb);
    });
    m.days.forEach((d, i) => {
      const nm = new Date(d.ts * 1000).toLocaleDateString(lang() === 'pt' ? 'pt-BR' : 'en', { weekday: 'short' }).replace('.', '');
      const lb = sv('text', { x: d.x + 3, y: m.h - 6, class: 'pc-axis' });
      lb.textContent = nm.slice(0, 3);
      svg.appendChild(lb);
      if (i) svg.appendChild(sv('line', { x1: d.x, x2: d.x, y1: m.box.y, y2: m.box.y + m.box.h, class: 'pc-grid pc-day' }));
    });
    svg.appendChild(sv('line', { x1: m.box.x, x2: m.box.x + m.box.w, y1: m.capY, y2: m.capY, class: 'pc-cap' }));
    const cl = sv('text', { x: m.box.x + m.box.w, y: m.capY - 4, class: 'pc-axis', 'text-anchor': 'end' });
    cl.textContent = t.cap + ' ' + Math.round(100 - chart.cap) + '%';
    svg.appendChild(cl);
    if (m.ideal) svg.appendChild(sv('polyline', { points: m.ideal, class: 'pc-ideal', fill: 'none' }));
    if (m.projected) svg.appendChild(sv('polyline', { points: m.projected, class: 'pc-proj', fill: 'none' }));
    if (m.actual) svg.appendChild(sv('polyline', { points: m.actual, class: 'pc-actual', fill: 'none' }));
    svg.appendChild(sv('line', { x1: m.now.x, x2: m.now.x, y1: m.box.y, y2: m.box.y + m.box.h, class: 'pc-now' }));
    svg.appendChild(sv('circle', { cx: m.now.x, cy: m.now.y, r: 4, class: 'pc-nowdot' }));
    if (m.runout) {
      svg.appendChild(sv('circle', { cx: m.runout.x, cy: m.runout.y, r: 4, class: 'pc-runout' }));
      const rl = sv('text', { x: m.runout.x - 8, y: m.runout.y + 4, class: 'pc-axis pc-runout-label', 'text-anchor': 'end' });
      rl.textContent = t.runs;
      svg.appendChild(rl);
    }
    return svg;
  }

  function legend() {
    const t = T();
    const row = el('div', 'pacing-legend');
    [['pc-l-actual', t.used], ['pc-l-ideal', t.ideal], ['pc-l-proj', t.projected]].forEach(([c, n]) => { const i = el('span', 'pacing-key'); i.append(el('i', c), doc.createTextNode(n)); row.appendChild(i); });
    return row;
  }

  function field(labelText, input) { const l = el('label', 'pacing-field'); l.append(el('span', '', labelText), input); return l; }
  const num = (v, min, max, step) => { const i = el('input'); i.type = 'number'; i.value = v; i.min = min; i.max = max; i.step = step || 1; return i; };
  const check = (v) => { const i = el('input'); i.type = 'checkbox'; i.checked = !!v; return i; };

  async function save(patch) {
    if (S.demo) return;
    try { await api.pacingSave({ settings: patch }); await refresh(true); } catch (e) { toast(e.message); }
  }

  function planForm(st) {
    const t = T();
    const box = el('form', 'pacing-plan');
    box.append(el('h3', '', t.plan), el('p', 'pacing-help', t.planHelp));
    const sel = el('select');
    core.PLANS.forEach(([id]) => { const o = el('option', '', core.planLabel(id, lang())); o.value = id; sel.appendChild(o); });
    const tok = num('', 0, 1e12, 1000);
    const pct = num('', 0, 100, 1);
    const go = el('button', 'btn btn-primary btn-sm', t.save); go.type = 'submit';
    const later = el('button', 'btn btn-ghost btn-sm', t.later); later.type = 'button';
    box.append(field(t.planPick, sel), field(t.tokens, tok), field(t.percent, pct), el('div', 'pacing-row', ''));
    box.lastChild.append(go, later);
    box.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (S.demo) return;
      try { await api.pacingPlan({ key: st.key, plan: sel.value, budget_tokens: Number(tok.value) || 0, used_percent: Number(pct.value) || 0 }); await refresh(true); } catch (err) { toast(err.message); }
    });
    later.addEventListener('click', async () => {
      S.planDismissed = true;
      if (!S.demo) { try { await api.pacingPlan({ key: st.key, plan: '' }); } catch { /* it asks again next time */ } }
      renderPop();
    });
    return box;
  }

  function loginBlock(st) {
    const t = T();
    const tx = st.text || {};
    const wrap = el('div', 'pacing-login pc-tone-' + (core.LEVELS[st.level] || 'none'));
    const head = el('div', 'pacing-head');
    head.append(el('span', 'pacing-dot ' + core.toneClass(core.LEVELS[st.level])), el('strong', '', st.backend + (st.account ? ' · ' + st.account : '')), el('span', 'pacing-level', tx.level || ''));
    wrap.appendChild(head);
    if (st.level === 'unknown') { wrap.appendChild(el('p', 'pacing-help', tx.line || t.none)); return wrap; }
    const wk = st.window === 'week';
    const facts = el('ul', 'pacing-facts');
    const li = (k, v) => { if (v) { const x = el('li'); x.append(el('span', '', k), el('b', '', v)); facts.appendChild(x); } };
    if (wk) {
      li(t.today, tx.today);
      li(t.can, tx.can);
      li(t.week, Math.round(st.used) + '%' + (st.estimated ? ' (' + t.estimated + ')' : '') + ' · ' + t.ideal + ' ' + Math.round(st.ideal) + '%');
      li('', tx.runout);
      li('', tx.reset);
    } else {
      li(t.five, tx.line);
      li('', tx.runout);
    }
    wrap.appendChild(facts);
    if (wk && st.chart) { wrap.appendChild(chartSvg(st.chart)); wrap.appendChild(legend()); }
    return wrap;
  }

  function settingsForm(d) {
    const t = T();
    const s = d.settings;
    const det = el('details', 'pacing-settings');
    det.appendChild(el('summary', '', t.settings));
    const reserve = num(s.reserve, 0, 50);
    const daily = el('input'); daily.value = s.alerts.daily.join(', ');
    const five = num(s.alerts.five_hour, 1, 100);
    const qf = el('input'); qf.type = 'time'; qf.value = s.alerts.quiet_from;
    const qt = el('input'); qt.type = 'time'; qt.value = s.alerts.quiet_to;
    const hol = check(s.holidays);
    const days = el('div', 'pacing-days');
    const boxes = t.weekdays.map((n, i) => { const c = check(s.work_days.includes(i)); c.value = i; const l = el('label', 'pacing-day'); l.append(c, doc.createTextNode(n)); days.appendChild(l); return c; });
    const dn = check(s.alerts.desktop); const ts = check(s.alerts.toast); const aw = check(s.alerts.away);
    const go = el('button', 'btn btn-ghost btn-sm', t.save); go.type = 'button';
    det.append(field(t.reserve, reserve), el('div', 'pacing-field'), field(t.holidays, hol), field(t.days, days), field(t.daily, daily), field(t.five_alert, five),
      field(t.quiet + ' ' + t.from, qf), field(t.to, qt), field(t.desktop, dn), field(t.toast, ts), field(t.away, aw), go);
    go.addEventListener('click', () => save(core.settingsPatch({ reserve: reserve.value, days: boxes.filter((b) => b.checked).map((b) => b.value), holidays: hol.checked, daily: daily.value, five: five.value, from: qf.value, to: qt.value, desktop: dn.checked, toast: ts.checked, away: aw.checked })));
    return det;
  }

  function suggestions(d) {
    const t = T();
    if (!d.suggestions || !d.suggestions.length) return null;
    const box = el('div', 'pacing-suggest');
    box.appendChild(el('h3', '', t.suggest));
    d.suggestions.forEach((sg) => {
      const b = el('button', 'btn btn-ghost btn-sm', sg.text);
      b.type = 'button';
      b.addEventListener('click', async () => {
        if (S.demo) return;
        try {
          if (sg.kind === 'switch_account') { await api.setAccount({ account: sg.to }); toast(sg.text); } else if (hub.openPage) { hub.openPage('models'); }
        } catch (e) { toast(e.message); }
      });
      box.appendChild(b);
    });
    return box;
  }

  function renderPop() {
    const d = view();
    const t = T();
    pop.textContent = '';
    if (!d) return;
    const head = el('div', 'pacing-pop-head');
    const close = el('button', 'icon-btn', '\u00d7'); close.type = 'button'; close.setAttribute('aria-label', t.close);
    close.addEventListener('click', () => toggle(false));
    head.append(el('h2', '', t.title), close);
    pop.appendChild(head);
    const list = (d.statuses || []).filter((s) => s.level !== 'unknown' || (s.needs_plan && !S.planDismissed));
    if (!list.length) pop.appendChild(el('p', 'pacing-help', t.none));
    const sel = S.sel && list.find((s) => core.key(s) + ':' + s.window === S.sel);
    const main = sel || core.primary(list, session().backend, '') || list[0];
    const logins = [...new Set(list.map((s) => core.key(s)))];
    if (logins.length > 1) {
      const pick = el('select', 'pacing-pick');
      pick.setAttribute('aria-label', t.login);
      logins.forEach((k) => { const o = el('option', '', k.replace(/:$/, '')); o.value = k; if (main && core.key(main) === k) o.selected = true; pick.appendChild(o); });
      pick.addEventListener('change', () => { S.sel = pick.value + ':week'; renderPop(); });
      pop.appendChild(pick);
    }
    if (main) {
      list.filter((s) => core.key(s) === core.key(main)).forEach((s) => { pop.appendChild(loginBlock(s)); if (s.needs_plan && !S.planDismissed) pop.appendChild(planForm(s)); });
    }
    const sg = suggestions(d);
    if (sg) pop.appendChild(sg);
    const ec = el('label', 'pacing-eco-row');
    const cb = check(d.economy && d.economy.on);
    cb.id = 'pacing-economy';
    cb.addEventListener('change', () => save({ economy: { on: cb.checked } }));
    const copy = el('span');
    copy.append(el('b', '', t.economy), el('small', '', t.economyHelp));
    ec.append(cb, copy);
    pop.appendChild(ec);
    pop.appendChild(settingsForm(d));
  }

  function toggle(open) {
    S.open = open === undefined ? !S.open : open;
    pop.hidden = !S.open;
    chip.setAttribute('aria-expanded', String(S.open));
    if (S.open) { renderPop(); refresh(true); }
  }

  // -- alerts ------------------------------------------------------------------------------------------------------------------------
  function deliver(alerts, settings) {
    const a = (settings && settings.alerts) || {};
    alerts.forEach((al) => {
      if (a.toast !== false) toast(al.title + ' · ' + al.text);
      if (hub.shell && hub.shell.notify) hub.shell.notify(al.level === 'crit' ? 'error' : 'warn', al.title, al.text);
      if (a.desktop !== false && api.notify) api.notify({ title: al.title, body: al.text }).catch(() => {});
      if (a.away !== false && api.pacingAway) api.pacingAway({ title: al.title, text: al.text }).catch(() => {});
    });
  }

  async function refresh(quiet) {
    if (S.demo || !api.pacing) return;
    try {
      const d = await api.pacing({ lang: win.navigator.language, quiet: !!quiet });
      S.data = d;
      if (d.alerts && d.alerts.length) deliver(d.alerts, d.settings);
      paintBar();
      if (S.open) renderPop();
    } catch { /* the engine is not ready: the bar stays hidden */ }
  }

  // Economy mode asks before a heavy run (parallel sub-agents, Compare) when the pace is already over
  function askHeavy(kind) {
    const d = view();
    const msg = d && d.economy && d.economy.on && d.heavy ? d.heavy[kind] : '';
    if (!msg) return Promise.resolve(true);
    const t = T();
    return new Promise((resolve) => {
      const dlg = el('dialog', 'pacing-ask');
      const form = el('form');
      form.method = 'dialog';
      const yes = el('button', 'btn btn-primary btn-sm', t.yes); yes.value = 'yes';
      const no = el('button', 'btn btn-ghost btn-sm', t.no); no.value = 'no';
      form.append(el('p', '', msg), el('p', 'pacing-help', t.askHeavy), yes, no);
      dlg.appendChild(form);
      doc.body.appendChild(dlg);
      dlg.addEventListener('close', () => { const ok = dlg.returnValue === 'yes'; dlg.remove(); resolve(ok); });
      dlg.showModal();
    });
  }
  function guard(node, kind) {
    if (!node) return;
    node.addEventListener('click', async (e) => {
      if (node.dataset.pacingOk) { delete node.dataset.pacingOk; return; }
      const d = view();
      if (!(d && d.economy && d.economy.on && d.heavy && d.heavy[kind])) return;
      if (kind === 'parallel' && node.dataset.agentsMode !== 'parallel') return;
      e.stopImmediatePropagation();
      e.preventDefault();
      if (await askHeavy(kind)) { node.dataset.pacingOk = '1'; node.click(); }
    }, true);
  }

  // -- mount ---------------------------------------------------------------------------------------------------------------------------
  function mountDom() {
    const main = $('main');
    if (!main) return;
    hub.onUsageBarPaint = onUsageBarPaint;
    if (hub.usagebar && hub.usagebar.paint) hub.usagebar.paint();
    else { const f = el('footer', 'pacing-foot'); f.appendChild(bar); main.appendChild(f); }
    doc.body.appendChild(pop);
    pop.addEventListener('click', (e) => e.stopPropagation()); // a click in the pacing panel must not close the usage popover
    const form = $('composer');
    if (form) form.insertBefore(note, form.querySelector('.composer-row'));
    chip.addEventListener('click', (e) => { e.stopPropagation(); if (hub.usagebar && hub.usagebar.open && !S.demoPanel) { hub.usagebar.open(''); } else toggle(); });
    doc.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.open) { toggle(false); chip.focus(); } });
    doc.addEventListener('mousedown', (e) => { const sec = $('pacing-sec'); if (S.open && !pop.contains(e.target) && !chip.contains(e.target) && !(sec && sec.contains(e.target))) toggle(false); });
    guard($('compare-btn'), 'compare');
    doc.querySelectorAll('[data-agents-mode]').forEach((b) => guard(b, 'parallel'));
  }

  if (hub.on) {
    hub.on('event', (ev) => {
      if (ev.event === 'done') setTimeout(() => refresh(false), 1500);
      if (ev.event === 'session') { S.parallel = ev.agents_mode === 'parallel'; paintBar(); setTimeout(() => refresh(true), 300); }
      if (ev.event === 'pacing_economy') toast((lang() === 'pt' ? 'Modo economia: ' : 'Economy mode: ') + (ev.applied.agents_mode ? (lang() === 'pt' ? 'sub-agentes em modo único. ' : 'sub-agents run single. ') : '') + (ev.applied.helper ? (lang() === 'pt' ? 'Modelo barato nos helpers.' : 'cheap helper model.') : ''));
    });
  }
  mountDom();
  S.timer = setInterval(() => refresh(false), 5 * 60 * 1000);
  setTimeout(() => refresh(false), 1500);

  /** Evidence tour: fixed engine-shaped data instead of requests. null goes back to live data. */
  function demo(data, open) {
    S.demo = data || null;
    S.planDismissed = false;
    if (!data) { toggle(false); refresh(false); return; }
    paintBar();
    if (hub.usagebar && hub.usagebar.paint) hub.usagebar.paint();
    toggle(!!open);
  }
  hub.pacing = { refresh, demo, deliver, toggle, askHeavy, state: S };
}());
