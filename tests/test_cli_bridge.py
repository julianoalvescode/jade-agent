"""Tests for bridge backends (Claude Code, Codex, Kiro). A fake CLI prints recorded event streams: no network, no login."""
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))

from jade_cli import app, backends, bridge, config, tools, ui  # noqa: E402
from jade_cli.agent import Budget  # noqa: E402
from jade_cli.memory_bridge import Memory  # noqa: E402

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


class BridgeBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.log = self.root / "fake.log"
        env = mock.patch.dict(os.environ, {"JADE_CONFIG_DIR": str(self.root / "cfg"), "NO_COLOR": "1", "FAKE_LOG": str(self.log),
                                           "FAKE_LOGGED": "1", "FAKE_MODE": "ok", "ANTHROPIC_API_KEY": SECRET, "OPENAI_API_KEY": "sk-" + "z" * 30})
        env.start()
        self.addCleanup(env.stop)
        self.out = io.StringIO()
        self.con = ui.Console(out=self.out, plain=True)
        self.cfg = {"backends": {n: {"path": FAKE} for n in ("claude", "codex", "kiro")}}

    def calls(self):
        return [json.loads(ln) for ln in self.log.read_text().splitlines()] if self.log.exists() else []

    def session(self, kind, access="read", **kw):
        os.environ["FAKE_KIND"] = kind
        be = backends.make(kind, self.cfg, self.root, access)
        mem = Memory(self.root, runner=lambda argv: (0, "ok"))
        sess = tools.Session(self.root, config.load(), self.con, mem, lambda p="": "", **kw)
        return bridge.BridgeSession(be, sess, bridge.compact_system(self.root, "brief text"), Budget()), sess


class ParsingTests(BridgeBase):
    def test_claude_stream_no_duplicate_text_tool_event_and_usage(self):
        bs, _ = self.session("claude")
        res = bs.run("say it")
        self.assertEqual((res.status, res.text), ("done", "JADE ONLINE"))
        out = self.out.getvalue()
        self.assertEqual(out.count("JADE ONLINE"), 1)  # deltas shown once, final assistant block skipped
        self.assertIn("claude code:Read README.md", out)
        self.assertEqual((bs.usage.input_tokens, bs.usage.output_tokens), (1062, 7))
        self.assertAlmostEqual(bs.api_cost, 0.0123)
        self.assertEqual(bs.session_id, "sess-claude-1")
        self.assertEqual(bs.provider.model, "claude-opus-fake")

    def test_codex_events(self):
        bs, _ = self.session("codex")
        res = bs.run("say it")
        self.assertEqual((res.status, res.text), ("done", "JADE ONLINE"))
        self.assertIn("codex:shell ls", self.out.getvalue())
        self.assertEqual(self.out.getvalue().count("codex:shell"), 1)  # started + completed announced once
        self.assertEqual((bs.usage.input_tokens, bs.usage.output_tokens), (500, 9))
        self.assertEqual(bs.session_id, "thread-codex-1")

    def test_kiro_events_and_credits(self):
        bs, _ = self.session("kiro")
        res = bs.run("say it")
        self.assertEqual((res.status, res.text), ("done", "JADE ONLINE"))
        self.assertIn("kiro:read Reading README.md", self.out.getvalue())
        self.assertAlmostEqual(bs.credits, 0.114)
        self.assertIn("0.11 credits", bs.usage_text())
        self.assertEqual(bs.session_id, "sess-kiro-1")

    def test_auth_error_gives_login_command(self):
        os.environ["FAKE_MODE"] = "autherror"
        bs, _ = self.session("claude")
        res = bs.run("hi")
        self.assertEqual(res.status, "error")
        self.assertIn("claude auth login", self.out.getvalue())

    def test_missing_binary_is_a_clear_error(self):
        self.cfg["backends"]["codex"]["path"] = str(self.root / "nope.exe")
        bs, _ = self.session("codex")
        res = bs.run("hi")
        self.assertEqual(res.status, "error")
        self.assertIn("codex login", res.detail)


