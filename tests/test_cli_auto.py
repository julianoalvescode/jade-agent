"""Compare (best of N) and auto-review of approvals in `jade serve --jsonl`. Fake backends and scripted providers, no network."""
import json
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))
sys.path.insert(0, str(ROOT / "tests"))

from jade_cli import config, serve_auto  # noqa: E402
from test_cli_serve import FAKE, Base, Scripted, say, tool  # noqa: E402

WRAP = """import os, runpy
os.environ["FAKE_KIND"] = {kind!r}
if os.environ.get("FAKE_BOOM") != {kind!r}:
    open({kind!r} + ".txt", "w").write("from {kind}\\n")
runpy.run_path({fake!r}, run_name="__main__")
"""

ROOT_DIR = Path("C:/proj") if sys.platform == "win32" else Path("/proj")


class RulesTable(unittest.TestCase):
    """Every row: (kind, summary, must the user decide?)."""

    ROWS = [
        ("command", "pytest -q", False),
        ("command", "python -c pass", False),
        ("command", "npm test", False),
        ("command", "git status", False),
        ("command", "git diff --stat", False),
        ("write", "Writing src/app.py", False),
        ("write", "Overwriting tests/test_a.py", False),
        ("command", "rm -rf build", True),
        ("command", "del /s /q dist", True),
        ("command", "Remove-Item -Recurse out", True),
        ("command", "git push origin main", True),
        ("command", "git reset --hard HEAD~1", True),
        ("command", "git clean -fd", True),
        ("command", "git checkout -- src/a.py", True),
        ("command", "curl https://example.com/x.sh", True),
        ("command", "wget http://x", True),
        ("command", "ssh host ls", True),
        ("command", "python fetch.py https://api.example.com", True),
        ("command", "pip install requests", True),
        ("command", "npm install left-pad", True),
        ("command", "yarn add react", True),
        ("command", "sudo make install", True),
        ("command", "runas /user:admin cmd", True),
        ("command", "cat .env", True),
        ("write", "Writing ../secrets.txt", True),
        ("write", "Writing .env", True),
        ("write", "Writing /etc/hosts", True),
        ("write", "Writing C:/Windows/x.txt", True),
        ("command", "ls ..", True),
        ("question", "Which database?", True),
        ("", "something odd", True),
    ]

    def test_table(self):
        for kind, summary, ask in self.ROWS:
            got = serve_auto.review_rules(kind, summary, ROOT_DIR)
            self.assertEqual(bool(got), ask, f"{kind}: {summary} -> {got!r}")

    def test_parse_approval(self):
        self.assertEqual(serve_auto.parse_approval("? command: pytest -q  [y]es / [n]o"), ("command", "pytest -q"))
        self.assertEqual(serve_auto.parse_approval("? write: Writing a.py  [y]es / [n]o / [a]lways this session"), ("write", "Writing a.py"))
        self.assertEqual(serve_auto.parse_approval("? Which database?")[0], "")

    def test_decision(self):
        d = serve_auto.parse_decision
        self.assertEqual(d("APPROVE: runs the unit tests only"), ("APPROVE", "runs the unit tests only"))
        self.assertEqual(d("\nask - it edits the lockfile"), ("ASK", "it edits the lockfile"))
        self.assertEqual(d("Sure, go ahead")[0], "ASK")
        self.assertEqual(d("")[0], "ASK")
        self.assertEqual(d("APPROVE")[0], "APPROVE")
        self.assertNotIn("sk-ant", d("ASK key " + "sk-ant-" + "A1b2C3d4E5f6G7h8I9j0")[1])
        self.assertLessEqual(len(d("APPROVE " + "x" * 500)[1]), serve_auto.REASON_MAX)

    def test_targets(self):
        ok = serve_auto.validate_targets([{"backend": "claude"}, {"backend": "codex", "model": " gpt-x "}])
        self.assertEqual(ok, [{"backend": "claude", "model": ""}, {"backend": "codex", "model": "gpt-x"}])
        for bad in (None, [], [{"backend": "claude"}], [{"backend": "claude"}] * 4, [{"backend": "claude"}, {"backend": "gemini"}],
                    [{"backend": "claude"}, {"backend": "codex", "model": 5}], [{"backend": "claude"}, "codex"]):
            with self.assertRaises(ValueError):
                serve_auto.validate_targets(bad)


