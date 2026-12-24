"""Tests for the learning loop (cli/jade_cli/learn.py, serve_learn.py, learn_cmd.py): heuristics, safe folders, nothing live without approval."""
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))

from jade_cli import learn, learn_cmd, serve  # noqa: E402
from jade_cli.skills import find_skill, list_skills, parse_frontmatter  # noqa: E402


class Out:
    def __init__(self):
        self.lines = []

    def write(self, s):
        self.lines += [json.loads(x) for x in s.splitlines() if x.strip()]

    def flush(self):
        pass


class FakeConsole:
    def __init__(self):
        self.out = []

    def tool_call(self, name, detail=""):
        self.out.append(("tool", name))

    def status(self, kind, text):
        self.out.append((kind, text))

    def write(self, text="", end="\n"):
        self.out.append(("write", text))


def stats(calls=0, warns=0, fix=False, skills=()):
    t = learn.Tap()
    for i in range(calls):
        t.on_call("read_file", json.dumps({"path": f"src/f{i}.py"}))
        if warns and i == 1:
            t.on_status("warn", "tool failed: exit 1")
    if warns and not calls:
        t.on_status("warn", "tool failed: exit 1")
    for s in skills:
        t.on_call("load_skill", json.dumps({"name": s}))
    return t


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / "proj"
        self.root.mkdir()
        self.old = {k: os.environ.get(k) for k in ("JADE_USER_DIR", "JADE_MEMORY_DB", "JADE_CONFIG_DIR")}
        os.environ["JADE_USER_DIR"] = str(Path(self.tmp.name) / "home")
        os.environ["JADE_MEMORY_DB"] = str(Path(self.tmp.name) / "mem.db")
        os.environ["JADE_CONFIG_DIR"] = str(Path(self.tmp.name) / "cfg")
        self.addCleanup(self._restore)

    def _restore(self):
        for k, v in self.old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def add_skill(self, name="demo-skill", body="# Demo\n\nStep one.\n", where=".claude/skills"):
        d = self.root / where / name
        d.mkdir(parents=True)
        (d / "SKILL.md").write_text(f"---\nname: {name}\ndescription: Demo. Use when testing.\n---\n{body}", encoding="utf-8")
        (d / "extra.txt").write_text("ref", encoding="utf-8")
        return d / "SKILL.md"


class HeuristicsTest(Base):
    def test_many_calls_draft(self):
        self.assertEqual(learn.should_draft(stats(8), "done", "x", None)[0], "many tool calls")
        self.assertEqual(learn.should_draft(stats(7), "done", "x", None)[0], "")

    def test_fix_after_failure(self):
        self.assertEqual(learn.should_draft(stats(5, warns=1), "done", "x", None)[0], "fix after a failure")
        self.assertEqual(learn.should_draft(stats(3, warns=1), "done", "x", None)[0], "")  # too small
        only_fail = learn.Tap()
        for i in range(4):
            only_fail.on_call("a", "")
        only_fail.on_status("warn", "tool failed")  # failure last: nothing was fixed
        self.assertEqual(learn.should_draft(only_fail, "done", "x", None)[0], "")

    def test_user_said_it_worked_uses_previous_turn(self):
        prev = {"task": "fix the login redirect", "stats": stats(4), "status": "done"}
        reason, st, task = learn.should_draft(stats(0), "done", "it worked, thanks!", prev)
        self.assertEqual((reason, task), ("you said it worked", "fix the login redirect"))
        self.assertIs(st, prev["stats"])
        self.assertEqual(learn.should_draft(stats(0), "done", "funcionou", {**prev, "stats": stats(2)})[0], "")
        self.assertEqual(learn.should_draft(stats(0), "done", "it worked " + "x" * 200, prev)[0], "")

    def test_failed_or_cancelled_turn_never_drafts(self):
        self.assertEqual(learn.should_draft(stats(12), "error", "x", None)[0], "")

    def test_tap_ignores_cancel_and_budget_warnings_and_reads_skills(self):
        t = learn.Tap()
        t.on_status("warn", "cancelled")
        t.on_status("warn", "model output hit max_tokens")
        t.on_status("info", "ok")
        self.assertEqual(t.warns, [])
        t.on_call("load_skill", '{"name": "jade-memory"}')
        t.on_call("load_skill", '{"name": "../x"}')
        self.assertEqual(t.skills, ["jade-memory"])

    def test_attach_wraps_the_console_once(self):
        con = FakeConsole()
        tap = learn.attach(con)
        self.assertIs(learn.attach(con), tap)
        con.tool_call("read_file", "{}")
        con.status("warn", "tool failed: boom")
        self.assertEqual((len(tap.calls), len(tap.warns)), (1, 1))
        self.assertEqual(con.out, [("tool", "read_file"), ("warn", "tool failed: boom")])  # the original methods still ran


