"""Environments, part two: detect Docker / Podman / WSL2, build the CLI argument lists, parse what the CLIs print, run the lifecycle.

Every command is an argument list handed to subprocess without a shell. `_run` is the single place that starts a program and the
one tests replace, so nothing here needs Docker to be tested. Jade never installs an engine: when one is missing the answer carries
the official install page and nothing else.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

from . import config as cfgmod
from . import envs
from .safety import redact

KINDS = ("docker", "podman")
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")
NOWIN = getattr(subprocess, "CREATE_NO_WINDOW", 0)
DOCS = {
    "docker-desktop": "https://docs.docker.com/desktop/",
    "docker-engine": "https://docs.docker.com/engine/install/",
    "compose": "https://docs.docker.com/compose/install/",
    "podman": "https://podman.io/docs/installation",
    "wsl": "https://learn.microsoft.com/windows/wsl/install",
}
MAX_LOG_LINE = 4000


class EnvFail(Exception):
    """A problem the user can act on (engine missing, port taken, secret not set). The message is safe to show."""


def _run(argv: list, timeout: float = 30, env: dict | None = None, cwd: str | None = None) -> tuple[int, str, str]:
    """Run one program with an argument list (never a shell). Returns (exit code, stdout, stderr). Tests patch this."""
    try:
        p = subprocess.run(argv, capture_output=True, stdin=subprocess.DEVNULL, timeout=timeout, env=env, cwd=cwd, creationflags=NOWIN)
    except FileNotFoundError:
        raise EnvFail(f"{argv[0]} is not installed or is not on PATH")
    except subprocess.TimeoutExpired:
        raise EnvFail(f"{argv[0]} did not answer within {int(timeout)} s")
    return p.returncode, _text(p.stdout), _text(p.stderr)


def _text(b) -> str:
    if isinstance(b, str):
        return b
    b = b or b""
    if b[:2] in (b"\xff\xfe", b"\xfe\xff") or (len(b) > 3 and b[1:2] == b"\x00" and b[3:4] == b"\x00"):
        return b.decode("utf-16", errors="replace").replace("\x00", "")  # wsl.exe prints UTF-16
    return b.decode("utf-8", errors="replace")


# -- detection -----------------------------------------------------------------------------------
def _json(text: str):
    try:
        return json.loads(text)
    except ValueError:
        return None


def detect_engine(kind: str, run=None, which=None) -> dict:
    """What one CLI (`docker` or `podman`) says: installed, daemon reachable, Docker Desktop or Engine, compose v2."""
    run, which = run or _run, which or shutil.which
    info = {"kind": kind, "installed": False, "path": "", "running": False, "client": "", "server": "", "desktop": False, "compose": "", "error": ""}
    path = which(kind)
    if not path:
        return info
    info.update(installed=True, path=str(path))
    try:
        rc, out, err = run([kind, "version", "--format", "json"], 20)
        d = _json(out) or {}
        info["client"] = str(((d.get("Client") or {}).get("Version")) or "")
        server = d.get("Server") or (d.get("Server") if isinstance(d, dict) else None)
        if kind == "docker":
            if isinstance(server, dict) and server.get("Version"):
                info.update(running=True, server=str(server["Version"]), desktop="desktop" in json.dumps(server.get("Platform", {})).lower())
            else:
                info["error"] = _first_line(err or out) or "the Docker daemon did not answer"
        else:
            rc2, _, err2 = run([kind, "info", "--format", "json"], 25)
            info["running"] = rc2 == 0
            if rc2 == 0:
                info["server"] = info["client"]
            else:
                info["error"] = _first_line(err2) or "the Podman service is not running (try `podman machine start`)"
        rc3, out3, _ = run([kind, "compose", "version", "--short"] if kind == "docker" else [kind, "compose", "version"], 20)
        m = re.search(r"\d+\.\d+(\.\d+)?", out3 or "")
        if rc3 == 0 and m:
            info["compose"] = m.group(0)
    except EnvFail as e:
        info["error"] = str(e)
    return info


def _first_line(text: str) -> str:
    for ln in (text or "").splitlines():
        if ln.strip():
            return redact(ln.strip())[:240]
    return ""


def wsl_status(run=None, which=None) -> dict:
    """Windows only: is WSL installed, which distros exist and is one of them WSL 2?"""
    run, which = run or _run, which or shutil.which
    st = {"available": False, "wsl2": False, "default_version": 0, "distros": [], "error": ""}
    if not which("wsl.exe") and not which("wsl"):
        return st
    st["available"] = True
    try:
        rc, out, _ = run(["wsl.exe", "-l", "-v"], 15)
        if rc == 0:
            for ln in out.splitlines()[1:]:
                m = re.match(r"^\s*(\*)?\s*(\S+)\s+(\S+)\s+(\d)\s*$", ln)
                if m:
                    st["distros"].append({"name": m.group(2), "state": m.group(3), "version": int(m.group(4)), "default": bool(m.group(1))})
        rc, out, _ = run(["wsl.exe", "--status"], 15)
        for ln in out.splitlines():
            m = re.search(r"(\d)\s*$", ln.strip())
            if m and re.search(r"(?i)vers", ln):
                st["default_version"] = int(m.group(1))
                break
    except EnvFail as e:
        st["error"] = str(e)
    st["wsl2"] = st["default_version"] == 2 or any(d["version"] == 2 for d in st["distros"])
    return st


def guidance(engines: list, wsl: dict | None, platform: str) -> list:
    """Plain next steps with an official link. Jade never installs anything itself."""
    out = []
    usable = [e for e in engines if e["installed"] and e["running"] and e["compose"]]
    if usable:
        return out
    inst = [e for e in engines if e["installed"]]
    if not inst:
        if platform == "win32":
            out.append({"id": "install-desktop", "level": "error", "title": "Install Docker Desktop (or Podman)", "url": DOCS["docker-desktop"],
                        "text": "No container engine was found. Docker Desktop for Windows needs WSL 2. Install it from the official page, restart Jade, then press Check again."})
        elif platform == "darwin":
            out.append({"id": "install-desktop", "level": "error", "title": "Install Docker Desktop (or Podman)", "url": DOCS["docker-desktop"],
                        "text": "No container engine was found. Install Docker Desktop for Mac from the official page, restart Jade, then press Check again."})
        else:
            out.append({"id": "install-engine", "level": "error", "title": "Install Docker Engine (or Podman)", "url": DOCS["docker-engine"],
                        "text": "No container engine was found. Follow the official instructions for your distribution, add your user to the docker group, then press Check again."})
        out.append({"id": "install-podman", "level": "info", "title": "Prefer Podman?", "url": DOCS["podman"], "text": "Podman works too. Jade uses `podman compose` when it finds it."})
    for e in inst:
        if not e["running"]:
            out.append({"id": f"start-{e['kind']}", "level": "error", "title": f"{e['kind'].title()} is installed but not running", "url": DOCS["docker-desktop"] if e["kind"] == "docker" else DOCS["podman"],
                        "text": (e["error"] or "The engine did not answer") + ". Start Docker Desktop (or the service) and press Check again." if e["kind"] == "docker" else
                        (e["error"] or "The engine did not answer") + ". Run `podman machine start` (macOS, Windows) or start the podman service, then press Check again."})
        elif not e["compose"]:
            out.append({"id": f"compose-{e['kind']}", "level": "error", "title": f"{e['kind'].title()} Compose v2 is missing", "url": DOCS["compose"],
                        "text": "Jade runs environments through `compose`. Install the Compose v2 plugin from the official page."})
    if platform == "win32" and wsl is not None:
        if not wsl["available"]:
            out.append({"id": "wsl-missing", "level": "warn", "title": "WSL is not installed", "url": DOCS["wsl"], "text": "Docker Desktop and Podman on Windows use WSL 2. Install it from the official page (`wsl --install` in an administrator terminal)."})
        elif not wsl["wsl2"]:
            out.append({"id": "wsl1", "level": "warn", "title": "WSL 2 is not set up", "url": DOCS["wsl"], "text": "Your distributions run WSL 1. Run `wsl --set-default-version 2` and convert them with `wsl --set-version <name> 2`."})
    return out


def detect(preferred: str = "", run=None, which=None, platform: str | None = None) -> dict:
    """The answer of the Environments page: every engine, the one Jade will use, WSL on Windows, and what to do when none works."""
    platform = platform or sys.platform
    engines = [detect_engine(k, run, which) for k in KINDS]
    wsl = wsl_status(run, which) if platform == "win32" else None
    ready = [e for e in engines if e["installed"] and e["running"] and e["compose"]]
    pick = next((e for e in ready if e["kind"] == preferred), None) or (ready[0] if ready else None)
    return {"engines": engines, "active": pick["kind"] if pick else "", "ready": bool(pick), "wsl": wsl, "platform": platform,
            "guidance": guidance(engines, wsl, platform)}


# -- argument builders (pure) ----------------------------------------------------------------------
def compose_argv(cli: str, project: str, file: str, project_dir: str, *args: str) -> list:
    return [cli, "compose", "-p", project, "--project-directory", str(project_dir), "-f", str(file), *args]


def up_args(rebuild: bool = False) -> list:
    return ["up", "-d", "--remove-orphans", "--wait", *(["--build", "--force-recreate"] if rebuild else [])]


def down_args(delete_data: bool = False) -> list:
    return ["down", "--remove-orphans", *(["--volumes"] if delete_data else [])]


def logs_args(service: str | None = None, tail: int = 200, follow: bool = True) -> list:
    return ["logs", "--no-color", "--timestamps", "--tail", str(max(0, min(int(tail), 5000))), *(["--follow"] if follow else []), *([service] if service else [])]


def ps_args() -> list:
    return ["ps", "--all", "--format", "json"]


def stats_argv(cli: str, names: list) -> list:
    return [cli, "stats", "--no-stream", "--format", "json", *names]


def exec_prefix(cli: str, project: str, file: str, project_dir: str, service: str, workdir: str = envs.WORKDIR) -> list:
    """`docker compose ... exec -T -w /workspace app`: add the command after it (the Terminal pane has no TTY, hence -T)."""
    return compose_argv(cli, project, file, project_dir, "exec", "-T", "-w", workdir, service)


def images_argv(cli: str) -> list:
    return [cli, "image", "ls", "--format", "json"]


def volumes_argv(cli: str, project: str) -> list:
    return [cli, "volume", "ls", "--filter", f"label=com.docker.compose.project={project}", "--format", "json"]


def df_argv(cli: str) -> list:
    return [cli, "system", "df", "-v", "--format", "json"]


def prune_images_argv(cli: str) -> list:
    return [cli, "image", "prune", "--all", "--force"]


def volume_rm_argv(cli: str, name: str) -> list:
    return [cli, "volume", "rm", name]


# -- parsers (pure) --------------------------------------------------------------------------------
def _rows(text: str) -> list:
    """JSON from a CLI: one array, or one object per line (compose v2 changed between releases)."""
    text = (text or "").strip()
    if not text:
        return []
    whole = _json(text)
    if isinstance(whole, list):
        return [r for r in whole if isinstance(r, dict)]
    if isinstance(whole, dict):
        return [whole]
    rows = []
    for ln in text.splitlines():
        d = _json(ln.strip())
        if isinstance(d, dict):
            rows.append(d)
    return rows


def _ports_of(row: dict) -> list:
    out = []
    for p in row.get("Publishers") or []:
        if isinstance(p, dict) and p.get("PublishedPort"):
            out.append({"host": int(p["PublishedPort"]), "container": int(p.get("TargetPort") or 0), "bind": p.get("URL") or "", "proto": p.get("Protocol") or "tcp"})
    if not out and isinstance(row.get("Ports"), str):  # `0.0.0.0:8080->80/tcp, :::8080->80/tcp`
        for m in re.finditer(r"(?:(\d{1,3}(?:\.\d{1,3}){3}):)?(\d+)->(\d+)/(tcp|udp)", row["Ports"]):
            out.append({"host": int(m.group(2)), "container": int(m.group(3)), "bind": m.group(1) or "", "proto": m.group(4)})
    seen, uniq = set(), []
    for p in out:
        k = (p["host"], p["container"], p["proto"])
        if k not in seen:
            seen.add(k)
            uniq.append(p)
    return uniq


def parse_ps(text: str) -> list:
    """`compose ps --all --format json` -> [{id, name, service, image, state, health, status, exit_code, ports}]."""
    out = []
    for r in _rows(text):
        out.append({"id": str(r.get("ID") or "")[:12], "name": str(r.get("Name") or ""), "service": str(r.get("Service") or ""), "image": str(r.get("Image") or ""),
                    "state": str(r.get("State") or "").lower(), "health": str(r.get("Health") or "").lower(), "status": str(r.get("Status") or ""),
                    "exit_code": r.get("ExitCode") if isinstance(r.get("ExitCode"), int) else None, "ports": _ports_of(r)})
    return sorted(out, key=lambda c: (c["service"] != envs.MAIN, c["service"]))


def env_state(containers: list) -> str:
    """One word for the whole environment: none (no containers), running, starting, paused, stopped, partial, unhealthy, error."""
    if not containers:
        return "none"
    st = [c["state"] for c in containers]
    if any(c["state"] == "exited" and c["exit_code"] not in (0, None) for c in containers) or any(s == "dead" for s in st):
        return "error"
    if any(c["health"] == "unhealthy" for c in containers):
        return "unhealthy"
    if all(s == "paused" for s in st):
        return "paused"
    if all(s == "running" for s in st):
        return "starting" if any(c["health"] == "starting" for c in containers) else "running"
    if all(s in ("exited", "created") for s in st):
        return "stopped"
    return "partial"


def parse_size(text) -> float:
    """'12.5MiB' / '1.2GB' / '980kB' -> bytes (0 when it cannot be read)."""
    m = re.match(r"^\s*([\d.]+)\s*([A-Za-z]*)", str(text or ""))
    if not m:
        return 0.0
    mult = {"": 1, "b": 1, "kb": 1e3, "kib": 1024, "mb": 1e6, "mib": 1024 ** 2, "gb": 1e9, "gib": 1024 ** 3, "tb": 1e12, "tib": 1024 ** 4}.get(m.group(2).lower(), 1)
    try:
        return float(m.group(1)) * mult
    except ValueError:
        return 0.0


def _pair(text: str) -> tuple:
    a, _, b = str(text or "").partition("/")
    return parse_size(a), parse_size(b)


def parse_stats(text: str) -> list:
    """`docker stats --no-stream --format json` -> [{name, id, cpu, mem_used, mem_limit, mem_pct, net_in, net_out}]."""
    out = []
    for r in _rows(text):
        used, limit = _pair(r.get("MemUsage"))
        nin, nout = _pair(r.get("NetIO"))
        pct = lambda v: float(str(v or "0").strip().rstrip("%") or 0) if re.match(r"^\s*[\d.]+%?\s*$", str(v or "0")) else 0.0
        out.append({"name": str(r.get("Name") or r.get("Container") or ""), "id": str(r.get("ID") or "")[:12], "cpu": pct(r.get("CPUPerc")), "mem_used": used,
                    "mem_limit": limit, "mem_pct": pct(r.get("MemPerc")), "net_in": nin, "net_out": nout})
    return out


LOG_RE = re.compile(r"^(?P<svc>[A-Za-z0-9_.-]+?)(?:-\d+)?\s+\|\s?(?P<rest>.*)$")
TS_RE = re.compile(r"^(?P<ts>\d{4}-\d{2}-\d{2}T[\d:.]+Z?)\s(?P<msg>.*)$")


def parse_log_line(line: str, secrets: list | None = None) -> dict:
    """`app-1  | 2026-01-01T10:00:00.123Z hello` -> {service, ts, text, level}. Secret values and key-like text are removed."""
    line = line.rstrip("\r\n")[:MAX_LOG_LINE]
    svc, rest = "", line
    m = LOG_RE.match(line)
    if m:
        svc, rest = m.group("svc"), m.group("rest")
    ts = ""
    t = TS_RE.match(rest)
    if t:
        ts, rest = t.group("ts"), t.group("msg")
    return {"service": svc, "ts": ts, "text": clean(rest, secrets), "level": _level(rest)}


def _level(text: str) -> str:
    low = text.lower()
    if re.search(r"\b(error|fatal|panic|exception|failed)\b", low):
        return "error"
    if re.search(r"\b(warn|warning)\b", low):
        return "warn"
    return "info"


def clean(text: str, secrets: list | None = None) -> str:
    """Remove the values of this environment's secrets, then anything key-like."""
    for s in secrets or []:
        if isinstance(s, str) and len(s) >= 4:
            text = text.replace(s, "[REDACTED]")
    return redact(text)


