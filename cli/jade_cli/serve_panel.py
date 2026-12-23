"""Read-only data for the desktop side panel: `changes` (git status/diff of the session root) and `ls` (project top level).

Both requests only work while a session is open and only look at that session's root. Nothing here writes to disk or
runs a shell: git is started with an argument list, a timeout and a few config switches that stop repo config from
running programs.
"""
from __future__ import annotations

import os
import subprocess
from pathlib import Path

GIT_TIMEOUT = 10
MAX_FILES = 300
MAX_DIFF_LINES = 400
MAX_UNTRACKED_BYTES = 200_000
MAX_ENTRIES = 500
IGNORED = {"node_modules", ".git", "__pycache__", ".venv", "venv", "dist", "build", ".jade"}
STATUS_WORDS = {"M": "modified", "A": "added", "D": "deleted", "R": "renamed", "C": "copied", "U": "conflict", "?": "untracked", "T": "type changed"}


def session_root(server, req: dict) -> Path:
    """The open session's root. A `root` in the request must be that same folder."""
    rt = getattr(server, "rt", None)
    if not rt or not getattr(rt, "root", None):
        raise ValueError("no session; send start_session first")
    root = Path(rt.root).resolve()
    given = req.get("root")
    if given is not None:
        if not isinstance(given, str) or Path(given).expanduser().resolve() != root:
            raise ValueError("root is not the session root")
    return root


