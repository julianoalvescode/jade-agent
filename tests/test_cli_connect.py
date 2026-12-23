"""Tests for cli/jade_cli/serve_connect.py: GitHub through `gh` and Azure DevOps over REST. Subprocess and HTTP are mocked; no network."""
import io
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "cli"))

from jade_cli import serve, serve_connect as sc  # noqa: E402

PAT = "s3cr3t-pat-value-1234567890abcdef"


class FakeRun:
    """Stands in for serve_connect._run: answers by the program and its first arguments."""

    def __init__(self, answers):
        self.answers, self.calls = answers, []

    def __call__(self, cmd, cwd, timeout):
        self.calls.append(cmd)
        for key, val in self.answers.items():
            if " ".join(cmd).startswith(key):
                return val
        return (1, "", "unknown")


GIT = {
    "git -c core.quotepath=off rev-parse --is-inside-work-tree": (0, "true\n", ""),
    "git -c core.quotepath=off remote get-url origin": (0, "https://github.com/me/app.git\n", ""),
    "git -c core.quotepath=off rev-parse --abbrev-ref HEAD": (0, "feat/login\n", ""),
    "git -c core.quotepath=off symbolic-ref": (0, "origin/main\n", ""),
    "git -c core.quotepath=off log": (0, "add login form\nfix typo\n", ""),
}


class PureTests(unittest.TestCase):
    def test_parse_remote(self):
        self.assertEqual(sc.parse_remote("git@github.com:a/b.git")["repo"], "a/b")
        az = sc.parse_remote("https://org@dev.azure.com/org/My%20Proj/_git/repo")
        self.assertEqual((az["provider"], az["org"], az["project"], az["repo"]), ("azure", "org", "My Proj", "repo"))
        ssh = sc.parse_remote("git@ssh.dev.azure.com:v3/org/proj/repo")
        self.assertEqual((ssh["org"], ssh["project"], ssh["repo"]), ("org", "proj", "repo"))
        vs = sc.parse_remote("https://org.visualstudio.com/proj/_git/repo")
        self.assertEqual((vs["org"], vs["project"], vs["repo"]), ("org", "proj", "repo"))
        self.assertEqual(sc.parse_remote("https://gitlab.com/a/b")["provider"], "other")
        self.assertEqual(sc.parse_remote("")["provider"], "other")

    def test_host_allowlist_is_exact(self):
        for ok in ("dev.azure.com", "acme.visualstudio.com"):
            self.assertTrue(sc.ado_host_ok(ok), ok)
        for bad in ("evil.com", "dev.azure.com.evil.com", "visualstudio.com", ".visualstudio.com", "a.b.visualstudio.com", "xdev.azure.com", None, ""):
            self.assertFalse(sc.ado_host_ok(bad), bad)

    def test_parse_org(self):
        self.assertEqual(sc.parse_org("https://dev.azure.com/Acme/Proj"), "Acme")
        self.assertEqual(sc.parse_org("https://acme.visualstudio.com"), "acme")
        self.assertEqual(sc.parse_org("Acme"), "Acme")
        self.assertEqual(sc.parse_org("https://evil.com/Acme"), "")
        self.assertEqual(sc.parse_org("http://dev.azure.com/Acme"), "")

    def test_html_to_text(self):
        t = sc.html_to_text("<div>Do <b>this</b> &amp; that</div><ul><li>one</li><li>two</li></ul><script>x</script>")
        self.assertIn("Do this & that", t)
        self.assertIn("- one", t)
        self.assertNotIn("<", t)
        self.assertEqual(sc.html_to_text(None), "")

    def test_http_json_refuses_other_hosts_before_any_request(self):
        for url in ("https://evil.com/x", "http://dev.azure.com/x", "https://user@dev.azure.com/x", "https://dev.azure.com:8443/x"):
            with mock.patch("urllib.request.build_opener") as opener:
                with self.assertRaises(sc.AdoError):
                    sc.http_json("GET", url, PAT)
                opener.assert_not_called()

    def test_redirects_are_not_followed(self):
        self.assertIsNone(sc._NoRedirect().redirect_request(None, None, 302, "", {}, "https://evil.com"))


class GhTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())

    def test_status_with_pr(self):
        pr = {"number": 7, "state": "OPEN", "url": "https://github.com/me/app/pull/7", "title": "Login", "isDraft": False, "reviewDecision": "APPROVED", "baseRefName": "main"}
        run = FakeRun({**GIT, "gh auth status": (0, "", "ok"), "gh pr view": (0, json.dumps(pr), "")})
        with mock.patch.object(sc, "_run", run), mock.patch("shutil.which", return_value="/usr/bin/gh"):
            out = sc.gh_status(self.root)
        self.assertTrue(out["gh"]["logged_in"])
        self.assertEqual(out["branch"], "feat/login")
        self.assertEqual(out["pr"]["number"], 7)
        self.assertEqual(out["pr"]["review"], "APPROVED")
        self.assertEqual(out["repo"]["repo"], "me/app")
        self.assertEqual(out["suggest"]["base"], "main")
        self.assertIn("- add login form", out["suggest"]["body"])
        pr_view = next(c for c in run.calls if c[:3] == ["gh", "pr", "view"])
        self.assertIn("--json", pr_view)

    def test_status_gh_missing_and_not_logged_in(self):
        with mock.patch.object(sc, "_run", FakeRun(GIT)), mock.patch("shutil.which", return_value=None):
            out = sc.gh_status(self.root)
        self.assertEqual(out["gh"], {"installed": False, "logged_in": False})
        self.assertIsNone(out["pr"])
        run = FakeRun({**GIT, "gh auth status": (1, "", "not logged in")})
        with mock.patch.object(sc, "_run", run), mock.patch("shutil.which", return_value="gh"):
            out = sc.gh_status(self.root)
        self.assertEqual(out["gh"], {"installed": True, "logged_in": False})
        self.assertFalse(any(c[:3] == ["gh", "pr", "view"] for c in run.calls))

    def test_checks_parse_even_when_gh_exits_nonzero(self):
        rows = [{"name": "build", "state": "SUCCESS", "bucket": "pass", "link": "https://github.com/x/y/actions/1", "workflow": "CI"},
                {"name": "lint", "state": "FAILURE", "bucket": "fail", "link": "", "workflow": "CI"},
                {"name": "e2e", "state": "PENDING", "bucket": "pending", "link": "", "workflow": "CI"}]
        run = FakeRun({"gh auth status": (0, "", ""), "gh pr checks": (8, json.dumps(rows), "")})
        with mock.patch.object(sc, "_run", run), mock.patch("shutil.which", return_value="gh"):
            out = sc.gh_checks(self.root)
        self.assertEqual(out["summary"], {"pass": 1, "fail": 1, "pending": 1, "other": 0})
        self.assertEqual(out["checks"][0]["url"], "https://github.com/x/y/actions/1")

    def test_checks_without_pr_is_an_error(self):
        run = FakeRun({"gh auth status": (0, "", ""), "gh pr checks": (1, "", "no pull requests found for branch x\n")})
        with mock.patch.object(sc, "_run", run), mock.patch("shutil.which", return_value="gh"):
            with self.assertRaisesRegex(ValueError, "no pull requests"):
                sc.gh_checks(self.root)

    def test_pr_create_builds_an_argument_list(self):
        run = FakeRun({**GIT, "gh auth status": (0, "", ""), "gh pr create": (0, "https://github.com/me/app/pull/9\n", "")})
        with mock.patch.object(sc, "_run", run), mock.patch("shutil.which", return_value="gh"):
            out = sc.gh_pr_create(self.root, "Add login", "- body; rm -rf /", True, "main")
        self.assertEqual(out["url"], "https://github.com/me/app/pull/9")
        cmd = next(c for c in run.calls if c[:3] == ["gh", "pr", "create"])
        self.assertEqual(cmd, ["gh", "pr", "create", "--title", "Add login", "--body", "- body; rm -rf /", "--draft", "--base", "main"])

    def test_pr_create_failure_message(self):
        run = FakeRun({**GIT, "gh auth status": (0, "", ""), "gh pr create": (1, "", "aborted: you must first push the current branch\n")})
        with mock.patch.object(sc, "_run", run), mock.patch("shutil.which", return_value="gh"):
            with self.assertRaisesRegex(ValueError, "push the current branch"):
                sc.gh_pr_create(self.root, "t", "b", False, None)


ITEM = {"id": 42, "fields": {"System.Title": "Login screen", "System.WorkItemType": "User Story", "System.State": "Active",
                             "System.AssignedTo": {"displayName": "Ana", "uniqueName": "ana@x.com"}, "System.AreaPath": "P\\Web", "System.IterationPath": "P\\S5",
                             "System.TeamProject": "P", "System.Description": "<div>As a user <b>I log in</b></div>",
                             "Microsoft.VSTS.Common.AcceptanceCriteria": "<ul><li>Shows error</li></ul>"},
        "relations": [{"rel": "System.LinkTypes.Hierarchy-Reverse", "url": "https://dev.azure.com/o/_apis/wit/workItems/10"},
                      {"rel": "System.LinkTypes.Hierarchy-Forward", "url": "https://dev.azure.com/o/_apis/wit/workItems/43"},
                      {"rel": "AttachedFile", "url": "https://dev.azure.com/o/_apis/wit/attachments/abc"}]}


