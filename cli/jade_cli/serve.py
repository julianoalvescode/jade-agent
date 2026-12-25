"""`jade serve --jsonl`: the engine for Jade Desktop. JSON lines on stdin (requests) and stdout (events).

Requests (one JSON object per line, `id` is echoed in the `reply`):
  start_session {root, backend, access, model, title, memory, agents_mode, agents_max}   send {text, team}   approve {approval_id, answer}
  cancel   cancel_agent {agent_id}   set_agents {mode, max}   set_backend {backend}   set_access {access}   remember_backend {backend}
  uplinks {root}   doctor {root}   history {session_id?}   changes {file?}   ls {depth?}   context   shutdown
  rename_session {session_id, title}   delete_session {session_id}   pin_session {session_id, pinned}   (serve_shell.py)
  memory_list   memory_search   skills_list   skill_read   (desktop pages: serve_pages.py)
  review_comment_send {comments}   file_accept {file}   file_reject {file}   agent_merge {agent_id}   agent_discard {agent_id}   board
  (review: serve_review.py; events file_review and agent_review)
  checkpoints   rewind {checkpoint, mode}   steer {text}   side_ask {text}   (run control: serve_control.py)
  gh_status   gh_checks   gh_pr_create   ado_status   ado_work_item   ado_my_items   ado_pr_status   (Connections: serve_connect.py)
  report_data {from, to, sources, project?, group_by}   report_export {format, data, path}   (reports: serve_reports.py)
  compare {text, targets}   set_auto_review {enabled}   (serve_auto.py)   start_session also takes tags: ["scheduled" | "telegram"]
  recall_search {query, limit?, project?, backend?, since?, until?}   recall_summary {session_id | hits, query?}   recall_rebuild   set_recall {enabled}   (serve_recall.py)
  env_status/env_up/env_stop/...   (project environments: serve_envs.py)   start_session also takes env_exec: {cli, container, workdir}
  runtime_test {runtime}   export_sessions {format, from, to, ids, path}   (serve_runtime.py)   start_session also takes runtime: {kind, image, host, path}
  editor_search {query, regex, case, word, include, limit}   editor_head {file}   (serve_editor.py)
  agents_info   usage {days?, weeks?}   account_save/account_remove/account_default   set_account {account}   custom_cli_save/clear/test   (serve_agents.py)
  pacing {lang?, quiet?}   pacing_save {settings}   pacing_plan {key, plan?, budget_tokens?, used_percent?}   (serve_pacing.py)
  nano_state   nano_save {bot}   nano_delete {id}   nano_run {bot_id, prompt, root?}   nano_cancel/nano_retry {task_id}   nano_clear   nano_settings   nano_restore_presets   (serve_nano.py; event nano_task)
  db_hints {root}   db_export_xlsx {path, columns, rows}   (serve_db.py: the Database page; the drivers run in the desktop main process)
  mcp_catalog   mcp_test {server}   (serve_mcp.py)   start_session also takes mcp_servers: [{id, transport, command, args, url, env, headers, enabled, write}]
Events: reply, uplinks, session, phase, text_delta, tool_call, diff, approval_request, usage, critique, verdict,
        status, error, doctor, history, done, agents_plan, agent_start, agent_text, agent_tool, agent_done, agents_done
        (sub-agents, parallel mode only; see agents.py), checkpoint, rewound, side_text, side_done (serve_control.py),
        file_review, agent_review (serve_review.py), compare_done, auto_review (serve_auto.py).
Nothing but protocol lines is ever written to stdout.
"""
from __future__ import annotations

import difflib
import itertools
import json
import queue
import sys
import threading
from pathlib import Path
from types import SimpleNamespace

from . import __version__
from . import backends as backmod
from . import agents as agentmod
from . import config as cfgmod
from . import models as modelsmod
from . import flows
from . import serve_panel
from . import tools as toolmod
from .safety import redact
from .serve_control import ControlMixin
from .serve_shell import ShellRequests, pinned_ids
from .serve_pages import PagesMixin
from .serve_models import ModelsMixin, parse_keys
from .serve_review import ReviewRequests
from .serve_connect import ConnectMixin
from .serve_reports import ReportsMixin
from .serve_auto import AutoMixin
from .serve_mcp import McpMixin, start_hub
from .serve_services import ServicesMixin
from .serve_recall import RecallMixin
from .serve_learn import LearnMixin
from .serve_runtime import RuntimeMixin, parse_runtime
from .serve_envs import EnvsMixin
from .serve_editor import EditorMixin
from .serve_remote import RemoteMixin
from .serve_bots import BotsMixin
from .serve_db import DbMixin
from .serve_nano import NanoMixin
from .serve_workspaces import WorkspacesMixin
from .serve_agents import AgentsMixin
from .serve_pacing import PacingMixin
from .serve_claude import ClaudeMixin, clean_context
from .ui import PHASES

