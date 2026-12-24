"""`jade app`: the token file, the loopback-only channel and what is sent. A fake app (stdlib http.server) stands in for Jade Desktop."""
import io
import json
import os
import sys
import tempfile
import threading
import unittest
from contextlib import redirect_stderr, redirect_stdout
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))

from jade_cli import app, app_cmd  # noqa: E402

TOKEN = "ab" * 32


class FakeApp:
    """Answers like the desktop channel: bearer token, JSON body, {ok, value|error}."""

    def __init__(self, reply=None, status=200):
        self.seen = []
        self.reply, self.status = reply or {"ok": True, "value": {"root": "x"}}, status
        outer = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_POST(self):
                n = int(self.headers.get("content-length", "0"))
                body = json.loads(self.rfile.read(n) or b"{}")
                outer.seen.append({"path": self.path, "auth": self.headers.get("authorization"), "ctype": self.headers.get("content-type"),
                                   "host": self.headers.get("host"), "origin": self.headers.get("origin"), "body": body})
                data = json.dumps(outer.reply).encode()
                self.send_response(outer.status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.srv = HTTPServer(("127.0.0.1", 0), H)
        self.port = self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def close(self):
        self.srv.shutdown()
        self.srv.server_close()


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        env = mock.patch.dict(os.environ, {"JADE_CONFIG_DIR": str(self.root / "cfg")})
        env.start()
        self.addCleanup(env.stop)
        (self.root / "cfg").mkdir()
        self.proj = self.root / "proj"
        self.proj.mkdir()

    def write_channel(self, **kw):
        d = {"version": 1, "host": "127.0.0.1", "port": 9, "token": TOKEN, "pid": 1, **kw}
        p = self.root / "cfg" / "app-channel.json"
        p.write_text(json.dumps(d), encoding="utf-8")
        if os.name != "nt":
            os.chmod(p, 0o600)
        return p

    def run_app(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = app.main(["app", *argv])
        return code, out.getvalue(), err.getvalue()


class ChannelFileTests(Base):
    def test_no_file_means_the_app_is_not_running(self):
        code, _, err = self.run_app("status")
        self.assertEqual(code, 2)
        self.assertIn("not running", err)

    def test_the_file_is_checked_before_a_token_is_sent(self):
        for bad in ({"host": "0.0.0.0"}, {"host": "example.com"}, {"port": 0}, {"port": 70000}, {"port": "80"}, {"port": True}, {"token": "short"}, {"token": "Z" * 64}):
            self.write_channel(**bad)
            with self.assertRaises(app_cmd.ChannelError, msg=str(bad)):
                app_cmd.read_channel()

    @unittest.skipIf(os.name == "nt", "POSIX file modes")
    def test_a_token_file_other_users_can_read_is_refused(self):
        p = self.write_channel()
        os.chmod(p, 0o644)
        with self.assertRaises(app_cmd.ChannelError):
            app_cmd.read_channel()

    def test_closed_port_is_exit_2(self):
        s = HTTPServer(("127.0.0.1", 0), BaseHTTPRequestHandler)
        port = s.server_address[1]
        s.server_close()
        self.write_channel(port=port)
        code, _, err = self.run_app("status")
        self.assertEqual(code, 2)
        self.assertIn("cannot reach", err)


class ActionTests(Base):
    def start(self, **kw):
        fake = FakeApp(**kw)
        self.addCleanup(fake.close)
        self.write_channel(port=fake.port)
        return fake

    def test_status_sends_the_token_to_loopback_and_prints_the_answer(self):
        fake = self.start(reply={"ok": True, "value": {"root": "C:\\p", "backend": "claude", "busy": False}})
        code, out, _ = self.run_app("status")
        self.assertEqual(code, 0)
        self.assertIn("backend: claude", out)
        s = fake.seen[0]
        self.assertEqual((s["path"], s["auth"], s["ctype"]), ("/v1/action", "Bearer " + TOKEN, "application/json"))
        self.assertTrue(s["host"].startswith("127.0.0.1:"))
        self.assertIsNone(s["origin"])
        self.assertEqual(s["body"], {"action": "status"})

    def test_open_resolves_the_folder_and_refuses_a_missing_one_without_a_request(self):
        fake = self.start()
        code, _, _ = self.run_app("open", str(self.proj))
        self.assertEqual(code, 0)
        self.assertEqual(fake.seen[0]["body"], {"action": "open", "folder": str(self.proj)})
        code, _, err = self.run_app("open", str(self.root / "nope"))
        self.assertEqual(code, 1)
        self.assertIn("not a folder", err)
        self.assertEqual(len(fake.seen), 1)

    def test_new_chat_workspace_and_preview_bodies(self):
        fake = self.start()
        self.assertEqual(self.run_app("new-chat", "--prompt", "fix the bug", "--root", str(self.proj), "--backend", "grok")[0], 0)
        self.assertEqual(fake.seen[-1]["body"], {"action": "new_chat", "prompt": "fix the bug", "root": str(self.proj), "backend": "grok"})
        self.assertEqual(self.run_app("new-chat")[0], 0)
        self.assertEqual(fake.seen[-1]["body"], {"action": "new_chat"})
        self.assertEqual(self.run_app("workspace", "new", "login-fix")[0], 0)
        self.assertEqual(fake.seen[-1]["body"], {"action": "workspace_new", "name": "login-fix"})
        self.assertEqual(self.run_app("preview", "http://localhost:3000")[0], 0)
        self.assertEqual(fake.seen[-1]["body"], {"action": "preview", "url": "http://localhost:3000"})

    def test_json_flag_prints_the_raw_reply(self):
        self.start(reply={"ok": True, "value": {"a": 1}})
        code, out, _ = self.run_app("status", "--json")
        self.assertEqual(json.loads(out), {"ok": True, "value": {"a": 1}})

    def test_the_app_refusing_is_exit_1_and_a_bad_token_is_exit_2(self):
        self.start(reply={"ok": False, "error": "invalid request: only local addresses can be previewed"}, status=400)
        code, _, err = self.run_app("preview", "https://example.com")
        self.assertEqual(code, 1)
        self.assertIn("only local addresses", err)
        self.start(reply={"ok": False, "error": "unauthorized"}, status=401)
        code, _, err = self.run_app("status")
        self.assertEqual(code, 2)
        self.assertIn("refused the token", err)


if __name__ == "__main__":
    unittest.main()
