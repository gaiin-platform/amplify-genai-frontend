"""infra.frontend.errors: the load balancer's own 5xx count, with fake AWS clients."""
import unittest
from datetime import datetime, timezone

from botocore.exceptions import ClientError

import checks  # noqa: F401
from lib.config import Config
from lib.results import FAIL, PASS, SKIP, WARN, Ctx, run_checks

LB_ARN = "arn:aws:elasticloadbalancing:us-east-1:111111111111:loadbalancer/app/example-alb/abc123"


class FakeELB:
    def __init__(self, arns=(LB_ARN,), missing=False):
        self.arns, self.missing = list(arns), missing

    def describe_target_groups(self, Names):
        if self.missing:
            raise ClientError({"Error": {"Code": "TargetGroupNotFound", "Message": "x"}}, "DescribeTargetGroups")
        return {"TargetGroups": [{"TargetGroupArn": "tg", "LoadBalancerArns": self.arns}]}


class FakeCW:
    def __init__(self, **sums):
        self.sums, self.asked = sums, []

    def get_metric_statistics(self, **kw):
        self.asked.append(kw)
        return {"Datapoints": [{"Sum": self.sums.get(kw["MetricName"], 0) / 2}, {"Sum": self.sums.get(kw["MetricName"], 0) / 2}]}


class Session:
    def __init__(self, elbv2, cloudwatch):
        self.c = {"elbv2": elbv2, "cloudwatch": cloudwatch}

    def client(self, name):
        return self.c[name]


def run(elb, cw):
    ctx = Ctx(cfg=Config(allowed_account_ids=["1"], region="r-1", stage="dev", stack_prefix="example-v6", target_group="tg-name"), manifest={"stacks": [], "routes": [], "scheduled": [], "externalHosts": []}, session=Session(elb, cw))
    return {r.id: r for r in run_checks(ctx, ["infra"], only=["infra.frontend.errors"]).results}["infra.frontend.errors"]


class FrontendErrorsTests(unittest.TestCase):
    def test_clean_day_passes(self):
        r = run(FakeELB(), FakeCW(RequestCount=5000))
        self.assertEqual(r.status, PASS)

    def test_a_few_elb_502s_warn_and_say_what_they_mean(self):
        # MUTATION CHECK: the real symptom, a handful of ELB-generated 502s among thousands of requests.
        r = run(FakeELB(), FakeCW(RequestCount=5000, HTTPCode_ELB_502_Count=4, HTTPCode_ELB_5XX_Count=4))
        self.assertEqual(r.status, WARN)
        self.assertIn("4 load-balancer-generated 5xx", r.detail)
        self.assertIn("4 x 502", r.detail)
        self.assertIn("blank", r.detail)

    def test_a_high_rate_fails(self):
        r = run(FakeELB(), FakeCW(RequestCount=1000, HTTPCode_ELB_504_Count=50, HTTPCode_ELB_5XX_Count=50))
        self.assertEqual(r.status, FAIL)
        self.assertIn("more than 1%", r.detail)

    def test_no_traffic_is_not_a_pass(self):
        self.assertEqual(run(FakeELB(), FakeCW()).status, WARN)

    def test_unattached_target_group_and_missing_target_group(self):
        self.assertEqual(run(FakeELB(arns=[]), FakeCW(RequestCount=1)).status, WARN)
        self.assertEqual(run(FakeELB(missing=True), FakeCW()).status, FAIL)

    def test_it_asks_cloudwatch_about_the_right_load_balancer_and_only_reads(self):
        cw = FakeCW(RequestCount=10)
        run(FakeELB(), cw)
        self.assertTrue(cw.asked)
        for call in cw.asked:
            self.assertEqual(call["Namespace"], "AWS/ApplicationELB")
            self.assertEqual(call["Dimensions"], [{"Name": "LoadBalancer", "Value": "app/example-alb/abc123"}])
        self.assertEqual({c["MetricName"] for c in cw.asked}, {"RequestCount", "HTTPCode_ELB_502_Count", "HTTPCode_ELB_504_Count", "HTTPCode_ELB_5XX_Count"})


if __name__ == "__main__":
    unittest.main()


class FrontendNamesAreOptional(unittest.TestCase):
    def test_checks_skip_with_a_reason_when_the_frontend_names_are_not_configured(self):
        bare = Config(allowed_account_ids=["1"], region="r-1", stage="dev", stack_prefix="example-v6")
        ctx = Ctx(cfg=bare, manifest={"stacks": [], "routes": [], "scheduled": [], "externalHosts": []}, session=Session(FakeELB(), FakeCW()))
        got = {r.id: r for r in run_checks(ctx, ["infra"], only=["infra.frontend"]).results}
        self.assertEqual(got["infra.frontend"].status, SKIP)
        self.assertIn("not configured", got["infra.frontend"].detail)
        self.assertEqual(got["infra.frontend.errors"].status, SKIP)
