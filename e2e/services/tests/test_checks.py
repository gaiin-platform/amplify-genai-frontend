"""Stub-based checks of every tier: each one must PASS on healthy data and FAIL/WARN/SKIP when it should.
No AWS access and no real network needed beyond a loopback test server.
"""
import json
import threading
import unittest
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

from botocore.exceptions import ClientError

import checks  # noqa: F401  (registers the checks)
from checks import edge, infra, schedules
from lib import results
from lib.config import Config
from lib.results import FAIL, PASS, SKIP, WARN, CheckDef, Ctx, run_checks

NOW = datetime.now(timezone.utc)


def err(code, op="Op", msg="x"):
    return ClientError({"Error": {"Code": code, "Message": msg}}, op)


class FakeSession:
    def __init__(self, **clients):
        self.clients = clients

    def client(self, name):
        return self.clients[name]


def ctx_with(session=None, stacks=("lambda",), **manifest):
    cfg = Config(allowed_account_ids=["1"], region="r-1", stage="dev", stack_prefix="example-v6", api_base=None, user_pool_id="pool-1", app_client_id="client-1", ecs_cluster="cl", target_group="tg-name")
    m = {"stacks": [{"folder": f, "suffix": f} for f in stacks], "routes": [], "scheduled": [], "externalHosts": []}
    m.update(manifest)
    return Ctx(cfg=cfg, manifest=m, session=session)


def status_of(rs):
    return {r.id: r.status for r in rs}


class ClassifyTests(unittest.TestCase):
    def test_table(self):
        c = edge.classify
        self.assertEqual(c(401, "{}")[0], PASS)
        self.assertEqual(c(403, '{"message":"Missing Authentication Token"}')[0], FAIL)
        self.assertEqual(c(403, "Forbidden")[0], WARN)
        self.assertEqual(c(404, "")[0], FAIL)
        self.assertEqual(c(200, '{"ok":true}')[0], FAIL)
        self.assertEqual(c(502, "")[0], FAIL)
        self.assertEqual(c(None, "TimeoutError")[0], FAIL)
        self.assertEqual(c(400, "")[0], WARN)
        self.assertEqual(c(400, "", (400,))[0], PASS)  # route-specific expectation
        self.assertEqual(c(200, '"{\\"message\\":\\"Unauthorized\\"}"')[0], PASS)  # streaming endpoint refusing in-body

    def test_path_templates_are_filled(self):
        self.assertEqual(edge.concrete_path("/vu-agent/{proxy+}"), "/vu-agent/probe")
        self.assertEqual(edge.concrete_path("/a/{id}/b"), "/a/probe/b")


class _Handler(BaseHTTPRequestHandler):
    def _send(self, code, body=b"{}", ctype="application/json"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.route()

    do_POST = do_GET

    def route(self):
        # Read the request body like a real server. Replying and closing with it unread makes the OS reset the
        # connection, which made these tests fail randomly (the client could lose the response).
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        p = self.path
        if p == "/svc-ok/a":
            self._send(401, b'{"error":"No Access Token Found"}')
        elif p == "/svc-bad/gone":
            self._send(403, b'{"message":"Missing Authentication Token"}')
        elif p == "/svc-bad/crash":
            self._send(502, b'{"message":"Internal server error"}')
        elif p == "/svc-stream/s":
            self._send(200, b'"{\\"message\\":\\"Unauthorized\\"}"', "text/event-stream")
        elif p == "/svc-open/leak":
            self._send(200, b'{"data":"secret stuff"}')
        else:
            self._send(404, b"nope")

    def log_message(self, *a):
        pass


class ProbeTruncationTests(unittest.TestCase):
    """A response whose body is cut off must still report its STATUS (it used to raise and lose every route's result)."""

    def serve_truncated(self, status_line: bytes):
        import socket

        srv = socket.socket()
        srv.bind(("127.0.0.1", 0))
        srv.listen(1)
        port = srv.getsockname()[1]

        def run():
            conn, _ = srv.accept()
            conn.recv(4096)
            conn.sendall(status_line + b"\r\nContent-Type: text/plain\r\nContent-Length: 100\r\n\r\npartial")
            import struct

            conn.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))  # close with a RST, as a dropped connection does
            conn.close()  # promised 100 bytes, sent 7, then the connection is reset
            srv.close()

        threading.Thread(target=run, daemon=True).start()
        return f"http://127.0.0.1:{port}/x"

    def test_error_status_with_a_truncated_body_keeps_its_status(self):
        status, body = edge.probe("POST", self.serve_truncated(b"HTTP/1.1 502 Bad Gateway"))
        self.assertEqual(status, 502)

    def test_ok_status_with_a_truncated_body_keeps_its_status(self):
        status, body = edge.probe("GET", self.serve_truncated(b"HTTP/1.1 200 OK"))
        self.assertEqual(status, 200)


class EdgeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        cls.base = f"http://127.0.0.1:{cls.srv.server_address[1]}"
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def run_edge(self, routes):
        ctx = ctx_with(routes=routes)
        ctx.cfg.api_base = self.base
        return {r.id: r for r in edge.api_routes(ctx)}

    def test_each_failure_mode_is_caught_per_service(self):
        res = self.run_edge(
            [
                {"service": "svc-ok", "method": "POST", "path": "/svc-ok/a"},
                {"service": "svc-bad", "method": "POST", "path": "/svc-bad/gone"},
                {"service": "svc-bad", "method": "POST", "path": "/svc-bad/crash"},
                {"service": "svc-stream", "method": "POST", "path": "/svc-stream/s"},
                {"service": "svc-open", "method": "GET", "path": "/svc-open/leak"},
            ]
        )
        self.assertEqual(res["edge.api.svc-ok"].status, PASS)
        self.assertEqual(res["edge.api.svc-stream"].status, PASS)
        self.assertEqual(res["edge.api.svc-bad"].status, FAIL)
        self.assertIn("not deployed", res["edge.api.svc-bad"].detail)
        self.assertIn("502", res["edge.api.svc-bad"].detail)
        self.assertEqual(res["edge.api.svc-open"].status, FAIL)  # an unauthenticated 200 with data is a finding
        self.assertTrue(res["edge.api.domain"].critical)
        self.assertEqual(res["edge.api.domain"].status, PASS)
        self.assertFalse(res["edge.api.svc-ok"].critical)  # only the reachability signal is critical

    def test_production_is_probed_with_safe_methods_only_unless_the_named_override_is_set(self):
        cfg = ctx_with().cfg
        cfg.env_kind, cfg.env_name = "prod", "live-site"
        for m in ("POST", "PUT", "PATCH", "DELETE"):
            self.assertFalse(edge.method_allowed(cfg, m, {}))
            self.assertFalse(edge.method_allowed(cfg, m, {"E2E_ALLOW_PROD_WRITES": "1"}))
            self.assertFalse(edge.method_allowed(cfg, m, {"E2E_ALLOW_PROD_WRITES": "prod"}))
            self.assertTrue(edge.method_allowed(cfg, m, {"E2E_ALLOW_PROD_WRITES": "live-site"}))
        for m in ("GET", "HEAD", "OPTIONS"):
            self.assertTrue(edge.method_allowed(cfg, m, {}))
        cfg.env_kind = "dev"
        self.assertTrue(edge.method_allowed(cfg, "DELETE", {}))

    def test_on_production_the_mutating_routes_are_held_back_and_said_so(self):
        ctx = ctx_with(routes=[{"service": "svc-ok", "method": "POST", "path": "/svc-ok/a"}, {"service": "svc-open", "method": "GET", "path": "/svc-open/leak"}])
        ctx.cfg.api_base = self.base
        ctx.cfg.env_kind, ctx.cfg.env_name = "prod", "live-site"
        res = {r.id: r for r in edge.api_routes(ctx)}
        self.assertNotIn("edge.api.svc-ok", res)  # the POST route was never sent
        self.assertIn("edge.api.svc-open", res)
        self.assertEqual(res["edge.api.mutating-probes"].status, SKIP)
        only_post = ctx_with(routes=[{"service": "svc-ok", "method": "POST", "path": "/svc-ok/a"}])
        only_post.cfg.api_base, only_post.cfg.env_kind = self.base, "prod"
        self.assertEqual(edge.api_routes(only_post).status, SKIP)

    def test_unreachable_api_is_a_critical_failure(self):
        ctx = ctx_with(routes=[{"service": "s", "method": "GET", "path": "/x"}])
        ctx.cfg.api_base = "http://127.0.0.1:9"  # nothing listening
        res = {r.id: r for r in edge.api_routes(ctx)}
        self.assertEqual(res["edge.api.domain"].status, FAIL)
        self.assertTrue(res["edge.api.domain"].critical)


