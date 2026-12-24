"""Command line entry: subcommands, interactive session, slash commands."""
from __future__ import annotations

import argparse
import importlib
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

from . import __version__
from . import config as cfgmod
from . import termux, ux
from .safety import redact
from .ui import PHASES, Console


class _Lazy:
    """A module that is imported on first use, so `jade --version`, `--help`, `commands` and `update` start fast.
    Setting or deleting an attribute goes to the real module, so tests can patch `app.backmod.detect` as before."""

    def __init__(self, name: str):
        object.__setattr__(self, "_name", name)

    def _mod(self):
        return importlib.import_module("." + object.__getattribute__(self, "_name"), __package__)

    def __getattr__(self, attr):
        return getattr(self._mod(), attr)

    def __setattr__(self, attr, value):
        setattr(self._mod(), attr, value)

    def __delattr__(self, attr):
        delattr(self._mod(), attr)


agentmod, backmod, flows, runtime_mod = _Lazy("agents"), _Lazy("backends"), _Lazy("flows"), _Lazy("runtime")
skills_mod, toolmod, learn_mod, modelsmod = _Lazy("skills"), _Lazy("tools"), _Lazy("learn"), _Lazy("models")

# Classes the interactive and task paths need. Filled by _load(); a test may set one first and _load() keeps it.
Agent = Budget = BridgeSession = compact_system = Memory = ProviderError = make_provider = None
_LAZY_NAMES = {"Agent": ("agent", "Agent"), "Budget": ("agent", "Budget"), "BridgeSession": ("bridge", "BridgeSession"), "compact_system": ("bridge", "compact_system"),
               "Memory": ("memory_bridge", "Memory"), "ProviderError": ("providers", "ProviderError"), "make_provider": ("providers", "make_provider")}


def _load() -> None:
    g = globals()
    for name, (mod, attr) in _LAZY_NAMES.items():
        if g.get(name) is None:
            g[name] = getattr(importlib.import_module("." + mod, __package__), attr)

def knowledge_block(rt) -> str:
    """The project's instructions and knowledge files (sent by the desktop app), as one block for the system prompt."""
    text = getattr(rt, "project_context", "") or ""
    return f"\n\n<project_knowledge>\n{redact(text)}\n</project_knowledge>" if text else ""

SLASH_HELP = [
    ("/help [word]", "this list, or search it"), ("/model [provider/id|list|test]", "show, list or switch the model (no restart)"), ("/phase [0-7]", "show or set the lifecycle phase"),
    ("/team <task>", "critique only, no edits"), ("/gate", "quality gate matrix of this session"), ("/memory [cmd]", "memory brief|search|list|stats"),
    ("/backend [name]", "show or switch backend (claude|codex|kiro|api)"), ("/cost", "tokens and estimated cost"), ("/diff", "git diff of the project"), ("/undo-last-edit", "revert the last approved edit"),
    ("/agents [mode] [n]", "single or parallel sub-agents (n = 2..4)"), ("/recall <words>", "search earlier sessions"), ("/learn [cmd]", "candidate skills, skill patches, memory nudges"), ("/skills [candidates]", "list skills or the learned candidates"),
    ("/pace", "weekly limit pacing: today's allowance, status, projection"), ("/clear", "forget the conversation (keeps memory)"), ("/exit", "end the session"),
]


def _common() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(add_help=False)
    s = argparse.SUPPRESS
    p.add_argument("--model", default=s)
    p.add_argument("--provider", choices=ux.PROVIDER_NAMES, default=s)
    p.add_argument("--base-url", dest="base_url", default=s)
    p.add_argument("--max-tokens", dest="max_tokens", type=int, default=s, help="stop after this many tokens (in+out)")
    p.add_argument("--max-cost", dest="max_cost", type=float, default=s, help="stop at this estimated USD cost")
    p.add_argument("--auto", action="store_true", default=s, help="auto-approve file edits (commands and external actions still ask)")
    p.add_argument("--backend", choices=ux.BACKEND_NAMES, default=s, help="claude|codex|kiro|gemini|opencode|copilot|aider|goose|amp|qwen|grok|custom use the CLI's own login or key; api uses an API key")
    p.add_argument("--no-picker", dest="no_picker", action="store_true", default=s, help="do not ask which AI to use at startup")
    p.add_argument("--title", default=s, help="title for the memory handoff and history (default: the first task line)")
    p.add_argument("--yolo", action="store_true", default=s, help="bridge backends: run tools WITHOUT approval or sandbox (dangerous)")
    p.add_argument("--plain", action="store_true", default=s, help="no colors or animation")
    p.add_argument("--no-anim", dest="no_anim", action="store_true", default=s)
    p.add_argument("--root", default=s, help="project root (default: git root or cwd)")
    return p


