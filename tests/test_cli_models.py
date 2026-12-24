"""Providers beyond Anthropic/OpenAI, the model picker core and per-role routes. A fake local HTTP server speaks each wire format."""
import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))

from jade_cli import config as cfgmod  # noqa: E402
from jade_cli import models  # noqa: E402
from jade_cli.agent import Agent  # noqa: E402
from jade_cli.providers import PROVIDERS, ProviderError, make_provider  # noqa: E402
from jade_cli.providers import base as pbase  # noqa: E402
from jade_cli.providers.base import Usage  # noqa: E402
from jade_cli.providers.gemini import clean_schema  # noqa: E402
from jade_cli.serve_models import ModelsMixin  # noqa: E402

KEY = "sk-or-v1-" + "a1b2c3d4e5f6a7b8c9d0e1f2"
GKEY = "AIza" + "SyA1b2C3d4E5f6G7h8I9j0K1l2M3"
TOOLS = [{"name": "read_file", "description": "Read a file", "input_schema": {
    "type": "object", "properties": {"path": {"type": "string"}, "format": {"type": "string"}}, "required": ["path"], "additionalProperties": False}}]
SYSTEM = [{"type": "text", "text": "You are Jade."}]


def sse(*items):
    return "".join("data: " + (i if isinstance(i, str) else json.dumps(i)) + "\n\n" for i in items).encode()