def parse_images(text: str, used: set | None = None) -> list:
    """`image ls --format json` -> [{id, name, tag, size, created, in_use}]. `used` holds image names and ids that containers use."""
    used = used or set()
    out = []
    for r in _rows(text):
        name, tag, iid = str(r.get("Repository") or ""), str(r.get("Tag") or ""), str(r.get("ID") or "")[:12]
        ref = f"{name}:{tag}" if tag and tag != "<none>" else name
        out.append({"id": iid, "name": name, "tag": tag, "size": parse_size(r.get("Size")), "size_text": str(r.get("Size") or ""), "created": str(r.get("CreatedSince") or ""),
                    "in_use": ref in used or iid in used or name in used})
    return out


def parse_volumes(text: str, sizes: dict | None = None) -> list:
    out = []
    for r in _rows(text):
        n = str(r.get("Name") or "")
        if n:
            out.append({"name": n, "driver": str(r.get("Driver") or ""), "size": (sizes or {}).get(n)})
    return out


def parse_df_volumes(text: str) -> dict:
    """Volume sizes from `system df -v --format json` (newer engines). Empty when this engine cannot print it."""
    d = _json((text or "").strip())
    vols = d.get("Volumes") if isinstance(d, dict) else None
    return {str(v.get("Name")): parse_size(v.get("Size")) for v in vols or [] if isinstance(v, dict) and v.get("Name")}


