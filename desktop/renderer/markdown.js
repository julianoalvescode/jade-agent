/* Safe markdown for model output. parse() builds a plain AST (no HTML is ever kept); render() builds DOM nodes with
   createElement and textContent only, so there is no innerHTML anywhere and raw HTML in an answer is shown as text.
   Supports GFM tables, task lists, strikethrough, nested lists, blockquotes, autolinks (https only).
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

  const PUNCT = /[!-\/:-@\[-`{-~]/;
  const URL_RE = /^https:\/\/[^\s<>]+/;

  /** Inline: `code`, **bold**, *italic*, ~~strike~~, [text](https://url), https:// autolinks, backslash escapes. Else text. */
  function inline(src) {
    const out = [];
    let i = 0;
    let text = '';
    const flush = () => { if (text) { out.push({ t: 'text', v: text }); text = ''; } };
    while (i < src.length) {
      const ch = src[i];
      if (ch === '\\' && i + 1 < src.length && PUNCT.test(src[i + 1])) { text += src[i + 1]; i += 2; continue; }
      if (ch === '`') {
        const end = src.indexOf('`', i + 1);
        if (end > i) { flush(); out.push({ t: 'code', v: src.slice(i + 1, end) }); i = end + 1; continue; }
      } else if (ch === '*' && src[i + 1] === '*') {
        const end = src.indexOf('**', i + 2);
        if (end > i + 2) { flush(); out.push({ t: 'strong', c: inline(src.slice(i + 2, end)) }); i = end + 2; continue; }
      } else if (ch === '~' && src[i + 1] === '~') {
        const end = src.indexOf('~~', i + 2);
        if (end > i + 2) { flush(); out.push({ t: 'del', c: inline(src.slice(i + 2, end)) }); i = end + 2; continue; }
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
      } else if (ch === '<' || (ch === 'h' && !/[A-Za-z0-9]/.test(src[i - 1] || ''))) {
        // autolink: <https://x> or a bare https:// URL; both still go through safeHref
        const angle = ch === '<';
        const m = URL_RE.exec(src.slice(i + (angle ? 1 : 0)));
        if (m) {
          let url = m[0];
          if (angle) { const close = url.indexOf('>'); url = close < 0 ? '' : url.slice(0, close); }
          else url = url.replace(/[.,;:!?)\]*'"]+$/, '');
          const href = url && safeHref(url);
          if (href) { flush(); out.push({ t: 'link', href, c: [{ t: 'text', v: url }] }); i += url.length + (angle ? 2 : 0); continue; }
        }
      }
      text += ch;
      i += 1;
    }
    flush();
    return out;
  }

  /** Split one table row on unescaped pipes; an escaped pipe becomes a literal pipe inside the cell. */
  function cells(l) {
    let s = l.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (/(^|[^\\])\|$/.test(s)) s = s.slice(0, -1);
    const out = [];
    let cur = '';
    for (let k = 0; k < s.length; k += 1) {
      if (s[k] === '\\' && s[k + 1] === '|') { cur += '|'; k += 1; }
      else if (s[k] === '|') { out.push(cur.trim()); cur = ''; }
      else cur += s[k];
    }
    out.push(cur.trim());
    return out;
  }
  const SEP_CELL = /^:?-+:?$/;
  /** A header row followed by a delimiter row with the same number of columns starts a table. */
  function tableAt(lines, i) {
    if (i + 1 >= lines.length || !lines[i].includes('|') || !lines[i + 1].includes('-')) return null;
    const sep = cells(lines[i + 1]);
    if (!sep.every((c) => SEP_CELL.test(c))) return null;
    const head = cells(lines[i]);
    if (head.length !== sep.length) return null;
    return { head, align: sep.map((c) => (c[0] === ':' ? (c.endsWith(':') ? 'center' : 'left') : c.endsWith(':') ? 'right' : '')) };
  }

  const FENCE = /^\s{0,3}(```+|~~~+)\s*([^\s`]*)[^`]*$/;
  const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
  const HR = /^\s{0,3}([-*_])\s*(\1\s*){2,}$/;
  const indentOf = (s) => { const t = s.replace(/\t/g, '    '); return t.length - t.trimStart().length; };
  const startsBlock = (lines, i) => FENCE.test(lines[i]) || HEADING.test(lines[i]) || HR.test(lines[i]) || ITEM.test(lines[i]) || /^\s*>/.test(lines[i]) || !!tableAt(lines, i);

  /** A (possibly nested) list whose items sit at `indent`. Returns the block and the next line index. */
  function parseList(lines, i, indent) {
    const first = ITEM.exec(lines[i]);
    const ordered = /\d/.test(first[2]);
    const block = { t: 'list', ordered, start: ordered ? parseInt(first[2], 10) : 1, items: [] };
    while (i < lines.length) {
      const m = ITEM.exec(lines[i]);
      if (!m || indentOf(lines[i]) !== indent || /\d/.test(m[2]) !== ordered) break;
      let body = m[3];
      let task = null;
      const tk = /^\[([ xX])\]\s+(.*)$/.exec(body);
      if (tk) { task = tk[1] !== ' '; body = tk[2]; }
      const item = { c: [], task, sub: [] };
      const para = [body];
      i += 1;
      while (i < lines.length) {
        const l = lines[i];
        if (!l.trim()) {
          // a blank line keeps the list going when another item follows
          let j = i;
          while (j < lines.length && !lines[j].trim()) j += 1;
          if (j < lines.length && ITEM.test(lines[j]) && indentOf(lines[j]) >= indent) { i = j; continue; }
          break;
        }
        const n = ITEM.exec(l);
        if (n && indentOf(l) > indent) { const r = parseList(lines, i, indentOf(l)); item.sub.push(r.block); i = r.next; continue; }
        if (n || (indentOf(l) <= indent && startsBlock(lines, i))) break;
        if (!item.sub.length) para.push(l.trim());
        i += 1;
      }
      item.c = inline(para.join('\n'));
      block.items.push(item);
    }
    return { block, next: i };
  }

  function parse(md) {
    const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
    const blocks = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const fence = FENCE.exec(line);
      if (fence) {
        const body = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith(fence[1])) { body.push(lines[i]); i += 1; }
        i += 1; // closing fence (or end of a streamed, still open block)
        blocks.push({ t: 'codeblock', lang: fence[2] || '', v: body.join('\n') });
        continue;
      }
      if (!line.trim()) { i += 1; continue; }
      const h = HEADING.exec(line);
      if (h) { blocks.push({ t: 'h', level: h[1].length, c: inline(h[2]) }); i += 1; continue; }
      if (HR.test(line)) { blocks.push({ t: 'hr' }); i += 1; continue; }
      if (/^\s*>/.test(line)) {
        const body = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { body.push(lines[i].replace(/^\s*>\s?/, '')); i += 1; }
        blocks.push({ t: 'quote', b: parse(body.join('\n')) });
        continue;
      }
      const tb = tableAt(lines, i);
      if (tb) {
        i += 2;
        const n = tb.head.length;
        const rows = [];
        // a half-received row is padded: missing cells are empty, extra cells are dropped
        while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !FENCE.test(lines[i])) {
          const r = cells(lines[i]);
          while (r.length < n) r.push('');
          rows.push(r.slice(0, n).map(inline));
          i += 1;
        }
        blocks.push({ t: 'table', align: tb.align, head: tb.head.map(inline), rows });
        continue;
      }
      if (ITEM.test(line)) {
        const r = parseList(lines, i, indentOf(line));
        blocks.push(r.block);
        i = r.next;
        continue;
      }
      const para = [line];
      i += 1;
      while (i < lines.length && lines[i].trim() && !startsBlock(lines, i)) { para.push(lines[i]); i += 1; }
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
      } else if (n.t === 'strong' || n.t === 'em' || n.t === 'del') {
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

  function renderList(doc, b) {
    const el = doc.createElement(b.ordered ? 'ol' : 'ul');
    if (b.ordered && b.start !== 1) el.setAttribute('start', String(b.start));
    b.items.forEach((it) => {
      const li = doc.createElement('li');
      if (it.task !== null) {
        li.className = 'task';
        const cb = doc.createElement('input');
        cb.type = 'checkbox'; cb.disabled = true; cb.checked = it.task;
        cb.setAttribute('aria-label', it.task ? 'Done' : 'Not done');
        li.appendChild(cb);
      }
      renderInline(doc, it.c, li);
      it.sub.forEach((s) => li.appendChild(renderList(doc, s)));
      el.appendChild(li);
    });
    return el;
  }

  function renderBlocks(doc, blocks, host, hooks) {
    for (const b of blocks) {
      let el;
      if (b.t === 'p') { el = doc.createElement('p'); renderInline(doc, b.c, el); }
      else if (b.t === 'h') { el = doc.createElement('h' + Math.min(b.level + 2, 6)); renderInline(doc, b.c, el); }
      else if (b.t === 'hr') el = doc.createElement('hr');
      else if (b.t === 'quote') { el = doc.createElement('blockquote'); renderBlocks(doc, b.b, el, hooks); }
      else if (b.t === 'list') el = renderList(doc, b);
      else if (b.t === 'table') {
        el = doc.createElement('div'); el.className = 'md-table';
        el.tabIndex = 0; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Table');
        const t = doc.createElement('table');
        const cell = (tag, c, k) => { const e = doc.createElement(tag); if (b.align[k]) e.className = 'al-' + b.align[k]; renderInline(doc, c, e); return e; };
        const tr = doc.createElement('tr');
        b.head.forEach((c, k) => { const th = cell('th', c, k); th.setAttribute('scope', 'col'); tr.appendChild(th); });
        const thead = doc.createElement('thead'); thead.appendChild(tr); t.appendChild(thead);
        const tb = doc.createElement('tbody');
        b.rows.forEach((r) => { const row = doc.createElement('tr'); r.forEach((c, k) => row.appendChild(cell('td', c, k))); tb.appendChild(row); });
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

  function render(doc, blocks, host, hooks) {
    while (host.firstChild) host.removeChild(host.firstChild);
    renderBlocks(doc, blocks, host, hooks);
  }

  const api = { parse, render, safeHref, inline };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.JadeMarkdown = api;
}(typeof window !== 'undefined' ? window : globalThis));
