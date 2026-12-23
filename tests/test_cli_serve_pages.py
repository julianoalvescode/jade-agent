"""Tests for the desktop Memory and Skills page requests (cli/jade_cli/serve_pages.py). Real memory.py on a temp database."""
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))

from jade_cli import serve, serve_pages  # noqa: E402
from jade_cli.memory_bridge import Memory  # noqa: E402


class Out:
    def __init__(self):
        self.lines = []

    def write(self, s):
        self.lines += [json.loads(x) for x in s.splitlines() if x.strip()]

    def flush(self):
        pass


class PagesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)
        self.old = os.environ.get("JADE_MEMORY_DB")
        os.environ["JADE_MEMORY_DB"] = str(self.root / "mem.db")
        self.addCleanup(self._restore)
        skill = self.root / ".claude" / "skills" / "demo-skill"
        skill.mkdir(parents=True)
        (skill / "SKILL.md").write_text("---\nname: demo-skill\ndescription: Demo for tests. Use when testing.\n---\n# Demo\n\nBody text.\n", encoding="utf-8")
        mem = Memory(self.root)
        self.assertEqual(mem.call("add", "lesson", "Always run the tests", "--body", "Because they catch bugs", "--source", "test")[0], 0)
        self.assertEqual(mem.call("add", "decision", "Use SQLite", "--body", "Stdlib only", "--source", "test")[0], 0)
        self.srv = serve.Server(io.StringIO(), Out())

    def _restore(self):
        if self.old is None:
            os.environ.pop("JADE_MEMORY_DB", None)
        else:
            os.environ["JADE_MEMORY_DB"] = self.old

    def ask(self, type_, **kw):
        self.srv.out.lines.clear()
        self.srv.handle({"type": type_, "id": 7, "root": str(self.root), **kw})
        return self.srv.out.lines[-1]

    def test_memory_list_and_kind_filter(self):
        r = self.ask("memory_list")
        self.assertTrue(r["ok"])
        self.assertEqual({e["title"] for e in r["entries"]}, {"Always run the tests", "Use SQLite"})
        self.assertEqual(set(r["entries"][0]), {"id", "kind", "title", "body", "source", "scope", "status", "created_at", "updated_at"})
        only = self.ask("memory_list", kind="lesson")
        self.assertEqual([e["kind"] for e in only["entries"]], ["lesson"])

    def test_memory_search(self):
        r = self.ask("memory_search", query="sqlite")
        self.assertEqual([e["title"] for e in r["entries"]], ["Use SQLite"])
        self.assertEqual(self.ask("memory_search", query="zzzzqq")["entries"], [])

    def test_memory_rejects_bad_input(self):
        for kw in ({"query": ""}, {"query": 5}, {"query": "x" * 400}, {"query": "a", "kind": "nope"}):
            r = self.ask("memory_search", **kw)
            self.assertEqual(r["event"], "error", kw)
        self.assertEqual(self.ask("memory_list", kind="--all")["event"], "error")
        self.assertEqual(self.ask("memory_list", root=5)["event"], "error")

    def test_query_that_looks_like_a_flag_is_data(self):
        r = self.ask("memory_search", query="--kind")
        self.assertEqual(r["event"], "reply")
        self.assertEqual(r["entries"], [])

    def test_skills_list_and_read(self):
        r = self.ask("skills_list")
        mine = [s for s in r["skills"] if s["name"] == "demo-skill"]
        self.assertEqual(len(mine), 1)
        self.assertEqual(mine[0]["source"], "project")
        self.assertIn("Use when testing", mine[0]["description"])
        self.assertLessEqual({s["source"] for s in r["skills"]}, {"project", "user", "bundled"})
        self.assertGreater(len(r["skills"]), 1)
        body = self.ask("skill_read", name="demo-skill")
        self.assertIn("# Demo", body["body"])
        self.assertNotIn("description:", body["body"])

    def test_skill_read_blocks_traversal(self):
        for name in ("../x", "demo-skill/../..", "", "A B", 5, None):
            self.assertEqual(self.ask("skill_read", name=name)["event"], "error", name)
        self.assertEqual(self.ask("skill_read", name="no-such-skill")["event"], "error")

    def test_helpers(self):
        self.assertEqual(len(serve_pages._text("x" * 10, 5)), 8)
        self.assertEqual(serve_pages.shape_entry({"id": 1, "extra": "no"})["id"], 1)
        self.assertNotIn("extra", serve_pages.shape_entry({"id": 1, "extra": "no"}))


if __name__ == "__main__":
    unittest.main()
