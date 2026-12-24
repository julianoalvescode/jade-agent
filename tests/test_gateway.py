"""Messaging gateway tests: Telegram long polling, pairing, streaming, approvals, voice, webhooks. All HTTP and engines are fakes."""
import io
import json
import sys
import tempfile
import threading
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))

from jade_cli import app, gateway as gw, gateway_cmd, serve  # noqa: E402

TOKEN = "123456789:AAH-fake_token_for_tests_0123456789"
KEY = "sk-voice-0123456789abcdef0123"


class FakeHttp:
    """Answers Telegram, webhooks and the transcription API. `updates` is a queue of getUpdates results."""

    def __init__(self):
        self.calls, self.updates, self.next_mid = [], [], 100
        self.fail = {}      # method -> (status, body)
        self.transcript = "hello from my phone"

    def request(self, method, url, data=None, headers=None, timeout=30):
        self.calls.append((method, url, data, headers or {}))
        if "/audio/transcriptions" in url:
            return 200, json.dumps({"text": self.transcript}).encode()
        if "api.telegram.org/file/" in url:
            return 200, b"OGGDATA"
        if "api.telegram.org/bot" in url:
            name = url.rsplit("/", 1)[1]
            if name in self.fail:
                st, body = self.fail[name]
                return st, json.dumps(body).encode()
            body = json.loads(data.decode()) if data else {}
            if name == "getUpdates":
                res = self.updates.pop(0) if self.updates else []
            elif name == "sendMessage":
                self.next_mid += 1
                res = {"message_id": self.next_mid}
            elif name == "getFile":
                res = {"file_path": "voice/a.ogg", "file_size": 7}
            elif name == "getMe":
                res = {"username": "jade_bot"}
            else:
                res = True
            self.last_body = body
            return 200, json.dumps({"ok": True, "result": res}).encode()
        return 200, b"ok"

    def tg(self, name):
        return [json.loads(c[2].decode()) for c in self.calls if c[1].endswith("/" + name)]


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


def cfg(root, allow=(7,), **extra):
    c = {"telegram": {"token": TOKEN, "root": str(root), "allow": [{"id": i, "name": "ju"} for i in allow], **extra.pop("telegram", {})}, **extra}
    return c


def msg(uid, text=None, **kw):
    m = {"from": {"id": uid, "username": "ju"}, "chat": {"id": uid, "type": "private"}, **kw}
    if text is not None:
        m["text"] = text
    return {"update_id": 1, "message": m}


class GatewayCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.http, self.events, self.engines, self.allow_saved = FakeHttp(), [], [], []
        self.addCleanup(self.tmp.cleanup)

    def make(self, **kw):
        extra = kw.pop("extra", {})
        def factory(on_event, cwd):
            e = FakeEngine(on_event, cwd)
            self.engines.append(e)
            return e
        g = gw.Gateway(cfg(self.root, **kw) | extra, emit=self.events.append, http=self.http, engine_factory=factory, on_allow_change=self.allow_saved.append)
        return g

    def texts(self):
        return [b["text"] for b in self.http.tg("sendMessage")]


