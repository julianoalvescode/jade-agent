"""Tests for cli/jade_cli/serve_review.py: review comments, file accept/reject, sub-agent merge/discard and the board. Temp git repos."""
import io
import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "cli"))

from jade_cli import agents as agentmod, serve, serve_review  # noqa: E402

HAVE_GIT = shutil.which("git") is not None
KEY = "abcd1234"


def git(root, *args):
    return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=root, check=True, capture_output=True, text=True).stdout


class FormatTests(unittest.TestCase):
    def test_formats_one_message(self):
        text = serve_review.format_comments([{"file": "src/a.py", "line": 3, "text": "rename this"}, {"file": "b.js", "line": 10, "text": "why?\nsecond line"}])
        self.assertEqual(text, "Review comments:\nsrc/a.py:3: rename this\nb.js:10: why?\n  second line")

    def test_rejects_bad_comments(self):
        ok = {"file": "a.py", "line": 1, "text": "x"}
        for bad in (None, [], "x", [1], [{**ok, "file": ""}], [{**ok, "file": "a\nb"}], [{**ok, "line": 0}], [{**ok, "line": True}], [{**ok, "line": "3"}],
                    [{**ok, "text": "  "}], [{**ok, "text": "x" * 2001}], [ok] * 51):
            with self.assertRaises(ValueError, msg=repr(bad)[:40]):
                serve_review.format_comments(bad)


@unittest.skipUnless(HAVE_GIT, "git is required")
class ServerCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name).resolve()
        self.cfg, self.root = base / "cfg", base / "proj"
        self.cfg.mkdir()
        self.root.mkdir()
        self.old = os.environ.get("JADE_CONFIG_DIR")
        os.environ["JADE_CONFIG_DIR"] = str(self.cfg)
        self.addCleanup(self._restore)
        git(self.root, "init", "-q")
        (self.root / "a.txt").write_text("one\ntwo\nthree\n")
        (self.root / "b.txt").write_text("keep\n")
        git(self.root, "add", ".")
        git(self.root, "commit", "-q", "-m", "init")
        self.out = io.StringIO()
        self.srv = serve.Server(io.StringIO(), self.out)
        self.srv.rt = SimpleNamespace(root=self.root, agent=object(), agents_key=KEY)

    def _restore(self):
        if self.old is None:
            os.environ.pop("JADE_CONFIG_DIR", None)
        else:
            os.environ["JADE_CONFIG_DIR"] = self.old
        self.tmp.cleanup()

    def ask(self, **req):
        """Returns (reply or error, all events of this request)."""
        self.out.seek(0)
        self.out.truncate()
        self.srv.handle({"id": 1, **req})
        events = [json.loads(x) for x in self.out.getvalue().splitlines()]
        final = next((e for e in events if e.get("reply_to") == 1), None)
        return final, events

    def staged(self):
        return git(self.root, "diff", "--cached", "--name-only").split()


