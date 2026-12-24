"""Slack (Socket Mode) and Teams (Microsoft Graph) gateway tests. Sockets, HTTP and engines are all fakes; nothing touches a network."""
import base64
import hashlib
import json
import struct
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from urllib.parse import parse_qsl

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))

from jade_cli import gateway as gw, gateway_cmd, gateway_remote as gr  # noqa: E402

BOT = "xoxb-" "1234567890-abcdefghijklmnop"
APP = "xapp-" "1-A0123456789-1234567890-abcdef0123"
CLIENT = "11111111-2222-3333-4444-555555555555"
RT = "refresh-token-abcdefghijklmnopqrstuvwxyz"


# -- WebSocket ----------------------------------------------------------------------------------
def server_frame(op, payload=b"", fin=True):
    n = len(payload)
    head = bytes([(0x80 if fin else 0) | op])
    head += bytes([n]) if n < 126 else (bytes([126]) + struct.pack(">H", n) if n < 65536 else bytes([127]) + struct.pack(">Q", n))
    return head + payload


def client_frames(data: bytes):
    """Parse what the client sent: [(opcode, payload, masked)]."""
    out, i = [], 0
    while i < len(data):
        op, b1 = data[i] & 0x0F, data[i + 1]
        ln, i = b1 & 0x7F, i + 2
        if ln == 126:
            ln, i = struct.unpack(">H", data[i:i + 2])[0], i + 2
        elif ln == 127:
            ln, i = struct.unpack(">Q", data[i:i + 8])[0], i + 8
        masked = bool(b1 & 0x80)
        key = data[i:i + 4] if masked else b""
        i += 4 if masked else 0
        body = data[i:i + ln]
        i += ln
        out.append((op, bytes(b ^ key[j & 3] for j, b in enumerate(body)) if masked else body, masked))
    return out


class FakeSock:
    """Plays the server: `script` is a list of byte chunks returned by recv (an Exception instance is raised instead)."""

    def __init__(self, script=(), chunk=None):
        self.script, self.sent, self.closed, self.chunk = list(script), bytearray(), False, chunk

    def sendall(self, b):
        self.sent += b

    def recv(self, n):
        if not self.script:
            return b""
        item = self.script.pop(0)
        if isinstance(item, Exception):
            raise item
        if self.chunk and len(item) > self.chunk:
            self.script.insert(0, item[self.chunk:])
            item = item[:self.chunk]
        return item

    def close(self):
        self.closed = True


def accept_for(sock: FakeSock) -> bytes:
    key = next(l for l in bytes(sock.sent).decode().split("\r\n") if l.lower().startswith("sec-websocket-key")).split(":")[1].strip()
    return base64.b64encode(hashlib.sha1((key + gr.WS_GUID).encode()).digest())


def make_ws(frames: list[bytes], **kw) -> tuple:
    """A handshaken WebSocket whose server then sends `frames`."""
    sock = FakeSock()
    ws = gr.WebSocket(sock, "wss-primary.slack.com", "/link/?ticket=t", rand=lambda n: bytes(range(1, n + 1)), **kw)
    sock.script = [b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "
                   + accept_for_pending(sock, ws) + b"\r\n\r\n"] + frames
    ws.handshake()
    return ws, sock


def accept_for_pending(sock, ws):
    key = base64.b64encode(ws.rand(16))
    return base64.b64encode(hashlib.sha1(key + gr.WS_GUID.encode()).digest())


class WebSocketTests(unittest.TestCase):
    def test_handshake_sends_upgrade_and_checks_accept(self):
        ws, sock = make_ws([])
        req = bytes(sock.sent).decode()
        self.assertTrue(req.startswith("GET /link/?ticket=t HTTP/1.1\r\nHost: wss-primary.slack.com\r\n"))
        self.assertIn("Upgrade: websocket", req)
        self.assertIn("Sec-WebSocket-Version: 13", req)
        bad = FakeSock([b"HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: AAAA\r\n\r\n"])
        with self.assertRaisesRegex(gw.GatewayError, "did not prove"):
            gr.WebSocket(bad, "h").handshake()
        with self.assertRaisesRegex(gw.GatewayError, "refused"):
            gr.WebSocket(FakeSock([b"HTTP/1.1 403 Forbidden\r\n\r\n"]), "h").handshake()

    def test_client_frames_are_masked(self):
        ws, sock = make_ws([])
        sock.sent.clear()
        ws.send_text("hello \u00e9")
        ws.send_text("x" * 300)   # 16 bit length
        ws.send_text("y" * 70000)  # 64 bit length
        frames = client_frames(bytes(sock.sent))
        self.assertEqual([f[0] for f in frames], [1, 1, 1])
        self.assertTrue(all(f[2] for f in frames), "every client frame must be masked")
        self.assertEqual(frames[0][1].decode(), "hello \u00e9")
        self.assertEqual(len(frames[1][1]), 300)
        self.assertEqual(len(frames[2][1]), 70000)
        self.assertEqual(bytes(sock.sent)[2:6], bytes([1, 2, 3, 4]))  # the masking key is the one from `rand`, sent in the clear

    def test_receive_text_ping_fragments_and_close(self):
        frames = [server_frame(0x1, b"one"), server_frame(0x9, b"pp"), server_frame(0x1, b"he", fin=False), server_frame(0x0, b"llo"),
                  server_frame(0x1, b"x" * 70000), server_frame(0x8, struct.pack(">H", 1000))]
        ws, sock = make_ws([b"".join(frames)], idle=1)
        sock.sent.clear()
        self.assertEqual(ws.recv_message(), "one")
        self.assertEqual(ws.recv_message(), "hello")
        self.assertEqual(ws.recv_message(), "x" * 70000)
        with self.assertRaises(gr.WsClosed):
            ws.recv_message()
        sent = client_frames(bytes(sock.sent))
        self.assertEqual(sent[0][:2], (0xA, b"pp"))      # the ping got its pong with the same payload
        self.assertEqual(sent[-1][0], 0x8)               # and the close frame was echoed

    def test_byte_by_byte_delivery(self):
        sock = FakeSock(chunk=1)
        ws = gr.WebSocket(sock, "h")
        sock.script = [server_frame(0x1, b"slow") + server_frame(0x1, b"y" * 200)]
        self.assertEqual(ws.recv_message(), "slow")
        self.assertEqual(ws.recv_message(), "y" * 200)

    def test_idle_pings_then_goes_stale(self):
        now = [0.0]
        sock = FakeSock([TimeoutError(), TimeoutError()])
        ws = gr.WebSocket(sock, "h", idle=1, stale=50, clock=lambda: now[0])
        self.assertIsNone(ws.recv_message())
        self.assertEqual(client_frames(bytes(sock.sent))[0][0], 0x9)
        now[0] = 100
        with self.assertRaisesRegex(gr.WsClosed, "silent"):
            ws.recv_message()

    def test_rejects_masked_server_frames_and_non_wss(self):
        sock = FakeSock([bytes([0x81, 0x80 | 1]) + b"abcd" + b"x"])
        with self.assertRaisesRegex(gw.GatewayError, "masked"):
            gr.WebSocket(sock, "h").recv_message()
        with self.assertRaises(gw.GatewayError):
            gr.WebSocket.connect("ws://example.test/")
        with self.assertRaises(gw.GatewayError):
            gr.slack_ws("wss://evil.test/x")


