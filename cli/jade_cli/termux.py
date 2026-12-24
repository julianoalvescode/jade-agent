"""Terminal helpers for the interactive `jade`: slash-command autocomplete with descriptions, and interrupt-and-redirect.

  matches("/mo", SLASH_HELP)      -> [("/model", "show or change the model")]
  complete_line("/m", items)      -> ("list", [...]) several candidates, ("line", "/model") exactly one, ("exact"|"none", ...)
  install_readline(items, models)  Tab completion where Python has readline (macOS, Linux); on Windows a Tab typed into input() lists the options (ux.tab_fallback)
  turn_with_redirect(...)         Ctrl+C once stops the turn; you type a correction that continues the same thread
"""
from __future__ import annotations


def names(items: list) -> list[tuple[str, str]]:
    """[("/model [id]", "show...")] -> [("/model", "show...")]: the command word and its description."""
    return [(n.split()[0], d) for n, d in items]


def matches(prefix: str, items: list) -> list[tuple[str, str]]:
    p = (prefix or "").strip().lower()
    return [(n, d) for n, d in names(items) if n.lower().startswith(p)] if p.startswith("/") else []


def complete_line(line: str, items: list) -> tuple[str, object]:
    """Decide what to do with a typed slash word. The arguments after the first word are kept."""
    word, sep, rest = line.partition(" ")
    if not word.startswith("/"):
        return "none", []
    if any(n.lower() == word.lower() for n, _ in names(items)):
        return "exact", line
    found = matches(word, items)
    if len(found) == 1:
        return "line", found[0][0] + sep + rest
    return ("list", found) if found else ("none", [])


def install_readline(items: list, models: list | None = None) -> bool:
    """Tab completes slash commands, their arguments, model names and file paths. False when this Python has no readline (Windows)."""
    try:
        import readline
    except ImportError:
        return False
    from . import ux

    table = dict(names(items))

    def completer(text, state):
        buf = readline.get_line_buffer()
        start, opts = ux.candidates(buf, items, models)
        word = buf[start:]
        opts = [o for o in opts if o.lower().startswith(word.lower())]
        return opts[state] if state < len(opts) else None

    def show(_sub, found, _longest):
        print()
        for n in found:
            print(f"  {n:<16}{table.get(n, '')}")
        print(end="", flush=True)

    readline.set_completer_delims(" \t\n")
    readline.set_completer(completer)
    readline.parse_and_bind("bind ^I rl_complete" if "libedit" in (readline.__doc__ or "") else "tab: complete")
    try:
        readline.set_completion_display_matches_hook(show)
    except AttributeError:
        pass
    return True


def turn_with_redirect(run_turn, line: str, ask, say, cancel=None):
    """Run a turn. If it is interrupted (Ctrl+C once), ask for a correction and run it as the next turn of the same thread.

    run_turn(text) -> result with .status; ask(prompt) -> text; say(text) prints a note; cancel() stops background work.
    An empty correction, Ctrl+C again or end of input leaves the interrupted result as it is.
    """
    from .agent import Result

    while True:
        try:
            res = run_turn(line)
        except KeyboardInterrupt:
            if cancel:
                cancel()
            res = Result("interrupted", detail="interrupted by user")
        if res.status != "interrupted":
            return res
        say("stopped. Type a correction to continue this same thread, or press Enter to leave it.")
        try:
            fix = str(ask("redirect> ")).strip()
        except (EOFError, KeyboardInterrupt):
            return res
        if not fix:
            return res
        line = fix