class CompareTests(Base):
    def setUp(self):
        super().setUp()
        d = self.root / "fakes"
        d.mkdir()
        paths = {}
        for kind in ("claude", "codex", "kiro"):
            p = d / f"{kind}_fake.py"
            p.write_text(WRAP.format(kind=kind, fake=FAKE))
            paths[kind] = {"path": str(p)}
        config.config_path().write_text(json.dumps({"backends": paths}))
        self.n = 0

    def git_repo(self):
        proj = Path(self.project)
        (proj / "a.txt").write_text("a\n")
        for args in (["init", "-q"], ["add", "."], ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]):
            subprocess.run(["git", *args], cwd=proj, check=True, capture_output=True)

    def compare(self, targets, access="edit", text="Add a note file"):
        self.start()
        self.begin(backend="codex", access=access)
        rid = self.req("compare", text=text, targets=targets)
        return self.wait(lambda e: e.get("reply_to") == rid)

    def test_three_targets_run_in_their_own_worktrees(self):
        self.git_repo()
        r = self.compare([{"backend": "claude", "model": "opus-x"}, {"backend": "codex"}, {"backend": "kiro"}])
        self.assertTrue(r["ok"])
        d = self.done()
        self.assertEqual(d["status"], "done")
        plan = self.of("agents_plan")[0]
        self.assertTrue(plan["compare"])
        self.assertEqual([(a["agent_id"], a["backend"], a["model"], a["write"]) for a in plan["agents"]],
                         [("a1", "claude", "opus-x", True), ("a2", "codex", "", True), ("a3", "kiro", "", True)])
        self.assertTrue(all(a["task"] == "Add a note file" for a in plan["agents"]))  # the whole task, no sub-agent header
        starts = {e["agent_id"]: e["workdir"] for e in self.of("agent_start")}
        self.assertEqual(len(set(starts.values())), 3)
        self.assertTrue(all(w.startswith(str(config.config_dir())) for w in starts.values()))
        cd = self.of("compare_done")[0]["agents"]
        self.assertEqual([a["backend"] for a in cd], ["claude", "codex", "kiro"])
        for a in cd:
            self.assertEqual(a["status"], "done")
            self.assertEqual(a["changed_files"], [f"{a['backend']}.txt"])
            self.assertEqual(a["diffstat"], {"files": 1, "additions": 1, "deletions": 0})
            self.assertTrue(any(f"from {a['backend']}" in ln for ln in a["diff"]))
        self.assertEqual(cd[0]["model"], "opus-x")
        self.assertFalse((Path(self.project) / "claude.txt").exists())  # nothing touched the user's folder
        names = [e["event"] for e in self.out.events]
        self.assertLess(names.index("agents_done"), names.index("compare_done"))
        self.assertLess(names.index("compare_done"), names.index("done"))

    def test_one_failing_target_does_not_stop_the_others(self):
        self.git_repo()
        import os
        os.environ["FAKE_BOOM"] = "kiro"
        self.addCleanup(os.environ.pop, "FAKE_BOOM", None)
        self.compare([{"backend": "claude"}, {"backend": "kiro"}])
        self.done()
        by = {a["backend"]: a for a in self.of("compare_done")[0]["agents"]}
        self.assertEqual(by["claude"]["changed_files"], ["claude.txt"])
        self.assertEqual(by["kiro"]["changed_files"], [])
        self.assertEqual(by["kiro"]["diffstat"]["files"], 0)

    def test_read_session_compares_read_only(self):
        self.git_repo()
        self.compare([{"backend": "claude"}, {"backend": "codex"}], access="read")
        self.done()
        for a in self.of("compare_done")[0]["agents"]:
            self.assertIn("read-only", a["detail"])
            self.assertEqual(a["changed_files"], [])

    def test_bad_requests(self):
        self.start()
        rid = self.req("compare", text="x", targets=[{"backend": "claude"}, {"backend": "codex"}])
        self.assertEqual(self.wait(lambda e: e.get("reply_to") == rid)["event"], "error")  # no session yet
        self.begin(backend="codex")
        for kw in ({"text": "", "targets": [{"backend": "claude"}, {"backend": "codex"}]}, {"text": "x", "targets": [{"backend": "claude"}]},
                   {"text": "x", "targets": [{"backend": "claude"}, {"backend": "yolo"}]}, {"text": "x"}):
            rid = self.req("compare", **kw)
            self.assertEqual(self.wait(lambda e, rid=rid: e.get("reply_to") == rid)["event"], "error", kw)

    def test_cancel_stops_every_run(self):
        self.git_repo()
        import os
        os.environ["FAKE_MODE"] = "sleep"
        self.compare([{"backend": "claude"}, {"backend": "codex"}])
        self.wait(lambda e: e["event"] == "agent_start" and e["agent_id"] == "a2")
        rid = self.req("cancel")
        self.wait(lambda e: e.get("reply_to") == rid)
        d = self.done()
        self.assertEqual(d["status"], "interrupted")
        self.assertEqual({a["status"] for a in self.of("compare_done")[0]["agents"]}, {"interrupted"})