class FileTests(ServerCase):
    def test_accept_stages_modified_untracked_and_deleted(self):
        (self.root / "a.txt").write_text("one\n2\nthree\n")
        (self.root / "new.txt").write_text("hi\n")
        (self.root / "b.txt").unlink()
        for f in ("a.txt", "new.txt", "b.txt"):
            r, ev = self.ask(type="file_accept", file=f)
            self.assertTrue(r["ok"], r)
            self.assertIn({"event": "file_review", "file": f, "state": "accepted"}, ev)
        self.assertEqual(sorted(self.staged()), ["a.txt", "b.txt", "new.txt"])

    def test_accept_only_listed_files_inside_the_session(self):
        for f in ("b.txt", "../outside.txt", "nope.txt", "", None, 5):
            r, _ = self.ask(type="file_accept", file=f)
            self.assertEqual(r["event"], "error", f)
        self.assertEqual(self.staged(), [])

    def test_accept_needs_a_session_and_stays_inside_root(self):
        sub = self.root / "sub"
        sub.mkdir()
        (sub / "c.txt").write_text("c\n")
        (self.root / "a.txt").write_text("changed\n")
        self.srv.rt = SimpleNamespace(root=sub, agent=object())
        r, _ = self.ask(type="file_accept", file="a.txt")  # changed, but outside the session root
        self.assertIn("outside the project", r["message"])
        r, _ = self.ask(type="file_accept", file="sub/c.txt")
        self.assertTrue(r["ok"])
        self.srv.rt = None
        r, _ = self.ask(type="file_accept", file="a.txt")
        self.assertIn("no session", r["message"])

    def test_reject_restores_modified_and_staged_files(self):
        (self.root / "a.txt").write_text("changed\n")
        git(self.root, "add", "a.txt")
        (self.root / "a.txt").write_text("changed again\n")
        r, ev = self.ask(type="file_reject", file="a.txt")
        self.assertTrue(r["ok"], r)
        self.assertIn({"event": "file_review", "file": "a.txt", "state": "rejected"}, ev)
        self.assertEqual((self.root / "a.txt").read_text(), "one\ntwo\nthree\n")
        self.assertEqual(git(self.root, "status", "--porcelain"), "")

    def test_reject_restores_a_deleted_file(self):
        (self.root / "b.txt").unlink()
        self.assertTrue(self.ask(type="file_reject", file="b.txt")[0]["ok"])
        self.assertEqual((self.root / "b.txt").read_text(), "keep\n")

    def test_reject_deletes_untracked_and_unstages_new_files(self):
        (self.root / "new.txt").write_text("x\n")
        r, _ = self.ask(type="file_reject", file="new.txt")
        self.assertTrue(r["deleted"])
        self.assertFalse((self.root / "new.txt").exists())
        (self.root / "added.txt").write_text("y\n")
        git(self.root, "add", "added.txt")
        r, _ = self.ask(type="file_reject", file="added.txt")
        self.assertTrue(r["ok"])
        self.assertFalse((self.root / "added.txt").exists())
        self.assertEqual(git(self.root, "status", "--porcelain"), "")

    def test_reject_refuses_unlisted_files_and_busy_runs(self):
        (self.root / "keep.txt").write_text("k\n")
        r, _ = self.ask(type="file_reject", file="b.txt")  # unchanged
        self.assertEqual(r["event"], "error")
        r, _ = self.ask(type="file_reject", file="../x")
        self.assertEqual(r["event"], "error")
        self.srv.running = True
        r, _ = self.ask(type="file_reject", file="keep.txt")
        self.assertIn("running", r["message"])
        self.assertTrue((self.root / "keep.txt").exists())


class AgentTests(ServerCase):
    def make_agent(self, aid="a1", write=True):
        dest = self.cfg / "worktrees" / KEY / aid
        wd, err = agentmod.make_worktree(self.root, dest)
        self.assertEqual(err, "")
        self.srv.emit({"event": "agents_plan", "agents": [{"agent_id": aid, "label": "Fix", "task": "t", "write": write}]})
        self.srv.emit({"event": "agent_start", "agent_id": aid, "label": "Fix", "workdir": str(wd)})
        return wd

    def finish(self, aid="a1", files=("a.txt",)):
        self.srv.emit({"event": "agent_done", "agent_id": aid, "status": "done", "text": "", "detail": "", "elapsed_ms": 1, "changed_files": list(files)})

    def test_merge_applies_edits_new_and_binary_files(self):
        wd = self.make_agent()
        (wd / "a.txt").write_text("one\n2\nthree\n")
        (wd / "new.txt").write_text("fresh\n")
        (wd / "bin.dat").write_bytes(bytes(range(256)))
        self.finish(files=("a.txt", "new.txt", "bin.dat"))
        r, ev = self.ask(type="agent_merge", agent_id="a1")
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["state"], "merged")
        self.assertEqual(sorted(r["files"]), ["a.txt", "bin.dat", "new.txt"])
        self.assertTrue(any(e["event"] == "agent_review" and e["state"] == "merged" for e in ev))
        self.assertEqual((self.root / "a.txt").read_text(), "one\n2\nthree\n")
        self.assertEqual((self.root / "new.txt").read_text(), "fresh\n")
        self.assertEqual((self.root / "bin.dat").read_bytes(), bytes(range(256)))
        r, _ = self.ask(type="agent_merge", agent_id="a1")
        self.assertIn("already merged", r["message"])

    def test_merge_conflict_leaves_the_project_unchanged(self):
        wd = self.make_agent()
        (wd / "a.txt").write_text("one\nagent\nthree\n")
        (wd / "new.txt").write_text("fresh\n")
        self.finish(files=("a.txt", "new.txt"))
        (self.root / "a.txt").write_text("one\nuser\nthree\n")
        git(self.root, "commit", "-q", "-am", "user edit")
        before = git(self.root, "status", "--porcelain")
        r, ev = self.ask(type="agent_merge", agent_id="a1")
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["state"], "conflict")
        self.assertIn("a.txt", r["files"])
        self.assertTrue(any(e["event"] == "agent_review" and e["state"] == "conflict" for e in ev))
        self.assertEqual((self.root / "a.txt").read_text(), "one\nuser\nthree\n")
        self.assertFalse((self.root / "new.txt").exists())
        self.assertEqual(git(self.root, "status", "--porcelain"), before)

    def test_merge_with_no_changes_and_while_running(self):
        self.make_agent()
        r, _ = self.ask(type="agent_merge", agent_id="a1")  # still running
        self.assertIn("still running", r["message"])
        self.finish(files=())
        r, _ = self.ask(type="agent_merge", agent_id="a1")
        self.assertEqual((r["state"], r["files"]), ("merged", []))

    def test_discard_removes_only_that_worktree(self):
        w1, w2 = self.make_agent("a1"), self.make_agent("a2")
        r, _ = self.ask(type="agent_discard", agent_id="a1")
        self.assertIn("still running", r["message"])
        self.finish("a1", ())
        r, ev = self.ask(type="agent_discard", agent_id="a1")
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["state"], "discarded")
        self.assertTrue(any(e["event"] == "agent_review" and e["state"] == "discarded" for e in ev))
        self.assertFalse(w1.exists())
        self.assertTrue(w2.exists())
        self.assertNotIn(str(w1), git(self.root, "worktree", "list"))

    def test_ids_and_paths_are_validated(self):
        outside = self.cfg / "other"
        outside.mkdir()
        for bad in ("../a1", "a1/../..", "a", "A1", "a1; rm", None, 5, "a99"):
            for t in ("agent_merge", "agent_discard"):
                r, _ = self.ask(type=t, agent_id=bad)
                self.assertEqual(r["event"], "error", (t, bad))
        self.srv.rt = SimpleNamespace(root=self.root, agent=object())  # no write agent ran
        r, _ = self.ask(type="agent_discard", agent_id="a1")
        self.assertIn("no write sub-agent", r["message"])
        self.srv.rt = SimpleNamespace(root=self.root, agent=object(), agents_key="../..")
        r, _ = self.ask(type="agent_discard", agent_id="a1")
        self.assertEqual(r["event"], "error")
        self.assertTrue(outside.exists())

    def test_symlinked_worktree_folder_is_refused(self):
        target = self.cfg / "elsewhere"
        target.mkdir()
        (self.cfg / "worktrees" / KEY).mkdir(parents=True)
        try:
            os.symlink(target, self.cfg / "worktrees" / KEY / "a1", target_is_directory=True)
        except OSError:
            self.skipTest("no symlink permission")
        r, _ = self.ask(type="agent_discard", agent_id="a1")
        self.assertEqual(r["event"], "error")
        self.assertTrue(target.exists())


