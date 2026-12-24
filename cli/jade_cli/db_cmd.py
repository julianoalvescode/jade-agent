"""`jade db`: look at a project's databases from the terminal (the desktop Database page does the full job).

  jade db list [--root DIR] [--json]             connection hints found in the project (compose, application.yml, .env.example, SQLite files)
  jade db query <sqlite-file> "<SELECT ...>" [--limit N] [--json]
                                                 one read-only query on a SQLite file (other databases: use the desktop page)
Passwords are never read or printed. `query` opens the file read-only and refuses anything but a single reading statement.
"""
from __future__ import annotations

import json
import re
import sqlite3
from pathlib import Path

from . import db_hints

ACTIONS = ["list", "hints", "query"]
READ_VERBS = {"select", "with", "values", "pragma", "explain"}


def add_parser(sub, com) -> None:
    p = sub.add_parser("db", parents=[com], help="look at a project's databases (hints, read-only SQLite queries)")
    p.add_argument("action", nargs="?", choices=ACTIONS, default="list")
    p.add_argument("rest", nargs="*", help="query: <sqlite-file> <sql>")
    p.add_argument("--root", default="", help="list: the project folder (default: the current folder)")
    p.add_argument("--limit", type=int, default=200, help="query: rows to print (default 200)")
    p.add_argument("--json", action="store_true", help="print JSON")


def _check_sql(sql: str) -> str:
    text = re.sub(r"--[^\n]*|/\*.*?\*/", " ", sql, flags=re.S).strip().rstrip(";").strip()
    if not text or ";" in re.sub(r"'[^']*'", "''", text):
        raise ValueError("give one statement")
    verb = text.split(None, 1)[0].lower()
    if verb not in READ_VERBS or (verb == "pragma" and "=" in text):
        raise ValueError("only reading statements are allowed here (SELECT, WITH, VALUES, EXPLAIN, PRAGMA without =)")
    return sql.strip().rstrip(";")


def run_query(path: str, sql: str, limit: int) -> dict:
    f = Path(path).expanduser()
    if not f.is_file():
        raise ValueError("that SQLite file does not exist")
    text = _check_sql(sql)
    limit = max(1, min(int(limit), 100000))
    con = sqlite3.connect(f"{f.resolve().as_uri()}?mode=ro", uri=True, timeout=3)
    try:
        con.execute("PRAGMA query_only = ON")
        cur = con.execute(text)
        cols = [d[0] for d in (cur.description or [])]
        rows = cur.fetchmany(limit + 1)
    except sqlite3.Error as e:
        raise ValueError(str(e)) from None
    finally:
        con.close()
    return {"columns": cols, "rows": [list(r) for r in rows[:limit]], "more": len(rows) > limit}


def _cell(v) -> str:
    return "NULL" if v is None else (f"0x{v.hex()[:32]}" if isinstance(v, bytes) else str(v))


def cmd_db(args, console) -> int:
    try:
        if args.action in ("list", "hints"):
            hints = db_hints.detect(Path(args.root or ".").expanduser().resolve())
            if args.json:
                console.write(json.dumps(hints, indent=2))
                return 0
            if not hints:
                console.status("info", "no database hints found in this project")
            for h in hints:
                where = h["file"] or f"{h['host'] or '?'}:{h['port'] or '?'}/{h['database']}"
                console.write(f"{h['kind']:<9} {where:<44} {h['user'] or '-':<12} {h['source']}")
            return 0
        if len(args.rest) < 2:
            console.status("err", 'usage: jade db query <sqlite-file> "<SELECT ...>"')
            return 2
        r = run_query(args.rest[0], " ".join(args.rest[1:]), args.limit)
        if args.json:
            console.write(json.dumps(r, indent=2, default=str))
            return 0
        console.write(" | ".join(r["columns"]))
        for row in r["rows"]:
            console.write(" | ".join(_cell(v) for v in row))
        if r["more"]:
            console.status("info", f"more rows exist; showing {args.limit}")
        return 0
    except (ValueError, OSError) as e:
        console.status("err", str(e))
        return 2
