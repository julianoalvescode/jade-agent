"""OpenAI-compatible Chat Completions (OpenAI, Azure OpenAI, local servers via base_url)."""
from __future__ import annotations

import json

from .base import Provider, ProviderError, Response, Usage, open_stream, sse_events


def to_openai_messages(system: list, messages: list) -> list:
    out = [{"role": "system", "content": "\n\n".join(p["text"] for p in system)}]
    for m in messages:
        content = m["content"]
        if isinstance(content, str):
            out.append({"role": m["role"], "content": content})
            continue
        if m["role"] == "assistant":
            text = "".join(b.get("text", "") for b in content if b.get("type") == "text")
            calls = [
                {"id": b["id"], "type": "function", "function": {"name": b["name"], "arguments": json.dumps(b.get("input", {}))}}
                for b in content
                if b.get("type") == "tool_use"
            ]
            msg = {"role": "assistant", "content": text or None}
            if calls:
                msg["tool_calls"] = calls
            out.append(msg)
        else:
            text = "".join(b.get("text", "") for b in content if b.get("type") == "text")
            for b in content:
                if b.get("type") == "tool_result":
                    out.append({"role": "tool", "tool_call_id": b["tool_use_id"], "content": str(b.get("content", ""))})
            if text:
                out.append({"role": "user", "content": text})
    return out


class OpenAIProvider(Provider):
    name = "openai"

    def url(self) -> str:
        return (self.base_url or "https://api.openai.com/v1").rstrip("/") + "/chat/completions"

    def headers(self) -> dict:
        headers = {"Accept": "text/event-stream"}
        if not self.key:  # keyless local servers (LM Studio, vLLM, Ollama /v1)
            return headers
        if "openai.azure.com" in (self.base_url or ""):
            headers["api-key"] = self.key
        else:
            headers["Authorization"] = "Bearer " + self.key
        return headers

    def build_body(self, system: list, messages: list, tools: list) -> dict:
        body = {
            "model": self.model,
            "max_tokens": self.max_tokens,
            "stream": True,
            "stream_options": {"include_usage": True},
            "messages": to_openai_messages(system, messages),
        }
        if tools:
            body["tools"] = [
                {"type": "function", "function": {"name": t["name"], "description": t["description"], "parameters": t["input_schema"]}}
                for t in tools
            ]
        return body

    def stream(self, system, messages, tools, on_text=None) -> Response:
        resp = open_stream(self.url(), self.headers(), self.build_body(system, messages, tools), check=bool(self.key))
        out = Response()
        usage = Usage()
        text = ""
        calls: dict[int, dict] = {}
        finish = None
        try:
            for _ev, data in sse_events(resp):
                if data.strip() == "[DONE]":
                    break
                try:
                    d = json.loads(data)
                except ValueError:
                    continue
                if d.get("error"):
                    raise ProviderError("stream error: " + json.dumps(d["error"])[:300])
                if d.get("usage"):
                    u = d["usage"]
                    usage.input_tokens = u.get("prompt_tokens", 0)
                    usage.output_tokens = u.get("completion_tokens", 0)
                    usage.cache_read = (u.get("prompt_tokens_details") or {}).get("cached_tokens", 0)
                    if isinstance(u.get("cost"), (int, float)):  # OpenRouter reports the real cost
                        usage.cost = float(u["cost"])
                for ch in d.get("choices", []):
                    delta = ch.get("delta", {})
                    if delta.get("content"):
                        text += delta["content"]
                        if on_text:
                            on_text(delta["content"])
                    for tc in delta.get("tool_calls") or []:
                        c = calls.setdefault(tc.get("index", 0), {"id": None, "name": "", "args": ""})
                        c["id"] = tc.get("id") or c["id"]
                        fn = tc.get("function", {})
                        c["name"] += fn.get("name") or ""
                        c["args"] += fn.get("arguments") or ""
                    finish = ch.get("finish_reason") or finish
        finally:
            close = getattr(resp, "close", None)
            if close:
                close()
        if text:
            out.content.append({"type": "text", "text": text})
        for i in sorted(calls):
            c = calls[i]
            try:
                args = json.loads(c["args"] or "{}")
            except ValueError:
                args = {}
            out.content.append({"type": "tool_use", "id": c["id"] or f"call_{i}", "name": c["name"], "input": args})
        out.stop_reason = {"tool_calls": "tool_use", "stop": "end_turn", "length": "max_tokens"}.get(finish or "stop", finish or "end_turn")
        out.usage = usage
        return out
