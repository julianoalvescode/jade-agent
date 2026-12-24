"""Tests for the reports engine: serve_reports.py, xlsx.py and `jade report`. Subprocess and HTTP are mocked; no network."""
import csv
import io
import json
import os
import re
import sys
import tempfile
import time
import unittest
import zipfile
from pathlib import Path
from unittest import mock
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "cli"))

from jade_cli import app, serve, serve_connect as sc, serve_reports as sr, xlsx  # noqa: E402

PAT = "s3cr3t-pat-value-1234567890abcdef"
NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


class FakeRun:
    def __init__(self, answers):
        self.answers, self.calls = answers, []

    def __call__(self, cmd, cwd, timeout):
        self.calls.append(cmd)
        for key, val in self.answers.items():
            if " ".join(cmd).startswith(key):
                return val
        return (1, "", "unknown")


PRS_OPENED = [{"number": 7, "title": "Add login", "repository": {"nameWithOwner": "me/app"}, "state": "open", "url": "https://github.com/me/app/pull/7",
               "createdAt": "2026-12-10T15:00:00Z", "closedAt": None, "isDraft": False},
              {"number": 5, "title": "Fix =cmd", "repository": {"nameWithOwner": "me/app"}, "state": "closed", "url": "https://github.com/me/app/pull/5",
               "createdAt": "2026-12-09T15:00:00Z", "closedAt": "2026-12-10T15:00:00Z", "isDraft": False}]
PRS_MERGED = [{"number": 5, "title": "Fix =cmd", "repository": {"nameWithOwner": "me/app"}, "state": "closed", "url": "https://github.com/me/app/pull/5",
               "createdAt": "2026-12-09T15:00:00Z", "closedAt": "2026-12-10T15:00:00Z", "isDraft": False}]
GH = {"gh auth status": (0, "", ""), "gh api user": (0, "me\n", ""), "gh search prs --merged": (0, json.dumps(PRS_MERGED), ""),
      "gh search prs --author": (0, json.dumps(PRS_OPENED), "")}


def ado_http(method, url, pat, body=None):
    if "/wiql" in url:
        return {"workItems": [{"id": 11}, {"id": 12}]}
    ids = (body or {}).get("ids")
    if ids == [11, 12]:
        return {"value": [
            {"id": 11, "fields": {"System.Title": "Login screen", "System.WorkItemType": "Task", "System.State": "Closed", "System.TeamProject": "P",
                                  "System.ChangedDate": "2026-12-10T15:00:00Z", "System.Parent": 5, "Microsoft.VSTS.Scheduling.CompletedWork": 3.5}},
            {"id": 12, "fields": {"System.Title": "Old", "System.WorkItemType": "Bug", "System.State": "Active", "System.TeamProject": "P",
                                  "System.ChangedDate": "2026-11-01T15:00:00Z"}}]}
    return {"value": [{"id": 5, "fields": {"System.Title": "Login story", "System.WorkItemType": "User Story"}}]}


def write_history(d: Path, name: str, **kw):
    data = {"title": "t", "status": "done", "time": "2026-12-10T10:00:00", "project": "app", "model": "m", **kw}
    (d / f"{name}.json").write_text(json.dumps(data), encoding="utf-8")


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name).resolve()
        (self.dir / "history").mkdir()
        (self.dir / "app").mkdir()
        self.env = mock.patch.dict(os.environ, {"JADE_CONFIG_DIR": str(self.dir), "AZURE_DEVOPS_PAT": PAT})
        self.env.start()
        (self.dir / "app" / "jade.project.json").write_text(json.dumps({"boards": {"organizationUrl": "https://dev.azure.com/o", "project": "P"}}))
        write_history(self.dir / "history", "20261210-100000", title="Login form", project="app", duration_minutes=90, changed_files=["a", "b"], agents=["fe", "qa"])
        write_history(self.dir / "history", "20261211-100000", title="Failed one", status="error", time="2026-12-11T10:00:00")
        write_history(self.dir / "history", "20261101-100000", title="Too old", time="2026-11-01T10:00:00")
        write_history(self.dir / "history", "20261212-100000", title="Other project", project="other", time="2026-12-12T10:00:00")

    def tearDown(self):
        self.env.stop()
        self.tmp.cleanup()

    def req(self, **kw):
        return {"from": "2026-12-01", "to": "2026-12-31", "sources": ["jade", "azure", "github"], "group_by": "day", "project": str(self.dir / "app"), **kw}

    def data(self, **kw):
        with mock.patch.object(sc, "_run", FakeRun(GH)), mock.patch("shutil.which", return_value="gh"), mock.patch.object(sc, "http_json", ado_http):
            return sr.report_data(self.req(**kw), self.dir)


