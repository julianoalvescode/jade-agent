/* Jade Desktop: the responsive layout rules as pure functions (no DOM), so responsive.js only applies what these return and the rules are
   unit-tested without a window.
   Breakpoints by window width: xl >= 1600, lg 1280-1599, md 1024-1279, sm < 1024 (minimum window 880x600).
   Docked columns: left sidebar (256 px, or a 56 px icon rail), side panel, Projects rail. The chat column keeps at least 520 px.
   What gives way first when the chat is too narrow: Projects rail -> 40 px strip (its list opens as a drawer), sidebar -> icon rail,
   side panel -> overlay drawer. Under 1280 px the panel is always a drawer and an open rail is a strip, so at most two columns are docked. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else root.jadeResp = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const CHAT_MIN = 520;
  const CHAT_LINE_MAX = 760;
  const SIDE_FULL = 256;
  const SIDE_RAIL = 56;
  const STRIP = 40;
  const DOCK_ALL_FROM = 1280;
  const BREAKPOINTS = [['xl', 1600], ['lg', 1280], ['md', 1024], ['sm', 0]];

  const breakpoint = (w) => (BREAKPOINTS.find(([, min]) => w >= min) || BREAKPOINTS[3])[0];

  /** Which column is docked, a strip, a drawer or an icon rail for this window.
   *  in: { width, sideWanted: 'full'|'rail', panelOpen, panelW, railState: 'none'|'collapsed'|'open', railW }
   *  out: { bp, side: 'full'|'rail', panel: 'closed'|'docked'|'drawer', rail: 'none'|'strip'|'docked', chat, docked } */
  function plan(i) {
    const width = Math.max(0, Math.round(i.width) || 0);
    const bp = breakpoint(width);
    const panelW = Math.max(240, i.panelW || 360);
    const railW = Math.max(STRIP, i.railW || 320);
    let side = bp === 'sm' || i.sideWanted === 'rail' ? 'rail' : 'full';
    let panel = !i.panelOpen ? 'closed' : (width < DOCK_ALL_FROM ? 'drawer' : 'docked');
    let rail = i.railState === 'open' ? (width < DOCK_ALL_FROM ? 'strip' : 'docked') : (i.railState === 'collapsed' ? 'strip' : 'none');
    const chatW = () => width - (side === 'full' ? SIDE_FULL : SIDE_RAIL) - (panel === 'docked' ? panelW : 0)
      - (rail === 'docked' ? railW : (rail === 'strip' ? STRIP : 0));
    if (chatW() < CHAT_MIN && rail === 'docked') rail = 'strip';
    if (chatW() < CHAT_MIN && side === 'full') side = 'rail';
    if (chatW() < CHAT_MIN && panel === 'docked') panel = 'drawer';
    const docked = 1 + (panel === 'docked' ? 1 : 0) + (rail === 'docked' ? 1 : 0);
    return { bp, side, panel, rail, chat: chatW(), docked };
  }

  /** Top bar chips: hide the least important first until the rest fit next to the "..." button.
   *  items: [{ id, w, prio }] (a lower prio number is more important, 0 is never hidden); returns { shown: ids in original order, hidden: ids }. */
  function fitChips(items, avail, moreW, gap) {
    const g = gap === undefined ? 8 : gap;
    const total = (list) => list.reduce((a, c, k) => a + c.w + (k ? g : 0), 0);
    let keep = items.slice();
    const hidden = [];
    if (total(keep) <= avail) return { shown: keep.map((c) => c.id), hidden };
    const byLeast = items.filter((c) => c.prio > 0).sort((a, b) => b.prio - a.prio); // prio 0 is pinned: never hidden
    for (const c of byLeast) {
      keep = keep.filter((k) => k !== c);
      hidden.push(c.id);
      if (total(keep) + (keep.length ? g : 0) + moreW <= avail) break;
    }
    return { shown: keep.map((c) => c.id), hidden };
  }

  /** "Phase 5/7 BUILD": the compact stepper. phase is the index in `phases` (the stepper shows the same index), null before the first phase. */
  function phasePill(phases, phase) {
    const last = Math.max(0, phases.length - 1);
    if (phase === null || phase === undefined || phase < 0 || phase >= phases.length) return 'Phase -/' + last;
    return 'Phase ' + phase + '/' + last + ' ' + phases[phase];
  }

  /** Remembered drawer state per breakpoint: { sm: { panel: true } }. Unknown breakpoints and non-booleans are dropped. */
  function readMemory(raw) {
    let o = null;
    try { o = JSON.parse(raw); } catch { o = null; }
    const out = {};
    if (!o || typeof o !== 'object') return out;
    for (const [bp] of BREAKPOINTS) if (o[bp] && typeof o[bp] === 'object') out[bp] = { panel: o[bp].panel === true, rail: o[bp].rail === true };
    return out;
  }

  /** The textarea height: grows with the text up to 40% of the window height (never below one row). */
  const composerMax = (viewportH) => Math.max(48, Math.floor((viewportH || 0) * 0.4));

  return { plan, fitChips, phasePill, readMemory, composerMax, breakpoint, BREAKPOINTS, CHAT_MIN, CHAT_LINE_MAX, SIDE_FULL, SIDE_RAIL, STRIP };
}));
