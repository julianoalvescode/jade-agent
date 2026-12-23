"""Engine requests for the desktop Connections page and the side-panel PR tab.

  gh_status {root?}                                -> reply {gh, repo, branch, pr, suggest}
  gh_checks {root?}                                -> reply {checks, summary}
  gh_pr_create {root?, title, body, draft, base}   -> reply {url}
  ado_status {org?, project?, pat_env?}            -> reply {configured, ...}   (never the token)
  ado_work_item {work_item_id, ...}                -> reply {item}   (`id` is the request id, so the number is work_item_id)
  ado_my_items {...}                               -> reply {items}
  ado_pr_status {root?, repo?, branch?, ...}       -> reply {found, pr}

GitHub goes through the user's own logged-in `gh` CLI: this module starts it with an argument list (no shell) and a
timeout, and never reads a token. Azure DevOps uses REST with a personal access token that is read ONLY from an
environment variable (default AZURE_DEVOPS_PAT, or the name the user sets). The token goes into the Authorization header
of requests to dev.azure.com / *.visualstudio.com and nowhere else: it is never returned, emitted or put in an error.
Every handler runs on its own thread so a slow `gh` call cannot stop the engine from answering approvals.
"""
from __future__ import annotations

import base64
import html
import json
import os
import re
import shutil
import subprocess
import threading
import urllib.error
import urllib.parse
import urllib.request
from html.parser import HTMLParser
from pathlib import Path

from .safety import redact

GH_TIMEOUT = 25
GIT_TIMEOUT = 10
HTTP_TIMEOUT = 20
MAX_BODY = 2_000_000
DEFAULT_PAT_ENV = "AZURE_DEVOPS_PAT"
ENV_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
BRANCH = re.compile(r"^[A-Za-z0-9._/@+-]{1,200}$")
API = "api-version=7.1"
VOTES = {10: "approved", 5: "approved with suggestions", 0: "no vote", -5: "waiting for author", -10: "rejected"}


# -- small helpers ------------------------------------------------------------------------------
def _clip(v, n: int) -> str:
    s = "" if v is None else str(v)
    return s if len(s) <= n else s[:n] + "..."


