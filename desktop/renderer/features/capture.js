/* Jade Desktop: "Capture screen". Pick a screen or window from small previews, drag a rectangle on the picture to crop (or take it
   whole), and the PNG is saved by the main process; the path comes back to be attached. Used by the chat window and by the quick-entry
   window, which both expose capture* on window.jade. The picture never leaves this computer. Nodes are built with textContent. */
(function () {
  'use strict';
  const C = window.jadeCaptureCore;
  const api = window.jade;
  if (!C || !api || typeof api.captureSources !== 'function') return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  async function call(name, p) {
    const r = await api[name](p);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }

  /** opts: { onDone(path), onClose?(), onSize?(mode) }. Returns { close }. */
  function open(opts) {
    const o = opts || {};
    const wrap = el('div', 'cap-overlay');
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', 'Capture screen');
    const head = el('div', 'cap-head');
    const title = el('h2', 'cap-title', 'Capture screen');
    const x = el('button', 'btn btn-ghost btn-sm', 'Cancel'); x.type = 'button';
    head.appendChild(title); head.appendChild(x);
    const stage = el('div', 'cap-stage');
    const msg = el('p', 'cap-msg small'); msg.setAttribute('role', 'status');
    wrap.appendChild(head); wrap.appendChild(stage); wrap.appendChild(msg);
    document.body.appendChild(wrap);
    if (o.onSize) o.onSize('big');
    const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey, true); if (o.onSize) o.onSize('small'); if (o.onClose) o.onClose(); };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    x.addEventListener('click', close);

    async function pickStep() {
      title.textContent = 'Choose a screen or window';
      stage.textContent = '';
      msg.textContent = 'Loading previews\u2026';
      let list = [];
      try { list = await call('captureSources'); } catch (e) { msg.textContent = e.message; return; }
      msg.textContent = list.length ? '' : 'Nothing to capture was found.';
      const grid = el('ul', 'cap-grid');
      list.forEach((s) => {
        const li = el('li');
        const b = el('button', 'cap-src'); b.type = 'button';
        const img = el('img'); img.alt = ''; img.src = s.thumb; // a data: URL made by the main process
        b.appendChild(img);
        b.appendChild(el('span', 'cap-name', (s.kind === 'screen' ? 'Screen: ' : '') + s.name));
        b.setAttribute('aria-label', (s.kind === 'screen' ? 'Screen ' : 'Window ') + s.name);
        b.addEventListener('click', () => cropStep(s));
        li.appendChild(b); grid.appendChild(li);
      });
      stage.appendChild(grid);
      const first = grid.querySelector('button'); if (first) first.focus();
    }

    async function cropStep(src) {
      stage.textContent = '';
      title.textContent = 'Drag to crop, or use the whole picture';
      msg.textContent = 'Taking the picture\u2026';
      let pic;
      try { pic = await call('capturePick', { id: src.id }); } catch (e) { msg.textContent = e.message; pickStep(); return; }
      msg.textContent = '';
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('The picture could not be shown.')); img.src = pic.dataUrl; }).catch((e) => { msg.textContent = e.message; });
      const max = { w: Math.max(240, window.innerWidth - 64), h: Math.max(160, window.innerHeight - 190) };
      const box = C.fit({ w: pic.width, h: pic.height }, max);
      const view = el('div', 'cap-view');
      view.style.width = box.w + 'px'; view.style.height = box.h + 'px';
      const canvas = el('canvas', 'cap-canvas'); canvas.width = box.w; canvas.height = box.h;
      canvas.setAttribute('aria-label', 'Picture to crop. Drag to choose the part to attach.');
      const g = canvas.getContext('2d');
      g.drawImage(img, 0, 0, box.w, box.h);
      const sel = el('div', 'cap-sel'); sel.hidden = true;
      view.appendChild(canvas); view.appendChild(sel);
      stage.appendChild(view);
      let rect = null; let start = null;
      const at = (e) => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) * (box.w / r.width), y: (e.clientY - r.top) * (box.h / r.height) }; };
      const draw = () => { sel.hidden = !rect; if (rect) { sel.style.left = rect.x + 'px'; sel.style.top = rect.y + 'px'; sel.style.width = rect.w + 'px'; sel.style.height = rect.h + 'px'; } use.textContent = rect ? 'Attach the selection' : 'Attach the whole picture'; };
      canvas.addEventListener('pointerdown', (e) => { start = at(e); canvas.setPointerCapture(e.pointerId); rect = null; draw(); });
      canvas.addEventListener('pointermove', (e) => { if (!start) return; rect = C.dragRect(start, at(e), box); draw(); });
      canvas.addEventListener('pointerup', (e) => { if (start) rect = C.dragRect(start, at(e), box); start = null; draw(); });
      const row = el('div', 'cap-actions');
      const back = el('button', 'btn btn-ghost', 'Choose another'); back.type = 'button';
      const use = el('button', 'btn btn-primary', 'Attach the whole picture'); use.type = 'button';
      row.appendChild(back); row.appendChild(use); stage.appendChild(row);
      back.addEventListener('click', pickStep);
      use.addEventListener('click', async () => {
        use.disabled = true;
        const r = C.toPicture(rect, box, { w: img.naturalWidth || pic.width, h: img.naturalHeight || pic.height });
        const out = document.createElement('canvas'); out.width = r.w; out.height = r.h;
        out.getContext('2d').drawImage(img, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
        try { const saved = await call('captureSave', { dataUrl: out.toDataURL('image/png') }); close(); if (o.onDone) o.onDone(saved.path); } catch (e) { msg.textContent = e.message; use.disabled = false; }
      });
      draw();
      use.focus();
    }
    pickStep();
    return { close };
  }

  window.jadeShot = { open };
}());
