"""The `app` tool: request building, mode mapping, the approval flow (ask, auto, yolo, plan), redaction, cards, and `jade app do`."""
import io
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))

from jade_cli import app_cmd, appctl_tool, tools  # noqa: E402


class Console:
    def __init__(self):
        self.cards = []

    def app_action(self, **kw):
        self.cards.append(kw)


class Sess:
    def __init__(self, answer=True, **kw):
        self.root = ROOT
        self.console = Console()
        self.asked = []
        self.answer = answer
        self.readonly = kw.get("readonly", False)
        self.auto = kw.get("auto", False)
        self.yolo = kw.get("yolo", False)

    def approve(self, kind, summary, external=False):
        self.asked.append((kind, summary, external))
        return self.answer


def ok(value):
    return {"ok": True, "value": value}


class AppToolTests(unittest.TestCase):
    def test_modes(self):
        self.assertEqual(appctl_tool.mode_of(Sess(readonly=True, auto=True)), "plan")
        self.assertEqual(appctl_tool.mode_of(Sess(yolo=True)), "yolo")
        self.assertEqual(appctl_tool.mode_of(Sess(auto=True)), "auto")
        self.assertEqual(appctl_tool.mode_of(Sess()), "ask")

    def test_build_rejects_unknown_actions_and_bad_args(self):
        with self.assertRaises(ValueError):
            appctl_tool.build(Sess(), "rm_rf", {})
        with self.assertRaises(ValueError):
            appctl_tool.build(Sess(), "open_page", "db")
        b = appctl_tool.build(Sess(), "open_page", {"page": "db"})
        self.assertEqual((b["op"], b["name"], b["mode"], b["approved"]), ("call", "open_page", "ask", False))
        self.assertEqual(appctl_tool.build(Sess(), "list", None)["op"], "list")

    def test_a_read_runs_without_asking_and_emits_a_card(self):
        s = Sess()
        with mock.patch.object(app_cmd, "send", return_value=ok({"risk": "nav", "summary": "open the db page", "value": {"page": "db"}})) as send:
            out = appctl_tool.run(s, "open_page", {"page": "db"})
        self.assertEqual(s.asked, [])
        self.assertIn('"page": "db"', out)
        self.assertEqual(send.call_count, 1)
        self.assertEqual(s.console.cards[0]["status"], "done")
        self.assertEqual(s.console.cards[0]["page"], "db")

    def test_a_change_asks_then_repeats_with_approval(self):
        s = Sess(auto=True)
        replies = [ok({"needsApproval": True, "risk": "write", "summary": "start web"}), ok({"risk": "write", "summary": "start web", "value": {"name": "web"}})]
        with mock.patch.object(app_cmd, "send", side_effect=replies) as send:
            appctl_tool.run(s, "env_start", {"project": "web"})
        self.assertEqual(s.asked, [("app", "start web", False)], "auto mode still asks for app changes")
        self.assertFalse(send.call_args_list[0][0][0]["approved"])
        self.assertTrue(send.call_args_list[1][0][0]["approved"])

    def test_danger_never_offers_always_and_decline_stops_it(self):
        s = Sess(answer=False)
        with mock.patch.object(app_cmd, "send", return_value=ok({"needsApproval": True, "risk": "danger", "summary": "DROP"})) as send:
            out = appctl_tool.run(s, "db_run_query", {"sql": "DROP TABLE t"})
        self.assertTrue(out.startswith("ERROR"))
        self.assertTrue(s.asked[0][2], "external=True: no 'always'")
        self.assertEqual(send.call_count, 1)
        self.assertEqual(s.console.cards[0]["status"], "declined")

    def test_yolo_skips_the_question(self):
        s = Sess(yolo=True)
        replies = [ok({"needsApproval": True, "risk": "danger", "summary": "x"}), ok({"risk": "danger", "summary": "x", "value": {"waitingForUser": True}})]
        with mock.patch.object(app_cmd, "send", side_effect=replies):
            appctl_tool.run(s, "db_run_query", {"sql": "DELETE FROM t"})
        self.assertEqual(s.asked, [])

    def test_plan_mode_is_sent_so_the_app_can_refuse(self):
        s = Sess(readonly=True)
        with mock.patch.object(app_cmd, "send", return_value={"ok": False, "error": "Plan mode is read-only: this action changes something."}) as send:
            with self.assertRaises(tools.ToolError):
                appctl_tool.run(s, "env_start", {"project": "web"})
        self.assertEqual(send.call_args[0][0]["mode"], "plan")
        self.assertEqual(s.console.cards[0]["status"], "failed")

    def test_results_are_redacted_and_capped(self):
        s = Sess()
        secret = "sk-ant-" + "a" * 30
        with mock.patch.object(app_cmd, "send", return_value=ok({"risk": "read", "summary": "s", "value": {"text": secret + "x" * 20000}})):
            out = appctl_tool.run(s, "app_state", {})
        self.assertNotIn(secret, out)
        self.assertLessEqual(len(out), appctl_tool.MAX_TEXT)

    def test_tree_and_screenshot_replies_are_readable(self):
        s = Sess()
        with mock.patch.object(app_cmd, "send", return_value=ok({"risk": "read", "summary": "s", "value": {"page": "db", "tree": "e1 button \"Run\""}})):
            self.assertIn('e1 button "Run"', appctl_tool.run(s, "ui_tree", {}))
        with mock.patch.object(app_cmd, "send", return_value=ok({"risk": "read", "summary": "s", "value": {"path": "/tmp/a.png", "width": 3, "height": 2}})):
            self.assertIn("/tmp/a.png", appctl_tool.run(s, "screenshot", {}))

    def test_list_and_channel_errors(self):
        with mock.patch.object(app_cmd, "send", return_value=ok({"enabled": False, "stopped": True, "actions": [{"name": "open_page", "risk": "nav", "title": "Open a page", "schema": {"properties": {"page": {}}}}]})):
            out = appctl_tool.run(Sess(), "list")
        self.assertIn("OFF", out)
        self.assertIn("open_page [nav]", out)
        with mock.patch.object(app_cmd, "send", side_effect=app_cmd.ChannelError("Jade Desktop is not running")):
            with self.assertRaises(tools.ToolError):
                appctl_tool.run(Sess(), "app_state", {})

    def test_the_tool_is_registered_and_allowed_in_plan_mode(self):
        self.assertIn("app", tools.TOOLS)
        self.assertIn("app", tools.READ_ONLY_TOOLS)
        self.assertTrue(any(t["name"] == "app" for t in tools.schemas(readonly=True)))


