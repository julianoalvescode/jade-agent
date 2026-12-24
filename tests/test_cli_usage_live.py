"""Usage as percent and several accounts per CLI: source parsers (fixtures), the accounts store, env-var mapping and the no-token guarantee."""
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))

from jade_cli import accounts, backends, serve_agents, usage, usage_live  # noqa: E402
from jade_cli import config as cfgmod  # noqa: E402

NOW = 1_800_000_000


def token_count(primary, secondary, ts="2026-12-24T10:00:00Z", plan=None):
    rl = {"primary": primary, "secondary": secondary}
    if plan:
        rl["plan_type"] = plan
    return json.dumps({"timestamp": ts, "type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": {"input_tokens": 10}}, "rate_limits": rl}})


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        env = mock.patch.dict(os.environ, {"JADE_CONFIG_DIR": str(self.root / "cfg")})
        env.start()
        self.addCleanup(env.stop)


class CodexParserTests(Base):
    def test_primary_and_secondary_become_5h_and_week(self):
        lines = ["not json", token_count({"used_percent": 0.0, "window_minutes": 300, "resets_at": NOW + 17940}, {"used_percent": 6.4, "window_minutes": 10080, "resets_at": NOW + 270000}, plan="plus")]
        got = usage_live.parse_codex_rate_limits(lines, now=NOW)
        self.assertEqual(got["plan"], "plus")
        self.assertEqual(got["windows"], [{"id": "5h", "used_percent": 0.0, "resets_at": NOW + 17940}, {"id": "week", "used_percent": 6.4, "resets_at": NOW + 270000}])

    def test_the_newest_event_wins_and_old_builds_print_resets_in_seconds(self):
        lines = [token_count({"used_percent": 90, "window_minutes": 300, "resets_at": 1}, None), token_count({"used_percent": 12, "window_minutes": 300, "resets_in_seconds": 600}, None)]
        got = usage_live.parse_codex_rate_limits(lines, now=NOW)
        self.assertEqual(got["windows"], [{"id": "5h", "used_percent": 12.0, "resets_at": NOW + 600}])

    def test_clamps_percent_and_ignores_events_without_numbers(self):
        got = usage_live.parse_codex_rate_limits([token_count({"used_percent": 180, "window_minutes": 300}, {"used_percent": "x"})], now=NOW)
        self.assertEqual([w["used_percent"] for w in got["windows"]], [100.0])
        self.assertIsNone(usage_live.parse_codex_rate_limits(['{"payload": {"type": "agent_message"}}', token_count(None, None)], now=NOW))

    def test_reads_the_newest_rollout_tail_and_never_a_secret_named_file(self):
        home = self.root / "codexhome"
        day = home / "sessions" / "2026" / "12" / "24"
        day.mkdir(parents=True)
        (day / "rollout-2026-12-24T10-00-00-abc.jsonl").write_text("\n".join(["x" * 10, token_count({"used_percent": 7, "window_minutes": 300, "resets_at": NOW}, None)]), encoding="utf-8")
        decoy = day / "rollout-token.jsonl"  # newer, higher number, but its name says secret: it must not be opened
        decoy.write_text(token_count({"used_percent": 99, "window_minutes": 300, "resets_at": NOW}, None), encoding="utf-8")
        (home / "auth.json").write_text('{"tokens": {"access_token": "SECRET"}}', encoding="utf-8")
        opened = []
        real = Path.open

        def spy(self, *a, **k):
            opened.append(self.name)
            return real(self, *a, **k)

        with mock.patch.object(Path, "open", spy):
            got = usage_live.read_codex(str(home))
        self.assertEqual(got["windows"][0]["used_percent"], 7.0)
        self.assertEqual(opened, ["rollout-2026-12-24T10-00-00-abc.jsonl"])
        self.assertTrue(usage_live._safe_rollout(day / "rollout-2026-12-24T10-00-00-abc.jsonl"))
        self.assertFalse(usage_live._safe_rollout(decoy))
        self.assertFalse(usage_live._safe_rollout(home / "auth.json"))

    def test_missing_home_is_none(self):
        self.assertIsNone(usage_live.read_codex(str(self.root / "nope")))


