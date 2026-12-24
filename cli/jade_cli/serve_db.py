"""Engine requests for the Database page. Mixed into serve.Server. The database drivers themselves run in the desktop's main process.

  db_hints       {root}                          -> reply {hints: [{source, label, kind, host, port, database, user, file}]}
  db_export_xlsx {path, columns: [str], rows}    -> reply {path, bytes, rows}

db_hints only reads files meant to be shared (compose files, application.yml / .properties, .env.example, .jade/env.json, SQLite files)
and never returns a password (see db_hints.py). db_export_xlsx writes the result grid to the file the user chose in the save dialog;
the main process checks the folder, this side re-checks the extension and that the folder exists.
"""
from __future__ import annotations

from pathlib import Path

from . import db_hints
from .xlsx import write_xlsx

MAX_ROWS = 100000
MAX_COLS = 500


def _is_num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def hints(req: dict) -> dict:
    root = req.get("root")
    if not isinstance(root, str) or not root or "\0" in root or len(root) > 1024:
        raise ValueError("root must be a folder path")
    return {"hints": db_hints.detect(Path(root).expanduser())}


def export_xlsx(req: dict) -> dict:
    path, columns, rows = req.get("path"), req.get("columns"), req.get("rows")
    if not isinstance(path, str) or not path.strip() or "\0" in path or len(path) > 1000:
        raise ValueError("path must be a file path")
    p = Path(path).expanduser()
    if not p.is_absolute() or p.suffix.lower() != ".xlsx":
        raise ValueError("path must be an absolute .xlsx path")
    if not p.parent.is_dir() or p.is_dir():
        raise ValueError("the folder does not exist")
    if not isinstance(columns, list) or not columns or len(columns) > MAX_COLS or not all(isinstance(c, str) for c in columns):
        raise ValueError("columns must be a list of names")
    if not isinstance(rows, list) or len(rows) > MAX_ROWS or not all(isinstance(r, list) and len(r) == len(columns) for r in rows):
        raise ValueError("rows must be lists with one value per column")
    kinds = ["number" if rows and all(r[i] is None or _is_num(r[i]) for r in rows) and any(_is_num(r[i]) for r in rows) else "text" for i in range(len(columns))]
    body = [[None if v is None else (v if k == "number" else str(v)) for v, k in zip(r, kinds)] for r in rows]
    sheet = {"name": "Result", "columns": [{"header": c, "width": 18, "type": k} for c, k in zip(columns, kinds)], "rows": body, "freeze": True, "filter": True}
    size = write_xlsx(p, [sheet])
    return {"path": str(p), "bytes": size, "rows": len(rows)}


class DbMixin:
    def do_db_hints(self, rid, req):
        self.reply(rid, **hints(req))

    def do_db_export_xlsx(self, rid, req):
        self.reply(rid, **export_xlsx(req))
