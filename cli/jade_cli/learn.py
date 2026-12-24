"""Jade's closed learning loop: candidate skills, skill patches, memory nudges and the user profile.

Nothing here goes live on its own:
  * a drafted skill is written only to `<scope>/skills/candidates/<name>/SKILL.md` and needs `approve` to move to `<scope>/skills/<name>/`;
  * a patch to an existing skill is stored as a proposal (`<project>/.jade/skills/patches/<id>.json`) and applied only on `approve`;
  * a memory suggestion is only a suggestion; `memory_save` (the user's Save) writes it through skills/jade-memory.
Scopes: "project" = `<root>/.jade/skills`, "user" = `~/.jade/skills` (override the home with JADE_USER_DIR). Every write goes through
`safe_child`, so a bad name can never leave those folders. Drafts follow the agentskills.io layout (folder/SKILL.md with name + description
frontmatter) and add `triggers:`. All text is redacted, and text that looks like a secret is refused.
"""
from __future__ import annotations

import difflib
import hashlib
import json
import os
import re
import shutil
import time
import unicodedata
from pathlib import Path

from .safety import redact
from .skills import NAME_RE, find_skill, parse_frontmatter

RESERVED = {"candidates", "patches"}
SCOPES = ("project", "user")
MAX_SKILL_CHARS = 60_000
MAX_COPY_BYTES = 5_000_000
MAX_PATCHES = 20
MANY_CALLS = 8  # a task with this many tool calls counts as complex
FIX_MIN_CALLS = 4
CONFIRM_MIN_CALLS = 3
INTERNAL_TOOLS = {"set_phase", "team_critique", "team_verdict", "load_skill", "read_reference"}
POSITIVE = re.compile(r"(?i)\b(it works|it worked|works now|that worked|that fixed|fixed it|perfect|funcionou|deu certo|resolveu|perfeito|ficou bom)\b")
IGNORED_WARN = re.compile(r"(?i)cancel|interrupt|max_tokens|budget|steer")
STOP = set("""the a an to of for and in on with it is this that please can you i we my our me do make fix add use run update create need want how what why
when where from into your are was be as at by or not but if then so o a os as de da do das dos para com um uma e em no na por que eu meu minha fazer favor pode
voce nos ao aos se mais mas""".split())
DEFAULTS = {"auto_skills": True, "nudge_every": 5}


# -- folders ---------------------------------------------------------------------------------------
def user_base() -> Path:
    env = os.environ.get("JADE_USER_DIR")
    return Path(env) if env else Path.home() / ".jade"


def skills_base(root, scope: str) -> Path:
    if scope not in SCOPES:
        raise ValueError("scope must be project or user")
    return Path(root) / ".jade" / "skills" if scope == "project" else user_base() / "skills"


def check_name(name) -> str:
    if not isinstance(name, str) or not NAME_RE.match(name) or name in RESERVED:
        raise ValueError("bad skill name")
    return name


def safe_child(base: Path, *parts: str) -> Path:
    p = base.joinpath(*parts).resolve()
    if base.resolve() not in p.parents:
        raise ValueError("path outside the allowed folder")
    return p


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8", newline="\n")
    os.replace(tmp, path)


def _sha(text: str) -> str:
    return hashlib.sha1(text.encode("utf-8")).hexdigest()


# -- settings --------------------------------------------------------------------------------------
def clean_settings(req: dict, cur: dict) -> dict:
    out = dict(cur)
    if "auto_skills" in req:
        if not isinstance(req["auto_skills"], bool):
            raise ValueError("auto_skills must be true or false")
        out["auto_skills"] = req["auto_skills"]
    if "nudge_every" in req:
        n = req["nudge_every"]
        if isinstance(n, bool) or not isinstance(n, int) or not 0 <= n <= 50:
            raise ValueError("nudge_every must be a whole number from 0 (off) to 50")
        out["nudge_every"] = n
    return out


def settings_from_cfg(cfg: dict) -> dict:
    try:
        return clean_settings({"auto_skills": cfg.get("learn_auto_skills", True), "nudge_every": cfg.get("learn_nudge_every", 5)}, DEFAULTS)
    except ValueError:
        return dict(DEFAULTS)


