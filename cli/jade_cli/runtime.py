"""Where the API agent's terminal and file tools run: this computer (local), a Docker container or an SSH host.

Only the Jade API agent uses this. The Claude Code, Codex and Kiro bridge CLIs run their own tools and are not changed.

  {"kind": "local"}                                          today's behaviour (no object is built)
  {"kind": "docker", "image": "python:3.12"}                 the project folder is mounted at /work in a container Jade
                                                             creates on first use and stops (and removes) when the session ends
  {"kind": "docker", "container": "jade-x-app"}              an environment container that is already running (Environments page): commands
                                                             go into it with `docker exec`; Jade never starts, stops or removes it
  {"kind": "ssh", "host": "devbox", "path": "/srv/app"}     `host` is a Host from your ssh config; commands go through the
                                                             `ssh` CLI and files through the `scp` CLI

Nothing here uses a shell on this computer (argument lists only). No password is ever asked or stored: ssh runs with
BatchMode, so it only works with keys loaded in your ssh agent (or an unencrypted key your ssh config names).
"""
from __future__ import annotations

import hashlib
import os
import posixpath
import re
import shlex
import subprocess
import tempfile
from pathlib import Path

KINDS = ("local", "docker", "ssh")
IMAGE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,199}$")
HOST_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9._@-]{0,99}$")
REMOTE_PATH_RE = re.compile(r"^/[A-Za-z0-9._/+@%=,:~-]{0,299}$")
MAX_OUT = 20_000
MAX_FILE = 2_000_000
SSH_OPTS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"]
CONTAINER_ROOT = "/work"
CONTAINER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")
WORKDIR_RE = re.compile(r"^/[A-Za-z0-9._/-]{0,99}$")
SKIP_SECRET = re.compile(r"(?i)key|token|secret|password|credential")


class RuntimeFail(Exception):
    """A backend problem the agent should see as a tool error (docker or ssh missing, host unreachable, bad path)."""


def validate(cfg) -> dict:
    """Return a clean runtime config or raise ValueError. Anything not in the allowed shape is refused."""
    if cfg in (None, {}):
        return {"kind": "local"}
    if not isinstance(cfg, dict):
        raise ValueError("runtime must be an object")
    kind = cfg.get("kind", "local")
    if kind not in KINDS:
        raise ValueError("runtime kind must be local, docker or ssh")
    if kind == "local":
        return {"kind": "local"}
    if kind == "docker" and cfg.get("container") is not None:
        name, wd = cfg["container"], cfg.get("workdir") or CONTAINER_ROOT
        if not isinstance(name, str) or not CONTAINER_RE.match(name):
            raise ValueError("docker container name looks wrong")
        if not isinstance(wd, str) or not WORKDIR_RE.match(wd) or ".." in wd.split("/"):
            raise ValueError("docker workdir must be an absolute folder inside the container")
        return {"kind": "docker", "container": name, "workdir": wd}
    if kind == "docker":
        image = cfg.get("image")
        if not isinstance(image, str) or not IMAGE_RE.match(image):
            raise ValueError("docker image looks wrong (example: python:3.12)")
        return {"kind": "docker", "image": image}
    host, path = cfg.get("host"), cfg.get("path")
    if not isinstance(host, str) or not HOST_RE.match(host):
        raise ValueError("ssh host must be a Host name from your ssh config (letters, digits, . _ - @)")
    if not isinstance(path, str) or not REMOTE_PATH_RE.match(path) or ".." in path.split("/"):
        raise ValueError("remote path must be absolute, without spaces or .. (example: /srv/app)")
    return {"kind": "ssh", "host": host, "path": path.rstrip("/") or "/"}


def _env() -> dict:
    return {k: v for k, v in os.environ.items() if not SKIP_SECRET.search(k)}


def _exec(argv: list, timeout: float, cwd: str | None = None) -> tuple[int, str]:
    """Run one CLI with an argument list (never a shell). Returns (exit code, stdout + stderr). Tests patch this."""
    try:
        p = subprocess.run(argv, capture_output=True, stdin=subprocess.DEVNULL, text=True, timeout=timeout, cwd=cwd, env=_env(),
                           encoding="utf-8", errors="replace")
    except FileNotFoundError:
        raise RuntimeFail(f"{argv[0]} is not installed or not on PATH")
    except subprocess.TimeoutExpired:
        raise RuntimeFail(f"{argv[0]} timed out after {int(timeout)} s")
    return p.returncode, (p.stdout or "") + (p.stderr or "")


# -- command builders (pure: unit-tested without docker or ssh) ---------------------------
def container_name(root) -> str:
    return "jade-" + hashlib.sha1(str(root).encode("utf-8", "replace")).hexdigest()[:10]


