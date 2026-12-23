"""Engine requests for the desktop Memory and Skills pages (read only).

  memory_list {root, kind?, all?}      -> reply {entries: [...], kinds: [...]}
  memory_search {root, query, kind?}   -> reply {entries: [...], kinds: [...]}
  skills_list {root}                   -> reply {skills: [{name, description, source, path}]}
  skill_read {root, name}              -> reply {name, description, source, body}

Memory goes through the existing bridge (skills/jade-memory/scripts/memory.py), which has no delete command, so
these pages cannot delete entries. Mixed into serve.Server.
"""
from __future__ import annotations

import json
from pathlib import Path

from . import skills as skillmod
from .memory_bridge import Memory

KINDS = ("project", "decision", "lesson", "glossary", "question", "flow", "handoff", "example")
MAX_ENTRIES = 300
MAX_BODY = 4000
MAX_QUERY = 300
MAX_SKILL = 200_000


def _text(v, limit: int) -> str:
    s = "" if v is None else str(v)
    return s if len(s) <= limit else s[:limit] + "..."


def shape_entry(e: dict) -> dict:
    """Only the fields the page shows, with bounded text."""
    return {"id": e.get("id"), "kind": _text(e.get("kind"), 20), "title": _text(e.get("title"), 300), "body": _text(e.get("body"), MAX_BODY),
            "source": _text(e.get("source"), 200), "scope": _text(e.get("scope"), 100), "status": _text(e.get("status"), 20),
            "created_at": _text(e.get("created_at"), 40), "updated_at": _text(e.get("updated_at"), 40)}


def source_label(folder: Path, root: Path) -> str:
    """Short origin of a skill folder: project, user or bundled."""
    f = folder.resolve()
    if f == (skillmod.REPO_ROOT / "skills").resolve():
        return "bundled"
    try:
        f.relative_to(root.resolve())
        return "project"
    except ValueError:
        return "user"


class PagesMixin:
    def _kind(self, req) -> str | None:
        k = req.get("kind")
        if k is None or k == "":
            return None
        if k not in KINDS:
            raise ValueError("unknown kind")
        return k

    def _memory_rows(self, root: Path, *args: str) -> list[dict]:
        mem = Memory(root)
        if not mem.available:
            raise ValueError("jade-memory was not found")
        code, out = mem.call(*args)
        if code != 0:
            raise ValueError(out.strip().splitlines()[-1][:200] if out.strip() else "memory command failed")
        try:
            data = json.loads(out)
        except ValueError:
            raise ValueError("memory returned an unreadable answer") from None
        if not isinstance(data, list):
            raise ValueError("memory returned an unexpected answer")
        return [shape_entry(e) for e in data[:MAX_ENTRIES] if isinstance(e, dict)]

    def do_memory_list(self, rid, req):
        root, kind = self._root(req), self._kind(req)
        args = ["list"] + (["--kind", kind] if kind else []) + (["--all"] if req.get("all") is True else [])
        self.reply(rid, entries=self._memory_rows(root, *args), kinds=list(KINDS))

    def do_memory_search(self, rid, req):
        root, kind = self._root(req), self._kind(req)
        q = req.get("query")
        if not isinstance(q, str) or not q.strip():
            raise ValueError("query must be a non-empty string")
        if len(q) > MAX_QUERY:
            raise ValueError("query too long")
        args = ["search", "--limit", "50"] + (["--kind", kind] if kind else []) + ["--", q.strip()]  # "--": a query like "--kind" stays data
        self.reply(rid, entries=self._memory_rows(root, *args), kinds=list(KINDS))

    def do_skills_list(self, rid, req):
        root = self._root(req)
        rows = []
        for s in skillmod.list_skills(root):
            folder = Path(s["path"]).parent.parent
            rows.append({"name": s["name"], "description": _text(s["description"], 600), "source": source_label(folder, root), "path": str(folder)})
        self.reply(rid, skills=rows)

    def do_skill_read(self, rid, req):
        root = self._root(req)
        name = req.get("name")
        if not isinstance(name, str):
            raise ValueError("name must be a string")
        p = skillmod.find_skill(root, name)  # validates the name format; no path traversal
        if p is None:
            raise ValueError("no such skill")
        meta, body = skillmod.parse_frontmatter(p.read_text(encoding="utf-8", errors="replace"))
        self.reply(rid, name=name, description=_text(meta.get("description", ""), 600), source=source_label(p.parent.parent, root), body=_text(body, MAX_SKILL))
