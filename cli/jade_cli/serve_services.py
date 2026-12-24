"""Engine requests for the Jira, Figma and Datadog cards of the desktop Connections page.

  jira_status {site, email, token}                       -> reply {connected, name, site}
  jira_issue {site, email, token, key}                   -> reply {issue}
  jira_my_issues {site, email, token}                    -> reply {issues}
  figma_status {token}                                   -> reply {connected, handle, email}
  figma_file {token, file, node?}                        -> reply {file}   (`file` is a link or a file key)
  figma_image {token, file, node?, dest_dir}             -> reply {path, bytes}   (PNG saved into dest_dir)
  datadog_status {site, api_key, app_key}                -> reply {connected, app_key_ok, site}
  datadog_monitors {site, api_key, app_key}              -> reply {monitors}
  datadog_logs {site, api_key, app_key, query, from?}    -> reply {logs}

The credentials come with EACH request from the desktop main process (which keeps them encrypted). This module never stores
them, never puts them in a reply and removes them from every error text. A secret is sent only to its own host over https:
`<site>.atlassian.net` (one label), `api.figma.com`, `api.<datadog site>`; redirects are never followed.
"""
from __future__ import annotations

import base64
import json
import re
import threading
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from .safety import redact

HTTP_TIMEOUT = 20
MAX_BODY = 4_000_000
MAX_IMAGE = 12_000_000
JIRA_HOST = re.compile(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.atlassian\.net$")
ISSUE_KEY = re.compile(r"^[A-Z][A-Z0-9_]{1,19}-\d{1,9}$")
FIGMA_KEY = re.compile(r"^[A-Za-z0-9]{10,40}$")
FIGMA_NODE = re.compile(r"^\d{1,10}[:-]\d{1,10}$")
DD_SITES = ("datadoghq.com", "datadoghq.eu", "us3.datadoghq.com", "us5.datadoghq.com", "ap1.datadoghq.com", "ap2.datadoghq.com", "ddog-gov.com")
# Web UI host of each site (us3, us5, ap1 and ap2 have no `app.` prefix).
DD_APP_HOST = {"datadoghq.com": "app.datadoghq.com", "datadoghq.eu": "app.datadoghq.eu", "ddog-gov.com": "app.ddog-gov.com"}
FROM_RE = re.compile(r"^now-(\d{1,2})m$")
IMAGE_HOST = re.compile(r"^[a-z0-9.-]+\.(amazonaws\.com|figma\.com)$")


class ServiceError(ValueError):
    pass


def _clip(v, n: int) -> str:
    s = "" if v is None else str(v)
    return s if len(s) <= n else s[:n] + "..."


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):  # a secret must never follow a redirect to another host
        return None


def _safe_url(url: str, host_ok) -> urllib.parse.ParseResult:
    p = urllib.parse.urlparse(url)
    if p.scheme != "https" or not host_ok(p.hostname) or p.username or p.password or p.port not in (None, 443):
        raise ServiceError("refusing to send the credentials to that address")
    return p


def http_json(method: str, url: str, headers: dict, host_ok, label: str, body=None):
    """One REST call with credentials in `headers`. Tests replace this function; it is the only place a secret leaves the process."""
    _safe_url(url, host_ok)
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Accept": "application/json", **({"Content-Type": "application/json"} if data else {}), **headers})
    try:
        with urllib.request.build_opener(_NoRedirect).open(req, timeout=HTTP_TIMEOUT) as r:
            raw = r.read(MAX_BODY + 1)
    except urllib.error.HTTPError as e:
        hint = {400: " (the request was not accepted)", 401: " (the credentials were not accepted or have expired)", 403: " (the credentials lack permission for this)", 404: " (not found)", 429: " (too many requests, try again later)"}.get(e.code, "")
        raise ServiceError(f"{label} answered {e.code}{hint}") from None
    except (urllib.error.URLError, OSError, TimeoutError):
        raise ServiceError(f"could not reach {label}") from None
    if len(raw) > MAX_BODY:
        raise ServiceError(f"{label} answer is too large")
    try:
        return json.loads(raw.decode("utf-8", "replace"))
    except ValueError:
        raise ServiceError(f"{label} did not answer with JSON (the credentials or the address may be wrong)") from None