class DraftTest(Base):
    def test_draft_format_is_agentskills_compatible(self):
        t = stats(5, warns=1)
        name, text = learn.draft_skill("Fix the login redirect loop after OAuth", t, "fix after a failure", now="2026-12-23")
        self.assertRegex(name, r"^[a-z0-9][a-z0-9-]{0,63}$")
        meta, body = parse_frontmatter(text)
        self.assertEqual(meta["name"], name)
        self.assertIn("Use when", meta["description"])
        self.assertTrue(meta["triggers"])
        self.assertIn("## Steps", body)
        self.assertIn("`read_file` on `src/f0.py`", body)
        self.assertIn("## Watch out", body)
        learn.validate_skill(name, text)

    def test_draft_redacts_secrets_and_collapses_repeats(self):
        t = learn.Tap()
        for _ in range(3):
            t.on_call("run_command", json.dumps({"command": "pytest"}))
        name, text = learn.draft_skill("Use key sk-ant-abcdefghijklmnop to deploy", t, "many tool calls")
        self.assertNotIn("sk-ant-abcdefghijklmnop", text)
        self.assertIn("(x3)", text)

    def test_validate_rejects_secret_wrong_name_and_empty(self):
        _, text = learn.draft_skill("fix login", stats(5), "r")
        with self.assertRaises(ValueError):
            learn.validate_skill("other-name", text)
        with self.assertRaises(ValueError):
            learn.validate_skill("x", text.replace("Steps", "Steps sk-ant-abcdefghijklmnop"))
        with self.assertRaises(ValueError):
            learn.validate_skill("x", "---\nname: x\ndescription: d\n---\n")


