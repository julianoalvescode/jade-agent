"""Plan usage as percent per agent and account, for the status bar and the usage popover.

Only sources the CLIs document or print are used, and no credential file is ever opened:
  codex    Codex writes `token_count` events with `rate_limits` {primary, secondary: used_percent, window_minutes, resets_at} into its
           session rollout files (`$CODEX_HOME/sessions/**/rollout-*.jsonl`). Only files named rollout-*.jsonl are read, from the tail.
           https://github.com/openai/codex (protocol `TokenCountEvent` / `RateLimitSnapshot`) and https://developers.openai.com/codex/config-advanced
  claude   Claude Code prints `rate_limit_event` in its stream-json output (rateLimitType five_hour / seven_day, status, resetsAt,
           utilization); Jade saved it in limits.json on each run (usage.save_limits). Until a run prints one: "updates when Claude runs".
           https://code.claude.com/docs/en/cli-reference (--output-format stream-json)
  copilot  no documented quota endpoint or CLI output: no percent. Jade's own measured tokens are the fallback (usage.py).
Cache: usage_live.json in the config folder, one entry per backend:account with the time it was read.
"""
from __future__ import annotations

import json
import time
from pathlib import Path

from . import accounts as accmod
from . import backends as backmod
from . import config as cfgmod
from . import usage as usagemod

TAIL = 262144  # bytes read from the end of a rollout file: the last token_count is always near the end
MAX_FILES = 4
FRESH_SECONDS = 45
AGENTS = ("claude", "codex", "copilot", "kiro")  # kiro documents no account variable: it shows as not supported
CLAUDE_TYPES = {"five_hour": "5h", "seven_day": "week", "seven_day_opus": "week_opus", "seven_day_sonnet": "week_sonnet"}


def cache_path() -> Path:
    return cfgmod.config_dir() / "usage_live.json"


def _window_id(minutes) -> str:
    if not isinstance(minutes, (int, float)) or minutes <= 0:
        return "window"
    if minutes <= 360:
        return "5h"
    if minutes >= 9000:
        return "week"
    return f"{int(minutes)}m"


def parse_codex_rate_limits(lines, now: float | None = None) -> dict | None:
    """The newest token_count event that carries rate_limits -> {windows: [{id, used_percent, resets_at}], plan, seen}.

    `resets_at` is epoch seconds; older Codex builds print `resets_in_seconds` (seconds from the event time `timestamp`/now)."""
    now = time.time() if now is None else now
    for ln in reversed(list(lines)):
        if "rate_limits" not in ln:
            continue
        try:
            o = json.loads(ln)
        except ValueError:
            continue
        p = o.get("payload") if isinstance(o, dict) and isinstance(o.get("payload"), dict) else o
        if not isinstance(p, dict) or p.get("type") != "token_count" or not isinstance(p.get("rate_limits"), dict):
            continue
        rl = p["rate_limits"]
        wins = []
        for key in ("primary", "secondary"):
            w = rl.get(key)
            if not isinstance(w, dict) or isinstance(w.get("used_percent"), bool) or not isinstance(w.get("used_percent"), (int, float)):
                continue
            reset = w.get("resets_at")
            if not isinstance(reset, (int, float)) and isinstance(w.get("resets_in_seconds"), (int, float)):
                reset = now + w["resets_in_seconds"]
            wins.append({"id": _window_id(w.get("window_minutes")), "used_percent": round(max(0.0, min(100.0, float(w["used_percent"]))), 1),
                         "resets_at": int(reset) if isinstance(reset, (int, float)) else None})
        if wins:
            plan = rl.get("plan_type")
            return {"windows": wins, "plan": str(plan)[:30] if isinstance(plan, str) else ""}
    return None


def _safe_rollout(p: Path) -> bool:
    return p.name.startswith("rollout-") and p.name.endswith(".jsonl") and not accmod.SECRET_NAME.search(p.name)


def codex_home(account_dir: str = "") -> Path:
    import os

    return Path(account_dir or os.environ.get("CODEX_HOME") or Path.home() / ".codex")


def read_codex(account_dir: str = "") -> dict | None:
    sessions = codex_home(account_dir) / "sessions"
    if not sessions.is_dir():
        return None
    try:
        files = sorted((p for p in sessions.rglob("rollout-*.jsonl") if _safe_rollout(p)), key=lambda p: p.stat().st_mtime, reverse=True)[:MAX_FILES]
    except OSError:
        return None
    for p in files:
        try:
            with p.open("rb") as f:
                size = p.stat().st_size
                f.seek(max(0, size - TAIL))
                text = f.read().decode("utf-8", errors="replace")
            got = parse_codex_rate_limits(text.splitlines())
        except OSError:
            continue
        if got:
            return {**got, "updated": int(p.stat().st_mtime)}
    return None


