#!/usr/bin/env python3
"""Regenerate the static data the site reads (site/data/*.json and the copied docs).

Standard library only. Run from anywhere:

    python site/build-data.py             # everything; releases need the GitHub CLI (`gh`)
    python site/build-data.py --offline   # skip releases.json (keeps the committed file)
    python site/build-data.py --check     # exit 1 when a generated file is out of date (releases excluded)

Writes:
  site/data/commands.json   from `python -m jade_cli commands --json` (run in cli/)
  site/data/skills.json     from the frontmatter of skills/*/SKILL.md
  site/data/releases.json   from `gh release list/view` and `git tag`
  site/data/docs.json       index of the docs the browser renders
  site/data/docs/*.md       copies of docs/*.md and docs/adr/*.md
  site/assets/docs/*.png    doc images that site/assets does not already have
"""
from __future__ import annotations

import json
import re
import shutil
import struct
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
DATA = SITE / "data"
REPO = "julianoalvescode/jade-agent"
GITHUB = f"https://github.com/{REPO}"

# Site-friendly grouping for the skills page. Skills not listed land in "Other".
SKILL_GROUPS = {
    "Team and flow": ["jade-workflow", "jade-team", "jade-openspec", "jade-agile", "jade-memory", "jade-token-economy"],
    "Build": ["jade-frontend", "jade-backend", "jade-backend-contract", "jade-figma-to-code", "jade-ux-ui", "jade-architecture"],
    "Quality and safety": ["frontend-quality-gate", "jade-test-scenarios", "jade-security"],
    "Run and ship": ["jade-delivery", "jade-devops", "jade-observability", "jade-sre"],
}

DOC_ORDER = [
    ("install", "Start"), ("cli", "Start"), ("desktop", "Desktop"), ("desktop-themes", "Desktop"),
    ("gateway", "Desktop"), ("mcp", "Integrations"), ("connectors", "Integrations"),
    ("validation", "Quality"), ("evaluation-scenarios", "Quality"), ("orchestrator-prompt", "Quality"),
    ("site", "Quality"), ("adr/0001-jade-cli", "Decisions"), ("adr/0002-bridge-backends", "Decisions"), ("adr/0003-jade-desktop", "Decisions"), ("adr/0004-app-control", "Decisions"),
]


def write_json(path: Path, obj) -> str:
    text = json.dumps(obj, indent=2, ensure_ascii=False) + "\n"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")
    return text


def run(cmd: list[str], cwd: Path = ROOT) -> str:
    done = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, encoding="utf-8", check=True)
    return done.stdout


def build_commands() -> None:
    out = run([sys.executable, "-m", "jade_cli", "commands", "--json"], cwd=ROOT / "cli")
    write_json(DATA / "commands.json", json.loads(out))


def frontmatter(text: str) -> dict[str, str]:
    m = re.match(r"---\r?\n(.*?)\r?\n---", text, re.S)
    out: dict[str, str] = {}
    key = None
    for line in (m.group(1) if m else "").splitlines():
        kv = re.match(r"^([A-Za-z_-]+):\s*(.*)$", line)
        if kv:
            key = kv.group(1)
            out[key] = kv.group(2).strip().strip("\"'")
        elif key and line.startswith((" ", "\t")):
            out[key] = (out[key] + " " + line.strip()).strip()
    return out


def build_skills() -> None:
    group_of = {s: g for g, names in SKILL_GROUPS.items() for s in names}
    skills = []
    for path in sorted((ROOT / "skills").glob("*/SKILL.md")):
        meta = frontmatter(path.read_text(encoding="utf-8"))
        name = meta.get("name") or path.parent.name
        skills.append({
            "name": name,
            "group": group_of.get(name, "Other"),
            "description": meta.get("description", ""),
            "url": f"{GITHUB}/blob/main/skills/{path.parent.name}/SKILL.md",
        })
    groups = [g for g in SKILL_GROUPS if any(s["group"] == g for s in skills)]
    if any(s["group"] == "Other" for s in skills):
        groups.append("Other")
    write_json(DATA / "skills.json", {"schema": 1, "groups": groups, "skills": skills})


def kind_of(tag: str) -> str:
    return "desktop" if tag.startswith("desktop-v") else "agent"


def build_releases() -> bool:
    try:
        listing = json.loads(run(["gh", "release", "list", "--repo", REPO, "--limit", "50", "--json", "tagName"]))
        releases = []
        for item in listing:
            tag = item["tagName"]
            info = json.loads(run(["gh", "release", "view", tag, "--repo", REPO, "--json",
                                   "tagName,name,publishedAt,body,url,isPrerelease,assets"]))
            releases.append({
                "tag": info["tagName"],
                "name": info.get("name") or info["tagName"],
                "kind": kind_of(info["tagName"]),
                "published": info.get("publishedAt", ""),
                "prerelease": bool(info.get("isPrerelease")),
                "url": info["url"],
                "body": (info.get("body") or "").replace("\r\n", "\n").strip(),
                "assets": [{"name": a["name"], "size": a["size"], "url": a["url"]} for a in info.get("assets", [])],
            })
        tags = run(["git", "tag", "--sort=-creatordate"]).split()
    except (OSError, subprocess.CalledProcessError, json.JSONDecodeError) as exc:
        print(f"releases.json kept as is ({exc.__class__.__name__}: gh or git unavailable)", file=sys.stderr)
        return False
    releases.sort(key=lambda r: r["published"], reverse=True)
    write_json(DATA / "releases.json", {"schema": 1, "repo": REPO, "releases": releases, "tags": tags})
    return True


def png_size(path: Path) -> tuple[int, int]:
    head = path.read_bytes()[:24]
    return struct.unpack(">II", head[16:24])


def build_docs() -> None:
    target = DATA / "docs"
    if target.exists():
        shutil.rmtree(target)
    docs = []
    images: dict[str, dict] = {}
    for order, (slug, section) in enumerate(DOC_ORDER):
        src = ROOT / "docs" / (slug + ".md")
        text = src.read_text(encoding="utf-8")
        title = next((ln[2:].strip() for ln in text.splitlines() if ln.startswith("# ")), slug)
        dest = target / (slug + ".md")
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(text, encoding="utf-8", newline="\n")
        docs.append({"slug": slug, "title": title, "section": section, "file": f"data/docs/{slug}.md",
                     "github": f"{GITHUB}/blob/main/docs/{slug}.md", "order": order})
        for name in re.findall(r"\]\(assets/([^)\s]+\.png)\)", text):
            have = SITE / "assets" / name
            if not have.exists():
                copy = SITE / "assets" / "docs" / name
                copy.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / "docs" / "assets" / name, copy)
                have = copy
            w, h = png_size(have)
            images[name] = {"src": str(have.relative_to(SITE)).replace("\\", "/"), "width": w, "height": h}
    write_json(DATA / "docs.json", {"schema": 1, "github": f"{GITHUB}/blob/main/docs/", "docs": docs, "images": images})


def main(argv: list[str]) -> int:
    offline = "--offline" in argv
    if "--check" in argv:
        before = {p: p.read_bytes() for p in DATA.rglob("*") if p.is_file() and p.name != "releases.json"}
        build_commands(); build_skills(); build_docs()
        after = {p: p.read_bytes() for p in DATA.rglob("*") if p.is_file() and p.name != "releases.json"}
        if before != after:
            print("site/data is out of date: run python site/build-data.py", file=sys.stderr)
            return 1
        print("site/data is up to date")
        return 0
    build_commands(); build_skills(); build_docs()
    if not offline:
        build_releases()
    print("site data written to", DATA)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
