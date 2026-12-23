"""Tests for cli/jade_cli/serve_control.py: checkpoints and rewind, live steer, side questions."""
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from test_cli_serve import Base, Scripted, say  # noqa: E402

from jade_cli.providers.base import Response, Usage  # noqa: E402

HAVE_GIT = shutil.which("git") is not None


def git(root, *args):
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=root, check=True, capture_output=True)


class Gated(Scripted):
    """The first model call blocks until `gate` is set; every call records the messages it saw."""

    def __init__(self, responses):
        super().__init__(responses)
        self.gate, self.started, self.seen = threading.Event(), threading.Event(), []

    def stream(self, system, messages, tools, on_text=None):
        self.seen.append(json.loads(json.dumps(messages)))
        if len(self.seen) == 1:
            self.started.set()
            self.gate.wait(10)
        return super().stream(system, messages, tools, on_text)


@unittest.skipUnless(HAVE_GIT, "git not installed")
class RewindTests(Base):
    def setUp(self):
        super().setUp()
        self.proj = Path(self.project)
        git(self.proj, "init", "-q")
        (self.proj / ".gitignore").write_text("*.log\n")
        (self.proj / "a.txt").write_text("one\n")
        git(self.proj, "add", ".")
        git(self.proj, "commit", "-qm", "init")
        self.start(Scripted([say("r1"), say("r2"), say("r3")]))
        self.begin()

    def rpc(self, type_, **kw):
        rid = self.req(type_, **kw)
        return self.wait(lambda e: e.get("reply_to") == rid)

    def turn(self, text, n):
        self.send(text)
        self.done(n)

    def test_code_rewind_restores_tracked_deletes_new_keeps_ignored(self):
        self.turn("first", 1)
        (self.proj / "a.txt").write_text("two\n")
        (self.proj / "new.txt").write_text("new\n")
        (self.proj / "keep.log").write_text("ignored\n")
        self.turn("second", 2)
        (self.proj / "a.txt").write_text("three\n")
        (self.proj / "later.txt").write_text("later\n")
        (self.proj / "keep.log").write_text("ignored again\n")
        cps = self.rpc("checkpoints")["checkpoints"]
        self.assertEqual([c["n"] for c in cps], [1, 2])
        self.assertEqual(cps[1]["title"], "second")
        self.assertEqual(cps[1]["message_index"], 1)
        refs = subprocess.run(["git", "for-each-ref", "refs/jade/checkpoints"], cwd=self.proj, capture_output=True, text=True).stdout
        self.assertEqual(len(refs.strip().splitlines()), 2)
        # the tree was not touched by the snapshots
        self.assertEqual((self.proj / "a.txt").read_text(), "three\n")

        dry = self.rpc("rewind", checkpoint=2, mode="code", dry_run=True)
        self.assertEqual({f["path"]: f["action"] for f in dry["files"]}, {"a.txt": "restore", "later.txt": "delete"})
        self.assertEqual((self.proj / "a.txt").read_text(), "three\n")

        self.assertEqual(self.rpc("rewind", checkpoint=2, mode="code")["event"], "reply")
        self.assertEqual((self.proj / "a.txt").read_text(), "two\n")
        self.assertTrue((self.proj / "new.txt").exists())
        self.assertFalse((self.proj / "later.txt").exists())
        self.assertEqual((self.proj / "keep.log").read_text(), "ignored again\n")

        self.rpc("rewind", checkpoint=1, mode="code")
        self.assertEqual((self.proj / "a.txt").read_text(), "one\n")
        self.assertFalse((self.proj / "new.txt").exists())
        self.assertEqual((self.proj / "keep.log").read_text(), "ignored again\n")
        self.assertEqual(len(self.of("checkpoint")), 2)

    def test_conversation_rewind_truncates_and_drops_later_checkpoints(self):
        self.turn("first", 1)
        self.turn("second", 2)
        agent = self.server.rt.agent
        self.assertEqual(len(agent.messages), 4)
        r = self.rpc("rewind", checkpoint=2, mode="conversation")
        self.assertEqual(r["event"], "reply")
        self.assertEqual(len(agent.messages), 2)
        ev = self.of("rewound")[-1]
        self.assertEqual((ev["mode"], ev["checkpoint"], ev["text"]), ("conversation", 2, "second"))
        self.assertEqual([c["n"] for c in self.rpc("checkpoints")["checkpoints"]], [1])
        self.turn("second again", 3)  # takes the number of the message that was rewound
        self.assertEqual([(c["n"], c["title"]) for c in self.rpc("checkpoints")["checkpoints"]], [(1, "first"), (2, "second again")])
        self.rpc("rewind", checkpoint=1, mode="both")
        self.assertEqual(agent.messages, [])
        self.assertEqual(self.rpc("checkpoints")["checkpoints"], [])

    def test_bad_requests(self):
        self.turn("first", 1)
        self.assertEqual(self.rpc("rewind", checkpoint=9, mode="code")["event"], "error")
        self.assertEqual(self.rpc("rewind", checkpoint="1", mode="code")["event"], "error")
        self.assertEqual(self.rpc("rewind", checkpoint=1, mode="nope")["event"], "error")

    def test_no_git_no_checkpoints(self):
        plain = Path(self.root) / "plain"
        plain.mkdir()
        rid = self.req("start_session", root=str(plain), memory=False)
        self.wait(lambda e: e.get("reply_to") == rid)
        self.send("hi")
        self.done(1)
        self.assertEqual(self.rpc("checkpoints")["checkpoints"], [])


