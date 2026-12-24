"""`jade env ...`: the project environment (Docker or Podman) from a terminal. The same code as the Environments page.

  jade env status [--json]                       engine, environment state, containers, ports
  jade env up [--rebuild]                        create and start (secrets are read from your environment: export NAME=value first)
  jade env down [--volumes]                      stop and remove the containers (named volumes stay unless --volumes)
  jade env logs [SERVICE] [--tail N] [--follow]
  jade env exec [SERVICE] COMMAND...             run a command inside a container (no TTY); put -- before a command that has options
  jade env init --template NAME [--force]        write .jade/env.json from a template (node, python, java-spring, dotnet, go, postgres-redis, localstack)
  jade env check                                 which engines are installed and what to do when none works
  jade env connect                               connection strings of the database services

The project is the current folder (or --root). Exit codes: 0 done, 1 failed, 2 no usable engine.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

from . import envs, envs_engine as eng


def add_parser(sub, common) -> None:
    p = sub.add_parser("env", parents=[common], help="the project's Docker/Podman environment: status|up|down|logs|exec|init|check|connect")
    p.add_argument("action", choices=["status", "up", "down", "logs", "exec", "init", "check", "connect"])
    p.add_argument("rest", nargs="*", help="a service name (logs, exec), then for exec the command to run")
    p.add_argument("--engine", choices=eng.KINDS, help="docker or podman (default: the first one that works)")
    p.add_argument("--template", help="init: " + ", ".join(sorted(envs.PROJECT_TEMPLATES)))
    p.add_argument("--force", action="store_true", help="init: replace an existing .jade/env.json")
    p.add_argument("--rebuild", action="store_true", help="up: rebuild images and recreate containers")
    p.add_argument("--volumes", action="store_true", help="down: also delete the named volumes (the data)")
    p.add_argument("--tail", type=int, default=200)
    p.add_argument("--follow", "-f", action="store_true")
    p.add_argument("--json", action="store_true", help="status, check: machine-readable output")


def _say(text="") -> None:
    print(text)


def _pick_engine(args):
    d = eng.detect(args.engine or "")
    if not d["ready"]:
        for g in d["guidance"]:
            print(f"{g['title']}: {g['text']} ({g['url']})", file=sys.stderr)
        return None
    return d["active"]


def cmd_env(args, console=None) -> int:
    root = Path(getattr(args, "root", None) or os.getcwd()).expanduser().resolve()
    if not root.is_dir():
        print(f"not a folder: {root}", file=sys.stderr)
        return 1
    act = args.action
    try:
        if act == "check":
            d = eng.detect(args.engine or "")
            if args.json:
                _say(json.dumps(d, indent=2))
            else:
                for e in d["engines"]:
                    state = "not installed" if not e["installed"] else ("running" if e["running"] else "installed, not running")
                    kind = " (Docker Desktop)" if e["desktop"] else ""
                    _say(f"{e['kind']:7} {state}{kind}  compose: {e['compose'] or '-'}  {e['error']}".rstrip())
                if d["wsl"]:
                    w = d["wsl"]
                    _say(f"WSL     {'installed' if w['available'] else 'not installed'}, WSL 2: {'yes' if w['wsl2'] else 'no'}")
                for g in d["guidance"]:
                    _say(f"- {g['title']}: {g['text']} {g['url']}")
            return 0 if d["ready"] else 2
        if act == "init":
            if not args.template:
                print("init needs --template (" + ", ".join(sorted(envs.PROJECT_TEMPLATES)) + ")", file=sys.stderr)
                return 1
            if (root / envs.ENV_FILE).exists() and not args.force:
                print(f"{envs.ENV_FILE} already exists; use --force to replace it", file=sys.stderr)
                return 1
            path = envs.save(root, envs.init_template(args.template))
            _say(f"wrote {path}")
            miss = envs.secret_names(envs.load(root))
            if miss:
                _say("secrets to export before `jade env up`: " + ", ".join(miss))
            return 0
        if act == "connect":
            for r in eng.EnvManager(root).connections():
                _say(f"{r['service']:10} {r['url']}")
            return 0
        engine = _pick_engine(args)
        if not engine:
            return 2
        mgr = eng.EnvManager(root, engine)
        if act == "status":
            if envs.load(root) is None:
                srcs = envs.detect_sources(root)
                if args.json:
                    _say(json.dumps({"state": "unconfigured", "sources": srcs}))
                else:
                    _say("no environment yet. Run `jade env init --template node` (or another template)." + (f" Found: {', '.join(s['file'] for s in srcs)}" if srcs else ""))
                return 0
            st = mgr.status()
            conflicts = mgr.check_ports(running=st["state"] in ("running", "starting", "partial", "paused"))
            if args.json:
                _say(json.dumps({**st, "engine": engine, "conflicts": conflicts}, indent=2))
                return 0
            _say(f"{st['project']}: {st['state']} (engine {engine})")
            for c in st["containers"]:
                ports = ", ".join(f"{p['host']}->{p['container']}" for p in c["ports"]) or "-"
                _say(f"  {c['service']:12} {c['state']:9} {c['health'] or '-':10} {c['image']}  {ports}")
            for w in st["warnings"]:
                _say("  warning: " + w)
            for c in conflicts:
                _say(f"  port {c['port']} ({c['service']}) is used by {c['with']}")
            return 0
        if act == "up":
            mgr.up(args.rebuild)
            _say(f"{mgr.project}: {mgr.status()['state']}")
            return 0
        if act == "down":
            mgr.remove(args.volumes)
            _say("removed" + (" with its data" if args.volumes else " (named volumes kept)"))
            return 0
        if act == "logs":
            svc = args.rest[0] if args.rest else None
            return subprocess.call(mgr.logs_argv(svc, args.tail, args.follow), env=mgr.child_env(), cwd=str(root))
        if act == "exec":
            rest = list(args.rest)  # argparse drops the `--`: the first word is a service only when the environment has a service of that name
            env, _w = mgr.definition()
            names = {envs.MAIN, env.get("agent_service") or envs.MAIN, *(s["name"] for s in env.get("services", []))}
            svc, cmd = (rest[0], rest[1:]) if rest and rest[0] in names else (None, rest)
            if not cmd:
                print("usage: jade env exec [SERVICE] COMMAND...", file=sys.stderr)
                return 1
            return subprocess.call([*mgr.exec_prefix(svc), *cmd], env=mgr.child_env(), cwd=str(root))
    except (eng.EnvFail, envs.EnvError) as e:
        print(str(e), file=sys.stderr)
        return 1
    return 1