def http_download(url: str, host_ok, label: str) -> bytes:
    """Fetches a rendered image. No credentials are sent. Tests replace this function."""
    _safe_url(url, host_ok)
    req = urllib.request.Request(url, headers={"Accept": "image/png"})
    try:
        with urllib.request.build_opener(_NoRedirect).open(req, timeout=HTTP_TIMEOUT) as r:
            raw = r.read(MAX_IMAGE + 1)
    except (urllib.error.URLError, OSError, TimeoutError):
        raise ServiceError(f"could not download the image from {label}") from None
    if len(raw) > MAX_IMAGE:
        raise ServiceError("the image is larger than 12 MB")
    return raw


def _guard(secrets: list[str], fn):
    """Runs `fn`; any error text loses every secret and anything key-like."""
    try:
        return fn()
    except ServiceError as e:
        msg = str(e)
    except Exception as e:  # noqa: BLE001 - one failed call must not kill the engine
        msg = f"{type(e).__name__}: {e}"
    for s in secrets:
        if s:
            msg = msg.replace(s, "[REDACTED]")
    raise ServiceError(redact(_clip(msg, 300))) from None


# -- Jira (Atlassian Cloud, REST v3) -------------------------------------------------------------------
def jira_base(site: str | None) -> str:
    """https://<name>.atlassian.net from 'name', 'name.atlassian.net' or a URL on that host. Anything else is refused."""
    v = (site or "").strip()
    if not v:
        raise ServiceError("Jira site is not set (for example https://your-company.atlassian.net)")
    if "://" not in v:
        v = "https://" + (v if "." in v else v + ".atlassian.net")
    p = urllib.parse.urlparse(v)
    host = (p.hostname or "").lower()
    if p.scheme != "https" or not JIRA_HOST.match(host) or p.username or p.password or p.port not in (None, 443):
        raise ServiceError("Jira site must be https://<name>.atlassian.net")
    return "https://" + host


def _jira_headers(email: str, token: str) -> dict:
    return {"Authorization": "Basic " + base64.b64encode(f"{email}:{token}".encode()).decode()}


def _jira_get(creds: dict, path: str, query: dict | None = None):
    base = jira_base(creds.get("site"))
    url = base + path + ("?" + urllib.parse.urlencode(query) if query else "")
    return http_json("GET", url, _jira_headers(creds["email"], creds["token"]), lambda h: bool(h) and bool(JIRA_HOST.match(h)), "Jira")


def adf_text(node, limit: int = 4000) -> str:
    """Plain text of an Atlassian Document Format value (or of a plain string)."""
    out: list[str] = []

    def walk(n, depth=0):
        if depth > 40:
            return
        if isinstance(n, list):
            for x in n:
                walk(x, depth + 1)
            return
        if not isinstance(n, dict):
            return
        t, attrs = n.get("type"), n.get("attrs") or {}
        if t == "text":
            out.append(str(n.get("text") or ""))
            return
        if t == "hardBreak":
            out.append("\n")
            return
        if t == "mention":
            out.append(str(attrs.get("text") or "@user"))
            return
        if t in ("inlineCard", "blockCard", "embedCard"):
            out.append(str(attrs.get("url") or ""))
            return
        if t in ("emoji",):
            out.append(str(attrs.get("text") or attrs.get("shortName") or ""))
            return
        if t == "listItem":
            out.append("\n- ")
        elif t in ("tableCell", "tableHeader"):
            out.append(" | ")
        elif t in ("paragraph", "heading", "codeBlock", "blockquote", "bulletList", "orderedList", "tableRow", "rule", "panel"):
            out.append("\n")
        walk(n.get("content"), depth + 1)
        if t in ("paragraph", "heading", "codeBlock", "tableRow"):
            out.append("\n")

    if isinstance(node, str):
        text = node
    else:
        walk(node)
        text = "".join(out)
    text = re.sub(r"[ \t\xa0]+", " ", text)
    text = re.sub(r"[ \t]*\n[ \t]*", "\n", text)
    text = re.sub(r"(?m)^- ?\n", "- ", text)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    return _clip(text, limit)


