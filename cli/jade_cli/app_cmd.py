"""`jade app ...`: drive the running Jade Desktop from a terminal.

  jade app open <folder>                       open a project folder in the window
  jade app new-chat [--prompt TEXT] [--root FOLDER] [--backend NAME]
  jade app workspace new <name>                a workspace (own git worktree and branch) for the open project
  jade app preview <url>                       open a local address (localhost, 127.0.0.1) in the Preview tab
  jade app status                              what the window shows (folder, AI, mode, busy)
  jade app do <action|list> [--args JSON] [--mode plan|ask|auto|yolo] [--approved]   app control: any page, the Database page, environments,
                                               the command palette, and the page as a tree of elements (see docs/adr/0004-app-control.md)

The channel: Jade Desktop listens on 127.0.0.1 only (an ephemeral port) and writes <config dir>/app-channel.json with a random token
for this run (mode 0600). This command reads that file and sends the token in an Authorization header. Without the file, or after
Jade Desktop quits, nothing can be driven. The app validates every action with the same rules as its own buttons.
Exit codes: 0 done, 1 the app refused or failed, 2 cannot reach the app.
"""
from __future__ import annotations

import http.client
import json
import os
import re
import sys
from pathlib import Path

from . import config as cfgmod

FILE = "app-channel.json"
TIMEOUT = 30
TOKEN = re.compile(r"^[0-9a-f]{64}$")


class ChannelError(Exception):
    """The app cannot be reached or the token file is not trustworthy (exit code 2)."""


def channel_path() -> Path:
    return cfgmod.config_dir() / FILE


def read_channel(path: Path | None = None) -> dict:
    p = path or channel_path()
    if not p.is_file():
        raise ChannelError("Jade Desktop is not running (no app-channel.json). Start the app first.")
    if os.name != "nt" and p.stat().st_mode & 0o077:
        raise ChannelError(f"{p} is readable by other users; run: chmod 600 {p}")
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise ChannelError("app-channel.json is not readable; restart Jade Desktop") from None
    port = d.get("port") if isinstance(d, dict) else None
    if d.get("host") != "127.0.0.1" or isinstance(port, bool) or not isinstance(port, int) or not 1 <= port <= 65535 or not TOKEN.match(str(d.get("token", ""))):
        raise ChannelError("app-channel.json is not valid; restart Jade Desktop")
    return d


def send(body: dict, path: Path | None = None, timeout: float = TIMEOUT) -> dict:
    """POST one action. Returns the reply object {ok, value|error}. Only ever connects to 127.0.0.1."""
    ch = read_channel(path)
    conn = http.client.HTTPConnection("127.0.0.1", ch["port"], timeout=timeout)
    try:
        conn.request("POST", "/v1/action", json.dumps(body), {"Authorization": "Bearer " + ch["token"], "Content-Type": "application/json"})
        res = conn.getresponse()
        raw = res.read(1_000_000)
    except (OSError, http.client.HTTPException) as e:
        raise ChannelError(f"cannot reach Jade Desktop ({type(e).__name__}). Is it running? Start it again and retry.") from None
    finally:
        conn.close()
    try:
        out = json.loads(raw.decode("utf-8", "replace"))
    except ValueError:
        raise ChannelError(f"unexpected answer from the app (HTTP {res.status})") from None
    if res.status == 401:
        raise ChannelError("the app refused the token (it was restarted?). Try again.")
    if res.status == 429:
        raise ChannelError("the app locked the channel after bad tokens; wait 30 seconds")
    return out if isinstance(out, dict) else {"ok": False, "error": "unexpected answer"}


def add_parser(sub, com) -> None:
    p = sub.add_parser("app", parents=[com], help="drive the running Jade Desktop (open, new-chat, workspace, preview, status)")
    s = p.add_subparsers(dest="app_cmd", required=True)

    def make(name, help_):
        q = s.add_parser(name, parents=[com], help=help_)
        q.add_argument("--json", action="store_true", help="print the app's answer as JSON")
        return q

    make("open", "open a folder in the app").add_argument("folder")
    nc = make("new-chat", "start a chat (optionally send a first prompt)")
    nc.add_argument("--prompt", help="the first message")
    make("status", "what the window shows")
    pv = make("preview", "open a local address in the Preview tab")
    pv.add_argument("url")
    do = make("do", "run one app-control action (the same actions as the agent's `app` tool; `jade app do list` shows them)")
    do.add_argument("name", help="action name, or 'list'")
    do.add_argument("--args", default="{}", help="JSON object with the arguments")
    do.add_argument("--mode", default="plan", choices=["plan", "ask", "auto", "yolo"], help="plan (default) only navigates and reads")
    do.add_argument("--approved", action="store_true", help="the user approved this change (ask the user first)")
    ws = s.add_parser("workspace", parents=[com], help="workspaces")
    wsub = ws.add_subparsers(dest="ws_cmd", required=True)
    wn = wsub.add_parser("new", parents=[com], help="create a workspace for the open project")
    wn.add_argument("name")
    wn.add_argument("--json", action="store_true")


def build_body(args) -> dict:
    c = args.app_cmd
    if c == "open":
        p = Path(args.folder).expanduser().resolve()
        if not p.is_dir():
            raise ValueError(f"not a folder: {args.folder}")
        return {"action": "open", "folder": str(p)}
    if c == "new-chat":
        body: dict = {"action": "new_chat"}
        if args.prompt:
            body["prompt"] = args.prompt
        root = getattr(args, "root", None)
        if root:
            p = Path(root).expanduser().resolve()
            if not p.is_dir():
                raise ValueError(f"not a folder: {root}")
            body["root"] = str(p)
        be = getattr(args, "backend", None)
        if be and be != "auto":
            body["backend"] = be
        return body
    if c == "do":
        root = str(Path.cwd().resolve())
        if args.name == "list":
            return {"action": "appctl", "op": "list", "root": root}
        try:
            a = json.loads(args.args)
        except ValueError:
            raise ValueError("--args must be a JSON object") from None
        if not isinstance(a, dict):
            raise ValueError("--args must be a JSON object")
        return {"action": "appctl", "op": "call", "name": args.name, "args": a, "mode": args.mode, "approved": bool(args.approved or args.mode == "yolo"), "root": root}
    if c == "workspace":
        return {"action": "workspace_new", "name": args.name}
    if c == "preview":
        return {"action": "preview", "url": args.url}
    return {"action": "status"}


def cmd_app(args, out=None) -> int:
    out = out or sys.stdout
    try:
        body = build_body(args)
        reply = send(body, timeout=150 if body["action"] == "appctl" else TIMEOUT)
    except ValueError as e:
        print(f"jade app: {e}", file=sys.stderr)
        return 1
    except ChannelError as e:
        print(f"jade app: {e}", file=sys.stderr)
        return 2
    v0 = reply.get("value") if isinstance(reply.get("value"), dict) else {}
    if reply.get("ok") and v0.get("needsApproval"):
        print(f"jade app: this changes something ({v0.get('summary')}). Ask the user, then repeat with --approved.", file=sys.stderr)
        return 3
    if getattr(args, "json", False):
        print(json.dumps(reply), file=out)
    elif reply.get("ok"):
        v = reply.get("value")
        if isinstance(v, dict) and v:
            for k, val in v.items():
                print(f"{k}: {val}", file=out)
        else:
            print("ok", file=out)
    else:
        print(f"jade app: {reply.get('error', 'the app refused')}", file=sys.stderr)
    return 0 if reply.get("ok") else 1
