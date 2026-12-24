"""Safety helpers: secret redaction, path confinement, command classification."""
from __future__ import annotations

import os
import re
import shlex
from pathlib import Path

REDACTED = "[REDACTED]"

_SECRET_PATTERNS = [
    re.compile(r"sk-ant-[A-Za-z0-9_\-]{8,}"),
    re.compile(r"sk-[A-Za-z0-9_\-]{16,}"),
    re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._\-]{16,}"),
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\bAIza[0-9A-Za-z_\-]{20,}"),
    re.compile(r"(?i)([?&]key)(=)[^\s&\"']{8,}"),
    re.compile(r"(?i)\b(x-api-key|api[_-]?key|apikey|secret|token|password)(\"?\s*[:=]\s*\"?)[^\s\"',;]{8,}"),
]


def redact(text) -> str:
    """Replace anything key-like with [REDACTED]."""
    if not isinstance(text, str):
        text = str(text)
    for pat in _SECRET_PATTERNS:
        if pat.groups:
            text = pat.sub(lambda m: m.group(1) + m.group(2) + REDACTED, text)
        else:
            text = pat.sub(REDACTED, text)
    return text


class SafetyError(Exception):
    pass


def is_env_file(path: Path) -> bool:
    name = path.name.lower()
    return name == ".env" or name.startswith(".env.") or name.endswith(".env")


def confine(path: str, root: Path, extra: tuple[Path, ...] = ()) -> Path:
    """Resolve `path` inside `root` (or an allowed extra root). Refuse escapes and .env files."""
    root = Path(root).resolve()
    p = Path(path)
    if not p.is_absolute():
        p = root / p
    p = p.resolve()
    allowed = [root, *[Path(e).resolve() for e in extra]]
    if not any(p == a or a in p.parents for a in allowed):
        raise SafetyError(f"path outside project root: {redact(str(path))}")
    if is_env_file(p):
        raise SafetyError("refusing to access .env files")
    return p


# Commands whose effect is destructive or leaves the machine: always ask, even in auto mode.
_EXTERNAL = re.compile(
    r"(?i)(^|[\s;&|(])(rm|rmdir|del|erase|rd|mv|move|format|mkfs|dd|shutdown|reboot|kill|taskkill|"
    r"curl|wget|ssh|scp|sftp|ftp|nc|ncat|telnet|invoke-webrequest|iwr|invoke-restmethod|irm|"
    r"remove-item|terraform|kubectl|helm|aws|az|gcloud|docker\s+push|vercel|netlify|"
    r"git\s+(push|reset|clean|checkout\s+--|branch\s+-D|rebase|filter-branch)|"
    r"npm\s+(publish|unpublish)|yarn\s+publish|pnpm\s+publish|twine|gh\s+(pr|release|repo|api)|"
    r"pip\s+install|npm\s+(i|install)|chmod|chown|sudo)(\s|$)"
)
_ENV_READ = re.compile(r"(?i)(^|[\s/\\\"'])\.env(\.[\w.-]+)?(\s|$|[\"'])")


def command_risk(cmd: str, allow: list[str] | None = None, deny: list[str] | None = None) -> str:
    """Return 'deny', 'external', 'allowed' or 'ask'."""
    c = cmd.strip()
    for d in deny or []:
        if d and d in c:
            return "deny"
    if _ENV_READ.search(c):
        return "deny"
    if _EXTERNAL.search(c):
        return "external"
    try:
        parts = shlex.split(c, posix=os.name != "nt")
    except ValueError:
        return "ask"
    if parts and not re.search(r"[;&|<>`$]", c):
        for a in allow or []:
            if c == a or c.startswith(a + " "):
                return "allowed"
    return "ask"
