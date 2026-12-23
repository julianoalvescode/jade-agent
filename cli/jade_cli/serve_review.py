"""Review requests for Jade Desktop: line comments, per-file Accept/Reject, the sub-agent merge queue and the Board.

Requests (mixed into serve.Server):
  review_comment_send {comments: [{file, line, text}]}   file_accept {file}   file_reject {file}
  agent_merge {agent_id}   agent_discard {agent_id}   board
Events: file_review {file, state: accepted|rejected}, agent_review {agent_id, state: merged|discarded|conflict, files, detail}.

Safety: git always runs with an argument list (no shell), a timeout and switches that stop repo config from running programs.
A file must be one that `git status` lists, inside the session root. A sub-agent worktree must sit under the Jade config
`worktrees` folder. Nothing here pushes, resets a branch or deletes a branch.
"""
from __future__ import annotations

import os
import re
import subprocess
import tempfile
from pathlib import Path

from . import config as cfgmod
from . import flows
from .agents import ID_RE
from .safety import redact
from .serve_panel import parse_status, session_root
from .serve_shell import pinned_ids

GIT_TIMEOUT = 60
MAX_COMMENTS = 50
MAX_COMMENT_TEXT = 2000
MAX_PATCH = 20_000_000
BOARD_SESSIONS = 60
GIT_FLAGS = ["-c", "core.quotepath=off", "-c", "core.fsmonitor=false", "-c", "core.pager=cat", "-c", "core.hooksPath=NUL" if os.name == "nt" else "core.hooksPath=/dev/null"]


# -- git (write-capable, still no shell) ---------------------------------------
def run_git(args: list[str], cwd: Path, data: bytes | None = None, env: dict | None = None) -> tuple[int, bytes, str]:
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GIT_PAGER": "cat", "LC_ALL": "C", **(env or {})}
    try:
        r = subprocess.run(["git", *GIT_FLAGS, *args], cwd=str(cwd), env=env, input=data, capture_output=True, timeout=GIT_TIMEOUT, check=False)
    except (OSError, subprocess.TimeoutExpired) as e:
        return 1, b"", f"{type(e).__name__}: {e}"
    return r.returncode, r.stdout, r.stderr.decode("utf-8", "replace").strip()


def top_of(root: Path) -> Path:
    rc, out, _ = run_git(["rev-parse", "--show-toplevel"], root)
    if rc != 0:
        raise ValueError("the project is not a git repository")
    return Path(out.decode("utf-8", "replace").strip()).resolve()


def _inside(child: Path, parent: Path) -> bool:
    return child == parent or parent in child.parents


# -- comments ------------------------------------------------------------------
def format_comments(comments) -> str:
    """The one message Jade receives: 'Review comments:' then one 'file:line: text' per comment."""
    if not isinstance(comments, list) or not comments:
        raise ValueError("comments must be a non-empty list")
    if len(comments) > MAX_COMMENTS:
        raise ValueError(f"at most {MAX_COMMENTS} comments")
    lines = ["Review comments:"]
    for c in comments:
        if not isinstance(c, dict):
            raise ValueError("each comment must be an object")
        file, line, text = c.get("file"), c.get("line"), c.get("text")
        if not isinstance(file, str) or not file.strip() or len(file) > 1024 or any(ord(ch) < 32 for ch in file):
            raise ValueError("comment file must be a path string")
        if isinstance(line, bool) or not isinstance(line, int) or not 1 <= line <= 10_000_000:
            raise ValueError("comment line must be a positive integer")
        if not isinstance(text, str) or not text.strip() or len(text) > MAX_COMMENT_TEXT or "\0" in text:
            raise ValueError("comment text must be 1 to 2000 characters")
        body = "\n  ".join(ln.rstrip() for ln in text.strip().splitlines())
        lines.append(f"{file.strip()}:{line}: {body}")
    return "\n".join(lines)


# -- sub-agent worktrees ---------------------------------------------------------
def worktrees_base() -> Path:
    return (cfgmod.config_dir() / "worktrees").resolve()


def agent_worktree(rt, agent_id) -> Path:
    """Folder of one sub-agent worktree. Must exist and sit under <config>/worktrees/<session key>/<agent id>."""
    if not isinstance(agent_id, str) or not ID_RE.match(agent_id):
        raise ValueError("agent_id must look like a1")
    key = getattr(rt, "agents_key", None)
    if not isinstance(key, str) or not re.match(r"^[0-9a-f]{4,32}$", key):
        raise ValueError("no write sub-agent has run in this session")
    base = worktrees_base()
    wt = (base / key / agent_id).resolve()
    if wt.parent.parent != base or not wt.is_dir():
        raise ValueError("that agent has no worktree")
    return wt