class Fake:
    """One HTTP server per test class. `script` maps (method, path-prefix) to a list of (status, content-type, body) answers."""

    def __init__(self):
        self.requests = []
        self.answers = {}
        fake = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _serve(self, method):
                n = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(n) or b"null") if n else None
                fake.requests.append({"method": method, "path": self.path, "headers": {k.lower(): v for k, v in self.headers.items()}, "body": body})
                for (m, prefix), queue in fake.answers.items():
                    if m == method and self.path.startswith(prefix) and queue:
                        status, ctype, data = queue.pop(0) if len(queue) > 1 else queue[0]
                        self.send_response(status)
                        self.send_header("Content-Type", ctype)
                        self.send_header("Content-Length", str(len(data)))
                        self.end_headers()
                        self.wfile.write(data)
                        return
                self.send_response(404)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def do_POST(self):
                self._serve("POST")

            def do_GET(self):
                self._serve("GET")

        self.server = HTTPServer(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def on(self, method, prefix, *answers):
        self.answers[(method, prefix)] = list(answers)

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def tool_result_turn(tool_id, text="file text"):
    return [{"role": "user", "content": "read a.txt"},
            {"role": "assistant", "content": [{"type": "text", "text": "ok"}, {"type": "tool_use", "id": tool_id, "name": "read_file", "input": {"path": "a.txt"}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tool_id, "content": text}]}]


class Base(unittest.TestCase):
    def setUp(self):
        self.fake = Fake()
        self.addCleanup(self.fake.close)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        p = mock.patch.dict(os.environ, {"JADE_CONFIG_DIR": self.tmp.name})
        p.start()
        self.addCleanup(p.stop)
        for n in ("JADE_API_KEY", "OPENROUTER_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "JADE_CUSTOM_API_KEY", "OPENAI_COMPAT_API_KEY"):
            os.environ.pop(n, None)
        s = mock.patch.object(pbase, "_sleep", lambda s: None)
        s.start()
        self.addCleanup(s.stop)


class OpenAICompat(Base):
    def chat_stream(self, cost=None):
        usage = {"prompt_tokens": 11, "completion_tokens": 4}
        if cost is not None:
            usage["cost"] = cost
        return (200, "text/event-stream", sse(
            {"choices": [{"delta": {"content": "Hel"}}]},
            {"choices": [{"delta": {"content": "lo", "tool_calls": [{"index": 0, "id": "call_9", "function": {"name": "read_file", "arguments": '{"pa'}}]}}]},
            {"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {"arguments": 'th": "a.txt"}'}}]}, "finish_reason": "tool_calls"}]},
            {"choices": [], "usage": usage}, "[DONE]"))

    def test_custom_endpoint_streams_and_round_trips_a_tool_call(self):
        self.fake.on("POST", "/v1/chat/completions", self.chat_stream(), (200, "text/event-stream", sse(
            {"choices": [{"delta": {"content": "done"}, "finish_reason": "stop"}]}, "[DONE]")))
        p = make_provider("custom", "local-key", "my-model", self.fake.url + "/v1", 256)
        seen = []
        r = p.stream(SYSTEM, [{"role": "user", "content": "read a.txt"}], TOOLS, on_text=seen.append)
        self.assertEqual("".join(seen), "Hello")
        self.assertEqual(r.stop_reason, "tool_use")
        self.assertEqual(r.tool_uses[0]["input"], {"path": "a.txt"})
        self.assertEqual((r.usage.input_tokens, r.usage.output_tokens), (11, 4))
        first = self.fake.requests[0]
        self.assertEqual(first["headers"]["authorization"], "Bearer local-key")
        self.assertEqual(first["body"]["model"], "my-model")
        self.assertEqual(first["body"]["tools"][0]["function"]["name"], "read_file")
        r2 = p.stream(SYSTEM, tool_result_turn("call_9"), TOOLS)
        self.assertEqual(r2.text, "done")
        msgs = self.fake.requests[1]["body"]["messages"]
        self.assertEqual(msgs[-1], {"role": "tool", "tool_call_id": "call_9", "content": "file text"})
        self.assertEqual(msgs[-2]["tool_calls"][0]["function"]["arguments"], '{"path": "a.txt"}')

    def test_custom_needs_a_base_url_and_no_key_sends_no_auth_header(self):
        with self.assertRaises(ProviderError):
            make_provider("custom", "", "m", "", 10).stream(SYSTEM, [{"role": "user", "content": "x"}], [])
        self.fake.on("POST", "/v1/chat/completions", (200, "text/event-stream", sse({"choices": [{"delta": {"content": "ok"}, "finish_reason": "stop"}]}, "[DONE]")))
        make_provider("custom", "", "m", self.fake.url + "/v1", 10).stream(SYSTEM, [{"role": "user", "content": "x"}], [])
        self.assertNotIn("authorization", self.fake.requests[0]["headers"])

    def test_openrouter_asks_for_usage_and_reports_cost(self):
        self.fake.on("POST", "/api/v1/chat/completions", self.chat_stream(cost=0.0123))
        p = make_provider("openrouter", KEY, "openai/gpt-4o", self.fake.url + "/api/v1", 256)
        r = p.stream(SYSTEM, [{"role": "user", "content": "x"}], TOOLS)
        self.assertAlmostEqual(r.usage.cost, 0.0123)
        req = self.fake.requests[0]
        self.assertEqual(req["body"]["usage"], {"include": True})
        self.assertEqual(req["headers"]["x-title"], "Jade")
        # the provider's own cost wins over the price table
        sess = SimpleNamespace(cfg=cfgmod.load())
        a = Agent(p, sess, SYSTEM)
        a.usage.add(r.usage)
        self.assertAlmostEqual(a.cost, 0.0123)

    def test_retry_on_429_then_success_and_error_text_is_redacted(self):
        ok = (200, "text/event-stream", sse({"choices": [{"delta": {"content": "ok"}, "finish_reason": "stop"}]}, "[DONE]"))
        self.fake.on("POST", "/v1/chat/completions", (429, "application/json", b"{}"), ok)
        p = make_provider("custom", "k", "m", self.fake.url + "/v1", 10)
        self.assertEqual(p.stream(SYSTEM, [{"role": "user", "content": "x"}], []).text, "ok")
        self.assertEqual(len(self.fake.requests), 2)
        self.fake.requests.clear()
        leak = json.dumps({"error": {"message": f"Incorrect API key provided: {KEY}"}}).encode()
        self.fake.on("POST", "/v1/chat/completions", (401, "application/json", leak))
        with self.assertRaises(ProviderError) as cm:
            p.stream(SYSTEM, [{"role": "user", "content": "x"}], [])
        self.assertNotIn(KEY, str(cm.exception))
        self.assertIn("401", str(cm.exception))

    def test_a_key_is_never_sent_over_plain_http_to_a_remote_host(self):
        with self.assertRaises(ProviderError):
            make_provider("custom", "k", "m", "http://example.com/v1", 10).stream(SYSTEM, [{"role": "user", "content": "x"}], [])


class Ollama(Base):
    def test_chat_ndjson_with_tool_call_and_list(self):
        lines = [{"message": {"role": "assistant", "content": "Let me "}, "done": False},
                 {"message": {"role": "assistant", "content": "look.", "tool_calls": [{"function": {"name": "read_file", "arguments": {"path": "a.txt"}}}]}, "done": False},
                 {"message": {"role": "assistant", "content": ""}, "done": True, "done_reason": "stop", "prompt_eval_count": 30, "eval_count": 9}]
        final = [{"message": {"role": "assistant", "content": "all good"}, "done": True, "prompt_eval_count": 5, "eval_count": 2}]
        nd = lambda ls: "".join(json.dumps(x) + "\n" for x in ls).encode()  # noqa: E731
        self.fake.on("POST", "/api/chat", (200, "application/x-ndjson", nd(lines)), (200, "application/x-ndjson", nd(final)))
        self.fake.on("GET", "/api/tags", (200, "application/json", json.dumps({"models": [{"name": "llama3.2:3b"}, {"name": "qwen2.5-coder:7b"}]}).encode()))
        p = make_provider("ollama", "", "llama3.2:3b", self.fake.url, 128)
        seen = []
        r = p.stream(SYSTEM, [{"role": "user", "content": "read a.txt"}], TOOLS, on_text=seen.append)
        self.assertEqual("".join(seen), "Let me look.")
        self.assertEqual(r.tool_uses[0]["name"], "read_file")
        self.assertEqual((r.usage.input_tokens, r.usage.output_tokens), (30, 9))
        self.assertEqual(self.fake.requests[0]["body"]["options"], {"num_predict": 128})
        self.assertNotIn("authorization", self.fake.requests[0]["headers"])
        r2 = p.stream(SYSTEM, tool_result_turn(r.tool_uses[0]["id"]), TOOLS)
        self.assertEqual(r2.text, "all good")
        msgs = self.fake.requests[1]["body"]["messages"]
        self.assertEqual(msgs[-1], {"role": "tool", "tool_name": "read_file", "content": "file text"})
        self.assertEqual(msgs[-2]["tool_calls"][0]["function"]["arguments"], {"path": "a.txt"})
        self.assertEqual([m["id"] for m in models.list_models("ollama", base_url=self.fake.url)], ["llama3.2:3b", "qwen2.5-coder:7b"])
        st = models.status_of("ollama", base_url=self.fake.url)
        self.assertTrue(st["running"] and st["models"] == 2 and not st["key_set"])

    def test_not_running_is_reported(self):
        st = models.status_of("ollama", base_url="http://127.0.0.1:9")
        self.assertFalse(st["running"])
        self.assertTrue(st["error"])

    def test_ollama_cost_is_zero(self):
        p = make_provider("ollama", "", "llama3", "", 10)
        a = Agent(p, SimpleNamespace(cfg=cfgmod.load()), SYSTEM)
        a.usage.add(Usage(input_tokens=1_000_000, output_tokens=1_000_000))
        self.assertEqual(a.cost, 0.0)


class Gemini(Base):
    def test_generate_content_stream_and_function_calling(self):
        first = (200, "text/event-stream", sse(
            {"candidates": [{"content": {"role": "model", "parts": [{"text": "Checking "}]}}]},
            {"candidates": [{"content": {"role": "model", "parts": [{"functionCall": {"name": "read_file", "args": {"path": "a.txt"}}, "thoughtSignature": "sig-1"}]}, "finishReason": "STOP"}],
             "usageMetadata": {"promptTokenCount": 21, "candidatesTokenCount": 6}}))
        second = (200, "text/event-stream", sse({"candidates": [{"content": {"parts": [{"text": "It says hi."}]}, "finishReason": "STOP"}],
                                                  "usageMetadata": {"promptTokenCount": 40, "candidatesTokenCount": 5}}))
        self.fake.on("POST", "/v1beta/models/gemini-2.5-flash:streamGenerateContent", first, second)
        p = make_provider("gemini", GKEY, "gemini-2.5-flash", self.fake.url + "/v1beta", 300)
        seen = []
        r = p.stream(SYSTEM, [{"role": "user", "content": "read a.txt"}], TOOLS, on_text=seen.append)
        req = self.fake.requests[0]
        self.assertEqual(req["headers"]["x-goog-api-key"], GKEY)
        self.assertNotIn(GKEY, req["path"])  # the key is in a header, never in the URL
        self.assertEqual(req["body"]["systemInstruction"]["parts"][0]["text"], "You are Jade.")
        decl = req["body"]["tools"][0]["functionDeclarations"][0]
        self.assertNotIn("additionalProperties", decl["parameters"])
        self.assertIn("format", decl["parameters"]["properties"])  # a property called "format" is kept
        self.assertEqual("".join(seen), "Checking ")
        self.assertEqual(r.tool_uses[0]["input"], {"path": "a.txt"})
        self.assertEqual((r.usage.input_tokens, r.usage.output_tokens), (21, 6))
        r2 = p.stream(SYSTEM, tool_result_turn(r.tool_uses[0]["id"]) , TOOLS)
        self.assertEqual(r2.text, "It says hi.")
        contents = self.fake.requests[1]["body"]["contents"]
        self.assertEqual(contents[-1]["parts"][0]["functionResponse"], {"name": "read_file", "response": {"output": "file text"}})
        self.assertEqual(contents[-2]["role"], "model")
        self.assertEqual(contents[-2]["parts"][1]["functionCall"]["name"], "read_file")

    def test_thought_signature_round_trips_and_is_stripped_when_switching(self):
        self.fake.on("POST", "/v1beta/models/g:streamGenerateContent", (200, "text/event-stream", sse(
            {"candidates": [{"content": {"parts": [{"functionCall": {"name": "read_file", "args": {}}, "thoughtSignature": "S"}]}}]})))
        r = make_provider("gemini", GKEY, "g", self.fake.url + "/v1beta", 10).stream(SYSTEM, [{"role": "user", "content": "x"}], TOOLS)
        self.assertEqual(r.tool_uses[0]["_gemini_sig"], "S")
        msgs = [{"role": "assistant", "content": r.content}]
        models.sanitize_messages(msgs)
        self.assertNotIn("_gemini_sig", msgs[0]["content"][0])

    def test_blocked_answer_is_an_error_and_key_is_required(self):
        self.fake.on("POST", "/v1beta/models/g:streamGenerateContent", (200, "text/event-stream", sse({"candidates": [{"finishReason": "SAFETY"}]})))
        with self.assertRaises(ProviderError):
            make_provider("gemini", GKEY, "g", self.fake.url + "/v1beta", 10).stream(SYSTEM, [{"role": "user", "content": "x"}], [])
        with self.assertRaises(ProviderError):
            make_provider("gemini", "", "g", "", 10).stream(SYSTEM, [{"role": "user", "content": "x"}], [])

    def test_error_body_with_the_key_is_redacted(self):
        self.fake.on("POST", "/v1beta/models/g:streamGenerateContent", (400, "application/json", json.dumps({"error": {"message": f"API key not valid: {GKEY}"}}).encode()))
        with self.assertRaises(ProviderError) as cm:
            make_provider("gemini", GKEY, "g", self.fake.url + "/v1beta", 10).stream(SYSTEM, [{"role": "user", "content": "x"}], [])
        self.assertNotIn(GKEY, str(cm.exception))

    def test_list_models_keeps_generate_content_ones(self):
        self.fake.on("GET", "/v1beta/models", (200, "application/json", json.dumps({"models": [
            {"name": "models/gemini-2.5-pro", "supportedGenerationMethods": ["generateContent"]},
            {"name": "models/embedding-001", "supportedGenerationMethods": ["embedContent"]}]}).encode()))
        self.assertEqual(models.list_models("gemini", GKEY, self.fake.url + "/v1beta"), [{"id": "gemini-2.5-pro"}])
        self.assertEqual(self.fake.requests[0]["headers"]["x-goog-api-key"], GKEY)

    def test_schema_cleaning(self):
        s = clean_schema({"type": ["string", "null"], "default": 1, "$schema": "x"})
        self.assertEqual(s, {"type": "string", "nullable": True})


class Catalog(Base):
    def test_every_provider_has_catalog_info_and_key_envs(self):
        self.assertEqual(set(models.INFO), set(PROVIDERS))
        self.assertEqual(set(cfgmod.KEY_ENVS), set(PROVIDERS))

    def test_openrouter_list_has_prices(self):
        self.fake.on("GET", "/api/v1/models", (200, "application/json", json.dumps({"data": [
            {"id": "openai/gpt-4o", "pricing": {"prompt": "0.0000025", "completion": "0.00001"}}, {"id": "x/free"}]}).encode()))
        out = models.list_models("openrouter", KEY, self.fake.url + "/api/v1")
        self.assertEqual(out[0]["price"], [2.5, 10.0])
        self.assertNotIn("price", out[1])

    def test_status_never_contains_the_key(self):
        with mock.patch.dict(os.environ, {"OPENROUTER_API_KEY": KEY}):
            st = models.status_of("openrouter")
        self.assertTrue(st["key_set"])
        self.assertEqual(st["key_source"], "env:OPENROUTER_API_KEY")
        self.assertNotIn(KEY, json.dumps(st))

    def test_test_button_reports_ok_and_failure_without_the_key(self):
        self.fake.on("POST", "/v1/chat/completions", (200, "text/event-stream", sse({"choices": [{"delta": {"content": "OK"}, "finish_reason": "stop"}]}, "[DONE]")))
        res = models.test_provider("custom", "k", self.fake.url + "/v1", "m")
        self.assertTrue(res["ok"])
        self.assertEqual(res["text"], "OK")
        self.fake.on("POST", "/v1/chat/completions", (403, "application/json", f"nope {KEY}".encode()))
        res = models.test_provider("custom", KEY, self.fake.url + "/v1", "m")
        self.assertFalse(res["ok"])
        self.assertNotIn(KEY, json.dumps(res))

    def test_recents_keep_the_latest_first_without_duplicates(self):
        models.push_recent("ollama", "a")
        models.push_recent("gemini", "b")
        models.push_recent("ollama", "a")
        self.assertEqual(models.recents(), [{"provider": "ollama", "model": "a"}, {"provider": "gemini", "model": "b"}])


class Routes(Base):
    def rt(self, **kw):
        cfg = cfgmod.load()
        cfg.update(kw.pop("cfg", {}))
        base = dict(routes={}, keys={}, provider=None, agent=None, bridge=None, backend_name="api")
        base.update(kw)
        return SimpleNamespace(cfg=cfg, **base)

    def test_parse_route_validates(self):
        self.assertIsNone(models.parse_route({}))
        r = models.parse_route({"provider": "ollama", "model": "m", "max_parallel": "2", "max_cost": 0.5, "key": "k"})
        self.assertEqual((r["max_parallel"], r["max_cost"], r["key"]), (2, 0.5, "k"))
        for bad in ({"provider": "nope"}, {"max_parallel": 99}, {"max_cost": "x"}, {"max_tokens": -1}, "str"):
            with self.assertRaises(ValueError):
                models.parse_route(bad)
        self.assertEqual(models.parse_routes({"helper": {"model": "m"}, "other": {"model": "z"}}), {"helper": {"provider": "", "model": "m", "base_url": ""}})

    def test_route_provider_falls_back_to_the_session(self):
        session = make_provider("anthropic", "k", "claude-sonnet-4-5", "", 10)
        rt = self.rt()
        self.assertIs(models.route_provider(rt, "subagents", session), session)
        rt.routes = models.parse_routes({"subagents": {"provider": "ollama", "model": "llama3"}})
        p = models.route_provider(rt, "subagents", session)
        self.assertEqual((p.name, p.model), ("ollama", "llama3"))
        rt.routes = models.parse_routes({"subagents": {"provider": "gemini", "model": "g"}})  # no key: falls back
        self.assertIs(models.route_provider(rt, "subagents", session), session)
        rt.routes = models.parse_routes({"subagents": {"provider": "gemini", "model": "g", "key": GKEY}})
        self.assertEqual(models.route_provider(rt, "subagents", session).name, "gemini")
        rt.routes = models.parse_routes({"subagents": {"model": "claude-haiku-4-5"}})  # model only: same provider as the session
        self.assertEqual(models.route_provider(rt, "subagents", session).model, "claude-haiku-4-5")

    def test_routes_come_from_config_and_helper_is_none_without_a_route(self):
        rt = self.rt(cfg={"models": {"helper": {"provider": "ollama", "model": "tiny"}, "compare": {"max_parallel": 1}}})
        self.assertEqual(models.helper_provider(rt).model, "tiny")
        self.assertEqual(models.max_parallel(rt, True), 1)
        self.assertEqual(models.max_parallel(rt, False), 8)
        self.assertEqual(models.cap_agents(rt, 4), 4)
        self.assertIsNone(models.helper_provider(self.rt()))

    def test_role_budget_overrides_only_what_is_set(self):
        rt = self.rt(routes={"subagents": {"provider": "", "model": "m", "base_url": "", "max_cost": 0.25}})
        self.assertEqual(models.role_budget(rt, "subagents", 1000, 5.0), (1000, 0.25))
        self.assertEqual(models.role_budget(rt, "compare", 1000, 5.0), (1000, 5.0))

    def test_switch_changes_the_running_session_without_a_restart(self):
        old = make_provider("anthropic", "k", "claude-sonnet-4-5", "", 10)
        agent = SimpleNamespace(provider=old, price=(3.0, 15.0), messages=[{"role": "assistant", "content": [{"type": "tool_use", "id": "i", "name": "n", "input": {}, "_gemini_sig": "s"}]}])
        rt = self.rt(provider=old, agent=agent)
        models.switch(rt, "ollama", "llama3", self.fake.url)
        self.assertEqual((agent.provider.name, agent.provider.model, agent.price), ("ollama", "llama3", (0.0, 0.0)))
        self.assertIs(rt.provider, agent.provider)
        self.assertNotIn("_gemini_sig", agent.messages[0]["content"][0])
        self.assertEqual(rt.cfg["provider"], "ollama")
        self.assertEqual(models.recents()[0], {"provider": "ollama", "model": "llama3"})
        with self.assertRaises(ProviderError):
            models.switch(rt, "gemini", "g")  # no key

    def test_parse_spec(self):
        rt = self.rt()
        self.assertEqual(models.parse_spec(rt, "openrouter/anthropic/claude-sonnet-4.5"), ("openrouter", "anthropic/claude-sonnet-4.5"))
        self.assertEqual(models.parse_spec(rt, "ollama:llama3.2:3b"), ("ollama", "llama3.2:3b"))
        self.assertEqual(models.parse_spec(rt, "gpt-4o"), ("anthropic", "gpt-4o"))


class Serve(Base):
    def make(self):
        class S(ModelsMixin):
            replies = []

            def reply(self, rid, **kw):
                self.done.set()
                self.replies.append((rid, kw))

        s = S()
        s.done = threading.Event()
        return s

    def test_models_list_reports_status_and_models_without_echoing_keys(self):
        self.fake.on("GET", "/api/tags", (200, "application/json", json.dumps({"models": [{"name": "m1"}]}).encode()))
        s = self.make()
        s.do_models_list(1, {"providers": [{"id": "ollama", "base_url": self.fake.url}, {"id": "gemini", "key": GKEY, "base_url": "http://127.0.0.1:9"}]})
        self.assertTrue(s.done.wait(10))
        out = s.replies[0][1]["providers"]
        self.assertTrue(out[0]["running"])
        self.assertEqual(out[0]["models"], [{"id": "m1"}])
        self.assertTrue(out[1]["key_set"])
        self.assertTrue(out[1]["error"])  # server unreachable: the known models are listed instead
        self.assertIn({"id": "gemini-2.5-pro"}, out[1]["models"])
        self.assertNotIn(GKEY, json.dumps(s.replies))

    def test_models_requests_are_validated(self):
        s = self.make()
        for req in ({"providers": "x"}, {"providers": [{"id": "nope"}]}, {"providers": [{"id": "ollama", "key": 5}]}):
            with self.assertRaises(ValueError):
                s.do_models_list(1, req)
        with self.assertRaises(ValueError):
            s.do_models_test(1, {"provider": "nope"})


class Cli(Base):
    def test_model_route_and_use_write_config_without_keys(self):
        from jade_cli import app

        out = []
        con = SimpleNamespace(table=lambda *a, **k: out.append("table"), write=out.append, status=lambda k, t: out.append(f"{k}: {t}"))
        self.assertEqual(models.cmd_model(SimpleNamespace(sub="use", rest=["ollama/llama3"]), con), 0)
        self.assertEqual(models.cmd_model(SimpleNamespace(sub="route", rest=["helper", "ollama/tiny", "max_cost=0.1"]), con), 0)
        cfg = cfgmod.load()
        self.assertEqual((cfg["provider"], cfg["model"]), ("ollama", "llama3"))
        self.assertEqual(cfg["models"]["helper"], {"provider": "ollama", "model": "tiny", "max_cost": "0.1"})
        self.assertEqual(models.cmd_model(SimpleNamespace(sub="route", rest=["helper", "ollama/x", "max_parallel=99"]), con), 2)
        self.assertEqual(models.cmd_model(SimpleNamespace(sub="route", rest=["helper", "off"]), con), 0)
        self.assertNotIn("helper", cfgmod.load()["models"])
        self.assertEqual(models.cmd_model(SimpleNamespace(sub="list", rest=[]), con), 0)
        args = app.build_parser().parse_args(["model", "list", "ollama"])
        self.assertEqual((args.cmd, args.sub, args.rest), ("model", "list", ["ollama"]))
        self.assertEqual(app.build_parser().parse_args(["--provider", "gemini"]).provider, "gemini")


if __name__ == "__main__":
    unittest.main()
