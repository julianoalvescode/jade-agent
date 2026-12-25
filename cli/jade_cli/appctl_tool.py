"""The `app` tool: lets the Jade agent drive Jade Desktop itself (open a page, run a query, start an environment, click a button).

It talks to the running Jade Desktop through the `jade app` channel (app_cmd.send), action `appctl`. The app is the authority: it
validates every action against its typed registry (desktop/src/lib/appctl.js), refuses it when the user turned control off or pressed
Stop, and shows what happens (page, banner, highlight). This module only adds the engine's side of the rules:
  * plan mode (sess.readonly) sends mode=plan, and the app then runs only navigation and reads;
  * a call that changes something comes back as `needsApproval`; the engine asks the user with its own approval flow, then repeats it
    with approved=true. auto mode asks for each change ("always this session" allowed), yolo skips the question, and a `danger` action
    (destructive SQL, changing a setting) always asks unless yolo. The Database page still shows its own confirmation for destructive SQL;
  * results come back already scrubbed by the app; the engine redacts once more and caps the text.
Every action is also emitted to the chat as an `app_action` card and written to the app's audit log.
"""
from __future__ import annotations

import json

from . import app_cmd
from .safety import redact

WAIT = 150  # seconds: a query or a start can take a while
MAX_TEXT = 8000
# keep in step with desktop/src/lib/appctl.js ACTIONS (desktop/test/appctl.test.js checks it)
ACTION_NAMES = (
    "app_state", "screenshot", "open_page", "back_to_chat", "editor_open_file", "editor_show_diff", "side_panel", "preview_open",
    "api_list", "api_open", "api_fill", "api_send", "api_response", "db_connections", "db_connect", "db_open_table", "db_run_query", "db_results", "env_list", "env_logs", "env_start", "env_stop",
    "nano_list", "nano_run", "nano_result", "workspace_list", "workspace_open", "workspace_create", "palette_list", "palette_run",
    "ui_tree", "ui_click", "ui_type", "ui_select", "ui_scroll", "ui_key", "settings_set",
)


def mode_of(sess) -> str:
    if getattr(sess, "readonly", False):
        return "plan"
    if getattr(sess, "yolo", False):
        return "yolo"
    return "auto" if getattr(sess, "auto", False) else "ask"


def build(sess, action: str, args: dict | None, approved: bool = False) -> dict:
    if not isinstance(action, str) or action not in ACTION_NAMES and action != "list":
        raise ValueError("unknown action; use action=list to see them")
    if args is not None and not isinstance(args, dict):
        raise ValueError("args must be an object")
    body = {"action": "appctl", "op": "list" if action == "list" else "call", "root": str(sess.root)}
    if action != "list":
        body.update({"name": action, "args": args or {}, "mode": mode_of(sess), "approved": bool(approved)})
    return body


def _emit(sess, **ev) -> None:
    fn = getattr(sess.console, "app_action", None)
    if fn:
        fn(**ev)


def _text(value) -> str:
    if isinstance(value, dict) and isinstance(value.get("tree"), str):
        head = {k: v for k, v in value.items() if k != "tree"}
        out = json.dumps(head, ensure_ascii=False) + "\n" + value["tree"]
    elif isinstance(value, dict) and value.get("path"):
        out = f"saved {value['path']} ({value.get('width')}x{value.get('height')} px)"
    else:
        out = json.dumps(value, ensure_ascii=False, default=str)
    return redact(out)[:MAX_TEXT]


def _send(body: dict) -> dict:
    from .tools import ToolError  # late: tools imports this module

    try:
        reply = app_cmd.send(body, timeout=WAIT)
    except app_cmd.ChannelError as e:
        raise ToolError(str(e)) from None
    if not reply.get("ok"):
        raise ToolError(str(reply.get("error", "the app refused"))[:300])
    return reply.get("value") if isinstance(reply.get("value"), dict) else {"value": reply.get("value")}


def run(sess, action: str = "", args: dict | None = None) -> str:
    from .tools import ToolError

    try:
        body = build(sess, action, args)
    except ValueError as e:
        raise ToolError(str(e)) from None
    if action == "list":
        v = _send(body)
        rows = [f"{a['name']} [{a['risk']}] {a['title']}: {json.dumps(a['schema'].get('properties', {}), separators=(',', ':'))[:300]}" for a in v.get("actions", [])]
        return ("Jade Desktop control is " + ("on" if v.get("enabled") else "OFF for this project") + (", the user pressed Stop" if v.get("stopped") else "") + ".\n" + "\n".join(rows))[:MAX_TEXT]
    try:
        v = _send(body)
        if v.get("needsApproval"):
            mode = body["mode"]
            risk, summary = v.get("risk", "write"), str(v.get("summary", action))
            ok = True if mode == "yolo" else sess.approve("app", summary, external=(risk == "danger"))
            if not ok:
                _emit(sess, name=action, summary=summary, args=args or {}, status="declined", result="The user declined.", page="")
                return "ERROR: the user declined the app action"
            v = _send({**body, "approved": True})
    except ToolError as e:
        _emit(sess, name=action, summary=str(action), args=args or {}, status="failed", result=redact(str(e))[:200], page="")
        raise
    out = _text(v.get("value"))
    _emit(sess, name=action, summary=str(v.get("summary", action)), args=args or {}, status="done", result=out[:200], page=_page_of(action, args or {}))
    return out


PAGE_OF = {"db": "db", "api": "api", "env": "envs", "nano": "nano", "workspace": "workspaces", "editor": "code"}


def _page_of(action: str, args: dict) -> str:
    if action == "open_page":
        return str(args.get("page", ""))
    return PAGE_OF.get(action.split("_", 1)[0], "")