ACCESS = ("read", "edit", "yolo")
MAX_LINE = 1_000_000  # bytes per request
MAX_TEXT = 200_000
MAX_DIFF_LINES = 400


def scrub(obj):
    """Redact key-like text in every string of an event."""
    if isinstance(obj, str):
        return redact(obj)
    if isinstance(obj, dict):
        return {k: scrub(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [scrub(v) for v in obj]
    return obj


class EventConsole:
    """Same surface as ui.Console for the parts the engine uses, but it emits events instead of text."""

    plain = True
    anim = False
    width = 100

    def __init__(self, emit):
        self.emit = emit

    def c(self, color, text, bold=False):
        return text

    def write(self, text="", end="\n"):
        if text and text.strip():
            self.emit({"event": "text_delta", "text": text + "\n"})

    def status(self, kind, text):
        if kind == "err":
            self.emit({"event": "error", "message": text})
        else:
            self.emit({"event": "status", "level": kind, "text": text})

    def tool_call(self, name, detail=""):
        self.emit({"event": "tool_call", "name": name, "detail": detail})

    def app_action(self, name, summary="", args=None, status="done", result="", page=""):
        """One compact card in the chat: Jade used the app (desktop/renderer/features/appctl.js draws it)."""
        self.emit({"event": "app_action", "name": name, "summary": redact(str(summary))[:300], "args": scrub(args or {}), "status": status, "result": redact(str(result))[:200], "page": page})

    def phase_tracker(self, current):
        if current is not None and 0 <= current < len(PHASES):
            self.emit({"event": "phase", "phase": current, "name": PHASES[current]})
        return ""

    def critique_panel(self, block):
        self.emit({"event": "critique", "items": [{"question": str(k), "answer": str(v)} for k, v in block.items()]})

    def verdict_table(self, rows):
        self.emit({"event": "verdict", "rows": [{k: str(r.get(k, "")) for k in ("role", "question", "verdict", "evidence", "state")} for r in rows]})

    def diff(self, old, new, name):
        lines = list(difflib.unified_diff(old.splitlines(), new.splitlines(), f"a/{name}", f"b/{name}", lineterm="", n=3))
        self.emit({"event": "diff", "name": name, "lines": lines[:MAX_DIFF_LINES], "truncated": max(0, len(lines) - MAX_DIFF_LINES)})

    def hud(self, state):
        keys = ("model", "project", "branch", "phase", "tokens_in", "tokens_out", "cost", "memory", "backend", "usage_text")
        self.emit({"event": "usage", **{k: state.get(k) for k in keys if k in state}})

    def panel(self, *a, **k):
        pass

    table = rule = banner = boot = panel


class Server(ModelsMixin, ShellRequests, PagesMixin, ReviewRequests, ControlMixin, ConnectMixin, AutoMixin, McpMixin, ReportsMixin, ServicesMixin, RecallMixin, LearnMixin, RuntimeMixin, EnvsMixin, EditorMixin, WorkspacesMixin, AgentsMixin, PacingMixin, RemoteMixin, BotsMixin, NanoMixin, DbMixin, ClaudeMixin):
    def __init__(self, inp, out, provider=None):
        self.inp, self.out = inp, out
        self.provider = provider  # tests inject a scripted API provider
        self.lock = threading.Lock()
        self.console = EventConsole(self.emit)
        self.rt = None
        self.worker: threading.Thread | None = None
        self.running = False
        self.pending: dict[int, queue.Queue] = {}
        self.pending_agent: dict[int, str] = {}
        self.par = None  # the running agentmod.Parallel, for cancel_agent
        self.ids = itertools.count(1)
        self.stop = False

    # -- output ---------------------------------------------------------
    def emit(self, event: dict) -> None:
        self.track(event)
        line = json.dumps(scrub(event), ensure_ascii=False)
        with self.lock:
            self.out.write(line + "\n")
            self.out.flush()

    def reply(self, rid, **extra) -> None:
        self.emit({"event": "reply", "reply_to": rid, "ok": True, **extra})

    def fail(self, rid, message: str) -> None:
        self.emit({"event": "error", "reply_to": rid, "message": message})

    # -- approvals ------------------------------------------------------
    def ask(self, prompt: str = "", agent_id: str | None = None) -> str:
        """Session input function: blocks until the app answers (or cancels). A sub-agent adds its agent_id."""
        aid = next(self.ids)
        q: queue.Queue = queue.Queue()
        self.pending[aid] = q
        if agent_id:
            self.pending_agent[aid] = agent_id
        choices = ["y", "n", "a"] if "[a]lways" in prompt else (["y", "n"] if "[y]es" in prompt else None)
        self.emit({"event": "approval_request", "approval_id": aid, "prompt": prompt.strip(" >"), "choices": choices,
                   **({"agent_id": agent_id} if agent_id else {})})
        if self.auto_review and choices:
            self.start_auto_review(aid, prompt.strip(" >"), q)
        try:
            return str(q.get())
        finally:
            self.pending.pop(aid, None)
            self.pending_agent.pop(aid, None)

    def deny_all(self, agent_id: str | None = None) -> None:
        for aid, q in list(self.pending.items()):
            if agent_id is None or self.pending_agent.get(aid) == agent_id:
                q.put("n")

    def _session_event(self, rt, access: str) -> None:
        self.emit({"event": "session", "backend": rt.backend_name, "access": access, "root": str(rt.root), "project": rt.root.name,
                   "model": rt.agent.provider.model if rt.agent else "", "provider": rt.cfg.get("provider") if rt.backend_name == "api" else "", "memory": rt.mem_status, "history_id": rt.history_id,
                   "agents_mode": rt.agents_mode, "agents_max": rt.agents_max})

    # -- loop -----------------------------------------------------------
    def run(self) -> int:
        self.emit({"event": "ready", "version": __version__})
        try:
            for raw in self.inp:
                if len(raw) > MAX_LINE:
                    self.fail(None, "request too large")
                    continue
                raw = raw.strip()
                if not raw:
                    continue
                try:
                    req = json.loads(raw)
                except ValueError:
                    self.fail(None, "invalid JSON")
                    continue
                if not isinstance(req, dict) or not isinstance(req.get("type"), str):
                    self.fail(None, "request needs a string 'type'")
                    continue
                self.handle(req)
                if self.stop:
                    break
        finally:
            self.shutdown()
        return 0

    def handle(self, req: dict) -> None:
        rid = req.get("id")
        fn = getattr(self, "do_" + req["type"], None)
        if fn is None or req["type"].startswith("_"):
            self.fail(rid, f"unknown request: {req['type'][:40]}")
            return
        try:
            fn(rid, req)
        except Exception as e:  # a bad request must never kill the engine
            self.fail(rid, f"{type(e).__name__}: {e}")

    # -- helpers --------------------------------------------------------
    def _root(self, req) -> Path:
        r = req.get("root")
        if r is not None and not isinstance(r, str):
            raise ValueError("root must be a string")
        p = Path(r).expanduser() if r else Path.cwd()
        if not p.is_dir():
            raise ValueError("root is not a folder")
        return p.resolve()

    def _busy(self) -> bool:
        return self.running

    # -- requests -------------------------------------------------------
    def do_uplinks(self, rid, req):
        root, cfg = self._root(req), cfgmod.load()
        infos = backmod.detect(cfg, root)
        saved = cfg.get("backend") if cfg.get("backend") in backmod.SLOTS else None
        rows = []
        for n, i in enumerate(infos, 1):
            word, _color, note = backmod.status_of(i)
            rows.append({"slot": n, "name": i.name, "label": i.label, "installed": i.installed, "version": backmod._ver(i.version) if i.installed and i.name != "api" else "",
                         "logged_in": i.logged_in, "status": word, "note": note, "login_cmd": i.login_cmd if i.name != "api" else backmod.API_HINT,
                         "usable": i.usable, "spends": backmod.KIND.get(i.name, ""), "modes": backmod.mode_notes(i.name),
                         "accounts": sorted(backmod.accounts_of(cfg, i.name)) if i.name in backmod.BACKENDS else []})
        self.emit({"event": "uplinks", "uplinks": rows, "default": backmod.default_pick(infos, saved), "saved": saved})
        self.reply(rid)

    def do_doctor(self, rid, req):
        from .app import backend_rows

        root, cfg = self._root(req), cfgmod.load()
        rows = flows.doctor_checks(root, cfg) + backend_rows(cfg, root)
        self.emit({"event": "doctor", "rows": [{"check": r.get("check", r.get("role", "")), "evidence": r.get("evidence", ""), "state": r.get("state", "")} for r in rows]})
        self.reply(rid)

    def _live_id(self):
        return getattr(self.rt, "history_id", None) if self.rt else None

    def do_history(self, rid, req):
        items = flows.list_history(200)
        if req.get("session_id") is not None:
            name = str(req["session_id"])
            hit = next((p for p in items if p.stem == name), None)
            if not hit:
                raise ValueError("no such session")
            d = flows.load_history(hit)
            self.emit({"event": "history", "session": {"id": hit.stem, "title": d.get("title", ""), "status": d.get("status", ""),
                                                       "transcript": d.get("transcript", [])[-200:], "backend": d.get("backend", ""),
                                                       "root": d.get("root", ""), "live": hit.stem == self._live_id()}})
        else:
            out, pins, live = [], set(pinned_ids()), self._live_id()
            for p in items:
                try:
                    d = flows.load_history(p)
                except (OSError, ValueError):
                    continue
                out.append({"id": p.stem, "title": d.get("title", ""), "status": d.get("status", ""), "project": d.get("project", ""),
                            "cost": d.get("cost_estimate_usd", 0), "time": d.get("time", ""), "pinned": p.stem in pins,
                            "tags": d.get("tags", []), "live": p.stem == live, "root": d.get("root", ""),
                            "backend": d.get("backend", ""), "model": d.get("model", "")})
            self.emit({"event": "history", "sessions": out})
        self.reply(rid)

    def do_start_session(self, rid, req):
        from .app import Runtime  # late: app imports a lot

        if self._busy():
            raise ValueError("a task is running; cancel it first")
        backend = req.get("backend") or ("api" if req.get("provider") else None)  # a chosen API provider means the api backend
        access = req.get("access") or "read"
        if backend is not None and backend not in backmod.CHOICES:
            raise ValueError("unknown backend")
        if access not in ACCESS:
            raise ValueError("access must be read, edit or yolo")
        for k in ("model", "title"):
            if req.get(k) is not None and not isinstance(req[k], str):
                raise ValueError(f"{k} must be a string")
        amode, amax = agentmod.validate_settings(req.get("agents_mode", "single"), req.get("agents_max", agentmod.DEFAULT_MAX))
        mcp_servers = self.parse_mcp_servers(req)
        keys, routes = parse_keys(req.get("keys")), modelsmod.parse_routes(req.get("routes"))
        if req.get("provider") is not None and req["provider"] not in modelsmod.INFO:
            raise ValueError("unknown provider")
        runtime = parse_runtime(req)
        root = self._root(req)
        resume = None
        if req.get("resume") is not None:
            from .serve_shell import session_file

            resume = flows.load_history(session_file(req["resume"]))
            if backend is None and resume.get("backend") in backmod.CHOICES:
                backend = resume["backend"]
        self.close_session("replaced")
        args = SimpleNamespace(root=str(root), backend=backend, model=req.get("model") or None, auto=access == "edit", yolo=access == "yolo",
                               no_picker=True, title=req.get("title") or None, account=self.parse_account(req, backend), max_tokens=int(req.get("max_tokens") or 0),
                               max_cost=float(req.get("max_cost") or 0.0), provider=req.get("provider") or None, base_url=req.get("base_url") or None)
        rt = Runtime(args, self.console, self.ask, self.provider)
        rt.keys, rt.routes = keys, routes
        if not rt.ensure_provider():
            raise ValueError("no usable backend (see the status events)")
        if access == "yolo" and not rt.bridge:
            raise ValueError("yolo is only for the bridge CLIs (not the API key backend)")
        rt.agents_mode, rt.agents_max = amode, amax
        if runtime is not None:
            rt.cfg["runtime"] = runtime
        self.attach_env_exec(rt, req.get("env_exec"))  # a project environment: bridge CLIs run with `docker exec` only when installed in it
        tags = req.get("tags", [])
        if not isinstance(tags, list) or any(t not in ("scheduled", "telegram") for t in tags):
            raise ValueError("tags may only contain scheduled or telegram")
        rt.tags = list(dict.fromkeys(tags))
        rt.recall = self.recall_on
        rt.project_context = clean_context(req.get('project_context'))  # the project's instructions and knowledge files, from the app
        self.rt = rt
        rt.history_id = req["resume"] if resume else flows.new_session_id()  # a continued session keeps writing its own file
        rt.sess.history_id = rt.history_id
        brief = rt.start_memory(req.get("title") or f"{root.name} session") if req.get("memory", True) else ""
        rt.build_agent(brief)
        if resume:
            self.seed_from(rt, resume)
        start_hub(rt, mcp_servers, self.console.status)
        self._session_event(rt, access)
        rt.show_hud()
        self.reply(rid)

    def seed_from(self, rt, old: dict) -> None:
        """Continue a saved session: keep its transcript; a bridge CLI resumes its saved thread when the backend is the same,
        otherwise (and for the API) the model gets a compact summary of the earlier conversation."""
        from .serve_control import digest

        a = rt.agent
        a.transcript[:] = [e for e in old.get("transcript", []) if isinstance(e, dict)]
        rt.title = old.get("title") or rt.title
        rt.first_task = rt.title or "continued session"
        if getattr(a, "backend", None) is not None and old.get("backend") == rt.backend_name and old.get("thread_id"):
            a.session_id = str(old["thread_id"])
            return
        summary = digest(a.transcript)
        if not summary:
            return
        note = "Context: this is a continuation of an earlier session. Summary of the conversation so far:\n" + summary + "\n\n"
        if getattr(a, "backend", None) is not None:
            a.seed = note
        else:
            a.messages[:] = [{"role": "user", "content": note.strip()}, {"role": "assistant", "content": "Understood. I will continue from there."}]

    def _need_session(self):
        if not self.rt or not self.rt.agent:
            raise ValueError("no session; send start_session first")
        return self.rt

    def do_send(self, rid, req):
        from .app import session_title

        rt = self._need_session()
        text = req.get("text")
        if not isinstance(text, str) or not text.strip():
            raise ValueError("text must be a non-empty string")
        if len(text) > MAX_TEXT:
            raise ValueError("text too long")
        if self._busy():
            raise ValueError("a task is already running")
        team = bool(req.get("team"))
        prefix = (flows.TEAM_TASK_BRIDGE if rt.bridge else flows.TEAM_TASK) if team else ""
        if not getattr(rt, "first_task", None):
            rt.first_task = text
        rt.sess.readonly = team
        self.steer_text = ""
        self.apply_economy(rt)  # serve_pacing.py: only when Economy mode is on and this login is over pace
        self.record_checkpoint(rt, text)
        self.branch_mark(rt)  # serve_claude.py: where this message starts (so it can be edited into a branch) and the session inbox
        prefix = getattr(self, 'pending_inbox', '') + prefix

        def work():
            final = {"event": "done", "status": "error", "text": "", "detail": ""}
            try:
                res = agentmod.run_turn(rt, prefix + text, self.emit, self.ask, self._set_par)
                while res.status == "interrupted":  # a bridge steer stops the CLI turn; resume the same thread with the correction
                    again = self.take_steer(rt, text)
                    if again is None:
                        break
                    res = agentmod.run_turn(rt, again, self.emit, self.ask, self._set_par)
                rt.last_status = res.status
                final = {"event": "done", "status": res.status, "text": res.text, "detail": res.detail}
            except Exception as e:
                rt.last_status = "error"
                self.emit({"event": "error", "message": f"{type(e).__name__}: {e}"})
                final["detail"] = str(e)
            finally:
                rt.sess.readonly = False
                getattr(rt.agent, "notes", []).clear()
                self.steer_text = ""
                rt.agent.steering = False
                self.learn_end(rt, text, final['status'], final['text'])  # candidate skills, skill patches, memory nudges (serve_learn.py)
                rt.show_hud()
                try:  # a click, a new chat or a crash must never lose the turn: the history file is rewritten after each one
                    rt.save_history(session_title(getattr(rt, "first_task", None), rt.title))
                except Exception:
                    pass
                self.running = False  # cleared before `done`, so the app can start the next request at once
                self.emit(final)

        self.learn_begin(rt)
        self.running = True
        self.worker = threading.Thread(target=work, daemon=True)
        self.worker.start()
        self.reply(rid)

    def _set_par(self, par) -> None:
        self.par = par

    def do_set_agents(self, rid, req):
        rt = self._need_session()
        if self._busy():
            raise ValueError("a task is running")
        rt.agents_mode, rt.agents_max = agentmod.validate_settings(req.get("mode"), req.get("max", rt.agents_max))
        agentmod.apply_mode(rt)
        self._session_event(rt, "yolo" if rt.yolo else ("edit" if rt.sess.auto else "read"))
        self.reply(rid)

    def do_cancel_agent(self, rid, req):
        aid = req.get("agent_id")
        if not isinstance(aid, str) or not agentmod.ID_RE.match(aid):
            raise ValueError("agent_id must look like a1")
        par = self.par
        if par is None:
            raise ValueError("no sub-agents are running")
        par.cancel_one(aid)
        self.deny_all(aid)
        self.reply(rid)

    def do_approve(self, rid, req):
        aid, answer = req.get("approval_id"), req.get("answer")
        if not isinstance(aid, int) or not isinstance(answer, str) or len(answer) > 2000:
            raise ValueError("approve needs an integer approval_id and a string answer")
        q = self.pending.get(aid)
        if q is None:
            raise ValueError("no such pending approval")
        q.put(answer)
        self.reply(rid)

    def do_cancel(self, rid, req):
        self.steer_text = ""
        if self.rt and self.rt.agent:
            self.rt.agent.cancel()
        if self.par is not None:
            self.par.cancel_all()
        self.deny_all()
        self.reply(rid)

    def do_set_access(self, rid, req):
        rt = self._need_session()
        access = req.get("access")
        if access not in ACCESS:
            raise ValueError("access must be read, edit or yolo")
        if self._busy():
            raise ValueError("a task is running")
        if access == "yolo" and not rt.bridge:
            raise ValueError("yolo is only for the bridge CLIs (not the API key backend)")
        rt.yolo = access == "yolo"
        rt.sess.auto = access == "edit"
        if rt.bridge:
            rt.bridge.access = access
        self._session_event(rt, access)
        self.reply(rid)

    def do_set_backend(self, rid, req):
        from .app import session_title

        rt = self._need_session()
        name = req.get("backend")
        if name not in backmod.SLOTS:
            raise ValueError("backend must be one of " + ", ".join(backmod.SLOTS))
        if self._busy():
            raise ValueError("a task is running")
        old = (rt.backend_name, rt.bridge, rt.agent)
        if not rt.use_backend(name):
            rt.backend_name, rt.bridge, rt.agent = old
            raise ValueError("that backend is not usable")
        if name == "api" and rt.provider is None and not rt.ensure_provider():
            rt.backend_name, rt.bridge, rt.agent = old
            raise ValueError("no API key")
        try:  # the conversation so far stays in history; the new backend starts a new entry
            rt.save_history(session_title(getattr(rt, "first_task", None), rt.title))
        except Exception:
            pass
        rt.history_id = flows.new_session_id()
        rt.first_task = None
        rt.build_agent(getattr(rt, "brief", ""))
        self._session_event(rt, "yolo" if rt.yolo else ("edit" if rt.sess.auto else "read"))
        rt.show_hud()
        self.reply(rid)

    def do_remember_backend(self, rid, req):
        name = req.get("backend")
        if name not in (*backmod.SLOTS, "auto"):
            raise ValueError("backend must be one of " + ", ".join(backmod.SLOTS) + " or auto")
        cfgmod.set_value("backend", name)
        self.reply(rid)

    def do_changes(self, rid, req):
        serve_panel.handle(self, rid, req, "changes")

    def do_ls(self, rid, req):
        serve_panel.handle(self, rid, req, "ls")

    def do_context(self, rid, req):
        serve_panel.handle(self, rid, req, "context")

    def do_shutdown(self, rid, req):
        self.reply(rid)
        self.stop = True

    # -- end ------------------------------------------------------------
    def close_session(self, why: str = "") -> None:
        rt = self.rt
        if not rt:
            return
        if self._busy():
            if rt.agent:
                rt.agent.cancel()
            if self.par is not None:
                self.par.cancel_all()
            self.deny_all()
            self.worker.join(timeout=8)
            self.running = False
        from .app import session_title

        try:
            rt.finish(session_title(getattr(rt, "first_task", None), rt.title))
        except Exception as e:
            self.emit({"event": "status", "level": "warn", "text": f"finish failed: {type(e).__name__}"})
        if rt.sess.mcp is not None:
            rt.sess.mcp.close()
            rt.sess.mcp = None
        self.rt = None

    def shutdown(self) -> None:
        self.stop_env_streams()
        self.nano_stop()
        self.close_session("shutdown")


def main(args=None) -> int:
    """Entry point for `jade serve --jsonl`. The real stdout is kept for the protocol; stray prints go to stderr."""
    out = sys.stdout
    sys.stdout = sys.stderr
    for stream in (out, sys.stdin):
        try:
            stream.reconfigure(encoding="utf-8", newline="\n") if stream is out else stream.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass
    return Server(sys.stdin, out).run()