_AC_HEAD = re.compile(r"^\s*(?:#+\s*)?(?:acceptance criteria|crit[eÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â©]rios de aceite|crit[eÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â©]rios de aceita[cÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â§][aÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â£]o)\s*:?\s*$", re.I | re.M)


def split_acceptance(description: str) -> tuple[str, str]:
    """When the description holds an 'Acceptance criteria' heading, the text after it is the criteria."""
    m = _AC_HEAD.search(description or "")
    if not m:
        return (description or "").strip(), ""
    return description[: m.start()].strip(), description[m.end():].strip()


def shape_issue(raw: dict, base: str) -> dict:
    f = raw.get("fields") or {}
    names = raw.get("names") or {}
    sprint, acceptance = "", ""
    for fid, label in names.items():
        val = f.get(fid)
        if val in (None, "", [], {}):
            continue
        low = str(label).lower()
        if low == "sprint":
            items = val if isinstance(val, list) else [val]
            live = [s for s in items if isinstance(s, dict)]
            pick = next((s for s in live if s.get("state") == "active"), live[-1] if live else None)
            sprint = _clip((pick or {}).get("name"), 120)
        elif "acceptance criteria" in low or "critÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â©rios de aceite" in low or "criterios de aceite" in low:
            acceptance = adf_text(val, 3000)
    desc = adf_text(f.get("description"), 6000)
    if not acceptance:
        desc, acceptance = split_acceptance(desc)
    key = _clip(raw.get("key"), 40)

    def brief(i):
        i = i if isinstance(i, dict) else {}
        fi = i.get("fields") or {}
        return {"key": _clip(i.get("key"), 40), "summary": _clip(fi.get("summary"), 200), "status": _clip((fi.get("status") or {}).get("name"), 60)}

    links = []
    for l in f.get("issuelinks") or []:
        if not isinstance(l, dict):
            continue
        other = l.get("outwardIssue") or l.get("inwardIssue")
        if other:
            t = l.get("type") or {}
            links.append({"relation": _clip(t.get("outward") if l.get("outwardIssue") else t.get("inward"), 60), **brief(other)})
    return {"key": key, "summary": _clip(f.get("summary"), 300), "type": _clip((f.get("issuetype") or {}).get("name"), 60),
            "status": _clip((f.get("status") or {}).get("name"), 60), "assignee": _clip((f.get("assignee") or {}).get("displayName"), 120),
            "priority": _clip((f.get("priority") or {}).get("name"), 40), "sprint": sprint, "description": _clip(desc, 4000), "acceptance": _clip(acceptance, 3000),
            "subtasks": [brief(s) for s in (f.get("subtasks") or [])[:30]], "links": links[:30], "url": f"{base}/browse/{urllib.parse.quote(key)}"}


def jira_status(creds: dict) -> dict:
    base = jira_base(creds.get("site"))
    me = _jira_get(creds, "/rest/api/3/myself")
    return {"connected": True, "site": base, "name": _clip(me.get("displayName"), 120), "email": _clip(me.get("emailAddress"), 120)}


def jira_issue(creds: dict, key: str) -> dict:
    if not ISSUE_KEY.match(key or ""):
        raise ServiceError("an issue key looks like ABC-123")
    base = jira_base(creds.get("site"))
    raw = _jira_get(creds, "/rest/api/3/issue/" + urllib.parse.quote(key), {"fields": "*all", "expand": "names"})
    return shape_issue(raw, base)


MY_ISSUES_JQL = "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC"


