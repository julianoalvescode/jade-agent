"""Engine requests for project environments (Environments page). Mixed into serve.Server. Every request carries `root` (a project folder).

  env_detect {engine?}                          -> {detect}      Docker / Podman / WSL2 and what to do when none works (slow: own thread)
  env_templates                                 -> {projects, services}
  env_overview {roots, engine?}                 -> {rows}        one row per project: exists, state, containers, ports (own thread)
  env_get {root}                                -> {exists, env, warnings, errors, sources, dotenv, secrets, project}
  env_validate {env, root?}                     -> {ok, errors, warnings, env}
  env_save {root, env}                          -> {path, warnings}        writes <root>/.jade/env.json (validated)
  env_init {root, template, overwrite?}         -> {env, path}
  env_import {root, source:{kind,file}}         -> {env, notes}            a draft; nothing is written until env_save
  env_status {root, engine?}                    -> {status, conflicts}
  env_action {root, action, engine?, secrets?, delete_data?}   action: up start stop restart rebuild pause unpause remove   -> {status}
  env_stats {root, engine?}                     -> {stats}
  env_logs {root, service?, tail?, engine?}     -> {lines}                 one-shot
  env_logs_start {root, service?, tail?, engine?, secrets?} -> {stream}    events env_log {stream, lines} and env_log_end {stream}
  env_logs_stop {stream}
  env_exec_prefix {root, service?, engine?}     -> {argv}                  start of a `compose exec -T` command line for the Terminal pane
  env_connections {root}                        -> {rows}
  env_images {engine?}  env_images_prune {engine?}  env_volumes {root, engine?}  env_volume_rm {root, name, engine?}
  env_runtime {root, engine?}                   -> {runtime, target, note} the running container for the API agent's tools (or null)
Events: env_update {root, status}, env_busy {root, action}, env_log, env_log_end. `secrets` is {NAME: value}, used for this one call and never stored here.
"""
from __future__ import annotations

import itertools
import threading
from pathlib import Path

from . import envs, envs_engine as eng

ACTIONS = ("up", "start", "stop", "restart", "rebuild", "pause", "unpause", "remove")
_IDS = itertools.count(1)


def _engine(req) -> str:
    e = req.get("engine") or "docker"
    if e not in eng.KINDS:
        raise ValueError("engine must be docker or podman")
    return e


def _secrets(req) -> dict:
    s = req.get("secrets") or {}
    if not isinstance(s, dict) or len(s) > 40:
        raise ValueError("secrets must be an object of NAME: value")
    out = {}
    for k, v in s.items():
        if not isinstance(k, str) or not envs.ENV_NAME_RE.match(k) or not isinstance(v, str) or len(v) > 4096 or "\x00" in v:
            raise ValueError("secrets must be an object of NAME: value")
        out[k] = v
    return out


def _name(req, key="service"):
    v = req.get(key)
    if v is None:
        return None
    if not isinstance(v, str) or not eng.NAME_RE.match(v):
        raise ValueError(f"{key} looks wrong")
    return v


def _tail(req) -> int:
    t = req.get("tail", 200)
    if not isinstance(t, int) or isinstance(t, bool) or t < 0:
        raise ValueError("tail must be a number")
    return min(t, 5000)


