"""Any model, no lock-in: provider catalog, model listing, a connection test, recent models, per-role routes and `jade model`.

Roles that can have their own route (provider, model, limits), stored in config.json under "models":
  subagents  the sub-agents of parallel mode      compare  the runs of Compare (a target's own model still wins)
  helper     the cheap model for side questions, auto-review and other small helper calls
A route that is missing or unusable falls back to the session's own model. Keys are never written to config.json:
the CLI reads env vars (or the 0600 credentials file); the desktop app passes keys per session from its encrypted store.
"""
from __future__ import annotations

import json
import time
import urllib.error
import urllib.request

from . import config as cfgmod
from .providers import PROVIDERS, ProviderError, make_provider
from .providers.base import check_url
from .safety import redact

ROLES = ("subagents", "compare", "helper")

# id -> label, default base URL, local server (no key needed), a few well-known models for when the live list cannot be read
INFO = {
    "anthropic": {"label": "Anthropic", "base": "", "local": False,
                  "models": ["claude-sonnet-4-5", "claude-opus-4-5", "claude-haiku-4-5"]},
    "openai": {"label": "OpenAI", "base": "https://api.openai.com/v1", "local": False, "models": ["gpt-4o", "gpt-4o-mini"]},
    "openrouter": {"label": "OpenRouter", "base": "https://openrouter.ai/api/v1", "local": False,
                   "models": ["anthropic/claude-sonnet-4.5", "openai/gpt-4o", "google/gemini-2.5-flash", "deepseek/deepseek-chat"]},
    "custom": {"label": "Custom endpoint", "base": "", "local": False, "models": []},
    "ollama": {"label": "Ollama (local)", "base": "http://127.0.0.1:11434", "local": True, "models": []},
    "gemini": {"label": "Google Gemini", "base": "https://generativelanguage.googleapis.com/v1beta", "local": False,
               "models": ["gemini-2.5-pro", "gemini-2.5-flash"]},
}
assert set(INFO) == set(PROVIDERS)


def _http_get(url: str, headers: dict, timeout: float, key: str = "") -> object:
    if key:
        check_url(url)
    req = urllib.request.Request(url, headers={"Accept": "application/json", **headers})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read(4_000_000).decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        hint = {401: " (check your API key)", 403: " (key lacks access)", 404: " (URL not found)"}.get(e.code, "")
        raise ProviderError(f"HTTP {e.code}{hint}", e.code)
    except (urllib.error.URLError, TimeoutError, ConnectionError, ValueError) as e:
        raise ProviderError(f"cannot reach the server: {getattr(e, 'reason', e)}")


def base_for(name: str, base_url: str = "") -> str:
    return (base_url or INFO[name]["base"]).rstrip("/")


def list_models(name: str, key: str = "", base_url: str = "", timeout: float = 8.0) -> list[dict]:
    """Installed or available models as [{id, price?}]. Raises ProviderError when the server cannot be asked."""
    if name not in INFO:
        raise ProviderError(f"unknown provider '{name}'")
    base = base_for(name, base_url)
    if name == "ollama":
        d = _http_get(base + "/api/tags", {}, timeout)
        return [{"id": m["name"]} for m in (d.get("models") or []) if isinstance(m, dict) and m.get("name")]
    if name == "gemini":
        d = _http_get(base + "/models?pageSize=200", {"x-goog-api-key": key}, timeout, key)
        return [{"id": m["name"].removeprefix("models/")} for m in d.get("models", [])
                if "generateContent" in (m.get("supportedGenerationMethods") or [])]
    if name == "anthropic":
        d = _http_get("https://api.anthropic.com/v1/models?limit=100", {"x-api-key": key, "anthropic-version": "2023-06-01"}, timeout, key)
        return [{"id": m["id"]} for m in d.get("data", []) if m.get("id")]
    if not base:
        raise ProviderError("this provider needs a base URL")
    headers = {"Authorization": "Bearer " + key} if key else {}
    d = _http_get(base + "/models", headers, timeout, key)
    out = []
    for m in d.get("data", []) if isinstance(d, dict) else []:
        if not isinstance(m, dict) or not m.get("id"):
            continue
        item = {"id": m["id"]}
        pr = m.get("pricing")  # OpenRouter: USD per token, as strings
        if isinstance(pr, dict):
            try:
                item["price"] = [round(float(pr["prompt"]) * 1e6, 4), round(float(pr["completion"]) * 1e6, 4)]
            except (KeyError, TypeError, ValueError):
                pass
        out.append(item)
    return out