# -- fakes for Slack / Graph --------------------------------------------------------------------
class FakeEngine:
    def __init__(self, on_event, cwd):
        self.on_event, self.cwd, self.reqs, self.alive, self.n = on_event, cwd, [], True, 0

    def start(self):
        pass

    def request(self, type_, **kw):
        self.n += 1
        self.reqs.append((type_, kw, self.n))
        return self.n

    def stop(self, wait=0):
        self.alive = False

    def sent(self, type_):
        return [r for r in self.reqs if r[0] == type_]


class FakeSlackHttp:
    def __init__(self):
        self.calls, self.errors, self.files = [], {}, {}
        self.ts = 1000

    def request(self, method, url, data=None, headers=None, timeout=30):
        self.calls.append((method, url, data, headers or {}))
        if url.startswith("https://files.slack.com/"):
            return 200, self.files.get(url, b"PNGDATA")
        name = url.rsplit("/", 1)[1]
        if name in self.errors:
            return 200, json.dumps({"ok": False, "error": self.errors[name]}).encode()
        body = {}
        if data:
            try:
                body = json.loads(data.decode())
            except ValueError:
                body = dict(x.split("=") for x in data.decode().split("&") if "=" in x)
        res = {"ok": True}
        if name == "chat.postMessage":
            self.ts += 1
            res["ts"] = f"{self.ts}.0"
        elif name == "apps.connections.open":
            res["url"] = "wss://wss-primary.slack.com/link/?ticket=abc"
        elif name == "auth.test":
            res.update(user_id="UBOT", user="jade")
        elif name == "conversations.open":
            res["channel"] = {"id": "D" + body["users"]}
        elif name == "files.info":
            res["file"] = {"name": "shot.png", "size": 7, "url_private": "https://files.slack.com/files-pri/T-F1/shot.png"}
        return 200, json.dumps(res).encode()

    def api(self, name):
        out = []
        for m, url, data, h in self.calls:
            if url.endswith("/" + name):
                try:
                    out.append(json.loads(data.decode()))
                except ValueError:
                    out.append(data.decode())
        return out


class FakeWs:
    def __init__(self, messages=()):
        self.inbox, self.sent, self.closed = list(messages), [], False

    def recv_message(self):
        if self.inbox:
            m = self.inbox.pop(0)
            if isinstance(m, Exception):
                raise m
            return m if isinstance(m, str) else json.dumps(m)
        raise gr.WsClosed("end of script")

    def send_text(self, t):
        self.sent.append(json.loads(t))

    def close(self):
        self.closed = True


def dm(text, user="U1", ts="171.1", **kw):
    return {"envelope_id": "E" + ts, "type": "events_api", "payload": {"event_id": "Ev" + ts, "event": {
        "type": "message", "channel_type": "im", "user": user, "channel": "D1", "ts": ts, "text": text, **kw}}}


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)
        self.events, self.engines, self.allow_saved, self.answers = [], [], [], []

    def factory(self, on_event, cwd):
        e = FakeEngine(on_event, cwd)
        self.engines.append(e)
        return e

    def kinds(self, name):
        return [e for e in self.events if e.get("event") == name]


