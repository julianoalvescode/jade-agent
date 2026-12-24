"""Phone control from anywhere: Slack (Socket Mode) and Microsoft Teams (Microsoft Graph) as two-way channels of the Jade gateway.

Neither needs a public URL. Slack: the app opens an outbound WebSocket (a minimal RFC 6455 client below, stdlib only) and every event
arrives on it. Teams: the signed-in user's own account (device-code login, delegated scopes) polls one chosen chat over HTTPS and posts
the replies there.

Both reuse the Telegram gateway's `Chat` (one engine process per person, plan mode by default, never yolo, approvals, redaction), the
allow-list and the pairing idea. Pairing here runs the other way round: the owner clicks "Pair" in Jade Desktop, which shows a 6 digit
code, and the person sends `pair <code>` to the bot. Everything outgoing goes through `clean()`, which redacts secrets and tokens.
See docs/gateway.md.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import html
import json
import os
import re
import secrets
import socket
import ssl
import struct
import threading
import time
from collections import deque
from pathlib import Path
from urllib.parse import quote, urlencode, urlparse

from . import gateway as g
from .gateway import GatewayError, Http, RateLimiter, redact, split_text
from .gateway import Chat

PAIR_CODE_TTL = 600
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_FILES = 4
BLOCKED_EXT = {".exe", ".bat", ".cmd", ".com", ".scr", ".ps1", ".sh", ".dll", ".msi", ".jar", ".vbs"}
SECRET_RE = re.compile(r"xox[abprs]-[\w-]+|xapp-[\w-]+|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*|\bBearer\s+[\w.~+/=-]{16,}", re.I)
HELP_TEXT = ("Jade from your phone\n"
             "new: start a new session\nstatus: sessions, mode and workspaces\nstop: cancel the current task\n"
             "mode plan|auto: read only, or may edit (auto must be allowed on the computer)\n"
             "workspace <name>: work in a project from the Projects rail\nchats: your recent sessions\n"
             "approve <n> / reject <n>: answer an approval\n\nAnything else is sent to Jade.")


# -- WebSocket client (RFC 6455, client side) -------------------------------------------------
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_FRAME = 4 * 1024 * 1024


class WsClosed(GatewayError):
    pass


def open_tls(host: str, port: int, timeout: float = 20.0):
    raw = socket.create_connection((host, port), timeout=timeout)
    try:
        return ssl.create_default_context().wrap_socket(raw, server_hostname=host)
    except Exception:
        raw.close()
        raise


class WebSocket:
    """A connected socket-like object (`sendall`, `recv`, `close`, `settimeout`) in, text messages out.

    Client frames are always masked with a fresh random key; server frames must not be. Ping is answered with pong, a close frame is
    echoed. `recv_message()` returns None after `idle` seconds of silence (after sending a ping) and raises WsClosed when the peer has
    been silent for `stale` seconds, so the caller can check its stop flag and reconnect.
    """

    def __init__(self, sock, host: str, path: str = "/", rand=os.urandom, idle: float = 20.0, stale: float = 90.0, clock=time.monotonic):
        self.sock, self.host, self.path, self.rand = sock, host, path, rand
        self.idle, self.stale, self.clock = idle, stale, clock
        self.buf = bytearray()
        self.lock = threading.Lock()
        self.closed = False
        self.last_rx = clock()
        self._frag: list[bytes] | None = None
        self._frag_op = 0

    @classmethod
    def connect(cls, url: str, opener=None, timeout: float = 20.0, **kw) -> "WebSocket":
        u = urlparse(url)
        if u.scheme != "wss" or not u.hostname:
            raise GatewayError("the WebSocket URL must be wss://")
        sock = (opener or open_tls)(u.hostname, u.port or 443, timeout)
        ws = cls(sock, u.hostname, (u.path or "/") + (("?" + u.query) if u.query else ""), **kw)
        try:
            ws.handshake()
        except Exception:
            ws.close()
            raise
        return ws

    def handshake(self) -> None:
        key = base64.b64encode(self.rand(16)).decode()
        req = (f"GET {self.path} HTTP/1.1\r\nHost: {self.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
               f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n")
        self.sock.sendall(req.encode("ascii"))
        while b"\r\n\r\n" not in self.buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise GatewayError("the WebSocket server closed the connection during the handshake")
            self.buf += chunk
            if len(self.buf) > 16384:
                raise GatewayError("the WebSocket handshake answer is too long")
        head, _, rest = bytes(self.buf).partition(b"\r\n\r\n")
        self.buf = bytearray(rest)
        lines = head.decode("latin-1").split("\r\n")
        if len(lines[0].split()) < 2 or lines[0].split()[1] != "101":
            raise GatewayError("the WebSocket upgrade was refused: " + lines[0][:60])
        hdr = {}
        for ln in lines[1:]:
            k, _, v = ln.partition(":")
            hdr[k.strip().lower()] = v.strip()
        want = base64.b64encode(hashlib.sha1((key + WS_GUID).encode()).digest()).decode()
        if not hmac.compare_digest(hdr.get("sec-websocket-accept", ""), want):
            raise GatewayError("the WebSocket server did not prove the handshake")

    # -- sending
    def send_frame(self, opcode: int, payload: bytes = b"") -> None:
        n = len(payload)
        head = bytearray([0x80 | opcode])
        if n < 126:
            head.append(0x80 | n)
        elif n < 65536:
            head += bytes([0x80 | 126]) + struct.pack(">H", n)
        else:
            head += bytes([0x80 | 127]) + struct.pack(">Q", n)
        mask = self.rand(4)
        body = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
        with self.lock:
            self.sock.sendall(bytes(head) + mask + body)

    def send_text(self, text: str) -> None:
        self.send_frame(0x1, text.encode("utf-8"))

    def ping(self, data: bytes = b"") -> None:
        self.send_frame(0x9, data)

    # -- receiving
    def _parse(self):
        b = self.buf
        if len(b) < 2:
            return None
        fin, op, masked, ln, i = bool(b[0] & 0x80), b[0] & 0x0F, bool(b[1] & 0x80), b[1] & 0x7F, 2
        if b[0] & 0x70:
            raise GatewayError("the WebSocket server used an extension that was not negotiated")
        if ln == 126:
            if len(b) < 4:
                return None
            ln, i = struct.unpack(">H", bytes(b[2:4]))[0], 4
        elif ln == 127:
            if len(b) < 10:
                return None
            ln, i = struct.unpack(">Q", bytes(b[2:10]))[0], 10
        if ln > MAX_FRAME or (op >= 8 and (ln > 125 or not fin)):
            raise GatewayError("a WebSocket frame is too large or malformed")
        if masked:
            raise GatewayError("a WebSocket server frame was masked")  # RFC 6455 5.1: the client must fail the connection
        if len(b) < i + ln:
            return None
        payload = bytes(b[i:i + ln])
        del b[:i + ln]
        return fin, op, payload

    def recv_message(self):
        """The next text message, or None after an idle tick. Raises WsClosed when the connection is over."""
        while True:
            fr = self._parse()
            if fr is None:
                try:
                    chunk = self.sock.recv(65536)
                except (socket.timeout, TimeoutError):
                    if self.clock() - self.last_rx > self.stale:
                        raise WsClosed("the WebSocket went silent") from None
                    self.ping()
                    return None
                except (OSError, ssl.SSLError) as e:
                    raise WsClosed(f"the WebSocket broke: {type(e).__name__}") from None
                if not chunk:
                    raise WsClosed("the WebSocket was closed")
                self.last_rx = self.clock()
                self.buf += chunk
                continue
            fin, op, payload = fr
            if op == 0x9:
                self.send_frame(0xA, payload)
            elif op == 0xA:
                continue
            elif op == 0x8:
                try:
                    self.send_frame(0x8, payload[:2])
                except OSError:
                    pass
                self.closed = True
                raise WsClosed("the server closed the WebSocket")
            elif op in (0x1, 0x2, 0x0):
                if op != 0x0:
                    self._frag, self._frag_op = [], op
                if self._frag is None:
                    raise GatewayError("unexpected WebSocket continuation")
                self._frag.append(payload)
                if sum(map(len, self._frag)) > MAX_FRAME:
                    raise GatewayError("a WebSocket message is too large")
                if fin:
                    data, self._frag = b"".join(self._frag), None
                    if self._frag_op == 0x1:
                        return data.decode("utf-8", "replace")

    def close(self) -> None:
        if not self.closed:
            self.closed = True
            try:
                self.send_frame(0x8, struct.pack(">H", 1000))
            except (OSError, ValueError):
                pass
        try:
            self.sock.close()
        except OSError:
            pass


# -- Slack Web API ----------------------------------------------------------------------------
class SlackError(GatewayError):
    def __init__(self, code):
        super().__init__(f"Slack: {code}")
        self.code = code


FATAL_SLACK = {"invalid_auth", "not_authed", "account_inactive", "token_revoked", "token_expired", "missing_scope"}


class SlackApi:
    BASE = "https://slack.com/api/"

    def __init__(self, bot_token: str, app_token: str, http=None):
        if bot_token and not re.fullmatch(r"xoxb-[\w-]{10,200}", bot_token):
            raise GatewayError("the Slack bot token looks wrong (expected xoxb-...)")
        if app_token and not re.fullmatch(r"xapp-[\w-]{10,300}", app_token):
            raise GatewayError("the Slack app-level token looks wrong (expected xapp-...)")
        self.bot, self.app, self.http = bot_token, app_token, http or Http()

    def scrub(self, s) -> str:
        s = str(s)
        for t in (self.bot, self.app):
            if t:
                s = s.replace(t, "[REDACTED]")
        return redact(SECRET_RE.sub("[REDACTED]", s))

    def call(self, method: str, params: dict | None = None, token: str | None = None, form: bool = False) -> dict:
        token = token or self.bot
        if form:
            body, ctype = urlencode(params or {}).encode(), "application/x-www-form-urlencoded"
        else:
            body, ctype = json.dumps(params or {}).encode("utf-8"), "application/json; charset=utf-8"
        try:
            status, raw = self.http.request("POST", self.BASE + method, body, {"Content-Type": ctype, "Authorization": "Bearer " + token}, 30)
        except GatewayError as e:
            raise GatewayError(self.scrub(e)) from None
        if status == 429:
            raise SlackError("ratelimited")
        try:
            data = json.loads(raw.decode("utf-8", "replace"))
        except ValueError:
            raise SlackError(f"bad response (HTTP {status})") from None
        if not isinstance(data, dict) or not data.get("ok"):
            raise SlackError(self.scrub(data.get("error", "request failed") if isinstance(data, dict) else "request failed")[:80])
        return data

    def open_connection(self) -> str:
        return str(self.call("apps.connections.open", {}, self.app, form=True).get("url") or "")

    def auth_test(self) -> dict:
        return self.call("auth.test", {}, form=True)

    def post(self, channel: str, text: str, thread_ts: str | None = None, blocks=None) -> str:
        p = {"channel": channel, "text": text or "\u200b", "unfurl_links": False, "unfurl_media": False}
        if thread_ts:
            p["thread_ts"] = thread_ts
        if blocks:
            p["blocks"] = blocks
        return str(self.call("chat.postMessage", p).get("ts") or "")

    def update(self, channel: str, ts: str, text: str, blocks=None) -> None:
        p = {"channel": channel, "ts": ts, "text": text or "\u200b"}
        if blocks is not None:
            p["blocks"] = blocks
        self.call("chat.update", p)

    def open_dm(self, user: str) -> str:
        return str((self.call("conversations.open", {"users": user}).get("channel") or {}).get("id") or "")

    def file_info(self, file_id: str) -> dict:
        return self.call("files.info", {"file": file_id}, form=True).get("file") or {}

    def download(self, url: str) -> bytes:
        u = urlparse(url)
        host = u.hostname or ""
        if u.scheme != "https" or not (host == "slack.com" or host.endswith(".slack.com")):
            raise GatewayError("that file is not hosted by Slack")
        status, raw = self.http.request("GET", url, None, {"Authorization": "Bearer " + self.bot}, 60)
        if status != 200 or len(raw) > MAX_FILE_BYTES:
            raise GatewayError("could not download the file")
        return raw


def mrkdwn(text: str) -> str:
    """Escape what Slack treats as markup, so a reply can never ping @channel or build a link."""
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def slack_ws(url: str, opener=None) -> WebSocket:
    host = urlparse(url).hostname or ""
    if not (host == "slack.com" or host.endswith(".slack.com")):
        raise GatewayError("Slack gave an unexpected WebSocket address")
    return WebSocket.connect(url, opener)


# -- shared base for the two channels ---------------------------------------------------------
class RemoteGateway:
    platform = ""
    remote = True
    limit = 3500
    edit_interval = 2.5
    stream = True

    def __init__(self, cfg: dict, emit=None, http=None, engine_factory=None, on_allow_change=None, on_desktop_answer=None,
                 clock=time.monotonic, wall=time.time):
        self.cfg = g.normalize_config(cfg)
        self.pcfg = self.cfg[self.platform]
        self.emit = emit or (lambda ev: None)
        self.http = http or Http()
        self.engine_factory = engine_factory or (lambda on_event, cwd: g.EngineProc(on_event, cwd=cwd))
        self.on_allow_change = on_allow_change or (lambda allow: None)
        self.on_desktop_answer = on_desktop_answer or (lambda aid, choice: None)
        self.wall = wall
        self.limiter = RateLimiter(self.cfg["rate_per_min"], 60.0, clock)
        self.pair_limiter = RateLimiter(5, 300.0, clock)
        self.warn = RateLimiter(1, 60.0, clock)
        self.chats: dict[str, Chat] = {}
        self.codes: dict[str, float] = {}
        self.stop_event = threading.Event()
        self.lock = threading.RLock()
        self.sync = False  # tests run file downloads inline

    # -- output
    def secrets(self) -> list[str]:
        return []

    def clean(self, text) -> str:
        s = str(text)
        for t in self.secrets():
            if t:
                s = s.replace(t, "[REDACTED]")
        return redact(SECRET_RE.sub("[REDACTED]", s))

    def log(self, direction: str, who, text: str) -> None:
        self.emit({"event": "gateway_message", "platform": self.platform, "direction": direction, "who": str(who),
                   "text": self.clean(text)[:160], "at": int(self.wall() * 1000)})

    def status(self, state: str, detail: str = "", bot: str = "") -> None:
        self.emit({"event": "gateway_status", "platform": self.platform, "state": state, "detail": detail, "bot": bot})

    def error(self, e) -> None:
        self.emit({"event": "gateway_error", "platform": self.platform, "message": self.clean(e)[:200]})

    # -- allow-list and pairing (the owner generates the code on the computer; the person sends `pair <code>`)
    def allowed(self, uid) -> bool:
        return any(a["id"] == uid for a in self.pcfg["allow"])

    def new_pair_code(self) -> str:
        with self.lock:
            now = self.wall()
            for c in [c for c, at in self.codes.items() if now - at > PAIR_CODE_TTL]:
                self.codes.pop(c, None)
            while len(self.codes) >= 3:
                self.codes.pop(next(iter(self.codes)))
            code = f"{secrets.randbelow(1_000_000):06d}"
            self.codes[code] = now
        self.emit({"event": "pair_code", "platform": self.platform, "code": code, "at": int(now * 1000)})
        return code

    def try_pair(self, user: dict, chat_id, code: str) -> bool:
        if not self.pair_limiter.allow(user["id"]):
            return False
        with self.lock:
            now = self.wall()
            match = next((c for c, at in self.codes.items() if hmac.compare_digest(c, code) and now - at <= PAIR_CODE_TTL), None)
            if match is None:
                self.say(chat_id, "That code is not valid or has expired. Start Pair again in Jade Desktop.")
                return False
            self.codes.pop(match)
            if not self.allowed(user["id"]):
                self.pcfg["allow"].append({"id": user["id"], "name": user["name"]})
            self._allow_changed()
        self.say(chat_id, "Paired. You can talk to Jade now. Send help for the commands.")
        self.emit({"event": "pair_done", "platform": self.platform, "code": match, "user_id": user["id"]})
        return True

    def unpair(self, user_id) -> None:
        with self.lock:
            self.pcfg["allow"] = [a for a in self.pcfg["allow"] if a["id"] != user_id]
            chat = self.chats.pop(user_id, None)
            self._allow_changed()
        if chat:
            chat.close()

    def _allow_changed(self) -> None:
        allow = list(self.pcfg["allow"])
        self.on_allow_change(self.platform, allow)
        self.emit({"event": "allow_changed", "platform": self.platform, "allow": allow})

    def set_auto(self, on: bool) -> None:
        self.pcfg["auto"] = bool(on)
        if not on:
            for c in list(self.chats.values()):
                c.mode = "read"
                if c.engine and c.engine.alive and not c.busy:
                    try:
                        c.engine.request("set_access", access="read")
                    except GatewayError:
                        pass

    # -- chats
    def chat(self, user: dict, cid) -> Chat:
        with self.lock:
            c = self.chats.get(user["id"])
            if c is None:
                c = self.chats[user["id"]] = Chat(self, cid, user)
            c.chat_id = cid
            return c

    def workspaces(self) -> list[dict]:
        out = [w for w in self.cfg["workspaces"] if Path(w["root"]).is_dir()]
        try:
            from . import workspaces as wsm

            seen = {w["root"] for w in out}
            for e in wsm.list_all():
                p = str(e.get("path") or "")
                if p and p not in seen and not e.get("archived") and Path(p).is_dir():
                    out.append({"name": str(e.get("name") or Path(p).name), "root": p})
        except Exception:  # the registry is a convenience; the Projects rail list still works without it
            pass
        return out

    def recent_sessions(self, n: int = 6) -> list[str]:
        try:
            from . import sessions_mgr

            return [f"{r['title'] or r['id']} ({r['status'] or 'saved'}{', ' + r['workspace'] if r['workspace'] else ''})" for r in sessions_mgr.list_sessions(limit=n)[:n]]
        except Exception:
            return []

    # -- text commands, the same on every channel (no slash: Slack and Teams would swallow it)
    def handle_text(self, user: dict, cid, text: str, files: list | None = None) -> None:
        uid, text = user["id"], (text or "").strip()
        m = re.fullmatch(r"/?pair\s+(\d{6})", text.lower())
        if not self.allowed(uid):
            if m:
                self.try_pair(user, cid, m.group(1))
            return  # a stranger gets nothing else, not even an error
        if not self.limiter.allow(uid):
            if self.warn.allow(uid):
                self.say(cid, "Too many messages. Wait a minute.")
            return
        if not text and not files:
            return
        self.log("in", user["name"], text)
        words = text.lstrip("/").split()
        cmd = words[0].lower() if words else ""
        arg = " ".join(words[1:])
        chat = self.chat(user, cid)
        if cmd in ("help", "start") and len(words) == 1:
            self.say(cid, HELP_TEXT)
        elif cmd == "new" and len(words) == 1:
            chat.new()
        elif cmd == "stop" and len(words) == 1:
            chat.stop()
        elif cmd == "status" and len(words) == 1:
            self.say(cid, self.status_text(chat))
        elif cmd == "chats" and len(words) == 1:
            rows = self.recent_sessions()
            self.say(cid, "Recent sessions:\n" + "\n".join("\u2022 " + r for r in rows) if rows else "No saved sessions yet.")
        elif cmd == "mode" and arg in ("plan", "auto"):
            self.say(cid, chat.set_mode(arg))
        elif cmd == "mode" and len(words) == 1:
            self.say(cid, f"Mode: {'auto' if chat.mode == 'edit' else 'plan'}. Send mode plan or mode auto.")
        elif cmd == "workspace" and arg:
            self.say(cid, self.pick_workspace(chat, arg))
        elif cmd in ("approve", "reject") and re.fullmatch(r"d?\d{1,9}", arg.lower()):
            self.answer_text(chat, cid, cmd == "approve", arg.lower())
        else:
            if files:
                text = (text + "\n\n" if text else "") + "Attached files:\n" + "\n".join("- " + f for f in files)
            chat.submit(text[:g.MAX_TEXT])

    def status_text(self, chat: Chat) -> str:
        me = "working" if chat.busy else ("ready" if chat.engine and chat.engine.alive else "none yet")
        root = chat.root or self.pcfg["root"]
        lines = [f"Session: {me}", f"Mode: {'auto' if chat.mode == 'edit' else 'plan'}", f"Project: {Path(root).name if root else '(not set)'}"]
        active = [(c.user.get("name") or c.user["id"], "working" if c.busy else "ready") for c in self.chats.values() if c.engine and c.engine.alive]
        if active:
            lines.append("Active sessions: " + ", ".join(f"{n} ({s})" for n, s in active))
        ws = [w["name"] for w in self.workspaces()][:12]
        lines.append("Workspaces: " + (", ".join(ws) if ws else "none in the Projects rail"))
        if chat.info.get("backend"):
            lines.append(f"AI: {chat.info.get('backend')} {chat.info.get('model') or ''}".strip())
        return "\n".join(lines)

    def pick_workspace(self, chat: Chat, name: str) -> str:
        want = name.strip().lower()
        pool = self.workspaces()
        hit = next((w for w in pool if w["name"].lower() == want), None) or next((w for w in pool if w["name"].lower().startswith(want)), None)
        if not hit:
            return "No workspace with that name. `status` lists them."
        if chat.busy:
            return "Wait for the current task to finish (or stop it) before changing workspace."
        chat.close()
        chat.root = hit["root"]
        return f"Workspace: {hit['name']}. Your next message starts a new session there."

    def answer_text(self, chat: Chat, cid, yes: bool, ref: str) -> None:
        if ref.startswith("d"):
            if self.desktop_answer(int(ref[1:]), "y" if yes else "n"):
                self.say(cid, ("\u2705 Approved once" if yes else "\u274c Rejected") + f" (computer request {ref}).")
            else:
                self.say(cid, "That request is no longer open.")
        elif not chat.answer(int(ref), "y" if yes else "n"):
            self.say(cid, "That request is no longer open.")

    # -- approvals of sessions running in the desktop app (Away mode)
    def desktop_answer(self, aid: int, choice: str) -> bool:
        return bool(self.on_desktop_answer(aid, choice))

    def notify(self, text: str, desktop_approval: int | None = None) -> int:
        raise NotImplementedError

    def shutdown(self) -> None:
        self.stop_event.set()
        threads = [threading.Thread(target=c.close) for c in list(self.chats.values())]
        for t in threads:
            t.start()
        for t in threads:
            t.join(12)
        self.status("stopped")


# -- Slack ------------------------------------------------------------------------------------
class SlackGateway(RemoteGateway):
    platform = "slack"
    limit = 2800          # one Block Kit section holds 3000 characters
    edit_interval = 2.5   # chat.update is a tier-3 method (about 50 per minute)

    def __init__(self, cfg, ws_factory=None, **kw):
        super().__init__(cfg, **kw)
        self.api = SlackApi(self.pcfg["bot_token"], self.pcfg["app_token"], self.http)
        self.ws_factory = ws_factory or slack_ws
        self.bot_user = ""
        self.seen = deque(maxlen=400)
        self.ws = None
        self.bot_name, self.backoff = "", 0

    def secrets(self):
        return [self.pcfg["bot_token"], self.pcfg["app_token"]]

    # -- output (channel ids are "<channel>|<thread_ts>")
    @staticmethod
    def split_id(chat_id) -> tuple[str, str | None]:
        ch, _, ts = str(chat_id).partition("|")
        return ch, ts or None

    def say(self, chat_id, text, markup=None):
        text = self.clean(text)
        ch, ts = self.split_id(chat_id)
        try:
            mid = self.api.post(ch, text, ts, self.blocks(text, markup))
        except GatewayError as e:
            self.error(e)
            return None
        self.log("out", ch, text)
        return mid

    def edit(self, chat_id, mid, text, markup=None):
        ch, _ = self.split_id(chat_id)
        text = self.clean(text)
        try:
            self.api.update(ch, mid, text, self.blocks(text, markup))
        except SlackError as e:
            if e.code != "ratelimited":
                raise

    @staticmethod
    def blocks(text: str, markup=None) -> list:
        return [{"type": "section", "text": {"type": "mrkdwn", "text": mrkdwn(text)[:2990] or "\u200b"}}] + list(markup or [])

    def approval_ui(self, aid: int, prefix: str = "a"):
        btn = lambda label, v, style=None: {k: val for k, val in {"type": "button", "text": {"type": "plain_text", "text": label}, "action_id": f"jade_{v[-1]}_{aid}", "value": v, "style": style}.items() if val}  # noqa: E731
        return [{"type": "actions", "block_id": f"jade_appr_{prefix}{aid}", "elements": [btn("Approve once", f"{prefix}:{aid}:y", "primary"), btn("Reject", f"{prefix}:{aid}:n", "danger")]}], ""

    # -- events
    def handle_event(self, payload: dict) -> None:
        ev = payload.get("event") if isinstance(payload, dict) else None
        if not isinstance(ev, dict) or ev.get("type") not in ("message", "app_mention"):
            return
        uid, ch, ts = ev.get("user"), ev.get("channel"), ev.get("ts")
        if not all(isinstance(x, str) and x for x in (uid, ch, ts)) or ev.get("bot_id") or uid == self.bot_user:
            return
        if ev.get("subtype") not in (None, "file_share"):
            return
        if ev["type"] == "message" and ev.get("channel_type") != "im":
            return  # channel traffic reaches us only through @mentions (app_mention)
        key = (ch, ts)
        if key in self.seen or (isinstance(payload.get("event_id"), str) and payload["event_id"] in self.seen):
            return
        self.seen.append(key)
        if isinstance(payload.get("event_id"), str):
            self.seen.append(payload["event_id"])
        text = re.sub(r"<@[UW][A-Z0-9]+>", "", ev.get("text") or "").strip()
        text = html.unescape(text)
        cid = f"{ch}|{ev.get('thread_ts') or ts}"
        user = {"id": uid, "name": uid}
        files = [f for f in (ev.get("files") or []) if isinstance(f, dict) and isinstance(f.get("id"), str)][:MAX_FILES]
        if files and self.allowed(uid):
            run = lambda: self.handle_text(user, cid, text, self.fetch_files(files, user, cid))  # noqa: E731
            if self.sync:
                run()
            else:
                threading.Thread(target=run, daemon=True).start()
        else:
            self.handle_text(user, cid, text)

    def fetch_files(self, files: list, user: dict, cid) -> list[str]:
        """Download Slack files into <root>/.jade/attachments (files.info, then url_private with the bot token)."""
        chat = self.chat(user, cid)
        root = Path(chat.root or self.pcfg["root"] or "")
        if not root.is_dir():
            return []
        dest = root / ".jade" / "attachments"
        out = []
        for f in files:
            try:
                info = self.api.file_info(f["id"])
                name = re.sub(r"[^\w.-]", "_", os.path.basename(str(info.get("name") or f["id"])))[:80] or f["id"]
                if Path(name).suffix.lower() in BLOCKED_EXT:
                    self.say(cid, f"I did not save {name}: that file type is not accepted.")
                    continue
                if int(info.get("size") or 0) > MAX_FILE_BYTES:
                    self.say(cid, f"I did not save {name}: it is larger than {MAX_FILE_BYTES // (1024 * 1024)} MB.")
                    continue
                data = self.api.download(str(info.get("url_private_download") or info.get("url_private") or ""))
                dest.mkdir(parents=True, exist_ok=True)
                target = dest / f"slack-{name}"
                target.write_bytes(data)
                out.append(os.path.relpath(target, root).replace("\\", "/"))
            except (GatewayError, OSError, ValueError) as e:
                self.say(cid, "Could not read an attached file: " + self.clean(e)[:120])
        return out

    def handle_interactive(self, payload: dict) -> None:
        if not isinstance(payload, dict) or payload.get("type") != "block_actions":
            return
        uid = (payload.get("user") or {}).get("id")
        if not self.allowed(uid):
            return
        for act in payload.get("actions") or []:
            m = re.fullmatch(r"([ad]):(\d{1,9}):([yn])", str(act.get("value", "")))
            if not m:
                continue
            kind, aid, choice = m.group(1), int(m.group(2)), m.group(3)
            ch = (payload.get("container") or {}).get("channel_id") or (payload.get("channel") or {}).get("id") or ""
            ts = (payload.get("container") or {}).get("message_ts") or (payload.get("message") or {}).get("ts") or ""
            if kind == "a":
                chat = self.chats.get(uid)
                ok = bool(chat and chat.answer(aid, choice))  # edits the message itself
            else:
                ok = self.desktop_answer(aid, choice)
                if ok and ch and ts:
                    try:
                        self.api.update(ch, ts, "Approved once." if choice == "y" else "Rejected.", self.blocks("\u2705 Approved once" if choice == "y" else "\u274c Rejected"))
                    except GatewayError:
                        pass
            if not ok and ch and ts:
                try:
                    self.api.update(ch, ts, "That request is no longer open.", self.blocks("That request is no longer open."))
                except GatewayError:
                    pass

    def handle_envelope(self, env: dict) -> str:
        """Acknowledge first (Slack resends an unacknowledged envelope), then process. Returns the envelope type."""
        t = env.get("type")
        if env.get("envelope_id"):
            self.ws.send_text(json.dumps({"envelope_id": env["envelope_id"]}))
        if t == "events_api":
            self.handle_event(env.get("payload") or {})
        elif t == "interactive":
            self.handle_interactive(env.get("payload") or {})
        return str(t)

    def session(self, ws) -> None:
        self.ws = ws
        try:
            while not self.stop_event.is_set():
                raw = ws.recv_message()
                if raw is None:
                    continue
                try:
                    env = json.loads(raw)
                except ValueError:
                    continue
                if not isinstance(env, dict):
                    continue
                t = self.handle_envelope(env)
                if t == "hello":
                    self.status("running", bot=self.bot_name)
                    self.backoff = 0
                elif t == "disconnect":
                    return
        finally:
            ws.close()
            self.ws = None

    def run(self, stop: threading.Event | None = None) -> None:
        if stop is not None:
            self.stop_event = stop
        self.backoff = 0
        try:
            me = self.api.auth_test()
        except SlackError as e:
            self.status("error", "Slack rejected the bot token." if e.code in FATAL_SLACK else str(e))
            return
        except GatewayError as e:
            self.status("error", self.clean(e)[:160])
            return
        self.bot_user, self.bot_name = str(me.get("user_id") or ""), str(me.get("user") or "")
        while not self.stop_event.is_set():
            try:
                url = self.api.open_connection()
                self.session(self.ws_factory(url))
                if not self.stop_event.is_set():
                    self.stop_event.wait(1)  # Slack asked us to reconnect (it does so every few hours)
            except SlackError as e:
                if e.code in FATAL_SLACK:
                    self.status("error", "Slack rejected the app-level token or its scopes.")
                    return
                self._retry(e)
            except (GatewayError, OSError, ssl.SSLError) as e:
                self._retry(e)

    def _retry(self, e) -> None:
        self.backoff = getattr(self, "backoff", 0) + 1
        self.error(e)
        self.stop_event.wait(min(60, 2 ** min(self.backoff, 6)) + secrets.randbelow(1000) / 1000)

    def notify(self, text: str, desktop_approval: int | None = None) -> int:
        """A message (with Approve/Reject buttons for a desktop approval) to every paired person's DM."""
        n = 0
        for a in list(self.pcfg["allow"]):
            try:
                ch = self.api.open_dm(a["id"])
                body = self.clean(text)
                blocks = self.blocks(body, self.approval_ui(desktop_approval, "d")[0] if desktop_approval is not None else None)
                self.api.post(ch, body, None, blocks)
                n += 1
            except GatewayError as e:
                self.error(e)
        return n