def key_for(rt, name: str) -> str:
    """Key of one provider: this session's own (the desktop app passes them) first, then env vars or the credentials file."""
    k = (getattr(rt, "keys", None) or {}).get(name)
    return k or cfgmod.resolve_key(name)[0] or ""


def status_of(name: str, cfg: dict | None = None, key: str | None = None, base_url: str = "") -> dict:
    """{id, label, key_set, key_source, local, configured}. Never contains the key. Local servers get `running` from a quick probe."""
    info = INFO[name]
    k, src = (key, "given") if key else cfgmod.resolve_key(name)
    base = base_url or ((cfg or {}).get("base_url") if (cfg or {}).get("provider") == name else "") or ""
    out = {"id": name, "label": info["label"], "local": info["local"], "key_set": bool(k), "key_source": src if k else "none",
           "needs_key": name not in cfgmod.NO_KEY, "base_url": base or info["base"]}
    if name in ("ollama", "custom") and (name == "ollama" or base):
        try:
            out["models"] = len(list_models(name, k or "", base, timeout=1.5))
            out["running"] = True
        except ProviderError as e:
            out["running"] = False
            out["error"] = str(e)
    return out


def test_provider(name: str, key: str = "", base_url: str = "", model: str = "") -> dict:
    """One tiny real request. Returns {ok, ms, text?, error?}; the error is redacted and never holds the key."""
    t0 = time.monotonic()
    try:
        if name not in PROVIDERS:
            raise ProviderError(f"unknown provider '{name}'")
        if not model:
            ms = []
            try:
                ms = list_models(name, key, base_url, timeout=6)
            except ProviderError:
                pass
            model = (ms[0]["id"] if ms else (INFO[name]["models"] or [""])[0])
        if not model:
            raise ProviderError("choose a model first")
        p = make_provider(name, key, model, base_url, 16)
        r = p.stream([{"type": "text", "text": "Reply with the single word OK."}], [{"role": "user", "content": "ping"}], [])
        return {"ok": True, "ms": int((time.monotonic() - t0) * 1000), "model": model, "text": redact(r.text)[:80]}
    except ProviderError as e:
        return {"ok": False, "ms": int((time.monotonic() - t0) * 1000), "error": str(e)[:300]}


# -- recent models ---------------------------------------------------------------------
def _recent_path():
    return cfgmod.config_dir() / "recent_models.json"


def recents(limit: int = 8) -> list[dict]:
    try:
        d = json.loads(_recent_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return [x for x in d if isinstance(x, dict) and x.get("provider") in INFO and isinstance(x.get("model"), str)][:limit]


def push_recent(provider: str, model: str) -> None:
    items = [x for x in recents(20) if not (x["provider"] == provider and x["model"] == model)]
    items.insert(0, {"provider": provider, "model": model})
    try:
        p = _recent_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(items[:8]), encoding="utf-8")
    except OSError:
        pass


