"""Parallel sub-agents in `jade serve --jsonl` and the terminal CLI. Scripted provider and fake CLIs, no network."""
import itertools
import json
import os
import re
import subprocess
import sys
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))
sys.path.insert(0, str(ROOT / "tests"))

from jade_cli import agents, app, config  # noqa: E402
from jade_cli.providers.base import Provider, Response, Usage  # noqa: E402
from test_cli_serve import SECRET, Base  # noqa: E402

LABEL = re.compile(r"Your part \((.*?)\):")


def resp(text):
    return Response([{"type": "text", "text": text}], "end_turn", Usage(10, 5))


def use(name, args, tid):
    return Response([{"type": "tool_use", "id": tid, "name": name, "input": args}], "tool_use", Usage(10, 5))


def spawn(*parts):
    return "Plan\nJADE-SPAWN: " + json.dumps([{"label": p[0], "task": p[1], **({"write": True} if len(p) > 2 and p[2] else {})} for p in parts])


class Router(Provider):
    """Main turn prints `plan`; sub-agents answer by their task keyword; the follow-up echoes what it was given."""

    name = "fake"

    def __init__(self, plan, delay=0.0):
        super().__init__("k", "claude-sonnet-4-5")
        self.plan, self.delay = plan, delay
        self.lock = threading.Lock()
        self.spans, self.tools, self.systems, self.followups = {}, {}, [], []
        self.ids = itertools.count(1)

    def stream(self, system, messages, tools, on_text=None):
        first = messages[0]["content"]
        r = self._sub(first, messages, tools) if first.startswith("You are a sub-agent") else self._main(system, messages)
        if on_text and r.text:
            on_text(r.text)
        return r

    def _main(self, system, messages):
        last = messages[-1]["content"]
        with self.lock:
            self.systems.append(" ".join(p["text"] for p in system))
        if isinstance(last, str) and last.startswith("Sub-agent results:"):
            self.followups.append(last)
            return resp("FINAL answer")
        return resp(self.plan)

    def _sub(self, first, messages, tools):
        label = LABEL.search(first).group(1)
        t0 = time.monotonic()
        with self.lock:
            self.tools[label] = [t["name"] for t in tools]
        try:
            time.sleep(self.delay)
            if "SLOW" in first:
                time.sleep(0.3)
                return use("list_dir", {"path": "."}, f"t{next(self.ids)}")
            if "SECRET" in first:
                return resp("key " + SECRET)
            if "WRITE" in first and len(messages) == 1 and "write_file" in self.tools[label]:
                return use("write_file", {"path": "new.txt", "content": "x\n"}, "w1")
            if "RUN" in first and len(messages) == 1:
                return use("run_command", {"command": "python -c pass"}, "r1")
            return resp(f"result of {label}")
        finally:
            with self.lock:
                self.spans[label] = (t0, time.monotonic())


class AgentsBase(Base):
    def go(self, plan, mode="parallel", max_=3, access="read", delay=0.0, **kw):
        self.prov = Router(plan, delay)
        self.start(self.prov)
        self.begin(access=access, agents_mode=mode, agents_max=max_, **kw)
        return self.prov

    def run_turn(self, text="Split this"):
        self.send(text)
        return self.done(len(self.of("done")) + 1)

    def names(self):
        return [e["event"] for e in self.out.events]

    def git_repo(self):
        proj = Path(self.project)
        (proj / "a.txt").write_text("a\n")
        for args in (["init", "-q"], ["add", "."], ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]):
            subprocess.run(["git", *args], cwd=proj, check=True, capture_output=True)


TWO = spawn(("Alpha", "do alpha"), ("Beta", "do beta"))


