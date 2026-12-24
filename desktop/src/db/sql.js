'use strict';
// The Database client's SQL helpers, pure functions only: split a script into statements, classify a statement (read or write,
// destructive or not), add the default row limit, quote identifiers and hide secrets. Nothing here touches a database or the disk.
// shortcut: this is a tokenizer, not a full SQL parser. When it cannot be sure a statement is read-only it says "write", and read-only
// connections refuse it (the drivers also open a read-only transaction where the database supports one).

const DIALECTS = ['postgres', 'mysql', 'mssql', 'sqlite'];

/** Walks the text and calls fn(kind, text, start) for every piece: 'word', 'string', 'ident', 'comment', 'punct', 'space'. */
function tokenize(text, dialect) {
  const out = [];
  const s = String(text);
  let i = 0;
  const n = s.length;
  const push = (kind, start, end) => out.push({ kind, text: s.slice(start, end), start, end });
  while (i < n) {
    const c = s[i];
    const d = s[i + 1];
    if (/\s/.test(c)) { let j = i + 1; while (j < n && /\s/.test(s[j])) j++; push('space', i, j); i = j; continue; }
    if (c === '-' && d === '-') { let j = i + 2; while (j < n && s[j] !== '\n') j++; push('comment', i, j); i = j; continue; }
    if (c === '#' && dialect === 'mysql') { let j = i + 1; while (j < n && s[j] !== '\n') j++; push('comment', i, j); i = j; continue; }
    if (c === '/' && d === '*') { const j = s.indexOf('*/', i + 2); const e = j < 0 ? n : j + 2; push('comment', i, e); i = e; continue; }
    if (c === "'" || (c === '"' && dialect !== 'postgres' && dialect !== 'sqlite' && dialect !== 'mssql')) {
      // string literal ('' is an escaped quote; MySQL also accepts a backslash escape)
      let j = i + 1;
      while (j < n) {
        if (dialect === 'mysql' && s[j] === '\\') { j += 2; continue; }
        if (s[j] === c) { if (s[j + 1] === c) { j += 2; continue; } break; }
        j++;
      }
      push('string', i, Math.min(j + 1, n)); i = Math.min(j + 1, n); continue;
    }
    if (c === '"' || c === '`' || (c === '[' && dialect === 'mssql')) {
      const close = c === '[' ? ']' : c;
      let j = i + 1;
      while (j < n) { if (s[j] === close) { if (s[j + 1] === close) { j += 2; continue; } break; } j++; }
      push('ident', i, Math.min(j + 1, n)); i = Math.min(j + 1, n); continue;
    }
    if (c === '$' && dialect === 'postgres') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(s.slice(i, i + 80));
      if (m) { const j = s.indexOf(m[0], i + m[0].length); const e = j < 0 ? n : j + m[0].length; push('string', i, e); i = e; continue; }
    }
    if (/[A-Za-z_\u0080-\uffff]/.test(c)) { let j = i + 1; while (j < n && /[A-Za-z0-9_$\u0080-\uffff]/.test(s[j])) j++; push('word', i, j); i = j; continue; }
    if (/[0-9]/.test(c)) { let j = i + 1; while (j < n && /[0-9A-Za-z_.]/.test(s[j])) j++; push('word', i, j); i = j; continue; }
    push('punct', i, i + 1); i++;
  }
  return out;
}

/** The script cut at top-level semicolons: [{text, start, end}], without empty or comment-only statements. */
function splitStatements(text, dialect) {
  const s = String(text);
  const toks = tokenize(s, dialect);
  const parts = [];
  let from = 0;
  let depth = 0; // BEGIN ... END blocks (triggers, T-SQL) keep their semicolons
  let sawCase = 0;
  for (const t of toks) {
    if (t.kind === 'word') {
      const w = t.text.toLowerCase();
      if (w === 'case') sawCase++;
      else if (w === 'begin' && dialect !== 'mssql' && /\btrigger\b/i.test(s.slice(from, t.start))) depth++;
      else if (w === 'end' && sawCase > 0) sawCase--;
      else if (w === 'end' && depth > 0) depth--;
    }
    if (t.kind === 'punct' && t.text === ';' && depth === 0) { parts.push([from, t.end]); from = t.end; }
  }
  if (from < s.length) parts.push([from, s.length]);
  const out = [];
  for (const [a, b] of parts) {
    const raw = s.slice(a, b);
    if (!tokenize(raw, dialect).some((t) => t.kind !== 'space' && t.kind !== 'comment' && !(t.kind === 'punct' && t.text === ';'))) continue;
    const lead = raw.length - raw.trimStart().length;
    out.push({ text: raw.trim(), start: a + lead, end: b });
  }
  return out;
}

