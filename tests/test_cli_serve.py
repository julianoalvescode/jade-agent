"""Protocol tests for `jade serve --jsonl` (the engine of Jade Desktop). Fake backends, no network, no login."""
import io
import json
import os
import queue
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))

from jade_cli import app, config, serve  # noqa: E402
from jade_cli import backends as backmod  # noqa: E402
from jade_cli.memory_bridge import Memory  # noqa: E402
from jade_cli.providers.base import Provider, Response, Usage  # noqa: E402

FAKE = str(ROOT / "tests" / "fake_backend.py")
SECRET = "sk-ant-" + "A1b2C3d4E5f6G7h8I9j0"


def pid_alive(pid):
    if os.name == "nt":
        out = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/NH"], capture_output=True, text=True, encoding="utf-8", errors="replace").stdout or ""
        return str(pid) in out
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


class QIn:
    """Input stream that blocks like a pipe."""

    def __init__(self):
        self.q = queue.Queue()

    def put(self, line):
        self.q.put(line)

    def __iter__(self):
        while True:
            item = self.q.get()
            if item is None:
                return
            yield item


class Out:
    def __init__(self):
        self.events, self.cv, self.buf = [], threading.Condition(), ""

    def write(self, s):
        with self.cv:
            self.buf += s
            while "\n" in self.buf:
                line, self.buf = self.buf.split("\n", 1)
                self.events.append(json.loads(line))
            self.cv.notify_all()

    def flush(self):
        pass


class Scripted(Provider):
    name = "fake"

    def __init__(self, responses):
        super().__init__("k", "claude-sonnet-4-5")
        self.responses = list(responses)

    def stream(self, system, messages, tools, on_text=None):
        r = self.responses.pop(0)
        if on_text and r.text:
            on_text(r.text)
        return r


def tool(name, args, tid="t1"):
    return Response([{"type": "tool_use", "id": tid, "name": name, "input": args}], "tool_use", Usage(100, 50))


def say(text):
    return Response([{"type": "text", "text": text}], "end_turn", Usage(100, 50))


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        (self.root / "proj").mkdir()
        env = mock.patch.dict(os.environ, {"JADE_CONFIG_DIR": str(self.root / "cfg"), "NO_COLOR": "1", "FAKE_LOG": str(self.root / "fake.log"),
                                           "FAKE_LOGGED": "1", "FAKE_MODE": "ok", "FAKE_KIND": "codex", "ANTHROPIC_API_KEY": SECRET})
        env.start()
        self.addCleanup(env.stop)
        os.environ.pop("FAKE_SLOW", None)
        p = config.config_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps({"backends": {n: {"path": FAKE} for n in ("claude", "codex", "kiro")}}))
        self.project = str(self.root / "proj")

    def start(self, provider=None):
        self.inp, self.out = QIn(), Out()
        self.server = serve.Server(self.inp, self.out, provider)
        self.thread = threading.Thread(target=self.server.run, daemon=True)
        self.thread.start()
        self.addCleanup(self.stop)
        self.wait(lambda e: e["event"] == "ready")
        self.n = 0

    def stop(self):
        self.inp.put(None)
        self.thread.join(timeout=15)

    def req(self, type_, **kw):
        self.n += 1
        self.inp.put(json.dumps({"id": self.n, "type": type_, **kw}) + "\n")
        return self.n

    def wait(self, pred, timeout=20):
        end = time.time() + timeout
        with self.out.cv:
            while True:
                for e in self.out.events:
                    if pred(e):
                        return e
                left = end - time.time()
                if left <= 0:
                    raise AssertionError("timeout; events so far: " + json.dumps(self.out.events)[-1500:])
                self.out.cv.wait(left)

    def of(self, name):
        return [e for e in self.out.events if e["event"] == name]

    def begin(self, **kw):
        kw.setdefault("memory", False)
        rid = self.req("start_session", root=self.project, **kw)
        self.wait(lambda e: e.get("reply_to") == rid)
        return rid

    def send(self, text, **kw):
        rid = self.req("send", text=text, **kw)
        self.wait(lambda e: e.get("reply_to") == rid)
        n = len(self.of("done"))
        return n

    def done(self, n=1, timeout=30):
        end = time.time() + timeout
        while len(self.of("done")) < n:
            if time.time() > end:
                raise AssertionError("no done event: " + json.dumps(self.out.events)[-1500:])
            time.sleep(0.05)
        return self.of("done")[n - 1]

    def calls(self):
        log = self.root / "fake.log"
        return [json.loads(x) for x in log.read_text().splitlines()] if log.exists() else []


