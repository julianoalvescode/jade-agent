"""Tests for cli/jade_cli/workspaces.py and serve_workspaces.py: worktree create/archive, merge check and merge, multi-repo. Temp git repos."""
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "cli"))

from jade_cli import serve, workspaces as ws  # noqa: E402

HAVE_GIT = shutil.which("git") is not None
IDENT = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"}


def git(root, *args):
    return subprocess.run(["git", *args], cwd=root, check=True, capture_output=True, text=True, env={**os.environ, **IDENT}).stdout


def make_repo(path: Path, files=None):
    path.mkdir(parents=True, exist_ok=True)
    git(path, "init", "-q", "-b", "main")
    for name, text in (files or {"a.txt": "one\ntwo\nthree\n"}).items():
        (path / name).write_text(text)
    git(path, "add", ".")
    git(path, "commit", "-q", "-m", "init")
    return path.resolve()


@unittest.skipUnless(HAVE_GIT, "git is required")
class WorkspaceCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = Path(self.tmp.name).resolve()
        self.cfg = self.base / "cfg"
        self.cfg.mkdir()
        self.old = {k: os.environ.get(k) for k in ("JADE_CONFIG_DIR", *IDENT)}
        os.environ["JADE_CONFIG_DIR"] = str(self.cfg)
        os.environ.update(IDENT)
        self.addCleanup(self._restore)
        self.repo = make_repo(self.base / "proj")

    def _restore(self):
        for k, v in self.old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.tmp.cleanup()

    def test_create_makes_worktree_and_branch_under_config(self):
        e = ws.create(self.repo, "Fix login", None)
        wt = Path(e["path"])
        self.assertTrue(wt.is_dir())
        self.assertIn(ws.ws_base(), wt.parents)
        self.assertEqual(e["branch"], "jade/fix-login")
        self.assertEqual(e["members"][0]["base"], "main")
        self.assertEqual(ws.current_branch(wt), "jade/fix-login")
        self.assertEqual(len(ws.load()), 1)
        f = ws.list_all()[0]
        self.assertEqual((f["name"], f["changed"], f["ahead"], f["archived"]), ("Fix login", 0, 0, False))

    def test_same_name_gets_a_new_folder_and_bad_names_are_refused(self):
        a, b = ws.create(self.repo, "task", None), ws.create(self.repo, "task", None)
        self.assertNotEqual(a["path"], b["path"])
        self.assertNotEqual(a["branch"], b["branch"])
        for bad in ("", " ", "../x", "a/b", "x" * 61, None, 5):
            with self.assertRaises(ws.WorkspaceError, msg=repr(bad)):
                ws.create(self.repo, bad, None)
        for bad in ("--force", "a..b", "x;y", "-b"):
            with self.assertRaises(ws.WorkspaceError, msg=bad):
                ws.create(self.repo, "ok", bad)
        with self.assertRaises(ws.WorkspaceError):
            ws.create(self.repo, "ok", "nope")  # a base that does not exist
        self.assertEqual(len(ws.load()), 2)  # failures leave nothing behind

    def test_changed_files_and_ahead_show_in_the_list(self):
        e = ws.create(self.repo, "t", None)
        wt = Path(e["path"])
        (wt / "new.txt").write_text("x")
        self.assertEqual(ws.list_all()[0]["changed"], 1)
        git(wt, "add", ".")
        git(wt, "commit", "-q", "-m", "work")
        f = ws.list_all()[0]
        self.assertEqual((f["changed"], f["ahead"], f["merged"]), (0, 1, False))

    def test_archive_removes_worktree_keeps_branch_and_refuses_dirty_without_force(self):
        e = ws.create(self.repo, "t", None)
        wt = Path(e["path"])
        (wt / "dirty.txt").write_text("x")
        with self.assertRaises(ws.WorkspaceError):
            ws.archive(e["id"])
        self.assertTrue(wt.is_dir())
        out = ws.archive(e["id"], force=True)
        self.assertTrue(out["archived"])
        self.assertFalse(wt.exists())
        self.assertIn("jade/t", ws.branches(self.repo))
        with self.assertRaises(ws.WorkspaceError):
            ws.archive(e["id"])

    def test_delete_branch_needs_archive_and_merge_or_force(self):
        e = ws.create(self.repo, "t", None)
        with self.assertRaises(ws.WorkspaceError):
            ws.delete_branch(e["id"])  # worktree still there
        wt = Path(e["path"])
        (wt / "n.txt").write_text("x")
        git(wt, "add", ".")
        git(wt, "commit", "-q", "-m", "work")
        ws.archive(e["id"])
        with self.assertRaises(ws.WorkspaceError):
            ws.delete_branch(e["id"])  # not merged
        self.assertIn("jade/t", ws.branches(self.repo))
        ws.delete_branch(e["id"], force=True)
        self.assertNotIn("jade/t", ws.branches(self.repo))
        self.assertEqual(ws.load(), [])

    def test_merge_check_then_merge_no_ff(self):
        e = ws.create(self.repo, "t", None)
        wt = Path(e["path"])
        (wt / "feature.txt").write_text("hello\n")
        r = ws.merge(e["id"])
        self.assertFalse(r["ok"])  # uncommitted changes
        self.assertTrue(r["repos"][0].get("dirty"))
        r = ws.merge(e["id"], commit=True)
        self.assertTrue(r["ok"] and not r["merged"])
        self.assertFalse((self.repo / "feature.txt").exists())  # a check never changes the repo
        r = ws.merge(e["id"], confirm=True, commit=True)
        self.assertTrue(r["ok"] and r["merged"], r)
        self.assertTrue((self.repo / "feature.txt").exists())
        merges = git(self.repo, "log", "--merges", "--format=%s").strip()
        self.assertIn("Merge workspace t", merges)
        self.assertTrue(ws.list_all()[0]["merged"])

    def test_merge_reports_conflicts_and_leaves_the_repo_alone(self):
        e = ws.create(self.repo, "t", None)
        wt = Path(e["path"])
        (wt / "a.txt").write_text("one\nTWO from workspace\nthree\n")
        git(wt, "commit", "-qam", "ws")
        (self.repo / "a.txt").write_text("one\nTWO from main\nthree\n")
        git(self.repo, "commit", "-qam", "main")
        before = git(self.repo, "rev-parse", "HEAD")
        r = ws.merge(e["id"], confirm=True)
        self.assertFalse(r["ok"] or r["merged"])
        self.assertEqual(r["repos"][0]["conflicts"], ["a.txt"])
        self.assertEqual(git(self.repo, "rev-parse", "HEAD"), before)
        self.assertEqual(git(self.repo, "status", "--porcelain").strip(), "")

    def test_merge_needs_the_base_checked_out_and_clean(self):
        e = ws.create(self.repo, "t", None)
        wt = Path(e["path"])
        (wt / "f.txt").write_text("x")
        git(wt, "add", ".")
        git(wt, "commit", "-qm", "w")
        (self.repo / "a.txt").write_text("changed\n")
        r = ws.merge(e["id"], confirm=True)
        self.assertFalse(r["ok"])
        self.assertIn("uncommitted", r["repos"][0]["detail"])
        git(self.repo, "checkout", "-q", "a.txt")
        git(self.repo, "checkout", "-q", "-b", "other")
        r = ws.merge(e["id"], confirm=True)
        self.assertFalse(r["ok"])
        self.assertIn("check out main", r["repos"][0]["detail"])

    def test_unknown_or_forged_ids_are_refused(self):
        for bad in (None, "", "../../x", "zzzzzzzzzzzz", "0" * 12):
            with self.assertRaises(ws.WorkspaceError):
                ws.merge(bad)

    def test_multi_repo_parent_makes_one_worktree_per_repo(self):
        parent = self.base / "parent"
        a, b = make_repo(parent / "api"), make_repo(parent / "web")
        (parent / "notes").mkdir()
        info = ws.repos_status(parent.resolve())
        self.assertTrue(info["multi"])
        self.assertEqual([r["name"] for r in info["repos"]], ["api", "web"])
        (a / "x.txt").write_text("1")
        self.assertEqual({r["name"]: r["changed"] for r in ws.repos_status(parent.resolve())["repos"]}, {"api": 1, "web": 0})
        e = ws.create(parent.resolve(), "cross", None)
        root = Path(e["path"])
        self.assertTrue((root / "api" / "a.txt").exists() and (root / "web" / "a.txt").exists())
        self.assertTrue(e["multi"])
        git(a, "stash", "-u", "-q")
        (root / "web" / "w.txt").write_text("w")
        f = ws.list_all()[0]
        self.assertEqual([r["name"] for r in f["repos"]], ["api", "web"])
        self.assertEqual(f["changed"], 1)
        ws.archive(e["id"], force=True)
        self.assertFalse(root.exists())
        self.assertIn("jade/cross", ws.branches(b))

    def test_non_repo_without_children_is_refused(self):
        empty = self.base / "empty"
        empty.mkdir()
        with self.assertRaises(ws.WorkspaceError):
            ws.create(empty, "x", None)


    def test_project_tree_lists_main_workspaces_and_foreign_worktrees(self):
        e = ws.create(self.repo, "feat", None)
        wt = Path(e["path"])
        (wt / "n.txt").write_text("x")
        git(wt, "add", ".")
        git(wt, "commit", "-qm", "w")
        (wt / "dirty.txt").write_text("y")
        other = self.base / "foreign"
        git(self.repo, "worktree", "add", "-q", "-b", "side", str(other))
        t = ws.project_tree(self.repo)
        rows = {r["name"]: r for r in t["worktrees"]}
        self.assertFalse(t["multi"])
        self.assertTrue(rows["proj"]["main"] and rows["proj"]["branch"] == "main")
        self.assertEqual((rows["feat"]["workspaceId"], rows["feat"]["ahead"], rows["feat"]["behind"], rows["feat"]["changed"], rows["feat"]["base"]), (e["id"], 1, 0, 1, "main"))
        self.assertEqual((rows["foreign"]["workspaceId"], rows["foreign"]["branch"]), ("", "side"))
        self.assertGreater(rows["feat"]["last"], 0)

    def test_project_tree_of_a_parent_folder_nests_the_repos(self):
        parent = self.base / "parent"
        make_repo(parent / "api")
        make_repo(parent / "web")
        e = ws.create(parent.resolve(), "cross", None)
        t = ws.project_tree(parent)
        self.assertTrue(t["multi"])
        main = t["worktrees"][0]
        self.assertTrue(main["main"])
        self.assertEqual([r["name"] for r in main["repos"]], ["api", "web"])
        self.assertEqual(t["worktrees"][1]["workspaceId"], e["id"])

    def test_non_repo_tree_reports_an_error(self):
        empty = self.base / "empty2"
        empty.mkdir()
        self.assertEqual(ws.project_tree(empty)["worktrees"], [])

    def test_project_tree_hides_foreign_worktrees_and_reports_titles(self):
        e = ws.create(self.repo, "feat", None)
        git(self.repo, "worktree", "add", "-q", "-b", "side", str(self.base / "foreign"))
        rows = {r["name"]: r for r in ws.project_tree(self.repo)["worktrees"]}
        self.assertEqual((rows["proj"]["hidden"], rows["feat"]["hidden"], rows["foreign"]["hidden"]), (False, False, True))
        self.assertEqual(rows["proj"]["title"], "init")
        self.assertEqual(rows["feat"]["workspaceId"], e["id"])

    def test_repo_icon_is_found_inside_the_repo_only_and_capped(self):
        self.assertEqual(ws.find_repo_icon(self.repo), "")
        (self.repo / "logo.svg").write_text("<svg/>")
        self.assertTrue(ws.find_repo_icon(self.repo).startswith("data:image/svg+xml;base64,"))
        (self.repo / ".jade").mkdir()
        (self.repo / ".jade" / "icon.png").write_bytes(b"\x89PNG")
        self.assertTrue(ws.find_repo_icon(self.repo).startswith("data:image/png;base64,"), "the .jade icon wins")
        (self.repo / ".jade" / "icon.png").write_bytes(b"x" * (ws.MAX_ICON_BYTES + 1))
        self.assertTrue(ws.find_repo_icon(self.repo).startswith("data:image/svg+xml"), "an oversized file is skipped")
        self.assertEqual(ws.project_tree(self.repo)["icon"][:15], "data:image/svg+")

    def test_repo_icon_ignores_a_link_that_leaves_the_repo(self):
        outside = self.base / "secret.png"
        outside.write_bytes(b"\x89PNG")
        try:
            os.symlink(outside, self.repo / "favicon.png")
        except (OSError, NotImplementedError):
            self.skipTest("symlinks are not available")
        self.assertEqual(ws.find_repo_icon(self.repo), "")