class ValidationTests(unittest.TestCase):
    def test_bad_requests(self):
        bad = [{}, {"from": "2026-12-01"}, {"from": "12/01/2026", "to": "2026-12-02"}, {"from": "2026-02-30", "to": "2026-03-01"}, {"from": "2026-12-05", "to": "2026-12-01"},
               {"from": "2024-01-01", "to": "2026-12-01"}, {"from": "2026-12-01", "to": "2026-12-02", "sources": []},
               {"from": "2026-12-01", "to": "2026-12-02", "sources": ["jira"]}, {"from": "2026-12-01", "to": "2026-12-02", "sources": "jade"},
               {"from": "2026-12-01", "to": "2026-12-02", "group_by": "week"}, {"from": 20261201, "to": "2026-12-02"}]
        for r in bad:
            with self.assertRaises(ValueError, msg=r):
                sr.parse_request(r)

    def test_defaults_and_order(self):
        q = sr.parse_request({"from": "2026-12-01", "to": "2026-12-01", "sources": ["github", "jade"]})
        self.assertEqual((q["sources"], q["group_by"]), (["jade", "github"], "day"))


class DataTests(Base):
    def test_all_sources_rows_and_totals(self):
        d = self.data()
        by = {}
        for r in d["rows"]:
            by.setdefault(r["source"], []).append(r)
        self.assertEqual({k: len(v) for k, v in by.items()}, {"jade": 1, "azure": 1, "github": 2})
        self.assertEqual(d["meta"]["warnings"], [])
        j = next(r for r in by["jade"] if r["title"] == "Login form")
        self.assertEqual((j["date"], j["hours"], j["state"], j["project"]), ("2026-12-10", 1.5, "done", "app"))
        self.assertIn("2 file(s) changed", j["notes"])
        self.assertIn("agents: fe, qa", j["notes"])
        a = by["azure"][0]
        self.assertEqual((a["id"], a["type"], a["state"], a["hours"], a["project"]), ("11", "Task", "Closed", 3.5, "P"))
        self.assertEqual(a["link"], "https://dev.azure.com/o/P/_workitems/edit/11")
        self.assertIn("User Story #5 Login story", a["notes"])
        merged = next(r for r in by["github"] if r["id"] == "me/app#5")
        self.assertEqual((merged["state"], merged["date"], merged["pr"]), ("merged", "2026-12-10", "me/app#5"))
        opened = next(r for r in by["github"] if r["id"] == "me/app#7")
        self.assertEqual((opened["state"], opened["link"]), ("open", "https://github.com/me/app/pull/7"))
        t = d["totals"]
        self.assertEqual(t["count"], 4)
        self.assertEqual(t["by_source"], {"jade": 1, "azure": 1, "github": 2})
        self.assertEqual(t["by_state"]["done"], 1)
        self.assertEqual(t["hours"], 5.0)
        self.assertEqual(t["hours_by_day"]["2026-12-10"], 5.0)
        m = d["meta"]
        self.assertEqual((m["from"], m["to"], m["user"], m["sources"]), ("2026-12-01", "2026-12-31", "me", ["jade", "azure", "github"]))
        self.assertTrue(re.match(r"\d{4}-\d\d-\d\dT", m["generated_at"]))

    def test_project_filter_applies_to_jade_only_when_set(self):
        self.assertEqual(sorted(r["project"] for r in self.data(sources=["jade"])["rows"]), ["app"])
        with mock.patch.object(sc, "_run", FakeRun(GH)):
            all_ = sr.report_data({"from": "2026-12-01", "to": "2026-12-31", "sources": ["jade"]}, self.dir)
        self.assertEqual(len(all_["rows"]), 2)  # no project: every finished session in the range

    def test_range_is_inclusive_and_excludes_unfinished(self):
        d = self.data(sources=["jade"], **{"from": "2026-12-10", "to": "2026-12-10"})
        self.assertEqual([r["title"] for r in d["rows"]], ["Login form"])

    def test_group_by_orders_and_groups(self):
        item = self.data(group_by="item")
        self.assertEqual([r["source"] for r in item["rows"]], sorted(r["source"] for r in item["rows"]))
        proj = self.data(group_by="project")
        self.assertEqual([r["project"].lower() for r in proj["rows"]], sorted(r["project"].lower() for r in proj["rows"]))
        self.assertEqual({g["key"] for g in proj["totals"]["groups"]}, {"app", "P", "me/app"})
        self.assertEqual(sum(g["count"] for g in proj["totals"]["groups"]), 4)

    def test_missing_sources_become_warnings_not_errors(self):
        with mock.patch.dict(os.environ, {"AZURE_DEVOPS_PAT": ""}), mock.patch("shutil.which", return_value=None), mock.patch.object(sc, "_run", FakeRun({})):
            d = sr.report_data(self.req(), self.dir)
        self.assertEqual([r["source"] for r in d["rows"]], ["jade"])
        w = d["meta"]["warnings"]
        self.assertEqual(len(w), 2)
        self.assertTrue(any(x.startswith("Azure DevOps:") and "AZURE_DEVOPS_PAT" in x for x in w))
        self.assertTrue(any(x.startswith("GitHub:") and "not installed" in x for x in w))

    def test_azure_without_org_and_gh_logged_out(self):
        bare = self.dir / "bare"
        bare.mkdir()
        run = FakeRun({"gh auth status": (1, "", "")})
        with mock.patch.object(sc, "_run", run), mock.patch("shutil.which", return_value="gh"):
            d = sr.report_data({"from": "2026-12-01", "to": "2026-12-31", "sources": ["azure", "github"], "project": str(bare)}, self.dir)
        self.assertEqual(d["rows"], [])
        self.assertIn("organization is not set", d["meta"]["warnings"][0])
        self.assertIn("not logged in", d["meta"]["warnings"][1])

    def test_http_and_gh_errors_are_redacted_warnings(self):
        def boom(*a, **k):
            raise sc.AdoError(f"Azure DevOps answered 401 {PAT}")
        run = FakeRun({**GH, "gh search prs --merged": (1, "", f"HTTP 500 token ghp_{'a' * 36}")})
        with mock.patch.object(sc, "_run", run), mock.patch("shutil.which", return_value="gh"), mock.patch.object(sc, "http_json", boom):
            d = sr.report_data(self.req(sources=["azure", "github"]), self.dir)
        text = json.dumps(d)
        self.assertNotIn(PAT, text)
        self.assertNotIn("ghp_" + "a" * 36, text)
        self.assertEqual(len(d["meta"]["warnings"]), 2)

    def test_gh_falls_back_to_at_me_when_login_is_unknown(self):
        run = FakeRun({**GH, "gh api user": (1, "", "")})
        with mock.patch.object(sc, "_run", run), mock.patch("shutil.which", return_value="gh"):
            rows = sr.github_rows(sr.parse_day("2026-12-01", "x"), sr.parse_day("2026-12-31", "x"), self.dir)
        self.assertEqual(len(rows), 2)
        self.assertTrue(any("@me" in c for c in run.calls))

    def test_token_only_goes_to_azure_host(self):
        seen = []
        def spy(method, url, pat, body=None):
            seen.append((url, pat))
            return ado_http(method, url, pat, body)
        with mock.patch.object(sc, "http_json", spy):
            sr.azure_rows(sr.parse_day("2026-12-01", "x"), sr.parse_day("2026-12-31", "x"), sc.ado_target(self.dir / "app", {}))
        self.assertTrue(seen and all(u.startswith("https://dev.azure.com/o") for u, _ in seen))


