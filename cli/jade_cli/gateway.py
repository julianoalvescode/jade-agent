"""Messaging gateway: talk to Jade from a phone (Telegram, Slack and Teams, two-way) and deliver results to Slack, Discord and Teams.

Stdlib only. Telegram uses long polling (`getUpdates`), so no public URL is needed. Every chat gets its own engine process
(`python -m jade_cli serve --jsonl`), so the session is a normal Jade session: tagged `telegram`, saved to the history when it closes
and shown in the desktop sidebar. Slack (Socket Mode) and Teams (Microsoft Graph, device-code login) live in gateway_remote.py and reuse the Chat class below.
See docs/gateway.md. Entry points: `jade gateway ...` (gateway_cmd.py) and Jade Desktop (main process).

Security: only allow-listed Telegram user ids are served; a stranger can only start a pairing that the owner confirms on the computer
(a code shown on both sides). Private chats only, rate limited, plan (read only) mode unless the owner enabled auto for the gateway,
never yolo, no file is ever sent, everything outgoing is redacted. Outgoing webhooks are https, host-checked and never follow redirects.
"""
from __future__ import annotations

import json
import os
import re
import secrets
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from collections import deque
from pathlib import Path
from urllib.parse import urlparse

from .safety import redact

TG_LIMIT = 3800          # characters per Telegram message (hard limit 4096)
EDIT_INTERVAL = 1.2      # seconds between edits of the streamed reply
POLL_SECONDS = 20        # long-poll length; also how fast a stop is noticed
PAIR_TTL = 600
MAX_PENDING = 5
MAX_VOICE_BYTES = 10 * 1024 * 1024
MAX_VOICE_SECONDS = 300
IDLE_CLOSE = 3600        # an idle chat engine is closed (and its transcript saved) after this many seconds
MAX_TEXT = 8000
PLATFORMS = ("telegram", "slack", "discord", "teams")
HOOK_HOSTS = {  # webhook host rules; the URL must be https and match
    "slack": (r"hooks\.slack\.com", r"/services/.+"),
    "discord": (r"(?:(?:canary|ptb)\.)?discord(?:app)?\.com", r"/api/webhooks/.+"),
    "teams": (r"(?:[\w-]+\.)*(?:webhook\.office\.com|logic\.azure\.com|powerplatform\.com|office\.com)", r"/.+"),
}


class GatewayError(Exception):
    pass


# -- config ---------------------------------------------------------------------------------
def normalize_config(raw) -> dict:
    """A clean config from whatever was read (file, desktop). Unknown keys are dropped; env vars fill the secrets."""
    raw = raw if isinstance(raw, dict) else {}
    tg = raw.get("telegram") if isinstance(raw.get("telegram"), dict) else {}
    voice = raw.get("voice") if isinstance(raw.get("voice"), dict) else {}
    hooks = raw.get("webhooks") if isinstance(raw.get("webhooks"), dict) else {}
    sl = raw.get("slack") if isinstance(raw.get("slack"), dict) else {}
    tm = raw.get("teams") if isinstance(raw.get("teams"), dict) else {}
    allow, seen = [], set()
    for a in tg.get("allow") or []:
        uid = a.get("id") if isinstance(a, dict) else a
        if isinstance(uid, str) and uid.strip().isdigit():
            uid = int(uid)
        if isinstance(uid, int) and not isinstance(uid, bool) and uid > 0 and uid not in seen:
            seen.add(uid)
            allow.append({"id": uid, "name": str(a.get("name", ""))[:64] if isinstance(a, dict) else ""})
    env = os.environ.get
    shared = {"root": str(tg.get("root") or "").strip(), "auto": tg.get("auto") is True,
              "backend": tg.get("backend") if tg.get("backend") in ("claude", "codex", "kiro", "api") else None}

    def str_allow(src):
        out, ids = [], set()
        for a in src.get("allow") or []:
            uid = str(a.get("id") if isinstance(a, dict) else a or "").strip()
            if re.fullmatch(r"[\w.@-]{1,80}", uid) and uid not in ids:
                ids.add(uid)
                out.append({"id": uid, "name": str(a.get("name", ""))[:64] if isinstance(a, dict) else ""})
        return out

    return {
        "slack": {"app_token": str(sl.get("app_token") or env("JADE_SLACK_APP_TOKEN") or "").strip(),
                  "bot_token": str(sl.get("bot_token") or env("JADE_SLACK_BOT_TOKEN") or "").strip(),
                  "allow": str_allow(sl), **shared},
        "teams": {"tenant": str(tm.get("tenant") or "organizations").strip()[:80], "client_id": str(tm.get("client_id") or "").strip()[:80],
                  "refresh_token": str(tm.get("refresh_token") or "").strip(), "chat_id": str(tm.get("chat_id") or "").strip()[:200],
                  "me_id": str(tm.get("me_id") or "").strip()[:80], "allow": str_allow(tm), **shared},
        "workspaces": [{"name": str(w.get("name", ""))[:80], "root": str(w.get("root", ""))}
                       for w in (raw.get("workspaces") or [])[:100] if isinstance(w, dict) and w.get("root")],
        "telegram": {
            "token": str(tg.get("token") or env("JADE_TELEGRAM_TOKEN") or "").strip(),
            "allow": allow,
            "root": str(tg.get("root") or "").strip(),
            "auto": tg.get("auto") is True,
            "backend": tg.get("backend") if tg.get("backend") in ("claude", "codex", "kiro", "api") else None,
        },
        "voice": {
            "api_key": str(voice.get("api_key") or env("JADE_VOICE_API_KEY") or env("OPENAI_API_KEY") or "").strip(),
            "base_url": str(voice.get("base_url") or "https://api.openai.com/v1").strip().rstrip("/"),
            "model": str(voice.get("model") or "whisper-1").strip(),
        },
        "webhooks": {p: str(hooks.get(p) or env(f"JADE_{p.upper()}_WEBHOOK") or "").strip() for p in ("slack", "discord", "teams")},
        "rate_per_min": raw["rate_per_min"] if isinstance(raw.get("rate_per_min"), int) and 1 <= raw["rate_per_min"] <= 120 else 20,
    }


