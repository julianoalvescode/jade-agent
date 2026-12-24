"""Tests for cli/jade_cli/serve_services.py: Jira, Figma and Datadog over REST. HTTP is mocked; no network."""
import io
import json
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "cli"))

from jade_cli import serve, serve_services as ss  # noqa: E402

TOKEN = "jira-token-ABCDEF-1234567890"
JIRA = {"site": "https://acme.atlassian.net", "email": "me@acme.com", "token": TOKEN}
FIG = "figd_secret-token-1234567890"
FKEY = "AbCdEfGhIjKlMn"
DD = {"site": "datadoghq.eu", "api_key": "dd-api-key-1234567890", "app_key": "dd-app-key-1234567890"}
PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 20

ISSUE = {
    "key": "ABC-12", "names": {"customfield_1": "Sprint", "customfield_2": "Acceptance Criteria"},
    "fields": {
        "summary": "Login screen", "issuetype": {"name": "Story"}, "status": {"name": "In Progress"}, "assignee": {"displayName": "Ana"}, "priority": {"name": "High"},
        "customfield_1": [{"name": "Sprint 1", "state": "closed"}, {"name": "Sprint 2", "state": "active"}],
        "customfield_2": {"type": "doc", "content": [{"type": "bulletList", "content": [{"type": "listItem", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Shows an error"}]}]}]}]},
        "description": {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "As a user "}, {"type": "text", "text": "I log in"}]}]},
        "subtasks": [{"key": "ABC-13", "fields": {"summary": "API", "status": {"name": "To Do"}}}],
        "issuelinks": [{"type": {"outward": "blocks", "inward": "is blocked by"}, "outwardIssue": {"key": "ABC-20", "fields": {"summary": "Home", "status": {"name": "Done"}}}}],
    },
}


class JiraTests(unittest.TestCase):
    def test_site_must_be_one_label_on_atlassian_net(self):
        self.assertEqual(ss.jira_base("acme"), "https://acme.atlassian.net")
        self.assertEqual(ss.jira_base("acme.atlassian.net"), "https://acme.atlassian.net")
        self.assertEqual(ss.jira_base("https://Acme.atlassian.net/jira/software"), "https://acme.atlassian.net")
        for bad in ("", "http://acme.atlassian.net", "https://a.b.atlassian.net", "https://atlassian.net", "https://acme.atlassian.net.evil.com", "https://evil.com",
                    "https://user@acme.atlassian.net", "https://acme.atlassian.net:8443", "https://acme.atlassian.net@evil.com"):
            with self.assertRaises(ss.ServiceError, msg=bad):
                ss.jira_base(bad)

    def test_issue_is_shaped_with_plain_text(self):
        with mock.patch.object(ss, "http_json", return_value=ISSUE) as h:
            it = ss.jira_issue(JIRA, "ABC-12")
        url = h.call_args.args[1]
        self.assertTrue(url.startswith("https://acme.atlassian.net/rest/api/3/issue/ABC-12?"))
        self.assertTrue(h.call_args.args[2]["Authorization"].startswith("Basic "))
        self.assertEqual((it["summary"], it["type"], it["status"], it["assignee"], it["priority"], it["sprint"]), ("Login screen", "Story", "In Progress", "Ana", "High", "Sprint 2"))
        self.assertEqual(it["description"], "As a user I log in")
        self.assertIn("- Shows an error", it["acceptance"])
        self.assertEqual(it["subtasks"], [{"key": "ABC-13", "summary": "API", "status": "To Do"}])
        self.assertEqual(it["links"][0]["relation"], "blocks")
        self.assertEqual(it["url"], "https://acme.atlassian.net/browse/ABC-12")

    def test_acceptance_falls_back_to_a_heading_in_the_description(self):
        raw = {"key": "A-1", "fields": {"summary": "s", "description": {"type": "doc", "content": [
            {"type": "paragraph", "content": [{"type": "text", "text": "Intro"}]}, {"type": "heading", "content": [{"type": "text", "text": "Acceptance criteria"}]},
            {"type": "paragraph", "content": [{"type": "text", "text": "It works"}]}]}}}
        it = ss.shape_issue(raw, "https://acme.atlassian.net")
        self.assertEqual((it["description"], it["acceptance"]), ("Intro", "It works"))

    def test_bad_key_makes_no_request(self):
        with mock.patch.object(ss, "http_json") as h:
            for bad in ("abc-1", "ABC", "ABC-1/../x", "../../x", ""):
                with self.assertRaises(ss.ServiceError):
                    ss.jira_issue(JIRA, bad)
            h.assert_not_called()

    def test_my_issues_uses_the_jql_and_caps_at_50(self):
        rows = [{"key": f"A-{i}", "fields": {"summary": "s", "status": {"name": "To Do"}, "issuetype": {"name": "Bug"}}} for i in range(1, 80)]
        with mock.patch.object(ss, "http_json", return_value={"issues": rows}) as h:
            out = ss.jira_my_issues(JIRA)
        url = h.call_args.args[1]
        self.assertIn("jql=assignee+%3D+currentUser%28%29+AND+statusCategory+%21%3D+Done+ORDER+BY+updated+DESC", url)
        self.assertIn("maxResults=50", url)
        self.assertEqual(len(out), 50)


class FigmaTests(unittest.TestCase):
    def test_parse_link_and_key(self):
        self.assertEqual(ss.parse_figma(f"https://www.figma.com/design/{FKEY}/Name?node-id=12-34&t=x"), (FKEY, "12:34"))
        self.assertEqual(ss.parse_figma(FKEY, "5:6"), (FKEY, "5:6"))
        self.assertEqual(ss.parse_figma(FKEY), (FKEY, ""))
        for bad in ("https://evil.com/design/" + FKEY, "http://www.figma.com/design/" + FKEY, "short", "https://www.figma.com/about"):
            with self.assertRaises(ss.ServiceError, msg=bad):
                ss.parse_figma(bad)
        with self.assertRaises(ss.ServiceError):
            ss.parse_figma(FKEY, "x;y")

    def test_file_with_node_returns_render_link(self):
        def fake(method, url, headers, host_ok, label, body=None):
            self.assertEqual(headers, {"X-Figma-Token": FIG})
            self.assertTrue(host_ok("api.figma.com") and not host_ok("evil.com"))
            if "/nodes" in url:
                return {"name": "Shop", "lastModified": "2026-01-02T00:00:00Z", "version": "9", "nodes": {"1:2": {"document": {"name": "Login", "type": "FRAME"}}}}
            return {"images": {"1:2": "https://figma-alpha-api.s3.us-west-2.amazonaws.com/img/x.png"}}
        with mock.patch.object(ss, "http_json", fake):
            f = ss.figma_file(FIG, f"https://www.figma.com/design/{FKEY}/Shop?node-id=1-2")
        self.assertEqual((f["name"], f["node"]["name"], f["last_modified"]), ("Shop", "Login", "2026-01-02T00:00:00Z"))
        self.assertTrue(f["render_url"].endswith("x.png"))
        self.assertEqual(f["url"], f"https://www.figma.com/design/{FKEY}?node-id=1-2")

    def test_file_without_node_lists_pages_and_renders_first_frame(self):
        doc = {"document": {"children": [{"id": "0:1", "name": "Page 1", "children": [{"id": "3:4", "name": "Home", "type": "FRAME"}]}, {"id": "0:2", "name": "Page 2"}]}, "name": "Shop"}

        def fake(method, url, headers, host_ok, label, body=None):
            return doc if "/v1/files/" in url else {"images": {"3:4": "https://evil.com/x.png"}}
        with mock.patch.object(ss, "http_json", fake):
            f = ss.figma_file(FIG, FKEY)
        self.assertEqual([p["name"] for p in f["pages"]], ["Page 1", "Page 2"])
        self.assertEqual(f["node"]["name"], "Home")
        self.assertEqual(f["render_url"], "")  # a render link on another host is dropped
        self.assertTrue(f["render_error"])

    def test_image_is_saved_as_png_and_other_content_is_refused(self):
        imgs = {"images": {"1:2": "https://s3-alpha.figma.com/img/x.png"}}
        with tempfile.TemporaryDirectory() as d, mock.patch.object(ss, "http_json", return_value=imgs):
            with mock.patch.object(ss, "http_download", return_value=PNG) as dl:
                r = ss.figma_image(FIG, FKEY, "1:2", d)
            self.assertTrue(dl.call_args.args[1]("s3-alpha.figma.com") and not dl.call_args.args[1]("evil.com"))
            self.assertEqual(Path(r["path"]).read_bytes(), PNG)
            self.assertEqual(Path(r["path"]).name, f"figma-{FKEY}-1-2.png")
            with mock.patch.object(ss, "http_download", return_value=b"<html>"):
                with self.assertRaises(ss.ServiceError):
                    ss.figma_image(FIG, FKEY, "1:2", d)
            with mock.patch.object(ss, "http_download", return_value=PNG):
                with self.assertRaises(ss.ServiceError):
                    ss.figma_image(FIG, FKEY, "1:2", "relative/dir")


class DatadogTests(unittest.TestCase):
    def test_site_is_one_of_the_known_ones(self):
        self.assertEqual(ss.dd_site("US3.datadoghq.com"), "us3.datadoghq.com")
        for bad in ("", "evil.com", "datadoghq.com.evil.com", "api.datadoghq.com", "x.datadoghq.com"):
            with self.assertRaises(ss.ServiceError, msg=bad):
                ss.dd_site(bad)

    def test_status_checks_both_keys_on_api_host(self):
        calls = []

        def fake(method, url, headers, host_ok, label, body=None):
            calls.append(url)
            self.assertEqual(headers, {"DD-API-KEY": DD["api_key"], "DD-APPLICATION-KEY": DD["app_key"]})
            self.assertTrue(host_ok("api.datadoghq.eu") and not host_ok("api.datadoghq.com") and not host_ok("evil.com"))
            if url.endswith("/validate"):
                return {"valid": True}
            raise ss.ServiceError("Datadog answered 403")
        with mock.patch.object(ss, "http_json", fake):
            r = ss.datadog_status(DD)
        self.assertEqual((r["connected"], r["app_key_ok"], r["site"]), (True, False, "datadoghq.eu"))
        self.assertTrue(all(u.startswith("https://api.datadoghq.eu/") for u in calls))

    def test_monitors_keep_only_alert_and_warn(self):
        rows = [{"id": 1, "name": "b", "overall_state": "Warn", "type": "metric alert", "query": "q"}, {"id": 2, "name": "a", "overall_state": "Alert"}, {"id": 3, "name": "c", "overall_state": "OK"}]
        with mock.patch.object(ss, "http_json", return_value=rows):
            out = ss.datadog_monitors(DD)
        self.assertEqual([m["id"] for m in out], [2, 1])
        self.assertEqual(out[0]["url"], "https://app.datadoghq.eu/monitors/2")

    def test_ui_host_of_regional_sites(self):
        self.assertEqual(ss.dd_ui("datadoghq.com"), "app.datadoghq.com")
        self.assertEqual(ss.dd_ui("us5.datadoghq.com"), "us5.datadoghq.com")

    def test_logs_query_window_and_limit(self):
        data = {"data": [{"attributes": {"timestamp": "t", "status": "error", "service": "web", "host": "h", "message": "boom " * 300}} for _ in range(60)]}
        with mock.patch.object(ss, "http_json", return_value=data) as h:
            out = ss.datadog_logs(DD, "service:web status:error", "now-5m")
        body = h.call_args.args[5] if len(h.call_args.args) > 5 else h.call_args.kwargs["body"]
        self.assertEqual(body["filter"], {"query": "service:web status:error", "from": "now-5m", "to": "now"})
        self.assertEqual(body["page"], {"limit": 50})
        self.assertEqual(len(out), 50)
        self.assertLessEqual(len(out[0]["message"]), 503)
        with self.assertRaises(ss.ServiceError):
            ss.datadog_logs(DD, "*", "now-2h")


class SafetyTests(unittest.TestCase):
    def test_other_hosts_are_refused_before_any_request(self):
        ok = lambda h: h == "api.figma.com"  # noqa: E731
        for url in ("https://evil.com/x", "http://api.figma.com/x", "https://u@api.figma.com/x", "https://api.figma.com:8443/x"):
            with mock.patch("urllib.request.build_opener") as opener:
                with self.assertRaises(ss.ServiceError):
                    ss.http_json("GET", url, {"X-Figma-Token": FIG}, ok, "Figma")
                with self.assertRaises(ss.ServiceError):
                    ss.http_download(url, ok, "Figma")
                opener.assert_not_called()

    def test_redirects_are_not_followed(self):
        self.assertIsNone(ss._NoRedirect().redirect_request(None, None, 302, "", {}, "https://evil.com"))

    def test_guard_removes_secrets_from_errors(self):
        def boom():
            raise ss.ServiceError(f"bad {TOKEN} and {FIG}")
        with self.assertRaises(ss.ServiceError) as cm:
            ss._guard([TOKEN, FIG], boom)
        self.assertNotIn(TOKEN, str(cm.exception))
        self.assertNotIn(FIG, str(cm.exception))


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.out = io.StringIO()
        self.srv = serve.Server(io.StringIO(), self.out)

    def events(self, n=1, wait=5.0):
        end = time.time() + wait
        while time.time() < end:
            lines = [json.loads(x) for x in self.out.getvalue().splitlines() if x.strip()]
            if len(lines) >= n:
                return lines
            time.sleep(0.02)
        return []

    def test_jira_issue_reply_never_carries_the_credentials(self):
        with mock.patch.object(ss, "http_json", return_value=ISSUE):
            self.srv.handle({"id": 1, "type": "jira_issue", "key": "abc-12", **JIRA})
            ev = self.events()[0]
        self.assertEqual((ev["event"], ev["issue"]["key"]), ("reply", "ABC-12"))
        for s in (TOKEN, JIRA["email"] + ":" + TOKEN):
            self.assertNotIn(s, self.out.getvalue())

    def test_failure_text_hides_the_token(self):
        with mock.patch.object(ss, "http_json", side_effect=ss.ServiceError(f"Jira said {TOKEN}")):
            self.srv.handle({"id": 2, "type": "jira_status", **JIRA})
            ev = self.events()[0]
        self.assertEqual(ev["event"], "error")
        self.assertNotIn(TOKEN, self.out.getvalue())

    def test_bad_payloads_fail_without_a_request(self):
        with mock.patch.object(ss, "http_json") as h:
            for req in ({"type": "jira_status", "site": "acme", "email": "a@b.c"}, {"type": "figma_status"}, {"type": "figma_status", "token": 5},
                        {"type": "datadog_logs", **DD, "query": "x" * 501}, {"type": "jira_issue", **JIRA}, {"type": "figma_status", "token": "a\nb"}):
                self.out.truncate(0), self.out.seek(0)
                self.srv.handle({"id": 3, **req})
                self.assertEqual(json.loads(self.out.getvalue().splitlines()[0])["event"], "error", req)
            h.assert_not_called()


if __name__ == "__main__":
    unittest.main()
