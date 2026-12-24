"""OpenAI-compatible providers: OpenRouter and a custom endpoint (LM Studio, vLLM, Together, Groq, DeepSeek, xAI, Mistral, ...)."""
from __future__ import annotations

from .base import ProviderError
from .openai import OpenAIProvider

OPENROUTER_BASE = "https://openrouter.ai/api/v1"


class OpenRouterProvider(OpenAIProvider):
    """OpenRouter: one key, many models. Asks for usage accounting so the real cost comes back with each answer."""

    name = "openrouter"

    def url(self) -> str:
        return (self.base_url or OPENROUTER_BASE).rstrip("/") + "/chat/completions"

    def headers(self) -> dict:
        return {**super().headers(), "HTTP-Referer": "https://github.com/julianoalvescode/jade-agent", "X-Title": "Jade"}

    def build_body(self, system: list, messages: list, tools: list) -> dict:
        body = super().build_body(system, messages, tools)
        body["usage"] = {"include": True}
        return body


class CustomProvider(OpenAIProvider):
    """Any server that speaks /chat/completions. The base URL is required; the key is optional (local servers)."""

    name = "custom"

    def url(self) -> str:
        if not self.base_url:
            raise ProviderError("the custom provider needs a base URL, for example http://127.0.0.1:1234/v1")
        return self.base_url.rstrip("/") + "/chat/completions"
