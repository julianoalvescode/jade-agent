/* Jade Desktop: the Shortcuts page and the rebinding. The page lists every shortcut. The main ones can be changed: press "Change", then
   the new keys. A changed shortcut works like this: the new keys run the same action the old keys ran (the page replays the old keys
   for the code that listens for them), and the old keys stop doing it. Quick entry is a global shortcut registered by the main process
   only while Jade runs. Rules and the list: shortcuts-core.js. Nodes are built with textContent. */
(function () {
  'use strict';
  const K = window.jadeShortcuts;
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!K || !api) return;
  const mac = /Mac/i.test(navigator.platform || '');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const toast = (t) => { if (hub.toast) hub.toast(t); };
  async function call(name, p) {
    const r = await api[name](p);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const S = { saved: {}, effective: K.effective({}), global: { registered: false, error: '', off: false }, recording: null, msg: '' };
  let body = null;

  function apply(st) {
    S.saved = K.sanitize(st.saved);
    S.effective = K.effective(S.saved);
    S.global = st.global || S.global;
  }
  async function load() { try { apply(await call('shortcutsGet')); } catch (e) { S.msg = e.message; } }

  // -- the dispatcher: runs before every other key handler -------------------------------------------------------------------------------
  let replaying = false;
  window.addEventListener('keydown', (e) => {
    if (replaying || S.recording || e.isComposing) return;
    const combo = K.fromEvent(e);
    if (!combo) return;
    const changed = K.REBINDABLE.filter((id) => !K.BY_ID[id].global && S.effective[id] !== K.canonical(K.BY_ID[id].keys));
    if (!changed.length) return;
    const hit = changed.find((id) => S.effective[id] === combo);
    if (hit) {
      e.preventDefault();
      e.stopImmediatePropagation();
      const init = K.eventInit(K.BY_ID[hit].keys);
      replaying = true;
      try { (e.target && e.target.dispatchEvent ? e.target : document.body).dispatchEvent(new KeyboardEvent('keydown', init)); } finally { replaying = false; }
      return;
    }
    const old = changed.find((id) => K.canonical(K.BY_ID[id].keys) === combo);
    const claimed = K.LIST.some((s) => S.effective[s.id] === combo);
    if (old && !claimed) { e.preventDefault(); e.stopImmediatePropagation(); } // the old keys no longer do it
  }, true);

  // -- recording a new combo --------------------------------------------------------------------------------------------------------------------
  function record(id, done) {
    S.recording = id;
    S.msg = '';
    const stop = () => { S.recording = null; window.removeEventListener('keydown', onKey, true); };
    function onKey(e) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'Escape') { stop(); done(); return; }
      const combo = K.fromEvent(e);
      if (!combo) return; // only modifiers so far
      const chk = K.check(combo, { global: !!K.BY_ID[id].global });
      if (!chk.ok) { S.msg = chk.reason; done(); return; }
      const other = K.conflict(S.saved, id, chk.combo);
      if (other) { S.msg = `${K.display(chk.combo, mac)} is already used for "${K.BY_ID[other].label}".`; done(); return; }
      stop();
      set(id, chk.combo).then(done);
    }
    window.addEventListener('keydown', onKey, true);
    S.stopRec = stop;
    done();
    return stop;
  }
  async function set(id, combo) {
    try { apply(await call('shortcutsSet', { id, combo })); S.msg = combo ? `${K.BY_ID[id].label}: ${K.display(combo, mac)}.` : `${K.BY_ID[id].label}: back to ${K.display(K.BY_ID[id].keys, mac)}.`; } catch (e) { S.msg = e.message; }
  }

  // -- the page ------------------------------------------------------------------------------------------------------------------------------------
  function keys(combo) {
    const w = el('span', 'sc-keys');
    K.display(combo, mac).split('+').forEach((k) => w.appendChild(el('kbd', 'sc-key', k)));
    return w;
  }
  function paint() {
    if (!body) return;
    body.textContent = '';
    const note = el('p', 'muted small sc-lead', 'Change the main shortcuts if they clash with your keyboard or another program. Shortcuts with a Change button can be rebound; the others are fixed.');
    body.appendChild(note);
    if (S.global.error) body.appendChild(el('p', 'sc-warn small', 'Quick entry: ' + S.global.error));
    else if (S.global.off) body.appendChild(el('p', 'muted small', 'Quick entry is not registered in this run (evidence mode).'));
    const live = el('p', 'sc-msg small'); live.setAttribute('role', 'status'); live.textContent = S.msg; body.appendChild(live);
    const groups = [...new Set(K.LIST.map((s) => s.group))];
    groups.forEach((g) => {
      const sec = el('section', 'sc-group');
      sec.appendChild(el('h3', 'sc-gname', g));
      const ul = el('ul', 'sc-list');
      K.LIST.filter((s) => s.group === g).forEach((s) => {
        const li = el('li', 'sc-row');
        li.appendChild(el('span', 'sc-label', s.label + (s.global ? ' (global)' : '')));
        const cur = S.effective[s.id];
        const rec = S.recording === s.id;
        if (rec) { const p = el('span', 'sc-press', 'Press the new keys\u2026 (Esc to cancel)'); p.setAttribute('role', 'status'); li.appendChild(p); } else li.appendChild(keys(cur));
        const acts = el('span', 'sc-acts');
        if (s.rebind) {
          const c = el('button', 'btn btn-ghost btn-sm', rec ? 'Cancel' : 'Change'); c.type = 'button'; c.setAttribute('aria-label', `${rec ? 'Cancel changing' : 'Change'} ${s.label}`);
          c.addEventListener('click', () => { if (rec) { if (S.stopRec) S.stopRec(); paint(); } else { record(s.id, paint); } });
          acts.appendChild(c);
          if (S.saved[s.id]) { const r = el('button', 'btn btn-ghost btn-sm', 'Reset'); r.type = 'button'; r.setAttribute('aria-label', 'Reset ' + s.label); r.addEventListener('click', async () => { await set(s.id, null); paint(); }); acts.appendChild(r); }
        }
        li.appendChild(acts);
        ul.appendChild(li);
      });
      sec.appendChild(ul);
      body.appendChild(sec);
    });
  }
  async function renderPage() {
    body = hub.pageFrame('Shortcuts', 'Keyboard shortcuts', 'Every shortcut in Jade. Press Change next to a main one, then the keys you want.');
    await load();
    paint();
  }
  hub.extraPages = hub.extraPages || {};
  hub.extraPages.shortcuts = renderPage;
  hub.shortcuts = { state: S, load, apply, paint, openPage: () => hub.openPage('shortcuts') };
  (hub.paletteSources = hub.paletteSources || []).push(() => [{ label: 'Keyboard shortcuts (change them here)', group: 'App', hint: K.display(S.effective.help, mac), icon: 'shortcuts', run: () => hub.openPage('shortcuts') }]);
  load();
}());