# -- Microsoft Teams (Graph) ------------------------------------------------------------------
class GraphError(GatewayError):
    def __init__(self, status, code):
        super().__init__(f"Microsoft Graph {status}: {code}")
        self.status, self.code = status, code


TEAMS_SCOPES = "Chat.ReadWrite ChatMessage.Send User.Read offline_access"
TEAMS_MARK = "\U0001F916 Jade: "   # every message Jade posts starts with this, so it never answers itself
SELF_CHAT = "48:notes"
TENANT_RE = re.compile(r"organizations|common|consumers|[0-9a-fA-F-]{36}|(?:[\w-]+\.)+[A-Za-z]{2,}")
CLIENT_RE = re.compile(r"[0-9a-fA-F-]{36}")
CHAT_RE = re.compile(r"[\w:.@%=+-]{1,200}")


class Graph:
    LOGIN = "https://login.microsoftonline.com/{}/oauth2/v2.0/"
    API = "https://graph.microsoft.com/v1.0"

    def __init__(self, tenant: str, client_id: str, refresh_token: str = "", http=None, clock=time.time):
        if not TENANT_RE.fullmatch(tenant or "") or not CLIENT_RE.fullmatch(client_id or ""):
            raise GatewayError("the Teams tenant or client id looks wrong (the client id is the app's Application (client) ID, a GUID)")
        self.tenant, self.client_id, self.refresh_token, self.http, self.clock = tenant, client_id, refresh_token, http or Http(), clock
        self.access, self.expires = "", 0.0
        self.on_tokens = lambda refresh: None

    def scrub(self, s) -> str:
        s = str(s)
        for t in (self.refresh_token, self.access):
            if t:
                s = s.replace(t, "[REDACTED]")
        return redact(SECRET_RE.sub("[REDACTED]", s))

    def _form(self, endpoint: str, fields: dict) -> tuple[int, dict]:
        try:
            status, raw = self.http.request("POST", self.LOGIN.format(self.tenant) + endpoint, urlencode(fields).encode(),
                                            {"Content-Type": "application/x-www-form-urlencoded"}, 30)
        except GatewayError as e:
            raise GatewayError(self.scrub(e)) from None
        try:
            data = json.loads(raw.decode("utf-8", "replace"))
        except ValueError:
            data = {}
        return status, data if isinstance(data, dict) else {}

    def device_code(self) -> dict:
        st, d = self._form("devicecode", {"client_id": self.client_id, "scope": TEAMS_SCOPES})
        if st != 200 or not d.get("device_code"):
            raise GatewayError("Microsoft refused the sign-in: " + self.scrub(d.get("error_description") or d.get("error") or f"HTTP {st}")[:200].split("\r")[0])
        return d

    def _store(self, d: dict) -> None:
        self.access = str(d.get("access_token") or "")
        self.expires = self.clock() + int(d.get("expires_in") or 3600)
        if d.get("refresh_token"):
            self.refresh_token = str(d["refresh_token"])
            self.on_tokens(self.refresh_token)

    def poll_device(self, dev: dict, stop: threading.Event | None = None, sleep=None) -> None:
        """Wait until the user has signed in on the verification page. Raises GatewayError when it is declined or expires."""
        interval = max(1, int(dev.get("interval") or 5))
        end = self.clock() + int(dev.get("expires_in") or 900)
        wait = sleep or (lambda s: (stop or threading.Event()).wait(s))
        while self.clock() < end:
            if stop is not None and stop.is_set():
                raise GatewayError("sign-in cancelled")
            st, d = self._form("token", {"grant_type": "urn:ietf:params:oauth:grant-type:device_code", "client_id": self.client_id, "device_code": dev["device_code"]})
            if st == 200 and d.get("access_token"):
                self._store(d)
                return
            err = d.get("error")
            if err == "authorization_pending":
                pass
            elif err == "slow_down":
                interval += 5
            else:
                raise GatewayError("sign-in failed: " + self.scrub(d.get("error_description") or err or f"HTTP {st}")[:200].split("\r")[0])
            wait(interval)
        raise GatewayError("the sign-in code expired; start the sign-in again")

    def refresh(self) -> None:
        if not self.refresh_token:
            raise GatewayError("Teams is not signed in")
        st, d = self._form("token", {"grant_type": "refresh_token", "client_id": self.client_id, "refresh_token": self.refresh_token, "scope": TEAMS_SCOPES})
        if st != 200 or not d.get("access_token"):
            raise GraphError(st, self.scrub(d.get("error") or "refresh failed")[:60])
        self._store(d)

    def token(self) -> str:
        if not self.access or self.clock() > self.expires - 120:
            self.refresh()
        return self.access

    def request(self, method: str, path: str, body=None, retry: bool = True) -> dict:
        url = self.API + path
        data = json.dumps(body).encode("utf-8") if body is not None else None
        tok = self.token()
        try:
            st, raw = self.http.request(method, url, data, {"Authorization": "Bearer " + tok, "Content-Type": "application/json"}, 30)
        except GatewayError as e:
            raise GatewayError(self.scrub(e)) from None
        if st == 401 and retry:
            self.access = ""
            return self.request(method, path, body, retry=False)
        try:
            d = json.loads(raw.decode("utf-8", "replace")) if raw else {}
        except ValueError:
            d = {}
        if st >= 300:
            err = d.get("error") if isinstance(d, dict) else None
            raise GraphError(st, self.scrub((err or {}).get("code") if isinstance(err, dict) else "request failed")[:60])
        return d if isinstance(d, dict) else {}

    # -- Graph calls
    def me(self) -> dict:
        return self.request("GET", "/me?$select=id,displayName,userPrincipalName")

    def chats(self) -> list[dict]:
        me = self.me().get("id")
        out = [{"id": SELF_CHAT, "label": "Notes (chat with yourself)", "type": "self"}]
        for c in self.request("GET", "/me/chats?$top=50&$expand=members").get("value", []):
            names = [m.get("displayName") for m in c.get("members", []) if m.get("userId") != me and m.get("displayName")]
            label = c.get("topic") or ", ".join(names) or "Chat"
            out.append({"id": str(c.get("id")), "label": str(label)[:80], "type": str(c.get("chatType") or "")})
        return out

    def messages(self, chat_id: str, top: int = 20) -> list[dict]:
        return self.request("GET", f"/chats/{quote(chat_id, safe=':')}/messages?$top={top}&$orderby=createdDateTime%20desc").get("value", [])

    def post(self, chat_id: str, html_body: str) -> str:
        r = self.request("POST", f"/chats/{quote(chat_id, safe=':')}/messages", {"body": {"contentType": "html", "content": html_body}})
        return str(r.get("id") or "")


