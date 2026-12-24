"""Jade flows: history, quality gate matrix, doctor, OpenSpec helpers, team mode."""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

from . import __version__
from . import config as cfgmod
from . import skills as skills_mod
from .memory_bridge import Memory
from .safety import redact

TEAM_TASK = (
    "TEAM CRITIQUE ONLY. Do not edit files or run commands. Run lifecycle phases 0 to 4: read Context 360, "
    "intake, functional refinement, technical refinement (read code), design critique. Call set_phase as you go, "
    "then team_critique with the five core questions answered with evidence, then team_verdict with one row per "
    "selected role (state NOT RUN for roles that need a build). Task: "
)


TEAM_TASK_BRIDGE = (
    "TEAM CRITIQUE ONLY. Do not edit files or run commands that change anything. Run lifecycle phases 0 to 4: read Context 360, "
    "intake, functional refinement, technical refinement (read code), design critique. Print JADE-PHASE markers as you go, then one "
    "JADE-CRITIQUE line with the five core questions answered with evidence, then one JADE-VERDICT line with one row per selected "
    "role (state NOT RUN for roles that need a build). Task: "
)


# -- history -------------------------------------------------------------
def history_dir() -> Path:
    return cfgmod.config_dir() / "history"


def new_session_id() -> str:
    """A free history id (the file stem). A live session keeps it so every save rewrites the same file."""
    base = time.strftime("%Y%m%d-%H%M%S")
    sid, n = base, 1
    while (history_dir() / f"{sid}.json").exists():
        n += 1
        sid = f"{base}-{n}"
    return sid


def save_session(sess, agent, title: str, status: str, tags: list | None = None, session_id: str | None = None, backend: str = "") -> Path:
    d = history_dir()
    d.mkdir(parents=True, exist_ok=True)
    data = {
        "title": redact(title)[:200], "status": status, "version": __version__, "model": agent.provider.model,
        "time": time.strftime("%Y-%m-%dT%H:%M:%S"), "project": str(sess.root.name),
        "tokens_in": agent.usage.input_tokens, "tokens_out": agent.usage.output_tokens, "cost_estimate_usd": round(agent.cost, 6),
        "phase": sess.phase, "critique": sess.critique, "verdict": sess.verdict, "checks": sess.checks,
        "transcript": agent.transcript, "backend": backend, "root": str(sess.root),
        "thread_id": str(getattr(agent, "session_id", "") or ""),
    }
    if tags:
        data["tags"] = list(tags)
    p = d / ((session_id or time.strftime("%Y%m%d-%H%M%S")) + ".json")
    try:  # keep what other sessions and the app wrote into this file meanwhile (archived, unread messages)
        old = json.loads(p.read_text(encoding="utf-8"))
        data.update({k: old[k] for k in ("archived", "inbox") if k in old})
    except (OSError, ValueError, TypeError):
        pass
    tmp = p.with_suffix(".tmp")  # write then replace: a crash mid-save never truncates the previous copy
    tmp.write_text(redact(json.dumps(data, indent=1, default=str)), encoding="utf-8")
    tmp.replace(p)
    from . import recall

    recall.index_saved(p)  # cross-session recall; never raises
    return p


def list_history(limit: int = 20) -> list[Path]:
    d = history_dir()
    return sorted(d.glob("*.json"), reverse=True)[:limit] if d.is_dir() else []


def load_history(p: Path) -> dict:
    return json.loads(p.read_text(encoding="utf-8"))


# -- quality gate --------------------------------------------------------
def gate_matrix(last: dict | None) -> tuple[list[dict], str]:
    """Build the gate rows from the last session. PASS only with evidence."""
    if not last:
        return [{"role": "Gate", "question": "Is there a session?", "verdict": "NOT RUN", "evidence": "no history yet", "state": "NOT RUN"}], "NOT READY"
    rows = []
    checks = last.get("checks", [])
    if checks:
        bad = [c for c in checks if c.get("exit") != 0]
        rows.append({"role": "QA", "question": "Did the checks pass?", "verdict": "FAIL" if bad else "PASS",
                     "evidence": f"{len(checks)} command(s), {len(bad)} failed", "state": "FAIL" if bad else "PASS"})
    else:
        rows.append({"role": "QA", "question": "Did the checks pass?", "verdict": "NOT RUN", "evidence": "no command was run", "state": "NOT RUN"})
    crit = last.get("critique")
    rows.append({"role": "Tech Lead", "question": "Was the team critique written?", "verdict": "PASS" if crit else "NOT RUN",
                 "evidence": f"{len(crit or {})} answer(s)", "state": "PASS" if crit else "NOT RUN"})
    for r in last.get("verdict", []):
        rows.append({"role": r.get("role", "?"), "question": r.get("question", ""), "verdict": r.get("verdict", ""), "evidence": r.get("evidence", ""), "state": r.get("state", "")})
    rows.append({"role": "Scrum Master", "question": "Reached CLOSE?", "verdict": "PASS" if last.get("phase") == 7 else "NOT RUN",
                 "evidence": f"phase {last.get('phase')}", "state": "PASS" if last.get("phase") == 7 else "NOT RUN"})
    states = {r["state"].upper() for r in rows}
    ready = "READY" if "FAIL" not in states and "BLOCKED" not in states and "NOT RUN" not in states else "NOT READY"
    return rows, ready


