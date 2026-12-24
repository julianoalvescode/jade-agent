"""Tests for the startup UPLINKS picker, detection speed and the memory title. No network, no real CLI."""
import io
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))

from jade_cli import app, backends, config, ui  # noqa: E402
from jade_cli.memory_bridge import Memory  # noqa: E402

I = backends.Info
FAKE = str(ROOT / "tests" / "fake_backend.py")


def infos(claude=(True, False), codex=(True, True), kiro=(True, True), gemini=False, api=False):
    return [
        I("claude", "CLAUDE CODE", claude[0], "2.1.337 (Claude Code)", claude[1], login_cmd="claude auth login"),
        I("codex", "CODEX", codex[0], "codex-cli 0.174.0", codex[1], login_cmd="codex login"),
        I("kiro", "KIRO", kiro[0], "kiro-cli 2.36.0", kiro[1], login_cmd="kiro-cli login"),
        I("gemini", "GEMINI CLI", gemini),
        I("api", "API KEY", True, "", api, "anthropic via env:ANTHROPIC_API_KEY" if api else "no key", backends.API_HINT),
    ]


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        env = mock.patch.dict(os.environ, {"JADE_CONFIG_DIR": str(self.root / "cfg"), "NO_COLOR": "1", "FAKE_LOGGED": "1", "JADE_NO_ONBOARD": "1"})
        env.start()
        self.addCleanup(env.stop)
        os.environ.pop("JADE_BACKEND", None)
        self.out = io.StringIO()
        self.con = ui.Console(out=self.out, plain=True)

    def ask(self, answers, saved=None, data=None, remember=True):
        it = iter(answers)
        prompts = []

        def fn(p=""):
            prompts.append(ui.strip_ansi(p))
            return next(it)

        res = backends.pick(self.con, data or infos(), fn, saved, ask_remember=remember)
        return res, prompts


class PanelAndDefaultTests(Base):
    def test_panel_shows_every_uplink_with_fixed_numbers_and_statuses(self):
        backends.render_panel(self.con, infos(), "codex")
        out = self.out.getvalue()
        for text in ("UPLINKS", "[1] CLAUDE CODE", "2.1.337", "OFFLINE", "claude auth login", "[2] CODEX", "0.174.0", "ONLINE",
                     "plan", "[3] KIRO", "credits", "[4] GEMINI CLI", "NOT INSTALLED", "[5] API KEY", backends.API_HINT):
            self.assertIn(text, out)
        self.assertIn("*[2]", out)  # default marker
        self.assertTrue(all(len(ln) <= 100 for ln in out.splitlines()))

    def test_gemini_installed_and_api_online_rows(self):
        backends.render_panel(self.con, infos(gemini=True, api=True))
        out = self.out.getvalue()
        self.assertIn("UNKNOWN", out)  # installed, login not readable: usable, the first run reports the real state
        self.assertNotIn("not supported yet", out)
        self.assertNotIn("sk-", out)

    def test_default_rules(self):
        d = backends.default_pick
        self.assertEqual(d(infos(), None), "codex")  # claude offline, codex first online
        self.assertEqual(d(infos(claude=(True, True)), None), "claude")
        self.assertEqual(d(infos(), "kiro"), "kiro")  # saved and online wins
        self.assertEqual(d(infos(kiro=(True, False)), "kiro"), "codex")  # saved but offline: first online
        self.assertEqual(d(infos(codex=(True, False), kiro=(False, None)), None), None)  # nothing online
        self.assertEqual(d(infos(codex=(False, None), kiro=(False, None), api=True), None), "api")  # api is last
        self.assertEqual(d(infos(codex=(True, None), kiro=(False, None)), None), "codex")  # unreadable status still usable
        self.assertEqual(d(infos(), "gemini"), "codex")  # gemini is not installed here: the saved pick is skipped

    def test_summary_line(self):
        line = backends.summary_line(infos())
        self.assertIn("claude:offline", line)
        self.assertIn("codex:online", line)
        self.assertIn("gemini:not-installed", line)


