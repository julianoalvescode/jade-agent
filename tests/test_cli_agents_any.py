"""Bring your own agent: argv builders, output parsers, Custom CLI, accounts and Usage aggregation (fake CLIs, no network)."""
import json
import os
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))

from jade_cli import backends, usage  # noqa: E402
from jade_cli import serve_agents  # noqa: E402
from jade_cli.providers import bridge_plain as bp  # noqa: E402
from jade_cli.providers.bridge_claude import ClaudeBackend  # noqa: E402
from jade_cli.providers.bridge_base import Turn  # noqa: E402

FAKE = str(ROOT / "tests" / "fake_agent_cli.py")


class Sink:
    def __init__(self):
        self.parts = []

    def text(self, s):
        self.parts.append(s)

    def break_line(self):
        pass

    def tool(self, *a):
        pass

    @property
    def got(self):
        return "".join(self.parts)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.log = self.root / "fake.log"
        env = mock.patch.dict(os.environ, {"JADE_CONFIG_DIR": str(self.root / "cfg"), "FAKE_AGENT_LOG": str(self.log), "FAKE_OUT": "text"})
        env.start()
        self.addCleanup(env.stop)

    def calls(self):
        return [json.loads(x) for x in self.log.read_text(encoding="utf-8").splitlines()]

    def make(self, name, access="read", **bc):
        cfg = {"backends": {name: {"path": FAKE, **bc}}}
        return backends.make(name, cfg, self.root, access)

    def run_one(self, b, prompt="do the thing", system="SYS", sid=""):
        s = Sink()
        return b.run(prompt, system, sid, s), s


class ArgvTests(Base):
    """Each backend: the flags per access level, and which channel carries the prompt."""

    def argv(self, name, access, **bc):
        b = self.make(name, access, **bc)
        a, stdin = b.build("do the thing", "SYS", "")
        b.cleanup()
        return a, stdin

    def test_gemini(self):
        for access, mode in (("read", "plan"), ("edit", "auto_edit"), ("yolo", "yolo")):
            a, stdin = self.argv("gemini", access)
            self.assertEqual(a[a.index("--approval-mode") + 1], mode)
            self.assertIn("json", a)
            self.assertIn("do the thing", stdin)  # the task goes through stdin, never the command line
            self.assertNotIn("do the thing", " ".join(a))
        self.assertEqual(self.argv("gemini", "read", model="flash")[0][-2:], ["-m", "flash"])

    def test_qwen(self):
        for access, mode in (("read", "plan"), ("edit", "auto-edit"), ("yolo", "yolo")):
            a, stdin = self.argv("qwen", access)
            self.assertEqual(a[a.index("--approval-mode") + 1], mode)
            self.assertIn("do the thing", stdin)

    def test_opencode(self):
        a, stdin = self.argv("opencode", "read")
        self.assertEqual(a[:2], ["run", "--standalone"])
        self.assertNotIn("--auto", a)
        self.assertIn("do the thing", a[-1])
        self.assertEqual(stdin, "")
        self.assertIn("--auto", self.argv("opencode", "yolo")[0])
        self.assertEqual(self.argv("opencode", "read", model="anthropic/x")[0][2:4], ["--model", "anthropic/x"])

    def test_copilot(self):
        a, _ = self.argv("copilot", "read")
        self.assertEqual(a[0], "-p")
        self.assertIn("--silent", a)
        self.assertFalse([x for x in a if x.startswith("--allow") or x == "--yolo"])
        self.assertIn("--allow-tool=write", self.argv("copilot", "edit")[0])
        self.assertIn("--yolo", self.argv("copilot", "yolo")[0])

    def test_aider_uses_a_message_file_and_cleans_it_up(self):
        b = self.make("aider", "read")
        a, stdin = b.build("do the thing", "SYS", "")
        path = a[a.index("--message-file") + 1]
        self.assertTrue(os.path.isfile(path))
        self.assertIn("do the thing", Path(path).read_text(encoding="utf-8"))
        self.assertEqual(stdin, "")
        self.assertIn("--dry-run", a)
        self.assertIn("--no-auto-commits", a)
        b.cleanup()
        self.assertFalse(os.path.exists(path))
        self.assertIn("--yes-always", self.argv("aider", "edit")[0])
        self.assertNotIn("--dry-run", self.argv("aider", "edit")[0])

    def test_goose_mode_comes_from_the_environment(self):
        a, stdin = self.argv("goose", "read")
        self.assertEqual(a, ["run", "--no-session", "-i", "-"])
        self.assertIn("do the thing", stdin)
        self.assertEqual(self.make("goose", "read").run_env()["GOOSE_MODE"], "approve")
        self.assertEqual(self.make("goose", "edit").run_env()["GOOSE_MODE"], "approve")
        self.assertEqual(self.make("goose", "yolo").run_env()["GOOSE_MODE"], "auto")

    def test_amp_has_no_yolo(self):
        a, stdin = self.argv("amp", "read")
        self.assertEqual(a, ["-x"])
        self.assertIn("do the thing", stdin)
        res, _ = self.run_one(self.make("amp", "yolo"))
        self.assertEqual(res.status, "error")
        self.assertIn("not available", res.error)

    def test_grok(self):
        a, _ = self.argv("grok", "read")
        self.assertEqual(a[:3], ["--no-auto-update", "-p", a[2]])
        self.assertIn("do the thing", a[2])
        self.assertEqual(a[a.index("--output-format") + 1], "plain")
        self.assertIn("Bash", a[a.index("--deny") + 1])
        self.assertIn("--always-approve", self.argv("grok", "yolo")[0])
        self.assertNotIn("--always-approve", self.argv("grok", "edit")[0])

    def test_long_argument_prompts_go_through_a_file(self):
        b = self.make("copilot", "read")
        a, _ = b.build("x" * (bp.ARG_LIMIT + 10), "", "")
        self.assertLess(len(a[1]), 400)
        self.assertIn("Read the task in the file", a[1])
        name = a[1].split("file ")[1].split(" and")[0]
        self.assertTrue(os.path.isfile(name))
        b.cleanup()
        self.assertFalse(os.path.exists(name))

    def test_every_class_names_its_docs(self):
        for name, cls in bp.PLAIN.items():
            self.assertTrue(cls.docs_url.startswith(("https://", "docs/")), name)
            if name != "custom":
                self.assertTrue(set(cls.mode_notes) >= set(cls.MODES), name)
        self.assertIn("Amp", backends.mode_notes("amp")["yolo"] + "Amp")


