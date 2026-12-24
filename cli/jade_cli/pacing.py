"""Pacing: make a weekly (or 5 hour) plan limit last until it renews, and warn before it does not.

Everything numeric lives here (the desktop and `jade pace` only draw what this returns), so the math is tested once.

Data in:   get_usage(backend, account) -> {"windows": [{"id": "5h"|"week", "usedPercent", "resetsAt" (epoch s), "seen" (epoch s)}], "updatedAt"}
           The adapter reads the per-account usage cache of usage_live.py (Codex rate_limits, Claude rate_limit_event); it is the only reader.
Honesty:   when the CLI only reports on a run, the last known percent plus Jade's own measured tokens since then is shown as "estimated".
           A limit is never invented: with no window data and no plan budget the status is "unknown" and the person is asked for the plan once.
Math:      the window [reset - 7d, reset] is cut into local calendar days. A day's weight is 1 for a working day (times the optional weekday
           weight), 0 otherwise, scaled by how much of that day lies inside the window (a reset at 15:00 gives that day 15/24).
           cap = 100 - reserve. ideal(t) = cap * cumulative weight(t) / total weight. Day allowance = (cap - used at start of today) * today's weight
           / weight of the days left. Status compares used with ideal(now). Run-out time = the instant the weighted burn rate reaches 100%.
Alerts:    one per threshold per day, never in quiet hours (a quiet alert stays unsent and fires when the quiet hours end).
"""
from __future__ import annotations

import json
import os
import time
from datetime import date, datetime, timedelta, timezone

from . import config as cfgmod

WEEK_S = 7 * 86400
FIVE_H_S = 5 * 3600
LEVELS = ("on_track", "ahead", "way_over")
PLANS = ("pro", "max5x", "max20x", "team", "manual")
MAX_SAMPLES = 400

DEFAULTS = {
    "enabled": True,
    "lang": "auto",
    "work_days": [0, 1, 2, 3, 4],  # Monday = 0
    "holidays": False,  # pt-BR national holidays count as days off
    "reserve": 10,  # percent kept back
    "weights": {},  # {"0": 1.5}: weekday index -> multiplier of a working day
    "week_reset": {"weekday": 0, "time": "00:00"},  # only used for a manual budget with no reset time from the CLI
    "ahead_pp": 3,  # points above the ideal curve before "ahead of pace"
    "over_pp": 12,  # points above the ideal curve before "way over"
    "alerts": {"daily": [80, 100], "five_hour": 80, "projection": True, "quiet_from": "22:00", "quiet_to": "08:00",
               "desktop": True, "toast": True, "away": True},
    "economy": {"on": False, "cheap_model": ""},  # cheap_model: "provider/model" for the helper route while over pace
    "plans": {},  # "claude:work": {"plan": "max5x", "budget_tokens": 0, "used_percent": 0, "used_at": 0, "asked": true}
}


# -- storage ------------------------------------------------------------------------------------------------------------
def store_path():
    return cfgmod.config_dir() / "pacing.json"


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
    tmp.write_text(json.dumps(d), encoding="utf-8")
    tmp.replace(p)


def _num(v, lo, hi, default):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return default
    return min(hi, max(lo, f)) if f == f else default


def _hhmm(v, default):
    try:
        h, m = str(v).split(":")
        if 0 <= int(h) <= 23 and 0 <= int(m) <= 59:
            return f"{int(h):02d}:{int(m):02d}"
    except ValueError:
        pass
    return default


