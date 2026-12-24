/* Jade Desktop: Artifacts, the pure part. Finds the things in an answer that deserve their own panel (a full HTML page, an SVG, a
   Mermaid diagram, a long document), names them, and keeps their versions when the AI updates the same artifact later.
   No DOM and no Electron: tested in Node. features/artifacts.js draws the cards and the panel. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else root.jadeArtifacts = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const LIMITS = Object.freeze({ bytes: 1024 * 1024, versions: 20, artifacts: 40, docLines: 40, docChars: 2500, fenced: 12 });
  const KIND_LABEL = { html: 'Web page', svg: 'Image (SVG)', mermaid: 'Diagram (Mermaid)', markdown: 'Document' };
  const FENCE = /(^|\n)(```|~~~)[ \t]*([\w+-]*)[^\n]*\n([\s\S]*?)\n\2[ \t]*(?=\n|$)/g;

  const lines = (s) => (s ? s.split('\n').length : 0);
  const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

  function titleOf(kind, content) {
    let m;
    if (kind === 'html' && (m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(content))) return decode(m[1]).replace(/\s+/g, ' ').trim().slice(0, 80);
    if (kind === 'svg' && (m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(content))) return decode(m[1]).replace(/\s+/g, ' ').trim().slice(0, 80);
    if (kind === 'markdown' && (m = /^#{1,3}\s+(.+)$/m.exec(content))) return m[1].replace(/[*_`]/g, '').trim().slice(0, 80);
    if (kind === 'html' && (m = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(content))) return decode(m[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim().slice(0, 80);
    return '';
  }

  /** Classify one fenced block; null when it is not an artifact. */
  function classify(lang, content) {
    const l = String(lang || '').toLowerCase();
    const body = content.trim();
    if (!body) return null;
    if ((l === 'html' || l === 'htm' || l === '') && /<!doctype html|<html[\s>]|<body[\s>]/i.test(body) && body.length >= 200) return 'html';
    if ((l === 'svg' || l === 'xml' || l === 'html' || l === '') && /^<svg[\s>]/i.test(body) && /<\/svg>\s*$/i.test(body) && body.length >= 120) return 'svg';
    if (l === 'mermaid' && body.length >= 10) return 'mermaid';
    if ((l === 'markdown' || l === 'md') && (lines(body) >= LIMITS.docLines || body.length >= LIMITS.docChars)) return 'markdown';
    return null;
  }

  /** Artifacts of one answer, in order. `text` is the answer's markdown. */
  function extract(text) {
    const src = String(text || '');
    const out = [];
    let seen = 0;
    let rest = src;
    FENCE.lastIndex = 0;
    let m;
    while ((m = FENCE.exec(src)) && seen < LIMITS.fenced) {
      seen += 1;
      const kind = classify(m[3], m[4]);
      if (!kind) continue;
      const content = m[4].trim();
      if (content.length > LIMITS.bytes) continue;
      out.push({ kind, content, title: titleOf(kind, content) || KIND_LABEL[kind], untitled: !titleOf(kind, content) });
      rest = rest.replace(m[0], '\n');
    }
    // a long document written straight into the answer (headings, many lines, little code)
    if (!out.length) {
      const prose = rest.trim();
      const heads = (prose.match(/^#{1,3}\s+\S/gm) || []).length;
      if (heads >= 2 && (lines(prose) >= LIMITS.docLines + 20 || prose.length >= LIMITS.docChars * 2) && prose.length <= LIMITS.bytes) {
        out.push({ kind: 'markdown', content: prose, title: titleOf('markdown', prose) || KIND_LABEL.markdown, untitled: !titleOf('markdown', prose) });
      }
    }
    return out;
  }

  const keyOf = (a, ordinal) => a.kind + ':' + (a.untitled ? '#' + ordinal : a.title.toLowerCase());

  /** Plain +/- line counts between two versions: enough to say "what changed" on the card. */
  function delta(oldText, newText) {
    const a = String(oldText).split('\n');
    const b = new Set(a);
    const c = new Set(String(newText).split('\n'));
    const added = String(newText).split('\n').filter((l) => !b.has(l)).length;
    const removed = a.filter((l) => !c.has(l)).length;
    return { added, removed };
  }

  /** The store: key -> { key, kind, title, versions: [{ n, content, delta }] }. */
  const createStore = () => ({ items: new Map(), order: [] });

  /** Add what an answer produced. Returns [{ key, kind, title, n, isNew, changed }] for the cards. Same content again adds no version. */
  function add(store, arts) {
    const res = [];
    const counts = {};
    arts.forEach((a) => {
      counts[a.kind] = (counts[a.kind] || 0) + 1;
      // an untitled artifact of a kind is "the" artifact of that kind, so a later one of the same kind is its next version
      const key = keyOf(a, a.untitled ? counts[a.kind] : 0);
      let it = store.items.get(key);
      let isNew = false;
      if (!it) {
        if (store.order.length >= LIMITS.artifacts) { const old = store.order.shift(); store.items.delete(old); }
        it = { key, kind: a.kind, title: a.title, versions: [] };
        store.items.set(key, it);
        store.order.push(key);
        isNew = true;
      }
      const last = it.versions[it.versions.length - 1];
      let changed = true;
      if (last && last.content === a.content) changed = false;
      else {
        it.title = a.title;
        it.versions.push({ n: it.versions.length + 1, content: a.content, delta: last ? delta(last.content, a.content) : null });
        if (it.versions.length > LIMITS.versions) it.versions.shift();
      }
      res.push({ key, kind: a.kind, title: it.title, n: it.versions[it.versions.length - 1].n, isNew, changed });
    });
    return res;
  }

  const latest = (store, key) => { const it = store.items.get(key); return it ? it.versions[it.versions.length - 1] : null; };
  const version = (store, key, n) => { const it = store.items.get(key); return it ? it.versions.find((v) => v.n === n) || null : null; };

  /** File name for a download or "save into the project". */
  function fileName(item) {
    const ext = { html: '.html', svg: '.svg', markdown: '.md', mermaid: '.mmd' }[item.kind] || '.txt';
    const base = String(item.title || item.kind).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || item.kind;
    return base + ext;
  }

  return { LIMITS, KIND_LABEL, classify, extract, createStore, add, latest, version, delta, fileName, titleOf };
}));
