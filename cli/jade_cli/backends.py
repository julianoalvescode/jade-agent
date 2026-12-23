"""Backend registry, parallel detection (the UPLINKS table) and the startup picker."""
from __future__ import annotations

import concurrent.futures as cf
import re
import shutil
import time
from dataclasses import dataclass
from pathlib import Path

from . import config as cfgmod
from .providers.bridge_base import Backend
from .providers.bridge_claude import ClaudeBackend
from .providers.bridge_codex import CodexBackend
from .providers.bridge_kiro import KiroBackend

BACKENDS = {"claude": ClaudeBackend, "codex": CodexBackend, "kiro": KiroBackend}
ORDER = ["claude", "codex", "kiro"]
SLOTS = ["claude", "codex", "kiro", "gemini", "api"]  # fixed numbering of the UPLINKS panel
CHOICES = [*ORDER, "gemini", "api", "auto"]
KIND = {"claude": "plan", "codex": "plan", "kiro": "credits", "api": "api tokens"}
API_HINT = "set ANTHROPIC_API_KEY or OPENAI_API_KEY"
SCAN_TIMEOUT = 4.0


@dataclass
class Info:
    name: str
    label: str
    installed: bool
    version: str = ""
    logged_in: bool | None = None
    detail: str = ""
    login_cmd: str = ""

    @property
    def online(self) -> bool:
        return bool(self.installed and self.logged_in)

    @property
    def usable(self) -> bool:
        """Online, or installed with a login state we could not read (the run reports the real error)."""
        return bool(self.installed and self.logged_in is not False and self.name in (*BACKENDS, "api"))


def make(name: str, cfg: dict, root: Path, access: str = "read") -> Backend:
    bc = (cfg.get("backends") or {}).get(name, {})
    return BACKENDS[name](path=bc.get("path", ""), model=bc.get("model", ""), access=access, root=root,
                          timeout=int(bc.get("timeout", 900)))


def _scan_one(name: str, cfg: dict, root: Path, check_login: bool, probe_timeout: float) -> Info:
    b = make(name, cfg, root)
    b.probe_timeout = probe_timeout
    if not b.locate():
        return Info(name, b.label, False, login_cmd=b.login_cmd)
    info = Info(name, b.label, True, b.version(), login_cmd=b.login_cmd)
    if check_login:
        info.logged_in, info.detail = b.login_state()
    return info


def api_info(cfg: dict) -> Info:
    """API key present (env or the stored file). The key itself is never read into the result."""
    for prov, env in (("anthropic", "ANTHROPIC_API_KEY"), ("openai", "OPENAI_API_KEY")):
        key, src = cfgmod.resolve_key(prov)
        if key:
            return Info("api", "API KEY", True, "", True, f"{prov} via {src}", API_HINT)
    return Info("api", "API KEY", True, "", False, "no key", API_HINT)


def detect(cfg: dict, root: Path, check_login: bool = True, timeout: float = SCAN_TIMEOUT) -> list[Info]:
    """All backends in parallel. Cheap checks only (`--version` and the CLI's own status command); never a prompt."""
    out: dict[str, Info] = {}
    ex = cf.ThreadPoolExecutor(max_workers=len(ORDER))
    futs = {n: ex.submit(_scan_one, n, cfg, root, check_login, timeout) for n in ORDER}
    deadline = time.time() + timeout + 1
    for n, f in futs.items():
        try:
            out[n] = f.result(timeout=max(0.05, deadline - time.time()))
        except Exception:
            b = make(n, cfg, root)
            out[n] = Info(n, b.label, bool(b.locate()), "", None, "check timed out", b.login_cmd)
    ex.shutdown(wait=False, cancel_futures=True)
    infos = [out[n] for n in ORDER]
    g = shutil.which("gemini")
    infos.append(Info("gemini", "GEMINI CLI", bool(g), "", None, "detected only; not driven yet" if g else "not installed", "gemini"))
    infos.append(api_info(cfg))
    return infos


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


# -- UPLINKS panel -------------------------------------------------------
def _ver(v: str) -> str:
    m = re.search(r"\d+\.\d+(?:\.\d+)?", v or "")
    return m.group(0) if m else (v or "-")[:10]