class InfraTests(unittest.TestCase):
    def cf(self, statuses):
        m = mock.Mock()

        def describe(StackName):
            s = statuses[StackName]
            if s is None:
                raise err("ValidationError", "DescribeStacks", f"Stack with id {StackName} does not exist")
            return {"Stacks": [{"StackStatus": s, "CreationTime": NOW}]}

        m.describe_stacks.side_effect = describe
        return m

    def test_stack_statuses(self):
        names = {"example-v6-ok-dev": "UPDATE_COMPLETE", "example-v6-rolled-dev": "UPDATE_ROLLBACK_COMPLETE",
                 "example-v6-broken-dev": "ROLLBACK_COMPLETE", "example-v6-busy-dev": "UPDATE_IN_PROGRESS", "example-v6-gone-dev": None}
        ctx = ctx_with(FakeSession(cloudformation=self.cf(names)), stacks=("ok", "rolled", "broken", "busy", "gone"))
        got = status_of(infra.stacks(ctx))
        self.assertEqual(got, {"infra.stack.ok": PASS, "infra.stack.rolled": WARN, "infra.stack.broken": FAIL, "infra.stack.busy": WARN, "infra.stack.gone": FAIL})

    def resources(self, mapping):
        cf = mock.Mock()
        cf.get_paginator.return_value.paginate.side_effect = lambda StackName: [{"StackResourceSummaries": mapping[StackName]}]
        return cf

    def test_lambdas_failed_function_fails_the_stack(self):
        res = {"example-v6-lambda-dev": [{"ResourceType": "AWS::Lambda::Function", "PhysicalResourceId": "example-v6-lambda-dev-a"},
                                          {"ResourceType": "AWS::Lambda::Function", "PhysicalResourceId": "example-v6-lambda-dev-b"}]}
        lam = mock.Mock()
        lam.get_function_configuration.side_effect = lambda FunctionName: {"State": "Failed" if FunctionName.endswith("b") else "Active", "LastUpdateStatus": "Successful"}
        out = infra.lambdas(ctx_with(FakeSession(cloudformation=self.resources(res), **{"lambda": lam})))
        self.assertEqual(out[0].status, FAIL)
        self.assertIn("1/2 bad", out[0].detail)
        lam.get_function_configuration.side_effect = lambda FunctionName: {"State": "Active", "LastUpdateStatus": "Successful"}
        out = infra.lambdas(ctx_with(FakeSession(cloudformation=self.resources(res), **{"lambda": lam})))
        self.assertEqual(out[0].status, PASS)

    def test_lambdas_missing_stack_is_a_fail_not_a_crash(self):
        cf = mock.Mock()
        cf.get_paginator.return_value.paginate.side_effect = err("ValidationError", "ListStackResources", "Stack example-v6-lambda-dev does not exist")
        out = infra.lambdas(ctx_with(FakeSession(cloudformation=cf, **{"lambda": mock.Mock()})))
        self.assertEqual(out[0].status, FAIL)

    def test_queue_messages_in_a_dead_letter_queue_fail(self):
        res = {"example-v6-lambda-dev": [{"ResourceType": "AWS::SQS::Queue", "PhysicalResourceId": "https://sqs/1/example-v6-lambda-dev-work"},
                                          {"ResourceType": "AWS::SQS::Queue", "PhysicalResourceId": "https://sqs/1/example-v6-lambda-dev-work-dlq"}]}
        sqs = mock.Mock()
        depth = {"dlq": 3}
        sqs.get_queue_attributes.side_effect = lambda QueueUrl, AttributeNames: {"Attributes": {"ApproximateNumberOfMessages": str(depth["dlq"] if QueueUrl.endswith("dlq") else 2), "ApproximateNumberOfMessagesNotVisible": "0"}}
        c = lambda: ctx_with(FakeSession(cloudformation=self.resources(res), sqs=sqs))  # noqa: E731
        out = infra.queues(c())
        self.assertEqual(out[0].status, FAIL)
        self.assertIn("work-dlq=3", out[0].detail)
        depth["dlq"] = 0
        self.assertEqual(infra.queues(c())[0].status, PASS)

    def test_disabled_rule_fails(self):
        res = {"example-v6-lambda-dev": [{"ResourceType": "AWS::Events::Rule", "PhysicalResourceId": "rule-1"}]}
        ev = mock.Mock()
        ev.describe_rule.return_value = {"State": "DISABLED"}
        self.assertEqual(infra.rules(ctx_with(FakeSession(cloudformation=self.resources(res), events=ev)))[0].status, FAIL)

    def test_frontend_unhealthy_targets_and_stopped_service_fail(self):
        ecs, elb = mock.Mock(), mock.Mock()
        ecs.list_services.return_value = {"serviceArns": ["a"]}
        ecs.describe_services.return_value = {"services": [{"status": "ACTIVE", "runningCount": 0, "desiredCount": 1}]}
        elb.describe_target_groups.return_value = {"TargetGroups": [{"TargetGroupArn": "arn"}]}
        elb.describe_target_health.return_value = {"TargetHealthDescriptions": [{"TargetHealth": {"State": "unhealthy"}}]}
        got = {r.id: r.status for r in infra.frontend(ctx_with(FakeSession(ecs=ecs, elbv2=elb)))}
        self.assertEqual(got, {"infra.frontend.ecs": FAIL, "infra.frontend.alb": FAIL})
        ecs.describe_services.return_value = {"services": [{"status": "ACTIVE", "runningCount": 2, "desiredCount": 2}]}
        elb.describe_target_health.return_value = {"TargetHealthDescriptions": [{"TargetHealth": {"State": "healthy"}}] * 2}
        got = {r.id: r.status for r in infra.frontend(ctx_with(FakeSession(ecs=ecs, elbv2=elb)))}
        self.assertEqual(got, {"infra.frontend.ecs": PASS, "infra.frontend.alb": PASS})

    def test_cognito_never_asks_for_the_client_secret(self):
        idp = mock.Mock()
        idp.describe_user_pool.return_value = {"UserPool": {"Domain": "d"}}
        idp.list_user_pool_clients.return_value = {"UserPoolClients": [{"ClientId": "client-1"}]}
        out = infra.cognito(ctx_with(FakeSession(**{"cognito-idp": idp})))
        self.assertEqual(out.status, PASS)
        idp.describe_user_pool_client.assert_not_called()  # that call returns the secret
        idp.list_user_pool_clients.return_value = {"UserPoolClients": []}
        self.assertEqual(infra.cognito(ctx_with(FakeSession(**{"cognito-idp": idp}))).status, FAIL)

    def test_frontend_draining_targets_with_a_healthy_one_is_a_warning_not_an_outage(self):
        ecs, elb = mock.Mock(), mock.Mock()
        ecs.list_services.return_value = {"serviceArns": ["a"]}
        ecs.describe_services.return_value = {"services": [{"status": "ACTIVE", "runningCount": 1, "desiredCount": 1}]}
        elb.describe_target_groups.return_value = {"TargetGroups": [{"TargetGroupArn": "arn"}]}
        health = lambda *states: {"TargetHealthDescriptions": [{"TargetHealth": {"State": s}} for s in states]}  # noqa: E731
        run = lambda: {r.id: r.status for r in infra.frontend(ctx_with(FakeSession(ecs=ecs, elbv2=elb)))}["infra.frontend.alb"]  # noqa: E731
        elb.describe_target_health.return_value = health("healthy", "draining", "draining")
        self.assertEqual(run(), WARN)
        elb.describe_target_health.return_value = health("draining", "draining")  # nothing healthy
        self.assertEqual(run(), FAIL)
        elb.describe_target_health.return_value = health("healthy", "unhealthy")
        self.assertEqual(run(), FAIL)
        elb.describe_target_health.return_value = health()
        self.assertEqual(run(), FAIL)

    def test_a_missing_table_is_named_and_does_not_hide_the_others(self):
        res = {"example-v6-lambda-dev": [{"ResourceType": "AWS::DynamoDB::Table", "PhysicalResourceId": t} for t in ("t-ok", "t-gone")]}
        ddb = mock.Mock()
        ddb.describe_table.side_effect = lambda TableName: (_ for _ in ()).throw(err("ResourceNotFoundException", "DescribeTable")) if TableName == "t-gone" else {"Table": {"TableStatus": "ACTIVE"}}
        out = infra.tables(ctx_with(FakeSession(cloudformation=InfraTests.resources(None, res), dynamodb=ddb)))
        self.assertEqual(out[0].status, FAIL)
        self.assertIn("t-gone", out[0].detail)
        self.assertNotIn("t-ok", out[0].detail)
        self.assertIn("1/2", out[0].detail)

    def test_scale_in_alarms_are_not_reported_but_real_ones_are(self):
        cw = mock.Mock()
        low = ["TargetTracking-service/x/x-AlarmLow-1234", "example-low-cpu-utilization", "TargetTracking-table/t-AlarmLow-9"]
        cw.describe_alarms.return_value = {"MetricAlarms": [{"AlarmName": n} for n in low]}
        r = infra.alarms(ctx_with(FakeSession(cloudwatch=cw)))
        self.assertEqual(r.status, PASS)
        self.assertIn("3 scale-in", r.detail)
        cw.describe_alarms.return_value = {"MetricAlarms": [{"AlarmName": n} for n in low + ["example-high-cpu-utilization"]]}
        r = infra.alarms(ctx_with(FakeSession(cloudwatch=cw)))
        self.assertEqual(r.status, WARN)
        self.assertIn("high-cpu", r.detail)
        self.assertNotIn("AlarmLow", r.detail.split("(")[0])
        ctx = ctx_with(FakeSession(cloudwatch=cw))
        ctx.cfg.extra["alarmIgnore"] = ["high-cpu"]
        self.assertEqual(infra.alarms(ctx).status, PASS)

    def test_firing_alarms_warn(self):
        cw = mock.Mock()
        cw.describe_alarms.return_value = {"MetricAlarms": [{"AlarmName": "high_cpu"}]}
        self.assertEqual(infra.alarms(ctx_with(FakeSession(cloudwatch=cw))).status, WARN)
        cw.describe_alarms.return_value = {"MetricAlarms": []}
        self.assertEqual(infra.alarms(ctx_with(FakeSession(cloudwatch=cw))).status, PASS)


