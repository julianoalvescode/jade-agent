#!/usr/bin/env python3
"""Check that every relative link and image in README.md and docs/*.md points to a file. Standard library only."""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LINK = re.compile(r"!?\[[^\]]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)|<img[^>]+src=\"([^\"]+)\"")


def broken(root: Path = ROOT) -> list[str]:
    bad = []
    files = [root / "README.md", *sorted((root / "docs").rglob("*.md"))]
    for md in files:
        text = md.read_text(encoding="utf-8")
        text = re.sub(r"```.*?```", "", text, flags=re.S)  # code blocks hold examples, not links
        for m in LINK.finditer(text):
            link = m.group(1) or m.group(2)
            if "://" in link or link.startswith(("#", "mailto:")):
                continue
            target = (md.parent / link.split("#")[0]).resolve()
            if not target.exists():
                bad.append(f"{md.relative_to(root)}: {link}")
    return bad


if __name__ == "__main__":
    problems = broken()
    print("\n".join(problems) if problems else "docs links: OK")
    sys.exit(1 if problems else 0)