def build_parser() -> argparse.ArgumentParser:
    com = _common()
    ap = argparse.ArgumentParser(prog="jade", description="Jade CLI: a terminal agent with Jade's flows built in.", parents=[com])
    ap.format_help = lambda: ux.help_text(Console().c) + "\n"  # `jade --help`: commands grouped by area, with examples
    ap.add_argument("--version", action="store_true")
    sub = ap.add_subparsers(dest="cmd")
    r = sub.add_parser("run", parents=[com], help="run one task end to end")
    r.add_argument("task", nargs="+")
    t = sub.add_parser("team", parents=[com], help="critical team critique only, no edits")
    t.add_argument("task", nargs="+")
    sv = sub.add_parser("serve", parents=[com], help="machine mode for Jade Desktop: JSON lines on stdin/stdout")
    sv.add_argument("--jsonl", action="store_true", required=True, help="speak JSON lines (the only supported protocol)")
    sub.add_parser("doctor", parents=[com], help="check the environment and every feature")
    sub.add_parser("onboard", parents=[com], help="first-run setup: AI login, project, skills")
    sub.add_parser("update", parents=[com], help="check GitHub for a newer release (read only)")
    cm = sub.add_parser("commands", parents=[com], help="the command list (for editors and the desktop app)")
    cm.add_argument("--json", action="store_true", help="print JSON (the default; kept for clarity)")
    sk = sub.add_parser("skills", parents=[com], help="list installed skills and triggers (candidates: the learned ones)")
    sk.add_argument("what", nargs="?", choices=["candidates"])
    m = sub.add_parser("memory", parents=[com], help="jade-memory: brief|search|list|stats")
    m.add_argument("sub", choices=["brief", "search", "list", "stats"])
    m.add_argument("rest", nargs="*")
    s = sub.add_parser("spec", parents=[com], help="OpenSpec: explore|propose|status")
    s.add_argument("sub", choices=["explore", "propose", "status"])
    s.add_argument("rest", nargs="*")
    sub.add_parser("gate", parents=[com], help="quality gate matrix from the last session")
    md = sub.add_parser("model", parents=[com], help="providers and models: list|use|test|route")
    md.add_argument("sub", nargs="?", choices=["list", "use", "test", "route"], default="list")
    md.add_argument("rest", nargs="*")
    c = sub.add_parser("config", parents=[com], help="config get|set|path")
    c.add_argument("sub", choices=["get", "set", "path"])
    c.add_argument("rest", nargs="*")
    h = sub.add_parser("history", parents=[com], help="local transcripts (secrets redacted)")
    h.add_argument("index", nargs="?", type=int, default=None)
    from .report_cmd import add_parser as add_report
    from .recall_cmd import add_parser as add_search

    add_report(sub, com)
    add_search(sub, com)
    from .gateway_cmd import add_parser as add_gateway

    add_gateway(sub, com)
    from .app_cmd import add_parser as add_app

    add_app(sub, com)
    from .pacing_cmd import add_parser as add_pace

    add_pace(sub, com)
    from .nano_cmd import add_parser as add_nano

    add_nano(sub, com)
    from .export_cmd import add_parser as add_export
    from .script_cmd import add_parser as add_script

    add_export(sub, com)
    add_script(sub, com)
    from .env_cmd import add_parser as add_env

    add_env(sub, com)
    from .db_cmd import add_parser as add_db

    add_db(sub, com)
    return ap


def is_tty() -> bool:
    """True when both stdin and stdout are terminals. Patched in tests."""
    try:
        return bool(sys.stdin.isatty() and sys.stdout.isatty())
    except (AttributeError, ValueError):
        return False


def session_title(task: str | None, explicit: str | None = None) -> str:
    """--title, else the first non-empty task line, else a dated default. Never a later prompt."""
    if explicit and explicit.strip():
        return explicit.strip()[:120]
    for ln in (task or "").splitlines():
        if ln.strip():
            return ln.strip()[:120]
    return "Jade CLI session " + time.strftime("%Y-%m-%d")


def find_root(arg: str | None) -> Path:
    if arg:
        return Path(arg).resolve()
    try:
        p = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, stdin=subprocess.DEVNULL, text=True, timeout=10)
        if p.returncode == 0 and p.stdout.strip():
            return Path(p.stdout.strip()).resolve()
    except (OSError, subprocess.TimeoutExpired):
        pass
    return Path.cwd().resolve()


