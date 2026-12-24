"""Live sessions are saved to history after every turn, and a saved session can be continued. No network."""
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from test_cli_serve import Base, Scripted, say  # noqa: E402

from jade_cli import flows  # noqa: E402


class LiveSessionHistoryTests(Base):
    def files(self):
        return sorted(flows.history_dir().glob("*.json"))

    def test_history_is_written_after_each_turn_to_one_file(self):
        self.start(Scripted([say("one"), say("two")]))
        self.begin(backend="api")
        sid = self.wait(lambda e: e["event"] == "session")["history_id"]
        self.assertEqual(self.files(), [])  # nothing yet: no turn has finished
        self.send("first question")
        self.done(1)
        self.assertEqual([p.stem for p in self.files()], [sid])  # saved while the session is still live
        self.send("second question")
        self.done(2)
        self.assertEqual([p.stem for p in self.files()], [sid])
        data = json.loads(self.files()[0].read_text(encoding="utf-8"))
        self.assertEqual(sum(1 for t in data["transcript"] if t["role"] == "user"), 2)
        rid = self.req("history")
        self.wait(lambda e: e.get("reply_to") == rid)
        listed = self.of("history")[-1]["sessions"]
        self.assertEqual([(s["id"], s["live"]) for s in listed], [(sid, True)])

    def test_reading_another_session_keeps_the_live_one_and_its_file(self):
        self.start(Scripted([say("one")]))
        flows.history_dir().mkdir(parents=True, exist_ok=True)
        old = flows.history_dir() / "20200101-000000.json"
        old.write_text(json.dumps({"title": "Old", "status": "done", "transcript": []}), encoding="utf-8")
        self.begin(backend="api")
        self.send("hello")
        self.done(1)
        rid = self.req("history", session_id="20200101-000000")
        self.wait(lambda e: e.get("reply_to") == rid)
        self.assertFalse(self.of("history")[-1]["session"]["live"])
        self.assertTrue(old.exists())
        self.send("still here")  # the live session answers after the click
        self.assertIsNotNone(self.server.rt)

    def test_new_session_keeps_the_previous_one_in_history(self):
        self.start(Scripted([say("one")]))
        self.begin(backend="api")
        first = self.wait(lambda e: e["event"] == "session")["history_id"]
        self.send("hello")
        self.done(1)
        self.begin(backend="api")
        ids = [p.stem for p in self.files()]
        self.assertIn(first, ids)
        self.assertNotEqual(self.server.rt.history_id, first)

    def test_continue_a_saved_session_with_a_summary_and_the_same_file(self):
        self.start(Scripted([say("one")]))
        self.begin(backend="api")
        sid = self.wait(lambda e: e["event"] == "session")["history_id"]
        self.send("remember the number 42")
        self.done(1)
        self.begin(backend="api")  # a new chat replaces it
        before = len(self.files())
        rid = self.req("start_session", root=self.project, backend="api", memory=False, resume=sid)
        self.wait(lambda e: e.get("reply_to") == rid)
        rt = self.server.rt
        self.assertEqual(rt.history_id, sid)
        self.assertEqual(rt.agent.messages[0]["role"], "user")
        self.assertIn("remember the number 42", rt.agent.messages[0]["content"])
        self.assertTrue(any("42" in t["content"] for t in rt.agent.transcript))
        self.assertEqual(len(self.files()), before)

    def test_continue_a_bridge_session_resumes_its_thread(self):
        self.start()
        self.begin(backend="codex")
        sid = self.wait(lambda e: e["event"] == "session")["history_id"]
        self.send("Reply with exactly: JADE ONLINE")
        self.done(1)
        thread = json.loads(self.files()[0].read_text(encoding="utf-8"))["thread_id"]
        self.assertTrue(thread)
        self.begin(backend="codex")
        rid = self.req("start_session", root=self.project, memory=False, resume=sid)
        self.wait(lambda e: e.get("reply_to") == rid)
        self.assertEqual(self.server.rt.backend_name, "codex")
        self.assertEqual(self.server.rt.agent.session_id, thread)

    def test_resume_rejects_bad_ids(self):
        self.start(Scripted([]))
        for bad in ("../x", "nope", 5):
            rid = self.req("start_session", root=self.project, backend="api", memory=False, resume=bad)
            self.assertEqual(self.wait(lambda e, r=rid: e.get("reply_to") == r)["event"], "error")


if __name__ == "__main__":
    unittest.main()