class ModeTests(AgentsBase):
    def test_single_mode_strips_and_ignores_marker(self):
        prov = self.go(TWO, mode="single")
        s = self.of("session")[-1]
        self.assertEqual((s["agents_mode"], s["agents_max"]), ("single", 3))
        d = self.run_turn()
        self.assertEqual(d["status"], "done")
        self.assertNotIn("JADE-SPAWN", d["text"])
        self.assertNotIn("JADE-SPAWN", json.dumps(self.of("text_delta")))
        self.assertFalse(self.of("agents_plan"))
        self.assertNotIn("JADE-SPAWN", prov.systems[0])
        self.assertEqual(len(prov.systems), 1)  # no follow-up turn

    def test_defaults_and_set_agents(self):
        self.start(Router(TWO))
        self.begin()
        s = self.of("session")[-1]
        self.assertEqual((s["agents_mode"], s["agents_max"]), ("single", 3))
        rid = self.req("set_agents", mode="parallel", max=4)
        self.wait(lambda e: e.get("reply_to") == rid)
        s = self.of("session")[-1]
        self.assertEqual((s["agents_mode"], s["agents_max"]), ("parallel", 4))
        self.send("x")
        self.done()
        for bad in ({"mode": "many", "max": 3}, {"mode": "parallel", "max": 5}, {"mode": "parallel", "max": 1},
                    {"mode": "parallel", "max": True}, {"mode": "parallel", "max": "3"}):
            rid = self.req("set_agents", **bad)
            self.assertEqual(self.wait(lambda e, rid=rid: e.get("reply_to") == rid)["event"], "error", bad)
        rid = self.req("start_session", root=self.project, memory=False, agents_mode="x")
        self.assertEqual(self.wait(lambda e: e.get("reply_to") == rid)["event"], "error")

    def test_parallel_flow_order_and_followup(self):
        prov = self.go(TWO)
        d = self.run_turn()
        self.assertEqual((d["status"], d["text"]), ("done", "FINAL answer"))
        names = self.names()
        plan = self.of("agents_plan")[0]["agents"]
        self.assertEqual([(a["agent_id"], a["label"], a["write"]) for a in plan], [("a1", "Alpha", False), ("a2", "Beta", False)])
        self.assertEqual(sorted(e["agent_id"] for e in self.of("agent_start")), ["a1", "a2"])
        dones = {e["agent_id"]: e for e in self.of("agent_done")}
        self.assertEqual({k: (v["status"], v["text"]) for k, v in dones.items()},
                         {"a1": ("done", "result of Alpha"), "a2": ("done", "result of Beta")})
        self.assertEqual(self.of("agents_done")[0], {"event": "agents_done", "count": 2, "ok": 2, "failed": 0})
        self.assertLess(names.index("agents_plan"), names.index("agent_start"))
        self.assertLess(names.index("agents_done"), names.index("done"))
        fin = [i for i, e in enumerate(self.out.events) if e["event"] == "text_delta" and "FINAL" in e["text"]][0]
        self.assertGreater(fin, names.index("agents_done"))
        self.assertEqual(len(self.of("done")), 1)
        f = prov.followups[0]
        self.assertTrue(f.startswith("Sub-agent results:"))
        self.assertIn("result of Alpha", f)
        self.assertIn("result of Beta", f)
        self.assertNotIn("JADE-SPAWN", json.dumps(self.of("text_delta")))
        self.assertIn("independent parts", prov.systems[0])

    def test_bad_json_warns_and_spawns_nothing(self):
        self.go("x\nJADE-SPAWN: [not json")
        d = self.run_turn()
        self.assertEqual(d["status"], "done")
        self.assertFalse(self.of("agents_plan"))
        self.assertTrue(any(e["level"] == "warn" and "JADE-SPAWN" in e["text"] for e in self.of("status")))
        self.go("x\nJADE-SPAWN: {\"a\": 1}")
        self.assertFalse(self.of("agents_plan"))

    def test_cap_at_max(self):
        self.go(spawn(*[(f"P{i}", f"do {i}") for i in range(4)]), max_=2)
        self.run_turn()
        self.assertEqual([a["label"] for a in self.of("agents_plan")[0]["agents"]], ["P0", "P1"])
        self.assertEqual(self.of("agents_done")[0]["count"], 2)

    def test_agents_overlap_in_time(self):
        prov = self.go(spawn(("A", "a"), ("B", "b"), ("C", "c")), delay=0.4)
        self.run_turn()
        spans = list(prov.spans.values())
        self.assertEqual(len(spans), 3)
        self.assertLess(max(s[0] for s in spans), min(s[1] for s in spans))  # all three ran at the same moment


class ControlTests(AgentsBase):
    def test_cancel_agent_stops_one(self):
        self.go(spawn(("Slow", "SLOW"), ("Fast", "quick")))
        self.send("Split this")
        self.wait(lambda e: e["event"] == "agent_tool" and e["agent_id"] == "a1")
        rid = self.req("cancel_agent", agent_id="a1")
        self.assertTrue(self.wait(lambda e: e.get("reply_to") == rid)["ok"])
        d = self.done()
        by = {e["agent_id"]: e["status"] for e in self.of("agent_done")}
        self.assertEqual(by, {"a1": "interrupted", "a2": "done"})
        self.assertEqual(self.of("agents_done")[0]["ok"], 1)
        self.assertEqual((d["status"], d["text"]), ("done", "FINAL answer"))
        for bad in ("a", "b1", "a1234", 5):
            rid = self.req("cancel_agent", agent_id=bad)
            self.assertEqual(self.wait(lambda e, rid=rid: e.get("reply_to") == rid)["event"], "error")

    def test_cancel_stops_all_and_skips_followup(self):
        prov = self.go(spawn(("S1", "SLOW"), ("S2", "SLOW")))
        self.send("Split this")
        self.wait(lambda e: e["event"] == "agent_tool" and e["agent_id"] == "a2")
        rid = self.req("cancel")
        self.wait(lambda e: e.get("reply_to") == rid)
        d = self.done()
        self.assertEqual(d["status"], "interrupted")
        self.assertEqual({e["status"] for e in self.of("agent_done")}, {"interrupted"})
        self.assertEqual(prov.followups, [])

    def test_cancel_agent_without_agents(self):
        self.go(TWO)
        rid = self.req("cancel_agent", agent_id="a1")
        self.assertEqual(self.wait(lambda e: e.get("reply_to") == rid)["event"], "error")