def clean_settings(raw) -> dict:
    """Validated settings: unknown keys dropped, numbers clamped, so a bad file or request cannot break the math."""
    raw = raw if isinstance(raw, dict) else {}
    d = json.loads(json.dumps(DEFAULTS))
    d["enabled"] = bool(raw.get("enabled", d["enabled"]))
    if raw.get("lang") in ("auto", "en", "pt"):
        d["lang"] = raw["lang"]
    wd = raw.get("work_days")
    if isinstance(wd, list):
        d["work_days"] = sorted({int(x) for x in wd if isinstance(x, (int, float)) and 0 <= int(x) <= 6})
    d["holidays"] = bool(raw.get("holidays", d["holidays"]))
    d["reserve"] = _num(raw.get("reserve"), 0, 50, d["reserve"])
    w = raw.get("weights")
    if isinstance(w, dict):
        d["weights"] = {str(k): _num(v, 0, 5, 1) for k, v in w.items() if str(k) in "0123456" and len(str(k)) == 1}
    wr = raw.get("week_reset")
    if isinstance(wr, dict):
        d["week_reset"] = {"weekday": int(_num(wr.get("weekday"), 0, 6, 0)), "time": _hhmm(wr.get("time"), "00:00")}
    d["ahead_pp"] = _num(raw.get("ahead_pp"), 0, 50, d["ahead_pp"])
    d["over_pp"] = max(d["ahead_pp"], _num(raw.get("over_pp"), 1, 100, d["over_pp"]))
    a = raw.get("alerts")
    if isinstance(a, dict):
        da = d["alerts"]
        if isinstance(a.get("daily"), list):
            da["daily"] = sorted({int(_num(x, 1, 300, 80)) for x in a["daily"]})[:4] or da["daily"]
        da["five_hour"] = _num(a.get("five_hour"), 1, 100, da["five_hour"])
        for k in ("projection", "desktop", "toast", "away"):
            if k in a:
                da[k] = bool(a[k])
        da["quiet_from"] = _hhmm(a.get("quiet_from"), da["quiet_from"])
        da["quiet_to"] = _hhmm(a.get("quiet_to"), da["quiet_to"])
    e = raw.get("economy")
    if isinstance(e, dict):
        d["economy"]["on"] = bool(e.get("on", False))
        cm = str(e.get("cheap_model") or "")[:120]
        d["economy"]["cheap_model"] = cm if cm == "" or "/" in cm else ""
    p = raw.get("plans")
    if isinstance(p, dict):
        for k, v in list(p.items())[:40]:
            if isinstance(k, str) and ":" in k and isinstance(v, dict):
                d["plans"][k[:80]] = {"plan": v.get("plan") if v.get("plan") in PLANS else "",
                                      "budget_tokens": int(_num(v.get("budget_tokens"), 0, 10**12, 0)),
                                      "used_percent": _num(v.get("used_percent"), 0, 100, 0),
                                      "used_at": _num(v.get("used_at"), 0, 4e9, 0), "asked": bool(v.get("asked"))}
    return d


def load_settings() -> dict:
    return clean_settings(_read().get("settings"))


def save_settings(patch: dict) -> dict:
    """Merge a partial settings object into the saved one (plans merge per key) and return the result."""
    cur = load_settings()
    patch = patch if isinstance(patch, dict) else {}
    merged = {**cur, **{k: v for k, v in patch.items() if k not in ("alerts", "economy", "plans", "week_reset")}}
    for k in ("alerts", "economy", "week_reset"):
        merged[k] = {**cur[k], **(patch.get(k) if isinstance(patch.get(k), dict) else {})}
    merged["plans"] = {**cur["plans"], **(patch.get("plans") if isinstance(patch.get("plans"), dict) else {})}
    clean = clean_settings(merged)
    data = _read()
    data["settings"] = clean
    _write(data)
    return clean


def load_state() -> dict:
    s = _read().get("state")
    s = s if isinstance(s, dict) else {}
    s.setdefault("sent", {})
    s.setdefault("snaps", {})
    return s


def save_state(state: dict) -> None:
    data = _read()
    data["state"] = state
    _write(data)


# -- calendar -----------------------------------------------------------------------------------------------------------
def _easter(y: int) -> date:
    a, b, c = y % 19, y // 100, y % 100
    d, e = b // 4, b % 4
    g = (8 * b + 13) // 25
    h = (19 * a + b - d - g + 15) % 30
    i, k = c // 4, c % 4
    m = (a + 11 * h) // 319
    r = (2 * e + 2 * i - k - h + m + 32) % 7
    mo = (h - m + r + 90) // 25
    return date(y, mo, (h - m + r + mo + 19) % 32)


