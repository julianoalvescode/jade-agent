from .anthropic import AnthropicProvider
from .base import Provider, ProviderError, Response, Usage
from .compat import CustomProvider, OpenRouterProvider
from .gemini import GeminiProvider
from .ollama import OllamaProvider
from .openai import OpenAIProvider

PROVIDERS = {"anthropic": AnthropicProvider, "openai": OpenAIProvider, "openrouter": OpenRouterProvider, "custom": CustomProvider,
             "ollama": OllamaProvider, "gemini": GeminiProvider}


def make_provider(name: str, key: str, model: str, base_url: str = "", max_tokens: int = 4096) -> Provider:
    if name not in PROVIDERS:
        raise ProviderError(f"unknown provider '{name}' (use: {', '.join(PROVIDERS)})")
    return PROVIDERS[name](key, model, base_url, max_tokens)


__all__ = ["make_provider", "Provider", "ProviderError", "Response", "Usage", "PROVIDERS"]