class ProtocolTests(Base):
    def test_bad_requests_never_kill_the_engine(self):
        self.start()
        self.inp.put("not json\n")
        self.inp.put("[1, 2]\n")
        self.inp.put('{"type": 5}\n')
        self.inp.put(json.dumps({"id": 9, "type": "bogus"}) + "\n")
        self.inp.put(json.dumps({"id": 10, "type": "_private"}) + "\n")
        self.inp.put("x" * (serve.MAX_LINE + 10) + "\n")
        rid = self.req("uplinks", root=self.project)
        self.wait(lambda e: e.get("reply_to") == rid)
        msgs = [e["message"] for e in self.of("error")]
        self.assertIn("invalid JSON", msgs)
        self.assertIn("request needs a string 'type'", msgs)
        self.assertIn("unknown request: bogus", msgs)
        self.assertIn("unknown request: _private", msgs)
        self.assertIn("request too large", msgs)

    def test_validation_errors(self):
        self.start()
        for kw in ({"backend": "banana"}, {"access": "root"}, {"root": str(self.root / "missing")}, {"model": 5}):
            args = {"root": self.project, **kw}
            rid = self.req("start_session", memory=False, **args) if "root" not in kw else self.req("start_session", memory=False, **{**args})
            e = self.wait(lambda e, rid=rid: e.get("reply_to") == rid)
            self.assertEqual(e["event"], "error", kw)
        rid = self.req("send", text="hi")
        self.assertIn("no session", self.wait(lambda e: e.get("reply_to") == rid)["message"])
        rid = self.req("approve", approval_id="x", answer="y")
        self.assertEqual(self.wait(lambda e: e.get("reply_to") == rid)["event"], "error")

    def test_uplinks_event(self):
        self.start()
        rid = self.req("uplinks", root=self.project)
        e = self.wait(lambda e: e["event"] == "uplinks")
        self.assertEqual([r["name"] for r in e["uplinks"]], backmod.SLOTS)
        by = {r["name"]: r for r in e["uplinks"]}
        self.assertEqual(by["codex"]["status"], "ONLINE")
        self.assertEqual(by["api"]["status"], "ONLINE")
        self.assertEqual(by["gemini"]["usable"], by["gemini"]["installed"])
        self.assertIn("plan", by["gemini"]["modes"]["read"])
        self.assertEqual(by["custom"]["status"], "NOT SET UP")
        self.assertEqual(e["default"], "claude")  # logged in via the fake, first in order
        self.assertNotIn(SECRET, json.dumps(self.out.events))

    def test_doctor_and_history_events(self):
        self.start()
        self.req("doctor", root=self.project)
        rows = self.wait(lambda e: e["event"] == "doctor")["rows"]
        self.assertTrue(any(r["check"] == "backend:codex" for r in rows))
        self.req("history")
        self.assertEqual(self.wait(lambda e: e["event"] == "history")["sessions"], [])


