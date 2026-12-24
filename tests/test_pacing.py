"""Pacing: allowance math (working days, reserve, weights, DST, reset in the middle of a day), status, projection, alerts, economy mode, estimates."""
import json
import os
import sys
import tempfile
import unittest
from datetime import date, datetime, timedelta, timezone, tzinfo
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))

from jade_cli import pacing as P  # noqa: E402
from jade_cli import usage  # noqa: E402

BRT = timezone(timedelta(hours=-3))


class USEastern(tzinfo):
    """A zone with DST (2026: starts Sunday 8 March 02:00, ends Sunday 1 November 02:00), because zoneinfo may have no tz database on Windows."""

    def _dst(self, dt):
        naive = dt.replace(tzinfo=None)
        return timedelta(hours=1) if datetime(2026, 3, 8, 2) <= naive < datetime(2026, 11, 1, 2) else timedelta(0)

    def utcoffset(self, dt):
        return timedelta(hours=-5) + self._dst(dt)

    def dst(self, dt):
        return self._dst(dt)

    def tzname(self, dt):
        return "EDT" if self._dst(dt) else "EST"


def ts(y, m, d, h=0, mi=0, tz=BRT):
    return datetime(y, m, d, h, mi, tzinfo=tz).timestamp()


S = P.clean_settings({})
MON = (2026, 12, 14)  # a Monday
WEEK_START = ts(*MON)
WEEK_END = ts(2026, 12, 21)


def week(used, now, day_start=0.0, s=S, reset=WEEK_END, samples=None):
    return P.week_status(used, reset, now, s, BRT, day_start, samples or [])


class Allowance(unittest.TestCase):
    def test_working_days_only(self):
        segs = P.segments(WEEK_START, WEEK_END, BRT, S)
        self.assertEqual([x["weight"] for x in segs], [1, 1, 1, 1, 1, 0, 0])
        self.assertAlmostEqual(week(0, ts(2026, 12, 14, 1))["allowance"], 18.0)  # (100 - 10 reserve) / 5 days

    def test_reserve_changes_the_cap(self):
        s = P.clean_settings({"reserve": 20})
        st = week(0, ts(2026, 12, 14, 9), s=s)
        self.assertEqual(st["cap"], 80)
        self.assertAlmostEqual(st["allowance"], 16.0)
        self.assertAlmostEqual(week(0, ts(2026, 12, 16, 12), s=s)["ideal"], 80 * 2.5 / 5)

    def test_weights(self):
        s = P.clean_settings({"weights": {"0": 2}})
        segs = P.segments(WEEK_START, WEEK_END, BRT, s)
        self.assertEqual(sum(x["weight"] for x in segs), 6)
        self.assertAlmostEqual(week(0, ts(2026, 12, 15, 0, 1), s=s)["ideal"], 90 * 2 / 6, places=1)
        self.assertAlmostEqual(week(0, ts(2026, 12, 14, 9), s=s)["allowance"], 90 * 2 / 6)

    def test_recalculated_from_what_is_left(self):
        # Wednesday, 40% already used when the day began: (90 - 40) / 3 days left (Wed, Thu, Fri)
        st = week(46, ts(2026, 12, 16, 15), day_start=40)
        self.assertAlmostEqual(st["allowance"], 50 / 3, places=1)
        self.assertAlmostEqual(st["today_used"], 6)
        self.assertAlmostEqual(st["can_use"], 50 / 3 - 6, places=1)

    def test_can_use_never_negative_or_above_the_limit(self):
        self.assertEqual(week(60, ts(2026, 12, 16, 15), day_start=40)["can_use"], 0)
        self.assertLessEqual(week(99, ts(2026, 12, 18, 9), day_start=98.5)["can_use"], 1)

    def test_weekend_has_no_allowance(self):
        st = week(40, ts(2026, 12, 19, 12), day_start=40)
        self.assertTrue(st["today_off"])
        self.assertIsNone(st["allowance"])  # nothing left in the window is a working day

    def test_holidays_are_optional(self):
        s = P.clean_settings({"holidays": True})
        start = ts(2026, 12, 21)
        segs = P.segments(start, start + P.WEEK_S, BRT, s)
        self.assertEqual(sum(x["weight"] for x in segs), 4)  # Friday 25 December
        self.assertEqual(sum(x["weight"] for x in P.segments(start, start + P.WEEK_S, BRT, S)), 5)
        self.assertIn(date(2026, 4, 3), P.holidays_br(2026))  # Good Friday (Easter is 5 April)

    def test_reset_in_the_middle_of_a_day(self):
        reset = ts(2026, 12, 17, 15)  # Thursday 15:00
        segs = P.segments(reset - P.WEEK_S, reset, BRT, S)
        self.assertAlmostEqual(segs[0]["weight"], 9 / 24)  # the Thursday that ends at 15:00 last week
        self.assertAlmostEqual(segs[-1]["weight"], 15 / 24)
        self.assertAlmostEqual(sum(x["weight"] for x in segs), 5)
        st = week(0, ts(2026, 12, 17, 9), reset=reset)  # the last day: allowance spreads over its 15/24 only
        self.assertAlmostEqual(st["allowance"], 90 * (15 / 24) / (15 / 24))

    def test_dst_day_is_23_hours(self):
        tz = USEastern()
        d = date(2026, 3, 8)
        self.assertEqual(P._mid(d + timedelta(days=1), tz) - P._mid(d, tz), 23 * 3600)
        start, end = P._mid(date(2026, 3, 4), tz), P._mid(date(2026, 3, 11), tz)  # Wednesday to Wednesday: the week lost an hour
        self.assertEqual(end - start, 7 * 86400 - 3600)
        segs = P.segments(start, end, tz, S)
        self.assertEqual(len(segs), 7)
        self.assertAlmostEqual(sum(x["weight"] for x in segs), 5)
        sun = next(x for x in segs if x["date"] == d)
        self.assertEqual(sun["end"] - sun["start"], 23 * 3600)
        # Monday after the change still carries weight 1 and noon is half of it
        mon = P._mid(date(2026, 3, 9), tz)
        self.assertAlmostEqual(P.cum_weight(segs, mon + 12 * 3600) - P.cum_weight(segs, mon), 0.5)