def holidays_br(y: int) -> set:
    """pt-BR national holidays (fixed ones plus Good Friday). Optional: settings.holidays."""
    fixed = [(1, 1), (4, 21), (5, 1), (9, 7), (10, 12), (11, 2), (11, 15), (11, 20), (12, 25)]
    return {date(y, m, d) for m, d in fixed} | {_easter(y) - timedelta(days=2)}


def _mid(d: date, tz) -> float:
    """Epoch seconds of local midnight. tz None = the computer's zone. The offset is applied by timestamp(), so a 23 or 25 hour day is real."""
    return datetime(d.year, d.month, d.day, tzinfo=tz).timestamp()


def _day_weight(d: date, s: dict) -> float:
    if d.weekday() not in s["work_days"]:
        return 0.0
    if s["holidays"] and d in holidays_br(d.year):
        return 0.0
    return float(s["weights"].get(str(d.weekday()), 1))


def segments(start: float, end: float, tz, s: dict) -> list:
    """Local days that overlap [start, end]: {date, start, end, weight}. Falls back to weight 1 per day when every day is off."""
    d = datetime.fromtimestamp(start, tz).date()
    segs = []
    while True:
        ds, de = _mid(d, tz), _mid(d + timedelta(days=1), tz)
        if ds >= end:
            break
        a, b = max(ds, start), min(de, end)
        if b > a:
            segs.append({"date": d, "start": a, "end": b, "weight": _day_weight(d, s) * (b - a) / (de - ds), "full": (b - a) / (de - ds)})
        d += timedelta(days=1)
    if segs and sum(x["weight"] for x in segs) <= 0:
        for x in segs:
            x["weight"] = x["full"]
    return segs


def cum_weight(segs: list, t: float) -> float:
    tot = 0.0
    for x in segs:
        if t >= x["end"]:
            tot += x["weight"]
        elif t > x["start"]:
            tot += x["weight"] * (t - x["start"]) / (x["end"] - x["start"])
    return tot


def time_at_weight(segs: list, w: float) -> float | None:
    acc = 0.0
    for x in segs:
        if x["weight"] > 0 and acc + x["weight"] >= w:
            return x["start"] + (x["end"] - x["start"]) * (w - acc) / x["weight"]
        acc += x["weight"]
    return None


# -- the math -----------------------------------------------------------------------------------------------------------
def classify(used: float, ideal: float, s: dict, cap: float) -> str:
    delta = used - ideal
    if delta > s["over_pp"] or used >= 100:
        return "way_over"
    if delta > s["ahead_pp"] or used > cap:
        return "ahead"
    return "on_track"


def project(used: float, now: float, segs: list, end: float) -> dict:
    """When the weighted burn rate reaches 100%. {runout: ts|None, before_reset: bool, end_pct}."""
    total = sum(x["weight"] for x in segs)
    cw = cum_weight(segs, now)
    if used >= 100:
        return {"runout": now, "before_reset": True, "end_pct": 100.0}
    if used <= 0 or total <= 0 or cw < 0.02 * total:
        return {"runout": None, "before_reset": False, "end_pct": None}
    rate = used / cw
    target = cw + (100 - used) / rate
    if target >= total:
        return {"runout": None, "before_reset": False, "end_pct": min(100.0, rate * total)}
    return {"runout": time_at_weight(segs, target), "before_reset": True, "end_pct": 100.0}


def day_start_used(state: dict, key: str, used: float, reset: float, now: float, tz) -> tuple:
    """Track used% samples per window cycle. Returns (used at the start of today, samples [[t, pct]]). Mutates `state`."""
    snap = state["snaps"].get(key)
    today = datetime.fromtimestamp(now, tz).date().isoformat()
    if not isinstance(snap, dict) or abs(float(snap.get("reset", 0)) - reset) > 3600:
        snap = {"reset": reset, "day": today, "day_start": used, "last": used, "samples": []}
        state["snaps"][key] = snap
    if snap["day"] != today:
        snap["day"], snap["day_start"] = today, snap.get("last", used)
    snap["reset"] = reset
    sm = snap["samples"]
    if not sm or now - sm[-1][0] >= 600 or abs(sm[-1][1] - used) >= 0.5:
        sm.append([round(now), round(used, 2)])
        del sm[:-MAX_SAMPLES]
    snap["last"] = used
    return float(snap["day_start"]), sm


