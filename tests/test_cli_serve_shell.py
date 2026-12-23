"""Tests for the session list requests of `jade serve` (rename, delete, pin). No backend, no network."""
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))

from jade_cli import flows, serve, serve_shell  # noqa: E402


class ShellRequestTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.cfg = Path(self.tmp.name).resolve() / "cfg"
        env = mock.patch.dict(os.environ, {"JADE_CONFIG_DIR": str(self.cfg)})
        env.start()
        self.addCleanup(env.stop)
        self.hist = flows.history_dir()
        self.hist.mkdir(parents=True)
        for sid, title in (("20260101-100000", "First"), ("20260102-100000", "Second")):
            (self.hist / f"{sid}.json").write_text(json.dumps({"title": title, "status": "done", "project": "p", "time": "2026-01-01T10:00:00", "transcript": []}), encoding="utf-8")
        self.out = io.StringIO()
        self.srv = serve.Server(io.StringIO(), self.out)

    def send(self, type_, **kw):
        self.out.seek(0)
        self.out.truncate()
        self.srv.handle({"id": 1, "type": type_, **kw})
        return [json.loads(x) for x in self.out.getvalue().splitlines()]

    def listing(self):
        ev = self.send("history")
        return next(e for e in ev if e["event"] == "history")["sessions"]

    def test_rename_rewrites_the_title_and_keeps_the_rest(self):
        ev = self.send("rename_session", session_id="20260101-100000", title="  My   plan  ")
        self.assertTrue(ev[-1]["ok"])
        self.assertEqual(ev[-1]["title"], "My plan")
        data = json.loads((self.hist / "20260101-100000.json").read_text(encoding="utf-8"))
        self.assertEqual((data["title"], data["status"], data["project"]), ("My plan", "done", "p"))
        self.assertEqual(sorted(s["title"] for s in self.listing()), ["My plan", "Second"])

    def test_rename_rejects_bad_titles_and_redacts_keys(self):
        for bad in ("", "   ", "x" * 201, 5, None, "a\x07b"):
            ev = self.send("rename_session", session_id="20260101-100000", title=bad)
            self.assertEqual(ev[-1]["event"], "error", bad)
        ev = self.send("rename_session", session_id="20260101-100000", title="key sk-ant-" + "A1b2C3d4E5f6G7h8I9j0")
        self.assertNotIn("A1b2C3d4E5f6G7h8I9j0", json.dumps(ev))

    def test_ids_are_validated_and_cannot_escape_the_history_folder(self):
        (self.cfg / "secret.json").write_text("{}", encoding="utf-8")
        for bad in ("../secret", "..\\secret", "a/b", "", "x" * 41, "20260101-100000.json", "..", None, 7, "nope"):
            for t, extra in (("rename_session", {"title": "t"}), ("delete_session", {}), ("pin_session", {"pinned": True})):
                ev = self.send(t, session_id=bad, **extra)
                self.assertEqual(ev[-1]["event"], "error", (t, bad))
        self.assertTrue((self.cfg / "secret.json").exists())
        self.assertEqual(len(self.listing()), 2)

    def test_delete_removes_only_that_file_and_its_pin(self):
        self.send("pin_session", session_id="20260101-100000", pinned=True)
        ev = self.send("delete_session", session_id="20260101-100000")
        self.assertTrue(ev[-1]["ok"])
        self.assertEqual([s["id"] for s in self.listing()], ["20260102-100000"])
        self.assertEqual(serve_shell.pinned_ids(), [])
        self.assertEqual(self.send("delete_session", session_id="20260101-100000")[-1]["event"], "error")

    def test_pin_is_listed_and_survives_a_new_server(self):
        self.send("pin_session", session_id="20260101-100000", pinned=True)
        self.assertEqual({s["id"]: s["pinned"] for s in self.listing()}, {"20260101-100000": True, "20260102-100000": False})
        self.srv = serve.Server(io.StringIO(), self.out)
        self.assertEqual(serve_shell.pinned_ids(), ["20260101-100000"])
        self.send("pin_session", session_id="20260101-100000", pinned=False)
        self.assertEqual(serve_shell.pinned_ids(), [])
        self.assertEqual(self.send("pin_session", session_id="20260101-100000", pinned="yes")[-1]["event"], "error")

    def test_the_meta_file_is_not_listed_as_a_session(self):
        self.send("pin_session", session_id="20260101-100000", pinned=True)
        self.assertFalse(serve_shell.meta_path().parent == self.hist)
        self.assertEqual(len(self.listing()), 2)


if __name__ == "__main__":
    unittest.main()