def jira_my_issues(creds: dict) -> list[dict]:
    base = jira_base(creds.get("site"))
    res = _jira_get(creds, "/rest/api/3/search/jql", {"jql": MY_ISSUES_JQL, "maxResults": "50", "fields": "summary,status,issuetype,priority,updated"})
    out = []
    for i in (res.get("issues") or [])[:50]:
        if not isinstance(i, dict):
            continue
        f = i.get("fields") or {}
        key = _clip(i.get("key"), 40)
        out.append({"key": key, "summary": _clip(f.get("summary"), 300), "type": _clip((f.get("issuetype") or {}).get("name"), 60), "status": _clip((f.get("status") or {}).get("name"), 60),
                    "priority": _clip((f.get("priority") or {}).get("name"), 40), "updated": _clip(f.get("updated"), 40), "url": f"{base}/browse/{urllib.parse.quote(key)}"})
    return out


# -- Figma ------------------------------------------------------------------------------------------------
def _figma_get(token: str, path: str, query: dict | None = None):
    url = "https://api.figma.com" + path + ("?" + urllib.parse.urlencode(query) if query else "")
    return http_json("GET", url, {"X-Figma-Token": token}, lambda h: h == "api.figma.com", "Figma")


def parse_figma(file: str | None, node: str | None = None) -> tuple[str, str]:
    """(file key, node id with a colon) from a figma.com link or a bare key. The node can also come from the link's node-id."""
    v = (file or "").strip()
    n = (node or "").strip()
    if "://" in v:
        p = urllib.parse.urlparse(v)
        if p.scheme != "https" or (p.hostname or "").lower() not in ("www.figma.com", "figma.com"):
            raise ServiceError("that is not a figma.com link")
        m = re.match(r"^/(?:file|design|proto|board|make)/([A-Za-z0-9]{10,40})(?:/|$)", p.path)
        if not m:
            raise ServiceError("that Figma link has no file key")
        v = m.group(1)
        n = n or (urllib.parse.parse_qs(p.query).get("node-id") or [""])[0]
    if not FIGMA_KEY.match(v):
        raise ServiceError("a Figma file key has 10 to 40 letters and digits")
    if n:
        if not FIGMA_NODE.match(n):
            raise ServiceError("a Figma node looks like 12:34")
        n = n.replace("-", ":")
    return v, n


def figma_status(token: str) -> dict:
    me = _figma_get(token, "/v1/me")
    return {"connected": True, "handle": _clip(me.get("handle"), 120), "email": _clip(me.get("email"), 120)}


def _figma_render(token: str, key: str, node: str) -> str:
    res = _figma_get(token, "/v1/images/" + key, {"ids": node, "format": "png", "scale": "2"})
    url = (res.get("images") or {}).get(node) or ""
    if not url:
        return ""
    p = urllib.parse.urlparse(str(url))
    if p.scheme != "https" or not IMAGE_HOST.match((p.hostname or "").lower()):
        return ""
    return str(url)


def figma_file(token: str, file: str, node: str | None = None) -> dict:
    key, node = parse_figma(file, node)
    if node:
        res = _figma_get(token, "/v1/files/" + key + "/nodes", {"ids": node, "depth": "1"})
        doc = ((res.get("nodes") or {}).get(node) or {}).get("document") or {}
        meta = {"name": res.get("name"), "last_modified": res.get("lastModified"), "version": res.get("version")}
        pages = []
        target = {"id": node, "name": _clip(doc.get("name"), 200), "type": _clip(doc.get("type"), 30)}
        if not doc:
            raise ServiceError("that node was not found in the file")
    else:
        res = _figma_get(token, "/v1/files/" + key, {"depth": "2"})
        doc = res.get("document") or {}
        meta = {"name": res.get("name"), "last_modified": res.get("lastModified"), "version": res.get("version")}
        pages = [{"id": _clip(c.get("id"), 40), "name": _clip(c.get("name"), 200)} for c in (doc.get("children") or []) if isinstance(c, dict)][:50]
        first = next((f for p in (doc.get("children") or []) if isinstance(p, dict) for f in (p.get("children") or []) if isinstance(f, dict) and f.get("type") in ("FRAME", "COMPONENT", "SECTION")), None)
        target = {"id": _clip(first.get("id"), 40), "name": _clip(first.get("name"), 200), "type": _clip(first.get("type"), 30)} if first else {}
    render, render_error = "", ""
    if target.get("id"):
        try:
            render = _figma_render(token, key, target["id"])
            if not render:
                render_error = "Figma did not render this node"
        except ServiceError as e:
            render_error = str(e)
    link = f"https://www.figma.com/design/{key}" + (f"?node-id={target['id'].replace(':', '-')}" if target.get("id") else "")
    return {"key": key, "name": _clip(meta["name"], 200), "last_modified": _clip(meta["last_modified"], 40), "version": _clip(meta["version"], 40), "pages": pages,
            "node": target, "render_url": render, "render_error": render_error, "url": link}