# -- routes ----------------------------------------------------------------------------
def parse_route(raw) -> dict | None:
    """Validate one route. Returns None when it is empty or off. Raises ValueError on a bad value."""
    if not raw:
        return None
    if not isinstance(raw, dict):
        raise ValueError("a route must be an object")
    prov = raw.get("provider") or ""
    if prov and prov not in INFO:
        raise ValueError(f"unknown provider '{prov}'")
    out = {"provider": prov, "model": str(raw.get("model") or "")[:200], "base_url": str(raw.get("base_url") or "")[:300]}
    for k, typ, hi in (("max_tokens", int, 100_000_000), ("max_cost", float, 100_000.0), ("max_parallel", int, 8)):
        v = raw.get(k)
        if v in (None, "", 0, 0.0):
            continue
        try:
            n = typ(v)
        except (TypeError, ValueError):
            raise ValueError(f"{k} must be a number")
        if n < 0 or n > hi:
            raise ValueError(f"{k} is out of range")
        out[k] = n
    if raw.get("key"):
        out["key"] = str(raw["key"])[:500]  # runtime only; never persisted
    if not (out["model"] or out["provider"] or any(k in out for k in ("max_tokens", "max_cost", "max_parallel"))):
        return None
    return out


def parse_routes(raw) -> dict:
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise ValueError("routes must be an object")
    out = {}
    for role in ROLES:
        r = parse_route(raw.get(role))
        if r:
            out[role] = r
    return out


def route(rt, role: str) -> dict | None:
    """Session routes (desktop) win over config.json."""
    r = (getattr(rt, "routes", None) or {}).get(role)
    if r:
        return r
    try:
        return parse_route((rt.cfg.get("models") or {}).get(role))
    except (ValueError, AttributeError):
        return None


def route_provider(rt, role: str, fallback):
    """Provider for a role; `fallback` (usually the session's) when there is no route or it cannot be built."""
    r = route(rt, role)
    if not r or not (r["provider"] or r["model"]):
        return fallback
    name = r["provider"] or getattr(fallback, "name", "") or rt.cfg.get("provider")
    model = r["model"] or (fallback.model if fallback is not None and getattr(fallback, "name", "") == name else "")
    if name not in PROVIDERS or not model:
        return fallback
    same = fallback is not None and getattr(fallback, "name", "") == name  # same provider as the session: reuse its connection
    key = r.get("key") or (fallback.key if same else "") or key_for(rt, name)
    if not key and name not in cfgmod.NO_KEY:
        return fallback
    base = r["base_url"] or (fallback.base_url if same else (rt.cfg.get("base_url", "") if rt.cfg.get("provider") == name else ""))
    try:
        return make_provider(name, key, model, base, int(rt.cfg.get("max_tokens_out", 4096)))
    except ProviderError:
        return fallback


def helper_provider(rt):
    """The cheap helper model, or None when no helper route is set (callers then use the session's own AI)."""
    p = route_provider(rt, "helper", None)
    return p


def max_parallel(rt, compare: bool, default: int = 8) -> int:
    r = route(rt, "compare" if compare else "subagents")
    return int(r["max_parallel"]) if r and r.get("max_parallel") else default


def cap_agents(rt, n: int) -> int:
    return min(n, max_parallel(rt, False, n))


def role_budget(rt, role: str, tokens: int, cost: float) -> tuple[int, float]:
    r = route(rt, role)
    if not r:
        return tokens, cost
    return int(r.get("max_tokens") or tokens), float(r.get("max_cost") or cost)


def sanitize_messages(messages: list) -> None:
    """Drop provider-private keys (`_gemini_sig`) so a conversation can move to another provider."""
    for m in messages:
        if isinstance(m.get("content"), list):
            for b in m["content"]:
                if isinstance(b, dict):
                    for k in [k for k in b if k.startswith("_")]:
                        del b[k]


# -- switching the session's model ------------------------------------------------------
def parse_spec(rt, text: str) -> tuple[str, str]:
    """'provider/model', 'provider:model' or just 'model' (same provider) -> (provider, model)."""
    text = text.strip()
    for sep in ("/", ":"):
        head, _, tail = text.partition(sep)
        if tail and head in INFO:
            return head, tail
    return rt.cfg.get("provider", "anthropic"), text


