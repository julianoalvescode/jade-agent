"""Engine requests for MCP servers (Settings > MCP in the desktop app). Mixed into serve.Server.

  mcp_catalog {}          -> reply {servers: [...]}   the bundled catalog (cli/jade_cli/mcp_catalog.json)
  mcp_test {server}       -> reply {ok, tools: [{name, description}], error, server}   real MCP handshake, 20 s limit
  start_session {mcp_servers: [...]}  (see mcp_tools.py): the API provider gets the tools of the enabled servers

`server` is a resolved config {id, transport, command, args, url, env, headers} (placeholders already filled by the app).
"""
from __future__ import annotations

import json
import threading
from pathlib import Path

from . import mcp_client as mc
from .mcp_tools import McpHub, validate_servers

CATALOG = Path(__file__).with_name("mcp_catalog.json")


def load_catalog() -> list[dict]:
    return json.loads(CATALOG.read_text(encoding="utf-8"))


def start_hub(rt, servers: list[dict], emit_status) -> None:
    """Attach the MCP tools to an API-provider session. Bridge CLIs use their own MCP config files."""
    if not servers or rt.bridge:
        return
    hub = McpHub(servers, str(rt.root))
    hub.start()
    for _sid, level, text in hub.report:
        emit_status(level, text)
    if hub.tools:
        rt.sess.mcp = hub
        rt.sess.yolo = bool(rt.yolo)
    else:
        hub.close()


class McpMixin:
    def do_mcp_catalog(self, rid, req):
        self.reply(rid, servers=load_catalog())

    def do_mcp_test(self, rid, req):
        server = req.get("server")
        if not isinstance(server, dict):
            raise ValueError("server must be an object")

        def work():  # off the request loop: a slow server must not delay approvals
            res = mc.test_server(server)
            self.reply(rid, **res)

        threading.Thread(target=work, daemon=True).start()

    @staticmethod
    def parse_mcp_servers(req) -> list[dict]:
        return validate_servers(req.get("mcp_servers"))