def week_status(used: float, reset: float, now: float, s: dict, tz, day_start: float, samples: list) -> dict:
    start = reset - WEEK_S
    segs = segments(start, reset, tz, s)
    total = sum(x["weight"] for x in segs) or 1.0
    cap = 100.0 - s["reserve"]
    ideal = cap * cum_weight(segs, now) / total
    level = classify(used, ideal, s, cap)
    today = next((x for x in segs if x["start"] <= now < x["end"]), None)
    left = sum(x["weight"] for x in segs if today and x["date"] >= today["date"])
    allowance = None
    if today and left > 0:
        allowance = max(0.0, (cap - min(day_start, cap)) * today["weight"] / left)
    today_used = max(0.0, used - day_start)
    can_use = None if allowance is None else max(0.0, min(allowance - today_used, 100 - used))
    pj = project(used, now, segs, reset)
    ideal_pts = [[start, 0.0]] + [[x["end"], round(cap * cum_weight(segs, x["end"]) / total, 2)] for x in segs]
    proj_pts = []
    if pj["end_pct"] is not None:
        proj_pts = [[now, round(used, 2)], [pj["runout"] if pj["runout"] else reset, round(pj["end_pct"], 2)]]
    return {"window": "week", "used": round(used, 2), "reset": reset, "start": start, "cap": cap, "ideal": round(ideal, 2), "delta": round(used - ideal, 2),
            "level": level, "today_used": round(today_used, 2), "allowance": None if allowance is None else round(allowance, 2),
            "can_use": None if can_use is None else round(can_use, 2), "today_off": bool(today and today["weight"] <= 0),
            "runout": pj["runout"], "runs_out": pj["before_reset"],
            "chart": {"start": start, "end": reset, "now": now, "cap": cap, "ideal": ideal_pts, "actual": [p for p in samples if start <= p[0] < round(now)] + [[round(now), round(used, 2)]], "projected": proj_pts}}


def five_hour_status(used: float, reset: float, now: float, s: dict) -> dict:
    start = reset - FIVE_H_S
    elapsed = max(1.0, now - start)
    runout = None
    if used > 0 and used < 100 and now < reset:
        t = start + elapsed * 100 / used
        runout = t if t < reset else None
    level = "way_over" if used >= 95 else ("ahead" if used >= s["alerts"]["five_hour"] else "on_track")
    return {"window": "5h", "used": round(used, 2), "reset": reset, "start": start, "cap": 100.0, "ideal": round(min(100.0, 100 * elapsed / FIVE_H_S), 2),
            "delta": 0.0, "level": level, "runout": runout if used < 100 else now, "runs_out": runout is not None or used >= 100}


# -- data in ------------------------------------------------------------------------------------------------------------
def _seen_ts(s) -> float:
    try:
        return datetime.strptime(str(s), "%Y-%m-%dT%H:%M:%S").timestamp()
    except ValueError:
        return 0.0


def from_live(entry) -> dict:
    """One usage_live.json entry {windows: [{id, used_percent, resets_at}], updated, plan} -> the pacing shape. Windows without a reset are skipped."""
    e = entry if isinstance(entry, dict) else {}
    upd = float(e.get("updated") or 0)
    wins = []
    for w in e.get("windows") or []:
        if not isinstance(w, dict) or w.get("id") not in ("5h", "week"):
            continue
        pct, reset = w.get("used_percent"), w.get("resets_at")
        if isinstance(pct, bool) or not isinstance(pct, (int, float)) or isinstance(reset, bool) or not isinstance(reset, (int, float)) or reset <= 0:
            continue
        wins.append({"id": w["id"], "usedPercent": max(0.0, min(100.0, float(pct))), "resetsAt": float(reset), "seen": upd})
    return {"windows": wins, "updatedAt": upd, "plan": str(e.get("plan") or "")}