class CliTests(unittest.TestCase):
    def parse(self, *argv):
        import argparse

        ap = argparse.ArgumentParser()
        com = argparse.ArgumentParser(add_help=False)
        sub = ap.add_subparsers(dest="cmd")
        app_cmd.add_parser(sub, com)
        return ap.parse_args(["app", *argv])

    def test_do_builds_a_body_and_defaults_to_plan(self):
        b = app_cmd.build_body(self.parse("do", "open_page", "--args", '{"page":"db"}'))
        self.assertEqual((b["action"], b["op"], b["name"], b["mode"], b["approved"]), ("appctl", "call", "open_page", "plan", False))
        y = app_cmd.build_body(self.parse("do", "env_start", "--args", '{"project":"w"}', "--mode", "yolo"))
        self.assertTrue(y["approved"])
        self.assertEqual(app_cmd.build_body(self.parse("do", "list"))["op"], "list")
        with self.assertRaises(ValueError):
            app_cmd.build_body(self.parse("do", "open_page", "--args", "[1]"))

    def test_do_needing_approval_exits_3(self):
        args = self.parse("do", "env_start", "--args", '{"project":"w"}', "--mode", "ask")
        with mock.patch.object(app_cmd, "send", return_value=ok({"needsApproval": True, "summary": "start w"})):
            self.assertEqual(app_cmd.cmd_app(args, io.StringIO()), 3)


if __name__ == "__main__":
    unittest.main()