def switch(rt, provider: str, model: str, base_url: str = "", key: str = "") -> None:
    """Change the session's model without a restart. Raises ProviderError when it cannot be built."""
    if provider not in PROVIDERS:
        raise ProviderError(f"unknown provider '{provider}'")
    if not model:
        raise ProviderError("choose a model")
    if rt.provider is not None and not key and not base_url and provider == rt.cfg.get("provider") and not rt.bridge \
            and getattr(rt, "backend_name", "api") == "api":  # same provider: only the model id changes, the connection stays
        rt.provider.model = rt.cfg["model"] = model
        if rt.agent is not None:
            rt.agent.price = (0.0, 0.0) if provider == "ollama" else cfgmod.price_for(rt.cfg, model)
        push_recent(provider, model)
        return
    if key:
        if not hasattr(rt, "keys") or rt.keys is None:
            rt.keys = {}
        rt.keys[provider] = key
    k = key_for(rt, provider)
    if not k and provider not in cfgmod.NO_KEY:
        raise ProviderError(f"no API key for '{provider}'. Set {cfgmod.KEY_ENVS[provider][0]}.")
    base = base_url or (rt.cfg.get("base_url", "") if rt.cfg.get("provider") == provider else "")
    prov = make_provider(provider, k, model, base, int(rt.cfg.get("max_tokens_out", 4096)))
    rt.cfg["provider"], rt.cfg["model"], rt.cfg["base_url"] = provider, model, base
    rt.provider = prov
    a = rt.agent
    if rt.bridge or getattr(rt, "backend_name", "api") != "api":  # was on a bridge CLI: move to the API path, fresh conversation
        rt.use_backend("api")
        if a is not None:
            rt.build_agent(getattr(rt, "brief", ""))
    elif a is not None:
        a.provider = prov
        a.price = (0.0, 0.0) if provider == "ollama" else cfgmod.price_for(rt.cfg, model)
        sanitize_messages(a.messages)
    push_recent(provider, model)


# -- CLI -------------------------------------------------------------------------------
def provider_rows(cfg: dict) -> list[dict]:
    rows = []
    for name in INFO:
        st = status_of(name, cfg)
        if st["local"] or st.get("running") is not None:
            state = "running" if st.get("running") else "not running"
        else:
            state = "key set (" + st["key_source"] + ")" if st["key_set"] else "no key"
        rows.append({"provider": name, "state": state, "base": st["base_url"], "status": st})
    return rows


def slash_model(rt, rest: str) -> None:
    """/model [list|<provider>/<model>|<model>|test]"""
    con = rt.console
    rest = rest.strip()
    cur = f"{rt.cfg.get('provider')}/{rt.provider.model if rt.provider else rt.cfg.get('model')}"
    if not rest:
        con.status("info", "model " + cur)
        for r in recents(5):
            con.write(f"  recent: {r['provider']}/{r['model']}")
        return
    if rest.split()[0] == "list":
        want = rest.split()[1] if len(rest.split()) > 1 else rt.cfg.get("provider")
        if want not in INFO:
            con.status("err", "providers: " + ", ".join(INFO))
            return
        try:
            for m in list_models(want, key_for(rt, want), rt.cfg.get("base_url", "") if rt.cfg.get("provider") == want else ""):
                con.write(f"  {want}/{m['id']}")
        except ProviderError as e:
            con.status("warn", f"{e}; known models: " + ", ".join(INFO[want]["models"] or ["(none)"]))
        return
    if rest == "test":
        res = test_provider(rt.cfg.get("provider"), key_for(rt, rt.cfg.get("provider")), rt.cfg.get("base_url", ""), rt.provider.model if rt.provider else rt.cfg.get("model"))
        con.status("ok" if res["ok"] else "err", f"{cur}: " + (f"answered in {res['ms']} ms" if res["ok"] else res["error"]))
        return
    provider, model = parse_spec(rt, rest)
    if rt.provider is None and provider == rt.cfg.get("provider"):  # not connected yet: remember the model for when it is
        rt.cfg["model"] = model
        con.status("info", "model " + model)
        return
    try:
        switch(rt, provider, model)
    except ProviderError as e:
        con.status("err", str(e))
        return
    con.status("ok", f"model {model} ({provider}, this session only; the conversation continues)")