class SlackTests(Base):
    def make(self, allow=("U1",), auto=False, workspaces=(), **extra):
        self.http = FakeSlackHttp()
        cfg = {"slack": {"bot_token": BOT, "app_token": APP, "allow": [{"id": a, "name": a} for a in allow]},
               "telegram": {"root": str(self.root), "auto": auto}, "workspaces": list(workspaces), **extra}
        gate = gr.SlackGateway(cfg, emit=self.events.append, http=self.http, engine_factory=self.factory,
                               on_allow_change=lambda p, a: self.allow_saved.append((p, a)), on_desktop_answer=lambda a, c: self.answers.append((a, c)) or True)
        gate.ws, gate.bot_user, gate.sync = FakeWs(), "UBOT", True
        return gate

    def send(self, gate, env):
        gate.handle_envelope(env)

    def posts(self):
        return self.http.api("chat.postMessage")

    # -- envelope ack
    def test_every_envelope_is_acknowledged_before_it_is_handled(self):
        gate = self.make()
        for env in (dm("hi"), {"envelope_id": "EI", "type": "interactive", "payload": {}}, {"envelope_id": "ES", "type": "slash_commands", "payload": {}},
                    {"type": "hello"}):
            self.send(gate, env)
        self.assertEqual([m for m in gate.ws.sent], [{"envelope_id": "E171.1"}, {"envelope_id": "EI"}, {"envelope_id": "ES"}])
        self.assertEqual(len(self.engines), 1)  # the DM started a session

    # -- pairing: the owner shows a code on the computer, the person sends `pair <code>`
    def test_stranger_gets_nothing_until_a_valid_pair_code(self):
        gate = self.make(allow=())
        self.send(gate, dm("hello there", user="U9", ts="1.1"))
        self.send(gate, dm("status", user="U9", ts="1.2"))
        self.assertEqual(self.posts(), [])
        self.assertEqual(self.engines, [])
        self.send(gate, dm("pair 000000", user="U9", ts="1.3"))
        self.assertIn("not valid", self.posts()[-1]["text"])
        code = gate.new_pair_code()
        self.assertEqual(self.kinds("pair_code")[0]["code"], code)
        self.send(gate, dm("pair " + code, user="U9", ts="1.4"))
        self.assertIn("Paired", self.posts()[-1]["text"])
        self.assertEqual(self.allow_saved[-1], ("slack", [{"id": "U9", "name": "U9"}]))
        self.assertEqual(self.kinds("allow_changed")[-1]["platform"], "slack")
        self.send(gate, dm("pair " + code, user="U8", ts="1.5"))  # a code works once
        self.assertEqual(gate.pcfg["allow"], [{"id": "U9", "name": "U9"}])

    def test_pair_code_expires_and_guessing_is_rate_limited(self):
        gate = self.make(allow=())
        now = [1000.0]
        gate.wall = lambda: now[0]
        code = gate.new_pair_code()
        now[0] += gr.PAIR_CODE_TTL + 1
        self.send(gate, dm("pair " + code, user="U9", ts="2.1"))
        self.assertEqual(gate.pcfg["allow"], [])
        for i in range(10):
            self.send(gate, dm("pair 123456", user="U9", ts=f"3.{i}"))
        self.assertLessEqual(len(self.posts()), 6)  # five tries per five minutes, then silence

    # -- a normal chat
    def test_dm_streams_one_message_with_throttled_updates_and_a_done_card(self):
        gate = self.make()
        self.send(gate, dm("what changed?"))
        eng = self.engines[0]
        started = eng.sent("start_session")[0][1]
        self.assertEqual((started["access"], started["tags"], started["root"]), ("read", ["slack"], str(self.root)))
        self.assertEqual(self.posts()[0]["thread_ts"], "171.1")
        self.assertIn("working", self.posts()[0]["text"])
        eng.on_event({"event": "reply", "reply_to": eng.sent("start_session")[0][2]})
        self.assertEqual(eng.sent("send")[0][1]["text"], "what changed?")
        chat = gate.chats["U1"]
        chat.last_edit = time.monotonic()  # inside the throttle window: no update yet
        eng.on_event({"event": "text_delta", "text": "Three files "})
        self.assertEqual(self.http.api("chat.update"), [])
        chat.last_edit = 0
        eng.on_event({"event": "text_delta", "text": "changed."})
        self.assertEqual(self.http.api("chat.update")[0]["text"], "Three files changed.")
        eng.on_event({"event": "diff", "name": "src/a.py", "lines": [1]})
        eng.on_event({"event": "done", "status": "done", "text": "Opened https://github.com/o/r/pull/12"})
        card = self.posts()[-1]["text"]
        self.assertIn("Done", card)
        self.assertIn("src/a.py", card)
        self.assertIn("https://github.com/o/r/pull/12", card)
        self.assertFalse(chat.busy)

    def test_long_answers_are_trimmed_with_a_pointer_to_the_app(self):
        gate = self.make()
        self.send(gate, dm("write a lot"))
        eng = self.engines[0]
        for _ in range(5):
            eng.on_event({"event": "text_delta", "text": "word " * 200})
        gate.chats["U1"].flush()
        last = self.http.api("chat.update")[-1]["text"]
        self.assertLess(len(last), gate.limit + 10)
        self.assertTrue(last.endswith("(full answer in the Jade app)"))

    def test_mentions_in_channels_and_noise_are_filtered(self):
        gate = self.make()
        mention = {"envelope_id": "EM", "type": "events_api", "payload": {"event": {"type": "app_mention", "user": "U1", "channel": "C9", "ts": "5.1", "text": "<@UBOT> status"}}}
        self.send(gate, mention)
        self.assertEqual(self.posts()[-1]["channel"], "C9")
        self.assertEqual(self.posts()[-1]["thread_ts"], "5.1")
        n = len(self.posts())
        chan = dm("hi all", ts="6.1")
        chan["payload"]["event"]["channel_type"] = "channel"      # plain channel chatter is never read
        self.send(gate, chan)
        self.send(gate, dm("from a bot", ts="6.2", bot_id="B1"))
        self.send(gate, dm("edited", ts="6.3", subtype="message_changed"))
        self.send(gate, dm("own", user="UBOT", ts="6.4"))
        self.send(gate, dm("status", ts="6.5"))
        self.send(gate, dm("status", ts="6.5"))                   # Slack redelivers: handled once
        self.assertEqual(len(self.posts()), n + 1)

    def test_text_commands(self):
        ws = self.root / "shop"
        ws.mkdir()
        gate = self.make(workspaces=[{"name": "shop", "root": str(ws)}])
        self.send(gate, dm("status", ts="7.1"))
        text = self.posts()[-1]["text"]
        self.assertIn("Mode: plan", text)
        self.assertIn("Workspaces: shop", text)
        self.send(gate, dm("mode auto", ts="7.2"))
        self.assertIn("auto mode is off", self.posts()[-1]["text"])
        self.send(gate, dm("workspace sho", ts="7.3"))
        self.assertIn("Workspace: shop", self.posts()[-1]["text"])
        self.assertEqual(gate.chats["U1"].root, str(ws))
        self.send(gate, dm("workspace nope", ts="7.4"))
        self.assertIn("No workspace", self.posts()[-1]["text"])
        self.send(gate, dm("stop", ts="7.5"))
        self.assertIn("Nothing is running", self.posts()[-1]["text"])
        self.send(gate, dm("new", ts="7.6"))
        self.assertIn("New session", self.posts()[-1]["text"])
        self.send(gate, dm("chats", ts="7.7"))
        self.assertTrue(self.posts()[-1]["text"])
        self.send(gate, dm("help", ts="7.8"))
        self.assertIn("approve <n>", self.posts()[-1]["text"])
        self.assertEqual(self.engines, [])  # none of these became a prompt

    def test_auto_mode_only_when_the_computer_allows_it(self):
        gate = self.make(auto=True)
        self.send(gate, dm("mode auto", ts="8.1"))
        self.assertIn("auto (may edit", self.posts()[-1]["text"])
        self.send(gate, dm("go", ts="8.2"))
        self.assertEqual(self.engines[0].sent("start_session")[0][1]["access"], "edit")
        gate.set_auto(False)
        self.assertEqual(gate.chats["U1"].mode, "read")

    # -- approvals as Block Kit buttons
    def test_approval_buttons_answer_the_engine(self):
        gate = self.make()
        self.send(gate, dm("edit it"))
        eng = self.engines[0]
        eng.on_event({"event": "approval_request", "approval_id": 12, "prompt": "Edit a.py? [y]es [n]o"})
        post = self.posts()[-1]
        actions = [b for b in post["blocks"] if b["type"] == "actions"][0]
        self.assertEqual([e["value"] for e in actions["elements"]], ["a:12:y", "a:12:n"])
        self.assertEqual([e["text"]["text"] for e in actions["elements"]], ["Approve once", "Reject"])
        self.assertIn("Waiting on you", post["text"])
        click = lambda user, value: {"envelope_id": "EC" + value, "type": "interactive", "payload": {  # noqa: E731
            "type": "block_actions", "user": {"id": user}, "container": {"channel_id": "D1", "message_ts": "1001.0"}, "actions": [{"value": value}]}}
        self.send(gate, click("U7", "a:12:y"))                       # not on the allow-list: ignored
        self.assertEqual(eng.sent("approve"), [])
        self.send(gate, click("U1", "a:99:y"))                       # unknown id: told it is closed, nothing sent
        self.assertEqual(eng.sent("approve"), [])
        self.send(gate, click("U1", "a:12:n"))
        self.assertEqual(eng.sent("approve")[0][1], {"approval_id": 12, "answer": "n"})
        self.assertIn("Rejected", self.http.api("chat.update")[-1]["text"])
        self.assertEqual(self.http.api("chat.update")[-1]["blocks"][0]["type"], "section")  # the buttons are gone

    def test_text_approval_and_desktop_approval(self):
        gate = self.make()
        self.send(gate, dm("go", ts="9.1"))
        eng = self.engines[0]
        eng.on_event({"event": "approval_request", "approval_id": 3, "prompt": "Run npm test? [y]es [n]o"})
        self.send(gate, dm("approve 3", ts="9.2"))
        self.assertEqual(eng.sent("approve")[0][1], {"approval_id": 3, "answer": "y"})
        gate.notify("Jade asks to: Edit docs", desktop_approval=44)       # Away mode
        post = self.posts()[-1]
        self.assertEqual(post["channel"], "DU1")
        self.assertEqual([e["value"] for e in post["blocks"][-1]["elements"]], ["d:44:y", "d:44:n"])
        self.send(gate, {"envelope_id": "ED", "type": "interactive", "payload": {"type": "block_actions", "user": {"id": "U1"},
                                                                                 "container": {"channel_id": "DU1", "message_ts": "9.0"}, "actions": [{"value": "d:44:y"}]}})
        self.assertEqual(self.answers, [(44, "y")])

    # -- files
    def test_files_are_saved_as_attachments_with_a_size_cap(self):
        gate = self.make()
        gate.api.http.files["https://files.slack.com/files-pri/T-F1/shot.png"] = b"PNGDATA"
        self.send(gate, dm("look at this", ts="10.1", subtype="file_share", files=[{"id": "F1"}]))
        saved = self.root / ".jade" / "attachments" / "slack-shot.png"
        self.assertEqual(saved.read_bytes(), b"PNGDATA")
        auth = [c[3]["Authorization"] for c in self.http.calls if c[1].startswith("https://files.slack.com")]
        self.assertEqual(auth, ["Bearer " + BOT])
        sent = self.engines[0].sent("start_session")
        self.assertTrue(sent)
        gate.pcfg["allow"][0]["id"] = "U1"
        # too big and wrong host
        orig = self.http.request

        def big(method, url, data=None, headers=None, timeout=30):
            st, body = orig(method, url, data, headers, timeout)
            if url.endswith("files.info"):
                f = json.loads(body)
                f["file"]["size"] = gr.MAX_FILE_BYTES + 1
                return st, json.dumps(f).encode()
            return st, body
        self.http.request = big
        self.send(gate, dm("again", ts="10.2", files=[{"id": "F2"}]))
        self.assertIn("larger than", [p["text"] for p in self.posts()][-2])
        with self.assertRaises(gw.GatewayError):
            gate.api.download("https://evil.test/x.png")

    # -- safety
    def test_secrets_are_redacted_in_everything_sent(self):
        gate = self.make()
        self.send(gate, dm("go", ts="11.1"))
        self.engines[0].on_event({"event": "text_delta", "text": f"token {BOT} and {APP} and Bearer abcdefghijklmnopqrstuvwxyz0123"})
        gate.chats["U1"].flush()
        out = json.dumps(self.http.api("chat.update") + self.posts())
        for secret in (BOT, APP, "abcdefghijklmnopqrstuvwxyz0123"):
            self.assertNotIn(secret, out)
        self.assertNotIn(BOT, json.dumps(self.events))

    def test_outgoing_text_cannot_ping_channels_or_build_links(self):
        self.assertEqual(gr.mrkdwn("<!channel> <@U1> <http://x|y> & more"), "&lt;!channel&gt; &lt;@U1&gt; &lt;http://x|y&gt; &amp; more")

    def test_per_user_rate_limit(self):
        gate = self.make()
        gate.limiter = gw.RateLimiter(3, 60.0)
        for i in range(8):
            self.send(gate, dm("status", ts=f"12.{i}"))
        texts = [p["text"] for p in self.posts()]
        self.assertEqual(sum("Session:" in t for t in texts), 3)
        self.assertEqual(sum("Too many" in t for t in texts), 1)

    def test_token_shapes_are_checked(self):
        with self.assertRaises(gw.GatewayError):
            gr.SlackApi("not-a-token", "")
        with self.assertRaises(gw.GatewayError):
            gr.SlackApi("", "xoxb-wrong-kind-of-token-0123")

    def test_public_view_masks_every_token(self):
        view = json.dumps(gw.public_view(gw.normalize_config({"slack": {"bot_token": BOT, "app_token": APP}, "teams": {"refresh_token": RT}})))
        for s in (BOT, APP, RT):
            self.assertNotIn(s, view)

    # -- the run loop
    def test_run_reconnects_after_disconnect_and_stops_on_a_bad_token(self):
        gate = self.make()
        sockets = [FakeWs([{"type": "hello"}, {"type": "disconnect"}]), FakeWs([{"type": "hello"}, dm("status", ts="13.1")])]
        stop = threading.Event()
        urls = []

        def factory(url):
            urls.append(url)
            ws = sockets.pop(0)
            if not sockets:
                orig = ws.recv_message

                def recv():
                    if not ws.inbox:
                        stop.set()
                    return orig()
                ws.recv_message = recv
            return ws
        gate.ws_factory = factory
        gate.stop_event = stop
        gate.stop_event.wait = lambda t=None: stop.is_set()  # no real sleeping in tests
        gate.run(stop)
        self.assertEqual(len(urls), 2)
        self.assertEqual(len(self.http.api("apps.connections.open")), 2)
        self.assertTrue(any(e.get("state") == "running" and e.get("platform") == "slack" for e in self.events))
        self.assertTrue(any("Session:" in p["text"] for p in self.posts()))

        gate2 = self.make()
        self.http.errors["auth.test"] = "invalid_auth"
        gate2.run(threading.Event())
        self.assertEqual(self.events[-1]["state"], "error")

    def test_run_backs_off_after_a_network_error_then_recovers(self):
        gate = self.make()
        stop = threading.Event()
        waits = []
        gate.stop_event = stop
        stop.wait = lambda t=None: waits.append(t) or len(waits) > 2
        calls = []

        def factory(url):
            calls.append(url)
            if len(calls) < 3:
                raise gw.GatewayError("network error: TimeoutError")
            stop.set()
            return FakeWs([])
        gate.ws_factory = factory
        gate.run(stop)
        self.assertEqual(len(calls), 3)
        self.assertGreater(waits[1], waits[0] - 1)
        self.assertTrue(self.kinds("gateway_error"))


