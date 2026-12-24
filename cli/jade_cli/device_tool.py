"""The `device` tool: lets the API agent look at and drive an Android emulator, or (opt-in, off by default) one window of this computer.

It talks to the running Jade Desktop through the `jade app` channel (app_cmd.send); the app validates the request again and does the work.
  * android: the engine asks the user first (an approval card, never "always"), then the app runs adb.
  * computer: the app itself asks in a native dialog for EVERY action, only works on the one window the user picked in Devices,
    shows a red border and stops on Esc. The engine adds no second question here.
A screenshot is saved as a PNG by the app and the tool returns its path and size (the model reads files, not pixels, through this tool).
"""
from __future__ import annotations

from . import app_cmd

TARGETS = ("android", "computer")
OPS = {"android": ("list", "screenshot", "tap", "swipe", "type", "key"), "computer": ("status", "screenshot", "click", "type", "key")}
FIELDS = ("serial", "x", "y", "x1", "y1", "x2", "y2", "ms", "text", "key", "button", "double")
WAIT = 330  # seconds: a computer action waits for the user to press Allow


def build(target: str, op: str, **kw) -> dict:
    """The body sent to the app. Unknown or empty fields are dropped; the app validates the rest."""
    if target not in TARGETS:
        raise ValueError("target must be android or computer")
    if op not in OPS[target]:
        raise ValueError(f"op must be one of {', '.join(OPS[target])} for {target}")
    body = {"action": "device", "target": target, "op": op}
    body.update({k: v for k, v in kw.items() if k in FIELDS and v is not None and v != ""})
    return body


def summary(body: dict) -> str:
    t = body.get("serial") or "the Android emulator"
    op = body["op"]
    if op == "tap":
        return f"tap {body.get('x')},{body.get('y')} on {t}"
    if op == "swipe":
        return f"swipe {body.get('x1')},{body.get('y1')} to {body.get('x2')},{body.get('y2')} on {t}"
    if op == "type":
        return f"type {str(body.get('text', ''))[:80]!r} on {t}"
    if op == "key":
        return f"press {body.get('key')} on {t}"
    return f"{op} on {t}"


def run(sess, target: str = "", op: str = "", **kw) -> str:
    from .tools import ToolError  # late: tools imports this module

    try:
        body = build(target, op, **kw)
    except ValueError as e:
        raise ToolError(str(e)) from None
    # Android actions that change something ask here (no "always"); the list and a screenshot of an emulator the user started still ask:
    # a picture of a phone can hold private data.
    if target == "android" and op != "list" and not sess.approve("device", summary(body), external=True):
        return "ERROR: user declined the device action"
    try:
        reply = app_cmd.send(body, timeout=WAIT)
    except app_cmd.ChannelError as e:
        raise ToolError(str(e)) from None
    if not reply.get("ok"):
        raise ToolError(str(reply.get("error", "the app refused"))[:300])
    value = reply.get("value")
    if isinstance(value, dict) and value.get("path"):
        return f"saved {value['path']} ({value.get('width')}x{value.get('height')} px). Coordinates for tap/click are pixels of this picture."
    return str(value)[:4000] if value is not None else "done"
