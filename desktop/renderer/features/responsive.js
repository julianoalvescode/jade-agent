/* Jade Desktop: applies the responsive layout rules from resp-core.js to the live window (rules and breakpoints are documented there).
   - Sets data-bp / data-side / data-panel / data-rail on #app; responsive.css turns those into columns and overlay drawers.
   - Drawers (side panel, Projects rail, sidebar under 1024 px) sit over the chat with a scrim, close on Esc or a click on the scrim,
     keep the keyboard inside (the rest of the window is inert) and give the focus back to what opened them.
   - The side panel remembers whether it was open per breakpoint (localStorage jade.resp.v1).
   - Top bar chips and the composer tool row move into a "..." / "+" popover by priority when they do not fit; the stepper becomes a
     "Phase 5/7 BUILD" pill with a popover. Moved nodes keep their listeners (they are re-parented, never cloned).
   Nodes are built with DOM calls and textContent only. */
(function () {
  'use strict';
  const R = window.jadeResp;
  const doc = document;
  const app = doc.getElementById('app');
  if (!R || !app) return;
  const $ = (id) => doc.getElementById(id);
  const q = (s) => doc.querySelector(s);
  const KEY = 'jade.resp.v1';
  const mem = (() => { try { return R.readMemory(window.localStorage.getItem(KEY)); } catch { return {}; } })();
  const saveMem = () => { try { window.localStorage.setItem(KEY, JSON.stringify(mem)); } catch { /* storage is optional */ } };
  function el(tag, cls, text) { const e = doc.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  const num = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };

  let overlay = null;          // 'panel' | 'rail' | 'side' | null
  let sideDrawer = false;
  let railDrawer = false;
  let savedWanted = 'full';
  let current = null;
  let internal = false;        // true while this file opens or closes the panel itself
  let opener = null;
  const scrim = el('div', 'resp-scrim');
  scrim.hidden = true;
  app.appendChild(scrim);

  function inputs() {
    const rail = q('.pr-rail');
    const cs = window.getComputedStyle(app);
    return {
      width: window.innerWidth,
      sideWanted: sideDrawer ? savedWanted : (app.classList.contains('side-collapsed') ? 'rail' : 'full'),
      panelOpen: app.classList.contains('has-panel'),
      panelW: num(cs.getPropertyValue('--panel-w'), 360),
      railState: !rail ? 'none' : (rail.classList.contains('collapsed') ? 'collapsed' : 'open'),
      railW: num(cs.getPropertyValue('--rail-w'), 320),
    };
  }

  function panelToggle(open) {
    const t = $('panel-toggle');
    if (!t || (t.getAttribute('aria-pressed') === 'true') === open) return;
    internal = true; t.click(); internal = false;
  }

  function setInert(on, except) {
    for (const s of ['.side', '.main', '.page-host']) {
      const e = q(s);
      if (e) e.inert = on && s !== except;
    }
  }

  let railWatched = false;
  function apply() {
    if (!railWatched && q('.pr-rail')) { railWatched = true; watch(q('.pr-rail'), { attributes: true, attributeFilter: ['class'] }); }
    const i = inputs();
    const p = R.plan(i);
    // The sidebar drawer needs the full sidebar; the collapsed class would hide its parts, so it is lifted while the drawer is open.
    if (sideDrawer && p.side !== 'rail') sideDrawer = false;
    if (railDrawer && p.rail !== 'strip') railDrawer = false;
    if (sideDrawer) app.classList.remove('side-collapsed');
    const prev = current;
    current = p;
    // remember the panel per breakpoint, and restore it when this breakpoint was seen before
    if (prev && prev.bp !== p.bp) {
      const m = mem[p.bp];
      if (m) panelToggle(m.panel);
      else if (p.panel === 'drawer') panelToggle(false);
    } else if (!internal && prev) {
      mem[p.bp] = Object.assign({ rail: false }, mem[p.bp], { panel: i.panelOpen });
      saveMem();
    }
    const d = app.dataset;
    d.bp = p.bp;
    d.side = sideDrawer ? 'full' : p.side;
    d.panel = p.panel;
    d.rail = p.rail;
    app.classList.toggle('side-drawer', sideDrawer);
    app.classList.toggle('rail-drawer', railDrawer);
    const next = sideDrawer ? 'side' : (railDrawer ? 'rail' : (p.panel === 'drawer' ? 'panel' : null));
    if (next !== overlay) { overlay = next; paintOverlay(); }
    layoutTop(); layoutComposer(); layoutStepper();
    for (const o of observers) o.takeRecords(); // our own moves are not changes to react to
  }

  function paintOverlay() {
    scrim.hidden = !overlay;
    setInert(!!overlay, overlay === 'side' ? '.side' : null);
    const panel = $('panel'); const rail = q('.pr-rail'); const side = q('.side');
    if (panel) { if (overlay === 'panel') { panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); } else { panel.removeAttribute('role'); panel.removeAttribute('aria-modal'); } }
    if (rail) { if (overlay === 'rail') { rail.setAttribute('role', 'dialog'); rail.setAttribute('aria-modal', 'true'); } else { rail.removeAttribute('role'); rail.removeAttribute('aria-modal'); } }
    if (side) { if (overlay === 'side') { side.setAttribute('role', 'dialog'); side.setAttribute('aria-modal', 'true'); } else { side.removeAttribute('role'); side.removeAttribute('aria-modal'); } }
  }

  function closeOverlay() {
    if (overlay === 'panel') { panelToggle(false); apply(); const t = $('panel-toggle'); if (t) t.focus(); } else if (overlay === 'rail') {
      railDrawer = false; apply(); if (opener && opener.isConnected) opener.focus();
    } else if (overlay === 'side') {
      sideDrawer = false; apply();
      if (savedWanted === 'rail') app.classList.add('side-collapsed');
      const b = q('.sx-side-btn'); if (b) b.focus();
    }
  }
  function openRail(from) {
    if (panelOpenNow()) panelToggle(false);
    opener = from; railDrawer = true; apply();
    const f = q('.pr-filter'); if (f) f.focus();
  }
  const panelOpenNow = () => app.classList.contains('has-panel');
  function openSide() {
    if (panelOpenNow()) panelToggle(false);
    savedWanted = app.classList.contains('side-collapsed') ? 'rail' : 'full';
    sideDrawer = true; railDrawer = false; apply();
    const b = q('.side-new'); if (b) b.focus();
  }

  // -- events ----------------------------------------------------------------------------------
  doc.addEventListener('click', (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    if (t === scrim) { closeOverlay(); return; }
    const strip = t.closest('.pr-strip button');
    if (strip && current && current.rail === 'strip') { e.stopPropagation(); e.preventDefault(); if (overlay === 'rail') closeOverlay(); else openRail(strip); return; }
    if (railDrawer && t.closest('.pr-rail .pr-acts button[title^="Collapse"]')) { e.stopPropagation(); e.preventDefault(); closeOverlay(); return; }
    const sb = t.closest('.sx-side-btn');
    if (sb && R.plan(Object.assign(inputs(), { sideWanted: 'full', panelOpen: false })).side === 'rail') {
      e.stopPropagation(); e.preventDefault();
      if (sideDrawer) closeOverlay(); else openSide();
    }
  }, true);

  doc.addEventListener('keydown', (e) => {
    if (!overlay) return;
    const host = overlay === 'panel' ? $('panel') : (overlay === 'rail' ? q('.pr-rail') : q('.side'));
    if (e.key === 'Escape' && !e.defaultPrevented && !doc.querySelector('dialog[open]')) {
      const a = doc.activeElement;
      if (!a || a === doc.body || (host && host.contains(a))) { e.preventDefault(); e.stopPropagation(); closeOverlay(); }
    } else if (e.key === 'Tab' && host && host.contains(doc.activeElement)) {
      const f = Array.from(host.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')).filter((x) => !x.disabled && x.offsetParent !== null);
      if (!f.length) return;
      if (e.shiftKey && doc.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && doc.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  }, true);

  // a name cut with "..." gets its full text as a tooltip the first time the pointer or the focus reaches it
  function tipFor(target) {
    for (let n = target, k = 0; n && n !== doc.body && k < 4; n = n.parentElement, k += 1) {
      if (n.title || n.hasAttribute('data-no-tip')) return;
      if (n.scrollWidth > n.clientWidth + 1 && window.getComputedStyle(n).textOverflow === 'ellipsis') { const t = (n.textContent || '').trim(); if (t) n.title = t; return; }
    }
  }
  doc.addEventListener('pointerover', (e) => tipFor(e.target), true);
  doc.addEventListener('focusin', (e) => tipFor(e.target), true);

  // -- overflow popovers (top bar "..." and composer "+") -----------------------------------------
  function collapser(cfg) {
    const more = el('button', 'resp-more ' + cfg.cls, cfg.label); more.type = 'button';
    more.setAttribute('aria-label', cfg.aria); more.setAttribute('aria-haspopup', 'dialog'); more.setAttribute('aria-expanded', 'false'); more.title = cfg.aria; more.hidden = true;
    const pop = el('div', 'resp-pop ' + cfg.cls + '-pop'); pop.hidden = true; pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', cfg.aria);
    doc.body.appendChild(pop);
    const homes = new Map();
    function restore() { for (const [node, mark] of homes) { if (mark.parentNode) mark.parentNode.replaceChild(node, mark); } homes.clear(); }
    function close(focus) { pop.hidden = true; more.setAttribute('aria-expanded', 'false'); if (focus) more.focus(); }
    function open() {
      pop.hidden = false; more.setAttribute('aria-expanded', 'true');
      const r = more.getBoundingClientRect();
      pop.style.top = Math.round(r.bottom + 4) + 'px';
      pop.style.left = Math.round(Math.max(8, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8))) + 'px';
      const f = pop.querySelector('button, input, select, a[href]'); if (f) f.focus();
    }
    more.addEventListener('click', () => (pop.hidden ? open() : close(true)));
    doc.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.hidden) { e.preventDefault(); e.stopPropagation(); close(true); } }, true);
    doc.addEventListener('pointerdown', (e) => { if (!pop.hidden && !pop.contains(e.target) && e.target !== more) close(false); }, true);
    const api = {
      more, pop, close, last: null,
      /** items: [{ el, prio }]; avail: width for the items; the node order in `host` is kept. */
      layout(items, avail, gap, moreW) {
        const was = pop.hidden;
        restore();
        const live = items.filter((it) => it.el && it.el.isConnected && it.el.getClientRects().length);
        const sizes = live.map((it) => ({ id: it, w: it.el.getBoundingClientRect().width, prio: it.prio }));
        const fit = R.fitChips(sizes.map((s, k) => ({ id: k, w: s.w, prio: s.prio })), avail, moreW, gap);
        const hide = fit.hidden.map((k) => live[k]).sort((a, b) => a.prio - b.prio);
        for (const it of hide) { const mark = doc.createComment('resp'); it.el.parentNode.replaceChild(mark, it.el); homes.set(it.el, mark); pop.appendChild(it.el); }
        api.last = { avail, sizes: sizes.map((s) => [s.id.el.id || s.id.el.className, Math.round(s.w), s.prio]), hidden: hide.map((h) => h.el.id || h.el.className) };
        more.hidden = !hide.length;
        if (!hide.length) close(false);
        pop.hidden = was || !hide.length;
        return hide.length;
      },
    };
    return api;
  }

  const top = q('.top');
  const topC = top ? collapser({ cls: 'resp-more-top', label: '\u2026', aria: 'More controls' }) : null;
  if (top && topC) { const t = $('panel-toggle'); top.insertBefore(topC.more, t); }
  function layoutTop() {
    if (!top || !topC || !top.clientWidth) return; // a full page hides the top bar: measure again when it comes back
    const ids = [['sx-side-btn', 0], ['backend-chip', 0], ['model-meta', 4], [null, 2, '.access'], ['agents-switch', 3], ['usage-meta', 6], ['memory-meta', 7], ['panel-toggle', 0]];
    const items = ids.map(([id, prio, sel]) => ({ el: sel ? q(sel) : (id === 'sx-side-btn' ? q('.sx-side-btn') : $(id)), prio }));
    const kbd = q('.sx-kbd'); if (kbd) items.push({ el: kbd, prio: 5 });
    const bell = q('.sx-bell'); if (bell) items.push({ el: bell, prio: 0 });
    const cs = window.getComputedStyle(top);
    const avail = top.clientWidth - num(cs.paddingLeft, 0) - num(cs.paddingRight, 0);
    topC.pop.classList.add('resp-pop-top');
    topC.layout(items, avail, 16, 32);
  }

  const comp = $('composer');
  const row = q('.composer-row');
  const plusC = row ? collapser({ cls: 'resp-more-tools', label: '+', aria: 'More tools' }) : null;
  if (row && plusC) row.insertBefore(plusC.more, row.firstChild);
  function layoutComposer() {
    if (!row || !plusC || !row.clientWidth) return;
    const tools = Array.from(row.children).filter((c) => c !== plusC.more && !c.matches('#send, #stop, .composer-hint') && c.nodeType === 1);
    const ranks = { attach: 1, 'team-toggle': 2, 'side-open': 3, 'compare-btn': 4 };
    const items = tools.map((t, k) => ({ el: t, prio: ranks[t.id] || (t.classList.contains('team-toggle') ? 2 : 5 + k) }));
    // tools shown inline only while Send/Stop and a readable hint fit next to them
    const send = $('send'); const stop = $('stop');
    const fixed = (send ? send.getBoundingClientRect().width : 72) + (stop && !stop.hidden ? stop.getBoundingClientRect().width + 8 : 0) + 8;
    const cs = window.getComputedStyle(row);
    const avail = row.clientWidth - num(cs.paddingLeft, 0) - num(cs.paddingRight, 0) - fixed - 160;
    plusC.layout(items, avail, 8, 32);
  }

  // -- stepper pill ----------------------------------------------------------------------------
  const stepper = $('stepper');
  const pill = el('li', 'resp-phase'); const pillBtn = el('button', 'resp-phase-btn'); pillBtn.type = 'button'; pillBtn.setAttribute('aria-haspopup', 'dialog'); pillBtn.setAttribute('aria-expanded', 'false'); pill.appendChild(pillBtn);
  const phasePop = el('div', 'resp-pop resp-phase-pop'); phasePop.hidden = true; phasePop.setAttribute('role', 'dialog'); phasePop.setAttribute('aria-label', 'Team lifecycle');
  doc.body.appendChild(phasePop);
  function closePhase(focus) { phasePop.hidden = true; pillBtn.setAttribute('aria-expanded', 'false'); if (focus) pillBtn.focus(); }
  pillBtn.addEventListener('click', () => {
    if (!phasePop.hidden) { closePhase(true); return; }
    phasePop.textContent = '';
    const lis = Array.from(stepper.querySelectorAll('li:not(.resp-phase)'));
    const ol = el('ol', 'resp-phase-list');
    for (const li of lis) { const c = el('li', li.className, li.textContent.trim()); if (li.classList.contains('now')) c.setAttribute('aria-current', 'step'); ol.appendChild(c); }
    phasePop.appendChild(ol); phasePop.hidden = false; pillBtn.setAttribute('aria-expanded', 'true');
    const r = pillBtn.getBoundingClientRect();
    phasePop.style.top = Math.round(r.bottom + 4) + 'px'; phasePop.style.left = Math.round(Math.max(8, Math.min(r.left, window.innerWidth - phasePop.offsetWidth - 8))) + 'px';
  });
  doc.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !phasePop.hidden) { e.preventDefault(); e.stopPropagation(); closePhase(true); } }, true);
  doc.addEventListener('pointerdown', (e) => { if (!phasePop.hidden && !phasePop.contains(e.target) && e.target !== pillBtn) closePhase(false); }, true);
  function layoutStepper() {
    if (!stepper) return;
    const lis = Array.from(stepper.querySelectorAll('li:not(.resp-phase)'));
    const names = lis.map((li) => li.textContent.replace(/^\s*\d+\s*/, '').trim());
    const now = lis.findIndex((li) => li.classList.contains('now'));
    pillBtn.textContent = R.phasePill(names, now < 0 ? null : now);
    if (pill.parentNode !== stepper) stepper.insertBefore(pill, stepper.firstChild);
    stepper.dataset.mode = current && (current.bp === 'md' || current.bp === 'sm' || current.chat < 760) ? 'pill' : 'full';
    if (stepper.dataset.mode === 'full') closePhase(false);
  }
  const observers = [];