def docker_run_argv(name: str, image: str, root) -> list:
    """Start a long-lived container. --entrypoint tail keeps the image's own entrypoint out of the way."""
    return ["docker", "run", "-d", "--rm", "--init", "--name", name, "-v", f"{root}:{CONTAINER_ROOT}", "-w", CONTAINER_ROOT,
            "--entrypoint", "tail", image, "-f", "/dev/null"]


def docker_exec_argv(name: str, command: str, workdir: str = CONTAINER_ROOT) -> list:
    return ["docker", "exec", "-w", workdir, name, "sh", "-c", command]


def docker_running_argv(name: str) -> list:
    return ["docker", "inspect", "-f", "{{.State.Running}}", name]


def docker_stop_argv(name: str) -> list:
    return ["docker", "stop", "-t", "2", name]


def ssh_argv(host: str, remote_cmd: str) -> list:
    return ["ssh", *SSH_OPTS, host, remote_cmd]


def ssh_command(path: str, command: str) -> str:
    return f"cd {shlex.quote(path)} && {command}"


def scp_argv(host: str, remote: str, local_name: str, upload: bool) -> list:
    """local_name is a bare file name and the call runs inside its folder, so a Windows `C:` never looks like a host."""
    far = f"{host}:{remote}"
    return ["scp", "-q", *SSH_OPTS, *((local_name, far) if upload else (far, local_name))]


def _tail(out: str) -> str:
    return out[-MAX_OUT:]


class Env:
    kind = "local"
    remote_files = False  # True when file tools must go through this object (ssh); docker files are the mounted project

    def describe(self) -> str:
        return ""

    def close(self) -> None:
        pass


class DockerEnv(Env):
    kind = "docker"

    def __init__(self, cfg: dict, root):
        self.existing = cfg.get("container")  # an environment container Jade does not own: only `docker exec` into it
        self.workdir = cfg.get("workdir", CONTAINER_ROOT)
        self.image, self.root = cfg.get("image", ""), Path(root)
        self.name = self.existing or container_name(self.root)
        self.up = False

    def describe(self) -> str:
        if self.existing:
            return f"Commands run inside the project environment container {self.name}; {self.workdir} is the working folder and holds the project. Files are edited on the host."
        return f"Commands run inside Docker container {self.name} (image {self.image}); the project is mounted at {CONTAINER_ROOT}, which is the working folder. Files are edited on the host."

    def ensure(self) -> None:
        if self.up:
            return
        rc, out = _exec(docker_running_argv(self.name), 20)
        if self.existing and not (rc == 0 and out.strip() == "true"):
            raise RuntimeFail(f"the environment container {self.name} is not running; start it from Environments")
        if not (rc == 0 and out.strip() == "true"):
            rc, out = _exec(docker_run_argv(self.name, self.image, self.root), 300)
            if rc != 0:
                raise RuntimeFail("docker could not start the container: " + out.strip()[-300:])
        self.up = True

    def run(self, command: str, timeout: int) -> tuple[int, str]:
        self.ensure()
        rc, out = _exec(docker_exec_argv(self.name, command, self.workdir), timeout)
        return rc, _tail(out)

    def close(self) -> None:
        if self.up and not self.existing:
            self.up = False
            try:
                _exec(docker_stop_argv(self.name), 30)  # --rm removes it
            except RuntimeFail:
                pass

    def test(self) -> tuple[bool, str]:
        try:
            rc, out = _exec(["docker", "version", "--format", "{{.Server.Version}}"], 20)
            if rc != 0:
                return False, "docker is installed but the engine did not answer: " + out.strip()[-200:]
            ver = out.strip()
            if self.existing:
                rc, out = _exec(docker_running_argv(self.name), 20)
                ok = rc == 0 and out.strip() == "true"
                return ok, f"docker {ver} is running; container {self.name} is " + ("running." if ok else "not running.")
            rc, _ = _exec(["docker", "image", "inspect", "--format", "{{.Id}}", self.image], 20)
        except RuntimeFail as e:
            return False, str(e)
        have = "image found" if rc == 0 else "image not on this computer yet (docker pulls it the first time)"
        return True, f"docker {ver} is running; {have}."