def teams_html(text: str) -> str:
    return html.escape(TEAMS_MARK + text, quote=False).replace("\n", "<br>")


def teams_plain(content: str) -> str:
    s = re.sub(r"(?i)<br\s*/?>|</p>|</div>", "\n", content or "")
    return html.unescape(re.sub(r"<[^>]+>", "", s)).replace("\xa0", " ").strip()


class TeamsGateway(RemoteGateway):
    platform = "teams"
    limit = 3500
    stream = False       # Graph cannot edit a message with the scopes we ask for: the answer is posted whole, once
    poll_seconds = 7.0

    def __init__(self, cfg, **kw):
        super().__init__(cfg, **kw)
        self.graph = Graph(self.pcfg["tenant"], self.pcfg["client_id"], self.pcfg["refresh_token"], self.http)
        self.graph.on_tokens = lambda r: self.emit({"event": "teams_tokens", "refresh_token": r})
        self.sent: deque = deque(maxlen=300)
        self.seen: deque = deque(maxlen=300)
        self.last, self.primed = "", False
        self.me_id = self.pcfg["me_id"]
        self.delay = self.poll_seconds

    def secrets(self):
        return [self.graph.refresh_token, self.graph.access, self.pcfg["refresh_token"]]

    def allowed(self, uid) -> bool:
        return uid == self.me_id or super().allowed(uid)  # the signed-in owner is always allowed; others must pair

    def approval_ui(self, aid: int):
        return None, f"\nReply \"approve {aid}\" or \"reject {aid}\"."

    def say(self, chat_id, text, markup=None):
        text = self.clean(text)
        mid = ""
        try:
            for part in split_text(text, self.limit):
                mid = self.graph.post(self.pcfg["chat_id"], teams_html(part))
                self.sent.append(mid)
        except GatewayError as e:
            self.error(e)
            return None
        self.log("out", self.pcfg["chat_id"], text)
        return mid or None

    def edit(self, chat_id, mid, text, markup=None):
        self.say(chat_id, text)  # no edits: a short follow-up message instead

    def handle_message(self, m: dict) -> None:
        mid = str(m.get("id") or "")
        if not mid or mid in self.seen or mid in self.sent or m.get("deletedDateTime") or m.get("messageType") != "message":
            return
        self.seen.append(mid)
        body = m.get("body") or {}
        text = teams_plain(body.get("content", "")) if body.get("contentType") == "html" else str(body.get("content") or "").strip()
        if not text or text.startswith(TEAMS_MARK.strip()):
            return  # Jade's own message (it is posted as the user, so it is marked)
        frm = (m.get("from") or {}).get("user") or {}
        uid = frm.get("id")
        if not isinstance(uid, str) or not uid:
            return
        self.handle_text({"id": uid, "name": str(frm.get("displayName") or uid)[:64]}, self.pcfg["chat_id"], text)

    def poll_once(self) -> int:
        msgs = self.graph.messages(self.pcfg["chat_id"])
        fresh = sorted((m for m in msgs if str(m.get("createdDateTime") or "") > self.last), key=lambda m: m.get("createdDateTime") or "")
        if msgs:
            self.last = max([self.last] + [str(m.get("createdDateTime") or "") for m in msgs])
        if not self.primed:
            self.primed = True
            self.last = self.last or time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(self.wall()))
            return 0  # whatever was said before Jade connected is history, not a command
        for m in fresh:
            self.handle_message(m)
        return len(fresh)

    def run(self, stop: threading.Event | None = None) -> None:
        if stop is not None:
            self.stop_event = stop
        if not (self.pcfg["chat_id"] and self.graph.refresh_token):
            self.status("error", "Sign in to Microsoft and pick a chat first.")
            return
        try:
            self.me_id = self.me_id or str(self.graph.me().get("id") or "")
        except GraphError as e:
            self.status("error", "Microsoft rejected the sign-in. Sign in again." if e.status in (400, 401) else str(e))
            return
        except GatewayError as e:
            self.status("error", self.clean(e)[:160])
            return
        self.status("running", bot="Teams chat")
        failures = 0
        while not self.stop_event.is_set():
            try:
                self.poll_once()
                failures, self.delay = 0, self.poll_seconds
            except GraphError as e:
                failures += 1
                if e.status in (400, 401) and e.code in ("invalid_grant", "refresh failed", "invalid_request"):
                    self.status("error", "Microsoft rejected the saved sign-in. Sign in again.")
                    return
                self.error(e)
                self.delay = min(120.0, self.poll_seconds * 2 ** min(failures, 4))  # 429 and 5xx: back off
            except GatewayError as e:
                failures += 1
                self.error(e)
                self.delay = min(120.0, self.poll_seconds * 2 ** min(failures, 4))
            self.stop_event.wait(self.delay)

    def notify(self, text: str, desktop_approval: int | None = None) -> int:
        if desktop_approval is not None:
            text += f"\nReply \"approve d{desktop_approval}\" or \"reject d{desktop_approval}\"."
        return 1 if self.say(self.pcfg["chat_id"], text) else 0


