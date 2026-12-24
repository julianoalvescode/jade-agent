/* Jade Desktop: "Run commands in" (Settings > Engine) and the trajectory export (Reports page, session menu).
   Run commands in: where the Jade API AI runs its terminal and file tools: this computer, a Docker container or an SSH host.
   Only an image name, or a host name and folder, is saved. No password or key is ever asked for or stored.
   Export: saved sessions as training-style trajectories (jsonl or sharegpt), secrets hidden; the file is chosen in the Save dialog.
   Every node is built with textContent. Pure helpers are exported for node tests; the DOM part only runs in the renderer. */
(function () {
  'use strict';

  const IMAGE_RE = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,199}$/;
  const HOST_RE = /^[A-Za-z0-9_][A-Za-z0-9._@-]{0,99}$/;
  const PATH_RE = /^\/[A-Za-z0-9._/+@%=,:~-]{0,299}$/;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const KINDS = [['local', 'This computer', 'Commands run in the project folder, as today.'], ['docker', 'Docker', 'A container of your image with the project folder mounted.'], ['ssh', 'SSH', 'A host from your ssh config, in a folder you choose.']];

  // -- pure helpers ------------------------------------------------------------------
  /** Form {kind, image, host, path} -> { value } for the main process, or { error } in plain words. */
  function readForm(f) {
    const kind = f && f.kind;
    if (kind === 'local') return { value: { kind: 'local' } };
    if (kind === 'docker') {
      const image = String(f.image || '').trim();
      if (!IMAGE_RE.test(image)) return { error: 'Type a Docker image name, for example python:3.12.' };
      return { value: { kind: 'docker', image } };
    }
    if (kind === 'ssh') {
      const host = String(f.host || '').trim();
      const path = String(f.path || '').trim();
      if (!HOST_RE.test(host)) return { error: 'Type a Host name from your ssh config (letters, digits and . _ - @).' };
      if (!PATH_RE.test(path) || path.split('/').includes('..')) return { error: 'The folder must be an absolute path without spaces, for example /srv/app.' };
      return { value: { kind: 'ssh', host, path } };
    }
    return { error: 'Pick where commands run.' };
  }

  /** One line for the status under the buttons. */
  function summary(cfg) {
    if (!cfg || cfg.kind === 'local') return 'Commands run on this computer.';
    if (cfg.kind === 'docker') return `Commands run in a Docker container of ${cfg.image}. The project is mounted at /work.`;
    return `Commands and files run on ${cfg.host}, in ${cfg.path}.`;
  }

  /** Export period -> { value } or { error }. Empty dates mean "all sessions" / "until today". */
  function readExport(f) {
    const out = { format: f.format === 'sharegpt' ? 'sharegpt' : 'jsonl' };
    for (const k of ['from', 'to']) {
      const s = String(f[k] || '').trim();
      if (!s) continue;
      if (!DATE_RE.test(s) || Number.isNaN(Date.parse(s + 'T00:00:00Z'))) return { error: `${k === 'from' ? 'From' : 'To'} must look like 2026-12-31.` };
      out[k] = s;
    }
    if (out.from && out.to && out.from > out.to) return { error: 'The first day is after the last day.' };
    return { value: out };
  }

  const exportText = (r) => (r.count ? `Saved ${r.name} with ${r.count} session${r.count === 1 ? '' : 's'}. Key-like text was removed.` : `Saved ${r.name}, but no saved session matched. Nothing to train on yet.`);

  const pure = { readForm, summary, readExport, exportText, KINDS };
  if (typeof document === 'undefined') { if (typeof module !== 'undefined' && module.exports) module.exports = pure; return; }

  // -- DOM -----------------------------------------------------------------------
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!api) return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const button = (text, cls, fn) => { const b = el('button', 'btn ' + (cls || 'btn-ghost'), text); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; };
  const toast = (t) => (typeof hub.toast === 'function' ? hub.toast(t) : undefined);
  async function call(name, payload) {
    if (typeof api[name] !== 'function') throw new Error('not available yet');
    const r = await api[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const root = () => { const s = typeof hub.getState === 'function' ? hub.getState() : {}; return (s && s.root) || ''; };
  let uid = 0;
  function labeled(label, input, hint) {
    const w = el('div', 'rt-field');
    input.id = input.id || 'rt-f' + (uid += 1);
    const l = el('label', 'label', label); l.htmlFor = input.id;
    w.appendChild(l); w.appendChild(input);
    if (hint) w.appendChild(el('p', 'muted small', hint));
    return w;
  }
  const textField = (value, placeholder, name) => { const i = el('input', 'field rt-input'); i.type = 'text'; i.value = value || ''; i.placeholder = placeholder; i.setAttribute('aria-label', name); i.autocomplete = 'off'; i.spellcheck = false; return i; };

  // -- Settings > Engine > Run commands in --
  function renderInto(p) {
    const box = el('section', 'rt-box');
    box.setAttribute('aria-label', 'Run commands in');
    box.appendChild(el('h2', 'set-sub', 'Run commands in'));
    box.appendChild(el('p', 'muted', 'Where the Jade API AI runs its terminal and file tools for this project. Claude Code, Codex and Kiro keep running their own tools on this computer; this setting does not change them.'));
    const S = { kind: 'local', image: '', host: '', path: '' };
    const seg = el('div', 'seg'); seg.setAttribute('role', 'radiogroup'); seg.setAttribute('aria-label', 'Run commands in');
    const btns = KINDS.map(([id, label, title]) => {
      const b = el('button', 'seg-btn', label); b.type = 'button'; b.setAttribute('role', 'radio'); b.dataset.value = id; b.title = title;
      b.addEventListener('click', () => { S.kind = id; paint(); });
      seg.appendChild(b); return b;
    });
    box.appendChild(seg);
    const fields = el('div', 'rt-fields');
    const image = textField('', 'python:3.12', 'Docker image');
    const host = textField('', 'devbox', 'SSH host');
    const path = textField('', '/srv/app', 'Folder on the host');
    [image, host, path].forEach((i) => i.addEventListener('input', () => { S.image = image.value; S.host = host.value; S.path = path.value; status('', ''); }));
    const dock = el('div', 'rt-group');
    dock.appendChild(labeled('Image', image, 'Jade creates a container from this image when a chat first runs a command, mounts the project at /work, and stops and removes it when the chat ends.'));
    const sshg = el('div', 'rt-group');
    sshg.appendChild(labeled('Host', host, 'A Host from your ssh config. Jade uses the ssh and scp programs and your ssh agent. It never asks for or stores a password or a key.'));
    sshg.appendChild(labeled('Folder on the host', path, 'An absolute path. Commands start there and file tools cannot leave it.'));
    fields.appendChild(dock); fields.appendChild(sshg);
    box.appendChild(fields);
    const actions = el('div', 'set-actions');
    const save = button('Save', 'btn-primary', () => doSave());
    const test = button('Test', 'btn-ghost', () => doTest());
    actions.appendChild(save); actions.appendChild(test);
    box.appendChild(actions);
    const st = el('p', 'rt-status'); st.setAttribute('role', 'status'); box.appendChild(st);
    box.appendChild(el('p', 'muted small', 'Applies to the next chat with the Jade API AI. Saved for this project: ' + (root() || 'no project open') + '.'));
    p.appendChild(box);

    function status(text, kind) { st.textContent = text; st.className = 'rt-status' + (kind ? ' ' + kind : ''); st.setAttribute('role', kind === 'err' ? 'alert' : 'status'); }
    function paint() {
      btns.forEach((b) => { const on = b.dataset.value === S.kind; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; });
      dock.hidden = S.kind !== 'docker'; sshg.hidden = S.kind !== 'ssh';
      test.disabled = S.kind === 'local';
    }
    function form() { return readForm({ ...S, image: image.value, host: host.value, path: path.value }); }
    async function doSave() {
      const r = form();
      if (r.error) { status(r.error, 'err'); return; }
      try { const out = await call('runtimeSet', { root: root(), runtime: r.value }); status('Saved. ' + summary(out.runtime), 'ok'); toast('Saved.'); } catch (e) { status(e.message, 'err'); }
    }
    async function doTest() {
      const r = form();
      if (r.error) { status(r.error, 'err'); return; }
      test.disabled = true; status('Testing\u2026', '');
      try { const out = await call('runtimeTest', { runtime: r.value }); status((out.ok ? 'Works. ' : 'Does not work. ') + out.detail, out.ok ? 'ok' : 'err'); } catch (e) { status(e.message, 'err'); }
      test.disabled = S.kind === 'local';
    }
    paint();
    if (hub.runtime && hub.runtime.demoState) { const d = hub.runtime.demoState; Object.assign(S, d); image.value = d.image || ''; host.value = d.host || ''; path.value = d.path || ''; paint(); if (d.status) status(d.status.text, d.status.kind); return; }
    call('runtimeGet', { root: root() }).then((out) => {
      const c = out.runtime || { kind: 'local' };
      S.kind = c.kind; image.value = S.image = c.image || ''; host.value = S.host = c.host || ''; path.value = S.path = c.path || '';
      paint();
      status(summary(c), '');
    }).catch((e) => status(e.message, 'err'));
  }

  // -- Reports page: export trajectories --
  function exportCard() {
    const card = el('section', 'rt-export');
    card.setAttribute('aria-label', 'Export trajectories');
    card.appendChild(el('h2', 'set-sub', 'Export trajectories'));
    card.appendChild(el('p', 'muted', 'Save your Jade sessions as training-style conversations: each message, tool call and tool result in order. Key-like text is removed and your home folder is written as ~.'));
    const row = el('div', 'rt-row');
    const fmt = el('select', 'field'); [['jsonl', 'JSON Lines (jsonl)'], ['sharegpt', 'ShareGPT']].forEach(([v, t]) => { const o = el('option', '', t); o.value = v; fmt.appendChild(o); });
    const from = el('input', 'field'); from.type = 'date';
    const to = el('input', 'field'); to.type = 'date';
    row.appendChild(labeled('Format', fmt)); row.appendChild(labeled('From', from)); row.appendChild(labeled('To', to));
    card.appendChild(row);
    const actions = el('div', 'set-actions');
    const go = button('Export trajectories', 'btn-primary', () => run());
    actions.appendChild(go);
    card.appendChild(actions);
    const st = el('p', 'rt-status'); st.setAttribute('role', 'status'); card.appendChild(st);
    if (hub.runtime && hub.runtime.demoExport) { st.textContent = hub.runtime.demoExport; st.className = 'rt-status ok'; }
    async function run() {
      const r = readExport({ format: fmt.value, from: from.value, to: to.value });
      if (r.error) { st.textContent = r.error; st.className = 'rt-status err'; st.setAttribute('role', 'alert'); return; }
      go.disabled = true; st.textContent = 'Exporting\u2026'; st.className = 'rt-status'; st.setAttribute('role', 'status');
      try {
        const out = await call('exportSessions', r.value);
        st.textContent = out.canceled ? '' : exportText(out); st.className = 'rt-status ok';
      } catch (e) { st.textContent = e.message; st.className = 'rt-status err'; st.setAttribute('role', 'alert'); }
      go.disabled = false;
    }
    return card;
  }

  /** Session menu: export this one session. */
  async function exportSession(h, format) {
    try {
      const out = await call('exportSessions', { format: format || 'jsonl', ids: [h.id] });
      if (!out.canceled) toast(exportText(out));
    } catch (e) { toast(e.message); }
  }

  hub.runtime = { renderInto, exportCard, exportSession, demoState: null, demoExport: '' };
}());
