"""Parallel sub-agents: the JADE-SPAWN marker, a concurrent runner and the follow-up turn.

Single mode: the main agent does everything and a JADE-SPAWN line is stripped and ignored.
Parallel mode: the main agent may end a turn with one `JADE-SPAWN: [...]` line. Each entry runs as its own
agent (own backend instance, same AI and model) at the same time, read-only unless `write` is true. A write
agent gets its own git worktree. Then the main agent gets one follow-up turn with the results.
Events (via `emit`): agents_plan, agent_start, agent_text, agent_tool, agent_done, agents_done.
"""
from __future__ import annotations

import copy
import json
import re
import subprocess
import threading
import time
import uuid
from pathlib import Path

from . import backends as backmod
from . import config as cfgmod
from . import skills as skills_mod
from . import tools as toolmod
from .agent import Agent, Budget, Result
from . import models as modelsmod
from .bridge import BridgeSession, compact_system
from .safety import redact

MODES = ("single", "parallel")
DEFAULT_MAX = 3
MAX_AGENTS = (2, 4)
ID_RE = re.compile(r"^a[0-9]{1,3}$")
SPAWN_RE = re.compile(r"^\s*JADE-SPAWN:\s*(.*)$")
MAX_TASK, MAX_LABEL, MAX_RESULT = 8000, 60, 4000
GIT_TIMEOUT = 60

ADDENDUM = ("When the task splits into 2 to {max} independent parts, print exactly one line\n"
            '`JADE-SPAWN: [{{"label": "short name", "task": "full self-contained instructions", "write": false}}]`\n'
            "and end your turn. Use write: true only for parts that edit files. Otherwise answer normally.")

SUB_HEADER = ("You are a sub-agent of Jade working on ONE part of a larger task. Do only this part, work independently, "
              "and finish with a short, self-contained answer (what you found or did, and file paths). "
              "Never print a JADE-SPAWN line.\n\nYour part ({label}):\n")

FOLLOWUP_TAIL = ("Check these results against each other and against the original request, fix or flag any gap, "
                 "then write the final answer for the user. Do not print a JADE-SPAWN line again.")


# -- settings ------------------------------------------------------------
def validate_settings(mode, max_agents) -> tuple[str, int]:
    if mode not in MODES:
        raise ValueError("mode must be single or parallel")
    if isinstance(max_agents, bool) or not isinstance(max_agents, int) or not MAX_AGENTS[0] <= max_agents <= MAX_AGENTS[1]:
        raise ValueError("max must be an integer from 2 to 4")
    return mode, max_agents


def apply_mode(rt) -> None:
    """Add (parallel) or remove (single) the JADE-SPAWN addendum on the main agent's system prompt."""
    ag = getattr(rt, "agent", None)
    if ag is None:
        return
    if not hasattr(ag, "_base_system"):
        ag._base_system = ag.system
    base = ag._base_system
    if getattr(rt, "agents_mode", "single") != "parallel":
        ag.system = base
        return
    add = ADDENDUM.format(max=rt.agents_max)
    ag.system = base + "\n\n" + add if isinstance(base, str) else [*base, {"text": add, "cache": False}]


# -- marker --------------------------------------------------------------
def tap_console(console) -> None:
    """Make `console.write` swallow JADE-SPAWN lines and keep their payload in `console.spawn_lines`."""
    if getattr(console, "spawn_lines", None) is not None:
        return
    console.spawn_lines = []
    orig = console.write

    def write(text="", end="\n"):
        m = SPAWN_RE.match(text) if isinstance(text, str) else None
        if m:
            console.spawn_lines.append(m.group(1))
            return
        orig(text, end)

    console.write = write


def strip_spawn(text: str) -> str:
    return "\n".join(ln for ln in (text or "").split("\n") if not SPAWN_RE.match(ln))


def parse_spawn(payload: str, max_agents: int) -> tuple[list[dict], str]:
    """Return (agents, warning). Invalid JSON or no valid entry gives ([], reason)."""
    try:
        data = json.loads(payload)
    except ValueError:
        return [], "JADE-SPAWN ignored: not valid JSON"
    if not isinstance(data, list):
        return [], "JADE-SPAWN ignored: expected a JSON list"
    out = []
    for item in data:
        if not isinstance(item, dict) or not isinstance(item.get("task"), str) or not item["task"].strip():
            continue
        label = item.get("label")
        label = label.strip() if isinstance(label, str) and label.strip() else f"Agent {len(out) + 1}"
        out.append({"label": label[:MAX_LABEL], "task": item["task"].strip()[:MAX_TASK], "write": item.get("write") is True})
    if not out:
        return [], "JADE-SPAWN ignored: no entry with a task"
    return out[:max_agents], ""


