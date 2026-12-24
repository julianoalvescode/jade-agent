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
from .providers.bridge_plain import PLAIN

BACKENDS = {"claude": ClaudeBackend, "codex": CodexBackend, "kiro": KiroBackend, **PLAIN}
ORDER = ["claude", "codex", "kiro"]  # the automatic default picks among these first
EXTRA = ["gemini", "opencode", "copilot", "aider", "goose", "amp", "qwen", "grok", "custom"]  # bridge_plain.py
BRIDGES = [*ORDER, *EXTRA]
SLOTS = ["claude", "codex", "kiro", "gemini", "api", "opencode", "copilot", "aider", "goose", "amp", "qwen", "grok", "custom"]  # fixed numbering of the UPLINKS panel
CHOICES = [*ORDER, "gemini", "api", *EXTRA[1:], "auto"]
KIND = {"claude": "plan", "codex": "plan", "kiro": "credits", "api": "api tokens", "gemini": "google login or key", "opencode": "your provider",
        "copilot": "copilot plan", "aider": "your provider key", "goose": "your provider", "amp": "amp credits", "qwen": "qwen login or key",
        "grok": "grok plan or key", "custom": "set up by you"}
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


def accounts_of(cfg: dict, name: str) -> dict:
    """{account name: config dir} the user set for one CLI (backends.<name>.accounts). Only CLIs with an account_env."""
    a = ((cfg.get("backends") or {}).get(name) or {}).get("accounts")
    return {str(k): str(v) for k, v in a.items() if isinstance(v, str) and v} if isinstance(a, dict) and BACKENDS[name].account_env else {}


def make(name: str, cfg: dict, root: Path, access: str = "read", account: str | None = None) -> Backend:
    bc = (cfg.get("backends") or {}).get(name, {})
    b = BACKENDS[name](path=bc.get("path", ""), model=bc.get("model", ""), access=access, root=root, timeout=int(bc.get("timeout", 900)))
    accs = accounts_of(cfg, name)
    pick = account if account is not None else bc.get("account", "")
    b.account_name = ""
    if pick and pick in accs:  # an unknown account name falls back to the CLI's own default login
        b.account_dir, b.account_name = accs[pick], pick
    if name == "custom":
        try:
            b.configure(bc)
        except ValueError:
            pass  # not set up (or invalid): locate() finds nothing and the UPLINKS row says so
    return b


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
    ex = cf.ThreadPoolExecutor(max_workers=len(BRIDGES))
    futs = {n: ex.submit(_scan_one, n, cfg, root, check_login, timeout) for n in BRIDGES}
    deadline = time.time() + timeout + 1
    for n, f in futs.items():
        try:
            out[n] = f.result(timeout=max(0.05, deadline - time.time()))
        except Exception:
            b = make(n, cfg, root)
            out[n] = Info(n, b.label, bool(b.locate()), "", None, "check timed out", b.login_cmd)
    ex.shutdown(wait=False, cancel_futures=True)
    out["api"] = api_info(cfg)
    return [out[n] for n in SLOTS]


def choose_default(infos: list[Info]) -> str:
    """Claude Code, else Codex, else Kiro; a logged-in backend beats an installed one that is not logged in."""
    core = [i for i in infos if i.name in ORDER and i.installed]
    extra = [i for i in infos if i.name in EXTRA and i.installed]
    for i in core + extra:
        if i.logged_in:
            return i.name
    first = (core or extra)
    return first[0].name if first else "api"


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
    if i.name == "custom" and not i.installed:
        return "NOT SET UP", "gray", "Agents page > Custom CLI, or backends.custom in config"
    if not i.installed:
        return "NOT INSTALLED", "gray", f"install it, then: {i.login_cmd}"
    if i.logged_in:
        return "ONLINE", "green", KIND.get(i.name, "")
    if i.logged_in is False:
        return "OFFLINE", "amber", API_HINT if i.name == "api" else f"not logged in -> {i.login_cmd}"
    return "UNKNOWN", "cyan", i.detail or "status not readable"


def mode_notes(name: str) -> dict:
    """What plan / edit / yolo really do for a bridge CLI (shown in docs and the Agents page)."""
    return dict(getattr(BACKENDS.get(name), "mode_notes", {}) or {})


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
    if saved in by and by[saved].usable:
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
    aliases = {"claude code": "claude", "gemini cli": "gemini", "copilot cli": "copilot", "qwen code": "qwen", "grok build": "grok",
               "custom cli": "custom", "api key": "api", "key": "api"}
    return aliases.get(a) or (a if a in SLOTS else None)


def pick(console, infos: list[Info], input_fn, saved: str | None = None, ask_remember: bool = True) -> tuple[str, bool] | None:
    """Show the UPLINKS panel and ask. Returns (name, remember) or None when nothing is usable / the user gave up."""
    default = default_pick(infos, saved)
    render_panel(console, infos, default)
    by = {i.name: i for i in infos}
    dnum = SLOTS.index(default) + 1 if default else None
    top = max((SLOTS.index(i.name) + 1 for i in infos if i.name in SLOTS), default=len(SLOTS))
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
            if not choice or choice not in by:
                console.status("warn", f"pick 1-{top} or a name (claude, codex, kiro, api, ...)")
                continue
        i = by.get(choice)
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