class CandidateTest(Base):
    def draft(self):
        name, text = learn.draft_skill("Fix the login redirect loop", stats(8), "many tool calls")
        return name, text

    def test_writes_only_inside_candidates_and_nothing_goes_live(self):
        name, text = self.draft()
        d = learn.write_candidate(self.root, "project", name, text)
        self.assertEqual(d, (self.root / ".jade" / "skills" / "candidates" / name).resolve())
        self.assertIsNone(find_skill(self.root, name))
        self.assertNotIn(name, [s["name"] for s in list_skills(self.root)])
        self.assertFalse((self.root / ".jade" / "skills" / name).exists())
        # every file written so far lives under candidates/
        files = [p for p in (self.root / ".jade").rglob("*") if p.is_file()]
        self.assertTrue(files and all("candidates" in p.parts for p in files))

    def test_bad_names_and_scopes_are_refused(self):
        _, text = self.draft()
        for bad in ("../evil", "a/b", "candidates", "patches", "A", "", "x" * 70, None):
            with self.assertRaises(ValueError):
                learn.write_candidate(self.root, "project", bad, text)
        with self.assertRaises(ValueError):
            learn.write_candidate(self.root, "system", "x", text)
        self.assertFalse((self.root.parent / "evil").exists())

    def test_approve_moves_to_live_and_is_found(self):
        name, text = self.draft()
        learn.write_candidate(self.root, "project", name, text)
        live = learn.approve_candidate(self.root, "project", name)
        self.assertEqual(live, (self.root / ".jade" / "skills" / name).resolve())
        self.assertFalse((self.root / ".jade" / "skills" / "candidates" / name).exists())
        self.assertIsNotNone(find_skill(self.root, name))

    def test_approve_refuses_a_name_that_already_exists_anywhere(self):
        self.add_skill("login-redirect-loop")
        _, text = learn.draft_skill("fix login redirect loop", stats(8), "r")
        name, _ = learn.draft_skill("fix login redirect loop", stats(8), "r")
        self.assertEqual(name, "login-redirect-loop")
        learn.write_candidate(self.root, "project", name, text)
        with self.assertRaises(ValueError):
            learn.approve_candidate(self.root, "project", name)
        self.assertTrue((self.root / ".jade" / "skills" / "candidates" / name / "SKILL.md").is_file())

    def test_user_scope_goes_to_the_user_folder(self):
        name, text = self.draft()
        learn.write_candidate(self.root, "user", name, text)
        home = Path(os.environ["JADE_USER_DIR"]) / "skills"
        self.assertTrue((home / "candidates" / name / "SKILL.md").is_file())
        learn.approve_candidate(self.root, "user", name)
        self.assertTrue((home / name / "SKILL.md").is_file())
        self.assertIsNotNone(find_skill(self.root, name))

    def test_reject_deletes_only_the_candidate(self):
        name, text = self.draft()
        learn.write_candidate(self.root, "project", name, text)
        learn.reject_candidate(self.root, "project", name)
        self.assertEqual(learn.list_candidates(self.root), [])
        with self.assertRaises(ValueError):
            learn.reject_candidate(self.root, "project", name)

    def test_learner_drafts_a_candidate_not_a_live_skill(self):
        con = FakeConsole()
        lr = learn.Learner(self.root, con, dict(learn.DEFAULTS))
        lr.begin()
        for i in range(9):
            con.tool_call("read_file", json.dumps({"path": f"a{i}.py"}))
        evs = lr.end("Fix the login redirect loop", "done", "done")
        self.assertEqual([e["event"] for e in evs], ["learn_candidate"])
        self.assertEqual(len(learn.list_candidates(self.root)), 1)
        self.assertIsNone(find_skill(self.root, evs[0]["name"]))
        # a second identical task does not create a duplicate
        lr.begin()
        for i in range(9):
            con.tool_call("read_file", "{}")
        self.assertEqual(lr.end("Fix the login redirect loop", "done", ""), [])

    def test_auto_skills_off_drafts_nothing(self):
        con = FakeConsole()
        lr = learn.Learner(self.root, con, {"auto_skills": False, "nudge_every": 0})
        lr.begin()
        for _ in range(10):
            con.tool_call("x", "")
        self.assertEqual(lr.end("a big task", "done", ""), [])
        self.assertFalse((self.root / ".jade").exists())


