"""MCP servers as agent tools for the API provider: `mcp__<server>__<tool>`.

McpHub starts the session's enabled servers, lists their tools and routes calls. Every call goes through
Session.approve (see tools.execute); a server marked write-capable is never remembered with "always" unless yolo.
"""
from __future__ import annotations

import re
import threading

from . import mcp_client as mc

PREFIX = "mcp__"
NAME_OK = re.compile(r"[^A-Za-z0-9_-]")
MAX_DESC = 1000


def validate_servers(v) -> list[dict]:
    """The `mcp_servers` field of start_session: a list of resolved server configs, ids unique."""
    if v is None:
        return []
    if not isinstance(v, list) or len(v) > mc.MAX_SERVERS:
        raise ValueError(f"mcp_servers must be a list of at most {mc.MAX_SERVERS} servers")
    out = [mc.validate_server(s) for s in v]
    ids = [s["id"] for s in out]
    if len(set(ids)) != len(ids):
        raise ValueError("mcp_servers has a duplicate id")
    return out


def tool_name(server: str, tool: str, taken: set) -> str:
    base = PREFIX + server + "__" + NAME_OK.sub("_", tool)
    name, n = base[:64], 2
    while name in taken:
        suffix = f"_{n}"
        name, n = base[: 64 - len(suffix)] + suffix, n + 1
    return name


def clean_schema(s) -> dict:
    return s if isinstance(s, dict) and s.get("type") == "object" else {"type": "object", "properties": {}}


class McpHub:
    def __init__(self, servers: list[dict], cwd: str | None = None):
        self.cwd = cwd
        self.clients: dict[str, mc._Base] = {}
        self.cfgs = {s["id"]: s for s in servers if s["enabled"]}
        self.tools: dict[str, dict] = {}  # exposed name -> {server, tool, description, input_schema}
        self.report: list[tuple[str, str, str]] = []  # (server, "ok"|"warn", text)

    def start(self) -> None:
        """Connect every enabled server in parallel; a server that fails is skipped with a warning."""
        found: dict[str, list] = {}

        def one(cfg):
            cl = None
            try:
                cl = mc.open_client(cfg, self.cwd)
                cl.handshake()
                found[cfg["id"]] = cl.list_tools()
                self.clients[cfg["id"]] = cl
            except Exception as e:
                if cl is not None:
                    cl.close()
                self.report.append((cfg["id"], "warn", mc.scrub(f"mcp {cfg['id']}: {e}", cfg)[:300]))

        threads = [threading.Thread(target=one, args=(c,), daemon=True) for c in self.cfgs.values()]
        for t in threads:
            t.start()
        for t in threads:
            t.join(mc.TEST_TIMEOUT + 5)
        taken: set = set()
        for sid in self.cfgs:  # config order keeps tool names stable
            for t in found.get(sid, []):
                name = tool_name(sid, t["name"], taken)
                taken.add(name)
                self.tools[name] = {"server": sid, "tool": t["name"], "input_schema": clean_schema(t.get("inputSchema")),
                                    "description": mc.scrub(f"[{sid}] {t.get('description') or t.get('title') or t['name']}", self.cfgs[sid])[:MAX_DESC]}
            if sid in self.clients:
                self.report.append((sid, "ok", f"mcp {sid}: {len(found.get(sid, []))} tools"))

    def schemas(self, readonly: bool = False) -> list:
        return [{"name": n, "description": t["description"], "input_schema": t["input_schema"]} for n, t in self.tools.items()
                if not (readonly and self.cfgs[t["server"]]["write"])]

    def owns(self, name: str) -> bool:
        return name in self.tools

    def write_capable(self, name: str) -> bool:
        return self.cfgs[self.tools[name]["server"]]["write"]

    def call(self, name: str, args: dict) -> tuple[str, bool]:
        t = self.tools[name]
        cfg = self.cfgs[t["server"]]
        try:
            text, is_err = self.clients[t["server"]].call_tool(t["tool"], args if isinstance(args, dict) else {})
        except mc.McpError as e:
            return mc.scrub(f"ERROR: mcp {t['server']}: {e}", cfg), True
        text = mc.scrub(text, cfg)
        if len(text) > mc.MAX_OUT:
            text = text[: mc.MAX_OUT] + "\n... [truncated]"
        return (("ERROR: " + text) if is_err else text), is_err

    def close(self) -> None:
        for cl in self.clients.values():
            cl.close()
        self.clients.clear()
        self.tools.clear()
