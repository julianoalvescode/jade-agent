#!/usr/bin/env python3
"""Render ANSI terminal output to a standalone HTML page (for screenshots). Standard library only.

Usage: render_ansi_html.py input.ans output.html [--title TEXT]
Then capture with headless Edge/Chrome:
  msedge --headless --screenshot=out.png --window-size=1000,700 file:///path/output.html
"""
import html
import re
import sys
from pathlib import Path

SGR = re.compile(r"\x1b\[([0-9;]*)m")
OTHER = re.compile(r"\x1b\[[0-9;?]*[A-Za-ln-z]")

PAGE = """<!doctype html><meta charset="utf-8"><title>{title}</title>
<style>
body{{margin:0;background:#05060a;display:flex;justify-content:center;padding:18px}}
.term{{border:1px solid #1d2b3a;border-radius:8px;box-shadow:0 0 28px #00f0ff22;overflow:hidden;background:#05060a}}
.bar{{background:#0b1018;color:#6e7687;font:12px Consolas,monospace;padding:6px 12px;border-bottom:1px solid #1d2b3a}}
.bar b{{color:#ff00aa}}
pre{{margin:0;padding:14px 16px;color:#e1e6f0;font:14px/1.25 'Cascadia Mono',Consolas,'DejaVu Sans Mono',monospace;
background:repeating-linear-gradient(0deg,#05060a 0,#05060a 2px,#070912 3px)}}
</style><div class="term"><div class="bar"><b>●</b> {title}</div><pre>{body}</pre></div>
"""


def convert(text: str) -> str:
    text = OTHER.sub("", text.replace("\r", ""))
    out, pos, open_span = [], 0, False
    for m in SGR.finditer(text):
        out.append(html.escape(text[pos : m.start()]))
        pos = m.end()
        if open_span:
            out.append("</span>")
            open_span = False
        codes = [c for c in m.group(1).split(";") if c != ""]
        if not codes or codes == ["0"]:
            continue
        style = []
        i = 0
        while i < len(codes):
            c = codes[i]
            if c == "1":
                style.append("font-weight:bold")
            elif c == "2":
                style.append("opacity:.6")
            elif c == "38" and codes[i + 1 : i + 2] == ["2"] and len(codes) >= i + 5:
                style.append("color:rgb(%s,%s,%s)" % tuple(codes[i + 2 : i + 5]))
                i += 4
            i += 1
        out.append('<span style="%s">' % ";".join(style))
        open_span = True
    out.append(html.escape(text[pos:]))
    if open_span:
        out.append("</span>")
    return "".join(out)


def main(argv):
    if len(argv) < 3:
        print(__doc__)
        return 2
    title = argv[argv.index("--title") + 1] if "--title" in argv else "JADE://NET"
    text = Path(argv[1]).read_text(encoding="utf-8")
    Path(argv[2]).write_text(PAGE.format(title=html.escape(title), body=convert(text)), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