class PatchTest(Base):
    def make(self):
        src = self.add_skill()
        t = stats(3, warns=1, skills=["demo-skill"])
        made = learn.propose_patches(self.root, t, "do the thing")
        return src, made

    def test_proposal_does_not_touch_the_skill(self):
        src, made = self.make()
        self.assertEqual(len(made), 1)
        self.assertIn("Step one.", src.read_text(encoding="utf-8"))
        self.assertNotIn("Learned pitfalls", src.read_text(encoding="utf-8"))
        rows = learn.list_patches(self.root)
        self.assertEqual(rows[0]["skill"], "demo-skill")
        self.assertTrue(any(l.startswith("+- Seen while using this skill") for l in rows[0]["diff"]))
        self.assertEqual(learn.propose_patches(self.root, stats(3, warns=1, skills=["demo-skill"]), "x"), [])  # same patch twice

    def test_no_problems_or_unknown_skill_no_patch(self):
        self.add_skill()
        self.assertEqual(learn.propose_patches(self.root, stats(3, skills=["demo-skill"])), [])
        self.assertEqual(learn.propose_patches(self.root, stats(3, warns=1, skills=["ghost"])), [])

    def test_approve_writes_an_override_inside_jade_skills_and_keeps_the_original(self):
        src, made = self.make()
        out = learn.approve_patch(self.root, made[0]["id"])
        self.assertEqual(out, (self.root / ".jade" / "skills" / "demo-skill" / "SKILL.md").resolve())
        self.assertIn("Learned pitfalls", out.read_text(encoding="utf-8"))
        self.assertTrue((out.parent / "extra.txt").is_file())  # references travel with the override
        self.assertNotIn("Learned pitfalls", src.read_text(encoding="utf-8"))  # the original is never edited
        self.assertEqual(find_skill(self.root, "demo-skill"), out)
        self.assertEqual(learn.list_patches(self.root), [])

    def test_patch_for_a_jade_skill_is_applied_in_place_and_stale_patches_are_refused(self):
        src = self.add_skill("mine", where=".jade/skills")
        made = learn.propose_patches(self.root, stats(3, warns=1, skills=["mine"]))
        src.write_text(src.read_text(encoding="utf-8") + "\nedited by hand\n", encoding="utf-8")
        with self.assertRaises(ValueError):
            learn.approve_patch(self.root, made[0]["id"])
        self.assertNotIn("Learned pitfalls", src.read_text(encoding="utf-8"))
        made = learn.propose_patches(self.root, stats(3, warns=1, skills=["mine"]))
        learn.approve_patch(self.root, made[0]["id"])
        self.assertIn("Learned pitfalls", src.read_text(encoding="utf-8"))

    def test_reject_and_bad_ids(self):
        _, made = self.make()
        for bad in ("../x", "zz", "", None, "0" * 12):
            with self.assertRaises(ValueError):
                learn.reject_patch(self.root, bad)
        learn.reject_patch(self.root, made[0]["id"])
        self.assertEqual(learn.list_patches(self.root), [])

    def test_learner_proposes_a_patch_after_a_turn_with_a_loaded_skill(self):
        self.add_skill()
        con = FakeConsole()
        lr = learn.Learner(self.root, con, {"auto_skills": False, "nudge_every": 0})
        lr.begin()
        con.tool_call("load_skill", '{"name": "demo-skill"}')
        con.status("warn", "tool failed: pytest exit 1")
        evs = lr.end("run tests", "done", "")
        self.assertEqual([e["event"] for e in evs], ["skill_patch_proposed"])


class ProfileTest(Base):
    def test_profile_roundtrip_and_compact_injection(self):
        self.assertEqual(learn.with_profile("BRIEF"), "BRIEF")
        learn.save_profile({"language": "pt-BR", "style": "short", "tools": ["pnpm"], "notes": ["no emojis"]})
        out = learn.with_profile("BRIEF")
        self.assertTrue(out.endswith("BRIEF"))
        self.assertIn("language pt-BR", out)
        self.assertIn("tools pnpm", out)
        self.assertLessEqual(len(learn.profile_brief({"language": "x", "style": "", "tools": [], "notes": ["n" * 190] * 20})), 500)

    def test_profile_rejects_secrets_and_junk(self):
        for bad in ({"notes": ["token=abcdefghijk123"]}, {"language": "x" * 41}, {"tools": "pnpm"}, {"notes": ["a\nb"]}, [], {"tools": ["t"] * 21}):
            with self.assertRaises(ValueError):
                learn.save_profile(bad)

    def test_apply_value_fields(self):
        learn.apply_profile_value("tools", "pnpm")
        learn.apply_profile_value("tools", "pnpm")
        learn.apply_profile_value("language", "pt-BR")
        self.assertEqual(learn.load_profile()["tools"], ["pnpm"])
        self.assertEqual(learn.load_profile()["language"], "pt-BR")
        with self.assertRaises(ValueError):
            learn.apply_profile_value("shell", "x")