class PickTests(Base):
    def test_enter_accepts_default_and_remember_defaults_to_no(self):
        res, prompts = self.ask(["", ""])
        self.assertEqual(res, ("codex", False))
        self.assertIn("[2]", prompts[0])
        self.assertIn("Which AI should Jade use?", prompts[0])

    def test_number_name_and_alias(self):
        self.assertEqual(self.ask(["3", "n"])[0], ("kiro", False))
        self.assertEqual(self.ask(["Claude Code", "n"], data=infos(claude=(True, True)))[0], ("claude", False))
        self.assertEqual(self.ask(["kiro", "y"])[0], ("kiro", True))

    def test_remember_not_asked_when_choice_is_saved(self):
        res, prompts = self.ask([""], saved="codex")
        self.assertEqual(res, ("codex", False))
        self.assertEqual(len(prompts), 1)

    def test_invalid_input_asks_again(self):
        res, prompts = self.ask(["9", "banana", "2", ""])
        self.assertEqual(res[0], "codex")
        self.assertGreaterEqual(self.out.getvalue().count("pick 1-5"), 2)

    def test_offline_pick_shows_login_command_and_asks_again(self):
        res, prompts = self.ask(["1", "2", ""])
        self.assertEqual(res[0], "codex")
        self.assertIn("Log in with: claude auth login", self.out.getvalue())

    def test_not_installed_and_gemini_and_api_without_key(self):
        data = infos(kiro=(False, None))
        res, _ = self.ask(["3", "4", "5", "2", ""], data=data)
        out = self.out.getvalue()
        self.assertIn("not installed", out)
        self.assertIn("Install it, then log in with: kiro-cli login", out)
        self.assertIn("Gemini Cli is not installed", out)
        self.assertIn(backends.API_HINT, out)
        self.assertEqual(res[0], "codex")

    def test_nothing_online_returns_none_after_attempts(self):
        data = infos(codex=(True, False), kiro=(False, None))
        res, _ = self.ask([""] * 8, data=data)
        self.assertIsNone(res)
        self.assertIn("no AI is online", self.out.getvalue())

    def test_eof_takes_default(self):
        def fn(p=""):
            raise EOFError

        self.assertEqual(backends.pick(self.con, infos(), fn, None)[0], "codex")

    def test_api_online_can_be_picked(self):
        self.assertEqual(self.ask(["api", "n"], data=infos(api=True))[0], ("api", False))