def config_file() -> Path:
    from .config import config_dir

    return config_dir() / "gateway.json"


def load_config_file() -> dict:
    p = config_file()
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def save_config_file(raw: dict) -> Path:
    p = config_file()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(raw, indent=2), encoding="utf-8")
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    os.replace(tmp, p)
    return p


def public_view(cfg: dict) -> dict:
    """The config with every secret masked (for `jade gateway show`)."""
    def mask(s):
        return ("****" + s[-4:]) if len(s) > 8 else ("set" if s else "")

    out = json.loads(json.dumps(cfg))
    out["telegram"]["token"] = mask(out["telegram"]["token"])
    out["slack"]["app_token"], out["slack"]["bot_token"] = mask(out["slack"]["app_token"]), mask(out["slack"]["bot_token"])
    out["teams"]["refresh_token"] = "set" if out["teams"]["refresh_token"] else ''
    out["voice"]["api_key"] = mask(out["voice"]["api_key"])
    out["webhooks"] = {k: ("set" if v else "") for k, v in out["webhooks"].items()}
    return out


# -- HTTP (injectable for tests) ------------------------------------------------------------
class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


class Http:
    """`request(method, url, data, headers, timeout) -> (status, body_bytes)`. Never follows a redirect."""

    def __init__(self):
        self.opener = urllib.request.build_opener(_NoRedirect)

    def request(self, method, url, data=None, headers=None, timeout=30):
        req = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
        try:
            with self.opener.open(req, timeout=timeout) as r:
                return r.status, r.read(20_000_000)
        except urllib.error.HTTPError as e:
            return e.code, e.read(65536)
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            raise GatewayError(f"network error: {type(e).__name__}") from None


def split_text(text: str, limit: int = TG_LIMIT) -> list[str]:
    text = text.strip("\n")
    out = []
    while len(text) > limit:
        cut = text.rfind("\n", 0, limit)
        cut = cut if cut > limit // 2 else limit
        out.append(text[:cut])
        text = text[cut:].lstrip("\n")
    if text or not out:
        out.append(text)
    return out


class RateLimiter:
    def __init__(self, limit: int, window: float = 60.0, clock=time.monotonic):
        self.limit, self.window, self.clock = limit, window, clock
        self.hits: dict = {}

    def allow(self, key) -> bool:
        now = self.clock()
        q = self.hits.setdefault(key, deque())
        while q and now - q[0] > self.window:
            q.popleft()
        if len(q) >= self.limit:
            return False
        q.append(now)
        return True


# -- Telegram Bot API -----------------------------------------------------------------------
class TelegramError(GatewayError):
    def __init__(self, code, text):
        super().__init__(f"Telegram {code}: {text}")
        self.code, self.text = code, text


class Telegram:
    def __init__(self, token: str, http=None):
        if not re.fullmatch(r"\d{3,15}:[\w-]{20,80}", token or ""):
            raise GatewayError("the Telegram bot token looks wrong (expected 123456:ABC...)")
        self.token, self.http = token, http or Http()
        self.base = f"https://api.telegram.org/bot{token}/"

    def _scrub(self, s: str) -> str:
        return redact(str(s).replace(self.token, "[REDACTED]"))

    def call(self, method: str, params: dict | None = None, timeout: float = 30):
        body = json.dumps(params or {}).encode("utf-8")
        try:
            status, raw = self.http.request("POST", self.base + method, body, {"Content-Type": "application/json"}, timeout)
        except GatewayError as e:
            raise GatewayError(self._scrub(e)) from None
        try:
            data = json.loads(raw.decode("utf-8", "replace"))
        except ValueError:
            raise TelegramError(status, "bad response") from None
        if not isinstance(data, dict) or not data.get("ok"):
            raise TelegramError(data.get("error_code", status) if isinstance(data, dict) else status,
                                self._scrub(data.get("description", "request failed") if isinstance(data, dict) else "request failed"))
        return data.get("result")

    def get_updates(self, offset, timeout=POLL_SECONDS):
        return self.call("getUpdates", {"offset": offset, "timeout": timeout, "allowed_updates": ["message", "callback_query"]}, timeout + 10) or []

    def send(self, chat_id, text, markup=None):
        p = {"chat_id": chat_id, "text": text or "\u200b", "disable_web_page_preview": True}
        if markup:
            p["reply_markup"] = markup
        return (self.call("sendMessage", p) or {}).get("message_id")

    def edit(self, chat_id, message_id, text, markup=None):
        p = {"chat_id": chat_id, "message_id": message_id, "text": text or "\u200b", "disable_web_page_preview": True}
        if markup is not None:
            p["reply_markup"] = markup
        try:
            self.call("editMessageText", p)
        except TelegramError as e:
            if "not modified" not in e.text:
                raise

    def answer(self, callback_id, text=""):
        try:
            self.call("answerCallbackQuery", {"callback_query_id": callback_id, "text": text[:150]})
        except GatewayError:
            pass

    def download(self, file_id) -> bytes:
        info = self.call("getFile", {"file_id": file_id}) or {}
        path = info.get("file_path")
        if not path or int(info.get("file_size") or 0) > MAX_VOICE_BYTES:
            raise GatewayError("the audio file is missing or too large")
        status, raw = self.http.request("GET", f"https://api.telegram.org/file/bot{self.token}/{path}", None, {}, 60)
        if status != 200 or len(raw) > MAX_VOICE_BYTES:
            raise GatewayError("could not download the audio file")
        return raw


