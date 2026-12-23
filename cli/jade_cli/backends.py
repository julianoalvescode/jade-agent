"""Backend registry, detection and the first-run picker."""
from __future__ import annotations

import shutil
from dataclasses import dataclass
from pathlib import Path

from .providers.bridge_base import Backend
from .providers.bridge_claude import ClaudeBackend
from .providers.bridge_codex import CodexBackend
from .providers.bridge_kiro import KiroBackend

BACKENDS = {"claude": ClaudeBackend, "codex": CodexBackend, "kiro": KiroBackend}
ORDER = ["claude", "codex", "kiro"]
CHOICES = [*ORDER, "gemini", "api", "auto"]


@dataclass
class Info:
    name: str
    label: str
    installed: bool
    version: str = ""
    logged_in: bool | None = None
    detail: str = ""
    login_cmd: str = ""


def make(name: str, cfg: dict, root: Path, access: str = "read") -> Backend:
    bc = (cfg.get("backends") or {}).get(name, {})
    return BACKENDS[name](path=bc.get("path", ""), model=bc.get("model", ""), access=access, root=root,
                          timeout=int(bc.get("timeout", 900)))


def detect(cfg: dict, root: Path, check_login: bool = True) -> list[Info]:
    """Cheap checks only: `--version` and the CLI's own status command. Never sends a prompt."""
    out = []
    for n in ORDER:
        b = make(n, cfg, root)
        if not b.locate():
            out.append(Info(n, b.label, False, login_cmd=b.login_cmd))
            continue
        info = Info(n, b.label, True, b.version(), login_cmd=b.login_cmd)
        if check_login:
            info.logged_in, info.detail = b.login_state()
        out.append(info)
    g = shutil.which("gemini")
    out.append(Info("gemini", "GEMINI CLI", bool(g), "", None, "found on PATH; bridge not supported yet (flags not verified)" if g else "not installed",
                    "gemini (sign in on first run)"))
    return out


def choose_default(infos: list[Info]) -> str:
    """Claude Code, else Codex, else Kiro; a logged-in backend beats an installed one that is not logged in."""
    usable = [i for i in infos if i.name in BACKENDS and i.installed]
    for i in usable:
        if i.logged_in:
            return i.name
    return usable[0].name if usable else "api"


def resolve(cfg: dict, root: Path, requested: str | None) -> str:
    want = requested or cfg.get("backend") or "auto"
    if want == "auto":
        return choose_default(detect(cfg, root))
    return want


def picker(console, infos: list[Info], input_fn) -> str | None:
    lines = []
    opts = [i for i in infos if i.name in BACKENDS and i.installed]
    for n, i in enumerate(opts, 1):
        state = {True: console.c("green", "logged in"), False: console.c("amber", "not logged in"), None: console.c("gray", "unknown")}[i.logged_in]
        lines.append(console.c("cyan", f"[{n}] ", bold=True) + f"{i.label:<12} {i.version:<22} " + state)
    k = len(opts) + 1
    lines.append(console.c("cyan", f"[{k}] ", bold=True) + "API key (Anthropic / OpenAI), spends API tokens")
    console.panel("CHOOSE BACKEND", lines, "magenta")
    ans = input_fn(console.c("magenta", "backend", bold=True) + console.c("gray", "> ")).strip()
    if ans.isdigit() and 1 <= int(ans) <= len(opts):
        return opts[int(ans) - 1].name
    if ans == str(k):
        return "api"
    return None