class AppStartTests(Base):
    def write_cfg(self, **extra):
        p = config.config_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps({"backends": {n: {"path": FAKE} for n in ("claude", "codex", "kiro")}, **extra}))

    def run_cli(self, *argv, inputs=(), tty=True, data=None, env=None):
        it = iter(inputs)
        asked = []

        def fn(p=""):
            asked.append(ui.strip_ansi(p))
            return next(it, "/exit")

        out = io.StringIO()
        runner = lambda a: (0, "ok")  # noqa: E731
        os.environ["FAKE_KIND"] = "codex"
        with mock.patch.object(app, "Memory", lambda root: Memory(root, runner=runner)), \
                mock.patch.object(app, "is_tty", lambda: tty), \
                mock.patch.object(backends, "detect", lambda cfg, root, check_login=True: data or infos()), \
                mock.patch.dict(os.environ, env or {}):
            code = app.main(list(argv), out=out, input_fn=fn)
        return code, out.getvalue(), asked

    def test_every_interactive_start_asks_after_boot_and_before_first_prompt(self):
        self.write_cfg()
        code, out, asked = self.run_cli("--plain", "--root", str(self.root), inputs=["", "", "/exit"])
        self.assertEqual(code, 0)
        self.assertLess(out.index("JADE CLI"), out.index("UPLINKS"))
        self.assertTrue(asked[0].startswith("Which AI should Jade use?"))
        self.assertTrue(asked[2].startswith("jade://>"))
        self.assertIn("BACKEND: CODEX", out)

    def test_saved_choice_is_the_default_when_online(self):
        self.write_cfg(backend="kiro")
        code, out, asked = self.run_cli("--plain", "--root", str(self.root), inputs=["", "/exit"])
        self.assertIn("[3]", asked[0])
        self.assertIn("BACKEND: KIRO", out)
        self.assertEqual(len(asked), 2)  # no "remember" question for the saved choice

    def test_remember_yes_writes_config_and_no_does_not(self):
        self.write_cfg()
        self.run_cli("--plain", "--root", str(self.root), inputs=["3", "y", "/exit"])
        self.assertEqual(config.load()["backend"], "kiro")
        self.write_cfg()
        self.run_cli("--plain", "--root", str(self.root), inputs=["2", "", "/exit"])
        self.assertNotIn("backend", json.loads(config.config_path().read_text()))

    def test_non_tty_never_asks_but_prints_summary_and_choice(self):
        self.write_cfg()
        code, out, asked = self.run_cli("--plain", "--root", str(self.root), tty=False, inputs=["/exit"])
        self.assertEqual(len(asked), 1)  # only the session prompt
        self.assertIn("claude:offline  codex:online", out)
        self.assertIn("backend: codex (auto)", out)

    def test_flag_env_and_no_picker_skip_the_question(self):
        self.write_cfg()
        for argv, env, want in ((("--backend", "kiro"), {}, "KIRO"), ((), {"JADE_BACKEND": "codex"}, "CODEX"), (("--no-picker",), {}, "CODEX")):
            code, out, asked = self.run_cli("--plain", "--root", str(self.root), *argv, inputs=["/exit"], env=env)
            self.assertEqual(len(asked), 1, argv)
            self.assertIn("uplinks ", out)
            self.assertIn("BACKEND: " + want, out)
            self.assertNotIn("UPLINKS", out)

    def test_invalid_jade_backend_is_ignored_with_warning(self):
        self.write_cfg()
        code, out, asked = self.run_cli("--plain", "--root", str(self.root), inputs=["", "", "/exit"], env={"JADE_BACKEND": "banana"})
        self.assertIn("JADE_BACKEND", out)
        self.assertIn("UPLINKS", out)

    def test_run_never_asks_and_says_which_one_it_used(self):
        self.write_cfg()
        code, out, asked = self.run_cli("run", "--plain", "--root", str(self.root), "hello")
        self.assertEqual(asked, [])
        self.assertIn("backend: codex (auto)", out)
        self.write_cfg(backend="kiro")
        os.environ["FAKE_KIND"] = "kiro"
        code, out, asked = self.run_cli("run", "--plain", "--root", str(self.root), "hello")
        self.assertIn("backend: kiro (config)", out)
        code, out, asked = self.run_cli("run", "--plain", "--root", str(self.root), "--backend", "codex", "hello")
        self.assertIn("backend: codex (--backend)", out)
        self.assertEqual(asked, [])

    def test_slash_backend_reopens_the_panel_and_switches(self):
        self.write_cfg(backend="codex")
        code, out, asked = self.run_cli("--plain", "--root", str(self.root), inputs=["", "/backend", "3", "n", "/exit"])
        self.assertEqual(out.count("UPLINKS"), 2)
        self.assertIn("backend: kiro. The conversation starts fresh", out)

    def test_doctor_shows_the_same_table(self):
        self.write_cfg()
        code, out, asked = self.run_cli("doctor", "--plain", "--root", str(self.root))
        self.assertIn("UPLINKS", out)
        self.assertIn("backend:api", out)
        self.assertIn("[5] API KEY", out)


class DetectTests(Base):
    cfg = None

    def setUp(self):
        super().setUp()
        self.cfg = {"backends": {n: {"path": FAKE} for n in ("claude", "codex", "kiro")}}
        os.environ["FAKE_KIND"] = "codex"
        os.environ["FAKE_LOG"] = str(self.root / "fake.log")

    def test_parallel_scan_is_fast(self):
        os.environ["FAKE_SLOW"] = "1.0"  # each probe takes 1 s; two probes per backend
        t = time.time()
        got = backends.detect(self.cfg, self.root)
        elapsed = time.time() - t
        self.assertEqual([i.name for i in got], backends.SLOTS)
        self.assertLess(elapsed, 3.5)  # serial would be about 6 s

    def test_slow_cli_times_out_to_unknown_not_offline(self):
        os.environ["FAKE_SLOW"] = "30"
        t = time.time()
        got = {i.name: i for i in backends.detect(self.cfg, self.root, timeout=0.8)}
        self.assertLess(time.time() - t, 6)
        for n in ("claude", "codex", "kiro"):
            self.assertTrue(got[n].installed, n)
            self.assertIsNot(got[n].logged_in, False, n)  # a timeout is never reported as "not logged in"

    def test_api_row_never_contains_the_key(self):
        with mock.patch.dict(os.environ, {"ANTHROPIC_API_KEY": "sk-ant-" + "A1b2C3d4E5f6G7h8I9j0"}):
            api = backends.api_info({})
        self.assertTrue(api.logged_in)
        self.assertNotIn("A1b2C3d4", repr(api))


