"""Minimal MCP client (stdlib only): stdio (newline-delimited JSON-RPC 2.0) and Streamable HTTP.

Used by the engine to test a server (`mcp_test`) and to give the API provider the tools of the user's MCP servers.
Secrets (env values, header values) never leave this module: every error and tool output is redacted first.
"""
from __future__ import annotations

import json
import os
import queue
import re
import shutil
import signal
import subprocess
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import urlparse

from .safety import redact

PROTOCOL = "2025-06-18"
CLIENT_INFO = {"name": "jade", "version": "2"}
TEST_TIMEOUT = 20.0
CALL_TIMEOUT = 120.0
MAX_TOOLS = 500
MAX_OUT = 20_000
MAX_SERVERS = 20
ID_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]|_(?!_)){0,39}$")
ENV_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,99}$")
HEADER_RE = re.compile(r"^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$")
LOOPBACK = {"localhost", "127.0.0.1", "::1"}


class McpError(Exception):
    pass


# -- config validation ---------------------------------------------------------
def _pairs(v, what: str, name_re) -> dict:
    """env / headers arrive as {NAME: value} (or a list of {name, value}); returns a clean str->str dict."""
    if v is None:
        return {}
    if isinstance(v, list):
        if not all(isinstance(i, dict) for i in v):
            raise ValueError(f"{what} must be an object")
        v = {i.get("name"): i.get("value") for i in v}
    if not isinstance(v, dict) or len(v) > 50:
        raise ValueError(f"{what} must be an object with at most 50 entries")
    out = {}
    for k, val in v.items():
        if not isinstance(k, str) or not name_re.match(k) or not isinstance(val, str) or len(val) > 8000 or "\n" in val or "\r" in val:
            raise ValueError(f"{what} has an invalid entry")
        out[k] = val
    return out


def validate_server(s) -> dict:
    """Check one resolved server config (shape only; nothing is started). Returns a clean copy."""
    if not isinstance(s, dict):
        raise ValueError("a server must be an object")
    sid = s.get("id")
    if not isinstance(sid, str) or not ID_RE.match(sid):
        raise ValueError("server id must be lowercase letters, digits, - or single _ (max 40)")
    tr = s.get("transport")
    if tr not in ("stdio", "http"):
        raise ValueError("transport must be stdio or http")
    out = {"id": sid, "transport": tr, "enabled": s.get("enabled", True), "write": s.get("write", True),
           "env": _pairs(s.get("env"), "env", ENV_RE), "headers": _pairs(s.get("headers"), "headers", HEADER_RE)}
    if not isinstance(out["enabled"], bool) or not isinstance(out["write"], bool):
        raise ValueError("enabled and write must be booleans")
    if tr == "stdio":
        cmd, args = s.get("command"), s.get("args", [])
        if not isinstance(cmd, str) or not cmd.strip() or len(cmd) > 1000 or "\n" in cmd or "\x00" in cmd:
            raise ValueError("command must be a non-empty string")
        if not isinstance(args, list) or len(args) > 100 or not all(isinstance(a, str) and len(a) <= 4000 and "\x00" not in a for a in args):
            raise ValueError("args must be a list of up to 100 strings")
        out.update(command=cmd.strip(), args=list(args), url="")
    else:
        url = s.get("url")
        if not isinstance(url, str) or len(url) > 2000:
            raise ValueError("url must be a string")
        u = urlparse(url)
        if u.scheme not in ("http", "https") or not u.hostname or u.username or u.password:
            raise ValueError("url must be http(s) without credentials")
        if u.scheme == "http" and u.hostname not in LOOPBACK:
            raise ValueError("plain http is only allowed for localhost; use https")
        out.update(url=url, command="", args=[])
    return out


def _secrets(cfg: dict) -> list[str]:
    vals = [v for v in [*cfg.get("env", {}).values(), *cfg.get("headers", {}).values()] if len(v) >= 4]
    for v in list(vals):  # "Bearer xyz": hide the token part as well
        parts = v.split(" ", 1)
        if len(parts) == 2 and len(parts[1]) >= 4:
            vals.append(parts[1])
    return sorted(set(vals), key=len, reverse=True)


