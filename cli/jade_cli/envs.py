"""Project environments: the `.jade/env.json` schema, the template catalog, the compose generator, port checks and imports.

An environment is a small Docker (or Podman) setup that belongs to one project folder:

  {"version": 1, "image": "node:22-bookworm-slim", "ports": ["3000:3000"], "env": {"NODE_ENV": "development"},
   "secrets": ["API_TOKEN"], "setup": ["npm ci"], "start": "npm run dev",
   "services": [{"name": "db", "template": "postgres"}], "limits": {"cpus": 2, "memory": "2g"}}

The file lives at `<project>/.jade/env.json`. Secrets are NAMES only: their values come from the environment of the process that
starts the containers (the desktop app injects them from its encrypted store) and are never written to any file. Jade writes a
generated compose file into its own config folder and never touches the user's compose or Dockerfile.

Everything here is pure (no subprocess, no network) so it is tested without Docker. Lifecycle commands live in envs_engine.py.
"""
from __future__ import annotations

import hashlib
import json
import re
import socket
from pathlib import Path

VERSION = 1
ENV_FILE = Path(".jade") / "env.json"
WORKDIR = "/workspace"
MAIN = "app"
IMPORT_FILES = ("devcontainer.json", ".devcontainer/devcontainer.json", ".devcontainer.json", "compose.yaml", "compose.yml",
                "docker-compose.yaml", "docker-compose.yml", "Dockerfile")

NAME_RE = re.compile(r"^[a-z][a-z0-9_-]{0,31}$")
ENV_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
IMAGE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,199}$")
MEM_RE = re.compile(r"^[1-9][0-9]{0,5}(\.[0-9]+)?[kmg]$", re.I)
DUR_RE = re.compile(r"^[1-9][0-9]{0,3}(ms|s|m)$")
PORT_RE = re.compile(r"^(?:(\d{1,3}(?:\.\d{1,3}){3}):)?(\d{1,5}):(\d{1,5})(?:/(tcp|udp))?$")
REL_RE = re.compile(r"^[A-Za-z0-9._][A-Za-z0-9._/ -]{0,199}$")
CPATH_RE = re.compile(r"^/[A-Za-z0-9._/@+=,:-]{0,199}$")
FILE_RE = re.compile(r"^[A-Za-z0-9._][A-Za-z0-9._/-]{0,199}$")
SECRETISH = re.compile(r"(?i)(PASSWORD|PASSWD|SECRET|TOKEN|PRIVATE_KEY|API_KEY|ACCESS_KEY)(?!_ID)")
BAD_MOUNT = re.compile(r"(?i)docker\.sock|podman\.sock|^/(etc|root|home|var|proc|sys|dev|usr|boot)?$|^~|^[a-z]:[\\/]")
TOP_KEYS = {"version", "name", "image", "dockerfile", "context", "compose", "agent_service", "ports", "env", "secrets", "env_file",
            "volumes", "setup", "start", "healthcheck", "limits", "services", "privileged", "host_network"}
SVC_KEYS = {"name", "template", "image", "ports", "env", "secrets", "volumes", "healthcheck", "limits"}
DEFAULT_LIMITS = {"cpus": 2.0, "memory": "2g"}
SERVICE_LIMITS = {"cpus": 1.0, "memory": "1g"}

# Pinned official images (tag, not digest: the tag is what you read in a review; bump it on purpose).
SERVICE_TEMPLATES = {
    "postgres": {"label": "PostgreSQL", "image": "postgres:16.4-alpine", "ports": ["5432:5432"], "env": {"POSTGRES_USER": "app", "POSTGRES_DB": "app"},
                 "secrets": ["POSTGRES_PASSWORD"], "volume": "/var/lib/postgresql/data", "secret_var": "POSTGRES_PASSWORD",
                 "health": ["CMD-SHELL", "pg_isready -U app -d app"], "conn": "postgresql://app:{password}@localhost:{port}/app"},
    "redis": {"label": "Redis", "image": "redis:7.4.1-alpine", "ports": ["6379:6379"], "env": {}, "secrets": [], "volume": "/data",
              "health": ["CMD", "redis-cli", "ping"], "conn": "redis://localhost:{port}"},
    "mysql": {"label": "MySQL", "image": "mysql:8.4.3", "ports": ["3306:3306"], "env": {"MYSQL_DATABASE": "app", "MYSQL_USER": "app"},
              "secrets": ["MYSQL_PASSWORD", "MYSQL_ROOT_PASSWORD"], "volume": "/var/lib/mysql", "secret_var": "MYSQL_PASSWORD",
              "health": ["CMD-SHELL", "mysqladmin ping -h 127.0.0.1 --silent"], "conn": "mysql://app:{password}@localhost:{port}/app"},
    "mongo": {"label": "MongoDB", "image": "mongo:7.0.14", "ports": ["27017:27017"], "env": {"MONGO_INITDB_ROOT_USERNAME": "root"},
              "secrets": ["MONGO_INITDB_ROOT_PASSWORD"], "volume": "/data/db", "secret_var": "MONGO_INITDB_ROOT_PASSWORD",
              "health": ["CMD-SHELL", "mongosh --quiet --eval 'db.adminCommand({ping:1})' || exit 1"],
              "conn": "mongodb://root:{password}@localhost:{port}/?authSource=admin"},
    "rabbitmq": {"label": "RabbitMQ", "image": "rabbitmq:3.13.7-management-alpine", "ports": ["5672:5672", "15672:15672"], "env": {"RABBITMQ_DEFAULT_USER": "app"},
                 "secrets": ["RABBITMQ_DEFAULT_PASS"], "volume": "/var/lib/rabbitmq", "secret_var": "RABBITMQ_DEFAULT_PASS",
                 "health": ["CMD", "rabbitmq-diagnostics", "-q", "ping"], "conn": "amqp://app:{password}@localhost:{port}"},
    "localstack": {"label": "LocalStack (AWS)", "image": "localstack/localstack:3.8.1", "ports": ["4566:4566"], "env": {"SERVICES": "s3,sqs,sns,dynamodb"},
                   "secrets": [], "volume": "/var/lib/localstack",
                   "health": ["CMD-SHELL", "curl -sf http://localhost:4566/_localstack/health >/dev/null"], "conn": "http://localhost:{port}"},
}

