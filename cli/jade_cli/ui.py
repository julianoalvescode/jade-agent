"""Terminal UI: cyberpunk theme, HUD, panels, boot sequence. ANSI only, plain fallback."""
from __future__ import annotations

import os
import re
import shutil
import sys
import time

from .safety import redact

RESET = "\x1b[0m"
BOLD = "\x1b[1m"
DIM = "\x1b[2m"
_ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")

PALETTE = {
    "cyan": "38;2;0;240;255",
    "magenta": "38;2;255;0;170",
    "green": "38;2;120;255;0",
    "amber": "38;2;255;176;0",
    "red": "38;2;255;40;60",
    "gray": "38;2;110;118;135",
    "white": "38;2;225;230;240",
}

PHASES = ["CONTEXT 360", "INTAKE", "FUNCTIONAL", "TECHNICAL", "DESIGN", "BUILD", "REVIEW", "CLOSE"]

VERDICT_COLOR = {"PASS": "green", "FAIL": "magenta", "BLOCKED": "amber", "NOT RUN": "gray", "N/A": "gray"}

AVATAR = [
    r"      .-~~~~~~-.      ",
    r"    .'  .----.  '.    ",
    r"   /  .'      '.  \   ",
    r"  |  /  '    '  \  |  ",
    r"  | |   (@)  (@)  | | ",
    r"  | |            | | ",
    r"   \ \    '--'    / /  ",
    r"    '.'.  ____  .'.'   ",
    r"      '-'/_||_\'-'     ",
    r"       /__/  \__\      ",
]
AVATAR_UNI = [
    "          ▄▄▄██████████▄▄▄          ",
    "       ▄██████▀▀▀▀▀▀▀▀██████▄       ",
    "     ▄████▀▀   ▄▄▄▄▄▄   ▀▀████▄     ",
    "    ████▀   ▄██▀▀▀▀▀▀██▄   ▀████    ",
    "   ████    ██▀          ▀██    ████   ",
    "   ████   ██   ▰▰▰  ▰▰▰   ██   ████   ",
    "   ████   ██              ██   ████   ",
    "    ████   ▀█▄   ▀▀▀▀   ▄█▀   ████    ",
    "     ▀████▄  ▀▀█▄▄▄▄▄▄█▀▀  ▄████▀     ",
    "       ▀██████▄▄▄▄▄▄▄▄██████▀       ",
    "          ▀▀▀▀██████████▀▀▀▀          ",
]
LOGO = [
    r"     ___  ___  ______ _____ ",
    r"    |_  |/ _ \ |  _  \  ___|",
    r"      | / /_\ \| | | | |__  ",
    r"      | |  _  || | | |  __| ",
    r"  /\__/ / | | || |/ /| |___ ",
    r"  \____/\_| |_/|___/ \____/ ",
]


def enable_vt() -> bool:
    """Turn on ANSI processing on Windows consoles. No-op elsewhere."""
    if os.name != "nt":
        return True
    try:
        import ctypes

        k = ctypes.windll.kernel32  # type: ignore[attr-defined]
        h = k.GetStdHandle(-11)
        mode = ctypes.c_uint32()
        if not k.GetConsoleMode(h, ctypes.byref(mode)):
            return False
        return bool(k.SetConsoleMode(h, mode.value | 0x0004))
    except Exception:
        os.system("")
        return True


def strip_ansi(s: str) -> str:
    return _ANSI.sub("", s)


def vlen(s: str) -> int:
    return len(strip_ansi(s))