class AdoTests(unittest.TestCase):
    def setUp(self):
        self.t = {"org": "o", "project": "P", "pat_env": "TEST_ADO_PAT"}
        self.env = mock.patch.dict(os.environ, {"TEST_ADO_PAT": PAT})
        self.env.start()
        self.addCleanup(self.env.stop)

    def test_work_item_shape(self):
        with mock.patch.object(sc, "http_json", return_value=ITEM) as h:
            item = sc.ado_work_item(self.t, 42)
        self.assertEqual(h.call_args[0][0:2], ("GET", "https://dev.azure.com/o/_apis/wit/workitems/42?$expand=relations&api-version=7.1"))
        self.assertEqual((item["title"], item["type"], item["state"], item["assigned_to"]), ("Login screen", "User Story", "Active", "Ana"))
        self.assertEqual((item["parent"], item["children"]), (10, [43]))
        self.assertIn("I log in", item["description"])
        self.assertIn("- Shows error", item["acceptance"])
        self.assertEqual(item["url"], "https://dev.azure.com/o/P/_workitems/edit/42")
        self.assertNotIn(PAT, json.dumps(item))

    def test_my_items_uses_wiql_me_and_keeps_order(self):
        calls = []

        def fake(method, url, pat, body=None):
            calls.append((method, url, body))
            if "wiql" in url:
                return {"workItems": [{"id": 5}, {"id": 3}]}
            return {"value": [{"id": 3, "fields": {"System.Title": "B", "System.State": "New", "System.WorkItemType": "Bug"}}, {"id": 5, "fields": {"System.Title": "A", "System.State": "Active", "System.WorkItemType": "Task"}}]}

        with mock.patch.object(sc, "http_json", fake):
            items = sc.ado_my_items(self.t)
        q = calls[0][2]["query"]
        self.assertIn("@Me", q)
        self.assertIn("NOT IN ('Closed', 'Removed')", q)
        self.assertIn("ORDER BY [System.ChangedDate] DESC", q)
        self.assertIn("$top=50", calls[0][1])
        self.assertEqual([i["id"] for i in items], [5, 3])

    def test_pr_status_with_votes_and_build_policy(self):
        pr = {"pullRequestId": 77, "title": "T", "status": "active", "isDraft": False, "mergeStatus": "succeeded", "sourceRefName": "refs/heads/feat/x", "targetRefName": "refs/heads/main",
              "repository": {"name": "repo", "project": {"id": "pid", "name": "P"}},
              "reviewers": [{"displayName": "Bo", "vote": 10, "isRequired": True}, {"displayName": "Cy", "vote": -5}]}
        pol = {"value": [{"status": "running", "configuration": {"isBlocking": True, "type": {"displayName": "Build"}}}, {"status": "approved", "configuration": {"type": {"displayName": "Minimum number of reviewers"}}}]}

        def fake(method, url, pat, body=None):
            return pol if "policy/evaluations" in url else {"value": [pr]}

        with mock.patch.object(sc, "http_json", fake):
            out = sc.ado_pr_status(self.t, "repo", "feat/x")
        self.assertTrue(out["found"])
        p = out["pr"]
        self.assertEqual([(r["name"], r["vote_text"]) for r in p["reviewers"]], [("Bo", "approved"), ("Cy", "waiting for author")])
        self.assertEqual(p["build"], "running")
        self.assertEqual(p["url"], "https://dev.azure.com/o/P/_git/repo/pullrequest/77")

    def test_pr_status_policy_failure_is_not_fatal_and_none_found(self):
        pr = {"pullRequestId": 1, "repository": {"name": "r", "project": {"id": "p"}}}

        def fake(method, url, pat, body=None):
            if "policy" in url:
                raise sc.AdoError("Azure DevOps answered 403")
            return {"value": [pr]}

        with mock.patch.object(sc, "http_json", fake):
            self.assertEqual(sc.ado_pr_status(self.t, "r", "b")["pr"]["build"], "none")
        with mock.patch.object(sc, "http_json", return_value={"value": []}):
            self.assertFalse(sc.ado_pr_status(self.t, "r", "b")["found"])

    def test_missing_pat_message_names_the_variable_only(self):
        with mock.patch.dict(os.environ, {"TEST_ADO_PAT": ""}):
            with self.assertRaisesRegex(sc.AdoError, "TEST_ADO_PAT"):
                sc.ado_work_item(self.t, 1)

    def test_error_never_contains_the_token(self):
        with mock.patch.object(sc, "http_json", side_effect=sc.AdoError(f"boom {PAT}")):
            with self.assertRaises(sc.AdoError) as cm:
                sc.ado_work_item(self.t, 1)
        self.assertNotIn(PAT, str(cm.exception))

    def test_status_reports_presence_not_value(self):
        st = sc.ado_status(self.t)
        self.assertTrue(st["token_present"])
        self.assertNotIn(PAT, json.dumps(st))

    def test_target_reads_jade_project_json_and_checks_env_name(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "jade.project.json").write_text(json.dumps({"boards": {"provider": "azure", "organizationUrl": "https://dev.azure.com/Acme", "project": "Web"}}))
            t = sc.ado_target(Path(d), {})
            self.assertEqual((t["org"], t["project"], t["pat_env"]), ("Acme", "Web", "AZURE_DEVOPS_PAT"))
            self.assertEqual(sc.ado_target(Path(d), {"org": "Other", "project": "X", "pat_env": "MY_PAT"})["org"], "Other")
            with self.assertRaises(ValueError):
                sc.ado_target(Path(d), {"pat_env": "A B; rm"})


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
        self.out = io.StringIO()
        self.srv = serve.Server(io.StringIO(), self.out)

    def tearDown(self):
        self.tmp.cleanup()

    def events(self, n=1, wait=5.0):
        end = time.time() + wait
        while time.time() < end:
            lines = [json.loads(x) for x in self.out.getvalue().splitlines() if x.strip()]
            if len(lines) >= n:
                return lines
            time.sleep(0.02)
        return []

    def test_gh_status_reply_over_the_protocol(self):
        run = FakeRun({**GIT, "gh auth status": (1, "", "")})
        with mock.patch.object(sc, "_run", run), mock.patch("shutil.which", return_value="gh"):
            self.srv.handle({"id": 1, "type": "gh_status", "root": str(self.root)})
            ev = self.events()[0]
        self.assertEqual((ev["event"], ev["reply_to"], ev["ok"]), ("reply", 1, True))
        self.assertEqual(ev["branch"], "feat/login")

    def test_bad_payloads_fail_without_running_anything(self):
        with mock.patch.object(sc, "_run") as run:
            for req in ({"type": "gh_pr_create", "title": "", "body": ""}, {"type": "gh_pr_create", "title": "a\nb"}, {"type": "gh_pr_create", "title": "t", "draft": "yes"},
                        {"type": "gh_pr_create", "title": "t", "base": "--evil"}, {"type": "ado_work_item", "work_item_id": "5"}, {"type": "ado_work_item", "work_item_id": True}, {"type": "ado_work_item", "work_item_id": 0}, {"type": "ado_work_item"},
                        {"type": "ado_status", "pat_env": "bad name"}):
                self.out.truncate(0), self.out.seek(0)
                self.srv.handle({"id": 2, "root": str(self.root), **req})
                ev = [json.loads(x) for x in self.out.getvalue().splitlines()]
                self.assertEqual(ev[0]["event"], "error", req)
            run.assert_not_called()

    def test_ado_work_item_over_the_protocol_hides_the_token(self):
        (self.root / "jade.project.json").write_text(json.dumps({"boards": {"organizationUrl": "https://dev.azure.com/o", "project": "P"}}))
        with mock.patch.dict(os.environ, {"AZURE_DEVOPS_PAT": PAT}), mock.patch.object(sc, "http_json", return_value=ITEM):
            self.srv.handle({"id": 3, "type": "ado_work_item", "work_item_id": 42, "root": str(self.root)})
            ev = self.events()[0]
        self.assertEqual(ev["item"]["title"], "Login screen")
        self.assertNotIn(PAT, self.out.getvalue())

    def test_ado_status_never_returns_the_value(self):
        with mock.patch.dict(os.environ, {"AZURE_DEVOPS_PAT": PAT}):
            self.srv.handle({"id": 5, "type": "ado_status", "root": str(self.root), "org": "o", "project": "P"})
        ev = json.loads(self.out.getvalue().splitlines()[0])
        self.assertTrue(ev["token_present"])
        self.assertNotIn(PAT, self.out.getvalue())


if __name__ == "__main__":
    unittest.main()