class BridgeSessionTests(Base):
    def test_codex_round_trip_and_resume(self):
        self.start()
        self.begin(backend="codex")
        s = self.wait(lambda e: e["event"] == "session")
        self.assertEqual((s["backend"], s["access"]), ("codex", "read"))
        self.send("Reply with exactly: JADE ONLINE")
        d = self.done(1)
        self.assertEqual((d["status"], d["text"]), ("done", "JADE ONLINE"))
        self.assertIn("JADE ONLINE", "".join(e["text"] for e in self.of("text_delta")))
        self.assertEqual(self.of("tool_call")[0]["name"], "codex:shell")
        u = [e for e in self.of("usage") if e.get("tokens_in")][-1]
        self.assertEqual((u["tokens_in"], u["tokens_out"]), (500, 9))
        self.assertEqual(u["backend"], "CODEX (plan)")
        self.send("again")
        self.assertEqual(self.done(2)["text"], "SECOND TURN")
        self.assertIn("resume", self.calls()[1]["argv"])

    def test_access_levels_map_to_backend_flags(self):
        self.start()
        want = {"read": "read-only", "edit": "workspace-write", "yolo": "--dangerously-bypass-approvals-and-sandbox"}
        for i, (access, token) in enumerate(want.items(), 1):
            self.begin(backend="codex", access=access)
            self.send("x")
            self.done(i)
            self.assertIn(token, self.calls()[-1]["argv"], access)
        self.assertEqual(self.of("session")[-1]["access"], "yolo")

    def test_set_access_and_yolo_only_for_bridge(self):
        self.start()
        self.begin(backend="codex")
        rid = self.req("set_access", access="yolo")
        self.assertEqual(self.wait(lambda e: e.get("reply_to") == rid)["event"], "reply")
        self.send("x")
        self.done(1)
        self.assertIn("--dangerously-bypass-approvals-and-sandbox", self.calls()[-1]["argv"])
        rid = self.req("set_access", access="bogus")
        self.assertEqual(self.wait(lambda e: e.get("reply_to") == rid)["event"], "error")

    def test_set_backend_switches_and_starts_fresh(self):
        self.start()
        self.begin(backend="codex")
        os.environ["FAKE_KIND"] = "kiro"
        rid = self.req("set_backend", backend="kiro")
        self.wait(lambda e: e.get("reply_to") == rid)
        self.assertEqual(self.of("session")[-1]["backend"], "kiro")
        rid = self.req("set_backend", backend="nope")
        self.assertEqual(self.wait(lambda e: e.get("reply_to") == rid)["event"], "error")

    def test_backend_output_is_redacted(self):
        os.environ["FAKE_MODE"] = "secret"
        self.start()
        self.begin(backend="codex")
        self.send("x")
        self.done(1)
        blob = json.dumps(self.out.events)
        self.assertNotIn(SECRET, blob)
        self.assertIn("[REDACTED]", blob)

    def test_cancel_kills_the_backend_process(self):
        os.environ["FAKE_MODE"] = "sleep"
        self.start()
        self.begin(backend="codex")
        self.send("x")
        self.wait(lambda e: e["event"] == "tool_call")
        pid = self.calls()[0]["pid"]
        rid = self.req("cancel")
        self.wait(lambda e: e.get("reply_to") == rid)
        d = self.done(1)
        self.assertEqual(d["status"], "interrupted")
        time.sleep(0.5)
        self.assertFalse(pid_alive(pid))

    def test_busy_send_is_rejected(self):
        os.environ["FAKE_MODE"] = "sleep"
        self.start()
        self.begin(backend="codex")
        self.send("x")
        self.wait(lambda e: e["event"] == "tool_call")
        rid = self.req("send", text="second")
        self.assertIn("already running", self.wait(lambda e: e.get("reply_to") == rid)["message"])
        self.req("cancel")
        self.done(1)

    def test_team_request_is_read_only_even_with_yolo(self):
        self.start()
        self.begin(backend="codex", access="yolo")
        self.send("review this", team=True)
        self.done(1)
        argv = self.calls()[-1]["argv"]
        self.assertIn("read-only", argv)
        self.assertIn("TEAM CRITIQUE ONLY", self.calls()[-1]["stdin"])