PROJECT_TEMPLATES = {
    "node": {"label": "Node.js", "env": {"version": 1, "image": "node:22-bookworm-slim", "ports": ["3000:3000"], "env": {"NODE_ENV": "development"},
             "volumes": [{"name": "node_modules", "target": "/workspace/node_modules"}], "setup": ["npm ci"]}},
    "python": {"label": "Python", "env": {"version": 1, "image": "python:3.12-slim", "ports": ["8000:8000"], "env": {"PYTHONUNBUFFERED": "1"},
               "volumes": [{"name": "pip-cache", "target": "/root/.cache/pip"}], "setup": ["test ! -f requirements.txt || pip install -r requirements.txt"]}},
    "java-spring": {"label": "Java / Spring", "env": {"version": 1, "image": "maven:3.9.9-eclipse-temurin-21", "ports": ["8080:8080"],
                    "volumes": [{"name": "m2", "target": "/root/.m2"}], "setup": ["mvn -B -q dependency:go-offline"],
                    "limits": {"cpus": 2, "memory": "3g"}}},
    "dotnet": {"label": ".NET", "env": {"version": 1, "image": "mcr.microsoft.com/dotnet/sdk:8.0", "ports": ["5000:5000"], "env": {"DOTNET_CLI_TELEMETRY_OPTOUT": "1"},
               "volumes": [{"name": "nuget", "target": "/root/.nuget/packages"}], "setup": ["dotnet restore"]}},
    "go": {"label": "Go", "env": {"version": 1, "image": "golang:1.23-bookworm", "ports": ["8080:8080"],
           "volumes": [{"name": "gomod", "target": "/go/pkg/mod"}], "setup": ["go mod download"]}},
    "postgres-redis": {"label": "App + Postgres + Redis", "env": {"version": 1, "image": "debian:12-slim", "ports": ["8080:8080"],
                       "env": {"DATABASE_URL_HOST": "db", "REDIS_URL": "redis://cache:6379"},
                       "services": [{"name": "db", "template": "postgres"}, {"name": "cache", "template": "redis"}]}},
    "localstack": {"label": "App + LocalStack", "env": {"version": 1, "image": "alpine:3.20", "env": {"AWS_ENDPOINT_URL": "http://localstack:4566", "AWS_DEFAULT_REGION": "us-east-1",
                   "AWS_ACCESS_KEY_ID": "test"}, "secrets": ["AWS_SECRET_ACCESS_KEY"], "services": [{"name": "localstack", "template": "localstack"}]}},
}


class EnvError(ValueError):
    """The environment is not valid. `errors` holds one readable line per problem, each starting with its place (services[0].ports[1])."""

    def __init__(self, errors):
        self.errors = list(errors) if not isinstance(errors, str) else [errors]
        super().__init__("; ".join(self.errors))


# -- ports ---------------------------------------------------------------------------------------
def parse_port(spec) -> dict:
    """'3000:3000', '127.0.0.1:5432:5432' or '8080:80/udp' -> {bind, host, container, proto}. Raises ValueError."""
    m = PORT_RE.match(spec.strip()) if isinstance(spec, str) else None
    if not m:
        raise ValueError("use host:container, for example 3000:3000 (or 127.0.0.1:3000:3000, or 5353:53/udp)")
    bind, host, cont, proto = m.group(1), int(m.group(2)), int(m.group(3)), m.group(4) or "tcp"
    for n in (host, cont):
        if not 1 <= n <= 65535:
            raise ValueError("ports go from 1 to 65535")
    if bind and any(int(p) > 255 for p in bind.split(".")):
        raise ValueError("the address is not an IPv4 address")
    return {"bind": bind or "127.0.0.1", "host": host, "container": cont, "proto": proto}


def port_text(p: dict) -> str:
    return f"{p['bind']}:{p['host']}:{p['container']}" + ("" if p["proto"] == "tcp" else "/" + p["proto"])