def figma_image(token: str, file: str, node: str | None, dest_dir: str) -> dict:
    key, node = parse_figma(file, node)
    if not node:
        info = figma_file(token, file, None)
        node = (info.get("node") or {}).get("id") or ""
        if not node:
            raise ServiceError("this file has no frame to render; open a frame link")
    url = _figma_render(token, key, node)
    if not url:
        raise ServiceError("Figma did not render this node")
    raw = http_download(url, lambda h: bool(h) and bool(IMAGE_HOST.match(h)), "Figma")
    if not raw.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ServiceError("Figma did not return a PNG image")
    d = Path(dest_dir)
    if not d.is_absolute() or not d.is_dir():
        raise ServiceError("the attachments folder is not available")
    out = d / f"figma-{key}-{node.replace(':', '-')}.png"
    out.write_bytes(raw)
    return {"path": str(out), "bytes": len(raw)}


# -- Datadog ---------------------------------------------------------------------------------------------
def dd_site(site: str | None) -> str:
    v = (site or "").strip().lower()
    if v in DD_SITES:
        return v
    raise ServiceError("Datadog site must be one of: " + ", ".join(DD_SITES))


def _dd_headers(creds: dict) -> dict:
    return {"DD-API-KEY": creds["api_key"], "DD-APPLICATION-KEY": creds["app_key"]}


def _dd(creds: dict, method: str, path: str, query: dict | None = None, body=None):
    site = dd_site(creds.get("site"))
    host = "api." + site
    url = f"https://{host}{path}" + ("?" + urllib.parse.urlencode(query) if query else "")
    return http_json(method, url, _dd_headers(creds), lambda h: h == host, "Datadog", body)


def dd_ui(site: str) -> str:
    return DD_APP_HOST.get(site, site)


def datadog_status(creds: dict) -> dict:
    site = dd_site(creds.get("site"))
    res = _dd(creds, "GET", "/api/v1/validate")
    if not (isinstance(res, dict) and res.get("valid")):
        raise ServiceError("Datadog did not accept the API key")
    app_ok = True
    try:
        _dd(creds, "GET", "/api/v2/current_user")
    except ServiceError:
        app_ok = False
    return {"connected": True, "app_key_ok": app_ok, "site": site}


def datadog_monitors(creds: dict) -> list[dict]:
    site = dd_site(creds.get("site"))
    res = _dd(creds, "GET", "/api/v1/monitor", {"group_states": "alert,warn", "page_size": "100", "page": "0"})
    out = []
    for m in res if isinstance(res, list) else []:
        if not isinstance(m, dict) or m.get("overall_state") not in ("Alert", "Warn"):
            continue
        mid = m.get("id")
        out.append({"id": mid, "name": _clip(m.get("name"), 200), "status": _clip(m.get("overall_state"), 20), "type": _clip(m.get("type"), 40), "query": _clip(m.get("query"), 300),
                    "priority": m.get("priority") if isinstance(m.get("priority"), int) else None, "tags": [_clip(t, 60) for t in (m.get("tags") or [])[:5]],
                    "url": f"https://{dd_ui(site)}/monitors/{int(mid)}" if isinstance(mid, int) else ""})
    out.sort(key=lambda x: (x["status"] != "Alert", x["name"].lower()))
    return out[:50]