# -- the manager -----------------------------------------------------------------------------------
def envs_dir() -> Path:
    return cfgmod.config_dir() / "envs"


class EnvManager:
    """The lifecycle of one project's environment. `run` and `probe` are injectable for tests."""

    def __init__(self, root, cli: str = "docker", secrets: dict | None = None, run=None, probe=None, base_dir: Path | None = None):
        if cli not in KINDS:
            raise EnvFail("engine must be docker or podman")
        self.root, self.cli = Path(root).resolve(), cli
        self.secrets = {k: v for k, v in (secrets or {}).items() if isinstance(k, str) and isinstance(v, str)}
        self.run = run or _run
        self.probe = probe or envs.listening_probe
        self.base = Path(base_dir) if base_dir else envs_dir()
        self._env = None
        self._warnings: list = []

    # -- definition
    def definition(self) -> tuple[dict, list]:
        if self._env is None:
            raw = envs.load(self.root)
            if raw is None:
                raise EnvFail("this project has no environment yet (.jade/env.json). Create one from a template first.")
            try:
                self._env, self._warnings = envs.validate(raw, self.root)
            except envs.EnvError as e:
                raise EnvFail("the environment file is not valid: " + "; ".join(e.errors[:4]))
        return self._env, self._warnings

    @property
    def project(self) -> str:
        raw = envs.load(self.root) if self._env is None else self._env
        return envs.project_name(self.root, raw if isinstance(raw, dict) else None)

    def compose_file(self) -> str:
        """The compose file to run: the user's own (compose mode, untouched) or the one Jade generates in its config folder."""
        env, _ = self.definition()
        if env.get("compose"):
            return str(self.root / env["compose"]["file"])
        d = self.base / self.project
        d.mkdir(parents=True, exist_ok=True)
        f = d / "compose.yaml"
        text = envs.generate_compose(env, self.root, self.project, dotenv_exists=bool(env.get("env_file")) and (self.root / env["env_file"]).is_file())
        if not f.is_file() or f.read_text(encoding="utf-8") != text:
            f.write_text(text, encoding="utf-8")
        return str(f)

    def argv(self, *args: str) -> list:
        return compose_argv(self.cli, self.project, self.compose_file(), str(self.root), *args)

    def child_env(self) -> dict:
        """The environment of the compose process: this process's own plus the secrets. Nothing else is added and nothing is written."""
        e = dict(os.environ)
        e.update(self.secrets)
        return e

    def missing_secrets(self) -> list:
        env, _ = self.definition()
        have = set(self.secrets) | set(os.environ)
        return [n for n in envs.secret_names(env) if n not in have]

    def _values(self) -> list:
        return [v for v in self.secrets.values() if v]

    def _do(self, args: list, timeout: float = 600) -> str:
        rc, out, err = self.run(self.argv(*args), timeout, self.child_env(), str(self.root))
        text = clean((out + ("\n" + err if err else "")).strip(), self._values())
        if rc != 0:
            raise EnvFail(f"{self.cli} compose {args[0]} failed: " + text[-600:])
        return text

    # -- lifecycle
    def check_ports(self, others: dict | None = None, running: bool = False) -> list:
        env, _ = self.definition()
        if env.get("compose"):
            return []
        return envs.port_conflicts(env, others, self.probe, skip_listening=running)

    def up(self, rebuild: bool = False, others: dict | None = None) -> str:
        env, _ = self.definition()
        miss = self.missing_secrets()
        if miss:
            raise EnvFail("these secrets have no value yet: " + ", ".join(miss) + ". Set them in Environments > Settings (desktop) or export them before `jade env up`.")
        busy = self.check_ports(others, running=env_state(self.status()["containers"]) in ("running", "starting", "partial", "paused"))
        if busy:
            raise EnvFail("port conflict: " + "; ".join(f"{c['port']} ({c['service']}) is used by {c['with']}" for c in busy))
        return self._do(up_args(rebuild))

    def start(self) -> str:
        return self._do(["start"])

    def stop(self) -> str:
        return self._do(["stop"], 180)

    def restart(self) -> str:
        return self._do(["restart"], 180)

    def pause(self) -> str:
        return self._do(["pause"], 60)

    def unpause(self) -> str:
        return self._do(["unpause"], 60)

    def remove(self, delete_data: bool = False) -> str:
        return self._do(down_args(delete_data), 300)

    def status(self) -> dict:
        env, warns = self.definition()
        rc, out, err = self.run(self.argv(*ps_args()), 30, self.child_env(), str(self.root))
        if rc != 0:
            raise EnvFail(f"{self.cli} compose ps failed: " + clean((err or out).strip(), self._values())[-300:])
        cs = parse_ps(out)
        return {"project": self.project, "state": env_state(cs), "containers": cs, "warnings": warns, "compose": bool(env.get("compose"))}

    def stats(self, containers: list | None = None) -> list:
        cs = containers if containers is not None else self.status()["containers"]
        names = [c["name"] for c in cs if c["state"] == "running" and NAME_RE.match(c["name"] or "")]
        if not names:
            return []
        rc, out, err = self.run(stats_argv(self.cli, names), 30)
        if rc != 0:
            raise EnvFail("stats failed: " + _first_line(err or out))
        return parse_stats(out)

    def exec_prefix(self, service: str | None = None) -> list:
        env, _ = self.definition()
        svc = service or env.get("agent_service") or envs.MAIN
        if not NAME_RE.match(svc):
            raise EnvFail("bad service name")
        return exec_prefix(self.cli, self.project, self.compose_file(), str(self.root), svc)

    def logs_argv(self, service: str | None = None, tail: int = 200, follow: bool = True) -> list:
        if service is not None and not NAME_RE.match(service):
            raise EnvFail("bad service name")
        return self.argv(*logs_args(service, tail, follow))

    def logs_text(self, service: str | None = None, tail: int = 200) -> list:
        rc, out, err = self.run(self.logs_argv(service, tail, False), 30, self.child_env(), str(self.root))
        if rc != 0:
            raise EnvFail("logs failed: " + _first_line(err or out))
        return [parse_log_line(ln, self._values()) for ln in out.splitlines()]

    def connections(self) -> list:
        env, _ = self.definition()
        return envs.connection_strings(env)

    # -- images and volumes
    def images(self) -> list:
        rc, out, err = self.run(images_argv(self.cli), 30)
        if rc != 0:
            raise EnvFail("image list failed: " + _first_line(err or out))
        rc2, ps, _ = self.run([self.cli, "ps", "--all", "--format", "{{.Image}}"], 30)
        used = {ln.strip() for ln in ps.splitlines() if ln.strip()} if rc2 == 0 else set()
        return parse_images(out, used)

    def prune_images(self) -> str:
        rc, out, err = self.run(prune_images_argv(self.cli), 300)
        if rc != 0:
            raise EnvFail("prune failed: " + _first_line(err or out))
        return _first_line(out.splitlines()[-1] if out.strip() else "") or "done"

    def volumes(self) -> list:
        rc, out, err = self.run(volumes_argv(self.cli, self.project), 30)
        if rc != 0:
            raise EnvFail("volume list failed: " + _first_line(err or out))
        rc2, df, _ = self.run(df_argv(self.cli), 60)
        return parse_volumes(out, parse_df_volumes(df) if rc2 == 0 else {})

    def remove_volume(self, name: str) -> str:
        if not isinstance(name, str) or not NAME_RE.match(name) or name not in {v["name"] for v in self.volumes()}:
            raise EnvFail("that volume does not belong to this project")
        if env_state(self.status()["containers"]) in ("running", "starting", "partial", "paused"):
            raise EnvFail("stop the environment before deleting its data")
        rc, out, err = self.run(volume_rm_argv(self.cli, name), 60)
        if rc != 0:
            raise EnvFail("could not delete the volume: " + _first_line(err or out))
        return name

    # -- the agent
    def agent_target(self) -> dict | None:
        """The running container that Jade's commands should use: {container, workdir, service}. None when it is not running."""
        env, _ = self.definition()
        svc = env.get("agent_service") or envs.MAIN
        for c in self.status()["containers"]:
            if c["service"] == svc and c["state"] == "running" and NAME_RE.match(c["name"] or ""):
                return {"container": c["name"], "workdir": envs.WORKDIR if not env.get("compose") else "", "service": svc}
        return None

    def has_command(self, container: str, program: str) -> bool:
        return container_has_command(self.cli, container, program, self.run)