class Status(unittest.TestCase):
    def test_classification(self):
        now = ts(2026, 12, 16, 12)  # ideal = 45
        self.assertEqual(week(44, now)["level"], "on_track")
        self.assertEqual(week(47.9, now)["level"], "on_track")
        self.assertEqual(week(50, now)["level"], "ahead")
        self.assertEqual(week(58, now)["level"], "way_over")
        self.assertEqual(week(100, ts(2026, 12, 14, 9))["level"], "way_over")

    def test_thresholds_are_settings(self):
        s = P.clean_settings({"ahead_pp": 10, "over_pp": 30})
        self.assertEqual(week(50, ts(2026, 12, 16, 12), s=s)["level"], "on_track")

    def test_bad_settings_cannot_break_the_math(self):
        s = P.clean_settings({"reserve": "x", "work_days": [], "weights": {"0": -4, "9": 1}, "alerts": {"daily": "no", "quiet_from": "99:99"}})
        self.assertEqual(s["reserve"], 10)
        self.assertEqual(s["weights"], {"0": 0})
        self.assertEqual(s["alerts"]["quiet_from"], "22:00")
        segs = P.segments(WEEK_START, WEEK_END, BRT, s)  # no working day at all: every day counts equally
        self.assertAlmostEqual(sum(x["weight"] for x in segs), 7)

    def test_five_hour_window(self):
        reset = ts(2026, 12, 16, 15)
        self.assertEqual(P.five_hour_status(30, reset, reset - 3 * 3600, S)["level"], "on_track")
        self.assertEqual(P.five_hour_status(82, reset, reset - 3 * 3600, S)["level"], "ahead")
        st = P.five_hour_status(96, reset, reset - 3600, S)
        self.assertEqual(st["level"], "way_over")
        self.assertTrue(st["runs_out"])  # 96% in 4 hours of 5: gone before the reset

    def test_projection_runs_out_on_a_working_day(self):
        st = week(60, ts(2026, 12, 16, 12))  # 60% after 2.5 working days
        self.assertTrue(st["runs_out"])
        out = datetime.fromtimestamp(st["runout"], BRT)
        self.assertEqual((out.weekday(), out.hour), (4, 4))  # Friday, early morning: 40% more at 24%/day = 1.67 days

    def test_projection_lasts(self):
        st = week(30, ts(2026, 12, 16, 12))
        self.assertFalse(st["runs_out"])
        self.assertIsNone(st["runout"])

    def test_projection_skips_the_weekend(self):
        reset = ts(2026, 12, 23)  # the window is Wednesday to Wednesday, so a weekend lies inside it
        st = week(70, ts(2026, 12, 18, 12), reset=reset)
        out = datetime.fromtimestamp(st["runout"], BRT)
        self.assertEqual((out.weekday(), out.hour), (0, 13))  # Monday: Saturday and Sunday burn nothing

    def test_too_early_to_project(self):
        self.assertIsNone(week(5, ts(2026, 12, 14, 1))["runout"])

    def test_chart_carries_the_curves(self):
        c = week(30, ts(2026, 12, 16, 12), samples=[[ts(2026, 12, 14, 9), 5.0]])["chart"]
        self.assertEqual(c["ideal"][0], [WEEK_START, 0.0])
        self.assertEqual(c["ideal"][-1][1], 90)
        self.assertEqual(c["actual"][0][1], 5.0)
        self.assertEqual(c["actual"][-1][1], 30)


