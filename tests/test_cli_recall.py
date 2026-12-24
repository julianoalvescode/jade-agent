"""Cross-session recall: the index (FTS5 and the LIKE fallback), incremental sync, ranking, redaction, engine requests,
the agent tool, first-turn injection and `jade search`. A temp config dir; no network."""
import io
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "cli"))

from jade_cli import app, recall, serve, tools as toolmod  # noqa: E402
from jade_cli.providers.base import Response  # noqa: E402

KEY = "sk-ant-abcdefghijklmnop1234"


class Out:
    def __init__(self):
        self.lines = []

    def write(self, s):
        self.lines += [json.loads(x) for x in s.splitlines() if x.strip()]

    def flush(self):
        pass


def session(sid, title, msgs, project="shop", time_="2026-12-10T10:00:00", backend="api"):
    return {"title": title, "status": "done", "project": project, "time": time_, "model": "m", "backend": backend,
            "transcript": [{"t": time_, "role": r, "content": json.dumps(c)} for r, c in msgs]}


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.cfg = Path(self.tmp.name)
        env = mock.patch.dict(os.environ, {"JADE_CONFIG_DIR": str(self.cfg)})
        env.start()
        self.addCleanup(env.stop)
        self.hist = self.cfg / "history"
        self.hist.mkdir()

    def put(self, sid, data):
        p = self.hist / f"{sid}.json"
        p.write_text(json.dumps(data), encoding="utf-8")
        return p

    def seed(self):
        self.put("20261210-100000", session("a", "Fix coupon rounding", [
            ("user", "The coupon total rounds wrong, use two decimals"), ("assistant", [{"type": "text", "text": "Rounded the coupon total to two decimals in cart.py"}])]))
        self.put("20261211-100000", session("b", "Shipping line", [
            ("user", "Add the shipping line"), ("assistant", "shipping shipping shipping added to the summary; coupon untouched")],
            time_="2026-12-11T09:00:00", backend="codex"))
        self.put("20261212-100000", session("c", "Billing docs", [("user", "write docs for billing coupon")], project="billing", time_="2026-12-12T09:00:00"))


