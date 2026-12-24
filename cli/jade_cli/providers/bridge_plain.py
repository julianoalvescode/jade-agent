"""More agent CLIs for the bridge: Gemini CLI, OpenCode, GitHub Copilot CLI, Aider, Goose, Amp, Qwen Code, Grok Build and
a Custom CLI template. Same rules as the other bridges: an argument list (never a shell), the user's own login, no token is
read. These CLIs print plain text (or one JSON blob), not Jade's event stream, so the parsers here are small.

Every class names the official page its flags come from in `docs_url`. A flag that is not in the docs is not used. Where a
CLI has no switch for a Jade access level, `mode_notes` says what the level really does (shown in docs/cli.md and the UI).

Context: these CLIs run one stateless turn per call, so the backend keeps the last turns itself (HIST_CHARS) and sends them
with the next task. Tokens: when the CLI prints no usage, Jade estimates chars/4 and marks the turn `estimated`.
"""
from __future__ import annotations

import json
import os
import re
import tempfile
import uuid
from pathlib import Path

from .bridge_base import Backend, Turn

ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07")
ARG_LIMIT = 24000 if os.name == "nt" else 100000  # characters of a prompt passed as an argument; longer goes through a file
HIST_CHARS = 12000
ENV_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
SECRETISH = re.compile(r"(?i)(key|token|secret|passw|credential|auth)")  # secrets are not kept in config.json: set them in your shell
FIELD = re.compile(r"^[A-Za-z0-9_-]{1,40}(\.[A-Za-z0-9_-]{1,40}){0,9}$")
KINDS = ("text", "jsonl", "json")


