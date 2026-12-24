"""Terminal side of the learning loop: `/learn ...` and `/skills candidates` in the session, `jade skills candidates` outside it.

  /learn                       candidates, pending skill patches and the nudge setting
  /learn show <name>           print a candidate's SKILL.md
  /learn approve <name>        candidate -> live (.jade/skills/<name>); /learn reject <name>
  /learn patches               pending patches with their diff;  /learn patch approve|reject <id>
  /learn nudge [n]             show or set how often Jade suggests memory entries (0 = off)
  /learn profile               the user profile that is injected into the prompt
  /learn save <decision|lesson|preference> <title>   save one entry now
Candidates of the user scope are written with `--user`, e.g. `/learn approve <name> --user`.
"""
from __future__ import annotations

from pathlib import Path

from . import config as cfgmod
from . import learn


def after_turn(rt, learner, task: str, status: str, text: str) -> None:
    """Terminal: run after each interactive turn and print one line per learning event."""
    for ev in learner.end(task, status, text):
        k = ev["event"]
        if k == "learn_candidate":
            rt.console.status("info", f"learned a candidate skill '{ev['name']}' ({ev['reason']}); review it with /learn")
        elif k == "skill_patch_proposed":
            rt.console.status("info", f"proposed a patch to skill '{ev['skill']}'; review it with /learn patches")
        elif k == "memory_suggest":
            for s in ev["suggestions"]:
                rt.console.status("info", f"save to memory? [{s['kind']}] {s['title']}  ->  /learn save {s['kind']} {s['title']}")


def make_learner(rt):
    lr = getattr(rt, "learner", None)
    if lr is None:
        lr = rt.learner = learn.Learner(rt.root, rt.console, learn.settings_from_cfg(rt.cfg))
    return lr


def candidates_lines(root: Path) -> list[str]:
    rows = learn.list_candidates(root)
    if not rows:
        return ["no candidate skills yet. Jade drafts one after a complex task."]
    return [f"{r['name']:<28}{r['scope']:<9}{r['description'][:70]}" for r in rows]


def run(rt_or_root, args: list[str], con) -> None:
    root = rt_or_root if isinstance(rt_or_root, Path) else Path(rt_or_root.root)
    scope = "user" if "--user" in args else "project"
    args = [a for a in args if a != "--user"]
    sub = args[0] if args else ""
    try:
        if sub in ("", "list", "candidates"):
            for ln in candidates_lines(root):
                con.write(ln)
            patches = learn.list_patches(root)
            if patches:
                con.status("info", f"{len(patches)} skill patch(es) waiting: /learn patches")
            n = learn.settings_from_cfg(cfgmod.load())["nudge_every"]
            con.write(f"memory nudges: every {n} turns" if n else "memory nudges: off")
        elif sub == "show" and len(args) == 2:
            learn.check_name(args[1])
            con.write((learn.candidates_dir(root, scope) / args[1] / "SKILL.md").read_text(encoding="utf-8"))
        elif sub == "approve" and len(args) == 2:
            p = learn.approve_candidate(root, scope, args[1])
            con.status("ok", f"approved: {p}")
        elif sub == "reject" and len(args) == 2:
            learn.reject_candidate(root, scope, args[1])
            con.status("ok", "rejected")
        elif sub == "patches":
            rows = learn.list_patches(root)
            for r in rows or []:
                con.write(f"{r['id']}  {r['skill']}  {r['reason']}")
                for ln in r["diff"]:
                    con.write("  " + ln)
            if not rows:
                con.write("no skill patches waiting")
        elif sub == "patch" and len(args) == 3 and args[1] in ("approve", "reject"):
            if args[1] == "approve":
                con.status("ok", f"patched: {learn.approve_patch(root, args[2])}")
            else:
                learn.reject_patch(root, args[2])
                con.status("ok", "patch rejected")
        elif sub == "nudge":
            if len(args) == 2:
                cur = learn.clean_settings({"nudge_every": int(args[1])}, learn.settings_from_cfg(cfgmod.load()))
                cfgmod.set_value("learn_nudge_every", str(cur["nudge_every"]))
            n = learn.settings_from_cfg(cfgmod.load())["nudge_every"]
            con.write(f"memory nudges: every {n} turns" if n else "memory nudges: off")
        elif sub == "profile":
            con.write(learn.profile_brief() or "profile is empty (edit it in the desktop app: Memory > You)")
        elif sub == "save" and len(args) >= 3:
            con.status("ok", "saved to " + learn.save_suggestion(root, args[1], " ".join(args[2:])))
        else:
            con.write(__doc__ or "")
    except (ValueError, OSError) as e:
        con.status("err", str(e))
