"""Run control for Jade Desktop: checkpoints and rewind, live steer, side questions. Mixed into serve.Server.

Requests:
  checkpoints                                  -> reply {checkpoints: [{n, title, message_index, time, sha, untracked, files}]}
  rewind {checkpoint, mode, dry_run?}          mode: code | conversation | both. dry_run only lists what would change.
  steer {text}                                 while a run is busy; reply {delivered, mode: inject|resume} or {delivered: false, reason}
  side_ask {text}                              one-shot read-only answer, never added to the main conversation
Events: checkpoint {n, title, message_index, time, files}, rewound {mode, checkpoint, message_index, text},
        side_text {side_id, text}, side_done {side_id, text, error?}; steer emits status info 'steer delivered'.

Checkpoints exist only when the root is a git repo with at least one commit. Before each user turn the engine stores
`git stash create` (does not touch the tree; HEAD when the tree is clean) under refs/jade/checkpoints/<session>/<n>,
plus the list of untracked (not ignored) files at that moment. Rewinding the code restores tracked files from the snapshot
and deletes only files that are neither in the snapshot nor in its untracked list. Ignored files are never touched.
"""
from __future__ import annotations

import json
import subprocess
import threading
import time
import uuid
from pathlib import Path

from . import backends as backmod
from . import models as modelsmod
from .safety import redact

MODES = ("code", "conversation", "both")
MAX_CHECKPOINTS = 200
MAX_STEER = 20_000
GIT_ID = ["-c", "user.name=jade", "-c", "user.email=jade@localhost"]
SIDE_SYSTEM = ("You answer a short side question about a coding session. You have no tools and cannot change anything. "
               "Answer briefly from the context given; say so if the context is not enough.")


def git(root: Path, *args: str, text: bool = True, check: bool = True, timeout: int = 30) -> str:
    p = subprocess.run(["git", *args], cwd=str(root), capture_output=True, stdin=subprocess.DEVNULL, timeout=timeout,
                       encoding="utf-8" if text else None, errors="replace" if text else None)
    if check and p.returncode != 0:
        raise ValueError("git " + args[0] + " failed: " + redact((p.stderr or "").strip())[:200])
    return p.stdout or ""


def toplevel(root: Path) -> Path | None:
    try:
        out = git(root, "rev-parse", "--show-toplevel", check=False).strip()
        has_head = git(root, "rev-parse", "--verify", "-q", "HEAD", check=False).strip()
    except (OSError, subprocess.TimeoutExpired, ValueError):
        return None
    return Path(out).resolve() if out and has_head else None


def untracked(top: Path) -> list[str]:
    return [x for x in git(top, "ls-files", "--others", "--exclude-standard", "-z").split("\0") if x]


def snapshot(top: Path) -> str:
    """A commit that holds the current tracked state: `git stash create`, or HEAD when nothing changed."""
    sha = git(top, *GIT_ID, "stash", "create").strip()
    return sha or git(top, "rev-parse", "HEAD").strip()


def plan(top: Path, sha: str, snap_untracked: list[str]) -> list[dict]:
    """Files a code rewind would change: tracked files that differ from the snapshot, new files to delete."""
    files: dict[str, str] = {}
    parts = git(top, "diff", "--name-status", "-z", "--no-renames", sha).split("\0")
    i = 0
    while i + 1 < len(parts):
        status, path = parts[i], parts[i + 1]
        files[path] = "delete" if status == "A" else "restore"  # A: in the tree now, not in the snapshot
        i += 2
    keep = set(snap_untracked)
    for path in untracked(top):
        if path not in keep:
            files[path] = "delete"
    return [{"path": p, "action": a} for p, a in sorted(files.items())]


def safe_path(top: Path, rel: str) -> Path:
    p = (top / rel).resolve()
    if top != p and top not in p.parents:
        raise ValueError("path escapes the project")
    return p


def digest(transcript: list, limit: int = 3000) -> str:
    """Compact text of a transcript: user and assistant turns, newest kept when it is too long."""
    lines = []
    for e in transcript:
        role = e.get("role")
        if role not in ("user", "assistant"):
            continue
        c = e.get("content", "")
        try:
            v = json.loads(c)
        except (TypeError, ValueError):
            v = c
        if isinstance(v, list):
            v = " ".join(b.get("text", "") for b in v if isinstance(b, dict) and b.get("type") == "text")
        v = " ".join(str(v).split())
        if v:
            lines.append(("User: " if role == "user" else "Jade: ") + v[:400])
    text = "\n".join(lines)
    return text[-limit:]