def scrub(text, cfg: dict) -> str:
    """Remove the server's own secret values, then anything key-like, and cap the length."""
    s = str(text)
    for v in _secrets(cfg):
        s = s.replace(v, "[REDACTED]")
    s = re.sub(r"(?i)([?&](?:key|token|api[_-]?key|access_token|secret|password)=)[^&\s\"']+", r"\1[REDACTED]", s)
    return redact(s)


# -- process helpers -----------------------------------------------------------
def kill_tree(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True, stdin=subprocess.DEVNULL, timeout=10)
        else:
            os.killpg(proc.pid, signal.SIGKILL)
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        proc.kill()
    except OSError:
        pass
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        pass


def _resolve_command(cmd: str, env: dict) -> str:
    """Windows needs the real file (npx -> npx.cmd); elsewhere Popen finds it itself."""
    return shutil.which(cmd, path=env.get("PATH") or env.get("Path")) or cmd


# -- clients -------------------------------------------------------------------
class _Base:
    def __init__(self, cfg: dict):
        self.cfg = cfg
        self.lock = threading.Lock()  # one request at a time per server
        self.next_id = 1
        self.server_info: dict = {}
        self.protocol = PROTOCOL
        self.initialized = False

    # transport-specific: send a request / notification
    def _request(self, method: str, params: dict | None, deadline: float):
        raise NotImplementedError

    def _notify(self, method: str, params: dict | None, deadline: float) -> None:
        raise NotImplementedError

    def close(self) -> None:
        pass

    def handshake(self, timeout: float = TEST_TIMEOUT) -> None:
        dl = time.monotonic() + timeout
        res = self._request("initialize", {"protocolVersion": PROTOCOL, "capabilities": {}, "clientInfo": CLIENT_INFO}, dl)
        if not isinstance(res, dict):
            raise McpError("server answered initialize with something unexpected")
        self.server_info = res.get("serverInfo") if isinstance(res.get("serverInfo"), dict) else {}
        self.protocol = res.get("protocolVersion") if isinstance(res.get("protocolVersion"), str) else PROTOCOL
        self.initialized = True
        self._notify("notifications/initialized", None, dl)

    def list_tools(self, timeout: float = TEST_TIMEOUT) -> list[dict]:
        dl = time.monotonic() + timeout
        tools, cursor = [], None
        for _ in range(20):
            res = self._request("tools/list", {"cursor": cursor} if cursor else {}, dl)
            if not isinstance(res, dict) or not isinstance(res.get("tools"), list):
                raise McpError("tools/list answered with something unexpected")
            tools += [t for t in res["tools"] if isinstance(t, dict) and isinstance(t.get("name"), str)]
            cursor = res.get("nextCursor")
            if not cursor or len(tools) >= MAX_TOOLS:
                break
        return tools[:MAX_TOOLS]

    def call_tool(self, name: str, arguments: dict, timeout: float = CALL_TIMEOUT) -> tuple[str, bool]:
        res = self._request("tools/call", {"name": name, "arguments": arguments or {}}, time.monotonic() + timeout)
        if not isinstance(res, dict):
            raise McpError("tools/call answered with something unexpected")
        parts = []
        for c in res.get("content") or []:
            if not isinstance(c, dict):
                continue
            if c.get("type") == "text":
                parts.append(str(c.get("text", "")))
            elif c.get("type") == "resource" and isinstance(c.get("resource"), dict):
                parts.append(str(c["resource"].get("text") or c["resource"].get("uri") or "[resource]"))
            else:
                parts.append(f"[{c.get('type', 'content')} not shown]")
        if not parts and res.get("structuredContent") is not None:
            parts.append(json.dumps(res["structuredContent"], ensure_ascii=False))
        return "\n".join(parts), bool(res.get("isError"))

    @staticmethod
    def _error(msg: dict) -> McpError:
        e = msg.get("error")
        if isinstance(e, dict):
            return McpError(f"{e.get('message', 'error')} (code {e.get('code')})")
        return McpError("server returned an error")