class ApiSessionTests(Base):
    def api(self, responses):
        self.start(Scripted(responses))
        self.begin()  # injected provider means the API path

    def test_write_needs_approval_with_diff_and_approve_writes(self):
        self.api([tool("write_file", {"path": "a.txt", "content": "hello\n"}), say("done")])
        self.send("create a.txt")
        ev = self.wait(lambda e: e["event"] == "approval_request")
        d = self.of("diff")[0]
        self.assertEqual(d["name"], "a.txt")
        self.assertTrue(any(ln.startswith("+hello") for ln in d["lines"]))
        self.assertEqual(ev["choices"], ["y", "n", "a"])
        self.assertFalse((self.root / "proj" / "a.txt").exists())
        self.req("approve", approval_id=ev["approval_id"], answer="y")
        self.assertEqual(self.done(1)["status"], "done")
        self.assertEqual((self.root / "proj" / "a.txt").read_text(), "hello\n")
        self.assertEqual(self.of("tool_call")[0]["name"], "write_file")

    def test_reject_leaves_file_untouched(self):
        self.api([tool("write_file", {"path": "b.txt", "content": "x"}), say("ok")])
        self.send("create b.txt")
        ev = self.wait(lambda e: e["event"] == "approval_request")
        self.req("approve", approval_id=ev["approval_id"], answer="n")
        self.done(1)
        self.assertFalse((self.root / "proj" / "b.txt").exists())

    def test_external_command_offers_only_yes_no(self):
        self.api([tool("run_command", {"command": "git push origin main"}), say("ok")])
        self.send("push")
        ev = self.wait(lambda e: e["event"] == "approval_request")
        self.assertEqual(ev["choices"], ["y", "n"])
        self.req("approve", approval_id=ev["approval_id"], answer="n")
        self.done(1)

    def test_cancel_answers_pending_approval_with_no(self):
        self.api([tool("write_file", {"path": "c.txt", "content": "x"}), say("ok")])
        self.send("create c.txt")
        self.wait(lambda e: e["event"] == "approval_request")
        self.req("cancel")
        self.done(1)
        self.assertFalse((self.root / "proj" / "c.txt").exists())

    def test_phase_critique_and_verdict_events(self):
        self.api([tool("set_phase", {"phase": 2}, "a"), tool("team_critique", {"critique": {"Does the rule make sense?": "yes"}}, "b"),
                  tool("team_verdict", {"rows": [{"role": "QA", "question": "q", "verdict": "pass", "evidence": "e", "state": "PASS"}]}, "c"), say("fin")])
        self.send("go")
        d = self.done(1)
        self.assertEqual(d["status"], "done")
        self.assertEqual(self.of("phase")[0], {"event": "phase", "phase": 2, "name": "FUNCTIONAL"})
        self.assertEqual(self.of("critique")[0]["items"][0]["question"], "Does the rule make sense?")
        self.assertEqual(self.of("verdict")[0]["rows"][0]["state"], "PASS")

    def test_yolo_is_refused_for_the_api_backend(self):
        self.start(Scripted([]))
        rid = self.req("start_session", root=self.project, access="yolo", memory=False)
        e = self.wait(lambda e: e.get("reply_to") == rid)
        self.assertEqual(e["event"], "error")
        self.assertIn("yolo", e["message"])


class MemoryAndHistoryTests(Base):
    def test_shutdown_finishes_memory_with_the_first_task_and_saves_history(self):
        calls = []
        runner = lambda argv: (calls.append(argv), (0, "ok"))[1]  # noqa: E731
        with mock.patch.object(app, "Memory", lambda root: Memory(root, runner=runner)):
            self.start()
            self.begin(backend="codex", memory=True)
            self.send("first real task")
            self.done(1)
            self.send("second prompt")
            self.done(2)
            rid = self.req("shutdown")
            self.wait(lambda e: e.get("reply_to") == rid)
            self.thread.join(timeout=15)
        self.assertEqual([c[2] for c in calls], ["start", "finish"])
        fin = calls[1]
        self.assertEqual(fin[fin.index("--title") + 1], "first real task")
        self.assertEqual(len(list((Path(os.environ["JADE_CONFIG_DIR"]) / "history").glob("*.json"))), 1)

    def test_history_lists_and_opens_a_session(self):
        self.start()
        self.begin(backend="codex")
        self.send("remember me")
        self.done(1)
        self.begin(backend="codex")  # replaces the session and saves the first
        self.req("history")
        sessions = self.wait(lambda e: e["event"] == "history" and "sessions" in e)["sessions"]
        self.assertEqual(sessions[0]["title"], "remember me")
        self.req("history", session_id=sessions[0]["id"])
        s = self.wait(lambda e: e["event"] == "history" and "session" in e)["session"]
        self.assertTrue(s["transcript"])
        self.assertNotIn(SECRET, json.dumps(s))