class ClaudeTests(Base):
    def test_events_per_window_type_become_percent(self):
        usage.save_limits("claude", "work", {"status": "allowed", "rateLimitType": "five_hour", "resetsAt": NOW + 3600, "utilization": 0.42})
        usage.save_limits("claude", "work", {"status": "allowed", "rateLimitType": "seven_day", "resetsAt": NOW + 86400 * 3, "utilization": 0.1})
        info = json.loads(usage.limits_path().read_text(encoding="utf-8"))["claude:work"]
        got = usage_live.claude_windows(info, now=NOW)
        self.assertEqual([(w["id"], w["used_percent"]) for w in got["windows"]], [("5h", 42.0), ("week", 10.0)])

    def test_no_utilization_or_a_rolled_over_window_shows_nothing(self):
        self.assertIsNone(usage_live.claude_windows({"rateLimitType": "five_hour", "status": "allowed", "resetsAt": NOW + 5}, now=NOW))
        self.assertIsNone(usage_live.claude_windows({"types": {"five_hour": {"utilization": 0.5, "resetsAt": NOW - 5}}}, now=NOW))
        self.assertIsNone(usage_live.claude_windows(None))

    def test_auth_status_json_gives_email_org_plan_and_nothing_else(self):
        out = '{"loggedIn": true, "authMethod": "claude.ai", "email": "a@b.dev", "orgName": "Acme", "subscriptionType": "max", "accessToken": "SECRET"}'
        got = accounts.parse_claude_status(out)
        self.assertEqual(got, {"logged_in": True, "email": "a@b.dev", "org": "Acme", "plan": "max"})
        self.assertNotIn("SECRET", json.dumps(got))
        self.assertFalse(accounts.parse_claude_status("garbage")["logged_in"])

    def test_codex_login_status_has_no_email(self):
        self.assertEqual(accounts.parse_codex_status("Logged in using ChatGPT\n", 0)["method"], "ChatGPT")
        self.assertFalse(accounts.parse_codex_status("Not logged in", 1)["logged_in"])


class ViewAndCacheTests(Base):
    def test_view_lists_each_agent_with_the_default_account_first(self):
        usage.save_limits("claude", "", {"status": "allowed", "rateLimitType": "five_hour", "resetsAt": int(time.time()) + 600, "utilization": 0.3})
        v = usage_live.view({"backends": {"claude": {"accounts": {"work": str(self.root / "w")}, "account": "work"}}})
        names = [a["name"] for a in v["agents"]]
        self.assertEqual(names, ["claude", "codex", "copilot", "kiro"])
        claude = v["agents"][0]
        self.assertEqual([a["name"] for a in claude["accounts"]], ["", "work"])
        self.assertEqual(claude["active"], "work")
        self.assertEqual(claude["accounts"][0]["windows"][0]["used_percent"], 30.0)  # the system default has its own numbers
        self.assertEqual(claude["accounts"][1]["windows"], [])  # work has none yet: "updates when Claude runs"
        self.assertFalse(v["agents"][3]["supports_accounts"])  # kiro documents no account variable
        self.assertTrue(usage_live.cache_path().is_file())

    def test_after_run_refreshes_the_cache_and_never_raises(self):
        with mock.patch.object(usage_live, "refresh", side_effect=RuntimeError("boom")):
            usage_live.after_run("codex", "", "")
        usage_live.after_run("grok", "", "")  # not an agent of the bar: nothing happens