class ConfigAndWebhooks(unittest.TestCase):
    def test_normalize_drops_junk_and_reads_env(self):
        with mock.patch.dict("os.environ", {"JADE_TELEGRAM_TOKEN": TOKEN}, clear=False):
            c = gw.normalize_config({"telegram": {"allow": [{"id": 5, "name": "a"}, "9", -1, "x", {"id": 5}, True], "auto": "yes"}, "rate_per_min": 9999})
        self.assertEqual(c["telegram"]["token"], TOKEN)
        self.assertEqual([a["id"] for a in c["telegram"]["allow"]], [5, 9])
        self.assertFalse(c["telegram"]["auto"])
        self.assertEqual(c["rate_per_min"], 20)

    def test_public_view_masks_secrets(self):
        c = gw.normalize_config({"telegram": {"token": TOKEN}, "webhooks": {"slack": "https://hooks.slack.com/services/T/B/X"}, "voice": {"api_key": KEY}})
        text = json.dumps(gw.public_view(c))
        self.assertNotIn(TOKEN, text)
        self.assertNotIn(KEY, text)
        self.assertNotIn("services/T", text)

    def test_hook_url_rules(self):
        ok = {"slack": "https://hooks.slack.com/services/T0/B0/xyz", "discord": "https://discord.com/api/webhooks/1/abc",
              "teams": "https://contoso.webhook.office.com/webhookb2/abc"}
        for p, u in ok.items():
            self.assertEqual(gw.check_hook_url(p, u), u)
        for p, u in [("slack", "http://hooks.slack.com/services/a"), ("slack", "https://evil.test/services/a"), ("slack", "https://hooks.slack.com.evil.test/services/a"),
                     ("discord", "https://discord.com/other"), ("teams", "https://localhost/x"), ("slack", "https://u:p@hooks.slack.com/services/a"), ("slack", "")]:
            with self.assertRaises(gw.GatewayError, msg=u):
                gw.check_hook_url(p, u)

    def test_deliver_each_platform_redacted(self):
        http = FakeHttp()
        c = gw.normalize_config({"telegram": {"token": TOKEN, "allow": [{"id": 7}, {"id": 8}]},
                                 "webhooks": {"slack": "https://hooks.slack.com/services/T/B/X", "discord": "https://discord.com/api/webhooks/1/abc", "teams": "https://x.webhook.office.com/webhookb2/a"}})
        for target in ("slack", "discord", "teams"):
            r = gw.deliver(c, target, "Nightly", f"done <!channel> {KEY}", http)
            self.assertTrue(r["ok"], r)
        bodies = [json.loads(call[2]) for call in http.calls]
        self.assertIn("Nightly", bodies[0]["text"])
        self.assertNotIn("<!channel>", bodies[0]["text"])
        self.assertEqual(bodies[1]["allowed_mentions"], {"parse": []})
        self.assertEqual(bodies[2]["attachments"][0]["contentType"], "application/vnd.microsoft.card.adaptive")
        self.assertNotIn(KEY, json.dumps(bodies))
        r = gw.deliver(c, "telegram", "Nightly", "ok", http)
        self.assertEqual(r["sent"], 2)
        self.assertEqual([b["chat_id"] for b in http.tg("sendMessage")], [7, 8])

    def test_deliver_errors_are_clean(self):
        http = FakeHttp()
        c = gw.normalize_config({"webhooks": {"slack": "https://hooks.slack.com/services/T/B/X"}})
        http.request = lambda *a, **k: (500, b"boom")
        self.assertFalse(gw.deliver(c, "slack", "t", "x", http)["ok"])
        self.assertFalse(gw.deliver(gw.normalize_config({}), "discord", "t", "x", http)["ok"])
        self.assertFalse(gw.deliver(gw.normalize_config({"telegram": {"token": TOKEN}}), "telegram", "t", "x", http)["ok"])  # nobody paired
        self.assertFalse(gw.deliver(c, "fax", "t", "x", http)["ok"])

    def test_http_does_not_follow_redirects(self):
        self.assertIsNone(gw._NoRedirect().redirect_request(None, None, 302, "", {}, "https://elsewhere.test"))

    def test_split_text_and_limiter(self):
        parts = gw.split_text("a" * 5000 + "\n" + "b" * 100, 4000)
        self.assertTrue(all(len(p) <= 4000 for p in parts))
        self.assertEqual("".join(parts).replace("\n", ""), "a" * 5000 + "b" * 100)
        t = [0.0]
        rl = gw.RateLimiter(2, 60, lambda: t[0])
        self.assertTrue(rl.allow("u") and rl.allow("u") and not rl.allow("u"))
        t[0] = 61
        self.assertTrue(rl.allow("u"))

    def test_telegram_token_shape_and_scrub(self):
        with self.assertRaises(gw.GatewayError):
            gw.Telegram("not-a-token")
        http = FakeHttp()
        http.fail["getMe"] = (401, {"ok": False, "error_code": 401, "description": f"Unauthorized {TOKEN}"})
        with self.assertRaises(gw.TelegramError) as cm:
            gw.Telegram(TOKEN, http).call("getMe")
        self.assertNotIn(TOKEN, str(cm.exception))


