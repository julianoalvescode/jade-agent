"""Connection hints for the Database page: what a project already says about its databases.

Reads only files that are meant to be shared: docker-compose files, application.yml / .yaml / .properties, `.env.example`-style files
(.env.example, .env.sample, .env.template, .env.dist), the project's own Environments file (.jade/env.json) and SQLite files in
the folder. It never opens `.env`, `.env.local` or any other file that may hold real secrets, and it never returns a password: a
hint carries host, port, database and user only, and the user types the password in the app.

Each hint: {source, label, kind: postgres|mysql|mssql|sqlite, host, port, database, user, file}. Pure parsing; no network.
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from urllib.parse import unquote, urlsplit

MAX_FILE = 256 * 1024
MAX_HINTS = 40
SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", "target", ".next", ".idea", ".gradle"}
ENV_EXAMPLES = (".env.example", ".env.sample", ".env.template", ".env.dist", "example.env", "env.example", ".env.example.local")
COMPOSE = ("docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml", "docker-compose.dev.yml", "docker-compose.override.yml")
DEFAULT_PORT = {"postgres": 5432, "mysql": 3306, "mssql": 1433}
SCHEMES = {"postgres": "postgres", "postgresql": "postgres", "pgsql": "postgres", "mysql": "mysql", "mariadb": "mysql", "sqlserver": "mssql", "mssql": "mssql"}
IMAGES = (("postgres", "postgres"), ("postgis", "postgres"), ("timescale", "postgres"), ("mysql", "mysql"), ("mariadb", "mysql"), ("mssql", "mssql"), ("sqlserver", "mssql"))
DB_FILES = (".db", ".sqlite", ".sqlite3", ".db3")


def _read(path: Path) -> str:
    try:
        if path.is_file() and path.stat().st_size <= MAX_FILE:
            return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        pass
    return ""


def _hint(source: str, label: str, kind: str, host: str = "", port: int = 0, database: str = "", user: str = "", file: str = "") -> dict:
    return {"source": source, "label": label, "kind": kind, "host": host, "port": port or DEFAULT_PORT.get(kind, 0), "database": database, "user": user, "file": file}


def _default(v: str) -> str:
    """`${VAR:-fallback}` and `${VAR:fallback}` -> fallback; a bare `${VAR}` is unknown."""
    v = v.strip().strip("'\"")
    m = re.fullmatch(r"\$\{[^}:]+:-?([^}]*)\}", v)
    if m:
        return m.group(1)
    return "" if v.startswith("$") else v


def from_url(url: str, source: str, label: str) -> dict | None:
    """A connection URL (postgres://user:pass@host:5432/db, jdbc:mysql://host/db, jdbc:sqlserver://host;databaseName=x). The password is dropped."""
    u = url.strip().strip("'\"")
    if u.startswith("jdbc:"):
        u = u[5:]
    if u.lower().startswith("sqlite:"):
        f = u.split(":", 1)[1].lstrip("/") if u.lower().startswith("sqlite://") else u.split(":", 1)[1]
        return _hint(source, label, "sqlite", file=f) if f and f != ":memory:" else None
    m = re.match(r"^([a-z0-9+]+)://", u, re.I)
    if not m:
        return None
    scheme = m.group(1).split("+")[0].lower()
    kind = SCHEMES.get(scheme)
    if not kind:
        return None
    extra = ""
    if ";" in u:  # jdbc:sqlserver://host:1433;databaseName=app;...
        u, extra = u.split(";", 1)
    try:
        p = urlsplit(u)
        host, port = p.hostname or "", p.port or 0
    except ValueError:
        return None
    db = unquote(p.path.lstrip("/")).split("?")[0]
    mm = re.search(r"(?:databaseName|database)=([^;&?]+)", extra + "&" + (p.query or ""), re.I)
    if mm and not db:
        db = mm.group(1)
    if host.startswith("${") or "<" in host:
        host = ""
    return _hint(source, label, kind, host, port, db, unquote(p.username or ""))


# -- docker-compose -------------------------------------------------------------------------------
def _env_value(block: str, key: str) -> str:
    m = re.search(r"(?m)^\s*(?:-\s*)?" + re.escape(key) + r"\s*[:=]\s*(.+?)\s*$", block)
    return _default(m.group(1)) if m else ""


def from_compose(text: str, source: str) -> list[dict]:
    out: list[dict] = []
    lines = text.splitlines()
    start = next((i for i, ln in enumerate(lines) if re.match(r"^services\s*:", ln)), None)
    if start is None:
        return out
    blocks: list[tuple[str, str]] = []
    name, indent, buf = "", None, []
    for ln in lines[start + 1:]:
        if ln.strip() == "" or ln.lstrip().startswith("#"):
            buf.append(ln)
            continue
        ind = len(ln) - len(ln.lstrip())
        if ind == 0:
            break
        if indent is None:
            indent = ind
        if ind == indent and re.match(r"^\s*[A-Za-z0-9_.-]+\s*:\s*$", ln):
            if name:
                blocks.append((name, "\n".join(buf)))
            name, buf = ln.strip().rstrip(":").strip(), []
        else:
            buf.append(ln)
    if name:
        blocks.append((name, "\n".join(buf)))
    for svc, block in blocks:
        im = re.search(r"(?m)^\s*image\s*:\s*['\"]?([^\s'\"#]+)", block)
        image = im.group(1).lower() if im else ""
        kind = next((k for needle, k in IMAGES if needle in image), "")
        if not kind:
            continue
        port = 0
        pm = re.search(r"(?m)^\s*-\s*['\"]?(?:[0-9.]+:)?(\d{2,5}):(\d{2,5})(?:/\w+)?['\"]?\s*$", block)
        if pm:
            port = int(pm.group(1))
        if kind == "postgres":
            db, user = _env_value(block, "POSTGRES_DB"), _env_value(block, "POSTGRES_USER") or "postgres"
        elif kind == "mysql":
            db, user = _env_value(block, "MYSQL_DATABASE") or _env_value(block, "MARIADB_DATABASE"), _env_value(block, "MYSQL_USER") or _env_value(block, "MARIADB_USER") or "root"
        else:
            db, user = "", "sa"
        out.append(_hint(source, f"{svc} ({image.split(':')[0].split('/')[-1]})", kind, "127.0.0.1", port, db, user))
    return out


# -- application.yml / .properties ----------------------------------------------------------------
def _yaml_paths(text: str) -> dict[str, str]:
    """Dotted path -> scalar for simple `key: value` YAML (no lists, anchors or multi-line values). Enough for spring.datasource.*."""
    out: dict[str, str] = {}
    stack: list[tuple[int, str]] = []
    for raw in text.splitlines():
        ln = raw.split(" #")[0].rstrip()
        m = re.match(r"^(\s*)([A-Za-z0-9_.-]+)\s*:\s*(.*)$", ln)
        if not m or ln.lstrip().startswith("#"):
            continue
        ind, key, val = len(m.group(1)), m.group(2), m.group(3).strip()
        while stack and stack[-1][0] >= ind:
            stack.pop()
        stack.append((ind, key))
        if val:
            out[".".join(k for _, k in stack)] = val.strip("'\"")
    return out


def _props(text: str) -> dict[str, str]:
    out = {}
    for ln in text.splitlines():
        ln = ln.strip()
        if not ln or ln[0] in "#!":
            continue
        m = re.match(r"^([^=:\s]+)\s*[=:]\s*(.*)$", ln)
        if m:
            out[m.group(1)] = m.group(2).strip()
    return out


def from_spring(flat: dict[str, str], source: str) -> list[dict]:
    out = []
    for key in ("spring.datasource.url", "spring.r2dbc.url", "spring.datasource.jdbc-url"):
        url = _default(flat.get(key, ""))
        if not url:
            continue
        h = from_url(url, source, "Spring datasource")
        if h:
            h["user"] = h["user"] or _default(flat.get(key.rsplit(".", 1)[0] + ".username", ""))
            out.append(h)
    return out


# -- .env.example ---------------------------------------------------------------------------------
def from_env_example(text: str, source: str) -> list[dict]:
    env: dict[str, str] = {}
    for ln in text.splitlines():
        m = re.match(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$", ln)
        if m and not ln.lstrip().startswith("#"):
            env[m.group(1)] = _default(m.group(2).split(" #")[0])
    out = []
    for k, v in env.items():
        if re.search(r"(DATABASE|DB|POSTGRES|MYSQL|MARIADB|MSSQL|SQLSERVER)_?(URL|URI|DSN)$|^DATABASE_URL$", k) and v:
            h = from_url(v, source, k)
            if h:
                out.append(h)
    for prefix, kind in (("POSTGRES", "postgres"), ("PG", "postgres"), ("MYSQL", "mysql"), ("MARIADB", "mysql"), ("MSSQL", "mssql"), ("DB", "")):
        host = env.get(prefix + "_HOST", "")
        db = env.get(prefix + "_DATABASE") or env.get(prefix + "_DB") or env.get(prefix + "_NAME", "")
        if not (host or db):
            continue
        k = kind or {"pg": "postgres", "postgres": "postgres", "postgresql": "postgres", "mysql": "mysql", "mariadb": "mysql", "mssql": "mssql", "sqlserver": "mssql"}.get(env.get("DB_CONNECTION", env.get("DB_TYPE", env.get("DB_DRIVER", ""))).lower(), "")
        if not k:
            continue
        try:
            port = int(env.get(prefix + "_PORT", "0") or 0)
        except ValueError:
            port = 0
        out.append(_hint(source, f"{prefix} variables", k, host or "127.0.0.1", port, db, env.get(prefix + "_USER") or env.get(prefix + "_USERNAME", "")))
    return out


# -- Environments file and SQLite files -----------------------------------------------------------
def from_environments(root: Path) -> list[dict]:
    try:
        from . import envs

        raw = envs.load(root)
        if not raw:
            return []
        env, _ = envs.validate(raw, root)
        rows = envs.connection_strings(env)
    except Exception:  # an invalid environment file is the Environments page's business
        return []
    out = []
    for r in rows:
        h = from_url(str(r.get("url", "")).replace("<password>", "x"), ".jade/env.json", f"Environments: {r.get('service', '')}")
        if h:
            out.append(h)
    return out


def sqlite_files(root: Path, limit: int = 10) -> list[dict]:
    out: list[dict] = []
    base = len(root.parts)
    for p in sorted(root.rglob("*"), key=lambda x: (len(x.parts), str(x))):
        if len(out) >= limit:
            break
        parts = p.parts[base:]
        if len(parts) > 3 or any(x in SKIP_DIRS for x in parts[:-1]):
            continue
        if p.is_file() and p.suffix.lower() in DB_FILES and p.stat().st_size >= 100:
            try:
                with p.open("rb") as f:
                    if f.read(16) != b"SQLite format 3\x00":
                        continue
            except OSError:
                continue
            out.append(_hint("SQLite file", p.name, "sqlite", file=str(p)))
    return out


def _candidates(root: Path, names) -> list[Path]:
    """The named files in the project root and one level down (monorepos), never inside dependency folders."""
    found: list[Path] = []
    for n in names:
        found.append(root / n)
    try:
        for d in sorted(root.iterdir()):
            if d.is_dir() and d.name not in SKIP_DIRS and not d.name.startswith("."):
                found.extend(d / n for n in names)
    except OSError:
        pass
    return found


def detect(root) -> list[dict]:
    root = Path(root)
    if not root.is_dir():
        raise ValueError("the project folder does not exist")
    hints: list[dict] = []
    hints += from_environments(root)
    for f in _candidates(root, COMPOSE):
        if f.is_file():
            hints += from_compose(_read(f), str(f.relative_to(root)).replace("\\", "/"))
    res = [Path("src/main/resources"), Path("")]
    for base in [root / r for r in res] + [d / "src/main/resources" for d in sorted(root.iterdir()) if d.is_dir() and d.name not in SKIP_DIRS and not d.name.startswith(".")]:
        if not base.is_dir():
            continue
        for f in sorted(base.glob("application*.y*ml")) + sorted(base.glob("application*.properties")):
            flat = _props(_read(f)) if f.suffix == ".properties" else _yaml_paths(_read(f))
            hints += from_spring(flat, str(f.relative_to(root)).replace("\\", "/"))
    for f in _candidates(root, ENV_EXAMPLES):
        if f.is_file():
            hints += from_env_example(_read(f), str(f.relative_to(root)).replace("\\", "/"))
    hints += sqlite_files(root)
    seen, out = set(), []
    for h in hints:
        key = (h["kind"], h["host"], h["port"], h["database"], h["file"])
        if key in seen:
            continue
        seen.add(key)
        out.append(h)
    return out[:MAX_HINTS]


def to_json(hints: list[dict]) -> str:
    return json.dumps(hints, indent=2)
