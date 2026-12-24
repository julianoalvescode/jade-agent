"""Ollama (local): /api/chat with newline-delimited JSON streaming and tool calling. No key, no cost."""
from __future__ import annotations

import json

from .base import Provider, ProviderError, Response, Usage, open_stream

DEFAULT_BASE = "http://127.0.0.1:11434"


def to_ollama_messages(system: list, messages: list) -> list:
    out = [{"role": "system", "content": "\n\n".join(p["text"] for p in system)}]
    names: dict[str, str] = {}
    for m in messages:
        content = m["content"]
        if isinstance(content, str):
            out.append({"role": m["role"], "content": content})
            continue
        text = "".join(b.get("text", "") for b in content if b.get("type") == "text")
        if m["role"] == "assistant":
            calls = []
            for b in content:
                if b.get("type") == "tool_use":
                    names[b["id"]] = b["name"]
                    calls.append({"function": {"name": b["name"], "arguments": b.get("input", {})}})
            msg = {"role": "assistant", "content": text}
            if calls:
                msg["tool_calls"] = calls
            out.append(msg)
        else:
            for b in content:
                if b.get("type") == "tool_result":
                    out.append({"role": "tool", "tool_name": names.get(b["tool_use_id"], ""), "content": str(b.get("content", ""))})
            if text:
                out.append({"role": "user", "content": text})
    return out


class OllamaProvider(Provider):
    name = "ollama"

    def url(self) -> str:
        return (self.base_url or DEFAULT_BASE).rstrip("/") + "/api/chat"

    def build_body(self, system: list, messages: list, tools: list) -> dict:
        body = {"model": self.model, "stream": True, "messages": to_ollama_messages(system, messages),
                "options": {"num_predict": self.max_tokens}}
        if tools:
            body["tools"] = [{"type": "function", "function": {"name": t["name"], "description": t["description"], "parameters": t["input_schema"]}}
                             for t in tools]
        return body

    def stream(self, system, messages, tools, on_text=None) -> Response:
        resp = open_stream(self.url(), {"Accept": "application/x-ndjson"}, self.build_body(system, messages, tools), check=False)
        out, usage, text, calls, reason = Response(), Usage(), "", [], None
        try:
            for raw in resp:
                line = raw.decode("utf-8", "replace").strip() if isinstance(raw, bytes) else raw.strip()
                if not line:
                    continue
                try:
                    d = json.loads(line)
                except ValueError:
                    continue
                if d.get("error"):
                    raise ProviderError("stream error: " + str(d["error"])[:300])
                msg = d.get("message") or {}
                if msg.get("content"):
                    text += msg["content"]
                    if on_text:
                        on_text(msg["content"])
                for tc in msg.get("tool_calls") or []:
                    fn = tc.get("function") or {}
                    args = fn.get("arguments") or {}
                    if isinstance(args, str):
                        try:
                            args = json.loads(args or "{}")
                        except ValueError:
                            args = {}
                    calls.append({"name": fn.get("name", ""), "args": args})
                if d.get("done"):
                    usage.input_tokens = d.get("prompt_eval_count", 0) or 0
                    usage.output_tokens = d.get("eval_count", 0) or 0
                    reason = d.get("done_reason")
                    break
        finally:
            close = getattr(resp, "close", None)
            if close:
                close()
        if text:
            out.content.append({"type": "text", "text": text})
        for i, c in enumerate(calls):
            out.content.append({"type": "tool_use", "id": f"call_{i}_{c['name']}", "name": c["name"], "input": c["args"]})
        out.stop_reason = "tool_use" if calls else {"length": "max_tokens"}.get(reason or "", "end_turn")
        out.usage = usage
        return out