class RunTests(Base):
    def test_text_output_is_cleaned_and_usage_is_an_estimate(self):
        res, sink = self.run_one(self.make("grok", "read"))
        self.assertEqual(res.status, "done")
        self.assertNotIn("\x1b", sink.got)
        self.assertIn("    indented answer line", sink.got)
        self.assertTrue(res.estimated)
        self.assertGreater(res.usage["out_tokens"], 0)
        self.assertTrue(res.session_id.startswith("plain-"))

    def test_gemini_json_blob_with_banner_and_token_usage(self):
        os.environ["FAKE_OUT"] = "gemini"
        res, sink = self.run_one(self.make("gemini", "read"))
        self.assertEqual(res.text.strip(), "GEMINI ANSWER")
        self.assertEqual((res.usage["in_tokens"], res.usage["out_tokens"]), (40, 7))
        self.assertFalse(res.estimated)
        call = self.calls()[0]
        self.assertIn("do the thing", call["stdin"])
        self.assertIn("SYS", call["stdin"])

    def test_qwen_result_item(self):
        os.environ["FAKE_OUT"] = "qwen"
        res, _ = self.run_one(self.make("qwen", "edit"))
        self.assertEqual(res.text.strip(), "QWEN ANSWER")
        self.assertEqual((res.usage["in_tokens"], res.usage["out_tokens"]), (30, 5))

    def test_error_object_is_reported_with_the_login_hint(self):
        os.environ["FAKE_OUT"] = "autherror"
        res, _ = self.run_one(self.make("gemini", "read"))
        self.assertEqual(res.status, "error")
        self.assertIn("auth failed", res.error)
        self.assertIn("run: gemini", res.error)

    def test_nonzero_exit_reports_stderr_tail(self):
        os.environ["FAKE_OUT"] = "fail"
        res, _ = self.run_one(self.make("grok", "read"))
        self.assertEqual(res.status, "error")
        self.assertIn("boom: bad thing", res.error)

    def test_the_next_turn_carries_the_earlier_ones(self):
        b = self.make("grok", "read")
        r1, _ = self.run_one(b, "first question")
        self.run_one(b, "second question", sid=r1.session_id)
        arg = self.calls()[1]["argv"][self.calls()[1]["argv"].index("-p") + 1]
        self.assertIn("first question", arg)
        self.assertIn("second question", arg)
        self.run_one(b, "fresh", sid="")  # an empty session id is a new conversation
        self.assertNotIn("first question", self.calls()[2]["argv"][self.calls()[2]["argv"].index("-p") + 1])

    def test_env_keys_pass_through_for_key_only_clis_but_jade_key_does_not(self):
        with mock.patch.dict(os.environ, {"XAI_API_KEY": "xai-test", "JADE_API_KEY": "jade-test"}):
            self.run_one(self.make("grok", "read"))
        e = self.calls()[0]["env"]
        self.assertEqual(e["XAI_API_KEY"], "xai-test")
        self.assertIsNone(e["JADE_API_KEY"])

    def test_plan_cli_login_login_state_reads_presence_only(self):
        b = self.make("grok")
        with mock.patch.dict(os.environ, {"XAI_API_KEY": ""}):
            self.assertEqual(b.login_state()[0], None)
        with mock.patch.dict(os.environ, {"XAI_API_KEY": "xai-test"}):
            ok, detail = b.login_state()
        self.assertTrue(ok)
        self.assertNotIn("xai-test", detail)

    def test_detect_lists_every_slot_and_marks_custom_not_set_up(self):
        cfg = {"backends": {n: {"path": FAKE} for n in backends.BRIDGES if n != "custom"}}
        got = backends.detect(cfg, self.root)
        self.assertEqual([i.name for i in got], backends.SLOTS)
        by = {i.name: i for i in got}
        self.assertEqual(backends.status_of(by["custom"])[0], "NOT SET UP")
        self.assertEqual(backends.status_of(by["grok"])[0], "UNKNOWN")  # installed, login not readable
        self.assertTrue(by["grok"].usable)