def _conflict_files(err: str, fallback: list[str]) -> list[str]:
    found: list[str] = []
    for pat in (r"patch failed: (.+?):\d+", r"error: (.+?): (?:does not match index|already exists in working directory|does not exist in index|patch does not apply|No such file)",
                r"Applied patch to '(.+?)' with conflicts"):
        for m in re.finditer(pat, err, re.M):
            if m.groups() and m.group(1) not in found:
                found.append(m.group(1))
    return found or fallback


class ReviewRequests:
    """Mixin for serve.Server."""

    # -- live tracking (fed from Server.emit) -----------------------------------
    def _rv(self) -> dict:
        d = self.__dict__.get("_review")
        if d is None:
            d = self.__dict__["_review"] = {"agents": {}, "approvals": {}}
        return d

    def track(self, ev: dict) -> None:
        """Remember agents and approvals so `board` can answer without the app replaying events."""
        k = ev.get("event")
        rv = self._rv()
        if k == "agents_plan":
            for a in ev.get("agents") or []:
                if isinstance(a, dict) and isinstance(a.get("agent_id"), str):
                    rv["agents"][a["agent_id"]] = {"agent_id": a["agent_id"], "label": str(a.get("label", ""))[:80], "write": bool(a.get("write")),
                                                   "status": "running", "files": [], "workdir": "", "review": ""}
        elif k in ("agent_start", "agent_done", "agent_review") and ev.get("agent_id") in rv["agents"]:
            a = rv["agents"][ev["agent_id"]]
            if k == "agent_start":
                a["workdir"] = str(ev.get("workdir", ""))
            elif k == "agent_done":
                a["status"] = {"done": "done", "interrupted": "stopped"}.get(ev.get("status"), "failed")
                a["files"] = [f for f in (ev.get("changed_files") or []) if isinstance(f, str)][:200]
            else:
                a["review"] = str(ev.get("state", ""))
        elif k == "approval_request" and isinstance(ev.get("approval_id"), int):
            rv["approvals"][ev["approval_id"]] = {"approval_id": ev["approval_id"], "prompt": str(ev.get("prompt", ""))[:300], "agent_id": ev.get("agent_id") or ""}

    # -- comments ----------------------------------------------------------------
    def do_review_comment_send(self, rid, req):
        self.do_send(rid, {"text": format_comments(req.get("comments"))})

    # -- files -------------------------------------------------------------------
    def _review_file(self, req) -> tuple[Path, Path, dict]:
        root = session_root(self, req)
        file = req.get("file")
        if not isinstance(file, str) or not file or len(file) > 1024 or "\0" in file:
            raise ValueError("file must be a path string")
        top = top_of(root)
        rc, out, _ = run_git(["status", "--porcelain", "-z", "-uall"], top)
        if rc != 0:
            raise ValueError("git status failed")
        item = next((f for f in parse_status(out.decode("utf-8", "replace")) if f["path"] == file), None)
        if item is None:
            raise ValueError("that file is not in the changes")
        target = (top / file).resolve()
        if not _inside(target, root) or not _inside(target, top):
            raise ValueError("that file is outside the project")
        return top, root, item

    def do_file_accept(self, rid, req):
        top, _root, item = self._review_file(req)
        paths = [item["path"]] + ([item["old"]] if item.get("old") else [])
        rc, _o, err = run_git(["add", "-A", "--", *paths], top)
        if rc != 0:
            raise ValueError("git add failed: " + redact(err)[:200])
        self.emit({"event": "file_review", "file": item["path"], "state": "accepted"})
        self.reply(rid, file=item["path"], staged=True)

    def do_file_reject(self, rid, req):
        if self._busy():
            raise ValueError("a task is running; reject files when it ends")
        top, _root, item = self._review_file(req)
        path = item["path"]
        if item["letter"] == "?":
            link = top / path
            if not (link.is_file() or link.is_symlink()):
                raise ValueError("that is not a file")
            link.unlink()
        else:
            in_head = run_git(["cat-file", "-e", "HEAD:" + path], top)[0] == 0
            if in_head:
                rc, _o, err = run_git(["restore", "--source=HEAD", "--staged", "--worktree", "--", path], top)
            else:  # a new file that was staged: drop it from the index and the disk
                rc, _o, err = run_git(["rm", "-f", "-q", "--", path], top)
            if rc == 0 and item.get("old"):
                rc, _o, err = run_git(["restore", "--source=HEAD", "--staged", "--worktree", "--", item["old"]], top)
            if rc != 0:
                raise ValueError("git could not restore the file: " + redact(err)[:200])
        self.emit({"event": "file_review", "file": path, "state": "rejected"})
        self.reply(rid, file=path, deleted=item["letter"] == "?")

    # -- sub-agents --------------------------------------------------------------
    def _agent_review(self, aid: str, state: str, files: list[str], detail: str = "") -> dict:
        ev = {"event": "agent_review", "agent_id": aid, "state": state, "files": files[:200], "detail": redact(detail)[:300]}
        self.emit(ev)
        return ev

    def _agent_guard(self, req) -> tuple[str, Path, Path]:
        rt = self._need_session()
        aid = req.get("agent_id")
        wt = agent_worktree(rt, aid)
        info = self._rv()["agents"].get(aid)
        if info and info["status"] == "running":
            raise ValueError("that agent is still running")
        return aid, wt, top_of(Path(rt.root).resolve())

    @staticmethod
    def _merge_check(root_top: Path, patch: bytes, files: list[str]) -> tuple[bool, str]:
        """Can the patch go in without conflict markers? `git apply --3way` writes markers into the project, so conflicts are
        found first: a strict check, then (only when the touched files are clean) a 3-way run against a throwaway index."""
        rc, _o, err = run_git(["apply", "--check"], root_top, patch)
        if rc == 0:
            return True, ""
        rc, out, _e = run_git(["status", "--porcelain", "-z", "--", *files], root_top)
        if rc != 0 or out.strip(b"\0"):
            return False, err or "files the agent changed also have uncommitted edits in the project"
        with tempfile.TemporaryDirectory() as tmp:
            idx = {"GIT_INDEX_FILE": str(Path(tmp) / "index")}
            if run_git(["read-tree", "HEAD"], root_top, env=idx)[0] != 0:
                return False, "could not read HEAD"
            rc, _o, err3 = run_git(["apply", "--cached", "--3way"], root_top, patch, env=idx)
        return (rc == 0, err3 if rc != 0 else "")

    def do_agent_merge(self, rid, req):
        aid, wt, root_top = self._agent_guard(req)
        info = self._rv()["agents"].get(aid)
        if info and info["review"] == "merged":
            raise ValueError("that agent was already merged")
        rc, _o, err = run_git(["add", "-A"], wt)  # include files the agent created
        if rc != 0:
            raise ValueError("could not read the agent worktree: " + redact(err)[:200])
        rc, patch, err = run_git(["diff", "--binary", "--no-color", "--no-ext-diff", "--no-textconv", "HEAD"], wt)
        if rc != 0:
            raise ValueError("could not diff the agent worktree: " + redact(err)[:200])
        rc, names, _e = run_git(["diff", "--name-only", "-z", "HEAD"], wt)
        files = [n for n in names.decode("utf-8", "replace").split("\0") if n]
        if not patch.strip():
            ev = self._agent_review(aid, "merged", [], "nothing to merge: the agent changed no files")
            return self.reply(rid, **{k: v for k, v in ev.items() if k != "event"})
        if len(patch) > MAX_PATCH:
            raise ValueError("the agent's changes are too large to merge here")
        ok, err = self._merge_check(root_top, patch, files)
        if not ok:  # the project is left exactly as it was
            ev = self._agent_review(aid, "conflict", _conflict_files(err, files), err.splitlines()[-1] if err else "the changes do not apply cleanly")
            return self.reply(rid, **{k: v for k, v in ev.items() if k != "event"})
        rc, _o, err = run_git(["apply", "--3way"], root_top, patch)
        if rc != 0:
            ev = self._agent_review(aid, "conflict", _conflict_files(err, files), err.splitlines()[-1] if err else "git apply failed")
            return self.reply(rid, **{k: v for k, v in ev.items() if k != "event"})
        ev = self._agent_review(aid, "merged", files, f"{len(files)} file{'s' if len(files) != 1 else ''} applied and staged in the project")
        self.reply(rid, **{k: v for k, v in ev.items() if k != "event"})

    def do_agent_discard(self, rid, req):
        aid, wt, root_top = self._agent_guard(req)
        rc, _o, err = run_git(["worktree", "remove", "--force", str(wt)], root_top)
        if rc != 0:
            raise ValueError("git could not remove the worktree: " + redact(err)[:200])
        try:
            wt.parent.rmdir()  # the session folder, only when it is empty now
        except OSError:
            pass
        ev = self._agent_review(aid, "discarded", [], "worktree removed")
        self.reply(rid, **{k: v for k, v in ev.items() if k != "event"})

    # -- board -------------------------------------------------------------------
    def do_board(self, rid, req):
        sessions, pins = [], set(pinned_ids())
        for p in flows.list_history(BOARD_SESSIONS):
            try:
                d = flows.load_history(p)
            except (OSError, ValueError):
                continue
            sessions.append({"id": p.stem, "title": str(d.get("title", ""))[:200], "status": str(d.get("status", "")), "project": str(d.get("project", "")),
                             "time": str(d.get("time", "")), "pinned": p.stem in pins})
        rv = self._rv()
        approvals = [a for aid, a in rv["approvals"].items() if aid in self.pending]
        rt = self.rt
        self.reply(rid, sessions=sessions, agents=list(rv["agents"].values()), approvals=approvals, running=bool(self.running),
                   session={"project": Path(rt.root).name} if rt and getattr(rt, "root", None) else None)
