"""MCP: catalog schema, client handshake (stdio + Streamable HTTP), timeouts, redaction, tools for the API provider."""
import json
import os
import re
import sys
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))
sys.path.insert(0, str(ROOT / "tests"))

from jade_cli import mcp_client as mc  # noqa: E402
from jade_cli import mcp_tools, serve_mcp  # noqa: E402
from jade_cli import tools as toolmod  # noqa: E402
from test_cli_serve import Base, Scripted, say, tool  # noqa: E402

FAKE = str(ROOT / "tests" / "fake_mcp_server.py")
SECRET = "s3cr3t-token-value-9876"


def stdio(mode="ok", **kw):
    return {"id": "fake", "transport": "stdio", "command": sys.executable, "args": [FAKE, mode], **kw}


class CatalogTest(unittest.TestCase):
    def setUp(self):
        self.cat = serve_mcp.load_catalog()

    def test_has_the_required_servers(self):
        ids = {s["id"] for s in self.cat}
        for need in ("atlassian-remote", "mcp-atlassian", "github-remote", "github-local", "gitlab", "azure-devops", "datadog", "figma",
                     "sentry", "slack", "linear", "notion", "postgres", "sqlite", "filesystem", "git", "fetch", "memory", "playwright",
                     "chrome-devtools", "supabase", "stripe", "cloudflare", "kubernetes", "docker", "grafana", "pagerduty", "newrelic",
                     "elastic-agent-builder", "mongodb", "redis", "context7"):
            self.assertIn(need, ids)
        self.assertGreaterEqual(len(self.cat), 40)

    def test_schema(self):
        seen = set()
        for s in self.cat:
            sid = s.get("id", "?")
            self.assertRegex(sid, mc.ID_RE, sid)
            self.assertNotIn(sid, seen)
            seen.add(sid)
            for k in ("name", "vendor", "category", "description", "docs_url"):
                self.assertTrue(isinstance(s.get(k), str) and s[k].strip(), f"{sid}.{k}")
            self.assertTrue(s["docs_url"].startswith("https://"), sid)
            self.assertIn(s["transport"], ("stdio", "http"), sid)
            self.assertIsInstance(s.get("write_capable"), bool, sid)
            if s["transport"] == "stdio":
                self.assertTrue(s.get("command"), sid)
                self.assertIsInstance(s.get("args", []), list)
                self.assertNotIn("url", s)
            else:
                self.assertTrue(s["url"].startswith(("https://", "http://127.0.0.1", "${")), sid)
                self.assertNotIn("command", s)
            names = set()
            for e in s.get("env", []):
                self.assertTrue(re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", e["name"]), sid)
                for k in ("label", "help"):
                    self.assertTrue(e.get(k), f"{sid}.{e['name']}.{k}")
                self.assertIsInstance(e["secret"], bool)
                self.assertIsInstance(e["required"], bool)
                names.add(e["name"])
            for h in s.get("headers", []):
                self.assertTrue(h["name"] and h["value_template"])
            # every ${PLACEHOLDER} used must be declared in env
            blob = json.dumps([s.get("command"), s.get("args"), s.get("url"), s.get("headers")])
            for ph in re.findall(r"\$\{([A-Za-z0-9_]+)\}", blob):
                self.assertIn(ph, names, f"{sid} uses undeclared ${{{ph}}}")

    def test_secret_names_are_marked(self):
        rx = re.compile(r"(?i)(token|secret|password|api_?key|_pat$|^pat$|credential|private_key)")
        for s in self.cat:
            for e in s.get("env", []):
                if rx.search(e["name"]):
                    self.assertTrue(e["secret"], f"{s['id']}.{e['name']} looks secret but is not marked")
            for h in s.get("headers", []):
                if h["name"].lower() in ("authorization", "x-api-key", "dd_api_key", "dd_application_key"):
                    self.assertIn("${", h["value_template"], s["id"])

    def test_no_literal_secrets(self):
        self.assertNotRegex(json.dumps(self.cat), r"(sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,})")


class ValidateTest(unittest.TestCase):
    def test_good_and_bad(self):
        ok = mc.validate_server({"id": "a-b_c", "transport": "http", "url": "https://x.example/mcp", "headers": {"Authorization": "Bearer abc"}})
        self.assertEqual(ok["headers"], {"Authorization": "Bearer abc"})
        self.assertTrue(ok["write"] and ok["enabled"])
        mc.validate_server({"id": "l", "transport": "http", "url": "http://127.0.0.1:9/mcp"})
        bad = [{"id": "UP", "transport": "stdio", "command": "x"}, {"id": "a__b", "transport": "stdio", "command": "x"},
               {"id": "a", "transport": "ws"}, {"id": "a", "transport": "stdio", "command": ""}, {"id": "a", "transport": "stdio", "command": "x", "args": [1]},
               {"id": "a", "transport": "http", "url": "http://example.com/mcp"}, {"id": "a", "transport": "http", "url": "https://u:p@example.com/"},
               {"id": "a", "transport": "http", "url": "file:///etc/passwd"}, {"id": "a", "transport": "stdio", "command": "x", "env": {"A B": "1"}},
               {"id": "a", "transport": "stdio", "command": "x", "env": {"A": 1}}, {"id": "a", "transport": "stdio", "command": "x", "write": "yes"}, "str"]
        for b in bad:
            with self.assertRaises(ValueError, msg=str(b)):
                mc.validate_server(b)
        with self.assertRaises(ValueError):
            mcp_tools.validate_servers([stdio(), stdio()])
        with self.assertRaises(ValueError):
            mcp_tools.validate_servers({"id": "a"})
        self.assertEqual(mcp_tools.validate_servers(None), [])


class StdioTest(unittest.TestCase):
    def test_handshake_and_tools(self):
        r = mc.test_server(stdio())
        self.assertTrue(r["ok"], r)
        self.assertEqual([t["name"] for t in r["tools"]], ["echo", "leak", "boom", "bad.name"])
        self.assertEqual(r["server"], "fake 1.0")

    def test_noise_on_stdout_is_ignored(self):
        self.assertTrue(mc.test_server(stdio("noise"))["ok"])

    def test_process_dies_with_redacted_stderr(self):
        r = mc.test_server(stdio("die"))
        self.assertFalse(r["ok"])
        self.assertIn("ended", r["error"])
        self.assertNotIn("abcd1234efgh5678", r["error"])

    def test_missing_command(self):
        r = mc.test_server({"id": "x", "transport": "stdio", "command": "definitely-not-a-command-xyz"})
        self.assertFalse(r["ok"])
        self.assertIn("could not start", r["error"])

    def test_timeout_kills_the_process(self):
        t0 = time.time()
        r = mc.test_server(stdio("hang"), timeout=1.5)
        self.assertFalse(r["ok"])
        self.assertIn("timed out", r["error"])
        self.assertLess(time.time() - t0, 10)

    def test_validation_error_is_a_result(self):
        r = mc.test_server({"id": "x", "transport": "stdio"})
        self.assertFalse(r["ok"])

    def test_secret_env_is_redacted_from_tool_output(self):
        hub = mcp_tools.McpHub(mcp_tools.validate_servers([stdio(env={"FAKE_MCP_SECRET": SECRET})]))
        hub.start()
        self.addCleanup(hub.close)
        text, err = hub.call("mcp__fake__leak", {})
        self.assertFalse(err)
        self.assertNotIn(SECRET, text)
        self.assertIn("[REDACTED]", text)

    def test_scrub_removes_header_and_env_values(self):
        cfg = mc.validate_server({"id": "h", "transport": "http", "url": "https://x.example/m", "headers": {"Authorization": "Bearer " + SECRET}, "env": {"K": "plainvalue12"}})
        s = mc.scrub(f"failed {SECRET} and plainvalue12 and https://x.example/m?token=abcdefghijkl", cfg)
        for leak in (SECRET, "plainvalue12", "abcdefghijkl"):
            self.assertNotIn(leak, s)


class FakeHttp(ThreadingHTTPServer):
    daemon_threads = True


def make_handler(state):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _send(self, code, body=b"", ctype="application/json", extra=None):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def do_DELETE(self):
            state["deleted"] = self.headers.get("Mcp-Session-Id")
            self._send(200)

        def do_POST(self):
            state["accept"] = self.headers.get("Accept")
            if state.get("token") and self.headers.get("Authorization") != "Bearer " + state["token"]:
                return self._send(401, b'{"error":"nope"}')
            msg = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            m, rid = msg.get("method"), msg.get("id")
            state.setdefault("methods", []).append((m, self.headers.get("Mcp-Session-Id"), self.headers.get("MCP-Protocol-Version")))
            if rid is None:
                return self._send(202)
            if m == "initialize":
                res = {"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "fakehttp", "version": "2"}}
                extra = {"Mcp-Session-Id": "sess-123"}
            elif m == "tools/list":
                res, extra = {"tools": [{"name": "ping", "description": "p", "inputSchema": {"type": "object"}}]}, {}
            elif m == "tools/call":
                res, extra = {"content": [{"type": "text", "text": "pong " + json.dumps(msg["params"]["arguments"])}]}, {}
            else:
                return self._send(200, json.dumps({"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": "unknown"}}).encode())
            body = {"jsonrpc": "2.0", "id": rid, "result": res}
            if state.get("sse"):
                note = {"jsonrpc": "2.0", "method": "notifications/message", "params": {}}
                data = f"event: message\ndata: {json.dumps(note)}\n\nevent: message\ndata: {json.dumps(body)}\n\n".encode()
                return self._send(200, data, "text/event-stream", extra)
            self._send(200, json.dumps(body).encode(), "application/json", extra)

    return H


class HttpTest(unittest.TestCase):
    def serve(self, **state):
        self.state = state
        srv = FakeHttp(("127.0.0.1", 0), make_handler(state))
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        return f"http://127.0.0.1:{srv.server_address[1]}/mcp"

    def cfg(self, url, **kw):
        return {"id": "web", "transport": "http", "url": url, **kw}

    def test_json_responses_and_session_id(self):
        r = mc.test_server(self.cfg(self.serve()))
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["tools"][0]["name"], "ping")
        self.assertIn("text/event-stream", self.state["accept"])
        methods = self.state["methods"]
        self.assertEqual(methods[0][0], "initialize")
        self.assertIsNone(methods[0][1])
        self.assertEqual([m[1] for m in methods[1:]], ["sess-123"] * (len(methods) - 1))
        self.assertEqual(methods[-1][2], "2025-06-18")
        self.assertEqual(self.state["deleted"], "sess-123")

    def test_sse_responses(self):
        r = mc.test_server(self.cfg(self.serve(sse=True)))
        self.assertTrue(r["ok"], r)

    def test_bearer_header_and_401(self):
        url = self.serve(token=SECRET)
        bad = mc.test_server(self.cfg(url))
        self.assertFalse(bad["ok"])
        self.assertIn("401", bad["error"])
        good = mc.test_server(self.cfg(url, headers={"Authorization": "Bearer " + SECRET}))
        self.assertTrue(good["ok"], good)

    def test_connection_refused(self):
        r = mc.test_server(self.cfg("http://127.0.0.1:1/mcp"))
        self.assertFalse(r["ok"])
        self.assertIn("connection failed", r["error"])

    def test_tools_call_over_http(self):
        hub = mcp_tools.McpHub(mcp_tools.validate_servers([self.cfg(self.serve(sse=True))]))
        hub.start()
        self.addCleanup(hub.close)
        text, err = hub.call("mcp__web__ping", {"a": 1})
        self.assertEqual((text, err), ('pong {"a": 1}', False))


