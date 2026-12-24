"""`jade gateway ...`: run the messaging gateway (Telegram two-way, Slack/Discord/Teams delivery) from a terminal or as a service.

  jade gateway run              foreground process, Ctrl+C stops it (reads ~/.config/jade/gateway.json and the environment)
  jade gateway run --jsonl      machine mode for Jade Desktop: config on the first stdin line, events on stdout
  jade gateway show             the saved settings, secrets masked
  jade gateway set <key> <value>   keys: telegram-token, root, auto (on|off), backend, slack, discord, teams, voice-key, voice-url
  jade gateway allow <id> | deny <id>   edit the Telegram allow-list without a pairing
  jade gateway test <telegram|slack|discord|teams>   send a test message
  jade gateway deliver          (Desktop) one JSON request on stdin: {config, target, title, text}; prints {ok, sent, error}
"""
from __future__ import annotations

import json
import signal
import sys
import threading
from pathlib import Path

from . import gateway as gw

SET_KEYS = ("telegram-token", "root", "auto", "backend", "slack", "discord", "teams", "voice-key", "voice-url")


def add_parser(sub, com) -> None:
    g = sub.add_parser("gateway", parents=[com], help="messaging gateway: Telegram two-way, Slack/Discord/Teams notifications")
    g.add_argument("sub", choices=["run", "show", "set", "allow", "deny", "test", "deliver"])
    g.add_argument("rest", nargs="*")
    g.add_argument("--jsonl", action="store_true", help="machine mode for Jade Desktop (run)")


def apply_set(raw: dict, key: str, value: str) -> dict:
    """A copy of the raw config with one setting changed (validated). Raises gw.GatewayError."""
    raw = json.loads(json.dumps(raw if isinstance(raw, dict) else {}))
    tg, voice, hooks = (raw.setdefault(k, {}) for k in ("telegram", "voice", "webhooks"))
    if key == "telegram-token":
        gw.Telegram(value)  # shape check
        tg["token"] = value
    elif key == "root":
        if not Path(value).expanduser().is_dir():
            raise gw.GatewayError("that folder does not exist")
        tg["root"] = str(Path(value).expanduser().resolve())
    elif key == "auto":
        if value.lower() not in ("on", "off"):
            raise gw.GatewayError("auto must be on or off")
        tg["auto"] = value.lower() == "on"
    elif key == "backend":
        if value not in ("claude", "codex", "kiro", "api", "auto"):
            raise gw.GatewayError("backend must be claude, codex, kiro, api or auto")
        tg["backend"] = None if value == "auto" else value
    elif key in ("slack", "discord", "teams"):
        hooks[key] = gw.check_hook_url(key, value) if value else ""
    elif key == "voice-key":
        voice["api_key"] = value
    elif key == "voice-url":
        voice["base_url"] = value
    else:
        raise gw.GatewayError("key must be one of: " + ", ".join(SET_KEYS))
    return raw