class PorcelainParserTests(unittest.TestCase):
    TEXT = ("worktree C:/work/app\nHEAD 1111111111111111111111111111111111111111\nbranch refs/heads/main\n\n"
            "worktree C:/wt/fix login\nHEAD 2222222222222222222222222222222222222222\nbranch refs/heads/jade/fix-login\nlocked in use\n\n"
            "worktree C:/wt/old\nHEAD 3333333333333333333333333333333333333333\ndetached\nprunable gitdir file points to non-existent location\n\n"
            "worktree C:/bare.git\nbare\n")

    def test_parses_branches_flags_and_paths_with_spaces(self):
        r = ws.parse_worktree_porcelain(self.TEXT)
        self.assertEqual([w["path"] for w in r], ["C:/work/app", "C:/wt/fix login", "C:/wt/old", "C:/bare.git"])
        self.assertEqual([w["branch"] for w in r], ["main", "jade/fix-login", "", ""])
        self.assertTrue(r[1]["locked"] and not r[1]["prunable"])
        self.assertTrue(r[2]["detached"] and r[2]["prunable"])
        self.assertTrue(r[3]["bare"])
        self.assertEqual(r[0]["head"], "1" * 40)

    def test_handles_crlf_empty_and_garbage(self):
        self.assertEqual(ws.parse_worktree_porcelain(""), [])
        self.assertEqual(ws.parse_worktree_porcelain("HEAD abc\nbranch refs/heads/x\n"), [])  # no worktree line first
        r = ws.parse_worktree_porcelain("worktree /a\r\nbranch refs/heads/b\r\n\r\n")
        self.assertEqual((r[0]["path"], r[0]["branch"]), ("/a", "b"))