def listening_probe(port: int, bind: str = "127.0.0.1") -> bool:
    """True when something already listens on the port (a connect succeeds). Tests pass their own probe."""
    try:
        with socket.create_connection((bind if bind != "0.0.0.0" else "127.0.0.1", port), timeout=0.25):
            return True
    except OSError:
        return False


def all_ports(env: dict) -> list:
    """Every published port of a validated or raw environment: [{service, bind, host, container, proto}]."""
    out = []
    for p in env.get("ports", []) or []:
        try:
            out.append({"service": MAIN, **parse_port(p)})
        except ValueError:
            pass
    for s in env.get("services", []) or []:
        ports = s.get("ports") if s.get("ports") is not None else SERVICE_TEMPLATES.get(s.get("template"), {}).get("ports", [])
        for p in ports or []:
            try:
                out.append({"service": s.get("name", "?"), **parse_port(p)})
            except ValueError:
                pass
    return out


def port_conflicts(env: dict, others: dict | None = None, probe=listening_probe, skip_listening: bool = False) -> list:
    """Port clashes: inside this environment, with the running environments of other projects (`others` = {project: env}) and with
    anything already listening on this computer (skipped when `skip_listening`, for example while this environment is already running)."""
    mine = all_ports(env)
    found, seen = [], {}
    for p in mine:
        key = (p["host"], p["proto"])
        if key in seen:
            found.append({"port": p["host"], "service": p["service"], "with": seen[key]["service"], "kind": "same-environment"})
        seen.setdefault(key, p)
    for project, other in (others or {}).items():
        theirs = {(q["host"], q["proto"]): q for q in all_ports(other)}
        for p in mine:
            if (p["host"], p["proto"]) in theirs:
                found.append({"port": p["host"], "service": p["service"], "with": f"{project}:{theirs[(p['host'], p['proto'])]['service']}", "kind": "other-project"})
    if not skip_listening:
        for p in mine:
            if p["proto"] == "tcp" and probe(p["host"], p["bind"]):
                found.append({"port": p["host"], "service": p["service"], "with": "a program on this computer", "kind": "in-use"})
    return found


# -- validation ----------------------------------------------------------------------------------
def _unknown(d: dict, allowed: set, where: str, errs: list) -> None:
    for k in d:
        if k not in allowed:
            errs.append(f"{where + '.' if where else ''}{k}: not a known setting")


def _cmd(v, where: str, errs: list):
    if not isinstance(v, str) or not v.strip() or len(v) > 500 or any(c in v for c in "\x00\r\n"):
        errs.append(f"{where}: must be one line of text, up to 500 characters")
        return None
    return v.strip()


def _env_map(v, where: str, errs: list) -> dict:
    out = {}
    if not isinstance(v, dict):
        errs.append(f"{where}: must be an object of NAME: value")
        return out
    for k, val in v.items():
        if not isinstance(k, str) or not ENV_NAME_RE.match(k):
            errs.append(f"{where}.{k}: the name may use letters, digits and _ and cannot start with a digit")
        elif not isinstance(val, (str, int, float, bool)):
            errs.append(f"{where}.{k}: the value must be text or a number")
        elif SECRETISH.search(k):
            errs.append(f"{where}.{k}: looks like a secret; list the name under \"secrets\" and Jade injects the value when it starts")
        elif isinstance(val, str) and (len(val) > 1000 or "\x00" in val):
            errs.append(f"{where}.{k}: the value is too long")
        else:
            out[k] = val if isinstance(val, str) else json.dumps(val)  # true -> "true", 3 -> "3"
    return out


def _secrets(v, where: str, errs: list) -> list:
    if not isinstance(v, list):
        errs.append(f"{where}: must be a list of names")
        return []
    out = []
    for n in v:
        if not isinstance(n, str) or not ENV_NAME_RE.match(n):
            errs.append(f"{where}: {n!r} is not a valid variable name")
        elif n not in out:
            out.append(n)
    return out


def _ports(v, where: str, errs: list, warns: list) -> list:
    if not isinstance(v, list) or len(v) > 40:
        errs.append(f"{where}: must be a list of host:container ports")
        return []
    out = []
    for i, spec in enumerate(v):
        try:
            p = parse_port(spec)
        except ValueError as e:
            errs.append(f"{where}[{i}]: {e}")
            continue
        if p["bind"] in ("0.0.0.0",):
            warns.append(f"{where}[{i}]: published on every network interface (0.0.0.0): other computers can reach it")
        out.append(port_text(p))
    return out


def _volumes(v, where: str, errs: list) -> list:
    if not isinstance(v, list) or len(v) > 40:
        errs.append(f"{where}: must be a list")
        return []
    out = []
    for i, item in enumerate(v):
        w = f"{where}[{i}]"
        if not isinstance(item, dict):
            errs.append(f"{w}: must be an object like {{\"name\": \"data\", \"target\": \"/data\"}}")
            continue
        _unknown(item, {"name", "target", "path"}, w, errs)
        tgt = item.get("target")
        if not isinstance(tgt, str) or not CPATH_RE.match(tgt) or ".." in tgt.split("/"):
            errs.append(f"{w}.target: must be an absolute path inside the container")
            continue
        if ("name" in item) == ("path" in item):
            errs.append(f"{w}: give either \"name\" (a Docker volume) or \"path\" (a folder inside the project), not both")
            continue
        if "name" in item:
            if not isinstance(item["name"], str) or not NAME_RE.match(item["name"]):
                errs.append(f"{w}.name: lowercase letters, digits, - and _ (start with a letter)")
                continue
            out.append({"name": item["name"], "target": tgt})
        else:
            pth = item["path"]
            if not isinstance(pth, str) or not REL_RE.match(pth) or pth.startswith("/") or ".." in pth.replace("\\", "/").split("/") or BAD_MOUNT.search(pth):
                errs.append(f"{w}.path: only a folder inside the project (like ./data); never your home folder, a drive or the Docker socket")
                continue
            out.append({"path": pth, "target": tgt})
    return out


