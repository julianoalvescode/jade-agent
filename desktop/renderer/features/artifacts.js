/* Jade Desktop: Artifacts. When an answer holds a full web page, an SVG, a Mermaid diagram or a long document, the answer gets an
   "Artifact" card. The card opens the Artifacts tab of the side panel: a web page or SVG runs in a sandboxed frame (opaque origin, its
   own CSP, no network, served by the main process from the jade-artifact: scheme); a document is drawn with the safe markdown
   renderer; a diagram is shown as source (no Mermaid renderer is bundled). Versions: when the AI updates the same artifact, the card
   says v2 and the tab keeps the earlier ones. Copy, Download, Save to project and Open in the editor. Every node is built with textContent. */
(function () {
  'use strict';
  const A = window.jadeArtifacts;
  const api = window.jade;
  const hub = window.jadeApp = window.jadeApp || {};
  if (!A || !api || typeof hub.registerPanelTab !== 'function') return;
  const md = window.JadeMarkdown;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = String(text); return e; };
  const toast = (t) => { if (hub.toast) hub.toast(t); };
  async function call(name, p) {
    const r = await api[name](p);
    if (!r || !r.ok) throw new Error((r && r.error) || 'request failed');
    return r.value;
  }
  const btn = (text, cls, fn, title) => { const b = el('button', 'btn ' + (cls || 'btn-ghost') + ' btn-sm', text); b.type = 'button'; if (title) b.title = title; b.addEventListener('click', fn); return b; };

  let store = A.createStore();
  const S = { key: null, n: 0, urls: new Map() };
  const tab = el('div', 'art-tab');
  let host = null;

  // -- the panel tab ----------------------------------------------------------------------------------------------------------------
  async function frameFor(item, v) {
    const k = item.key + ':' + v.n;
    let url = S.urls.get(k);
    if (!url) { url = (await call('artifactPut', { kind: item.kind, content: v.content })).url; S.urls.set(k, url); }
    const f = el('iframe', 'art-frame');
    f.title = item.title;
    f.setAttribute('sandbox', item.kind === 'html' ? 'allow-scripts' : '');
    f.setAttribute('referrerpolicy', 'no-referrer');
    f.src = url;
    return f;
  }
  async function paint() {
    tab.textContent = '';
    const item = S.key && store.items.get(S.key);
    if (!item) {
      const w = el('div', 'art-empty');
      w.appendChild(el('p', 'panel-empty-title', 'No artifacts yet'));
      w.appendChild(el('p', 'muted small', 'When an answer holds a full web page, an SVG, a diagram or a long document, it opens here.'));
      tab.appendChild(w);
      return;
    }
    const v = A.version(store, item.key, S.n) || A.latest(store, item.key);
    S.n = v.n;
    const head = el('div', 'art-head');
    const t = el('div', 'art-titles');
    t.appendChild(el('p', 'art-title', item.title));
    t.appendChild(el('p', 'art-sub muted small', A.KIND_LABEL[item.kind] + (v.delta ? ` \u00b7 +${v.delta.added} \u2212${v.delta.removed} lines from v${v.n - 1}` : '')));
    head.appendChild(t);
    if (item.versions.length > 1) {
      const sel = el('select', 'art-ver');
      sel.setAttribute('aria-label', 'Version');
      item.versions.forEach((x) => { const o = el('option', '', 'v' + x.n + (x.n === item.versions[item.versions.length - 1].n ? ' (latest)' : '')); o.value = String(x.n); sel.appendChild(o); });
      sel.value = String(v.n);
      sel.addEventListener('change', () => { S.n = Number(sel.value); paint(); });
      head.appendChild(sel);
    }
    tab.appendChild(head);
    const bar = el('div', 'art-bar');
    bar.appendChild(btn('Copy', 'btn-ghost', () => call('copy', { text: v.content }).then(() => toast('Copied.')).catch((e) => toast(e.message))));
    bar.appendChild(btn('Download', 'btn-ghost', () => call('artifactSave', { kind: item.kind, content: v.content, name: A.fileName(item) }).then((r) => { if (r.saved) toast('Saved ' + r.name + '.'); }).catch((e) => toast(e.message))));
    bar.appendChild(btn('Open in editor', 'btn-primary', () => openInEditor(item, v), 'Save it in the project (artifacts folder) and open it in the Code page'));
    tab.appendChild(bar);
    const view = el('div', 'art-view');
    tab.appendChild(view);
    try {
      if (item.kind === 'html' || item.kind === 'svg') view.appendChild(await frameFor(item, v));
      else if (item.kind === 'markdown' && md) { const d = el('div', 'art-doc answer'); md.render(document, md.parse(v.content), d, { copy: (x) => call('copy', { text: x }) }); view.appendChild(d); }
      else {
        view.appendChild(el('p', 'art-note muted small', 'This build has no Mermaid renderer, so the diagram is shown as its source. Paste it into any Mermaid viewer, or ask Jade to draw it as SVG.'));
        view.appendChild(el('pre', 'art-src', v.content));
      }
    } catch (e) { view.appendChild(el('p', 'art-note', e.message)); }
  }
  async function openInEditor(item, v) {
    const rel = 'artifacts/' + A.fileName(item);
    try {
      try { await call('editorCreate', { path: rel, kind: 'file' }); } catch (e) { if (!/exist/i.test(e.message)) throw e; }
      await call('editorWrite', { path: rel, content: v.content, force: true });
      if (hub.openPage) hub.openPage('code');
      if (hub.editor && hub.editor.openFile) hub.editor.openFile(rel, { preview: false });
      toast('Saved as ' + rel + ' in the project.');
    } catch (e) { toast(e.message); }
  }
  hub.registerPanelTab('artifacts', 'Artifacts', (h) => { host = h; if (tab.parentNode !== h) h.appendChild(tab); paint(); }, () => { tab.textContent = ''; });

  function show(key, n) {
    S.key = key; S.n = n || 0;
    hub.selectPanelTab('artifacts');
  }

  // -- the card in the answer ---------------------------------------------------------------------------------------------------------------
  function card(c) {
    const item = store.items.get(c.key);
    const d = el('div', 'art-card');
    d.dataset.artifact = c.key;
    const ico = el('span', 'art-ico', { html: '</>', svg: 'SVG', mermaid: 'MMD', markdown: 'DOC' }[c.kind]);
    ico.setAttribute('aria-hidden', 'true');
    d.appendChild(ico);
    const t = el('div', 'art-card-text');
    t.appendChild(el('p', 'art-card-title', c.title));
    const bits = [A.KIND_LABEL[c.kind], 'v' + c.n + (c.n > 1 && c.changed ? ' (updated)' : ''), item ? A.latest(store, c.key).content.split('\n').length + ' lines' : ''];
    t.appendChild(el('p', 'art-card-sub muted small', bits.filter(Boolean).join(' \u00b7 ')));
    d.appendChild(t);
    const o = btn('Open', 'btn-primary', () => show(c.key, c.n), 'Open in the Artifacts panel');
    d.appendChild(o);
    return d;
  }
  hub.on('answer', (a) => {
    if (!a || !a.body || a.body.querySelector('.art-card')) return;
    let found;
    try { found = A.extract(a.text); } catch { return; }
    if (!found.length) return;
    const res = A.add(store, found);
    const wrap = el('div', 'art-cards');
    res.forEach((c) => wrap.appendChild(card(c)));
    a.body.appendChild(wrap);
    const last = res[res.length - 1];
    if (hub.panelTab && hub.panelTab() === 'artifacts') show(last.key, last.n); // the tab is open: it follows the update
    else { S.key = S.key || last.key; S.n = S.key === last.key ? last.n : S.n; }
  });
  hub.on('chat:clear', () => { store = A.createStore(); S.key = null; S.n = 0; S.urls.clear(); if (host) paint(); });

  hub.artifacts = { show, store: () => store, paint };
}());