# -- what happened in a turn -----------------------------------------------------------------------
class Tap:
    """Counts the tool calls and failures of the current turn. Attached to the console, so it works for the terminal and the engine."""

    def __init__(self):
        self.reset()

    def reset(self):
        self.calls: list[tuple[str, str]] = []
        self.warns: list[str] = []
        self.order: list[str] = []  # "c" call, "w" failure
        self.skills: list[str] = []

    def on_call(self, name, detail=""):
        name, detail = str(name), str(detail or "")
        self.calls.append((name, detail))
        self.order.append("c")
        if name == "load_skill":
            try:
                s = json.loads(detail).get("name")
            except (ValueError, AttributeError):
                s = None
            if isinstance(s, str) and NAME_RE.match(s) and s not in self.skills:
                self.skills.append(s)

    def on_status(self, kind, text):
        text = str(text or "")
        if kind in ("warn", "err") and not IGNORED_WARN.search(text):
            self.warns.append(redact(text.splitlines()[0] if text else "")[:200])
            self.order.append("w")

    def snapshot(self) -> "Tap":
        t = Tap()
        t.calls, t.warns, t.order, t.skills = list(self.calls), list(self.warns), list(self.order), list(self.skills)
        return t

    @property
    def fixed_after_failure(self) -> bool:
        return "w" in self.order and "c" in self.order[self.order.index("w"):]


def attach(console) -> Tap:
    """Wrap console.tool_call and console.status once; return the tap."""
    tap = getattr(console, "_learn_tap", None)
    if tap is not None:
        return tap
    tap = Tap()
    orig_status = console.status
    if hasattr(console, "tool_call"):
        orig_call = console.tool_call
    else:  # the terminal console prints tool calls through write(); keep that exact line
        def orig_call(name, detail=""):
            console.write(console.c("magenta", "\u00bb ", bold=True) + console.c("cyan", name) + console.c("gray", " " + detail[:120]))

    def tool_call(name, detail=""):
        tap.on_call(name, detail)
        return orig_call(name, detail)

    def status(kind, text):
        tap.on_status(kind, text)
        return orig_status(kind, text)

    console.tool_call, console.status, console._learn_tap = tool_call, status, tap
    return tap


def should_draft(stats: Tap, status: str, user_text: str, prev: dict | None) -> tuple[str, Tap | None, str]:
    """(reason, stats to draft from, task text). Empty reason = do not draft."""
    if status != "done":
        return "", None, ""
    n = len(stats.calls)
    if n >= MANY_CALLS:
        return "many tool calls", stats, ""
    if n >= FIX_MIN_CALLS and stats.fixed_after_failure:
        return "fix after a failure", stats, ""
    if prev and len(user_text) <= 160 and POSITIVE.search(user_text) and len(prev["stats"].calls) >= CONFIRM_MIN_CALLS and prev["status"] == "done":
        return "you said it worked", prev["stats"], prev["task"]
    return "", None, ""


# -- drafting a skill ------------------------------------------------------------------------------
def _fold(text: str) -> str:
    return unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()


def keywords(text: str, n: int = 5) -> list[str]:
    out: list[str] = []
    for w in re.findall(r"[a-z0-9]{3,}", _fold(text)):
        if w not in STOP and w not in out:
            out.append(w)
    return out[:n]


def slug(task: str) -> str:
    name = "-".join(keywords(task, 4))[:40].strip("-")
    if not name or name in RESERVED:
        name = "task-" + _sha(task)[:6]
    return name


def _arg(detail: str) -> str:
    try:
        d = json.loads(detail)
    except ValueError:
        d = None
    if isinstance(d, dict):
        for k in ("path", "file_path", "command", "cmd", "query", "pattern", "url", "name"):
            if isinstance(d.get(k), str) and d[k]:
                return d[k].strip().splitlines()[0][:80]
        return ""
    return detail.strip().splitlines()[0][:80] if detail.strip() else ""


def steps_from(calls: list[tuple[str, str]], limit: int = 12) -> list[str]:
    steps: list[str] = []
    last, count = None, 0
    for name, detail in calls:
        if name in INTERNAL_TOOLS:
            continue
        a = _arg(detail)
        line = f"`{name}`" + (f" on `{a}`" if a else "")
        if line == last:
            count += 1
            steps[-1] = f"{line} (x{count})"
            continue
        last, count = line, 1
        steps.append(line)
    return steps[:limit]


