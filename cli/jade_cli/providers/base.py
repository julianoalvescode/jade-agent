"""Provider interface, HTTP with retry, SSE parsing. Standard library only."""
from __future__ import annotations

import json
import random
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from urllib.parse import urlparse

from ..safety import redact

# Looked up at call time so tests can replace them.
urlopen = urllib.request.urlopen
_sleep = time.sleep

RETRY_STATUS = {429, 500, 502, 503, 504, 529}


class ProviderError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(redact(message))
        self.status = status


@dataclass
class Usage:
    input_tokens: int = 0
    output_tokens: int = 0
    cache_read: int = 0
    cache_write: int = 0
    cost: float = 0.0  # USD reported by the provider itself (OpenRouter); 0 = not known, estimate from prices

    def add(self, other: "Usage") -> None:
        self.cost += other.cost
        self.input_tokens += other.input_tokens
        self.output_tokens += other.output_tokens
        self.cache_read += other.cache_read
        self.cache_write += other.cache_write


@dataclass
class Response:
    """content is a list of Anthropic-shaped blocks: text, tool_use."""

    content: list = field(default_factory=list)
    stop_reason: str = "end_turn"
    usage: Usage = field(default_factory=Usage)

    @property
    def text(self) -> str:
        return "".join(b.get("text", "") for b in self.content if b.get("type") == "text")

    @property
    def tool_uses(self) -> list:
        return [b for b in self.content if b.get("type") == "tool_use"]


def check_url(url: str) -> None:
    u = urlparse(url)
    local = u.hostname in ("localhost", "127.0.0.1", "::1")
    if u.scheme != "https" and not (u.scheme == "http" and local):
        raise ProviderError("refusing to send an API key over a non-HTTPS URL (http is allowed only for localhost)")


def open_stream(url: str, headers: dict, body: dict, timeout: float = 120.0, retries: int = 4, check: bool = True):
    """POST JSON and return the response object, retrying 429/5xx and network errors with backoff + jitter."""
    if check:  # a keyless local server sends no secret, so plain http to a LAN host is fine
        check_url(url)
    data = json.dumps(body).encode("utf-8")
    last: Exception | None = None
    for attempt in range(retries):
        req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json", **headers}, method="POST")
        try:
            return urlopen(req, timeout=timeout)
        except urllib.error.HTTPError as e:
            raw = ""
            try:
                raw = e.read().decode("utf-8", "replace")[:500]
            except Exception:
                pass
            if e.code in RETRY_STATUS and attempt < retries - 1:
                wait = None
                try:
                    wait = float(e.headers.get("Retry-After")) if e.headers and e.headers.get("Retry-After") else None
                except ValueError:
                    wait = None
                _sleep(min(wait if wait is not None else (2 ** attempt) + random.random(), 30))
                last = ProviderError(f"HTTP {e.code}: {raw}", e.code)
                continue
            hint = {401: " (check your API key)", 403: " (key lacks access to this model)", 404: " (model or URL not found)"}.get(e.code, "")
            raise ProviderError(f"HTTP {e.code}{hint}: {raw}", e.code)
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            last = ProviderError(f"network error: {getattr(e, 'reason', e)}")
            if attempt < retries - 1:
                _sleep(min((2 ** attempt) + random.random(), 30))
                continue
    raise last or ProviderError("request failed")


def sse_events(resp):
    """Yield (event, data_str) from a text/event-stream response."""
    event = None
    data: list[str] = []
    for raw in resp:
        line = raw.decode("utf-8", "replace").rstrip("\r\n") if isinstance(raw, bytes) else raw.rstrip("\r\n")
        if not line:
            if data:
                yield event, "\n".join(data)
            event, data = None, []
            continue
        if line.startswith(":"):
            continue
        if line.startswith("event:"):
            event = line[6:].strip()
        elif line.startswith("data:"):
            data.append(line[5:].lstrip())
    if data:
        yield event, "\n".join(data)


class Provider:
    name = "base"

    def __init__(self, key: str, model: str, base_url: str = "", max_tokens: int = 4096):
        self.key = key
        self.model = model
        self.base_url = base_url
        self.max_tokens = max_tokens

    def stream(self, system: list, messages: list, tools: list, on_text=None) -> Response:  # pragma: no cover
        raise NotImplementedError
