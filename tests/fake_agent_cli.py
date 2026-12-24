"""Fake agent CLI for the bridge_plain tests (Gemini, Qwen, OpenCode, Copilot, Aider, Goose, Amp, Grok, Custom). No network.

Env: FAKE_AGENT_LOG=<jsonl path>, FAKE_OUT=text|gemini|qwen|jsonl|json|autherror|fail.
It logs argv, stdin, cwd, the file named by --message-file, and the few env vars the tests check.
"""
import json
import os
import sys

argv = sys.argv[1:]
if "--version" in argv:
    print("fake-agent 1.2.3")
    sys.exit(0)
stdin = "" if sys.stdin.isatty() else sys.stdin.read()
msg_file = ""
if "--message-file" in argv:
    msg_file = open(argv[argv.index("--message-file") + 1], encoding="utf-8").read()
with open(os.environ["FAKE_AGENT_LOG"], "a", encoding="utf-8") as f:
    f.write(json.dumps({"argv": argv, "stdin": stdin, "cwd": os.getcwd(), "msg_file": msg_file,
                        "env": {k: os.environ.get(k) for k in ("GOOSE_MODE", "CLAUDE_CONFIG_DIR", "COPILOT_HOME", "MYVAR", "XAI_API_KEY", "JADE_API_KEY", "OPENAI_API_KEY")}}) + "\n")
out = os.environ.get("FAKE_OUT", "text")
if out == "text":
    print("\x1b[32mhello banner\x1b[0m")
    print("    indented answer line")
    print("second line")
elif out == "gemini":
    print("Loaded cached credentials.")
    print(json.dumps({"response": "GEMINI ANSWER", "stats": {"models": {"gemini-2.5-pro": {"tokens": {"prompt": 40, "candidates": 7, "total": 47}}}}}, indent=2))
elif out == "qwen":
    print(json.dumps([{"type": "system"}, {"type": "result", "result": "QWEN ANSWER", "usage": {"input_tokens": 30, "output_tokens": 5}}]))
elif out == "jsonl":
    for o in ({"type": "start"}, {"type": "msg", "data": {"text": "part one"}}, {"type": "other", "data": {"text": "skip me"}}, {"type": "msg", "data": {"text": "part two"}}):
        print(json.dumps(o), flush=True)
elif out == "json":
    print(json.dumps({"result": {"answer": "BLOB ANSWER"}}))
elif out == "autherror":
    print(json.dumps({"error": {"message": "auth failed: please login"}}))
elif out == "fail":
    print("partial", flush=True)
    print("boom: bad thing", file=sys.stderr)
    sys.exit(3)