class AccountsStoreTests(Base):
    def server(self):
        out = {}

        class Srv(serve_agents.AgentsMixin):
            def reply(self, rid, **kw):
                out.clear()
                out.update(kw)

        return Srv(), out

    def test_env_var_mapping_per_agent(self):
        self.assertEqual(accounts.env_for("claude", "/x"), {"CLAUDE_CONFIG_DIR": "/x"})
        self.assertEqual(accounts.env_for("codex", "/x"), {"CODEX_HOME": "/x"})
        self.assertEqual(accounts.env_for("copilot", "/x"), {"COPILOT_HOME": "/x"})
        self.assertEqual(accounts.env_for("kiro", "/x"), {})
        self.assertEqual(accounts.env_for("claude", ""), {})
        self.assertFalse(accounts.supported("kiro"))
        self.assertTrue(all(accounts.supported(n) for n in ("claude", "codex", "copilot")))

    def test_add_rename_default_remove(self):
        s, out = self.server()
        with mock.patch.object(accounts, "start_login", return_value={"command": "claude auth login", "env": "CLAUDE_CONFIG_DIR", "log": "x"}) as st:
            s.do_account_add(1, {"backend": "claude", "name": "Work"})
            d = out["dir"]
            self.assertTrue(accounts.is_jade_dir(d) and Path(d).is_dir())
            self.assertEqual(st.call_args.args, ("claude", d))
            s.do_account_add(2, {"backend": "claude", "name": "work 2"})
            with self.assertRaises(ValueError):
                s.do_account_add(3, {"backend": "claude", "name": "Work"})
            with self.assertRaises(ValueError):
                s.do_account_add(4, {"backend": "kiro", "name": "x"})
        s.do_account_default(5, {"backend": "claude", "name": "Work"})
        s.do_account_rename(6, {"backend": "claude", "name": "Work", "new_name": "Job"})
        self.assertEqual(sorted(out["accounts"]), ["Job", "work 2"])
        self.assertEqual(backends.accounts_of(cfgmod.load(), "claude")["Job"], d)
        self.assertEqual(cfgmod.load()["backends"]["claude"]["account"], "Job")  # the default followed the rename
        with self.assertRaises(ValueError):
            s.do_account_rename(7, {"backend": "claude", "name": "Job", "new_name": "work 2"})
        s.do_account_remove(8, {"backend": "claude", "name": "Job", "delete": True})
        self.assertTrue(out["deleted"])
        self.assertFalse(Path(d).exists())
        self.assertEqual(cfgmod.load()["backends"]["claude"]["account"], "")
        self.assertEqual(s.parse_account({"account": "work 2"}, "claude"), "work 2")  # a session picks its own account

    def test_remove_deletes_only_folders_jade_created(self):
        s, out = self.server()
        foreign = self.root / "my-own-claude-dir"
        s.do_account_save(1, {"backend": "claude", "name": "mine", "dir": str(foreign)})
        s.do_account_remove(2, {"backend": "claude", "name": "mine", "delete": True})
        self.assertFalse(out["deleted"])
        self.assertTrue(foreign.is_dir())
        self.assertFalse(accounts.delete_dir(str(self.root)))

    def test_failed_login_start_leaves_no_folder_or_account(self):
        s, _ = self.server()
        with mock.patch.object(accounts, "start_login", side_effect=ValueError("not installed")):
            with self.assertRaises(ValueError):
                s.do_account_add(1, {"backend": "codex", "name": "a"})
        self.assertEqual(backends.accounts_of(cfgmod.load(), "codex"), {})
        self.assertFalse((accounts.root() / "codex").exists() and any((accounts.root() / "codex").iterdir()))

    def test_login_runs_the_clis_own_command_with_the_account_variable(self):
        fake = ROOT / "tests" / "fake_agent_cli.py"
        d = accounts.root() / "claude" / "a"
        d.mkdir(parents=True)
        with mock.patch.dict(os.environ, {"JADE_CLAUDE_BIN": str(fake), "FAKE_AGENT_LOG": str(self.root / "log"), "FAKE_OUT": "text"}):
            info = accounts.start_login("claude", str(d))
            self.assertEqual((info["command"], info["env"]), ("claude auth login", "CLAUDE_CONFIG_DIR"))
            for _ in range(50):
                if (self.root / "log").is_file() and (self.root / "log").read_text(encoding="utf-8").strip():
                    break
                time.sleep(0.1)
        logged = json.loads((self.root / "log").read_text(encoding="utf-8").splitlines()[0])
        self.assertEqual(logged["argv"], ["auth", "login"])
        self.assertEqual(logged["env"]["CLAUDE_CONFIG_DIR"], str(d))


class NoTokenTests(unittest.TestCase):
    def test_sources_never_name_a_credential_file(self):
        for f in ("usage_live.py", "accounts.py"):
            src = (ROOT / "cli" / "jade_cli" / f).read_text(encoding="utf-8")
            for bad in ("auth.json", ".credentials.json", "id_token", "access_token", "refresh_token", "keychain.get", "oauth_creds"):
                self.assertNotIn(bad, src, f"{f} mentions {bad}")

    def test_secret_names_are_refused(self):
        for n in ("auth.json", ".credentials.json", "token.txt", "oauth_creds.json", "secrets.env", "id.pem"):
            self.assertTrue(accounts.SECRET_NAME.search(n), n)
        self.assertFalse(accounts.SECRET_NAME.search("rollout-2026-12-24T10-00-00-abc.jsonl"))

    def test_the_cache_holds_no_token_fields(self):
        with tempfile.TemporaryDirectory() as t, mock.patch.dict(os.environ, {"JADE_CONFIG_DIR": t}):
            with mock.patch.object(accounts, "identity", return_value={"logged_in": True, "email": "a@b.dev", "org": "", "plan": "pro", "checked": 1}):
                usage_live.refresh("claude", "", "", with_identity=True)
            text = usage_live.cache_path().read_text(encoding="utf-8")
        self.assertIn("a@b.dev", text)
        self.assertNotRegex(text, r"(?i)token|secret|password")


if __name__ == "__main__":
    unittest.main()