def status_of(i: Info) -> tuple[str, str, str]:
    """(word, color, note)"""
    if i.name == "gemini":
        return ("DETECTED", "gray", "bridge not supported yet") if i.installed else ("NOT INSTALLED", "gray", "")
    if not i.installed:
        return "NOT INSTALLED", "gray", f"install it, then: {i.login_cmd}"
    if i.logged_in:
        return "ONLINE", "green", KIND.get(i.name, "")
    if i.logged_in is False:
        return "OFFLINE", "amber", API_HINT if i.name == "api" else f"not logged in -> {i.login_cmd}"
    return "UNKNOWN", "cyan", i.detail or "status not readable"


def panel_lines(console, infos: list[Info], default: str | None = None) -> list[str]:
    by = {i.name: i for i in infos}
    lines = []
    for n, name in enumerate(SLOTS, 1):
        i = by.get(name)
        if not i:
            continue
        word, color, note = status_of(i)
        mark = console.c("magenta", "*", bold=True) if name == default else " "
        ver = _ver(i.version) if i.installed and name != "api" else "-"
        lines.append(mark + console.c("cyan", f"[{n}] ", bold=True) + console.c("white", f"{i.label:<12}") + f" {ver:<8} "
                     + console.c(color, f"{word:<13}", bold=True) + " " + console.c("gray", note))
    return lines


def render_panel(console, infos: list[Info], default: str | None = None) -> None:
    console.panel("UPLINKS", panel_lines(console, infos, default), "magenta")


def summary_line(infos: list[Info]) -> str:
    bits = []
    for i in infos:
        word, _c, _n = status_of(i)
        bits.append(f"{i.name}:{word.lower().replace(' ', '-')}")
    return "uplinks " + "  ".join(bits)


def default_pick(infos: list[Info], saved: str | None) -> str | None:
    by = {i.name: i for i in infos}
    if saved in by and by[saved].usable and by[saved].name != "gemini":
        return saved
    for name in [*ORDER, "api"]:
        if name in by and by[name].online:
            return name
    for name in [*ORDER, "api"]:
        if name in by and by[name].usable:
            return name
    return None


def _match(ans: str) -> str | None:
    a = ans.strip().lower().replace("-", " ")
    if a.isdigit():
        n = int(a)
        return SLOTS[n - 1] if 1 <= n <= len(SLOTS) else None
    aliases = {"claude": "claude", "claude code": "claude", "codex": "codex", "kiro": "kiro", "gemini": "gemini", "gemini cli": "gemini",
               "api": "api", "api key": "api", "key": "api"}
    return aliases.get(a)


def pick(console, infos: list[Info], input_fn, saved: str | None = None, ask_remember: bool = True) -> tuple[str, bool] | None:
    """Show the UPLINKS panel and ask. Returns (name, remember) or None when nothing is usable / the user gave up."""
    default = default_pick(infos, saved)
    render_panel(console, infos, default)
    by = {i.name: i for i in infos}
    dnum = SLOTS.index(default) + 1 if default else None
    for _ in range(6):
        prompt = console.c("magenta", "Which AI should Jade use?", bold=True) + (console.c("gray", f" [{dnum}]") if dnum else "") + ": "
        try:
            ans = str(input_fn(prompt)).strip()
        except (EOFError, KeyboardInterrupt):
            ans = ""
        if not ans:
            if default:
                choice = default
            else:
                console.status("warn", "no AI is online. Log in to one (see the table) or set an API key, then press Enter again.")
                continue
        else:
            choice = _match(ans)
            if not choice:
                console.status("warn", f"pick 1-{len(SLOTS)} or a name (claude, codex, kiro, api)")
                continue
        i = by.get(choice)
        if choice == "gemini":
            console.status("warn", "Gemini is detected only; Jade cannot drive it yet. Pick another.")
            continue
        if not i or not i.installed:
            console.status("warn", f"{(i.label if i else choice).title()} is not installed. Install it, then log in with: {i.login_cmd if i else ''}")
            continue
        if i.logged_in is False:
            console.status("warn", f"{i.label} is offline. " + (f"Log in with: {i.login_cmd}" if choice != "api" else API_HINT) + ". Pick another or log in and restart.")
            continue
        remember = False
        if ask_remember and choice != saved:
            try:
                remember = str(input_fn(console.c("gray", "Remember this choice? [y/N]: "))).strip().lower() in ("y", "yes")
            except (EOFError, KeyboardInterrupt):
                remember = False
        return choice, remember
    return (default, False) if default else None
