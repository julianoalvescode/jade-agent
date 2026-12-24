"""Terminal UX of `jade`: the command registry, grouped help, /help search, completion candidates, the status line, first-run onboarding and the update check.

Everything here is cheap to import (standard library only, no network at import time) so `jade --help`, `jade commands --json` and `jade update` start fast.

  help_text()                         `jade --help`: commands grouped by area, with examples
  commands_payload(slash_items)       the JSON of `jade commands --json` (the desktop CLI tab reads it)
  search_help(query, slash_items)     /help <word>: slash commands and subcommands that match
  candidates(line, slash_items, ...)  (start, [items]) for Tab: slash words, arguments, model names, file paths
  status_line(state, width)           one line: AI, model, mode, agents, tokens, branch, cut to fit the terminal
  run_onboarding(...)                 first run: detect the AIs, pick the project, optional skills
  check_update(...)                   read-only look at the latest GitHub release; prints the command, never installs
Exit codes (all subcommands): 0 done, 1 the work failed, 2 wrong usage or a fix is needed first, 130 interrupted.
"""
from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

from . import __version__

REPO = "julianoalvescode/jade-agent"
RELEASES_API = f"https://api.github.com/repos/{REPO}/releases/latest"
RELEASES_URL = f"https://github.com/{REPO}/releases/latest"
UPDATE_COMMAND = "git pull && python scripts/install.py   (or install the new Jade Desktop installer)"

GROUPS = ["Work", "AI and models", "Memory and learning", "Sessions and reports", "Connect", "Setup"]

# name, group, summary, usage, examples
COMMANDS: list[tuple[str, str, str, str, list[str]]] = [
    ("run", "Work", "run one task end to end", "jade run [--auto] <task...>", ['jade run "add a retry to the uploader"', "jade run --auto --max-cost 0.50 fix the failing test"]),
    ("team", "Work", "critical team critique only, no edits", "jade team <task...>", ['jade team "is this migration safe?"']),
    ("gate", "Work", "quality gate matrix from the last session", "jade gate", ["jade gate"]),
    ("spec", "Work", "OpenSpec: explore, propose, status", "jade spec explore|propose|status [name]", ["jade spec propose add-export"]),
    ("model", "AI and models", "providers and models: list, use, test, route", "jade model [list|use|test|route] ...", ["jade model list", "jade model use anthropic/claude-sonnet-4-5", "jade model route subagents openai/gpt-4o-mini"]),
    ("pace", "AI and models", "make the weekly limit last: today's allowance, status, projection", "jade pace [status|plan|set] ...", ["jade pace", "jade pace plan claude:work max5x --tokens 2000000", "jade pace set reserve 15"]),
    ("usage", "AI and models", "usage in percent of each limit, with the pacing status", "jade usage [--json]", ["jade usage"]),
    ("nano", "Work", "tiny helper bots that run small tasks on any AI", "jade nano list|add|run|status|remove", ["jade nano list", "jade nano run fixer fix the failing date test", "jade nano add Linter --backend codex --access read"]),
    ("config", "AI and models", "show or change the saved settings", "jade config get|set|path [key] [value]", ["jade config set backend claude", "jade config path"]),
    ("memory", "Memory and learning", "jade-memory: brief, search, list, stats", "jade memory brief|search|list|stats [words]", ['jade memory search "checkout rounding"']),
    ("search", "Memory and learning", "search earlier sessions", "jade search <words> [--all] [--project NAME] [--since DATE]", ['jade search "retry uploader" --since 2026-11-01']),
    ("skills", "Memory and learning", "list installed skills (candidates: the learned ones)", "jade skills [candidates]", ["jade skills", "jade skills candidates"]),
    ("history", "Sessions and reports", "local transcripts (secrets redacted)", "jade history [index]", ["jade history", "jade history 0"]),
    ("report", "Sessions and reports", "a report of the tasks done (csv, xlsx, json)", "jade report [--since DATE] [--format csv|xlsx] [--out FILE]", ["jade report --format xlsx --out week.xlsx"]),
    ("env", "Work", "the project's Docker or Podman environment", "jade env status|up|down|logs|exec|init|check|connect", ["jade env init --template node", "jade env up"]),
    ("env", "Work", "the project's Docker or Podman environment", "jade env status|up|down|logs|exec|init|check|connect", ["jade env init --template node", "jade env up"]),
    ("export", "Sessions and reports", "export sessions to a file", "jade export [options]", ["jade export --help"]),
    ("script", "Sessions and reports", "run a saved script of prompts", "jade script <file>", ["jade script nightly.jade"]),
    ("gateway", "Connect", "Telegram, Slack, Discord and Teams gateway", "jade gateway show|set|allow|unpair|test|run", ["jade gateway show", "jade gateway test slack"]),
    ("app", "Connect", "drive the running Jade Desktop", "jade app open|new-chat|workspace|preview|status", ["jade app open .", "jade app status"]),
    ("serve", "Connect", "machine mode for Jade Desktop (JSON lines)", "jade serve --jsonl", []),
    ("doctor", "Setup", "check the environment and every feature", "jade doctor", ["jade doctor"]),
    ("onboard", "Setup", "first-run setup: AI login, project, skills", "jade onboard", ["jade onboard"]),
    ("update", "Setup", "check GitHub for a newer release (read only)", "jade update", ["jade update"]),
    ("commands", "Setup", "the command list as JSON (for editors and the desktop app)", "jade commands --json", ["jade commands --json"]),
]