def _health(v, where: str, errs: list):
    if not isinstance(v, dict):
        errs.append(f"{where}: must be an object")
        return None
    _unknown(v, {"test", "interval", "timeout", "retries", "start_period"}, where, errs)
    t = v.get("test")
    if not (isinstance(t, list) and t and all(isinstance(x, str) and len(x) < 400 for x in t) and t[0] in ("CMD", "CMD-SHELL", "NONE")):
        errs.append(f"{where}.test: a list starting with CMD or CMD-SHELL, for example [\"CMD-SHELL\", \"curl -f localhost:3000\"]")
        return None
    out = {"test": t}
    for k in ("interval", "timeout", "start_period"):
        if k in v:
            if isinstance(v[k], str) and DUR_RE.match(v[k]):
                out[k] = v[k]
            else:
                errs.append(f"{where}.{k}: a duration like 10s or 1m")
    if "retries" in v:
        if isinstance(v["retries"], int) and not isinstance(v["retries"], bool) and 1 <= v["retries"] <= 30:
            out["retries"] = v["retries"]
        else:
            errs.append(f"{where}.retries: a number from 1 to 30")
    return out


def _limits(v, where: str, errs: list):
    if not isinstance(v, dict):
        errs.append(f"{where}: must be an object like {{\"cpus\": 2, \"memory\": \"2g\"}}")
        return None
    _unknown(v, {"cpus", "memory"}, where, errs)
    out = {}
    if "cpus" in v:
        c = v["cpus"]
        if isinstance(c, (int, float)) and not isinstance(c, bool) and 0.1 <= c <= 64:
            out["cpus"] = float(c)
        else:
            errs.append(f"{where}.cpus: a number from 0.1 to 64")
    if "memory" in v:
        if isinstance(v["memory"], str) and MEM_RE.match(v["memory"]):
            out["memory"] = v["memory"].lower()
        else:
            errs.append(f"{where}.memory: a size like 512m or 2g")
    return out


def _image(v, where: str, errs: list, warns: list):
    if not isinstance(v, str) or not IMAGE_RE.match(v):
        errs.append(f"{where}: looks wrong (example: node:22-bookworm-slim)")
        return None
    last = v.rsplit("/", 1)[-1]
    if "@" not in v and (":" not in last or last.endswith(":latest")):
        warns.append(f"{where}: not pinned to a version; pin a tag so the environment builds the same next month")
    return v