def draft_skill(task: str, stats: Tap, reason: str, now: str | None = None) -> tuple[str, str]:
    # shortcut: the draft is a template from the tool trace, not a model-written summary; the user edits it before approving
    task1 = redact((task or "").strip().splitlines()[0] if (task or "").strip() else "a task")[:140]
    name = slug(task1)
    kws = keywords(task1)
    trig = ", ".join(kws) or name
    desc = f"{task1.rstrip('.')}. Use when the task involves {trig}."[:300]
    steps = steps_from(stats.calls)
    lines = [f"# {task1[:80]}", "", "## When to use", f"- {task1}", f"- Drafted from a real session ({reason}).", "", "## Steps"]
    lines += [f"{i}. {s}" for i, s in enumerate(steps or ["(no tool steps recorded; write the steps here)"], 1)]
    if stats.warns:
        lines += ["", "## Watch out"] + [f"- {redact(w)[:160]}" for w in dict.fromkeys(stats.warns)][:5]
    lines += ["", "## Before you rely on this", "Jade drafted this from one session. Review and edit it; it is not active until you approve it.", ""]
    day = (now or time.strftime("%Y-%m-%d"))[:10]
    fm = ["---", f"name: {name}", f"description: {desc}", f"triggers: {trig}", "metadata:", "  origin: jade-learn", f"  created: {day}", "---", ""]
    return name, "\n".join(fm + lines)


def validate_skill(name: str, text: str) -> None:
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_SKILL_CHARS:
        raise ValueError("skill text is empty or too long")
    if redact(text) != text:
        raise ValueError("the text looks like it contains a secret; remove it first")
    meta, body = parse_frontmatter(text)
    if meta.get("name") != name:
        raise ValueError("frontmatter name must match the skill folder name")
    if not meta.get("description") or len(meta["description"]) > 1024:
        raise ValueError("frontmatter needs a description (max 1024 characters)")
    if not body.strip():
        raise ValueError("the skill has no body")


# -- candidates ------------------------------------------------------------------------------------
def candidates_dir(root, scope: str) -> Path:
    return skills_base(root, scope) / "candidates"


def write_candidate(root, scope: str, name: str, text: str, overwrite: bool = False) -> Path:
    check_name(name)
    validate_skill(name, text)
    d = safe_child(candidates_dir(root, scope), name)
    if (d / "SKILL.md").exists() and not overwrite:
        raise ValueError("a candidate with this name already exists")
    _write(d / "SKILL.md", text)
    return d


def name_taken(root, name: str) -> bool:
    return find_skill(Path(root), name) is not None or any((candidates_dir(root, s) / name).exists() or (skills_base(root, s) / name).exists() for s in SCOPES)


def list_candidates(root) -> list[dict]:
    rows = []
    for scope in SCOPES:
        for p in sorted(candidates_dir(root, scope).glob("*/SKILL.md")):
            if not NAME_RE.match(p.parent.name):
                continue
            text = p.read_text(encoding="utf-8", errors="replace")
            meta, _ = parse_frontmatter(text)
            m = re.search(r"(?m)^\s+created:\s*(\S+)", text)
            rows.append({"name": p.parent.name, "scope": scope, "description": meta.get("description", "")[:600], "triggers": meta.get("triggers", "")[:200],
                         "created": m.group(1) if m else "", "text": text[:MAX_SKILL_CHARS]})
    return rows


def approve_candidate(root, scope: str, name: str) -> Path:
    check_name(name)
    src = safe_child(candidates_dir(root, scope), name)
    f = src / "SKILL.md"
    if not f.is_file():
        raise ValueError("no such candidate")
    validate_skill(name, f.read_text(encoding="utf-8"))
    if find_skill(Path(root), name) is not None:
        raise ValueError("a skill with this name already exists; rename the candidate first")
    live = safe_child(skills_base(root, scope), name)
    if live.exists():
        raise ValueError("a skill with this name already exists; rename the candidate first")
    shutil.copytree(src, live)
    shutil.rmtree(src)
    return live


def reject_candidate(root, scope: str, name: str) -> None:
    check_name(name)
    src = safe_child(candidates_dir(root, scope), name)
    if not (src / "SKILL.md").is_file():
        raise ValueError("no such candidate")
    shutil.rmtree(src)


