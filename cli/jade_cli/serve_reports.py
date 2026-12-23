"""Reports of the tasks done: engine requests and the data behind `jade report`.

  report_data   {from, to, sources: [jade|azure|github], project?: root, group_by: day|item|project}  -> reply {rows, totals, meta}
  report_export {format: xlsx|csv, data: <report_data result>, path, delimiter?: ","|";"}              -> reply {path, bytes, rows}

Rows: {date, source, id, title, type, state, project, hours, link, pr, notes}.
A source that is not available gives no rows and one entry in meta.warnings. Secrets are never read into a row:
the Azure DevOps token comes from the environment through serve_connect (as the Connections page does), GitHub goes
through the user's own `gh`. The export path is chosen by the user in the desktop save dialog (the main process checks
it); the engine re-checks the extension and that the folder exists.
"""
from __future__ import annotations

import csv
import datetime as dt
import getpass
import io
import os
import re
import urllib.parse
from collections import Counter, defaultdict
from pathlib import Path

from . import flows
from . import serve_connect as sc
from .safety import redact
from .xlsx import write_xlsx

SOURCES = ("jade", "azure", "github")
GROUPS = ("day", "item", "project")
FORMATS = ("xlsx", "csv")
MAX_DAYS = 400
MAX_ROWS = 5000
FIELDS = ("date", "source", "id", "title", "type", "state", "project", "hours", "link", "pr", "notes")
HEADERS = ("Date", "Source", "ID", "Title", "Type", "State", "Project", "Hours", "Link", "PR", "Notes")
SOURCE_NAMES = {"jade": "Jade", "azure": "Azure DevOps", "github": "GitHub"}


