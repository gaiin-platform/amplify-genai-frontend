"""Behaviour that used to be wrong or untested in the services half: a run that selects nothing, log pages, redaction of
cookies and bearer tokens, monthly schedules, reading a git ref, and a config of the wrong type. No AWS access needed."""
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE / "tools"))

import diagnose_logs  # noqa: E402
import gen_manifest as gm  # noqa: E402
import run as runner  # noqa: E402
from checks import schedules  # noqa: E402
from lib.config import ConfigError, load_config  # noqa: E402
from lib.redact import redact  # noqa: E402
from lib.results import PASS  # noqa: E402

GOOD_SERVICES = {"allowedAccountIds": ["000000000042"], "region": "us-east-1", "stage": "dev", "stackPrefix": "demo"}


def config_dir(cfg) -> str:
    d = tempfile.mkdtemp()
    Path(d, "config.json").write_text(json.dumps(cfg))
    return d


def good_config(**env):
    return {"defaultEnvironment": "dev", "environments": {"dev": {"url": "https://dev.example.invalid", "kind": "dev", "services": GOOD_SERVICES, **env}}}


class SelectionTests(unittest.TestCase):
    """A run that checks nothing must not look like a green run."""

    def run_main(self, *argv):
        err = io.StringIO()
        with mock.patch.dict(os.environ, {"E2E_SESSION_DIR": config_dir(good_config()), "E2E_ENV": "dev"}), contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            code = runner.main(list(argv))
        return code, err.getvalue()

    def test_an_empty_tier_list_is_refused(self):
        code, err = self.run_main("--tier", "")
        self.assertEqual(code, runner.EXIT_REFUSED)
        self.assertIn("no tier is selected", err)

    def test_only_aws_tiers_with_no_aws_is_refused(self):
        code, err = self.run_main("--no-aws", "--tier", "infra,schedules")
        self.assertEqual(code, runner.EXIT_REFUSED)
        self.assertIn("no tier is selected", err)

    def test_an_only_that_matches_nothing_is_refused_and_writes_no_results(self):
        out = Path(tempfile.mkdtemp(), "services.json")
        code, err = self.run_main("--no-aws", "--only", "nonexistent.check", "--json", str(out))
        self.assertEqual(code, runner.EXIT_REFUSED)
        self.assertIn("matched no check", err)
        self.assertFalse(out.exists(), "a refused run must not leave a results file that looks like a pass")


class FakeLogs:
    """filter_log_events that answers like CloudWatch: some pages are empty but carry a nextToken."""

    def __init__(self, pages):
        self.pages, self.calls = list(pages), []

    def filter_log_events(self, **kw):
        self.calls.append(kw)
        return self.pages.pop(0) if self.pages else {"events": []}


class LogPageTests(unittest.TestCase):
    def test_follows_next_token_past_empty_pages(self):
        logs = FakeLogs([{"events": [], "nextToken": "t1"}, {"events": [], "nextToken": "t2"}, {"events": [{"timestamp": 1, "message": "ERROR boom"}]}])
        events, gave_up = diagnose_logs.collect_events(logs, "g", 0, "?ERROR", limit=4)
        self.assertEqual([e["message"] for e in events], ["ERROR boom"])
        self.assertFalse(gave_up)
        self.assertEqual([c.get("nextToken") for c in logs.calls], [None, "t1", "t2"])

    def test_stops_at_the_limit_and_asks_only_for_what_is_missing(self):
        logs = FakeLogs([{"events": [{"timestamp": i, "message": "m"} for i in range(3)], "nextToken": "t"}, {"events": [{"timestamp": 9, "message": "m"}] * 5, "nextToken": "u"}])
        events, gave_up = diagnose_logs.collect_events(logs, "g", 0, "?ERROR", limit=4)
        self.assertEqual(len(events), 4)
        self.assertFalse(gave_up)
        self.assertEqual(logs.calls[1]["limit"], 1)

    def test_a_group_that_never_finishes_is_reported_as_not_read_to_the_end(self):
        logs = FakeLogs([{"events": [], "nextToken": f"t{i}"} for i in range(10)])
        events, gave_up = diagnose_logs.collect_events(logs, "g", 0, "?ERROR", limit=4, max_pages=3)
        self.assertEqual((events, gave_up), ([], True))
        self.assertEqual(len(logs.calls), 3)


class RedactTests(unittest.TestCase):
    def test_bearer_tokens_cookies_and_set_cookie_lines_are_masked(self):
        for line, leaked in [
            ("sent Bearer abcdefghijklmnop1234 to the api", "abcdefghijklmnop1234"),
            ("Cookie: next-auth.session-token=aaaabbbbccccdddd; theme=dark", "aaaabbbbccccdddd"),
            ('headers {"cookie": "sid=abcdef123456; other=1"}', "abcdef123456"),
            ("Set-Cookie: sid=zzzzyyyyxxxx; Path=/; HttpOnly", "zzzzyyyyxxxx"),
        ]:
            self.assertNotIn(leaked, redact(line), line)
        self.assertIn("[REDACTED]", redact("Cookie: a=b"))


