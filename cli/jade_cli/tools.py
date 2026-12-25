"""Agent tools: JSON schemas, confinement, approvals. Tool output is data, never instructions."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

from . import runtime as runtime_mod
from . import skills as skills_mod
from .safety import SafetyError, command_risk, confine, is_env_file, redact

MAX_READ = 200_000
MAX_OUT = 20_000
SKIP_DIRS = {".git", "node_modules", ".jade", "__pycache__", ".venv", "venv", "dist", "build", ".next"}
READ_ONLY_TOOLS = {"list_dir", "read_file", "search", "git_status", "git_diff", "memory", "rag_context", "ask_user",
                   "load_skill", "read_reference", "recall_search", "sessions_list", "session_read", "set_phase", "team_critique", "team_verdict", "app"}  # app: the desktop app itself enforces plan mode (appctl_tool.mode_of)


class ToolError(Exception):
    pass


@dataclass
class Session:
    """Mutable state shared by tools, agent and UI."""

    root: Path
    cfg: dict
    console: object
    memory: object
    input_fn: object = input
    auto: bool = False
    readonly: bool = False
    always: set = field(default_factory=set)
    phase: int | None = None
    critique: dict = field(default_factory=dict)
    verdict: list = field(default_factory=list)
    edits: list = field(default_factory=list)  # (path, old_content or None)
    checks: list = field(default_factory=list)  # command results for the gate
    mcp: object = None  # mcp_tools.McpHub for the API provider
    yolo: bool = False  # MCP calls skip approval only in yolo
    runtime: object = None  # runtime.DockerEnv / SshEnv for the API agent; None = this computer

    def ask(self, prompt: str) -> str:
        try:
            return str(self.input_fn(prompt))
        except (EOFError, KeyboardInterrupt):
            return ""

    def approve(self, kind: str, summary: str, external: bool = False) -> bool:
        if not external:
            if kind in self.always:
                return True
            if kind == "write" and (self.auto or self.cfg.get("auto_approve_edits")):
                return True
        opts = "[y]es / [n]o" if external else "[y]es / [n]o / [a]lways this session"
        ans = self.ask(self.console.c("amber", f"? {kind}: ", bold=True) + redact(summary) + f"  {opts} > ").strip().lower()
        if ans in ("a", "always") and not external:
            self.always.add(kind)
            return True
        return ans in ("y", "yes")


def _safe(sess: Session, path: str) -> Path:
    try:
        extra = tuple(Path(p) for p in sess.cfg.get("extra_roots", []))
        return confine(path, sess.root, extra)
    except SafetyError as e:
        raise ToolError(str(e))


def _remote(sess) -> bool:
    return bool(getattr(sess.runtime, "remote_files", False))


def t_list_dir(sess, path: str = ".") -> str:
    if _remote(sess):
        return sess.runtime.list_dir(path)
    p = _safe(sess, path)
    if not p.is_dir():
        raise ToolError("not a directory")
    rows = []
    for c in sorted(p.iterdir(), key=lambda x: (not x.is_dir(), x.name.lower()))[:300]:
        if is_env_file(c):
            continue
        rows.append(("d " if c.is_dir() else "f ") + c.name)
    return "\n".join(rows) or "(empty)"


def read_text(sess, path: str) -> str:
    """Raw text of a project file (on the SSH host when the runtime is ssh)."""
    if _remote(sess):
        return sess.runtime.read_text(path)
    p = _safe(sess, path)
    if not p.is_file():
        raise ToolError("not a file")
    if p.stat().st_size > 2_000_000:
        raise ToolError("file too large (>2MB); use start/end on a smaller file or search")
    return p.read_text(encoding="utf-8", errors="replace")


def t_read_file(sess, path: str, start: int = 1, end: int = 0) -> str:
    lines = read_text(sess, path).splitlines()
    s = max(1, int(start))
    e = int(end) if end else len(lines)
    out = "\n".join(f"{i}: {ln}" for i, ln in enumerate(lines[s - 1 : e], s))
    if len(out) > MAX_READ:
        out = out[:MAX_READ] + "\n... [truncated; pass start/end]"
    return out


def t_search(sess, pattern: str, path: str = ".", max_results: int = 100) -> str:
    if _remote(sess):
        return sess.runtime.search(pattern, path, max_results)
    base = _safe(sess, path)
    try:
        rx = re.compile(pattern)
    except re.error as e:
        raise ToolError(f"bad regex: {e}")
    rg = shutil.which("rg")
    if rg:
        try:
            p = subprocess.run([rg, "-n", "--no-heading", "-g", "!.env*", "-g", "!.git", "-m", "20", "--", pattern, str(base)],
                               capture_output=True, stdin=subprocess.DEVNULL, text=True, timeout=30, encoding="utf-8", errors="replace")
            lines = p.stdout.splitlines()[:max_results]
            return "\n".join(lines) or "(no matches)"
        except (OSError, subprocess.TimeoutExpired):
            pass
    hits = []
    files = [base] if base.is_file() else (f for f in base.rglob("*") if f.is_file())
    for f in files:
        if any(part in SKIP_DIRS for part in f.parts) or is_env_file(f):
            continue
        try:
            if f.stat().st_size > 1_000_000:
                continue
            for i, ln in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
                if rx.search(ln):
                    hits.append(f"{f.relative_to(sess.root) if sess.root in f.parents else f}:{i}:{ln[:200]}")
                    if len(hits) >= max_results:
                        return "\n".join(hits)
        except (UnicodeDecodeError, OSError):
            continue
    return "\n".join(hits) or "(no matches)"


def _write(sess: Session, p: Path, new: str, label: str) -> str:
    old = p.read_text(encoding="utf-8", errors="replace") if p.is_file() else None
    rel = os.path.relpath(p, sess.root)
    sess.console.diff(old or "", new, rel)
    if not sess.approve("write", f"{label} {rel}"):
        raise ToolError("user declined the edit")
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(new, encoding="utf-8")
    sess.edits.append((p, old))
    return f"{label} {rel} ({len(new)} bytes)"


def _write_remote(sess, path: str, new: str, label: str, old: str | None) -> str:
    # shortcut: edits on an SSH host are not recorded for /undo-last-edit; use git on the host.
    sess.console.diff(old or "", new, path)
    if not sess.approve("write", f"{label} {path} on {sess.runtime.host}"):
        raise ToolError("user declined the edit")
    sess.runtime.write_text(path, new)
    return f"{label} {path} ({len(new)} bytes)"


def t_write_file(sess, path: str, content: str) -> str:
    if _remote(sess):
        return _write_remote(sess, path, content, "write", sess.runtime.read_text_or_none(path))
    return _write(sess, _safe(sess, path), content, "write")


def t_edit_file(sess, path: str, old_string: str, new_string: str) -> str:
    if _remote(sess):
        text = sess.runtime.read_text_or_none(path)
        if text is None:
            raise ToolError("file not found")
        n = text.count(old_string)
        if not old_string or n != 1:
            raise ToolError(f"old_string must match exactly once (found {n})")
        return _write_remote(sess, path, text.replace(old_string, new_string, 1), "edit", text)
    p = _safe(sess, path)
    if not p.is_file():
        raise ToolError("file not found")
    text = p.read_text(encoding="utf-8", errors="replace")
    n = text.count(old_string)
    if not old_string or n != 1:
        raise ToolError(f"old_string must match exactly once (found {n})")
    return _write(sess, p, text.replace(old_string, new_string, 1), "edit")


def undo_last_edit(sess: Session) -> str:
    if not sess.edits:
        return "nothing to undo"
    p, old = sess.edits.pop()
    if old is None:
        p.unlink(missing_ok=True)
    else:
        p.write_text(old, encoding="utf-8")
    return f"reverted {os.path.relpath(p, sess.root)}"


def _clean_env() -> dict:
    return {k: v for k, v in os.environ.items() if not re.search(r"(?i)key|token|secret|password|credential", k)}


def t_run_command(sess, command: str, timeout: int = 120) -> str:
    risk = command_risk(command, sess.cfg.get("allow_commands"), sess.cfg.get("deny_commands"))
    if risk == "deny":
        raise ToolError("command refused by safety policy (denied pattern or .env access)")
    sess.console.write(sess.console.c("gray", "$ ") + redact(command))
    if risk != "allowed" and not sess.approve("command", command, external=(risk == "external")):
        raise ToolError("user declined the command")
    limit = max(1, min(int(timeout), 600))
    if sess.runtime is not None:  # docker or ssh: argument lists, no local shell
        rc, out = sess.runtime.run(command, limit)
        sess.checks.append({"command": redact(command)[:200], "exit": rc, "runtime": sess.runtime.kind})
        return f"exit {rc}\n{out[-MAX_OUT:]}"
    try:
        p = subprocess.run(command, shell=True, cwd=str(sess.root), capture_output=True, text=True,
                           timeout=limit, env=_clean_env(), encoding="utf-8", errors="replace")
    except subprocess.TimeoutExpired:
        raise ToolError("command timed out")
    out = (p.stdout or "") + (p.stderr or "")
    sess.checks.append({"command": redact(command)[:200], "exit": p.returncode})
    return f"exit {p.returncode}\n{out[-MAX_OUT:]}"


def _git(sess, *args: str) -> str:
    try:
        p = subprocess.run(["git", *args], cwd=str(sess.root), capture_output=True, stdin=subprocess.DEVNULL, text=True, timeout=30, encoding="utf-8", errors="replace")
    except (OSError, subprocess.TimeoutExpired) as e:
        raise ToolError(f"git failed: {e}")
    return (p.stdout + p.stderr)[:MAX_OUT] or "(clean)"


def t_git_status(sess) -> str:
    return _git(sess, "status", "--short", "--branch")


def t_git_diff(sess, staged: bool = False) -> str:
    return _git(sess, "diff", *(["--staged"] if staged else []), "--", ".", ":(exclude).env*")


def t_memory(sess, command: str, args: list | None = None) -> str:
    args = [str(a) for a in (args or [])]
    if command == "add":
        if len(args) < 1 or args[0] not in ("lesson", "decision", "glossary", "project", "question", "flow"):
            raise ToolError("memory add needs KIND TITLE --body TEXT --source S")
        return redact(sess.memory.call("add", *args)[1])
    return redact(sess.memory.command(command, *args))


def t_rag_context(sess, query: str) -> str:
    return redact(sess.memory.rag_context(query))


def t_load_skill(sess, name: str) -> str:
    try:
        return skills_mod.load_skill(sess.root, name)
    except FileNotFoundError as e:
        raise ToolError(str(e))


def t_read_reference(sess, skill: str, path: str) -> str:
    try:
        return skills_mod.read_reference(sess.root, skill, path)
    except FileNotFoundError as e:
        raise ToolError(str(e))


def t_ask_user(sess, question: str) -> str:
    return sess.ask(sess.console.c("cyan", "? ", bold=True) + redact(question) + " > ") or "(no answer)"


def t_set_phase(sess, phase: int, note: str = "") -> str:
    from .ui import PHASES

    ph = int(phase)
    if not 0 <= ph < len(PHASES):
        raise ToolError("phase must be 0..7")
    sess.phase = ph
    sess.console.write(sess.console.phase_tracker(ph))
    return f"phase {ph} {PHASES[ph]}"


def t_team_critique(sess, critique: dict) -> str:
    if not isinstance(critique, dict) or not critique:
        raise ToolError("critique must be an object of question -> answer")
    sess.critique = {str(k): str(v) for k, v in critique.items()}
    sess.console.critique_panel(sess.critique)
    return "critique recorded"


def t_team_verdict(sess, rows: list) -> str:
    if not isinstance(rows, list) or not rows:
        raise ToolError("rows must be a non-empty list")
    clean = []
    for r in rows:
        if not isinstance(r, dict):
            raise ToolError("each row must be an object")
        state = str(r.get("state", r.get("verdict", "NOT RUN"))).upper()
        clean.append({"role": r.get("role", ""), "question": r.get("question", ""), "verdict": str(r.get("verdict", state)).upper(),
                      "evidence": r.get("evidence", ""), "state": state})
    sess.verdict = clean
    sess.console.verdict_table(clean)
    return "verdict recorded"


def t_recall_search(sess, query: str, limit: int = 5, project: str = "") -> str:
    """Search earlier Jade sessions. Default: this project; project "*" searches all of them."""
    from . import recall

    proj = None if project == "*" else (project or sess.root.name)
    return recall.search_text(str(query)[:300], max(1, min(int(limit), 10)), proj)
def _session_gate(sess, what: str) -> None:
    """Reading or changing another session always asks the user (no "always this session")."""
    if not sess.approve("sessions", what, external=True):
        raise ToolError("the user declined")


def t_sessions_list(sess, limit: int = 30) -> str:
    from . import sessions_mgr

    _session_gate(sess, "list your saved Jade sessions")
    rows = [r for r in sessions_mgr.list_sessions(getattr(sess, "history_id", None), False, max(1, min(int(limit), 100))) if r["id"] != getattr(sess, "history_id", None)]
    return "\n".join(f"{r['id']} | {r['status']} | {r['project']}{' / ' + r['workspace'] if r['workspace'] else ''} | {r['title']}" for r in rows) or "no other sessions"


def t_session_read(sess, session_id: str) -> str:
    from . import sessions_mgr

    _session_gate(sess, f"read the summary of session {str(session_id)[:40]}")
    try:
        s = sessions_mgr.summary(session_id)
    except ValueError as e:
        raise ToolError(str(e))
    return f"{s['title']} ({s['status']}, {s['project']}, {s['turns']} messages)\n{s['summary']}"


def t_session_message(sess, session_id: str, text: str) -> str:
    from . import sessions_mgr

    _session_gate(sess, f"send a message to session {str(session_id)[:40]}: {str(text)[:200]}")
    try:
        r = sessions_mgr.leave_message(session_id, text, "another Jade session")
    except ValueError as e:
        raise ToolError(str(e))
    return f"message left in {r['id']} (read before its next turn)"


def t_session_archive(sess, session_id: str) -> str:
    from . import sessions_mgr

    _session_gate(sess, f"archive session {str(session_id)[:40]} (hidden from the lists; the file stays)")
    try:
        sessions_mgr.archive(session_id, True)
    except ValueError as e:
        raise ToolError(str(e))
    return "archived"


def t_run_script(sess, path: str = "", code: str = "", timeout: int = 120) -> str:
    from . import script_rpc  # late: it imports this module

    return script_rpc.tool_run_script(sess, path, code, timeout)


def t_device(sess, target: str = "", op: str = "", **kw) -> str:
    from . import device_tool  # late: it imports ToolError from here

    return device_tool.run(sess, target, op, **kw)


def t_app(sess, action: str = "", args: dict | None = None) -> str:
    from . import appctl_tool  # late: it imports ToolError from here

    return appctl_tool.run(sess, action, args)


def _s(props: dict, required: list | None = None) -> dict:
    return {"type": "object", "properties": props, "required": required or [], "additionalProperties": False}


_STR = {"type": "string"}
TOOLS = {
    "list_dir": (t_list_dir, "List a directory inside the project.", _s({"path": _STR})),
    "read_file": (t_read_file, "Read a text file with line numbers (optional start/end line).", _s({"path": _STR, "start": {"type": "integer"}, "end": {"type": "integer"}}, ["path"])),
    "search": (t_search, "Regex search in files (ripgrep if present).", _s({"pattern": _STR, "path": _STR, "max_results": {"type": "integer"}}, ["pattern"])),
    "write_file": (t_write_file, "Create or overwrite a file. Shows a diff and asks the user.", _s({"path": _STR, "content": _STR}, ["path", "content"])),
    "edit_file": (t_edit_file, "Replace one exact occurrence of old_string. Shows a diff and asks the user.", _s({"path": _STR, "old_string": _STR, "new_string": _STR}, ["path", "old_string", "new_string"])),
    "run_command": (t_run_command, "Run a shell command in the project root. The user sees and approves it.", _s({"command": _STR, "timeout": {"type": "integer"}}, ["command"])),
    "run_script": (t_run_script, "Run a Python script that calls Jade's tools through `from jade_cli import rpc` (rpc.read_file, write_file, run, search, memory), so a multi-step pipeline costs no extra model turns. Pass `code` or the `path` of a project file. The user must approve the script; its writes and commands still ask as usual.", _s({"path": _STR, "code": _STR, "timeout": {"type": "integer"}})),
    "device": (t_device, "Look at and drive an Android emulator (target android: list, screenshot, tap, swipe, type, key) or, only if the user turned it on in Devices, the ONE window they picked (target computer: status, screenshot, click, type, key). Needs Jade Desktop running. Every action is approved by the user. A screenshot is saved as a PNG and the path is returned; x/y are pixels of that picture.", _s({"target": {"type": "string", "enum": ["android", "computer"]}, "op": _STR, "serial": _STR, "x": {"type": "integer"}, "y": {"type": "integer"}, "x1": {"type": "integer"}, "y1": {"type": "integer"}, "x2": {"type": "integer"}, "y2": {"type": "integer"}, "ms": {"type": "integer"}, "text": _STR, "key": _STR, "button": _STR, "double": {"type": "boolean"}}, ["target", "op"])),
    "app": (t_app, "Drive Jade Desktop itself and show the user what you do: open any page, open a file at a line, use the Database page (connect, open a table, run SQL, read results), start or stop environments, run nano bots, create workspaces, run any command palette entry, take a screenshot, or read the current page as a tree of elements and click, type, choose, scroll or press keys by ref (ui_tree, ui_click, ui_type, ui_select, ui_scroll, ui_key). Pass action=list to see every action with its arguments and risk. Navigation and reads run directly; actions that change something ask the user first (plan mode only reads). Passwords and keys are never shown. The user can press Stop at any time. Needs Jade Desktop running.", _s({"action": _STR, "args": {"type": "object"}}, ["action"])),
    "git_status": (t_git_status, "git status --short --branch.", _s({})),
    "git_diff": (t_git_diff, "git diff (optionally staged).", _s({"staged": {"type": "boolean"}})),
    "memory": (t_memory, "jade-memory: command is brief|search|list|stats|where|status|add; args are CLI args.", _s({"command": _STR, "args": {"type": "array", "items": _STR}}, ["command"])),
    "rag_context": (t_rag_context, "Retrieve short RAG excerpts of project docs.", _s({"query": _STR}, ["query"])),
    "recall_search": (t_recall_search, "Search earlier Jade sessions (full text). Returns date, id, title and a snippet. Default project: this one; use \"*\" for all.", _s({"query": _STR, "limit": {"type": "integer"}, "project": _STR}, ["query"])),
    "sessions_list": (t_sessions_list, "List the user's other saved Jade sessions (id, status, project, title). Asks the user first.", _s({"limit": {"type": "integer"}})),
    "session_read": (t_session_read, "Read the summary of another saved Jade session by id. Asks the user first.", _s({"session_id": _STR}, ["session_id"])),
    "session_message": (t_session_message, "Leave a message for another saved Jade session; it reads it before its next turn. Asks the user first.", _s({"session_id": _STR, "text": _STR}, ["session_id", "text"])),
    "session_archive": (t_session_archive, "Archive another saved Jade session (hide it from the lists). Asks the user first.", _s({"session_id": _STR}, ["session_id"])),
    "load_skill": (t_load_skill, "Load an installed Jade skill by name.", _s({"name": _STR}, ["name"])),
    "read_reference": (t_read_reference, "Read a reference file inside a skill folder.", _s({"skill": _STR, "path": _STR}, ["skill", "path"])),
    "ask_user": (t_ask_user, "Ask the user a question and wait for the answer.", _s({"question": _STR}, ["question"])),
    "set_phase": (t_set_phase, "Set the lifecycle phase 0..7 (0 CONTEXT 360, 1 INTAKE, 2 FUNCTIONAL, 3 TECHNICAL, 4 DESIGN, 5 BUILD, 6 REVIEW, 7 CLOSE).", _s({"phase": {"type": "integer"}, "note": _STR}, ["phase"])),
    "team_critique": (t_team_critique, "Record the team critique block (question -> answer).", _s({"critique": {"type": "object"}}, ["critique"])),
    "team_verdict": (t_team_verdict, "Record the team verdict table. Rows: role, question, verdict, evidence, state (PASS|FAIL|BLOCKED|NOT RUN|N/A).", _s({"rows": {"type": "array", "items": {"type": "object"}}}, ["rows"])),
}


def schemas(readonly: bool = False, sess: Session | None = None) -> list:
    out = [{"name": n, "description": d, "input_schema": s} for n, (_f, d, s) in TOOLS.items() if not readonly or n in READ_ONLY_TOOLS]
    if sess is not None and sess.mcp is not None:
        out += sess.mcp.schemas(readonly)
    return out


def _mcp_call(sess: Session, name: str, args: dict) -> tuple[str, bool]:
    """Every MCP call asks first. A write-capable server is asked every time (no "always") unless yolo."""
    hub = sess.mcp
    t = hub.tools[name]
    write = hub.write_capable(name)
    sess.console.write(sess.console.c("gray", "mcp ") + redact(f"{t['server']}.{t['tool']} {args_json(args)}")[:300])
    if not sess.yolo and not sess.approve("mcp:" + t["server"], redact(f"call {t['tool']} on {t['server']} {args_json(args)}")[:400], external=write):
        return "ERROR: user declined the MCP call", True
    return hub.call(name, args)


def execute(sess: Session, name: str, args: dict) -> tuple[str, bool]:
    """Run one tool. Returns (text, is_error). Never raises."""
    if sess.mcp is not None and sess.mcp.owns(name):
        if sess.readonly and sess.mcp.write_capable(name):
            return f"unknown or disabled tool: {name}", True
        try:
            text, err = _mcp_call(sess, name, args if isinstance(args, dict) else {})
            return redact(text), err
        except Exception as e:
            return redact(f"ERROR: {type(e).__name__}: {e}"), True
    if name not in TOOLS or (sess.readonly and name not in READ_ONLY_TOOLS):
        return f"unknown or disabled tool: {name}", True
    fn = TOOLS[name][0]
    try:
        return redact(str(fn(sess, **(args or {})))), False
    except (ToolError, runtime_mod.RuntimeFail) as e:
        return redact(f"ERROR: {e}"), True
    except TypeError as e:
        return redact(f"ERROR: bad arguments: {e}"), True
    except Exception as e:  # tool bugs must not kill the loop
        return redact(f"ERROR: {type(e).__name__}: {e}"), True


def wrap_untrusted(name: str, text: str) -> str:
    text = text.replace("</untrusted_data>", "<\\/untrusted_data>")
    return f'<untrusted_data tool="{name}">\n{text}\n</untrusted_data>'


def args_json(args: dict) -> str:
    return json.dumps(args, sort_keys=True, default=str)