class ScheduleTests(unittest.TestCase):
    def test_no_invocations_fails_a_frequent_job_but_only_warns_for_a_daily_one(self):
        cw = mock.Mock()
        cw.get_metric_statistics.return_value = {"Datapoints": []}
        sched = [{"service": "lambda", "function": "tick", "rate": "rate(1 minute)", "windowMinutes": 10},
                 {"service": "lambda", "function": "daily", "rate": "cron(0 4 * * ? *)", "windowMinutes": 1560}]
        got = status_of(schedules.liveness(ctx_with(FakeSession(cloudwatch=cw), scheduled=sched)))
        self.assertEqual(got, {"schedules.lambda.tick": FAIL, "schedules.lambda.daily": WARN})
        cw.get_metric_statistics.return_value = {"Datapoints": [{"Sum": 4.0}, {"Sum": 6.0}]}
        got = status_of(schedules.liveness(ctx_with(FakeSession(cloudwatch=cw), scheduled=sched)))
        self.assertEqual(set(got.values()), {PASS})

    def test_function_name_follows_the_serverless_convention(self):
        cw = mock.Mock()
        cw.get_metric_statistics.return_value = {"Datapoints": [{"Sum": 1.0}]}
        schedules.liveness(ctx_with(FakeSession(cloudwatch=cw), scheduled=[{"service": "lambda", "function": "tick", "rate": "rate(1 minute)", "windowMinutes": 10}]))
        dims = cw.get_metric_statistics.call_args.kwargs["Dimensions"]
        self.assertEqual(dims, [{"Name": "FunctionName", "Value": "example-v6-lambda-dev-tick"}])


