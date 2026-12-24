"""Codex CLI (`codex exec --json`), using the user's own ChatGPT login."""
from __future__ import annotations

from .bridge_base import Backend, Turn, summarize

SANDBOX = {"read": "read-only", "edit": "workspace-write"}


class CodexBackend(Backend):
    name = "codex"
    label = "CODEX"
    login_cmd = "codex login"
    bin_names = ("codex",)
    known_paths = ("%LOCALAPPDATA%/Programs/OpenAI/Codex/bin/codex.exe",)
    account_env = "CODEX_HOME"  # Codex keeps its login in $CODEX_HOME (default ~/.codex)

    def login_state(self):
        code, out = self._probe(["login", "status"])
        if code == 127:
            return None, "not installed"
        if code == 124:
            return None, "check timed out"
        low = out.lower()
        if "logged in" in low and "not logged" not in low:
            return True, out.strip().splitlines()[0][:60]
        return (False, "not logged in") if code != 0 or "not logged" in low else (None, "status unreadable")

    def build(self, prompt, system, session_id):
        a = ["exec"]
        if session_id:
            a += ["resume", session_id]
        a += ["--json", "--skip-git-repo-check"]
        if self.access == "yolo":
            a += ["--dangerously-bypass-approvals-and-sandbox"]
        elif session_id:  # `exec resume` has no -s flag; the config override sets the same sandbox
            a += ["-c", f'sandbox_mode="{SANDBOX[self.access]}"']
        else:
            a += ["-s", SANDBOX[self.access], "-C", str(self.root)]
        if self.model:
            a += ["-m", self.model]
        a += ["-"]  # prompt from stdin
        text = prompt if session_id or not system else system + "\n\n---\nTASK:\n" + prompt
        return a, text

    def parse(self, o, t: Turn):
        ty = o.get("type")
        if ty == "thread.started":
            t.session_id = o.get("thread_id", t.session_id)
        elif ty in ("item.started", "item.completed"):
            it = o.get("item", {})
            kind, iid = it.get("type"), it.get("id")
            if kind == "agent_message" and ty == "item.completed":
                t.add_text(str(it.get("text", "")))
                t.end_message()
            elif kind == "command_execution":
                t.tool(iid, "shell", str(it.get("command", "")))
            elif kind == "file_change":
                ch = it.get("changes") or []
                t.tool(iid, "edit", ", ".join(str(c.get("path", "")) for c in ch if isinstance(c, dict)))
            elif kind == "mcp_tool_call":
                t.tool(iid, f"{it.get('server', 'mcp')}.{it.get('tool', '')}", summarize(it.get("arguments")))
            elif kind == "web_search":
                t.tool(iid, "web_search", str(it.get("query", "")))
        elif ty == "turn.completed":
            u = o.get("usage", {}) or {}
            t.add_usage(in_tokens=u.get("input_tokens", 0), out_tokens=u.get("output_tokens", 0))
        elif ty in ("turn.failed", "error"):
            e = o.get("error")
            t.error = str((e.get("message") if isinstance(e, dict) else e) or o.get("message") or "codex reported an error")
            if "log in" in t.error.lower() or "login" in t.error.lower() or "401" in t.error:
                t.error += "  -> run: " + self.login_cmd
