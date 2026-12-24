"""Nano bots: tiny single-purpose helpers that run small tasks on any AI Jade can drive.

A nano bot is a name, an element (its icon), a short instruction, and the AI to use: one of the bridge CLIs (Claude Code, Codex, Kiro,
Gemini, Copilot, ... or the Custom CLI), an optional model and an optional saved account. Jade runs the bot through the same
backend plumbing as a chat (`backends.make`): the user's own login, an argument list, no token is read, no new runner.

Storage: <config>/nano.json = {"bots": [...], "tasks": [...], "seeded": bool, "max_parallel": 1..4}. Written atomically. Several
processes (the desktop engine and `jade nano run`) may share it: a task is written by the process that owns it, and a queued or
running task whose owner stopped (no heartbeat for STALE_SECS) is shown as failed ("interrupted").

Runner: NanoRunner keeps a queue and starts at most `max_parallel` tasks at once, each on its own thread. A task goes
queued -> running -> done | failed | cancelled. Cancel kills the backend's process tree. Retry makes a new task from an old one.
Edit-access bots work in the project folder itself (no worktree): keep the cap low when two bots may touch the same files.
"""
from __future__ import annotations

import json
import re
import threading
import time
import uuid
from pathlib import Path

from . import backends as backmod
from . import config as cfgmod
from .safety import redact

ELEMENTS = ("spark", "flame", "wave", "leaf", "stone", "wind", "bolt", "moon")
ACCESS = ("read", "edit")  # yolo is never offered to a bot
SOURCES = ("quick", "chat", "ticket", "cli")
STATUSES = ("queued", "running", "done", "failed", "cancelled")
TERMINAL = ("done", "failed", "cancelled")
MAX_BOTS, MAX_TASKS = 24, 100
MAX_PROMPT, MAX_OUTPUT, MAX_INSTRUCTION = 20_000, 20_000, 2_000
DEFAULT_PARALLEL = 2
STALE_SECS = 90
BEAT_SECS = 20
NAME_RE = re.compile(r"^[^\x00-\x1f]{1,40}$")
MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._:/@+-]{0,99}$")
ACCOUNT_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$")
ID_RE = re.compile(r"^[a-z][a-z0-9-]{1,40}$")

# Starter presets. `backend: ""` means "the AI Jade would pick by default" and is resolved when a task starts.
PRESETS = [
    {"id": "fixer", "name": "Fixer", "element": "flame", "access": "edit",
     "instruction": "Fix the one bug described in the task. Find the root cause, change the fewest lines, and say what you changed and why."},
    {"id": "test-writer", "name": "Test writer", "element": "leaf", "access": "edit",
     "instruction": "Write focused tests for the code named in the task, in the style of the tests already in this project. Run them and report the result."},
    {"id": "docs", "name": "Docs", "element": "wave", "access": "edit",
     "instruction": "Write or update the documentation the task asks for: short, accurate, with one runnable example. Do not change code."},
    {"id": "reviewer", "name": "Reviewer", "element": "stone", "access": "read",
     "instruction": "Review the change or file named in the task. List real problems first (bugs, security, missing tests), each with file and line. Do not edit files."},
    {"id": "translator", "name": "Translator", "element": "wind", "access": "read",
     "instruction": "Translate the text in the task to the language it asks for. Keep names, code and formatting. Reply with the translation only."},
]


class NanoError(ValueError):
    pass


# -- storage -----------------------------------------------------------------------------------------------------------
_file_lock = threading.RLock()


def store_path() -> Path:
    return cfgmod.config_dir() / "nano.json"