class NudgeTest(Base):
    def test_suggestions_by_kind(self):
        msgs = ["let's use SQLite for the cache.", "I prefer small commits.", "ok", "vamos fazer isso com uma lista, por favor"]
        sug = learn.suggest_memory(msgs, [{"task": "fix login", "warn": "tool failed"}], [("run_command", '{"command": "pnpm test"}')], learn.load_profile())
        kinds = {(s["kind"], s.get("field")) for s in sug}
        self.assertIn(("decision", None), kinds)
        self.assertIn(("preference", "notes"), kinds)
        self.assertLessEqual(len(sug), 4)
        self.assertEqual(len({s["id"] for s in sug}), len(sug))

    def test_nudge_every_n_turns_and_off(self):
        con = FakeConsole()
        lr = learn.Learner(self.root, con, {"auto_skills": False, "nudge_every": 2})
        evs = []
        for msg in ("let's use SQLite for the cache.", "thanks"):
            lr.begin()
            evs += lr.end(msg, "done", "")
        self.assertEqual([e["event"] for e in evs], ["memory_suggest"])
        self.assertEqual(evs[0]["suggestions"][0]["kind"], "decision")
        # the same suggestion is not offered twice
        lr.begin()
        lr.end("x", "done", "")
        lr.begin()
        again = [s for e in lr.end("y", "done", "") if e["event"] == "memory_suggest" for s in e["suggestions"]]
        self.assertEqual([s for s in again if s["kind"] == "decision"], [])
        off = learn.Learner(self.root, FakeConsole(), {"auto_skills": False, "nudge_every": 0})
        for _ in range(6):
            off.begin()
            self.assertEqual(off.end("let's use SQLite for the cache.", "done", ""), [])

    def test_settings_validation(self):
        cur = dict(learn.DEFAULTS)
        self.assertEqual(learn.clean_settings({"nudge_every": 0}, cur)["nudge_every"], 0)
        for bad in ({"nudge_every": -1}, {"nudge_every": 51}, {"nudge_every": "5"}, {"nudge_every": True}, {"auto_skills": "yes"}):
            with self.assertRaises(ValueError):
                learn.clean_settings(bad, cur)