def validate(env, root=None) -> tuple[dict, list]:
    """Strictly validate an environment. Returns (clean, warnings) or raises EnvError listing every problem.
    `root` (the project folder) is only used to check that Dockerfile, context and compose files exist when given."""
    errs, warns = [], []
    if not isinstance(env, dict):
        raise EnvError("the environment must be a JSON object")
    _unknown(env, TOP_KEYS, "", errs)
    if env.get("version", VERSION) != VERSION:
        errs.append(f"version: this Jade understands version {VERSION}")
    out: dict = {"version": VERSION}
    if "name" in env:
        if isinstance(env["name"], str) and NAME_RE.match(env["name"]):
            out["name"] = env["name"]
        else:
            errs.append("name: lowercase letters, digits, - and _ (start with a letter, up to 32)")
    compose = env.get("compose")
    if compose is not None:
        if not isinstance(compose, dict):
            errs.append("compose: must be an object like {\"file\": \"docker-compose.yml\"}")
        else:
            _unknown(compose, {"file"}, "compose", errs)
            f = compose.get("file")
            if not isinstance(f, str) or not FILE_RE.match(f) or ".." in f.split("/") or f.startswith("/"):
                errs.append("compose.file: a compose file inside the project (docker-compose.yml)")
            else:
                if root is not None and not (Path(root) / f).is_file():
                    errs.append(f"compose.file: {f} does not exist in the project")
                out["compose"] = {"file": f}
        for k in ("image", "dockerfile", "context", "ports", "services", "volumes", "setup", "start", "healthcheck", "limits", "env", "env_file", "privileged", "host_network"):
            if k in env:
                errs.append(f"{k}: not used when you reuse a compose file (Jade runs your file as it is)")
        if "agent_service" in env:
            if isinstance(env["agent_service"], str) and NAME_RE.match(env["agent_service"]):
                out["agent_service"] = env["agent_service"]
            else:
                errs.append("agent_service: the name of the compose service that runs Jade's commands")
        if "secrets" in env:
            out["secrets"] = _secrets(env["secrets"], "secrets", errs)
        if errs:
            raise EnvError(errs)
        return out, warns
    if "agent_service" in env:
        errs.append("agent_service: only used with a compose file")
    image, dockerfile = env.get("image"), env.get("dockerfile")
    if (image is None) == (dockerfile is None):
        errs.append("image: give exactly one of \"image\" or \"dockerfile\"")
    if image is not None:
        v = _image(image, "image", errs, warns)
        if v:
            out["image"] = v
    if dockerfile is not None:
        if not isinstance(dockerfile, str) or not FILE_RE.match(dockerfile) or ".." in dockerfile.split("/") or dockerfile.startswith("/"):
            errs.append("dockerfile: a file inside the project (Dockerfile)")
        else:
            if root is not None and not (Path(root) / dockerfile).is_file():
                errs.append(f"dockerfile: {dockerfile} does not exist in the project")
            out["dockerfile"] = dockerfile
    if "context" in env:
        c = env["context"]
        if isinstance(c, str) and (c == "." or (FILE_RE.match(c) and ".." not in c.split("/") and not c.startswith("/"))):
            out["context"] = c
        else:
            errs.append("context: a folder inside the project (. by default)")
    if "env_file" in env:
        f = env["env_file"]
        if isinstance(f, str) and FILE_RE.match(f) and ".." not in f.split("/") and not f.startswith("/"):
            out["env_file"] = f
        else:
            errs.append("env_file: a file inside the project, for example .env (Jade only reads it, never writes it)")
    if "ports" in env:
        out["ports"] = _ports(env["ports"], "ports", errs, warns)
    if "env" in env:
        out["env"] = _env_map(env["env"], "env", errs)
    if "secrets" in env:
        out["secrets"] = _secrets(env["secrets"], "secrets", errs)
    if "volumes" in env:
        out["volumes"] = _volumes(env["volumes"], "volumes", errs)
    if "setup" in env:
        if isinstance(env["setup"], list) and len(env["setup"]) <= 20:
            cmds = [_cmd(c, f"setup[{i}]", errs) for i, c in enumerate(env["setup"])]
            out["setup"] = [c for c in cmds if c]
        else:
            errs.append("setup: a list of up to 20 commands")
    if "start" in env:
        c = _cmd(env["start"], "start", errs)
        if c:
            out["start"] = c
    if "healthcheck" in env:
        h = _health(env["healthcheck"], "healthcheck", errs)
        if h:
            out["healthcheck"] = h
    if "limits" in env:
        lim = _limits(env["limits"], "limits", errs)
        if lim is not None:
            out["limits"] = lim
    for flag, text in (("privileged", "runs with full access to the host (privileged): a program inside can take over this computer"),
                       ("host_network", "shares this computer's network (host network): ports are not isolated")):
        if flag in env:
            if isinstance(env[flag], bool):
                if env[flag]:
                    out[flag] = True
                    warns.append(f"{flag}: the container {text}")
            else:
                errs.append(f"{flag}: true or false")
    svcs = env.get("services", [])
    if not isinstance(svcs, list) or len(svcs) > 12:
        errs.append("services: a list of up to 12 services")
        svcs = []
    clean, names = [], {MAIN}
    for i, s in enumerate(svcs):
        w = f"services[{i}]"
        if not isinstance(s, dict):
            errs.append(f"{w}: must be an object")
            continue
        _unknown(s, SVC_KEYS, w, errs)
        n = s.get("name")
        if not isinstance(n, str) or not NAME_RE.match(n):
            errs.append(f"{w}.name: lowercase letters, digits, - and _ (start with a letter)")
            continue
        if n in names:
            errs.append(f"{w}.name: {n!r} is already used (the main container is called {MAIN!r})")
            continue
        names.add(n)
        item: dict = {"name": n}
        tpl = s.get("template")
        if tpl is not None:
            if tpl in SERVICE_TEMPLATES:
                item["template"] = tpl
            else:
                errs.append(f"{w}.template: one of {', '.join(sorted(SERVICE_TEMPLATES))}")
        if tpl is None and "image" not in s:
            errs.append(f"{w}: give a \"template\" or an \"image\"")
        if "image" in s:
            v = _image(s["image"], f"{w}.image", errs, warns)
            if v:
                item["image"] = v
        if "ports" in s:
            item["ports"] = _ports(s["ports"], f"{w}.ports", errs, warns)
        if "env" in s:
            item["env"] = _env_map(s["env"], f"{w}.env", errs)
        if "secrets" in s:
            item["secrets"] = _secrets(s["secrets"], f"{w}.secrets", errs)
        if "volumes" in s:
            item["volumes"] = _volumes(s["volumes"], f"{w}.volumes", errs)
        if "healthcheck" in s:
            h = _health(s["healthcheck"], f"{w}.healthcheck", errs)
            if h:
                item["healthcheck"] = h
        if "limits" in s:
            lim = _limits(s["limits"], f"{w}.limits", errs)
            if lim is not None:
                item["limits"] = lim
        clean.append(item)
    if clean:
        out["services"] = clean
    for p in port_conflicts(out, skip_listening=True):
        if p["kind"] == "same-environment":
            errs.append(f"ports: {p['port']} is published twice ({p['service']} and {p['with']})")
    if errs:
        raise EnvError(errs)
    return out, warns