class Pairing(GatewayCase):
    def test_stranger_can_only_pair_and_gets_nothing_else(self):
        g = self.make()
        g.handle_update(msg(99, "run rm -rf"))
        g.handle_update(msg(99, "/status"))
        self.assertEqual(self.texts(), [])
        self.assertEqual(self.engines, [])
        g.handle_update(msg(99, "/start"))
        pair = [e for e in self.events if e["event"] == "pair_request"]
        self.assertEqual(len(pair), 1)
        code = pair[0]["code"]
        self.assertRegex(code, r"^\d{6}$")
        self.assertIn(code, self.texts()[0])
        self.assertIn("99", self.texts()[0])
        self.assertFalse(g.allowed(99))
        g.handle_update(msg(99, "/start"))                     # same code again, no second request
        self.assertEqual(len([e for e in self.events if e["event"] == "pair_request"]), 1)
        self.assertTrue(g.pair_confirm(code))
        self.assertTrue(g.allowed(99))
        self.assertEqual(self.allow_saved[-1][-1]["id"], 99)
        self.assertFalse(g.pair_confirm(code))                 # single use
        self.assertIn("Paired", self.texts()[-1])

    def test_reject_unpair_and_expiry(self):
        g = self.make()
        g.handle_update(msg(50, "/start"))
        code = next(iter(g.pending))
        self.assertTrue(g.pair_reject(code))
        self.assertFalse(g.allowed(50))
        t = [1000.0]
        g.wall = lambda: t[0]
        g.handle_update(msg(51, "/start"))
        code2 = next(iter(g.pending))
        t[0] += gw.PAIR_TTL + 1
        self.assertFalse(g.pair_confirm(code2))
        g.unpair(7)
        self.assertFalse(g.allowed(7))

    def test_groups_and_bots_are_ignored(self):
        g = self.make()
        u = msg(7, "hello")
        u["message"]["chat"]["type"] = "group"
        g.handle_update(u)
        self.assertEqual(self.engines, [])
        u = msg(7, "hello")
        u["message"]["from"]["is_bot"] = True
        g.handle_update(u)
        self.assertEqual(self.engines, [])


