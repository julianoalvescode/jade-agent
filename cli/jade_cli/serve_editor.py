"""Engine requests for the desktop code editor (read-only). Mixed into serve.Server.

  editor_search {query, regex?, case?, word?, include?, limit?}  -> reply {root, hits: [{path, line, col, length, text}], files, truncated, error?}
      Searches the text files of the session root (stdlib walk + regex). Skips .git, node_modules and other junk folders,
      symlinks, binary files and files over 1 MB. Stops at `limit` hits (default 300, max 1000), 20 000 files or 8 seconds.
  editor_head {file}                                              -> reply {root, exists, content, binary, too_large}
      The committed text of one file (`git show HEAD:<file>`), for the side-by-side diff. Nothing is written.

shortcut: a catastrophic regex can still spend its time inside one `re` call; lines over 2000 characters are skipped and the
pattern is capped at 200 characters. Move the search into a killable subprocess if regex input ever comes from outside the user.
"""
from __future__ import annotations

import fnmatch
import os
import re
import time
from pathlib import Path

from . import serve_panel

MAX_FILE_BYTES = 1_000_000
MAX_FILES = 20_000
MAX_HITS = 1000
DEFAULT_HITS = 300
MAX_LINE_CHARS = 2000
SNIPPET = 240
TIME_LIMIT = 8.0
MAX_QUERY = 200
MAX_HEAD_BYTES = 2_000_000


def clean_rel(value, name: str = "file") -> str:
    """A project-relative path with forward slashes; absolute paths, `..` and control characters are refused."""
    if not isinstance(value, str) or not value or len(value) > 1024:
        raise ValueError(f"{name} must be a path string")
    if any(ord(c) < 32 for c in value):
        raise ValueError(f"{name} has control characters")
    rel = value.replace("\\", "/")
    if rel.startswith("/") or re.match(r"^[A-Za-z]:", rel) or ".." in rel.split("/"):
        raise ValueError(f"{name} must stay inside the project")
    return rel


def compile_query(query: str, regex: bool, case: bool, word: bool) -> re.Pattern:
    if not isinstance(query, str) or not query or len(query) > MAX_QUERY:
        raise ValueError(f"query must be 1 to {MAX_QUERY} characters")
    pat = query if regex else re.escape(query)
    if word:
        pat = rf"\b(?:{pat})\b"
    try:
        return re.compile(pat, 0 if case else re.IGNORECASE)
    except re.error as e:
        raise ValueError(f"bad pattern: {e}") from None


def _globs(include) -> list[str]:
    if include in (None, ""):
        return []
    if not isinstance(include, str) or len(include) > 200:
        raise ValueError("include must be a short text of globs")
    return [g.strip() for g in include.split(",") if g.strip()][:10]


def _wanted(rel: str, name: str, globs: list[str]) -> bool:
    return not globs or any(fnmatch.fnmatch(name, g) or fnmatch.fnmatch(rel, g) for g in globs)


def search(root: Path, query: str, regex=False, case=False, word=False, include=None, limit=DEFAULT_HITS) -> dict:
    pat = compile_query(query, bool(regex), bool(case), bool(word))
    globs = _globs(include)
    limit = max(1, min(int(limit) if isinstance(limit, int) and not isinstance(limit, bool) else DEFAULT_HITS, MAX_HITS))
    hits: list[dict] = []
    scanned = 0
    truncated = False
    deadline = time.monotonic() + TIME_LIMIT

    def walk(folder: Path, rel: str):
        nonlocal scanned, truncated
        try:
            with os.scandir(folder) as it:
                items = sorted(it, key=lambda e: (not e.is_dir(follow_symlinks=False), e.name.lower()))
        except OSError:
            return
        for e in items:
            if truncated:
                return
            if e.is_symlink() or e.name in serve_panel.IGNORED:
                continue
            path = f"{rel}{e.name}"
            if e.is_dir(follow_symlinks=False):
                walk(Path(e.path), path + "/")
                continue
            if not e.is_file(follow_symlinks=False) or not _wanted(path, e.name, globs):
                continue
            if scanned >= MAX_FILES or time.monotonic() > deadline:
                truncated = True
                return
            scanned += 1
            try:
                if e.stat(follow_symlinks=False).st_size > MAX_FILE_BYTES:
                    continue
                with open(e.path, "rb") as fh:
                    raw = fh.read(MAX_FILE_BYTES + 1)
            except OSError:
                continue
            if b"\0" in raw[:8000]:
                continue
            for n, line in enumerate(raw.decode("utf-8", "replace").splitlines(), 1):
                if len(line) > MAX_LINE_CHARS:
                    continue
                m = pat.search(line)
                if not m:
                    continue
                hits.append({"path": path, "line": n, "col": m.start() + 1, "length": max(1, m.end() - m.start()), "text": line[:SNIPPET]})
                if len(hits) >= limit:
                    truncated = True
                    return

    walk(root, "")
    return {"hits": hits, "files": scanned, "truncated": truncated}


def head_text(root: Path, file: str) -> dict:
    rel = clean_rel(file)
    cmd_ok = serve_panel._git(root, "rev-parse", "--verify", "-q", "HEAD")
    if cmd_ok is None:
        return {"exists": False, "content": ""}
    size = serve_panel._git(root, "cat-file", "-s", f"HEAD:{rel}")
    if size is None:
        return {"exists": False, "content": ""}
    if int(size.strip() or 0) > MAX_HEAD_BYTES:
        return {"exists": True, "content": "", "too_large": True}
    text = serve_panel._git(root, "show", "--no-textconv", f"HEAD:{rel}")
    if text is None:
        return {"exists": False, "content": ""}
    if "\0" in text[:8000]:
        return {"exists": True, "content": "", "binary": True}
    return {"exists": True, "content": text}


class EditorMixin:
    def do_editor_search(self, rid, req):
        root = serve_panel.session_root(self, req)
        out = search(root, req.get("query"), req.get("regex") is True, req.get("case") is True, req.get("word") is True, req.get("include"), req.get("limit", DEFAULT_HITS))
        self.reply(rid, root=str(root), **out)

    def do_editor_head(self, rid, req):
        root = serve_panel.session_root(self, req)
        self.reply(rid, root=str(root), **head_text(root, req.get("file")))
