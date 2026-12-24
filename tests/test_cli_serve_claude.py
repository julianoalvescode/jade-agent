"""Claude-Desktop-style requests: conversation branches, project knowledge in the prompt, the session manager and its tools. No network."""
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from test_cli_serve import Base, Scripted, say  # noqa: E402

from jade_cli import flows, sessions_mgr  # noqa: E402
from jade_cli import tools as toolmod  # noqa: E402
from jade_cli.serve_claude import clean_context  # noqa: E402


class Seen(Scripted):
    """Records the messages every model call receives."""

    def __init__(self, responses):
        super().__init__(responses)
        self.calls, self.systems = [], []

    def stream(self, system, messages, tools, on_text=None):
        self.calls.append(json.dumps(messages))
        self.systems.append(json.dumps(system))
        return super().stream(system, messages, tools, on_text)


class BranchTests(Base):
    def test_fork_drops_the_old_continuation_and_switch_brings_it_back(self):
        prov = Seen([say("a1"), say("a2"), say("b2"), say("a3")])
        self.start(prov)
        self.begin(backend="api")
        self.send("one")
        self.done(1)
        self.send("two")
        self.done(2)
        rid = self.req("branch_fork", turn=1)  # edit the second message
        reply = self.wait(lambda e: e.get("reply_to") == rid)
        self.assertTrue(reply["ok"])
        tail = reply["tail"]
        self.assertEqual(len(self.server.rt.agent.messages), 2)  # only "one" and its answer are left
        self.send("two, edited")
        self.done(3)
        self.assertIn("two, edited", prov.calls[2])
        self.assertNotIn('"two"', prov.calls[2])
        rid = self.req("branch_switch", turn=1, to=tail)
        r2 = self.wait(lambda e: e.get("reply_to") == rid)
        self.assertTrue(r2["ok"])
        self.send("go on")
        self.done(4)
        self.assertIn('"two"', prov.calls[3])
        self.assertNotIn("two, edited", prov.calls[3])  # the edited branch is parked, not in the thread
        self.assertEqual(len(self.of("branch")), 2)

    def test_bad_turns_and_unknown_branches_are_refused(self):
        self.start(Seen([say("a1")]))
        self.begin(backend="api")
        self.send("one")
        self.done(1)
        for kw in ({"turn": 5}, {"turn": -1}, {"turn": "0"}, {"turn": True}, {}):
            rid = self.req("branch_fork", **kw)
            self.assertFalse(self.wait(lambda e: e.get("reply_to") == rid or (e["event"] == "error" and e.get("reply_to") == rid)).get("ok", False))
        rid = self.req("branch_switch", turn=0, to="b9")
        self.assertEqual(self.wait(lambda e: e.get("reply_to") == rid)["event"], "error")


class KnowledgeTests(Base):
    def test_project_context_reaches_the_system_prompt(self):
        prov = Seen([say("ok")])
        self.start(prov)
        self.begin(backend="api", project_context="Always answer in Portuguese. Spec: the cart total includes shipping.")
        self.send("hi")
        self.done(1)
        self.assertIn("project_knowledge", prov.systems[0])
        self.assertIn("cart total includes shipping", prov.systems[0])

    def test_project_context_limits(self):
        self.assertEqual(clean_context(None), "")
        self.assertEqual(clean_context("  x "), "x")
        for bad in (5, "a" * 30000, "a\0b"):
            with self.assertRaises(ValueError):
                clean_context(bad)