def transcribe(voice_cfg: dict, audio: bytes, filename: str, http) -> str:
    """OpenAI-compatible /audio/transcriptions. The key is only ever sent to the configured base_url."""
    base = voice_cfg["base_url"]
    u = urlparse(base)
    local = u.hostname in ("localhost", "127.0.0.1", "::1")
    if u.scheme != "https" and not (u.scheme == "http" and local):
        raise GatewayError("the transcription URL must be https")
    boundary = "jade" + secrets.token_hex(12)
    parts = [(f'--{boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n{voice_cfg["model"]}\r\n').encode(),
             (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{filename}"\r\n'
              "Content-Type: application/octet-stream\r\n\r\n").encode(), audio, f"\r\n--{boundary}--\r\n".encode()]
    status, raw = http.request("POST", base + "/audio/transcriptions", b"".join(parts),
                               {"Content-Type": f"multipart/form-data; boundary={boundary}", "Authorization": "Bearer " + voice_cfg["api_key"]}, 120)
    if status != 200:
        raise GatewayError(f"transcription failed (HTTP {status})")
    try:
        text = str(json.loads(raw.decode("utf-8", "replace")).get("text", "")).strip()
    except (ValueError, AttributeError):
        raise GatewayError("transcription returned something unexpected") from None
    if not text:
        raise GatewayError("nothing was recognised in the voice message")
    return text[:MAX_TEXT]


# -- outgoing notifications (Slack, Discord, Teams, Telegram) -------------------------------
def check_hook_url(platform: str, url: str) -> str:
    rule = HOOK_HOSTS.get(platform)
    if not rule:
        raise GatewayError("unknown platform")
    u = urlparse(url or "")
    if u.scheme != "https" or not u.hostname or u.username or u.password or u.port not in (None, 443):
        raise GatewayError(f"the {platform} webhook must be an https URL")
    if not re.fullmatch(rule[0], u.hostname.lower()) or not re.fullmatch(rule[1], u.path or ""):
        raise GatewayError(f"that does not look like a {platform} incoming-webhook URL")
    return url


def hook_payload(platform: str, title: str, text: str) -> dict:
    body = (f"{title}\n\n{text}" if title else text).strip()
    if platform == "slack":
        return {"text": ("*" + title + "*\n" if title else "") + text.replace("<!", "<\u200b!")[:3500]}
    if platform == "discord":
        return {"content": (f"**{title}**\n" if title else "") + text[:1800], "allowed_mentions": {"parse": []}}
    card = {"type": "AdaptiveCard", "version": "1.4", "$schema": "http://adaptivecards.io/schemas/adaptive-card.json",
            "body": ([{"type": "TextBlock", "text": title, "weight": "Bolder", "wrap": True}] if title else []) + [{"type": "TextBlock", "text": text[:6000], "wrap": True}]}
    return {"type": "message", "text": body[:6000], "attachments": [{"contentType": "application/vnd.microsoft.card.adaptive", "contentUrl": None, "content": card}]}


def deliver(cfg: dict, target: str, title: str, text: str, http=None) -> dict:
    """Send one notification. Returns {ok, sent, error}. `target` is one of PLATFORMS. Everything is redacted first."""
    http = http or Http()
    title, text = redact(str(title or ""))[:200], redact(str(text or ""))[:20000]
    try:
        if target == "telegram":
            tg = Telegram(cfg["telegram"]["token"], http)
            users = cfg["telegram"]["allow"]
            if not users:
                raise GatewayError("no paired Telegram user yet")
            for u in users:
                for chunk in split_text((title + "\n\n" if title else "") + text):
                    tg.send(u["id"], chunk)
            return {"ok": True, "sent": len(users), "error": ""}
        if target in ("slack", "teams"):
            from . import gateway_remote as gr  # an app / Graph chat is preferred over a webhook when it is set up

            sent = gr.deliver_app(cfg, target, title, text, http)
            if sent is not None:
                return sent
        if target in HOOK_HOSTS:
            url = check_hook_url(target, cfg["webhooks"].get(target, ""))
            body = json.dumps(hook_payload(target, title, text)).encode("utf-8")
            status, raw = http.request("POST", url, body, {"Content-Type": "application/json"}, 20)
            if status >= 300:
                raise GatewayError(f"{target} answered HTTP {status}")
            return {"ok": True, "sent": 1, "error": ""}
        raise GatewayError("unknown target")
    except GatewayError as e:
        return {"ok": False, "sent": 0, "error": redact(str(e))[:200]}