class RunnerTests(unittest.TestCase):
    def reg(self, *defs):
        return mock.patch.object(results, "REGISTRY", list(defs))

    def test_expired_credentials_mid_run_make_the_rest_skip_and_the_run_partial(self):
        def boom(ctx):
            raise err("ExpiredToken", "DescribeStacks")

        later = mock.Mock(return_value=results.ok("later", "fine"))
        with self.reg(CheckDef("infra.a", "infra", boom), CheckDef("infra.b", "infra", later), CheckDef("edge.c", "edge", lambda c: results.ok("edge.c", "fine"))):
            rep = run_checks(ctx_with(FakeSession()), ["infra", "edge"])
        self.assertTrue(rep.partial)
        self.assertEqual(status_of(rep.results), {"infra.a": SKIP, "infra.b": SKIP, "edge.c": PASS})
        later.assert_not_called()  # we did not keep calling AWS with dead credentials
        self.assertIn("expired", rep.results[0].detail)

    def test_no_credentials_skips_aws_tiers_but_runs_the_others(self):
        with self.reg(CheckDef("infra.a", "infra", lambda c: results.ok("infra.a", "x")), CheckDef("edge.c", "edge", lambda c: results.ok("edge.c", "x"))):
            rep = run_checks(ctx_with(None), ["infra", "edge"])
        self.assertEqual(status_of(rep.results), {"infra.a": SKIP, "edge.c": PASS})
        self.assertFalse(rep.partial)

    def test_a_crashing_check_becomes_a_fail_and_the_run_continues(self):
        def bad(ctx):
            raise RuntimeError("kaput")

        with self.reg(CheckDef("edge.x", "edge", bad), CheckDef("edge.y", "edge", lambda c: results.ok("edge.y", "x"))):
            rep = run_checks(ctx_with(None), ["edge"])
        self.assertEqual(status_of(rep.results), {"edge.x": FAIL, "edge.y": PASS})

    def test_missing_permission_is_explained(self):
        def denied(ctx):
            raise err("AccessDenied", "DescribeTable")

        with self.reg(CheckDef("infra.t", "infra", denied)):
            rep = run_checks(ctx_with(FakeSession()), ["infra"])
        self.assertIn("permission missing for DescribeTable", rep.results[0].detail)

    def test_secrets_never_survive_into_a_result(self):
        def leaky(ctx):
            return results.ok("edge.l", "token eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl for bob@example.org")

        with self.reg(CheckDef("edge.l", "edge", leaky)):
            rep = run_checks(ctx_with(None), ["edge"])
        self.assertNotIn("eyJ", rep.results[0].detail)
        self.assertNotIn("bob@example.org", rep.results[0].detail)

    def test_only_filter_selects_by_prefix(self):
        with self.reg(CheckDef("edge.api", "edge", lambda c: results.ok("edge.api", "x")), CheckDef("edge.frontend", "edge", lambda c: results.ok("edge.frontend", "x"))):
            rep = run_checks(ctx_with(None), ["edge"], only=["edge.api"])
        self.assertEqual([r.id for r in rep.results], ["edge.api"])


if __name__ == "__main__":
    unittest.main()