class CustomTests(Base):
    def spec(self, **kw):
        return {"command": FAKE, "args": ["--flag", "{prompt}"], **kw}

    def custom(self, access="read", **kw):
        return self.make("custom", access, **self.spec(**kw))

    def test_validation_is_strict(self):
        ok = bp.validate_custom(self.spec())
        self.assertEqual(ok["output"], "text")
        bad = [None, [], {}, {"command": ""}, {"command": "a\nb"}, self.spec(args="x"), self.spec(args=["a"] * 65), self.spec(output="yaml"),
               self.spec(output="json"), self.spec(output="jsonl", field="a b"), self.spec(output="jsonl", field="a", where="nope"),
               self.spec(env={"BAD NAME": "x"}), self.spec(env={"JADE_X": "x"}), self.spec(env={"MY_API_KEY": "sk"}), self.spec(env={"A": 5}),
               self.spec(access_args={"admin": []}), self.spec(access_args={"read": "x"}), self.spec(join="x"), self.spec(cwd=5)]
        for b in bad:
            with self.assertRaises(ValueError, msg=str(b)[:60]):
                bp.validate_custom(b)

    def test_prompt_placeholder_is_replaced_inside_an_argument(self):
        self.run_one(self.custom(args=["--p={prompt}"]), "hello")
        call = self.calls()[0]
        self.assertTrue(call["argv"][0].startswith("--p="))
        self.assertIn("hello", call["argv"][0])
        self.assertEqual(call["stdin"], "")

    def test_without_a_placeholder_the_prompt_is_written_to_stdin(self):
        self.run_one(self.custom(args=["--x"]), "hello")
        call = self.calls()[0]
        self.assertEqual(call["argv"], ["--x"])
        self.assertIn("hello", call["stdin"])

    def test_text_output(self):
        res, sink = self.run_one(self.custom())
        self.assertIn("second line", sink.got)

    def test_jsonl_field_path_with_where_filter(self):
        os.environ["FAKE_OUT"] = "jsonl"
        res, sink = self.run_one(self.custom(output="jsonl", field="data.text", where="type=msg"))
        self.assertEqual(sink.got, "part one\npart two\n")
        res, sink = self.run_one(self.custom(output="jsonl", field="data.text", join="none"))
        self.assertEqual(sink.got, "part oneskip mepart two")

    def test_json_blob_field_path(self):
        os.environ["FAKE_OUT"] = "json"
        res, sink = self.run_one(self.custom(output="json", field="result.answer"))
        self.assertEqual(res.text.strip(), "BLOB ANSWER")

    def test_env_cwd_and_access_args(self):
        sub = self.root / "work"
        sub.mkdir()
        self.run_one(self.custom("edit", env={"MYVAR": "hello"}, cwd="work", access_args={"edit": ["--allow-edits"], "read": ["--ro"]}))
        call = self.calls()[0]
        self.assertEqual(call["env"]["MYVAR"], "hello")
        self.assertEqual(Path(call["cwd"]).resolve(), sub.resolve())
        self.assertEqual(call["argv"][-1], "--allow-edits")
        res, _ = self.run_one(self.custom("yolo"))  # no access_args.yolo: refused, never guessed
        self.assertEqual(res.status, "error")
        res, _ = self.run_one(self.custom(cwd="missing"))
        self.assertIn("not a folder", res.error)

    def test_unconfigured_custom_is_not_found(self):
        b = backends.make("custom", {"backends": {}}, self.root)
        self.assertIsNone(b.locate())
        self.assertEqual(b.run("x", "", "", Sink()).status, "error")


