"""Bridge backends: drive an official, already logged-in CLI in its documented headless mode.

Jade never reads tokens, cookies or credential files of those apps and never calls private endpoints.
She only spawns the binary (argument list, no shell) and parses what it prints.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import threading
from dataclasses import dataclass, field
from pathlib import Path

from ..safety import redact

ACCESS = ("read", "edit", "yolo")
_KEYLIKE_ENV = re.compile(r"(?i)(_API_KEY|^JADE_API_KEY)$")


@dataclass
class Turn:
    """What one backend turn produced. Parsers fill it and call the sink."""

    sink: object = None
    text: str = ""
    session_id: str = ""
    model: str = ""
    error: str = ""
    usage: dict = field(default_factory=dict)
    streamed: bool = False
    announced: set = field(default_factory=set)
    limits: dict = field(default_factory=dict)  # plan limit info the CLI printed (see usage.py); empty when it prints none
    estimated: bool = False  # tokens are Jade's own estimate: the CLI printed no usage

    def add_text(self, s: str) -> None:
        if s:
            self.text += s
            self.sink.text(s)

    def end_message(self) -> None:
        self.streamed = False
        self.sink.break_line()

    def tool(self, key, name: str, detail: str = "") -> None:
        if key in self.announced:
            return
        self.announced.add(key)
        self.sink.tool(name, redact(detail)[:140])

    def add_usage(self, **kw) -> None:
        for k, v in kw.items():
            if isinstance(v, (int, float)) and v:
                self.usage[k] = self.usage.get(k, 0) + v


@dataclass
class TurnResult:
    status: str  # done | error | interrupted | timeout
    text: str = ""
    session_id: str = ""
    model: str = ""
    usage: dict = field(default_factory=dict)
    error: str = ""
    limits: dict = field(default_factory=dict)
    estimated: bool = False


def summarize(obj, limit: int = 120) -> str:
    if isinstance(obj, dict):
        for k in ("command", "file_path", "path", "pattern", "query", "url", "description"):
            if obj.get(k):
                return str(obj[k])[:limit]
        return json.dumps(obj, ensure_ascii=False)[:limit]
    return str(obj)[:limit]


def child_env(keep_keys: bool = False, extra: dict | None = None) -> dict:
    """API-key variables are removed so the backend uses the user's own plan login, not API billing.

    keep_keys: for CLIs that only authenticate with a provider key in the environment (Aider, Goose, ...). Jade
    does not read the key, it only lets the environment pass through; JADE_API_KEY is still removed.
    extra: variables set for this run only (an account's config dir, a custom CLI's env).
    """
    env = {k: v for k, v in os.environ.items() if (k != "JADE_API_KEY" if keep_keys else not _KEYLIKE_ENV.search(k))}
    env["NO_COLOR"] = "1"
    if extra:
        env.update({str(k): str(v) for k, v in extra.items()})
    return env


def kill_tree(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True, stdin=subprocess.DEVNULL, timeout=10)
        else:
            proc.terminate()
            try:
                proc.wait(3)
            except subprocess.TimeoutExpired:
                proc.kill()
    except (OSError, subprocess.TimeoutExpired):
        proc.kill()
    try:
        proc.wait(5)
    except subprocess.TimeoutExpired:
        pass


class Backend:
    name = "base"
    label = "BACKEND"
    login_cmd = ""
    bin_names: tuple = ()
    exec_prefix: list | None = None  # ["docker", "exec", "-i", "-w", "/workspace", "<container>"]: run the CLI inside a project environment (envs_engine.py)
    known_paths: tuple = ()
    supported = True
    keep_keys = False  # True: the CLI authenticates through a provider key in the environment, do not strip it
    account_env = ""  # name of the env var that points the CLI at another config dir (CLAUDE_CONFIG_DIR, CODEX_HOME, ...)
    account_dir = ""  # the config dir of the account chosen for this session ("" = the CLI's default login)

    def __init__(self, path: str = "", model: str = "", access: str = "read", root: Path | None = None, timeout: int = 900):
        self.path = path
        self.model = model
        self.access = access if access in ACCESS else "read"
        self.root = Path(root) if root else Path.cwd()
        self.timeout = timeout

    # -- discovery ------------------------------------------------------
    def locate(self) -> list[str] | None:
        cands = [self.path, os.environ.get(f"JADE_{self.name.upper()}_BIN", "")]
        for c in cands:
            if c:
                return self._cmd(c) if Path(c).is_file() or shutil.which(c) else None
        for n in self.bin_names:
            w = shutil.which(n)
            if w:
                return self._cmd(w)
        for p in self.known_paths:
            p = os.path.expandvars(os.path.expanduser(p))
            if Path(p).is_file():
                return self._cmd(p)
        return None

    @staticmethod
    def _cmd(p: str) -> list[str]:
        return [sys.executable, p] if p.lower().endswith(".py") else [p]

    probe_timeout = 20.0

    def run_cwd(self) -> str:
        return str(self.root)

    def run_env(self) -> dict:
        extra = {self.account_env: self.account_dir} if self.account_env and self.account_dir else {}
        return child_env(self.keep_keys, extra)

    def _probe(self, args: list[str], timeout: float | None = None) -> tuple[int, str]:
        timeout = timeout or self.probe_timeout
        cmd = self.locate()
        if not cmd:
            return 127, ""
        try:
            p = subprocess.run([*cmd, *args], capture_output=True, text=True, timeout=timeout, encoding="utf-8",
                               errors="replace", stdin=subprocess.DEVNULL, env=self.run_env(), cwd=str(self.root))
            return p.returncode, redact((p.stdout or "") + (p.stderr or ""))
        except subprocess.TimeoutExpired:
            return 124, ""
        except OSError:
            return 1, ""

    def version(self) -> str:
        code, out = self._probe(["--version"])
        return out.strip().splitlines()[0][:60] if code == 0 and out.strip() else ""

    def login_state(self) -> tuple[bool | None, str]:  # pragma: no cover - overridden
        return None, "cannot check"

    # -- running --------------------------------------------------------
    def build(self, prompt: str, system: str, session_id: str) -> tuple[list[str], str]:  # pragma: no cover
        raise NotImplementedError

    def parse(self, obj: dict, t: Turn) -> None:  # pragma: no cover
        raise NotImplementedError

    def feed(self, line: str, t: Turn) -> None:
        """One stdout line. The default reads JSON-lines events; plain-text backends override it."""
        if not line.startswith("{"):
            return
        try:
            obj = json.loads(line)
        except ValueError:
            return
        if isinstance(obj, dict):
            self.parse(obj, t)

    def finish(self, t: Turn) -> None:
        """Called once after stdout ended (a backend that prints one JSON blob parses it here)."""

    def cleanup(self) -> None:
        """Called when the run ends (remove a temp file `build` wrote)."""

    _proc = None
    _cancelled = False
    raw_lines = False  # True: feed() gets the line with its indentation (plain text), not stripped

    def cancel(self) -> None:
        """Kill the running backend process tree (called from another thread)."""
        self._cancelled = True
        if self._proc is not None:
            kill_tree(self._proc)

    def run(self, prompt: str, system: str, session_id: str, sink) -> TurnResult:
        cmd = self.locate()
        if not cmd:
            return TurnResult("error", error=f"{self.label} not found; install it and run: {self.login_cmd}")
        try:
            args, stdin_text = self.build(prompt, system, session_id)
            cwd = self.run_cwd()
        except ValueError as e:
            self.cleanup()
            return TurnResult("error", error=str(e))
        t = Turn(sink=sink, session_id=session_id)
        self._cancelled = False
        try:
            argv = [*self.exec_prefix, self.bin_names[0], *args] if self.exec_prefix and self.bin_names else [*cmd, *args]
            proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                    cwd=cwd, env=self.run_env(), encoding="utf-8", errors="replace", bufsize=1)
        except OSError as e:
            self.cleanup()
            return TurnResult("error", error=f"could not start {self.label}: {redact(str(e))}")
        self._proc = proc
        err_buf: list[str] = []

        def drain():
            try:
                for ln in proc.stderr:
                    err_buf.append(ln)
                    del err_buf[:-40]
            except (ValueError, OSError):
                pass

        threading.Thread(target=drain, daemon=True).start()
        timed_out = threading.Event()

        def expire():
            timed_out.set()
            kill_tree(proc)

        timer = threading.Timer(self.timeout, expire)
        timer.daemon = True
        timer.start()
        try:
            try:
                if stdin_text:
                    proc.stdin.write(stdin_text)
                proc.stdin.close()
            except OSError:
                pass
            for line in proc.stdout:
                self.feed(line.rstrip("\r\n") if self.raw_lines else line.strip(), t)
            proc.wait()
            self.finish(t)
        except KeyboardInterrupt:
            kill_tree(proc)
            return TurnResult("interrupted", t.text, t.session_id, t.model, t.usage, "interrupted by user", t.limits, t.estimated)
        finally:
            timer.cancel()
            self.cleanup()
            kill_tree(proc)
            for pipe in (proc.stdout, proc.stderr, proc.stdin):
                try:
                    pipe.close()
                except (OSError, ValueError):
                    pass
        if self._cancelled:
            return TurnResult("interrupted", t.text, t.session_id, t.model, t.usage, "cancelled by user", t.limits, t.estimated)
        if timed_out.is_set():
            return TurnResult("timeout", t.text, t.session_id, t.model, t.usage, f"{self.label} timed out after {self.timeout}s", t.limits, t.estimated)
        err = t.error
        if not err and proc.returncode not in (0, None):
            tail = redact("".join(err_buf)).strip().splitlines()
            err = f"{self.label} exited with code {proc.returncode}" + (": " + tail[-1][:200] if tail else "")
        status = "error" if err else "done"
        return TurnResult(status, t.text, t.session_id, t.model, t.usage, err, t.limits, t.estimated)
