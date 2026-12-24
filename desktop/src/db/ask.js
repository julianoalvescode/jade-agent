'use strict';
// "Ask Jade" for the Database page: builds the text that goes into the chat box. The user reads it and presses Send; Jade never sends
// it on its own. It holds the schema (names and types only). Sample rows are added only when the user ticks the box, after redaction.

const KIND_NAME = { postgres: 'PostgreSQL', mysql: 'MySQL / MariaDB', mssql: 'SQL Server', sqlite: 'SQLite' };
const SECRET_COLUMN = /pass(word|wd)?|secret|token|api[_-]?key|private|credential|auth|salt|hash|card|cvv|cpf|cnpj|ssn|iban/i;
const MAX_SAMPLE_CELL = 80;

/** One value of a sample row, without anything that looks like personal data or a secret. */
function redactValue(column, v) {
  if (v === null || v === undefined) return null;
  if (SECRET_COLUMN.test(column)) return '***';
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  let s = String(v);
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '***@***');
  s = s.replace(/\b(?:eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*|[A-Fa-f0-9]{32,}|[A-Za-z0-9_-]{40,})\b/g, '***');
  s = s.replace(/\b\d{9,}\b/g, (m) => '*'.repeat(m.length));
  return s.length > MAX_SAMPLE_CELL ? s.slice(0, MAX_SAMPLE_CELL) + '\u2026' : s;
}
const redactRows = (columns, rows) => rows.map((r) => r.map((v, i) => redactValue(columns[i] || '', v)));

function schemaText(tables) {
  return tables.map((t) => {
    const cols = (t.columns || []).map((c) => `${c.name} ${c.type}${c.pk ? ' PK' : ''}${c.nullable ? '' : ' NOT NULL'}${c.fk ? ` -> ${c.fk.table}.${c.fk.column}` : ''}`).join(', ');
    return `- ${t.schema ? t.schema + '.' : ''}${t.name} (${cols})`;
  }).join('\n');
}

function build({ task, kind, connName, tables, sql, request, samples }) {
  const head = `Database: ${KIND_NAME[kind] || kind}${connName ? ` (connection "${connName}")` : ''}.`;
  const lines = [];
  if (task === 'write') lines.push('Write a SQL query for this request. Use only the tables and columns below. Return the query in one code block, then one short note on what it does.', '', `Request: ${request || '(describe what you need here)'}`);
  else if (task === 'explain') lines.push('Explain what this SQL does, step by step, and point out anything risky (missing WHERE, full scans, locks).');
  else lines.push('Optimize this SQL. Say what is slow and why, give the improved query in one code block, and name the index that would help, if any.');
  if (sql && sql.trim()) lines.push('', '```sql', sql.trim(), '```');
  lines.push('', head, 'Schema (names and types only, no data):', schemaText(tables || []) || '(no tables loaded)');
  if (samples && samples.length) {
    lines.push('', 'Sample rows (redacted by Jade, up to 3 per table):');
    for (const s of samples) lines.push(`- ${s.table}: ${JSON.stringify({ columns: s.columns, rows: s.rows })}`);
  }
  return lines.join('\n') + '\n';
}

module.exports = { build, redactValue, redactRows, schemaText, SECRET_COLUMN };
