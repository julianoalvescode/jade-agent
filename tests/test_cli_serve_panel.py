"""Tests for cli/jade_cli/serve_panel.py: the read-only `changes` and `ls` requests of the desktop side panel."""
import io
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "cli"))

from jade_cli import serve, serve_panel  # noqa: E402

HAVE_GIT = shutil.which("git") is not None


def git(root, *args):
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=root, check=True, capture_output=True)


class ParseTests(unittest.TestCase):
    def test_status_letters_and_rename(self):
        text = " M a.py\0A  b.py\0?? c.txt\0R  new.py\0old.py\0 D gone.py\0UU both.py\0"
        got = {f["path"]: f for f in serve_panel.parse_status(text)}
        self.assertEqual(got["a.py"]["letter"], "M")
        self.assertEqual(got["b.py"]["letter"], "A")
        self.assertEqual(got["c.txt"]["letter"], "?")
        self.assertEqual(got["new.py"]["letter"], "R")
        self.assertEqual(got["new.py"]["old"], "old.py")
        self.assertEqual(got["gone.py"]["letter"], "D")
        self.assertEqual(got["both.py"]["letter"], "U")
        self.assertNotIn("old.py", got)

    def test_numstat(self):
        got = serve_panel.parse_numstat("3\t1\ta.py\n-\t-\timg.png\nbad line\n")
        self.assertEqual(got, {"a.py": (3, 1), "img.png": (None, None)})


class ServerCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
        self.out = io.StringIO()
        self.srv = serve.Server(io.StringIO(), self.out)

    def tearDown(self):
        self.tmp.cleanup()

    def ask(self, **req):
        self.out.seek(0)
        self.out.truncate()
        self.srv.handle({"id": 1, **req})
        return [json.loads(x) for x in self.out.getvalue().splitlines()][-1]

    def open_session(self, root=None):
        self.srv.rt = SimpleNamespace(root=root or self.root, agent=object())


class NoSessionTests(ServerCase):
    def test_needs_session(self):
        for t in ("changes", "ls"):
            r = self.ask(type=t)
            self.assertEqual(r["event"], "error")
            self.assertIn("no session", r["message"])


class RootTests(ServerCase):
    def test_other_root_is_refused(self):
        self.open_session()
        other = tempfile.mkdtemp()
        try:
            for t in ("changes", "ls"):
                r = self.ask(type=t, root=other)
                self.assertEqual(r["event"], "error")
                self.assertIn("session root", r["message"])
        finally:
            shutil.rmtree(other, ignore_errors=True)

    def test_same_root_is_accepted(self):
        self.open_session()
        self.assertTrue(self.ask(type="ls", root=str(self.root))["ok"])

    def test_bad_arguments(self):
        self.open_session()
        self.assertEqual(self.ask(type="ls", depth=3)["event"], "error")
        self.assertEqual(self.ask(type="changes", file=5)["event"], "error")


class ContextTests(ServerCase):
    def test_reports_backend_session_id(self):
        self.srv.rt = SimpleNamespace(root=self.root, agent=object(), backend_name="codex", mem_status="on",
                                      bridge=SimpleNamespace(session_id="abc-123"))
        r = self.ask(type="context")
        self.assertEqual((r["session_id"], r["backend"], r["memory"]), ("abc-123", "codex", "on"))

    def test_without_bridge(self):
        self.open_session()
        self.assertEqual(self.ask(type="context")["session_id"], "")


class LsTests(ServerCase):
    def test_lists_and_ignores(self):
        for d in ("src", "node_modules", ".git", "docs"):
            (self.root / d).mkdir()
        (self.root / "src" / "a.py").write_text("x")
        (self.root / "node_modules" / "z.js").write_text("x")
        (self.root / "README.md").write_text("x")
        self.open_session()
        one = self.ask(type="ls")
        self.assertEqual([e["name"] for e in one["entries"]], ["docs", "src", "README.md"])
        two = self.ask(type="ls", depth=2)
        self.assertIn("src/a.py", [e["path"] for e in two["entries"]])
        self.assertNotIn("node_modules/z.js", [e["path"] for e in two["entries"]])

    def test_caps_entries(self):
        for i in range(serve_panel.MAX_ENTRIES + 20):
            (self.root / f"f{i:04}.txt").write_text("")
        r = serve_panel.listing(self.root)
        self.assertEqual(len(r["entries"]), serve_panel.MAX_ENTRIES)
        self.assertTrue(r["truncated"])


@unittest.skipUnless(HAVE_GIT, "git is not installed")
class ChangesTests(ServerCase):
    def init_repo(self):
        git(self.root, "init", "-q")
        (self.root / "a.txt").write_text("one\ntwo\n")
        (self.root / "b.txt").write_text("keep\n")
        git(self.root, "add", ".")
        git(self.root, "commit", "-q", "-m", "init")

    def test_not_a_repo(self):
        self.open_session()
        r = self.ask(type="changes")
        self.assertFalse(r["git"])
        self.assertEqual(r["files"], [])

    def test_counts_and_diff(self):
        self.init_repo()
        (self.root / "a.txt").write_text("one\nTWO\nthree\n")
        (self.root / "new.txt").write_text("fresh\n")
        (self.root / "b.txt").unlink()
        self.open_session()
        r = self.ask(type="changes")
        files = {f["path"]: f for f in r["files"]}
        self.assertEqual(files["a.txt"]["letter"], "M")
        self.assertEqual((files["a.txt"]["added"], files["a.txt"]["deleted"]), (2, 1))
        self.assertEqual(files["b.txt"]["letter"], "D")
        self.assertEqual(files["new.txt"]["letter"], "?")
        d = self.ask(type="changes", file="a.txt")
        self.assertTrue(any(ln == "+TWO" for ln in d["diff"]))
        n = self.ask(type="changes", file="new.txt")
        self.assertIn("+fresh", n["diff"])

    def test_file_must_be_listed(self):
        self.init_repo()
        self.open_session()
        r = self.ask(type="changes", file="a.txt")
        self.assertEqual(r["event"], "error")
        secret = self.root.parent / "outside.txt"
        r = self.ask(type="changes", file=str(secret))
        self.assertEqual(r["event"], "error")

    def test_git_runs_without_shell(self):
        seen = {}
        real = subprocess.run

        def spy(cmd, **kw):
            seen.setdefault("cmds", []).append((cmd, kw))
            return real(cmd, **kw)

        subprocess.run = spy
        try:
            self.init_repo()
            serve_panel.changes(self.root)
        finally:
            subprocess.run = real
        calls = [c for c in seen["cmds"] if c[0][0] == "git" and "status" in c[0]]
        self.assertTrue(calls)
        for cmd, kw in calls:
            self.assertIsInstance(cmd, list)
            self.assertFalse(kw.get("shell"))
            self.assertEqual(kw["timeout"], serve_panel.GIT_TIMEOUT)


if __name__ == "__main__":
    unittest.main()