class SshEnv(Env):
    kind = "ssh"
    remote_files = True

    def __init__(self, cfg: dict, root=None):
        self.host, self.path = cfg["host"], cfg["path"]

    def describe(self) -> str:
        return f"Commands and file tools run on the SSH host {self.host}, in {self.path} (the working folder). Paths are on that host."

    def resolve(self, path: str) -> str:
        """Absolute remote path inside the configured folder, or RuntimeFail."""
        if not isinstance(path, str) or "\x00" in path or "\n" in path:
            raise RuntimeFail("bad path")
        full = posixpath.normpath(posixpath.join(self.path, path))
        if full != self.path and not full.startswith(self.path.rstrip("/") + "/"):
            raise RuntimeFail("path is outside the remote project folder")
        if not REMOTE_PATH_RE.match(full):
            raise RuntimeFail("remote path may only use letters, digits and . _ / + @ % = , : ~ -")
        if posixpath.basename(full).startswith(".env"):
            raise RuntimeFail("refusing to touch an .env file")
        return full

    def _ssh(self, remote_cmd: str, timeout: float) -> tuple[int, str]:
        return _exec(ssh_argv(self.host, remote_cmd), timeout)

    def run(self, command: str, timeout: int) -> tuple[int, str]:
        rc, out = self._ssh(ssh_command(self.path, command), timeout)
        return rc, _tail(out)

    def list_dir(self, path: str = ".") -> str:
        full = self.resolve(path)
        rc, out = self._ssh(f"ls -1Ap -- {shlex.quote(full)}", 30)
        if rc != 0:
            raise RuntimeFail("not a directory: " + out.strip()[-200:])
        names = [n for n in out.splitlines() if n and not posixpath.basename(n.rstrip("/")).startswith(".env")]
        rows = sorted(names, key=lambda n: (not n.endswith("/"), n.lower()))[:300]
        return "\n".join(("d " + n[:-1]) if n.endswith("/") else "f " + n for n in rows) or "(empty)"

    def read_text(self, path: str) -> str:
        full = self.resolve(path)
        with tempfile.TemporaryDirectory(prefix="jade-scp-") as d:
            rc, out = _exec(scp_argv(self.host, full, "f.tmp", upload=False), 60, cwd=d)
            if rc != 0:
                raise RuntimeFail("could not read the remote file: " + out.strip()[-200:])
            f = Path(d) / "f.tmp"
            if f.stat().st_size > MAX_FILE:
                raise RuntimeFail("file too large (>2MB); use search or a smaller file")
            return f.read_text(encoding="utf-8", errors="replace")

    def read_text_or_none(self, path: str) -> str | None:
        full = self.resolve(path)
        rc, _ = self._ssh(f"test -f {shlex.quote(full)}", 20)
        return self.read_text(path) if rc == 0 else None

    def write_text(self, path: str, text: str) -> None:
        full = self.resolve(path)
        rc, out = self._ssh(f"mkdir -p -- {shlex.quote(posixpath.dirname(full))}", 20)
        if rc != 0:
            raise RuntimeFail("could not create the remote folder: " + out.strip()[-200:])
        with tempfile.TemporaryDirectory(prefix="jade-scp-") as d:
            (Path(d) / "f.tmp").write_text(text, encoding="utf-8", newline="")
            rc, out = _exec(scp_argv(self.host, full, "f.tmp", upload=True), 60, cwd=d)
        if rc != 0:
            raise RuntimeFail("could not write the remote file: " + out.strip()[-200:])

    def search(self, pattern: str, path: str = ".", max_results: int = 100) -> str:
        # shortcut: grep -E on the host (extended regex), not Python's re; use run_command with rg when you need more.
        full = self.resolve(path)
        cmd = (f"grep -rnIE -m 20 --exclude-dir=.git --exclude-dir=node_modules --exclude-dir=.jade --exclude='.env*' "
               f"-e {shlex.quote(pattern)} -- {shlex.quote(full)} | head -n {int(max_results)}")
        rc, out = self._ssh(cmd, 60)
        return out.strip() or "(no matches)"

    def test(self) -> tuple[bool, str]:
        try:
            rc, out = self._ssh("echo jade-ok", 20)
            if rc != 0 or "jade-ok" not in out:
                return False, "could not log in without a password: " + out.strip()[-200:] + " (load your key into ssh-agent and try `ssh " + self.host + "`)"
            rc, out = self._ssh(f"test -d {shlex.quote(self.path)}", 20)
        except RuntimeFail as e:
            return False, str(e)
        if rc != 0:
            return False, f"connected to {self.host}, but {self.path} is not a folder there"
        return True, f"connected to {self.host}; {self.path} exists."


def make(cfg, root) -> Env | None:
    """The backend for a validated config, or None for local (the tools then use their normal code)."""
    c = validate(cfg)
    if c["kind"] == "docker":
        return DockerEnv(c, root)
    if c["kind"] == "ssh":
        return SshEnv(c, root)
    return None