# -- validation -----------------------------------------------------------------------------------
def parse_day(v, name: str) -> dt.date:
    if not isinstance(v, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", v):
        raise ValueError(f"{name} must be a date as YYYY-MM-DD")
    try:
        return dt.date.fromisoformat(v)
    except ValueError:
        raise ValueError(f"{name} is not a real date") from None


def parse_request(req: dict) -> dict:
    a, b = parse_day(req.get("from"), "from"), parse_day(req.get("to"), "to")
    if b < a:
        raise ValueError("to must not be before from")
    if (b - a).days + 1 > MAX_DAYS:
        raise ValueError(f"the period is limited to {MAX_DAYS} days")
    sources = req.get("sources", list(SOURCES))
    if not isinstance(sources, list) or not sources or any(s not in SOURCES for s in sources):
        raise ValueError("sources must be a non-empty list of jade, azure or github")
    group = req.get("group_by", "day")
    if group not in GROUPS:
        raise ValueError("group_by must be day, item or project")
    return {"from": a, "to": b, "sources": [s for s in SOURCES if s in sources], "group_by": group}


def _clip(v, n: int) -> str:
    return sc._clip(redact(str(v)) if v else "", n)


def _day_of(text) -> dt.date | None:
    try:
        return dt.date.fromisoformat(str(text)[:10])
    except ValueError:
        return None


def _local_day(text) -> dt.date | None:
    """Date of an ISO timestamp with a zone ("...Z"), in the user's time zone; a plain date stays as it is."""
    s = str(text or "")
    try:
        d = dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return _day_of(s)
    return (d.astimezone() if d.tzinfo else d).date()


def _row(**kw) -> dict:
    r = {k: "" for k in FIELDS}
    r["hours"] = 0.0
    r.update(kw)
    return r


# -- jade sessions --------------------------------------------------------------------------------
def _duration_hours(d: dict) -> float:
    for key, div in (("duration_hours", 1), ("duration_minutes", 60), ("duration_s", 3600), ("duration_sec", 3600), ("duration", 3600)):
        v = d.get(key)
        if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0:
            return round(v / div, 4)
    return 0.0


def jade_rows(a: dt.date, b: dt.date, root: Path | None) -> list[dict]:
    rows = []
    for p in flows.list_history(100000):
        try:
            d = flows.load_history(p)
        except (OSError, ValueError):
            continue
        if not isinstance(d, dict) or d.get("status") != "done":
            continue
        day = _day_of(d.get("time"))
        if day is None or not a <= day <= b:
            continue
        if root is not None and str(d.get("project", "")) != root.name:
            continue
        files = d.get("changed_files", d.get("files"))
        nfiles = len(files) if isinstance(files, (list, dict)) else files if isinstance(files, int) and not isinstance(files, bool) else None
        agents = d.get("agents")
        notes = []
        if nfiles is not None:
            notes.append(f"{nfiles} file(s) changed")
        if isinstance(agents, (list, tuple)) and agents:
            notes.append("agents: " + ", ".join(_clip(x if not isinstance(x, dict) else x.get("name", x.get("id", "")), 40) for x in agents[:6]))
        elif isinstance(agents, int) and not isinstance(agents, bool) and agents:
            notes.append(f"{agents} agent(s)")
        if d.get("model"):
            notes.append("model: " + _clip(d.get("model"), 60))
        rows.append(_row(date=day.isoformat(), source="jade", id=p.stem, title=_clip(d.get("title"), 300), type="Session", state="done",
                         project=_clip(d.get("project"), 120), hours=_duration_hours(d), notes="; ".join(notes)))
    return rows


# -- Azure DevOps ---------------------------------------------------------------------------------
HOURS_FIELD = "Microsoft.VSTS.Scheduling.CompletedWork"


def azure_rows(a: dt.date, b: dt.date, t: dict) -> list[dict]:
    sc._need_org(t)
    wiql = ("SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = @Me AND [System.TeamProject] = @project "
            f"AND [System.ChangedDate] >= '{a.isoformat()}' AND [System.ChangedDate] < '{(b + dt.timedelta(days=1)).isoformat()}' ORDER BY [System.ChangedDate] DESC")
    proj = urllib.parse.quote(t["project"], safe="")
    res = sc._call(t, "POST", f"{sc._base(t)}/{proj}/_apis/wit/wiql?$top=200&{sc.API}", {"query": wiql})
    ids = [w["id"] for w in (res.get("workItems") or []) if isinstance(w, dict) and isinstance(w.get("id"), int)][:200]
    if not ids:
        return []
    fields = ["System.Id", "System.Title", "System.WorkItemType", "System.State", "System.TeamProject", "System.ChangedDate", "System.Parent", HOURS_FIELD]
    items = sc._call(t, "POST", f"{sc._base(t)}/_apis/wit/workitemsbatch?{sc.API}", {"ids": ids, "fields": fields}).get("value") or []
    items = [w for w in items if isinstance(w, dict)]
    parent_ids = sorted({(w.get("fields") or {}).get("System.Parent") for w in items if isinstance((w.get("fields") or {}).get("System.Parent"), int)})
    parents: dict = {}
    if parent_ids:
        try:  # parent titles are extra: a failure here must not hide the tasks
            got = sc._call(t, "POST", f"{sc._base(t)}/_apis/wit/workitemsbatch?{sc.API}", {"ids": parent_ids[:200], "fields": ["System.Id", "System.Title", "System.WorkItemType"]})
            parents = {w.get("id"): (w.get("fields") or {}) for w in got.get("value") or [] if isinstance(w, dict)}
        except sc.AdoError:
            parents = {}
    rows = []
    for w in items:
        f = w.get("fields") or {}
        day = _local_day(f.get("System.ChangedDate"))
        if day is None or not a <= day <= b:
            continue
        hours = f.get(HOURS_FIELD)
        pid = f.get("System.Parent")
        pf = parents.get(pid) or {}
        note = (f"{_clip(pf.get('System.WorkItemType') or 'Parent', 20)} #{pid}" + (f" {_clip(pf.get('System.Title'), 120)}" if pf.get("System.Title") else "")) if pid else ""
        wid = w.get("id")
        project = f.get("System.TeamProject") or t["project"]
        rows.append(_row(date=day.isoformat(), source="azure", id=str(wid), title=_clip(f.get("System.Title"), 300), type=_clip(f.get("System.WorkItemType"), 60),
                         state=_clip(f.get("System.State"), 60), project=_clip(project, 120),
                         hours=round(float(hours), 4) if isinstance(hours, (int, float)) and not isinstance(hours, bool) else 0.0,
                         link=f"{sc._base(t)}/{urllib.parse.quote(str(project), safe='')}/_workitems/edit/{wid}", notes=note))
    return rows


# -- GitHub ---------------------------------------------------------------------------------------
PR_FIELDS = "number,title,repository,state,url,createdAt,closedAt,isDraft"


def _gh_login(root: Path) -> str:
    res = sc._gh(root, "api", "user", "--jq", ".login", timeout=15)
    login = res[1].strip() if res and res[0] == 0 else ""
    return login if re.fullmatch(r"[A-Za-z0-9-]{1,39}", login) else ""


def github_rows(a: dt.date, b: dt.date, root: Path, login: str = "") -> list[dict]:
    installed, logged = sc.gh_logged_in(root)
    if not installed:
        raise ValueError("gh is not installed")
    if not logged:
        raise ValueError("gh is not logged in (run `gh auth login`)")
    author = login or _gh_login(root) or "@me"
    span = f"{a.isoformat()}..{b.isoformat()}"
    out: dict = {}
    for kind, flag in (("opened", "--created"), ("merged", "--merged-at")):
        cmd = ["search", "prs", "--author", author, flag, span, "--limit", "100", "--json", PR_FIELDS]
        if kind == "merged":
            cmd.insert(2, "--merged")
        res = sc._gh(root, *cmd, timeout=40)
        if res is None:
            raise ValueError("gh did not answer in time")
        data = sc._json(res[1]) if res[0] == 0 else None
        if not isinstance(data, list):
            msg = (res[2] or res[1]).strip().splitlines()
            raise ValueError(redact(_clip(msg[0] if msg else "gh search failed", 200)))
        for pr in data:
            if not isinstance(pr, dict) or not isinstance(pr.get("url"), str):
                continue
            repo = (pr.get("repository") or {}).get("nameWithOwner") or ""
            if kind == "merged":
                day, state = _local_day(pr.get("closedAt")), "merged"
            else:
                day = _local_day(pr.get("createdAt"))
                state = "draft" if pr.get("isDraft") else str(pr.get("state") or "").lower()
            if day is None or not a <= day <= b or (kind == "opened" and pr["url"] in out and out[pr["url"]]["state"] == "merged"):
                continue
            out[pr["url"]] = _row(date=day.isoformat(), source="github", id=f"{repo}#{pr.get('number')}", title=_clip(pr.get("title"), 300), type="Pull request",
                                  state=state, project=_clip(repo, 120), link=_clip(pr["url"], 500), pr=f"{repo}#{pr.get('number')}",
                                  notes="merged" if kind == "merged" else "opened")
    return list(out.values())


# -- assembling -----------------------------------------------------------------------------------
def order_rows(rows: list[dict], group_by: str) -> list[dict]:
    key = {"day": lambda r: (r["date"], r["source"], r["id"]), "item": lambda r: (r["source"], r["id"], r["date"]),
           "project": lambda r: (r["project"].lower(), r["date"], r["source"], r["id"])}[group_by]
    return sorted(rows, key=key)


def build_totals(rows: list[dict], group_by: str) -> dict:
    by_day: dict = defaultdict(float)
    groups: dict = defaultdict(lambda: [0, 0.0])
    for r in rows:
        by_day[r["date"]] += r["hours"]
        k = {"day": r["date"], "item": f"{r['source']}:{r['id']}", "project": r["project"] or "(none)"}[group_by]
        groups[k][0] += 1
        groups[k][1] += r["hours"]
    return {"count": len(rows), "by_source": dict(Counter(r["source"] for r in rows)), "by_state": dict(Counter(r["state"] or "(none)" for r in rows)),
            "hours_by_day": {d: round(h, 2) for d, h in sorted(by_day.items())}, "hours": round(sum(r["hours"] for r in rows), 2),
            "groups": [{"key": k, "count": c, "hours": round(h, 2)} for k, (c, h) in sorted(groups.items())]}


def current_user(login: str = "") -> str:
    try:
        return login or getpass.getuser()
    except Exception:  # noqa: BLE001 - no login name on some containers
        return os.environ.get("USERNAME") or os.environ.get("USER") or ""


def report_data(req: dict, root: Path) -> dict:
    q = parse_request(req)
    for k in ("org", "ado_project", "pat_env"):
        if req.get(k) is not None and (not isinstance(req[k], str) or len(req[k]) > 200 or "\0" in req[k]):
            raise ValueError(f"{k} must be a short string")
    a, b = q["from"], q["to"]
    project_root = None
    if req.get("project") is not None:
        if not isinstance(req["project"], str) or "\0" in req["project"]:
            raise ValueError("project must be a folder path")
        project_root = Path(req["project"]).expanduser()
        if not project_root.is_dir():
            raise ValueError("project is not a folder")
        project_root = project_root.resolve()
    base = project_root or root
    rows: list[dict] = []
    warnings: list[str] = []
    login = ""
    for src in q["sources"]:
        try:
            if src == "jade":
                got = jade_rows(a, b, project_root)
            elif src == "azure":
                got = azure_rows(a, b, sc.ado_target(base, {"org": req.get("org"), "project": req.get("ado_project"), "pat_env": req.get("pat_env")}))
            else:
                login = _gh_login(base) if sc.shutil.which("gh") else ""
                got = github_rows(a, b, base, login)
        except Exception as e:  # noqa: BLE001 - one source failing must not hide the others
            msg = str(e) if isinstance(e, ValueError) else f"{type(e).__name__}: {e}"
            warnings.append(f"{SOURCE_NAMES[src]}: {redact(_clip(msg, 300))}")
            continue
        rows += got
    if len(rows) > MAX_ROWS:
        warnings.append(f"Only the first {MAX_ROWS} of {len(rows)} rows are shown.")
    rows = order_rows(rows, q["group_by"])[:MAX_ROWS]
    meta = {"from": a.isoformat(), "to": b.isoformat(), "generated_at": dt.datetime.now().astimezone().isoformat(timespec="seconds"), "user": current_user(login),
            "sources": q["sources"], "group_by": q["group_by"], "warnings": warnings}
    return {"rows": rows, "totals": build_totals(rows, q["group_by"]), "meta": meta}


# -- export ---------------------------------------------------------------------------------------
def _check_data(data) -> tuple[list[dict], dict, dict]:
    if not isinstance(data, dict) or not isinstance(data.get("rows"), list) or not isinstance(data.get("meta"), dict):
        raise ValueError("data must be a report_data result")
    if len(data["rows"]) > MAX_ROWS:
        raise ValueError("data has too many rows")
    rows = []
    for r in data["rows"]:
        if not isinstance(r, dict):
            raise ValueError("every row must be an object")
        row = _row()
        for k in FIELDS:
            v = r.get(k, row[k])
            if k == "hours":
                if isinstance(v, bool) or not isinstance(v, (int, float)) or v != v or abs(v) > 100000:
                    v = 0.0
            else:
                v = "" if v is None else str(v)[:1000]
            row[k] = v
        rows.append(row)
    return rows, data["meta"], build_totals(rows, "day")


def csv_text(rows: list[dict], delimiter: str = ",") -> str:
    if delimiter not in (",", ";"):
        raise ValueError("delimiter must be , or ;")
    buf = io.StringIO()
    w = csv.writer(buf, delimiter=delimiter, lineterminator="\r\n")
    w.writerow(HEADERS)
    for r in rows:
        line = []
        for k in FIELDS:
            v = r[k]
            if k == "hours":
                v = f"{v:.2f}".replace(".", ",") if delimiter == ";" else f"{v:.2f}"
            elif isinstance(v, str) and v[:1] in ("=", "+", "-", "@", "\t", "\r"):
                v = "'" + v  # keep Excel from running a title as a formula
            line.append(v)
        w.writerow(line)
    return buf.getvalue()


def _summary_sheet(rows: list[dict], meta: dict, totals: dict) -> dict:
    out: list[list] = []
    bold: list[int] = []

    def section(title, head, items):
        bold.append(len(out))
        out.append([title, None, None])
        out.append(list(head))
        bold.append(len(out) - 1)
        out.extend(items)
        out.append([None, None, None])

    hours_src, hours_state = defaultdict(float), defaultdict(float)
    for r in rows:
        hours_src[r["source"]] += r["hours"]
        hours_state[r["state"] or "(none)"] += r["hours"]
    by_day = Counter(r["date"] for r in rows)
    section("Per day", ("Date", "Items", "Hours"), [[d, by_day[d], h] for d, h in totals["hours_by_day"].items()])
    section("Per source", ("Source", "Items", "Hours"), [[SOURCE_NAMES.get(s, s), c, round(hours_src[s], 2)] for s, c in sorted(totals["by_source"].items())])
    section("Per state", ("State", "Items", "Hours"), [[s, c, round(hours_state[s], 2)] for s, c in sorted(totals["by_state"].items())])
    bold.append(len(out))
    out.append(["Total", totals["count"], totals["hours"]])
    out.append([f"Period {meta.get('from', '')} to {meta.get('to', '')}", None, None])
    return {"name": "Summary", "columns": [{"header": "Item", "width": 28}, {"header": "Items", "width": 10, "type": "number"}, {"header": "Hours", "width": 10, "type": "number"}],
            "rows": out, "freeze": True, "filter": False, "bold_rows": bold}


def tasks_sheet(rows: list[dict]) -> dict:
    types = ("date", "text", "text", "text", "text", "text", "text", "number", "text", "text", "text")
    widths = (12, 10, 14, 60, 14, 14, 24, 9, 44, 24, 44)
    cols = [{"header": h, "width": w, "type": t} for h, w, t in zip(HEADERS, widths, types)]
    return {"name": "Tasks", "columns": cols, "rows": [[r[k] for k in FIELDS] for r in rows], "freeze": True, "filter": True}


def check_out_path(path, fmt: str) -> Path:
    if not isinstance(path, str) or not path.strip() or "\0" in path or len(path) > 1000:
        raise ValueError("path must be a file path")
    p = Path(path).expanduser()
    if not p.is_absolute():
        raise ValueError("path must be absolute")
    if p.suffix.lower() != "." + fmt:
        raise ValueError(f"path must end in .{fmt}")
    if not p.parent.is_dir():
        raise ValueError("the folder does not exist")
    if p.is_dir():
        raise ValueError("path is a folder")
    return p


def report_export(req: dict) -> dict:
    fmt = req.get("format")
    if fmt not in FORMATS:
        raise ValueError("format must be xlsx or csv")
    p = check_out_path(req.get("path"), fmt)
    rows, meta, totals = _check_data(req.get("data"))
    if fmt == "csv":
        text = csv_text(rows, req.get("delimiter", ","))
        p.write_bytes(b"\xef\xbb\xbf" + text.encode("utf-8"))  # BOM so Excel reads UTF-8
        size = p.stat().st_size
    else:
        size = write_xlsx(p, [tasks_sheet(rows), _summary_sheet(rows, meta, totals)])
    return {"path": str(p), "bytes": size, "rows": len(rows)}


# -- Server mixin ---------------------------------------------------------------------------------
class ReportsMixin:
    def do_report_data(self, rid, req):
        parse_request(req)  # a bad request fails at once, before the thread starts
        root = self._connect_root({})
        self._bg(rid, lambda: report_data(req, root))

    def do_report_export(self, rid, req):
        self.reply(rid, **report_export(req))

