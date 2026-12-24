"""`jade search <words>` and the `/recall <words>` slash command: full-text search over your earlier Jade sessions."""
from __future__ import annotations

from pathlib import Path

from . import recall


def add_parser(sub, common) -> None:
    p = sub.add_parser("search", parents=[common], help="search your earlier sessions (full text, secrets redacted)")
    p.add_argument("query", nargs="*", help="words to look for (all must match)")
    p.add_argument("--all", action="store_true", help="every project (default: the current project)")
    p.add_argument("--project", help="only this project name")
    p.add_argument("--ai", help="only sessions from this backend (claude, codex, kiro, api)")
    p.add_argument("--since", metavar="YYYY-MM-DD")
    p.add_argument("--until", metavar="YYYY-MM-DD")
    p.add_argument("--limit", type=int, default=10)
    p.add_argument("--rebuild", action="store_true", help="rebuild the index from the saved sessions first")


def show(console, query: str, project: str | None, limit: int = 10, **kw) -> int:
    ix = recall.Index()
    try:
        hits = ix.search(query, limit, project, **kw)
    finally:
        ix.close()
    if not hits:
        console.write("no matching past sessions")
        return 1
    for h in hits:
        console.write(console.c("cyan", h["date"]) + "  " + console.c("gray", h["session_id"]) + f"  [{h['project']}] " + h["title"][:80])
        console.write("    " + h["snippet"])
    return 0


def cmd_search(args, console) -> int:
    if args.rebuild:
        ix = recall.Index()
        try:
            st = ix.rebuild()
        finally:
            ix.close()
        console.status("ok", f"index rebuilt: {st['sessions']} sessions, {st['messages']} messages ({st['mode']})")
    query = " ".join(args.query).strip()
    if not query:
        if args.rebuild:
            return 0
        console.status("err", "usage: jade search <words> [--all] [--project NAME] [--since DATE] [--until DATE]")
        return 2
    from .app import find_root

    project = args.project or (None if args.all else Path(find_root(getattr(args, "root", None))).name)
    return show(console, query, project, args.limit, backend=args.ai, since=args.since, until=args.until)
