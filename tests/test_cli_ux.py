"""CLI polish: grouped help, `commands --json`, /help search, completion, status line, onboarding, `jade update`, colors and lazy imports."""
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))

from jade_cli import app, ux  # noqa: E402
from jade_cli.ui import Console  # noqa: E402


def run_main(argv):
    buf = io.StringIO()
    with redirect_stdout(buf):
        code = app.main(argv)
    return code, buf.getvalue()


class HelpTests(unittest.TestCase):
    def test_help_is_grouped_with_examples(self):
        text = ux.help_text()
        for g in ux.GROUPS:
            self.assertIn(g.upper(), text)
        self.assertIn('e.g. jade run "add a retry to the uploader"', text)
        self.assertLess(text.index("WORK"), text.index("SETUP"))

    def test_registry_matches_the_real_subcommands(self):
        parser = app.build_parser()
        sub = next(a for a in parser._actions if a.dest == "cmd")
        self.assertEqual(set(sub.choices), set(ux.command_names()))

    def test_static_choice_lists_match_the_modules(self):
        from jade_cli import backends
        from jade_cli.providers import PROVIDERS

        self.assertEqual(set(ux.BACKEND_NAMES), set(backends.CHOICES))
        self.assertEqual(set(ux.PROVIDER_NAMES), set(PROVIDERS))

    def test_main_help_flag_prints_the_grouped_help(self):
        code, out = run_main(["--help"])
        self.assertEqual(code, 0)
        self.assertIn("AI AND MODELS", out)

    def test_slash_help_searches(self):
        found = ux.search_help("model", app.SLASH_HELP)
        self.assertTrue(any(n.startswith("/model") for n, _ in found))
        self.assertTrue(all("model" in (n + d).lower() for n, d in found))
        self.assertEqual(ux.search_help("zzzz-nothing", app.SLASH_HELP), [])
        self.assertGreater(len(ux.search_help("", app.SLASH_HELP)), 10)

    def test_slash_help_in_a_session(self):
        out = io.StringIO()
        con = Console(out=out, plain=True)
        rt = mock.Mock(console=con)
        self.assertTrue(app.slash(rt, "/help recall"))
        self.assertIn("/recall", out.getvalue())
        self.assertNotIn("/undo-last-edit", out.getvalue())
        out.truncate(0)
        app.slash(rt, "/help zzzz-nothing")
        self.assertIn("nothing matches", out.getvalue())
        self.assertIn("Fix:", out.getvalue())

    def test_unknown_slash_command_has_a_fix(self):
        out = io.StringIO()
        app.slash(mock.Mock(console=Console(out=out, plain=True)), "/nope")
        self.assertIn("Fix: /help nope", out.getvalue())


class CommandsJsonTests(unittest.TestCase):
    def test_schema(self):
        code, out = run_main(["commands", "--json"])
        self.assertEqual(code, 0)
        d = json.loads(out)
        self.assertEqual(d["schema"], 1)
        self.assertEqual(set(d), {"schema", "version", "groups", "commands", "slash", "backends", "providers", "models"})
        for c in d["commands"]:
            self.assertEqual(set(c), {"name", "group", "summary", "usage", "examples"})
            self.assertIn(c["group"], d["groups"])
        for s in d["slash"]:
            self.assertEqual(set(s), {"name", "usage", "summary", "args"})
            self.assertTrue(s["name"].startswith("/"))
        self.assertEqual([s["name"] for s in d["slash"]], [n.split()[0] for n, _ in app.SLASH_HELP])
        self.assertIn("/model", {s["name"] for s in d["slash"]})
        self.assertEqual(next(s for s in d["slash"] if s["name"] == "/agents")["args"], ["single", "parallel"])


