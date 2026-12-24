"""`jade report`: the tasks done in a period, as a table in the terminal or an XLSX / CSV file."""
from __future__ import annotations

import datetime as dt
from pathlib import Path

from . import serve_reports as sr


def add_parser(sub, common) -> None:
    p = sub.add_parser("report", parents=[common], help="tasks done in a period: table, or an .xlsx / .csv file")
    p.add_argument("--from", dest="from_", metavar="YYYY-MM-DD", help="first day (default: Monday of this week)")
    p.add_argument("--to", metavar="YYYY-MM-DD", help="last day (default: today)")
    p.add_argument("--sources", default="jade,azure,github", help="comma list of jade, azure, github (default: all)")
    p.add_argument("--group-by", dest="group_by", choices=sr.GROUPS, default="day")
    p.add_argument("--format", choices=[*sr.FORMATS, "pdf"], default=None, help="xlsx or csv (needs --out); pdf is made in the desktop app")
    p.add_argument("--out", help="file to write (its extension must match --format)")
    p.add_argument("--delimiter", choices=[",", ";"], default=",", help="CSV separator; use ; for Excel with a decimal-comma locale")


def cmd_report(args, console) -> int:
    today = dt.date.today()
    start = args.from_ or (today - dt.timedelta(days=today.weekday())).isoformat()
    end = args.to or today.isoformat()
    fmt, out = args.format, args.out
    if fmt == "pdf":
        console.status("err", "PDF reports are made in the Jade desktop app (Reports page, Export PDF). Use --format xlsx or csv here.")
        return 2
    if out and not fmt:
        fmt = Path(out).suffix.lower().lstrip(".")
    if fmt and not out:
        console.status("err", "--format needs --out <file>")
        return 2
    sources = [s.strip() for s in args.sources.split(",") if s.strip()]
    from .app import find_root  # late import: app imports this module

    root = find_root(getattr(args, "root", None))
    try:
        data = sr.report_data({"from": start, "to": end, "sources": sources, "group_by": args.group_by}, root)
        res = sr.report_export({"format": fmt, "data": data, "path": str(Path(out).expanduser().resolve()), "delimiter": args.delimiter}) if fmt else None
    except ValueError as e:
        console.status("err", str(e))
        return 2
    for w in data["meta"]["warnings"]:
        console.status("warn", w)
    t = data["totals"]
    if res:
        console.status("ok", f"{res['rows']} row(s), {t['hours']:.2f} h -> {res['path']}")
        return 0
    if not data["rows"]:
        console.write(f"no tasks from {start} to {end}")
        return 0
    for r in data["rows"]:
        console.write(f"{r['date']}  {r['source']:<7} {r['id'][:14]:<14} {r['state'][:12]:<12} {r['hours']:>5.2f}h  {r['title'][:70]}")
    console.write(f"{t['count']} item(s), {t['hours']:.2f} h, {start} to {end}")
    return 0
