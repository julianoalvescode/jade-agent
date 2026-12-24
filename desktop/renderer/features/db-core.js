/* Jade Desktop: the Database page, pure part. The statement under the cursor, how a cell is shown, sorting, copy text, the window of rows a
   virtualized grid draws, and how staged edits become the changes the main process builds SQL from. No DOM: tested in Node. */
(function (root, factory) {
  'use strict';
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else root.jadeDb = lib;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const KIND_LABEL = { postgres: 'PostgreSQL', mysql: 'MySQL / MariaDB', mssql: 'SQL Server', sqlite: 'SQLite' };
  const TAGS = ['', 'dev', 'test', 'uat', 'prod'];
  const ROW_H = 28;
  const MAX_CELL = 400;

  /** Read-only is on by default for prod and uat. */
  const defaultReadOnly = (tag) => tag === 'prod' || tag === 'uat';

  /** Splits a script on ';' outside quotes, comments and dollar quotes. Returns [{ text, start, end }] (end is exclusive). */
  function split(text) {
    const out = [];
    const s = String(text || '');
    let start = 0;
    let i = 0;
    const push = (end) => { const raw = s.slice(start, end); const t = raw.trim(); if (t) { const off = raw.indexOf(t); out.push({ text: t, start: start + off, end: start + off + t.length }); } };
    while (i < s.length) {
      const c = s[i];
      const n = s[i + 1];
      if (c === '-' && n === '-') { while (i < s.length && s[i] !== '\n') i += 1; continue; }
      if (c === '/' && n === '*') { const e = s.indexOf('*/', i + 2); i = e < 0 ? s.length : e + 2; continue; }
      if (c === "'" || c === '"' || c === '`') {
        i += 1;
        while (i < s.length) { if (s[i] === c) { if (s[i + 1] === c) { i += 2; continue; } break; } i += 1; }
        i += 1;
        continue;
      }
      if (c === '$') {
        const m = /^\$[A-Za-z_]*\$/.exec(s.slice(i, i + 40));
        if (m) { const e = s.indexOf(m[0], i + m[0].length); i = e < 0 ? s.length : e + m[0].length; continue; }
      }
      if (c === ';') { push(i); start = i + 1; }
      i += 1;
    }
    push(s.length);
    return out;
  }

  /** The statement the cursor is in (or the one just before it). Returns '' when the script is empty. */
  function statementAt(text, offset) {
    const list = split(text);
    if (!list.length) return '';
    const o = Math.max(0, Number(offset) || 0);
    const hit = list.find((x) => o >= x.start && o <= x.end + 1) || list.filter((x) => x.start <= o).pop() || list[0];
    return hit.text;
  }

  /** How a value looks in a cell: { text, kind } where kind is null | num | bool | text | long. NULL is never shown as an empty string. */
  function cell(v) {
    if (v === null || v === undefined) return { text: 'NULL', kind: 'null' };
    if (typeof v === 'number') return { text: String(v), kind: 'num' };
    if (typeof v === 'boolean') return { text: v ? 'true' : 'false', kind: 'bool' };
    const t = typeof v === 'string' ? v : JSON.stringify(v);
    return t.length > MAX_CELL ? { text: t.slice(0, MAX_CELL) + '\u2026', kind: 'long' } : { text: t, kind: 'text' };
  }

  const rank = (v) => (v === null || v === undefined ? 2 : typeof v === 'number' ? 0 : 1);
  /** Sorts a copy of the rows by one column. NULL goes last in both directions. */
  function sortRows(rows, index, dir) {
    if (!dir || index < 0) return rows;
    const k = dir === 'desc' ? -1 : 1;
    return rows.map((r, i) => [r, i]).sort((a, b) => {
      const x = a[0][index];
      const y = b[0][index];
      const rx = rank(x);
      const ry = rank(y);
      if (rx === 2 || ry === 2) return rx === ry ? a[1] - b[1] : rx === 2 ? 1 : -1;
      let d;
      if (rx === 0 && ry === 0) d = x - y;
      else d = String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' });
      return d ? d * k : a[1] - b[1];
    }).map((p) => p[0]);
  }

  const tsvCell = (v) => (v === null || v === undefined ? '' : String(typeof v === 'object' ? JSON.stringify(v) : v).replace(/[\t\r\n]+/g, ' '));
  const toTsv = (columns, rows) => [columns.join('\t'), ...rows.map((r) => r.map(tsvCell).join('\t'))].join('\n');

  /** The rows a grid should draw: [first, last) with a few more above and below. */
  function windowOf(scrollTop, viewH, total, rowH = ROW_H, overscan = 6) {
    const first = Math.max(0, Math.floor(scrollTop / rowH) - overscan);
    const last = Math.min(total, Math.ceil((scrollTop + viewH) / rowH) + overscan);
    return { first, last: Math.max(first, last), height: total * rowH };
  }

  // -- staged edits --------------------------------------------------------------------------
  // pending = { updates: Map(rowKey -> { key, set:{col:value} }), inserts: [{ values }], deletes: Map(rowKey -> key) }
  const newPending = () => ({ updates: new Map(), inserts: [], deletes: new Map() });
  const keyOf = (columns, row, pk) => { const key = {}; for (const c of pk) key[c] = row[columns.indexOf(c)]; return key; };
  const rowKeyOf = (key) => JSON.stringify(key);
  const countPending = (p) => p.updates.size + p.inserts.length + p.deletes.size;

  /** Stage a new value for one cell. Setting it back to the original removes the change. */
  function stageEdit(p, columns, row, pk, col, value) {
    const key = keyOf(columns, row, pk);
    const rk = rowKeyOf(key);
    const cur = p.updates.get(rk) || { key, set: {} };
    const orig = row[columns.indexOf(col)];
    if (value === orig || (value === null && orig === null)) delete cur.set[col]; else cur.set[col] = value;
    if (Object.keys(cur.set).length) p.updates.set(rk, cur); else p.updates.delete(rk);
  }
  function stageDelete(p, columns, row, pk) {
    const key = keyOf(columns, row, pk);
    const rk = rowKeyOf(key);
    if (p.deletes.has(rk)) p.deletes.delete(rk); else { p.deletes.set(rk, key); p.updates.delete(rk); }
  }
  /** The changes the main process validates and turns into parameterized SQL. Deletes first would hide an update, so order is update, insert, delete. */
  function toChanges(p) {
    return [
      ...[...p.updates.values()].map((u) => ({ op: 'update', key: u.key, set: u.set })),
      ...p.inserts.filter((i) => Object.keys(i.values).length).map((i) => ({ op: 'insert', values: i.values })),
      ...[...p.deletes.values()].map((key) => ({ op: 'delete', key })),
    ];
  }

  /** What an input box holds -> the value to stage. An empty box for a nullable column is NULL; numbers stay numbers when the column is numeric. */
  function parseInput(text, type, nullable) {
    const t = String(text);
    if (t === '' && nullable) return null;
    if (/^NULL$/.test(t) && nullable) return null;
    if (/int|numeric|decimal|real|double|float|number|money/i.test(String(type)) && /^-?\d+(\.\d+)?$/.test(t.trim())) return Number(t);
    if (/^bool|^bit$/i.test(String(type)) && /^(true|false)$/i.test(t.trim())) return t.trim().toLowerCase() === 'true';
    return t;
  }

  /** "12 ms", "1.4 s". */
  const duration = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} s`);

  /** Groups the tables by schema and keeps the ones that match the search text (name or schema). */
  function tree(tables, query) {
    const q = String(query || '').trim().toLowerCase();
    const by = new Map();
    for (const t of tables || []) {
      if (q && !(`${t.schema}.${t.name}`.toLowerCase().includes(q))) continue;
      const k = t.schema || '';
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(t);
    }
    return [...by.entries()].map(([schema, items]) => ({ schema, items }));
  }

  /** SELECT * for a table, quoted for the dialect. The main process adds the row limit and checks the names against the catalog. */
  function quote(kind, name) {
    if (kind === 'mysql') return '`' + String(name).replace(/`/g, '``') + '`';
    if (kind === 'mssql') return '[' + String(name).replace(/]/g, ']]') + ']';
    return '"' + String(name).replace(/"/g, '""') + '"';
  }
  const qualified = (kind, t) => (t.schema && kind !== 'sqlite' ? quote(kind, t.schema) + '.' : '') + quote(kind, t.name);
  const selectAll = (kind, t) => `SELECT * FROM ${qualified(kind, t)}`;

  return { KIND_LABEL, TAGS, ROW_H, defaultReadOnly, split, statementAt, cell, sortRows, toTsv, windowOf, newPending, stageEdit, stageDelete, toChanges, countPending, rowKeyOf, keyOf, parseInput, duration, tree, quote, qualified, selectAll };
}));