SLASH_EXTRA = {  # what each slash command accepts after it, for the CLI tab and /help <word>
    "/model": ["list", "test"], "/backend": ["claude", "codex", "kiro", "gemini", "api", "auto"], "/agents": ["single", "parallel"],
    "/memory": ["brief", "search", "list", "stats"], "/skills": ["candidates"], "/phase": [str(i) for i in range(8)],
}
BACKEND_NAMES = ["claude", "codex", "kiro", "gemini", "api", "opencode", "copilot", "aider", "goose", "amp", "qwen", "grok", "custom", "auto"]
PROVIDER_NAMES = ["anthropic", "openai", "openrouter", "custom", "ollama", "gemini"]


# -- help -------------------------------------------------------------------------
def command_names() -> list[str]:
    return [c[0] for c in COMMANDS]


def help_text(paint=None) -> str:
    """`jade --help`: grouped by area, with an example under each command. `paint(color, text, bold)` colors it (Console.c); plain by default."""
    p = paint or (lambda _c, s, bold=False: s)
    out = ["usage: jade [options] [command]", "", "Jade CLI: a terminal agent with Jade's flows built in. Run `jade` alone for the interactive session.", ""]
    for g in GROUPS:
        out.append(p("magenta", g.upper(), True))
        for name, group, summary, _usage, examples in COMMANDS:
            if group == g:
                out.append("  " + p("cyan", f"{name:<10}", True) + summary)
                if examples:
                    out.append(f"  {'':<10}" + p("gray", "e.g. " + examples[0]))
        out.append("")
    out += ["OPTIONS", "  --backend NAME   claude|codex|kiro|gemini|api|... use that AI (or JADE_BACKEND)", "  --auto           auto-approve file edits (commands still ask)",
            "  --yolo           bridge AIs: no approvals, no sandbox (dangerous)", "  --plain          no colors or animation (also NO_COLOR=1)",
            "  --root DIR       project folder (default: the git root or the current folder)", "  --version        print the version", "",
            "In the session: /help lists the slash commands, /help <word> searches them, Tab completes.",
            "More: `jade <command> --help`. Exit codes: 0 done, 1 failed, 2 wrong usage or a fix is needed, 130 interrupted.", "Docs: docs/cli.md"]
    return "\n".join(out)


