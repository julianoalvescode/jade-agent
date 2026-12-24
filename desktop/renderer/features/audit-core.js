/* Jade Desktop: the responsive audit. Small pure helpers (rect maths, no DOM) plus run(doc, win), which walks the live DOM and returns
   findings: { kind, el, detail }. Used by the evidence tour (src/resp-tour.js injects this file into the page); the helpers are
   unit-tested in test/resp.test.js. Kinds: viewport-overflow, clipped-content, overlap, clipped-text, small-target.
   Opt out for one element with data-audit-ignore (for example a canvas that is drawn bigger on purpose). */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else root.jadeAudit = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const MIN_TARGET = 32;
  const TOL = 1;

  const intersect = (a, b) => {
    const left = Math.max(a.left, b.left), top = Math.max(a.top, b.top), right = Math.min(a.right, b.right), bottom = Math.min(a.bottom, b.bottom);
    return { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
  };
  /** True when the two rects share more than `min` px in both directions. */
  const rectsOverlap = (a, b, min) => { const i = intersect(a, b); const m = min === undefined ? 2 : min; return i.width > m && i.height > m; };
  /** True when `inner` sticks out of `outer` on the left or the right by more than the tolerance. */
  const sticksOutX = (inner, outer, tol) => { const t = tol === undefined ? TOL : tol; return inner.right > outer.right + t || inner.left < outer.left - t; };
  /** A control is too small to hit: height under 32, or width under 32 for an icon-only control (no text). */
  const isSmallTarget = (rect, hasText, min) => { const m = min || MIN_TARGET; return rect.height < m - 0.5 || (!hasText && rect.width < m - 0.5); };
  /** Text is cut without an ellipsis: wider than its box, the box hides overflow and does not draw "...". */
  const isClippedText = (s) => s.scrollWidth > s.clientWidth + 1 && (s.overflowX === 'hidden' || s.overflowX === 'clip') && s.textOverflow !== 'ellipsis' && !s.lineClamp;
  const clips = (overflow) => overflow === 'hidden' || overflow === 'clip' || overflow === 'auto' || overflow === 'scroll';

  function run(doc, win) {
    const out = [];
    const W = win.innerWidth, H = win.innerHeight;
    const cs = (e) => win.getComputedStyle(e);
    const tag = (e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '');
    const hasText = (e) => !!(e.textContent || '').trim();
    const vis = (e) => {
      const r = e.getBoundingClientRect(); const s = cs(e);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !e.closest('[hidden], [data-audit-ignore], .sr-only, dialog:not([open]), details:not([open]) > :not(summary)');
    };
    const add = (kind, e, detail) => out.push({ kind, el: tag(e), detail });
    const root = doc.documentElement;
    if (root.scrollWidth > W + TOL) out.push({ kind: 'viewport-overflow', el: 'html', detail: 'page scrolls sideways: ' + root.scrollWidth + ' > ' + W });
    if (doc.body.scrollHeight > H + TOL) out.push({ kind: 'viewport-overflow', el: 'body', detail: 'page scrolls vertically: ' + doc.body.scrollHeight + ' > ' + H });

    // the part of an element that is actually on screen: its rect cut by every ancestor that clips
    const visible = (e) => {
      let r = e.getBoundingClientRect();
      r = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      for (let p = e.parentElement; p; p = p.parentElement) {
        const s = cs(p);
        if (clips(s.overflowX) || clips(s.overflowY)) { const pr = p.getBoundingClientRect(); r = { left: Math.max(r.left, clips(s.overflowX) ? pr.left : -1e9), right: Math.min(r.right, clips(s.overflowX) ? pr.right : 1e9), top: Math.max(r.top, clips(s.overflowY) ? pr.top : -1e9), bottom: Math.min(r.bottom, clips(s.overflowY) ? pr.bottom : 1e9) }; }
      }
      r.width = r.right - r.left; r.height = r.bottom - r.top;
      return r;
    };
    // the layer an element lives in: overlays (fixed drawers, dialogs, menus) are compared only with their own contents
    const layer = (e) => { for (let p = e; p && p !== doc.body; p = p.parentElement) { if (p.tagName === 'DIALOG' || cs(p).position === 'fixed') return p; } return doc.body; };

    const all = Array.from(doc.body.querySelectorAll('*')).filter(vis);
    for (const e of all) {
      const r = e.getBoundingClientRect(); const s = cs(e);
      // content that leaves the window (unless an ancestor scrolls or clips it on purpose, which visible() reflects)
      if (s.position !== 'fixed' && s.position !== 'absolute') {
        const v = visible(e);
        if (v.width > 0 && (v.right > W + TOL || v.left < -TOL)) add('viewport-overflow', e, 'x ' + Math.round(v.left) + '..' + Math.round(v.right) + ' of ' + W);
      }
      // content cut by a parent that hides overflow (scrolling parents are fine)
      let par = e.parentElement;
      while (par && par !== doc.body) { const o = cs(par).overflowX; if (o === 'hidden' || o === 'clip' || o === 'auto' || o === 'scroll') break; par = par.parentElement; } // the nearest ancestor that clips or scrolls
      if (par && par !== doc.body && s.position !== 'fixed' && s.position !== 'absolute') {
        const ps = cs(par);
        if ((ps.overflowX === 'hidden' || ps.overflowX === 'clip') && ps.display !== 'inline') {
          const pr = par.getBoundingClientRect();
          if (sticksOutX(r, pr, 2) && !e.matches('canvas, svg, img, .art-img') && hasText(e) && s.textOverflow !== 'ellipsis' && ps.textOverflow !== 'ellipsis') add('clipped-content', e, 'cut by ' + tag(par) + ' (' + Math.round(r.right - pr.right) + ' px)');
        }
      }
      // a row or grid whose children together are wider than the row (they spill into its padding or out of it)
      if (s.overflowX === 'visible' && (s.display === 'flex' || s.display === 'inline-flex' || s.display === 'grid') && e.children.length && !e.closest('.monaco-editor')) {
        const content = r.right - (parseFloat(s.paddingRight) || 0) - (parseFloat(s.borderRightWidth) || 0);
        const spill = Array.from(e.children).find((c) => { const cs2 = cs(c); if (cs2.position === 'absolute' || cs2.position === 'fixed' || cs2.display === 'none') return false; const cr = c.getBoundingClientRect(); return cr.width > 0 && cr.right > content + 2; });
        if (spill) add('overflowing-container', e, tag(spill) + ' ends ' + Math.round(spill.getBoundingClientRect().right - content) + ' px past the box');
      }
      // text cut without an ellipsis
      if (Array.from(e.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim()) && isClippedText({ scrollWidth: e.scrollWidth, clientWidth: e.clientWidth, overflowX: s.overflowX, textOverflow: s.textOverflow, lineClamp: s.webkitLineClamp && s.webkitLineClamp !== 'none' })) {
        add('clipped-text', e, '"' + e.textContent.trim().slice(0, 32) + '"');
      }
    }

    const inter = all.filter((e) => e.matches('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=radio], [role=menuitem], summary'));
    // buttons under 32 px (a checkbox or radio in a label is hit through its label)
    for (const e of inter) {
      if (e.matches('input[type=checkbox], input[type=radio]') && e.closest('label')) continue;
      if (e.closest('.monaco-editor, .sx-row .sx-main, nav.side-nav.mini')) continue;
      if (e.matches('a[href]') && cs(e).display === 'inline') continue; // an inline link inside a sentence
      const v = visible(e);
      if (v.width <= 0 || v.height <= 0) continue;
      const r = e.getBoundingClientRect();
      if (isSmallTarget(r, hasText(e) && !e.matches('.icon-btn, .pr-btn'))) add('small-target', e, Math.round(r.width) + 'x' + Math.round(r.height) + ' ' + (e.getAttribute('aria-label') || e.title || e.textContent.trim().slice(0, 20)));
    }
    // two controls drawn on top of each other
    const rects = inter.map((e) => ({ e, v: visible(e), l: layer(e) })).filter((x) => x.v.width > 0 && x.v.height > 0);
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        const a = rects[i], b = rects[j];
        if (a.l !== b.l || a.e.contains(b.e) || b.e.contains(a.e)) continue;
        if (rectsOverlap(a.v, b.v, 2)) add('overlap', a.e, 'with ' + tag(b.e));
      }
    }
    // one finding per kind and element
    const seen = new Set();
    return out.filter((f) => { const k = f.kind + '|' + f.el + '|' + f.detail; if (seen.has(k)) return false; seen.add(k); return true; });
  }

  return { run, intersect, rectsOverlap, sticksOutX, isSmallTarget, isClippedText, MIN_TARGET };
}));