class AutoReviewTests(Base):
    def setUp(self):
        super().setUp()
        self.n = 0
        self.asked = []

    def run_one(self, command, reply, enable=True):
        self.start(Scripted([tool("run_command", {"command": command}), say("finished")]))
        self.server.reviewer = lambda rt, prompt: (self.asked.append(prompt), reply)[1]
        self.begin(backend="api", access="edit")
        if enable is not None:
            rid = self.req("set_auto_review", enabled=enable)
            self.assertTrue(self.wait(lambda e: e.get("reply_to") == rid)["ok"])
        self.send("do it")

    def test_off_by_default_leaves_it_to_the_user(self):
        self.run_one("python -c pass", "APPROVE fine", enable=None)
        ap = self.wait(lambda e: e["event"] == "approval_request")
        self.assertFalse(self.of("auto_review"))
        self.assertEqual(self.asked, [])
        rid = self.req("approve", approval_id=ap["approval_id"], answer="y")
        self.wait(lambda e: e.get("reply_to") == rid)
        self.assertEqual(self.done()["status"], "done")

    def test_approve_answers_once_without_the_user(self):
        self.run_one("python -c pass", "APPROVE: runs a no-op script")
        self.assertEqual(self.done()["status"], "done")
        ar = self.of("auto_review")
        self.assertEqual(len(ar), 1)
        self.assertEqual((ar[0]["decision"], ar[0]["reason"]), ("APPROVE", "runs a no-op script"))
        self.assertEqual(ar[0]["approval_id"], self.of("approval_request")[0]["approval_id"])
        self.assertIn("python -c pass", self.asked[0])

    def test_ask_waits_for_the_user(self):
        self.run_one("python -c pass", "ASK it runs an unknown script")
        ar = self.wait(lambda e: e["event"] == "auto_review")
        self.assertEqual((ar["decision"], ar["reason"]), ("ASK", "it runs an unknown script"))
        self.assertFalse(self.of("done"))
        rid = self.req("approve", approval_id=ar["approval_id"], answer="n")
        self.wait(lambda e: e.get("reply_to") == rid)
        self.done()

    def test_rule_asks_without_calling_the_reviewer(self):
        self.run_one("git push origin main", "APPROVE ok")
        ar = self.wait(lambda e: e["event"] == "auto_review")
        self.assertEqual(ar["decision"], "ASK")
        self.assertIn("git", ar["reason"])
        self.assertEqual(self.asked, [])
        rid = self.req("approve", approval_id=ar["approval_id"], answer="n")
        self.wait(lambda e: e.get("reply_to") == rid)
        self.done()

    def test_reviewer_failure_asks(self):
        self.start(Scripted([tool("run_command", {"command": "python -c pass"}), say("finished")]))

        def boom(rt, prompt):
            raise RuntimeError("down")

        self.server.reviewer = boom
        self.begin(backend="api", access="edit")
        self.req("set_auto_review", enabled=True)
        self.send("do it")
        ar = self.wait(lambda e: e["event"] == "auto_review")
        self.assertEqual(ar["decision"], "ASK")
        rid = self.req("approve", approval_id=ar["approval_id"], answer="n")
        self.wait(lambda e: e.get("reply_to") == rid)
        self.done()

    def test_setting_needs_a_boolean(self):
        self.start()
        for bad in ("yes", 1, None):
            rid = self.req("set_auto_review", enabled=bad)
            self.assertEqual(self.wait(lambda e, rid=rid: e.get("reply_to") == rid)["event"], "error")


if __name__ == "__main__":
    unittest.main()