def generatable_secrets(env: dict) -> list:
    """Secrets Jade may generate for the user: the passwords of template databases the user did not override. Never the project's own secrets."""
    out = []
    for s in env.get("services", []) or []:
        if "secrets" not in s:
            out += [n for n in SERVICE_TEMPLATES.get(s.get("template"), {}).get("secrets", []) if n not in out and n not in (env.get("secrets") or [])]
    return out


def secret_names(env: dict) -> list:
    """Every secret the environment needs, in a stable order: its own, then each service's (template defaults unless overridden)."""
    names = list(env.get("secrets", []) or [])
    for s in env.get("services", []) or []:
        for n in (s["secrets"] if "secrets" in s else SERVICE_TEMPLATES.get(s.get("template"), {}).get("secrets", [])):
            if n not in names:
                names.append(n)
    return names


# -- compose generator ---------------------------------------------------------------------------
def slug(root) -> str:
    name = str(root).replace("\\", "/").rstrip("/").rsplit("/", 1)[-1]  # same result for a Windows path on any OS
    base = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "project"
    return base[:24]


def project_name(root, env: dict | None = None) -> str:
    """The compose project name: `jade-<name>-<6 hex of the folder path>`; unique per folder, lowercase, safe for docker."""
    h = hashlib.sha1(str(root).replace("\\", "/").lower().encode("utf-8", "replace")).hexdigest()[:6]
    return f"jade-{(env or {}).get('name') or slug(root)}-{h}"


def _q(s) -> str:
    return json.dumps(s, ensure_ascii=False)  # a JSON string is a valid YAML double-quoted scalar


def _y(value, indent: int = 0) -> list:
    """A tiny, deterministic YAML writer for the shapes the generator builds (dict, list, str, int, float, bool)."""
    pad = "  " * indent
    lines = []
    if isinstance(value, dict):
        for k, v in value.items():
            if isinstance(v, (dict, list)) and v:
                lines.append(f"{pad}{k}:")
                lines.extend(_y(v, indent + 1))
            elif isinstance(v, (dict, list)):
                lines.append(f"{pad}{k}: {'{}' if isinstance(v, dict) else '[]'}")
            else:
                lines.append(f"{pad}{k}: {_scalar(v)}")
    else:
        for v in value:
            if isinstance(v, dict) and v:
                sub = _y(v, indent + 1)
                lines.append(f"{pad}- {sub[0].lstrip()}")
                lines.extend(sub[1:])
            elif isinstance(v, list):
                lines.append(f"{pad}- {json.dumps(v, ensure_ascii=False)}")
            else:
                lines.append(f"{pad}- {_scalar(v)}")
    return lines


def _scalar(v) -> str:
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return str(v)
    return _q(v)


def _svc_ports(s: dict) -> list:
    return s["ports"] if "ports" in s else SERVICE_TEMPLATES.get(s.get("template"), {}).get("ports", [])


def _limit_keys(limits: dict, base: dict) -> dict:
    lim = {**base, **(limits or {})}
    return {"cpus": float(lim["cpus"]), "mem_limit": lim["memory"]}


def shell_command(env: dict) -> list:
    """The command of the main container: setup commands, then `start` (or keep running so you can exec into it)."""
    parts, start = list(env.get("setup", []) or []), env.get("start")
    if not parts and not start:
        return ["sleep", "infinity"]
    return ["sh", "-c", "set -e; " + "; ".join([*parts, "exec " + (start or "sleep infinity")])]


