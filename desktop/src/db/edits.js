'use strict';
// Pending edits of the Database client -> parameterized statements. A change names a table, the columns it may touch and the primary key
// of the row; the values always travel as parameters, never inside the SQL text. `preview` is the same statement with the values written
// in, for the screen only (the dialog "Review changes").
const sql = require('./sql');

const MAX_CHANGES = 500;

function cleanValue(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') { if (v.length > 1000000) throw new Error('a value is too large'); return v; }
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new Error('a number is not valid'); return v; }
  if (typeof v === 'boolean') return v;
  throw new Error('a value must be text, a number, true / false or null');
}

/**
 * dialect: postgres | mysql | mssql | sqlite
 * table: { schema?, name, columns: [names the table has], pk: [primary key column names] }
 * changes: [{ op: 'update', key: {col: value}, set: {col: value} } | { op: 'insert', values: {col: value} } | { op: 'delete', key: {col: value} }]
 * Returns [{ op, sql, params, preview }].
 */
function build(dialect, table, changes) {
  if (!sql.DIALECTS.includes(dialect)) throw new Error('unknown database kind');
  if (!table || typeof table.name !== 'string' || !Array.isArray(table.columns) || !Array.isArray(table.pk)) throw new Error('the table is not valid');
  if (!Array.isArray(changes) || !changes.length) throw new Error('there is nothing to apply');
  if (changes.length > MAX_CHANGES) throw new Error(`at most ${MAX_CHANGES} changes can be applied at once`);
  const known = new Set(table.columns);
  const pk = table.pk.slice();
  const target = sql.qualified(dialect, table.schema, table.name);
  const q = (c) => { if (!known.has(c)) throw new Error(`the table has no column "${c}"`); return sql.quoteIdent(dialect, c); };

  /** `col = ?` pairs joined with AND; a NULL key value becomes `col IS NULL` and takes no parameter. */
  function where(key, params) {
    if (!pk.length) throw new Error('this table has no primary key, so rows cannot be changed safely');
    if (!key || typeof key !== 'object') throw new Error('a change needs the key of the row');
    const parts = [];
    for (const c of pk) {
      if (!Object.prototype.hasOwnProperty.call(key, c)) throw new Error(`the key is missing the column "${c}"`);
      const v = cleanValue(key[c]);
      if (v === null) { parts.push(`${q(c)} IS NULL`); continue; }
      params.push(v);
      parts.push(`${q(c)} = ${sql.placeholder(dialect, params.length)}`);
    }
    return parts.join(' AND ');
  }
  const show = (text, params) => text.replace(/\$(\d+)|@p(\d+)|\?/g, (m, a, b) => {
    // shortcut: the preview fills "?" in order and $n / @pn by number; it is display only
    show.i = (show.i || 0);
    if (m === '?') return sql.literal(params[show.i++]);
    return sql.literal(params[Number(a || b) - 1]);
  });

  return changes.map((ch) => {
    if (!ch || typeof ch !== 'object') throw new Error('a change is not valid');
    const params = [];
    let text;
    if (ch.op === 'update') {
      const cols = Object.keys(ch.set || {});
      if (!cols.length) throw new Error('an update needs at least one column to change');
      const sets = cols.map((c) => { const v = cleanValue(ch.set[c]); params.push(v); return `${q(c)} = ${sql.placeholder(dialect, params.length)}`; });
      text = `UPDATE ${target} SET ${sets.join(', ')} WHERE ${where(ch.key, params)}`;
    } else if (ch.op === 'insert') {
      const cols = Object.keys(ch.values || {});
      if (!cols.length) text = dialect === 'mysql' ? `INSERT INTO ${target} () VALUES ()` : `INSERT INTO ${target} DEFAULT VALUES`;
      else {
        const marks = cols.map((c) => { params.push(cleanValue(ch.values[c])); return sql.placeholder(dialect, params.length); });
        text = `INSERT INTO ${target} (${cols.map(q).join(', ')}) VALUES (${marks.join(', ')})`;
      }
    } else if (ch.op === 'delete') {
      text = `DELETE FROM ${target} WHERE ${where(ch.key, params)}`;
    } else throw new Error('unknown change');
    show.i = 0;
    return { op: ch.op, sql: text, params, preview: show(text, params) + ';' };
  });
}

module.exports = { build, cleanValue, MAX_CHANGES };
