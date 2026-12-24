"""`jade pace`, `jade usage` and `/pace`: the same pacing status the desktop shows.

  jade pace                       status of every login with limit data (weekly and 5h), what you can use today, when it runs out
  jade usage                      the same
  jade pace --json                the raw statuses
  jade pace plan <backend[:account]> <pro|max5x|max20x|team|manual> [--tokens N] [--percent P]
                                  tell Jade the plan once: a weekly token budget (--tokens) or the percent you see right now (--percent)
  jade pace set <reserve|ahead_pp|over_pp|quiet_from|quiet_to|holidays|economy|cheap_model> <value>
"""
from __future__ import annotations

import json
import time

from . import pacing


def add_parser(sub, com) -> None:
    for name, helptext in (("pace", "make the weekly limit last: today's allowance, status, projection"), ("usage", "same as pace: usage in percent of each limit")):
        p = sub.add_parser(name, parents=[com], help=helptext)
        p.add_argument("action", nargs="?", choices=["status", "plan", "set"], default="status")
        p.add_argument("rest", nargs="*")
        p.add_argument("--json", action="store_true", help="print the statuses as JSON")
        p.add_argument("--tokens", type=int, default=0, help="plan: weekly budget in tokens")
        p.add_argument("--percent", type=float, default=0, help="plan: the percent used right now")


SET_KEYS = {"reserve": float, "ahead_pp": float, "over_pp": float}


def _bool(v: str) -> bool:
    return v.lower() in ("1", "true", "on", "yes", "sim")


def status_lines(lang: str | None = None) -> list:
    s = pacing.load_settings()
    lang = pacing.pick_lang(s, lang)
    state = pacing.load_state()
    sts = pacing.compute(s, state=state)
    pacing.save_state(state)
    return pacing.render_text(sts, lang)


def run(args_rest: list, action: str, console, as_json: bool = False, tokens: int = 0, percent: float = 0) -> int:
    if action == "plan":
        if len(args_rest) < 2:
            console.status("err", "usage: jade pace plan <backend[:account]> <pro|max5x|max20x|team|manual> [--tokens N] [--percent P]")
            return 2
        key = args_rest[0] if ":" in args_rest[0] else args_rest[0] + ":"
        if args_rest[1] not in pacing.PLANS:
            console.status("err", "plan must be one of " + ", ".join(pacing.PLANS))
            return 2
        pacing.save_settings({"plans": {key: {"plan": args_rest[1], "budget_tokens": tokens, "used_percent": percent, "used_at": time.time() if percent else 0, "asked": True}}})
        console.status("ok", f"plan saved for {key}")
        return 0
    if action == "set":
        if len(args_rest) != 2:
            console.status("err", "usage: jade pace set <reserve|ahead_pp|over_pp|quiet_from|quiet_to|holidays|economy|cheap_model> <value>")
            return 2
        k, v = args_rest
        patch = {k: SET_KEYS[k](v)} if k in SET_KEYS else (
            {"alerts": {k: v}} if k in ("quiet_from", "quiet_to") else (
                {"holidays": _bool(v)} if k == "holidays" else ({"economy": {"on": _bool(v)}} if k == "economy" else ({"economy": {"cheap_model": v}} if k == "cheap_model" else None))))
        if patch is None:
            console.status("err", "unknown setting " + k)
            return 2
        pacing.save_settings(patch)
        console.status("ok", f"{k} = {v}")
        return 0
    if as_json:
        s = pacing.load_settings()
        console.write(json.dumps(pacing.compute(s, state=pacing.load_state()), default=str, indent=2))
        return 0
    for ln in status_lines():
        console.write(ln)
    return 0


def cmd_pace(args, console) -> int:
    return run(args.rest, args.action, console, args.json, args.tokens, args.percent)
