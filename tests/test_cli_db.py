"""Database page, engine side: connection hints, the xlsx export and `jade db`."""
import io
import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "cli"))

from jade_cli import db_cmd, db_hints, serve_db  # noqa: E402


class Console:
    def __init__(self):
        self.lines = []

    def write(self, s):
        self.lines.append(s)

    def status(self, kind, s):
        self.lines.append(f"{kind}: {s}")


class Args:
    def __init__(self, action, rest=(), **kw):
        self.action, self.rest, self.root, self.limit, self.json = action, list(rest), "", 200, False
        self.__dict__.update(kw)


COMPOSE = """services:
  web:
    image: node:22
  db:
    image: postgres:16
    ports:
      - "5433:5432"
    environment:
      POSTGRES_USER: shop
      POSTGRES_PASSWORD: super-secret-compose
      POSTGRES_DB: ${DB_NAME:-shopdb}
  mysql:
    image: mariadb:11
    ports:
      - 3307:3306
    environment:
      - MYSQL_DATABASE=blog
      - MYSQL_USER=bloguser
"""

APP_YML = """spring:
  datasource:
    url: jdbc:postgresql://db.internal:5432/orders
    username: orders_app
    password: never-return-this
"""


class HintTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, name, text):
        p = self.root / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")
        return p

    def test_compose_services(self):
        hints = db_hints.from_compose(COMPOSE, "docker-compose.yml")
        pg = next(h for h in hints if h["kind"] == "postgres")
        self.assertEqual((pg["host"], pg["port"], pg["database"], pg["user"]), ("127.0.0.1", 5433, "shopdb", "shop"))
        my = next(h for h in hints if h["kind"] == "mysql")
        self.assertEqual((my["port"], my["database"], my["user"]), (3307, "blog", "bloguser"))
        self.assertEqual(len(hints), 2)

    def test_spring_url_and_user(self):
        flat = db_hints._yaml_paths(APP_YML)
        h = db_hints.from_spring(flat, "application.yml")[0]
        self.assertEqual((h["kind"], h["host"], h["port"], h["database"], h["user"]), ("postgres", "db.internal", 5432, "orders", "orders_app"))

    def test_url_forms_drop_passwords(self):
        h = db_hints.from_url("postgres://me:topsecret@localhost:5432/app", "x", "x")
        self.assertEqual((h["user"], h["host"], h["database"]), ("me", "localhost", "app"))
        self.assertNotIn("topsecret", json.dumps(h))
        s = db_hints.from_url("jdbc:sqlserver://sql.local:1433;databaseName=Sales", "x", "x")
        self.assertEqual((s["kind"], s["database"], s["port"]), ("mssql", "Sales", 1433))
        self.assertIsNone(db_hints.from_url("redis://localhost:6379", "x", "x"))

    def test_env_example_is_read_but_real_env_never(self):
        self.write(".env.example", "DATABASE_URL=postgres://app:changeme@localhost:5432/appdb\nMYSQL_HOST=mysql\nMYSQL_DATABASE=shop\nMYSQL_USER=root\n")
        self.write(".env", "DATABASE_URL=postgres://real:REAL-SECRET@prod.example.com:5432/live\n")
        self.write(".env.local", "POSTGRES_HOST=local-secret-host\nPOSTGRES_DB=leak\n")
        hints = db_hints.detect(self.root)
        text = json.dumps(hints)
        self.assertNotIn("REAL-SECRET", text)
        self.assertNotIn("prod.example.com", text)
        self.assertNotIn("local-secret-host", text)
        self.assertNotIn("changeme", text)
        self.assertTrue(any(h["database"] == "appdb" for h in hints))
        self.assertTrue(any(h["kind"] == "mysql" and h["database"] == "shop" for h in hints))

    def test_detect_compose_application_and_sqlite_file(self):
        self.write("docker-compose.yml", COMPOSE)
        self.write("src/main/resources/application.yml", APP_YML)
        (self.root / "data").mkdir()
        con = sqlite3.connect(self.root / "data" / "app.db")
        con.execute("create table t (id integer primary key, name text)")
        con.executemany("insert into t(name) values (?)", [("a",)] * 30)
        con.commit()
        con.close()
        hints = db_hints.detect(self.root)
        text = json.dumps(hints)
        self.assertNotIn("super-secret-compose", text)
        self.assertNotIn("never-return-this", text)
        self.assertEqual({h["kind"] for h in hints}, {"postgres", "mysql", "sqlite"})
        self.assertTrue(any(h["file"].endswith("app.db") for h in hints))

    def test_missing_folder(self):
        with self.assertRaises(ValueError):
            db_hints.detect(self.root / "nope")


class ExportTests(unittest.TestCase):
    def test_xlsx_written_and_checked(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "r.xlsx"
            r = serve_db.export_xlsx({"path": str(out), "columns": ["id", "name"], "rows": [[1, "a"], [2, None]]})
            self.assertTrue(out.is_file())
            self.assertEqual((r["rows"], r["bytes"] > 100), (2, True))
            for bad in ({"path": str(Path(d) / "r.csv")}, {"path": "relative.xlsx"}, {"path": str(out), "columns": []},
                        {"path": str(out), "columns": ["a"], "rows": [[1, 2]]}, {"path": str(Path(d) / "no" / "r.xlsx")}):
                req = {"path": str(out), "columns": ["a"], "rows": [[1]]}
                req.update(bad)
                with self.assertRaises(ValueError):
                    serve_db.export_xlsx(req)

    def test_hints_request_needs_a_root(self):
        with self.assertRaises(ValueError):
            serve_db.hints({"root": ""})


class CliTests(unittest.TestCase):
    def make_db(self, d):
        f = Path(d) / "shop.db"
        con = sqlite3.connect(f)
        con.execute("create table items (id integer primary key, name text, price real)")
        con.executemany("insert into items(name, price) values (?, ?)", [(f"item{i}", i * 1.5) for i in range(5)])
        con.commit()
        con.close()
        return f

    def test_query_reads_and_limits(self):
        with tempfile.TemporaryDirectory() as d:
            f = self.make_db(d)
            r = db_cmd.run_query(str(f), "select * from items order by id;", 3)
            self.assertEqual((r["columns"], len(r["rows"]), r["more"]), (["id", "name", "price"], 3, True))

    def test_query_refuses_writes_and_scripts(self):
        with tempfile.TemporaryDirectory() as d:
            f = self.make_db(d)
            for sql in ("delete from items", "drop table items", "select 1; select 2", "pragma user_version = 3", "insert into items(name) values ('x')", ""):
                with self.assertRaises(ValueError, msg=sql):
                    db_cmd.run_query(str(f), sql, 10)
            r = db_cmd.run_query(str(f), "select count(*) from items", 10)
            self.assertEqual(r["rows"], [[5]])

    def test_cmd_list_and_query(self):
        with tempfile.TemporaryDirectory() as d:
            self.make_db(d)
            c = Console()
            self.assertEqual(db_cmd.cmd_db(Args("list", root=d), c), 0)
            self.assertTrue(any("sqlite" in x and "shop.db" in x for x in c.lines))
            c = Console()
            self.assertEqual(db_cmd.cmd_db(Args("query", [str(Path(d) / "shop.db"), "select name from items limit 2"]), c), 0)
            self.assertEqual(c.lines[:2], ["name", "item0"])
            c = Console()
            self.assertEqual(db_cmd.cmd_db(Args("query", [str(Path(d) / "shop.db"), "delete from items"]), c), 2)
            self.assertEqual(db_cmd.cmd_db(Args("query", ["x"]), Console()), 2)


if __name__ == "__main__":
    unittest.main()