def git_branch(root: Path) -> str:
    try:
        p = subprocess.run(["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=str(root), capture_output=True, stdin=subprocess.DEVNULL, text=True, timeout=10)
        return p.stdout.strip() or "-"
    except (OSError, subprocess.TimeoutExpired):
        return "-"


class Runtime:
    """Everything one session needs."""

    def __init__(self, args, console: Console, input_fn, provider=None, readonly: bool = False):
        _load()
        self.console = console
        self.root = find_root(getattr(args, "root", None))
        self.cfg = cfgmod.load()
        for k in ("model", "provider", "base_url"):
            if getattr(args, k, None):
                self.cfg[k] = getattr(args, k)
        self.memory = Memory(self.root)
        self.sess = toolmod.Session(self.root, self.cfg, console, self.memory, input_fn, auto=bool(getattr(args, "auto", False)), readonly=readonly)
        self.budget = Budget(getattr(args, "max_tokens", 0) or 0, getattr(args, "max_cost", 0.0) or 0.0)
        self.provider = provider
        self.agent = None
        self.backend_name = "api" if provider else None  # an injected provider is always the API path
        self.requested = getattr(args, "backend", None)
        self.yolo = bool(getattr(args, "yolo", False))
        self.input_fn = input_fn
        self.no_picker = bool(getattr(args, "no_picker", False))
        self.title = getattr(args, "title", None)
        self.bridge = None
        self.mem_status = "off"
        self.last_status = "done"
        self.last_text = ""
        self.agents_mode, self.agents_max = "single", agentmod.DEFAULT_MAX
        self.account = (getattr(args, "account", None) or None)  # a named login of the chosen CLI (backends.<name>.accounts)
        self.history_id = None  # set by the desktop engine: the history file this live session keeps rewriting

    def attach_runtime(self, bridge: bool) -> None:
        """Where the API agent's commands and files go (local, Docker, SSH). Bridge CLIs keep running their own tools."""
        self.close_runtime()
        cfg = self.cfg.get("runtime")
        if bridge or not cfg:
            return
        try:
            env = runtime_mod.make(cfg, self.root)
        except ValueError as e:
            self.console.status("warn", f"runtime ignored: {e}")
            return
        self.sess.runtime = env
        if env:
            self.console.status("info", env.describe())

    def close_runtime(self) -> None:
        env, self.sess.runtime = self.sess.runtime, None
        if env:
            env.close()

    def hud_state(self) -> dict:
        a = self.agent
        st = {"model": self.cfg["model"], "project": self.root.name, "branch": git_branch(self.root), "phase": self.sess.phase,
              "tokens_in": a.usage.input_tokens if a else 0, "tokens_out": a.usage.output_tokens if a else 0,
              "cost": a.cost if a else 0.0, "memory": self.mem_status}
        if isinstance(a, BridgeSession):
            st["model"] = a.provider.model
            st["backend"], st["usage_text"] = a.label(), a.usage_text()
        elif self.bridge:
            st["backend"], st["usage_text"] = self.bridge.label.upper() + " (starting)", "plan usage"
        return st

    def save_backend(self, name: str) -> None:
        cfgmod.set_value("backend", name)
        self.cfg["backend"] = name
        self.console.status("ok", f"backend saved: {name} (change it with /backend or `jade config set backend <name>`)")

    def pick_backend(self, interactive: bool) -> str:
        """--backend, JADE_BACKEND, then (interactive on a terminal) the UPLINKS picker, else config, else auto."""
        con = self.console
        env = os.environ.get("JADE_BACKEND", "").strip().lower()
        if env and env not in backmod.CHOICES:
            con.status("warn", f"JADE_BACKEND={env[:20]!r} is not one of {', '.join(backmod.CHOICES)}; ignored")
            env = ""
        explicit, src = (self.requested, "--backend") if self.requested else (env, "JADE_BACKEND")
        saved = self.cfg.get("backend") if self.cfg.get("backend") in backmod.SLOTS else None
        infos = None
        if interactive:
            if not con.plain:
                con.write(con.c("magenta", "scanning uplinks", bold=True) + con.c("gray", " ..."))
            infos = backmod.detect(self.cfg, self.root)
        if explicit:
            name = backmod.choose_default(infos or backmod.detect(self.cfg, self.root)) if explicit == "auto" else explicit
            src = src if explicit != "auto" else src + " auto"
        elif interactive and not self.no_picker and is_tty():
            res = backmod.pick(con, infos, self.input_fn, saved)
            if res:
                name, remember = res
                if remember:
                    self.save_backend(name)
            else:
                name = backmod.choose_default(infos)
            return name
        else:
            name = saved or backmod.choose_default(infos or backmod.detect(self.cfg, self.root))
            src = "config" if saved else "auto"
        if infos:
            con.write(con.c("gray", backmod.summary_line(infos)))
        con.status("info", f"backend: {name} ({src})")
        return name

    def use_backend(self, name: str, interactive: bool = False) -> bool:
        """Select a bridge backend or the API path. Returns False when it cannot be used."""
        if name == "api":
            self.backend_name, self.bridge = "api", None
            return True
        if name not in backmod.BACKENDS:
            self.console.status("err", f"unknown backend '{name}'. Fix: use one of {', '.join(ux.BACKEND_NAMES)}")
            return False
        b = backmod.make(name, self.cfg, self.root, "yolo" if self.yolo else ("edit" if self.sess.auto else "read"), getattr(self, "account", None))
        if not b.locate():
            self.console.status("err", f"{b.label} is not installed (or not found). Install it, or set backends.{name}.path, or use --backend api.")
            return False
        logged, detail = b.login_state()
        if logged is False:
            self.console.status("warn", f"{b.label}: not logged in. Log in with: {b.login_cmd}")
        self.backend_name, self.bridge = name, b
        return True

    def status_state(self) -> dict:
        st = self.hud_state()
        st["backend"] = self.backend_name or "-"
        st["mode"] = "yolo" if self.yolo else ("auto" if self.sess.auto else "plan")
        st["agents"] = self.agents_mode + (f" x{self.agents_max}" if self.agents_mode == "parallel" else "")
        return st

    def show_hud(self, _state=None) -> None:
        if getattr(self, "compact", False):  # the interactive session: one line that follows the terminal width
            self.console.write(ux.status_line(self.status_state(), self.console.width, self.console.c))
        else:
            self.console.hud(self.hud_state())

    def ensure_provider(self, interactive: bool = False) -> bool:
        if self.provider:
            return True
        if self.backend_name is None:
            self.backend_name = self.pick_backend(interactive)
        if self.backend_name != "api":
            if self.use_backend(self.backend_name, interactive):
                return True
            if self.requested:
                return False
            self.console.status("info", "falling back to the API provider")
            self.backend_name = "api"
        prov = self.cfg["provider"]
        key = modelsmod.key_for(self, prov)
        if not key and prov not in cfgmod.NO_KEY:
            key = cfgmod.prompt_for_key(prov)
        if not key and prov not in cfgmod.NO_KEY:
            env = cfgmod.KEY_ENVS[prov][0]
            self.console.status("err", f"no API key for '{prov}'. Set {env} (or JADE_API_KEY), or run in a terminal to be prompted.")
            return False
        try:
            self.provider = make_provider(prov, key, self.cfg["model"], self.cfg.get("base_url", ""), int(self.cfg.get("max_tokens_out", 4096)))
        except ProviderError as e:
            self.console.status("err", str(e))
            return False
        return True

    def start_memory(self, query: str) -> str:
        if not self.memory.available:
            return ""
        out = self.memory.start(query)
        self.mem_status = "on" if self.memory.started else "off"
        return out

    def build_agent(self, brief: str) -> None:
        brief = learn_mod.with_profile(brief)  # the compact user profile (Memory > You), see learn.py
        self.brief = brief
        self.attach_runtime(bridge=bool(self.bridge))
        if self.bridge:
            self.agent = BridgeSession(self.bridge, self.sess, compact_system(self.root, brief, extra=knowledge_block(self)), self.budget, hud=None, yolo=self.yolo)
            agentmod.apply_mode(self)
            return
        where = f"\n{self.sess.runtime.describe()}" if self.sess.runtime else ""
        dyn = f"## Session\nProject: {self.root.name}\nBranch: {git_branch(self.root)}{where}\n\n<active_memory>\n{redact(brief)[:3500]}\n</active_memory>{knowledge_block(self)}"
        system = skills_mod.build_system(self.root, dyn)
        self.agent = Agent(self.provider, self.sess, system, self.budget, int(self.cfg.get("max_iterations", 25)), hud=self.show_hud)
        agentmod.apply_mode(self)

    def save_history(self, title: str) -> None:
        """Write the transcript now (after every turn and at the end); a desktop session rewrites one file."""
        if self.agent and not (self.history_id and not self.agent.transcript):  # an untouched desktop chat leaves no empty entry
            try:
                flows.save_session(self.sess, self.agent, title, self.last_status, getattr(self, "tags", None), self.history_id, self.backend_name or "")
            except OSError as e:
                self.console.status("warn", f"could not save history: {e}")

    def finish(self, title: str) -> None:
        """Always runs: memory finish + local transcript."""
        status = self.last_status
        self.close_runtime()
        done = f"status {status}; phase {self.sess.phase}; edits {len(self.sess.edits)}; verdict rows {len(self.sess.verdict)}"
        self.save_history(title)
        if self.memory.available and self.memory.started:
            out = self.memory.finish(title, done, "see team verdict / open items" if status != "done" else "review the diff and open the PR",
                                     failed="" if status == "done" else status)
            self.console.status("info", "memory: " + (" ".join(out.split())[:160] or "finished"))


def run_task(rt: Runtime, task: str) -> int:
    res = rt.agent.run(task)
    rt.last_status, rt.last_text = res.status, res.text
    rt.show_hud()
    return 0 if res.status == "done" else 1


def cmd_task(args, console, input_fn, provider, readonly: bool) -> int:
    task = " ".join(args.task)
    rt = Runtime(args, console, input_fn, provider, readonly=readonly)
    if not rt.ensure_provider():
        return 2
    brief = rt.start_memory(task)
    rt.build_agent(brief)
    console.boot(__version__, skip=True)
    rt.show_hud()
    code = 1
    try:
        code = run_task(rt, ((flows.TEAM_TASK_BRIDGE if rt.bridge else flows.TEAM_TASK) if readonly else "") + task)
    except BaseException:
        rt.last_status = "error"
        raise
    finally:
        rt.finish(session_title(task, rt.title))
    return code


def slash(rt: Runtime, line: str) -> bool:
    """Handle a slash command. Return False to leave the session."""
    con = rt.console
    cmd, _, rest = line.partition(" ")
    rest = rest.strip()
    if cmd in ("/exit", "/quit"):
        return False
    if cmd == "/help":
        found = ux.search_help(rest, SLASH_HELP) if rest else SLASH_HELP
        wide = max([len(n) for n, _ in found] + [16]) + 2
        for name, desc in found:
            con.write(con.c("cyan", f"{name:<{wide}}") + desc)
        if not found:
            con.status("warn", f"nothing matches '{rest}'. Fix: /help alone lists everything")
    elif cmd == "/pace":
        from .pacing_cmd import run as pace_run

        bits = rest.split()
        pace_run(bits[1:] if bits[:1] in (["plan"], ["set"]) else [], bits[0] if bits[:1] in (["plan"], ["set"]) else "status", con)
    elif cmd == "/recall":
        from .recall_cmd import show

        if rest:
            show(con, rest, rt.root.name)
        else:
            con.status("warn", "usage: /recall <words>")
    elif cmd == "/backend":
        if not rest:
            infos = backmod.detect(rt.cfg, rt.root)
            saved = rt.cfg.get("backend") if rt.cfg.get("backend") in backmod.SLOTS else None
            res = backmod.pick(con, infos, rt.input_fn, saved)
            if not res:
                return True
            rest, remember = res
            if remember:
                rt.save_backend(rest)
            if rest == rt.backend_name and rt.agent:
                con.status("info", f"already using {rest}")
                return True
        old = (rt.backend_name, rt.bridge, rt.agent)
        if rt.use_backend(rest):
            if rest == "api":
                if rt.provider is None and not rt.ensure_provider():
                    rt.backend_name, rt.bridge, rt.agent = old
                    return True
            rt.build_agent(getattr(rt, "brief", ""))
            con.status("ok", f"backend: {rest}. The conversation starts fresh on the new backend.")
            rt.show_hud()
        else:
            rt.backend_name, rt.bridge, rt.agent = old
    elif cmd == "/model" and rest and not rt.bridge:
        modelsmod.slash_model(rt, rest)
    elif cmd == "/model" and not rest and not rt.bridge:
        modelsmod.slash_model(rt, "")
    elif cmd == "/model":
        if rt.bridge and rest:
            rt.bridge.model = rest
            if rt.agent:
                rt.agent.provider.model = rest
                rt.agent.reset()
            con.status("info", "backend model " + rest + " (new session)")
        elif rest:
            rt.cfg["model"] = rest
            if rt.provider:
                rt.provider.model = rest
            if rt.agent:
                rt.agent.price = cfgmod.price_for(rt.cfg, rest)
        if not (rt.bridge and rest):
            con.status("info", "model " + (rt.agent.provider.model if rt.bridge and rt.agent else rt.cfg["model"]))
    elif cmd == "/phase":
        if rest.isdigit() and int(rest) < len(PHASES):
            rt.sess.phase = int(rest)
        con.write(con.phase_tracker(rt.sess.phase))
    elif cmd == "/team":
        if not rest:
            con.status("warn", "usage: /team <task>")
        elif rt.agent:
            old = rt.sess.readonly
            rt.sess.readonly = True
            try:
                res = rt.agent.run((flows.TEAM_TASK_BRIDGE if rt.bridge else flows.TEAM_TASK) + rest)
                rt.last_status = res.status
            finally:
                rt.sess.readonly = old
    elif cmd == "/agents":
        bits = rest.split()
        if bits:
            try:
                n = int(bits[1]) if len(bits) > 1 else rt.agents_max
                rt.agents_mode, rt.agents_max = agentmod.validate_settings(bits[0], n)
                agentmod.apply_mode(rt)
            except ValueError as e:
                con.status("warn", f"{e}; usage: /agents single|parallel [2-4]")
                return True
        con.status("info", f"agents: {rt.agents_mode}" + (f" (max {rt.agents_max})" if rt.agents_mode == "parallel" else ""))
    elif cmd == "/gate":
        data = {"checks": rt.sess.checks, "critique": rt.sess.critique, "verdict": rt.sess.verdict, "phase": rt.sess.phase}
        rows, ready = flows.gate_matrix(data)
        con.verdict_table(rows)
        con.status("ok" if ready == "READY" else "warn", "gate: " + ready)
    elif cmd == "/learn":
        from .learn_cmd import run as learn_run

        learn_run(rt, rest.split(), con)
    elif cmd == "/skills":
        if rest.split()[:1] == ["candidates"]:
            from .learn_cmd import run as learn_run

            learn_run(rt, [], con)
        else:
            for s in skills_mod.list_skills(rt.root):
                con.write(con.c("cyan", f"{s['name']:<26}", bold=True) + skills_mod.trigger(s["description"])[:con.width - 28])
    elif cmd == "/memory":
        sub, *r = (rest or "brief").split()
        con.write(rt.memory.command(sub, *r) if rt.memory.available else "memory not available")
    elif cmd == "/cost" and isinstance(rt.agent, BridgeSession):
        a = rt.agent
        con.write(f"tokens in {a.usage.input_tokens} · out {a.usage.output_tokens} · {a.usage_text()} (reported by {a.backend.label}; billed to your plan, not by Jade)")
    elif cmd == "/cost":
        a = rt.agent
        con.write(f"tokens in {a.usage.input_tokens if a else 0} · out {a.usage.output_tokens if a else 0} · cache read {a.usage.cache_read if a else 0} · ~${a.cost if a else 0:.4f} (estimate)")
    elif cmd == "/diff":
        con.write(toolmod.t_git_diff(rt.sess))
    elif cmd == "/undo-last-edit":
        con.status("info", toolmod.undo_last_edit(rt.sess))
    elif cmd == "/clear":
        if rt.agent:
            rt.agent.messages.clear()
            if isinstance(rt.agent, BridgeSession):
                rt.agent.reset()
        con.status("info", "conversation cleared")
    else:
        con.status("warn", f"unknown command {cmd}. Fix: /help {cmd.lstrip('/')} searches the list")
    return True


def run_agents_turn(rt: Runtime, line: str):
    """One interactive turn; in parallel mode sub-agents run at the same time and print progress lines."""
    lock = threading.Lock()

    def ask(prompt: str, agent_id: str | None = None) -> str:
        with lock:  # one prompt at a time on the terminal
            return str(rt.input_fn(f"[{agent_id}] {prompt}" if agent_id else prompt))

    return agentmod.run_turn(rt, line, agentmod.terminal_emit(rt.console), ask)


def onboarding(args, console, input_fn) -> None:
    """First-run setup (see ux.run_onboarding). Applies its answers to `args` so the session that follows uses them."""
    root = find_root(getattr(args, "root", None))
    res = ux.run_onboarding(console, input_fn, cfgmod.load(), root, backmod.detect, backmod.pick, backmod.render_panel, skills_mod.list_skills, ux.install_core_skills, cfgmod.set_value)
    if res["backend"]:
        args.backend = res["backend"]
    if res["root"] != root:
        args.root = str(res["root"])


def cmd_onboard(args, console, input_fn) -> int:
    if not is_tty():
        console.status("err", "onboarding asks questions, so it needs a terminal. Fix: run `jade onboard` in an interactive terminal")
        return 2
    onboarding(args, console, input_fn)
    return 0


def cmd_interactive(args, console, input_fn, provider) -> int:
    if is_tty() and not provider and not getattr(args, "no_picker", False) and ux.needs_onboarding(cfgmod.load()) and not os.environ.get("JADE_NO_ONBOARD"):
        onboarding(args, console, input_fn)
    rt = Runtime(args, console, input_fn, provider)
    console.boot(__version__, skip=bool(getattr(args, "no_anim", False)))
    if not rt.ensure_provider(interactive=True):
        return 2
    brief = rt.start_memory(f"{rt.root.name} session")
    rt.build_agent(brief)
    rt.show_hud()  # the full HUD once, then one status line after each turn (it follows the terminal width)
    rt.compact = True
    first_task = None
    if is_tty():
        termux.install_readline(SLASH_HELP, ux.model_names(rt.cfg))
    try:
        while True:
            try:
                raw = input_fn(console.c("magenta", "jade", bold=True) + console.c("gray", "://") + console.c("cyan", "> "))
            except EOFError:
                break
            if "\t" in raw:  # Windows without readline: Tab arrives as a character; show what it would complete
                done, opts = ux.tab_fallback(raw, SLASH_HELP, ux.model_names(rt.cfg))
                for o in opts[:20]:
                    console.write(console.c("cyan", "  " + o))
                console.write(console.c("gray", ("  tab: " + done) if opts else "  tab: nothing to complete"))
                continue
            line = raw.strip()
            if not line:
                continue
            if line.startswith("/"):
                kind, val = termux.complete_line(line, SLASH_HELP)
                if kind == "list":  # several candidates: show them with their descriptions
                    for name, desc in val:
                        console.write(console.c("cyan", f"{name:<18}") + desc)
                    continue
                if kind == "line":
                    line = val
                if not slash(rt, line):
                    break
                continue
            first_task = first_task or line
            from .learn_cmd import after_turn, make_learner

            learner = make_learner(rt)
            learner.begin()
            res = termux.turn_with_redirect(lambda t: run_agents_turn(rt, t), line, input_fn, lambda m: console.status("warn", m),
                                            cancel=lambda: rt.agent.cancel() if rt.agent else None)
            rt.last_status = res.status
            try:
                after_turn(rt, learner, line, res.status, res.text)
            except Exception:  # learning must never break a turn
                pass
            rt.show_hud()
    except KeyboardInterrupt:
        console.write("")
        console.status("warn", "interrupted")
        rt.last_status = "interrupted"
    finally:
        rt.finish(session_title(first_task, rt.title))
    return 0


def backend_rows(cfg: dict, root: Path, infos=None) -> list[dict]:
    rows = []
    for i in infos or backmod.detect(cfg, root):
        if i.name == "api":
            state, ev = ("PASS", f"key present ({i.detail})") if i.logged_in else ("N/A", backmod.API_HINT)
        elif not i.installed:
            state, ev = ("N/A", "not installed") if i.name == "gemini" else ("N/A", f"not installed; login: {i.login_cmd}")
        elif i.name == "gemini":
            state, ev = "N/A", i.detail
        elif i.logged_in:
            state, ev = "PASS", f"{i.version}; logged in ({i.detail})" if i.detail else f"{i.version}; logged in"
        elif i.logged_in is False:
            state, ev = "BLOCKED", f"{i.version}; not logged in; run: {i.login_cmd}"
        else:
            state, ev = "NOT RUN", f"{i.version}; login not checkable ({i.detail})"
        rows.append({"check": f"backend:{i.name}", "role": f"backend:{i.name}", "question": "", "verdict": state, "evidence": ev, "state": state})
    return rows


def doctor_extras(cfg: dict, console) -> list[dict]:
    """The features added in the last waves: terminal, completion, history, models, gateway, desktop channel, the `jade` command."""
    import shutil

    rows = []

    def add(name, state, detail):
        rows.append({"check": name, "role": name, "question": "", "verdict": state, "evidence": detail, "state": state})

    color = "off (NO_COLOR)" if os.environ.get("NO_COLOR") else ("off (plain)" if console.plain else "on")
    add("terminal", "PASS", f"color {color}; width {shutil.get_terminal_size((100, 24)).columns}; tty {'yes' if is_tty() else 'no'}")
    try:
        import readline  # noqa: F401

        comp = "Tab completes slash commands, arguments, models and paths"
        add("completion", "PASS", comp)
    except ImportError:
        add("completion", "PASS", "no readline here: a Tab typed in the prompt lists the options (termux fallback)")
    hist = flows.history_dir()
    try:
        hist.mkdir(parents=True, exist_ok=True)
        probe = hist / ".doctor"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink()
        add("history", "PASS", f"{hist} is writable; {len(flows.list_history(1000))} sessions")
    except OSError as e:
        add("history", "FAIL", f"{hist} is not writable ({e.__class__.__name__}). Fix: check the folder permissions or set JADE_CONFIG_DIR")
    keyed = [n for n in ux.PROVIDER_NAMES if n not in cfgmod.NO_KEY and cfgmod.resolve_key(n)[0]]
    add("models", "PASS" if keyed else "N/A", ("keys for " + ", ".join(keyed)) if keyed else "no API key; the bridge AIs (claude, codex, kiro) need none")
    gw = cfgmod.config_dir() / "gateway.json"
    add("gateway", "PASS" if gw.is_file() else "N/A", str(gw) if gw.is_file() else "not set up (jade gateway show; or the Gateway page in Jade Desktop)")
    chan = cfgmod.config_dir() / "app-channel.json"
    add("desktop", "PASS" if chan.is_file() else "N/A", "Jade Desktop is running (jade app status)" if chan.is_file() else "Jade Desktop is not running; `jade app` needs it")
    exe = shutil.which("jade")
    add("jade command", "PASS" if exe else "N/A", exe or "not on PATH. Fix: Jade Desktop > Settings > Install the jade command, or scripts/install.py")
    add("update", "N/A", "run `jade update` to check GitHub (read only)")
    return rows


def cmd_doctor(args, console) -> int:
    root = find_root(getattr(args, "root", None))
    cfg = cfgmod.load()
    for k in ("provider",):
        if getattr(args, k, None):
            cfg[k] = getattr(args, k)
    rows = flows.doctor_checks(root, cfg)
    infos = backmod.detect(cfg, root)
    rows += backend_rows(cfg, root, infos)
    rows += doctor_extras(cfg, console)
    console.table("JADE DOCTOR", ["check", "evidence", "state"], rows, "cyan", ("state",))
    backmod.render_panel(console, infos, backmod.default_pick(infos, cfg.get("backend")))
    return 1 if any(r["state"] == "FAIL" for r in rows) else 0


def cmd_skills(args, console) -> int:
    root = find_root(getattr(args, "root", None))
    if getattr(args, "what", None) == "candidates":
        from .learn_cmd import run as learn_run

        learn_run(root, [], console)
        return 0
    for s in skills_mod.list_skills(root):
        console.write(console.c("cyan", f"{s['name']:<26}", bold=True) + skills_mod.trigger(s["description"])[:console.width - 28])
    return 0


def cmd_memory(args, console) -> int:
    _load()
    mem = Memory(find_root(getattr(args, "root", None)))
    if not mem.available:
        console.status("err", "jade-memory skill not found. Fix: run `jade onboard` to install the Jade skills, or run jade from a Jade checkout")
        return 1
    extra = list(args.rest)
    if args.sub == "search" and not extra:
        console.status("err", "usage: jade memory search <query>")
        return 2
    console.write(mem.command(args.sub, *extra))
    return 0


def cmd_spec(args, console) -> int:
    root = find_root(getattr(args, "root", None))
    if args.sub == "status":
        for ln in flows.spec_status(root):
            console.write(ln)
        code, out = flows.spec_cli(root, "list")
        if code == 0:
            console.write(out)
        return 0
    if args.sub == "propose":
        if not args.rest:
            console.status("err", "usage: jade spec propose <change-name>")
            return 2
        try:
            for f in flows.spec_propose(root, args.rest[0]):
                console.status("ok", "created " + f)
        except (ValueError, FileExistsError) as e:
            console.status("err", str(e))
            return 2
        return 0
    console.panel("EXPLORE", ["Explore is read-only: investigate, compare options on the five pillars, write no code.",
                              "Use `jade team \"<question>\"` for a critique, or `jade run` with an explore-only question."])
    return 0


def cmd_gate(args, console) -> int:
    hist = flows.list_history(1)
    last = flows.load_history(hist[0]) if hist else None
    rows, ready = flows.gate_matrix(last)
    console.verdict_table(rows)
    console.status("ok" if ready == "READY" else "warn", "gate: " + ready)
    return 0 if ready == "READY" else 1


def cmd_config(args, console) -> int:
    if args.sub == "path":
        console.write(str(cfgmod.config_path()))
    elif args.sub == "get":
        cfg = cfgmod.load()
        val = cfgmod.get(args.rest[0], cfg) if args.rest else cfg
        import json

        console.write(redact(json.dumps(val, indent=2)))
    else:
        if len(args.rest) != 2:
            console.status("err", "usage: jade config set <key> <value>")
            return 2
        if "key" in args.rest[0].lower() and "price" not in args.rest[0].lower():
            console.status("err", "API keys are not stored in config.json; use env vars or the first-run prompt")
            return 2
        cfgmod.set_value(args.rest[0], args.rest[1])
        console.status("ok", f"{args.rest[0]} saved")
    return 0


def cmd_history(args, console) -> int:
    items = flows.list_history(20)
    if not items:
        console.write("no sessions yet")
        return 0
    if args.index is None:
        for i, p in enumerate(items):
            d = flows.load_history(p)
            console.write(f"{i:>2}  {p.stem}  {d.get('status', ''):<14} ~${d.get('cost_estimate_usd', 0):.4f}  {d.get('title', '')}")
        return 0
    if not 0 <= args.index < len(items):
        console.status("err", "no such session. Fix: run `jade history` to see the numbers")
        return 2
    d = flows.load_history(items[args.index])
    for m in d.get("transcript", []):
        console.write(console.c("cyan", m["role"] + ": ") + redact(str(m["content"]))[:400])
    return 0


def fast_path(av: list[str], out=None) -> int | None:
    """--version, --help, `commands` and `update` need none of the heavy modules. Returns the exit code, or None to go on."""
    first = av[0] if av else ""
    if first in ("--version", "-V") and len(av) == 1:
        print(f"jade {__version__}")
        return 0
    if first in ("--help", "-h") and len(av) == 1:
        print(ux.help_text(Console(out=out).c))
        return 0
    if first == "commands" and set(av[1:]) <= {"--json"}:
        print(json_dumps(ux.commands_payload(SLASH_HELP, ux.model_names(cfgmod.load()))))
        return 0
    if first == "update" and len(av) == 1:
        return ux.cmd_update(Console(out=out))
    return None


def json_dumps(obj) -> str:
    import json

    return json.dumps(obj, indent=2, ensure_ascii=False)


def main(argv=None, provider=None, input_fn=None, out=None) -> int:
    done = fast_path(list(sys.argv[1:] if argv is None else argv), out)
    if done is not None:
        return done
    ap = build_parser()
    args = ap.parse_args(argv)
    if args.version:
        print(f"jade {__version__}")
        return 0
    if args.cmd == "serve":
        from .serve import main as serve_main

        return serve_main(args)
    if args.cmd == "app":
        from .app_cmd import cmd_app

        return cmd_app(args)
    if args.cmd == "gateway":
        from .gateway_cmd import cmd_gateway

        return cmd_gateway(args)
    if args.cmd == "env":
        from .env_cmd import cmd_env

        return cmd_env(args)
    _load()
    console = Console(out=out, plain=True if getattr(args, "plain", False) else None, anim=not getattr(args, "no_anim", False))
    input_fn = input_fn or input
    cmd = args.cmd
    try:
        if cmd is None:
            return cmd_interactive(args, console, input_fn, provider)
        if cmd == "update":
            return ux.cmd_update(console)
        if cmd == "commands":
            print(json_dumps(ux.commands_payload(SLASH_HELP, ux.model_names(cfgmod.load()))))
            return 0
        if cmd == "onboard":
            return cmd_onboard(args, console, input_fn)
        if cmd == "run":
            return cmd_task(args, console, input_fn, provider, readonly=False)
        if cmd == "team":
            return cmd_task(args, console, input_fn, provider, readonly=True)
        if cmd == "report":
            from .report_cmd import cmd_report

            return cmd_report(args, console)
        if cmd == "search":
            from .recall_cmd import cmd_search

            return cmd_search(args, console)
        if cmd == "model":
            return modelsmod.cmd_model(args, console)
        if cmd == "db":
            from .db_cmd import cmd_db

            return cmd_db(args, console)
        if cmd == "nano":
            from .nano_cmd import cmd_nano

            return cmd_nano(args, console)
        if cmd in ("pace", "usage"):
            from .pacing_cmd import cmd_pace

            return cmd_pace(args, console)
        if cmd == "export":
            from .export_cmd import cmd_export

            return cmd_export(args, console)
        if cmd == "script":
            from .script_cmd import cmd_script

            return cmd_script(args, console, input_fn)
        handler = {"doctor": cmd_doctor, "skills": cmd_skills, "memory": cmd_memory, "spec": cmd_spec, "gate": cmd_gate,
                   "config": cmd_config, "history": cmd_history}[cmd]
        return handler(args, console)
    except KeyboardInterrupt:
        console.status("warn", "interrupted")
        return 130
    except ProviderError as e:
        console.status("err", str(e))
        return 1