# -- Microsoft Teams ----------------------------------------------------------------------------
class FakeGraphHttp:
    def __init__(self):
        self.calls, self.token_answers, self.messages, self.posted = [], [], [], []
        self.n = 0
        self.fail_next_graph = []

    def request(self, method, url, data=None, headers=None, timeout=30):
        self.calls.append((method, url, data, headers or {}))
        if "login.microsoftonline.com" in url:
            form = dict(parse_qsl(data.decode()))
            if url.endswith("/devicecode"):
                return 200, json.dumps({"device_code": "DEV", "user_code": "ABCD-1234", "verification_uri": "https://microsoft.com/devicelogin",
                                        "expires_in": 900, "interval": 5}).encode()
            self.last_form = form
            ans = self.token_answers.pop(0) if self.token_answers else (200, {"access_token": "AT%d" % len(self.calls), "refresh_token": "RT-new-0123456789abcdef", "expires_in": 3600})
            return ans[0], json.dumps(ans[1]).encode()
        if self.fail_next_graph:
            st = self.fail_next_graph.pop(0)
            return st, json.dumps({"error": {"code": "TooManyRequests" if st == 429 else "InvalidAuthenticationToken"}}).encode()
        path = url.split("/v1.0", 1)[1]
        if path.startswith("/me/chats"):
            return 200, json.dumps({"value": [{"id": "19:a@unq.gbl.spaces", "chatType": "oneOnOne", "topic": None,
                                               "members": [{"userId": "ME", "displayName": "Juliano"}, {"userId": "B", "displayName": "Jade Bot"}]}]}).encode()
        if path.startswith("/me"):
            return 200, json.dumps({"id": "ME", "displayName": "Juliano"}).encode()
        if method == "POST" and "/messages" in path:
            self.n += 1
            body = json.loads(data.decode())
            self.posted.append(body["body"])
            return 201, json.dumps({"id": f"POST{self.n}"}).encode()
        if "/messages" in path:
            return 200, json.dumps({"value": list(self.messages)}).encode()
        return 404, b"{}"


