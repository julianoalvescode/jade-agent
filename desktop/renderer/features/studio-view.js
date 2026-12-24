/* Jade Desktop: Studio, part 2. The "Preview file" side-panel tab: images (as <img> from a data URL, never inline SVG), PDF (Chromium's viewer in a
   sandboxed native view), Markdown, CSV/TSV as a table and JSON as a tree. Opens from the Files tab, from file names in chat and from attachments.
   Every node is built with textContent. The main process checks every path; nothing here is trusted. */
(function () {
  'use strict';
  const core = window.jadeStudioCore;
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!core || !api || typeof hub.registerPanelTab !== 'function') return;

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const toast = (t) => (typeof hub.toast === 'function' ? hub.toast(t) : undefined);
  async function call(name, payload) {
    const r = await api[name](payload);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const fmtSize = (n) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB');
  const baseName = (p) => String(p).split(/[\\/]/).pop();

  const S = { path: '', info: null, error: '', loading: false, active: false, seq: 0 };
  const rootEl = el('div', 'vf-pane st-file');
  const head = el('div', 'vf-bar vf-bar2 st-file-head');
  const nameEl = el('span', 'st-file-name');
  const metaEl = el('span', 'st-file-meta muted small');
  const stage = el('div', 'st-file-stage');
  stage.tabIndex = 0;
  stage.setAttribute('role', 'region');
  stage.setAttribute('aria-label', 'File preview');
  const note = el('p', 'vf-msg');
  note.setAttribute('role', 'alert');
  note.hidden = true;
  [nameEl, metaEl, el('span', 'panel-spacer')].forEach((n) => head.appendChild(n));
  [head, note, stage].forEach((n) => rootEl.appendChild(n));

  function empty() {
    stage.textContent = '';
    const w = el('div', 'vf-hint st-file-empty');
    w.appendChild(el('p', 'panel-empty-title', 'Preview a file'));
    w.appendChild(el('p', '', 'Click an image, PDF, Markdown, CSV or JSON file in the Files tab, or a file name in the chat or in an attachment.'));
    stage.appendChild(w);
  }

  // -- renderers (each fills `stage`) -------------------------------------------------
  function drawImage(info) {
    const wrap = el('div', 'st-img-wrap');
    const img = el('img', 'st-img');
    img.alt = info.name;
    img.src = info.url; // a data: URL (the CSP allows img data:); an SVG here is an image, so its scripts never run
    img.addEventListener('click', () => wrap.classList.toggle('is-actual'));
    wrap.appendChild(img);
    stage.appendChild(wrap);
    metaEl.textContent += ' \u00b7 click to zoom';
  }
  function drawMarkdown(info) {
    const host = el('div', 'st-md msg-body');
    const md = window.JadeMarkdown;
    if (!md) { host.textContent = info.text; stage.appendChild(host); return; }
    md.render(document, md.parse(info.text), host, { copy: (t) => { api.copy({ text: t }); toast('Copied.'); } });
    host.addEventListener('click', (ev) => {
      const a = ev.target.closest && ev.target.closest('a[data-href]');
      if (a) { ev.preventDefault(); api.openExternal({ url: a.dataset.href }).catch(() => {}); }
    });
    stage.appendChild(host);
  }
  function drawTable(info) {
    const { rows, truncated } = core.parseDelimited(info.text, info.kind === 'tsv' ? '\t' : ',');
    if (!rows.length) { stage.appendChild(el('p', 'panel-note', 'The file is empty.')); return; }
    const wrap = el('div', 'st-table-wrap');
    wrap.tabIndex = 0;
    const t = el('table', 'st-table');
    const cols = Math.max(...rows.map((r) => r.length));
    const thead = el('thead'); const hr = el('tr');
    hr.appendChild(el('th', 'st-rownum', '#'));
    for (let c = 0; c < cols; c += 1) { const th = el('th', '', rows[0][c] || ''); th.setAttribute('scope', 'col'); hr.appendChild(th); }
    thead.appendChild(hr); t.appendChild(thead);
    const tb = el('tbody');
    rows.slice(1).forEach((r, i) => {
      const tr = el('tr');
      tr.appendChild(el('td', 'st-rownum', i + 1));
      for (let c = 0; c < cols; c += 1) tr.appendChild(el('td', '', r[c] === undefined ? '' : r[c]));
      tb.appendChild(tr);
    });
    t.appendChild(tb); wrap.appendChild(t); stage.appendChild(wrap);
    metaEl.textContent += ` \u00b7 ${rows.length - 1} rows`;
    if (truncated) stage.appendChild(el('p', 'panel-note', `Only the first ${core.MAX_ROWS} rows and 60 columns are shown.`));
  }
  function drawJson(info) {
    let data;
    try { data = JSON.parse(info.text); } catch (e) {
      stage.appendChild(el('p', 'panel-note err', 'This is not valid JSON: ' + String(e.message).slice(0, 160)));
      const pre = el('pre', 'st-raw', info.text.slice(0, 20000)); stage.appendChild(pre); return;
    }
    const model = core.jsonModel(data);
    const build = (n, open) => {
      const li = el('li', 'st-jn');
      const head2 = n.key === '' ? '' : n.key;
      if (n.children) {
        const d = el('details', 'st-jd');
        d.open = open;
        const s = el('summary');
        if (head2 !== '') { s.appendChild(el('span', 'st-jk', head2)); s.appendChild(el('span', 'st-jp', ': ')); }
        s.appendChild(el('span', 'st-jt', (n.type === 'array' ? `[${n.size}]` : `{${n.size}}`) + (n.cut ? ' \u2026' : '')));
        d.appendChild(s);
        const ul = el('ul', 'st-jl');
        n.children.forEach((c) => ul.appendChild(build(c, false)));
        d.appendChild(ul);
        li.appendChild(d);
      } else {
        if (head2 !== '') { li.appendChild(el('span', 'st-jk', head2)); li.appendChild(el('span', 'st-jp', ': ')); }
        li.appendChild(el('span', 'st-jv st-j-' + n.type, n.type === 'string' ? JSON.stringify(n.value) : n.value));
      }
      return li;
    };
    const tree = el('ul', 'st-jl st-jroot');
    tree.setAttribute('aria-label', 'JSON tree');
    tree.appendChild(build(model, true));
    stage.appendChild(tree);
  }
  function drawPdf() {
    const box = el('div', 'st-pdf');
    box.setAttribute('aria-label', 'PDF viewer');
    stage.appendChild(box);
    S.pdfBox = box;
  }

  // -- PDF native view: its rectangle follows the stage -------------------------------
  let raf = 0;
  const overlay = () => !!document.querySelector('dialog[open]') || !!(document.getElementById('page-host') && !document.getElementById('page-host').hidden);
  function sync() {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      const box = S.pdfBox && S.pdfBox.isConnected ? S.pdfBox : null;
      const r = box ? box.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
      const visible = !!box && S.active && S.info && S.info.kind === 'pdf' && !overlay() && r.width > 8 && r.height > 8;
      call('fileBounds', { visible, x: r.left, y: r.top, width: r.width, height: r.height }).catch(() => {});
    });
  }
  if (window.ResizeObserver) new window.ResizeObserver(sync).observe(stage);
  window.addEventListener('resize', sync);
  if (window.MutationObserver) new window.MutationObserver(sync).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open', 'hidden'] });

  function paint() {
    note.hidden = !S.error; note.textContent = S.error || '';
    stage.textContent = '';
    S.pdfBox = null;
    const info = S.info;
    nameEl.textContent = info ? info.name : (S.path ? baseName(S.path) : '');
    metaEl.textContent = info ? `${info.kind.toUpperCase()} \u00b7 ${fmtSize(info.size)}` : '';
    if (S.loading) { stage.appendChild(el('p', 'panel-note', 'Loading\u2026')); sync(); return; }
    if (!info) { if (!S.error) empty(); sync(); return; }
    if (info.kind === 'image') drawImage(info);
    else if (info.kind === 'pdf') drawPdf();
    else if (info.kind === 'markdown') drawMarkdown(info);
    else if (info.kind === 'csv' || info.kind === 'tsv') drawTable(info);
    else if (info.kind === 'json') drawJson(info);
    sync();
  }

  async function load(p) {
    const mine = (S.seq += 1);
    S.path = p; S.error = ''; S.loading = true; S.info = null;
    paint();
    try {
      const info = await call('fileOpen', { path: p });
      if (mine !== S.seq) return;
      S.info = info;
    } catch (e) {
      if (mine !== S.seq) return;
      S.error = e.message;
      call('fileClose').catch(() => {});
    }
    S.loading = false;
    paint();
  }

  hub.registerPanelTab('file', 'Preview file', (body) => { S.active = true; if (rootEl.parentNode !== body) body.appendChild(rootEl); paint(); }, () => { S.active = false; sync(); });

  const canPreview = (p) => !!core.previewKind(p);
  hub.studio = Object.assign(hub.studio || {}, {
    canPreview,
    /** Opens a project file (relative path) or an attached file (absolute path) in the Preview file tab. */
    openFile(p) {
      if (!canPreview(p)) { toast('Jade can preview images, PDF, Markdown, CSV, TSV and JSON files.'); return; }
      hub.selectPanelTab('file');
      load(p);
    },
    fileState: S,
  });

  // -- entry points: file names in chat, attachments -----------------------------------
  const PATHISH = /^(?:[A-Za-z]:[\\/]|\/|\.{0,2}\/)?[\w@.+ -]+(?:[\\/][\w@.+ -]+)*\.(?:png|jpe?g|gif|webp|svg|pdf|md|markdown|csv|tsv|json)$/i;
  function linkify(node) {
    if (!node.querySelectorAll) return;
    node.querySelectorAll('code').forEach((c) => {
      if (c.dataset.stFile || (c.parentNode && c.parentNode.tagName === 'PRE')) return;
      const t = c.textContent.trim();
      if (t.length > 300 || !PATHISH.test(t)) return;
      c.dataset.stFile = t;
      c.classList.add('st-filelink');
      c.tabIndex = 0;
      c.setAttribute('role', 'button');
      c.title = 'Preview ' + baseName(t);
    });
  }
  const chat = document.getElementById('chat');
  if (chat && window.MutationObserver) {
    new window.MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach((n) => { if (n.nodeType === 1) linkify(n); }))).observe(chat, { childList: true, subtree: true });
    linkify(chat);
  }
  const fileOf = (target) => {
    const f = target.closest && target.closest('[data-st-file], [data-path]');
    if (!f || (target.closest('button') && !f.matches('button'))) return '';
    return f.dataset.stFile || f.dataset.path || '';
  };
  document.addEventListener('click', (ev) => {
    const p = fileOf(ev.target);
    if (p && canPreview(p)) { ev.preventDefault(); hub.studio.openFile(p); }
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const f = ev.target.closest && ev.target.closest('[data-st-file]');
    if (f) { ev.preventDefault(); hub.studio.openFile(f.dataset.stFile); }
  });
}());
