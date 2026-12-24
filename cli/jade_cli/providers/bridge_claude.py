"""Claude Code (`claude -p --output-format stream-json`), using the user's own Claude login."""
from __future__ import annotations

import json

from .bridge_base import Backend, Turn, summarize

MODES = {"read": "plan", "edit": "acceptEdits", "yolo": "bypassPermissions"}


class ClaudeBackend(Backend):
    name = "claude"
    label = "CLAUDE CODE"
    login_cmd = "claude auth login"
    bin_names = ("claude",)
    known_paths = ("~/.local/bin/claude.exe", "~/.local/bin/claude")
    account_env = "CLAUDE_CONFIG_DIR"  # another login = another config dir (Claude Code documents this variable)

    def login_state(self):
        code, out = self._probe(["auth", "status"])
        if code == 127:
            return None, "not installed"
        if code == 124:
            return None, "check timed out"
        try:
            data = json.loads(out[out.index("{"): out.rindex("}") + 1])
            return bool(data.get("loggedIn")), str(data.get("authMethod", ""))
        except ValueError:
            return None, "status unreadable"

    def build(self, prompt, system, session_id):
        a = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
             "--permission-mode", MODES[self.access], "--permission-prompts", "none"]
        if self.model:
            a += ["--model", self.model]
        if session_id:
            a += ["--resume", session_id]
        elif system:
            a += ["--append-system-prompt", system]
        return a, prompt  # the prompt goes through stdin, never on the command line

    def parse(self, o, t: Turn):
        ty = o.get("type")
        if o.get("session_id"):
            t.session_id = o["session_id"]
        if ty == "system" and o.get("subtype") == "init":
            t.model = o.get("model", t.model)
        elif ty == "stream_event":
            ev = o.get("event", {})
            if ev.get("type") == "content_block_delta" and ev.get("delta", {}).get("type") == "text_delta":
                t.streamed = True
                t.add_text(ev["delta"].get("text", ""))
            elif ev.get("type") == "content_block_start" and ev.get("content_block", {}).get("type") == "tool_use":
                cb = ev["content_block"]
                t.tool(cb.get("id"), cb.get("name", "tool"))
        elif ty == "rate_limit_event":  # the plan limit info Claude Code prints in stream-json; kept for the Usage page
            info = o.get("rate_limit_info") or {}
            if isinstance(info, dict):
                t.limits = {k: info[k] for k in ("status", "resetsAt", "rateLimitType", "utilization") if k in info}
        elif ty == "assistant":
            msg = o.get("message", {})
            for b in msg.get("content") or []:
                if b.get("type") == "text" and not t.streamed:
                    t.add_text(b.get("text", ""))
                elif b.get("type") == "tool_use":
                    t.announced.discard(b.get("id"))
                    t.tool(b.get("id"), b.get("name", "tool"), summarize(b.get("input")))
            t.end_message()
        elif ty == "result":
            u = o.get("usage", {}) or {}
            t.add_usage(in_tokens=u.get("input_tokens", 0) + u.get("cache_read_input_tokens", 0) + u.get("cache_creation_input_tokens", 0),
                        out_tokens=u.get("output_tokens", 0), cost_usd=o.get("total_cost_usd", 0))
            if o.get("is_error"):
                t.error = str(o.get("result") or o.get("error") or "claude reported an error")
                if "login" in t.error.lower():
                    t.error += "  -> run: " + self.login_cmd
            elif not t.text and o.get("result"):
                t.add_text(str(o["result"]))
