/* Jade Desktop: pure helpers of the Devices page, shared by the renderer and the main process (UMD, no DOM, no Node).
   Where a picture is drawn inside a box, and how a click or a drag on that picture becomes a tap or a swipe on the device. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = lib;
  else root.jadeDevicesCore = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const TAP_SLOP = 8; // pane pixels: a press that moves less than this is a tap

  /** The largest rectangle with the picture's shape that fits the box, centered (what object-fit: contain draws). */
  function fitRect(picW, picH, boxW, boxH) {
    if (!(picW > 0 && picH > 0 && boxW > 0 && boxH > 0)) return null;
    const k = Math.min(boxW / picW, boxH / picH);
    const w = picW * k;
    const h = picH * k;
    return { x: (boxW - w) / 2, y: (boxH - h) / 2, w, h };
  }

  /** A point in the pane (box) to a point on the device screen, rounded to whole device pixels. null when it is outside the picture. */
  function paneToDevice(px, py, pane, device) {
    if (!pane || !device) return null;
    const r = fitRect(device.w, device.h, pane.w, pane.h);
    if (!r || !Number.isFinite(px) || !Number.isFinite(py)) return null;
    if (px < r.x || py < r.y || px > r.x + r.w || py > r.y + r.h) return null;
    const x = Math.min(device.w - 1, Math.max(0, Math.round(((px - r.x) / r.w) * device.w)));
    const y = Math.min(device.h - 1, Math.max(0, Math.round(((py - r.y) / r.h) * device.h)));
    return { x, y };
  }

  /** A press and a release in the pane: a tap, a swipe, or null when either end is outside the picture. */
  function gesture(down, up, pane, device) {
    if (!down || !up) return null;
    const a = paneToDevice(down.x, down.y, pane, device);
    const b = paneToDevice(up.x, up.y, pane, device);
    if (!a || !b) return null;
    if (Math.hypot(up.x - down.x, up.y - down.y) < TAP_SLOP) return { kind: 'tap', x: a.x, y: a.y };
    const ms = Math.max(80, Math.min(2000, Math.round((up.t || 0) - (down.t || 0)) || 250));
    return { kind: 'swipe', x1: a.x, y1: a.y, x2: b.x, y2: b.y, ms };
  }

  return { fitRect, paneToDevice, gesture, TAP_SLOP };
}));