def commands_payload(slash_items: list, models: list[str] | None = None) -> dict:
    """The JSON of `jade commands --json`. Stable keys: schema, version, groups, commands, slash, backends, providers, models."""
    slash = []
    for name, desc in slash_items:
        word = name.split()[0]
        slash.append({"name": word, "usage": name, "summary": desc, "args": SLASH_EXTRA.get(word, [])})
    return {
        "schema": 1, "version": __version__, "groups": GROUPS,
        "commands": [{"name": n, "group": g, "summary": s, "usage": u, "examples": e} for n, g, s, u, e in COMMANDS],
        "slash": slash, "backends": BACKEND_NAMES, "providers": PROVIDER_NAMES, "models": list(models or []),
    }


def search_help(query: str, slash_items: list) -> list[tuple[str, str]]:
    """Slash commands and subcommands whose name or summary contains every word of the query."""
    words = [w for w in re.split(r"\s+", (query or "").lower().lstrip("/").strip()) if w]
    rows = [(n, d) for n, d in slash_items] + [(u, f"{s}  (jade {name})") for name, _g, s, u, _e in COMMANDS for n in [name]]
    if not words:
        return rows
    return [(n, d) for n, d in rows if all(w in (n + " " + d).lower() for w in words)]


# -- completion -------------------------------------------------------------------
def _split_last(line: str) -> tuple[str, str]:
    head, sep, tail = line.rpartition(" ")
    return head + sep, tail