class StdioClient(_Base):
    def __init__(self, cfg: dict, cwd: str | None = None):
        super().__init__(cfg)
        env = {**os.environ, **cfg["env"]}
        argv = [_resolve_command(cfg["command"], env), *cfg["args"]]
        kw = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {"start_new_session": True}
        try:
            self.proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, cwd=cwd or None, **kw)
        except OSError as e:
            raise McpError(f"could not start the command: {e.strerror or type(e).__name__}") from None
        self.lines: queue.Queue = queue.Queue()
        self.err_tail: list[str] = []
        threading.Thread(target=self._read_out, daemon=True).start()
        threading.Thread(target=self._read_err, daemon=True).start()

    def _read_out(self):
        try:
            for raw in iter(self.proc.stdout.readline, b""):
                self.lines.put(raw)
        except (OSError, ValueError):
            pass
        self.lines.put(None)

    def _read_err(self):
        try:
            for raw in iter(self.proc.stderr.readline, b""):
                self.err_tail = (self.err_tail + [raw.decode("utf-8", "replace").rstrip()])[-8:]
        except (OSError, ValueError):
            pass

    def _send(self, obj: dict) -> None:
        try:
            self.proc.stdin.write((json.dumps(obj, separators=(",", ":")) + "\n").encode("utf-8"))
            self.proc.stdin.flush()
        except (OSError, ValueError):
            raise McpError(self._exit_text()) from None

    def _exit_text(self) -> str:
        tail = " | ".join(x for x in self.err_tail if x)[-300:]
        return "the server process ended" + (f": {tail}" if tail else "")

    def _notify(self, method, params, deadline):
        self._send({"jsonrpc": "2.0", "method": method, **({"params": params} if params else {})})

    def _request(self, method, params, deadline):
        with self.lock:
            rid = self.next_id
            self.next_id += 1
            self._send({"jsonrpc": "2.0", "id": rid, "method": method, **({"params": params} if params is not None else {})})
            while True:
                left = deadline - time.monotonic()
                if left <= 0:
                    raise McpError(f"timed out waiting for {method}")
                try:
                    raw = self.lines.get(timeout=min(left, 1.0))
                except queue.Empty:
                    continue
                if raw is None:
                    raise McpError(self._exit_text())
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue  # stray log line on stdout
                if not isinstance(msg, dict):
                    continue
                if "method" in msg and "id" in msg:  # server -> client request: we support none but ping
                    ans = {"result": {}} if msg["method"] == "ping" else {"error": {"code": -32601, "message": "not supported by this client"}}
                    self._send({"jsonrpc": "2.0", "id": msg["id"], **ans})
                    continue
                if msg.get("id") == rid and "method" not in msg:
                    if "error" in msg:
                        raise self._error(msg)
                    return msg.get("result")

    def close(self):
        try:
            self.proc.stdin.close()
        except (OSError, ValueError):
            pass
        kill_tree(self.proc)
        for pipe in (self.proc.stdout, self.proc.stderr):
            try:
                pipe.close()
            except (OSError, ValueError):
                pass


