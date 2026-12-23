'use strict';
// Halftone avatar banner, same drawing as the site's "A role for every task" art (site/script.js).
// Draws window.JADE_AVATAR (a data: URL) into every [data-art="avatar-wide"] box. No dependencies.
(function () {
  const DOT = '#b9b9d6';
  const RED = '#ff3a1e';
  const BG = '#1f1fff';

  const sample = (cols, rows, paint) => {
    const s = document.createElement('canvas');
    s.width = cols; s.height = rows;
    const c = s.getContext('2d', { willReadFrequently: true });
    c.fillStyle = '#000'; c.fillRect(0, 0, cols, rows);
    paint(c, cols, rows);
    return c.getImageData(0, 0, cols, rows).data;
  };

  const halftone = (canvas, data, cols, rows, cell) => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = cols * cell, h = rows * cell;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    const c = canvas.getContext('2d');
    c.scale(dpr, dpr);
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

  // The wide banner keeps the face and hood, cropped from the top (600x800 source).
  const drawAvatar = (c, w, h) => {
    const iw = 600, ih = 800, sh = iw * (h / w), sy = 190;
    c.drawImage(avatar, 0, sy, iw, Math.min(sh, ih - sy), 0, 0, w, h);
  };

  const render = async (el) => {
    const canvas = el.querySelector('canvas');
    const box = el.getBoundingClientRect();
    if (!canvas || !box.width || !box.height) return;
    const cell = Number(el.dataset.cell) || (box.width > 400 ? 6 : 4);
    const cols = Math.round(box.width / cell), rows = Math.round(box.height / cell);
    try {
      if (!(await ready)) throw new Error('avatar');
      halftone(canvas, sample(cols, rows, drawAvatar), cols, rows, box.width / cols);
      el.classList.remove('no-canvas');
    } catch {
      el.classList.add('no-canvas');
    }
  };

  const renderAll = () => document.querySelectorAll('[data-art="avatar-wide"]').forEach(render);
  window.jadeHalftone = renderAll;
  renderAll();
  let timer;
  window.addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(renderAll, 150); });
}());