def _from(value) -> str:
    if value in (None, ""):
        return "now-15m"
    m = FROM_RE.match(str(value))
    if not m or not 1 <= int(m.group(1)) <= 15:
        raise ServiceError("from is now-1m up to now-15m")
    return str(value)


def datadog_logs(creds: dict, query: str, frm=None) -> list[dict]:
    q = (query or "").strip() or "*"
    res = _dd(creds, "POST", "/api/v2/logs/events/search", None,
              {"filter": {"query": q, "from": _from(frm), "to": "now"}, "sort": "-timestamp", "page": {"limit": 50}})
    out = []
    for e in (res.get("data") or [])[:50] if isinstance(res, dict) else []:
        a = (e or {}).get("attributes") or {}
        out.append({"timestamp": _clip(a.get("timestamp"), 40), "status": _clip(a.get("status"), 20), "service": _clip(a.get("service"), 80), "host": _clip(a.get("host"), 80),
                    "message": _clip(a.get("message"), 500)})
    return out


# -- Server mixin ---------------------------------------------------------------------------------------------
def _text(req: dict, key: str, limit: int = 2000, required: bool = True) -> str:
    v = req.get(key)
    if v is None and not required:
        return ""
    if not isinstance(v, str) or (required and not v.strip()) or len(v) > limit or re.search(r"[\x00-\x1f\x7f]", v):
        raise ValueError(f"{key} must be a short text" if required else f"{key} must be short text")
    return v.strip()


class ServicesMixin:
    def _svc(self, rid, creds_keys: tuple[str, ...], req: dict, fn) -> None:
        creds = {k: _text(req, k) for k in creds_keys}
        secrets = [creds[k] for k in creds_keys if k in ("token", "api_key", "app_key")]
        if "email" in creds and "token" in creds:  # the Basic header carries the pair
            secrets.append(base64.b64encode(f"{creds['email']}:{creds['token']}".encode()).decode())

        def work():
            try:
                self.reply(rid, **_guard(secrets, lambda: fn(creds)))
            except Exception as e:  # noqa: BLE001
                self.fail(rid, redact(_clip(str(e), 300)))
        threading.Thread(target=work, daemon=True, name="services").start()

    def do_jira_status(self, rid, req):
        self._svc(rid, ("site", "email", "token"), req, lambda c: jira_status(c))

    def do_jira_issue(self, rid, req):
        key = _text(req, "key", 40).upper()
        self._svc(rid, ("site", "email", "token"), req, lambda c: {"issue": jira_issue(c, key)})

    def do_jira_my_issues(self, rid, req):
        self._svc(rid, ("site", "email", "token"), req, lambda c: {"issues": jira_my_issues(c)})

    def do_figma_status(self, rid, req):
        self._svc(rid, ("token",), req, lambda c: figma_status(c["token"]))

    def do_figma_file(self, rid, req):
        f, n = _text(req, "file", 600), _text(req, "node", 40, False)
        self._svc(rid, ("token",), req, lambda c: {"file": figma_file(c["token"], f, n or None)})

    def do_figma_image(self, rid, req):
        f, n, d = _text(req, "file", 600), _text(req, "node", 40, False), _text(req, "dest_dir", 1000)
        self._svc(rid, ("token",), req, lambda c: figma_image(c["token"], f, n or None, d))

    def do_datadog_status(self, rid, req):
        self._svc(rid, ("site", "api_key", "app_key"), req, lambda c: datadog_status(c))

    def do_datadog_monitors(self, rid, req):
        self._svc(rid, ("site", "api_key", "app_key"), req, lambda c: {"monitors": datadog_monitors(c)})

    def do_datadog_logs(self, rid, req):
        q, fr = _text(req, "query", 500, False), _text(req, "from", 20, False)
        self._svc(rid, ("site", "api_key", "app_key"), req, lambda c: {"logs": datadog_logs(c, q, fr)})