class Texts(unittest.TestCase):
    def test_portuguese(self):
        st = week(14, ts(2026, 12, 14, 17), day_start=0)
        d = P.describe(dict(st, estimated=False), "pt", BRT)
        self.assertEqual(d["level"], "No ritmo")
        self.assertEqual(d["today"], "hoje 14% de 18%")
        self.assertEqual(d["can"], "Você pode usar ~4% hoje")
        st2 = week(60, ts(2026, 12, 16, 12))
        d2 = P.describe(dict(st2, estimated=True), "pt", BRT)
        self.assertEqual(d2["level"], "Muito acima do ritmo")
        self.assertIn("No ritmo atual acaba sexta 4h", d2["runout"])
        self.assertIn("Acaba antes da renovação", d2["runout"])
        self.assertTrue(d2["today"].endswith("(estimado)"))

    def test_english(self):
        d = P.describe(dict(week(60, ts(2026, 12, 16, 12)), estimated=False), "en", BRT)
        self.assertEqual(d["level"], "Way over pace")
        self.assertIn("Friday 04:", d["runout"])


class Alerts(unittest.TestCase):
    def setUp(self):
        self.state = {"sent": {}, "snaps": {}}

    def st(self, today_used, allowance=20.0, **kw):
        base = {"key": "claude:", "backend": "claude", "account": "", "window": "week", "level": "ahead", "used": 40, "today_used": today_used,
                "allowance": allowance, "can_use": 0, "today_off": False, "runs_out": False, "runout": None, "reset": WEEK_END, "estimated": False}
        return dict(base, **kw)

    def run_alerts(self, sts, now, **s):
        return P.alerts_for(sts, P.clean_settings(s), self.state, now, BRT, "pt")

    def test_thresholds_fire_once_each_per_day(self):
        now = ts(2026, 12, 16, 14)
        self.assertEqual(self.run_alerts([self.st(10)], now), [])
        a = self.run_alerts([self.st(16.5)], now)  # 82% of 20
        self.assertEqual([x["kind"] for x in a], ["daily_80"])
        self.assertEqual(self.run_alerts([self.st(17)], now), [])  # same threshold, same day: nothing
        b = self.run_alerts([self.st(21)], now)
        self.assertEqual([x["kind"] for x in b], ["daily_100"])
        self.assertEqual(b[0]["level"], "crit")
        self.assertEqual(self.run_alerts([self.st(30)], now), [])
        nxt = self.run_alerts([self.st(21)], now + 86400)  # a new day starts over (both thresholds are crossed)
        self.assertEqual(sorted(x["kind"] for x in nxt), ["daily_100", "daily_80"])

    def test_quiet_hours_hold_alerts_back_without_spending_them(self):
        night = ts(2026, 12, 16, 23)
        self.assertEqual(self.run_alerts([self.st(30)], night), [])
        self.assertEqual(self.state["sent"], {})
        morning = ts(2026, 12, 17, 8, 5)  # quiet hours ended at 08:00
        self.assertTrue(self.run_alerts([self.st(30, allowance=20)], morning))

    def test_quiet_window_wraps_midnight_and_can_be_off(self):
        a = P.clean_settings({})["alerts"]
        self.assertTrue(P.in_quiet(ts(2026, 12, 16, 2), a, BRT))
        self.assertFalse(P.in_quiet(ts(2026, 12, 16, 12), a, BRT))
        self.assertFalse(P.in_quiet(ts(2026, 12, 16, 2), dict(a, quiet_from="00:00", quiet_to="00:00"), BRT))

    def test_custom_thresholds(self):
        a = self.run_alerts([self.st(10)], ts(2026, 12, 16, 14), alerts={"daily": [50]})
        self.assertEqual([x["kind"] for x in a], ["daily_50"])

    def test_projection_alert(self):
        s = self.st(5, runs_out=True, runout=ts(2026, 12, 17, 15), level="way_over")
        a = self.run_alerts([s], ts(2026, 12, 16, 14))
        self.assertEqual([x["kind"] for x in a], ["projection"])
        self.assertIn("quinta 15h", a[0]["text"])
        self.assertEqual(self.run_alerts([s], ts(2026, 12, 16, 15)), [])

    def test_five_hour_alert_and_disabled(self):
        s = {"key": "claude:", "backend": "claude", "account": "", "window": "5h", "level": "ahead", "used": 85, "reset": ts(2026, 12, 16, 18), "runs_out": False, "runout": None}
        self.assertEqual([x["kind"] for x in self.run_alerts([s], ts(2026, 12, 16, 14))], ["five_hour"])
        self.state["sent"] = {}
        self.assertEqual(self.run_alerts([s], ts(2026, 12, 16, 14), enabled=False), [])

    def test_no_daily_alert_on_a_day_off_or_without_data(self):
        self.assertEqual(self.run_alerts([self.st(9, allowance=0.0, today_off=True)], ts(2026, 12, 19, 12)), [])
        self.assertEqual(self.run_alerts([{"key": "codex:", "backend": "codex", "account": "", "level": "unknown"}], ts(2026, 12, 16, 12)), [])


