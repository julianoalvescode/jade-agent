'use strict';
// Halftone avatar banner, same drawing as the site's "A role for every task" art (site/script.js).
// Draws window.JADE_AVATAR (a data: URL) into every [data-art="avatar-wide"] box and, via jadeHalftone.face(),
// into small square faces ([data-art="avatar-face"]). No dependencies.
(function () {
  // The art takes its colors from the theme (--ht-dot, --ht-eye, --ht-bg) each time it is drawn, so a theme change repaints it.
  const tok = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  // Pure helpers (unit-tested): the face is a square crop of the 600x800 art, on a grid of about 2 px cells.
  const FACE_CROP = { x: 10, y: 110, size: 580 }; // the gem is centred at 300,400 in the 600x800 art
  const faceGrid = (size, cell) => {
    const n = Math.max(4, Math.round(size / (cell || 2)));
    return { cols: n, rows: n, cell: size / n };
  };
  const dprOf = (v) => Math.min(Math.max(Number(v) || 1, 1), 2);
  if (typeof window === 'undefined') { module.exports = { faceGrid, dprOf, FACE_CROP }; return; }

  const sample = (cols, rows, paint) => {
    const s = document.createElement('canvas');
    s.width = cols; s.height = rows;
    const c = s.getContext('2d', { willReadFrequently: true });
    c.fillRect(0, 0, cols, rows); // the default fill is black: the opaque base the art is sampled on, never shown
    paint(c, cols, rows);
    return c.getImageData(0, 0, cols, rows).data;
  };

  const halftone = (canvas, data, cols, rows, cell) => {
    const dpr = dprOf(window.devicePixelRatio);
    const w = cols * cell, h = rows * cell;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    const c = canvas.getContext('2d');
    c.scale(dpr, dpr);
    const BG = tok('--ht-bg'); const DOT = tok('--ht-dot'); const RED = tok('--ht-eye');
    c.fillStyle = BG; c.fillRect(0, 0, w, h);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = (y * cols + x) * 4, r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3] / 255;
        const lum = ((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255) * a;
        const red = r > 170 && g < 120 && b < 120 && a > 0.5;
        const k = red ? 1 : Math.min(1, Math.max(0, (lum - 0.08) * 1.25)) ** 0.9;
        if (k < 0.04) continue;
        c.fillStyle = red ? RED : DOT;
        c.beginPath(); c.arc((x + 0.5) * cell, (y + 0.5) * cell, (cell / 2) * 1.05 * Math.sqrt(k), 0, 7); c.fill();
      }
    }
  };

  const avatar = new Image();
  const ready = new Promise((resolve) => {
    if (!window.JADE_AVATAR) { resolve(false); return; }
    avatar.onload = () => resolve(true); avatar.onerror = () => resolve(false);
    avatar.src = window.JADE_AVATAR;
  });

  // The wide banner keeps the classic hooded art (window.JADE_BANNER), cropped on the face and hood like the site.
  const banner = new Image();
  const bannerReady = new Promise((resolve) => {
    if (!window.JADE_BANNER) { resolve(false); return; }
    banner.onload = () => resolve(true); banner.onerror = () => resolve(false);
    banner.src = window.JADE_BANNER;
  });
  const drawAvatar = (c, w, h) => {
    const iw = 600, ih = 800, sh = iw * (h / w), sy = 190;
    c.drawImage(banner, 0, sy, iw, Math.min(sh, ih - sy), 0, 0, w, h);
  };

  const render = async (el) => {
    const canvas = el.querySelector('canvas');
    const box = el.getBoundingClientRect();
    if (!canvas || !box.width || !box.height) return;
    const cell = Number(el.dataset.cell) || (box.width > 400 ? 6 : 4);
    const cols = Math.round(box.width / cell), rows = Math.round(box.height / cell);
    try {
      if (!(await bannerReady)) throw new Error('banner');
      halftone(canvas, sample(cols, rows, drawAvatar), cols, rows, box.width / cols);
      el.classList.remove('no-canvas');
    } catch {
      el.classList.add('no-canvas');
    }
  };

  // Square face for small avatars: it needs no layout, only data-size (px).
  const renderFace = async (el) => {
    const canvas = el.querySelector('canvas');
    const size = Number(el.dataset.size) || 40;
    if (!canvas) return;
    const { cols, rows, cell } = faceGrid(size, Number(el.dataset.cell) || 2);
    try {
      if (!(await ready)) throw new Error('avatar');
      const paint = (c, w, h) => c.drawImage(avatar, FACE_CROP.x, FACE_CROP.y, FACE_CROP.size, FACE_CROP.size, 0, 0, w, h);
      halftone(canvas, sample(cols, rows, paint), cols, rows, cell);
      canvas.style.width = canvas.style.height = size + 'px';
      el.classList.remove('no-canvas');
    } catch {
      el.classList.add('no-canvas');
    }
  };
  const faces = new Set();
  const face = (size) => {
    const el = document.createElement('div');
    el.className = 'art face';
    el.dataset.art = 'avatar-face';
    el.dataset.size = String(size || 40);
    el.style.width = el.style.height = (size || 40) + 'px';
    el.setAttribute('aria-hidden', 'true');
    const img = document.createElement('img');
    img.className = 'art-img'; img.src = 'assets/jade-avatar.svg'; img.alt = '';
    el.append(document.createElement('canvas'), img);
    faces.add(el);
    renderFace(el);
    return el;
  };
  const renderFaces = () => faces.forEach((el) => { if (el.isConnected) renderFace(el); else faces.delete(el); });

  const renderAll = () => { document.querySelectorAll('[data-art="avatar-wide"]').forEach(watch); renderFaces(); };
  // Self-healing: a banner drawn while it had no size (hidden page, empty state added later, window resized) is drawn again as soon as
  // it has a size. Without this the plain avatar image stayed on screen after a layout change.
  const sized = new WeakMap();
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => entries.forEach((en) => {
    const el = en.target, w = Math.round(en.contentRect.width), h = Math.round(en.contentRect.height);
    const last = sized.get(el);
    if (w && h && (!last || last[0] !== w || last[1] !== h)) { sized.set(el, [w, h]); render(el); }
  })) : null;
  function watch(el) { if (ro && !sized.has(el)) { sized.set(el, [0, 0]); ro.observe(el); } render(el); }
  if (typeof MutationObserver === 'function') {
    new MutationObserver((list) => {
      for (const m of list) for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches && n.matches('[data-art="avatar-wide"]')) watch(n);
        else if (n.querySelectorAll) n.querySelectorAll('[data-art="avatar-wide"]').forEach(watch);
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  }
  renderAll.face = face;
  renderAll.render = (el) => (el.dataset.art === 'avatar-face' ? renderFace(el) : render(el));
  window.jadeHalftone = renderAll;
  renderAll();
  window.addEventListener('jade-theme', renderAll);
  let timer;
  window.addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(renderAll, 150); });
  // A change of display density (moving the window to another screen) needs a fresh, sharper draw.
  const watchDpr = () => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia('(resolution: ' + (window.devicePixelRatio || 1) + 'dppx)');
    mq.addEventListener('change', () => { renderAll(); watchDpr(); }, { once: true });
  };
  watchDpr();
}());