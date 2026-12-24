"""Configuration and credentials. Keys come from env vars or a 0600 file, never from the repo."""
from __future__ import annotations

import getpass
import json
import os
import sys
from pathlib import Path

DEFAULTS = {
    "provider": "anthropic",
    # Default only; change it with `jade config set model <id>` or --model.
    "model": "claude-sonnet-4-5",
    "base_url": "",
    "max_iterations": 25,
    "max_tokens_out": 4096,
    "auto_approve_edits": False,
    "allow_commands": ["git status", "git diff", "git log", "python -m unittest", "ls", "dir"],
    "deny_commands": [],
    "extra_roots": [],
    # ESTIMATES in USD per million tokens (input, output). Edit to match your contract.
    "prices": {
        "claude-sonnet-4-5": [3.0, 15.0],
        "claude-opus-4-5": [5.0, 25.0],
        "claude-haiku-4-5": [1.0, 5.0],
        "gpt-4o": [2.5, 10.0],
        "gpt-4o-mini": [0.15, 0.6],
        "gemini-2.5-flash": [0.3, 2.5],
        "gemini-2.5-pro": [1.25, 10.0],
        "default": [3.0, 15.0],
    },
}

KEY_ENVS = {
    "anthropic": ("JADE_API_KEY", "ANTHROPIC_API_KEY"),
    "openai": ("JADE_API_KEY", "OPENAI_API_KEY"),
    "openrouter": ("OPENROUTER_API_KEY", "JADE_API_KEY"),
    "custom": ("JADE_CUSTOM_API_KEY", "OPENAI_COMPAT_API_KEY", "JADE_API_KEY"),
    "gemini": ("GEMINI_API_KEY", "GOOGLE_API_KEY", "JADE_API_KEY"),
    "ollama": (),
}
# These run without a key (a local server). A key for `custom` is optional too: LM Studio and vLLM often need none.
NO_KEY = ("ollama", "custom")


def config_dir() -> Path:
    env = os.environ.get("JADE_CONFIG_DIR")
    if env:
        return Path(env)
    if os.name == "nt":
        return Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming") / "jade"
    return Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "jade"


def config_path() -> Path:
    return config_dir() / "config.json"


def credentials_path() -> Path:
    return config_dir() / "credentials.json"


def load() -> dict:
    cfg = json.loads(json.dumps(DEFAULTS))
    p = config_path()
    if p.is_file():
        try:
            user = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            user = {}
        for k, v in user.items():
            if isinstance(v, dict) and isinstance(cfg.get(k), dict):
                cfg[k].update(v)
            else:
                cfg[k] = v
    for env, key in (("JADE_PROVIDER", "provider"), ("JADE_MODEL", "model"), ("JADE_BASE_URL", "base_url")):
        if os.environ.get(env):
            cfg[key] = os.environ[env]
    return cfg


def _coerce(value: str):
    try:
        return json.loads(value)
    except ValueError:
        return value


def get(key: str, cfg: dict | None = None):
    cur = cfg if cfg is not None else load()
    for part in key.split("."):
        if not isinstance(cur, dict) or part not in cur:
            return None
        cur = cur[part]
    return cur


def set_value(key: str, value: str) -> None:
    p = config_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    data = {}
    if p.is_file():
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except ValueError:
            data = {}
    cur = data
    parts = key.split(".")
    for part in parts[:-1]:
        cur = cur.setdefault(part, {})
    cur[parts[-1]] = _coerce(value)
    p.write_text(json.dumps(data, indent=2), encoding="utf-8")


def _secure(path: Path) -> str | None:
    """chmod 0600. Returns a warning on Windows, where POSIX modes do not apply."""
    if os.name == "nt":
        return "Windows: file permissions are inherited from your profile folder; keep it private."
    os.chmod(path, 0o600)
    return None


def resolve_key(provider: str) -> tuple[str | None, str]:
    """Return (key, source). Source is 'env:NAME', 'file' or 'none'. The key is never printed."""
    for name in KEY_ENVS.get(provider, ("JADE_API_KEY",)):
        if os.environ.get(name):
            return os.environ[name], f"env:{name}"
    p = credentials_path()
    if p.is_file():
        try:
            val = json.loads(p.read_text(encoding="utf-8")).get(provider)
        except (OSError, ValueError):
            val = None
        if val:
            return val, "file"
    return None, "none"


def store_key(provider: str, key: str) -> str | None:
    p = credentials_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    data = {}
    if p.is_file():
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except ValueError:
            data = {}
    data[provider] = key
    p.write_text(json.dumps(data), encoding="utf-8")
    return _secure(p)


def prompt_for_key(provider: str, out=sys.stderr) -> str | None:
    """Hidden prompt on first run; stores the key in the user config dir."""
    if not sys.stdin.isatty():
        return None
    out.write(f"No API key for '{provider}'. Paste it (hidden); it is stored only in {credentials_path()}.\n")
    key = getpass.getpass("key> ").strip()
    if not key:
        return None
    warn = store_key(provider, key)
    if warn:
        out.write(warn + "\n")
    return key


def price_for(cfg: dict, model: str) -> tuple[float, float]:
    prices = cfg.get("prices", {})
    best = None
    for name, val in prices.items():
        if name != "default" and model.startswith(name) and (best is None or len(name) > len(best)):
            best = name
    val = prices.get(best or "default", [3.0, 15.0])
    return float(val[0]), float(val[1])