class Economy(unittest.TestCase):
    def s(self, on, cheap=""):
        return P.clean_settings({"economy": {"on": on, "cheap_model": cheap}})

    def test_off_changes_nothing(self):
        r = P.economy_plan(self.s(False, "openai/gpt-4o-mini"), True, "parallel", False, None)
        self.assertEqual((r["agents_mode"], r["helper"], r["ask_heavy"], r["restore"]), (None, None, False, None))

    def test_on_and_over_pace(self):
        r = P.economy_plan(self.s(True, "openai/gpt-4o-mini"), True, "parallel", False, None)
        self.assertEqual((r["agents_mode"], r["helper"], r["ask_heavy"]), ("single", "openai/gpt-4o-mini", True))

    def test_on_but_on_track_does_nothing_and_restores(self):
        r = P.economy_plan(self.s(True, "openai/gpt-4o-mini"), False, "single", False, {"agents_mode": "parallel", "helper": True})
        self.assertFalse(r["ask_heavy"])
        self.assertEqual(r["restore"], {"agents_mode": "parallel", "helper": True})

    def test_keeps_the_users_own_helper_route(self):
        r = P.economy_plan(self.s(True, "openai/gpt-4o-mini"), True, "single", True, None)
        self.assertIsNone(r["helper"])
        self.assertIsNone(r["agents_mode"])

    def test_cheap_model_must_look_like_provider_model(self):
        self.assertEqual(self.s(True, "gpt-4o-mini")["economy"]["cheap_model"], "")

    def test_suggestions_never_act_and_need_room(self):
        sts = [dict(self.base("a", "way_over", 80)), dict(self.base("b", "on_track", 20))]
        out = P.suggestions(sts, self.s(False), {"claude": ["a", "b"]}, "pt")
        self.assertEqual([x["kind"] for x in out], ["switch_account", "cheap_helper"])
        self.assertEqual(out[0]["to"], "b")
        self.assertEqual(P.suggestions([self.base("a", "on_track", 20)], self.s(False), {"claude": ["a"]}, "pt"), [])

    def base(self, acc, level, used):
        return {"key": f"claude:{acc}", "backend": "claude", "account": acc, "window": "week", "level": level, "used": used}

    def test_heavy_note_only_when_over_pace(self):
        sts = [self.base("", "ahead", 50)]
        self.assertIn("acima do ritmo", P.heavy_note("compare", sts, "claude", "", "pt"))
        self.assertEqual(P.heavy_note("compare", [self.base("", "on_track", 10)], "claude", "", "pt"), "")