class ArgsTests(BridgeBase):
    def test_multi_turn_resume_and_system_prompt_only_first(self):
        expect = {"claude": (["--resume", "sess-claude-1"], "--append-system-prompt"),
                  "codex": (["resume", "thread-codex-1"], None), "kiro": (["--resume-id", "sess-kiro-1"], None)}
        for kind, (resume_args, sys_flag) in expect.items():
            self.log.unlink(missing_ok=True)
            bs, _ = self.session(kind)
            bs.run("first")
            bs.run("second")
            first, second = self.calls()
            self.assertTrue(all(a not in first["argv"] for a in resume_args), kind)
            for a in resume_args:
                self.assertIn(a, second["argv"], kind)
            blob1, blob2 = json.dumps(first), json.dumps(second)
            self.assertIn("Jade", blob1)
            self.assertIn("Jade bridge rules", blob1)
            self.assertNotIn("Jade bridge rules", blob2, kind)
            if sys_flag:
                self.assertIn(sys_flag, first["argv"])
            self.assertIn("SECOND TURN", self.out.getvalue())

    def test_prompt_and_system_never_on_command_line_for_claude_and_codex(self):
        for kind in ("claude", "codex"):
            self.log.unlink(missing_ok=True)
            bs, _ = self.session(kind)
            bs.run("my private task words")
            c = self.calls()[0]
            self.assertIn("my private task words", c["stdin"])
            if kind == "codex":
                self.assertIn("Jade bridge rules", c["stdin"])
            self.assertNotIn("my private task words", " ".join(c["argv"]))

    def test_permission_mapping_never_yolo_by_default(self):
        want = {"claude": {"read": "plan", "edit": "acceptEdits", "yolo": "bypassPermissions"},
                "codex": {"read": "read-only", "edit": "workspace-write", "yolo": "--dangerously-bypass-approvals-and-sandbox"},
                "kiro": {"read": "--trust-tools=fs_read", "edit": "--trust-tools=fs_read,fs_write", "yolo": "--trust-all-tools"}}
        danger = ("bypassPermissions", "--dangerously-bypass-approvals-and-sandbox", "--trust-all-tools", "--dangerously-skip-permissions")
        for kind, levels in want.items():
            for access, token in levels.items():
                self.log.unlink(missing_ok=True)
                bs, _ = self.session(kind, access)
                bs.run("x")
                argv = self.calls()[0]["argv"]
                self.assertIn(token, argv, (kind, access))
                if access != "yolo":
                    self.assertFalse(any(d in argv for d in danger), (kind, access))
        self.assertIn("YOLO", self.out.getvalue())

    def test_team_critique_forces_read_only_even_with_yolo(self):
        bs, sess = self.session("claude", "yolo", readonly=True)
        bs.run("x")
        self.assertIn("plan", self.calls()[0]["argv"])
        self.assertEqual(bs.backend.access, "yolo")  # restored afterwards

    def test_api_key_env_not_passed_to_backend(self):
        bs, _ = self.session("claude")
        bs.run("x")
        self.assertEqual(self.calls()[0]["env_keys"], [])
        self.assertEqual(os.environ["ANTHROPIC_API_KEY"], SECRET)

    def test_compact_system_has_static_prefix_and_fits_a_command_line(self):
        s = bridge.compact_system(ROOT, "x" * 20000)
        self.assertIn("Answer first", s)
        self.assertLess(len(s), 9001)


