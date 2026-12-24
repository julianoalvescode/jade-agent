'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const sql = require('../src/db/sql');
const edits = require('../src/db/edits');
const ask = require('../src/db/ask');
const introspect = require('../src/db/introspect');
const tunnel = require('../src/db/tunnel');
const { toCell } = require('../src/db/values');

test('splitStatements keeps quotes, comments, dollar quotes and trigger bodies together', () => {
  const t = (text, d = 'postgres') => sql.splitStatements(text, d).map((x) => x.text);
  assert.deepEqual(t("select 1; select 'a;b'; -- tail ; here\n"), ['select 1;', "select 'a;b';"]);
  assert.deepEqual(t('select 1 /* ; */; select 2'), ['select 1 /* ; */;', 'select 2']);
  assert.deepEqual(t('do $$ begin perform 1; end $$; select 2'), ['do $$ begin perform 1; end $$;', 'select 2']);
  assert.deepEqual(t('select "a;b" from t; select 2', 'sqlite'), ['select "a;b" from t;', 'select 2']);
  assert.deepEqual(t('select [a;b] from t; select 2', 'mssql'), ['select [a;b] from t;', 'select 2']);
  assert.deepEqual(t("select 'it\\'s; ok'; select 2", 'mysql'), ["select 'it\\'s; ok';", 'select 2']);
  assert.deepEqual(t('create trigger x after insert on t begin update a set b = 1; update c set d = 2; end; select 1', 'sqlite'),
    ['create trigger x after insert on t begin update a set b = 1; update c set d = 2; end;', 'select 1']);
  assert.deepEqual(t('  \n -- only a comment\n ;; '), []);
  assert.equal(sql.splitStatements('select 1;\n\nselect 2', 'sqlite')[1].start, 11);
});

test('statementAt finds the statement under the cursor', () => {
  const text = 'select 1;\nselect 2;\nselect 3;';
  assert.equal(sql.statementAt(text, 3, 'sqlite').text, 'select 1;');
  assert.equal(sql.statementAt(text, 14, 'sqlite').text, 'select 2;');
  assert.equal(sql.statementAt(text, text.length, 'sqlite').text, 'select 3;');
  assert.equal(sql.statementAt('', 0, 'sqlite'), null);
});

test('classify: reads, writes and what needs a confirmation', () => {
  const c = (s, d = 'postgres') => sql.classify(s, d);
  for (const s of ['select 1', '  -- hi\n SELECT * FROM t', 'with a as (select 1) select * from a', 'show tables', 'describe t', 'values (1)', 'explain select 1', '(select 1)']) {
    assert.equal(c(s).kind, 'read', s);
  }
  for (const s of ['insert into t values (1)', 'update t set a = 1 where id = 1', 'delete from t where id = 1', 'create table x (a int)', 'with a as (delete from t returning *) select * from a',
    'select * into copy from t', 'select * from t for update', 'explain analyze delete from t', 'call p()', 'exec p', 'set role admin', 'copy t to program \'x\'', 'vacuum', 'attach database \'x\' as y']) {
    assert.equal(c(s).kind, 'write', s);
  }
  assert.equal(c('pragma table_info(t)', 'sqlite').kind, 'read');
  assert.equal(c('pragma journal_mode = off', 'sqlite').kind, 'write');
  assert.deepEqual(c('drop table t').destructive, ['DROP']);
  assert.deepEqual(c('TRUNCATE t').destructive, ['TRUNCATE']);
  assert.deepEqual(c('alter table t add b int').destructive, ['ALTER']);
  assert.deepEqual(c('delete from t').destructive, ['DELETE without WHERE']);
  assert.deepEqual(c('update t set a = 1').destructive, ['UPDATE without WHERE']);
  assert.deepEqual(c('delete from t where id = 1').destructive, []);
  assert.deepEqual(c('update t set a = (select max(b) from u where u.x = 1)').destructive, ['UPDATE without WHERE'], 'a WHERE inside a sub-query does not protect the outer update');
  assert.deepEqual(c('with x as (select 1) delete from t').destructive, ['DELETE without WHERE']);
  assert.deepEqual(c("select 'drop table t; delete from x'").destructive, [], 'words inside a string are not statements');
  assert.deepEqual(c('insert into t values (1)').destructive, []);
});

