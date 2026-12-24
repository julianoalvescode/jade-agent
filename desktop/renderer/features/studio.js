/* Jade Desktop: Studio, part 1. Design mode in the Preview pane (pick elements of a local page and send them to Jade)
   and dictation (a mic button and Ctrl+Shift+Space in the message box and the terminal input). Applies the saved theme at start.
   Every node is built with textContent. Pure helpers are exported for node tests; the DOM part only runs in the renderer. */
(function () {
  'use strict';

  const MAX_PICKS = 5;
  const MAX_SECONDS = 120;

  // -- pure helpers ------------------------------------------------------------------
  /** The composer text for the picked elements. */
  function designText(picks) {
    const list = (picks || []).slice(0, MAX_PICKS);
    if (!list.length) return '';
    if (list.length === 1) return 'Change this element: ' + list[0].text;
    return `Change these ${list.length} elements:\n\n` + list.map((p, i) => `${i + 1}. ${p.text}`).join('\n\n');
  }
  /** Adds a pick: a plain click replaces the list, Shift+click adds (at most MAX_PICKS, the oldest goes first, the same selector once). */
  function addPick(picks, pick) {
    if (!pick || typeof pick.selector !== 'string') return picks;
    if (!pick.shift) return [pick];
    const rest = picks.filter((p) => p.selector !== pick.selector);
    return [...rest, pick].slice(-MAX_PICKS);
  }
  /** Puts `text` into a field value where the selection is, with one space around it when needed. */
  function insertAt(value, start, end, text) {
    const v = String(value || '');
    const a = Math.max(0, Math.min(start === undefined ? v.length : start, v.length));
    const b = Math.max(a, Math.min(end === undefined ? a : end, v.length));
    const t = String(text || '').trim();
    if (!t) return { value: v, caret: a };
    const pre = v.slice(0, a); const post = v.slice(b);
    const lead = pre && !/\s$/.test(pre) ? ' ' : '';
    const tail = post && !/^\s/.test(post) ? ' ' : '';
    const out = pre + lead + t + tail + post;
    return { value: out, caret: (pre + lead + t).length };
  }
  const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  const pure = { designText, addPick, insertAt, clock, MAX_PICKS, MAX_SECONDS };
  if (typeof document === 'undefined') { if (typeof module !== 'undefined' && module.exports) module.exports = pure; return; }

  // -- DOM -----------------------------------------------------------------------
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!api) return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const toast = (t) => (typeof hub.toast === 'function' ? hub.toast(t) : undefined);
  async function call(name, payload) {
    const r = await api[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const act = () => hub.actions || {};

  // ============================== theme at start ==============================
  const core = window.jadeStudioCore;
  hub.studioTheme = {
    /** Applies a validated theme to the page (CSS custom properties on <html>). */
    apply(theme) {
      if (!core || !theme) return;
      const vars = core.themeVars(theme);
      const s = document.documentElement.style;
      Object.keys(vars).forEach((k) => { if (vars[k] === null) s.removeProperty(k); else s.setProperty(k, vars[k]); });
      document.documentElement.dataset.themeMode = theme.mode === 'light' ? 'light' : 'dark';
      s.setProperty('color-scheme', theme.mode === 'light' ? 'light' : 'dark');
    },
  };
  if (typeof api.themesState === 'function') {
    call('themesState').then((s) => { const t = s.themes.find((x) => x.id === s.current); if (t) hub.studioTheme.apply(t); }).catch(() => {});
  }

  // ============================== design mode ==============================
  function mountDesign() {
    const pv = hub.verify && hub.verify.preview;
    if (!pv || !pv.root) return;
    const bar2 = pv.root.querySelector('.vf-bar2');
    const stage = pv.root.querySelector('.vf-stage');
    if (!bar2 || !stage) return;
    let picks = [];
    let on = false;

    const toggle = el('button', 'btn btn-ghost btn-sm st-design', 'Design');
    toggle.type = 'button';
    toggle.setAttribute('aria-pressed', 'false');
    toggle.title = 'Pick elements of the page to change them with Jade';
    const spacer = bar2.querySelector('.panel-spacer');
    bar2.insertBefore(toggle, spacer ? spacer.nextSibling : bar2.firstChild);

    const tray = el('div', 'st-tray');
    tray.hidden = true;
    const head = el('div', 'st-tray-head');
    const title = el('span', 'st-tray-title');
    const hint = el('p', 'st-tray-hint', 'Hover to highlight, click to pick one element, Shift+click to add more.');
    const list = el('ul', 'st-picks');
    list.setAttribute('aria-label', 'Picked elements');
    const send = el('button', 'btn btn-primary btn-sm', 'Send to Jade');
    send.type = 'button';
    const clear = el('button', 'btn btn-ghost btn-sm', 'Clear');
    clear.type = 'button';
    const msg = el('p', 'vf-msg');
    msg.hidden = true;
    msg.setAttribute('role', 'alert');
    [title, el('span', 'panel-spacer'), clear, send].forEach((n) => head.appendChild(n));
    [head, hint, list, msg].forEach((n) => tray.appendChild(n));
    stage.parentNode.insertBefore(tray, stage);

    function paint() {
      toggle.setAttribute('aria-pressed', String(on));
      toggle.classList.toggle('is-on', on);
      toggle.disabled = !pv.state.loaded && !on;
      tray.hidden = !on && !picks.length;
      title.textContent = picks.length ? `${picks.length} picked` : 'Design mode';
      hint.hidden = picks.length > 0 || !on;
      send.disabled = !picks.length; clear.disabled = !picks.length;
      list.textContent = '';
      picks.forEach((p, i) => {
        const li = el('li', 'st-pick');
        li.appendChild(el('code', 'st-sel', p.selector));
        const x = el('button', 'vf-offer-x', '\u00d7');
        x.type = 'button';
        x.setAttribute('aria-label', 'Remove ' + p.selector);
        x.addEventListener('click', () => { picks.splice(i, 1); paint(); });
        li.appendChild(x);
        list.appendChild(li);
      });
      pv.sync();
    }
    const say = (t) => { msg.hidden = !t; msg.textContent = t || ''; };

    async function setOn(next) {
      say('');
      try { await call('studioDesign', { on: next }); on = next; } catch (e) { say(e.message); on = false; }
      paint();
    }
    toggle.addEventListener('click', () => setOn(!on));
    clear.addEventListener('click', () => { picks = []; paint(); });
    send.addEventListener('click', () => {
      const a = act();
      if (a.appendComposer) a.appendComposer(designText(picks));
      if (a.attachPath) picks.forEach((p) => { if (p.shot) a.attachPath(p.shot); });
      toast('The element is in the message box. Say what to change, then send.');
      picks = [];
      paint();
      if (a.focusComposer) a.focusComposer();
    });
    api.onPreview((ev) => {
      if (ev.type === 'pick' && ev.pick) { picks = addPick(picks, ev.pick); paint(); } else if (ev.type === 'design' && ev.on === false) { on = false; paint(); } else if (ev.type === 'nav') paint();
    });
    paint();
    hub.studioDesign = { state: () => ({ on, picks: picks.slice() }), setOn, root: tray };
  }

  // ============================== dictation ==============================
  function mountDictation() {
    let rec = null; // { recorder, stream, chunks, target, timer, started, cancelled }
    const targets = [];

    function makeTarget(input, host, before) {
      const mic = el('button', 'icon-btn st-mic');
      mic.type = 'button';
      mic.setAttribute('aria-pressed', 'false');
      mic.title = 'Dictate (Ctrl+Shift+Space)';
      mic.appendChild(el('span', 'st-mic-ico'));
      mic.appendChild(el('span', 'sr-only', 'Dictate'));
      const state = el('span', 'st-rec');
      state.hidden = true;
      state.setAttribute('role', 'status');
      const label = el('span', 'st-rec-label');
      const cancel = el('button', 'btn btn-ghost btn-sm', 'Cancel');
      cancel.type = 'button';
      state.appendChild(el('span', 'st-rec-dot'));
      state.appendChild(label);
      state.appendChild(cancel);
      if (before && before.parentNode === host) { host.insertBefore(mic, before); host.insertBefore(state, before); } else { host.appendChild(mic); host.appendChild(state); }
      const t = { input, mic, state, label, cancel };
      mic.addEventListener('click', () => toggle(t));
      cancel.addEventListener('click', () => stopRec(true));
      targets.push(t);
      return t;
    }
    const composerInput = document.getElementById('composer-input');
    const row = document.querySelector('#composer .composer-row');
    const composerT = composerInput && row ? makeTarget(composerInput, row, document.getElementById('compare-btn')) : null;
    let termT = null;
    const tryTerm = () => {
      const ti = hub.verify && hub.verify.termInput;
      if (termT || !ti || !ti.parentNode) return;
      termT = makeTarget(ti, ti.parentNode, ti.nextSibling);
    };
    tryTerm();

    function show(t, text, cls) { t.state.hidden = !text; t.label.textContent = text || ''; t.state.className = 'st-rec' + (cls ? ' ' + cls : ''); }
    function reset(t) { t.mic.setAttribute('aria-pressed', 'false'); t.mic.classList.remove('is-rec'); t.cancel.hidden = false; }

    async function toggle(t) {
      if (rec) { if (rec.target === t) stopRec(false); return; }
      await start(t);
    }
    async function start(t) {
      targets.forEach((x) => show(x, ''));
      let st;
      try { st = await call('dictateStatus'); } catch (e) { show(t, e.message, 'is-err'); return; }
      if (!st.ready) { show(t, st.message, 'is-err'); toast(st.message); return; }
      if (!navigator.mediaDevices || !window.MediaRecorder) { show(t, 'This window cannot record audio.', 'is-err'); return; }
      let stream;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { show(t, 'The microphone is not available. Check that one is connected and that Windows allows Jade to use it.', 'is-err'); return; }
      const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find((m) => window.MediaRecorder.isTypeSupported(m));
      const recorder = type ? new window.MediaRecorder(stream, { mimeType: type }) : new window.MediaRecorder(stream);
      rec = { recorder, stream, chunks: [], target: t, started: Date.now(), cancelled: false, timer: 0 };
      const r = rec;
      recorder.addEventListener('dataavailable', (e) => { if (e.data && e.data.size) r.chunks.push(e.data); });
      recorder.addEventListener('stop', () => finish(r));
      recorder.start(250);
      t.mic.setAttribute('aria-pressed', 'true'); t.mic.classList.add('is-rec');
      const tickFn = () => { const s = (Date.now() - r.started) / 1000; show(t, `Recording ${clock(s)}  \u00b7  Ctrl+Shift+Space to insert, Esc to cancel`, 'is-live'); if (s >= MAX_SECONDS) stopRec(false); };
      tickFn();
      r.timer = setInterval(tickFn, 500);
    }
    function stopRec(cancelled) {
      if (!rec) return;
      rec.cancelled = cancelled;
      clearInterval(rec.timer);
      try { if (rec.recorder.state !== 'inactive') rec.recorder.stop(); } catch { /* already stopped */ }
      rec.stream.getTracks().forEach((x) => x.stop());
    }
    const toBase64 = (blob) => new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(String(f.result).split(',')[1] || ''); f.onerror = () => rej(new Error('Could not read the recording.')); f.readAsDataURL(blob); });
    async function finish(r) {
      if (rec === r) rec = null;
      const t = r.target;
      reset(t);
      if (r.cancelled) { show(t, 'Recording cancelled.'); setTimeout(() => { if (!t.state.classList.contains('is-live')) show(t, ''); }, 1500); return; }
      const blob = new Blob(r.chunks, { type: r.recorder.mimeType || 'audio/webm' });
      if (blob.size < 200) { show(t, 'Nothing was recorded.', 'is-err'); return; }
      show(t, 'Transcribing\u2026', 'is-busy');
      t.cancel.hidden = true;
      try {
        const out = await call('dictateTranscribe', { audio: await toBase64(blob), mime: (r.recorder.mimeType || 'audio/webm').split(';')[0] });
        if (!out.text) { show(t, 'No speech was found in the recording.', 'is-err'); return; }
        const i = t.input;
        const res = insertAt(i.value, i.selectionStart, i.selectionEnd, out.text);
        i.value = res.value;
        i.dispatchEvent(new Event('input', { bubbles: true }));
        i.focus();
        i.setSelectionRange(res.caret, res.caret);
        show(t, '');
      } catch (e) { show(t, e.message, 'is-err'); } finally { t.cancel.hidden = false; }
    }
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && rec) { e.preventDefault(); e.stopImmediatePropagation(); stopRec(true); return; }
      if (e.ctrlKey && e.shiftKey && !e.altKey && e.code === 'Space') {
        e.preventDefault();
        tryTerm();
        const a = document.activeElement;
        const t = rec ? rec.target : (termT && a === termT.input ? termT : composerT);
        if (t) toggle(t);
      }
    }, true);
    hub.dictation = { recording: () => !!rec };
  }

  function boot() {
    mountDesign();
    mountDictation();
  }
  // verify.js mounts the Preview pane when the script loads; this file loads after it.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
}());