class SafetyAndControlTests(BridgeBase):
    def test_backend_output_is_redacted(self):
        os.environ["FAKE_MODE"] = "secret"
        bs, _ = self.session("codex")
        bs.run("x")
        self.assertNotIn(SECRET, self.out.getvalue())
        self.assertNotIn(SECRET, json.dumps(bs.transcript))
        self.assertIn("[REDACTED]", self.out.getvalue())

    def test_ctrl_c_kills_the_child(self):
        os.environ["FAKE_MODE"] = "sleep"
        bs, _ = self.session("claude")
        def boom(self_, chunk):
            raise KeyboardInterrupt

        with mock.patch.object(bridge.Sink, "text", boom):
            t = time.time()
            res = bs.run("x")
        self.assertEqual(res.status, "interrupted")
        self.assertLess(time.time() - t, 30)
        time.sleep(0.5)
        self.assertFalse(pid_alive(self.calls()[0]["pid"]))

    def test_timeout_kills_the_child(self):
        os.environ["FAKE_MODE"] = "sleep"
        self.cfg["backends"]["kiro"]["timeout"] = 2
        bs, _ = self.session("kiro")
        res = bs.run("x")
        self.assertEqual(res.status, "timeout")
        time.sleep(0.5)
        self.assertFalse(pid_alive(self.calls()[0]["pid"]))

    def test_budget_stops_next_turn(self):
        bs, _ = self.session("claude")
        bs.budget = Budget(max_tokens=100)
        self.assertEqual(bs.run("one").status, "done")
        self.assertEqual(bs.run("two").status, "budget")
        self.assertEqual(len(self.calls()), 1)

    def test_markers_drive_phase_critique_and_verdict(self):
        bs, sess = self.session("claude")
        sink = bridge.Sink(self.con, sess, "X")
        sink.text('JADE-PHASE: 5\nJADE-CRITIQUE: {"q": "a"}\nJADE-VERDICT: [{"role": "QA", "question": "q", "verdict": "PASS", "evidence": "e", "state": "PASS"}]\nJADE-PHASE: nope\nplain')
        sink.break_line()
        self.assertEqual(sess.phase, 5)
        self.assertEqual(sess.critique, {"q": "a"})
        self.assertEqual(sess.verdict[0]["state"], "PASS")
        self.assertIn("TEAM VERDICT", self.out.getvalue())
        self.assertIn("JADE-PHASE: nope", self.out.getvalue())  # malformed marker stays visible


class DetectionTests(BridgeBase):
    def test_detect_login_states(self):
        os.environ["FAKE_KIND"] = "claude"
        infos = {i.name: i for i in backends.detect(self.cfg, self.root)}
        self.assertTrue(infos["claude"].installed and infos["claude"].logged_in)
        os.environ["FAKE_LOGGED"] = "0"
        for k in ("claude", "codex", "kiro"):
            os.environ["FAKE_KIND"] = k
            i = backends.detect({"backends": {k: {"path": FAKE}}}, self.root)[backends.ORDER.index(k)]
            self.assertIs(i.logged_in, False, k)

    def test_detection_never_sends_a_prompt(self):
        os.environ["FAKE_KIND"] = "claude"
        backends.detect(self.cfg, self.root)
        self.assertEqual(self.calls(), [])  # the fake only logs real runs

    def test_default_order_prefers_logged_in_then_claude_codex_kiro(self):
        I = backends.Info
        mk = lambda c, x, k: [I("claude", "", c[0], logged_in=c[1]), I("codex", "", x[0], logged_in=x[1]), I("kiro", "", k[0], logged_in=k[1])]  # noqa: E731
        self.assertEqual(backends.choose_default(mk((True, True), (True, True), (True, True))), "claude")
        self.assertEqual(backends.choose_default(mk((True, False), (True, True), (True, True))), "codex")
        self.assertEqual(backends.choose_default(mk((False, None), (False, None), (True, True))), "kiro")
        self.assertEqual(backends.choose_default(mk((True, False), (True, False), (True, False))), "claude")
        self.assertEqual(backends.choose_default(mk((False, None), (False, None), (False, None))), "api")

    def test_doctor_rows(self):
        os.environ["FAKE_KIND"] = "claude"
        os.environ["FAKE_LOGGED"] = "0"
        cfg = {"backends": {"claude": {"path": FAKE}, "codex": {"path": str(self.root / "missing")}}}
        rows = {r["check"]: r for r in app.backend_rows(cfg, self.root)}
        self.assertEqual(rows["backend:claude"]["state"], "BLOCKED")
        self.assertIn("claude auth login", rows["backend:claude"]["evidence"])
        self.assertEqual(rows["backend:codex"]["state"], "N/A")
        self.assertIn("codex login", rows["backend:codex"]["evidence"])
        self.assertIn("backend:gemini", rows)