@unittest.skipUnless(HAVE_GIT, "git is required")
class ServeCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name).resolve()
        self.old = {k: os.environ.get(k) for k in ("JADE_CONFIG_DIR", *IDENT)}
        os.environ["JADE_CONFIG_DIR"] = str(base / "cfg")
        os.environ.update(IDENT)
        self.addCleanup(self._restore)
        self.repo = make_repo(base / "proj")
        self.out = io.StringIO()
        self.srv = serve.Server(io.StringIO(), self.out)

    def _restore(self):
        for k, v in self.old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.tmp.cleanup()

    def ask(self, **req):
        self.out.seek(0)
        self.out.truncate()
        self.srv.handle({"id": 1, **req})
        return [json.loads(x) for x in self.out.getvalue().splitlines() if x][-1]

    def test_requests_round_trip(self):
        r = self.ask(type="workspace_branches", root=str(self.repo))
        self.assertEqual((r["current"], r["branches"], r["multi"]), ("main", ["main"], False))
        r = self.ask(type="workspace_create", root=str(self.repo), name="job", base="main")
        wid = r["workspace"]["id"]
        self.assertEqual(self.ask(type="workspace_list")["workspaces"][0]["id"], wid)
        self.assertEqual(self.ask(type="workspace_merge", id=wid)["ok"], True)
        self.assertIn("confirm", self.ask(type="workspace_merge", id=wid, confirm="yes")["message"])
        self.assertTrue(self.ask(type="workspace_archive", id=wid)["workspace"]["archived"])
        self.assertEqual(self.ask(type="workspace_delete_branch", id=wid)["deleted"], ["proj"])
        self.assertEqual(self.ask(type="workspace_list")["workspaces"], [])

    def test_bad_requests_become_errors(self):
        self.assertEqual(self.ask(type="workspace_create", root=str(self.repo), name="../x")["event"], "error")
        self.assertEqual(self.ask(type="workspace_create", root=5, name="x")["event"], "error")
        self.assertEqual(self.ask(type="workspace_archive", id="../../etc")["event"], "error")
        self.assertEqual(self.ask(type="workspace_pr", id="0" * 12, title="a\nb")["event"], "error")


