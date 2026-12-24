"""Nano bots: the bot store, presets, the runner queue (cap, cancel, retry, failure), a real run on a fake CLI, the engine requests and `jade nano`."""
import io
import json
import os
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))

from jade_cli import nano, nano_cmd  # noqa: E402
from jade_cli import serve as serve_mod  # noqa: E402

FAKE = str(ROOT / "tests" / "fake_agent_cli.py")


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name).resolve()
        (self.dir / "proj").mkdir()
        env = mock.patch.dict(os.environ, {"JADE_CONFIG_DIR": str(self.dir / "cfg"), "FAKE_AGENT_LOG": str(self.dir / "fake.log"), "FAKE_OUT": "text"})
        env.start()
        self.addCleanup(env.stop)
        self.proj = self.dir / "proj"


class StoreTests(Base):
    def test_first_use_seeds_the_presets_and_they_are_editable(self):
        bots = nano.list_bots()
        self.assertEqual([b["name"] for b in bots], ["Fixer", "Test writer", "Docs", "Reviewer", "Translator"])
        self.assertTrue(all(b["preset"] and b["backend"] == "" for b in bots))
        edited = nano.save_bot({**bots[0], "name": "Quick fixer", "backend": "codex", "model": "gpt-5"})
        self.assertEqual(edited[0]["name"], "Quick fixer")
        self.assertEqual(edited[0]["backend"], "codex")
        self.assertEqual(len(nano.list_bots()), 5)  # not seeded twice

    def test_delete_then_restore_adds_only_the_missing_presets(self):
        nano.list_bots()
        nano.delete_bot("docs")
        self.assertEqual(len(nano.list_bots()), 4)
        nano.save_bot({"id": "fixer", "name": "Mine", "element": "bolt", "instruction": "x", "preset": True})
        bots = nano.restore_presets()
        self.assertEqual(len(bots), 5)
        self.assertEqual(next(b for b in bots if b["id"] == "fixer")["name"], "Mine")

    def test_validation(self):
        bad = [{"name": ""}, {"name": "x" * 41}, {"name": "A", "element": "lava"}, {"name": "A", "backend": "api"}, {"name": "A", "backend": "nope"},
               {"name": "A", "access": "yolo"}, {"name": "A", "model": "bad model;rm -rf"}, {"name": "A", "account": "../x"},
               {"name": "A", "instruction": "x" * 2001}, {"name": "A", "id": "Bad Id"}, "text", {"name": "Fixer"}, {"name": "A", "id": "gone"}]
        nano.list_bots()
        for raw in bad:
            with self.assertRaises(nano.NanoError, msg=str(raw)):
                nano.save_bot(raw)
        ok = nano.save_bot({"name": "Linter", "backend": "gemini", "model": "gemini-2.5-flash", "access": "edit", "element": "bolt"})
        self.assertEqual(ok[-1]["access"], "edit")

    def test_parallel_cap_bounds(self):
        self.assertEqual(nano.max_parallel(), 2)
        self.assertEqual(nano.set_parallel(3), 3)
        for v in (0, 5, "2", True, None):
            with self.assertRaises(nano.NanoError):
                nano.set_parallel(v)


class Gate:
    """An executor that blocks until released, so a test can look at the queue."""

    def __init__(self):
        self.started, self.release, self.live, self.peak = [], threading.Event(), 0, 0
        self.lock = threading.Lock()

    def __call__(self, task, bot, handle):
        with self.lock:
            self.started.append(task["id"])
            self.live += 1
            self.peak = max(self.peak, self.live)
        try:
            while not self.release.is_set() and not handle.cancelled:
                time.sleep(0.01)
            if handle.cancelled:
                return {"status": "cancelled", "error": "cancelled"}
            if "boom" in task["prompt"]:
                raise RuntimeError("boom")
            if "fail" in task["prompt"]:
                return {"status": "failed", "text": "partial", "error": "the AI said no"}
            return {"status": "done", "text": "ok " + bot["name"], "usage": {"in_tokens": 10, "out_tokens": 3}, "backend": "claude", "model": "m1"}
        finally:
            with self.lock:
                self.live -= 1


def until(fn, secs=5):
    end = time.time() + secs
    while time.time() < end:
        if fn():
            return True
        time.sleep(0.01)
    return False