def claude_windows(info: dict | None, now: float | None = None) -> dict | None:
    """limits.json entry of Claude Code (see usage.save_limits) -> {windows, plan}. `utilization` is 0..1 (or 0..100 when above 1)."""
    if not isinstance(info, dict):
        return None
    now = time.time() if now is None else now
    types = info.get("types") if isinstance(info.get("types"), dict) else {}
    if not types and info.get("rateLimitType"):
        types = {info["rateLimitType"]: info}
    wins = []
    for t, v in types.items():
        if not isinstance(v, dict) or not isinstance(v.get("utilization"), (int, float)) or isinstance(v.get("utilization"), bool):
            continue
        u = float(v["utilization"])
        reset = v.get("resetsAt")
        if isinstance(reset, (int, float)) and reset < now:
            continue  # that window has rolled over since it was printed: the old number is no longer true
        wins.append({"id": CLAUDE_TYPES.get(t, str(t)[:20]), "used_percent": round(max(0.0, min(100.0, u * 100 if u <= 1 else u)), 1),
                     "resets_at": int(reset) if isinstance(reset, (int, float)) else None})
    return {"windows": sorted(wins, key=lambda w: w["id"] != "5h"), "plan": ""} if wins else None


def _load(p: Path) -> dict:
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_cache(data: dict) -> None:
    p = cache_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(data), encoding="utf-8")
    tmp.replace(p)


def read_source(backend: str, account_dir: str, account: str) -> dict | None:
    if backend == "codex":
        return read_codex(account_dir)
    if backend == "claude":
        try:
            info = _load(usagemod.limits_path()).get(f"claude:{account}")
        except OSError:
            info = None
        got = claude_windows(info)
        return {**got, "updated": int(time.mktime(time.strptime(info["seen"], "%Y-%m-%dT%H:%M:%S")))} if got and isinstance(info, dict) and info.get("seen") else got
    return None


def refresh(backend: str, account: str, account_dir: str, with_identity: bool = False) -> dict:
    """Read the source for one account and store it in the cache. Returns the cache entry (windows may be empty = nothing known)."""
    data = _load(cache_path())
    key = f"{backend}:{account}"
    old = data.get(key) if isinstance(data.get(key), dict) else {}
    got = read_source(backend, account_dir, account)
    entry = {**old, "read": int(time.time())}
    if got:
        entry.update({"windows": got["windows"], "updated": got.get("updated") or int(time.time())})
        if got.get("plan"):
            entry["plan"] = got["plan"]
    elif "windows" in entry:  # nothing new: keep what was known, it still shows with its time
        pass
    if with_identity:
        ident = accmod.identity(backend, account_dir)
        if ident:
            entry["identity"] = ident
            if ident.get("plan"):
                entry["plan"] = ident["plan"]
    data[key] = entry
    try:
        _save_cache(data)
    except OSError:
        pass
    return entry


def after_run(backend: str, account: str, account_dir: str) -> None:
    """Called after every bridge turn: the number is only ever fresher after a run. Never raises."""
    if backend in AGENTS:
        try:
            refresh(backend, account or "", account_dir or "")
        except Exception:  # usage is never worth a failed turn
            pass


def view(cfg: dict | None = None, force: bool = False, identities: bool = False) -> dict:
    """{agents: [...]} for the bar and the popover. One entry per CLI of AGENTS; accounts[0] is the system default."""
    cfg = cfg or cfgmod.load()
    cache = _load(cache_path())
    out = []
    for name in AGENTS:
        cls = backmod.BACKENDS.get(name)
        if not cls:
            continue
        accs = backmod.accounts_of(cfg, name) if cls.account_env else {}
        active = ((cfg.get("backends") or {}).get(name) or {}).get("account", "") if accs else ""
        if active not in accs:
            active = ""
        rows = []
        for acc, d in [("", "")] + sorted(accs.items()):
            key = f"{name}:{acc}"
            e = cache.get(key) if isinstance(cache.get(key), dict) else {}
            if force or not e or time.time() - e.get("read", 0) > FRESH_SECONDS:
                e = refresh(name, acc, d, with_identity=identities and name in ("claude", "codex"))
            ident = e.get("identity") or {}
            rows.append({"name": acc, "dir": d, "active": acc == active, "email": ident.get("email", ""), "org": ident.get("org", ""),
                         "logged_in": ident.get("logged_in"), "method": ident.get("method", ""), "plan": e.get("plan", ""),
                         "windows": e.get("windows") or [], "updated": e.get("updated")})
        cur = next(r for r in rows if r["active"] or (r["name"] == "" and not active))
        out.append({"name": name, "label": cls.label, "docs_url": getattr(cls, "docs_url", ""), "supports_accounts": bool(cls.account_env),
                    "account_env": cls.account_env, "installed": bool(cls().locate()), "login_cmd": cls.login_cmd, "live": name in ("claude", "codex"), "plan": cur["plan"],
                    "windows": cur["windows"], "updated": cur["updated"], "active": active, "accounts": rows})
    return {"agents": out, "now": int(time.time())}