class ScanWorkspaceTests(unittest.TestCase):
    """scan_workspace reads `.git` by hand: no git binary is needed, so these use plain folders."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve() / "mika"
        self.root.mkdir()

    def repo(self, rel, head="ref: refs/heads/main\n"):
        p = self.root / rel
        (p / ".git").mkdir(parents=True)
        (p / ".git" / "HEAD").write_text(head)
        return p

    def names(self, **kw):
        return [r["name"] for r in ws.scan_workspace(self.root, **kw)["repos"]]

    def test_finds_direct_repos_with_branch_and_skips_noise(self):
        self.repo("b-api", "ref: refs/heads/feat/x\n")
        self.repo("a-web", "0123456789abcdef\n")
        self.repo("node_modules/dep")
        self.repo(".hidden")
        (self.root / "docs").mkdir()
        (self.root / "file.txt").write_text("x")
        r = ws.scan_workspace(self.root)
        self.assertEqual([(x["name"], x["branch"], x["isWorktree"]) for x in r["repos"]], [("a-web", "(detached)", False), ("b-api", "feat/x", False)])
        self.assertFalse(r["isRepo"] or r["truncated"])

    def test_git_file_is_a_worktree_and_its_head_is_followed(self):
        real = self.root.parent / "gitdirs" / "wt1"
        real.mkdir(parents=True)
        (real / "HEAD").write_text("ref: refs/heads/jade/job\n")
        wt = self.root / "wt1"
        wt.mkdir()
        (wt / ".git").write_text(f"gitdir: {real}\n")
        self.assertEqual([(r["branch"], r["isWorktree"]) for r in ws.scan_workspace(self.root)["repos"]], [("jade/job", True)])

    def test_depth_two_finds_nested_repos_and_does_not_enter_a_repo(self):
        self.repo("group/svc")
        self.repo("top")
        self.repo("top/inner")
        self.assertEqual(self.names(), ["top"])
        self.assertEqual(self.names(depth=2), ["svc", "top"])

    def test_a_repo_folder_is_not_scanned_and_cap_truncates(self):
        for i in range(5):
            self.repo(f"r{i}")
        r = ws.scan_workspace(self.root, cap=3)
        self.assertEqual((len(r["repos"]), r["truncated"]), (3, True))
        self.assertTrue(ws.scan_workspace(self.root / "r0")["isRepo"])
        with self.assertRaises(ValueError):
            ws.scan_workspace(self.root / "nope")

    def test_symlinks_are_not_followed_and_time_limit_truncates(self):
        self.repo("real")
        try:
            os.symlink(self.root, self.root / "loop", target_is_directory=True)
            os.symlink(self.root / "real", self.root / "alias", target_is_directory=True)
        except (OSError, NotImplementedError):
            self.skipTest("symlinks are not allowed here")
        self.assertEqual(self.names(depth=2), ["real"])
        self.assertTrue(ws.scan_workspace(self.root, seconds=-1)["truncated"])


class ScanRequestTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        (self.root / "one" / ".git").mkdir(parents=True)
        self.out = io.StringIO()
        self.srv = serve.Server(io.StringIO(), self.out)

    def ask(self, **req):
        self.out.seek(0)
        self.out.truncate()
        self.srv.handle({"id": 1, **req})
        return [json.loads(x) for x in self.out.getvalue().splitlines() if x][-1]

    def test_scan_request_and_bad_input(self):
        import time
        self.out.seek(0)
        self.out.truncate()
        self.srv.handle({"id": 1, "type": "workspace_scan", "root": str(self.root), "depth": 1})
        for _ in range(100):  # the scan runs in the background; wait for its reply
            if self.out.getvalue().strip():
                break
            time.sleep(0.05)
        r = json.loads(self.out.getvalue().splitlines()[-1])
        self.assertEqual([x["name"] for x in r["repos"]], ["one"])
        self.assertEqual(self.ask(type="workspace_scan", root=str(self.root), depth=3)["event"], "error")
        self.assertEqual(self.ask(type="workspace_scan", root=str(self.root / "x"))["event"], "error")
        self.assertEqual(self.ask(type="workspace_scan", root=7)["event"], "error")


if __name__ == "__main__":
    unittest.main()