test('read-only check and destructive list work over a whole script', () => {
  assert.equal(sql.readOnlyViolation(sql.splitStatements('select 1; select 2', 'postgres'), 'postgres'), '');
  assert.match(sql.readOnlyViolation(sql.splitStatements('select 1; update t set a = 1 where id = 1', 'postgres'), 'postgres'), /read-only.*UPDATE/);
  assert.match(sql.readOnlyViolation(sql.splitStatements('create table x (a int)', 'sqlite'), 'sqlite'), /CREATE/);
  const d = sql.destructiveOf(sql.splitStatements('select 1; delete from t; drop table u;', 'sqlite'), 'sqlite');
  assert.deepEqual(d.map((x) => x.reasons), [['DELETE without WHERE'], ['DROP']]);
});

test('injectLimit adds the default limit only to a plain SELECT without one', () => {
  const i = (s, d = 'postgres') => sql.injectLimit(s, d, 200);
  assert.deepEqual(i('select * from t;'), { sql: 'select * from t LIMIT 200', limited: true });
  assert.equal(i('select * from t -- note').sql, 'select * from t -- note\nLIMIT 200');
  assert.equal(i('select * from t limit 5').limited, false);
  assert.equal(i('select * from t offset 5').limited, false);
  assert.equal(i('select * from t for update').limited, false);
  assert.equal(i('select * from (select * from u limit 5) x').limited, true, 'a limit in a sub-query is not the outer limit');
  assert.equal(i('with a as (select 1) select * from a').sql, 'with a as (select 1) select * from a LIMIT 200');
  assert.equal(i('delete from t').limited, false);
  assert.equal(i('show tables', 'mysql').limited, false);
  assert.equal(i("select 'limit' from t").limited, true);
  assert.equal(i('select * from t', 'mssql').sql, 'select TOP (200) * from t');
  assert.equal(i('select distinct a from t', 'mssql').sql, 'select distinct TOP (200) a from t');
  assert.equal(i('select top 5 * from t', 'mssql').limited, false);
  assert.equal(i('with a as (select 1 x) select * from a', 'mssql').limited, false);
  assert.equal(i('select 1 union select 2', 'mssql').limited, false);
});

test('pageSql wraps a SELECT and refuses anything else', () => {
  assert.equal(sql.pageSql('select * from t;', 'sqlite', 50, 100), 'SELECT * FROM (\nselect * from t\n) AS jade_page LIMIT 50 OFFSET 100');
  assert.match(sql.pageSql('select * from t', 'mssql', 50, 0), /OFFSET 0 ROWS FETCH NEXT 50 ROWS ONLY/);
  assert.throws(() => sql.pageSql('delete from t', 'sqlite', 5, 0), /Only a SELECT/);
  assert.throws(() => sql.pageSql('with a as (select 1) select * from a', 'mssql', 5, 0), /cannot page/);
});

test('identifiers are quoted per dialect and placeholders differ', () => {
  assert.equal(sql.quoteIdent('postgres', 'we"ird'), '"we""ird"');
  assert.equal(sql.quoteIdent('mysql', 'a`b'), '`a``b`');
  assert.equal(sql.quoteIdent('mssql', 'a]b'), '[a]]b]');
  assert.equal(sql.qualified('postgres', 'public', 'users'), '"public"."users"');
  assert.equal(sql.qualified('sqlite', '', 'users'), '"users"');
  assert.throws(() => sql.quoteIdent('postgres', ''), /invalid/);
  assert.deepEqual(['postgres', 'mysql', 'mssql', 'sqlite'].map((d) => sql.placeholder(d, 2)), ['$2', '?', '@p2', '?']);
});

test('redact hides passwords in URLs, key=value pairs and given secrets', () => {
  assert.equal(sql.redact('connect postgres://me:s3cret@host:5432/db failed'), 'connect postgres://me:***@host:5432/db failed');
  assert.equal(sql.redact('Server=x;Password=abc123;User=sa'), 'Server=x;Password=***;User=sa');
  assert.equal(sql.redact('password authentication failed for user "me" with hunter22', ['hunter22']), 'password authentication failed for user "me" with ***');
  assert.equal(sql.redact('pwd: "has space"'), 'pwd: ***');
  assert.equal(sql.redact(undefined), '');
});

