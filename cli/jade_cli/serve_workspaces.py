"""Workspace requests for Jade Desktop (mixed into serve.Server). No session is needed: a workspace is a git worktree.

  workspace_branches {root}                        -> {repo, current, branches, multi, repos}
  workspace_create {root, name, base?}             -> {workspace}      worktree + branch under <config>/worktrees/ws
  workspace_list                                   -> {workspaces}
  workspace_merge {id, confirm?, commit?}          -> {ok, merged, repos}   confirm=false only checks
  workspace_archive {id, force?}                   -> {workspace}      worktree removed, branch kept
  workspace_delete_branch {id, force?}             -> {id, deleted}
  workspace_pr {id, title, body?, draft?, base?}   -> {url}           pushes the branch, then `gh pr create`
  workspace_touch {id}
  repos_status {root}                              -> {multi, repos: [{name, branch, changed, files}]}
  workspace_scan {root, depth?}                    -> {root, isRepo, repos: [{name, path, branch, isWorktree}], truncated}   repos inside a folder (depth 1 or 2)
  projects_tree {roots: [..]}                      -> {trees: [{root, multi, worktrees: [...]}]}   worktrees of each project folder

Only the registry id picks a folder; the caller never sends a path to merge, archive or delete.
"""
from __future__ import annotations

from pathlib import Path

from . import workspaces as ws


def _flag(req, key) -> bool:
    v = req.get(key, False)
    if not isinstance(v, bool):
        raise ValueError(f"{key} must be true or false")
    return v


class WorkspacesMixin:
    def _ws_root(self, req) -> Path:
        r = req.get("root")
        if not isinstance(r, str) or not r or len(r) > 1024 or "\0" in r:
            raise ValueError("root must be a folder path")
        p = Path(r).expanduser()
        if not p.is_dir():
            raise ValueError("root is not a folder")
        return p.resolve()

    def do_workspace_branches(self, rid, req):
        root = self._ws_root(req)
        top = ws.top_of(root)
        if top is None:
            info = ws.repos_status(root)
            if not info["repos"]:
                raise ValueError("that folder is not a git repository and holds no repositories")
            names = sorted({b for r in info["repos"] for b in ws.branches(Path(r["path"]))})
            self.reply(rid, repo=str(root), current=info["repos"][0]["branch"], branches=names, multi=True, repos=[r["name"] for r in info["repos"]])
            return
        self.reply(rid, repo=str(top), current=ws.current_branch(top), branches=ws.branches(top), multi=False, repos=[])

    def do_workspace_create(self, rid, req):
        root = self._ws_root(req)
        entry = ws.create(root, req.get("name"), req.get("base") or None)
        self.reply(rid, workspace=ws.facts(entry))

    def do_workspace_list(self, rid, req):
        self.reply(rid, workspaces=ws.list_all())

    def do_workspace_merge(self, rid, req):
        r = ws.merge(req.get("id"), _flag(req, "confirm"), _flag(req, "commit"))
        self.reply(rid, **r)

    def do_workspace_archive(self, rid, req):
        self.reply(rid, workspace=ws.archive(req.get("id"), _flag(req, "force")))

    def do_workspace_delete_branch(self, rid, req):
        self.reply(rid, **ws.delete_branch(req.get("id"), _flag(req, "force")))

    def do_workspace_touch(self, rid, req):
        ws.touch(req.get("id"))
        self.reply(rid)

    def do_workspace_pr(self, rid, req):
        from .serve_connect import BRANCH, gh_pr_create
        title, body = req.get("title"), req.get("body", "")
        if not isinstance(title, str) or not title.strip() or len(title) > 256 or "\0" in title or "\n" in title:
            raise ValueError("title must be one line of 1 to 256 characters")
        if not isinstance(body, str) or len(body) > 20000 or "\0" in body:
            raise ValueError("body must be text up to 20000 characters")
        base = req.get("base")
        if base is not None and base != "" and (not isinstance(base, str) or not BRANCH.match(base) or base.startswith("-")):
            raise ValueError("base is not a valid branch name")
        draft, wid = _flag(req, "draft"), req.get("id")

        def work():
            info = ws.push_branch(wid)
            return gh_pr_create(Path(info["path"]), title.strip(), body, draft, base or info["base"])
        self._bg(rid, work)

    def do_repos_status(self, rid, req):
        self.reply(rid, **ws.repos_status(self._ws_root(req)))

    def do_workspace_scan(self, rid, req):
        root, depth = self._ws_root(req), req.get("depth", 1)
        if isinstance(depth, bool) or depth not in (1, 2):
            raise ValueError("depth must be 1 or 2")
        self._bg(rid, lambda: ws.scan_workspace(root, depth))

    def do_projects_tree(self, rid, req):
        roots = req.get("roots")
        if not isinstance(roots, list) or len(roots) > 60 or not all(isinstance(r, str) and r and len(r) <= 1024 and "\0" not in r for r in roots):
            raise ValueError("roots must be a list of up to 60 folder paths")

        def work():
            trees = []
            for r in roots:
                p = Path(r).expanduser()
                if not p.is_dir():
                    trees.append({"root": r, "multi": False, "worktrees": [], "error": "the folder does not exist"})
                    continue
                try:
                    trees.append(ws.project_tree(p))
                except Exception as e:  # noqa: BLE001 - one broken project must not hide the others
                    trees.append({"root": r, "multi": False, "worktrees": [], "error": f"{type(e).__name__}: {e}"[:200]})
            return {"trees": trees}
        self._bg(rid, work)