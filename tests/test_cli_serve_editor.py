"""Tests for cli/jade_cli/serve_editor.py: the editor's project search and the committed (HEAD) text of a file."""
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "cli"))

from jade_cli import serve, serve_editor  # noqa: E402

HAVE_GIT = shutil.which("git") is not None


def git(root, *args):
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=root, check=True, capture_output=True)


class Case(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
        self.out = io.StringIO()
        self.srv = serve.Server(io.StringIO(), self.out)
        self.srv.rt = SimpleNamespace(root=self.root, agent=object())

    def tearDown(self):
        self.tmp.cleanup()

    def put(self, rel, data):
        p = self.root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data if isinstance(data, bytes) else data.encode())
        return p

    def ask(self, **req):
        self.out.seek(0)
        self.out.truncate()
        self.srv.handle({"id": 1, **req})
        return [json.loads(x) for x in self.out.getvalue().splitlines()][-1]


class SearchTests(Case):
    def test_plain_text_is_literal_and_case_insensitive_by_default(self):
        self.put("a.py", "x = 1\nprint(a.b)\nPRINT(1)\n")
        r = self.ask(type="editor_search", query="print(")
        self.assertEqual(r["event"], "reply")
        self.assertEqual([(h["path"], h["line"], h["col"]) for h in r["hits"]], [("a.py", 2, 1), ("a.py", 3, 1)])
        r = self.ask(type="editor_search", query="print(", case=True)
        self.assertEqual(len(r["hits"]), 1)

    def test_regex_and_whole_word(self):
        self.put("a.txt", "cat concat\ndog\n")
        r = self.ask(type="editor_search", query=r"c.t", regex=True, word=True)
        self.assertEqual([h["col"] for h in r["hits"]], [1])
        self.assertEqual(self.ask(type="editor_search", query="(", regex=True)["event"], "error")

    def test_skips_junk_binary_big_and_symlinks(self):
        self.put("node_modules/x.js", "needle")
        self.put(".git/config", "needle")
        self.put("img.bin", b"needle\0\0\0")
        self.put("big.txt", "needle\n" + "x" * serve_editor.MAX_FILE_BYTES)
        self.put("ok/src.js", "needle")
        outside = Path(tempfile.mkdtemp())
        try:
            (outside / "s.txt").write_text("needle")
            try:
                os.symlink(outside, self.root / "link", target_is_directory=True)
            except (OSError, NotImplementedError):
                pass
            r = self.ask(type="editor_search", query="needle")
        finally:
            shutil.rmtree(outside, ignore_errors=True)
        self.assertEqual([h["path"] for h in r["hits"]], ["ok/src.js"])

    def test_limit_include_and_bad_input(self):
        for i in range(5):
            self.put(f"f{i}.py", "needle\nneedle\n")
        self.put("n.md", "needle")
        r = self.ask(type="editor_search", query="needle", limit=3)
        self.assertEqual(len(r["hits"]), 3)
        self.assertTrue(r["truncated"])
        r = self.ask(type="editor_search", query="needle", include="*.md")
        self.assertEqual([h["path"] for h in r["hits"]], ["n.md"])
        self.assertEqual(self.ask(type="editor_search", query="")["event"], "error")
        self.assertEqual(self.ask(type="editor_search", query="a" * 201)["event"], "error")

    def test_long_lines_are_skipped_and_snippets_cut(self):
        self.put("a.txt", "needle " + "x" * 3000 + "\n" + "needle " + "y" * 400 + "\n")
        r = self.ask(type="editor_search", query="needle")
        self.assertEqual([h["line"] for h in r["hits"]], [2])
        self.assertEqual(len(r["hits"][0]["text"]), serve_editor.SNIPPET)

    def test_other_root_is_refused(self):
        r = self.ask(type="editor_search", query="a", root=str(self.root.parent))
        self.assertEqual(r["event"], "error")

    def test_needs_session(self):
        self.srv.rt = None
        self.assertIn("no session", self.ask(type="editor_search", query="a")["message"])


class CleanRelTests(unittest.TestCase):
    def test_refuses_escapes(self):
        for bad in ("../x", "a/../../x", "/etc/passwd", "C:\\x", "a\x00b", "", "x" * 1100):
            with self.assertRaises(ValueError, msg=repr(bad)):
                serve_editor.clean_rel(bad)
        self.assertEqual(serve_editor.clean_rel("a\\b.txt"), "a/b.txt")


@unittest.skipUnless(HAVE_GIT, "git is not installed")
class HeadTests(Case):
    def test_committed_text_and_missing_file(self):
        git(self.root, "init", "-q")
        self.put("a.txt", "one\ntwo\n")
        git(self.root, "add", ".")
        git(self.root, "commit", "-q", "-m", "init")
        self.put("a.txt", "changed\n")
        r = self.ask(type="editor_head", file="a.txt")
        self.assertTrue(r["exists"])
        self.assertEqual(r["content"], "one\ntwo\n")
        self.assertFalse(self.ask(type="editor_head", file="new.txt")["exists"])
        self.assertEqual(self.ask(type="editor_head", file="../a.txt")["event"], "error")

    def test_no_commit_yet(self):
        git(self.root, "init", "-q")
        self.put("a.txt", "x")
        self.assertFalse(self.ask(type="editor_head", file="a.txt")["exists"])


if __name__ == "__main__":
    unittest.main()