# -- doctor --------------------------------------------------------------
def _root_of(text: str) -> str:
    m = re.search(r"\"db\"\s*:\s*\"([^\"]+)\"", text)
    return m.group(1).replace("\\\\", "\\") if m else " ".join(text.split())[:120]

def doctor_checks(root: Path, cfg: dict) -> list[dict]:
    out = []

    def add(name, state, detail):
        out.append({"check": name, "role": name, "question": "", "verdict": state, "evidence": detail, "state": state})

    v = sys.version_info
    add("python", "PASS" if v >= (3, 10) else "FAIL", f"{v.major}.{v.minor}.{v.micro}")
    add("git", "PASS" if shutil.which("git") else "FAIL", shutil.which("git") or "not on PATH")
    prov = cfg.get("provider", "anthropic")
    key, src = cfgmod.resolve_key(prov)
    add(f"key:{prov}", "PASS" if key else "BLOCKED", f"present via {src}" if key else "missing (set ANTHROPIC_API_KEY / OPENAI_API_KEY / JADE_API_KEY)")
    found = skills_mod.list_skills(root)
    names = {s["name"] for s in found}
    need = {"jade-workflow", "jade-openspec"}
    add("skills", "PASS" if need <= names else "FAIL", f"{len(found)} found; core {'ok' if need <= names else 'missing ' + ', '.join(sorted(need - names))}")
    mem = Memory(root)
    if mem.available:
        code, text = mem.call("where")
        add("memory", "PASS" if code == 0 else "FAIL", _root_of(text))
    else:
        add("memory", "FAIL", "jade-memory skill not found")
    add("openspec", "PASS" if shutil.which("openspec") else "NOT RUN", shutil.which("openspec") or "CLI not installed (npm i -g @fission-ai/openspec); file mode works")
    add("ripgrep", "PASS" if shutil.which("rg") else "N/A", "rg" if shutil.which("rg") else "not installed; Python search is used")
    add("config", "PASS", str(cfgmod.config_path()))
    return out


# -- OpenSpec ------------------------------------------------------------
def spec_status(root: Path) -> list[str]:
    base = root / "openspec" / "changes"
    if not base.is_dir():
        return ["no openspec/changes folder (run `jade spec propose <name>`)"]
    lines = []
    for d in sorted(p for p in base.iterdir() if p.is_dir() and p.name != "archive"):
        tasks = (d / "tasks.md").read_text(encoding="utf-8", errors="replace") if (d / "tasks.md").is_file() else ""
        done = len(re.findall(r"- \[x\]", tasks, re.I))
        total = done + len(re.findall(r"- \[ \]", tasks))
        lines.append(f"{d.name}: {done}/{total} tasks")
    return lines or ["no open changes"]


_NAME = re.compile(r"^[a-z0-9][a-z0-9-]{1,60}$")


def spec_propose(root: Path, name: str) -> list[str]:
    if not _NAME.match(name):
        raise ValueError("change name must be kebab-case (a-z, 0-9, -)")
    d = root / "openspec" / "changes" / name
    if d.exists():
        raise FileExistsError(f"change already exists: {name}")
    (d / "specs").mkdir(parents=True)
    files = {
        "proposal.md": "## Why\n\n## What changes\n\n## Impact\n\n## Out of scope\n",
        "design.md": "## Team critique\n\n## Decisions\n\n## Pillars\n",
        "tasks.md": "- [ ] 1. \n",
    }
    for fname, body in files.items():
        (d / fname).write_text(body, encoding="utf-8")
    return [str(d / f) for f in files]


def spec_cli(root: Path, *args: str) -> tuple[int, str]:
    exe = shutil.which("openspec")
    if not exe:
        return 127, "openspec CLI not installed"
    try:
        p = subprocess.run([exe, *args], cwd=str(root), capture_output=True, stdin=subprocess.DEVNULL, text=True, timeout=60, encoding="utf-8", errors="replace")
        return p.returncode, redact(p.stdout + p.stderr)
    except (OSError, subprocess.TimeoutExpired) as e:
        return 1, str(e)