class XlsxTests(unittest.TestCase):
    def test_column_letters(self):
        self.assertEqual([xlsx.col_letter(i) for i in (0, 25, 26, 51, 52, 701, 702)], ["A", "Z", "AA", "AZ", "BA", "ZZ", "AAA"])

    def test_sheet_names_are_safe_and_unique(self):
        used: set = set()
        self.assertEqual(xlsx._sheet_name("a/b:c", used), "a b c")
        self.assertEqual(xlsx._sheet_name("A B C", used), "A B C 2")
        self.assertEqual(len(xlsx._sheet_name("x" * 60, set())), 31)

    def test_workbook_parses_and_has_the_right_cells(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "t.xlsx"
            xlsx.write_xlsx(p, [{"name": "One", "columns": [{"header": "D", "type": "date"}, {"header": "T"}, {"header": "H", "type": "number"}],
                                 "rows": [["2026-12-10", "a <&> \x01 b", 1.5], [None, "", None]]}])
            with zipfile.ZipFile(p) as z:
                self.assertIsNone(z.testzip())
                for n in z.namelist():
                    ET.fromstring(z.read(n))  # every part is well-formed XML
                sheet = ET.fromstring(z.read("xl/worksheets/sheet1.xml"))
        cells = {c.get("r"): c for c in sheet.iter("{%s}c" % NS["m"])}
        self.assertEqual(cells["A2"].get("s"), "2")
        self.assertEqual(cells["A2"].find("m:v", NS).text, "46366")  # 2026-12-10
        self.assertEqual(cells["C2"].get("s"), "3")
        self.assertEqual(cells["B2"].find("m:is/m:t", NS).text, "a <&>  b")
        self.assertNotIn("A3", cells)

    def test_needs_a_sheet(self):
        with self.assertRaises(ValueError):
            xlsx.write_xlsx("x.xlsx", [])


class ExportTests(Base):
    def setUp(self):
        super().setUp()
        self.out = self.dir / "out"
        self.out.mkdir()

    def export(self, fmt, **kw):
        return sr.report_export({"format": fmt, "data": self.data(), "path": str(self.out / f"r.{fmt}"), **kw})

    def test_xlsx_structure(self):
        res = self.export("xlsx")
        p = Path(res["path"])
        self.assertEqual((res["rows"], res["bytes"]), (4, p.stat().st_size))
        with zipfile.ZipFile(p) as z:
            wb = ET.fromstring(z.read("xl/workbook.xml"))
            self.assertEqual([s.get("name") for s in wb.iter("{%s}sheet" % NS["m"])], ["Tasks", "Summary"])
            tasks = ET.fromstring(z.read("xl/worksheets/sheet1.xml"))
            summary = ET.fromstring(z.read("xl/worksheets/sheet2.xml"))
            styles = ET.fromstring(z.read("xl/styles.xml"))
        pane = tasks.find("m:sheetViews/m:sheetView/m:pane", NS)
        self.assertEqual((pane.get("state"), pane.get("ySplit")), ("frozen", "1"))
        self.assertEqual(tasks.find("m:autoFilter", NS).get("ref"), "A1:K5")
        self.assertEqual(len(tasks.findall("m:cols/m:col", NS)), 11)
        rows = tasks.findall("m:sheetData/m:row", NS)
        self.assertEqual(len(rows), 5)
        head = [c.find("m:is/m:t", NS).text for c in rows[0]]
        self.assertEqual(head[:3] + head[7:8], ["Date", "Source", "ID", "Hours"])
        self.assertTrue(all(c.get("s") == "1" for c in rows[0]))
        hours = [c for r in rows[1:] for c in r if re.match(r"H\d+$", c.get("r"))]
        self.assertTrue(hours and all(c.get("s") == "3" for c in hours))
        self.assertTrue(all(c.get("s") == "2" for r in rows[1:] for c in r if re.match(r"A\d+$", c.get("r"))))
        fmts = {x.get("numFmtId") for x in styles.iter("{%s}xf" % NS["m"])}
        self.assertTrue({"164", "2"} <= fmts)
        text = "".join(t.text or "" for t in summary.iter("{%s}t" % NS["m"]))
        for word in ("Per day", "Per source", "Per state", "Azure DevOps", "GitHub", "Closed", "merged", "2026-12-10", "Total"):
            self.assertIn(word, text)
        sums = {c.get("r"): c.find("m:v", NS).text for c in summary.iter("{%s}c" % NS["m"]) if c.find("m:v", NS) is not None}
        self.assertIn("5.0", sums.values())

    def test_xlsx_opens_with_openpyxl_when_installed(self):
        try:
            import openpyxl
        except ImportError:
            self.skipTest("openpyxl is not installed (optional)")
        wb = openpyxl.load_workbook(self.export("xlsx")["path"])
        ws = wb["Tasks"]
        self.assertEqual((ws.freeze_panes, ws["A1"].font.b, ws["H1"].value), ("A2", True, "Hours"))
        self.assertEqual(wb.sheetnames, ["Tasks", "Summary"])
        self.assertEqual(ws["H2"].number_format, "0.00")

    def test_csv_bom_and_format(self):
        res = self.export("csv")
        raw = Path(res["path"]).read_bytes()
        self.assertTrue(raw.startswith(b"\xef\xbb\xbf"))
        rows = list(csv.reader(io.StringIO(raw[3:].decode("utf-8"))))
        self.assertEqual(rows[0][:4], ["Date", "Source", "ID", "Title"])
        self.assertEqual(len(rows), 5)
        self.assertTrue(any(r[7] == "1.50" for r in rows[1:]))
        self.assertTrue(any(r[3] == "'Fix =cmd" or r[3] == "Fix =cmd" for r in rows))

    def test_csv_semicolon_uses_decimal_comma_and_blocks_formulas(self):
        data = {"rows": [{"title": "=HYPERLINK(1)", "hours": 1.5, "date": "2026-12-01", "source": "jade"}, {"title": "ação; \"x\"", "hours": 2}], "meta": {}}
        p = self.out / "s.csv"
        sr.report_export({"format": "csv", "data": data, "path": str(p), "delimiter": ";"})
        rows = list(csv.reader(io.StringIO(p.read_bytes()[3:].decode("utf-8")), delimiter=";"))
        self.assertEqual((rows[1][3], rows[1][7]), ("'=HYPERLINK(1)", "1,50"))
        self.assertEqual(rows[2][3], 'ação; "x"')

    def test_path_and_input_validation(self):
        d = self.data()
        bad = [{"format": "pdf"}, {"format": "xlsx", "path": str(self.out / "r.csv")}, {"format": "xlsx", "path": "r.xlsx"}, {"format": "xlsx", "path": str(self.out / "no" / "r.xlsx")},
               {"format": "xlsx", "path": str(self.out)}, {"format": "csv", "path": str(self.out / "r.csv"), "delimiter": "\t"}, {"format": "csv", "path": None},
               {"format": "csv", "path": str(self.out / "r.csv"), "data": {"rows": "x", "meta": {}}}, {"format": "csv", "path": str(self.out / "r.csv"), "data": {"rows": [1], "meta": {}}},
               {"format": "csv", "path": str(self.out / "r.csv"), "data": None}]
        for b in bad:
            with self.assertRaises(ValueError, msg=b):
                sr.report_export({"data": d, **b})
        self.assertEqual(list(self.out.iterdir()), [])

    def test_hours_are_sanitised(self):
        data = {"rows": [{"hours": float("nan")}, {"hours": True}, {"hours": "9"}, {"hours": 2}], "meta": {}}
        rows, _, totals = sr._check_data(data)
        self.assertEqual([r["hours"] for r in rows], [0.0, 0.0, 0.0, 2])
        self.assertEqual(totals["hours"], 2)


class ProtocolTests(Base):
    def setUp(self):
        super().setUp()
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

    def test_report_data_then_export_over_the_protocol(self):
        with mock.patch.object(sc, "_run", FakeRun(GH)), mock.patch("shutil.which", return_value="gh"), mock.patch.object(sc, "http_json", ado_http):
            self.srv.handle({"id": 1, "type": "report_data", **self.req()})
            ev = self.events()[0]
        self.assertEqual((ev["event"], ev["reply_to"], ev["ok"]), ("reply", 1, True))
        self.assertEqual(ev["totals"]["count"], 4)
        self.assertNotIn(PAT, self.out.getvalue())
        self.out.truncate(0), self.out.seek(0)
        path = self.dir / "x.csv"
        self.srv.handle({"id": 2, "type": "report_export", "format": "csv", "data": {k: ev[k] for k in ("rows", "totals", "meta")}, "path": str(path)})
        ev2 = self.events()[0]
        self.assertEqual((ev2["reply_to"], ev2["path"], ev2["rows"]), (2, str(path), 4))
        self.assertTrue(path.is_file())

    def test_bad_payloads_fail_fast(self):
        for req in ({"type": "report_data"}, {"type": "report_data", "from": "x", "to": "y"}, {"type": "report_data", "from": "2026-12-01", "to": "2026-12-02", "sources": ["x"]},
                    {"type": "report_data", "from": "2026-12-01", "to": "2026-12-02", "project": 5}, {"type": "report_data", "from": "2026-12-01", "to": "2026-12-02", "org": 3},
                    {"type": "report_export", "format": "xlsx"}, {"type": "report_export", "format": "exe", "path": "x", "data": {}}):
            self.out.truncate(0), self.out.seek(0)
            self.srv.handle({"id": 3, **req})
            self.assertEqual(self.events()[0]["event"], "error", req)

    def test_project_must_be_a_folder(self):
        self.srv.handle({"id": 4, "type": "report_data", **self.req(project=str(self.dir / "missing"))})
        ev = self.events()[0]
        self.assertEqual(ev["event"], "error")
        self.assertIn("not a folder", ev["message"])


class CliTests(Base):
    def run_cli(self, *argv):
        out = io.StringIO()
        with mock.patch.object(sc, "_run", FakeRun(GH)), mock.patch("shutil.which", return_value="gh"), mock.patch.object(sc, "http_json", ado_http):
            code = app.main(["--plain", "--root", str(self.dir / "app"), "report", *argv], out=out)
        return code, out.getvalue()

    def test_table(self):
        code, text = self.run_cli("--from", "2026-12-01", "--to", "2026-12-31")
        self.assertEqual(code, 0)
        self.assertIn("Login form", text)
        self.assertIn("5 item(s), 5.00 h", text)

    def test_sources_and_xlsx_out(self):
        p = self.dir / "o.xlsx"
        code, text = self.run_cli("--from", "2026-12-01", "--to", "2026-12-31", "--sources", "azure", "--out", str(p))
        self.assertEqual(code, 0)
        self.assertIn("1 row(s), 3.50 h", text)
        self.assertTrue(zipfile.is_zipfile(p))

    def test_csv_from_extension_with_delimiter(self):
        p = self.dir / "o.csv"
        code, _ = self.run_cli("--from", "2026-12-01", "--to", "2026-12-31", "--sources", "jade", "--out", str(p), "--delimiter", ";")
        self.assertEqual(code, 0)
        self.assertIn("1,50", p.read_text(encoding="utf-8-sig"))

    def test_pdf_points_to_the_desktop_app(self):
        code, text = self.run_cli("--format", "pdf", "--out", str(self.dir / "o.pdf"))
        self.assertEqual(code, 2)
        self.assertIn("desktop app", text)
        self.assertFalse((self.dir / "o.pdf").exists())

    def test_errors(self):
        self.assertEqual(self.run_cli("--from", "nope")[0], 2)
        self.assertEqual(self.run_cli("--format", "csv")[0], 2)
        self.assertEqual(self.run_cli("--from", "2026-12-01", "--to", "2026-12-02", "--sources", "jira")[0], 2)
        self.assertEqual(self.run_cli("--from", "2026-12-01", "--to", "2026-12-02", "--out", str(self.dir / "o.txt"))[0], 2)

    def test_empty_period_and_warning(self):
        with mock.patch.dict(os.environ, {"AZURE_DEVOPS_PAT": ""}):
            code, text = self.run_cli("--from", "2020-01-01", "--to", "2020-01-02", "--sources", "azure")
        self.assertEqual(code, 0)
        self.assertIn("AZURE_DEVOPS_PAT", text)
        self.assertIn("no tasks", text)


if __name__ == "__main__":
    unittest.main()