# -- engine process per chat ----------------------------------------------------------------
class EngineProc:
    """One `jade serve --jsonl` child. `on_event(dict)` runs on the reader thread."""

    def __init__(self, on_event, cwd=None, argv=None):
        self.on_event, self.cwd = on_event, cwd
        self.argv = argv or [sys.executable, "-m", "jade_cli", "serve", "--jsonl"]
        self.proc = None
        self.ids = 0
        self.lock = threading.Lock()

    def start(self):
        env = {**os.environ, "PYTHONPATH": str(Path(__file__).resolve().parent.parent), "PYTHONIOENCODING": "utf-8", "PYTHONUNBUFFERED": "1", "NO_COLOR": "1"}
        env.pop("PYTHONHOME", None)
        self.proc = subprocess.Popen(self.argv, cwd=self.cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                     text=True, encoding="utf-8", bufsize=1)
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        try:
            for line in self.proc.stdout:
                try:
                    ev = json.loads(line)
                except ValueError:
                    continue
                if isinstance(ev, dict):
                    try:
                        self.on_event(ev)
                    except Exception:  # a handler bug must not kill the reader
                        pass
        except (OSError, ValueError):
            pass
        try:
            self.on_event({"event": "engine_exit"})
        except Exception:
            pass

    @property
    def alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def request(self, type_: str, **payload) -> int:
        with self.lock:
            self.ids += 1
            rid = self.ids
            try:
                self.proc.stdin.write(json.dumps({**payload, "type": type_, "id": rid}) + "\n")
                self.proc.stdin.flush()
            except (OSError, ValueError):
                raise GatewayError("the engine stopped") from None
            return rid

    def stop(self, wait: float = 10.0):
        p = self.proc
        if not p or p.poll() is not None:
            return
        try:
            self.request("shutdown")
            p.stdin.close()
        except (GatewayError, OSError, ValueError):
            pass
        try:
            p.wait(wait)  # closing the session saves the transcript, so give it time
        except subprocess.TimeoutExpired:
            p.kill()
        for f in (p.stdin, p.stdout):
            try:
                f.close()
            except (OSError, ValueError):
                pass