def tmsg(i, text, user="ME", created=None, html_body=False, **kw):
    return {"id": str(i), "messageType": "message", "createdDateTime": created or f"2999-01-01T10:00:{i:02d}.000Z",
            "from": {"user": {"id": user, "displayName": "Juliano" if user == "ME" else user}},
            "body": {"contentType": "html" if html_body else "text", "content": text}, **kw}


class TeamsTests(Base):
    def make(self, allow=(), **extra):
        self.http = FakeGraphHttp()
        cfg = {"teams": {"tenant": "organizations", "client_id": CLIENT, "refresh_token": RT, "chat_id": "48:notes", "me_id": "ME",
                         "allow": [{"id": a, "name": a} for a in allow]}, "telegram": {"root": str(self.root)}, **extra}
        return gr.TeamsGateway(cfg, emit=self.events.append, http=self.http, engine_factory=self.factory,
                               on_allow_change=lambda p, a: self.allow_saved.append((p, a)), on_desktop_answer=lambda a, c: self.answers.append((a, c)) or True)

    # -- device-code login
    def test_device_code_login_polls_until_the_user_signs_in(self):
        http = FakeGraphHttp()
        http.token_answers = [(400, {"error": "authorization_pending"}), (400, {"error": "slow_down"}),
                              (200, {"access_token": "AT", "refresh_token": "RT-first-0123456789abcdef", "expires_in": 3600})]
        stored, waits = [], []
        graph = gr.Graph("organizations", CLIENT, "", http)
        graph.on_tokens = stored.append
        dev = graph.device_code()
        self.assertEqual(dev["user_code"], "ABCD-1234")
        first = http.calls[0]
        self.assertIn("scope=Chat.ReadWrite+ChatMessage.Send+User.Read+offline_access", first[2].decode())
        self.assertIn(f"client_id={CLIENT}", first[2].decode())
        self.assertTrue(first[1].startswith("https://login.microsoftonline.com/organizations/oauth2/v2.0/"))
        graph.poll_device(dev, sleep=waits.append)
        self.assertEqual(waits, [5, 10])  # slow_down adds 5 seconds
        self.assertEqual(stored, ["RT-first-0123456789abcdef"])
        self.assertEqual(http.last_form["grant_type"], "urn:ietf:params:oauth:grant-type:device_code")
        self.assertEqual(graph.token(), "AT")

    def test_login_failures_are_clear(self):
        http = FakeGraphHttp()
        http.token_answers = [(400, {"error": "authorization_declined", "error_description": "The user declined.\r\nTrace ID: x"})]
        graph = gr.Graph("organizations", CLIENT, "", http)
        with self.assertRaisesRegex(gw.GatewayError, "declined"):
            graph.poll_device(graph.device_code(), sleep=lambda s: None)
        with self.assertRaises(gw.GatewayError):
            gr.Graph("organizations", "not-a-guid")
        with self.assertRaises(gw.GatewayError):
            gr.Graph("evil.test/../x", CLIENT)
        blocked = FakeGraphHttp()
        blocked.request = lambda *a, **k: (400, json.dumps({"error": "invalid_request", "error_description": "AADSTS65001: The user or administrator has not consented"}).encode())
        with self.assertRaisesRegex(gw.GatewayError, "AADSTS65001"):
            gr.Graph("organizations", CLIENT, "", blocked).device_code()

    # -- tokens
    def test_access_token_is_refreshed_and_the_rotated_refresh_token_is_stored(self):
        http = FakeGraphHttp()
        now = [1000.0]
        stored = []
        graph = gr.Graph("contoso.com", CLIENT, RT, http, clock=lambda: now[0])
        graph.on_tokens = stored.append
        self.assertTrue(graph.token().startswith("AT"))
        self.assertEqual(http.last_form["grant_type"], "refresh_token")
        self.assertEqual(http.last_form["refresh_token"], RT)
        self.assertEqual(stored, ["RT-new-0123456789abcdef"])
        n = len(http.calls)
        graph.token()
        self.assertEqual(len(http.calls), n, "a valid token is reused")
        now[0] += 3600
        graph.token()
        self.assertEqual(http.last_form["refresh_token"], "RT-new-0123456789abcdef")  # the newest one is used

    def test_a_401_refreshes_once_and_retries(self):
        http = FakeGraphHttp()
        http.fail_next_graph = [401]
        graph = gr.Graph("organizations", CLIENT, RT, http)
        self.assertEqual(graph.me()["id"], "ME")
        self.assertEqual(sum(1 for c in http.calls if "/token" in c[1]), 2)

    def test_chat_list_offers_notes_and_one_to_one_chats(self):
        graph = gr.Graph("organizations", CLIENT, RT, FakeGraphHttp())
        chats = graph.chats()
        self.assertEqual(chats[0]["id"], "48:notes")
        self.assertEqual(chats[1], {"id": "19:a@unq.gbl.spaces", "label": "Jade Bot", "type": "oneOnOne"})

    # -- polling
    def test_first_poll_ignores_history_then_new_messages_run(self):
        gate = self.make()
        self.http.messages = [tmsg(2, "old two"), tmsg(1, "old one")]
        self.assertEqual(gate.poll_once(), 0)
        self.assertEqual(self.engines, [])
        self.http.messages = [tmsg(3, "what changed?")] + self.http.messages
        self.assertEqual(gate.poll_once(), 1)
        self.assertEqual(len(self.engines), 1)
        self.assertEqual(self.engines[0].sent("start_session")[0][1]["tags"], ["teams"])
        gate.poll_once()
        self.assertEqual(len(self.engines[0].sent("start_session")), 1, "the same message is not handled twice")
        url = [c[1] for c in self.http.calls if "/messages" in c[1] and c[0] == "GET"][0]
        self.assertIn("$top=20", url)
        self.assertIn("createdDateTime", url)

    def test_empty_chat_first_poll_still_catches_the_next_message(self):
        gate = self.make()
        self.assertEqual(gate.poll_once(), 0)
        self.http.messages = [tmsg(5, "status", created="2999-01-01T00:00:00.000Z")]
        self.assertEqual(gate.poll_once(), 1)
        self.assertIn("Session:", self.http.posted[-1]["content"])

    def test_own_messages_and_strangers_are_ignored(self):
        gate = self.make()
        gate.poll_once()
        marked = gr.TEAMS_MARK + "Session: ready"
        self.http.messages = [tmsg(9, "<p>" + marked + "</p>", html_body=True), tmsg(8, "hello from a stranger", user="STRANGER"),
                              tmsg(7, "system", messageType="systemEventMessage"), tmsg(6, "gone", deletedDateTime="2026-01-01T00:00:00Z")]
        gate.poll_once()
        self.assertEqual(self.engines, [])
        self.assertEqual(self.http.posted, [])

    def test_replies_are_escaped_html_with_the_marker_and_never_echo(self):
        gate = self.make()
        gate.poll_once()
        self.http.messages = [tmsg(4, "status")]
        gate.poll_once()
        body = self.http.posted[-1]
        self.assertEqual(body["contentType"], "html")
        self.assertTrue(body["content"].startswith(gr.TEAMS_MARK))
        gate.say("48:notes", "<script>alert(1)</script> & done\nline two")
        content = self.http.posted[-1]["content"]
        self.assertNotIn("<script>", content)
        self.assertIn("&lt;script&gt;", content)
        self.assertIn("<br>line two", content)
        self.http.messages = [tmsg(5, self.http.posted[-1]["content"], html_body=True)] + self.http.messages
        before = len(self.http.posted)
        gate.poll_once()
        self.assertEqual(len(self.http.posted), before)  # Jade did not answer its own message

    def test_chat_flow_approval_by_text_and_done_card(self):
        gate = self.make()
        gate.poll_once()
        self.http.messages = [tmsg(1, "fix the bug")]
        gate.poll_once()
        eng = self.engines[0]
        self.assertIn("working", self.http.posted[0]["content"])
        eng.on_event({"event": "reply", "reply_to": eng.sent("start_session")[0][2]})
        eng.on_event({"event": "text_delta", "text": "Fixed it. "})
        eng.on_event({"event": "text_delta", "text": f"{RT}"})
        self.assertEqual(len(self.http.posted), 1, "Teams cannot edit, so nothing is posted until the answer is complete")
        eng.on_event({"event": "approval_request", "approval_id": 12, "prompt": "Edit a.py? [y]es [n]o"})
        waiting = self.http.posted[-1]["content"]
        self.assertIn("Waiting on you", waiting)
        self.assertIn("approve 12", waiting)
        self.assertNotIn(RT, json.dumps(self.http.posted))
        self.http.messages = [tmsg(2, "approve 12")] + self.http.messages
        gate.poll_once()
        self.assertEqual(eng.sent("approve")[0][1], {"approval_id": 12, "answer": "y"})
        eng.on_event({"event": "done", "status": "done", "text": ""})
        self.assertIn("Done", self.http.posted[-1]["content"])

    def test_pairing_a_second_person_and_desktop_approvals(self):
        gate = self.make()
        gate.poll_once()
        code = gate.new_pair_code()
        self.http.messages = [tmsg(1, "pair " + code, user="COLLEAGUE")]
        gate.poll_once()
        self.assertEqual(gate.pcfg["allow"][0]["id"], "COLLEAGUE")
        self.assertEqual(self.allow_saved[-1][0], "teams")
        gate.notify("Jade asks to: edit", desktop_approval=7)
        self.assertIn("approve d7", self.http.posted[-1]["content"])
        self.http.messages = [tmsg(2, "approve d7")] + self.http.messages
        gate.poll_once()
        self.assertEqual(self.answers, [(7, "y")])

    def test_rate_limit_responses_back_off_and_a_dead_token_stops(self):
        gate = self.make()
        stop = threading.Event()
        waits = []
        gate.stop_event = stop
        self.http.fail_next_graph = [429, 429]
        stop.wait = lambda t=None: (waits.append(t), len(waits) >= 3 and stop.set())
        gate.run(stop)
        self.assertGreater(waits[1], waits[0])
        gate2 = self.make()
        self.http.token_answers = [(400, {"error": "invalid_grant"})]
        gate2.run(threading.Event())
        self.assertEqual(self.events[-1]["state"], "error")
        self.assertIn("Sign in again", self.events[-1]["detail"])

    def test_refreshed_token_is_emitted_for_the_encrypted_store_only_as_an_event(self):
        gate = self.make()
        gate.poll_once()
        tokens = self.kinds("teams_tokens")
        self.assertEqual(tokens[0]["refresh_token"], "RT-new-0123456789abcdef")
        self.assertNotIn("RT-new", json.dumps(self.kinds("gateway_message") + self.kinds("gateway_status")))