def est_tokens(text: str) -> int:
    return max(1, len(text) // 4) if text else 0


def pick(obj, path: str):
    """Dotted path into parsed JSON: `a.b.0.c`; a negative index counts from the end. None when it does not resolve."""
    cur = obj
    for part in path.split("."):
        if isinstance(cur, dict):
            if part not in cur:
                return None
            cur = cur[part]
        elif isinstance(cur, list) and re.fullmatch(r"-?\d+", part):
            i = int(part)
            if not -len(cur) <= i < len(cur):
                return None
            cur = cur[i]
        else:
            return None
    return cur


def parse_blob(text: str):
    """One JSON value, allowing banner lines before it ("Loaded cached credentials.")."""
    text = text.strip()
    if not text:
        return None
    try:
        return json.loads(text)
    except ValueError:
        pass
    lines = text.splitlines()
    for i, ln in enumerate(lines):
        if ln.lstrip().startswith(("{", "[")):
            try:
                return json.loads("\n".join(lines[i:]))
            except ValueError:
                continue
    return None


def sum_tokens(obj) -> tuple[int, int]:
    """(input, output) from the `tokens` objects of a Gemini-style stats block: {prompt|input, candidates|output}."""
    tin = tout = 0
    if isinstance(obj, dict):
        tk = obj.get("tokens")
        if isinstance(tk, dict):
            a = tk.get("prompt", tk.get("input", 0))
            b = tk.get("candidates", tk.get("output", 0))
            tin += a if isinstance(a, (int, float)) and not isinstance(a, bool) else 0
            tout += b if isinstance(b, (int, float)) and not isinstance(b, bool) else 0
        else:
            for v in obj.values():
                a, b = sum_tokens(v)
                tin, tout = tin + a, tout + b
    elif isinstance(obj, list):
        for v in obj:
            a, b = sum_tokens(v)
            tin, tout = tin + a, tout + b
    return int(tin), int(tout)


class PlainBackend(Backend):
    keep_keys = True  # these CLIs often authenticate only through a provider key in the environment; Jade passes it through
    raw_lines = True
    docs_url = ""
    out = "text"  # text | json (one blob parsed in finish)
    prompt_via = "stdin"  # stdin | arg
    MODES: dict = {}  # access -> extra args
    mode_notes: dict = {}  # access -> what it really does
    auth_env: tuple = ()  # env vars whose presence means "a key is set" (never read)
    noise: tuple = ()  # regexes of banner lines to drop from text output

    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self._turns: list[tuple[str, str]] = []
        self._buf: list[str] = []
        self._sent = ""
        self._asked = ""
        self._tmp: str | None = None

    # -- discovery ------------------------------------------------------
    def login_state(self):
        for n in self.auth_env:
            if os.environ.get(n):
                return True, f"{n} is set"
        return None, "login not readable; the first run reports it"

    # -- building -------------------------------------------------------
    def command(self, arg_prompt: str) -> list[str]:  # pragma: no cover - overridden
        raise NotImplementedError

    def context(self, prompt: str, system: str, session_id: str) -> str:
        if not session_id:
            self._turns = []
        hist = ""
        if self._turns:
            keep, size = [], 0
            for q, a in reversed(self._turns):
                piece = f"USER: {q}\nASSISTANT: {a}\n"
                if size + len(piece) > HIST_CHARS and keep:
                    break
                keep.append(piece[:HIST_CHARS])
                size += len(piece)
            hist = "Earlier in this conversation:\n" + "".join(reversed(keep)) + "\n"
        head = (system + "\n\n---\n") if system else ""
        return f"{head}{hist}TASK:\n{prompt}"

    def build(self, prompt, system, session_id):
        if self.access not in self.MODES:
            raise ValueError(f"{self.label}: access '{self.access}' is not available for this CLI")
        self._asked = prompt
        text = self.context(prompt, system, session_id)
        self._sent = text
        if self.prompt_via == "stdin":
            return self.command(""), text
        if len(text) > ARG_LIMIT:  # a long prompt would not fit the command line: hand the CLI a file to read
            fd, name = tempfile.mkstemp(prefix="jade-task-", suffix=".md")
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(text)
            self._tmp = name
            text = f"Read the task in the file {name} and carry it out. Answer in the chat; the file is the full instruction."
        return self.command(text), ""

    def cleanup(self):
        if self._tmp:
            try:
                os.unlink(self._tmp)
            except OSError:
                pass
            self._tmp = None

    # -- parsing --------------------------------------------------------
    def feed(self, line: str, t: Turn):
        clean = ANSI.sub("", line)
        if self.out == "json":
            self._buf.append(clean)
            return
        if any(re.search(p, clean) for p in self.noise):
            return
        t.add_text(clean + "\n")

    def read_blob(self, obj, t: Turn) -> bool:  # pragma: no cover - overridden by the JSON backends
        return False

    def finish(self, t: Turn):
        if self.out == "json":
            raw = "\n".join(self._buf)
            self._buf = []
            if not self.read_blob(parse_blob(raw), t) and not t.text and not t.error:
                t.add_text(raw.strip() + "\n" if raw.strip() else "")  # unknown shape: show what the CLI printed
        t.sink.break_line()
        if not t.usage.get("in_tokens") and not t.usage.get("out_tokens"):
            t.add_usage(in_tokens=est_tokens(self._sent), out_tokens=est_tokens(t.text))
            t.estimated = True
        t.session_id = t.session_id or "plain-" + uuid.uuid4().hex[:8]
        if not t.error:
            self._turns.append((self._asked[:4000], t.text.strip()[:4000]))
            del self._turns[:-10]


class GeminiBackend(PlainBackend):
    name = "gemini"
    label = "GEMINI CLI"
    login_cmd = "gemini"
    bin_names = ("gemini",)
    docs_url = "https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/headless.md"
    out = "json"
    auth_env = ("GEMINI_API_KEY", "GOOGLE_API_KEY")
    MODES = {"read": ["--approval-mode", "plan"], "edit": ["--approval-mode", "auto_edit"], "yolo": ["--approval-mode", "yolo"]}
    mode_notes = {"read": "approval mode plan: read-only tools", "edit": "approval mode auto_edit: file edits are approved, shell still needs approval (so it is refused headless)",
                  "yolo": "approval mode yolo: every tool call is approved"}

    def command(self, arg_prompt):
        # -p appends to stdin: the task goes through stdin, -p only says what to do with it.
        a = ["-p", "Carry out the task given on stdin.", "--output-format", "json", *self.MODES[self.access]]
        return a + (["-m", self.model] if self.model else [])

    def read_blob(self, obj, t):
        if not isinstance(obj, dict):
            return False
        err = obj.get("error")
        if err:
            t.error = str((err.get("message") if isinstance(err, dict) else err) or "gemini reported an error")
            if "auth" in t.error.lower() or "login" in t.error.lower():
                t.error += "  -> run: " + self.login_cmd
        if isinstance(obj.get("response"), str):
            t.add_text(obj["response"].rstrip("\n") + "\n")
        a, b = sum_tokens(obj.get("stats"))
        t.add_usage(in_tokens=a, out_tokens=b)
        return True


class QwenBackend(PlainBackend):
    name = "qwen"
    label = "QWEN CODE"
    login_cmd = "qwen"
    bin_names = ("qwen",)
    docs_url = "https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/"
    out = "json"
    auth_env = ("OPENAI_API_KEY", "DASHSCOPE_API_KEY")
    MODES = {"read": ["--approval-mode", "plan"], "edit": ["--approval-mode", "auto-edit"], "yolo": ["--approval-mode", "yolo"]}
    mode_notes = {"read": "approval mode plan", "edit": "approval mode auto-edit: edits are approved, other tools are not (refused headless)",
                  "yolo": "approval mode yolo: every tool call is approved, no sandbox"}

    def command(self, arg_prompt):
        a = ["-p", "Carry out the task given on stdin.", "--output-format", "json", *self.MODES[self.access]]
        return a + (["--model", self.model] if self.model else [])

    def read_blob(self, obj, t):
        items = obj if isinstance(obj, list) else [obj] if isinstance(obj, dict) else []
        res = next((i for i in reversed(items) if isinstance(i, dict) and i.get("type") == "result"), None)
        if res is None:
            return False
        u = res.get("usage") if isinstance(res.get("usage"), dict) else {}
        t.add_usage(in_tokens=u.get("input_tokens", 0), out_tokens=u.get("output_tokens", 0))
        if res.get("is_error"):
            t.error = str(res.get("result") or res.get("error") or "qwen reported an error")
        elif isinstance(res.get("result"), str):
            t.add_text(res["result"].rstrip("\n") + "\n")
        return True


class OpenCodeBackend(PlainBackend):
    name = "opencode"
    label = "OPENCODE"
    login_cmd = "opencode"
    bin_names = ("opencode",)
    docs_url = "https://opencode.ai/docs/cli/commands/"
    prompt_via = "arg"
    MODES = {"read": [], "edit": [], "yolo": ["--auto"]}
    mode_notes = {"read": "no flag: a tool that needs approval is rejected when nobody can answer (headless); your opencode.json permission rules still apply",
                  "edit": "same as plan: OpenCode has no edit-only switch. Allow edits in opencode.json permissions, or use yolo",
                  "yolo": "--auto approves every permission that is not explicitly denied"}

    def command(self, arg_prompt):
        a = ["run", "--standalone", *self.MODES[self.access]]  # --standalone: a private server that sees this run's environment
        if self.model:
            a += ["--model", self.model]
        return a + [arg_prompt]


class CopilotBackend(PlainBackend):
    name = "copilot"
    label = "COPILOT CLI"
    login_cmd = "copilot login"
    bin_names = ("copilot",)
    docs_url = "https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference"
    prompt_via = "arg"
    account_env = "COPILOT_HOME"
    auth_env = ("COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN")
    MODES = {"read": [], "edit": ["--allow-tool=write"], "yolo": ["--yolo"]}
    mode_notes = {"read": "no --allow-tool: tools that need permission are not approved (the run never prompts)",
                  "edit": "--allow-tool=write: file writes are approved, shell is not", "yolo": "--yolo: all permissions (tools, paths, URLs)"}

    def command(self, arg_prompt):
        a = ["-p", arg_prompt, "--silent", "--no-color", "--no-ask-user", *self.MODES[self.access]]
        return a + ([f"--model={self.model}"] if self.model else [])


class AiderBackend(PlainBackend):
    name = "aider"
    label = "AIDER"
    login_cmd = "set an API key (see aider.chat/docs/config/api-keys.html)"
    bin_names = ("aider",)
    docs_url = "https://aider.chat/docs/config/options.html"
    prompt_via = "arg"
    auth_env = ("OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "DEEPSEEK_API_KEY", "OPENROUTER_API_KEY")
    COMMON = ["--no-pretty", "--no-stream", "--no-check-update", "--no-analytics", "--no-auto-commits", "--no-suggest-shell-commands"]
    MODES = {"read": ["--dry-run"], "edit": ["--yes-always"], "yolo": ["--yes-always"]}
    mode_notes = {"read": "--dry-run: nothing is written", "edit": "--yes-always without commits or shell suggestions: edits are applied, Jade leaves the commit to you",
                  "yolo": "same as edit: Aider's only switch is --yes-always"}

    def command(self, arg_prompt):
        a = [*self.COMMON, *self.MODES[self.access], "--message-file", self._msg_file(arg_prompt)]
        return a + (["--model", self.model] if self.model else [])

    def _msg_file(self, text: str) -> str:
        fd, name = tempfile.mkstemp(prefix="jade-aider-", suffix=".txt")  # --message-file: no command-line length limit
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        self._tmp = name
        return name

    def build(self, prompt, system, session_id):
        if self.access not in self.MODES:
            raise ValueError(f"{self.label}: access '{self.access}' is not available for this CLI")
        self._asked = prompt
        text = self.context(prompt, system, session_id)
        self._sent = text
        return self.command(text), ""


class GooseBackend(PlainBackend):
    name = "goose"
    label = "GOOSE"
    login_cmd = "goose configure"
    bin_names = ("goose",)
    docs_url = "https://goose-docs.ai/docs/guides/running-tasks"
    auth_env = ("GOOSE_PROVIDER__API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GOOGLE_API_KEY")
    MODES = {"read": [], "edit": [], "yolo": []}
    mode_notes = {"read": "GOOSE_MODE=approve: a tool call that needs approval is refused when the run is not interactive",
                  "edit": "same as plan: goose has no edit-only mode in the docs (auto, approve, smart_approve)",
                  "yolo": "GOOSE_MODE=auto: tool calls run without approval"}

    def command(self, arg_prompt):
        a = ["run", "--no-session", "-i", "-"]  # -i - : the task comes from stdin
        return a + (["--model", self.model] if self.model else [])

    def run_env(self):
        env = super().run_env()
        env["GOOSE_MODE"] = "auto" if self.access == "yolo" else "approve"
        return env


class AmpBackend(PlainBackend):
    name = "amp"
    label = "AMP"
    login_cmd = "amp login"
    bin_names = ("amp",)
    docs_url = "https://ampcode.com/docs/cli/execute-mode"
    auth_env = ("AMP_API_KEY",)
    MODES = {"read": [], "edit": []}  # no yolo: the permission-bypass flag is not in Amp's own docs, so Jade does not use it
    mode_notes = {"read": "execute mode with Amp's own permission rules: a tool call that needs approval fails the run (exit 1)",
                  "edit": "same as plan: Amp has no edit-only switch, set allow rules in Amp's settings", "yolo": "not offered for Amp"}

    def command(self, arg_prompt):
        return ["-x"]  # execute mode; the task is piped on stdin


class GrokBackend(PlainBackend):
    name = "grok"
    label = "GROK BUILD"
    login_cmd = "grok"
    bin_names = ("grok",)
    docs_url = "https://docs.grok.com/build/cli/headless-scripting"
    prompt_via = "arg"
    auth_env = ("XAI_API_KEY",)
    MODES = {"read": ["--deny", "Bash", "--deny", "Edit"], "edit": ["--allow", "Edit", "--allow", "Read", "--allow", "Grep", "--deny", "Bash"],
             "yolo": ["--always-approve"]}
    mode_notes = {"read": "--deny Bash --deny Edit (deny always wins over allow)", "edit": "allow Edit, Read and Grep; shell is denied",
                  "yolo": "--always-approve: tool calls run without approval (deny rules still apply)"}

    def command(self, arg_prompt):
        a = ["--no-auto-update", "-p", arg_prompt, "--output-format", "plain", "--cwd", str(self.root), *self.MODES[self.access]]
        return a + (["-m", self.model] if self.model else [])


# -- Custom CLI ------------------------------------------------------------
def validate_custom(spec) -> dict:
    """The trust boundary for the Custom CLI form and config. Returns a clean copy or raises ValueError."""
    if not isinstance(spec, dict):
        raise ValueError("custom CLI settings must be an object")
    cmd = spec.get("command")
    if not isinstance(cmd, str) or not cmd.strip() or len(cmd) > 500 or "\n" in cmd or "\x00" in cmd:
        raise ValueError("command must be one program name or path")
    args = spec.get("args", [])
    if not isinstance(args, list) or len(args) > 64 or any(not isinstance(a, str) or len(a) > 4000 or "\x00" in a for a in args):
        raise ValueError("args must be a list of up to 64 strings")
    out = spec.get("output", "text")
    if out not in KINDS:
        raise ValueError("output must be text, jsonl or json")
    field = spec.get("field", "")
    if out != "text" and (not isinstance(field, str) or not FIELD.match(field)):
        raise ValueError("field must be a dotted path such as message.text")
    where = spec.get("where", "")
    if where:
        if not isinstance(where, str) or "=" not in where or not FIELD.match(where.split("=", 1)[0]) or len(where) > 200:
            raise ValueError("where must look like type=assistant")
    cwd = spec.get("cwd", "")
    if not isinstance(cwd, str) or len(cwd) > 500 or "\x00" in cwd:
        raise ValueError("cwd must be a folder path")
    env = spec.get("env", {})
    if not isinstance(env, dict) or len(env) > 32:
        raise ValueError("env must be an object with up to 32 variables")
    for k, v in env.items():
        if not isinstance(k, str) or not ENV_NAME.match(k) or k.upper().startswith("JADE_") or SECRETISH.search(k) or not isinstance(v, str) or len(v) > 2000 or "\x00" in v:
            raise ValueError(f"env variable {str(k)[:30]!r} is not allowed")
    acc = spec.get("access_args", {})
    if not isinstance(acc, dict) or any(k not in ("read", "edit", "yolo") for k in acc):
        raise ValueError("access_args keys are read, edit, yolo")
    for k, v in acc.items():
        if not isinstance(v, list) or len(v) > 32 or any(not isinstance(a, str) or len(a) > 500 or "\x00" in a for a in v):
            raise ValueError(f"access_args.{k} must be a list of strings")
    join = spec.get("join", "line")
    if join not in ("line", "none"):
        raise ValueError("join must be line or none")
    clean = {"command": cmd.strip(), "args": list(args), "output": out, "field": field if out != "text" else "", "where": where,
             "cwd": cwd.strip(), "env": dict(env), "access_args": {k: list(v) for k, v in acc.items()}, "join": join}
    if not any("{prompt}" in a for a in clean["args"]):
        clean["stdin"] = True  # no placeholder: the task is written to stdin
    return clean


class CustomBackend(PlainBackend):
    name = "custom"
    label = "CUSTOM CLI"
    login_cmd = "(your CLI's own login)"
    docs_url = "docs/cli.md#custom-cli"
    spec: dict = {}

    @property
    def MODES(self):  # noqa: N802 - a class attribute on the others
        a = self.spec.get("access_args") or {}
        return {"read": a.get("read", []), "edit": a.get("edit", []), **({"yolo": a["yolo"]} if "yolo" in a else {})}

    mode_notes = {"read": "your access_args.read, or nothing: Jade cannot enforce read-only on a CLI it does not know",
                  "edit": "your access_args.edit", "yolo": "only when you set access_args.yolo"}

    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.spec = {}

    def configure(self, spec: dict) -> "CustomBackend":
        self.spec = validate_custom(spec)
        self.path = self.spec["command"]
        self.out = "json" if self.spec["output"] == "json" else "text"
        self.prompt_via = "stdin" if self.spec.get("stdin") else "arg"
        return self

    def locate(self):
        if not self.spec:
            return None
        return super().locate()

    def run_cwd(self):
        c = self.spec.get("cwd")
        if not c:
            return str(self.root)
        p = Path(c).expanduser()
        p = p if p.is_absolute() else self.root / p
        if not p.is_dir():
            raise ValueError(f"custom CLI cwd is not a folder: {c[:80]}")
        return str(p)

    def run_env(self):
        env = super().run_env()
        env.update(self.spec.get("env", {}))
        return env

    def command(self, arg_prompt):
        a = [x.replace("{prompt}", arg_prompt) for x in self.spec["args"]]
        a += self.MODES[self.access]
        return a

    def build(self, prompt, system, session_id):
        if not self.spec:
            raise ValueError("custom CLI is not configured")
        self.run_cwd()
        return super().build(prompt, system, session_id)

    def feed(self, line, t):
        kind = self.spec["output"]
        if kind == "text":
            return super().feed(line, t)
        if kind == "json":
            self._buf.append(line)
            return
        s = line.strip()
        if not s.startswith("{"):
            return
        try:
            obj = json.loads(s)
        except ValueError:
            return
        w = self.spec.get("where")
        if w:
            k, v = w.split("=", 1)
            if str(pick(obj, k)) != v:
                return
        val = pick(obj, self.spec["field"])
        if isinstance(val, str) and val:
            t.add_text(val + ("\n" if self.spec.get("join") == "line" else ""))

    def read_blob(self, obj, t):
        val = pick(obj, self.spec["field"]) if obj is not None else None
        if isinstance(val, str):
            t.add_text(val.rstrip("\n") + "\n")
            return True
        return False


PLAIN = {c.name: c for c in (GeminiBackend, OpenCodeBackend, CopilotBackend, AiderBackend, GooseBackend, AmpBackend, QwenBackend, GrokBackend, CustomBackend)}