def _read() -> dict:
    try:
        d = json.loads(store_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        d = {}
    return d if isinstance(d, dict) else {}


def _write(d: dict) -> None:
    p = store_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
    tmp.replace(p)


def _text(v, name: str, lo: int, hi: int, allow_nl: bool = False) -> str:
    if not isinstance(v, str):
        raise NanoError(f"{name} must be text")
    s = v.strip()
    if not lo <= len(s) <= hi:
        raise NanoError(f"{name} must be {lo} to {hi} characters" if lo else f"{name} is at most {hi} characters")
    if "\x00" in s or (not allow_nl and re.search(r"[\x00-\x1f]", s)):
        raise NanoError(f"{name} has control characters")
    return s


def clean_bot(raw, existing_ids=()) -> dict:
    """A validated bot. A bot without an id gets a new one."""
    if not isinstance(raw, dict):
        raise NanoError("bot must be an object")
    name = _text(raw.get("name"), "name", 1, 40)
    element = raw.get("element", "spark")
    if element not in ELEMENTS:
        raise NanoError("element must be one of " + ", ".join(ELEMENTS))
    instruction = _text(raw.get("instruction", ""), "instruction", 0, MAX_INSTRUCTION, allow_nl=True)
    backend = raw.get("backend") or ""
    if backend and backend not in backmod.BRIDGES:
        raise NanoError("backend must be empty (the default AI) or one of " + ", ".join(backmod.BRIDGES))
    model = raw.get("model") or ""
    if not isinstance(model, str) or (model.strip() and not MODEL_RE.match(model.strip())):
        raise NanoError("model must be a short model name")
    model = model.strip()
    account = raw.get("account") or ""
    if account and (not isinstance(account, str) or not ACCOUNT_RE.match(account)):
        raise NanoError("account must be a saved account name")
    access = raw.get("access", "read")
    if access not in ACCESS:
        raise NanoError("access must be read or edit")
    bid = raw.get("id")
    if bid is None or bid == "":
        bid = "bot-" + uuid.uuid4().hex[:8]
    elif not isinstance(bid, str) or not ID_RE.match(bid):
        raise NanoError("id has a bad format")
    return {"id": bid, "name": name, "element": element, "instruction": instruction, "backend": backend, "model": model,
            "account": account, "access": access, "preset": bool(raw.get("preset")) and any(p["id"] == bid for p in PRESETS)}


def _preset_bot(p: dict) -> dict:
    return clean_bot({**p, "backend": "", "model": "", "account": "", "preset": True})


def load_bots(data: dict | None = None) -> list[dict]:
    d = _read() if data is None else data
    out = []
    for b in d.get("bots") if isinstance(d.get("bots"), list) else []:
        try:
            out.append(clean_bot(b))
        except NanoError:
            continue
    return out


def seed(data: dict) -> dict:
    """First use: the starter presets. They are ordinary bots afterwards (edit or delete them)."""
    if not data.get("seeded"):
        have = {b["id"] for b in load_bots(data)}
        data["bots"] = [*load_bots(data), *[_preset_bot(p) for p in PRESETS if p["id"] not in have]]
        data["seeded"] = True
    return data


def max_parallel(data: dict | None = None) -> int:
    v = (_read() if data is None else data).get("max_parallel", DEFAULT_PARALLEL)
    return v if isinstance(v, int) and not isinstance(v, bool) and 1 <= v <= 4 else DEFAULT_PARALLEL


def list_bots() -> list[dict]:
    with _file_lock:
        d = _read()
        if not d.get("seeded"):
            d = seed(d)
            _write(d)
        return load_bots(d)


def save_bot(raw) -> list[dict]:
    with _file_lock:
        d = seed(_read())
        bots = load_bots(d)
        bot = clean_bot(raw)
        if raw.get("id") and not any(b["id"] == bot["id"] for b in bots):
            raise NanoError("no such bot")
        if any(b["id"] != bot["id"] and b["name"].lower() == bot["name"].lower() for b in bots):
            raise NanoError("a bot with that name exists")
        if bot["id"] not in {b["id"] for b in bots} and len(bots) >= MAX_BOTS:
            raise NanoError(f"up to {MAX_BOTS} bots")
        bots = [bot if b["id"] == bot["id"] else b for b in bots] if any(b["id"] == bot["id"] for b in bots) else [*bots, bot]
        d["bots"] = bots
        _write(d)
        return bots


def delete_bot(bot_id) -> list[dict]:
    with _file_lock:
        d = seed(_read())
        bots = load_bots(d)
        if not any(b["id"] == bot_id for b in bots):
            raise NanoError("no such bot")
        d["bots"] = [b for b in bots if b["id"] != bot_id]
        _write(d)
        return d["bots"]


def restore_presets() -> list[dict]:
    """Add back the starter presets that are missing (the ones that exist are left as the user edited them)."""
    with _file_lock:
        d = _read()
        d["seeded"] = False
        d = seed(d)
        _write(d)
        return load_bots(d)


def set_parallel(n) -> int:
    if isinstance(n, bool) or not isinstance(n, int) or not 1 <= n <= 4:
        raise NanoError("max_parallel is 1 to 4")
    with _file_lock:
        d = seed(_read())
        d["max_parallel"] = n
        _write(d)
    return n


# -- tasks -------------------------------------------------------------------------------------------------------------
def _public(t: dict) -> dict:
    return {k: v for k, v in t.items() if k != "owner"}


def _upsert(task: dict) -> None:
    with _file_lock:
        d = _read()
        tasks = [t for t in d.get("tasks", []) if isinstance(t, dict) and t.get("id") != task["id"]]
        tasks.append(task)
        d["tasks"] = tasks[-MAX_TASKS:]
        _write(d)


def read_tasks(now: float | None = None, live_owner: str = "") -> list[dict]:
    """Saved tasks, newest first. A queued or running task of a stopped process is shown as failed."""
    now = time.time() if now is None else now
    out = []
    for t in _read().get("tasks", []):
        if not isinstance(t, dict) or t.get("status") not in STATUSES or not isinstance(t.get("id"), str):
            continue
        t = dict(t)
        if t["status"] in ("queued", "running") and t.get("owner") != live_owner and now - float(t.get("updated") or 0) > STALE_SECS:
            t.update(status="failed", error="interrupted: the app that ran this task stopped", finished=float(t.get("updated") or now))
        out.append(t)
    return sorted(out, key=lambda t: -float(t.get("created") or 0))


def clear_finished() -> int:
    with _file_lock:
        d = _read()
        keep = [t for t in d.get("tasks", []) if isinstance(t, dict) and t.get("status") not in TERMINAL]
        n = len(d.get("tasks", [])) - len(keep)
        d["tasks"] = keep
        _write(d)
        return n


# -- running one task --------------------------------------------------------------------------------------------------
SYSTEM = ("You are a nano bot inside Jade: a small helper with one job. Do only the task you are given, keep it small, "
          "and finish with a short plain answer: what you did and the result. Do not ask questions; state assumptions.\n\nYour job: ")


class _Sink:
    def __init__(self):
        self.parts: list[str] = []

    def text(self, chunk):
        self.parts.append(chunk)

    def tool(self, name, detail):
        pass

    def break_line(self):
        pass


def resolve_backend(bot: dict, cfg: dict, root: Path) -> str:
    name = bot.get("backend") or ""
    if name:
        return name
    want = cfg.get("backend")
    if want in backmod.BRIDGES:
        return want
    picked = backmod.choose_default(backmod.detect(cfg, root))
    if picked not in backmod.BRIDGES:
        raise NanoError("no AI CLI is installed. Install one and log in, or pick an AI for this bot")
    return picked


class Handle:
    """What the runner needs to cancel a running backend."""

    def __init__(self):
        self.backend = None
        self.cancelled = False

    def cancel(self):
        self.cancelled = True
        if self.backend is not None:
            self.backend.cancel()


def execute(task: dict, bot: dict, handle: Handle) -> dict:
    """Run one task on the bot's AI. Returns {status, text, error, usage, backend, model}. Tests replace this function."""
    root = Path(task["root"])
    if not root.is_dir():
        raise NanoError("the project folder does not exist")
    cfg = cfgmod.load()
    name = resolve_backend(bot, cfg, root)
    account = bot.get("account") or None
    b = backmod.make(name, cfg, root, bot.get("access", "read"), account)
    if bot.get("model"):
        b.model = bot["model"]
    handle.backend = b
    if handle.cancelled:
        return {"status": "cancelled", "text": "", "error": "cancelled", "usage": {}, "backend": name, "model": b.model or ""}
    sink = _Sink()
    res = b.run(task["prompt"], SYSTEM + (bot.get("instruction") or bot["name"]), "", sink)
    status = "cancelled" if handle.cancelled or res.status == "interrupted" else ("done" if res.status == "done" else "failed")
    return {"status": status, "text": res.text or "".join(sink.parts), "error": "" if status == "done" else (res.error or res.status),
            "usage": dict(res.usage or {}), "estimated": bool(res.estimated), "backend": name, "model": res.model or b.model or ""}


class NanoRunner:
    """The queue. `emit(event_dict)` is told about every task change. `executor(task, bot, handle)` is replaceable for tests."""

    def __init__(self, emit=None, executor=None):
        self.emit = emit or (lambda ev: None)
        self.executor = executor or execute
        self.owner = uuid.uuid4().hex[:10]
        self.lock = threading.RLock()
        self.tasks: dict[str, dict] = {}  # this process's tasks (queued, running and finished ones)
        self.bots: dict[str, dict] = {}  # bot snapshot per task id
        self.handles: dict[str, Handle] = {}
        self.threads: dict[str, threading.Thread] = {}
        self.beat: threading.Thread | None = None
        self.stopping = False

    # -- views --
    def view(self) -> list[dict]:
        saved = {t["id"]: t for t in read_tasks(live_owner=self.owner)}
        with self.lock:
            for tid, t in self.tasks.items():
                saved[tid] = dict(t)
        return [_public(t) for t in sorted(saved.values(), key=lambda t: -float(t.get("created") or 0))]

    def get(self, task_id: str) -> dict:
        with self.lock:
            if task_id in self.tasks:
                return self.tasks[task_id]
        for t in read_tasks(live_owner=self.owner):
            if t["id"] == task_id:
                return t
        raise NanoError("no such task")

    # -- changes --
    def _touch(self, t: dict) -> None:
        t["updated"] = time.time()
        _upsert(t)
        self.emit({"event": "nano_task", "task": _public(t)})

    def submit(self, bot: dict, prompt, root, source: str = "quick", ref: str = "", retry_of: str = "", attempt: int = 1) -> dict:
        prompt = _text(prompt, "prompt", 1, MAX_PROMPT, allow_nl=True)
        if source not in SOURCES:
            raise NanoError("source must be one of " + ", ".join(SOURCES))
        ref = _text(ref or "", "ref", 0, 80)
        now = time.time()
        t = {"id": "t" + uuid.uuid4().hex[:8], "bot_id": bot["id"], "bot": bot["name"], "element": bot["element"], "backend": bot.get("backend") or "",
             "model": bot.get("model") or "", "access": bot.get("access", "read"), "prompt": prompt, "root": str(root), "source": source, "ref": ref,
             "status": "queued", "created": now, "updated": now, "started": 0, "finished": 0, "output": "", "error": "", "usage": {},
             "attempt": attempt, "retry_of": retry_of, "owner": self.owner}
        with self.lock:
            self.tasks[t["id"]] = t
            self.bots[t["id"]] = dict(bot)
            self._touch(t)
        self.pump()
        return _public(t)

    def pump(self) -> None:
        """Start queued tasks while fewer than the cap are running."""
        with self.lock:
            cap = max_parallel()
            running = sum(1 for t in self.tasks.values() if t["status"] == "running")
            queued = sorted((t for t in self.tasks.values() if t["status"] == "queued"), key=lambda t: t["created"])
            for t in queued[:max(0, cap - running)]:
                t["status"], t["started"] = "running", time.time()
                self.handles[t["id"]] = Handle()
                th = threading.Thread(target=self._work, args=(t["id"],), daemon=True)
                self.threads[t["id"]] = th
                self._touch(t)
                th.start()
            if self.beat is None and any(t["status"] in ("queued", "running") for t in self.tasks.values()):
                self.beat = threading.Thread(target=self._heartbeat, daemon=True)
                self.beat.start()

    def _heartbeat(self) -> None:
        while not self.stopping:
            time.sleep(BEAT_SECS)
            with self.lock:
                live = [t for t in self.tasks.values() if t["status"] in ("queued", "running")]
                if not live:
                    self.beat = None
                    return
                for t in live:
                    t["updated"] = time.time()
                    _upsert(t)

    def _work(self, tid: str) -> None:
        with self.lock:
            t, bot, h = self.tasks[tid], self.bots[tid], self.handles[tid]
        try:
            res = self.executor(dict(t), bot, h)
        except Exception as e:  # a broken bot must never stop the others
            res = {"status": "failed", "text": "", "error": f"{type(e).__name__}: {e}", "usage": {}}
        with self.lock:
            cancelled = h.cancelled or res.get("status") == "cancelled"
            t["status"] = "cancelled" if cancelled else ("done" if res.get("status") == "done" else "failed")
            t["output"] = redact(str(res.get("text") or "")).strip()[-MAX_OUTPUT:]
            t["error"] = redact(str(res.get("error") or ""))[:400] if t["status"] != "done" else ""
            t["usage"] = {k: v for k, v in (res.get("usage") or {}).items() if isinstance(v, (int, float)) and not isinstance(v, bool)}
            t["estimated"] = bool(res.get("estimated"))
            t["backend"], t["model"] = res.get("backend") or t["backend"], res.get("model") or t["model"]
            t["finished"] = time.time()
            self.handles.pop(tid, None)
            self._touch(t)
        self.pump()

    def cancel(self, task_id: str) -> dict:
        with self.lock:
            t = self.tasks.get(task_id)
            if t is None:
                raise NanoError("this task is not running in this app")
            if t["status"] == "queued":
                t.update(status="cancelled", error="cancelled", finished=time.time())
                self._touch(t)
            elif t["status"] == "running":
                self.handles[task_id].cancel()
            else:
                raise NanoError("the task already finished")
            return _public(t)

    def retry(self, task_id: str) -> dict:
        old = self.get(task_id)
        if old["status"] not in TERMINAL:
            raise NanoError("the task has not finished")
        bot = next((b for b in list_bots() if b["id"] == old["bot_id"]), None)
        if bot is None:
            raise NanoError("the bot was deleted")
        return self.submit(bot, old["prompt"], old["root"], old.get("source", "quick"), old.get("ref", ""), old["id"], int(old.get("attempt", 1)) + 1)

    def clear(self) -> int:
        n = clear_finished()
        with self.lock:
            for tid in [k for k, t in self.tasks.items() if t["status"] in TERMINAL]:
                self.tasks.pop(tid)
                self.bots.pop(tid, None)
        return n

    def stop(self) -> None:
        """The engine is closing: cancel what runs so no CLI is left behind."""
        self.stopping = True
        with self.lock:
            for t in self.tasks.values():
                if t["status"] == "queued":
                    t.update(status="cancelled", error="cancelled", finished=time.time())
                    self._touch(t)
            for h in self.handles.values():
                h.cancel()
        for th in list(self.threads.values()):
            th.join(timeout=5)

    def wait(self, task_ids, timeout: float = 3600.0) -> bool:
        end = time.time() + timeout
        while time.time() < end:
            with self.lock:
                if all(self.tasks[i]["status"] in TERMINAL for i in task_ids):
                    return True
            time.sleep(0.1)
        return False