class Conversation(GatewayCase):
    def start_chat(self, g, text="what changed?"):
        g.handle_update(msg(7, text))
        eng = self.engines[-1]
        t, kw, rid = eng.sent("start_session")[0]
        return eng, kw, rid

    def test_message_starts_a_plan_mode_telegram_session_then_streams(self):
        g = self.make()
        eng, kw, rid = self.start_chat(g)
        self.assertEqual(kw["access"], "read")
        self.assertEqual(kw["tags"], ["telegram"])
        self.assertEqual(kw["root"], str(self.root))
        self.assertEqual(eng.sent("send"), [])                 # waits for the session to exist
        g.chats[7].on_event({"event": "reply", "reply_to": rid, "ok": True})
        self.assertEqual(eng.sent("send")[0][1]["text"], "what changed?")
        c = g.chats[7]
        c.on_event({"event": "text_delta", "text": "Hello "})   # first flush: a new message
        self.assertEqual(self.texts()[-1], "Hello")
        c.last_edit = 0
        c.on_event({"event": "text_delta", "text": f"world {KEY}"})  # second flush: an edit, secret redacted
        edits = self.http.tg("editMessageText")
        self.assertEqual(len(edits), 1)
        self.assertIn("Hello world", edits[0]["text"])
        self.assertNotIn(KEY, edits[0]["text"])
        c.on_event({"event": "done", "status": "done", "text": "", "detail": ""})
        self.assertFalse(c.busy)
        g.handle_update(msg(7, "again"))                        # second message goes to the same engine
        self.assertEqual(len(self.engines), 1)
        self.assertEqual(eng.sent("send")[-1][1]["text"], "again")

    def test_long_answer_is_chunked(self):
        g = self.make()
        eng, kw, rid = self.start_chat(g)
        c = g.chats[7]
        c.on_event({"event": "reply", "reply_to": rid})
        c.on_event({"event": "text_delta", "text": ("line of text\n" * 700)})
        c.on_event({"event": "done", "status": "done"})
        sent = self.texts()
        self.assertGreaterEqual(len(sent), 3)
        self.assertTrue(all(len(t) <= 4096 for t in sent))

    def test_done_text_used_when_nothing_streamed_and_busy_guard(self):
        g = self.make()
        eng, kw, rid = self.start_chat(g)
        c = g.chats[7]
        g.handle_update(msg(7, "second while busy"))
        self.assertIn("still working", self.texts()[-1])
        c.on_event({"event": "reply", "reply_to": rid})
        c.on_event({"event": "done", "status": "done", "text": "final answer", "detail": ""})
        self.assertEqual(self.texts()[-1], "final answer")

    def test_approval_buttons_approve_and_reject(self):
        g = self.make()
        eng, kw, rid = self.start_chat(g)
        c = g.chats[7]
        c.on_event({"event": "reply", "reply_to": rid})
        c.on_event({"event": "approval_request", "approval_id": 41, "prompt": "Run npm test in the project? [y]es [n]o", "choices": ["y", "n"]})
        kb = self.http.tg("sendMessage")[-1]["reply_markup"]["inline_keyboard"][0]
        self.assertEqual([b["text"] for b in kb], ["Approve once", "Reject"])
        self.assertEqual(kb[0]["callback_data"], "a:41:y")
        self.assertNotIn("[y]es", self.texts()[-1])
        # a callback from someone who is not on the allow-list does nothing
        g.handle_update({"update_id": 2, "callback_query": {"id": "c0", "from": {"id": 99}, "data": "a:41:y"}})
        self.assertEqual(eng.sent("approve"), [])
        g.handle_update({"update_id": 3, "callback_query": {"id": "c1", "from": {"id": 7}, "data": "a:41:y"}})
        self.assertEqual(eng.sent("approve")[0][1], {"approval_id": 41, "answer": "y"})
        self.assertIn("Approved", self.http.tg("editMessageText")[-1]["text"])
        g.handle_update({"update_id": 4, "callback_query": {"id": "c2", "from": {"id": 7}, "data": "a:41:y"}})  # second tap: not open any more
        self.assertEqual(len(eng.sent("approve")), 1)
        c.on_event({"event": "approval_request", "approval_id": 42, "prompt": "Install left-pad? [y]es [n]o", "choices": ["y", "n"]})
        g.handle_update({"update_id": 5, "callback_query": {"id": "c3", "from": {"id": 7}, "data": "a:42:n"}})
        self.assertEqual(eng.sent("approve")[1][1]["answer"], "n")
        g.handle_update({"update_id": 6, "callback_query": {"id": "c4", "from": {"id": 7}, "data": "garbage"}})

    def test_commands(self):
        g = self.make()
        g.handle_update(msg(7, "/help"))
        self.assertIn("/new", self.texts()[-1])
        g.handle_update(msg(7, "/mode auto"))
        self.assertIn("off for the gateway", self.texts()[-1])
        g.handle_update(msg(7, "/mode"))
        self.assertIn("Mode: plan", self.texts()[-1])
        g.handle_update(msg(7, "/stop"))
        self.assertIn("Nothing is running", self.texts()[-1])
        g.handle_update(msg(7, "hi"))
        eng = self.engines[-1]
        g.handle_update(msg(7, "/stop"))
        self.assertEqual(len(eng.sent("cancel")), 1)
        g.handle_update(msg(7, "/status"))
        self.assertIn("working", self.texts()[-1])
        g.chats[7].on_event({"event": "done", "status": "interrupted", "detail": ""})
        g.handle_update(msg(7, "/new"))
        self.assertFalse(eng.alive)
        g.handle_update(msg(7, "/bogus"))
        self.assertIn("Unknown", self.texts()[-1])

    def test_auto_mode_only_when_enabled_and_never_yolo(self):
        g = self.make(telegram={"auto": True})
        g.handle_update(msg(7, "/mode auto"))
        self.assertIn("auto", self.texts()[-1])
        g.handle_update(msg(7, "do it"))
        self.assertEqual(self.engines[-1].sent("start_session")[0][1]["access"], "edit")
        g.handle_update(msg(7, "/mode yolo"))
        self.assertIn("Mode:", self.texts()[-1])
        self.assertNotEqual(g.chats[7].mode, "yolo")
        g.set_auto(False)
        self.assertEqual(g.chats[7].mode, "read")

    def test_no_project_folder(self):
        g = self.make(telegram={"root": ""})
        g.handle_update(msg(7, "hello"))
        self.assertIn("No project folder", self.texts()[-1])
        self.assertEqual(self.engines, [])

    def test_rate_limit(self):
        g = self.make(extra={"rate_per_min": 2})
        for _ in range(5):
            g.handle_update(msg(7, "/help"))
        self.assertEqual(len([t for t in self.texts() if "Jade gateway" in t]), 2)
        self.assertEqual(len([t for t in self.texts() if "Too many" in t]), 1)

    def test_engine_start_error_is_reported_and_recovers(self):
        g = self.make()
        eng, kw, rid = self.start_chat(g)
        g.chats[7].on_event({"event": "error", "reply_to": rid, "message": "no usable backend"})
        self.assertIn("no usable backend", self.texts()[-1])
        self.assertFalse(g.chats[7].busy)