class CompletionTests(unittest.TestCase):
    def test_slash_words_and_arguments(self):
        self.assertEqual(ux.candidates("/mo", app.SLASH_HELP), (0, ["/model"]))
        start, opts = ux.candidates("/agents pa", app.SLASH_HELP)
        self.assertEqual((start, opts), (8, ["parallel"]))
        start, opts = ux.candidates("/model anth", app.SLASH_HELP, ["anthropic/claude-x", "openai/gpt"])
        self.assertEqual(opts, ["anthropic/claude-x"])
        self.assertEqual(ux.candidates("hello", app.SLASH_HELP), (0, []))

    def test_paths_and_mentions(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            (d / "src").mkdir()
            (d / "src" / "main.py").write_text("x")
            (d / "README.md").write_text("x")
            (d / ".hidden").write_text("x")
            self.assertEqual(ux.candidates("open src/ma", app.SLASH_HELP, cwd=d), (5, ["src/main.py"]))
            self.assertEqual(ux.candidates("see ./RE", app.SLASH_HELP, cwd=d), (4, ["./README.md"]))
            _, at = ux.candidates("check @s", app.SLASH_HELP, cwd=d)
            self.assertEqual(at, ["@src" + os.sep])
            _, all_ = ux.candidates("./", app.SLASH_HELP, cwd=d)
            self.assertNotIn("./.hidden", all_)
            self.assertEqual(ux.candidates("./nothing-here/x", app.SLASH_HELP, cwd=d)[1], [])

    def test_tab_fallback_for_a_console_without_readline(self):
        line, opts = ux.tab_fallback("/mod\t", app.SLASH_HELP)
        self.assertEqual((line, opts), ("/model", ["/model"]))
        self.assertEqual(ux.tab_fallback("/m\t", app.SLASH_HELP), ("/m", ["/model", "/memory"]))
        line, opts = ux.tab_fallback("/\t", app.SLASH_HELP)
        self.assertEqual(line, "/")  # several candidates share only the slash
        self.assertGreater(len(opts), 5)
        self.assertEqual(ux.tab_fallback("plain\t", app.SLASH_HELP), ("plain", []))

    def test_model_names_read_the_recent_file(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, {"JADE_CONFIG_DIR": d}):
            Path(d, "recent_models.json").write_text(json.dumps([{"provider": "openai", "model": "gpt-4o"}, {"provider": "bad", "model": "x"}]))
            names = ux.model_names({"provider": "anthropic", "model": "claude-sonnet-4-5"})
        self.assertEqual(names[:2], ["anthropic/claude-sonnet-4-5", "openai/gpt-4o"])
        self.assertNotIn("bad/x", names)
        self.assertIn("ollama/", names)


class StatusLineTests(unittest.TestCase):
    STATE = {"backend": "claude", "model": "claude-sonnet-4-5", "mode": "auto", "agents": "parallel x3", "tokens_in": 12345, "tokens_out": 987, "branch": "feat/cli-polish-embedded"}

    def test_full_line_when_there_is_room(self):
        line = ux.status_line(self.STATE, 160)
        for want in ("ai claude", "mode auto", "model claude-sonnet-4-5", "12.3k in 987 out", "branch feat/cli-polish-embedded", "agents parallel x3"):
            self.assertIn(want, line)

    def test_it_fits_every_width_and_keeps_the_ai_and_mode(self):
        for width in range(40, 160, 7):
            line = ux.status_line(self.STATE, width)
            self.assertLessEqual(len(line), width, (width, line))
            self.assertIn("ai claude", line)
            self.assertIn("mode auto", line)

    def test_colors_are_only_added_by_the_painter(self):
        painted = ux.status_line(self.STATE, 160, lambda c, t: f"<{c}>{t}")
        self.assertIn("<cyan>", painted)
        self.assertNotIn("<", ux.status_line(self.STATE, 160))

    def test_tokens_are_short(self):
        self.assertEqual([ux.fmt_tokens(n) for n in (0, 999, 1500, 120000)], ["0", "999", "1.5k", "120k"])


class OnboardingTests(unittest.TestCase):
    def run_it(self, answers, skills=(), install=None):
        out = io.StringIO()
        con = Console(out=out, plain=True)
        saved = {}
        it = iter(answers)
        asked = []

        def input_fn(prompt):
            asked.append(prompt)
            return next(it)

        res = ux.run_onboarding(
            con, input_fn, {}, Path("/proj"),
            detect=lambda cfg, root: ["info"], pick=lambda c, infos, i, saved_: ("codex", True), render=lambda c, infos: c.write("PANEL"),
            list_skills=lambda root: [{"name": n} for n in skills], install_skills=install or (lambda root: (True, "installed")), save=lambda k, v: saved.__setitem__(k, v))
        return res, saved, out.getvalue(), asked

    def test_first_run_saves_the_ai_and_marks_done(self):
        res, saved, out, asked = self.run_it(["", ""], skills=["jade-workflow", "jade-openspec"])
        self.assertEqual(res["backend"], "codex")
        self.assertEqual(saved, {"backend": "codex", "onboarded": "true"})
        self.assertIn("PANEL", out)
        self.assertIn("2 skills found", out)
        self.assertEqual(len(asked), 1)  # the project question only: skills were already there

    def test_other_folder_and_skill_install(self):
        with tempfile.TemporaryDirectory() as d:
            calls = []
            res, saved, out, _ = self.run_it([d, "y"], install=lambda root: calls.append(root) or (True, "installed under .claude"))
        self.assertEqual(res["root"], Path(d).resolve())
        self.assertEqual(len(calls), 1)
        self.assertTrue(res["skills"])
        self.assertIn("installed under .claude", out)

    def test_declining_skills_and_a_bad_folder_keep_the_defaults(self):
        res, saved, out, _ = self.run_it(["/no/such/folder-xyz", ""])
        self.assertEqual(res["root"], Path("/proj"))
        self.assertFalse(res["skills"])
        self.assertIn("kept", out)
        self.assertEqual(saved["onboarded"], "true")

    def test_needs_onboarding_only_until_done(self):
        self.assertTrue(ux.needs_onboarding({}))
        self.assertFalse(ux.needs_onboarding({"onboarded": True}))

    def test_interactive_start_runs_it_once_on_a_terminal(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, {"JADE_CONFIG_DIR": d}, clear=False):
            os.environ.pop("JADE_NO_ONBOARD", None)
            with mock.patch.object(app, "is_tty", lambda: True), mock.patch.object(app, "onboarding") as ob, mock.patch.object(app, "Runtime", side_effect=SystemExit(0)):
                with self.assertRaises(SystemExit):
                    app.cmd_interactive(mock.Mock(no_picker=False), Console(out=io.StringIO(), plain=True), lambda p: "", None)
                ob.assert_called_once()
            Path(d, "config.json").write_text(json.dumps({"onboarded": True}))
            with mock.patch.object(app, "is_tty", lambda: True), mock.patch.object(app, "onboarding") as ob, mock.patch.object(app, "Runtime", side_effect=SystemExit(0)):
                with self.assertRaises(SystemExit):
                    app.cmd_interactive(mock.Mock(no_picker=False), Console(out=io.StringIO(), plain=True), lambda p: "", None)
                ob.assert_not_called()


class UpdateTests(unittest.TestCase):
    def check(self, fetch):
        out = io.StringIO()
        return ux.cmd_update(Console(out=out, plain=True), fetch), out.getvalue()

    def test_newer_release_prints_the_command_and_never_installs(self):
        seen = []

        def fetch(url, timeout):
            seen.append(url)
            return json.dumps({"tag_name": "v99.0.0", "html_url": "https://github.com/x/y/releases/tag/v99.0.0"}).encode()

        with mock.patch("subprocess.run") as run, mock.patch("subprocess.Popen") as popen:
            code, out = self.check(fetch)
        self.assertEqual(code, 0)
        self.assertIn("update available", out)
        self.assertIn("v99.0.0", out)
        self.assertIn("never installs", out)
        self.assertEqual(seen, [ux.RELEASES_API])
        run.assert_not_called()
        popen.assert_not_called()

    def test_current_and_desktop_prefixed_tags(self):
        code, out = self.check(lambda u, t: json.dumps({"tag_name": "desktop-v" + ux.__version__}).encode())
        self.assertEqual(code, 0)
        self.assertIn("up to date", out)

    def test_network_failure_is_exit_2_with_a_fix(self):
        def boom(url, timeout):
            raise OSError("no network")

        code, out = self.check(boom)
        self.assertEqual(code, 2)
        self.assertIn("Fix:", out)
        code, out = self.check(lambda u, t: b"not json")
        self.assertEqual(code, 2)

    def test_version_parse(self):
        self.assertEqual(ux.parse_version("desktop-v2.6.1"), (2, 6, 1))
        self.assertEqual(ux.parse_version("none"), ())

    def test_main_routes_update(self):
        with mock.patch.object(ux, "latest_release", lambda fetch=None, timeout=6.0: {"tag": "v0.0.1", "url": "u"}):
            code, _ = run_main(["update"])
        self.assertEqual(code, 0)


class ColorTests(unittest.TestCase):
    class Tty(io.StringIO):
        def isatty(self):
            return True

    def test_no_color_wins_even_when_forced(self):
        with mock.patch.dict(os.environ, {"NO_COLOR": "1", "JADE_FORCE_COLOR": "1"}):
            self.assertTrue(Console(out=self.Tty()).plain)
            self.assertTrue(Console(out=io.StringIO()).plain)

    def test_force_color_keeps_colors_on_a_pipe(self):
        env = {"JADE_FORCE_COLOR": "1"}
        with mock.patch.dict(os.environ, env):
            os.environ.pop("NO_COLOR", None)
            self.assertFalse(Console(out=io.StringIO()).plain)
            self.assertIn("\x1b[", Console(out=io.StringIO()).c("cyan", "x"))

    def test_a_pipe_is_plain_by_default(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("NO_COLOR", None)
            os.environ.pop("JADE_FORCE_COLOR", None)
            self.assertTrue(Console(out=io.StringIO()).plain)

    def test_old_conhost_without_vt_falls_back_to_plain(self):
        tty = self.Tty()
        with mock.patch.dict(os.environ, {}, clear=False), mock.patch("jade_cli.ui.os.name", "nt"), mock.patch("jade_cli.ui.enable_vt", lambda: False), mock.patch("jade_cli.ui.sys.stdout", tty):
            os.environ.pop("NO_COLOR", None)
            os.environ.pop("WT_SESSION", None)
            self.assertTrue(Console(out=tty).plain)
            os.environ["WT_SESSION"] = "abc"
            self.assertFalse(Console(out=tty).plain)


class DoctorTests(unittest.TestCase):
    def test_doctor_covers_the_new_features(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, {"JADE_CONFIG_DIR": d}):
            rows = app.doctor_extras({"provider": "anthropic"}, Console(out=io.StringIO(), plain=True))
        names = [r["check"] for r in rows]
        for want in ("terminal", "completion", "history", "models", "gateway", "desktop", "jade command", "update"):
            self.assertIn(want, names)
        self.assertTrue(all(r["state"] in ("PASS", "FAIL", "BLOCKED", "NOT RUN", "N/A") for r in rows))
        self.assertEqual(next(r for r in rows if r["check"] == "history")["state"], "PASS")


class StartupTests(unittest.TestCase):
    def test_light_commands_do_not_import_the_heavy_modules(self):
        code = ("import sys; from jade_cli import app; app.main(['--version']); app.main(['--help']); app.main(['commands','--json']); "
                "bad = [m for m in ('jade_cli.providers', 'jade_cli.agents', 'jade_cli.backends', 'jade_cli.tools', 'jade_cli.models', 'jade_cli.flows') if m in sys.modules]; "
                "print('HEAVY', bad)")
        env = {**os.environ, "PYTHONPATH": str(ROOT / "cli")}
        p = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=env, timeout=60)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("HEAVY []", p.stdout)


if __name__ == "__main__":
    unittest.main()
