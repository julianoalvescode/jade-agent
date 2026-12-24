"""Engine requests for Pacing (see pacing.py). Mixed into serve.Server.

  pacing {lang?, quiet?}        -> reply {settings, statuses: [{..., text}], alerts, suggestions, economy, heavy}
                                   Alerts are returned once (the id is stored as sent for today); `quiet: true` reads without spending them.
  pacing_save {settings}        -> reply {settings}     a partial settings object (reserve, work_days, weights, alerts, economy, ...)
  pacing_plan {key, plan?, budget_tokens?, used_percent?}  -> reply {settings}   the one-time answer about the plan of "backend:account"

Economy mode is applied at the start of a send, only when the person turned it on and the login is over pace. It never changes the
session silently beyond what the toggle says: sub-agents go single, and a cheap helper model is used when one is configured.
"""
from __future__ import annotations

import time

from . import backends as backmod
from . import config as cfgmod
from . import pacing
from . import models as modelsmod


def _lang(req, s) -> str:
    v = req.get("lang")
    if isinstance(v, str):
        v = "pt" if v.lower().startswith("pt") else ("en" if v.lower().startswith("en") else None)
    return pacing.pick_lang(s, v)


class PacingMixin:
    def _pacing_view(self, req, commit: bool) -> dict:
        s = pacing.load_settings()
        lang = _lang(req, s)
        state = pacing.load_state()
        sts = pacing.compute(s, state=state)
        alerts = pacing.alerts_for(sts, s, state, time.time(), None, lang, commit=commit)
        if commit:
            pacing.save_state(state)
        for st in sts:
            st["text"] = pacing.describe(st, lang)
        cfg = cfgmod.load()
        accounts = {n: list(backmod.accounts_of(cfg, n)) for n in backmod.BRIDGES if backmod.BACKENDS[n].account_env}
        rt = getattr(self, "rt", None)
        helper = bool(rt and modelsmod.route(rt, "helper"))
        heavy = {}
        if rt is not None and rt.backend_name:
            for kind in ("parallel", "compare"):
                heavy[kind] = pacing.heavy_note(kind, sts, rt.backend_name, rt.account or "", lang)
        return {"settings": s, "statuses": sts, "alerts": alerts if s["alerts"]["desktop"] or s["alerts"]["toast"] or s["alerts"]["away"] else [],
                "suggestions": pacing.suggestions(sts, s, accounts, lang, helper), "heavy": heavy, "lang": lang,
                "economy": {"on": s["economy"]["on"], "applied": bool(getattr(rt, "economy_applied", None))}}

    def do_pacing(self, rid, req):
        self.reply(rid, **self._pacing_view(req, commit=not req.get("quiet")))

    def do_pacing_save(self, rid, req):
        patch = req.get("settings")
        if not isinstance(patch, dict):
            raise ValueError("settings must be an object")
        self.reply(rid, settings=pacing.save_settings(patch))

    def do_pacing_plan(self, rid, req):
        key = req.get("key")
        if not isinstance(key, str) or ":" not in key or len(key) > 80:
            raise ValueError("key must look like backend:account")
        entry = {"plan": req.get("plan") or "", "budget_tokens": req.get("budget_tokens") or 0, "used_percent": req.get("used_percent") or 0,
                 "used_at": time.time() if req.get("used_percent") else 0, "asked": True}
        self.reply(rid, settings=pacing.save_settings({"plans": {key: entry}}))

    def apply_economy(self, rt) -> None:
        """Called at the start of a send. Best effort: pacing must never fail a turn."""
        try:
            s = pacing.load_settings()
            if not s["economy"]["on"] and not getattr(rt, "economy_applied", None):
                return
            over = pacing.over_pace(pacing.compute(s, state=pacing.load_state()), rt.backend_name or "", rt.account or "")
            plan = pacing.economy_plan(s, over, rt.agents_mode, bool(modelsmod.route(rt, "helper")), getattr(rt, "economy_applied", None))
            from . import agents as agentmod

            if plan["restore"]:
                if plan["restore"].get("agents_mode"):
                    rt.agents_mode = plan["restore"]["agents_mode"]
                    agentmod.apply_mode(rt)
                if plan["restore"].get("helper"):
                    (getattr(rt, "routes", None) or {}).pop("helper", None)
                rt.economy_applied = None
                self._session_event(rt, "yolo" if rt.yolo else ("edit" if rt.sess.auto else "read"))
                return
            changed = {}
            if plan["agents_mode"]:
                changed["agents_mode"] = rt.agents_mode
                rt.agents_mode = plan["agents_mode"]
                agentmod.apply_mode(rt)
            if plan["helper"]:
                prov, _, model = plan["helper"].partition("/")
                rt.routes = {**(getattr(rt, "routes", None) or {}), "helper": modelsmod.parse_route({"provider": prov, "model": model})}
                changed["helper"] = True
            if changed:
                rt.economy_applied = {**(getattr(rt, "economy_applied", None) or {}), **changed}
                self.emit({"event": "pacing_economy", "applied": changed})
                self._session_event(rt, "yolo" if rt.yolo else ("edit" if rt.sess.auto else "read"))
        except Exception:
            pass