# -- patches to existing skills --------------------------------------------------------------------
PIT = "## Learned pitfalls"


def patches_dir(root) -> Path:
    return skills_base(root, "project") / "patches"


def add_lessons(text: str, lessons: list[str]) -> str:
    new = [f"- {l}" for l in lessons if l and l not in text]
    if not new:
        return text
    if PIT in text:
        return text.replace(PIT, PIT + "\n" + "\n".join(new), 1)
    return text.rstrip("\n") + f"\n\n{PIT}\n" + "\n".join(new) + "\n"


def propose_patches(root, stats: Tap, task: str = "") -> list[dict]:
    """One proposal per skill that was loaded in a turn that hit problems. Never edits the skill."""
    made = []
    if not stats.warns:
        return made
    d = patches_dir(root)
    if len(list(d.glob("*.json"))) >= MAX_PATCHES:
        return made
    lessons = [f"Seen while using this skill: {w[:150]}" for w in dict.fromkeys(stats.warns)][:5]
    for skill in stats.skills[:2]:
        p = find_skill(Path(root), skill)
        if p is None:
            continue
        old = p.read_text(encoding="utf-8", errors="replace")
        new = add_lessons(old, lessons)
        if new == old:
            continue
        pid = _sha(skill + new)[:12]
        f = d / f"{pid}.json"
        if f.exists():
            continue
        _write(f, json.dumps({"id": pid, "skill": skill, "source": str(p), "base_sha": _sha(old), "old": old, "new": new,
                              "reason": f"{len(stats.warns)} problem(s) while this skill was loaded", "task": redact(task)[:140], "created": time.strftime("%Y-%m-%d")}))
        made.append({"id": pid, "skill": skill})
    return made


def _load_patch(root, pid: str) -> dict:
    if not isinstance(pid, str) or not re.fullmatch(r"[0-9a-f]{12}", pid):
        raise ValueError("bad patch id")
    f = safe_child(patches_dir(root), pid + ".json")
    if not f.is_file():
        raise ValueError("no such patch")
    return json.loads(f.read_text(encoding="utf-8"))


def list_patches(root) -> list[dict]:
    rows = []
    for f in sorted(patches_dir(root).glob("*.json")):
        try:
            p = json.loads(f.read_text(encoding="utf-8"))
            diff = list(difflib.unified_diff(p["old"].splitlines(), p["new"].splitlines(), "a/SKILL.md", "b/SKILL.md", lineterm="", n=2))
            rows.append({"id": p["id"], "skill": p["skill"], "reason": p.get("reason", ""), "task": p.get("task", ""), "created": p.get("created", ""), "diff": diff[:200]})
        except (OSError, ValueError, KeyError):
            continue
    return rows


def approve_patch(root, pid: str) -> Path:
    p = _load_patch(root, pid)
    src = find_skill(Path(root), p["skill"])
    if src is None or _sha(src.read_text(encoding="utf-8", errors="replace")) != p["base_sha"]:
        raise ValueError("the skill changed since this patch was proposed; it was not applied")
    validate_skill(p["skill"], p["new"])
    live = skills_base(root, "project") / p["skill"]
    in_place = False
    for scope in SCOPES:
        try:
            src.resolve().relative_to(skills_base(root, scope).resolve())
            in_place, live = True, src.parent
            break
        except ValueError:
            pass
    if not in_place:  # a project, home or bundled skill: write an override copy under .jade/skills (it wins in skill_dirs)
        if sum(f.stat().st_size for f in src.parent.rglob("*") if f.is_file()) > MAX_COPY_BYTES:
            raise ValueError("the skill folder is too large to copy; edit it by hand")
        shutil.copytree(src.parent, safe_child(skills_base(root, "project"), p["skill"]), dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".git"))
        live = safe_child(skills_base(root, "project"), p["skill"])
    _write(live / "SKILL.md", p["new"])
    safe_child(patches_dir(root), pid + ".json").unlink()
    return live / "SKILL.md"


def reject_patch(root, pid: str) -> None:
    _load_patch(root, pid)
    safe_child(patches_dir(root), pid + ".json").unlink()


# -- user profile ----------------------------------------------------------------------------------
def profile_path() -> Path:
    return user_base() / "profile.json"


