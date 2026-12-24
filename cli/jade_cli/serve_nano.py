"""Engine requests for Nano bots (see nano.py). Mixed into serve.Server.

  nano_state {}                          -> reply {bots, tasks, max_parallel, elements, backends: [{name, label, accounts}], presets}
  nano_save {bot}                        -> reply {bots}     a new bot (no id) or an edit; {name, element, instruction, backend, model, account, access}
  nano_delete {bot_id}                     -> reply {bots}
  nano_restore_presets {}                -> reply {bots}     adds back the starter bots that are missing
  nano_settings {max_parallel}           -> reply {max_parallel}    1 to 4 tasks at once
  nano_run {bot_id, prompt, root?, source?, ref?} -> reply {task}   queued at once; events follow
  nano_cancel {task_id}                  -> reply {task}
  nano_retry {task_id}                   -> reply {task}     a new task with the same bot, prompt and folder
  nano_clear {}                          -> reply {removed}  finished tasks only
Event: nano_task {task: {id, bot_id, bot, element, backend, model, access, prompt, root, source, ref, status, created, started, finished,
       output, error, usage, estimated, attempt, retry_of}}   status is queued, running, done, failed or cancelled.
A task runs on the bot's own AI with the bot's access (read or edit, never yolo), independent of the open chat session.
"""
from __future__ import annotations

from . import backends as backmod
from . import config as cfgmod
from . import nano


def _wrap(fn):
    try:
        return fn()
    except nano.NanoError as e:
        raise ValueError(str(e)) from None


class NanoMixin:
    _nano_runner = None

    def nano(self) -> nano.NanoRunner:
        if self._nano_runner is None:
            self._nano_runner = nano.NanoRunner(self.emit)
        return self._nano_runner

    def nano_stop(self) -> None:
        if self._nano_runner is not None:
            self._nano_runner.stop()

    def do_nano_state(self, rid, req):
        cfg = cfgmod.load()
        bots = _wrap(nano.list_bots)
        rows = [{"name": n, "label": backmod.BACKENDS[n].label, "accounts": sorted(backmod.accounts_of(cfg, n))} for n in backmod.BRIDGES]
        self.reply(rid, bots=bots, tasks=self.nano().view(), max_parallel=nano.max_parallel(), elements=list(nano.ELEMENTS), backends=rows,
                   presets=[p["id"] for p in nano.PRESETS])

    def do_nano_save(self, rid, req):
        self.reply(rid, bots=_wrap(lambda: nano.save_bot(req.get("bot"))))

    def do_nano_delete(self, rid, req):
        self.reply(rid, bots=_wrap(lambda: nano.delete_bot(req.get("bot_id"))))

    def do_nano_restore_presets(self, rid, req):
        self.reply(rid, bots=_wrap(nano.restore_presets))

    def do_nano_settings(self, rid, req):
        n = _wrap(lambda: nano.set_parallel(req.get("max_parallel")))
        self.nano().pump()
        self.reply(rid, max_parallel=n)

    def do_nano_run(self, rid, req):
        bot = next((b for b in _wrap(nano.list_bots) if b["id"] == req.get("bot_id")), None)
        if bot is None:
            raise ValueError("no such bot")
        root = self._root(req)
        task = _wrap(lambda: self.nano().submit(bot, req.get("prompt"), root, req.get("source") or "quick", req.get("ref") or ""))
        self.reply(rid, task=task)

    def do_nano_cancel(self, rid, req):
        self.reply(rid, task=_wrap(lambda: self.nano().cancel(str(req.get("task_id") or ""))))

    def do_nano_retry(self, rid, req):
        self.reply(rid, task=_wrap(lambda: self.nano().retry(str(req.get("task_id") or ""))))

    def do_nano_clear(self, rid, req):
        self.reply(rid, removed=self.nano().clear())