class DeliveryAndHubTests(Base):
    def test_slack_app_delivery_dms_every_paired_user_else_falls_back_to_the_webhook(self):
        http = FakeSlackHttp()
        cfg = gw.normalize_config({"slack": {"bot_token": BOT, "allow": [{"id": "U1"}, {"id": "U2"}]}, "webhooks": {"slack": "https://hooks.slack.com/services/T/B/x"}})
        r = gw.deliver(cfg, "slack", "Schedule", "All green <!channel>", http)
        self.assertEqual((r["ok"], r["sent"]), (True, 2))
        self.assertEqual([p["channel"] for p in http.api("chat.postMessage")], ["DU1", "DU2"])
        self.assertNotIn("<!channel>", http.api("chat.postMessage")[0]["text"])
        hook_http = FakeSlackHttp()
        r = gw.deliver(gw.normalize_config({"webhooks": {"slack": "https://hooks.slack.com/services/T/B/x"}}), "slack", "t", "x", hook_http)
        self.assertTrue(r["ok"])
        self.assertTrue(hook_http.calls[0][1].startswith("https://hooks.slack.com/"))

    def test_teams_delivery_posts_to_the_chat_and_returns_the_rotated_token(self):
        http = FakeGraphHttp()
        cfg = gw.normalize_config({"teams": {"tenant": "organizations", "client_id": CLIENT, "refresh_token": RT, "chat_id": "48:notes"}})
        r = gw.deliver(cfg, "teams", "Bot run", "Done", http)
        self.assertTrue(r["ok"])
        self.assertEqual(r["refresh_token"], "RT-new-0123456789abcdef")
        self.assertIn("Bot run", http.posted[0]["content"])

    def test_hub_starts_only_complete_channels_and_routes_commands(self):
        events = []
        hub = gr.Hub({"slack": {"bot_token": BOT}}, events.append)
        self.assertFalse(hub.start("slack"))
        self.assertIn("app-level token", events[-1]["detail"])
        self.assertFalse(hub.start("teams"))
        sl = FakeSlackHttp()
        hub = gr.Hub({"slack": {"bot_token": BOT, "app_token": APP, "allow": [{"id": "U1"}]}, "telegram": {"root": str(self.tmp.name)}}, events.append,
                     http=sl, ws_factory=lambda url: FakeWs([{"type": "hello"}]))
        self.assertTrue(hub.start("slack"))
        deadline = time.time() + 5
        while time.time() < deadline and not any(e.get("event") == "gateway_status" and e.get("platform") == "slack" and e.get("state") == "running" for e in events):
            time.sleep(0.02)
        hub.command({"type": "pair_start", "platform": "slack"})
        self.assertTrue([e for e in events if e.get("event") == "pair_code"])
        hub.command({"type": "notify", "targets": ["slack"], "text": "run finished", "approval_id": 5})
        self.assertEqual(sl.api("chat.postMessage")[-1]["channel"], "DU1")
        hub.command({"type": "unpair", "platform": "slack", "user_id": "U1"})
        self.assertEqual([e for e in events if e.get("event") == "allow_changed"][-1]["allow"], [])
        hub.command({"type": "channel_stop", "platform": "slack"})
        self.assertFalse(hub.running())
        hub.shutdown()

    def test_hub_teams_login_emits_the_code_then_done(self):
        events = []
        http = FakeGraphHttp()
        http.token_answers = [(200, {"access_token": "AT", "refresh_token": "RT-login-0123456789abcdef", "expires_in": 3600})]
        tokens = []
        hub = gr.Hub({"teams": {"tenant": "organizations", "client_id": CLIENT}}, events.append, on_tokens=tokens.append, http=http)
        hub.teams_login()
        deadline = time.time() + 5
        while time.time() < deadline and not any(e.get("state") == "done" for e in events):
            time.sleep(0.02)
        states = [e["state"] for e in events if e.get("event") == "teams_login"]
        self.assertEqual(states, ["code", "done"])
        self.assertEqual([e["user_code"] for e in events if e.get("state") == "code"], ["ABCD-1234"])
        self.assertEqual([e for e in events if e.get("event") == "teams_me"][0]["me_id"], "ME")
        self.assertEqual(tokens, ["RT-login-0123456789abcdef"])

    def test_cli_set_keys_validate(self):
        raw = gateway_cmd.apply_set({}, "slack-bot-token", BOT)
        raw = gateway_cmd.apply_set(raw, "slack-app-token", APP)
        raw = gateway_cmd.apply_set(raw, "teams-client-id", CLIENT)
        raw = gateway_cmd.apply_set(raw, "teams-tenant", "contoso.onmicrosoft.com")
        self.assertEqual((raw["slack"]["bot_token"], raw["teams"]["tenant"]), (BOT, "contoso.onmicrosoft.com"))
        for key, val in (("slack-bot-token", "nope"), ("teams-client-id", "nope"), ("teams-chat", "bad chat!")):
            with self.assertRaises(gw.GatewayError):
                gateway_cmd.apply_set({}, key, val)

    def setUp(self):
        super().setUp()


if __name__ == "__main__":
    unittest.main()
