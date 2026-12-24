'use strict';
// Evidence only (--capture-dir and --tour): the Database page on a REAL local SQLite file that this script creates inside the tour project.
// Everything goes through the same requests the page sends (dbSave, dbOpen, dbSchema, dbRun, dbEditPreview, dbEditApply): no mock, no network.
// Shots: db-connections, db-explorer, db-query-results, db-edit-pending, db-destructive-confirm.
const fs = require('node:fs');
const path = require('node:path');

const CITIES = ['Austin', 'Boston', 'Denver', 'Seattle', 'Miami', 'Portland', 'Chicago', 'Dallas'];
const NAMES = ['Ann Smith', 'Bob Lee', 'Cara Hill', 'Dan Moore', 'Eve Clark', 'Finn Ward', 'Gia Stone', 'Hal Price', 'Ivy Ross', 'Jay Brook'];

function makeSample(file) {
  const { DatabaseSync } = require('node:sqlite');
  if (fs.existsSync(file)) fs.rmSync(file);
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT, city TEXT, created_at TEXT);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id), status TEXT NOT NULL DEFAULT 'new', total REAL, note TEXT, placed_at TEXT);
    CREATE INDEX idx_orders_customer ON orders(customer_id);
    CREATE UNIQUE INDEX idx_customers_email ON customers(email);
    CREATE VIEW v_order_totals AS SELECT customer_id, COUNT(*) AS orders, SUM(total) AS revenue FROM orders GROUP BY customer_id;
  `);
  const c = db.prepare('INSERT INTO customers (name, email, city, created_at) VALUES (?, ?, ?, ?)');
  for (let i = 0; i < 40; i += 1) c.run(NAMES[i % NAMES.length] + (i >= NAMES.length ? ' ' + (i + 1) : ''), i % 7 === 3 ? null : `customer${i + 1}@example.test`, i % 9 === 4 ? null : CITIES[i % CITIES.length], `2026-0${1 + (i % 9)}-1${i % 9}`);
  const o = db.prepare('INSERT INTO orders (customer_id, status, total, note, placed_at) VALUES (?, ?, ?, ?, ?)');
  const status = ['new', 'paid', 'shipped', 'cancelled'];
  for (let i = 0; i < 260; i += 1) o.run(1 + (i * 7) % 40, status[i % 4], Math.round((20 + ((i * 37) % 480) + (i % 100) / 100) * 100) / 100, i % 5 === 0 ? 'gift wrap' : null, `2026-1${i % 3}-${String(1 + (i % 28)).padStart(2, '0')}`);
  db.close();
}

async function tourDb({ root, js, until, shot, sleep, record }) {
  const fail = (m) => record('db: ' + m);
  let appRoot = '';
  try {
    if (!root) { fail('no tour project'); return; }
    makeSample(path.join(root, 'sample-shop.db'));
    makeSample(path.join(root, 'archive-2025.db'));
    fs.writeFileSync(path.join(root, 'docker-compose.yml'), 'services:\n  db:\n    image: postgres:16\n    ports:\n      - "5432:5432"\n    environment:\n      POSTGRES_USER: shop\n      POSTGRES_DB: shop\n');
    appRoot = await js('window.jadeApp.getState().root');
    const R = JSON.stringify(appRoot);
    const file = JSON.stringify(path.join(root, 'sample-shop.db'));
    await js(`(async () => {
      await window.jade.dbSave({ root: ${R}, conn: { kind: 'sqlite', name: 'Sample shop', file: ${file}, tag: 'dev', readOnly: false } });
      await window.jade.dbSave({ root: ${R}, conn: { kind: 'postgres', name: 'Orders (production)', host: 'orders-db.internal', port: 5432, database: 'orders', user: 'readonly', ssl: 'require', tag: 'prod', ssh: 'bastion' } });
      window.jadeApp.openPage('db'); return true; })()`);
    if (!(await until("document.querySelectorAll('.db-card').length === 2 && document.querySelectorAll('.db-hint').length >= 1", 15000))) { fail('the connection list did not draw'); return; }
    await shot('db-connections');

    // open the sample database, look at a table
    await js("window.jadeApp.db.connect(window.jadeApp.db.state.conns.find((c) => c.kind === 'sqlite'))");
    if (!(await until("document.querySelectorAll('.db-tree-item').length >= 3", 15000))) { fail('the schema tree did not draw'); return; }
    await js("window.jadeApp.db.openTable(window.jadeApp.db.state.tables.find((t) => t.name === 'orders'))");
    if (!(await until("document.querySelectorAll('.db-row').length >= 10", 15000))) { fail('the table did not load'); return; }
    await js("window.jadeApp.db.state.tab = 'structure'; window.jadeApp.db.paint()");
    if (!(await until("document.querySelectorAll('.db-table tbody tr').length === 6", 8000))) fail('the structure did not draw');
    await sleep(1500); // the Monaco frame
    await shot('db-explorer');

    // a query with an aggregate, through the same Run the button uses (the statement is typed into the editor text first)
    const q = "SELECT c.name, c.city, COUNT(o.id) AS orders, ROUND(SUM(o.total), 2) AS revenue\nFROM customers c LEFT JOIN orders o ON o.customer_id = c.id\nGROUP BY c.id\nORDER BY revenue DESC";
    await js(`window.jadeApp.db.setText(${JSON.stringify(q)})`);
    await sleep(600);
    await js(`window.jadeApp.db.run('all', { sql: ${JSON.stringify(q)} })`);
    if (!(await until("document.querySelectorAll('.db-row').length >= 10 && !!document.querySelector('.db-foot')", 15000))) { fail('the query result did not draw'); return; }
    await js("document.querySelector('.db-h').click()"); // sort by the first column
    await sleep(300);
    await shot('db-query-results');

    // stage edits on the orders table and look at the SQL before anything is written
    await js("window.jadeApp.db.openTable(window.jadeApp.db.state.tables.find((t) => t.name === 'orders'))");
    if (!(await until("document.querySelectorAll('.db-row').length >= 10", 15000))) { fail('the table did not reload'); return; }
    await js(`(() => {
      const db = window.jadeApp.db; const S = db.state; const e = S.editable; const names = e.columns.map((c) => c.name);
      db.core.stageEdit(S.pending, names, e.rows[0], e.pk, 'status', 'shipped');
      db.core.stageEdit(S.pending, names, e.rows[0], e.pk, 'note', null);
      db.core.stageEdit(S.pending, names, e.rows[2], e.pk, 'total', 199.9);
      db.core.stageDelete(S.pending, names, e.rows[5], e.pk);
      S.pending.inserts.push({ values: { customer_id: 3, status: 'new', total: 42.5, note: "Gift for Ana's team" } });
      S.preview = null; S.tab = 'pending'; db.paint(); return true; })()`);
    if (!(await until("!!document.querySelector('.db-sqlprev')", 10000))) { fail('the SQL preview did not draw'); return; }
    await shot('db-edit-pending');
    await js("[...document.querySelectorAll('.db-out-body .btn-primary')].find((b) => /Apply/.test(b.textContent)).click()");
    if (!(await until("window.jadeApp.db.core.countPending(window.jadeApp.db.state.pending) === 0 && window.jadeApp.db.state.tab === 'data'", 10000))) fail('the changes were not applied');
    const check = await js(`window.jade.dbRun({ root: ${R}, id: window.jadeApp.db.state.conn.id, sql: "SELECT (SELECT status FROM orders WHERE id = 1) AS s, (SELECT COUNT(*) FROM orders) AS n, (SELECT note FROM orders WHERE id = 1) AS note" })`);
    const row = check && check.ok && check.value.results[0].rows[0];
    if (!row || row[0] !== 'shipped' || row[1] !== 260 || row[2] !== null) fail('the applied values are not in the database: ' + JSON.stringify(row));

    // a DELETE without WHERE needs a confirmation, and Cancel leaves the data alone
    await js('window.jadeApp.db.run("all", { sql: "DELETE FROM orders" })');
    if (!(await until("!!document.querySelector('dialog.db-confirm[open]')", 10000))) { fail('the confirm dialog did not open'); return; }
    await shot('db-destructive-confirm');
    await js("document.querySelector('dialog.db-confirm .btn-ghost').click()");
    const after = await js(`window.jade.dbRun({ root: ${R}, id: window.jadeApp.db.state.conn.id, sql: "SELECT COUNT(*) FROM orders" })`);
    if (!after || !after.ok || after.value.results[0].rows[0][0] !== 260) fail('the cancelled DELETE changed the data');
  } catch (e) {
    fail(String(e && e.stack || e));
  } finally {
    await js("window.jadeApp.closePage && window.jadeApp.closePage()").catch(() => {});
  }
}

module.exports = { tourDb, makeSample };