def _say(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def cmd_gateway(args) -> int:
    sub, rest = args.sub, list(args.rest or [])
    if sub == "deliver":
        return _deliver_stdin()
    if sub == "run":
        return _run(args.jsonl)
    raw = gw.load_config_file()
    try:
        if sub == "show":
            print(json.dumps(gw.public_view(gw.normalize_config(raw)), indent=2))
            print(f"(file: {gw.config_file()})")
            return 0
        if sub == "set":
            if len(rest) != 2:
                raise gw.GatewayError("usage: jade gateway set <key> <value>")
            gw.save_config_file(apply_set(raw, rest[0], rest[1]))
            print("saved")
            return 0
        if sub in ("allow", "deny"):
            if len(rest) != 1 or not rest[0].isdigit():
                raise gw.GatewayError(f"usage: jade gateway {sub} <telegram user id>")
            uid = int(rest[0])
            tg = raw.setdefault("telegram", {})
            cur = [a for a in gw.normalize_config(raw)["telegram"]["allow"] if a["id"] != uid]
            tg["allow"] = cur + ([{"id": uid, "name": ""}] if sub == "allow" else [])
            gw.save_config_file(raw)
            print(f"{sub}ed {uid}" if sub == "allow" else f"removed {uid}")
            return 0
        if sub == "test":
            target = rest[0] if rest else ""
            if target not in gw.PLATFORMS:
                raise gw.GatewayError("usage: jade gateway test <telegram|slack|discord|teams>")
            r = gw.deliver(gw.normalize_config(raw), target, "Jade", "Test message from the Jade gateway.")
            print("sent" if r["ok"] else "failed: " + r["error"])
            return 0 if r["ok"] else 1
    except gw.GatewayError as e:
        _say(f"gateway: {e}")
        return 2
    return 2


def _deliver_stdin() -> int:
    try:
        req = json.loads(sys.stdin.read(2_000_000))
        cfg = gw.normalize_config(req.get("config"))
        res = gw.deliver(cfg, str(req.get("target", "")), str(req.get("title", "")), str(req.get("text", "")))
    except (ValueError, AttributeError):
        res = {"ok": False, "sent": 0, "error": "bad request"}
    print(json.dumps(res))
    return 0 if res["ok"] else 1


def _run(jsonl: bool) -> int:
    out = sys.stdout
    sys.stdout = sys.stderr  # stdout belongs to the protocol in machine mode
    lock = threading.Lock()
    stop = threading.Event()

    def emit(ev: dict) -> None:
        if jsonl:
            with lock:
                out.write(json.dumps(ev, ensure_ascii=False) + "\n")
                out.flush()
        elif ev.get("event") == "pair_request":
            _say(f"[pairing] {ev['name']} (id {ev['user_id']}) asks to pair. Code {ev['code']}. Type `pair {ev['code']}` to allow or `deny {ev['code']}`.")
        elif ev.get("event") in ("gateway_status", "gateway_error"):
            _say(f"[{ev.get('platform')}] {ev.get('state') or ev.get('message')} {ev.get('detail', '')}".strip())
        elif ev.get("event") == "gateway_message":
            _say(f"[{ev['direction']}] {ev['who']}: {ev['text'][:80]}")

    if jsonl:
        first = sys.stdin.readline()
        try:
            msg = json.loads(first)
            raw = msg["config"] if msg.get("type") == "config" else {}
        except (ValueError, TypeError, KeyError, AttributeError):
            raw = {}
    else:
        raw = gw.load_config_file()

    def persist(allow):  # headless: the allow-list lives in the config file; Desktop keeps its own copy
        if not jsonl:
            cur = gw.load_config_file()
            cur.setdefault("telegram", {})["allow"] = allow
            gw.save_config_file(cur)

    try:
        gate = gw.Gateway(raw, emit=emit, on_allow_change=persist)
    except gw.GatewayError as e:
        emit({"event": "gateway_status", "platform": "telegram", "state": "error", "detail": str(e)})
        _say(f"gateway: {e}")
        return 2

    def commands() -> None:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                if jsonl:
                    c = json.loads(line)
                    t = c.get("type")
                    if t == "pair_confirm":
                        gate.pair_confirm(str(c.get("code", "")))
                    elif t == "pair_reject":
                        gate.pair_reject(str(c.get("code", "")))
                    elif t == "unpair" and isinstance(c.get("user_id"), int):
                        gate.unpair(c["user_id"])
                    elif t == "set_auto":
                        gate.set_auto(c.get("auto") is True)
                    elif t == "stop":
                        stop.set()
                        return
                else:
                    word, _, arg = line.partition(" ")
                    if word == "pair":
                        _say("paired" if gate.pair_confirm(arg.strip()) else "no such code")
                    elif word == "deny":
                        _say("declined" if gate.pair_reject(arg.strip()) else "no such code")
                    elif word in ("quit", "exit"):
                        stop.set()
                        return
            except (ValueError, AttributeError, gw.GatewayError):
                continue
        if jsonl:  # the desktop closed our stdin: it is gone, so stop
            stop.set()

    if jsonl or sys.stdin.isatty():
        threading.Thread(target=commands, daemon=True).start()
    for name in ("SIGINT", "SIGTERM", "SIGBREAK"):
        if hasattr(signal, name):
            try:
                signal.signal(getattr(signal, name), lambda *_: stop.set())
            except (ValueError, OSError):
                pass
    runner = threading.Thread(target=gate.run, args=(stop,), daemon=True)
    runner.start()
    if not jsonl:
        _say("Jade gateway running. Ctrl+C stops it.")
    while not stop.is_set() and runner.is_alive():
        stop.wait(0.5)
    gate.shutdown()
    return 0