def get_usage(backend: str, account: str = "") -> dict:
    """The adapter over the per-account usage cache (usage_live.py: Codex rate_limits, Claude rate_limit_event), refreshed when stale.
    {windows: [{id: "5h"|"week", usedPercent, resetsAt, seen}], updatedAt, plan}."""
    from . import backends as backmod
    from . import usage_live

    key = f"{backend}:{account or ''}"
    try:
        e = usage_live._load(usage_live.cache_path()).get(key)
        if backend in usage_live.AGENTS and (not isinstance(e, dict) or time.time() - e.get("read", 0) > usage_live.FRESH_SECONDS):
            e = usage_live.refresh(backend, account or "", backmod.accounts_of(cfgmod.load(), backend).get(account or "", ""))
    except Exception:  # a broken cache must never break pacing: it then shows "no limit data"
        e = None
    return from_live(e)


def _rows_since(backend: str, account: str, since: float, until: float | None = None) -> int:
    from . import usage

    n = 0
    for r in usage.read_rows():
        if r.get("backend") != backend or (r.get("account") or "") != (account or ""):
            continue
        t = _seen_ts(r.get("t"))
        if t > since and (until is None or t <= until):
            n += int(r.get("in", 0)) + int(r.get("out", 0))
    return n


def estimate(w: dict, plan: dict, backend: str, account: str, now: float, tokens_fn=_rows_since) -> dict:
    """Last known percent + Jade's own tokens since then. Budget = tokens-per-percent measured before the sample, else the plan's manual budget."""
    out = dict(w, estimated=False, needs_budget=False)
    seen = w.get("seen") or 0
    since = tokens_fn(backend, account, seen)
    if since <= 0:
        return out
    wlen = FIVE_H_S if w["id"] == "5h" else WEEK_S
    budget = 0
    before = tokens_fn(backend, account, w["resetsAt"] - wlen, seen)
    if w["usedPercent"] >= 5 and before > 0:
        budget = before / (w["usedPercent"] / 100)
    if not budget and plan:
        budget = plan.get("budget_tokens") or 0
    if budget > 0:
        out["usedPercent"] = min(100.0, w["usedPercent"] + since / budget * 100)
        out["estimated"] = True
    else:
        out["needs_budget"] = True
    return out


def manual_window(plan: dict, backend: str, account: str, now: float, s: dict, tz, tokens_fn=_rows_since) -> dict | None:
    """No CLI window at all: a weekly token budget measured by Jade, over the week that renews at settings.week_reset."""
    budget = plan.get("budget_tokens") or 0
    if budget <= 0:
        return None
    wr = s["week_reset"]
    hh, mm = (int(x) for x in wr["time"].split(":"))
    d = datetime.fromtimestamp(now, tz).date()
    d -= timedelta(days=(d.weekday() - wr["weekday"]) % 7)
    start = datetime(d.year, d.month, d.day, hh, mm, tzinfo=tz).timestamp()
    if start > now:
        start -= WEEK_S
    used = min(100.0, tokens_fn(backend, account, start) / budget * 100)
    return {"id": "week", "usedPercent": used, "resetsAt": start + WEEK_S, "seen": now, "estimated": True}


# -- statuses -----------------------------------------------------------------------------------------------------------
def known_keys(settings: dict) -> list:
    """Every backend:account pair worth showing: ones the usage cache has windows for, ones with a saved plan, and CLIs used this week with neither."""
    from . import usage, usage_live

    keys = []
    try:
        cache = usage_live._load(usage_live.cache_path())
        keys += [k for k, v in cache.items() if isinstance(k, str) and ":" in k and isinstance(v, dict) and v.get("windows")]
    except Exception:
        pass
    keys += [k for k in settings["plans"] if k not in keys]
    cutoff = time.time() - WEEK_S
    for r in usage.read_rows():
        b = r.get("backend")
        if b and b != "api" and _seen_ts(r.get("t")) > cutoff:
            k = f"{b}:{r.get('account') or ''}"
            if k not in keys and not any(x.startswith(b + ":") for x in keys):
                keys.append(k)
    return keys