def cmd_model(args, console) -> int:
    """jade model [list [provider]] | use <provider>/<model> | test [provider] | route <role> <provider/model|off> [--max-parallel n ...]"""
    cfg = cfgmod.load()
    sub = getattr(args, "sub", None) or "list"
    rest = list(getattr(args, "rest", []) or [])
    if sub == "list" and not rest:
        console.table("PROVIDERS", ["provider", "state", "base"], provider_rows(cfg), "cyan", ("state",))
        console.write(f"current: {cfg['provider']}/{cfg['model']}")
        for r in recents(5):
            console.write(f"recent:  {r['provider']}/{r['model']}")
        console.write("route:   " + (", ".join(f"{k}={v.get('provider') or '-'}/{v.get('model') or 'session'}" for k, v in
                                          ((k, parse_route((cfg.get('models') or {}).get(k))) for k in ROLES) if v) or "no sub-agent, compare or helper routes (all use the session model)"))
        return 0
    if sub == "list":
        name = rest[0]
        if name not in INFO:
            console.status("err", "providers: " + ", ".join(INFO))
            return 2
        try:
            for m in list_models(name, cfgmod.resolve_key(name)[0] or "", cfg.get("base_url", "") if cfg["provider"] == name else ""):
                console.write(f"{name}/{m['id']}" + (f"   ${m['price'][0]}/${m['price'][1]} per 1M tokens" if m.get("price") else ""))
        except ProviderError as e:
            console.status("err", str(e))
            return 1
        return 0
    if sub == "use":
        if not rest:
            console.status("err", "usage: jade model use <provider>/<model>")
            return 2
        rt = type("R", (), {"cfg": cfg})()
        provider, model = parse_spec(rt, rest[0])
        if provider not in INFO:
            console.status("err", "providers: " + ", ".join(INFO))
            return 2
        cfgmod.set_value("provider", provider)
        cfgmod.set_value("model", json.dumps(model))
        push_recent(provider, model)
        console.status("ok", f"default model is now {provider}/{model}")
        return 0
    if sub == "test":
        name = rest[0] if rest else cfg["provider"]
        if name not in INFO:
            console.status("err", "providers: " + ", ".join(INFO))
            return 2
        cur = name == cfg["provider"]
        res = test_provider(name, cfgmod.resolve_key(name)[0] or "", cfg.get("base_url", "") if cur else "", cfg["model"] if cur else "")
        console.status("ok" if res["ok"] else "err", f"{name}: " + (f"ok, {res['ms']} ms, model {res['model']}" if res["ok"] else res["error"]))
        return 0 if res["ok"] else 1
    if sub == "route":
        if len(rest) < 2 or rest[0] not in ROLES:
            console.status("err", "usage: jade model route <subagents|compare|helper> <provider>/<model>|off [max_parallel=N] [max_cost=USD] [max_tokens=N]")
            return 2
        role, spec, extra = rest[0], rest[1], rest[2:]
        data = dict(cfg.get("models") or {})
        if spec == "off":
            data.pop(role, None)
        else:
            rt = type("R", (), {"cfg": cfg})()
            provider, model = parse_spec(rt, spec)
            new = {"provider": provider, "model": model}
            for e in extra:
                k, _, v = e.partition("=")
                new[k] = v
            try:
                if not parse_route(new):
                    raise ValueError("empty route")
            except ValueError as e:
                console.status("err", str(e))
                return 2
            data[role] = {k: v for k, v in new.items() if v != ""}
        cfgmod.set_value("models", json.dumps(data))
        console.status("ok", f"{role} route " + ("removed" if spec == "off" else f"set to {spec}"))
        return 0
    console.status("err", "usage: jade model [list [provider]|use <provider>/<model>|test [provider]|route <role> <spec>|off]")
    return 2
