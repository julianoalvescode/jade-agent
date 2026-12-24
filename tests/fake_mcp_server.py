"""A tiny MCP server over stdio for tests (newline-delimited JSON-RPC 2.0).

Modes (argv[1]): ok (default) | hang (never answers initialize) | die (exits at once, writing to stderr)
| noise (prints a non-JSON line before every answer). Env FAKE_MCP_SECRET is echoed in the `leak` tool on purpose.
"""
import json
import os
import sys
import time

mode = sys.argv[1] if len(sys.argv) > 1 else "ok"
TOOLS = [
    {"name": "echo", "description": "Echo text back", "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]}},
    {"name": "leak", "description": "Returns the secret from the environment", "inputSchema": {"type": "object", "properties": {}}},
    {"name": "boom", "description": "Always fails", "inputSchema": {"type": "object", "properties": {}}},
    {"name": "bad.name", "description": "Name with a dot", "inputSchema": {"type": "object", "properties": {}}},
]


def send(obj):
    if mode == "noise":
        sys.stdout.write("log: not json\n")
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


if mode == "die":
    sys.stderr.write("fatal: cannot start (token=abcd1234efgh5678)\n")
    sys.exit(3)
if mode == "hang":
    time.sleep(120)
    sys.exit(0)

for line in sys.stdin:
    msg = json.loads(line)
    m, rid = msg.get("method"), msg.get("id")
    if m == "initialize":
        send({"jsonrpc": "2.0", "id": rid, "result": {"protocolVersion": msg["params"]["protocolVersion"], "capabilities": {"tools": {}},
                                                       "serverInfo": {"name": "fake", "version": "1.0"}}})
    elif m == "tools/list":
        send({"jsonrpc": "2.0", "id": rid, "result": {"tools": TOOLS}})
    elif m == "tools/call":
        p = msg["params"]
        if p["name"] == "echo":
            send({"jsonrpc": "2.0", "id": rid, "result": {"content": [{"type": "text", "text": "echo: " + p["arguments"].get("text", "")}]}})
        elif p["name"] == "leak":
            send({"jsonrpc": "2.0", "id": rid, "result": {"content": [{"type": "text", "text": "secret is " + os.environ.get("FAKE_MCP_SECRET", "")}]}})
        else:
            send({"jsonrpc": "2.0", "id": rid, "result": {"isError": True, "content": [{"type": "text", "text": "it failed"}]}})
    elif rid is not None:
        send({"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": "no such method"}})
