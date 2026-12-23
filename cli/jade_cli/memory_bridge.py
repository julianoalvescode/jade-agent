"""Bridge to skills/jade-memory/scripts (memory.py, rag.py). Run through the current interpreter."""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

from .safety import redact
from .skills import REPO_ROOT, skill_dirs


def find_script(root: Path, name: str) -> Path | None:
    for d in [*skill_dirs(root), REPO_ROOT / "skills"]:
        p = d / "jade-memory" / "scripts" / name
        if p.is_file():
            return p
    return None


class Memory:
    def __init__(self, root: Path, runner=None):
        self.root = Path(root)
        self.script = find_script(self.root, "memory.py")
        self.rag = find_script(self.root, "rag.py")
        self.runner = runner or self._run
        self.started = False
        self.finished = False

    @property
    def available(self) -> bool:
        return self.script is not None

    def _run(self, argv: list[str]) -> tuple[int, str]:
        timeout = 60
        try:
            p = subprocess.run(argv, cwd=str(self.root), capture_output=True, stdin=subprocess.DEVNULL, text=True, timeout=timeout, encoding="utf-8", errors="replace")
            return p.returncode, redact((p.stdout or "") + (p.stderr or ""))
        except (OSError, subprocess.TimeoutExpired) as e:
            return 1, f"memory error: {e}"

    def call(self, *args: str) -> tuple[int, str]:
        if not self.script:
            return 1, "jade-memory not found"
        return self.runner([sys.executable, str(self.script), *args])

    def start(self, query: str) -> str:
        code, out = self.call("start", "--query", query[:300])
        self.started = code == 0
        return out

    def finish(self, title: str, done: str, next_step: str, failed: str = "", open_items: str = "") -> str:
        if self.finished or not self.script:
            return ""
        args = ["finish", "--title", title[:120], "--done", done[:600] or "-", "--next", next_step[:400] or "-", "--source", "jade-cli session"]
        if failed:
            args += ["--failed", failed[:400]]
        if open_items:
            args += ["--open", open_items[:400]]
        code, out = self.call(*args)
        self.finished = code == 0
        return out

    def rag_context(self, query: str, k: int = 3) -> str:
        if not self.rag:
            return "NO_EVIDENCE"
        return self.runner([sys.executable, str(self.rag), "context", query[:300], "--k", str(k)])[1]

    def command(self, sub: str, *args: str) -> str:
        if sub not in ("brief", "search", "list", "stats", "where", "status"):
            return "unsupported memory command"
        return self.call(sub, *args)[1]
