"""Kiro CLI (`kiro-cli chat --no-interactive --output-format stream-json`), using the user's own Kiro login."""
from __future__ import annotations

from .bridge_base import Backend, Turn

# Best effort: tool names differ between Kiro engines. `read` trusts only file reading.
TRUST = {"read": "--trust-tools=fs_read", "edit": "--trust-tools=fs_read,fs_write", "yolo": "--trust-all-tools"}


class KiroBackend(Backend):
    name = "kiro"
    label = "KIRO"
    login_cmd = "kiro-cli login"
    bin_names = ("kiro-cli",)
    known_paths = ("%LOCALAPPDATA%/Kiro-Cli/kiro-cli.exe",)

    def login_state(self):
        code, out = self._probe(["whoami"])
        if code == 127:
            return None, "not installed"
        if code == 124:
            return None, "check timed out"
        low = out.lower()
        if code == 0 and "logged in" in low:
            return True, "logged in"
        if "not logged" in low or code != 0:
            return False, "not logged in"
        return None, "status unreadable"

    def build(self, prompt, system, session_id):
        a = ["chat", "--no-interactive", "--output-format", "stream-json", TRUST[self.access]]
        if self.model:
            a += ["--model", self.model]
        if session_id:
            a += ["--resume-id", session_id]
        text = prompt if session_id or not system else system + "\n\n---\nTASK:\n" + prompt
        a.append(text)  # Kiro takes the first message as an argument
        return a, ""

    def parse(self, o, t: Turn):
        ty = o.get("type")
        d = o.get("data", {}) or {}
        if d.get("sessionId"):
            t.session_id = d["sessionId"]
        if ty == "sessionUpdate":
            up = d.get("update", {}) or {}
            kind = up.get("sessionUpdate")
            if kind == "agent_message_chunk":
                c = up.get("content", {}) or {}
                if c.get("type") == "text":
                    t.streamed = True
                    t.add_text(c.get("text", ""))
            elif kind in ("tool_call", "tool_call_update"):
                t.tool(up.get("toolCallId") or up.get("title"), str(up.get("kind") or "tool"), str(up.get("title", "")))
            kiro = (up.get("_meta") or {}).get("kiro") or {}
            for s in kiro.get("promptTurnSummaries") or []:
                if s.get("unit") == "credit":
                    t.usage["credits"] = round(float(s.get("usage", 0)), 4)
            if kiro.get("kind") == "turn_end":
                t.end_message()
        elif ty == "runFinished":
            if d.get("status") != "success":
                t.error = f"kiro run {d.get('status', 'failed')} ({d.get('stopReason', '')})".strip()
                if "login" in str(d).lower():
                    t.error += "  -> run: " + self.login_cmd
            elif not t.text and d.get("finalText"):
                t.add_text(str(d["finalText"]))
