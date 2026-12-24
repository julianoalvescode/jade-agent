"""Several logins per AI CLI: the isolated config folders Jade creates, who is logged in there, and the CLI's own login command.

Jade never reads or copies a token. An account is only a folder (under <jade config>/accounts/<cli>/<slug>) that the CLI is pointed
at through the variable the CLI documents for that. Who is logged in comes from the CLI's own status command, never from its files.

Multi-account mechanism per CLI (official docs):
  claude   CLAUDE_CONFIG_DIR   https://code.claude.com/docs/en/claude-directory   (status: `claude auth status`, JSON with email, orgName, subscriptionType;
                               https://code.claude.com/docs/en/cli-reference)
  codex    CODEX_HOME          https://developers.openai.com/codex/config-advanced   (status: `codex login status`, prints the login method only)
  copilot  COPILOT_HOME        https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference   (no status command: no identity)
  kiro     none documented     -> "not supported by this CLI"
"""
from __future__ import annotations

import json
import re
import shlex
import shutil
import subprocess
import time
from pathlib import Path

from . import backends as backmod
from . import config as cfgmod

SLUG = re.compile(r"[^a-z0-9]+")
# a file with one of these in its name is never opened, whatever the caller asks (the no-token guarantee)
SECRET_NAME = re.compile(r"(auth|token|credential|secret|passw|\.key$|\.pem$|keychain|oauth)", re.I)


def root() -> Path:
    return cfgmod.config_dir() / "accounts"


def slug(name: str) -> str:
    return SLUG.sub("-", name.lower()).strip("-")[:40] or "account"


def supported(backend: str) -> bool:
    cls = backmod.BACKENDS.get(backend)
    return bool(cls and cls.account_env)


def env_for(backend: str, account_dir: str) -> dict:
    """The one variable that points the CLI at an account folder ({} for the system default or a CLI without the mechanism)."""
    cls = backmod.BACKENDS.get(backend)
    return {cls.account_env: account_dir} if cls and cls.account_env and account_dir else {}


def new_dir(backend: str, name: str, existing: dict) -> Path:
    """A fresh folder for a new account, inside Jade's own accounts folder. Two names that slug alike get a numeric suffix."""
    base = slug(name)
    used = {Path(v).name for v in existing.values()}
    pick, i = base, 2
    while pick in used or (root() / backend / pick).exists():
        pick, i = f"{base}-{i}", i + 1
    return root() / backend / pick


def is_jade_dir(path: str) -> bool:
    try:
        p = Path(path).resolve()
        return root().resolve() in p.parents
    except OSError:
        return False


def delete_dir(path: str) -> bool:
    """Delete an account folder, only when Jade created it (inside the accounts folder). Anything else is left alone."""
    if not is_jade_dir(path) or not Path(path).is_dir():
        return False
    shutil.rmtree(path, ignore_errors=True)
    return True


def _backend(backend: str, account_dir: str):
    b = backmod.BACKENDS[backend]()
    b.account_dir = account_dir or ""
    return b


def parse_claude_status(text: str) -> dict:
    """`claude auth status` -> {logged_in, email, org, plan}. The JSON has no token; unknown fields are ignored."""
    try:
        o = json.loads(text)
    except ValueError:
        i, j = text.find("{"), text.rfind("}")
        try:
            o = json.loads(text[i:j + 1]) if 0 <= i < j else {}
        except ValueError:
            o = {}
    if not isinstance(o, dict):
        o = {}
    pick = lambda k: str(o[k])[:120] if isinstance(o.get(k), (str, int)) and o.get(k) != "" else ""  # noqa: E731
    return {"logged_in": bool(o.get("loggedIn")), "email": pick("email"), "org": pick("orgName"), "plan": pick("subscriptionType")}


def parse_codex_status(text: str, code: int) -> dict:
    """`codex login status` prints the login method (for example "Logged in using ChatGPT"); it never prints the e-mail."""
    ok = code == 0 and bool(re.search(r"logged in", text, re.I))
    method = ""
    m = re.search(r"logged in using (.+)", text, re.I)
    if m:
        method = m.group(1).strip()[:60]
    return {"logged_in": ok, "email": "", "org": "", "plan": "", "method": method}


def identity(backend: str, account_dir: str = "") -> dict:
    """Who is logged in for one account, asked to the CLI itself. {} when the CLI has no status command (Copilot) or is missing."""
    if backend not in ("claude", "codex"):
        return {}
    b = _backend(backend, account_dir)
    if backend == "claude":
        code, out = b._probe(["auth", "status"], 15)
        r = parse_claude_status(out)
    else:
        code, out = b._probe(["login", "status"], 15)
        r = parse_codex_status(out, code)
    if code in (124, 127):
        return {}
    return {**r, "checked": int(time.time())}


def start_login(backend: str, account_dir: str) -> dict:
    """Run the CLI's own documented login command with the account variable set. Returns at once: the login happens in the CLI's own
    flow (browser or device code); its output goes to a log file next to the accounts so the dialog can show a device code."""
    cls = backmod.BACKENDS[backend]
    cmd = shlex.split(cls.login_cmd)
    b = _backend(backend, account_dir)
    exe = b.locate()
    if not exe or not cmd:
        raise ValueError(f"{cls.label} is not installed. Install it, then run: {cls.login_cmd}")
    log = root() / ".logs" / f"{backend}-{Path(account_dir).name}.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    with log.open("wb") as f:
        subprocess.Popen([*exe, *cmd[1:]], stdin=subprocess.DEVNULL, stdout=f, stderr=subprocess.STDOUT, env=b.run_env(), cwd=str(Path.home()))
    return {"command": cls.login_cmd, "env": cls.account_env, "log": log.name}


def login_output(backend: str, account_dir: str) -> str:
    log = root() / ".logs" / f"{backend}-{Path(account_dir).name}.log"
    try:
        from .providers.bridge_base import redact

        return redact(log.read_text(encoding="utf-8", errors="replace")[-2000:])
    except OSError:
        return ""