def compute(settings: dict | None = None, now: float | None = None, tz=None, usage_fn=get_usage, tokens_fn=_rows_since, keys: list | None = None, state: dict | None = None) -> list:
    """One status per backend:account window. Mutates `state` (samples); the caller saves it."""
    s = settings or load_settings()
    now = time.time() if now is None else now
    state = state if state is not None else load_state()
    out = []
    for key in (keys if keys is not None else known_keys(s)):
        backend, _, account = key.partition(":")
        plan = s["plans"].get(key) or {}
        u = usage_fn(backend, account)
        wins = [estimate(w, plan, backend, account, now, tokens_fn) for w in u["windows"] if w["resetsAt"] > now]
        if plan.get("used_percent") and plan.get("used_at") and not any(w["id"] == "week" for w in wins):
            wins.append({"id": "week", "usedPercent": plan["used_percent"], "resetsAt": _next_reset(s, now, tz), "seen": plan["used_at"]})
            wins[-1] = estimate(wins[-1], plan, backend, account, now, tokens_fn)
        if not any(w["id"] == "week" for w in wins):
            mw = manual_window(plan, backend, account, now, s, tz, tokens_fn)
            if mw:
                wins.append(mw)
        base = {"key": key, "backend": backend, "account": account}
        if not wins:
            out.append({**base, "window": "week", "level": "unknown", "needs_plan": not plan.get("asked") and not u.get("plan"), "estimated": False})
            continue
        for w in sorted(wins, key=lambda x: x["id"] != "week"):
            wk = f"{key}:{w['id']}"
            if w["id"] == "week":
                ds, samples = day_start_used(state, wk, w["usedPercent"], w["resetsAt"], now, tz)
                st = week_status(w["usedPercent"], w["resetsAt"], now, s, tz, ds, samples)
            elif w["id"] == "5h":
                st = five_hour_status(w["usedPercent"], w["resetsAt"], now, s)
            else:
                continue
            out.append({**base, **st, "estimated": bool(w.get("estimated")), "needs_budget": bool(w.get("needs_budget")), "seen": w.get("seen"), "needs_plan": False})
    return out


def _next_reset(s: dict, now: float, tz) -> float:
    mw = manual_window({"budget_tokens": 1}, "", "", now, s, tz, lambda *a, **k: 0)
    return mw["resetsAt"]