def generate_compose(env: dict, root, project: str | None = None, dotenv_exists: bool | None = None) -> str:
    """The compose file text for a validated environment (not the compose-file mode). Deterministic, so it is snapshot-tested.
    Secrets appear only as `NAME` (compose takes the value from the environment of the process that runs it)."""
    root_s = str(root).replace("\\", "/")
    project = project or project_name(root, env)
    net = f"{project}-net"
    names = [s["name"] for s in env.get("services", [])]
    app: dict = {}
    if env.get("dockerfile"):
        ctx = env.get("context", ".")
        app["build"] = {"context": f"{root_s}/{ctx}" if ctx != "." else root_s, "dockerfile": env["dockerfile"]}
        app["image"] = f"{project}-app"
    else:
        app["image"] = env["image"]
    app["container_name"] = f"{project}-app"
    app["working_dir"] = WORKDIR
    app["init"] = True
    app["command"] = shell_command(env)
    vols = [f"{root_s}:{WORKDIR}"]
    named = []
    for v in env.get("volumes", []) or []:
        if "name" in v:
            vols.append(f"{project}-{v['name']}:{v['target']}")
            named.append(f"{project}-{v['name']}")
        else:
            vols.append(f"{root_s}/{v['path'].lstrip('./')}:{v['target']}")
    app["volumes"] = vols
    ports = [port_text(parse_port(p)) for p in env.get("ports", [])]
    if ports:
        app["ports"] = ports
    if env.get("env_file") and (dotenv_exists is None or dotenv_exists):
        app["env_file"] = [{"path": f"{root_s}/{env['env_file']}", "required": False}]
    environment = [f"{k}={v}" for k, v in sorted(env.get("env", {}).items())] + [n for n in env.get("secrets", [])]

    if environment:
        app["environment"] = environment
    if env.get("healthcheck"):
        app["healthcheck"] = _health_out(env["healthcheck"])
    if names:
        app["depends_on"] = {n: {"condition": "service_started"} for n in names}
    app["security_opt"] = ["no-new-privileges:true"]
    app.update(_limit_keys(env.get("limits"), DEFAULT_LIMITS))
    if env.get("privileged"):
        app["privileged"] = True
    if env.get("host_network"):
        app["network_mode"] = "host"
    else:
        app["networks"] = ["default"]
    app["restart"] = "no"
    services = {MAIN: app}
    for s in env.get("services", []):
        t = SERVICE_TEMPLATES.get(s.get("template"), {})
        d: dict = {"image": s.get("image") or t["image"], "container_name": f"{project}-{s['name']}", "init": True}
        sp = [port_text(parse_port(p)) for p in _svc_ports(s)]
        if sp:
            d["ports"] = sp
        senv = {**t.get("env", {}), **s.get("env", {})}
        environment = [f"{k}={v}" for k, v in sorted(senv.items())] + list(s["secrets"] if "secrets" in s else t.get("secrets", []))
        if environment:
            d["environment"] = environment
        sv = []
        if "volumes" in s:
            for v in s["volumes"]:
                if "name" in v:
                    sv.append(f"{project}-{s['name']}-{v['name']}:{v['target']}")
                    named.append(f"{project}-{s['name']}-{v['name']}")
                else:
                    sv.append(f"{root_s}/{v['path'].lstrip('./')}:{v['target']}")
        elif t.get("volume"):
            sv.append(f"{project}-{s['name']}-data:{t['volume']}")
            named.append(f"{project}-{s['name']}-data")
        if sv:
            d["volumes"] = sv
        hc = s.get("healthcheck") or ({"test": t["health"], "interval": "5s", "timeout": "3s", "retries": 10} if t.get("health") else None)
        if hc:
            d["healthcheck"] = _health_out(hc)
        d["security_opt"] = ["no-new-privileges:true"]
        d.update(_limit_keys(s.get("limits"), SERVICE_LIMITS))
        d["networks"] = ["default"]
        d["restart"] = "unless-stopped"
        services[s["name"]] = d
    for n in names:  # the app waits for services that have a health check
        if "healthcheck" in services[n]:
            app["depends_on"][n]["condition"] = "service_healthy"
    doc: dict = {"name": project, "services": services}
    if named:
        doc["volumes"] = {v: {"name": v} for v in named}
    if not env.get("host_network"):
        doc["networks"] = {"default": {"name": net}}
    header = ["# Generated by Jade from .jade/env.json. Edit that file, not this one: Jade rewrites this on every start.",
              "# Secrets are listed by name only; their values come from the environment that runs `docker compose`."]
    return "\n".join(header + _y(doc)) + "\n"


def _health_out(h: dict) -> dict:
    out = {"test": h["test"]}
    for k in ("interval", "timeout", "retries", "start_period"):
        if k in h:
            out[k] = h[k]
    return out


# -- connection strings --------------------------------------------------------------------------
def connection_strings(env: dict, password_for=None) -> list:
    """Connection strings of the template services: [{service, label, url, needs_secret}]. The password is `<password>` unless
    `password_for(secret_name)` returns one (the desktop does that only when the user presses Copy)."""
    rows = []
    for s in env.get("services", []) or []:
        t = SERVICE_TEMPLATES.get(s.get("template"))
        if not t or not t.get("conn"):
            continue
        ports = [parse_port(p) for p in _svc_ports(s)]
        if not ports:
            continue
        sv = t.get("secret_var")
        pw = (password_for(sv) if (password_for and sv) else None) or "<password>"
        rows.append({"service": s["name"], "label": t["label"], "url": t["conn"].format(password=pw, port=ports[0]["host"]), "needs_secret": sv or ""})
    return rows