/** The statement that contains the cursor offset (or the one right before it when the cursor sits between two). */
function statementAt(text, offset, dialect) {
  const list = splitStatements(text, dialect);
  if (!list.length) return null;
  const hit = list.find((x) => offset >= x.start && offset <= x.end);
  if (hit) return hit;
  const before = list.filter((x) => x.end <= offset);
  return before.length ? before[before.length - 1] : list[0];
}

/** Words of a statement at nesting depth 0 and below, lower case, without strings, comments and quoted names. */
function words(sql, dialect) {
  const out = [];
  let depth = 0;
  for (const t of tokenize(sql, dialect)) {
    if (t.kind === 'punct') { if (t.text === '(') depth++; else if (t.text === ')') depth = Math.max(0, depth - 1); else if (t.text === '=' || t.text === ';') out.push({ w: t.text, depth }); continue; }
    if (t.kind === 'word') out.push({ w: t.text.toLowerCase(), depth });
  }
  return out;
}

/**
 * What a statement is. Returns { verb, kind: 'read'|'write', destructive: string[] }.
 * 'read' means it only reads: SELECT / WITH ... SELECT / SHOW / DESCRIBE / EXPLAIN (without ANALYZE of a write) / VALUES / read-only PRAGMA.
 * destructive lists why a confirmation is required: DROP, TRUNCATE, ALTER, DELETE without WHERE, UPDATE without WHERE.
 */
function classify(sql, dialect) {
  const ws = words(sql, dialect);
  if (!ws.length) return { verb: '', kind: 'read', destructive: [] };
  const verb = ws[0].w;
  const destructive = [];
  const top = ws.filter((x) => x.depth === 0).map((x) => x.w);
  const hasWhere = top.includes('where');
  const any = (set) => ws.some((x) => set.has(x.w));
  const all = ws.map((x) => x.w);

  // destructive checks run over every statement keyword, also inside a WITH ... DELETE or EXPLAIN ANALYZE
  const lead = verb === 'with' || verb === 'explain';
  const effective = lead ? (ws.find((x) => ['insert', 'update', 'delete', 'merge', 'drop', 'truncate', 'alter'].includes(x.w)) || { w: verb }).w : verb;
  if (effective === 'drop') destructive.push('DROP');
  if (effective === 'truncate') destructive.push('TRUNCATE');
  if (effective === 'alter') destructive.push('ALTER');
  if (effective === 'delete' && !hasWhere) destructive.push('DELETE without WHERE');
  if (effective === 'update' && !hasWhere) destructive.push('UPDATE without WHERE');
  if (verb === 'create' && all.includes('or') && all.includes('replace')) destructive.push('CREATE OR REPLACE');

  let kind = 'write';
  if (verb === 'select' || verb === 'values' || verb === 'show' || verb === 'describe' || verb === 'desc') {
    kind = 'read';
    // SELECT ... INTO creates a table (T-SQL, PostgreSQL); FOR UPDATE takes locks; pg_sleep and friends are fine
    if (verb === 'select' && (all.includes('into') && top.includes('into'))) kind = 'write';
    if (verb === 'select' && top.includes('for') && /\bfor\s+(no\s+key\s+)?(update|share)\b/i.test(sql)) kind = 'write';
  } else if (verb === 'with') {
    kind = any(new Set(['insert', 'update', 'delete', 'merge'])) ? 'write' : 'read';
  } else if (verb === 'explain') {
    const analyze = all.includes('analyze') || all.includes('analyse');
    kind = analyze && any(new Set(['insert', 'update', 'delete', 'merge', 'drop', 'create', 'alter', 'truncate'])) ? 'write' : 'read';
  } else if (verb === 'pragma') {
    kind = ws.some((x) => x.w === '=') ? 'write' : 'read';
  }
  if (kind === 'read' && any(new Set(['pg_terminate_backend', 'pg_cancel_backend', 'lo_import', 'lo_export', 'dblink_exec']))) kind = 'write';
  return { verb, kind, destructive };
}

/** First reason a script cannot run on a read-only connection, or '' when every statement only reads. */
function readOnlyViolation(statements, dialect) {
  for (const st of statements) {
    const c = classify(typeof st === 'string' ? st : st.text, dialect);
    if (c.kind !== 'read') return `This connection is read-only. ${c.verb.toUpperCase()} statements are not allowed.`;
  }
  return '';
}

/** All destructive reasons of a script: [{statement, reasons}] for the confirm dialog. */
function destructiveOf(statements, dialect) {
  const out = [];
  for (const st of statements) {
    const text = typeof st === 'string' ? st : st.text;
    const c = classify(text, dialect);
    if (c.destructive.length) out.push({ statement: text, reasons: c.destructive });
  }
  return out;
}

