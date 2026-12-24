"""Engine requests and events for the learning loop (Skills > Learned, Memory > You, the 'Save to memory?' card). Mixed into serve.Server.

Requests (all reply {ok, ...}; nothing goes live without learn_approve / skill_patch_approve):
  learn_candidates {root}                    -> {candidates: [{name, scope, description, triggers, created, text}], patches: [...], settings}
  learn_edit {root, scope, name, text}       -> {name}      rewrites a CANDIDATE only
  learn_approve {root, scope, name}          -> {name}      candidate -> live `.jade/skills/<name>` (or the user folder); event learn_approved
  learn_reject {root, scope, name}           -> {}          event learn_rejected
  skill_patch_list {root}                    -> {patches: [{id, skill, reason, task, created, diff: [...]}]}
  skill_patch_approve {root, id} / skill_patch_reject {root, id}   events skill_patch_applied / skill_patch_rejected
  memory_suggest {final?}                    -> {suggestions: [{id, kind, title, body, field?, value?}]}   suggestions not offered yet
  memory_save {root, kind, title, body?, field?, value?}   kind decision|lesson (jade-memory) or preference (user profile)
  profile_get {} / profile_set {profile}     -> {profile}
  learn_settings {auto_skills?, nudge_every?, save?}  -> {settings}   nudge_every 0 turns the nudges off; save=true keeps it in the config file
Events: learn_candidate {name, scope, reason, description}, skill_patch_proposed {id, skill}, memory_suggest {suggestions, final}.
"""
from __future__ import annotations

from pathlib import Path

from . import config as cfgmod
from . import learn


class LearnMixin:
    def _learn_settings(self) -> dict:
        s = getattr(self, "_learn_cfg", None)
        if s is None:
            s = self._learn_cfg = learn.settings_from_cfg(cfgmod.load())
        return s

    def learn_begin(self, rt) -> None:
        """Called by do_send before a turn. Never raises."""
        try:
            lr = getattr(rt, "learner", None)
            if lr is None:
                lr = rt.learner = learn.Learner(rt.root, rt.console, self._learn_settings())
            lr.settings = dict(self._learn_settings())
            lr.begin()
        except Exception:
            pass

    def learn_end(self, rt, task: str, status: str, text: str) -> None:
        """Called by do_send after a turn: emits learn_candidate / skill_patch_proposed / memory_suggest. Never raises."""
        try:
            lr = getattr(rt, "learner", None)
            for ev in (lr.end(task, status, text) if lr else []):
                self.emit(ev)
        except Exception:
            pass

    @staticmethod
    def _scope(req) -> str:
        s = req.get("scope", "project")
        if s not in learn.SCOPES:
            raise ValueError("scope must be project or user")
        return s

    def do_learn_candidates(self, rid, req):
        root = self._root(req)
        self.reply(rid, candidates=learn.list_candidates(root), patches=learn.list_patches(root), settings=self._learn_settings())

    def do_learn_edit(self, rid, req):
        root, scope, name = self._root(req), self._scope(req), req.get("name")
        learn.check_name(name)
        if not (learn.candidates_dir(root, scope) / name / "SKILL.md").is_file():
            raise ValueError("no such candidate")
        learn.write_candidate(root, scope, name, req.get("text"), overwrite=True)
        self.reply(rid, name=name)

    def do_learn_approve(self, rid, req):
        root, scope, name = self._root(req), self._scope(req), req.get("name")
        learn.approve_candidate(root, scope, name)
        self.emit({"event": "learn_approved", "name": name, "scope": scope})
        self.reply(rid, name=name)

    def do_learn_reject(self, rid, req):
        root, scope, name = self._root(req), self._scope(req), req.get("name")
        learn.reject_candidate(root, scope, name)
        self.emit({"event": "learn_rejected", "name": name, "scope": scope})
        self.reply(rid)

    def do_skill_patch_list(self, rid, req):
        self.reply(rid, patches=learn.list_patches(self._root(req)))

    def do_skill_patch_approve(self, rid, req):
        root, pid = self._root(req), req.get("id")
        learn.approve_patch(root, pid)
        self.emit({"event": "skill_patch_applied", "id": pid})
        self.reply(rid)

    def do_skill_patch_reject(self, rid, req):
        root, pid = self._root(req), req.get("id")
        learn.reject_patch(root, pid)
        self.emit({"event": "skill_patch_rejected", "id": pid})
        self.reply(rid)

    def do_memory_suggest(self, rid, req):
        lr = getattr(self.rt, "learner", None) if self.rt else None
        self.reply(rid, suggestions=lr.suggestions() if lr else [])

    def do_memory_save(self, rid, req):
        root = self._root(req)
        where = learn.save_suggestion(root, req.get("kind"), req.get("title"), req.get("body") or "", req.get("field"), req.get("value"))
        self.reply(rid, saved_to=where)

    def do_profile_get(self, rid, req):
        self.reply(rid, profile=learn.load_profile())

    def do_profile_set(self, rid, req):
        self.reply(rid, profile=learn.save_profile(req.get("profile")))

    def do_learn_settings(self, rid, req):
        cur = learn.clean_settings(req, self._learn_settings())
        self._learn_cfg = cur
        if req.get("save") is True:
            cfgmod.set_value("learn_auto_skills", "true" if cur["auto_skills"] else "false")
            cfgmod.set_value("learn_nudge_every", str(cur["nudge_every"]))
        self.reply(rid, settings=cur)