test('pending edits become parameterized statements; values never enter the text', () => {
  const table = { schema: 'public', name: 'users', columns: ['id', 'name', 'note'], pk: ['id'] };
  const out = edits.build('postgres', table, [
    { op: 'update', key: { id: 7 }, set: { name: "O'Brien'; DROP TABLE users;--", note: null } },
    { op: 'insert', values: { name: 'x', note: 'y' } },
    { op: 'delete', key: { id: 9 } },
  ]);
  assert.equal(out[0].sql, 'UPDATE "public"."users" SET "name" = $1, "note" = $2 WHERE "id" = $3');
  assert.deepEqual(out[0].params, ["O'Brien'; DROP TABLE users;--", null, 7]);
  assert.ok(!out[0].sql.includes('DROP'));
  assert.equal(out[0].preview, `UPDATE "public"."users" SET "name" = 'O''Brien''; DROP TABLE users;--', "note" = NULL WHERE "id" = 7;`);
  assert.equal(out[1].sql, 'INSERT INTO "public"."users" ("name", "note") VALUES ($1, $2)');
  assert.equal(out[2].sql, 'DELETE FROM "public"."users" WHERE "id" = $1');
  const my = edits.build('mysql', table, [{ op: 'update', key: { id: 1 }, set: { name: 'a' } }]);
  assert.equal(my[0].sql, 'UPDATE `public`.`users` SET `name` = ? WHERE `id` = ?');
  assert.equal(my[0].preview, "UPDATE `public`.`users` SET `name` = 'a' WHERE `id` = 1;");
  const ms = edits.build('mssql', { name: 'u', columns: ['id', 'n'], pk: ['id'] }, [{ op: 'delete', key: { id: 1 } }]);
  assert.equal(ms[0].sql, 'DELETE FROM [u] WHERE [id] = @p1');
  const lite = edits.build('sqlite', { name: 'u', columns: ['id', 'n'], pk: ['id'] }, [{ op: 'insert', values: {} }]);
  assert.equal(lite[0].sql, 'INSERT INTO "u" DEFAULT VALUES');
  assert.equal(edits.build('mysql', { name: 'u', columns: ['id'], pk: ['id'] }, [{ op: 'insert', values: {} }])[0].sql, 'INSERT INTO `u` () VALUES ()');
  const nullKey = edits.build('sqlite', { name: 'u', columns: ['id', 'n'], pk: ['id'] }, [{ op: 'update', key: { id: null }, set: { n: 1 } }]);
  assert.equal(nullKey[0].sql, 'UPDATE "u" SET "n" = ? WHERE "id" IS NULL');
});

test('pending edits refuse what could change the wrong rows', () => {
  const t = { name: 'u', columns: ['id', 'n'], pk: ['id'] };
  assert.throws(() => edits.build('sqlite', { ...t, pk: [] }, [{ op: 'delete', key: { id: 1 } }]), /no primary key/);
  assert.throws(() => edits.build('sqlite', t, [{ op: 'delete', key: {} }]), /missing the column/);
  assert.throws(() => edits.build('sqlite', t, [{ op: 'update', key: { id: 1 }, set: { ghost: 1 } }]), /no column "ghost"/);
  assert.throws(() => edits.build('sqlite', t, [{ op: 'update', key: { id: 1 }, set: {} }]), /at least one column/);
  assert.throws(() => edits.build('sqlite', t, [{ op: 'update', key: { id: 1 }, set: { n: {} } }]), /must be text/);
  assert.throws(() => edits.build('sqlite', t, []), /nothing to apply/);
  assert.throws(() => edits.build('sqlite', t, [{ op: 'drop' }]), /unknown change/);
  assert.throws(() => edits.build('oracle', t, [{ op: 'delete', key: { id: 1 } }]), /unknown database/);
  assert.throws(() => edits.build('sqlite', t, Array.from({ length: 501 }, () => ({ op: 'delete', key: { id: 1 } }))), /at most 500/);
});