class HubAndApprovalTest(unittest.TestCase):
    def sess(self, answers, readonly=False, yolo=False, **srv):
        hub = mcp_tools.McpHub(mcp_tools.validate_servers([stdio(**srv)]))
        hub.start()
        self.addCleanup(hub.close)
        self.asked = []

        def inp(prompt):
            self.asked.append(prompt)
            return answers.pop(0) if answers else "n"

        con = SimpleNamespace(c=lambda color, t, bold=False: t, write=lambda *a, **k: None)
        return toolmod.Session(ROOT, {}, con, None, inp, readonly=readonly, mcp=hub, yolo=yolo)

    def test_names_and_schemas(self):
        s = self.sess([])
        names = [t["name"] for t in toolmod.schemas(False, s) if t["name"].startswith("mcp__")]
        self.assertEqual(names, ["mcp__fake__echo", "mcp__fake__leak", "mcp__fake__boom", "mcp__fake__bad_name"])
        echo = next(t for t in toolmod.schemas(False, s) if t["name"] == "mcp__fake__echo")
        self.assertEqual(echo["input_schema"]["required"], ["text"])
        self.assertTrue(all(len(t["name"]) <= 64 and re.match(r"^[A-Za-z0-9_-]+$", t["name"]) for t in toolmod.schemas(False, s)))

    def test_every_call_asks(self):
        s = self.sess(["y", "n"])
        self.assertEqual(toolmod.execute(s, "mcp__fake__echo", {"text": "hi"}), ("echo: hi", False))
        text, err = toolmod.execute(s, "mcp__fake__echo", {"text": "again"})
        self.assertTrue(err and "declined" in text)
        self.assertEqual(len(self.asked), 2)

    def test_auto_mode_does_not_skip_mcp_approval(self):
        s = self.sess(["n"])
        s.auto = True
        text, err = toolmod.execute(s, "mcp__fake__echo", {"text": "x"})
        self.assertTrue(err)
        self.assertEqual(len(self.asked), 1)

    def test_write_capable_never_remembers_always(self):
        s = self.sess(["a", "n"], write=True)  # "a" is not accepted for an external prompt
        text, err = toolmod.execute(s, "mcp__fake__echo", {"text": "x"})
        self.assertTrue(err)
        self.assertNotIn("always", self.asked[0])
        toolmod.execute(s, "mcp__fake__echo", {"text": "x"})
        self.assertEqual(len(self.asked), 2)

    def test_read_only_server_can_be_remembered_for_the_session(self):
        s = self.sess(["a"], write=False)
        self.assertFalse(toolmod.execute(s, "mcp__fake__echo", {"text": "1"})[1])
        self.assertFalse(toolmod.execute(s, "mcp__fake__echo", {"text": "2"})[1])
        self.assertEqual(len(self.asked), 1)

    def test_yolo_skips_the_prompt(self):
        s = self.sess([], write=True, yolo=True)
        self.assertEqual(toolmod.execute(s, "mcp__fake__echo", {"text": "y"}), ("echo: y", False))
        self.assertEqual(self.asked, [])

    def test_readonly_session_hides_write_capable_servers(self):
        s = self.sess([], readonly=True, write=True)
        self.assertEqual([t for t in toolmod.schemas(True, s) if t["name"].startswith("mcp__")], [])
        self.assertTrue(toolmod.execute(s, "mcp__fake__echo", {"text": "x"})[1])
        s2 = self.sess(["y"], readonly=True, write=False)
        self.assertEqual(len([t for t in toolmod.schemas(True, s2) if t["name"].startswith("mcp__")]), 4)

    def test_tool_error_result(self):
        s = self.sess(["y"])
        text, err = toolmod.execute(s, "mcp__fake__boom", {})
        self.assertTrue(err)
        self.assertIn("it failed", text)

    def test_failed_server_is_skipped_with_a_warning(self):
        hub = mcp_tools.McpHub(mcp_tools.validate_servers([stdio("die")]))
        hub.start()
        self.assertEqual(hub.tools, {})
        self.assertEqual(hub.report[0][1], "warn")

    def test_disabled_server_is_not_started(self):
        hub = mcp_tools.McpHub(mcp_tools.validate_servers([stdio(enabled=False)]))
        hub.start()
        self.assertEqual((hub.tools, hub.report), ({}, []))