# -- using what the project already has ----------------------------------------------------------
def load(root) -> dict | None:
    """The raw content of `<root>/.jade/env.json`, or None when there is none. Raises EnvError when it is not JSON."""
    f = Path(root) / ENV_FILE
    if not f.is_file():
        return None
    try:
        data = json.loads(f.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise EnvError(f".jade/env.json cannot be read: {e}")
    return data


def save(root, env: dict) -> Path:
    """Validate, then write `<root>/.jade/env.json` (pretty, stable key order, trailing newline). Returns the path."""
    clean, _ = validate(env, root)
    f = Path(root) / ENV_FILE
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(json.dumps(clean, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return f


def init_template(name: str) -> dict:
    t = PROJECT_TEMPLATES.get(name)
    if not t:
        raise EnvError(f"unknown template {name!r}; choose one of: {', '.join(sorted(PROJECT_TEMPLATES))}")
    return json.loads(json.dumps(t["env"]))


def _strip_jsonc(text: str) -> str:
    out, i, n, in_s = [], 0, len(text), False
    while i < n:
        c = text[i]
        if in_s:
            out.append(c)
            if c == "\\" and i + 1 < n:
                out.append(text[i + 1])
                i += 1
            elif c == '"':
                in_s = False
        elif c == '"':
            in_s = True
            out.append(c)
        elif text.startswith("//", i):
            while i < n and text[i] != "\n":
                i += 1
            continue
        elif text.startswith("/*", i):
            j = text.find("*/", i + 2)
            i = n if j < 0 else j + 1
        else:
            out.append(c)
        i += 1
    return re.sub(r",(\s*[}\]])", r"\1", "".join(out))


def import_devcontainer(text: str) -> tuple[dict, list]:
    """devcontainer.json (comments allowed) -> an environment, plus notes on what could not be carried over."""
    try:
        d = json.loads(_strip_jsonc(text))
    except ValueError as e:
        raise EnvError(f"devcontainer.json is not valid JSON: {e}")
    if not isinstance(d, dict):
        raise EnvError("devcontainer.json must be an object")
    env: dict = {"version": VERSION}
    notes = []
    if isinstance(d.get("image"), str):
        env["image"] = d["image"]
    elif isinstance(d.get("build"), dict) and isinstance(d["build"].get("dockerfile"), str):
        env["dockerfile"] = ".devcontainer/" + d["build"]["dockerfile"] if not d["build"]["dockerfile"].startswith(".") else d["build"]["dockerfile"]
        notes.append("the Dockerfile path is relative to .devcontainer; check it")
    elif isinstance(d.get("dockerFile"), str):
        env["dockerfile"] = ".devcontainer/" + d["dockerFile"]
    elif d.get("dockerComposeFile"):
        notes.append("this devcontainer uses a compose file: use the compose option instead")
        raise EnvError("this devcontainer.json uses dockerComposeFile; reuse that compose file instead of importing")
    else:
        raise EnvError("devcontainer.json has no image or Dockerfile")
    fp = [p for p in d.get("forwardPorts", []) if isinstance(p, int) and 1 <= p <= 65535] if isinstance(d.get("forwardPorts"), list) else []
    if fp:
        env["ports"] = [f"{p}:{p}" for p in fp]
    envs = {}
    for key in ("containerEnv", "remoteEnv"):
        if isinstance(d.get(key), dict):
            for k, v in d[key].items():
                if isinstance(v, str) and ENV_NAME_RE.match(k):
                    if SECRETISH.search(k):
                        env.setdefault("secrets", []).append(k)
                        notes.append(f"{k} looks like a secret: only its name was kept")
                    elif "${" in v:
                        notes.append(f"{k} uses a variable reference and was skipped")
                    else:
                        envs[k] = v
    if envs:
        env["env"] = envs
    cmds = []
    for key in ("onCreateCommand", "postCreateCommand", "updateContentCommand"):
        v = d.get(key)
        if isinstance(v, str):
            cmds.append(v)
        elif isinstance(v, list) and all(isinstance(x, str) for x in v):
            cmds.append(" ".join(json.dumps(x) if " " in x else x for x in v))
        elif v:
            notes.append(f"{key} has a form Jade does not import; add it under \"setup\" by hand")
    if cmds:
        env["setup"] = [c for c in cmds if "\n" not in c][:20]
    for key in ("features", "mounts", "runArgs", "customizations"):
        if d.get(key):
            notes.append(f"{key} was not imported")
    if isinstance(d.get("name"), str) and NAME_RE.match(re.sub(r"[^a-z0-9_-]+", "-", d["name"].lower()).strip("-") or "x"):
        env["name"] = re.sub(r"[^a-z0-9_-]+", "-", d["name"].lower()).strip("-")[:32]
        if not env["name"][0].isalpha():
            del env["name"]
    return env, notes


def detect_sources(root) -> list:
    """What the project already has: [{kind: devcontainer|compose|dockerfile, file}]. Offered to the user, never used silently."""
    root = Path(root)
    found = []
    for rel in IMPORT_FILES:
        if (root / rel).is_file():
            kind = "devcontainer" if "devcontainer" in rel else ("dockerfile" if rel == "Dockerfile" else "compose")
            found.append({"kind": kind, "file": rel})
    return found


def env_from_source(root, src: dict) -> tuple[dict, list]:
    """An environment that uses a detected file. Compose: run the user's file as it is. Dockerfile: build it. Devcontainer: import it."""
    kind, f = src.get("kind"), src.get("file")
    if not any(s["kind"] == kind and s["file"] == f for s in detect_sources(root)):
        raise EnvError("that file was not found in the project")
    if kind == "compose":
        return {"version": VERSION, "compose": {"file": f}}, []
    if kind == "dockerfile":
        return {"version": VERSION, "dockerfile": f, "ports": [], "volumes": []}, []
    env, notes = import_devcontainer((Path(root) / f).read_text(encoding="utf-8", errors="replace"))
    return env, notes


def dotenv_keys(root, name: str = ".env") -> list:
    """Variable NAMES in a project `.env` file (read only; values are never read into Jade's state)."""
    f = Path(root) / name
    try:
        text = f.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return []
    keys = []
    for line in text.splitlines():
        m = re.match(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=", line)
        if m and m.group(1) not in keys:
            keys.append(m.group(1))
    return keys
