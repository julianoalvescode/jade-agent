"""Usage page data: what Jade measured per backend, per day and per week, plus plan limits where a CLI prints them.

- `usage.jsonl` in the config folder: one line per bridge turn {t, backend, account, model, in, out, cost, est}. No prompt text.
- `limits.json`: the last plan-limit info a CLI printed (today only Claude Code prints it, in its stream-json events).
  Every other CLI shows "not exposed by this CLI": Jade never reads a CLI's own files or tokens to find limits.
- The API-key path (no bridge) is read from the saved sessions in history/ (tokens and estimated cost per session, dated by save time).
Tokens flagged `est` are Jade's own estimate (characters / 4) because that CLI prints no usage.
"""
from __future__ import annotations

import json
import time
from datetime import date, datetime, timedelta

from . import config as cfgmod

MAX_LINES = 50000
LIMITS_EXPOSED = ("claude",)  # CLIs that print plan-limit info Jade parses (see providers/bridge_claude.py)
NOT_EXPOSED = "not exposed by this CLI"


def ledger_path():
    return cfgmod.config_dir() / "usage.jsonl"


def limits_path():
    return cfgmod.config_dir() / "limits.json"


def record(backend: str, account: str, model: str, tin: int, tout: int, cost: float, estimated: bool = False, limits: dict | None = None) -> None:
    """Append one turn. Raises OSError when the folder is not writable (callers ignore it: usage is never worth a failed turn)."""
    if not (tin or tout or cost):
        return
    row = {"t": time.strftime("%Y-%m-%dT%H:%M:%S"), "backend": str(backend)[:20], "account": str(account or "")[:60], "model": str(model or "")[:80],
           "in": int(tin), "out": int(tout), "cost": round(float(cost), 6), "est": bool(estimated)}
    p = ledger_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    with p.open("a", encoding="utf-8") as f:
        f.write(json.dumps(row) + "\n")
    if limits:
        save_limits(backend, account, limits)


def save_limits(backend: str, account: str, info: dict) -> None:
    p = limits_path()
    try:
        data = json.loads(p.read_text(encoding="utf-8")) if p.is_file() else {}
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    clean = {k: v for k, v in info.items() if isinstance(v, (str, int, float)) and not isinstance(v, bool)}
    key = f"{backend}:{account or ''}"
    seen = time.strftime("%Y-%m-%dT%H:%M:%S")
    prev = data.get(key) if isinstance(data.get(key), dict) else {}
    types = prev.get("types") if isinstance(prev.get("types"), dict) else {}  # one entry per window type (five_hour, seven_day): usage_live.py shows them as percent
    if isinstance(clean.get("rateLimitType"), str):
        types = {**types, clean["rateLimitType"]: {**clean, "seen": seen}}
    data[key] = {**clean, "seen": seen, "types": types}
    tmp = p.with_suffix(".tmp")
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp.write_text(json.dumps(data), encoding="utf-8")
    tmp.replace(p)


def read_rows() -> list[dict]:
    p = ledger_path()
    if not p.is_file():
        return []
    try:
        lines = p.read_text(encoding="utf-8", errors="replace").splitlines()[-MAX_LINES:]
    except OSError:
        return []
    rows = []
    for ln in lines:
        try:
            r = json.loads(ln)
        except ValueError:
            continue
        if isinstance(r, dict) and isinstance(r.get("t"), str) and isinstance(r.get("backend"), str):
            rows.append(r)
    return rows


def history_rows() -> list[dict]:
    """API-key sessions (and sessions with no backend) from the saved history. Bridge sessions are in the ledger instead."""
    from . import flows

    out = []
    for p in flows.list_history(2000):
        try:
            d = flows.load_history(p)
        except (OSError, ValueError):
            continue
        if d.get("backend") not in ("api", "", None):
            continue
        tin, tout = int(d.get("tokens_in") or 0), int(d.get("tokens_out") or 0)
        if tin or tout:
            out.append({"t": str(d.get("time") or ""), "backend": "api", "account": "", "model": str(d.get("model") or ""), "in": tin, "out": tout,
                        "cost": float(d.get("cost_estimate_usd") or 0), "est": False})
    return out


def _day(t: str) -> str:
    return t[:10]


