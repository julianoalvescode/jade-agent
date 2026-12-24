/* Jade Desktop: the quick-entry window. A small always-on-top prompt: type, optionally capture a screenshot, choose the current or a
   new chat, press Enter. The main process sends the text to the main window. Nodes are built with textContent. */
(function () {
  'use strict';
  const api = window.jade;
  // the theme of the main window (the same variables), and every change of it while this window is open
  if (window.jadeThemeApply && api.themesState) { api.themesState().then((st) => window.jadeThemeApply.apply(st)).catch(() => {}); if (api.onTheme) api.onTheme((st) => window.jadeThemeApply.apply(st)); }
  const $ = (id) => document.getElementById(id);
  const text = $('q-text');
  const files = [];
  let target = 'current';

  function paintFiles() {
    const box = $('q-files');
    box.textContent = '';
    files.forEach((p, i) => {
      const s = document.createElement('span');
      s.className = 'att';
      s.textContent = p.split(/[\\/]/).pop();
      const x = document.createElement('button');
      x.type = 'button'; x.textContent = '\u00d7'; x.setAttribute('aria-label', 'Remove ' + s.textContent);
      x.addEventListener('click', () => { files.splice(i, 1); paintFiles(); });
      s.appendChild(x);
      box.appendChild(s);
    });
  }
  function msg(t) { $('q-msg').textContent = t || ''; }
  async function send() {
    const t = text.value.trim();
    if (!t) { msg('Write a message first.'); return; }
    $('q-send').disabled = true;
    const r = await api.submit({ text: t, newChat: target === 'new', files: files.slice() });
    $('q-send').disabled = false;
    if (!r || !r.ok) { msg((r && r.error) || 'Could not send.'); return; }
    text.value = ''; files.length = 0; paintFiles(); msg('');
  }
  document.querySelectorAll('.q-chip').forEach((b) => b.addEventListener('click', () => {
    target = b.dataset.target;
    document.querySelectorAll('.q-chip').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
  }));
  $('q-send').addEventListener('click', send);
  $('q-close').addEventListener('click', () => api.close());
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !document.querySelector('.cap-overlay')) { e.preventDefault(); api.close(); } });
  $('q-shot').addEventListener('click', () => {
    if (!window.jadeShot) return;
    window.jadeShot.open({
      onSize: (mode) => api.resize({ mode }),
      onDone: (p) => { files.push(p); paintFiles(); text.focus(); },
      onClose: () => text.focus(),
    });
  });
  api.onShown(() => { msg(''); text.focus(); text.select(); });
  text.focus();
}());
