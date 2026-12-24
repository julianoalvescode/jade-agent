'use strict';
// Schema questions for the explorer tree, one set of queries per database kind. `run(sql, params)` resolves to rows as arrays, so a
// column is read by position and the case of the column names (MySQL upper-cases information_schema) does not matter.
// Every name goes in as a parameter; no name is ever written into the SQL text.

const str = (v) => (v === null || v === undefined ? '' : String(v));

const PG = {
  tables: `SELECT table_schema, table_name, table_type FROM information_schema.tables
    WHERE table_schema NOT IN ('pg_catalog', 'information_schema') AND table_schema NOT LIKE 'pg\\_toast%' AND table_schema NOT LIKE 'pg\\_temp%' ORDER BY 1, 2`,
  columns: `SELECT c.column_name, CASE WHEN c.data_type = 'USER-DEFINED' OR c.data_type = 'ARRAY' THEN c.udt_name ELSE c.data_type END
      || COALESCE('(' || c.character_maximum_length || ')', ''), c.is_nullable, c.column_default,
    CASE WHEN EXISTS (SELECT 1 FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage k
      ON k.constraint_name = tc.constraint_name AND k.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = c.table_schema AND tc.table_name = c.table_name AND k.column_name = c.column_name) THEN 1 ELSE 0 END
    FROM information_schema.columns c WHERE c.table_schema = $1 AND c.table_name = $2 ORDER BY c.ordinal_position`,
  fks: `SELECT kcu.column_name, ccu.table_schema, ccu.table_name, ccu.column_name
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
    JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.constraint_schema = tc.table_schema
    WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = $1 AND tc.table_name = $2`,
  indexes: `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 ORDER BY indexname`,
};

const MY = {
  tables: `SELECT table_schema, table_name, table_type FROM information_schema.tables
    WHERE table_schema = DATABASE() OR (DATABASE() IS NULL AND table_schema NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')) ORDER BY 1, 2`,
  columns: `SELECT column_name, column_type, is_nullable, column_default, CASE WHEN column_key = 'PRI' THEN 1 ELSE 0 END
    FROM information_schema.columns WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position`,
  fks: `SELECT column_name, referenced_table_schema, referenced_table_name, referenced_column_name FROM information_schema.key_column_usage
    WHERE table_schema = ? AND table_name = ? AND referenced_table_name IS NOT NULL`,
  indexes: `SELECT index_name, non_unique, column_name, seq_in_index FROM information_schema.statistics WHERE table_schema = ? AND table_name = ? ORDER BY index_name, seq_in_index`,
};

const MS = {
  tables: `SELECT table_schema, table_name, table_type FROM information_schema.tables WHERE table_schema NOT IN ('sys', 'INFORMATION_SCHEMA') ORDER BY 1, 2`,
  columns: `SELECT c.column_name, c.data_type + CASE WHEN c.character_maximum_length IS NOT NULL THEN '(' + CASE WHEN c.character_maximum_length = -1 THEN 'max'
      ELSE CAST(c.character_maximum_length AS varchar(10)) END + ')' ELSE '' END, c.is_nullable, c.column_default,
    CASE WHEN EXISTS (SELECT 1 FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage k
      ON k.constraint_name = tc.constraint_name AND k.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = c.table_schema AND tc.table_name = c.table_name AND k.column_name = c.column_name) THEN 1 ELSE 0 END
    FROM information_schema.columns c WHERE c.table_schema = @p1 AND c.table_name = @p2 ORDER BY c.ordinal_position`,
  fks: `SELECT cp.name, OBJECT_SCHEMA_NAME(fk.referenced_object_id), OBJECT_NAME(fk.referenced_object_id), cr.name FROM sys.foreign_key_columns fk
    JOIN sys.columns cp ON cp.object_id = fk.parent_object_id AND cp.column_id = fk.parent_column_id
    JOIN sys.columns cr ON cr.object_id = fk.referenced_object_id AND cr.column_id = fk.referenced_column_id
    WHERE fk.parent_object_id = OBJECT_ID(QUOTENAME(@p1) + '.' + QUOTENAME(@p2))`,
  indexes: `SELECT i.name, i.is_unique, c.name, ic.key_ordinal FROM sys.indexes i
    JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
    JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
    WHERE i.object_id = OBJECT_ID(QUOTENAME(@p1) + '.' + QUOTENAME(@p2)) AND i.name IS NOT NULL AND ic.is_included_column = 0 ORDER BY i.name, ic.key_ordinal`,
};

const SQLITE = {
  tables: `SELECT 'main', name, CASE type WHEN 'view' THEN 'VIEW' ELSE 'BASE TABLE' END FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`,
  columns: `SELECT name, type, CASE WHEN "notnull" = 0 AND pk = 0 THEN 'YES' ELSE 'NO' END, dflt_value, CASE WHEN pk > 0 THEN 1 ELSE 0 END FROM pragma_table_xinfo(?1) ORDER BY cid`,
  fks: `SELECT "from", 'main', "table", "to" FROM pragma_foreign_key_list(?1)`,
  indexes: `SELECT l.name, 1 - l."unique", i.name, i.seqno FROM pragma_index_list(?1) l JOIN pragma_index_info(l.name) i ORDER BY l.name, i.seqno`,
};

const SETS = { postgres: PG, mysql: MY, mssql: MS, sqlite: SQLITE };

function forDialect(dialect, run) {
  const q = SETS[dialect];
  if (!q) throw new Error('unknown database kind');
  const args = (schema, table) => (dialect === 'sqlite' ? [table] : [schema, table]);
  return {
    async tables() {
      const rows = await run(q.tables, []);
      return rows.map((r) => ({ schema: str(r[0]), name: str(r[1]), type: /view/i.test(str(r[2])) ? 'view' : 'table' }));
    },
    async columns(schema, table) {
      const [cols, fks] = await Promise.all([run(q.columns, args(schema, table)), run(q.fks, args(schema, table)).catch(() => [])]);
      const fk = new Map();
      for (const r of fks) fk.set(str(r[0]), { schema: str(r[1]), table: str(r[2]), column: str(r[3]) });
      return cols.map((r) => ({ name: str(r[0]), type: str(r[1]), nullable: /^(yes|y|1|true)$/i.test(str(r[2])), default: r[3] === null || r[3] === undefined ? null : str(r[3]), pk: Number(r[4]) === 1, fk: fk.get(str(r[0])) || null }));
    },
    async indexes(schema, table) {
      const rows = await run(q.indexes, args(schema, table));
      if (dialect === 'postgres') {
        return rows.map((r) => {
          const def = str(r[1]);
          const m = /\(([^)]*)\)/.exec(def);
          return { name: str(r[0]), unique: /\bUNIQUE\b/i.test(def), columns: m ? m[1].split(',').map((x) => x.trim().replace(/^"|"$/g, '')) : [] };
        });
      }
      const by = new Map();
      for (const r of rows) {
        const name = str(r[0]);
        if (!by.has(name)) by.set(name, { name, unique: Number(r[1]) === (dialect === 'mssql' ? 1 : 0), columns: [] }); // MySQL and SQLite report "non unique", SQL Server "is unique"
        by.get(name).columns.push(str(r[2]));
      }
      return [...by.values()];
    },
  };
}

module.exports = { forDialect, SETS };