class MemoryTitleTests(Base):
    def finish_titles(self, argv, inputs=()):
        calls = []
        it = iter(inputs)

        def runner(a):
            calls.append(a)
            return 0, "ok"

        os.environ["FAKE_KIND"] = "codex"
        p = config.config_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps({"backends": {n: {"path": FAKE} for n in ("claude", "codex", "kiro")}}))
        os.environ["FAKE_LOG"] = str(self.root / "fake.log")
        with mock.patch.object(app, "Memory", lambda root: Memory(root, runner=runner)), mock.patch.object(app, "is_tty", lambda: False):
            app.main(argv, out=io.StringIO(), input_fn=lambda p="": next(it, "/exit"))
        fin = [c for c in calls if c[2] == "finish"][0]
        return fin[fin.index("--title") + 1]

    def test_interactive_title_is_the_first_task_not_a_later_prompt(self):
        title = self.finish_titles(["--plain", "--backend", "codex", "--root", str(self.root)],
                                   ["first real task", "What was the secret word?", "/exit"])
        self.assertEqual(title, "first real task")

    def test_explicit_title_wins(self):
        title = self.finish_titles(["--plain", "--backend", "codex", "--root", str(self.root), "--title", "Bug 123"], ["something", "/exit"])
        self.assertEqual(title, "Bug 123")

    def test_no_task_gets_a_dated_default(self):
        title = self.finish_titles(["--plain", "--backend", "codex", "--root", str(self.root)], ["/help", "/exit"])
        self.assertEqual(title, "Jade CLI session " + time.strftime("%Y-%m-%d"))

    def test_run_uses_first_task_line(self):
        title = self.finish_titles(["run", "--plain", "--backend", "codex", "--root", str(self.root), "line one\nline two"])
        self.assertEqual(title, "line one")

    def test_session_title_helper(self):
        self.assertEqual(app.session_title("\n\n  hello \nworld"), "hello")
        self.assertEqual(app.session_title(None, "  T  "), "T")
        self.assertTrue(app.session_title("").startswith("Jade CLI session "))


class DocsTests(unittest.TestCase):
    def test_every_relative_link_and_image_resolves(self):
        sys.path.insert(0, str(ROOT / "scripts"))
        import check_docs_links

        self.assertEqual(check_docs_links.broken(), [])

    def test_docs_cover_the_required_topics(self):
        cli = (ROOT / "docs" / "cli.md").read_text(encoding="utf-8")
        inst = (ROOT / "docs" / "install.md").read_text(encoding="utf-8")
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        for word in ("claude auth login", "codex login", "kiro-cli login", "--yolo", "NO_COLOR", "UPLINKS", "PATH", "cli-picker.png", "Troubleshooting"):
            self.assertIn(word, cli, word)
        for word in ("claude-code", "codex", "cursor", "github-copilot", "windsurf", "gemini-cli", "cline", "universal", "--replace",
                     ".jade/backups", "otherRepositories", "boards", "docs", "pipelines", "observability", "openspec init", "claude mcp add"):
            self.assertIn(word, inst, word)
        for word in ("Which path is for me?", "docs/install.md", "docs/cli.md", "2.6.1", "julianoalvescode.github.io/jade-agent", "cli-picker.png"):
            self.assertIn(word, readme, word)

    def test_every_documented_installer_target_exists(self):
        import importlib.util

        spec = importlib.util.spec_from_file_location("jade_install", ROOT / "scripts" / "install.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        inst = (ROOT / "docs" / "install.md").read_text(encoding="utf-8")
        for target, folder in mod.TARGETS.items():
            self.assertIn("`" + target + "`", inst, target)
            self.assertIn(folder + "/", inst, folder)


if __name__ == "__main__":
    unittest.main()