/** Adds the default row limit to a plain SELECT that has none. Returns { sql, limited } and never touches anything else. */
function injectLimit(sql, dialect, limit) {
  const n = Math.max(1, Math.floor(Number(limit) || 0));
  const text = String(sql).trim().replace(/;+\s*$/, '');
  const c = classify(text, dialect);
  if (c.kind !== 'read' || (c.verb !== 'select' && c.verb !== 'with')) return { sql: String(sql), limited: false };
  const ws = words(text, dialect);
  const top = ws.filter((x) => x.depth === 0).map((x) => x.w);
  if (top.includes('limit') || top.includes('fetch') || top.includes('offset') || top.includes('for') || top.includes('into')) return { sql: String(sql), limited: false };
  if (dialect === 'mssql') {
    if (c.verb !== 'select' || top.includes('union') || top.includes('intersect') || top.includes('except')) return { sql: String(sql), limited: false };
    if (/^\s*select\s+(distinct\s+)?top\b/i.test(text.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, ' '))) return { sql: String(sql), limited: false };
    const m = /^(\s*(?:\/\*[\s\S]*?\*\/|--[^\n]*\n|\s)*select\s+(?:distinct\s+|all\s+)?)/i.exec(text);
    if (!m) return { sql: String(sql), limited: false };
    return { sql: `${m[1]}TOP (${n}) ${text.slice(m[1].length)}`, limited: true };
  }
  const last = text.split('\n').pop();
  const nl = /--/.test(last) ? '\n' : ' '; // a trailing line comment must not swallow the LIMIT
  return { sql: `${text}${nl}LIMIT ${n}`, limited: true };
}

/** One page of a SELECT: the query becomes a sub-query and a LIMIT / OFFSET goes around it. */
function pageSql(sql, dialect, limit, offset) {
  const n = Math.max(1, Math.floor(Number(limit) || 0));
  const k = Math.max(0, Math.floor(Number(offset) || 0));
  const text = String(sql).trim().replace(/;+\s*$/, '');
  const c = classify(text, dialect);
  if (c.kind !== 'read' || (c.verb !== 'select' && c.verb !== 'with')) throw new Error('Only a SELECT can be paged.');
  if (dialect === 'mssql') {
    if (c.verb === 'with') throw new Error('SQL Server cannot page a WITH query. Add TOP or OFFSET / FETCH to it yourself.');
    return `SELECT * FROM (\n${text}\n) AS jade_page ORDER BY (SELECT NULL) OFFSET ${k} ROWS FETCH NEXT ${n} ROWS ONLY`;
  }
  return `SELECT * FROM (\n${text}\n) AS jade_page LIMIT ${n} OFFSET ${k}`;
}

function quoteIdent(dialect, name) {
  const s = String(name);
  if (!s || s.length > 256 || /[\u0000\r\n]/.test(s)) throw new Error('invalid name');
  if (dialect === 'mysql') return '`' + s.replace(/`/g, '``') + '`';
  if (dialect === 'mssql') return '[' + s.replace(/]/g, ']]') + ']';
  return '"' + s.replace(/"/g, '""') + '"';
}
const qualified = (dialect, schema, name) => (schema ? quoteIdent(dialect, schema) + '.' : '') + quoteIdent(dialect, name);
const placeholder = (dialect, i) => (dialect === 'postgres' ? '$' + i : dialect === 'mssql' ? '@p' + i : '?');

/** A value as SQL text for the PREVIEW only. The statements Jade runs always use parameters. */
function literal(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number' || typeof v === 'bigint') return String(v);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return "'" + String(v).replace(/'/g, "''") + "'";
}

/** Hides secrets in any text that may reach the screen or a log: the given values, URL passwords and password=... pairs. */
function redact(text, secrets) {
  let out = String(text === undefined || text === null ? '' : text);
  for (const sec of secrets || []) if (typeof sec === 'string' && sec.length >= 3) out = out.split(sec).join('***');
  out = out.replace(/([a-z][a-z0-9+.-]*:\/\/[^\s:/@]*):[^\s@/]+@/gi, '$1:***@');
  out = out.replace(/(\b(?:password|pwd|passwd|pass)\b\s*[=:]\s*)('[^']*'|"[^"]*"|[^\s;,&]+)/gi, '$1***');
  return out;
}

module.exports = { DIALECTS, tokenize, splitStatements, statementAt, classify, readOnlyViolation, destructiveOf, injectLimit, pageSql, quoteIdent, qualified, placeholder, literal, redact };
