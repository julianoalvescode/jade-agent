"""Google Gemini: generateContent over server-sent events, with function calling. The key goes in a header, never in the URL."""
from __future__ import annotations

import json

from .base import Provider, ProviderError, Response, Usage, open_stream, sse_events

DEFAULT_BASE = "https://generativelanguage.googleapis.com/v1beta"
_SCHEMA_KEYS = {"type", "description", "properties", "required", "items", "enum", "format", "nullable"}


def clean_schema(s):
    """Gemini accepts only a subset of JSON Schema; drop the rest (additionalProperties, $schema, default, ...)."""
    if isinstance(s, list):
        return [clean_schema(x) for x in s]
    if not isinstance(s, dict):
        return s
    out = {}
    for k, v in s.items():
        if k not in _SCHEMA_KEYS:
            continue
        if k == "properties" and isinstance(v, dict):
            out[k] = {name: clean_schema(sub) for name, sub in v.items()}
        elif k == "type" and isinstance(v, list):  # ["string", "null"]
            real = [t for t in v if t != "null"]
            out[k] = real[0] if real else "string"
            if "null" in v:
                out["nullable"] = True
        else:
            out[k] = clean_schema(v) if k == "items" else v
    return out


def to_gemini_contents(messages: list) -> list:
    out = []
    names: dict[str, str] = {}
    for m in messages:
        content = m["content"]
        if isinstance(content, str):
            out.append({"role": "model" if m["role"] == "assistant" else "user", "parts": [{"text": content}]})
            continue
        parts = []
        if m["role"] == "assistant":
            for b in content:
                if b.get("type") == "text" and b.get("text"):
                    parts.append({"text": b["text"]})
                elif b.get("type") == "tool_use":
                    names[b["id"]] = b["name"]
                    p = {"functionCall": {"name": b["name"], "args": b.get("input", {})}}
                    if b.get("_gemini_sig"):  # Gemini 3 wants its thought signature back with the call
                        p["thoughtSignature"] = b["_gemini_sig"]
                    parts.append(p)
            role = "model"
        else:
            for b in content:
                if b.get("type") == "tool_result":
                    key = "error" if b.get("is_error") else "output"
                    parts.append({"functionResponse": {"name": names.get(b["tool_use_id"], "tool"), "response": {key: str(b.get("content", ""))}}})
                elif b.get("type") == "text" and b.get("text"):
                    parts.append({"text": b["text"]})
            role = "user"
        if parts:
            out.append({"role": role, "parts": parts})
    return out


class GeminiProvider(Provider):
    name = "gemini"

    def url(self) -> str:
        model = self.model[len("models/"):] if self.model.startswith("models/") else self.model
        return f"{(self.base_url or DEFAULT_BASE).rstrip('/')}/models/{model}:streamGenerateContent?alt=sse"

    def build_body(self, system: list, messages: list, tools: list) -> dict:
        body = {"contents": to_gemini_contents(messages), "generationConfig": {"maxOutputTokens": self.max_tokens}}
        sys_text = "\n\n".join(p["text"] for p in system)
        if sys_text:
            body["systemInstruction"] = {"parts": [{"text": sys_text}]}
        if tools:
            decls = []
            for t in tools:
                d = {"name": t["name"], "description": t["description"]}
                params = clean_schema(t["input_schema"])
                if params.get("properties"):  # an empty object schema is rejected
                    d["parameters"] = params
                decls.append(d)
            body["tools"] = [{"functionDeclarations": decls}]
        return body

    def stream(self, system, messages, tools, on_text=None) -> Response:
        if not self.key:
            raise ProviderError("no Gemini API key (set GEMINI_API_KEY)")
        resp = open_stream(self.url(), {"Accept": "text/event-stream", "x-goog-api-key": self.key}, self.build_body(system, messages, tools))
        out, usage, text, calls, finish = Response(), Usage(), "", [], None
        try:
            for _ev, data in sse_events(resp):
                try:
                    d = json.loads(data)
                except ValueError:
                    continue
                if d.get("error"):
                    raise ProviderError("stream error: " + json.dumps(d["error"])[:300])
                um = d.get("usageMetadata")
                if um:
                    usage.input_tokens = um.get("promptTokenCount", 0) or 0
                    usage.output_tokens = (um.get("candidatesTokenCount", 0) or 0) + (um.get("thoughtsTokenCount", 0) or 0)
                    usage.cache_read = um.get("cachedContentTokenCount", 0) or 0
                for cand in d.get("candidates") or []:
                    for part in (cand.get("content") or {}).get("parts") or []:
                        if part.get("text") and not part.get("thought"):
                            text += part["text"]
                            if on_text:
                                on_text(part["text"])
                        fc = part.get("functionCall")
                        if fc:
                            calls.append({"name": fc.get("name", ""), "args": fc.get("args") or {}, "sig": part.get("thoughtSignature")})
                    finish = cand.get("finishReason") or finish
            if not text and not calls and finish in ("SAFETY", "RECITATION", "PROHIBITED_CONTENT", "BLOCKLIST"):
                raise ProviderError(f"Gemini blocked the answer ({finish})")
        finally:
            close = getattr(resp, "close", None)
            if close:
                close()
        if text:
            out.content.append({"type": "text", "text": text})
        for i, c in enumerate(calls):
            block = {"type": "tool_use", "id": f"call_{i}_{c['name']}", "name": c["name"], "input": c["args"]}
            if c["sig"]:
                block["_gemini_sig"] = c["sig"]
            out.content.append(block)
        out.stop_reason = "tool_use" if calls else {"MAX_TOKENS": "max_tokens"}.get(finish or "", "end_turn")
        out.usage = usage
        return out