# -- one-shot delivery (schedules, bots, "Send test") -------------------------------------------
def deliver_app(cfg: dict, target: str, title: str, text: str, http) -> dict | None:
    """Post through the Slack app (DM to each paired person) or the Teams chat when it is set up; None means "use the webhook"."""
    body = (f"*{title}*\n" if title and target == "slack" else (title + "\n" if title else "")) + text
    if target == "slack":
        s = cfg["slack"]
        if not (s["bot_token"] and s["allow"]):
            return None
        api, n = SlackApi(s["bot_token"], "", http), 0
        for a in s["allow"]:
            ch = api.open_dm(a["id"])
            api.post(ch, mrkdwn(body)[:2900], None, None)
            n += 1
        return {"ok": True, "sent": n, "error": ""}
    t = cfg["teams"]
    if not (t["refresh_token"] and t["chat_id"] and t["client_id"]):
        return None
    gr, box = Graph(t["tenant"], t["client_id"], t["refresh_token"], http), {}
    gr.on_tokens = lambda r: box.update(refresh_token=r)
    for part in split_text(body, 3500):
        gr.post(t["chat_id"], teams_html(part))
    return {"ok": True, "sent": 1, "error": "", **box}


# -- the process hub: every enabled channel in one gateway process --------------------------------
class Hub:
    """Runs Telegram, Slack and Teams side by side. Each one is optional: it starts when its settings are complete."""

    def __init__(self, raw: dict, emit, on_allow_change=None, on_tokens=None, http=None, **kw):
        self.ws_factory = kw.pop("ws_factory", None)
        self.raw, self.emit, self.http, self.kw = raw if isinstance(raw, dict) else {}, emit, http, kw
        self.on_allow_change = on_allow_change or (lambda platform, allow: None)
        self.on_tokens = on_tokens or (lambda refresh: None)
        self.channels: dict[str, object] = {}
        self.threads: dict[str, threading.Thread] = {}
        self.stops: dict[str, threading.Event] = {}
        self.login_stop: threading.Event | None = None
        self.lock = threading.RLock()

    def _emit(self, ev: dict) -> None:
        if ev.get("event") == "teams_tokens":
            self.on_tokens(ev["refresh_token"])
        self.emit(ev)

    def build(self, platform: str):
        cfg = g.normalize_config(self.raw)
        common = dict(emit=self._emit, http=self.http, **self.kw)
        if platform == "telegram":
            return g.Gateway(self.raw, emit=self._emit, http=self.http, on_allow_change=lambda a: self.on_allow_change("telegram", a), **self.kw)
        if platform == "slack":
            if not (cfg["slack"]["bot_token"] and cfg["slack"]["app_token"]):
                raise GatewayError("add the Slack bot token and app-level token first")
            return SlackGateway(self.raw, ws_factory=self.ws_factory, on_allow_change=self.on_allow_change, on_desktop_answer=self.desktop_answer, **common)
        if platform == "teams":
            if not (cfg["teams"]["client_id"] and cfg["teams"]["refresh_token"] and cfg["teams"]["chat_id"]):
                raise GatewayError("sign in to Microsoft and pick a chat first")
            return TeamsGateway(self.raw, on_allow_change=self.on_allow_change, on_desktop_answer=self.desktop_answer, **common)
        raise GatewayError("unknown channel")

    def desktop_answer(self, aid: int, choice: str) -> bool:
        self.emit({"event": "desktop_approval", "approval_id": aid, "answer": choice})
        return True

    def start(self, platform: str) -> bool:
        with self.lock:
            self.stop(platform)
            try:
                ch = self.build(platform)
            except GatewayError as e:
                self.emit({"event": "gateway_status", "platform": platform, "state": "error", "detail": str(e)[:200]})
                return False
            ev = threading.Event()
            self.channels[platform], self.stops[platform] = ch, ev
            t = threading.Thread(target=ch.run, args=(ev,), daemon=True)
            self.threads[platform] = t
            t.start()
            return True

    def start_all(self) -> None:
        cfg = g.normalize_config(self.raw)
        if cfg["telegram"]["token"]:
            self.start("telegram")
        if cfg["slack"]["bot_token"] and cfg["slack"]["app_token"]:
            self.start("slack")
        if cfg["teams"]["refresh_token"] and cfg["teams"]["chat_id"]:
            self.start("teams")

    def stop(self, platform: str) -> None:
        with self.lock:
            ch, ev, t = self.channels.pop(platform, None), self.stops.pop(platform, None), self.threads.pop(platform, None)
        if ev:
            ev.set()
        if ch:
            ch.shutdown()
        if t and t is not threading.current_thread():
            t.join(2)

    def running(self) -> bool:
        return any(t.is_alive() for t in self.threads.values())

    def shutdown(self) -> None:
        if self.login_stop:
            self.login_stop.set()
        for p in list(self.channels):
            self.stop(p)

    # -- Teams sign-in (device code) and chat list
    def teams_login(self) -> None:
        cfg = g.normalize_config(self.raw)["teams"]
        stop = self.login_stop = threading.Event()

        def work():
            try:
                gr = Graph(cfg["tenant"], cfg["client_id"], "", self.http)
                gr.on_tokens = lambda r: self._emit({"event": "teams_tokens", "refresh_token": r})
                dev = gr.device_code()
                self.emit({"event": "teams_login", "state": "code", "user_code": str(dev.get("user_code", ""))[:20],
                           "verification_uri": str(dev.get("verification_uri") or "https://microsoft.com/devicelogin")[:200],
                           "expires_in": int(dev.get("expires_in") or 900)})
                gr.poll_device(dev, stop)
                me = gr.me()
                self.emit({"event": "teams_me", "me_id": str(me.get("id") or ""), "name": str(me.get("displayName") or "")[:80]})
                self.emit({"event": "teams_login", "state": "done", "name": str(me.get("displayName") or "")[:80]})
            except GatewayError as e:
                self.emit({"event": "teams_login", "state": "error", "detail": redact(str(e))[:200]})

        threading.Thread(target=work, daemon=True).start()

    def teams_chats(self) -> None:
        def work():
            cfg = g.normalize_config(self.raw)["teams"]
            try:
                gr = Graph(cfg["tenant"], cfg["client_id"], cfg["refresh_token"], self.http)
                gr.on_tokens = lambda r: self._emit({"event": "teams_tokens", "refresh_token": r})
                self.emit({"event": "teams_chats", "chats": gr.chats()})
            except GatewayError as e:
                self.emit({"event": "teams_chats", "chats": [], "error": redact(str(e))[:200]})

        threading.Thread(target=work, daemon=True).start()

    # -- commands from Jade Desktop
    def command(self, c: dict) -> None:
        t, p = c.get("type"), c.get("platform") or "telegram"
        if isinstance(c.get("config"), dict):
            self.raw = c["config"]  # the desktop sends the whole current config with any command that depends on it
        if t == "channel_start":
            self.start(p)
        elif t == "channel_stop":
            self.stop(p)
            self.emit({"event": "gateway_status", "platform": p, "state": "stopped"})
        elif t in ("pair_confirm", "pair_reject", "unpair", "set_auto", "pair_start", "notify"):
            self._route(t, p, c)
        elif t == "teams_login":
            self.teams_login()
        elif t == "teams_chats":
            self.teams_chats()

    def _route(self, t: str, p: str, c: dict) -> None:
        with self.lock:
            chans = dict(self.channels)
        if t == "set_auto":
            for ch in chans.values():
                ch.set_auto(c.get("auto") is True)
        elif t == "pair_confirm":
            any(ch.pair_confirm(str(c.get("code", ""))) for ch in chans.values() if hasattr(ch, "pair_confirm"))
        elif t == "pair_reject":
            any(ch.pair_reject(str(c.get("code", ""))) for ch in chans.values() if hasattr(ch, "pair_reject"))
        elif t == "unpair" and c.get("user_id") is not None and p in chans:
            chans[p].unpair(c["user_id"])
        elif t == "pair_start" and p in chans and p != "telegram":
            chans[p].new_pair_code()
        elif t == "notify":
            aid = c.get("approval_id") if isinstance(c.get("approval_id"), int) else None
            for name in c.get("targets") or []:
                if name in chans and name != "telegram":
                    chans[name].notify(str(c.get("text", ""))[:3000], aid)