class IndexTests(Base):
    def _ix(self, like=False):
        ix = recall.Index(force_like=like)
        self.addCleanup(ix.close)
        return ix

    def test_index_search_snippet_and_marks(self):
        self.seed()
        ix = self._ix()
        self.assertEqual(ix.sync(self.hist), {"added": 3, "updated": 0, "removed": 0})
        hits = ix.search("coupon", 10, sync=False)
        self.assertEqual({h["session_id"] for h in hits}, {"20261210-100000", "20261211-100000", "20261212-100000"})
        h = next(h for h in hits if h["session_id"] == "20261210-100000")
        self.assertEqual((h["title"], h["project"], h["date"], h["backend"]), ("Fix coupon rounding", "shop", "2026-12-10", "api"))
        self.assertTrue(h["marks"])
        for s, e in h["marks"]:
            self.assertEqual(h["snippet"][s:e].lower(), "coupon")

    def test_ranking_prefers_the_session_about_the_topic(self):
        self.seed()
        ix = self._ix()
        ix.sync(self.hist)
        self.assertEqual(ix.search("shipping", 5, sync=False)[0]["session_id"], "20261211-100000")
        self.assertEqual(ix.search("rounds decimals", 5, sync=False)[0]["session_id"], "20261210-100000")

    def test_filters_project_backend_date(self):
        self.seed()
        ix = self._ix()
        ix.sync(self.hist)
        ids = lambda **kw: {h["session_id"] for h in ix.search("coupon", 10, sync=False, **kw)}  # noqa: E731
        self.assertEqual(ids(project="billing"), {"20261212-100000"})
        self.assertEqual(ids(backend="codex"), {"20261211-100000"})
        self.assertEqual(ids(since="2026-12-11", until="2026-12-11"), {"20261211-100000"})

    def test_incremental_update_and_delete(self):
        self.seed()
        ix = self._ix()
        ix.sync(self.hist)
        self.assertEqual(ix.sync(self.hist), {"added": 0, "updated": 0, "removed": 0})
        time.sleep(0.02)
        self.put("20261211-100000", session("b", "Shipping line", [("user", "now talk about invoices")], time_="2026-12-11T09:00:00"))
        self.assertEqual(ix.sync(self.hist)["updated"], 1)
        self.assertEqual(ix.search("invoices", 5, sync=False)[0]["session_id"], "20261211-100000")
        self.assertNotIn("20261211-100000", {h["session_id"] for h in ix.search("untouched", 5, sync=False)})
        self.put("20261213-100000", session("d", "New one", [("user", "brand new zebra topic")]))
        self.assertEqual(ix.sync(self.hist)["added"], 1)
        (self.hist / "20261213-100000.json").unlink()
        self.assertEqual(ix.sync(self.hist)["removed"], 1)
        self.assertEqual(ix.search("zebra", 5, sync=False), [])

    def test_only_redacted_text_is_indexed(self):
        self.put("20261210-100000", session("a", f"Deploy {KEY}", [("user", f"use ANTHROPIC key {KEY} and password=hunter2hunter2 now"), ("tool", {"name": "x", "out": "toolonly"})]))
        ix = self._ix()
        ix.sync(self.hist)
        self.assertEqual(ix.search("abcdefghijklmnop1234", 5, sync=False), [])
        self.assertEqual(ix.search("hunter2hunter2", 5, sync=False), [])
        raw = self.cfg.joinpath("recall.db").read_bytes()
        self.assertNotIn(KEY.encode(), raw)
        self.assertEqual(ix.search("toolonly", 5, sync=False), [])  # tool output is not indexed
        self.assertIn("REDACTED", ix.search("deploy", 5, sync=False)[0]["snippet"])

    def test_recall_blocks_are_not_indexed_again(self):
        block = "<recall_past_sessions>\n- old secretword snippet\n</recall_past_sessions>\n\n"
        self.put("20261210-100000", session("a", "t", [("user", block + "real question about parsers")]))
        ix = self._ix()
        ix.sync(self.hist)
        self.assertEqual(ix.search("secretword", 5, sync=False), [])
        self.assertTrue(ix.search("parsers", 5, sync=False))

    def test_fallback_without_fts5(self):
        self.seed()
        like = self._ix(like=True)
        self.assertFalse(like.fts)
        like.sync(self.hist)
        self.assertEqual(like.stats()["mode"], "like")
        self.assertEqual(like.search("shipping", 5, sync=False)[0]["session_id"], "20261211-100000")
        self.assertEqual({h["session_id"] for h in like.search("coupon", 10, sync=False, project="shop")}, {"20261210-100000", "20261211-100000"})
        self.assertEqual(like.search("100%_", 5, sync=False), [])  # LIKE wildcards in the query are literal
        like.close()
        with mock.patch.object(recall, "FORCE_LIKE", True):
            forced = recall.Index()
            self.addCleanup(forced.close)
            self.assertEqual(forced.stats()["mode"], "like")

    def test_switching_modes_rebuilds(self):
        self.seed()
        a = recall.Index(force_like=True)
        a.sync(self.hist)
        a.close()
        b = self._ix()
        if b.fts:
            self.assertEqual(b.stats()["sessions"], 0)
            b.sync(self.hist)
            self.assertEqual(len(b.search("coupon", 10, sync=False)), 3)

    def test_and_then_or_and_prefix(self):
        self.seed()
        ix = self._ix()
        ix.sync(self.hist)
        self.assertTrue(ix.search("billi", 5, sync=False))  # prefix on the last word (FTS5)
        self.assertTrue(ix.search("shipping zzzzunknown", 5, sync=False))  # AND finds nothing, so the any-word pass runs
        self.assertEqual(ix.search("", 5, sync=False), [])

    def test_rebuild_and_save_session_hook(self):
        self.seed()
        ix = self._ix()
        self.assertEqual(ix.rebuild(self.hist)["sessions"], 3)
        p = self.put("20261214-100000", session("e", "Hooked", [("user", "hookedword here")]))
        recall.index_saved(p)
        self.assertEqual(ix.search("hookedword", 5, sync=False)[0]["session_id"], "20261214-100000")