@unittest.skipUnless(HAVE_GIT, "git not installed")
class RewindBusyTests(Base):
    def test_rewind_refused_while_a_run_is_busy(self):
        proj = Path(self.project)
        git(proj, "init", "-q")
        (proj / "a.txt").write_text("x\n")
        git(proj, "add", ".")
        git(proj, "commit", "-qm", "init")
        self.start()
        self.begin(backend="codex")
        self.send("one")
        self.done(1)
        os.environ["FAKE_MODE"] = "sleep"
        self.send("two")
        self.wait(lambda e: e["event"] == "tool_call" and len(self.of("tool_call")) > 1 or len(self.calls()) > 1)
        rid = self.req("rewind", checkpoint=1, mode="code")
        self.assertIn("running", self.wait(lambda e: e.get("reply_to") == rid)["message"])
        self.req("cancel")
        self.done(2)


class SteerTests(Base):
    def test_api_note_is_injected_before_the_next_model_call(self):
        prov = Gated([say("working"), say("after the note")])
        self.start(prov)
        self.begin()
        self.send("build it")
        self.assertTrue(prov.started.wait(10))
        rid = self.req("steer", text="use tabs")
        r = self.wait(lambda e: e.get("reply_to") == rid)
        self.assertEqual((r["delivered"], r["mode"]), (True, "inject"))
        prov.gate.set()
        d = self.done(1)
        self.assertEqual(d["text"], "after the note")
        last = prov.seen[1][-1]
        self.assertEqual(last["role"], "user")
        self.assertIn("use tabs", json.dumps(last))
        self.assertTrue(any(e.get("text") == "steer delivered" for e in self.of("status")))

    def test_steer_needs_a_busy_run(self):
        self.start(Scripted([]))
        self.begin()
        rid = self.req("steer", text="x")
        self.assertIn("nothing is running", self.wait(lambda e: e.get("reply_to") == rid)["message"])

    def test_bridge_stops_the_turn_and_resumes_the_same_thread(self):
        os.environ["FAKE_MODE"] = "sleep"
        os.environ["FAKE_KIND"] = "claude"
        self.start()
        self.begin(backend="claude")
        self.send("write it")
        end = time.time() + 15
        while not self.calls() and time.time() < end:
            time.sleep(0.05)
        time.sleep(1.0)  # let the fake print its first events (the thread id) before the steer
        pid = self.calls()[0]["pid"]
        os.environ["FAKE_MODE"] = "ok"  # the resumed process must not sleep
        rid = self.req("steer", text="use tabs")
        r = self.wait(lambda e: e.get("reply_to") == rid)
        self.assertEqual((r["delivered"], r["mode"]), (True, "resume"))
        d = self.done(1)
        self.assertEqual((d["status"], d["text"]), ("done", "SECOND TURN"))
        calls = self.calls()
        self.assertEqual(len(calls), 2)
        self.assertIn("--resume", calls[1]["argv"])
        self.assertIn("sess-claude-1", calls[1]["argv"])
        self.assertIn("Correction from the user: use tabs. Continue from where you stopped.", calls[1]["stdin"])
        self.assertEqual(len(self.of("done")), 1)
        self.assertTrue(any(e.get("text") == "steer delivered" for e in self.of("status")))
        self.assertNotEqual(pid, calls[1]["pid"])


class SideAskTests(Base):
    def test_api_side_answer_never_touches_the_conversation(self):
        prov = Scripted([say("main answer"), say("side answer")])
        self.start(prov)
        self.begin()
        self.send("main question")
        self.done(1)
        agent = self.server.rt.agent
        before = (len(agent.messages), len(agent.transcript))
        events = len(self.out.events)
        rid = self.req("side_ask", text="what did you just do?")
        self.assertEqual(self.wait(lambda e: e.get("reply_to") == rid)["event"], "reply")
        d = self.wait(lambda e: e["event"] == "side_done")
        self.assertEqual(d["text"], "side answer")
        self.assertIn("side answer", "".join(e["text"] for e in self.of("side_text")))
        self.assertEqual((len(agent.messages), len(agent.transcript)), before)
        new = {e["event"] for e in self.out.events[events:]}
        self.assertFalse(new & {"text_delta", "done", "usage", "tool_call"}, new)

    def test_bridge_side_answer_is_a_separate_read_only_instance(self):
        self.start()
        self.begin(backend="codex")
        self.send("main question")
        self.done(1)
        sid = self.server.rt.agent.session_id
        rid = self.req("side_ask", text="quick question")
        d = self.wait(lambda e: e["event"] == "side_done")
        self.assertEqual(d["text"], "JADE ONLINE")  # a fresh thread, not the resumed 'SECOND TURN'
        side = self.calls()[-1]
        self.assertNotIn("resume", side["argv"])
        self.assertIn("read-only", side["argv"])
        self.assertIn("Side question: quick question", side["stdin"])
        self.assertEqual(self.server.rt.agent.session_id, sid)
        self.assertEqual(len(self.of("done")), 1)
        self.assertEqual(rid, d["side_id"])


if __name__ == "__main__":
    unittest.main()