def clean_profile(p) -> dict:
    if not isinstance(p, dict):
        raise ValueError("profile must be an object")

    def one(k, n):
        v = p.get(k, "")
        if not isinstance(v, str) or len(v) > n or "\n" in v:
            raise ValueError(f"{k} must be one line of at most {n} characters")
        return v.strip()

    def many(k, count, n):
        v = p.get(k, [])
        if not isinstance(v, list) or len(v) > count or any(not isinstance(x, str) or len(x) > n or "\n" in x for x in v):
            raise ValueError(f"{k} must be a list of at most {count} short lines")
        return [x.strip() for x in v if x.strip()]

    out = {"language": one("language", 40), "style": one("style", 80), "tools": many("tools", 20, 40), "notes": many("notes", 20, 200)}
    if redact(json.dumps(out)) != json.dumps(out):
        raise ValueError("the profile looks like it contains a secret")
    return out


def load_profile() -> dict:
    try:
        return clean_profile(json.loads(profile_path().read_text(encoding="utf-8")))
    except (OSError, ValueError):
        return {"language": "", "style": "", "tools": [], "notes": []}


def save_profile(p) -> dict:
    out = clean_profile(p)
    _write(profile_path(), json.dumps(out, indent=2, ensure_ascii=False))
    return out


def apply_profile_value(field: str, value: str) -> dict:
    p = load_profile()
    value = (value or "").strip()
    if field in ("language", "style"):
        p[field] = value
    elif field == "tools":
        if value and value not in p["tools"]:
            p["tools"].append(value)
    elif field == "notes":
        if value and value not in p["notes"]:
            p["notes"].append(value)
    else:
        raise ValueError("unknown profile field")
    return save_profile(p)


def profile_brief(p: dict | None = None, limit: int = 500) -> str:
    p = p if p is not None else load_profile()
    parts = []
    if p["language"]:
        parts.append(f"language {p['language']}")
    if p["style"]:
        parts.append(f"style {p['style']}")
    if p["tools"]:
        parts.append("tools " + ", ".join(p["tools"]))
    parts += p["notes"]
    if not parts:
        return ""
    return redact("[user profile] " + "; ".join(parts))[:limit]


def with_profile(brief: str) -> str:
    pb = profile_brief()
    return f"{pb}\n\n{brief}" if pb else brief


# -- memory suggestions ----------------------------------------------------------------------------
DECISION = re.compile(r"(?i)\b(let'?s (use|go with)|we (will|decided|chose)|decided to|vamos (usar|de)|decidimos|a decis[aã]o [eé])\b")
PREFERENCE = re.compile(r"(?i)\b(i prefer|always|never|prefiro|sempre|nunca|don'?t (use|add)|n[aã]o (use|adicione))\b")
PT_WORDS = {"voce", "para", "nao", "uma", "isso", "como", "com", "que", "fazer", "pode", "por", "favor", "esta", "tem"}
TOOLS = ("pnpm", "npm", "yarn", "pip", "uv", "poetry", "pytest", "cargo", "go", "docker", "gh", "make", "dotnet", "mvn", "gradle")


def _sentence(text: str, rx: re.Pattern) -> str:
    for s in re.split(r"(?<=[.!?\n])\s+", text):
        if rx.search(s):
            return redact(s.strip())[:200]
    return ""