# -- one Telegram chat ----------------------------------------------------------------------
class Chat:
    def __init__(self, gw, chat_id: int, user: dict):
        self.gw, self.chat_id, self.user = gw, chat_id, user
        self.lock = threading.RLock()
        self.engine = None
        self.busy = False
        self.mode = "read"
        self.start_id = None
        self.pending_text = None
        self.cur_id = None
        self.cur_text = ""
        self.dirty = False
        self.streamed = False
        self.last_edit = 0.0
        self.approvals: dict[int, int] = {}  # approval_id -> telegram message id
        self.prompts: dict[int, str] = {}
        self.info = {}
        self.last_used = time.monotonic()
        self.root = None            # a workspace picked from the phone (`workspace <name>`); None means the gateway folder
        self.files: list[str] = []  # files the run edited, for the "done" card
        self.truncated = self.capped = False

    # -- user actions
    def submit(self, text: str) -> None:
        with self.lock:
            if self.busy:
                self.gw.say(self.chat_id, "Jade is still working on the last message. Send /stop to cancel it.")
                return
            root = self.root or self.gw.pcfg["root"]
            if not root or not Path(root).is_dir():
                self.gw.say(self.chat_id, "No project folder is set for the gateway. Choose one in Jade Desktop (Gateway page) or run `jade gateway set root <folder>`.")
                return
            self.busy, self.streamed, self.cur_id, self.cur_text, self.dirty = True, False, None, "", False
            self.files, self.truncated, self.capped = [], False, False
            self.last_used = time.monotonic()
            if self.gw.remote:  # the "running" card; the streamed answer then edits this same message
                mid = self.gw.say(self.chat_id, "\u23f3 Jade is working\u2026")
                self.cur_id = mid if self.gw.stream else None
            try:
                if self.engine is None or not self.engine.alive:
                    self.info = {}
                    self.engine = self.gw.engine_factory(self.on_event, root)
                    self.engine.start()
                    self.pending_text = text
                    req = {"root": root, "access": self.mode, "memory": True, "title": f"{self.gw.platform.title()}: {self.user.get('name') or self.user['id']}", "tags": [self.gw.platform]}
                    if self.gw.pcfg["backend"]:
                        req["backend"] = self.gw.pcfg["backend"]
                    self.start_id = self.engine.request("start_session", **req)
                else:
                    self.engine.request("send", text=text)
            except (GatewayError, OSError) as e:
                self.busy = False
                self.gw.say(self.chat_id, f"Could not reach the Jade engine: {redact(str(e))[:150]}")

    def new(self) -> None:
        self.close()
        self.gw.say(self.chat_id, "New session. Your next message starts it.")

    def stop(self) -> None:
        with self.lock:
            if self.engine and self.engine.alive and self.busy:
                try:
                    self.engine.request("cancel")
                except GatewayError:
                    pass
                self.gw.say(self.chat_id, "Stopping\u2026")
            else:
                self.gw.say(self.chat_id, "Nothing is running.")

    def set_mode(self, mode: str) -> str:
        with self.lock:
            if mode == "auto" and not self.gw.pcfg["auto"]:
                return "auto mode is off for the gateway. Turn it on in Jade Desktop (Gateway page) or with `jade gateway set auto on`."
            if self.busy:
                return "Wait for the current task to finish (or /stop) before changing the mode."
            self.mode = "edit" if mode == "auto" else "read"
            if self.engine and self.engine.alive:
                try:
                    self.engine.request("set_access", access=self.mode)
                except GatewayError:
                    pass
            return f"Mode: {'auto (may edit files in the project)' if self.mode == 'edit' else 'plan (read only)'}."

    def answer(self, approval_id: int, choice: str) -> bool:
        with self.lock:
            mid = self.approvals.pop(approval_id, None)
            if mid is None or not self.engine or not self.engine.alive:
                return False
            self.engine.request("approve", approval_id=approval_id, answer="y" if choice == "y" else "n")
        try:
            self.gw.edit(self.chat_id, mid, ("\u2705 Approved once: " if choice == "y" else "\u274c Rejected: ") + self.prompts.pop(approval_id, ""))
        except GatewayError:
            pass
        return True

    def close(self) -> None:
        with self.lock:
            eng, self.engine = self.engine, None
            self.busy = False
            self.approvals.clear()
        if eng:
            eng.stop()

    # -- engine events (reader thread)
    def on_event(self, ev: dict) -> None:
        with self.lock:
            kind = ev.get("event")
            if kind == "reply" and ev.get("reply_to") == self.start_id and self.pending_text is not None:
                text, self.pending_text, self.start_id = self.pending_text, None, None
                self.engine.request("send", text=text)
            elif kind == "error":
                if ev.get("reply_to") is not None and ev.get("reply_to") == self.start_id:
                    self.start_id, self.pending_text, self.busy = None, None, False
                    eng, self.engine = self.engine, None
                    threading.Thread(target=lambda: eng and eng.stop(3), daemon=True).start()
                self._line("\u26a0 " + str(ev.get("message", "error"))[:300])
            elif kind == "text_delta":
                self.streamed = self.streamed or bool(ev.get("text", "").strip())
                if not self.capped:
                    self.cur_text += str(ev.get("text", ""))
                    self._cap()
                self.dirty = True
                if self.gw.stream and time.monotonic() - self.last_edit >= self.gw.edit_interval:
                    self.flush()
            elif kind == "tool_call":
                self._line(f"\u2022 {ev.get('name', 'tool')} {str(ev.get('detail', ''))[:80]}".rstrip())
            elif kind == "diff":
                if ev.get("name"):
                    self.files.append(str(ev["name"])[:120])
                self._line(f"\u270e edit: {ev.get('name', '')} ({len(ev.get('lines', []))} lines)")
            elif kind == "status" and ev.get("level") in ("warn", "err"):
                self._line("\u26a0 " + str(ev.get("text", ""))[:200])
            elif kind == "session":
                self.info = {k: ev.get(k) for k in ("backend", "model", "project", "access")}
            elif kind == "approval_request":
                self._approval(ev)
            elif kind == "done":
                self._done(ev)
            elif kind == "engine_exit":
                if self.busy:
                    self.busy = False
                    self.gw.say(self.chat_id, "The Jade engine stopped. Send a message to start again.")
                self.engine = None

    def _cap(self) -> None:
        """Phone channels keep a short answer: past the limit the rest stays in the app."""
        if self.gw.remote and len(self.cur_text) > self.gw.limit:
            self.cur_text = self.cur_text[: self.gw.limit - 60].rstrip() + "\n\u2026 (full answer in the Jade app)"
            self.truncated = self.capped = True

    def _line(self, text: str) -> None:
        if self.capped:
            return
        self.cur_text += ("\n" if self.cur_text and not self.cur_text.endswith("\n") else "") + text + "\n"
        self._cap()
        self.dirty = True
        if self.gw.stream and time.monotonic() - self.last_edit >= self.gw.edit_interval:
            self.flush()

    def flush(self) -> None:
        """Push the accumulated text: edit the current message, start a new one when it grows past the limit."""
        self.last_edit = time.monotonic()
        if not self.dirty or not self.cur_text.strip():
            return
        self.dirty = False
        parts = split_text(self.cur_text, self.gw.limit)
        try:
            for i, part in enumerate(parts):
                last = i == len(parts) - 1
                if self.cur_id:
                    self.gw.edit(self.chat_id, self.cur_id, part.rstrip())
                else:
                    self.cur_id = self.gw.say(self.chat_id, part.rstrip())
                if not last:
                    self.cur_id = None
        except GatewayError:
            pass
        self.cur_text = parts[-1]

    def _reset_stream(self) -> None:
        self.flush()
        self.cur_id, self.cur_text, self.dirty, self.capped = None, "", False, False

    def _approval(self, ev: dict) -> None:
        self._reset_stream()
        aid = ev.get("approval_id")
        if not isinstance(aid, int):
            return
        prompt = redact(re.sub(r"\s*\[y\]es.*$", "", str(ev.get("prompt", "")), flags=re.S))[:600]
        kb, hint = self.gw.approval_ui(aid)
        mid = self.gw.say(self.chat_id, ("\u23f8 Waiting on you. " if self.gw.remote else "") + "Jade asks to:\n" + prompt + hint, kb)
        self.prompts[aid] = prompt[:200]
        if mid:
            self.approvals[aid] = mid

    def _done(self, ev: dict) -> None:
        if not self.streamed and ev.get("text"):
            self.cur_text += str(ev["text"])
            self._cap()
            self.dirty = True
        self._reset_stream()
        if self.gw.remote and ev.get("status") in ("done", None):
            self.gw.say(self.chat_id, done_card(ev, self.files, self.truncated))
        if ev.get("status") not in ("done", None) and ev.get("detail"):
            self.gw.say(self.chat_id, f"Stopped ({ev.get('status')}): {str(ev['detail'])[:200]}")
        elif ev.get("status") == "interrupted":
            self.gw.say(self.chat_id, "Stopped.")
        self.busy = False
        self.last_used = time.monotonic()


