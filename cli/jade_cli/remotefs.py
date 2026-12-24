"""File access for a project that lives on this machine but is opened from another one (Jade Desktop over ssh).

Every path comes from the desktop, so each one is checked before it touches the disk: a relative path, no `..`, no control
characters, and the real location (after symlinks) must stay inside the project root. Same rules and result shapes as
desktop/src/lib/editorfs.js, so the editor pane works the same on a remote project. Stdlib only.
"""
from __future__ import annotations

import os
import re
import shutil
from pathlib import Path

MAX_READ = 2 * 1024 * 1024
MAX_WRITE = 5 * 1024 * 1024
MAX_LIST = 2000
MAX_FILES = 20000
MAX_STAT = 50
JUNK = {".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "build", ".jade", ".next", ".cache", ".pytest_cache", ".mypy_cache"}


class PathError(ValueError):
    pass


def clean_rel(value, allow_empty: bool = False) -> str:
    if not isinstance(value, str):
        raise PathError("path must be a string")
    if len(value) > 1024:
        raise PathError("path is too long")
    if any(ord(c) < 32 for c in value):
        raise PathError("path has control characters")
    s = value.replace("\\", "/")
    if s.startswith("/") or re.match(r"^[A-Za-z]:", s):
        raise PathError("path must be relative to the project")
    parts = [p for p in s.split("/") if p not in ("", ".")]
    if ".." in parts:
        raise PathError("path must stay inside the project")
    if not parts and not allow_empty:
        raise PathError("path is empty")
    return "/".join(parts)


def _inside(base: Path, target: Path) -> bool:
    try:
        target.relative_to(base)
        return True
    except ValueError:
        return False


def _real_existing(p: Path) -> Path:
    cur = p
    while True:
        try:
            return cur.resolve(strict=True)
        except OSError:
            if cur.parent == cur:
                raise
            cur = cur.parent


def real_root(root) -> Path:
    if not isinstance(root, str) or not root or len(root) > 1024 or any(ord(c) < 32 for c in root):
        raise PathError("there is no project folder")
    p = Path(root)
    if not p.is_absolute():
        raise PathError("the project folder must be an absolute path")
    try:
        r = p.resolve(strict=True)
    except OSError:
        raise PathError("the project folder is gone") from None
    if not r.is_dir():
        raise PathError("the project folder is gone")
    return r


def resolve_in(root, value, allow_empty: bool = False, no_git: bool = False):
    rel = clean_rel(value, allow_empty)
    rr = real_root(root)
    abs_ = rr.joinpath(*[p for p in rel.split("/") if p])
    if not _inside(rr, abs_):
        raise PathError("path must stay inside the project")
    if not _inside(rr, _real_existing(abs_)):
        raise PathError("path leaves the project through a link")
    if no_git and any(p.lower() == ".git" for p in rel.split("/")):
        raise PathError("the .git folder is not editable here")
    return rel, abs_, rr


def list_dir(root, value="", show_ignored=False) -> dict:
    rel, abs_, rr = resolve_in(root, value or "", allow_empty=True)
    out, truncated = [], False
    try:
        names = sorted(os.scandir(abs_), key=lambda e: e.name)
    except OSError:
        raise PathError("cannot read that folder") from None
    for d in names:
        if not show_ignored and d.name in JUNK:
            continue
        if len(out) >= MAX_LIST:
            truncated = True
            break
        link = d.is_symlink()
        if link:
            try:
                real = Path(d.path).resolve(strict=True)
                is_dir = _inside(rr, real) and real.is_dir()
            except OSError:
                is_dir = False
        else:
            is_dir = d.is_dir(follow_symlinks=False)
        item = {"name": d.name, "path": f"{rel}/{d.name}" if rel else d.name, "dir": is_dir}
        if link:
            item["link"] = True
        out.append(item)
    out.sort(key=lambda x: (not x["dir"], x["name"].lower()))
    return {"path": rel, "entries": out, "truncated": truncated}


def list_files(root, show_ignored=False) -> dict:
    rr = real_root(root)
    files, queue, truncated = [], [""], False
    while queue and not truncated:
        rel = queue.pop(0)
        try:
            items = list(os.scandir(rr / rel if rel else rr))
        except OSError:
            continue
        for d in items:
            if d.is_symlink():
                continue
            child = f"{rel}/{d.name}" if rel else d.name
            if d.is_dir(follow_symlinks=False):
                if show_ignored or d.name not in JUNK:
                    queue.append(child)
                continue
            if not d.is_file(follow_symlinks=False):
                continue
            if len(files) >= MAX_FILES:
                truncated = True
                break
            files.append(child)
    return {"files": files, "truncated": truncated}


def read_file(root, value) -> dict:
    rel, abs_, _ = resolve_in(root, value)
    try:
        st = abs_.stat()
    except OSError:
        raise PathError("that file no longer exists") from None
    if not abs_.is_file():
        raise PathError("that is not a file")
    base = {"path": rel, "size": st.st_size, "mtimeMs": st.st_mtime * 1000}
    if st.st_size > MAX_READ:
        return {**base, "tooLarge": True}
    buf = abs_.read_bytes()
    if b"\0" in buf[:8000]:
        return {**base, "binary": True}
    bom = buf[:3] == b"\xef\xbb\xbf"
    try:
        content = (buf[3:] if bom else buf).decode("utf-8")
    except UnicodeDecodeError:
        return {**base, "notUtf8": True}
    crlf = content.count("\r\n")
    lf = content.count("\n") - crlf
    return {**base, "content": content, "bom": bom, "eol": "crlf" if crlf > lf else "lf"}


def write_file(root, value, content, bom=False, expected_mtime=None, force=False) -> dict:
    if not isinstance(content, str):
        raise PathError("content must be text")
    rel, abs_, _ = resolve_in(root, value, no_git=True)
    data = (b"\xef\xbb\xbf" if bom else b"") + content.encode("utf-8")
    if len(data) > MAX_WRITE:
        raise PathError("that file is too large to save from the editor")
    st = abs_.stat() if abs_.exists() else None
    if st is not None and not abs_.is_file():
        raise PathError("that is not a file")
    if st is None and not abs_.parent.is_dir():
        raise PathError("the folder of this file no longer exists")
    if st is not None and not force and isinstance(expected_mtime, (int, float)) and abs(st.st_mtime * 1000 - expected_mtime) > 1:
        return {"conflict": True, "path": rel, "mtimeMs": st.st_mtime * 1000}
    abs_.write_bytes(data)
    now = abs_.stat()
    return {"path": rel, "size": now.st_size, "mtimeMs": now.st_mtime * 1000}


def create(root, value, kind) -> dict:
    if kind not in ("file", "folder"):
        raise PathError("kind must be file or folder")
    rel, abs_, _ = resolve_in(root, value, no_git=True)
    if not abs_.parent.is_dir():
        raise PathError("the parent folder does not exist")
    if abs_.exists() or abs_.is_symlink():
        raise PathError("something with that name already exists")
    if kind == "file":
        abs_.touch(exist_ok=False)
    else:
        abs_.mkdir()
    return {"path": rel}


def rename(root, src, dst) -> dict:
    a_rel, a, _ = resolve_in(root, src, no_git=True)
    b_rel, b, _ = resolve_in(root, dst, no_git=True)
    if not a.exists():
        raise PathError("that file no longer exists")
    if b.exists():
        raise PathError("something with that name already exists")
    if not b.parent.is_dir():
        raise PathError("the target folder does not exist")
    a.rename(b)
    return {"from": a_rel, "path": b_rel}


def remove(root, value) -> dict:
    rel, abs_, _ = resolve_in(root, value, no_git=True)
    if not abs_.exists() and not abs_.is_symlink():
        raise PathError("that file no longer exists")
    if abs_.is_dir() and not abs_.is_symlink():
        shutil.rmtree(abs_)
    else:
        abs_.unlink()
    return {"path": rel, "trashed": False}


def stat(root, paths) -> dict:
    if not isinstance(paths, list) or len(paths) > MAX_STAT:
        raise PathError(f"send up to {MAX_STAT} paths")
    out = {}
    for p in paths:
        rel, abs_, _ = resolve_in(root, p)
        try:
            st = abs_.stat()
            out[rel] = {"mtimeMs": st.st_mtime * 1000, "size": st.st_size} if abs_.is_file() else None
        except OSError:
            out[rel] = None
    return out