class RunnerTests(Base):
    def setUp(self):
        super().setUp()
        self.events = []
        self.gate = Gate()
        self.r = nano.NanoRunner(self.events.append, self.gate)
        self.addCleanup(self.gate.release.set)
        self.bot = nano.list_bots()[0]

    def status(self, t):
        return self.r.get(t["id"])["status"]

    def test_cap_limits_running_tasks_and_the_rest_wait_in_order(self):
        ts = [self.r.submit(self.bot, f"job {i}", self.proj) for i in range(4)]
        self.assertTrue(until(lambda: len(self.gate.started) == 2))
        time.sleep(0.1)
        self.assertEqual([self.status(t) for t in ts], ["running", "running", "queued", "queued"])
        self.gate.release.set()
        self.assertTrue(self.r.wait([t["id"] for t in ts]))
        self.assertEqual(self.gate.peak, 2)
        self.assertEqual(self.gate.started, [t["id"] for t in ts])
        done = self.r.get(ts[0]["id"])
        self.assertEqual((done["status"], done["output"], done["backend"], done["model"]), ("done", "ok Fixer", "claude", "m1"))
        self.assertEqual(done["usage"], {"in_tokens": 10, "out_tokens": 3})

    def test_cap_of_one_runs_one_at_a_time(self):
        nano.set_parallel(1)
        ts = [self.r.submit(self.bot, "a", self.proj), self.r.submit(self.bot, "b", self.proj)]
        self.assertTrue(until(lambda: len(self.gate.started) == 1))
        time.sleep(0.1)
        self.assertEqual(self.status(ts[1]), "queued")
        self.gate.release.set()
        self.assertTrue(self.r.wait([t["id"] for t in ts]))
        self.assertEqual(self.gate.peak, 1)

    def test_cancel_a_queued_and_a_running_task(self):
        nano.set_parallel(1)
        run, wait = self.r.submit(self.bot, "a", self.proj), self.r.submit(self.bot, "b", self.proj)
        self.assertTrue(until(lambda: self.status(run) == "running"))
        self.assertEqual(self.r.cancel(wait["id"])["status"], "cancelled")
        self.r.cancel(run["id"])
        self.assertTrue(self.r.wait([run["id"], wait["id"]]))
        self.assertEqual((self.status(run), self.status(wait)), ("cancelled", "cancelled"))
        self.assertEqual(self.gate.started, [run["id"]])  # the cancelled one never started
        with self.assertRaises(nano.NanoError):
            self.r.cancel(run["id"])

    def test_failure_and_crash_are_reported_and_do_not_stop_the_queue(self):
        nano.set_parallel(1)
        a, b, c = (self.r.submit(self.bot, p, self.proj) for p in ("fail please", "boom", "fine"))
        self.gate.release.set()
        self.assertTrue(self.r.wait([a["id"], b["id"], c["id"]]))
        fa, fb, fc = (self.r.get(t["id"]) for t in (a, b, c))
        self.assertEqual((fa["status"], fa["error"], fa["output"]), ("failed", "the AI said no", "partial"))
        self.assertEqual((fb["status"], fb["error"]), ("failed", "RuntimeError: boom"))
        self.assertEqual(fc["status"], "done")

    def test_retry_makes_a_new_task_from_a_finished_one(self):
        t = self.r.submit(self.bot, "fail please", self.proj, "ticket", "AB#12")
        with self.assertRaises(nano.NanoError):
            self.r.retry(t["id"])  # still running
        self.gate.release.set()
        self.assertTrue(self.r.wait([t["id"]]))
        again = self.r.retry(t["id"])
        self.assertNotEqual(again["id"], t["id"])
        self.assertEqual((again["prompt"], again["ref"], again["source"], again["attempt"], again["retry_of"]), ("fail please", "AB#12", "ticket", 2, t["id"]))
        self.assertTrue(self.r.wait([again["id"]]))

    def test_events_follow_each_change_and_hold_no_owner(self):
        t = self.r.submit(self.bot, "x", self.proj)
        self.gate.release.set()
        self.r.wait([t["id"]])
        self.assertTrue(until(lambda: self.events and self.events[-1]["task"]["status"] == "done"))
        self.assertEqual([e["task"]["status"] for e in self.events if e["task"]["id"] == t["id"]], ["queued", "running", "done"])
        self.assertTrue(all("owner" not in e["task"] for e in self.events))

    def test_validation_and_secrets(self):
        for prompt in ("", " ", "x" * 20001, None):
            with self.assertRaises(nano.NanoError):
                self.r.submit(self.bot, prompt, self.proj)
        with self.assertRaises(nano.NanoError):
            self.r.submit(self.bot, "x", self.proj, "email")
        self.gate.release.set()
        out = nano.NanoRunner(executor=lambda t, b, h: {"status": "done", "text": "key sk-ant-api03-" + "a" * 40})
        t = out.submit(self.bot, "x", self.proj)
        out.wait([t["id"]])
        self.assertNotIn("a" * 40, out.get(t["id"])["output"])

    def test_tasks_persist_and_a_dead_owner_shows_as_failed(self):
        t = self.r.submit(self.bot, "x", self.proj)
        self.assertTrue(until(lambda: self.status(t) == "running"))
        other = nano.NanoRunner()
        self.assertEqual(next(x for x in other.view() if x["id"] == t["id"])["status"], "running")  # fresh heartbeat
        later = time.time() + nano.STALE_SECS + 5
        stale = next(x for x in nano.read_tasks(now=later, live_owner="someone-else") if x["id"] == t["id"])
        self.assertEqual(stale["status"], "failed")
        self.assertIn("interrupted", stale["error"])

    def test_clear_removes_only_finished_tasks(self):
        nano.set_parallel(1)
        a, b = self.r.submit(self.bot, "a", self.proj), self.r.submit(self.bot, "b", self.proj)
        self.assertTrue(until(lambda: self.status(a) == "running"))
        self.r.cancel(b["id"])
        self.assertEqual(self.r.clear(), 1)
        self.assertEqual([t["id"] for t in self.r.view()], [a["id"]])

    def test_stop_cancels_everything(self):
        ts = [self.r.submit(self.bot, str(i), self.proj) for i in range(3)]
        self.assertTrue(until(lambda: len(self.gate.started) == 2))
        self.r.stop()
        self.assertEqual({self.status(t) for t in ts}, {"cancelled"})


