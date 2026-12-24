// Mobile menu, session tabs, copy buttons and generated halftone art. No dependencies.
(() => {
  const toggle = document.querySelector('[data-nav-toggle]');
  const links = document.querySelector('[data-nav-links]');
  const setOpen = (open) => {
    links.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));
  };
  toggle.addEventListener('click', () => setOpen(!links.classList.contains('is-open')));
  links.addEventListener('click', (event) => { if (event.target.closest('a')) setOpen(false); });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && links.classList.contains('is-open')) {
      setOpen(false);
      toggle.focus();
    }
  });

  // Session tabs: WAI-ARIA tabs with roving tabindex (vertical list, so Up/Down and Left/Right both work).
  document.querySelectorAll('[data-demo]').forEach((demo) => {
    const tabs = Array.from(demo.querySelectorAll('[role="tab"]'));
    const select = (tab, focus) => {
      tabs.forEach((other) => {
        const selected = other === tab;
        other.setAttribute('aria-selected', String(selected));
        other.tabIndex = selected ? 0 : -1;
        document.getElementById(other.getAttribute('aria-controls')).hidden = !selected;
      });
      if (focus) tab.focus();
    };
    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => select(tab, false));
      tab.addEventListener('keydown', (event) => {
        const last = tabs.length - 1;
        const prev = index === 0 ? last : index - 1;
        const next = index === last ? 0 : index + 1;
        const target = { ArrowRight: next, ArrowDown: next, ArrowLeft: prev, ArrowUp: prev, Home: 0, End: last }[event.key];
        if (target === undefined) return;
        event.preventDefault();
        select(tabs[target], true);
      });
    });
  });

  // Open the macOS and Linux steps for visitors on those systems. Windows stays the default.
  if (/Mac|Linux|X11/i.test(navigator.userAgent) && !/Windows/i.test(navigator.userAgent)) {
    const nix = document.getElementById('tab-nix');
    if (nix) nix.click();
  }

  // CLI terminal: lines appear one by one when it scrolls into view. Static when motion is reduced or the browser
  // cannot observe scrolling. The whole run is under 5 seconds, so it needs no pause control.
  document.querySelectorAll('[data-term]').forEach((term) => {
    const lines = Array.from(term.querySelectorAll('.ln'));
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (calm || !('IntersectionObserver' in window)) return;
    lines.forEach((line) => line.classList.add('ln-wait'));
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      seen.disconnect();
      lines.forEach((line, index) => setTimeout(() => line.classList.remove('ln-wait'), index * 70));
    }, { threshold: 0.25 });
    seen.observe(term);
  });

  document.querySelectorAll('[data-copy]').forEach((button) => {
    button.addEventListener('click', async () => {
      const code = button.parentElement.querySelector('code').innerText;
      try {
        await navigator.clipboard.writeText(code);
        button.textContent = 'Copied';
      } catch {
        button.textContent = 'Press Ctrl+C';
      }
      setTimeout(() => { button.textContent = 'Copy'; }, 2000);
    });
  });

  // ---- Halftone art: every image is drawn by code, so there is nothing to license. ----
  const DOT = '#b9b9d6';
  const RED = '#ff3a1e';

  // Small seeded generator so the scenes look the same on every load.
  const rng = (seed) => () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };

  // Scenes are drawn white on black; luminance becomes dot size.
  const scenes = {
    rays(c, w, h) {
      const cx = w / 2, cy = h / 2, r = Math.hypot(w, h) / 2;
      for (let i = 0; i < 120; i++) {
        const a = (i / 120) * Math.PI * 2, len = r * (0.55 + 0.45 * ((i * 7) % 5) / 4);
        c.strokeStyle = `rgba(255,255,255,${0.35 + 0.5 * ((i * 3) % 4) / 3})`;
        c.lineWidth = w / 220;
        c.beginPath(); c.moveTo(cx + Math.cos(a) * w * 0.12, cy + Math.sin(a) * w * 0.12);
        c.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len); c.stroke();
      }
      const g = c.createRadialGradient(cx, cy, 0, cx, cy, w * 0.2);
      g.addColorStop(0, '#fff'); g.addColorStop(0.7, 'rgba(255,255,255,0.8)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g; c.beginPath(); c.arc(cx, cy, w * 0.2, 0, 7); c.fill();
    },
    orbits(c, w, h) {
      const cx = w / 2, cy = h / 2;
      c.lineWidth = w / 120;
      for (let i = 0; i < 6; i++) {
        c.strokeStyle = `rgba(255,255,255,${0.35 + i * 0.1})`;
        c.beginPath(); c.ellipse(cx, cy, w * (0.18 + i * 0.05), w * (0.08 + i * 0.025), (i * Math.PI) / 7, 0, 7); c.stroke();
        const a = i * 1.7, rx = w * (0.18 + i * 0.05), ry = w * (0.08 + i * 0.025), t = (i * Math.PI) / 7;
        const px = cx + rx * Math.cos(a) * Math.cos(t) - ry * Math.sin(a) * Math.sin(t);
        const py = cy + rx * Math.cos(a) * Math.sin(t) + ry * Math.sin(a) * Math.cos(t);
        c.fillStyle = '#fff'; c.beginPath(); c.arc(px, py, w * 0.03, 0, 7); c.fill();
      }
      const g = c.createRadialGradient(cx - w * 0.04, cy - w * 0.04, 0, cx, cy, w * 0.13);
      g.addColorStop(0, '#fff'); g.addColorStop(1, '#303030');
      c.fillStyle = g; c.beginPath(); c.arc(cx, cy, w * 0.13, 0, 7); c.fill();
    },
    network(c, w, h) {
      const rand = rng(42), pts = Array.from({ length: 26 }, () => [w * (0.1 + rand() * 0.8), h * (0.1 + rand() * 0.8), 0.015 + rand() * 0.04]);
      c.strokeStyle = 'rgba(255,255,255,0.55)'; c.lineWidth = w / 200;
      pts.forEach((p, i) => pts.slice(i + 1).forEach((q) => {
        if (Math.hypot(p[0] - q[0], p[1] - q[1]) < w * 0.3) { c.beginPath(); c.moveTo(p[0], p[1]); c.lineTo(q[0], q[1]); c.stroke(); }
      }));
      pts.forEach(([x, y, r]) => {
        const g = c.createRadialGradient(x, y, 0, x, y, w * r * 1.3);
        g.addColorStop(0, '#fff'); g.addColorStop(0.45, '#fff'); g.addColorStop(1, 'rgba(255,255,255,0)');
        c.fillStyle = g; c.beginPath(); c.arc(x, y, w * r * 1.3, 0, 7); c.fill();
      });
    },
    grid(c, w, h) {
      const hy = h * 0.42;
      c.lineWidth = w / 160;
      for (let i = -14; i <= 14; i++) {
        c.strokeStyle = 'rgba(255,255,255,0.65)';
        c.beginPath(); c.moveTo(w / 2 + i * w * 0.012, hy); c.lineTo(w / 2 + i * w * 0.2, h); c.stroke();
      }
      for (let j = 1; j < 12; j++) {
        const y = hy + (h - hy) * (j / 12) ** 2;
        c.strokeStyle = `rgba(255,255,255,${0.3 + j / 20})`;
        c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke();
      }
      const g = c.createRadialGradient(w / 2, hy - w * 0.1, 0, w / 2, hy - w * 0.1, w * 0.2);
      g.addColorStop(0, '#fff'); g.addColorStop(0.6, '#e0e0e0'); g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g; c.beginPath(); c.arc(w / 2, hy - w * 0.1, w * 0.2, 0, 7); c.fill();
    },
    rings(c, w, h) {
      const cx = w / 2, cy = h / 2;
      for (let i = 0; i < 12; i++) {
        c.strokeStyle = `rgba(255,255,255,${0.25 + 0.6 * ((i % 4) / 3)})`;
        c.lineWidth = w * (0.01 + 0.012 * (i % 3));
        c.beginPath(); c.arc(cx, cy, w * (0.05 + i * 0.038), 0, 7); c.stroke();
      }
      c.fillStyle = '#fff'; c.beginPath(); c.arc(cx, cy, w * 0.045, 0, 7); c.fill();
      c.lineWidth = w / 60; c.strokeStyle = '#fff';
      c.beginPath(); c.arc(cx, cy, w * 0.3, -0.4, 1.2); c.stroke();
    },
    shield(c, w, h) {
      const cx = w / 2, top = h * 0.14, bot = h * 0.88, hw = w * 0.3;
      const path = () => { c.beginPath(); c.moveTo(cx, top); c.lineTo(cx + hw, top + h * 0.1); c.lineTo(cx + hw, h * 0.5); c.quadraticCurveTo(cx + hw, bot - h * 0.12, cx, bot); c.quadraticCurveTo(cx - hw, bot - h * 0.12, cx - hw, h * 0.5); c.lineTo(cx - hw, top + h * 0.1); c.closePath(); };
      const g = c.createLinearGradient(cx - hw, top, cx + hw, bot);
      g.addColorStop(0, '#fff'); g.addColorStop(1, '#2a2a2a');
      path(); c.fillStyle = g; c.fill();
      c.strokeStyle = '#fff'; c.lineWidth = w / 50; path(); c.stroke();
      c.strokeStyle = '#000'; c.lineWidth = w / 30; c.lineCap = 'round'; c.lineJoin = 'round';
      c.beginPath(); c.moveTo(cx - w * 0.1, h * 0.5); c.lineTo(cx - w * 0.02, h * 0.58); c.lineTo(cx + w * 0.12, h * 0.4); c.stroke();
      c.strokeStyle = 'rgba(255,255,255,0.5)'; c.lineWidth = w / 120;
      for (let i = 0; i < 9; i++) { c.beginPath(); c.arc(cx, cy0(h), w * (0.36 + i * 0.03), 0.2 * Math.PI, 0.8 * Math.PI); c.stroke(); }
      function cy0(hh) { return hh * 0.1; }
    },
  };

  // Draw the source (scene or image) onto a small grid canvas and return its pixels.
  const sample = (cols, rows, paint) => {
    const s = document.createElement('canvas');
    s.width = cols; s.height = rows;
    const c = s.getContext('2d', { willReadFrequently: true });
    c.fillStyle = '#000'; c.fillRect(0, 0, cols, rows);
    paint(c, cols, rows);
    return c.getImageData(0, 0, cols, rows).data;
  };

  const halftone = (canvas, data, cols, rows, cell, bg) => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = cols * cell, h = rows * cell;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    const c = canvas.getContext('2d');
    c.scale(dpr, dpr);
    if (bg) { c.fillStyle = bg; c.fillRect(0, 0, w, h); } else c.clearRect(0, 0, w, h);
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
  const avatarReady = new Promise((resolve) => { avatar.onload = () => resolve(true); avatar.onerror = () => resolve(false); });
  avatar.src = 'jade-avatar.svg';

  const drawAvatar = (c, w, h, wide) => {
    // the hero shows the whole 600x800 art; the wide banner shows the gem (centred at 300,400) as tall as the box, with a smaller one on each side
    if (!wide) { c.drawImage(avatar, 0, 0, 600, 800, 0, 0, w, h); return; }
    const side = h * 0.6;
    c.globalAlpha = 0.45;
    c.drawImage(avatar, 10, 110, 580, 580, w / 2 - h * 0.5 - side * 1.1, (h - side) / 2, side, side);
    c.drawImage(avatar, 10, 110, 580, 580, w / 2 + h * 0.5 + side * 0.1, (h - side) / 2, side, side);
    c.globalAlpha = 1;
    c.drawImage(avatar, 10, 110, 580, 580, (w - h) / 2, 0, h, h);
  };

  const render = async (el) => {
    const kind = el.dataset.art, canvas = el.querySelector('canvas');
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const cell = Number(el.dataset.cell) || (box.width > 400 ? 6 : 4);
    const cols = Math.round(box.width / cell), rows = Math.round(box.height / cell);
    const bg = kind.startsWith('avatar') && el.classList.contains('hero-art') ? null : '#1f1fff';
    try {
      let data;
      if (kind.startsWith('avatar')) {
        if (!(await avatarReady)) throw new Error('avatar');
        data = sample(cols, rows, (c, w, h) => drawAvatar(c, w, h, kind === 'avatar-wide'));
      } else {
        data = sample(cols, rows, (c, w, h) => scenes[kind](c, w, h));
      }
      halftone(canvas, data, cols, rows, box.width / cols, bg);
      el.classList.remove('no-canvas');
    } catch {
      // Reading pixels can be blocked (for example on file://). Show the plain SVG with a CSS duotone look.
      el.classList.add('no-canvas');
    }
  };

  const arts = Array.from(document.querySelectorAll('[data-art]'));
  const renderAll = () => arts.forEach(render);
  renderAll();
  let timer;
  let lastWidth = window.innerWidth;
  window.addEventListener('resize', () => {
    if (window.innerWidth === lastWidth) return;
    lastWidth = window.innerWidth;
    clearTimeout(timer);
    timer = setTimeout(renderAll, 200);
  });
})();