class Voice(GatewayCase):
    VOICE = {"file_id": "F1", "duration": 4, "file_size": 7}

    def test_voice_without_key_says_so(self):
        g = self.make()
        with mock.patch.dict("os.environ", {"OPENAI_API_KEY": "", "JADE_VOICE_API_KEY": ""}):
            g.cfg["voice"]["api_key"] = ""
            g.handle_update(msg(7, voice=self.VOICE))
        self.assertIn("need a speech-to-text key", self.texts()[-1])
        self.assertEqual(self.engines, [])

    def test_voice_with_key_is_transcribed_and_sent(self):
        g = self.make(extra={"voice": {"api_key": KEY, "base_url": "https://api.example.test/v1"}})
        g.handle_update(msg(7, voice=self.VOICE))
        call = next(c for c in self.http.calls if "/audio/transcriptions" in c[1])
        self.assertEqual(call[1], "https://api.example.test/v1/audio/transcriptions")
        self.assertEqual(call[3]["Authorization"], "Bearer " + KEY)
        self.assertIn(b"OGGDATA", call[2])
        self.assertIn("hello from my phone", self.texts()[0])
        self.assertEqual(self.engines[-1].sent("start_session")[0][1]["tags"], ["telegram"])

    def test_voice_too_long_and_insecure_url(self):
        g = self.make(extra={"voice": {"api_key": KEY}})
        g.handle_update(msg(7, voice={**self.VOICE, "duration": 9999}))
        self.assertIn("too long", self.texts()[-1])
        with self.assertRaises(gw.GatewayError):
            gw.transcribe({"base_url": "http://api.example.test/v1", "api_key": KEY, "model": "m"}, b"x", "a.ogg", self.http)


class Polling(GatewayCase):
    def test_first_poll_skips_backlog_then_handles_updates(self):
        g = self.make()
        self.http.updates = [[{"update_id": 10, "message": msg(7, "old")["message"]}], [], [{**msg(7, "/help"), "update_id": 11}]]
        g.poll_once()                                   # backlog fetch (offset -1), then an empty long poll
        self.assertEqual(self.texts(), [])
        self.assertEqual(g.offset, 11)
        g.poll_once()
        self.assertEqual(g.offset, 12)
        self.assertIn("Jade gateway", self.texts()[-1])
        gets = self.http.tg("getUpdates")
        self.assertEqual(gets[0]["offset"], -1)
        self.assertEqual(gets[1]["offset"], 11)

    def test_conflict_removes_webhook(self):
        g = self.make()
        g.offset = 0
        self.http.fail["getUpdates"] = (409, {"ok": False, "error_code": 409, "description": "webhook is active"})
        g.poll_once()
        self.assertEqual(len(self.http.tg("deleteWebhook")), 1)

    def test_bad_token_stops_the_loop(self):
        g = self.make()
        self.http.fail["getMe"] = (401, {"ok": False, "error_code": 401, "description": "Unauthorized"})
        with self.assertRaises(gw.TelegramError):
            g.run(threading.Event())

    def test_run_stops_cleanly_and_closes_chats(self):
        g = self.make()
        stop = threading.Event()
        g.handle_update(msg(7, "hi"))
        eng = self.engines[-1]
        orig = g.poll_once
        g.poll_once = lambda: (stop.set(), 0)[1]
        g.run(stop)
        g.poll_once = orig
        g.shutdown()
        self.assertFalse(eng.alive)
        self.assertEqual([e for e in self.events if e["event"] == "gateway_status"][-1]["state"], "stopped")