class ServeMcpTest(Base):
    def test_catalog_and_test_requests(self):
        self.start()
        rid = self.req("mcp_catalog")
        e = self.wait(lambda e: e.get("reply_to") == rid)
        self.assertTrue(e["ok"])
        self.assertGreater(len(e["servers"]), 30)
        rid = self.req("mcp_test", server=stdio(env={"FAKE_MCP_SECRET": SECRET}))
        e = self.wait(lambda e: e.get("reply_to") == rid)
        self.assertTrue(e["ok"], e)
        self.assertEqual(e["tools"][0]["name"], "echo")
        rid = self.req("mcp_test", server="nope")
        self.assertEqual(self.wait(lambda e: e.get("reply_to") == rid)["event"], "error")
        rid = self.req("mcp_test", server={"id": "x", "transport": "stdio", "command": "definitely-not-a-command-xyz"})
        e = self.wait(lambda e: e.get("reply_to") == rid)
        self.assertFalse(e["ok"])

    def test_start_session_validates_mcp_servers(self):
        self.start(Scripted([]))
        for bad in ("x", [1], [stdio(), stdio()], [{"id": "a", "transport": "http", "url": "http://example.com"}]):
            rid = self.req("start_session", root=self.project, memory=False, mcp_servers=bad)
            self.assertEqual(self.wait(lambda e, rid=rid: e.get("reply_to") == rid)["event"], "error", bad)

    def test_api_agent_calls_an_mcp_tool_after_approval(self):
        seen = {}

        class P(Scripted):
            def stream(self, system, messages, tools, on_text=None):
                seen.setdefault("tools", [t["name"] for t in tools])
                return super().stream(system, messages, tools, on_text)

        self.start(P([tool("mcp__fake__echo", {"text": "hello"}), say("done")]))
        self.begin(access="edit", mcp_servers=[stdio(write=False, env={"FAKE_MCP_SECRET": SECRET})])
        self.assertTrue(any(e.get("text", "").startswith("mcp fake: 4 tools") for e in self.of("status")), self.out.events)
        n = self.send("use the tool")
        ask = self.wait(lambda e: e["event"] == "approval_request")
        self.assertIn("echo", ask["prompt"])
        self.assertNotIn(SECRET, json.dumps(self.out.events))
        self.req("approve", approval_id=ask["approval_id"], answer="y")
        self.assertEqual(self.done(n + 1)["status"], "done")
        self.assertIn("mcp__fake__echo", seen["tools"])
        self.assertTrue(any(e["event"] == "tool_call" and e["name"] == "mcp__fake__echo" for e in self.out.events))

    def test_servers_stop_when_the_session_ends(self):
        self.start(Scripted([]))
        self.begin(mcp_servers=[stdio()])
        hub = self.server.rt.sess.mcp
        procs = [c.proc for c in hub.clients.values()]
        self.assertTrue(procs and procs[0].poll() is None)
        self.server.close_session("test")
        self.assertIsNotNone(procs[0].poll())


if __name__ == "__main__":
    unittest.main()