class SessionManagerTests(Base):
    def seed(self, sid, title, root="/p/web", status="done"):
        flows.history_dir().mkdir(parents=True, exist_ok=True)
        t = [{"role": "user", "content": json.dumps("fix the login")}, {"role": "assistant", "content": json.dumps("done, see auth.py")}]
        (flows.history_dir() / f"{sid}.json").write_text(json.dumps({"title": title, "status": status, "project": "web", "root": root, "time": "2026-01-01T10:00:00", "transcript": t}), encoding="utf-8")

    def test_list_summary_message_archive(self):
        self.seed("20260101-100000", "Login fix", "/h/.jade/worktrees/ws/login-fix")
        self.seed("20260102-100000", "Other")
        rows = sessions_mgr.list_sessions()
        self.assertEqual({r["id"] for r in rows}, {"20260101-100000", "20260102-100000"})
        self.assertEqual([r["workspace"] for r in rows if r["id"] == "20260101-100000"], ["login-fix"])
        s = sessions_mgr.summary("20260101-100000")
        self.assertIn("fix the login", s["summary"])
        self.assertEqual(sessions_mgr.leave_message("20260101-100000", "please rebase", "x")["inbox"], 1)
        note = sessions_mgr.take_inbox("20260101-100000")
        self.assertIn("please rebase", note)
        self.assertEqual(sessions_mgr.take_inbox("20260101-100000"), "")
        sessions_mgr.archive("20260102-100000")
        self.assertEqual([r["id"] for r in sessions_mgr.list_sessions()], ["20260101-100000"])
        self.assertEqual(len(sessions_mgr.list_sessions(include_archived=True)), 2)

    def test_ids_and_messages_are_validated(self):
        for bad in ("../x", "a/b", "", None, 5, "nope-1"):
            with self.assertRaises(ValueError):
                sessions_mgr.summary(bad)
        self.seed("20260101-100000", "t")
        for bad in ("", " ", "x" * 5000, 7):
            with self.assertRaises(ValueError):
                sessions_mgr.leave_message("20260101-100000", bad)
        with self.assertRaises(ValueError):
            sessions_mgr.archive("20260101-100000", "yes")

    def test_a_message_reaches_the_next_turn_of_that_session(self):
        prov = Seen([say("one"), say("two")])
        self.start(prov)
        self.begin(backend="api")
        sid = self.wait(lambda e: e["event"] == "session")["history_id"]
        self.send("first")
        self.done(1)
        sessions_mgr.leave_message(sid, "the API moved to v2")
        self.send("second")
        self.done(2)
        self.assertIn("the API moved to v2", prov.calls[1])
        data = json.loads((flows.history_dir() / f"{sid}.json").read_text(encoding="utf-8"))
        self.assertEqual(data.get("inbox", []), [])

    def test_desktop_requests_and_the_live_session(self):
        self.seed("20260101-100000", "Old")
        self.start(Seen([say("one")]))
        self.begin(backend="api")
        sid = self.wait(lambda e: e["event"] == "session")["history_id"]
        self.send("hello")
        self.done(1)
        rid = self.req("sessions_overview")
        rows = self.wait(lambda e: e.get("reply_to") == rid)["sessions"]
        self.assertEqual(rows[0]["id"], sid)
        self.assertTrue(rows[0]["live"])
        rid = self.req("session_archive", session_id=sid)
        self.assertEqual(self.wait(lambda e: e.get("reply_to") == rid)["event"], "error")
        rid = self.req("session_message", session_id="20260101-100000", text="hi there")
        self.assertTrue(self.wait(lambda e: e.get("reply_to") == rid)["ok"])


class ToolTests(Base):
    def make(self, answers):
        from types import SimpleNamespace

        asked = []

        def fn(prompt):
            asked.append(prompt)
            return answers.pop(0)
        con = SimpleNamespace(c=lambda _c, s, **k: s, write=lambda *_: None)
        sess = toolmod.Session(root=Path(self.project), cfg={}, console=con, memory=None, input_fn=fn)
        return sess, asked

    def test_every_session_tool_asks_and_a_no_stops_it(self):
        flows.history_dir().mkdir(parents=True, exist_ok=True)
        (flows.history_dir() / "20260101-100000.json").write_text(json.dumps({"title": "T", "status": "done", "transcript": []}), encoding="utf-8")
        sess, asked = self.make(["n", "n", "n", "n"])
        for name, args in (("sessions_list", {}), ("session_read", {"session_id": "20260101-100000"}),
                           ("session_message", {"session_id": "20260101-100000", "text": "x"}), ("session_archive", {"session_id": "20260101-100000"})):
            text, err = toolmod.execute(sess, name, args)
            self.assertTrue(err, name)
            self.assertIn("declined", text)
        self.assertEqual(len(asked), 4)
        self.assertEqual(sessions_mgr.list_sessions()[0]["archived"], False)
        sess, _ = self.make(["y", "y"])
        text, err = toolmod.execute(sess, "sessions_list", {})
        self.assertFalse(err)
        self.assertIn("20260101-100000", text)
        text, err = toolmod.execute(sess, "session_archive", {"session_id": "20260101-100000"})
        self.assertEqual(text, "archived")

    def test_write_tools_are_off_in_plan_mode(self):
        names = {s["name"] for s in toolmod.schemas(readonly=True)}
        self.assertIn("sessions_list", names)
        self.assertNotIn("session_message", names)
        self.assertNotIn("session_archive", names)


if __name__ == "__main__":
    unittest.main()