class CliAndEngine(unittest.TestCase):
    def test_apply_set_validates(self):
        raw = gateway_cmd.apply_set({}, "auto", "on")
        self.assertTrue(raw["telegram"]["auto"])
        raw = gateway_cmd.apply_set(raw, "slack", "https://hooks.slack.com/services/T/B/X")
        self.assertEqual(raw["webhooks"]["slack"], "https://hooks.slack.com/services/T/B/X")
        for k, v in [("slack", "https://evil.test/x"), ("telegram-token", "nope"), ("root", "/definitely/not/here"), ("auto", "maybe"), ("bogus", "x")]:
            with self.assertRaises(gw.GatewayError):
                gateway_cmd.apply_set({}, k, v)

    def test_cli_allow_set_show_roundtrip(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.dict("os.environ", {"JADE_CONFIG_DIR": d, "JADE_TELEGRAM_TOKEN": ""}):
            out, err = io.StringIO(), io.StringIO()
            with redirect_stdout(out), redirect_stderr(err):
                self.assertEqual(app.main(["gateway", "allow", "123"]), 0)
                self.assertEqual(app.main(["gateway", "set", "telegram-token", TOKEN]), 0)
                self.assertEqual(app.main(["gateway", "show"]), 0)
                self.assertEqual(app.main(["gateway", "deny", "123"]), 0)
                self.assertEqual(app.main(["gateway", "allow", "abc"]), 2)
            shown = out.getvalue()
            self.assertIn('"id": 123', shown)
            self.assertNotIn(TOKEN, shown)
            self.assertEqual(gw.normalize_config(gw.load_config_file())["telegram"]["allow"], [])

    def test_serve_accepts_the_telegram_tag_only(self):
        src = (ROOT / "cli" / "jade_cli" / "serve.py").read_text(encoding="utf-8")
        self.assertIn('("scheduled", "telegram")', src)
        self.assertEqual(serve.Server.do_start_session.__name__, "do_start_session")


class RealEngine(GatewayCase):
    """The real `jade serve --jsonl` child with the recorded fake codex backend: the session ends up in the history tagged telegram."""

    def test_message_round_trip_and_history_tag(self):
        import os, time
        cfgdir = self.root / "cfg"
        cfgdir.mkdir()
        fake = str(ROOT / "tests" / "fake_backend.py")
        (cfgdir / "config.json").write_text(json.dumps({"backends": {n: {"path": fake} for n in ("claude", "codex", "kiro")}}))
        env = {"JADE_CONFIG_DIR": str(cfgdir), "NO_COLOR": "1", "FAKE_LOG": str(self.root / "fake.log"), "FAKE_LOGGED": "1", "FAKE_MODE": "ok", "FAKE_KIND": "codex"}
        proj = self.root / "proj"
        proj.mkdir()
        with mock.patch.dict(os.environ, env):
            g = gw.Gateway(cfg(proj, telegram={"backend": "codex"}), emit=self.events.append, http=self.http)
            g.handle_update(msg(7, "say hi"))
            end = time.time() + 40
            while time.time() < end and "JADE ONLINE" not in " ".join(self.texts() + [b["text"] for b in self.http.tg("editMessageText")]):
                time.sleep(0.2)
            self.assertIn("JADE ONLINE", " ".join(self.texts() + [b["text"] for b in self.http.tg("editMessageText")]))
            g.shutdown()
        files = list((cfgdir / "history").glob("*.json"))
        self.assertEqual(len(files), 1)
        self.assertIn("telegram", json.loads(files[0].read_text(encoding="utf-8")).get("tags", []))

if __name__ == "__main__":
    unittest.main()
