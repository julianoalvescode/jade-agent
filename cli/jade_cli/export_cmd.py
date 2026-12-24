"""`jade export`: saved sessions as training-style trajectories (one JSON object per line), secrets redacted.

  --format jsonl      {id, title, model, time, project, status, metadata, messages: [{role, content, tool_calls?}]}
  --format sharegpt   {id, conversations: [{from: human|gpt|function_call|observation, value}]}

Only the redacted local history is read (the same files `jade history` shows). Key-like text is removed again on export,
and your home folder is written as ~ so a user name does not leak through a path.
"""
from __future__ import annotations

import datetime as dt
import json
import re
import sys
from pathlib import Path

from . import flows
from .safety import redact

FORMATS = ("jsonl", "sharegpt")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
HOME = str(Path.home())


def add_parser(sub, common) -> None:
    p = sub.add_parser("export", parents=[common], help="saved sessions as training-style trajectories (jsonl or sharegpt, redacted)")
    p.add_argument("--format", choices=FORMATS, default="jsonl")
    p.add_argument("--from", dest="from_", metavar="YYYY-MM-DD", help="first day (default: the oldest session)")
    p.add_argument("--to", metavar="YYYY-MM-DD", help="last day (default: today)")
    p.add_argument("--out", help="file to write (default: standard output)")


def _scrub(obj):
    if isinstance(obj, str):
        s = redact(obj)
        return s.replace(HOME, "~") if len(HOME) > 3 else s
    if isinstance(obj, dict):
        return {k: _scrub(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_scrub(v) for v in obj]
    return obj


def _load(text):
    try:
        return json.loads(text)
    except (TypeError, ValueError):
        return text  # an entry cut at 20000 characters stays plain text


def _text(c) -> str:
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        return "".join(b.get("text", "") for b in c if isinstance(b, dict) and b.get("type") == "text")
    return json.dumps(c, ensure_ascii=False)


def messages(d: dict) -> list[dict]:
    """The transcript as role/content messages; tool calls sit on the assistant message, results are role=tool."""
    out = []
    for e in d.get("transcript", []):
        role, c = e.get("role"), _load(e.get("content", ""))
        if role == "assistant":
            m = {"role": "assistant", "content": _text(c)}
            calls = [{"name": b.get("name", ""), "arguments": b.get("input", {})} for b in c if isinstance(b, dict) and b.get("type") == "tool_use"] if isinstance(c, list) else []
            if calls:
                m["tool_calls"] = calls
            out.append(m)
        elif role == "tool" and isinstance(c, dict):
            out.append({"role": "tool", "name": c.get("name", ""), "content": str(c.get("out", "")), "is_error": bool(c.get("error"))})
        elif role in ("user", "tool"):
            out.append({"role": role, "content": _text(c)})
    return out


def sharegpt(msgs: list[dict]) -> list[dict]:
    conv = []
    for m in msgs:
        if m["role"] == "user":
            conv.append({"from": "human", "value": m["content"]})
        elif m["role"] == "assistant":
            if m["content"]:
                conv.append({"from": "gpt", "value": m["content"]})
            conv += [{"from": "function_call", "value": json.dumps(c, ensure_ascii=False)} for c in m.get("tool_calls", [])]
        else:
            conv.append({"from": "observation", "value": m["content"]})
    return conv


def record(d: dict, sid: str, fmt: str) -> dict:
    msgs = messages(d)
    if fmt == "sharegpt":
        return _scrub({"id": sid, "conversations": sharegpt(msgs)})
    meta = {k: d.get(k) for k in ("tokens_in", "tokens_out", "cost_estimate_usd", "phase")}
    return _scrub({"id": sid, "title": d.get("title", ""), "model": d.get("model", ""), "time": d.get("time", ""), "project": d.get("project", ""),
                   "status": d.get("status", ""), "metadata": meta, "messages": msgs})


def check_date(value, name: str) -> str | None:
    if value in (None, ""):
        return None
    if not isinstance(value, str) or not DATE_RE.match(value):
        raise ValueError(f"{name} must look like 2026-12-31")
    dt.date.fromisoformat(value)
    return value


def export_text(fmt: str, from_=None, to=None, ids=None) -> tuple[str, int]:
    """JSON lines for the sessions saved between the two days (inclusive); `ids` limits it to those session ids."""
    if fmt not in FORMATS:
        raise ValueError("format must be jsonl or sharegpt")
    lo, hi = check_date(from_, "from"), check_date(to, "to")
    lines = []
    for p in sorted(flows.list_history(100000)):
        if ids is not None and p.stem not in ids:
            continue
        try:
            d = flows.load_history(p)
        except (OSError, ValueError):
            continue
        day = str(d.get("time", ""))[:10]
        if (lo and day < lo) or (hi and day > hi) or not d.get("transcript"):
            continue
        lines.append(json.dumps(record(d, p.stem, fmt), ensure_ascii=False))
    return "".join(ln + "\n" for ln in lines), len(lines)


def write_export(path: str, fmt: str, from_=None, to=None, ids=None) -> dict:
    text, n = export_text(fmt, from_, to, ids)
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(text, encoding="utf-8", newline="\n")
    return {"count": n, "path": str(out), "bytes": len(text.encode("utf-8"))}


def cmd_export(args, console) -> int:
    try:
        if args.out:
            r = write_export(str(Path(args.out).expanduser().resolve()), args.format, args.from_, args.to)
            console.status("ok", f"{r['count']} session(s) -> {r['path']}")
            return 0
        text, n = export_text(args.format, args.from_, args.to)
    except ValueError as e:
        console.status("err", str(e))
        return 2
    sys.stdout.write(text)
    return 0