class Console:
    def __init__(self, out=None, plain: bool | None = None, anim: bool = True, width: int | None = None):
        self.out = out or sys.stdout
        tty = bool(getattr(self.out, "isatty", lambda: False)())
        if plain is None:
            # NO_COLOR always wins; JADE_FORCE_COLOR keeps colors on a pipe (the desktop app's CLI page reads them)
            forced = bool(os.environ.get("JADE_FORCE_COLOR")) and not os.environ.get("NO_COLOR")
            plain = bool(os.environ.get("NO_COLOR")) or not (tty or forced)
        if not plain and tty and self.out is sys.stdout and os.name == "nt" and not os.environ.get("WT_SESSION") and not enable_vt():
            plain = True  # an old conhost that cannot do ANSI: plain text beats escape codes on screen
        self.plain = plain
        reduced = bool(os.environ.get("JADE_NO_ANIM") or os.environ.get("REDUCE_MOTION"))
        self.anim = anim and not plain and not reduced
        self._width = width
        if not plain and not tty:
            pass  # forced color on a pipe: nothing to enable
        elif not plain:
            enable_vt()

    # -- basics ---------------------------------------------------------
    @property
    def width(self) -> int:
        w = self._width or shutil.get_terminal_size((100, 24)).columns
        return max(60, min(w, 120))

    def c(self, color: str, text: str, bold: bool = False) -> str:
        if self.plain:
            return text
        return f"\x1b[{'1;' if bold else ''}{PALETTE[color]}m{text}{RESET}"

    def write(self, text: str = "", end: str = "\n") -> None:
        text = redact(text)
        if self.plain:
            text = strip_ansi(text)
        self.out.write(text + end)
        self.out.flush()

    # -- widgets --------------------------------------------------------
    def rule(self, label: str = "", color: str = "magenta") -> None:
        w = self.width
        if self.plain:
            self.write(("-- " + label + " ").ljust(w, "-") if label else "-" * w)
            return
        glyphs = "░▒▓█"
        tail = "".join(glyphs[(i * 7) % 4] if i % 9 == 0 else "─" for i in range(w))
        if label:
            head = f"── {label} "
            self.write(self.c(color, head) + self.c("gray", tail[: w - len(head)]))
        else:
            self.write(self.c("gray", tail))

    def panel(self, title: str, lines: list[str], color: str = "cyan") -> None:
        w = self.width
        inner = w - 4
        wrapped: list[str] = []
        for ln in lines:
            ln = redact(ln)
            while vlen(ln) > inner and not self.plain and "\x1b" not in ln:
                cut = ln.rfind(" ", 0, inner)
                cut = cut if cut > 10 else inner
                wrapped.append(ln[:cut])
                ln = ln[cut:].lstrip()
            if self.plain:
                ln = strip_ansi(ln)
                while len(ln) > inner:
                    cut = ln.rfind(" ", 0, inner)
                    cut = cut if cut > 10 else inner
                    wrapped.append(ln[:cut])
                    ln = ln[cut:].lstrip()
            wrapped.append(ln)
        if self.plain:
            self.write("+" + ("- " + title + " ").ljust(w - 2, "-") + "+")
            for ln in wrapped:
                self.write("| " + ln.ljust(inner) + " |")
            self.write("+" + "-" * (w - 2) + "+")
            return
        top = f"╔═ {title} "
        self.write(self.c(color, top + "═" * (w - 1 - len(top)) + "╗"))
        for ln in wrapped:
            pad = " " * max(0, inner - vlen(ln))
            self.write(self.c(color, "║ ") + ln + pad + self.c(color, " ║"))
        self.write(self.c(color, "╚" + "═" * (w - 2) + "╝"))

    def phase_tracker(self, current: int | None) -> str:
        parts = []
        for i, name in enumerate(PHASES):
            label = f"{i} {name}"
            if current is None:
                parts.append(self.c("gray", label))
            elif i < current:
                parts.append(self.c("green", label))
            elif i == current:
                parts.append(self.c("cyan", "▶ " + label if not self.plain else "> " + label, bold=True))
            else:
                parts.append(self.c("gray", label))
        sep = self.c("magenta", " > ") if not self.plain else " > "
        return sep.join(parts)

    def hud(self, state: dict) -> None:
        """state: model, project, branch, phase, tokens_in, tokens_out, cost, memory."""
        w = self.width
        self.rule("JADE://NET")
        a = " ".join(
            [
                self.c("cyan", "node ") + self.c("white", str(state.get("project", "-"))),
                self.c("cyan", "branch ") + self.c("white", str(state.get("branch", "-"))),
                self.c("cyan", "model ") + self.c("white", str(state.get("model", "-"))),
            ]
        )
        b = " ".join(
            [
                self.c("magenta", "tok ") + self.c("white", f"{state.get('tokens_in', 0)}↑ {state.get('tokens_out', 0)}↓")
                if not self.plain
                else f"tok {state.get('tokens_in', 0)} in {state.get('tokens_out', 0)} out",
                self.c("magenta", "cost ") + self.c("amber", f"~${state.get('cost', 0.0):.4f}") + self.c("gray", " (est.)"),
                self.c("magenta", "mem ") + self.c("green" if state.get("memory") == "on" else "gray", str(state.get("memory", "off"))),
            ]
        )
        if state.get("backend"):
            b = " ".join([self.c("magenta", "tok ") + self.c("white", f"{state.get('tokens_in', 0)} in {state.get('tokens_out', 0)} out"),
                          self.c("magenta", "usage ") + self.c("amber", state.get("usage_text", "plan usage")),
                          self.c("magenta", "mem ") + self.c("green" if state.get("memory") == "on" else "gray", str(state.get("memory", "off")))])
            self.write(self.c("magenta", "BACKEND: ", bold=True) + self.c("cyan", state["backend"], bold=True))
        self.write(a)
        self.write(b)
        self.write(self.phase_tracker(state.get("phase")))
        del w

    def table(self, title: str, cols: list, rows: list, color: str = "magenta", state_cols: tuple = ("state", "verdict")) -> None:
        data = [[str(r.get(k, "")) for k in cols] for r in rows]
        widths = [max([len(c)] + [len(r[i]) for r in data]) for i, c in enumerate(cols)]
        budget = self.width - 4 - 3 * (len(cols) - 1)
        while sum(widths) > budget:
            widths[widths.index(max(widths))] -= 1

        def cut(s: str, n: int) -> str:
            if len(s) <= n:
                return s
            return s[: max(1, n - 1)] + ("~" if self.plain else "…")

        head = " | ".join(c.upper().ljust(widths[i]) for i, c in enumerate(cols))
        lines = [self.c("cyan", head, bold=True), self.c("gray", "-+-".join("-" * w for w in widths))]
        for r in data:
            cells = []
            for i, v in enumerate(r):
                cell = cut(v, widths[i]).ljust(widths[i])
                if cols[i] in state_cols:
                    cell = self.c(VERDICT_COLOR.get(v.upper(), "white"), cell, bold=True)
                cells.append(cell)
            lines.append(" | ".join(cells))
        self.panel(title, lines, color)

    def verdict_table(self, rows: list) -> None:
        """rows: role, question, verdict, evidence, state."""
        self.table("TEAM VERDICT", ["role", "question", "verdict", "evidence", "state"], rows)
    def critique_panel(self, block: dict) -> None:
        lines = []
        for k, v in block.items():
            lines.append(self.c("cyan", f"{k}: ", bold=True) + str(v))
        self.panel("TEAM CRITIQUE", lines, "cyan")

    def diff(self, old: str, new: str, name: str) -> None:
        import difflib

        out = list(difflib.unified_diff(old.splitlines(), new.splitlines(), f"a/{name}", f"b/{name}", lineterm="", n=2))
        lines = []
        for ln in out[:200]:
            if ln.startswith("+++") or ln.startswith("---"):
                lines.append(self.c("gray", ln))
            elif ln.startswith("@@"):
                lines.append(self.c("cyan", ln))
            elif ln.startswith("+"):
                lines.append(self.c("green", ln))
            elif ln.startswith("-"):
                lines.append(self.c("magenta", ln))
            else:
                lines.append(ln)
        if len(out) > 200:
            lines.append(self.c("amber", f"... {len(out) - 200} more diff lines"))
        self.panel(f"DIFF {name}", lines or ["(no changes)"], "amber")

    def status(self, kind: str, text: str) -> None:
        color = {"ok": "green", "warn": "amber", "err": "red", "info": "cyan"}.get(kind, "white")
        tag = {"ok": "OK", "warn": "WARN", "err": "ERR", "info": "::"}[kind]
        self.write(self.c(color, f"[{tag}] ", bold=True) + text)

    # -- boot -----------------------------------------------------------
    def banner(self) -> None:
        for ln in LOGO:
            self.write(self.c("magenta", ln, bold=True))
        if self.plain:
            for ln in AVATAR:
                self.write(ln)
        else:
            for ln in AVATAR_UNI:
                parts = ln.split("▰")
                row = self.c("cyan", parts[0])
                for p in parts[1:]:
                    row += self.c("red", "▰", bold=True) + self.c("cyan", p)
                self.write(row)
        self.write(self.c("gray", "  JADE://NET  uplink ready  |  type /help"))
    def boot(self, version: str, skip: bool = False) -> None:
        if self.plain or skip or not self.anim:
            self.write(f"JADE CLI {version}")
            return
        glitch = "▓▒░█▄▀■□#%&@"
        title = f"JADE://NET  v{version}"
        start = time.time()
        # Glitch-resolve the title (about 0.8 s), then print the banner.
        import random

        rnd = random.Random(7)
        for step in range(8):
            shown = "".join(ch if (i < step * len(title) // 8 or ch == " ") else rnd.choice(glitch) for i, ch in enumerate(title))
            self.out.write("\r" + self.c("cyan" if step % 2 else "magenta", shown, bold=True))
            self.out.flush()
            time.sleep(0.07)
            if time.time() - start > 1.2:
                break
        self.out.write("\r" + self.c("cyan", title, bold=True) + "\n")
        self.banner()