class HttpClient(_Base):
    def __init__(self, cfg: dict):
        super().__init__(cfg)
        self.session_id = ""

    def _headers(self) -> dict:
        h = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream", "User-Agent": "jade-mcp/2"}
        h.update(self.cfg["headers"])
        if self.session_id:
            h["Mcp-Session-Id"] = self.session_id
        if self.initialized:
            h["MCP-Protocol-Version"] = self.protocol
        return h

    def _post(self, body: dict, deadline: float):
        left = deadline - time.monotonic()
        if left <= 0:
            raise McpError("timed out")
        req = urllib.request.Request(self.cfg["url"], data=json.dumps(body).encode("utf-8"), headers=self._headers(), method="POST")
        try:
            return urllib.request.urlopen(req, timeout=min(left, 30))
        except urllib.error.HTTPError as e:
            hint = " (authentication needed: check the token or header)" if e.code in (401, 403) else ""
            raise McpError(f"HTTP {e.code} {e.reason}{hint}") from None
        except (urllib.error.URLError, OSError) as e:
            raise McpError(f"connection failed: {getattr(e, 'reason', e)}") from None

    def _notify(self, method, params, deadline):
        r = self._post({"jsonrpc": "2.0", "method": method, **({"params": params} if params else {})}, deadline)
        r.read(1024)
        r.close()

    def _request(self, method, params, deadline):
        with self.lock:
            rid = self.next_id
            self.next_id += 1
            r = self._post({"jsonrpc": "2.0", "id": rid, "method": method, **({"params": params} if params is not None else {})}, deadline)
            try:
                sid = r.headers.get("Mcp-Session-Id")
                if sid and not self.session_id:
                    self.session_id = sid
                ctype = (r.headers.get("Content-Type") or "").split(";")[0].strip().lower()
                if ctype == "text/event-stream":
                    msg = self._read_sse(r, rid, deadline)
                else:
                    msg = self._match(json.loads(r.read(5_000_000).decode("utf-8", "replace") or "null"), rid)
            except ValueError:
                raise McpError("server sent an unreadable answer") from None
            except OSError as e:
                raise McpError(f"connection failed: {e}") from None
            finally:
                r.close()
            if msg is None:
                raise McpError(f"no answer to {method}")
            if "error" in msg:
                raise self._error(msg)
            return msg.get("result")

    @staticmethod
    def _match(data, rid):
        for m in data if isinstance(data, list) else [data]:
            if isinstance(m, dict) and m.get("id") == rid and "method" not in m:
                return m
        return None

    def _read_sse(self, r, rid, deadline):
        data: list[str] = []
        while True:
            if time.monotonic() > deadline:
                raise McpError("timed out reading the event stream")
            raw = r.readline()
            if not raw:
                if data:
                    return self._sse_msg(data, rid)
                return None
            line = raw.decode("utf-8", "replace").rstrip("\r\n")
            if line.startswith("data:"):
                data.append(line[5:].lstrip(" "))
            elif line == "" and data:
                msg = self._sse_msg(data, rid)
                data = []
                if msg is not None:
                    return msg

    def _sse_msg(self, data, rid):
        try:
            return self._match(json.loads("\n".join(data)), rid)
        except ValueError:
            return None

    def close(self):
        if not self.session_id:
            return
        try:  # best effort: tell the server the session is over
            req = urllib.request.Request(self.cfg["url"], headers=self._headers(), method="DELETE")
            urllib.request.urlopen(req, timeout=3).close()
        except (urllib.error.URLError, OSError, ValueError):
            pass


def open_client(cfg: dict, cwd: str | None = None) -> _Base:
    """Start the process (stdio) or prepare the HTTP client. No handshake yet."""
    return StdioClient(cfg, cwd) if cfg["transport"] == "stdio" else HttpClient(cfg)


def connect(cfg: dict, cwd: str | None = None, timeout: float = TEST_TIMEOUT) -> _Base:
    """Open a validated config and complete the MCP handshake. Closes the client when the handshake fails."""
    cl = open_client(cfg, cwd)
    try:
        cl.handshake(timeout)
    except BaseException:
        cl.close()
        raise
    return cl


def test_server(server, timeout: float = TEST_TIMEOUT) -> dict:
    """The `mcp_test` request: handshake + tools/list. Always returns {ok, tools, error}; secrets are scrubbed."""
    try:
        cfg = validate_server(server)
    except ValueError as e:
        return {"ok": False, "tools": [], "error": redact(str(e))}
    box: dict = {}

    def run():
        try:
            cl = box["cl"] = open_client(cfg)  # stored before the handshake so a timeout can still kill the process
            cl.handshake(timeout)
            box["tools"] = [{"name": t["name"][:200], "description": scrub(t.get("description") or "", cfg)[:300]} for t in cl.list_tools(timeout)]
            box["server"] = scrub(f"{cl.server_info.get('name', '')} {cl.server_info.get('version', '')}".strip(), cfg)[:100]
        except McpError as e:
            box["error"] = str(e)
        except Exception as e:  # never let a server bug escape
            box["error"] = f"{type(e).__name__}: {e}"

    t = threading.Thread(target=run, daemon=True)
    t.start()
    t.join(timeout + 1)
    if t.is_alive():
        box.setdefault("error", "timed out")
    cl = box.get("cl")
    if cl is not None:
        cl.close()
    if t.is_alive():  # the worker is stuck inside the client: killing the process unblocks it
        t.join(2)
    if "error" in box or "tools" not in box:
        return {"ok": False, "tools": [], "error": scrub(box.get("error", "timed out"), cfg)[:500]}
    return {"ok": True, "tools": box["tools"], "server": box.get("server", ""), "error": ""}