# -- git -----------------------------------------------------------------
def _git(args: list[str], cwd: Path) -> tuple[int, str]:
    try:
        p = subprocess.run(["git", *args], cwd=str(cwd), capture_output=True, text=True, encoding="utf-8", errors="replace",
                           stdin=subprocess.DEVNULL, timeout=GIT_TIMEOUT)
        return p.returncode, (p.stdout or "") + (p.stderr or "")
    except (OSError, subprocess.TimeoutExpired) as e:
        return 1, f"{type(e).__name__}: {e}"


def make_worktree(root: Path, dest: Path) -> tuple[Path | None, str]:
    """`git worktree add --detach dest HEAD`. Returns (workdir inside the worktree, error)."""
    code, out = _git(["rev-parse", "--show-toplevel"], root)
    if code != 0:
        return None, "no git repository"
    top = Path(out.strip()).resolve()
    if _git(["rev-parse", "--verify", "HEAD"], top)[0] != 0:
        return None, "git repository has no commit yet"
    dest.parent.mkdir(parents=True, exist_ok=True)
    code, out = _git(["worktree", "add", "--detach", str(dest), "HEAD"], top)
    if code != 0:
        return None, "git worktree failed" + (": " + out.strip().splitlines()[-1][:160] if out.strip() else "")
    try:
        rel = root.resolve().relative_to(top)
    except ValueError:
        rel = Path(".")
    return dest / rel, ""


def changed_files(worktree: Path) -> list[str]:
    code, out = _git(["-c", "core.quotepath=off", "status", "--porcelain", "-uall", "-z"], worktree)
    if code != 0:
        return []
    files, parts, i = [], out.split("\0"), 0
    while i < len(parts):
        e = parts[i]
        i += 1
        if len(e) > 3:
            files.append(e[3:])
            if e[0] in "RC":
                i += 1  # skip the original name of a rename or copy
    return files


# -- console for one sub-agent ---------------------------------------------
class AgentConsole:
    """ui.Console surface for a sub-agent: output becomes agent_* events."""

    plain = True
    anim = False
    width = 100

    def __init__(self, emit, agent_id: str):
        self.emit, self.agent_id = emit, agent_id
        self.notes: list[str] = []

    def c(self, color, text, bold=False):
        return text

    def write(self, text="", end="\n"):
        if text and text.strip():
            self.emit({"event": "agent_text", "agent_id": self.agent_id, "text": text + "\n"})

    def status(self, kind, text):
        if kind in ("warn", "err"):
            self.notes.append(text)

    def tool_call(self, name, detail=""):
        self.emit({"event": "agent_tool", "agent_id": self.agent_id, "name": name, "detail": detail})

    def diff(self, old, new, name):
        self.tool_call("diff", name)

    def phase_tracker(self, current):
        return ""

    def hud(self, state):
        pass

    def panel(self, *a, **k):
        pass

    table = rule = banner = boot = critique_panel = verdict_table = panel


class _Run:
    def __init__(self, n: int, spec: dict):
        self.id = f"a{n}"
        self.label, self.task, self.write = spec["label"], spec["task"], spec["write"]
        # compare: its own AI and model, and the whole task as written
        self.backend, self.model, self.raw = spec.get("backend"), spec.get("model") or "", bool(spec.get("raw"))
        self.agent = None
        self.cancelled = False
        self.done = threading.Event()