class AccountTests(Base):
    def test_account_dir_reaches_the_cli_environment(self):
        d = str(self.root / "acc-b")
        cfg = {"backends": {"claude": {"accounts": {"work": d, "home": str(self.root / "acc-h")}, "account": "home"}}}
        self.assertEqual(backends.accounts_of(cfg, "claude")["work"], d)
        b = backends.make("claude", cfg, self.root, "read", "work")
        self.assertEqual(b.run_env()["CLAUDE_CONFIG_DIR"], d)
        self.assertEqual(backends.make("claude", cfg, self.root).run_env()["CLAUDE_CONFIG_DIR"], str(self.root / "acc-h"))  # the saved default
        self.assertEqual(backends.make("claude", cfg, self.root, "read", "nope").account_dir, "")  # unknown name: the CLI's own login
        self.assertEqual(backends.make("codex", {"backends": {"codex": {"accounts": {"a": d}}}}, self.root, "read", "a").run_env()["CODEX_HOME"], d)
        self.assertEqual(backends.make("copilot", {"backends": {"copilot": {"accounts": {"a": d}}}}, self.root, "read", "a").run_env()["COPILOT_HOME"], d)
        self.assertEqual(backends.accounts_of({"backends": {"grok": {"accounts": {"a": d}}}}, "grok"), {})  # no documented variable: not offered

    def test_claude_rate_limit_event_is_kept(self):
        class S(Sink):
            pass

        t = Turn(sink=S())
        ClaudeBackend().parse({"type": "rate_limit_event", "rate_limit_info": {"status": "allowed", "resetsAt": 1800000000, "rateLimitType": "five_hour", "x": [1]}}, t)
        self.assertEqual(t.limits, {"status": "allowed", "resetsAt": 1800000000, "rateLimitType": "five_hour"})

    def test_serve_requests_validate_and_save(self):
        out = {}

        class Srv(serve_agents.AgentsMixin):
            def reply(self, rid, **kw):
                out.update(kw)

        s = Srv()
        d = str(self.root / "acc1")
        s.do_account_save(1, {"backend": "claude", "name": "work", "dir": d})
        self.assertEqual(out["accounts"], {"work": d})
        self.assertTrue(os.path.isdir(d))
        s.do_account_default(2, {"backend": "claude", "name": "work"})
        self.assertEqual(out["account"], "work")
        for bad in ({"backend": "grok", "name": "a", "dir": d}, {"backend": "claude", "name": "../x", "dir": d}, {"backend": "claude", "name": "a", "dir": "rel"},
                    {"backend": "claude", "name": "a", "dir": str(self.root / ".." / "x")}, {"backend": "claude", "name": "a", "dir": 5}):
            with self.assertRaises(ValueError, msg=str(bad)):
                s.do_account_save(3, bad)
        self.assertEqual(s.parse_account({"account": "work"}, "claude"), "work")
        with self.assertRaises(ValueError):
            s.parse_account({"account": "nope"}, "claude")
        s.do_account_remove(4, {"backend": "claude", "name": "work"})
        self.assertEqual(out["accounts"], {})
        self.assertTrue(os.path.isdir(d))  # the login folder stays

    def test_serve_custom_cli_and_info(self):
        out = {}

        class Srv(serve_agents.AgentsMixin):
            def reply(self, rid, **kw):
                out.clear()
                out.update(kw)

        s = Srv()
        s.do_custom_cli_test(1, {"spec": {"command": FAKE}})
        self.assertTrue(out["found"])
        with self.assertRaises(ValueError):
            s.do_custom_cli_save(2, {"spec": {"command": FAKE, "env": {"MY_TOKEN": "x"}}})
        s.do_custom_cli_save(3, {"spec": {"command": FAKE, "args": ["{prompt}"]}})
        s.do_agents_info(4, {})
        self.assertEqual(out["custom"]["command"], FAKE)
        by = {b["name"]: b for b in out["backends"]}
        self.assertEqual(by["claude"]["account_env"], "CLAUDE_CONFIG_DIR")
        self.assertIn("yolo", by["grok"]["modes"])
        s.do_custom_cli_clear(5, {})
        s.do_agents_info(6, {})
        self.assertIsNone(out["custom"])