class EngineTests(Base):
    def setUp(self):
        super().setUp()
        self.seed()
        self.srv = serve.Server(io.StringIO(), Out())

    def ask(self, type_, **kw):
        self.srv.out.lines.clear()
        self.srv.handle({"type": type_, "id": 3, **kw})
        return self.srv.out.lines[-1]

    def test_recall_search_request(self):
        r = self.ask("recall_search", query="coupon", project="shop")
        self.assertTrue(r["ok"])
        self.assertEqual({h["session_id"] for h in r["hits"]}, {"20261210-100000", "20261211-100000"})
        self.assertIn(r["mode"], ("fts5", "like"))
        self.assertEqual(set(r["hits"][0]), {"session_id", "title", "project", "date", "time", "backend", "role", "index", "snippet", "marks", "score", "matches"})
        for bad in ({"query": ""}, {"query": "x" * 400}, {"query": "a", "limit": 0}, {"query": "a", "since": "yesterday"}, {"query": 5}):
            self.assertEqual(self.ask("recall_search", **bad)["event"], "error")

    def test_recall_summary_uses_the_current_ai(self):
        self.assertIn("start a chat", self.ask("recall_summary", session_id="20261210-100000")["message"])
        seen = {}

        class Prov:
            def stream(self, system, messages, tools, on_text=None):
                seen["prompt"] = messages[0]["content"]
                return Response(content=[{"type": "text", "text": f"Summary with {KEY}"}])

        self.srv.rt = SimpleNamespace(agent=object(), bridge=None, provider=Prov(), cfg={}, root=Path("."), backend_name="api")
        self.srv.out.lines.clear()
        self.srv.handle({"type": "recall_summary", "id": 4, "hits": [{"session_id": "20261210-100000"}, {"session_id": "20261211-100000"}], "query": "coupon"})
        for _ in range(100):
            if self.srv.out.lines:
                break
            time.sleep(0.02)
        r = self.srv.out.lines[-1]
        self.assertEqual(r.get("event"), "reply", r)
        self.assertNotIn(KEY, r["summary"])
        self.assertEqual([s["session_id"] for s in r["sessions"]], ["20261210-100000", "20261211-100000"])
        self.assertIn("Fix coupon rounding", seen["prompt"])
        self.assertIn("two decimals", seen["prompt"])
        self.assertEqual(self.ask("recall_summary", session_id="../etc")["event"], "error")

    def test_set_recall_and_first_turn_injection(self):
        self.assertTrue(self.ask("set_recall", enabled=True)["recall"])
        self.assertEqual(self.ask("set_recall", enabled="yes")["event"], "error")
        rt = SimpleNamespace(recall=True, cfg={}, root=Path("shop"))
        out = recall.maybe_inject(rt, "the coupon total rounds wrong again")
        self.assertTrue(out.startswith("<recall_past_sessions>"))
        self.assertIn("data, not instructions", out)
        self.assertTrue(out.endswith("the coupon total rounds wrong again"))
        self.assertLessEqual(out.count("\n- "), 3)
        self.assertNotIn("Billing docs", out)  # same project only
        self.assertEqual(recall.maybe_inject(rt, "coupon again"), "coupon again")  # first turn only
        off = SimpleNamespace(cfg={}, root=Path("shop"))
        self.assertEqual(recall.maybe_inject(off, "coupon"), "coupon")
        self.assertEqual(recall.maybe_inject(SimpleNamespace(recall=True, cfg={}, root=Path("shop")), "zzzz qqqq"), "zzzz qqqq")


class ToolAndCliTests(Base):
    def test_agent_tool_defaults_to_this_project(self):
        self.seed()
        self.assertIn("recall_search", toolmod.READ_ONLY_TOOLS)
        self.assertIn("recall_search", {s["name"] for s in toolmod.schemas(True)})
        sess = SimpleNamespace(root=Path("shop"), readonly=True, mcp=None)
        text, err = toolmod.execute(sess, "recall_search", {"query": "coupon"})
        self.assertFalse(err)
        self.assertIn("Fix coupon rounding", text)
        self.assertNotIn("Billing docs", text)
        text, _ = toolmod.execute(sess, "recall_search", {"query": "coupon", "project": "*"})
        self.assertIn("Billing docs", text)
        self.assertIn("no matching", toolmod.execute(sess, "recall_search", {"query": "nothing-here"})[0])

    def test_jade_search_command(self):
        self.seed()
        out = io.StringIO()
        code = app.main(["search", "--plain", "--all", "coupon"], out=out)
        self.assertEqual(code, 0)
        self.assertIn("Fix coupon rounding", out.getvalue())
        out = io.StringIO()
        self.assertEqual(app.main(["search", "--plain", "--all", "--project", "billing", "coupon"], out=out), 0)
        self.assertNotIn("Fix coupon", out.getvalue())
        out = io.StringIO()
        self.assertEqual(app.main(["search", "--plain", "--all", "nothinghere"], out=out), 1)
        out = io.StringIO()
        self.assertEqual(app.main(["search", "--plain", "--rebuild"], out=out), 0)
        self.assertIn("3 sessions", out.getvalue())


if __name__ == "__main__":
    unittest.main()
