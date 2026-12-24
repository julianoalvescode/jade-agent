/* Jade Desktop: the usage bar at the bottom of the window, the "Usage \u00b7 all agents" popover with one side popover per agent, and the
   "Manage accounts" dialog. Data comes from the engine (usage_live.py): percent per window for Codex and Claude Code where the CLI prints it,
   and an honest note where it does not. Jade never reads a token: an account is a config folder the CLI is pointed at.
   Every node is built with textContent, never HTML. Pure formatting lives in usagebar-core.js. */
(function () {
  'use strict';
  const root = window;
  if (!root.jade || !root.jadeUsageBarCore) return;
  const core = root.jadeUsageBarCore;
  const doc = document;
  const api = root.jade;
  const hub = root.jadeApp = root.jadeApp || {};
  const SVG = 'http://www.w3.org/2000/svg';
  const PATHS = {
    refresh: 'M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5',
    gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1.5-2-3.5-2.4.8-1.6-.9L14.6 4h-4l-.4 2.9-1.6.9L6.2 7 4.2 10.5 6.2 12v.1L4.2 13.5l2 3.5 2.4-.8 1.6.9.4 2.9h4l.4-2.9 1.6-.9 2.4.8 2-3.5z',
    check: 'M5 12.5l4.5 4.5L19 7.5',
    chevron: 'M9 6l6 6-6 6',
    sort: 'M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3',
    close: 'M6 6l12 12M18 6L6 18',
  };
  function icon(name, size) {
    const s = doc.createElementNS(SVG, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', String(size || 14)); s.setAttribute('height', String(size || 14));
    s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '2'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
    s.setAttribute('aria-hidden', 'true');
    const p = doc.createElementNS(SVG, 'path'); p.setAttribute('d', PATHS[name]); s.appendChild(p);
    return s;
  }
  const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const iconBtn = (name, label, fn, cls) => { const b = el('button', 'ubar-ib' + (cls ? ' ' + cls : '')); b.type = 'button'; b.setAttribute('aria-label', label); b.title = label; b.appendChild(icon(name)); b.addEventListener('click', (e) => { e.stopPropagation(); fn(e); }); return b; };
  const badge = (name) => { const b = el('span', 'ubar-badge ubar-badge-' + name, core.BADGE[name] || name.slice(0, 2)); b.setAttribute('aria-hidden', 'true'); return b; };

  const S = { data: null, lang: core.normLang((doc.documentElement.lang || (root.navigator && root.navigator.language) || 'en')), mode: 'used', pop: false, sub: '', dlg: '', demo: null, busy: false, msg: '', loginOut: '', confirm: '' };
  const T = () => core.str(S.lang);
  const now = () => (S.demo && S.demo.now) || Math.floor(Date.now() / 1000);
  const ui = {};
  async function call(name, p) {
    const r = await api[name](p);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const agent = (n) => ((S.data && S.data.agents) || []).find((a) => a.name === n);

  async function load(force) {
    if (S.demo) { S.data = S.demo; paint(); return; }
    S.busy = true; paint();
    try { S.data = await call('usageLive', { force: !!force, identities: !!force }); S.msg = ''; } catch (e) { S.msg = e.message; }
    S.busy = false; paint();
  }

  // -- the bar ---------------------------------------------------------------------------------
  function buildBar() {
    ui.bar = el('footer', 'ubar'); ui.bar.id = 'usage-bar'; ui.bar.setAttribute('aria-label', T().used);
    doc.body.appendChild(ui.bar);
    doc.body.classList.add('has-ubar');
    doc.addEventListener('click', (e) => { if (S.pop && !(ui.pop && ui.pop.contains(e.target)) && !(ui.sub && ui.sub.contains(e.target)) && !ui.bar.contains(e.target) && !(ui.dlg && ui.dlg.contains(e.target))) closePop(); });
    doc.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.pop && !(ui.dlg && ui.dlg.open)) { closePop(); const b = ui.bar.querySelector('.ubar-open'); if (b) b.focus(); } });
  }
  function paintBar() {
    ui.bar.textContent = '';
    const open = el('button', 'ubar-open'); open.type = 'button'; open.setAttribute('aria-haspopup', 'dialog'); open.setAttribute('aria-expanded', String(S.pop));
    open.appendChild(el('span', 'ubar-lead', T().used));
    const list = el('span', 'ubar-list');
    ((S.data && S.data.agents) || []).filter((a) => a.installed !== false).forEach((a) => {
      const seg = el('span', 'ubar-seg'); seg.appendChild(badge(a.name));
      const hasData = (a.windows || []).some((w) => typeof w.used_percent === 'number');
      seg.appendChild(el('span', 'ubar-txt' + (hasData ? '' : ' ubar-dim'), core.barText(a, now(), S.lang, S.mode)));
      const worst = Math.max(0, ...(a.windows || []).map((w) => w.used_percent || 0));
      if (hasData) seg.dataset.level = core.level(worst);
      list.appendChild(seg);
    });
    open.appendChild(list);
    open.addEventListener('click', (e) => { e.stopPropagation(); S.pop ? closePop() : openPop(); });
    ui.bar.appendChild(open);
    const rf = iconBtn('refresh', T().refresh, () => load(true), S.busy ? 'ubar-spin' : '');
    ui.bar.appendChild(rf);
  }

  // -- the popover -------------------------------------------------------------------------------
  function openPop() { S.pop = true; load(false); paint(); const f = ui.pop && ui.pop.querySelector('.ubar-row'); if (f) f.focus(); }
  function closePop() { S.pop = false; S.sub = ''; paint(); }
  function miniBars(a) {
    const box = el('div', 'ubar-mini');
    const ws = (a.windows || []).filter((w) => typeof w.used_percent === 'number');
    if (!ws.length) { box.appendChild(el('span', 'ubar-note', a.live ? T().afterRun(core.NICE[a.name] || a.label) : T().unavailable)); return box; }
    ws.forEach((w) => {
      const r = el('div', 'ubar-win');
      r.appendChild(el('span', 'ubar-wl', core.windowLabel(w.id, S.lang)));
      const track = el('span', 'ubar-track'); track.setAttribute('role', 'progressbar'); track.setAttribute('aria-valuemin', '0'); track.setAttribute('aria-valuemax', '100'); track.setAttribute('aria-valuenow', String(Math.round(w.used_percent)));
      track.setAttribute('aria-label', `${core.windowLabel(w.id, S.lang)} ${core.fmtPercent(w.used_percent)}`);
      const fill = el('span', 'ubar-fill'); fill.dataset.level = core.level(w.used_percent); fill.style.width = Math.max(2, Math.round(S.mode === 'left' ? 100 - w.used_percent : w.used_percent)) + '%'; track.appendChild(fill);
      r.appendChild(track); r.appendChild(el('span', 'ubar-wp', core.fmtPercent(w.used_percent, S.mode)));
      box.appendChild(r);
    });
    return box;
  }
  function paintPop() {
    if (ui.pop) { ui.pop.remove(); ui.pop = null; }
    if (ui.sub) { ui.sub.remove(); ui.sub = null; }
    if (!S.pop) return;
    const pop = el('div', 'ubar-pop'); pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', T().usageAll);
    const head = el('div', 'ubar-pop-h'); head.appendChild(el('strong', '', T().usageAll));
    const acts = el('span', 'ubar-acts'); acts.appendChild(iconBtn('refresh', T().refresh, () => load(true), S.busy ? 'ubar-spin' : '')); acts.appendChild(iconBtn('gear', T().settings, () => openDialog(S.sub || 'claude')));
    head.appendChild(acts); pop.appendChild(head);
    ((S.data && S.data.agents) || []).filter((a) => a.installed !== false).forEach((a) => {
      const row = el('button', 'ubar-row'); row.type = 'button'; row.setAttribute('aria-haspopup', 'dialog'); row.setAttribute('aria-expanded', String(S.sub === a.name));
      if (S.sub === a.name) row.classList.add('on');
      const top = el('span', 'ubar-row-top'); top.appendChild(badge(a.name)); top.appendChild(el('span', 'ubar-row-name', core.title(a)));
      top.appendChild(icon('chevron', 12)); row.appendChild(top);
      row.appendChild(el('span', 'ubar-reset', core.resetLine(a, now(), S.lang)));
      if ((a.windows || []).some((w) => typeof w.used_percent === 'number')) row.appendChild(miniBars(a));  // no numbers: the reset line already says why
      row.addEventListener('click', (e) => { e.stopPropagation(); S.sub = S.sub === a.name ? '' : a.name; paint(); });
      pop.appendChild(row);
    });
    if (S.msg) { const m = el('p', 'ubar-note', S.msg); m.setAttribute('role', 'status'); pop.appendChild(m); }
    const foot = el('button', 'ubar-foot'); foot.type = 'button'; foot.textContent = T().details;
    foot.addEventListener('click', (e) => { e.stopPropagation(); closePop(); if (hub.openPage) hub.openPage('usage'); });
    pop.appendChild(foot);
    doc.body.appendChild(pop); ui.pop = pop;
    if (S.sub) paintSub(pop);
  }
  function paintSub(pop) {
    const a = agent(S.sub); if (!a) return;
    const sub = el('div', 'ubar-pop ubar-sub'); sub.setAttribute('role', 'dialog'); sub.setAttribute('aria-label', core.title(a));
    const head = el('div', 'ubar-pop-h'); const l = el('span', 'ubar-h-l'); l.appendChild(badge(a.name));
    const tt = el('span', 'ubar-h-t'); tt.appendChild(el('strong', '', core.NICE[a.name] || a.label)); tt.appendChild(el('span', 'ubar-note', core.fmtUpdated(a.updated, now(), S.lang)));
    l.appendChild(tt); head.appendChild(l); head.appendChild(iconBtn('refresh', T().refresh, () => load(true), S.busy ? 'ubar-spin' : '')); sub.appendChild(head);
    const cur = (a.accounts || []).find((x) => x.active) || (a.accounts || [])[0] || {};
    const card = el('div', 'ubar-card');
    const who = el('div', 'ubar-who');
    who.appendChild(el('strong', '', cur.email || (cur.name || T().systemDefault)));
    if (cur.org || a.plan) who.appendChild(el('span', 'ubar-note', [cur.org, a.plan ? T().plan + ' ' + a.plan : ''].filter(Boolean).join(' \u00b7 ')));
    card.appendChild(who);
    const used = el('div', 'ubar-used'); used.appendChild(el('span', 'ubar-lead', S.mode === 'left' ? T().left : T().used));
    const sort = iconBtn('sort', T().sort, () => { S.mode = S.mode === 'used' ? 'left' : 'used'; paint(); }); sort.setAttribute('aria-pressed', String(S.mode === 'left')); used.appendChild(sort); card.appendChild(used);
    card.appendChild(miniBars(a));
    if (a.live) card.appendChild(el('p', 'ubar-note', T().afterRunNote(core.NICE[a.name] || a.label)));
    sub.appendChild(card);
    sub.appendChild(el('p', 'ubar-sec', T().accounts));
    const list = el('div', 'ubar-accs'); list.setAttribute('role', 'list');
    (a.accounts || []).forEach((x) => {
      const r = el('button', 'ubar-acc'); r.type = 'button'; r.setAttribute('role', 'listitem');
      const t = el('span', 'ubar-acc-t'); t.appendChild(el('span', 'ubar-acc-n', x.name ? (x.email || x.name) : T().systemDefault));
      const meta = [x.name && x.email ? x.name : '', x.org].filter(Boolean).join(' \u00b7 '); if (meta) t.appendChild(el('span', 'ubar-note', meta));
      const ws = (x.windows || []).filter((w) => typeof w.used_percent === 'number');
      t.appendChild(el('span', 'ubar-note', ws.length ? ws.map((w) => `${core.windowLabel(w.id, S.lang)} ${core.fmtPercent(w.used_percent, S.mode)}`).join(' \u00b7 ') : T().unavailable));
      r.appendChild(t); if (x.active) { const c = icon('check', 14); c.classList.add('ubar-ck'); r.appendChild(c); r.setAttribute('aria-current', 'true'); }
      r.addEventListener('click', (e) => { e.stopPropagation(); pickAccount(a, x.name); });
      list.appendChild(r);
    });
    sub.appendChild(list);
    const man = el('button', 'ubar-foot'); man.type = 'button'; man.textContent = T().manage; man.addEventListener('click', (e) => { e.stopPropagation(); openDialog(a.name); });
    sub.appendChild(man);
    doc.body.appendChild(sub); ui.sub = sub;
  }
  async function pickAccount(a, name) {
    try {
      if (!S.demo) {
        await call('accountDefault', { backend: a.name, name });
        const st = hub.getState ? hub.getState() : {};
        if (st.session && !st.busy && st.backend === a.name) await call('setAccount', { account: name });  // this chat too, a new history entry starts
      }
    } catch (e) { S.msg = e.message; }
    await load(false);
  }

  // -- the accounts dialog -----------------------------------------------------------------------
  function openDialog(name) {
    S.dlg = name; S.loginOut = ''; S.confirm = '';
    if (!ui.dlg) { ui.dlg = el('dialog', 'modal ubar-dlg'); ui.dlg.addEventListener('close', () => { S.dlg = ''; }); doc.body.appendChild(ui.dlg); }
    paintDialog();
    if (!ui.dlg.open) ui.dlg.showModal();
    if (!S.demo) load(true);
  }
  function paintDialog() {
    if (!ui.dlg || !S.dlg) return;
    const a = agent(S.dlg); const d = ui.dlg; d.textContent = '';
    d.setAttribute('aria-label', a ? T().dialogTitle(core.NICE[a.name] || a.label) : T().manage);
    const body = el('div', 'modal-body');
    const h = el('h2', 'modal-title', a ? T().dialogTitle(core.NICE[a.name] || a.label) : T().manage); body.appendChild(h);
    const tabs = el('div', 'ubar-tabs'); tabs.setAttribute('role', 'group');
    ((S.data && S.data.agents) || []).forEach((x) => { const t = el('button', 'ubar-tab' + (x.name === S.dlg ? ' on' : ''), core.NICE[x.name] || x.label); t.type = 'button'; t.setAttribute('aria-pressed', String(x.name === S.dlg)); t.addEventListener('click', () => { S.dlg = x.name; S.loginOut = ''; S.confirm = ''; paintDialog(); }); tabs.appendChild(t); });
    body.appendChild(tabs);
    if (!a) { d.appendChild(body); return; }
    if (!a.supports_accounts) {
      body.appendChild(el('p', 'ubar-note ubar-ns', T().notSupported));
    } else {
      body.appendChild(el('p', 'ubar-note', T().noTokens));
      const list = el('div', 'ubar-accs');
      (a.accounts || []).forEach((x) => list.appendChild(accountRow(a, x)));
      if (!(a.accounts || []).some((x) => x.name)) list.appendChild(el('p', 'ubar-note', T().noAccounts));
      body.appendChild(list);
      const form = el('form', 'ubar-add'); const lab = el('label', 'ubar-lbl', T().addName); lab.htmlFor = 'ubar-add-n';
      const inp = el('input', 'ubar-in'); inp.id = 'ubar-add-n'; inp.autocomplete = 'off'; inp.maxLength = 40; inp.placeholder = 'work';
      const go = el('button', 'btn btn-primary', T().add); go.type = 'submit';
      form.appendChild(lab); form.appendChild(inp); form.appendChild(go);
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const r = S.demo ? { login: { command: a.login_cmd } } : await call('accountAdd', { backend: a.name, name: inp.value.trim() });
          S.loginOut = T().loginStarted(r.login.command); S.msg = '';
        } catch (er) { S.loginOut = er.message; }
        await load(false); paintDialog();
      });
      body.appendChild(form);
      if (S.loginOut) { const o = el('p', 'ubar-note ubar-login', S.loginOut); o.setAttribute('role', 'status'); body.appendChild(o); }
    }
    const bar = el('div', 'modal-actions'); const x = el('button', 'btn btn-ghost', T().close); x.type = 'button'; x.addEventListener('click', () => d.close()); bar.appendChild(x); body.appendChild(bar);
    d.appendChild(body);
  }
  function accountRow(a, x) {
    const r = el('div', 'ubar-arow');
    const t = el('div', 'ubar-acc-t');
    t.appendChild(el('span', 'ubar-acc-n', x.name || T().systemDefault));
    const meta = [x.email, x.org, x.plan, x.logged_in === true ? T().loggedIn : x.logged_in === false ? T().notLoggedIn : ''].filter(Boolean).join(' \u00b7 ');
    if (meta) t.appendChild(el('span', 'ubar-note', meta));
    r.appendChild(t);
    const acts = el('div', 'ubar-aacts');
    const b = (txt, fn, cls) => { const e = el('button', cls || 'btn btn-ghost btn-sm', txt); e.type = 'button'; e.addEventListener('click', fn); return e; };
    acts.appendChild(x.active ? el('span', 'ubar-tag', T().isDefault) : b(T().makeDefault, async () => { await pickAccount(a, x.name); paintDialog(); }));
    if (x.name) {
      acts.appendChild(b(T().check, async () => { try { if (!S.demo) { const s = await call('accountStatus', { backend: a.name, name: x.name }); S.loginOut = s.output || ''; } } catch (e) { S.loginOut = e.message; } await load(true); paintDialog(); }));
      acts.appendChild(b(T().rename, () => renameRow(a, x, r)));
      acts.appendChild(b(T().remove, () => { S.confirm = S.confirm === x.name ? '' : x.name; paintDialog(); }));
    }
    r.appendChild(acts);
    if (S.confirm === x.name && x.name) {
      const c = el('div', 'ubar-confirm'); c.setAttribute('role', 'alertdialog'); c.appendChild(el('span', '', T().confirmRemove));
      c.appendChild(b(T().yes, async () => { try { if (!S.demo) await call('accountRemove', { backend: a.name, name: x.name, delete: true }); } catch (e) { S.loginOut = e.message; } S.confirm = ''; await load(false); paintDialog(); }, 'btn btn-primary btn-sm'));
      c.appendChild(b(T().cancel, () => { S.confirm = ''; paintDialog(); })); r.appendChild(c);
    }
    return r;
  }
  function renameRow(a, x, row) {
    const f = el('form', 'ubar-ren'); const i = el('input', 'ubar-in'); i.value = x.name; i.maxLength = 40; i.setAttribute('aria-label', T().rename);
    const ok = el('button', 'btn btn-primary btn-sm', T().save); ok.type = 'submit'; f.appendChild(i); f.appendChild(ok);
    f.addEventListener('submit', async (e) => { e.preventDefault(); try { if (!S.demo) await call('accountRename', { backend: a.name, name: x.name, new_name: i.value.trim() }); } catch (er) { S.loginOut = er.message; } await load(false); paintDialog(); });
    row.appendChild(f); i.focus(); i.select();
  }

  function paint() { if (!ui.bar) return; paintBar(); paintPop(); if (typeof hub.onUsageBarPaint === 'function') hub.onUsageBarPaint(ui); if (S.dlg) paintDialog(); position(); } // hook: pacing.js adds its dot and section
  function position() {
    if (!ui.pop) return;
    const h = ui.bar.getBoundingClientRect().height || 28;
    ui.pop.style.bottom = (h + 8) + 'px';
    if (ui.sub) { ui.sub.style.bottom = (h + 8) + 'px'; const r = ui.pop.getBoundingClientRect(); ui.sub.style.left = Math.min(r.right + 8, Math.max(8, root.innerWidth - 328)) + 'px'; }
  }

  /** The Usage page: the history of tokens per day for every account (Jade's own measure), under the table. */
  hub.usageHistory = function usageHistory(data) {
    const sec = el('section', 'uag-sec ubar-hist'); const h = el('h2', 'uag-h', T().history); sec.appendChild(h);
    ((data && data.backends) || []).forEach((b) => (b.accounts || []).filter((x) => (x.days || []).some((d) => d.in || d.out)).forEach((x) => {
      const r = el('div', 'ubar-hrow'); r.appendChild(el('span', 'ubar-hn', `${core.NICE[b.name] || b.name} \u00b7 ${x.name}`));
      const bars = el('div', 'uag-bars'); bars.setAttribute('role', 'img'); bars.setAttribute('aria-label', `${b.name} ${x.name}: ${T().tokens}`);
      core.history(x.days).forEach((p, i) => { const s = el('span', 'uag-bar'); s.style.height = p + '%'; s.title = `${x.days[i].date}: ${(x.days[i].in || 0) + (x.days[i].out || 0)} ${T().tokens}`; bars.appendChild(s); });
      r.appendChild(bars); sec.appendChild(r);
    }));
    return sec;
  };

  // auto-refresh: after each run (the chat goes from busy to idle) and once a minute
  let wasBusy = false;
  if (hub.on) hub.on('state', () => { const b = !!(hub.getState && hub.getState().busy); if (wasBusy && !b) load(false); wasBusy = b; });
  buildBar(); load(false);
  root.setInterval(() => { if (!S.demo && !doc.hidden) load(false); }, 60000);

  // Evidence tour only: fixed sample data, no engine request.
  hub.usagebar = {
    demo(sample, lang) { S.demo = sample || null; if (lang) S.lang = core.normLang(lang); if (sample) { S.data = sample; } paint(); },
    open(sub) { S.pop = true; S.sub = sub || ''; paint(); },
    close() { S.pop = false; S.sub = ''; if (ui.dlg && ui.dlg.open) ui.dlg.close(); paint(); },
    dialog(name) { S.pop = false; S.sub = ''; openDialog(name); },
    setLang(l) { S.lang = core.normLang(l); paint(); },
    paint,
    state: S,
  };
}());
