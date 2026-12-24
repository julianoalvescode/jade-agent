"""Call Jade's tools from a Python script. A script started by `jade script file.py` (or the API agent's run_script tool) can do

    from jade_cli import rpc
    text = rpc.read_file("src/app.py")
    rpc.write_file("notes.txt", text.upper())      # asks you first, like the agent's own edits
    r = rpc.run("python -m unittest")                # asks you first unless the command is on the allow list
    print(r.exit, r.output[-200:])
    hits = rpc.search(r"TODO", "src")
    rpc.memory("search", "billing")

The calls go to Jade over a localhost socket that exists only for this run and is protected by a random token handed to
the script through its environment, so no other program can use it. Every call goes through the same safety rules as the
agent's tools (project confinement, .env protection, approvals, redaction). Standard library only.
"""
from __future__ import annotations

import json
import os
import socket
from collections import namedtuple

MAX_LINE = 4_000_000
RunResult = namedtuple("RunResult", "exit output")


class RpcError(Exception):
    """The call was refused or failed (declined by you, outside the project, bad arguments, not running under Jade)."""


_conn = None
_next_id = 0


def _connect():
    global _conn
    if _conn is None:
        port, token = os.environ.get("JADE_RPC_PORT"), os.environ.get("JADE_RPC_TOKEN")
        if not port or not token:
            raise RpcError("no Jade connection: run this script with `jade script <file>` or the run_script tool")
        s = socket.create_connection(("127.0.0.1", int(port)), timeout=30)
        s.settimeout(None)  # an approval can take as long as you need
        _conn = (s, s.makefile("rwb"), token)
    return _conn


def _call(method: str, **params):
    global _next_id, _conn
    s, f, token = _connect()
    _next_id += 1
    f.write((json.dumps({"id": _next_id, "token": token, "method": method, "params": params}) + "\n").encode("utf-8"))
    f.flush()
    line = f.readline(MAX_LINE)
    if not line:
        _conn = None
        raise RpcError("Jade closed the connection")
    reply = json.loads(line)
    if not reply.get("ok"):
        raise RpcError(str(reply.get("error", "failed")))
    return reply["result"]


def read_file(path: str) -> str:
    """The whole text of a project file."""
    return _call("read_file", path=path)


def write_file(path: str, content: str) -> str:
    """Create or overwrite a project file. You are asked to approve it (shows the diff)."""
    return _call("write_file", path=path, content=content)


def run(command: str, timeout: int = 120) -> RunResult:
    """Run a shell command in the project (or the Docker / SSH runtime). Returns RunResult(exit, output)."""
    r = _call("run", command=command, timeout=timeout)
    return RunResult(int(r["exit"]), str(r["output"]))


def search(pattern: str, path: str = ".", max_results: int = 100) -> str:
    """Regex search in project files; one `file:line:text` per line."""
    return _call("search", pattern=pattern, path=path, max_results=max_results)


def memory(command: str, *args: str) -> str:
    """jade-memory: brief | search | list | stats | where | status | add."""
    return _call("memory", command=command, args=[str(a) for a in args])
