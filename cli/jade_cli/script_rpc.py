"""Runs a Python script with a per-run authenticated localhost socket so the script can call Jade's tools (see rpc.py).

  RpcServer(sess)            one socket for one script run; every request carries the run's random token
  run_script(sess, file)     start the script, serve its calls, return (exit code, output)
  tool_run_script(...)       the API agent's run_script tool: the user must approve the script first, every time

The script itself is NOT sandboxed (it is your Python on your computer); the approval is the gate. What the script asks
Jade to do goes through tools.execute, so confinement, .env protection, approvals and redaction still apply to it.
"""
from __future__ import annotations

import hmac
import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

from . import runtime as runtime_mod
from . import tools as toolmod
from .safety import redact

MAX_LINE = 4_000_000
MAX_CODE = 100_000
LIB_DIR = str(Path(__file__).resolve().parent.parent)  # the folder that holds the jade_cli package
ARGS = {
    "read_file": {"path"},
    "write_file": {"path", "content"},
    "run": {"command", "timeout"},
    "search": {"pattern", "path", "max_results"},
    "memory": {"command", "args"},
}


class RpcFail(Exception):
    pass


class RpcServer:
    def __init__(self, sess):
        self.sess = sess
        self.token = secrets.token_hex(24)
        self.lock = threading.Lock()  # one call at a time: approvals must not interleave
        self.closed = False
        self.sock = None
        self.port = 0

    def start(self) -> int:
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(4)
        self.sock.settimeout(0.3)
        self.port = self.sock.getsockname()[1]
        threading.Thread(target=self._accept, daemon=True).start()
        return self.port

    def close(self) -> None:
        self.closed = True
        if self.sock:
            self.sock.close()

    def _accept(self) -> None:
        while not self.closed:
            try:
                c, _ = self.sock.accept()
            except socket.timeout:
                continue
            except OSError:
                return
            threading.Thread(target=self._client, args=(c,), daemon=True).start()

    def _client(self, c) -> None:
        with c, c.makefile("rwb") as f:
            for line in iter(lambda: f.readline(MAX_LINE), b""):
                reply, keep = self.answer(line)
                f.write((json.dumps(reply) + "\n").encode("utf-8"))
                f.flush()
                if not keep:
                    return

    def answer(self, line: bytes) -> tuple[dict, bool]:
        """One request line -> (reply, keep the connection). A wrong token ends the connection."""
        try:
            req = json.loads(line)
            if not isinstance(req, dict):
                raise ValueError
        except ValueError:
            return {"id": None, "ok": False, "error": "bad request"}, False
        tok = req.get("token")
        if not isinstance(tok, str) or not hmac.compare_digest(tok.encode(), self.token.encode()):
            return {"id": req.get("id"), "ok": False, "error": "bad token"}, False
        try:
            with self.lock:
                return {"id": req.get("id"), "ok": True, "result": self.dispatch(req.get("method"), req.get("params"))}, True
        except RpcFail as e:
            return {"id": req.get("id"), "ok": False, "error": redact(str(e))}, True

    def dispatch(self, method, params):
        if method not in ARGS:
            raise RpcFail("unknown method")
        if not isinstance(params, dict) or not set(params) <= ARGS[method]:
            raise RpcFail("bad arguments")
        s = self.sess
        if method == "read_file":
            try:
                return redact(toolmod.read_text(s, params.get("path", "")))
            except (toolmod.ToolError, runtime_mod.RuntimeFail) as e:
                raise RpcFail(str(e))
        tool = {"write_file": "write_file", "run": "run_command", "search": "search", "memory": "memory"}[method]
        text, err = toolmod.execute(s, tool, params)
        if err:
            raise RpcFail(text.removeprefix("ERROR: "))
        if method == "run":
            head, _, body = text.partition("\n")
            return {"exit": int(head.split()[1]), "output": body}
        return text


def run_script(sess, file: Path, timeout: int = 120, argv: list | None = None) -> tuple[int, str]:
    server = RpcServer(sess)
    port = server.start()
    env = toolmod._clean_env()
    env.update(JADE_RPC_PORT=str(port), JADE_RPC_TOKEN=server.token, PYTHONUTF8="1", PYTHONIOENCODING="utf-8",
               PYTHONPATH=LIB_DIR + os.pathsep + env.get("PYTHONPATH", ""))
    try:
        p = subprocess.Popen([sys.executable, "-u", str(file), *(argv or [])], cwd=str(sess.root), env=env, stdin=subprocess.DEVNULL,
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
        try:
            out, _ = p.communicate(timeout=max(1, min(int(timeout), 3600)))
        except subprocess.TimeoutExpired:
            p.kill()
            p.communicate()
            raise toolmod.ToolError("script timed out")
        except BaseException:  # Ctrl+C: do not leave the script running
            p.kill()
            raise
        return p.returncode, redact(out or "")
    finally:
        server.close()


def tool_run_script(sess, path: str, code: str, timeout: int) -> str:
    if bool(path) == bool(code):
        raise toolmod.ToolError("pass exactly one of path or code")
    tmp = None
    try:
        if code:
            if len(code) > MAX_CODE:
                raise toolmod.ToolError("script too long")
            fd, name = tempfile.mkstemp(prefix="jade-script-", suffix=".py")
            tmp = Path(name)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(code)
            file, shown = tmp, code
        else:
            file = toolmod._safe(sess, path)
            if not file.is_file() or file.suffix != ".py" or file.stat().st_size > MAX_CODE:
                raise toolmod.ToolError("path must be a .py file inside the project (up to 100 KB)")
            shown = file.read_text(encoding="utf-8", errors="replace")
        head = "\n".join(shown.splitlines()[:25])
        sess.console.write(sess.console.c("gray", "script ") + redact(path or "(inline)") + "\n" + redact(head))
        if not sess.approve("script", f"run this Python script ({len(shown.splitlines())} lines; it is not sandboxed)", external=True):
            raise toolmod.ToolError("user declined the script")
        rc, out = run_script(sess, file, timeout)
        sess.checks.append({"command": "run_script " + (path or "(inline)"), "exit": rc})
        return f"exit {rc}\n{out[-toolmod.MAX_OUT:]}"
    finally:
        if tmp:
            tmp.unlink(missing_ok=True)
