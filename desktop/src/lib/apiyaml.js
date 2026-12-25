'use strict';
// A small YAML reader for OpenAPI files. It covers what API descriptions use: block maps and lists, quoted and plain scalars,
// flow lists and maps on one line, `|` and `>` text blocks, comments. It does not cover anchors, tags or multi-document files.
// shortcut: not a full YAML parser; upgrade to a real one only if a spec in the wild needs more than this.
const SKIP = new Set(['__proto__', 'constructor', 'prototype']);

function stripComment(s) {
  let q = '';
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (q) { if (c === '\\' && q === '"') i += 1; else if (c === q) q = ''; } else if (c === '"' || c === "'") { if (i === 0 || /[\s[{,:]/.test(s[i - 1])) q = c; } else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i).trimEnd();
  }
  return s;
}

function splitFlow(s) {
  const out = []; let depth = 0; let q = ''; let cur = '';
  for (const c of s) {
    if (q) { cur += c; if (c === q) q = ''; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '[' || c === '{') depth += 1;
    if (c === ']' || c === '}') depth -= 1;
    if (c === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

function scalar(raw) {
  const s = raw.trim();
  if (s === '' || s === '~' || s === 'null') return null;
  if (s[0] === '"') { try { return JSON.parse(s); } catch { return s.slice(1, -1); } }
  if (s[0] === "'") return s.slice(1, -1).replace(/''/g, "'");
  if (s[0] === '[' && s.endsWith(']')) return splitFlow(s.slice(1, -1)).map(scalar);
  if (s[0] === '{' && s.endsWith('}')) {
    const o = {};
    for (const part of splitFlow(s.slice(1, -1))) {
      const m = /^\s*("[^"]*"|'[^']*'|[^:]+?)\s*:\s*(.*)$/.exec(part);
      if (m && !SKIP.has(m[1])) o[scalar(m[1]) === null ? '' : String(scalar(m[1]))] = scalar(m[2]);
    }
    return o;
  }
  if (s === 'true' || s === 'True') return true;
  if (s === 'false' || s === 'False') return false;
  if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(s)) return Number(s);
  return s;
}

function parseYaml(src) {
  const L = String(src).replace(/\r/g, '').split('\n');
  let p = 0;
  const ind = (s) => s.length - s.trimStart().length;
  const blank = (s) => /^\s*(#.*)?$/.test(s) || /^(---|\.\.\.)\s*$/.test(s);
  const skip = () => { while (p < L.length && blank(L[p])) p += 1; };

  function block(style, parent) {
    const lines = []; let base = -1;
    while (p < L.length && (/^\s*$/.test(L[p]) || ind(L[p]) > parent)) {
      if (!/^\s*$/.test(L[p]) && base < 0) base = ind(L[p]);
      lines.push(L[p].slice(Math.min(base < 0 ? 0 : base, ind(L[p]))));
      p += 1;
    }
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    return style === '|' ? lines.join('\n') : lines.join(' ').replace(/\s+/g, ' ').trim();
  }

  function node(min) {
    skip();
    if (p >= L.length) return null;
    const i0 = ind(L[p]);
    if (i0 < min) return null;
    return /^-(\s|$)/.test(L[p].trim()) ? seq(i0) : map(i0);
  }

  function seq(i0) {
    const out = [];
    while (p < L.length) {
      skip();
      if (p >= L.length || ind(L[p]) !== i0 || !/^-(\s|$)/.test(L[p].trim())) break;
      const after = L[p].trim().slice(1);
      const rest = stripComment(after.trim());
      if (rest === '') { p += 1; out.push(node(i0 + 1)); } else if (/^("[^"]*"|'[^']*'|[^\s[{"'][^:]*?)\s*:(\s|$)/.test(rest)) {
        L[p] = ' '.repeat(i0 + 1 + (after.length - after.trimStart().length)) + after.trimStart();
        out.push(node(i0 + 1));
      } else { p += 1; out.push(scalar(rest)); }
    }
    return out;
  }

  function map(i0) {
    const out = {};
    while (p < L.length) {
      skip();
      if (p >= L.length || ind(L[p]) !== i0) break;
      const t = L[p].trim();
      if (/^-(\s|$)/.test(t)) break;
      const m = /^(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^:]+?))\s*:(?:\s+(.*))?$/.exec(t);
      if (!m) { p += 1; continue; }
      const key = m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3]);
      const rest = stripComment((m[4] || '').trim());
      p += 1;
      let val;
      if (rest === '') {
        skip();
        val = null;
        if (p < L.length) {
          const ni = ind(L[p]);
          if (ni > i0 || (ni === i0 && /^-(\s|$)/.test(L[p].trim()))) val = node(ni > i0 ? i0 + 1 : i0);
        }
      } else if (/^[|>][+-]?$/.test(rest)) val = block(rest[0], i0);
      else val = scalar(rest);
      if (!SKIP.has(key)) out[key] = val;
    }
    return out;
  }

  return node(0);
}

module.exports = { parseYaml };