class Estimates(unittest.TestCase):
    def tokens(self, before, since):
        return lambda backend, account, a, b=None: before if b is not None else since

    def test_adds_jades_tokens_since_the_last_value(self):
        w = {"id": "week", "usedPercent": 40.0, "resetsAt": WEEK_END, "seen": ts(2026, 12, 15, 10)}
        e = P.estimate(w, {}, "claude", "", ts(2026, 12, 15, 12), self.tokens(400_000, 50_000))  # 400k tokens were 40%: 1M budget
        self.assertTrue(e["estimated"])
        self.assertAlmostEqual(e["usedPercent"], 45.0)

    def test_manual_budget_is_the_fallback(self):
        w = {"id": "week", "usedPercent": 2.0, "resetsAt": WEEK_END, "seen": 1.0}
        e = P.estimate(w, {"budget_tokens": 1_000_000}, "claude", "", 2.0, self.tokens(0, 100_000))
        self.assertAlmostEqual(e["usedPercent"], 12.0)

    def test_without_any_budget_the_value_stays_and_asks(self):
        w = {"id": "week", "usedPercent": 2.0, "resetsAt": WEEK_END, "seen": 1.0}
        e = P.estimate(w, {}, "claude", "", 2.0, self.tokens(0, 100_000))
        self.assertFalse(e["estimated"])
        self.assertTrue(e["needs_budget"])
        self.assertEqual(e["usedPercent"], 2.0)

    def test_nothing_new_is_not_estimated(self):
        w = {"id": "week", "usedPercent": 40.0, "resetsAt": WEEK_END, "seen": 1.0}
        self.assertFalse(P.estimate(w, {}, "claude", "", 2.0, self.tokens(0, 0))["estimated"])

    def test_manual_weekly_budget_without_cli_windows(self):
        now = ts(2026, 12, 16, 12)
        w = P.manual_window({"budget_tokens": 1_000_000}, "codex", "", now, S, BRT, lambda *a, **k: 250_000)
        self.assertEqual(datetime.fromtimestamp(w["resetsAt"] - P.WEEK_S, BRT).date(), date(2026, 12, 14))
        self.assertAlmostEqual(w["usedPercent"], 25.0)
        self.assertTrue(w["estimated"])
        self.assertIsNone(P.manual_window({}, "codex", "", now, S, BRT, lambda *a, **k: 1))