def suggest_memory(user_msgs: list[str], lessons: list[dict], calls: list[tuple[str, str]], profile: dict) -> list[dict]:
    """Deterministic suggestions: {kind: decision|lesson|preference, title, body, field?, value?}. At most 4."""
    out: list[dict] = []
    for m in user_msgs:
        s = _sentence(m, DECISION)
        if s:
            out.append({"kind": "decision", "title": s[:100], "body": s})
        s = _sentence(m, PREFERENCE)
        if s:
            out.append({"kind": "preference", "title": s[:100], "body": s, "field": "notes", "value": s})
    for l in lessons[-2:]:
        out.append({"kind": "lesson", "title": f"Lesson: {l['task'][:80]}", "body": f"Problem: {l['warn'][:160]}. Task finished after it: {l['task'][:140]}."})
    if len(user_msgs) >= 3:
        pt = sum(1 for m in user_msgs if len(set(re.findall(r"[a-z]+", _fold(m))) & PT_WORDS) >= 2)
        if pt * 2 >= len(user_msgs) and not profile["language"]:
            out.append({"kind": "preference", "title": "Reply in Portuguese", "body": "The user writes in Portuguese.", "field": "language", "value": "pt-BR"})
        if len(user_msgs) >= 4 and sum(map(len, user_msgs)) / len(user_msgs) < 60 and not profile["style"]:
            out.append({"kind": "preference", "title": "Keep answers short", "body": "The user writes short messages.", "field": "style", "value": "short, direct answers"})
    used = [t for n, d in calls if n in ("run_command", "bash", "Bash", "shell") for t in TOOLS if re.search(rf"\b{t}\b", d)]
    if used:
        top = max(set(used), key=used.count)
        if top not in profile["tools"]:
            out.append({"kind": "preference", "title": f"Uses {top}", "body": f"Commands in this session used {top}.", "field": "tools", "value": top})
    seen, res = set(), []
    for s in out:
        k = (s["kind"], s["title"])
        if k not in seen:
            seen.add(k)
            s["id"] = _sha(s["kind"] + s["title"])[:10]
            res.append(s)
    return res[:4]


def save_suggestion(root, kind: str, title: str, body: str = "", field: str | None = None, value: str | None = None) -> str:
    """The user's Save. decision/lesson go to jade-memory; preference goes to the profile (a field, or a note)."""
    from .memory_bridge import Memory

    if kind not in ("decision", "lesson", "preference"):
        raise ValueError("kind must be decision, lesson or preference")
    if not isinstance(title, str) or not title.strip() or len(title) > 200 or not isinstance(body, str) or len(body) > 2000:
        raise ValueError("title is required (max 200) and body at most 2000 characters")
    title, body = redact(title.strip()), redact(body)
    if kind == "preference":
        apply_profile_value(field or "notes", value or title)
        return "profile"
    mem = Memory(Path(root))
    if not mem.available:
        raise ValueError("jade-memory was not found")
    code, out = mem.call("add", kind, title, "--body", body, "--source", "jade-learn")
    if code != 0:
        raise ValueError((out.strip().splitlines() or ["memory add failed"])[-1][:200])
    return "memory"


# -- one learning state per session ----------------------------------------------------------------
class Learner:
    def __init__(self, root, console, settings: dict):
        self.root, self.settings = Path(root), dict(settings)
        self.tap = attach(console)
        self.turns = 0
        self.user_msgs: list[str] = []
        self.lessons: list[dict] = []
        self.calls: list[tuple[str, str]] = []
        self.prev: dict | None = None
        self.offered: set[str] = set()

    def begin(self) -> None:
        self.tap.reset()

    def end(self, task: str, status: str, final_text: str = "") -> list[dict]:
        """Run after each turn. Returns the events to show; writes only candidates and patch proposals."""
        s = self.tap.snapshot()
        self.tap.reset()
        self.turns += 1
        self.user_msgs = (self.user_msgs + [redact(task)[:400]])[-50:]
        self.calls = (self.calls + s.calls)[-200:]
        events: list[dict] = []
        if status == "done" and s.warns:
            self.lessons.append({"task": redact(task.strip().splitlines()[0] if task.strip() else "task"), "warn": s.warns[0]})
        if self.settings["auto_skills"]:
            reason, st, dtask = should_draft(s, status, task, self.prev)
            if reason:
                name, text = draft_skill(dtask or task, st, reason)
                if not name_taken(self.root, name):
                    write_candidate(self.root, "project", name, text)
                    events.append({"event": "learn_candidate", "name": name, "scope": "project", "reason": reason,
                                   "description": parse_frontmatter(text)[0].get("description", "")})
        for pr in propose_patches(self.root, s, task):
            events.append({"event": "skill_patch_proposed", **pr})
        self.prev = {"task": task, "stats": s, "status": status}
        n = self.settings["nudge_every"]
        if n and self.turns % n == 0:
            sug = self.suggestions()
            if sug:
                events.append({"event": "memory_suggest", "suggestions": sug, "final": False})
        return events

    def suggestions(self) -> list[dict]:
        sug = [s for s in suggest_memory(self.user_msgs, self.lessons, self.calls, load_profile()) if s["id"] not in self.offered]
        self.offered.update(s["id"] for s in sug)
        return sug
