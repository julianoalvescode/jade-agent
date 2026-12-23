"""Fake backend CLI for tests: prints recorded event streams of claude, codex or kiro. No network.

Env: FAKE_KIND=claude|codex|kiro, FAKE_LOG=<jsonl path>, FAKE_MODE=ok|sleep|secret|autherror, FAKE_LOGGED=1|0.
"""
import json
import os
import sys
import time

kind = os.environ.get("FAKE_KIND", "claude")
mode = os.environ.get("FAKE_MODE", "ok")
logged = os.environ.get("FAKE_LOGGED", "1") == "1"
argv = sys.argv[1:]


def out(obj):
    print(json.dumps(obj), flush=True)


if os.environ.get("FAKE_SLOW") and ("--version" in argv or argv[:1] == ["whoami"] or argv[:2] in (["auth", "status"], ["login", "status"])):
    time.sleep(float(os.environ["FAKE_SLOW"]))
if "--version" in argv:
    print(f"fake-{kind} 1.0.0")
    sys.exit(0)
if argv[:2] == ["auth", "status"]:
    out({"loggedIn": logged, "authMethod": "claude.ai" if logged else "none"})
    sys.exit(0)
if argv[:2] == ["login", "status"]:
    print("Logged in using ChatGPT" if logged else "Not logged in")
    sys.exit(0 if logged else 1)
if argv[:1] == ["whoami"]:
    print("Logged in with IAM Identity Center" if logged else "Not logged in")
    sys.exit(0 if logged else 1)

stdin = "" if kind == "kiro" else sys.stdin.read()
with open(os.environ["FAKE_LOG"], "a", encoding="utf-8") as f:
    f.write(json.dumps({"argv": argv, "stdin": stdin, "pid": os.getpid(), "env_keys": sorted(k for k in os.environ if k.endswith("_API_KEY"))}) + "\n")

resumed = ("--resume" in argv) or ("resume" in argv) or ("--resume-id" in argv)
text = "JADE ONLINE" if not resumed else "SECOND TURN"
if os.environ.get("FAKE_SPAWN") and "sub-agent of Jade" not in stdin and "Sub-agent results" not in stdin:
    text = "JADE-SPAWN: " + os.environ["FAKE_SPAWN"]
if mode == "secret":
    text = "key sk-ant-" + "A1b2C3d4E5f6G7h8I9j0 leaked"

if kind == "claude":
    out({"type": "system", "subtype": "init", "session_id": "sess-claude-1", "model": "claude-opus-fake"})
    if mode == "autherror":
        out({"type": "assistant", "message": {"content": [{"type": "text", "text": "Not logged in \u00b7 Please run /login"}]}, "error": "authentication_failed", "session_id": "sess-claude-1"})
        out({"type": "result", "subtype": "success", "is_error": True, "result": "Not logged in \u00b7 Please run /login", "total_cost_usd": 0, "usage": {}, "session_id": "sess-claude-1"})
        sys.exit(1)
    half = len(text) // 2
    out({"type": "stream_event", "event": {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": text[:half]}}, "session_id": "sess-claude-1"})
    if mode == "sleep":
        time.sleep(60)
    out({"type": "stream_event", "event": {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": text[half:]}}, "session_id": "sess-claude-1"})
    out({"type": "assistant", "message": {"id": "m1", "content": [{"type": "text", "text": text}, {"type": "tool_use", "id": "tu1", "name": "Read", "input": {"file_path": "README.md"}}]}, "session_id": "sess-claude-1"})
    out({"type": "result", "subtype": "success", "is_error": False, "result": text, "total_cost_usd": 0.0123, "session_id": "sess-claude-1",
         "usage": {"input_tokens": 12, "cache_read_input_tokens": 1000, "cache_creation_input_tokens": 50, "output_tokens": 7}})
elif kind == "codex":
    out({"type": "thread.started", "thread_id": "thread-codex-1"})
    out({"type": "turn.started"})
    out({"type": "item.started", "item": {"id": "i0", "type": "command_execution", "command": "ls"}})
    if mode == "sleep":
        time.sleep(60)
    out({"type": "item.completed", "item": {"id": "i0", "type": "command_execution", "command": "ls", "exit_code": 0}})
    out({"type": "item.completed", "item": {"id": "i1", "type": "agent_message", "text": text}})
    out({"type": "turn.completed", "usage": {"input_tokens": 500, "cached_input_tokens": 100, "output_tokens": 9}})
else:
    out({"type": "runStarted", "data": {"engine": "v3"}})
    sid = "sess-kiro-1"
    out({"type": "sessionUpdate", "data": {"sessionId": sid, "update": {"sessionUpdate": "tool_call", "toolCallId": "tc1", "title": "Reading README.md", "kind": "read"}}})
    out({"type": "sessionUpdate", "data": {"sessionId": sid, "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}}}})
    if mode == "sleep":
        time.sleep(60)
    out({"type": "sessionUpdate", "data": {"sessionId": sid, "update": {"sessionUpdate": "session_info_update", "_meta": {"kiro": {"promptTurnSummaries": [{"unit": "credit", "usage": 0.114}], "kind": "turn_complete"}}}}})
    out({"type": "runFinished", "data": {"sessionId": sid, "status": "success", "stopReason": "end_turn", "finalText": text}})
