/* Jade Desktop: the main window's side of quick entry and screen capture.
   - A prompt typed in the quick-entry window arrives here (api.onQuick) and is sent to the open chat, or to a new chat on the same AI.
   - "Capture screen" next to the attach button opens the capture picker (features/capture.js) and attaches the cropped picture.
   Nodes are built with textContent. */
(function () {
  'use strict';
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!api) return;
  const toast = (t) => { if (hub.toast) hub.toast(t); };

  async function onQuick(m) {
    if (!m || typeof m.text !== 'string') return;
    const a = hub.actions || {};
    try {
      if (hub.closePage && hub.currentPage && hub.currentPage() !== 'chat') hub.closePage();
      const st = hub.getState();
      if (m.newChat || !st.session) await a.appNewChat({ prompt: m.text, files: m.files || [] });
      else await a.sendText(m.text, m.files || []);
    } catch (e) { toast(e.message); if (a.appendComposer) a.appendComposer(m.text); }
  }
  if (typeof api.onQuick === 'function') api.onQuick(onQuick);

  function capture() {
    if (!window.jadeShot) { toast('Capture is not available.'); return; }
    window.jadeShot.open({ onDone: (p) => { if (hub.actions && hub.actions.attachPath) hub.actions.attachPath(p); toast('Screenshot attached.'); } });
  }

  const attach = document.getElementById('attach');
  if (attach && typeof api.captureSources === 'function') {
    const b = document.createElement('button');
    b.type = 'button'; b.id = 'capture-screen'; b.className = 'icon-btn';
    b.title = 'Capture screen: pick a screen or window, crop it, attach it';
    const t = document.createElement('span'); t.setAttribute('aria-hidden', 'true'); t.textContent = '\u25a3'; b.appendChild(t);
    const s = document.createElement('span'); s.className = 'sr-only'; s.textContent = 'Capture screen'; b.appendChild(s);
    b.addEventListener('click', capture);
    attach.after(b);
  }
  hub.quick = { capture, open: () => api.quickOpen && api.quickOpen(), onQuick };
  (hub.paletteSources = hub.paletteSources || []).push(() => [
    { label: 'Capture screen', group: 'Chat', hint: '', run: capture },
    { label: 'Quick entry window', group: 'App', hint: (window.jadeShortcuts && hub.shortcuts) ? window.jadeShortcuts.display(hub.shortcuts.state.effective.quick, false) : '', run: () => api.quickOpen() },
  ]);
}());