def container_has_command(cli: str, container: str, program: str, run=None) -> bool:
    """Is `program` installed in the container? (Asked before a bridge CLI is started with `docker exec`.)"""
    if cli not in KINDS or not NAME_RE.match(container or "") or not re.match(r"^[A-Za-z0-9._-]{1,40}$", program or ""):
        return False
    try:
        rc, _, _ = (run or _run)([cli, "exec", container, "sh", "-c", f"command -v {program}"], 20)
    except EnvFail:
        return False
    return rc == 0


class LogStream:
    """`compose logs --follow` in a thread. Lines are parsed, cleaned and handed to `emit(list_of_lines)` in small batches."""

    def __init__(self, argv: list, env: dict, secrets: list, emit, cwd: str | None = None):
        self.argv, self.env, self.secrets, self.emit, self.cwd = argv, env, secrets, emit, cwd
        self.proc = None
        self.stopped = False
        self.lock, self.batch, self.timer = threading.Lock(), [], None
        self.thread = threading.Thread(target=self._pump, daemon=True)

    def start(self) -> None:
        try:
            self.proc = subprocess.Popen(self.argv, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, env=self.env, cwd=self.cwd,
                                         creationflags=NOWIN)
        except FileNotFoundError:
            raise EnvFail(f"{self.argv[0]} is not installed or is not on PATH")
        self.thread.start()

    def _flush(self) -> None:
        with self.lock:
            batch, self.batch, self.timer = self.batch, [], None
        if batch:
            self.emit(batch)

    def _pump(self) -> None:
        try:
            for raw in iter(self.proc.stdout.readline, b""):
                line = parse_log_line(raw.decode("utf-8", errors="replace"), self.secrets)
                with self.lock:
                    self.batch.append(line)
                    full = len(self.batch) >= 50
                    if not full and self.timer is None:
                        self.timer = threading.Timer(0.15, self._flush)  # a quiet service still shows its last lines within 150 ms
                        self.timer.daemon = True
                        self.timer.start()
                if full:
                    self._flush()
        except (OSError, ValueError):
            pass
        finally:
            if self.timer:
                self.timer.cancel()
            self._flush()
            try:
                self.proc.stdout.close()
                self.proc.wait(timeout=5)
            except (OSError, subprocess.TimeoutExpired):
                pass
            self.emit(None)  # the stream ended
    def stop(self) -> None:
        self.stopped = True
        p = self.proc
        if p and p.poll() is None:
            try:
                p.terminate()
                p.wait(timeout=3)
            except (OSError, subprocess.TimeoutExpired):
                try:
                    p.kill()
                except OSError:
                    pass