def _week(d: str) -> str:
    y, w, _ = date.fromisoformat(d).isocalendar()
    return f"{y}-W{w:02d}"


def _add(acc: dict, r: dict) -> None:
    acc["in"] += int(r.get("in", 0))
    acc["out"] += int(r.get("out", 0))
    acc["cost"] = round(acc["cost"] + float(r.get("cost", 0)), 6)
    acc["turns"] += 1
    acc["estimated"] = acc["estimated"] or bool(r.get("est"))


def _zero() -> dict:
    return {"in": 0, "out": 0, "cost": 0.0, "turns": 0, "estimated": False}


def limits_view(backend: str, account: str = "") -> dict:
    if backend not in LIMITS_EXPOSED:
        return {"exposed": False, "text": NOT_EXPOSED}
    try:
        data = json.loads(limits_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    got = data.get(f"{backend}:{account}") if isinstance(data, dict) else None
    if not isinstance(got, dict):
        return {"exposed": True, "text": "this CLI prints limits in its event stream; none seen yet (run a turn)"}
    return {"exposed": True, "text": "", **got}


def aggregate(rows: list[dict] | None = None, today: date | None = None, days: int = 14, weeks: int = 8, accounts: dict | None = None) -> dict:
    """{backends: [{name, today, week, days: [{date,...}], weeks: [{week,...}], accounts: [{name, ...}], limits}], since, days, weeks}.

    `accounts` is {backend: [account names]} so an account with no turns still shows. Days with no turns are included (zeros)."""
    rows = list(read_rows() + history_rows()) if rows is None else rows
    today = today or date.today()
    day_keys = [(today - timedelta(days=i)).isoformat() for i in range(days - 1, -1, -1)]
    wk_keys = list(dict.fromkeys(_week((today - timedelta(days=i)).isoformat()) for i in range(weeks * 7 - 1, -1, -1)))
    week_start = (today - timedelta(days=6)).isoformat()
    per: dict[str, dict] = {}
    acc_days: dict[tuple, dict] = {}  # (backend, account) -> {day: totals}, for the history chart per account
    for r in rows:
        d = _day(r["t"])
        try:
            date.fromisoformat(d)
        except ValueError:
            continue
        b = per.setdefault(r["backend"], {"days": {}, "weeks": {}, "accounts": {}, "total": _zero()})
        _add(b["days"].setdefault(d, _zero()), r)
        _add(b["weeks"].setdefault(_week(d), _zero()), r)
        _add(b["accounts"].setdefault(r.get("account") or "", _zero()), r)
        _add(acc_days.setdefault((r["backend"], r.get("account") or ""), {}).setdefault(d, _zero()), r)
        _add(b["total"], r)
    for name, accs in (accounts or {}).items():
        b = per.setdefault(name, {"days": {}, "weeks": {}, "accounts": {}, "total": _zero()})
        for a in accs:
            b["accounts"].setdefault(a, _zero())
    out = []
    for name in sorted(per):
        b = per[name]
        wk = _zero()
        for d, v in b["days"].items():
            if week_start <= d <= today.isoformat():
                for k in ("in", "out", "turns"):
                    wk[k] += v[k]
                wk["cost"] = round(wk["cost"] + v["cost"], 6)
                wk["estimated"] = wk["estimated"] or v["estimated"]
        accs = [{"name": a or "default", "key": a, "limits": limits_view(name, a), **v, "days": [{"date": k, **acc_days.get((name, a), {}).get(k, _zero())} for k in day_keys]}
                for a, v in sorted(b["accounts"].items())]
        out.append({"name": name, "today": b["days"].get(today.isoformat(), _zero()), "week": wk, "total": b["total"],
                    "days": [{"date": k, **b["days"].get(k, _zero())} for k in day_keys],
                    "weeks": [{"week": k, **b["weeks"].get(k, _zero())} for k in wk_keys],
                    "accounts": accs, "limits": limits_view(name, accs[0]["key"] if len(accs) == 1 else "") if name != "api" else {"exposed": False, "text": "an API key has no plan limit"}})
    since = min((_day(r["t"]) for r in rows if r.get("t")), default="")
    return {"backends": out, "since": since, "days": days, "weeks": weeks, "generated": datetime.now().strftime("%Y-%m-%dT%H:%M:%S")}
