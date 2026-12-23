"""Session list management for Jade Desktop: rename, delete and pin sessions.

The engine already writes one JSON file per finished session in the history folder. These requests edit those files
and keep pins in one small sidecar file next to the history folder (never inside it, so `list_history` ignores it).
Session ids are validated strictly and the resulting path must stay inside the history folder.

Requests (mixed into serve.Server):
  rename_session {session_id, title}   delete_session {session_id}   pin_session {session_id, pinned}
"""
from __future__ import annotations

import json
import os
import re
from pathlib import Path

from . import config as cfgmod
from . import flows
from .safety import redact

SESSION_ID = re.compile(r"^[0-9A-Za-z_-]{1,40}$")
MAX_TITLE = 200
MAX_PINS = 200


def meta_path() -> Path:
    return cfgmod.config_dir() / "sessions_meta.json"


def _atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def pinned_ids() -> list[str]:
    try:
        data = json.loads(meta_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    pins = data.get("pinned") if isinstance(data, dict) else None
    return [p for p in pins if isinstance(p, str) and SESSION_ID.match(p)] if isinstance(pins, list) else []


def _save_pins(pins: list[str]) -> None:
    _atomic_write(meta_path(), json.dumps({"pinned": pins[:MAX_PINS]}, indent=1))


def session_file(session_id) -> Path:
    """Map a session id to its history file. Rejects anything that is not a plain id or that escapes the folder."""
    if not isinstance(session_id, str) or not SESSION_ID.match(session_id):
        raise ValueError("bad session id")
    base = flows.history_dir().resolve()
    p = (base / f"{session_id}.json").resolve()
    if p.parent != base:
        raise ValueError("bad session id")
    if not p.is_file():
        raise ValueError("no such session")
    return p


def clean_title(title) -> str:
    if not isinstance(title, str):
        raise ValueError("title must be a string")
    t = " ".join(redact(title).split())
    if not t or len(t) > MAX_TITLE or any(ord(c) < 32 for c in t):
        raise ValueError("title must be 1 to 200 characters")
    return t


def rename_session(session_id, title) -> str:
    p = session_file(session_id)
    t = clean_title(title)
    data = flows.load_history(p)
    data["title"] = t
    _atomic_write(p, json.dumps(data, indent=1, default=str))
    return t


def delete_session(session_id) -> None:
    p = session_file(session_id)
    p.unlink()
    pins = pinned_ids()
    if session_id in pins:
        _save_pins([x for x in pins if x != session_id])


def set_pinned(session_id, pinned) -> bool:
    session_file(session_id)
    if not isinstance(pinned, bool):
        raise ValueError("pinned must be true or false")
    pins = [x for x in pinned_ids() if x != session_id]
    if pinned:
        if len(pins) >= MAX_PINS:
            raise ValueError("too many pinned sessions")
        pins.insert(0, session_id)
    _save_pins(pins)
    return pinned


class ShellRequests:
    """Mixin for serve.Server."""

    def do_rename_session(self, rid, req):
        title = rename_session(req.get("session_id"), req.get("title"))
        self.reply(rid, session_id=req["session_id"], title=title)

    def do_delete_session(self, rid, req):
        delete_session(req.get("session_id"))
        self.reply(rid, session_id=req["session_id"])

    def do_pin_session(self, rid, req):
        pinned = set_pinned(req.get("session_id"), req.get("pinned"))
        self.reply(rid, session_id=req["session_id"], pinned=pinned)
