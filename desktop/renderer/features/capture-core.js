/* Jade Desktop: screen capture, the pure part: turning a drag on the preview into a crop rectangle in real picture pixels. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else root.jadeCaptureCore = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const MIN = 8; // px on the picture: smaller than this is a click, not a crop
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  /** Two drag points -> a rectangle inside `box` ({w,h}) of the preview, or null for a click. */
  function dragRect(a, b, box) {
    if (!a || !b || !box || !(box.w > 0) || !(box.h > 0)) return null;
    const x1 = clamp(Math.min(a.x, b.x), 0, box.w); const x2 = clamp(Math.max(a.x, b.x), 0, box.w);
    const y1 = clamp(Math.min(a.y, b.y), 0, box.h); const y2 = clamp(Math.max(a.y, b.y), 0, box.h);
    const r = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    return r.w < MIN || r.h < MIN ? null : r;
  }

  /** Preview rectangle -> rectangle in the real picture (rounded, never outside it). */
  function toPicture(r, box, pic) {
    if (!r) return { x: 0, y: 0, w: pic.w, h: pic.h };
    const kx = pic.w / box.w; const ky = pic.h / box.h;
    const x = clamp(Math.round(r.x * kx), 0, pic.w - 1); const y = clamp(Math.round(r.y * ky), 0, pic.h - 1);
    return { x, y, w: clamp(Math.round(r.w * kx), 1, pic.w - x), h: clamp(Math.round(r.h * ky), 1, pic.h - y) };
  }

  /** Size of the preview: the picture scaled down to fit `max`, never up. */
  function fit(pic, max) {
    const k = Math.min(1, max.w / pic.w, max.h / pic.h);
    return { w: Math.max(1, Math.round(pic.w * k)), h: Math.max(1, Math.round(pic.h * k)) };
  }

  return { MIN, dragRect, toPicture, fit };
}));
