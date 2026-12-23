/* Safe markdown for model output. parse() builds a plain AST (no HTML is ever kept); render() builds DOM nodes with
   createElement and textContent only, so there is no innerHTML anywhere and raw HTML in an answer is shown as text.
   Classic script (the renderer cannot load ES modules from file://); also loadable from Node for tests. */
(function (root) {
  'use strict';

  const MAX_LINK = 2048;

  /** Only https links without credentials survive; anything else is shown as plain text. */
  function safeHref(href) {
    if (typeof href !== 'string' || href.length > MAX_LINK || /[\u0000-\u001f\u007f\s]/.test(href)) return null;
    let u;
    try { u = new URL(href); } catch { return null; }
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.toString();
  }

  /** Inline: `code`, **bold**, *italic*, [text](https://url). Everything else is text. */
  function inline(src) {
    const out = [];
    let i = 0;
    let text = '';
    const flush = () => { if (text) { out.push({ t: 'text', v: text }); text = ''; } };
    while (i < src.length) {
      const ch = src[i];
      if (ch === '`') {
        const end = src.indexOf('`', i + 1);
        if (end > i) { flush(); out.push({ t: 'code', v: src.slice(i + 1, end) }); i = end + 1; continue; }
      } else if (ch === '*' && src[i + 1] === '*') {
        const end = src.indexOf('**', i + 2);
        if (end > i + 2) { flush(); out.push({ t: 'strong', c: inline(src.slice(i + 2, end)) }); i = end + 2; continue; }
      } else if (ch === '*' && src[i + 1] !== ' ' && src[i + 1] !== '*') {
        const end = src.indexOf('*', i + 1);
        if (end > i + 1 && src[end - 1] !== ' ') { flush(); out.push({ t: 'em', c: inline(src.slice(i + 1, end)) }); i = end + 1; continue; }
      } else if (ch === '[') {
        const m = /^\[([^\]\n]{1,200})\]\(([^)\s]{1,2048})\)/.exec(src.slice(i));
        if (m) {
          const href = safeHref(m[2]);
          flush();
          if (href) out.push({ t: 'link', href, c: inline(m[1]) });
          else out.push({ t: 'text', v: m[1] });
          i += m[0].length;
          continue;
        }
      }
      text += ch;
      i += 1;
    }
    flush();
    return out;
  }

  const isRow = (l) => /^\s*\|.*\|\s*$/.test(l);
  const isSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
  const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

  function parse(md) {
    const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
    const blocks = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const fence = /^\s{0,3}(```+|~~~+)\s*([A-Za-z0-9_+-]*)\s*$/.exec(line);
      if (fence) {
        const body = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith(fence[1])) { body.push(lines[i]); i += 1; }
        i += 1; // closing fence (or end of a streamed, still open block)
        blocks.push({ t: 'codeblock', lang: fence[2] || '', v: body.join('\n') });
        continue;
      }
      if (!line.trim()) { i += 1; continue; }
      const h = /^(#{1,3})\s+(.+)$/.exec(line);
      if (h) { blocks.push({ t: 'h', level: h[1].length, c: inline(h[2]) }); i += 1; continue; }
      if (/^\s{0,3}([-*_])\s*(\1\s*){2,}$/.test(line)) { blocks.push({ t: 'hr' }); i += 1; continue; }
      if (/^\s*>/.test(line)) {
        const body = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { body.push(lines[i].replace(/^\s*>\s?/, '')); i += 1; }
        blocks.push({ t: 'quote', c: inline(body.join(' ')) });
        continue;
      }
      if (isRow(line) && i + 1 < lines.length && isSep(lines[i + 1])) {
        const head = cells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && isRow(lines[i])) { rows.push(cells(lines[i]).map(inline)); i += 1; }
        blocks.push({ t: 'table', head: head.map(inline), rows });
        continue;
      }
      const li = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (li) {
        const ordered = /\d/.test(li[1]);
        const items = [];
        while (i < lines.length) {
          const m = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
          if (!m || /\d/.test(m[1]) !== ordered) break;
          items.push(inline(m[2]));
          i += 1;
        }
        blocks.push({ t: 'list', ordered, items });
        continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^\s{0,3}(```|~~~)/.test(lines[i]) && !/^(#{1,3})\s/.test(lines[i]) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]) && !/^\s*>/.test(lines[i])) {
        para.push(lines[i]);
        i += 1;
      }
      blocks.push({ t: 'p', c: inline(para.join('\n')) });
    }
    return blocks;
  }

  function renderInline(doc, nodes, parent) {
    for (const n of nodes) {
      if (n.t === 'text') {
        const parts = n.v.split('\n');
        parts.forEach((p, k) => { if (k) parent.appendChild(doc.createElement('br')); parent.appendChild(doc.createTextNode(p)); });
      } else if (n.t === 'code') {
        const e = doc.createElement('code'); e.textContent = n.v; parent.appendChild(e);
      } else if (n.t === 'strong' || n.t === 'em') {
        const e = doc.createElement(n.t); renderInline(doc, n.c, e); parent.appendChild(e);
      } else if (n.t === 'link') {
        const a = doc.createElement('a');
        a.setAttribute('href', '#');
        a.dataset.href = n.href; // opened through the main process allowlist, never by the renderer
        a.setAttribute('rel', 'noreferrer');
        a.title = n.href;
        renderInline(doc, n.c, a);
        parent.appendChild(a);
      }
    }
  }

  function render(doc, blocks, host, hooks) {
    while (host.firstChild) host.removeChild(host.firstChild);
    for (const b of blocks) {
      let el;
      if (b.t === 'p') { el = doc.createElement('p'); renderInline(doc, b.c, el); }
      else if (b.t === 'h') { el = doc.createElement('h' + (b.level + 2)); renderInline(doc, b.c, el); }
      else if (b.t === 'hr') el = doc.createElement('hr');
      else if (b.t === 'quote') { el = doc.createElement('blockquote'); renderInline(doc, b.c, el); }
      else if (b.t === 'list') {
        el = doc.createElement(b.ordered ? 'ol' : 'ul');
        b.items.forEach((it) => { const li = doc.createElement('li'); renderInline(doc, it, li); el.appendChild(li); });
      } else if (b.t === 'table') {
        el = doc.createElement('div'); el.className = 'md-table';
        const t = doc.createElement('table');
        const tr = doc.createElement('tr');
        b.head.forEach((c) => { const th = doc.createElement('th'); th.setAttribute('scope', 'col'); renderInline(doc, c, th); tr.appendChild(th); });
        const thead = doc.createElement('thead'); thead.appendChild(tr); t.appendChild(thead);
        const tb = doc.createElement('tbody');
        b.rows.forEach((r) => { const row = doc.createElement('tr'); r.forEach((c) => { const td = doc.createElement('td'); renderInline(doc, c, td); row.appendChild(td); }); tb.appendChild(row); });
        t.appendChild(tb); el.appendChild(t);
      } else if (b.t === 'codeblock') {
        el = doc.createElement('div'); el.className = 'codeblock';
        const bar = doc.createElement('div'); bar.className = 'codeblock-bar';
        const lang = doc.createElement('span'); lang.textContent = b.lang || 'text'; bar.appendChild(lang);
        const copy = doc.createElement('button'); copy.type = 'button'; copy.className = 'copy'; copy.textContent = 'Copy';
        copy.setAttribute('aria-label', 'Copy code block');
        copy.addEventListener('click', () => { if (hooks && hooks.copy) hooks.copy(b.v, copy); });
        bar.appendChild(copy);
        const pre = doc.createElement('pre'); const code = doc.createElement('code'); code.textContent = b.v; pre.appendChild(code);
        el.appendChild(bar); el.appendChild(pre);
      }
      if (el) host.appendChild(el);
    }
  }

  const api = { parse, render, safeHref, inline };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.JadeMarkdown = api;
}(typeof window !== 'undefined' ? window : globalThis));