def cron(expr: str):
    return gm.schedule_window_minutes(f"cron({expr})")


class ScheduleWindowTests(unittest.TestCase):
    def test_windows_cover_one_period_of_every_kind_of_schedule(self):
        self.assertEqual(cron("0 4 * * ? *"), 26 * 60, "daily")
        self.assertEqual(cron("0 4 ? * MON *"), 8 * 1440, "weekly")
        self.assertEqual(cron("0 4 1 * ? *"), 32 * 1440, "monthly (the 1st): a 3 hour window would call a healthy job dead")
        self.assertEqual(cron("0 4 15 * ? *"), 32 * 1440)
        self.assertEqual(cron("0 4 1 6 ? *"), 367 * 1440, "yearly (a given month)")
        self.assertEqual(cron("0 * * * ? *"), 3 * 60, "hourly")
        self.assertEqual(gm.schedule_window_minutes("rate(1 day)"), 3 * 1440)

    def test_a_window_longer_than_fifty_days_is_read_with_a_daily_period(self):
        cw = mock.Mock()
        cw.get_metric_statistics.return_value = {"Datapoints": [{"Sum": 1.0}]}
        ctx = mock.Mock()
        ctx.client.return_value = cw
        ctx.function_name.return_value = "fn"
        ctx.manifest = {"scheduled": [{"service": "s", "function": "f", "rate": "cron(0 4 1 6 ? *)", "windowMinutes": 367 * 1440}]}
        out = schedules.liveness(ctx)
        self.assertEqual(out[0].status, PASS)
        kw = cw.get_metric_statistics.call_args.kwargs
        self.assertEqual(kw["Period"], 86400)
        points = (kw["EndTime"] - kw["StartTime"]).total_seconds() / kw["Period"]
        self.assertLessEqual(points, 1440, "CloudWatch returns at most 1440 data points per call")


class GitRefTests(unittest.TestCase):
    def repo(self) -> Path:
        d = Path(tempfile.mkdtemp())
        git = lambda *a: subprocess.run(["git", "-C", str(d), "-c", "user.name=t", "-c", "user.email=t@example.invalid", *a], check=True, capture_output=True)  # noqa: E731
        git("init", "-q")
        (d / ".github/scripts").mkdir(parents=True)
        (d / ".github/scripts/deploy-config.json").write_text(json.dumps({"services": ["things"]}))
        (d / "things").mkdir()
        (d / "things/serverless.yml").write_text("service: amplify-${self:custom.depName}-things\nfunctions:\n  a:\n    handler: x.y\n    events:\n      - http:\n          path: /things/one\n          method: get\n")
        git("add", "-A")
        git("commit", "-q", "-m", "one")
        return d

    def test_a_ref_ignores_uncommitted_edits_and_the_working_tree_includes_them(self):
        d = self.repo()
        with open(d / "things/serverless.yml", "a") as f:
            f.write("  b:\n    handler: x.z\n    events:\n      - http:\n          path: /things/two\n          method: get\n")
        in_ref, _ = gm.build_manifest(gm.GitRef(d, "HEAD"))
        on_disk, _ = gm.build_manifest(gm.WorkingTree(d))
        self.assertEqual([r["path"] for r in in_ref["routes"] if r["service"] == "things"], ["/things/one"])
        self.assertEqual([r["path"] for r in on_disk["routes"] if r["service"] == "things"], ["/things/one", "/things/two"])
        self.assertEqual(len(gm.working_tree_changes(d)), 1)

    def test_a_missing_ref_or_checkout_is_a_clean_refusal(self):
        d = self.repo()
        err = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            code = gm.main(["--backend", str(d), "--ref", "no-such-branch", "--check", "--out", str(d / "m.json")])
        self.assertEqual(code, 2)
        self.assertIn("no-such-branch", err.getvalue())


class MalformedConfigTests(unittest.TestCase):
    def load(self, cfg):
        with mock.patch.dict(os.environ, {"E2E_SESSION_DIR": config_dir(cfg), "E2E_ENV": "dev"}):
            return load_config()

    def test_wrong_types_are_a_config_error_never_a_traceback(self):
        bad = {
            "top level is a list": [1],
            "url is a number": {"environments": {"dev": {"url": 5, "kind": "dev"}}},
            "services is a list": {"environments": {"dev": {"url": "https://a.example.invalid", "services": [1]}}},
            "environments is a list": {"environments": []},
            "defaultEnvironment is a number": {"defaultEnvironment": 3, "environments": {"dev": {"url": "https://a.example.invalid"}}},
            "allowedAccountIds is a string": good_config(services={**GOOD_SERVICES, "allowedAccountIds": "000000000042"}),
            "allowedAccountIds holds an object": good_config(services={**GOOD_SERVICES, "allowedAccountIds": [{"a": 1}]}),
        }
        for name, cfg in bad.items():
            with self.assertRaises(ConfigError, msg=name):
                self.load(cfg)

    def test_a_good_config_still_loads(self):
        self.assertEqual(self.load(good_config()).allowed_account_ids, ["000000000042"])


if __name__ == "__main__":
    unittest.main()