# -- text (en / pt) -----------------------------------------------------------------------------------------------------
T = {
    "en": {"on_track": "On track", "ahead": "Ahead of pace", "way_over": "Way over pace", "unknown": "No limit data", "today": "today {u}% of {a}%",
           "can": "You can use ~{x}% today", "can0": "Nothing left for today", "off": "Day off in the plan", "runout": "At this pace it runs out {when}",
           "lasts": "Lasts until the reset", "before_reset": "Runs out before the reset", "est": "estimated", "reset": "resets {when}",
           "five": "5h window {u}%", "plan": "Tell Jade your plan (Pro, Max 5x, Max 20x, Team or a weekly budget) so pacing can work", "budget": "Set a weekly token budget to estimate between runs",
           "wd": ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"], "at": "{h}"},
    "pt": {"on_track": "No ritmo", "ahead": "Acima do ritmo", "way_over": "Muito acima do ritmo", "unknown": "Sem dados de limite", "today": "hoje {u}% de {a}%",
           "can": "Você pode usar ~{x}% hoje", "can0": "Nada sobrando para hoje", "off": "Dia de folga no plano", "runout": "No ritmo atual acaba {when}",
           "lasts": "Dura até a renovação", "before_reset": "Acaba antes da renovação", "est": "estimado", "reset": "renova {when}",
           "five": "Janela de 5h {u}%", "plan": "Informe seu plano (Pro, Max 5x, Max 20x, Team ou um orçamento semanal) para o ritmo funcionar", "budget": "Defina um orçamento semanal em tokens para estimar entre execuções",
           "wd": ["segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"], "at": "{h}"},
}


def pick_lang(s: dict | None = None, lang: str | None = None) -> str:
    v = lang or (s or {}).get("lang") or "auto"
    if v in T:
        return v
    env = (os.environ.get("JADE_LANG") or os.environ.get("LC_ALL") or os.environ.get("LANG") or "").lower()
    return "pt" if env.startswith("pt") else "en"


def _pc(x) -> str:
    return f"{x:.0f}" if x >= 10 or abs(x - round(x)) < 0.05 else f"{x:.1f}"


def when_text(ts: float, tz, lang: str) -> str:
    d = datetime.fromtimestamp(ts, tz)
    hm = f"{d.hour}h" if d.minute == 0 else f"{d.hour}:{d.minute:02d}"
    name = T[lang]["wd"][d.weekday()]
    return f"{name} {hm}" if lang == "pt" else f"{name} {d.hour:02d}:{d.minute:02d}"


def describe(st: dict, lang: str, tz=None) -> dict:
    """The strings the bar, the popover and `jade pace` show for one status."""
    t = T[lang]
    out = {"level": t.get(st["level"], st["level"])}
    est = " (" + t["est"] + ")" if st.get("estimated") else ""
    if st["level"] == "unknown":
        out["line"] = t["plan"]
        return out
    if st["window"] == "5h":
        out["line"] = t["five"].format(u=_pc(st["used"])) + est
        out["runout"] = t["runout"].format(when=when_text(st["runout"], tz, lang)) if st.get("runs_out") and st.get("runout") else ""
        return out
    out["today"] = (t["today"].format(u=_pc(st["today_used"]), a=_pc(st["allowance"])) if st.get("allowance") is not None else t["off"]) + est
    if st.get("today_off"):
        out["can"] = t["off"]
    elif st.get("can_use") is not None:
        out["can"] = t["can"].format(x=_pc(st["can_use"])) if st["can_use"] >= 0.5 else t["can0"]
    out["runout"] = (t["runout"].format(when=when_text(st["runout"], tz, lang)) + ". " + t["before_reset"]) if st.get("runs_out") and st.get("runout") else t["lasts"]
    out["reset"] = t["reset"].format(when=when_text(st["reset"], tz, lang))
    out["line"] = f"{out['level']} · {out['today']}"
    return out


# -- alerts -------------------------------------------------------------------------------------------------------------
def in_quiet(now: float, a: dict, tz) -> bool:
    cur = datetime.fromtimestamp(now, tz)
    m = cur.hour * 60 + cur.minute
    f, t = (int(x[:2]) * 60 + int(x[3:]) for x in (a["quiet_from"], a["quiet_to"]))
    if f == t:
        return False
    return f <= m < t if f < t else (m >= f or m < t)


def alerts_for(statuses: list, s: dict, state: dict, now: float, tz, lang: str, commit: bool = True) -> list:
    """Alerts to show now. At most one per id per local day; quiet hours hold them back (and leave them unsent)."""
    a = s["alerts"]
    if not s["enabled"] or in_quiet(now, a, tz):
        return []
    today = datetime.fromtimestamp(now, tz).date().isoformat()
    state["sent"] = {k: v for k, v in state["sent"].items() if v == today}
    out = []

    def add(st, kind, level, title, text):
        aid = f"{today}:{st['key']}:{kind}"
        if aid not in state["sent"]:
            out.append({"id": aid, "kind": kind, "level": level, "backend": st["backend"], "account": st["account"], "title": title, "text": text})
            if commit:
                state["sent"][aid] = today

    pt = lang == "pt"
    for st in statuses:
        if st.get("level") == "unknown":
            continue
        who = st["backend"] + (f" ({st['account']})" if st["account"] else "")
        d = describe(st, lang, tz)
        if st["window"] == "week":
            al = st.get("allowance")
            if al and al >= 1 and not st.get("today_off"):
                frac = st["today_used"] / al * 100
                for th in sorted(a["daily"]):
                    if frac >= th:
                        top = th >= 100
                        add(st, f"daily_{th}", "crit" if top else "warn", f"{who}: " + (f"{th}% da cota de hoje" if pt else f"{th}% of today's allowance"), d["today"] + ". " + d.get("can", ""))
            if a["projection"] and st.get("runs_out") and st.get("runout") and st["level"] != "on_track":
                add(st, "projection", "crit", f"{who}: " + ("acaba antes da renovação" if pt else "runs out before the reset"), d["runout"])
        elif st["window"] == "5h" and st["used"] >= a["five_hour"]:
            add(st, "five_hour", "warn", f"{who}: " + ("janela de 5h acima de " if pt else "5h window above ") + f"{a['five_hour']:.0f}%", d["line"])
    return out


# -- helpers that act only when the person agrees -----------------------------------------------------------------------
def suggestions(statuses: list, s: dict, accounts: dict, lang: str, helper_route: bool = False) -> list:
    """Offers, never actions: switch to an account with room, give helpers a cheaper model. `accounts` is {backend: [names]}."""
    pt = lang == "pt"
    out = []
    by_key = {st["key"]: st for st in statuses if st.get("window") == "week" and st.get("level") != "unknown"}
    for key, st in by_key.items():
        if st["level"] == "on_track":
            continue
        for other in accounts.get(st["backend"], []):
            ok = by_key.get(f"{st['backend']}:{other}")
            if other != st["account"] and ok and ok["level"] == "on_track" and ok["used"] < st["used"]:
                out.append({"kind": "switch_account", "backend": st["backend"], "to": other,
                            "text": (f"Trocar para a conta {other}: {ok['used']:.0f}% usado" if pt else f"Switch to account {other}: {ok['used']:.0f}% used")})
    if any(st["level"] != "on_track" for st in by_key.values()) and not helper_route:
        cm = s["economy"]["cheap_model"]
        out.append({"kind": "cheap_helper", "model": cm, "text": (f"Usar {cm} nos helpers e sub-agentes" if pt else f"Use {cm} for helpers and sub-agents") if cm
                    else ("Defina um modelo barato para helpers (Modelos > rotas)" if pt else "Pick a cheap helper model (Models > routes)")})
    return out


def over_pace(statuses: list, backend: str, account: str = "") -> bool:
    return any(st.get("level") in ("ahead", "way_over") and st["backend"] == backend and st["account"] == (account or "") for st in statuses)


def economy_plan(s: dict, over: bool, agents_mode: str, helper_route: bool, applied: dict | None) -> dict:
    """What economy mode changes right now. Only when the person turned it on AND the login is over pace.
    Returns {agents_mode, helper, ask_heavy, restore}: agents_mode/helper None = leave as is; restore = undo what was applied earlier."""
    on = s["economy"]["on"] and over
    res = {"agents_mode": None, "helper": None, "ask_heavy": on, "restore": None}
    if on:
        if agents_mode == "parallel":
            res["agents_mode"] = "single"
        if not helper_route and s["economy"]["cheap_model"]:
            res["helper"] = s["economy"]["cheap_model"]
    elif applied:
        res["restore"] = applied
    return res


def heavy_note(kind: str, statuses: list, backend: str, account: str, lang: str) -> str:
    """The composer note before a run that burns many times one agent's tokens (parallel agents, compare). "" when the pace is fine."""
    if not over_pace(statuses, backend, account):
        return ""
    if lang == "pt":
        return f"Esta rodada ({kind}) consome várias vezes mais: você já está acima do ritmo."
    return f"This run ({kind}) costs several times one agent: you are already over pace."


# -- command line ---------------------------------------------------------------------------------------------------------
def render_text(statuses: list, lang: str, tz=None) -> list:
    """Lines for `jade pace`, `jade usage` and `/pace`."""
    if not statuses:
        return ["no usage data yet" if lang == "en" else "ainda sem dados de uso"]
    lines = []
    for st in statuses:
        name = st["backend"] + (f":{st['account']}" if st["account"] else "")
        d = describe(st, lang, tz)
        if st["level"] == "unknown":
            lines.append(f"{name}: {d['line']}")
            continue
        head = f"{name} [{st['window']}] {st['used']:.0f}% · {d['level']}"
        if st.get("estimated"):
            head += f" ({T[lang]['est']})"
        lines.append(head)
        for k in ("today", "can", "runout", "reset"):
            if d.get(k):
                lines.append("  " + d[k])
    return lines