class Parallel:
    """Runs one plan. `emit(event)` gets every event; `ask(prompt, agent_id)` answers approvals."""

    def __init__(self, rt, emit, ask, compare: bool = False):
        self.rt, self.emit, self.ask, self.compare = rt, emit, ask, compare
        self.runs: dict[str, _Run] = {}
        self.cancelled = False
        self.lock = threading.Lock()
        # Settings > Models: at most this many agents run at once (the rest wait their turn)
        self.slots = threading.Semaphore(modelsmod.max_parallel(rt, compare))

    # -- control --------------------------------------------------------
    def cancel_all(self) -> None:
        self.cancelled = True
        for r in list(self.runs.values()):
            self._stop(r)

    def cancel_one(self, agent_id: str) -> None:
        r = self.runs.get(agent_id)
        if r is None or r.done.is_set():
            raise ValueError("no such running agent")
        self._stop(r)

    @staticmethod
    def _stop(r: _Run) -> None:
        r.cancelled = True
        if r.agent is not None:
            r.agent.cancel()

    # -- run ------------------------------------------------------------
    def run(self, specs: list[dict]) -> list[dict]:
        runs = [_Run(n, s) for n, s in enumerate(specs, 1)]
        self.runs = {r.id: r for r in runs}
        self.emit({"event": "agents_plan", **({"compare": True} if self.compare else {}),
                   "agents": [{"agent_id": r.id, "label": r.label, "task": r.task, "write": r.write,
                               **({"backend": r.backend, "model": r.model} if r.backend else {})} for r in runs]})
        results: dict[str, dict] = {}

        def work(r):
            try:
                with self.slots:
                    results[r.id] = self._one(r)
            finally:
                r.done.set()

        threads = [threading.Thread(target=work, args=(r,), daemon=True) for r in runs]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        out = [results[r.id] for r in runs if r.id in results]
        ok = sum(1 for x in out if x["status"] == "done")
        self.emit({"event": "agents_done", "count": len(out), "ok": ok, "failed": len(out) - ok})
        return out

    def _access(self, r: _Run) -> str:
        rt = self.rt
        session = "yolo" if rt.yolo else ("edit" if rt.sess.auto else "read")
        if self.compare and session == "yolo":
            session = "edit"  # compared runs always keep their approvals
        return session if r.write and session != "read" and not rt.sess.readonly else "read"

    def _one(self, r: _Run) -> dict:
        rt, t0 = self.rt, time.monotonic()
        detail, files, workdir, started = "", [], rt.root, False
        console = AgentConsole(self.emit, r.id)
        try:
            access = self._access(r)
            readonly = access == "read"
            if r.write and readonly and rt.sess.readonly:
                detail = "session is read-only; ran read-only"
            elif r.write and readonly:
                detail = "session access is read; ran read-only"
            wt = None
            if r.write and not readonly:
                key = getattr(rt, "agents_key", None) or uuid.uuid4().hex[:8]
                rt.agents_key = key
                dest = cfgmod.config_dir() / "worktrees" / key / r.id
                wd, err = make_worktree(rt.root, dest)
                if wd is None:
                    readonly, access = True, "read"
                    detail = f"{err}; ran read-only"
                else:
                    workdir, wt = wd, dest
            self.emit({"event": "agent_start", "agent_id": r.id, "label": r.label, "workdir": str(workdir)})
            started = True
            sess = toolmod.Session(workdir, rt.cfg, console, rt.memory, lambda p, a=r.id: self.ask(p, a),
                                   auto=access in ("edit", "yolo"), readonly=readonly)
            r.agent = self._make_agent(sess, workdir, access, r)
            if r.cancelled:
                res = Result("interrupted", detail="cancelled by user")
            else:
                # A cancel can land after the check above but before the backend process exists, and a run resets the
                # backend's own cancel flag when it starts. Keep re-sending the cancel until the run returns.
                finished = threading.Event()

                def watch(agent=r.agent):
                    while not finished.wait(0.1):
                        if r.cancelled:
                            try:
                                agent.cancel()
                            except Exception:  # a stop must never break the agent thread
                                pass

                threading.Thread(target=watch, daemon=True).start()
                try:
                    res = r.agent.run(r.task if r.raw else SUB_HEADER.format(label=r.label) + r.task)
                finally:
                    finished.set()
            status = "interrupted" if r.cancelled or res.status == "interrupted" else ("done" if res.status == "done" else "error")
            if status == "error" or (status == "interrupted" and res.detail):
                detail = "; ".join(x for x in (detail, res.detail or "; ".join(console.notes[-2:])) if x)
            text = redact(strip_spawn(res.text))[:MAX_RESULT]
            if wt is not None:
                files = changed_files(wt)
        except Exception as e:  # one agent failing must not stop the others
            status, text, detail = "error", "", f"{type(e).__name__}: {redact(str(e))}"[:300]
            if not started:
                self.emit({"event": "agent_start", "agent_id": r.id, "label": r.label, "workdir": str(workdir)})
        res_ev = {"event": "agent_done", "agent_id": r.id, "status": status, "text": text, "detail": redact(detail)[:300],
                  "elapsed_ms": int((time.monotonic() - t0) * 1000), "changed_files": files}
        self.emit(res_ev)
        return {**res_ev, "label": r.label, "write": r.write, "worktree": str(workdir) if files or (r.write and workdir != rt.root) else ""}

    def _make_agent(self, sess, workdir: Path, access: str, r: _Run | None = None):
        rt = self.rt
        role = "compare" if self.compare else "subagents"
        budget = Budget(*modelsmod.role_budget(rt, role, rt.budget.max_tokens, rt.budget.max_cost))
        own = r.backend if r and r.backend else None
        name = own or rt.backend_name
        routed = None if own else modelsmod.route_provider(rt, role, None)  # a route with its own API provider beats the bridge CLI
        if name != "api" and (own or rt.bridge) and routed is None:
            b = backmod.make(name, rt.cfg, workdir, access, getattr(rt, "account", None))
            b.model = r.model if own else rt.bridge.model
            return BridgeSession(b, sess, compact_system(workdir, ""), budget, hud=None, yolo=access == "yolo")
        provider = routed or rt.provider
        if provider is None:
            raise ValueError("no API key for the api backend")
        if own and r.model:
            provider = copy.copy(provider)
            provider.model = r.model
        elif routed is None:  # the route for this role (provider, model); falls back to the session's model
            provider = modelsmod.route_provider(rt, role, provider)
        system = skills_mod.build_system(workdir, f"## Session\nProject: {workdir.name}\nSub-agent: yes")
        return Agent(provider, sess, system, budget, int(rt.cfg.get("max_iterations", 25)), hud=None)