def _run(cmd: list[str], cwd: Path, timeout: int) -> tuple[int, str, str] | None:
    """Run a program without a shell. None when it is missing or times out."""
    env = {**os.environ, "GH_PROMPT_DISABLED": "1", "GH_NO_UPDATE_NOTIFIER": "1", "NO_COLOR": "1", "GIT_TERMINAL_PROMPT": "0", "GIT_OPTIONAL_LOCKS": "0"}
    try:
        r = subprocess.run(cmd, cwd=str(cwd), env=env, capture_output=True, timeout=timeout, check=False, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return r.returncode, r.stdout.decode("utf-8", "replace"), r.stderr.decode("utf-8", "replace")


def _git(root: Path, *args: str) -> str | None:
    res = _run(["git", "-c", "core.quotepath=off", *args], root, GIT_TIMEOUT)
    return res[1].strip() if res and res[0] == 0 else None


def _gh(root: Path, *args: str, timeout: int = GH_TIMEOUT):
    return _run(["gh", *args], root, timeout)


def _json(text: str):
    try:
        return json.loads(text)
    except ValueError:
        return None


def parse_remote(url: str | None) -> dict:
    """Which host and repo a git remote URL points to: provider github, azure or other."""
    out = {"provider": "other", "host": "", "repo": "", "org": "", "project": ""}
    u = (url or "").strip()
    if not u:
        return out
    m = re.match(r"^(?:ssh://)?[\w.-]+@([\w.-]+)[:/](.+)$", u)  # scp-like git@host:path
    if m:
        host, path = m.group(1).lower(), m.group(2)
    else:
        p = urllib.parse.urlparse(u)
        host, path = (p.hostname or "").lower(), p.path.lstrip("/")
    path = path.removesuffix(".git").strip("/")
    out["host"] = host
    if host in ("github.com", "www.github.com"):
        out.update(provider="github", repo=path)
    elif host == "dev.azure.com" or host.endswith(".visualstudio.com") or host.endswith("ssh.dev.azure.com") or host.startswith("vs-ssh."):
        parts = [urllib.parse.unquote(x) for x in path.split("/")]
        org = ""
        if host == "dev.azure.com":  # org/project/_git/repo
            org, parts = (parts[0], parts[1:]) if parts else ("", [])
        elif host.endswith(".visualstudio.com") and not host.startswith("vs-ssh."):
            org = host.split(".")[0]
        elif len(parts) >= 4 and parts[0] == "v3":  # ssh: v3/org/project/repo
            org, parts = parts[1], [parts[2], "_git", parts[3]]
        if "_git" in parts:
            i = parts.index("_git")
            out.update(provider="azure", org=org, project=parts[i - 1] if i else "", repo=parts[i + 1] if len(parts) > i + 1 else "")
        else:
            out["provider"] = "azure"
    return out


class _Text(HTMLParser):
    BREAKS = {"p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "ul", "ol"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag == "li":
            self.out.append("\n- ")
        elif tag in self.BREAKS:
            self.out.append("\n")

    def handle_endtag(self, tag):
        if tag in self.BREAKS:
            self.out.append("\n")

    def handle_data(self, data):
        self.out.append(data)


def html_to_text(src: str | None, limit: int = 4000) -> str:
    """Plain text of an Azure DevOps rich-text field (no markup survives)."""
    if not src:
        return ""
    p = _Text()
    try:
        p.feed(src)
        p.close()
    except Exception:  # noqa: BLE001 - broken markup must not fail the card
        return _clip(html.unescape(re.sub(r"<[^>]+>", " ", src)), limit)
    text = re.sub(r"[ \t\xa0]+", " ", "".join(p.out))
    text = re.sub(r"\n\s*\n+", "\n\n", text).strip()
    return _clip(text, limit)


# -- GitHub through gh --------------------------------------------------------------------------
def gh_logged_in(root: Path) -> tuple[bool, bool]:
    """(installed, logged in). `gh auth status` only reports; this code never sees the token."""
    if not shutil.which("gh"):
        return False, False
    res = _gh(root, "auth", "status", "--hostname", "github.com", timeout=15)
    return True, bool(res and res[0] == 0)


def suggest_pr(root: Path, branch: str) -> dict:
    """Title, body and base prefilled from the branch commits."""
    head = _git(root, "symbolic-ref", "--short", "refs/remotes/origin/HEAD") or ""
    base = head.split("/", 1)[1] if "/" in head else "main"
    log = _git(root, "log", "--no-merges", "--format=%s", f"origin/{base}..HEAD", "-n", "20") or ""
    subjects = [s for s in log.splitlines() if s.strip()]
    title = subjects[-1] if len(subjects) == 1 else (branch.replace("-", " ").replace("_", " ").split("/")[-1].strip().capitalize() or "Update")
    body = "\n".join(f"- {s}" for s in reversed(subjects))
    return {"base": base, "title": _clip(title, 200), "body": _clip(body, 4000), "commits": len(subjects)}


def gh_status(root: Path) -> dict:
    installed, logged = gh_logged_in(root)
    out: dict = {"gh": {"installed": installed, "logged_in": logged}, "repo": None, "branch": "", "pr": None, "suggest": None}
    inside = _git(root, "rev-parse", "--is-inside-work-tree")
    if inside != "true":
        out["repo"] = {"git": False}
        return out
    remote = parse_remote(_git(root, "remote", "get-url", "origin"))
    branch = _git(root, "rev-parse", "--abbrev-ref", "HEAD") or ""
    out["repo"] = {"git": True, **remote}
    out["branch"] = "" if branch == "HEAD" else branch
    if out["branch"]:
        out["suggest"] = suggest_pr(root, out["branch"])
    if installed and logged and remote["provider"] == "github" and out["branch"]:
        res = _gh(root, "pr", "view", "--json", "number,state,url,title,isDraft,reviewDecision,baseRefName,headRefName")
        data = _json(res[1]) if res and res[0] == 0 else None
        if isinstance(data, dict):
            out["pr"] = {"number": data.get("number"), "state": _clip(data.get("state"), 20), "url": _clip(data.get("url"), 500), "title": _clip(data.get("title"), 300),
                         "draft": bool(data.get("isDraft")), "review": _clip(data.get("reviewDecision"), 30), "base": _clip(data.get("baseRefName"), 100)}
    return out


def shape_checks(rows) -> dict:
    checks, tally = [], {"pass": 0, "fail": 0, "pending": 0, "other": 0}
    for r in rows if isinstance(rows, list) else []:
        if not isinstance(r, dict):
            continue
        bucket = _clip(r.get("bucket"), 20) or "other"
        tally[bucket if bucket in tally else "other"] += 1
        checks.append({"name": _clip(r.get("name"), 200), "state": _clip(r.get("state"), 30), "bucket": bucket, "url": _clip(r.get("link"), 500), "workflow": _clip(r.get("workflow"), 120)})
    return {"checks": checks[:100], "summary": tally}


def gh_checks(root: Path) -> dict:
    installed, logged = gh_logged_in(root)
    if not installed or not logged:
        raise ValueError("gh is not installed" if not installed else "gh is not logged in (run `gh auth login`)")
    res = _gh(root, "pr", "checks", "--json", "name,state,bucket,link,workflow")
    if res is None:
        raise ValueError("gh did not answer in time")
    data = _json(res[1])  # gh exits non-zero while checks fail or wait, but still prints the JSON
    if data is None:
        msg = (res[2] or res[1]).strip().splitlines()
        raise ValueError(redact(_clip(msg[0] if msg else "no checks", 200)))
    return shape_checks(data)


def gh_pr_create(root: Path, title: str, body: str, draft: bool, base: str | None) -> dict:
    installed, logged = gh_logged_in(root)
    if not installed or not logged:
        raise ValueError("gh is not installed" if not installed else "gh is not logged in (run `gh auth login`)")
    branch = _git(root, "rev-parse", "--abbrev-ref", "HEAD") or ""
    if not branch or branch == "HEAD":
        raise ValueError("check out a branch first")
    cmd = ["pr", "create", "--title", title, "--body", body]
    if draft:
        cmd.append("--draft")
    if base:
        cmd += ["--base", base]
    res = _gh(root, *cmd, timeout=60)
    if res is None:
        raise ValueError("gh did not answer in time")
    if res[0] != 0:
        msg = (res[2] or res[1]).strip().splitlines()
        raise ValueError(redact(_clip(" ".join(msg[-2:]) if msg else "gh could not create the pull request", 300)))
    urls = re.findall(r"https://\S+", res[1])
    return {"url": urls[-1] if urls else ""}


# -- Azure DevOps over REST -----------------------------------------------------------------------
class AdoError(ValueError):
    pass


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):  # the token must never follow a redirect to another host
        return None


def ado_host_ok(host: str | None) -> bool:
    h = (host or "").lower()
    return h == "dev.azure.com" or (h.endswith(".visualstudio.com") and len(h) > len(".visualstudio.com") and h.count(".") == 2)


def http_json(method: str, url: str, pat: str, body=None) -> dict:
    """One Azure DevOps REST call. Tests replace this function; it is the only place the token is used."""
    p = urllib.parse.urlparse(url)
    if p.scheme != "https" or not ado_host_ok(p.hostname) or p.username or (p.port not in (None, 443)):
        raise AdoError("refusing to send the token to that address")
    auth = base64.b64encode(f":{pat}".encode()).decode()
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Authorization": "Basic " + auth, "Accept": "application/json", "Content-Type": "application/json"})
    try:
        with urllib.request.build_opener(_NoRedirect).open(req, timeout=HTTP_TIMEOUT) as r:
            raw = r.read(MAX_BODY + 1)
    except urllib.error.HTTPError as e:
        hint = {401: " (the token was not accepted or has expired)", 403: " (the token lacks permission for this)", 404: " (not found)"}.get(e.code, "")
        raise AdoError(f"Azure DevOps answered {e.code}{hint}") from None
    except (urllib.error.URLError, OSError, TimeoutError):
        raise AdoError("could not reach Azure DevOps") from None
    if len(raw) > MAX_BODY:
        raise AdoError("Azure DevOps answer is too large")
    try:
        return json.loads(raw.decode("utf-8", "replace"))
    except ValueError:
        raise AdoError("Azure DevOps did not answer with JSON (the token may be wrong)") from None


def project_file(root: Path) -> dict:
    try:
        data = json.loads((root / "jade.project.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def parse_org(value: str | None) -> str:
    """Organization name from 'Org', 'https://dev.azure.com/Org[/Project]' or 'https://Org.visualstudio.com'."""
    v = (value or "").strip()
    if not v:
        return ""
    if "://" not in v:
        return v if re.match(r"^[\w.-]{1,64}$", v) else ""
    p = urllib.parse.urlparse(v)
    if p.scheme != "https" or not ado_host_ok(p.hostname):
        return ""
    if p.hostname.lower() == "dev.azure.com":
        first = p.path.strip("/").split("/")[0]
        return urllib.parse.unquote(first) if re.match(r"^[\w.%-]{1,64}$", first) else ""
    return p.hostname.split(".")[0]


def ado_target(root: Path, req: dict, remote: dict | None = None) -> dict:
    """Org, project and the env var that holds the token. The token itself is only read in `ado_pat`."""
    boards = project_file(root).get("boards") or {}
    boards = boards if isinstance(boards, dict) else {}
    remote = remote or {}
    org = parse_org(req.get("org")) or (remote.get("org") or "") or parse_org(boards.get("organizationUrl"))
    project = (req.get("project") or "").strip() or (remote.get("project") or "") or str(boards.get("project") or "").strip()
    env = req.get("pat_env") or DEFAULT_PAT_ENV
    if not isinstance(env, str) or not ENV_NAME.match(env):
        raise ValueError("pat_env must be an environment variable name")
    return {"org": org, "project": project[:100], "pat_env": env}


def ado_pat(target: dict) -> str:
    pat = os.environ.get(target["pat_env"], "").strip()
    if not pat:
        raise AdoError(f"Set the environment variable {target['pat_env']} to an Azure DevOps personal access token, then restart Jade.")
    return pat


def _need_org(t: dict, project: bool = True) -> None:
    if not t["org"]:
        raise AdoError("Azure DevOps organization is not set (boards.organizationUrl in jade.project.json, or Settings > Connections).")
    if project and not t["project"]:
        raise AdoError("Azure DevOps project is not set (boards.project in jade.project.json, or Settings > Connections).")


def _base(t: dict) -> str:
    return "https://dev.azure.com/" + urllib.parse.quote(t["org"], safe="")


def _call(t: dict, method: str, url: str, body=None) -> dict:
    pat = ado_pat(t)
    try:
        return http_json(method, url, pat, body)
    except AdoError as e:
        raise AdoError(redact(str(e).replace(pat, "[REDACTED]"))) from None


def _name(v) -> str:
    if isinstance(v, dict):
        return _clip(v.get("displayName") or v.get("uniqueName"), 120)
    return _clip(v, 120)


def shape_item(raw: dict, t: dict) -> dict:
    f = raw.get("fields") or {}
    parent, children = None, []
    for r in raw.get("relations") or []:
        m = re.search(r"/workItems/(\d+)$", str(r.get("url", "")), re.I)
        if not m:
            continue
        if r.get("rel") == "System.LinkTypes.Hierarchy-Reverse":
            parent = int(m.group(1))
        elif r.get("rel") == "System.LinkTypes.Hierarchy-Forward":
            children.append(int(m.group(1)))
    wid = raw.get("id")
    project = f.get("System.TeamProject") or t["project"]
    return {"id": wid, "title": _clip(f.get("System.Title"), 300), "type": _clip(f.get("System.WorkItemType"), 60), "state": _clip(f.get("System.State"), 60),
            "assigned_to": _name(f.get("System.AssignedTo")), "area": _clip(f.get("System.AreaPath"), 200), "iteration": _clip(f.get("System.IterationPath"), 200),
            "description": html_to_text(f.get("System.Description")), "acceptance": html_to_text(f.get("Microsoft.VSTS.Common.AcceptanceCriteria")),
            "parent": parent, "children": children[:50],
            "url": f"{_base(t)}/{urllib.parse.quote(str(project), safe='')}/_workitems/edit/{wid}"}


def ado_work_item(t: dict, wid: int) -> dict:
    _need_org(t, project=False)
    raw = _call(t, "GET", f"{_base(t)}/_apis/wit/workitems/{int(wid)}?$expand=relations&{API}")
    return shape_item(raw, t)


MY_ITEMS_WIQL = ("SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = @Me AND [System.State] NOT IN ('Closed', 'Removed') "
                 "AND [System.TeamProject] = @project ORDER BY [System.ChangedDate] DESC")


def ado_my_items(t: dict) -> list[dict]:
    _need_org(t)
    proj = urllib.parse.quote(t["project"], safe="")
    res = _call(t, "POST", f"{_base(t)}/{proj}/_apis/wit/wiql?$top=50&{API}", {"query": MY_ITEMS_WIQL})
    ids = [w["id"] for w in (res.get("workItems") or []) if isinstance(w, dict) and isinstance(w.get("id"), int)][:50]
    if not ids:
        return []
    fields = ["System.Id", "System.Title", "System.WorkItemType", "System.State", "System.TeamProject", "System.ChangedDate"]
    batch = _call(t, "POST", f"{_base(t)}/_apis/wit/workitemsbatch?{API}", {"ids": ids, "fields": fields})
    by_id = {w.get("id"): w for w in batch.get("value") or [] if isinstance(w, dict)}
    out = []
    for i in ids:
        w = by_id.get(i)
        if w:
            f = w.get("fields") or {}
            out.append({"id": i, "title": _clip(f.get("System.Title"), 300), "type": _clip(f.get("System.WorkItemType"), 60), "state": _clip(f.get("System.State"), 60),
                        "changed": _clip(f.get("System.ChangedDate"), 40), "url": f"{_base(t)}/{urllib.parse.quote(str(f.get('System.TeamProject') or t['project']), safe='')}/_workitems/edit/{i}"})
    return out


def shape_pr(pr: dict, policies: list | None, t: dict) -> dict:
    reviewers = [{"name": _name(r), "vote": r.get("vote", 0), "vote_text": VOTES.get(r.get("vote", 0), "no vote"), "required": bool(r.get("isRequired"))}
                 for r in pr.get("reviewers") or [] if isinstance(r, dict)][:30]
    pols = []
    for p in policies or []:
        cfg = (p.get("configuration") or {}) if isinstance(p, dict) else {}
        kind = _clip(((cfg.get("type") or {}).get("displayName")), 80)
        pols.append({"name": kind or "Policy", "status": _clip(p.get("status"), 30), "blocking": bool(cfg.get("isBlocking"))})
    builds = [p for p in pols if "build" in p["name"].lower()]
    build = ("failed" if any(p["status"] in ("rejected", "broken") for p in builds) else "running" if any(p["status"] in ("running", "queued") for p in builds)
             else "passed" if builds and all(p["status"] in ("approved", "notApplicable") for p in builds) else "none")
    repo = pr.get("repository") or {}
    project = (repo.get("project") or {}).get("name") or t["project"]
    pid = pr.get("pullRequestId")
    return {"id": pid, "title": _clip(pr.get("title"), 300), "status": _clip(pr.get("status"), 20), "draft": bool(pr.get("isDraft")),
            "merge": _clip(pr.get("mergeStatus"), 30), "source": _clip(str(pr.get("sourceRefName", "")).removeprefix("refs/heads/"), 200),
            "target": _clip(str(pr.get("targetRefName", "")).removeprefix("refs/heads/"), 200), "reviewers": reviewers, "policies": pols[:30], "build": build,
            "url": f"{_base(t)}/{urllib.parse.quote(str(project), safe='')}/_git/{urllib.parse.quote(str(repo.get('name') or ''), safe='')}/pullrequest/{pid}"}


def ado_pr_status(t: dict, repo: str, branch: str) -> dict:
    _need_org(t)
    if not repo or not branch:
        return {"found": False, "reason": "no repository or branch"}
    proj = urllib.parse.quote(t["project"], safe="")
    q = urllib.parse.urlencode({"searchCriteria.sourceRefName": "refs/heads/" + branch, "searchCriteria.status": "all", "$top": "1", "api-version": "7.1"})
    res = _call(t, "GET", f"{_base(t)}/{proj}/_apis/git/repositories/{urllib.parse.quote(repo, safe='')}/pullrequests?{q}")
    prs = res.get("value") or []
    if not prs:
        return {"found": False, "reason": "no pull request for this branch"}
    pr = prs[0]
    policies = None
    pid, project_id = pr.get("pullRequestId"), ((pr.get("repository") or {}).get("project") or {}).get("id")
    if pid and project_id:
        try:  # policies are extra: a missing permission must not hide the PR itself
            ev = _call(t, "GET", f"{_base(t)}/{proj}/_apis/policy/evaluations?artifactId=vstfs:///CodeReview/CodeReviewId/{project_id}/{pid}&api-version=7.1-preview.1")
            policies = ev.get("value") or []
        except AdoError:
            policies = None
    return {"found": True, "pr": shape_pr(pr, policies, t)}


def ado_status(t: dict) -> dict:
    """Connected means: organization, project and the env var are all there. The value is never read into the reply."""
    return {"org": t["org"], "project": t["project"], "pat_env": t["pat_env"], "token_present": bool(os.environ.get(t["pat_env"], "").strip()),
            "configured": bool(t["org"] and t["project"])}


# -- Server mixin ---------------------------------------------------------------------------------------
def _flag(req: dict, key: str) -> bool:
    v = req.get(key, False)
    if not isinstance(v, bool):
        raise ValueError(f"{key} must be true or false")
    return v


class ConnectMixin:
    def _connect_root(self, req: dict) -> Path:
        rt = getattr(self, "rt", None)
        if rt is not None and getattr(rt, "root", None):
            from .serve_panel import session_root
            return session_root(self, req)
        return self._root(req)

    def _bg(self, rid, fn) -> None:
        """Run `fn` (returns the reply fields) off the request loop; errors go back as a normal error event."""
        def work():
            try:
                self.reply(rid, **fn())
            except Exception as e:  # noqa: BLE001 - one failed call must not kill the engine
                self.fail(rid, redact(_clip(f"{e}" if isinstance(e, ValueError) else f"{type(e).__name__}: {e}", 400)))
        threading.Thread(target=work, daemon=True, name="connect").start()

    def do_gh_status(self, rid, req):
        root = self._connect_root(req)
        self._bg(rid, lambda: gh_status(root))

    def do_gh_checks(self, rid, req):
        root = self._connect_root(req)
        self._bg(rid, lambda: gh_checks(root))

    def do_gh_pr_create(self, rid, req):
        root = self._connect_root(req)
        title, body = req.get("title"), req.get("body", "")
        if not isinstance(title, str) or not title.strip() or len(title) > 256 or "\0" in title or "\n" in title:
            raise ValueError("title must be one line of 1 to 256 characters")
        if not isinstance(body, str) or len(body) > 20000 or "\0" in body:
            raise ValueError("body must be text up to 20000 characters")
        draft = _flag(req, "draft")
        base = req.get("base")
        if base is not None and base != "" and (not isinstance(base, str) or not BRANCH.match(base) or base.startswith("-")):
            raise ValueError("base is not a valid branch name")
        self._bg(rid, lambda: gh_pr_create(root, title.strip(), body, draft, base or None))

    def _ado_req(self, req: dict, remote: dict | None = None) -> dict:
        for k in ("org", "project", "pat_env"):
            v = req.get(k)
            if v is not None and (not isinstance(v, str) or len(v) > 200 or "\0" in v):
                raise ValueError(f"{k} must be a short string")
        return ado_target(self._connect_root(req), req, remote)

    def do_ado_status(self, rid, req):
        t = self._ado_req(req)
        self.reply(rid, **ado_status(t))

    def do_ado_work_item(self, rid, req):
        wid = req.get("work_item_id")
        if isinstance(wid, bool) or not isinstance(wid, int) or not 1 <= wid <= 2_000_000_000:
            raise ValueError("work_item_id must be a positive work item number")
        t = self._ado_req(req)
        self._bg(rid, lambda: {"item": ado_work_item(t, wid)})

    def do_ado_my_items(self, rid, req):
        t = self._ado_req(req)
        self._bg(rid, lambda: {"items": ado_my_items(t)})

    def do_ado_pr_status(self, rid, req):
        root = self._connect_root(req)
        repo, branch = req.get("repo"), req.get("branch")
        for k, v in (("repo", repo), ("branch", branch)):
            if v is not None and (not isinstance(v, str) or not v or len(v) > 200 or "\0" in v):
                raise ValueError(f"{k} must be a short string")
        if branch is not None and not BRANCH.match(branch):
            raise ValueError("branch is not a valid branch name")
        remote = parse_remote(_git(root, "remote", "get-url", "origin"))
        t = ado_target(root, {k: req.get(k) for k in ("org", "project", "pat_env")}, remote if remote["provider"] == "azure" else None)
        repo = repo or remote.get("repo") or ""
        cur = _git(root, "rev-parse", "--abbrev-ref", "HEAD") or ""
        branch = branch or ("" if cur == "HEAD" else cur)
        self._bg(rid, lambda: ado_pr_status(t, repo, branch))