class _SideSink:
    def __init__(self, emit):
        self.emit = emit
        self.text_parts: list[str] = []

    def text(self, chunk: str) -> None:
        self.text_parts.append(chunk)
        self.emit(chunk)

    def break_line(self) -> None:
        pass

    def tool(self, name: str, detail: str) -> None:
        pass


class ControlMixin:
    steer_text = ""
    side_busy = False

    # -- checkpoints ----------------------------------------------------
    def record_checkpoint(self, rt, text: str) -> None:
        """Called by `send` before the turn starts. Never raises: no checkpoint is better than a failed send."""
        cps = getattr(rt, "checkpoints", None)
        if cps is None:
            cps = rt.checkpoints = []
            rt.cp_session = uuid.uuid4().hex[:8]
            rt.cp_count = 0
        rt.cp_count += 1
        top = toplevel(Path(rt.root))
        if top is None or len(cps) >= MAX_CHECKPOINTS:
            return
        try:
            sha, un = snapshot(top), untracked(top)
            n = rt.cp_count
            git(top, "update-ref", f"refs/jade/checkpoints/{rt.cp_session}/{n}", sha)
        except (OSError, ValueError, subprocess.TimeoutExpired):
            return
        a = rt.agent
        cp = {"n": n, "sha": sha, "untracked": un, "top": str(top), "title": " ".join(redact(text).split())[:80], "text": redact(text)[:2000],
              "message_index": n - 1, "time": time.strftime("%H:%M:%S"),
              "t_len": len(getattr(a, "transcript", [])), "m_len": len(getattr(a, "messages", []))}
        cps.append(cp)
        self.emit({"event": "checkpoint", **self._public_cp(cp, top)})

    def _public_cp(self, cp: dict, top: Path | None = None) -> dict:
        out = {k: cp[k] for k in ("n", "title", "message_index", "time")}
        out["sha"] = cp["sha"][:10]
        out["untracked"] = len(cp["untracked"])
        return out

    def do_checkpoints(self, rid, req):
        rt = self.rt
        cps = getattr(rt, "checkpoints", []) if rt else []
        self.reply(rid, checkpoints=[self._public_cp(c) for c in cps])

    def _find_cp(self, rt, n):
        if isinstance(n, bool) or not isinstance(n, int):
            raise ValueError("checkpoint must be an integer")
        cp = next((c for c in getattr(rt, "checkpoints", []) if c["n"] == n), None)
        if cp is None:
            raise ValueError("no such checkpoint")
        return cp

    def do_rewind(self, rid, req):
        rt = self._need_session()
        mode = req.get("mode", "both")
        if mode not in MODES:
            raise ValueError("mode must be code, conversation or both")
        cp = self._find_cp(rt, req.get("checkpoint"))
        top = Path(cp["top"])
        dry = bool(req.get("dry_run"))
        if not dry and self._busy():
            raise ValueError("a task is running; cancel it before rewinding")
        files = plan(top, cp["sha"], cp["untracked"]) if mode in ("code", "both") else []
        if dry:
            self.reply(rid, files=files[:500], mode=mode, checkpoint=cp["n"])
            return
        if mode in ("code", "both"):
            self._rewind_code(top, cp, files)
        if mode in ("conversation", "both"):
            self._rewind_conversation(rt, cp)
        # the message at this checkpoint and everything after it left the conversation; the next message takes its number
        if mode in ("conversation", "both"):
            rt.checkpoints = [c for c in rt.checkpoints if c["n"] < cp["n"]]
            rt.cp_count = cp["n"] - 1
        self.emit({"event": "rewound", "mode": mode, "checkpoint": cp["n"], "message_index": cp["message_index"], "text": cp["text"]})
        self.reply(rid, files=files[:500], mode=mode, checkpoint=cp["n"])

    def _rewind_code(self, top: Path, cp: dict, files: list) -> None:
        git(top, "restore", "--source", cp["sha"], "--worktree", "--", ".")
        for f in files:
            if f["action"] != "delete":
                continue
            p = safe_path(top, f["path"])
            git(top, "rm", "-q", "--cached", "--ignore-unmatch", "--", f["path"], check=False)
            if p.is_file() or p.is_symlink():
                p.unlink()

    def _rewind_conversation(self, rt, cp: dict) -> None:
        a = rt.agent
        summary = digest(a.transcript[:cp["t_len"]])
        del a.transcript[cp["t_len"]:]
        del a.messages[cp["m_len"]:]
        if getattr(a, "backend", None) is not None:  # bridge CLIs cannot truncate: new thread seeded with a compact summary
            a.session_id = ""
            a.seed = ("Context: this is a continuation. Summary of the conversation so far:\n" + summary + "\n\n") if summary else ""
        rt.first_task = rt.first_task if a.transcript else None

    # -- steer ----------------------------------------------------------
    def do_steer(self, rid, req):
        rt = self._need_session()
        text = req.get("text")
        if not isinstance(text, str) or not text.strip():
            raise ValueError("text must be a non-empty string")
        if len(text) > MAX_STEER:
            raise ValueError("text too long")
        if not self._busy():
            raise ValueError("nothing is running; use send")
        if self.par is not None:
            self.emit({"event": "status", "level": "warn", "text": "cannot steer while sub-agents run; the message stays queued"})
            self.reply(rid, delivered=False, reason="sub-agents are running")
            return
        if rt.bridge:
            self.steer_text = (self.steer_text + "\n" + text).strip()
            rt.agent.steering = True
            rt.agent.cancel()
            self.reply(rid, delivered=True, mode="resume")
        else:
            rt.agent.on_note = lambda _t: self.emit({"event": "status", "level": "info", "text": "steer delivered"})
            rt.agent.steer(text)
            self.reply(rid, delivered=True, mode="inject")

    def take_steer(self, rt, original: str) -> str | None:
        """Bridge CLIs: the prompt that continues the stopped turn, or None when no steer is pending."""
        text, self.steer_text = self.steer_text, ""
        rt.agent.steering = False
        if not text:
            return None
        self.emit({"event": "status", "level": "info", "text": "steer delivered"})
        corr = f"Correction from the user: {text}. Continue from where you stopped."
        if getattr(rt.agent, "session_id", ""):
            return corr
        return original + "\n\n" + corr  # the CLI had not reported a thread yet: nothing to resume

    # -- side question --------------------------------------------------
    def do_side_ask(self, rid, req):
        rt = self._need_session()
        text = req.get("text")
        if not isinstance(text, str) or not text.strip():
            raise ValueError("text must be a non-empty string")
        if len(text) > MAX_STEER:
            raise ValueError("text too long")
        if self.side_busy:
            raise ValueError("a side question is already running")
        ctx = digest(rt.agent.transcript, 2500)
        prompt = (f"<session_summary>\n{ctx or '(no conversation yet)'}\n</session_summary>\n\nSide question: {text}")
        self.side_busy = True
        self.reply(rid, side_id=rid)

        def emit_text(chunk):
            self.emit({"event": "side_text", "side_id": rid, "text": chunk})

        def work():
            out, err = "", ""
            try:
                out = self._side_run(rt, prompt, emit_text)
            except Exception as e:
                err = f"{type(e).__name__}: {e}"
            finally:
                self.side_busy = False
                self.emit({"event": "side_done", "side_id": rid, "text": out, **({"error": err} if err else {})})

        threading.Thread(target=work, daemon=True).start()

    def _side_run(self, rt, prompt: str, emit_text) -> str:
        if rt.bridge and modelsmod.helper_provider(rt) is None:
            b = backmod.make(rt.backend_name, rt.cfg, rt.root, "read", getattr(rt, "account", None))  # a separate, plan-mode instance with no thread to resume
            sink = _SideSink(emit_text)
            res = b.run(prompt, SIDE_SYSTEM, "", sink)
            if res.status != "done":
                raise ValueError(res.error or res.status)
            return res.text or "".join(sink.text_parts)
        system = [{"type": "text", "text": SIDE_SYSTEM}]
        resp = (modelsmod.helper_provider(rt) or rt.provider).stream(system, [{"role": "user", "content": prompt}], [], on_text=emit_text)
        return resp.text
