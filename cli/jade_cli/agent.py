"""The agent loop: model call, tool execution, budget and failure limits."""
from __future__ import annotations

import json
import threading
import time
from dataclasses import dataclass, field

from . import config as cfgmod
from . import tools as toolmod
from .providers import ProviderError
from .providers.base import Usage
from .safety import redact


@dataclass
class Budget:
    max_tokens: int = 0  # 0 = unlimited
    max_cost: float = 0.0


@dataclass
class Result:
    status: str  # done | budget | max_iterations | repeated_failure | error | interrupted
    text: str = ""
    detail: str = ""


class LineWriter:
    """Streams text line by line so redaction never misses a key split across chunks."""

    def __init__(self, console):
        self.console = console
        self.buf = ""

    def feed(self, chunk: str) -> None:
        self.buf += chunk
        while "\n" in self.buf:
            line, self.buf = self.buf.split("\n", 1)
            self.console.write(line)

    def flush(self) -> None:
        if self.buf:
            self.console.write(self.buf)
            self.buf = ""


class Agent:
    def __init__(self, provider, sess, system: list, budget: Budget | None = None, max_iterations: int = 25, hud=None):
        self.provider = provider
        self.sess = sess
        self.system = system
        self.budget = budget or Budget()
        self.max_iterations = max_iterations
        self.hud = hud
        self.messages: list = []
        self.usage = Usage()
        self.transcript: list = []
        self.price = (0.0, 0.0) if getattr(provider, "name", "") == "ollama" else cfgmod.price_for(sess.cfg, provider.model)
        self.cancelled = threading.Event()
        self.notes: list[str] = []  # live steer: user notes injected before the next model call
        self.dangling = False  # a Ctrl+C left the last message unanswered: the next task continues that turn
        self.on_note = None

    def steer(self, text: str) -> None:
        self.notes.append(text)

    def _inject_notes(self) -> bool:
        """Fold pending steer notes into the last user message (keeps roles alternating). True when something was added."""
        if not self.notes:
            return False
        text = "Note from the user while you work: " + "\n".join(self.notes)
        self.notes.clear()
        last = self.messages[-1] if self.messages else None
        if last and last["role"] == "user":
            if isinstance(last["content"], str):
                last["content"] += "\n\n" + text
            else:
                last["content"] = [*last["content"], {"type": "text", "text": text}]
        else:
            self.messages.append({"role": "user", "content": text})
        self._log("user", text)
        if self.on_note:
            self.on_note(text)
        return True

    def cancel(self) -> None:
        """Stop after the current model call returns (the API call itself cannot be aborted)."""
        self.cancelled.set()

    # -- accounting -----------------------------------------------------
    @property
    def cost(self) -> float:
        pin, pout = self.price
        u = self.usage
        if u.cost > 0:  # the provider reported the real cost
            return u.cost
        return (u.input_tokens * pin + u.output_tokens * pout + u.cache_read * pin * 0.1 + u.cache_write * pin * 1.25) / 1_000_000

    def over_budget(self) -> str:
        b = self.budget
        if b.max_cost and self.cost >= b.max_cost:
            return f"cost budget reached (~${self.cost:.4f} >= ${b.max_cost:.4f}, estimate)"
        total = self.usage.input_tokens + self.usage.output_tokens
        if b.max_tokens and total >= b.max_tokens:
            return f"token budget reached ({total} >= {b.max_tokens})"
        return ""

    def state(self) -> dict:
        return {"tokens_in": self.usage.input_tokens, "tokens_out": self.usage.output_tokens, "cost": self.cost, "phase": self.sess.phase}

    def _log(self, role: str, content) -> None:
        self.transcript.append({"t": time.strftime("%Y-%m-%dT%H:%M:%S"), "role": role, "content": redact(json.dumps(content, default=str))[:20000]})

    def _append_task(self, task: str) -> None:
        """Add the user's message. After an interruption the correction joins the open user message (roles keep alternating)."""
        last = self.messages[-1] if self.messages else None
        if self.dangling and last and last["role"] == "user":
            if isinstance(last["content"], str):
                last["content"] += "\n\n" + task
            else:
                last["content"] = [*last["content"], {"type": "text", "text": task}]
        else:
            self.messages.append({"role": "user", "content": task})
        self.dangling = False

    def _close_open_tool_uses(self) -> None:
        """Ctrl+C can stop between a tool call and its result; the API needs a result for every call, so add 'interrupted'."""
        last = self.messages[-1] if self.messages else None
        if last and last["role"] == "assistant" and isinstance(last["content"], list):
            ids = [b["id"] for b in last["content"] if isinstance(b, dict) and b.get("type") == "tool_use"]
            if ids:
                self.messages.append({"role": "user", "content": [{"type": "tool_result", "tool_use_id": i, "is_error": True,
                                                                    "content": "interrupted by the user before this ran"} for i in ids]})
        self.dangling = True

    # -- loop -----------------------------------------------------------
    def run(self, task: str) -> Result:
        con = self.sess.console
        self.cancelled.clear()
        self._append_task(task)
        self._log("user", task)
        failures: dict[str, int] = {}
        tools = toolmod.schemas(self.sess.readonly, self.sess)
        try:
            for _ in range(self.max_iterations):
                if self.cancelled.is_set():
                    con.status("warn", "cancelled")
                    return Result("interrupted", detail="cancelled by user")
                why = self.over_budget()
                if why:
                    con.status("warn", why)
                    return Result("budget", detail=why)
                self._inject_notes()
                writer = LineWriter(con)
                try:
                    resp = self.provider.stream(self.system, self.messages, tools, on_text=writer.feed)
                except ProviderError as e:
                    writer.flush()
                    con.status("err", str(e))
                    return Result("error", detail=str(e))
                writer.flush()
                self.usage.add(resp.usage)
                self.messages.append({"role": "assistant", "content": resp.content})
                self._log("assistant", resp.content)
                if self.hud:
                    self.hud(self.state())
                uses = resp.tool_uses
                if not uses:
                    if self.notes:
                        continue  # a steer note arrived during this call: answer it too
                    if resp.stop_reason == "max_tokens":
                        con.status("warn", "model output hit max_tokens; raise max_tokens_out in config if the answer was cut")
                    return Result("done", resp.text)
                results = []
                for tu in uses:
                    args = tu.get("input") or {}
                    if hasattr(con, "tool_call"):
                        con.tool_call(tu["name"], redact(toolmod.args_json(args))[:300])
                    else:
                        con.write(con.c("magenta", "» ", bold=True) + con.c("cyan", tu["name"]) + con.c("gray", " " + redact(toolmod.args_json(args))[:120]))
                    text, is_err = toolmod.execute(self.sess, tu["name"], args)
                    key = tu["name"] + toolmod.args_json(args)
                    if is_err:
                        failures[key] = failures.get(key, 0) + 1
                        con.status("warn", text.splitlines()[0][:160])
                    results.append({"type": "tool_result", "tool_use_id": tu["id"], "is_error": is_err,
                                    "content": toolmod.wrap_untrusted(tu["name"], text)})
                    self._log("tool", {"name": tu["name"], "error": is_err, "out": text[:2000]})
                self.messages.append({"role": "user", "content": results})
                if any(n >= 2 for n in failures.values()):
                    msg = "stopped: two failed attempts at the same step"
                    con.status("err", msg)
                    return Result("repeated_failure", detail=msg)
            msg = f"stopped after {self.max_iterations} iterations"
            con.status("warn", msg)
            return Result("max_iterations", detail=msg)
        except KeyboardInterrupt:
            self._close_open_tool_uses()
            con.status("warn", "interrupted")
            return Result("interrupted", detail="interrupted by user")