def path_candidates(token: str, cwd: Path | None = None, limit: int = 50) -> list[str]:
    """Files and folders for a partly typed path. A leading @ (a file mention) is kept. Folders end with a separator."""
    at = "@" if token.startswith("@") else ""
    raw = token[len(at):]
    cut = max(raw.rfind("/"), raw.rfind("\\")) + 1
    prefix, name = raw[:cut], raw[cut:]
    folder = Path(os.path.expanduser(prefix)) if prefix else Path(".")
    folder = folder if folder.is_absolute() else (cwd or Path.cwd()) / folder
    try:
        entries = sorted(folder.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
    except OSError:
        return []
    out = []
    for p in entries:
        if p.name.lower().startswith(name.lower()) and not (p.name.startswith(".") and not name.startswith(".")):
            out.append(at + prefix + p.name + (os.sep if p.is_dir() else ""))
        if len(out) >= limit:
            break
    return out


def looks_like_path(token: str) -> bool:
    return token.startswith(("@", "./", ".\\", "../", "..\\", "~", "/")) or "/" in token or "\\" in token


def candidates(line: str, slash_items: list, models: list[str] | None = None, cwd: Path | None = None) -> tuple[int, list[str]]:
    """(start index of the word being completed, matching replacements). Nothing matches: (len(line), [])."""
    head, tail = _split_last(line)
    start = len(head)
    words = head.split()
    if not head and tail.startswith("/"):
        return 0, [n.split()[0] for n, _ in slash_items if n.split()[0].lower().startswith(tail.lower())]
    first = words[0].lower() if words else ""
    if first == "/model":
        pool = ["list", "test", *(models or [])]
    elif first in SLASH_EXTRA:
        pool = SLASH_EXTRA[first]
    elif first in ("/recall", "/team"):
        pool = []
    else:
        pool = []
    if pool and len(words) == 1:
        return start, [p for p in pool if p.lower().startswith(tail.lower())]
    if looks_like_path(tail):
        return start, path_candidates(tail, cwd)
    return start, []


def common_prefix(items: list[str]) -> str:
    return os.path.commonprefix(items) if items else ""


def tab_fallback(line: str, slash_items: list, models: list[str] | None = None, cwd: Path | None = None) -> tuple[str, list[str]]:
    """Windows without readline: a Tab typed into input() arrives as a tab character. Returns (the line completed as far as it is certain, the options)."""
    clean = line.replace("\t", "")
    start, opts = candidates(clean, slash_items, models, cwd)
    if not opts:
        return clean, []
    word = clean[start:]
    pre = common_prefix(opts)
    return clean[:start] + (pre if len(pre) > len(word) else word), opts


def model_names(cfg: dict | None = None, limit: int = 40) -> list[str]:
    """provider/model ids worth completing: the saved one, the recents, and every provider prefix."""
    out: list[str] = []
    cfg = cfg or {}
    if cfg.get("provider") and cfg.get("model"):
        out.append(f"{cfg['provider']}/{cfg['model']}")
    try:  # the same file `jade model` keeps; read here so completion does not import the providers
        from .config import config_dir

        for r in json.loads((config_dir() / "recent_models.json").read_text(encoding="utf-8"))[:8]:
            if isinstance(r, dict) and r.get("provider") in PROVIDER_NAMES and isinstance(r.get("model"), str):
                out.append(f"{r['provider']}/{r['model']}")
    except (OSError, ValueError):  # completion must never break the prompt
        pass
    out += [f"{p}/" for p in PROVIDER_NAMES]
    seen: list[str] = []
    for m in out:
        if m not in seen:
            seen.append(m)
    return seen[:limit]


# -- status line ------------------------------------------------------------------
def fmt_tokens(n: int) -> str:
    n = int(n or 0)
    return str(n) if n < 1000 else (f"{n / 1000:.1f}k" if n < 100000 else f"{n // 1000}k")


def status_segments(st: dict) -> list[tuple[int, str, str, str]]:
    """(priority, color, label, value); the lowest priority number is kept longest when the terminal is narrow."""
    mode = st.get("mode", "plan")
    agents = st.get("agents", "single")
    segs = [
        (1, "cyan", "ai", str(st.get("backend") or "-")),
        (2, "amber" if mode != "plan" else "green", "mode", mode),
        (3, "white", "model", str(st.get("model") or "-")),
        (4, "magenta", "tok", f"{fmt_tokens(st.get('tokens_in', 0))} in {fmt_tokens(st.get('tokens_out', 0))} out"),
        (5, "white", "branch", str(st.get("branch") or "-")),
        (6, "gray", "agents", agents),
    ]
    return segs


def status_line(st: dict, width: int, paint=None) -> str:
    """One line that fits `width` columns: drops the least important parts first, then cuts the model name. `paint(color, text)` colors it."""
    paint = paint or (lambda _c, t: t)
    segs = status_segments(st)
    sep = " | "

    def plain(items):
        return sep.join(f"{lab} {val}" for _p, _c, lab, val in items)

    keep = list(segs)
    while len(plain(keep)) > width and len(keep) > 2:
        keep.remove(max(keep, key=lambda s: s[0]))
    if len(plain(keep)) > width:  # still too wide: shorten the model
        keep = [(p, c, lab, (val[: max(4, len(val) - (len(plain(keep)) - width + 1))] + "~") if lab == "model" and len(val) > 5 else val) for p, c, lab, val in keep]
    return paint("gray", sep).join(paint("cyan", lab + " ") + paint(col, val) for _p, col, lab, val in keep)


# -- onboarding -------------------------------------------------------------------
def needs_onboarding(cfg: dict) -> bool:
    return not cfg.get("onboarded")


def ask_yes(input_fn, prompt: str, default: bool) -> bool:
    try:
        ans = str(input_fn(prompt + (" [Y/n] " if default else " [y/N] "))).strip().lower()
    except EOFError:
        return default
    return default if not ans else ans.startswith("y")


def run_onboarding(console, input_fn, cfg: dict, root: Path, detect, pick, render, list_skills, install_skills, save) -> dict:
    """First run: show the AIs found (and their logins), pick one, confirm the project, offer the Jade skills. Returns {backend, root, skills}.

    The collaborators are passed in so tests need no real CLI: detect(cfg, root) -> infos, pick(console, infos, input_fn, saved) -> (name, remember)|None,
    render(console, infos), list_skills(root) -> [{"name":..}], install_skills(root) -> (ok, message), save(key, value).
    """
    console.rule("WELCOME")
    console.write("First run: three quick steps. You can repeat them any time with `jade onboard`.")
    console.write(console.c("cyan", "1/3 your AI", bold=True) + " (the logins this computer already has)")
    infos = detect(cfg, root)
    render(console, infos)
    res = pick(console, infos, input_fn, cfg.get("backend"))
    backend = ""
    if res:
        backend, remember = res
        if remember:
            save("backend", backend)
    console.write(console.c("cyan", "2/3 your project", bold=True))
    chosen = root
    try:
        ans = str(input_fn(f"Work on {root}? [Y/n/other folder] ")).strip()
    except EOFError:
        ans = ""
    if ans and ans.lower() not in ("y", "yes"):
        if ans.lower() not in ("n", "no") and Path(ans).expanduser().is_dir():
            chosen = Path(ans).expanduser().resolve()
        else:
            console.status("warn", f"kept {root} (a folder path, or Enter, answers this)")
    console.write(console.c("cyan", "3/3 Jade skills", bold=True))
    names = {s["name"] for s in list_skills(chosen)}
    have = {"jade-workflow", "jade-openspec"} <= names
    installed = False
    if have:
        console.status("ok", f"{len(names)} skills found, the core ones included")
    elif ask_yes(input_fn, "The core Jade skills were not found. Install them into this project (offline, nothing outside the folder)?", False):
        ok, msg = install_skills(chosen)
        console.status("ok" if ok else "warn", msg)
        installed = ok
    else:
        console.status("info", "skipped; `jade doctor` lists what is missing")
    save("onboarded", "true")
    console.status("ok", "setup saved. Type /help in the session.")
    return {"backend": backend, "root": chosen, "skills": have or installed}


def install_core_skills(root: Path) -> tuple[bool, str]:
    """Runs scripts/install.py --core-only for `root` (the repo checkout this CLI lives in). Offline."""
    import subprocess

    script = Path(__file__).resolve().parents[2] / "scripts" / "install.py"
    if not script.is_file():
        return False, f"installer not found ({script}); run it from a Jade checkout"
    try:
        p = subprocess.run([sys.executable, str(script), "claude-code", "--project", str(root), "--core-only"], capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=120)
    except (OSError, subprocess.TimeoutExpired) as e:
        return False, f"installer failed: {e}"
    return p.returncode == 0, ("skills installed under .claude/skills" if p.returncode == 0 else "installer failed: " + (p.stderr or p.stdout).strip()[-200:])


# -- update check -----------------------------------------------------------------
def parse_version(text: str) -> tuple[int, ...]:
    m = re.search(r"(\d+)\.(\d+)\.(\d+)", str(text or ""))
    return tuple(int(x) for x in m.groups()) if m else ()


def latest_release(fetch=None, timeout: float = 6.0) -> dict:
    """The latest GitHub release: {tag, url}. `fetch(url, timeout) -> bytes` is replaced in tests. Read only."""
    if fetch is None:
        def fetch(url, tmo):
            import urllib.request

            req = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json", "User-Agent": f"jade-cli/{__version__}"})
            with urllib.request.urlopen(req, timeout=tmo) as r:  # noqa: S310 (a fixed https URL)
                return r.read(200_000)
    data = json.loads(fetch(RELEASES_API, timeout))
    return {"tag": str(data.get("tag_name", "")), "url": str(data.get("html_url") or RELEASES_URL)}


def cmd_update(console, fetch=None) -> int:
    """Prints whether a newer release exists and how to get it. Never installs. 0 checked, 2 could not check."""
    try:
        rel = latest_release(fetch)
    except Exception as e:  # network, DNS, bad JSON, rate limit
        console.status("err", f"could not check for updates ({type(e).__name__}). Fix: check your connection, or open {RELEASES_URL}")
        return 2
    new, cur = parse_version(rel["tag"]), parse_version(__version__)
    if new and new > cur:
        console.status("warn", f"update available: {__version__} -> {rel['tag']}")
        console.write(f"  release notes: {rel['url']}")
        console.write(f"  to update:     {UPDATE_COMMAND}")
    else:
        console.status("ok", f"jade {__version__} is up to date (latest release: {rel['tag'] or 'none'})")
    console.write("  Jade never installs updates by itself.")
    return 0
