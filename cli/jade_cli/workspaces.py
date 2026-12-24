"""Workspaces: one isolated git worktree and branch per task, kept in a small registry.

A workspace is a folder under <config>/worktrees/ws/<project>/<name>. For one repository it is that repository's worktree. For a
parent folder that holds several repositories it is a folder with one worktree per repository, all on the same branch name, and the
session root is the parent (the agent can work across them). Everything here is standard library + git, started with an argument
list (no shell), a timeout and switches that stop repo config from running programs.

Safety: the registry only ever names folders under the `ws` base; merge, archive and delete work from the registry id, never from a
path the caller sends. Nothing pushes except `push_branch`, which the app calls only after the user confirms. A merge needs the base
branch checked out and clean in the original repository. Archiving keeps the branch; deleting a branch needs the worktree gone first.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import time
import uuid
from pathlib import Path

from . import config as cfgmod
from .safety import redact
from .serve_review import run_git

NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._-]{0,59}$")
REF_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$")
ID_RE = re.compile(r"^[0-9a-f]{12}$")
MAX_WORKSPACES = 100
MAX_REPOS = 20
MAX_FILES = 40
SKIP = {"node_modules", ".git", "__pycache__", ".venv", "venv", "dist", "build", ".jade"}


class WorkspaceError(ValueError):
    pass


# -- registry ---------------------------------------------------------------------
def ws_base() -> Path:
    return (cfgmod.config_dir() / "worktrees" / "ws").resolve()


def _registry_path() -> Path:
    return cfgmod.config_dir() / "workspaces.json"


def load() -> list[dict]:
    try:
        data = json.loads(_registry_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return [e for e in data if isinstance(e, dict) and isinstance(e.get("id"), str) and ID_RE.match(e["id"])] if isinstance(data, list) else []


def save(entries: list[dict]) -> None:
    p = _registry_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(p.parent), prefix=".ws-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(entries, fh, indent=1)
        os.replace(tmp, p)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def find(entries: list[dict], wid) -> dict:
    if not isinstance(wid, str) or not ID_RE.match(wid):
        raise WorkspaceError("workspace id is not valid")
    for e in entries:
        if e["id"] == wid:
            return e
    raise WorkspaceError("that workspace no longer exists")


def _inside(child: Path, parent: Path) -> bool:
    return child == parent or parent in child.parents


def _text(b: bytes) -> str:
    return b.decode("utf-8", "replace").strip()


def _git(args: list[str], cwd: Path, data: bytes | None = None) -> tuple[int, str, str]:
    rc, out, err = run_git(args, cwd, data)
    return rc, _text(out), err


def slug(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return s[:40] or "task"


def clean_name(name) -> str:
    if not isinstance(name, str) or not NAME_RE.match(name.strip()):
        raise WorkspaceError("name must be 1 to 60 letters, digits, spaces, dots, dashes or underscores")
    return name.strip()


def clean_ref(ref, what="base") -> str:
    if not isinstance(ref, str) or not REF_RE.match(ref) or ".." in ref or ref.endswith(("/", ".lock")) or "//" in ref:
        raise WorkspaceError(f"{what} is not a valid branch name")
    return ref


# -- repositories -------------------------------------------------------------------
def top_of(folder: Path) -> Path | None:
    rc, out, _ = _git(["rev-parse", "--show-toplevel"], folder)
    return Path(out).resolve() if rc == 0 and out else None


def current_branch(repo: Path) -> str:
    rc, out, _ = _git(["symbolic-ref", "--short", "-q", "HEAD"], repo)
    return out if rc == 0 else ""


def branches(repo: Path) -> list[str]:
    rc, out, _ = _git(["for-each-ref", "--format=%(refname:short)", "refs/heads"], repo)
    return [b for b in out.splitlines() if b][:200] if rc == 0 else []


def scan_repos(parent: Path) -> list[Path]:
    """Direct sub-folders of `parent` that are the top of a git repository (the parent itself is not one)."""
    found: list[Path] = []
    try:
        names = sorted(os.listdir(parent), key=str.lower)
    except OSError:
        return found
    for n in names:
        p = parent / n
        if n in SKIP or n.startswith(".") or p.is_symlink() or not p.is_dir():
            continue
        if (p / ".git").exists():
            found.append(p.resolve())
            if len(found) >= MAX_REPOS:
                break
    return found


SCAN_MAX = 200
SCAN_SECONDS = 15.0


def _git_head(entry: Path) -> tuple[str, bool]:
    """(branch, is_worktree) read from `<entry>/.git` without running git. A `.git` file ("gitdir: ...") is a linked worktree or a submodule."""
    dot, is_wt, head = entry / ".git", False, None
    try:
        if dot.is_file():
            is_wt = True
            line = dot.read_text(encoding="utf-8", errors="replace")[:1024].strip()
            if line.startswith("gitdir:"):
                gd = Path(line[7:].strip())
                head = (gd if gd.is_absolute() else entry / gd) / "HEAD"
        else:
            head = dot / "HEAD"
        text = head.read_text(encoding="utf-8", errors="replace")[:512].strip() if head else ""
    except OSError:
        return "", is_wt
    if text.startswith("ref:"):
        return text[4:].strip().removeprefix("refs/heads/"), is_wt
    return ("(detached)" if text else ""), is_wt


def scan_workspace(root: Path, depth: int = 1, cap: int = SCAN_MAX, seconds: float = SCAN_SECONDS) -> dict:
    """Repositories inside a folder: [{name, path, branch, isWorktree}], sorted by name. `isRepo` is true when the folder itself has a `.git`
    (then nothing is scanned). A repository is a folder with a `.git` directory or file; it is not searched further. Hidden folders,
    SKIP folders and symlinks are never entered, so a link loop cannot trap the walk. Stops at `cap` repositories or after `seconds`
    (`truncated` is then true). Standard library only, no git process."""
    root = Path(root).resolve()
    if not root.is_dir():
        raise ValueError("root is not a folder")
    if (root / ".git").exists():
        return {"root": str(root), "isRepo": True, "repos": [], "truncated": False}
    depth = max(1, min(int(depth), 2))
    deadline = time.monotonic() + seconds
    found: list[dict] = []
    truncated = False
    level = [root]
    for _ in range(depth):
        nxt: list[Path] = []
        for parent in level:
            try:
                names = sorted(os.listdir(parent), key=str.lower)
            except OSError:
                continue
            for n in names:
                if time.monotonic() > deadline or len(found) >= cap:
                    truncated = True
                    break
                p = parent / n
                if n in SKIP or n.startswith(".") or p.is_symlink() or not p.is_dir():
                    continue
                if (p / ".git").exists():
                    branch, is_wt = _git_head(p)
                    found.append({"name": n, "path": str(p), "branch": branch, "isWorktree": is_wt})
                else:
                    nxt.append(p)
            if truncated:
                break
        if truncated:
            break
        level = nxt
    found.sort(key=lambda r: (r["name"].lower(), r["path"]))
    return {"root": str(root), "isRepo": False, "repos": found, "truncated": truncated}


def _status(path: Path) -> list[dict]:
    from .serve_panel import parse_status
    rc, out, _ = run_git(["status", "--porcelain", "-z", "-uall"], path)
    return parse_status(out.decode("utf-8", "replace")) if rc == 0 else []


def repos_status(root: Path) -> dict:
    """Per-repository git status of a folder: itself when it is a repository, else its direct child repositories."""
    top = top_of(root)
    repos = [top] if top is not None else scan_repos(root)
    rows = []
    for r in repos:
        files = _status(r)
        rows.append({"name": r.name, "path": str(r), "branch": current_branch(r) or "(detached)", "changed": len(files),
                     "files": [{"path": f["path"], "letter": f["letter"], "status": f["status"]} for f in files[:MAX_FILES]],
                     "truncated": len(files) > MAX_FILES})
    return {"root": str(root), "multi": top is None and len(rows) > 0, "repos": rows}


# -- create ---------------------------------------------------------------------------
def _members_for(root: Path) -> tuple[list[tuple[str, Path]], str]:
    """[(member folder name, repo top)] and the project key. One repository -> [('', top)]."""
    top = top_of(root)
    if top is not None:
        return [("", top)], str(top)
    repos = scan_repos(root)
    if not repos:
        raise WorkspaceError("that folder is not a git repository and holds no repositories")
    return [(r.name, r) for r in repos], str(root.resolve())


def create(root: Path, name, base=None) -> dict:
    name = clean_name(name)
    entries = load()
    if len([e for e in entries if not e.get("archived")]) >= MAX_WORKSPACES:
        raise WorkspaceError(f"you can keep up to {MAX_WORKSPACES} workspaces; archive some first")
    members, project = _members_for(root)
    base = clean_ref(base) if base else None
    s = slug(name)
    key = f"{slug(Path(project).name)}-{hashlib.sha1(project.encode('utf-8', 'replace')).hexdigest()[:6]}"
    taken = {Path(e["path"]).name for e in entries if e.get("project") == project}
    folder, n = s, 2
    while folder in taken or (ws_base() / key / folder).exists():
        folder, n = f"{s}-{n}", n + 1
    wt_root = ws_base() / key / folder
    branch = "jade/" + folder
    for _n, repo in members:
        rc, _o, _e = _git(["show-ref", "--verify", "--quiet", "refs/heads/" + branch], repo)
        if rc == 0:
            raise WorkspaceError(f"the branch {branch} already exists in {repo.name}; pick another name")
        if not (_git(["rev-parse", "--verify", "-q", "HEAD"], repo)[0] == 0):
            raise WorkspaceError(f"{repo.name} has no commit yet; commit once before creating a workspace")
    made: list[dict] = []
    try:
        for mname, repo in members:
            mbase = base if base and _git(["rev-parse", "--verify", "-q", base + "^{commit}"], repo)[0] == 0 else None
            if base and mbase is None and len(members) == 1:
                raise WorkspaceError(f"the base branch {base} does not exist")
            mbase = mbase or current_branch(repo)
            if not mbase:
                raise WorkspaceError(f"{repo.name} is on a detached HEAD; check out a branch first")
            dest = wt_root / mname if mname else wt_root
            dest.parent.mkdir(parents=True, exist_ok=True)
            rc, _o, err = _git(["worktree", "add", "-b", branch, str(dest), mbase], repo)
            if rc != 0:
                raise WorkspaceError("git could not create the worktree: " + redact(err)[:240])
            made.append({"name": mname, "repo": str(repo), "path": str(dest.resolve()), "base": mbase})
    except Exception:
        for m in made:  # undo what was made so a half-built workspace never stays
            _git(["worktree", "remove", "--force", m["path"]], Path(m["repo"]))
            _git(["branch", "-D", branch], Path(m["repo"]))
        raise
    now = time.time()
    entry = {"id": uuid.uuid4().hex[:12], "name": name, "project": project, "branch": branch, "path": str(wt_root.resolve()), "members": made,
             "multi": len(members) > 1 or bool(members[0][0]), "created": now, "touched": now, "archived": False}
    entries.append(entry)
    save(entries)
    return entry


# -- facts about one workspace -----------------------------------------------------------
def _member_facts(e: dict, m: dict) -> dict:
    path, repo = Path(m["path"]), Path(m["repo"])
    out = {"name": m["name"], "base": m["base"], "exists": path.is_dir(), "changed": 0, "ahead": 0, "merged": False, "last": 0.0, "files": []}
    files = _status(path) if out["exists"] else []
    out["changed"] = len(files)
    out["files"] = [{"path": f["path"], "letter": f["letter"]} for f in files[:MAX_FILES]]
    rc, o, _ = _git(["rev-list", "--count", f"{m['base']}..{e['branch']}"], repo)
    out["ahead"] = int(o) if rc == 0 and o.isdigit() else 0
    out["merged"] = out["ahead"] == 0 and _git(["merge-base", "--is-ancestor", e["branch"], m["base"]], repo)[0] == 0
    rc, o, _ = _git(["log", "-1", "--format=%ct", e["branch"]], repo)
    last = float(o) if rc == 0 and o.replace(".", "", 1).isdigit() else 0.0
    for f in files[:MAX_FILES]:
        try:
            last = max(last, (path / f["path"]).stat().st_mtime)
        except OSError:
            pass
    out["last"] = last
    return out


def facts(e: dict) -> dict:
    ms = [_member_facts(e, m) for m in e["members"]]
    alive = [m for m in ms if m["exists"]]
    last = max([m["last"] for m in ms] + [float(e.get("touched") or 0), float(e.get("created") or 0)])
    return {"id": e["id"], "name": e["name"], "project": e["project"], "projectName": Path(e["project"]).name, "branch": e["branch"], "path": e["path"],
            "base": e["members"][0]["base"] if e["members"] else "", "multi": bool(e.get("multi")), "archived": bool(e.get("archived")),
            "created": e.get("created", 0), "mergedAt": e.get("merged_at", 0), "last": last, "exists": bool(alive),
            "changed": sum(m["changed"] for m in ms), "ahead": sum(m["ahead"] for m in ms),
            "merged": bool(ms) and all(m["merged"] for m in ms),
            "repos": [{"name": m["name"] or Path(e["project"]).name, "changed": m["changed"], "ahead": m["ahead"], "files": m["files"]} for m in ms]}


def list_all() -> list[dict]:
    return sorted((facts(e) for e in load()), key=lambda f: f["last"], reverse=True)


def touch(wid) -> None:
    entries = load()
    find(entries, wid)["touched"] = time.time()
    save(entries)


# -- merge -----------------------------------------------------------------------------------
def _merge_member(e: dict, m: dict, do_it: bool, commit: bool) -> dict:
    repo, wt, branch, base = Path(m["repo"]), Path(m["path"]), e["branch"], m["base"]
    label = m["name"] or repo.name
    res = {"repo": label, "ok": False, "conflicts": [], "detail": "", "ahead": 0, "merged": False}
    if not wt.is_dir():
        res["detail"] = "the worktree is gone"
        return res
    if _status(wt):
        if not commit:
            res["detail"] = f"{label} has uncommitted changes; commit them to merge"
            res["dirty"] = True
            return res
        if do_it:
            rc, _o, err = _git(["add", "-A"], wt)
            rc2, _o2, err2 = _git(["commit", "-q", "-m", f"Workspace {e['name']}: save changes"], wt) if rc == 0 else (rc, "", err)
            if rc2 != 0:
                res["detail"] = "git could not commit the workspace changes: " + redact(err2)[:200]
                return res
    rc, o, _ = _git(["rev-list", "--count", f"{base}..{branch}"], repo)
    res["ahead"] = int(o) if rc == 0 and o.isdigit() else 0
    if not do_it and res["ahead"] == 0 and commit and _status(wt):
        res["ahead"] = 1  # the changes would be committed first
    if res["ahead"] == 0:
        res["ok"], res["merged"], res["detail"] = True, True, "nothing to merge"
        return res
    if current_branch(repo) != base:
        res["detail"] = f"check out {base} in {repo.name} first (it is on {current_branch(repo) or 'a detached HEAD'})"
        return res
    rc, o, _ = _git(["status", "--porcelain", "--untracked-files=no"], repo)
    if rc != 0 or o:
        res["detail"] = f"{repo.name} has uncommitted changes on {base}; commit or stash them first"
        return res
    rc, out, err = _git(["merge-tree", "--write-tree", "--name-only", "--no-messages", base, branch], repo)
    if rc == 0:
        res["ok"] = True
    elif rc == 1:
        res["conflicts"] = [ln for ln in out.splitlines()[1:] if ln][:50]
        res["detail"] = "the branches conflict in " + ", ".join(res["conflicts"][:5]) if res["conflicts"] else "the branches conflict"
        return res
    else:  # an older git without merge-tree --write-tree: check the patch the way the sub-agent merge does
        rc, patch, _e = run_git(["diff", "--binary", "--no-color", "--no-ext-diff", f"{base}...{branch}"], repo)
        rc2, _o2, err2 = run_git(["apply", "--check"], repo, patch)
        if rc != 0 or rc2 != 0:
            res["detail"] = "the changes do not apply cleanly: " + redact((err2 or "").splitlines()[-1] if err2 else "")[:200]
            return res
        res["ok"] = True
    if not do_it:
        res["detail"] = f"{res['ahead']} commit{'s' if res['ahead'] != 1 else ''} merge cleanly into {base}"
        return res
    rc, _o, err = _git(["merge", "--no-ff", "-m", f"Merge workspace {e['name']} ({branch})", branch], repo)
    if rc != 0:
        _git(["merge", "--abort"], repo)
        res["ok"], res["detail"] = False, "git could not merge: " + redact(err)[:240]
        return res
    res["merged"], res["detail"] = True, f"merged into {base}"
    return res


def merge(wid, confirm: bool = False, commit: bool = False) -> dict:
    """With confirm=False only checks. With confirm=True makes the real `git merge --no-ff` in every base repository that passes the
    check. When any repository fails the check, none is merged."""
    entries = load()
    e = find(entries, wid)
    if e.get("archived"):
        raise WorkspaceError("this workspace is archived; the worktree is gone")
    checks = [_merge_member(e, m, False, commit) for m in e["members"]]
    ok = all(c["ok"] for c in checks)
    if not confirm or not ok:
        return {"ok": ok, "merged": False, "repos": checks}
    done = [_merge_member(e, m, True, commit) for m in e["members"]]
    e["touched"] = time.time()
    if all(d["merged"] for d in done):
        e["merged_at"] = e["touched"]
    save(entries)
    return {"ok": all(d["ok"] for d in done), "merged": all(d["merged"] for d in done), "repos": done}


# -- archive / delete -------------------------------------------------------------------------
def archive(wid, force: bool = False) -> dict:
    entries = load()
    e = find(entries, wid)
    if e.get("archived"):
        raise WorkspaceError("already archived")
    dirty = {m["name"] or Path(m["repo"]).name: len(_status(Path(m["path"]))) for m in e["members"] if Path(m["path"]).is_dir()}
    if any(dirty.values()) and not force:
        raise WorkspaceError("the workspace has uncommitted changes (" + ", ".join(f"{k}: {v}" for k, v in dirty.items() if v) + "); confirm to discard them")
    base = ws_base()
    for m in e["members"]:
        p = Path(m["path"]).resolve()
        if not _inside(p, base):
            raise WorkspaceError("that worktree is outside the workspaces folder")
        if p.is_dir():
            rc, _o, err = _git(["worktree", "remove", *(["--force"] if force else []), str(p)], Path(m["repo"]))
            if rc != 0:
                raise WorkspaceError("git could not remove the worktree: " + redact(err)[:240])
        _git(["worktree", "prune"], Path(m["repo"]))
    root = Path(e["path"]).resolve()
    if e.get("multi") and _inside(root, base) and root != base:
        try:
            root.rmdir()
        except OSError:
            pass
    e["archived"], e["touched"] = True, time.time()
    save(entries)
    return facts(e)


def delete_branch(wid, force: bool = False) -> dict:
    entries = load()
    e = find(entries, wid)
    if not e.get("archived") and any(Path(m["path"]).is_dir() for m in e["members"]):
        raise WorkspaceError("archive the workspace first; its worktree still uses the branch")
    out = []
    for m in e["members"]:
        repo = Path(m["repo"])
        if _git(["show-ref", "--verify", "--quiet", "refs/heads/" + e["branch"]], repo)[0] != 0:
            continue
        if current_branch(repo) == e["branch"]:
            raise WorkspaceError(f"{repo.name} has {e['branch']} checked out")
        rc, _o, err = _git(["branch", "-D" if force else "-d", e["branch"]], repo)
        if rc != 0:
            raise WorkspaceError(("the branch is not merged into its base; confirm to delete it anyway" if not force else "git could not delete the branch: ") + (redact(err)[:200] if force else ""))
        out.append(repo.name)
    entries.remove(e)
    save(entries)
    return {"id": e["id"], "deleted": out}


def push_branch(wid) -> dict:
    """Push the workspace branch to `origin` (the user asked to open a pull request). One repository only."""
    e = find(load(), wid)
    if e.get("archived") or len(e["members"]) != 1:
        raise WorkspaceError("a pull request needs one active repository")
    m = e["members"][0]
    rc, _o, err = _git(["push", "-u", "origin", e["branch"]], Path(m["path"]))
    if rc != 0:
        raise WorkspaceError("git push failed: " + redact(err)[:240])
    return {"path": m["path"], "base": m["base"], "branch": e["branch"]}


# -- project tree (the Projects rail) ------------------------------------------------------------
MAX_TREE_ROWS = 30
MAX_ICON_BYTES = 32 * 1024
# repo-root files the rail may show as the project badge, first match wins: (name, mime type)
ICON_FILES = ((".jade/icon.png", "image/png"), ("favicon.ico", "image/x-icon"), ("favicon.png", "image/png"), ("logo.svg", "image/svg+xml"), ("logo.png", "image/png"))


def parse_worktree_porcelain(text: str) -> list[dict]:
    """Parse `git worktree list --porcelain`: blocks separated by a blank line, the first one is the main checkout.
    Each item: {path, head, branch ('' when detached or bare), detached, bare, locked, prunable}."""
    out: list[dict] = []
    cur: dict | None = None
    for raw in (text or "").splitlines() + [""]:
        line = raw.rstrip("\r")
        if not line.strip():
            if cur and cur.get("path"):
                out.append(cur)
            cur = None
            continue
        key, _, val = line.partition(" ")
        if key == "worktree":
            cur = {"path": val, "head": "", "branch": "", "detached": False, "bare": False, "locked": False, "prunable": False}
        elif cur is None:
            continue
        elif key == "HEAD":
            cur["head"] = val
        elif key == "branch":
            cur["branch"] = val[len("refs/heads/"):] if val.startswith("refs/heads/") else val
        elif key in ("detached", "bare", "locked", "prunable"):
            cur[key] = True
    return out


def _ahead_behind(repo: Path, base: str, branch: str) -> tuple[int, int]:
    if not base or not branch or base == branch:
        return 0, 0
    rc, o, _ = _git(["rev-list", "--left-right", "--count", f"{base}...{branch}"], repo)
    parts = o.split()
    return (int(parts[1]), int(parts[0])) if rc == 0 and len(parts) == 2 and all(p.isdigit() for p in parts) else (0, 0)


def _last_activity(path: Path, files: list[dict], branch: str, repo: Path) -> float:
    last = 0.0
    if branch:
        rc, o, _ = _git(["log", "-1", "--format=%ct", branch], repo)
        if rc == 0 and o.isdigit():
            last = float(o)
    for f in files[:MAX_FILES]:
        try:
            last = max(last, (path / f["path"]).stat().st_mtime)
        except OSError:
            pass
    return last


def find_repo_icon(root: Path) -> str:
    """A `data:` URL for the project's own icon (see ICON_FILES), or '' when there is none. The file must resolve to a regular file
    INSIDE the repo (a symlink pointing out is ignored) and be at most MAX_ICON_BYTES; it is only ever shown through <img>."""
    import base64
    try:
        base = root.resolve()
    except OSError:
        return ""
    for rel, mime in ICON_FILES:
        try:
            p = (base / rel).resolve()
            p.relative_to(base)
            if not p.is_file() or p.stat().st_size > MAX_ICON_BYTES:
                continue
            data = p.read_bytes()
        except (OSError, ValueError):
            continue
        if data:
            return f"data:{mime};base64," + base64.b64encode(data).decode("ascii")
    return ""


def _commit_title(path: Path) -> str:
    rc, o, _ = _git(["log", "-1", "--format=%s"], path)
    return o.strip()[:120] if rc == 0 else ""


def project_tree(root: Path) -> dict:
    """The worktrees of one project folder: its main checkout, every Jade workspace and any other `git worktree list` entry, each with
    branch, changed files, ahead/behind its base and last activity. A parent folder with several repositories is one project: its
    main row is the folder itself (repositories nested), its other rows are the multi-repo workspaces made for it."""
    root = root.resolve()
    entries = load()
    top = top_of(root)
    rows: list[dict] = []
    if top is not None:
        wts = [w for w in parse_worktree_porcelain(_git(["worktree", "list", "--porcelain"], top)[1]) if not w["bare"]][:MAX_TREE_ROWS]
        main_branch = wts[0]["branch"] if wts else ""
        reg = {os.path.normcase(str(Path(e["path"]).resolve())): e for e in entries if e.get("project") == str(top) and not e.get("archived")}
        for i, w in enumerate(wts):
            p = Path(w["path"])
            e = reg.get(os.path.normcase(str(p.resolve()))) if p.exists() else None
            base = e["members"][0]["base"] if e else main_branch
            exists = p.is_dir()
            files = _status(p) if exists else []
            ahead, behind = _ahead_behind(top, base, w["branch"]) if i else (0, 0)
            rows.append({"path": str(p), "name": e["name"] if e else (top.name if i == 0 else p.name), "branch": w["branch"] or "(detached)", "main": i == 0,
                         "workspaceId": e["id"] if e else "", "base": base if i else "", "changed": len(files), "ahead": ahead, "behind": behind,
                         "last": max(_last_activity(p, files, w["branch"], top) if exists else 0.0, float(e.get("touched") or 0) if e else 0.0),
                         "mergedAt": e.get("merged_at", 0) if e else 0, "locked": w["locked"], "missing": not exists or w["prunable"], "repos": [],
                         # a `git worktree list` entry Jade did not create: the rail hides it until asked
                         "hidden": bool(i and not e), "title": _commit_title(p) if exists else ""})
        return {"root": str(root), "multi": False, "worktrees": rows, "icon": find_repo_icon(top)}
    repos = scan_repos(root)
    if not repos:
        return {"root": str(root), "multi": False, "worktrees": [], "error": "not a git repository"}
    nested, changed, last = [], 0, 0.0
    for r in repos:
        files = _status(r)
        changed += len(files)
        nested.append({"name": r.name, "branch": current_branch(r) or "(detached)", "changed": len(files)})
        last = max(last, _last_activity(r, files, current_branch(r), r))
    rows.append({"path": str(root), "name": root.name, "branch": "", "main": True, "workspaceId": "", "base": "", "changed": changed, "ahead": 0, "behind": 0,
                 "last": last, "mergedAt": 0, "locked": False, "missing": False, "repos": nested, "hidden": False, "title": ""})
    for e in entries:
        if e.get("project") != str(root) or e.get("archived"):
            continue
        f = facts(e)
        rows.append({"path": e["path"], "name": e["name"], "branch": e["branch"], "main": False, "workspaceId": e["id"], "base": f["base"], "changed": f["changed"],
                     "ahead": f["ahead"], "behind": 0, "last": f["last"], "mergedAt": f["mergedAt"], "locked": False, "missing": not f["exists"],
                     "repos": [{"name": r["name"], "branch": e["branch"], "changed": r["changed"]} for r in f["repos"]], "hidden": False, "title": ""})
    return {"root": str(root), "multi": True, "worktrees": rows[:MAX_TREE_ROWS], "icon": find_repo_icon(root)}