class Compute(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        os.environ["JADE_CONFIG_DIR"] = self.tmp.name
        self.addCleanup(os.environ.pop, "JADE_CONFIG_DIR", None)

    def test_unknown_limit_asks_for_the_plan_once_and_invents_nothing(self):
        none = lambda b, a: {"windows": [], "updatedAt": 0}  # noqa: E731
        now = ts(2026, 12, 16, 12)
        st = P.compute(S, now, BRT, usage_fn=none, tokens_fn=lambda *a, **k: 0, keys=["codex:"], state={"sent": {}, "snaps": {}})[0]
        self.assertEqual((st["level"], st["needs_plan"]), ("unknown", True))
        s2 = P.clean_settings({"plans": {"codex:": {"plan": "pro", "asked": True}}})
        st = P.compute(s2, now, BRT, usage_fn=none, tokens_fn=lambda *a, **k: 0, keys=["codex:"], state={"sent": {}, "snaps": {}})[0]
        self.assertEqual((st["level"], st["needs_plan"]), ("unknown", False))

    def test_windows_from_the_adapter_and_day_start_tracking(self):
        now = ts(2026, 12, 16, 12)
        wins = lambda b, a: {"windows": [{"id": "5h", "usedPercent": 50, "resetsAt": now + 3600, "seen": now}, {"id": "week", "usedPercent": 30, "resetsAt": WEEK_END, "seen": now}], "updatedAt": now}  # noqa: E731
        state = {"sent": {}, "snaps": {}}
        out = P.compute(S, now, BRT, usage_fn=wins, tokens_fn=lambda *a, **k: 0, keys=["claude:work"], state=state)
        self.assertEqual([(x["window"], x["account"]) for x in out], [("week", "work"), ("5h", "work")])
        self.assertEqual(out[0]["today_used"], 0)
        later = P.compute(S, now + 3600, BRT, usage_fn=lambda b, a: {"windows": [{"id": "week", "usedPercent": 36, "resetsAt": WEEK_END, "seen": now}], "updatedAt": now}, tokens_fn=lambda *a, **k: 0, keys=["claude:work"], state=state)
        self.assertAlmostEqual(later[0]["today_used"], 6)  # day start was the first value seen today
        next_day = P.compute(S, now + 86400, BRT, usage_fn=lambda b, a: {"windows": [{"id": "week", "usedPercent": 40, "resetsAt": WEEK_END, "seen": now}], "updatedAt": now}, tokens_fn=lambda *a, **k: 0, keys=["claude:work"], state=state)
        self.assertAlmostEqual(next_day[0]["today_used"], 4)  # yesterday ended at 36

    def test_adapter_reads_the_usage_cache(self):
        reset = datetime.now().timestamp() + 3 * 86400
        usage.save_limits("claude", "", {"status": "allowed", "rateLimitType": "seven_day", "resetsAt": reset, "utilization": 0.42})
        usage.save_limits("claude", "", {"status": "allowed", "rateLimitType": "five_hour", "resetsAt": reset - 2 * 86400, "utilization": 0.8})
        got = {w["id"]: w for w in P.get_usage("claude", "")["windows"]}  # refreshed through usage_live from what Claude Code printed
        self.assertAlmostEqual(got["week"]["usedPercent"], 42.0)
        self.assertAlmostEqual(got["5h"]["usedPercent"], 80.0)
        self.assertIn("claude:", P.known_keys(P.clean_settings({})))
        self.assertEqual(P.get_usage("claude", "nobody")["windows"], [])

    def test_from_live_keeps_only_paceable_windows(self):
        e = {"windows": [{"id": "5h", "used_percent": 12.5, "resets_at": 100}, {"id": "week", "used_percent": 40, "resets_at": None}, {"id": "week_opus", "used_percent": 5, "resets_at": 9}], "updated": 50, "plan": "plus"}
        got = P.from_live(e)
        self.assertEqual([(w["id"], w["usedPercent"], w["seen"]) for w in got["windows"]], [("5h", 12.5, 50.0)])
        self.assertEqual(got["plan"], "plus")
        self.assertEqual(P.from_live(None)["windows"], [])

    def test_economy_hook_applies_only_when_on_and_restores(self):
        from types import SimpleNamespace
        from unittest import mock

        from jade_cli import serve_pacing

        events = []
        srv = SimpleNamespace(emit=events.append, _session_event=lambda rt, a: None)
        rt = SimpleNamespace(agents_mode="parallel", agents_max=3, routes={}, cfg={}, backend_name="claude", account="", yolo=False, sess=SimpleNamespace(auto=False), agent=None)
        over = [{"key": "claude:", "backend": "claude", "account": "", "window": "week", "level": "way_over", "used": 80}]
        run = lambda: serve_pacing.PacingMixin.apply_economy(srv, rt)  # noqa: E731
        with mock.patch.object(P, "compute", return_value=over):
            run()  # Economy mode off: nothing changes
            self.assertEqual(rt.agents_mode, "parallel")
            P.save_settings({"economy": {"on": True, "cheap_model": "openai/gpt-4o-mini"}})
            run()
            self.assertEqual(rt.agents_mode, "single")
            self.assertEqual(rt.routes["helper"]["model"], "gpt-4o-mini")
            self.assertEqual(events[-1]["event"], "pacing_economy")
        with mock.patch.object(P, "compute", return_value=[dict(over[0], level="on_track")]):
            run()  # back on pace: what economy mode changed is put back
            self.assertEqual(rt.agents_mode, "parallel")
            self.assertNotIn("helper", rt.routes)

    def test_settings_roundtrip_merges(self):
        P.save_settings({"reserve": 15, "alerts": {"daily": [70]}})
        s = P.save_settings({"plans": {"claude:work": {"plan": "max5x", "asked": True}}})
        self.assertEqual((s["reserve"], s["alerts"]["daily"], s["plans"]["claude:work"]["plan"]), (15, [70], "max5x"))
        self.assertEqual(P.load_settings()["alerts"]["quiet_from"], "22:00")


if __name__ == "__main__":
    unittest.main()
