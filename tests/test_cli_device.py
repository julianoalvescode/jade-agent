"""The `device` tool: request building, the approval rule (android asks, no "always"; computer asks in the app), and the reply text."""
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))

from jade_cli import app_cmd, device_tool, tools  # noqa: E402


class Sess:
    def __init__(self, answer=True):
        self.asked = []
        self.answer = answer

    def approve(self, kind, summary, external=False):
        self.asked.append((kind, summary, external))
        return self.answer


class DeviceToolTests(unittest.TestCase):
    def test_build_keeps_known_fields_only(self):
        b = device_tool.build("android", "tap", x=5, y=6, serial="", evil="x", text=None)
        self.assertEqual(b, {"action": "device", "target": "android", "op": "tap", "x": 5, "y": 6})
        with self.assertRaises(ValueError):
            device_tool.build("phone", "tap")
        with self.assertRaises(ValueError):
            device_tool.build("android", "click")
        with self.assertRaises(ValueError):
            device_tool.build("computer", "tap")

    def test_android_action_asks_each_time_and_never_offers_always(self):
        s = Sess()
        with mock.patch.object(app_cmd, "send", return_value={"ok": True, "value": {"done": "tap"}}) as send:
            out = device_tool.run(s, "android", "tap", x=1, y=2)
        self.assertEqual(s.asked[0][0], "device")
        self.assertTrue(s.asked[0][2], "external=True means the session never remembers a yes")
        self.assertIn("tap 1,2", s.asked[0][1])
        self.assertEqual(send.call_args[0][0]["op"], "tap")
        self.assertEqual(out, "{'done': 'tap'}")

    def test_declined_action_is_not_sent(self):
        with mock.patch.object(app_cmd, "send") as send:
            out = device_tool.run(Sess(answer=False), "android", "key", key="home")
        self.assertTrue(out.startswith("ERROR"))
        send.assert_not_called()

    def test_list_and_computer_do_not_ask_here(self):
        s = Sess()
        with mock.patch.object(app_cmd, "send", return_value={"ok": True, "value": []}):
            device_tool.run(s, "android", "list")
            device_tool.run(s, "computer", "status")
        self.assertEqual(s.asked, [])

    def test_screenshot_reply_gives_path_and_size(self):
        with mock.patch.object(app_cmd, "send", return_value={"ok": True, "value": {"path": "/tmp/a.png", "width": 720, "height": 1600}}):
            out = device_tool.run(Sess(), "android", "screenshot")
        self.assertIn("/tmp/a.png", out)
        self.assertIn("720x1600", out)

    def test_errors_become_tool_errors(self):
        with mock.patch.object(app_cmd, "send", return_value={"ok": False, "error": "The user declined this action."}):
            with self.assertRaises(tools.ToolError):
                device_tool.run(Sess(), "computer", "click", x=1, y=1)
        with mock.patch.object(app_cmd, "send", side_effect=app_cmd.ChannelError("Jade Desktop is not running")):
            with self.assertRaises(tools.ToolError):
                device_tool.run(Sess(), "android", "list")
        with self.assertRaises(tools.ToolError):
            device_tool.run(Sess(), "android", "format")

    def test_tool_is_registered_and_not_read_only(self):
        self.assertIn("device", tools.TOOLS)
        self.assertNotIn("device", tools.READ_ONLY_TOOLS)
        names = [t["name"] for t in tools.schemas(readonly=True)]
        self.assertNotIn("device", names)
        self.assertIn("device", [t["name"] for t in tools.schemas()])

    def test_send_accepts_a_longer_timeout(self):
        import inspect

        self.assertIn("timeout", inspect.signature(app_cmd.send).parameters)


if __name__ == "__main__":
    unittest.main()