function watch(node, opts) { if (!node) return; const o = new MutationObserver(schedule); o.observe(node, opts); observers.push(o); }
watch(stepper, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });

  // -- wiring ----------------------------------------------------------------------------------
  let queued = false;
  let settle = 0;
  let lastError = null;
  function safe() { try { apply(); lastError = null; } catch (e) { lastError = String((e && e.stack) || e); } }
  // timers, not requestAnimationFrame: frames pause in a hidden or occluded window; the second pass catches fonts and panels that finish late
  function schedule() { if (queued) return; queued = true; window.setTimeout(() => { queued = false; safe(); stepperGuard(); }, 16); window.clearTimeout(settle); settle = window.setTimeout(safe, 250); }
  function stepperGuard() { if (stepper && stepper.firstChild !== pill) stepper.insertBefore(pill, stepper.firstChild); }
  window.addEventListener('resize', schedule);
  // Some changes raise no event (a zoom factor, the app font size, a page that hides the top bar): a cheap signature check catches them.
  let lastSig = '';
  window.setInterval(() => {
    const s = [window.innerWidth, window.innerHeight, top && top.clientWidth, row && row.clientWidth, doc.documentElement.dataset.font, window.devicePixelRatio].join();
    if (s !== lastSig) { lastSig = s; schedule(); }
  }, 300);
  watch(app, { attributes: true, attributeFilter: ['class', 'style'] });
  watch(top, { childList: true, subtree: true, characterData: true });
  if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(schedule); if (top) ro.observe(top); if (row) ro.observe(row); }
  // the textarea grows with its text up to 40% of the window height (app.js asks jadeResp.composerMax)
  window.jadeApp = window.jadeApp || {};
  window.jadeApp.resp = { error: () => lastError, top: () => topC && topC.last, plan: () => current, apply, closeOverlay, overlay: () => overlay };
  // first paint: remember what the sidebar wanted before the layout touches it
  savedWanted = app.classList.contains('side-collapsed') ? 'rail' : 'full';
  apply();
  void comp;
}());
