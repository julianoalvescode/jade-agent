/* Jade Companion: the small phone page served on the local network by Jade Desktop. No inline code (strict CSP), every node built
   with textContent, requests only to its own origin. The session cookie is HttpOnly: this script never sees the device token. */
(function () {
  'use strict';
  const app = document.getElementById('app');
  const pill = document.getElementById('pill');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const HEAD = { 'content-type': 'application/json', 'x-jade-companion': '1' };
  let timer = null;
  let busy = false;
  let draft = '';

  async function api(path, body) {
    const r = await fetch(path, body === undefined ? { credentials: 'same-origin', cache: 'no-store' } : { method: 'POST', credentials: 'same-origin', headers: HEAD, body: JSON.stringify(body) });
    let data = {};
    try { data = await r.json(); } catch { /* empty */ }
    if (!r.ok) { const e = new Error(data.error || `Error ${r.status}`); e.status = r.status; throw e; }
    return data;
  }
  const setPill = (text, kind) => { pill.textContent = text; pill.className = 'pill ' + (kind || ''); };

  function ago(at) {
    const s = Math.max(0, Math.round((Date.now() - at) / 1000));
    if (s < 60) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    return Math.round(s / 3600) + ' h ago';
  }

  function unpaired(msg) {
    clearInterval(timer);
    setPill('Not paired', 'warn');
    app.textContent = '';
    const c = el('section', 'card');
    c.appendChild(el('h2', 'h', 'Pair this phone'));
    c.appendChild(el('p', '', msg || 'On your computer, open Jade, then Remote, then Phone companion, and scan the QR code with this phone\u2019s camera.'));
    app.appendChild(c);
  }

  function section(title, count) {
    const s = el('section', 'card');
    const h = el('h2', 'h', title);
    if (count !== undefined) h.appendChild(el('span', 'count', count));
    s.appendChild(h);
    return s;
  }

  async function answer(a, choice) {
    try { await api('/api/approve', { approvalId: a.id, answer: choice }); await load(); } catch (e) { flash(e.message); }
  }
  const flash = (t) => { setPill(t.slice(0, 40), 'warn'); setTimeout(() => setPill('Connected', 'ok'), 3000); };

  function paint(d) {
    const keep = document.activeElement && document.activeElement.id === 'msg';
    app.textContent = '';
    setPill(d.session && d.session.live ? 'Session open' : 'Connected', 'ok');

    if (d.approvals.length) {
      const s = section('Needs you', d.approvals.length);
      s.classList.add('attn');
      d.approvals.forEach((a) => {
        const row = el('div', 'appr');
        row.appendChild(el('p', 'appr-text', a.prompt));
        const acts = el('div', 'acts');
        const yes = el('button', 'btn primary', 'Approve'); yes.type = 'button'; yes.addEventListener('click', () => answer(a, 'y'));
        const no = el('button', 'btn', 'Reject'); no.type = 'button'; no.addEventListener('click', () => answer(a, 'n'));
        acts.appendChild(yes); acts.appendChild(no);
        row.appendChild(acts);
        s.appendChild(row);
      });
      app.appendChild(s);
    }

    const m = section('Message');
    const f = el('form', 'send');
    const ta = el('textarea', 'in'); ta.id = 'msg'; ta.rows = 3; ta.maxLength = 4000; ta.placeholder = d.session && d.session.live ? 'Ask Jade something' : 'Open a chat on the computer first'; ta.value = draft;
    ta.setAttribute('aria-label', 'Message to Jade');
    ta.addEventListener('input', () => { draft = ta.value; });
    const go = el('button', 'btn primary', 'Send'); go.type = 'submit';
    f.appendChild(ta); f.appendChild(go);
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!draft.trim() || busy) return;
      busy = true; go.disabled = true;
      try { await api('/api/send', { text: draft }); draft = ''; await load(); } catch (err) { flash(err.message); } finally { busy = false; go.disabled = false; }
    });
    m.appendChild(f);
    app.appendChild(m);
    if (keep) ta.focus();

    const l = section('Latest answer');
    if (d.latest && d.latest.text) {
      l.appendChild(el('p', 'meta', `${d.latest.status === 'done' ? 'Finished' : d.latest.status} \u00b7 ${ago(d.latest.at)}`));
      l.appendChild(el('p', 'answer', d.latest.text));
    } else l.appendChild(el('p', 'muted', 'Nothing yet. The last answer shows here when Jade finishes.'));
    app.appendChild(l);

    const w = section('Workspaces', d.workspaces.length);
    if (!d.workspaces.length) w.appendChild(el('p', 'muted', 'No workspaces.'));
    d.workspaces.forEach((x) => {
      const r = el('div', 'row');
      r.appendChild(el('span', 'dot s-' + (x.status || 'idle')));
      const b = el('div', 'grow');
      b.appendChild(el('p', 'name', x.name));
      b.appendChild(el('p', 'meta', [x.branch, x.status].filter(Boolean).join(' \u00b7 ')));
      r.appendChild(b);
      w.appendChild(r);
    });
    app.appendChild(w);

    const s = section('Sessions', d.sessions.length);
    if (!d.sessions.length) s.appendChild(el('p', 'muted', 'No sessions yet.'));
    d.sessions.forEach((x) => {
      const r = el('div', 'row');
      r.appendChild(el('span', 'dot s-' + (x.live ? 'running' : (x.status || 'idle'))));
      const b = el('div', 'grow');
      b.appendChild(el('p', 'name', x.title || 'Untitled'));
      b.appendChild(el('p', 'meta', [x.project, x.live ? 'open now' : x.status].filter(Boolean).join(' \u00b7 ')));
      r.appendChild(b);
      s.appendChild(r);
    });
    app.appendChild(s);
  }

  async function load() {
    try { paint(await api('/api/state')); } catch (e) { if (e.status === 401) unpaired(); else setPill('Offline', 'warn'); }
  }

  async function start() {
    const token = location.hash.replace(/^#/, '');
    if (token) {
      history.replaceState(null, '', location.pathname); // the one-time code leaves the address bar and the history
      try { await api('/api/pair', { token, name: (navigator.userAgentData && navigator.userAgentData.platform) || (/iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : (/Android/.test(navigator.userAgent) ? 'Android phone' : 'Phone')) }); }
      catch (e) { unpaired(e.message); return; }
    }
    await load();
    timer = setInterval(() => { if (!document.hidden && !busy && !(document.activeElement && document.activeElement.id === 'msg' && draft)) load(); }, 3000);
  }
  start();
}());
