"""Engine requests for Settings > Engine > Run commands in, and for exporting trajectories. Mixed into serve.Server.

  runtime_test {runtime}                        -> reply {ok, detail}   `docker` or `ssh` is really called (BatchMode, no password); 60 s limit
  export_sessions {format, from?, to?, ids?, path}  -> reply {count, path, bytes}   redacted trajectories (see export_cmd.py)
  start_session also takes runtime: {kind: local|docker|ssh, image?, host?, path?}   API backend only; bridge CLIs are not changed
"""
from __future__ import annotations

import threading

from . import export_cmd
from . import runtime as runtime_mod


def parse_runtime(req) -> dict | None:
    """The validated runtime of a start_session request, or None when the request has no `runtime` key."""
    return runtime_mod.validate(req["runtime"]) if "runtime" in req else None


class RuntimeMixin:
    def do_runtime_test(self, rid, req):
        cfg = runtime_mod.validate(req.get("runtime"))
        if cfg["kind"] == "local":
            self.reply(rid, ok=True, detail="Commands run on this computer.")
            return
        env = runtime_mod.make(cfg, self._root(req))

        def work():  # off the request loop: a slow host must not delay approvals
            try:
                ok, detail = env.test()
            except runtime_mod.RuntimeFail as e:
                ok, detail = False, str(e)
            self.reply(rid, ok=ok, detail=detail)

        threading.Thread(target=work, daemon=True).start()

    def do_export_sessions(self, rid, req):
        ids = req.get("ids")
        if ids is not None and (not isinstance(ids, list) or len(ids) > 500 or not all(isinstance(i, str) and len(i) < 64 for i in ids)):
            raise ValueError("ids must be a list of session ids")
        path = req.get("path")
        if not isinstance(path, str) or not path:
            raise ValueError("path is required")
        res = export_cmd.write_export(path, req.get("format", "jsonl"), req.get("from"), req.get("to"), ids)
        self.reply(rid, **res)