class RealRunTests(Base):
    """The default executor on a fake CLI: the same backend plumbing as a chat, access and model reach the command line."""

    def cfg(self, **bc):
        (self.dir / "cfg").mkdir(exist_ok=True)
        (self.dir / "cfg" / "config.json").write_text(json.dumps({"backends": {"gemini": {"path": FAKE, **bc}}}), encoding="utf-8")

    def run_bot(self, **bot):
        r = nano.NanoRunner()
        saved = nano.save_bot({"name": "Gem", "backend": "gemini", **bot})[-1]
        t = r.submit(saved, "say hi", self.proj)
        self.assertTrue(r.wait([t["id"]], 30))
        return r.get(t["id"])

    def calls(self):
        return [json.loads(x) for x in (self.dir / "fake.log").read_text(encoding="utf-8").splitlines()]

    def test_runs_the_fake_cli_in_the_project_with_the_bots_job(self):
        self.cfg()
        os.environ["FAKE_OUT"] = "gemini"
        t = self.run_bot(model="gemini-2.5-flash", instruction="Say hello only.")
        self.assertEqual((t["status"], t["output"], t["backend"]), ("done", "GEMINI ANSWER", "gemini"))
        self.assertEqual(t["usage"].get("out_tokens"), 7)
        call = self.calls()[-1]
        self.assertEqual(Path(call["cwd"]).resolve(), self.proj)
        self.assertTrue(any("Say hello only." in x for x in call["argv"]) or "Say hello only." in call["stdin"] + call["msg_file"])
        self.assertIn("gemini-2.5-flash", call["argv"])

    def test_a_failing_cli_makes_a_failed_task_with_the_error(self):
        self.cfg()
        os.environ["FAKE_OUT"] = "fail"
        t = self.run_bot()
        self.assertEqual(t["status"], "failed")
        self.assertIn("boom", t["error"])

    def test_a_missing_cli_and_a_missing_folder_fail_cleanly(self):
        self.cfg(path=str(self.dir / "not-there"))
        self.assertEqual(self.run_bot()["status"], "failed")
        r = nano.NanoRunner()
        t = r.submit(nano.list_bots()[0], "x", self.dir / "gone")
        r.wait([t["id"]], 10)
        self.assertIn("folder", r.get(t["id"])["error"])