def followup_prompt(results: list[dict]) -> str:
    parts = ["Sub-agent results:"]
    for x in results:
        parts.append(f"\n## {x['label']} ({x['agent_id']}) - {x['status']}")
        if x.get("detail"):
            parts.append(f"Note: {x['detail']}")
        parts.append(x.get("text") or "(no text)")
        if x.get("changed_files"):
            parts.append("Changed files: " + ", ".join(x["changed_files"]))
        if x.get("worktree"):
            parts.append("Worktree: " + x["worktree"])
    parts.append("\n" + FOLLOWUP_TAIL)
    return "\n".join(parts)


def run_turn(rt, task: str, emit, ask, on_par=None) -> Result:
    """One user turn: the main run, then (parallel mode, valid marker) the sub-agents and the synthesis turn."""
    con = rt.console
    from . import recall

    task = recall.maybe_inject(rt, task)  # first turn only, when "Recall past sessions" is on
    tap_console(con)
    con.spawn_lines.clear()
    res = rt.agent.run(task)
    lines, con.spawn_lines[:] = list(con.spawn_lines), []
    res = Result(res.status, strip_spawn(res.text), res.detail)
    if res.status != "done" or not lines or getattr(rt, "agents_mode", "single") != "parallel":
        return res
    specs, warn = parse_spawn(lines[-1], rt.agents_max)
    if warn:
        con.status("warn", warn)
        return res
    par = Parallel(rt, emit, ask)
    if on_par:
        on_par(par)
    try:
        results = par.run(specs)
    finally:
        if on_par:
            on_par(None)
    if par.cancelled:
        return Result("interrupted", res.text, "cancelled by user")
    res2 = rt.agent.run(followup_prompt(results))
    con.spawn_lines.clear()
    return Result(res2.status, strip_spawn(res2.text), res2.detail)


def terminal_emit(console):
    """Progress lines for the interactive CLI."""
    lock = threading.Lock()

    def emit(ev: dict) -> None:
        k = ev.get("event")
        if k == "agents_plan":
            msg = "agents: " + ", ".join(f"{a['agent_id']} {a['label']}{' (write)' if a['write'] else ''}" for a in ev["agents"])
        elif k == "agent_start":
            msg = f"{ev['agent_id']} started: {ev['label']}"
        elif k == "agent_done":
            msg = f"{ev['agent_id']} {ev['status']} in {ev['elapsed_ms'] / 1000:.1f}s" + (f" ({len(ev['changed_files'])} files changed)" if ev["changed_files"] else "")
            if ev.get("detail"):
                msg += f": {ev['detail']}"
        elif k == "agents_done":
            msg = f"agents done: {ev['ok']}/{ev['count']} ok"
        else:
            return
        with lock:
            console.status("info", msg)

    return emit