class UsageTests(Base):
    def test_aggregation_per_day_week_and_account(self):
        today = date(2026, 12, 23)
        rows = [
            {"t": "2026-12-23T10:00:00", "backend": "claude", "account": "work", "in": 100, "out": 10, "cost": 0.5, "est": False},
            {"t": "2026-12-23T11:00:00", "backend": "claude", "account": "work", "in": 50, "out": 5, "cost": 0.25, "est": False},
            {"t": "2026-12-20T11:00:00", "backend": "claude", "account": "", "in": 7, "out": 1, "cost": 0.0, "est": False},
            {"t": "2026-12-10T11:00:00", "backend": "claude", "account": "", "in": 1000, "out": 1, "cost": 1.0, "est": False},
            {"t": "2026-12-22T09:00:00", "backend": "grok", "account": "", "in": 20, "out": 2, "cost": 0.0, "est": True},
            {"t": "bad", "backend": "grok", "in": 1, "out": 1, "cost": 0},
        ]
        data = usage.aggregate(rows, today, days=14, weeks=4, accounts={"copilot": ["a"]})
        by = {b["name"]: b for b in data["backends"]}
        c = by["claude"]
        self.assertEqual((c["today"]["in"], c["today"]["out"], c["today"]["turns"], c["today"]["cost"]), (150, 15, 2, 0.75))
        self.assertEqual((c["week"]["in"], c["week"]["turns"]), (157, 3))  # 12-17 .. 12-23; the 12-10 turn is outside
        self.assertEqual(len(c["days"]), 14)
        self.assertEqual(c["days"][-1]["date"], "2026-12-23")
        self.assertEqual((c["days"][0]["in"], c["days"][1]["turns"]), (1000, 0))
        self.assertEqual(c["total"]["in"], 1157)
        self.assertEqual({a["name"] for a in c["accounts"]}, {"work", "default"})
        self.assertTrue(by["grok"]["week"]["estimated"])
        self.assertEqual(by["grok"]["limits"], {"exposed": False, "text": usage.NOT_EXPOSED})
        self.assertIn("copilot", by)
        self.assertEqual(by["copilot"]["accounts"][0]["name"], "a")
        self.assertEqual(data["since"], "2026-12-10")
        self.assertGreaterEqual(len(c["weeks"]), 4)

    def test_record_writes_a_ledger_without_prompt_text_and_keeps_limits(self):
        usage.record("claude", "work", "m", 10, 2, 0.1, False, {"status": "allowed", "resetsAt": 1800000000})
        usage.record("claude", "work", "m", 0, 0, 0)  # nothing to record
        rows = usage.read_rows()
        self.assertEqual(len(rows), 1)
        self.assertEqual(set(rows[0]), {"t", "backend", "account", "model", "in", "out", "cost", "est"})
        v = usage.limits_view("claude", "work")
        self.assertTrue(v["exposed"])
        self.assertEqual(v["resetsAt"], 1800000000)
        self.assertIn("none seen yet", usage.limits_view("claude", "other")["text"])
        self.assertEqual(usage.limits_view("codex")["text"], usage.NOT_EXPOSED)

    def test_ledger_ignores_corrupt_lines(self):
        usage.record("codex", "", "m", 5, 1, 0)
        with usage.ledger_path().open("a", encoding="utf-8") as f:
            f.write("not json\n[1]\n")
        self.assertEqual(len(usage.read_rows()), 1)

    def test_a_bridge_turn_lands_in_the_ledger(self):
        from jade_cli.bridge import BridgeSession
        from jade_cli import tools as toolmod

        cfg = {"backends": {"grok": {"path": FAKE}}}
        b = backends.make("grok", cfg, self.root, "read")
        sess = toolmod.Session(self.root, cfg, mock.MagicMock(), mock.MagicMock(), lambda *_: "", auto=False)
        bs = BridgeSession(b, sess, "SYS")
        self.assertEqual(bs.run("hello").status, "done")
        rows = usage.read_rows()
        self.assertEqual(rows[0]["backend"], "grok")
        self.assertTrue(rows[0]["est"])
        self.assertGreater(rows[0]["out"], 0)


if __name__ == "__main__":
    unittest.main()