class BoardAndCommentTests(ServerCase):
    def test_board_lists_history_agents_and_pending_approvals(self):
        hist = self.cfg / "history"
        hist.mkdir()
        (hist / "20260101-100000.json").write_text(json.dumps({"title": "Old chat", "status": "done", "project": "proj", "time": "2026-01-01T10:00:00"}))
        self.srv.emit({"event": "agents_plan", "agents": [{"agent_id": "a1", "label": "Fix", "task": "t", "write": True}]})
        self.srv.emit({"event": "agent_done", "agent_id": "a1", "status": "done", "changed_files": ["a.txt"]})
        self.srv.emit({"event": "agent_review", "agent_id": "a1", "state": "merged", "files": ["a.txt"], "detail": ""})
        self.srv.emit({"event": "approval_request", "approval_id": 7, "prompt": "Run tests?", "agent_id": "a1"})
        self.srv.emit({"event": "approval_request", "approval_id": 8, "prompt": "Old one"})
        self.srv.pending[7] = queue.Queue()
        r, _ = self.ask(type="board")
        self.assertTrue(r["ok"])
        self.assertEqual([s["title"] for s in r["sessions"]], ["Old chat"])
        self.assertEqual(r["agents"][0]["review"], "merged")
        self.assertEqual(r["agents"][0]["files"], ["a.txt"])
        self.assertEqual([a["approval_id"] for a in r["approvals"]], [7])  # 8 was already answered
        self.assertEqual(r["session"], {"project": "proj"})
        self.assertFalse(r["running"])

    def test_review_comment_send_goes_through_the_normal_send(self):
        seen = []
        self.srv.do_send = lambda rid, req: seen.append(req) or self.srv.reply(rid)
        r, _ = self.ask(type="review_comment_send", comments=[{"file": "a.txt", "line": 2, "text": "use two"}])
        self.assertTrue(r["ok"])
        self.assertEqual(seen, [{"text": "Review comments:\na.txt:2: use two"}])
        r, _ = self.ask(type="review_comment_send", comments=[])
        self.assertEqual(r["event"], "error")
        self.assertEqual(len(seen), 1)


if __name__ == "__main__":
    unittest.main()