def _git(root: Path, *args: str) -> str | None:
    """Run git read-only in `root`. Returns stdout, or None when git is missing, fails or times out."""
    cmd = ["git", "-c", "core.quotepath=off", "-c", "core.fsmonitor=false", "-c", "core.pager=cat", *args]
    env = {**os.environ, "GIT_OPTIONAL_LOCKS": "0", "GIT_TERMINAL_PROMPT": "0", "GIT_PAGER": "cat", "LC_ALL": "C"}
    try:
        r = subprocess.run(cmd, cwd=str(root), env=env, capture_output=True, timeout=GIT_TIMEOUT, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if r.returncode != 0:
        return None
    return r.stdout.decode("utf-8", "replace")


def parse_status(text: str) -> list[dict]:
    """Parse `git status --porcelain -z` output into {path, status, letter, old?}."""
    parts = text.split("\0")
    out, i = [], 0
    while i < len(parts):
        entry = parts[i]
        i += 1
        if len(entry) < 4:
            continue
        xy, path = entry[:2], entry[3:]
        old = None
        if "R" in xy or "C" in xy:  # renames carry the old path as the next field
            old = parts[i] if i < len(parts) else None
            i += 1
        letter = "?" if xy == "??" else next((c for c in (xy[0], xy[1]) if c not in " "), "M")
        if "U" in xy or xy in ("AA", "DD"):
            letter = "U"
        item = {"path": path, "letter": letter, "status": STATUS_WORDS.get(letter, "modified"), "staged": xy[0] not in " ?" and xy[1] == " "}
        if old:
            item["old"] = old
        out.append(item)
    return out


def parse_numstat(text: str) -> dict[str, tuple[int | None, int | None]]:
    """Parse `git diff --numstat` into {path: (added, deleted)}; binary files give (None, None)."""
    res = {}
    for line in text.splitlines():
        bits = line.split("\t", 2)
        if len(bits) != 3:
            continue
        a, d, path = bits
        res[path] = (int(a), int(d)) if a.isdigit() and d.isdigit() else (None, None)
    return res


def _has_head(root: Path) -> bool:
    return _git(root, "rev-parse", "--verify", "-q", "HEAD") is not None


def changes(root: Path, file: str | None = None) -> dict:
    """Files changed in the working tree with +/- counts; with `file`, also that file's diff lines."""
    if _git(root, "rev-parse", "--is-inside-work-tree") is None:
        return {"git": False, "files": [], "truncated": False}
    status = _git(root, "status", "--porcelain", "-z")
    if status is None:
        return {"git": True, "files": [], "truncated": False, "error": "git status failed"}
    files = parse_status(status)
    base = ["HEAD"] if _has_head(root) else []
    stat = parse_numstat(_git(root, "diff", "--numstat", "--no-renames", "--no-ext-diff", *base, "--") or "")
    for f in files:
        a, d = stat.get(f["path"], (0, 0))
        f["added"], f["deleted"] = a, d
    truncated = len(files) > MAX_FILES
    files = files[:MAX_FILES]
    summary = (_git(root, "diff", "--stat", "--no-ext-diff", *base, "--") or "").strip().splitlines()
    out = {"git": True, "files": files, "truncated": truncated, "summary": summary[-1].strip() if summary else ""}
    if file is not None:
        out["file"] = file
        out["diff"], out["diff_truncated"] = file_diff(root, file, files, base)
    return out


def file_diff(root: Path, file: str, files: list[dict], base: list[str]) -> tuple[list[str], int]:
    """Diff lines for one path. The path must be one the status listed, so the request cannot read arbitrary files."""
    item = next((f for f in files if f["path"] == file), None)
    if item is None:
        raise ValueError("that file is not in the changes")
    if item["letter"] == "?":
        target = (root / file).resolve()
        if root not in target.parents or not target.is_file():
            return [], 0
        with open(target, "rb") as fh:
            raw = fh.read(MAX_UNTRACKED_BYTES + 1)
        if b"\0" in raw[:8000]:
            return ["Binary file"], 0
        lines = [f"+{ln}" for ln in raw[:MAX_UNTRACKED_BYTES].decode("utf-8", "replace").splitlines()]
        lines.insert(0, f"+++ b/{file} (new file)")
    else:
        text = _git(root, "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", *base, "--", file) or ""
        lines = text.splitlines()
    return lines[:MAX_DIFF_LINES], max(0, len(lines) - MAX_DIFF_LINES)


def listing(root: Path, depth: int = 1) -> dict:
    """Top level of the project (depth 1) or its folders' children (depth 2). Skips junk folders and symlinks."""
    depth = 2 if depth == 2 else 1
    entries: list[dict] = []
    truncated = False

    def scan(folder: Path, rel: str, level: int) -> None:
        nonlocal truncated
        try:
            with os.scandir(folder) as it:
                items = sorted(it, key=lambda e: (not e.is_dir(follow_symlinks=False), e.name.lower()))
        except OSError:
            return
        for e in items:
            if e.name in IGNORED or e.is_symlink():
                continue
            if len(entries) >= MAX_ENTRIES:
                truncated = True
                return
            is_dir = e.is_dir(follow_symlinks=False)
            path = f"{rel}{e.name}"
            entries.append({"path": path, "name": e.name, "dir": is_dir, "depth": level})
            if is_dir and level < depth:
                scan(Path(e.path), path + "/", level + 1)

    scan(root, "", 1)
    return {"entries": entries, "truncated": truncated}


def handle(server, rid, req: dict, kind: str) -> None:
    """Entry for Server.do_changes / do_ls / do_context."""
    root = session_root(server, req)
    if kind == "context":
        bridge = getattr(server.rt, "bridge", None)
        data = {"session_id": str(getattr(bridge, "session_id", "") or ""), "backend": str(getattr(server.rt, "backend_name", "") or ""),
                "memory": str(getattr(server.rt, "mem_status", "") or "")}
    elif kind == "changes":
        file = req.get("file")
        if file is not None and (not isinstance(file, str) or not file or len(file) > 1024 or "\0" in file):
            raise ValueError("file must be a path string")
        data = changes(root, file)
    else:
        depth = req.get("depth", 1)
        if depth not in (1, 2):
            raise ValueError("depth must be 1 or 2")
        data = listing(root, depth)
    server.reply(rid, root=str(root), **data)