class ServeTests(Base):
    def setUp(self):
        super().setUp()
        self.out = io.StringIO()
        self.srv = serve_mod.Server(io.StringIO(), self.out)
        self.srv._nano_runner = nano.NanoRunner(self.srv.emit, Gate())
        self.addCleanup(self.srv.nano_stop)
        self.addCleanup(self.srv._nano_runner.executor.release.set)

    def ask(self, **req):
        self.out.truncate(0)
        self.out.seek(0)
        self.srv.handle({"id": 1, **req})
        return [json.loads(x) for x in self.out.getvalue().splitlines()]

    def reply(self, **req):
        evs = self.ask(**req)
        got = [e for e in evs if e.get("reply_to") == 1]
        self.assertEqual(len(got), 1, evs)
        return got[0]

    def test_state_save_delete_and_errors(self):
        st = self.reply(type="nano_state")
        self.assertTrue(st["ok"])
        self.assertEqual(len(st["bots"]), 5)
        self.assertIn("claude", [b["name"] for b in st["backends"]])
        self.assertEqual(st["max_parallel"], 2)
        r = self.reply(type="nano_save", bot={"name": "Mine", "backend": "claude"})
        self.assertEqual(r["bots"][-1]["name"], "Mine")
        bad = self.reply(type="nano_save", bot={"name": "x", "access": "yolo"})
        self.assertIn("read or edit", bad["message"])
        self.assertEqual(len(self.reply(type="nano_delete", bot_id=r["bots"][-1]["id"])["bots"]), 5)
        self.assertIn("no such bot", self.reply(type="nano_delete", bot_id="nope")["message"])
        self.assertEqual(self.reply(type="nano_settings", max_parallel=3)["max_parallel"], 3)
        self.assertIn("1 to 4", self.reply(type="nano_settings", max_parallel=9)["message"])

    def test_run_cancel_retry_clear(self):
        gate = self.srv._nano_runner.executor
        r = self.reply(type="nano_run", bot_id="fixer", prompt="fix it", root=str(self.proj), source="ticket", ref="AB#7")
        task = r["task"]
        self.assertEqual((task["bot"], task["source"], task["ref"]), ("Fixer", "ticket", "AB#7"))
        self.assertTrue(until(lambda: gate.started))
        self.assertEqual(self.reply(type="nano_cancel", task_id=task["id"])["task"]["status"], "running")
        self.assertTrue(self.srv._nano_runner.wait([task["id"]]))
        again = self.reply(type="nano_retry", task_id=task["id"])["task"]
        self.assertEqual(again["attempt"], 2)
        gate.release.set()
        self.assertTrue(self.srv._nano_runner.wait([again["id"]]))
        tasks = self.reply(type="nano_state")["tasks"]
        self.assertEqual([t["status"] for t in tasks], ["done", "cancelled"])
        self.assertEqual(self.reply(type="nano_clear")["removed"], 2)
        self.assertIn("no such bot", self.reply(type="nano_run", bot_id="zzz", prompt="x", root=str(self.proj))["message"])
        self.assertIn("root is not a folder", self.reply(type="nano_run", bot_id="fixer", prompt="x", root=str(self.dir / "gone"))["message"])
        self.assertIn("prompt", self.reply(type="nano_run", bot_id="fixer", prompt="", root=str(self.proj))["message"])


class Console:
    def __init__(self):
        self.lines = []

    def write(self, s=""):
        self.lines.append(str(s))

    def status(self, kind, text):
        self.lines.append(f"{kind}: {text}")


class Args:
    def __init__(self, action, rest=(), **kw):
        self.action, self.rest = action, list(rest)
        self.backend, self.model, self.access, self.element, self.instruction, self.root, self.json = "", "", "read", "spark", "", "", False
        self.__dict__.update(kw)


class CliTests(Base):
    def test_list_add_remove_and_usage_errors(self):
        c = Console()
        self.assertEqual(nano_cmd.cmd_nano(Args("list"), c), 0)
        self.assertEqual(len(c.lines), 5)
        self.assertIn("Fixer", c.lines[0])
        self.assertEqual(nano_cmd.cmd_nano(Args("add", ["Lint", "bot"], backend="codex", access="edit", element="bolt"), c), 0)
        self.assertEqual(nano_cmd.cmd_nano(Args("remove", ["lint bot"]), c), 0)
        self.assertEqual(nano_cmd.cmd_nano(Args("remove", ["ghost"]), c), 2)
        self.assertEqual(nano_cmd.cmd_nano(Args("add", []), c), 2)
        self.assertEqual(nano_cmd.cmd_nano(Args("run", ["fixer"]), c), 2)
        self.assertEqual(nano_cmd.cmd_nano(Args("add", ["x"], backend="api"), c), 2)

    def test_run_prints_the_answer_and_status_lists_the_task(self):
        (self.dir / "cfg").mkdir(exist_ok=True)
        (self.dir / "cfg" / "config.json").write_text(json.dumps({"backends": {"gemini": {"path": FAKE}}}), encoding="utf-8")
        os.environ["FAKE_OUT"] = "gemini"
        nano.save_bot({"name": "Gem", "backend": "gemini"})
        c = Console()
        self.assertEqual(nano_cmd.cmd_nano(Args("run", ["gem", "say", "hi"], root=str(self.proj)), c), 0)
        self.assertEqual(c.lines[-1], "GEMINI ANSWER")
        c = Console()
        self.assertEqual(nano_cmd.cmd_nano(Args("status"), c), 0)
        self.assertIn("done", c.lines[0])
        self.assertIn("say hi", c.lines[0])

    def test_the_command_is_registered(self):
        from jade_cli import app, ux

        self.assertIn("nano", ux.command_names())
        ns = app.build_parser().parse_args(["nano", "run", "fixer", "do", "it", "--root", "."])
        self.assertEqual((ns.cmd, ns.action, ns.rest), ("nano", "run", ["fixer", "do", "it"]))


if __name__ == "__main__":
    unittest.main()