class SubprocessTests(unittest.TestCase):
    def test_real_process_speaks_only_json_lines(self):
        with tempfile.TemporaryDirectory() as d:
            env = {**os.environ, "PYTHONPATH": str(ROOT / "cli"), "JADE_CONFIG_DIR": d, "PYTHONIOENCODING": "utf-8"}
            lines = [json.dumps({"id": 1, "type": "history"}), "garbage", json.dumps({"id": 2, "type": "shutdown"})]
            p = subprocess.run([sys.executable, "-m", "jade_cli", "serve", "--jsonl"], input="\n".join(lines) + "\n", capture_output=True, text=True,
                               encoding="utf-8", env=env, timeout=60)
            self.assertEqual(p.returncode, 0, p.stderr)
            events = [json.loads(ln) for ln in p.stdout.splitlines()]  # every stdout line must parse
            self.assertEqual(events[0]["event"], "ready")
            self.assertEqual(events[-1], {"event": "reply", "reply_to": 2, "ok": True})
            self.assertTrue(any(e["event"] == "error" and e["message"] == "invalid JSON" for e in events))

    def test_real_process_answers_while_stdin_stays_open(self):
        """Regression: on Windows a child that inherits stdin blocked the engine until the next request arrived."""
        with tempfile.TemporaryDirectory() as d:
            cfg = Path(d) / "cfg"
            cfg.mkdir()
            (cfg / "config.json").write_text(json.dumps({"backends": {"codex": {"path": FAKE}}}))
            proj = Path(d) / "p"
            proj.mkdir()
            env = {**os.environ, "PYTHONPATH": str(ROOT / "cli"), "JADE_CONFIG_DIR": str(cfg), "PYTHONIOENCODING": "utf-8", "FAKE_KIND": "codex",
                   "FAKE_LOG": str(Path(d) / "f.log"), "FAKE_LOGGED": "1", "FAKE_MODE": "ok"}
            p = subprocess.Popen([sys.executable, "-m", "jade_cli", "serve", "--jsonl"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                 stderr=subprocess.DEVNULL, text=True, encoding="utf-8", env=env)
            got = queue.Queue()
            threading.Thread(target=lambda: [got.put(json.loads(ln)) for ln in p.stdout], daemon=True).start()
            try:
                for r in ({"id": 1, "type": "start_session", "root": str(proj), "backend": "codex", "memory": False}, {"id": 2, "type": "send", "text": "hi"}):
                    p.stdin.write(json.dumps(r) + "\n")
                    p.stdin.flush()
                end = time.time() + 20
                done = None
                while time.time() < end and not done:
                    try:
                        e = got.get(timeout=1)
                    except queue.Empty:
                        continue
                    if e["event"] == "done":
                        done = e
                self.assertIsNotNone(done, "no done event while stdin stayed open")
                self.assertEqual(done["text"], "JADE ONLINE")
            finally:
                p.stdin.write(json.dumps({"id": 3, "type": "shutdown"}) + "\n")
                p.stdin.close()
                p.wait(20)
                p.stdout.close()

    def test_serve_requires_jsonl_flag(self):
        env = {**os.environ, "PYTHONPATH": str(ROOT / "cli")}
        p = subprocess.run([sys.executable, "-m", "jade_cli", "serve"], capture_output=True, text=True, env=env, timeout=30)
        self.assertNotEqual(p.returncode, 0)


if __name__ == "__main__":
    unittest.main()