PR_RE = re.compile(r"https?://[^\s)>\]]+/pull(?:s|-requests)?/\d+")


def done_card(ev: dict, files: list, truncated: bool) -> str:
    """The short "done" status card for phone channels: summary, changed files, PR link."""
    text = str(ev.get("text") or "")
    files = list(dict.fromkeys(files))
    lines = ["\u2705 Done"]
    if files:
        lines.append(f"{len(files)} file{'s' if len(files) != 1 else ''} changed: " + ", ".join(files[:6]) + (" \u2026" if len(files) > 6 else ""))
    pr = PR_RE.search(text)
    if pr:
        lines.append("PR: " + pr.group(0))
    if truncated or len(text) > 1500:
        lines.append("Full answer in the Jade app.")
    return "\n".join(lines)


# -- the gateway ----------------------------------------------------------------------------
HELP = ("Jade gateway\n/new  start a new session\n/status  what is running\n/stop  cancel the current task\n"
        "/mode plan|auto  read only or may edit (auto must be enabled on the computer)\n\nSend a message or a voice note to talk to Jade.")


class Gateway:
    platform, remote, limit, stream, edit_interval = "telegram", False, TG_LIMIT, True, EDIT_INTERVAL

    @property
    def pcfg(self) -> dict:
        return self.cfg["telegram"]

    def approval_ui(self, aid: int):
        """(buttons, text hint) for an approval message."""
        return {"inline_keyboard": [[{"text": "Approve once", "callback_data": f"a:{aid}:y"}, {"text": "Reject", "callback_data": f"a:{aid}:n"}]]}, ""

    def __init__(self, cfg: dict, emit=None, http=None, engine_factory=None, on_allow_change=None, clock=time.monotonic, wall=time.time):
        self.cfg = normalize_config(cfg)
        self.emit = emit or (lambda ev: None)
        self.http = http or Http()
        self.engine_factory = engine_factory or (lambda on_event, cwd: EngineProc(on_event, cwd=cwd))
        self.on_allow_change = on_allow_change or (lambda allow: None)
        self.tg = Telegram(self.cfg["telegram"]["token"], self.http)
        self.limiter = RateLimiter(self.cfg["rate_per_min"], 60.0, clock)
        self.start_limiter = RateLimiter(3, 300.0, clock)
        self.warn = RateLimiter(1, 60.0, clock)
        self.chats: dict[int, Chat] = {}
        self.pending: dict[str, dict] = {}
        self.offset = None
        self.wall = wall
        self.stop_event = threading.Event()
        self.lock = threading.RLock()

    # -- telegram helpers (never raise into the engine thread)
    def clean(self, text: str) -> str:
        return redact(str(text).replace(self.cfg["telegram"]["token"], "[REDACTED]"))

    def say(self, chat_id, text, markup=None):
        text = self.clean(text)
        try:
            mid = self.tg.send(chat_id, text, markup)
        except GatewayError as e:
            self.emit({"event": "gateway_error", "platform": "telegram", "message": str(e)[:200]})
            return None
        self.log("out", chat_id, text)
        return mid

    def edit(self, chat_id, mid, text, markup=None):
        self.tg.edit(chat_id, mid, self.clean(text), markup)

    def log(self, direction: str, who, text: str) -> None:
        self.emit({"event": "gateway_message", "platform": "telegram", "direction": direction, "who": str(who), "text": self.clean(text)[:160], "at": int(self.wall() * 1000)})

    def allowed(self, uid) -> bool:
        return any(a["id"] == uid for a in self.cfg["telegram"]["allow"])

    # -- pairing
    def _expire(self) -> None:
        now = self.wall()
        for code in [c for c, p in self.pending.items() if now - p["at"] > PAIR_TTL]:
            self.pending.pop(code, None)
            self.emit({"event": "pair_gone", "code": code})

    def start_pairing(self, user: dict, chat_id: int) -> None:
        self._expire()
        if not self.start_limiter.allow(user["id"]):
            return
        for code, p in self.pending.items():
            if p["user_id"] == user["id"]:
                self.say(chat_id, f"Waiting for the owner to confirm on the computer. Code: {code}")
                return
        if len(self.pending) >= MAX_PENDING:
            return
        code = f"{secrets.randbelow(1_000_000):06d}"
        self.pending[code] = {"user_id": user["id"], "chat_id": chat_id, "name": user["name"], "at": self.wall()}
        self.say(chat_id, f"Pairing code: {code}\nConfirm it in Jade (Gateway page, or the `jade gateway` terminal). It expires in 10 minutes.\n"
                          f"Your Telegram id is {user['id']}; the owner can also run `jade gateway allow {user['id']}`.")
        self.emit({"event": "pair_request", "code": code, "user_id": user["id"], "name": user["name"], "at": int(self.wall() * 1000)})

    def pair_confirm(self, code: str) -> bool:
        with self.lock:
            self._expire()
            p = self.pending.pop(str(code), None)
            if not p:
                return False
            if not self.allowed(p["user_id"]):
                self.cfg["telegram"]["allow"].append({"id": p["user_id"], "name": p["name"]})
            self._allow_changed()
        self.say(p["chat_id"], "Paired. You can talk to Jade now. /help lists the commands.")
        self.emit({"event": "pair_done", "code": code, "user_id": p["user_id"]})
        return True

    def pair_reject(self, code: str) -> bool:
        with self.lock:
            p = self.pending.pop(str(code), None)
        if p:
            self.say(p["chat_id"], "The owner declined the pairing.")
            self.emit({"event": "pair_gone", "code": str(code)})
        return bool(p)

    def unpair(self, user_id: int) -> None:
        with self.lock:
            self.cfg["telegram"]["allow"] = [a for a in self.cfg["telegram"]["allow"] if a["id"] != user_id]
            chat = self.chats.pop(user_id, None)
            self._allow_changed()
        if chat:
            chat.close()

    def set_auto(self, on: bool) -> None:
        self.cfg["telegram"]["auto"] = bool(on)
        if not on:
            for c in list(self.chats.values()):
                c.mode = "read"
                if c.engine and c.engine.alive and not c.busy:
                    try:
                        c.engine.request("set_access", access="read")
                    except GatewayError:
                        pass

    def _allow_changed(self) -> None:
        allow = list(self.cfg["telegram"]["allow"])
        self.on_allow_change(allow)
        self.emit({"event": "allow_changed", "allow": allow})

    # -- updates
    def handle_update(self, upd: dict) -> None:
        if not isinstance(upd, dict):
            return
        cb = upd.get("callback_query")
        if isinstance(cb, dict):
            self._callback(cb)
            return
        m = upd.get("message")
        if not isinstance(m, dict):
            return
        frm, chat = m.get("from") or {}, m.get("chat") or {}
        uid, cid = frm.get("id"), chat.get("id")
        if not isinstance(uid, int) or not isinstance(cid, int) or chat.get("type") != "private" or frm.get("is_bot"):
            return
        name = str(frm.get("username") or frm.get("first_name") or uid)[:64]
        user = {"id": uid, "name": name}
        text = m.get("text") if isinstance(m.get("text"), str) else ""
        if not self.allowed(uid):
            if text.strip().split("@")[0] == "/start":
                self.start_pairing(user, cid)
            return  # a stranger gets nothing else, not even an error
        if not self.limiter.allow(uid):
            if self.warn.allow(uid):
                self.say(cid, "Too many messages. Wait a minute.")
            return
        voice = m.get("voice") or m.get("audio")
        if not text and isinstance(voice, dict):
            text = self._voice_text(cid, voice)
            if not text:
                return
        text = text.strip()
        if not text:
            return
        self.log("in", name, text)
        if text.startswith("/"):
            self._command(user, cid, text)
        else:
            self.chat(user, cid).submit(text[:MAX_TEXT])

    def chat(self, user: dict, cid: int) -> Chat:
        with self.lock:
            c = self.chats.get(user["id"])
            if c is None:
                c = self.chats[user["id"]] = Chat(self, cid, user)
            c.chat_id = cid
            return c

    def _voice_text(self, cid: int, voice: dict) -> str:
        key = self.cfg["voice"]["api_key"]
        if not key:
            self.say(cid, "Voice messages need a speech-to-text key. Add an OpenAI-compatible key in the Gateway page (or set OPENAI_API_KEY / JADE_VOICE_API_KEY), or send text.")
            return ""
        if int(voice.get("duration") or 0) > MAX_VOICE_SECONDS or int(voice.get("file_size") or 0) > MAX_VOICE_BYTES:
            self.say(cid, "That voice message is too long. Keep it under 5 minutes.")
            return ""
        try:
            text = transcribe(self.cfg["voice"], self.tg.download(voice.get("file_id")), "voice.ogg", self.http)
        except GatewayError as e:
            self.say(cid, f"Could not read the voice message: {redact(str(e))[:150]}")
            return ""
        self.say(cid, "\U0001F3A4 " + text[:500])
        return text

    def _command(self, user: dict, cid: int, text: str) -> None:
        parts = text.split()
        cmd, arg = parts[0].split("@")[0].lower(), (parts[1].lower() if len(parts) > 1 else "")
        chat = self.chat(user, cid)
        if cmd == "/start" or cmd == "/help":
            self.say(cid, HELP)
        elif cmd == "/new":
            chat.new()
        elif cmd == "/stop":
            chat.stop()
        elif cmd == "/mode":
            if arg in ("plan", "auto"):
                self.say(cid, chat.set_mode(arg))
            else:
                self.say(cid, f"Mode: {'auto' if chat.mode == 'edit' else 'plan'}. Use /mode plan or /mode auto.")
        elif cmd == "/status":
            i = chat.info
            lines = [f"Session: {'working' if chat.busy else ('ready' if chat.engine and chat.engine.alive else 'none yet')}",
                     f"Mode: {'auto' if chat.mode == 'edit' else 'plan'}", f"Project: {Path(self.cfg['telegram']['root']).name or '(not set)'}"]
            if i.get("backend"):
                lines.append(f"AI: {i.get('backend')} {i.get('model') or ''}".strip())
            self.say(cid, "\n".join(lines))
        elif cmd == "/task":
            # a Bots task: the desktop decides (rules, rate limit, plan mode) and answers here when the run ends
            body = text.split(None, 1)[1].strip() if len(parts) > 1 else ""
            if not body:
                self.say(cid, "Usage: /task <what Jade should do in a new workspace>")
            else:
                self.emit({"event": "gateway_task", "user_id": user["id"], "name": user["name"], "text": body[:MAX_TEXT], "at": int(self.wall() * 1000)})
                self.say(cid, "Task received. If a Bots rule accepts it, the result arrives here.")
        else:
            self.say(cid, "Unknown command. /help lists them.")

    def _callback(self, cb: dict) -> None:
        uid = (cb.get("from") or {}).get("id")
        data = cb.get("data") if isinstance(cb.get("data"), str) else ""
        if not self.allowed(uid):
            return
        m = re.fullmatch(r"a:(\d{1,9}):([yn])", data)
        chat = self.chats.get(uid)
        if not m or chat is None:
            self.tg.answer(cb.get("id"), "That request is no longer open.")
            return
        ok = chat.answer(int(m.group(1)), m.group(2))
        self.tg.answer(cb.get("id"), "Done." if ok else "That request is no longer open.")

    # -- loop
    def poll_once(self) -> int:
        if self.offset is None:  # skip whatever piled up while the gateway was off
            old = self.tg.call("getUpdates", {"offset": -1, "timeout": 0}) or []
            self.offset = (old[-1]["update_id"] + 1) if old else 0
        try:
            updates = self.tg.get_updates(self.offset)
        except TelegramError as e:
            if e.code == 409:  # a webhook is set on this bot: long polling needs it removed
                self.tg.call("deleteWebhook", {})
                return 0
            raise
        for upd in updates:
            self.offset = max(self.offset, upd.get("update_id", 0) + 1)
            try:
                self.handle_update(upd)
            except GatewayError as e:
                self.emit({"event": "gateway_error", "platform": "telegram", "message": str(e)[:200]})
        return len(updates)

    def run(self, stop: threading.Event | None = None) -> None:
        stop = stop or self.stop_event
        me = self.tg.call("getMe")
        self.emit({"event": "gateway_status", "platform": "telegram", "state": "running", "bot": (me or {}).get("username", "")})
        failures = 0
        while not stop.is_set():
            try:
                self.poll_once()
                failures = 0
                self._idle_sweep()
            except TelegramError as e:
                if e.code in (401, 404):  # bad token: retrying will not help
                    self.emit({"event": "gateway_status", "platform": "telegram", "state": "error", "detail": "Telegram rejected the bot token."})
                    return
                failures += 1
                self.emit({"event": "gateway_error", "platform": "telegram", "message": str(e)[:200]})
                stop.wait(min(60, 2 ** min(failures, 6)))
            except GatewayError as e:
                failures += 1
                self.emit({"event": "gateway_error", "platform": "telegram", "message": str(e)[:200]})
                stop.wait(min(60, 2 ** min(failures, 6)))

    def _idle_sweep(self) -> None:
        now = time.monotonic()
        for uid, c in list(self.chats.items()):
            if c.engine and not c.busy and now - c.last_used > IDLE_CLOSE:
                threading.Thread(target=c.close, daemon=True).start()

    def shutdown(self) -> None:
        self.stop_event.set()
        threads = [threading.Thread(target=c.close) for c in list(self.chats.values())]
        for t in threads:
            t.start()
        for t in threads:
            t.join(12)
        self.emit({"event": "gateway_status", "platform": "telegram", "state": "stopped"})