class EnvsMixin:
    _env_streams: dict | None = None

    def _mgr(self, req, with_secrets=False) -> eng.EnvManager:
        return eng.EnvManager(self._root(req), _engine(req), _secrets(req) if with_secrets else None)

    def _env_async(self, rid, fn) -> None:
        """Run a slow Docker call off the request loop, so approvals and chat keep moving."""
        def work():
            try:
                self.reply(rid, **fn())
            except (eng.EnvFail, envs.EnvError, ValueError) as e:
                self.fail(rid, str(e))
            except Exception as e:  # never let a thread die silently
                self.fail(rid, f"{type(e).__name__}: {e}")

        threading.Thread(target=work, daemon=True).start()

    # -- engines and templates
    def do_env_detect(self, rid, req):
        pref = req.get("engine") or ""
        self._env_async(rid, lambda: {"detect": eng.detect(pref if pref in eng.KINDS else "")})

    def do_env_templates(self, rid, req):
        self.reply(rid, projects=[{"id": k, "label": v["label"], "env": v["env"]} for k, v in envs.PROJECT_TEMPLATES.items()],
                   services=[{"id": k, "label": v["label"], "image": v["image"], "ports": v["ports"], "secrets": v["secrets"], "volume": v["volume"]}
                             for k, v in envs.SERVICE_TEMPLATES.items()])

    # -- the file
    def do_env_get(self, rid, req):
        root = self._root(req)
        out = {"exists": False, "env": None, "warnings": [], "errors": [], "sources": envs.detect_sources(root), "dotenv": envs.dotenv_keys(root), "secrets": [],
               "project": envs.project_name(root), "connections": [], "generatable": []}
        try:
            raw = envs.load(root)
        except envs.EnvError as e:
            out.update(exists=True, errors=e.errors)
            self.reply(rid, **out)
            return
        if raw is not None:
            out["exists"] = True
            try:
                clean, warns = envs.validate(raw, root)
                out.update(env=clean, warnings=warns, secrets=envs.secret_names(clean), generatable=envs.generatable_secrets(clean), project=envs.project_name(root, clean),
                           connections=envs.connection_strings(clean), dotenv=envs.dotenv_keys(root, clean.get("env_file", ".env")))
            except envs.EnvError as e:
                out.update(env=raw if isinstance(raw, dict) else None, errors=e.errors)
        self.reply(rid, **out)

    def do_env_validate(self, rid, req):
        root = self._root(req) if req.get("root") else None
        try:
            clean, warns = envs.validate(req.get("env"), root)
            self.reply(rid, ok=True, errors=[], warnings=warns, env=clean, secrets=envs.secret_names(clean), ports=envs.all_ports(clean))
        except envs.EnvError as e:
            self.reply(rid, ok=False, errors=e.errors, warnings=[], env=None)

    def do_env_save(self, rid, req):
        root = self._root(req)
        try:
            path = envs.save(root, req.get("env"))
        except envs.EnvError as e:
            self.fail(rid, "not saved: " + "; ".join(e.errors[:5]))
            return
        _, warns = envs.validate(envs.load(root), root)
        self.reply(rid, path=str(path), warnings=warns)

    def do_env_init(self, rid, req):
        root = self._root(req)
        if not isinstance(req.get("template"), str):
            raise ValueError("template is required")
        if (root / envs.ENV_FILE).exists() and req.get("overwrite") is not True:
            raise ValueError(".jade/env.json already exists; it was not changed")
        env = envs.init_template(req["template"])
        path = envs.save(root, env)
        self.reply(rid, env=env, path=str(path))

    def do_env_import(self, rid, req):
        root, src = self._root(req), req.get("source")
        if not isinstance(src, dict):
            raise ValueError("source is required")
        env, notes = envs.env_from_source(root, src)
        clean, warns = envs.validate(env, root)
        self.reply(rid, env=clean, notes=notes, warnings=warns)

    # -- state
    def do_env_status(self, rid, req):
        mgr = self._mgr(req)

        def work():
            if envs.load(mgr.root) is None:
                return {"status": {"state": "unconfigured", "containers": [], "project": mgr.project, "warnings": []}, "conflicts": []}
            st = mgr.status()
            return {"status": st, "conflicts": mgr.check_ports(running=st["state"] in ("running", "starting", "partial", "paused"))}

        self._env_async(rid, work)

    def do_env_overview(self, rid, req):
        roots = req.get("roots")
        if not isinstance(roots, list) or len(roots) > 80 or not all(isinstance(r, str) and r and len(r) < 1024 for r in roots):
            raise ValueError("roots must be a list of folders")
        cli = _engine(req)

        def work():
            rows = []
            for r in roots:
                p = Path(r)
                row = {"root": r, "name": p.name, "exists": False, "state": "none", "containers": [], "ports": [], "error": "", "sources": []}
                try:
                    if not p.is_dir():
                        row["state"] = "missing"
                    elif envs.load(p) is None:
                        row.update(state="unconfigured", sources=envs.detect_sources(p))
                    else:
                        m = eng.EnvManager(p, cli)
                        env, _ = m.definition()
                        st = m.status()
                        row.update(exists=True, project=m.project, ports=envs.all_ports(env), state=st["state"], containers=st["containers"])
                except (eng.EnvFail, envs.EnvError) as e:
                    row.update(state="error", error=str(e)[:300])
                rows.append(row)
            return {"rows": rows}

        self._env_async(rid, work)

    def do_env_stats(self, rid, req):
        mgr = self._mgr(req)
        self._env_async(rid, lambda: {"stats": mgr.stats()})

    # -- lifecycle
    def do_env_action(self, rid, req):
        action = req.get("action")
        if action not in ACTIONS:
            raise ValueError("action must be one of " + ", ".join(ACTIONS))
        delete = req.get("delete_data", False)
        if not isinstance(delete, bool) or (delete and action != "remove"):
            raise ValueError("delete_data is only for remove, and must be true or false")
        mgr = self._mgr(req, with_secrets=True)
        others = req.get("others") if isinstance(req.get("others"), dict) else None
        root_s = str(mgr.root)

        def work():
            self.emit({"event": "env_busy", "root": root_s, "action": action})
            try:
                if action in ("up", "rebuild"):
                    mgr.up(action == "rebuild", others)
                elif action == "remove":
                    mgr.remove(delete)
                else:
                    getattr(mgr, action)()
            finally:  # the page repaints from this event whether the action worked or not
                try:
                    st = mgr.status()
                except (eng.EnvFail, envs.EnvError):
                    st = None
                self.emit({"event": "env_update", "root": root_s, "status": st})
            return {"status": st}

        self._env_async(rid, work)

    # -- logs
    def do_env_logs(self, rid, req):
        mgr, svc, tail = self._mgr(req), _name(req), _tail(req)
        self._env_async(rid, lambda: {"lines": mgr.logs_text(svc, tail)})

    def do_env_logs_start(self, rid, req):
        mgr, svc, tail = self._mgr(req, with_secrets=True), _name(req), _tail(req)
        if self._env_streams is None:
            self._env_streams = {}
        if len(self._env_streams) >= 6:
            raise ValueError("too many log streams are open; close one first")
        sid = f"log{next(_IDS)}"

        def emit(lines):
            if lines is None:
                self._env_streams.pop(sid, None)
                self.emit({"event": "env_log_end", "stream": sid})
            else:
                self.emit({"event": "env_log", "stream": sid, "lines": lines})

        s = eng.LogStream(mgr.logs_argv(svc, tail, True), mgr.child_env(), [v for v in mgr.secrets.values() if v], emit, str(mgr.root))
        s.start()
        self._env_streams[sid] = s
        self.reply(rid, stream=sid)

    def do_env_logs_stop(self, rid, req):
        s = (self._env_streams or {}).pop(req.get("stream"), None)
        if s:
            s.stop()
        self.reply(rid, stopped=bool(s))

    def stop_env_streams(self) -> None:
        for s in list((self._env_streams or {}).values()):
            s.stop()

    # -- terminal, connections
    def do_env_exec_prefix(self, rid, req):
        self.reply(rid, argv=self._mgr(req).exec_prefix(_name(req)))

    def do_env_connections(self, rid, req):
        self.reply(rid, rows=self._mgr(req).connections())

    # -- images and volumes
    def do_env_images(self, rid, req):
        cli = _engine(req)
        self._env_async(rid, lambda: {"images": eng.EnvManager(Path.cwd(), cli).images()})

    def do_env_images_prune(self, rid, req):
        cli = _engine(req)
        self._env_async(rid, lambda: {"result": eng.EnvManager(Path.cwd(), cli).prune_images()})

    def do_env_volumes(self, rid, req):
        mgr = self._mgr(req)
        self._env_async(rid, lambda: {"volumes": mgr.volumes(), "project": mgr.project})

    def do_env_volume_rm(self, rid, req):
        mgr, name = self._mgr(req), req.get("name")
        self._env_async(rid, lambda: {"removed": mgr.remove_volume(name)})

    # -- the agent
    def do_env_runtime(self, rid, req):
        mgr = self._mgr(req)

        def work():
            if envs.load(mgr.root) is None:
                return {"runtime": None, "target": None, "note": "This project has no environment."}
            t = mgr.agent_target()
            if not t:
                return {"runtime": None, "target": None, "note": "The environment is not running, so commands stay on this computer."}
            if not t["workdir"]:
                return {"runtime": None, "target": t, "note": "This environment uses your own compose file: Jade cannot know where the project is mounted, so commands stay on this computer."}
            return {"runtime": {"kind": "docker", "container": t["container"], "workdir": t["workdir"]}, "target": t, "note": ""}

        self._env_async(rid, work)

    def attach_env_exec(self, rt, spec) -> None:
        """start_session `env_exec`: a bridge CLI runs through `docker exec` only when the CLI is installed in the container; otherwise it
        stays on the host and the chat says why."""
        if not spec or not getattr(rt, "bridge", None):
            return
        cli = box = wd = None
        if isinstance(spec, dict):
            cli, box, wd = spec.get("cli", "docker"), spec.get("container"), spec.get("workdir") or envs.WORKDIR
        if cli not in eng.KINDS or not isinstance(box, str) or not eng.NAME_RE.match(box) or not isinstance(wd, str) or not wd.startswith("/") or ".." in wd.split("/"):
            self.console.status("warn", "The environment was ignored (bad request); the AI runs on this computer.")
            return
        prog = (rt.bridge.bin_names or ("",))[0]
        if prog and eng.container_has_command(cli, box, prog):
            rt.bridge.exec_prefix = [cli, "exec", "-i", "-w", wd, box]
            self.console.status("info", f"{rt.bridge.label} runs inside the environment container {box}.")
        else:
            self.console.status("warn", f"{prog or 'The AI CLI'} is not installed in the environment image, so it keeps running on this computer. "
                                        "Install it in the image (or use the API key backend, whose commands do run inside the environment).")
