"""`jade nano`: tiny helper bots that run small tasks on any AI (the same bots as the desktop Nano bots page).

  jade nano list                                   the bots: name, element, AI, access
  jade nano add <name> [--backend claude] [--model M] [--access read|edit] [--element E] [--instruction TEXT]
  jade nano run <bot> <task...> [--root DIR]       run one task now, wait for it and print the answer
  jade nano status [--json]                        the latest tasks (queued, running, done, failed, cancelled)
  jade nano remove <bot>                           delete a bot
"""
from __future__ import annotations

import json
import time
from pathlib import Path

from . import nano

ACTIONS = ["list", "add", "run", "status", "remove"]


def add_parser(sub, com) -> None:
    p = sub.add_parser("nano", parents=[com], help="tiny helper bots that run small tasks on any AI")
    p.add_argument("action", nargs="?", choices=ACTIONS, default="list")
    p.add_argument("rest", nargs="*", help="add: <name>; run: <bot> <task...>; remove: <bot>")
    p.add_argument("--access", default="read", choices=list(nano.ACCESS), help="add: read (plan) or edit")
    p.add_argument("--element", default="spark", choices=list(nano.ELEMENTS), help="add: the bot's icon")
    p.add_argument("--instruction", default="", help="add: what the bot does, in a sentence or two")
    p.add_argument("--json", action="store_true", help="print JSON")


def _find(name: str) -> dict:
    bots = nano.list_bots()
    low = name.lower()
    hit = next((b for b in bots if b["id"] == name or b["name"].lower() == low), None)
    if hit is None:
        raise nano.NanoError("no bot called " + name + ". See: jade nano list")
    return hit


def _line(t: dict) -> str:
    secs = max(0, (t.get("finished") or time.time()) - (t.get("started") or t.get("created") or time.time())) if t.get("started") else 0
    return f"{t['id']}  {t['status']:<9} {t['bot']:<14} {t.get('backend') or 'default':<9} {int(secs)}s  {t['prompt'].splitlines()[0][:50]}"


def run(args, console) -> int:
    try:
        return _run(args, console)
    except nano.NanoError as e:
        console.status("err", str(e))
        return 2


def _run(args, console) -> int:
    act, rest = args.action, args.rest
    if act == "list":
        bots = nano.list_bots()
        if args.json:
            console.write(json.dumps(bots, indent=2))
            return 0
        for b in bots:
            console.write(f"{b['name']:<14} {b['element']:<6} {b['backend'] or 'default AI':<10} {b['access']:<5} {b['model'] or '-':<14} {b['instruction'][:60]}")
        return 0
    if act == "add":
        if not rest:
            console.status("err", "usage: jade nano add <name> [--backend claude] [--model M] [--access read|edit] [--element E] [--instruction TEXT]")
            return 2
        nano.save_bot({"name": " ".join(rest), "backend": getattr(args, "backend", "") if getattr(args, "backend", "auto") != "auto" else "", "model": getattr(args, "model", ""), "access": args.access, "element": args.element, "instruction": args.instruction})
        console.status("ok", "bot saved")
        return 0
    if act == "remove":
        if not rest:
            console.status("err", "usage: jade nano remove <bot>")
            return 2
        nano.delete_bot(_find(" ".join(rest))["id"])
        console.status("ok", "bot removed")
        return 0
    if act == "status":
        tasks = nano.NanoRunner().view()[:20]
        if args.json:
            console.write(json.dumps(tasks, indent=2))
            return 0
        if not tasks:
            console.write("no tasks yet")
        for t in tasks:
            console.write(_line(t))
        return 0
    # run
    if len(rest) < 2:
        console.status("err", "usage: jade nano run <bot> <task...>")
        return 2
    bot, prompt = _find(rest[0]), " ".join(rest[1:])
    root = Path(getattr(args, "root", None) or ".").expanduser().resolve()
    if not root.is_dir():
        console.status("err", "root is not a folder")
        return 2
    runner = nano.NanoRunner()
    t = runner.submit(bot, prompt, root, "cli")
    try:
        runner.wait([t["id"]])
    except KeyboardInterrupt:
        runner.stop()
        return 130
    t = runner.get(t["id"])
    if args.json:
        console.write(json.dumps({k: v for k, v in t.items() if k != "owner"}, indent=2))
    else:
        console.write(t["output"] or t["error"] or "(no output)")
    return 0 if t["status"] == "done" else 1


def cmd_nano(args, console) -> int:
    return run(args, console)