class AppTests(BridgeBase):
    def write_cfg(self, **extra):
        p = config.config_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps({"backends": self.cfg["backends"], **extra}))

    def run_cli(self, *argv, inputs=()):
        it = iter(inputs)
        out = io.StringIO()
        runner = lambda a: (0, "ok")  # noqa: E731
        with mock.patch.object(app, "Memory", lambda root: Memory(root, runner=runner)):
            code = app.main(list(argv), out=out, input_fn=lambda p="": next(it, "/exit"))
        return code, out.getvalue()

    def test_run_with_explicit_backend_shows_hud_and_uses_no_api_key(self):
        os.environ["FAKE_KIND"] = "claude"
        self.write_cfg()
        code, out = self.run_cli("run", "--plain", "--backend", "claude", "--root", str(self.root), "hello")
        self.assertEqual(code, 0)
        self.assertIn("BACKEND: CLAUDE CODE (plan)", out)
        self.assertIn("JADE ONLINE", out)
        self.assertIn("plan usage", out)
        self.assertEqual(self.calls()[0]["env_keys"], [])

    def test_auto_picks_logged_in_backend_and_team_uses_read_only(self):
        os.environ["FAKE_KIND"] = "codex"
        self.write_cfg()
        with mock.patch.object(backends, "detect", lambda cfg, root, check_login=True: [
                backends.Info("claude", "CLAUDE CODE", True, "v", False), backends.Info("codex", "CODEX", True, "v", True)]):
            code, out = self.run_cli("team", "--plain", "--root", str(self.root), "review", "x")
        self.assertEqual(code, 0)
        self.assertIn("BACKEND: CODEX", out)
        argv = self.calls()[0]["argv"]
        self.assertIn("read-only", argv)
        self.assertIn("TEAM CRITIQUE ONLY", self.calls()[0]["stdin"])

    def test_first_interactive_run_offers_picker_and_saves(self):
        os.environ["FAKE_KIND"] = "kiro"
        self.write_cfg()
        infos = [backends.Info("claude", "CLAUDE CODE", False), backends.Info("codex", "CODEX", False), backends.Info("kiro", "KIRO", True, "v", True)]
        with mock.patch.object(backends, "detect", lambda cfg, root, check_login=True: infos), mock.patch.object(app, "is_tty", lambda: True):
            code, out = self.run_cli("--plain", "--root", str(self.root), inputs=["3", "y", "hi there", "/exit"])
        self.assertEqual(code, 0)
        self.assertIn("UPLINKS", out)
        self.assertEqual(config.load()["backend"], "kiro")
        self.assertIn("BACKEND: KIRO", out)

    def test_slash_backend_switch_and_missing_cli_refused(self):
        os.environ["FAKE_KIND"] = "claude"
        self.write_cfg(backend="claude")
        code, out = self.run_cli("--plain", "--root", str(self.root), inputs=["/backend gemini", "/backend nope", "/cost", "/exit"])
        self.assertEqual(code, 0)
        self.assertIn("backend: claude", out)
        self.assertIn("GEMINI CLI is not installed", out)
        self.assertIn("unknown backend", out)
        self.assertIn("billed to your plan", out)

    def test_yolo_prints_warning_and_requires_flag(self):
        os.environ["FAKE_KIND"] = "claude"
        self.write_cfg()
        code, out = self.run_cli("run", "--plain", "--backend", "claude", "--yolo", "--root", str(self.root), "x")
        self.assertIn("bypassPermissions", self.calls()[0]["argv"])
        self.assertIn("YOLO", out)

    def test_memory_start_and_finish_with_bridge_even_on_error(self):
        os.environ["FAKE_KIND"] = "claude"
        os.environ["FAKE_MODE"] = "autherror"
        self.write_cfg()
        calls = []
        runner = lambda argv: (calls.append(argv[2]), (0, "ok"))[1]  # noqa: E731
        out = io.StringIO()
        with mock.patch.object(app, "Memory", lambda root: Memory(root, runner=runner)):
            code = app.main(["run", "--plain", "--backend", "claude", "--root", str(self.root), "x"], out=out)
        self.assertEqual(code, 1)
        self.assertEqual((calls[0], calls[-1]), ("start", "finish"))

    def test_missing_requested_backend_fails_cleanly(self):
        self.write_cfg()
        self.cfg["backends"]["kiro"]["path"] = str(self.root / "nope")
        p = config.config_path()
        p.write_text(json.dumps({"backends": {"kiro": {"path": str(self.root / "nope")}}}))
        code, out = self.run_cli("run", "--plain", "--backend", "kiro", "--root", str(self.root), "x")
        self.assertEqual(code, 2)
        self.assertIn("not installed", out)


if __name__ == "__main__":
    unittest.main()
