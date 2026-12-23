"""Anthropic Messages API: streaming SSE, tool use, prompt caching on the static prefix."""
from __future__ import annotations

import json

from .base import Provider, ProviderError, Response, Usage, open_stream, sse_events


class AnthropicProvider(Provider):
    name = "anthropic"

    def url(self) -> str:
        return (self.base_url or "https://api.anthropic.com").rstrip("/") + "/v1/messages"

    def build_body(self, system: list, messages: list, tools: list) -> dict:
        sys_blocks = []
        for part in system:
            blk = {"type": "text", "text": part["text"]}
            if part.get("cache"):
                blk["cache_control"] = {"type": "ephemeral"}
            sys_blocks.append(blk)
        body = {"model": self.model, "max_tokens": self.max_tokens, "stream": True, "system": sys_blocks, "messages": messages}
        if tools:
            body["tools"] = [{"name": t["name"], "description": t["description"], "input_schema": t["input_schema"]} for t in tools]
        return body

    def stream(self, system, messages, tools, on_text=None) -> Response:
        headers = {"x-api-key": self.key, "anthropic-version": "2023-06-01", "Accept": "text/event-stream"}
        resp = open_stream(self.url(), headers, self.build_body(system, messages, tools))
        out = Response()
        usage = Usage()
        blocks: dict[int, dict] = {}
        partial: dict[int, str] = {}
        try:
            for _ev, data in sse_events(resp):
                try:
                    d = json.loads(data)
                except ValueError:
                    continue
                t = d.get("type")
                if t == "message_start":
                    u = d.get("message", {}).get("usage", {})
                    usage.input_tokens += u.get("input_tokens", 0)
                    usage.cache_read += u.get("cache_read_input_tokens", 0)
                    usage.cache_write += u.get("cache_creation_input_tokens", 0)
                    usage.output_tokens += u.get("output_tokens", 0)
                elif t == "content_block_start":
                    cb = d.get("content_block", {})
                    i = d.get("index", 0)
                    if cb.get("type") == "tool_use":
                        blocks[i] = {"type": "tool_use", "id": cb.get("id"), "name": cb.get("name"), "input": {}}
                        partial[i] = ""
                    else:
                        blocks[i] = {"type": "text", "text": cb.get("text", "")}
                elif t == "content_block_delta":
                    i = d.get("index", 0)
                    delta = d.get("delta", {})
                    if delta.get("type") == "text_delta" and i in blocks:
                        blocks[i]["text"] += delta.get("text", "")
                        if on_text:
                            on_text(delta.get("text", ""))
                    elif delta.get("type") == "input_json_delta" and i in partial:
                        partial[i] += delta.get("partial_json", "")
                elif t == "content_block_stop":
                    i = d.get("index", 0)
                    if i in partial:
                        try:
                            blocks[i]["input"] = json.loads(partial[i] or "{}")
                        except ValueError:
                            blocks[i]["input"] = {}
                elif t == "message_delta":
                    out.stop_reason = d.get("delta", {}).get("stop_reason") or out.stop_reason
                    usage.output_tokens += d.get("usage", {}).get("output_tokens", 0)
                elif t == "error":
                    raise ProviderError("stream error: " + json.dumps(d.get("error", d))[:300])
        finally:
            close = getattr(resp, "close", None)
            if close:
                close()
        out.content = [blocks[i] for i in sorted(blocks)]
        out.usage = usage
        return out