class AccessTests(AgentsBase):
    def test_write_agent_gets_worktree_and_changed_files(self):
        self.git_repo()
        prov = self.go(spawn(("Writer", "WRITE it", True), ("Reader", "look", False)), access="edit")
        d = self.run_turn()
        self.assertEqual(d["status"], "done")
        start = {e["agent_id"]: e for e in self.of("agent_start")}
        dones = {e["agent_id"]: e for e in self.of("agent_done")}
        wd = Path(start["a1"]["workdir"])
        self.assertEqual(wd.parent.parent.name, "worktrees")
        self.assertTrue(str(wd).startswith(str(config.config_dir())))
        self.assertEqual(dones["a1"]["changed_files"], ["new.txt"])
        self.assertTrue((wd / "new.txt").exists())
        self.assertFalse((Path(self.project) / "new.txt").exists())
        self.assertEqual(start["a2"]["workdir"], str(Path(self.project).resolve()))
        self.assertEqual(dones["a2"]["changed_files"], [])
        self.assertNotIn("write_file", prov.tools["Reader"])
        self.assertIn("write_file", prov.tools["Writer"])
        self.assertIn("new.txt", prov.followups[0])
        self.assertIn(str(wd), prov.followups[0])

    def test_read_session_forces_read_only(self):
        self.git_repo()
        prov = self.go(spawn(("Writer", "WRITE it", True), ("R", "look")), access="read")
        self.run_turn()
        self.assertNotIn("write_file", prov.tools["Writer"])
        a1 = [e for e in self.of("agent_done") if e["agent_id"] == "a1"][0]
        self.assertIn("read-only", a1["detail"])
        self.assertEqual(a1["changed_files"], [])
        self.assertFalse((Path(self.project) / "new.txt").exists())
        self.assertFalse((config.config_dir() / "worktrees").exists())

    def test_write_without_git_runs_read_only(self):
        prov = self.go(spawn(("Writer", "WRITE it", True), ("R", "look")), access="edit")
        self.run_turn()
        a1 = [e for e in self.of("agent_done") if e["agent_id"] == "a1"][0]
        self.assertIn("no git repository", a1["detail"])
        self.assertNotIn("write_file", prov.tools["Writer"])
        self.assertEqual(a1["status"], "done")

    def test_approval_request_carries_agent_id(self):
        self.git_repo()
        self.go(spawn(("Runner", "RUN it", True), ("R", "look")), access="edit")
        self.send("Split this")
        ap = self.wait(lambda e: e["event"] == "approval_request")
        self.assertEqual(ap["agent_id"], "a1")
        rid = self.req("approve", approval_id=ap["approval_id"], answer="y")
        self.wait(lambda e: e.get("reply_to") == rid)
        self.assertEqual(self.done()["status"], "done")


class SafetyTests(AgentsBase):
    def test_secrets_are_redacted_everywhere(self):
        prov = self.go(spawn(("Leaky", "SECRET please"), ("R", "look")))
        self.run_turn()
        self.assertNotIn(SECRET, json.dumps(self.out.events))
        self.assertNotIn(SECRET, prov.followups[0])
        self.assertIn("result of R", prov.followups[0])

    def test_result_text_is_capped(self):
        class Big(Router):
            def _sub(self, first, messages, tools):
                return resp("x" * 9000)

        self.prov = Big(TWO)
        self.start(self.prov)
        self.begin(agents_mode="parallel")
        self.run_turn()
        self.assertTrue(all(len(e["text"]) == 4000 for e in self.of("agent_done")))