class ServerTest(Base):
    def setUp(self):
        super().setUp()
        self.srv = serve.Server(io.StringIO(), Out())

    def ask(self, type_, **kw):
        self.srv.out.lines.clear()
        self.srv.handle({"type": type_, "id": 3, "root": str(self.root), **kw})
        return self.srv.out.lines[-1]

    def test_candidate_flow_through_requests(self):
        name, text = learn.draft_skill("Fix the login redirect loop", stats(8), "many tool calls")
        learn.write_candidate(self.root, "project", name, text)
        r = self.ask("learn_candidates")
        self.assertTrue(r["ok"])
        self.assertEqual([c["name"] for c in r["candidates"]], [name])
        self.assertEqual(r["settings"]["nudge_every"], 5)
        r = self.ask("learn_edit", name=name, text=text.replace("## Steps", "## Steps\n0. Check the OAuth callback first."))
        self.assertTrue(r["ok"], r)
        self.assertIn("Check the OAuth callback", self.ask("learn_candidates")["candidates"][0]["text"])
        self.assertIsNone(find_skill(self.root, name))
        r = self.ask("learn_approve", name=name)
        self.assertTrue(r["ok"])
        self.assertEqual(self.srv.out.lines[-2]["event"], "learn_approved")
        self.assertIsNotNone(find_skill(self.root, name))
        self.assertEqual(self.ask("learn_candidates")["candidates"], [])

    def test_requests_refuse_traversal_and_wrong_scope(self):
        for kw in ({"name": "../x"}, {"name": "candidates"}, {"name": None}, {"name": "ok", "scope": "system"}):
            for t in ("learn_approve", "learn_reject"):
                r = self.ask(t, **kw)
                self.assertEqual(r["event"], "error", (t, kw))
        r = self.ask("learn_edit", name="ghost", text="x")
        self.assertEqual(r["event"], "error")
        self.assertEqual(self.ask("skill_patch_approve", id="../../x")["event"], "error")

    def test_edit_cannot_create_a_candidate_or_change_the_name(self):
        name, text = learn.draft_skill("Fix the login redirect loop", stats(8), "r")
        self.assertEqual(self.ask("learn_edit", name=name, text=text)["event"], "error")  # no such candidate
        learn.write_candidate(self.root, "project", name, text)
        self.assertEqual(self.ask("learn_edit", name=name, text=text.replace(f"name: {name}", "name: other"))["event"], "error")

    def test_patch_requests(self):
        self.add_skill()
        made = learn.propose_patches(self.root, stats(3, warns=1, skills=["demo-skill"]))
        r = self.ask("skill_patch_list")
        self.assertEqual(r["patches"][0]["id"], made[0]["id"])
        self.assertTrue(self.ask("skill_patch_approve", id=made[0]["id"])["ok"])
        self.assertEqual(self.ask("skill_patch_list")["patches"], [])

    def test_settings_profile_and_memory_save(self):
        self.assertEqual(self.ask("learn_settings", nudge_every=3)["settings"]["nudge_every"], 3)
        self.assertEqual(self.ask("learn_settings", nudge_every=99)["event"], "error")
        self.assertEqual(self.ask("learn_settings")["settings"]["nudge_every"], 3)
        self.assertFalse((Path(os.environ["JADE_CONFIG_DIR"]) / "config.json").exists())  # not saved unless save=true
        self.ask("learn_settings", nudge_every=4, save=True)
        self.assertEqual(json.loads((Path(os.environ["JADE_CONFIG_DIR"]) / "config.json").read_text())["learn_nudge_every"], 4)
        self.assertTrue(self.ask("profile_set", profile={"language": "pt-BR", "style": "", "tools": [], "notes": []})["ok"])
        self.assertEqual(self.ask("profile_get")["profile"]["language"], "pt-BR")
        self.assertEqual(self.ask("profile_set", profile={"notes": ["password=hunter2hunter2"]})["event"], "error")
        r = self.ask("memory_save", kind="preference", title="Uses pnpm", field="tools", value="pnpm")
        self.assertEqual(r["saved_to"], "profile")
        self.assertEqual(learn.load_profile()["tools"], ["pnpm"])
        r = self.ask("memory_save", kind="decision", title="Use SQLite for the cache", body="Stdlib only")
        self.assertEqual(r["saved_to"], "memory")
        self.assertIn("Use SQLite for the cache", [e["title"] for e in self.ask("memory_list")["entries"]])
        self.assertEqual(self.ask("memory_save", kind="secret", title="x")["event"], "error")

    def test_memory_suggest_without_a_session_is_empty(self):
        self.assertEqual(self.ask("memory_suggest")["suggestions"], [])


class CommandTest(Base):
    def test_learn_command_lists_approves_and_rejects(self):
        name, text = learn.draft_skill("Fix the login redirect loop", stats(8), "r")
        learn.write_candidate(self.root, "project", name, text)
        con = FakeConsole()
        learn_cmd.run(self.root, [], con)
        self.assertTrue(any(name in t for k, t in con.out if k == "write"))
        learn_cmd.run(self.root, ["approve", name], con)
        self.assertIsNotNone(find_skill(self.root, name))
        learn_cmd.run(self.root, ["approve", "../x"], con)
        self.assertEqual(con.out[-1][0], "err")
        learn_cmd.run(self.root, ["nudge", "0"], con)
        self.assertEqual(con.out[-1], ("write", "memory nudges: off"))
        learn_cmd.run(self.root, ["nudge", "abc"], con)
        self.assertEqual(con.out[-1][0], "err")


if __name__ == "__main__":
    unittest.main()
