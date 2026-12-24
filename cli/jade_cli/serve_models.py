"""Engine requests for the desktop model picker and Settings > Models. Mixed into serve.Server.

  models_list {providers: [{id, key?, base_url?}]}  -> reply {providers: [{id, label, local, needs_key, key_set, running?, error?, models: [{id, price?}]}], recents}
  models_test {provider, key?, base_url?, model?}    -> reply {ok, ms, model?, text?, error?}
  set_model {provider, model, key?, base_url?}      -> switches the running session at once (no restart); emits a `session` event
  set_routes {routes}                                -> routes for subagents / compare / helper (see models.py); replaces the session's routes
  start_session also takes: provider, base_url, keys {provider: key}, routes   (per-session model override; api backend)

Keys arrive from the app's encrypted store, live only in memory for the session and are never echoed in a reply or an event.
"""
from __future__ import annotations

import threading

from . import config as cfgmod
from . import models as modelsmod
from .providers import ProviderError
from .safety import redact


def parse_keys(raw) -> dict:
    if raw is None:
        return {}
    if not isinstance(raw, dict) or any(k not in modelsmod.INFO or not isinstance(v, str) for k, v in raw.items()):
        raise ValueError("keys must map a provider name to a string")
    return {k: v for k, v in raw.items() if v}


def _entry(item) -> tuple[str, str, str]:
    if not isinstance(item, dict) or item.get("id") not in modelsmod.INFO:
        raise ValueError("each provider needs a known id")
    key, base = item.get("key") or "", item.get("base_url") or ""
    if not isinstance(key, str) or not isinstance(base, str):
        raise ValueError("key and base_url must be strings")
    return item["id"], key, base


class ModelsMixin:
    def do_models_list(self, rid, req):
        items = req.get("providers")
        if items is None:
            items = [{"id": n} for n in modelsmod.INFO]
        if not isinstance(items, list) or len(items) > 12:
            raise ValueError("providers must be a list")
        entries = [_entry(i) for i in items]

        def work():  # network: off the request loop
            out = []
            cfg = cfgmod.load()
            for name, key, base in entries:
                key = key or cfgmod.resolve_key(name)[0] or ""
                st = modelsmod.status_of(name, cfg, key or None, base)
                st["key_source"] = st["key_source"] if st["key_set"] else "none"
                models, err = [], ""
                try:
                    models = modelsmod.list_models(name, key, base)
                except ProviderError as e:
                    err = str(e)
                    models = [{"id": m} for m in modelsmod.INFO[name]["models"]]
                st["models"] = models[:500]
                if err and "running" not in st:
                    st["error"] = err
                out.append(st)
            self.reply(rid, providers=out, recents=modelsmod.recents())

        threading.Thread(target=work, daemon=True).start()

    def do_models_test(self, rid, req):
        name, key, base = _entry({"id": req.get("provider"), "key": req.get("key"), "base_url": req.get("base_url")})
        model = req.get("model") or ""
        if not isinstance(model, str):
            raise ValueError("model must be a string")

        def work():
            self.reply(rid, **modelsmod.test_provider(name, key or cfgmod.resolve_key(name)[0] or "", base, model))

        threading.Thread(target=work, daemon=True).start()

    def do_set_model(self, rid, req):
        rt = self._need_session()
        if self._busy():
            raise ValueError("a task is running")
        name, key, base = _entry({"id": req.get("provider"), "key": req.get("key"), "base_url": req.get("base_url")})
        model = req.get("model")
        if not isinstance(model, str) or not model.strip() or len(model) > 200:
            raise ValueError("model must be a non-empty string")
        try:
            modelsmod.switch(rt, name, model.strip(), base, key)
        except ProviderError as e:
            raise ValueError(redact(str(e)))
        self._session_event(rt, "yolo" if rt.yolo else ("edit" if rt.sess.auto else "read"))
        rt.show_hud()
        self.reply(rid)

    def do_set_routes(self, rid, req):
        rt = self._need_session()
        rt.routes = modelsmod.parse_routes(req.get("routes"))
        self.reply(rid)