class BridgeAgentsTests(Base):
    def test_fake_cli_agents_run_as_separate_processes(self):
        os.environ["FAKE_SPAWN"] = json.dumps([{"label": "Alpha", "task": "a"}, {"label": "Beta", "task": "b"}])
        self.addCleanup(os.environ.pop, "FAKE_SPAWN", None)
        self.start()
        self.begin(backend="codex", agents_mode="parallel", agents_max=3)
        self.send("Split this")
        d = self.done()
        self.assertEqual(d["status"], "done")
        calls = self.calls()
        self.assertEqual(len(calls), 4)  # main, two sub-agents, follow-up
        self.assertEqual(len({c["pid"] for c in calls}), 4)
        subs = [c for c in calls if "sub-agent of Jade" in c["stdin"]]
        self.assertEqual(len(subs), 2)
        self.assertTrue(all("read-only" in " ".join(c["argv"]) for c in subs))
        self.assertIn("Sub-agent results:", calls[-1]["stdin"])
        self.assertEqual(self.of("agents_done")[0]["ok"], 2)
        self.assertEqual({e["text"] for e in self.of("agent_done")}, {"JADE ONLINE"})
        self.assertIn("independent parts", calls[0]["stdin"])
        self.assertNotIn("JADE-SPAWN:", json.dumps(self.of("text_delta")))


class UnitTests(unittest.TestCase):
    def test_parse_spawn(self):
        ok, warn = agents.parse_spawn('[{"label": "A", "task": "t", "write": true}, {"task": "u", "write": "yes"}, {"label": "x"}, 5]', 3)
        self.assertEqual((warn, [(a["label"], a["write"]) for a in ok]), ("", [("A", True), ("Agent 2", False)]))
        self.assertEqual(agents.parse_spawn("nope", 3)[0], [])
        self.assertEqual(agents.parse_spawn("[]", 3)[0], [])
        self.assertEqual(len(agents.parse_spawn(json.dumps([{"task": str(i)} for i in range(9)]), 4)[0]), 4)

    def test_tap_console_and_strip(self):
        seen = []
        con = SimpleNamespace(write=lambda t="", end="\n": seen.append(t))
        agents.tap_console(con)
        con.write("hello")
        con.write('  JADE-SPAWN: [{"task": "x"}]')
        self.assertEqual((seen, con.spawn_lines), (["hello"], ['[{"task": "x"}]']))
        self.assertEqual(agents.strip_spawn("a\nJADE-SPAWN: []\nb"), "a\nb")

    def test_changed_files_parses_untracked_and_renames(self):
        import tempfile

        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            for args in (["init", "-q"],):
                subprocess.run(["git", *args], cwd=d, check=True, capture_output=True)
            (d / "old.txt").write_text("1\n")
            subprocess.run(["git", "add", "."], cwd=d, check=True, capture_output=True)
            subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "i"], cwd=d, check=True, capture_output=True)
            subprocess.run(["git", "mv", "old.txt", "new name.txt"], cwd=d, check=True, capture_output=True)
            (d / "sub").mkdir()
            (d / "sub" / "u.txt").write_text("u\n")
            self.assertEqual(sorted(agents.changed_files(d)), ["new name.txt", "sub/u.txt"])

    def test_terminal_slash_agents(self):
        lines = []
        con = SimpleNamespace(status=lambda k, t: lines.append((k, t)), write=lambda *a: None, c=lambda c, t, bold=False: t)
        rt = SimpleNamespace(console=con, agents_mode="single", agents_max=3, agent=None)
        app.slash(rt, "/agents")
        self.assertEqual(lines[-1], ("info", "agents: single"))
        app.slash(rt, "/agents parallel 4")
        self.assertEqual((rt.agents_mode, rt.agents_max), ("parallel", 4))
        self.assertEqual(lines[-1], ("info", "agents: parallel (max 4)"))
        app.slash(rt, "/agents parallel 9")
        self.assertEqual(lines[-1][0], "warn")
        self.assertEqual(rt.agents_max, 4)
        app.slash(rt, "/agents single")
        self.assertEqual((rt.agents_mode, rt.agents_max), ("single", 4))

    def test_terminal_turn_prints_progress(self):
        prov = Router(TWO)
        lines, inputs = [], []
        con = SimpleNamespace(status=lambda k, t: lines.append(t), c=lambda c, t, bold=False: t, write=lambda t="", end="\n": None,
                              hud=lambda s: None)
        import tempfile

        with tempfile.TemporaryDirectory() as d:
            os.environ["JADE_CONFIG_DIR"] = d
            self.addCleanup(os.environ.pop, "JADE_CONFIG_DIR", None)
            args = SimpleNamespace(root=d, backend=None, model=None, auto=False, yolo=False, no_picker=True, title=None, max_tokens=0, max_cost=0.0,
                                   provider=None, base_url=None)
            rt = app.Runtime(args, con, lambda p: inputs.append(p) or "n", prov)
            rt.agents_mode = "parallel"
            rt.ensure_provider()
            rt.build_agent("")
            res = app.run_agents_turn(rt, "Split this")
        self.assertEqual((res.status, res.text), ("done", "FINAL answer"))
        text = "\n".join(lines)
        self.assertIn("agents: a1 Alpha, a2 Beta", text)
        self.assertIn("a1 done", text)
        self.assertIn("agents done: 2/2 ok", text)


if __name__ == "__main__":
    unittest.main()