test('Ask Jade text holds the schema, and samples only after redaction', () => {
  const tables = [{ schema: 'public', name: 'users', columns: [{ name: 'id', type: 'int', pk: true, nullable: false }, { name: 'org_id', type: 'int', nullable: true, fk: { table: 'orgs', column: 'id' } }] }];
  const text = ask.build({ task: 'write', kind: 'postgres', connName: 'Local', tables, request: 'count users per org' });
  assert.match(text, /PostgreSQL/);
  assert.match(text, /public\.users \(id int PK NOT NULL, org_id int -> orgs\.id\)/);
  assert.match(text, /Request: count users per org/);
  assert.doesNotMatch(text, /Sample rows/);
  const rows = ask.redactRows(['id', 'email', 'password_hash', 'note', 'cpf'], [[1, 'ana@example.com', 'abc', 'call 5511999998888 now', '12345678901']]);
  assert.deepEqual(rows[0].slice(0, 3), [1, '***@***', '***']);
  assert.match(rows[0][3], /call \*+ now/);
  assert.equal(rows[0][4], '***');
  const withSamples = ask.build({ task: 'explain', kind: 'sqlite', tables, sql: 'select 1', samples: [{ table: 'users', columns: ['id'], rows: [[1]] }] });
  assert.match(withSamples, /Sample rows \(redacted/);
  assert.match(withSamples, /```sql\nselect 1\n```/);
});

test('introspection maps rows by position for every dialect', async () => {
  const run = async (text) => {
    if (/information_schema\.tables|sqlite_master/.test(text)) return [['public', 'a', 'BASE TABLE'], ['public', 'v', 'VIEW']];
    if (/foreign_key|FOREIGN KEY|foreign_keys|referenced_table/.test(text)) return [['org_id', 'public', 'orgs', 'id']];
    if (/columns/.test(text) || /table_xinfo/.test(text)) return [['id', 'integer', 'NO', null, 1], ['org_id', 'integer', 'YES', '0', 0]];
    return [['a_pkey', 'CREATE UNIQUE INDEX a_pkey ON public.a USING btree (id)']];
  };
  const pg = introspect.forDialect('postgres', run);
  assert.deepEqual(await pg.tables(), [{ schema: 'public', name: 'a', type: 'table' }, { schema: 'public', name: 'v', type: 'view' }]);
  const cols = await pg.columns('public', 'a');
  assert.deepEqual(cols[0], { name: 'id', type: 'integer', nullable: false, default: null, pk: true, fk: null });
  assert.deepEqual(cols[1].fk, { schema: 'public', table: 'orgs', column: 'id' });
  assert.deepEqual(await pg.indexes('public', 'a'), [{ name: 'a_pkey', unique: true, columns: ['id'] }]);
  const my = introspect.forDialect('mysql', async () => [['ix', 0, 'a', 1], ['ix', 0, 'b', 2], ['other', 1, 'c', 1]]);
  assert.deepEqual(await my.indexes('d', 't'), [{ name: 'ix', unique: true, columns: ['a', 'b'] }, { name: 'other', unique: false, columns: ['c'] }]);
  const ms = introspect.forDialect('mssql', async () => [['ix', true, 'a', 1]]);
  assert.equal((await ms.indexes('dbo', 't'))[0].unique, true);
  assert.throws(() => introspect.forDialect('oracle', run), /unknown database/);
  for (const sqlText of Object.values(introspect.SETS).flatMap((s) => Object.values(s))) assert.ok(!/\$\{/.test(sqlText));
});

test('values are shown safely: binary, dates, big numbers and objects', () => {
  assert.equal(toCell(null), null);
  assert.equal(toCell(12n), 12);
  assert.equal(toCell(2n ** 70n), (2n ** 70n).toString());
  assert.equal(toCell(new Date('2026-01-02T03:04:05Z')), '2026-01-02T03:04:05.000Z');
  assert.equal(toCell(Buffer.from([1, 2, 255])), '0x0102ff');
  assert.equal(toCell({ a: 1 }), '{"a":1}');
  assert.equal(toCell('x'.repeat(30000)).length, 20001);
});

test('ssh tunnel argv has no shell and rejects odd names', () => {
  const a = tunnel.argv('prod-bastion', 5555, 'db.internal', 5432);
  assert.deepEqual(a.slice(-4), ['-L', '127.0.0.1:5555:db.internal:5432', '--', 'prod-bastion']);
  assert.ok(a.includes('BatchMode=yes') && a.includes('ExitOnForwardFailure=yes') && a.includes('-N'));
  assert.throws(() => tunnel.argv('bad host;rm', 1, 'h', 1), /looks wrong/);
  assert.throws(() => tunnel.argv('ok', 1, 'h h', 1), /looks wrong/);
  assert.throws(() => tunnel.argv('-oProxyCommand=x', 1, 'h', 1), /looks wrong/);
});
