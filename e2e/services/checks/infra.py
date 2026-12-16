"""Infra tier: read-only AWS describe/list/get calls against the account on the allowlist.

Names come from the live CloudFormation stacks (via the manifest's stack list), not from a hand-kept
inventory, so the checks follow the deployment. Every call is a read and passes through the guard in
lib/guard.py. Nothing here reads secret values or table contents.
"""
from __future__ import annotations

import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from botocore.exceptions import ClientError

from lib.preflight import is_expired_error
from lib.results import FAIL, PASS, WARN, Ctx, Result, check, fail, ok, skip, warn

GOOD_STACK = {"CREATE_COMPLETE", "UPDATE_COMPLETE", "IMPORT_COMPLETE"}
WARN_STACK = {"UPDATE_ROLLBACK_COMPLETE"}  # an update failed and was rolled back; the old version still serves


def _pmap(fn, items, workers: int = 8):
    with ThreadPoolExecutor(max_workers=workers) as pool:
        return list(pool.map(fn, items))


def _stack_missing(e: ClientError) -> bool:
    return e.response.get("Error", {}).get("Code") == "ValidationError" and "does not exist" in str(e)


def _per_stack(ctx: Ctx, id_prefix: str, fn):
    """Run fn(suffix) -> Result for each stack; a missing stack is a FAIL, any other error propagates."""
    out = []
    for s in ctx.manifest["stacks"]:
        suffix = s["suffix"]
        try:
            out.append(fn(suffix))
        except ClientError as e:
            if is_expired_error(e) or not _stack_missing(e):
                raise
            out.append(fail(f"{id_prefix}.{suffix}", f"stack {ctx.stack_name(suffix)} does not exist", service=suffix))
    return out


@check("infra.stacks", "infra", critical=True)
def stacks(ctx: Ctx):
    cf = ctx.client("cloudformation")
    out = []
    for s in ctx.manifest["stacks"]:
        suffix, name = s["suffix"], ctx.stack_name(s["suffix"])
        try:
            st = cf.describe_stacks(StackName=name)["Stacks"][0]
        except ClientError as e:
            if is_expired_error(e) or not _stack_missing(e):
                raise
            out.append(fail(f"infra.stack.{suffix}", f"{name} does not exist", service=suffix, critical=True))
            continue
        status = st["StackStatus"]
        when = st.get("LastUpdatedTime") or st["CreationTime"]
        age = (datetime.now(timezone.utc) - when).days
        detail = f"{status} (last changed {age}d ago)"
        if status in GOOD_STACK:
            out.append(ok(f"infra.stack.{suffix}", detail, service=suffix, critical=True))
        elif status in WARN_STACK or status.endswith("_IN_PROGRESS"):
            out.append(warn(f"infra.stack.{suffix}", detail, service=suffix, critical=True))
        else:
            out.append(fail(f"infra.stack.{suffix}", detail, service=suffix, critical=True))
    return out


@check("infra.lambdas", "infra")
def lambdas(ctx: Ctx):
    lam = ctx.client("lambda")

    def one(suffix: str) -> Result:
        names = ctx.resources_of(suffix, "AWS::Lambda::Function")

        def state(name: str):
            try:
                c = lam.get_function_configuration(FunctionName=name)
                return name, c.get("State", "Active"), c.get("LastUpdateStatus", "Successful")
            except ClientError as e:
                if is_expired_error(e):
                    raise
                return name, "Missing", e.response.get("Error", {}).get("Code", "error")

        rows = _pmap(state, names)
        bad = [(n, s, u) for n, s, u in rows if s in ("Failed", "Missing") or u == "Failed"]
        soft = [(n, s, u) for n, s, u in rows if (n, s, u) not in bad and (s in ("Pending", "Inactive") or u == "InProgress")]
        short = lambda n: n.removeprefix(ctx.stack_name(suffix) + "-")  # noqa: E731
        if bad:
            return fail(f"infra.lambdas.{suffix}", f"{len(bad)}/{len(rows)} bad: " + ", ".join(f"{short(n)} ({s}/{u})" for n, s, u in bad[:4]), service=suffix)
        if soft:
            return warn(f"infra.lambdas.{suffix}", f"{len(soft)}/{len(rows)} not Active: " + ", ".join(f"{short(n)} ({s})" for n, s, _ in soft[:4]), service=suffix)
        return ok(f"infra.lambdas.{suffix}", f"{len(rows)} function(s) Active", service=suffix)

    return _per_stack(ctx, "infra.lambdas", one)


@check("infra.tables", "infra")
def tables(ctx: Ctx):
    ddb = ctx.client("dynamodb")

    def one(suffix: str) -> Result:
        names = ctx.resources_of(suffix, "AWS::DynamoDB::Table")
        if not names:
            return ok(f"infra.tables.{suffix}", "no tables in this stack", service=suffix)

        def state(name: str):
            try:
                return name, ddb.describe_table(TableName=name)["Table"]["TableStatus"]
            except ClientError as e:
                if is_expired_error(e):
                    raise
                code = e.response.get("Error", {}).get("Code", "error")
                # CloudFormation lists it but DynamoDB does not know it: the table was deleted outside the stack.
                return name, "MISSING (in the stack, not in DynamoDB)" if code == "ResourceNotFoundException" else code

        rows = _pmap(state, names)
        bad = [(n, s) for n, s in rows if s != "ACTIVE"]
        if bad:
            return fail(f"infra.tables.{suffix}", f"{len(bad)}/{len(rows)} not ACTIVE: " + ", ".join(f"{n} [{s}]" for n, s in bad[:4]), service=suffix)
        return ok(f"infra.tables.{suffix}", f"{len(rows)} table(s) ACTIVE", service=suffix)

    return _per_stack(ctx, "infra.tables", one)


@check("infra.queues", "infra")
def queues(ctx: Ctx):
    sqs = ctx.client("sqs")

    def depth(url: str):
        a = sqs.get_queue_attributes(QueueUrl=url, AttributeNames=["ApproximateNumberOfMessages", "ApproximateNumberOfMessagesNotVisible"])["Attributes"]
        return url, int(a.get("ApproximateNumberOfMessages", 0)), int(a.get("ApproximateNumberOfMessagesNotVisible", 0))

    def one(suffix: str) -> Result:
        urls = ctx.resources_of(suffix, "AWS::SQS::Queue")
        if not urls:
            return ok(f"infra.queues.{suffix}", "no queues in this stack", service=suffix)
        rows = _pmap(depth, urls)
        name = lambda u: u.rsplit("/", 1)[-1].removeprefix(ctx.stack_name(suffix) + "-")  # noqa: E731
        dead = [(u, v) for u, v, _ in rows if ("dlq" in u.lower() or "deadletter" in u.lower()) and v > 0]
        backed = [(u, v) for u, v, _ in rows if "dlq" not in u.lower() and "deadletter" not in u.lower() and v > 500]
        if dead:
            return fail(f"infra.queues.{suffix}", "messages in dead-letter queue(s): " + ", ".join(f"{name(u)}={v}" for u, v in dead[:4]), service=suffix)
        if backed:
            return warn(f"infra.queues.{suffix}", "backlog: " + ", ".join(f"{name(u)}={v}" for u, v in backed[:4]), service=suffix)
        return ok(f"infra.queues.{suffix}", f"{len(rows)} queue(s); dead-letter queues empty", service=suffix)

    return _per_stack(ctx, "infra.queues", one)


@check("infra.rules", "infra")
def rules(ctx: Ctx):
    ev = ctx.client("events")

    def one(suffix: str) -> Result:
        ids = ctx.resources_of(suffix, "AWS::Events::Rule")
        if not ids:
            return ok(f"infra.rules.{suffix}", "no schedule rules in this stack", service=suffix)

        def state(rid: str):
            name = rid.split("|")[-1]
            return name, ev.describe_rule(Name=name)["State"]

        rows = _pmap(state, ids)
        bad = [(n, s) for n, s in rows if s != "ENABLED"]
        if bad:
            return fail(f"infra.rules.{suffix}", "not ENABLED: " + ", ".join(f"{n} ({s})" for n, s in bad[:4]), service=suffix)
        return ok(f"infra.rules.{suffix}", f"{len(rows)} rule(s) ENABLED", service=suffix)

    return _per_stack(ctx, "infra.rules", one)


@check("infra.database", "infra", critical=True)
def database(ctx: Ctx):
    rds = ctx.client("rds")
    out = []
    for s in ctx.manifest["stacks"]:
        try:
            ids = ctx.resources_of(s["suffix"], "AWS::RDS::DBCluster")
        except ClientError as e:
            if is_expired_error(e) or not _stack_missing(e):
                raise
            continue  # the stacks check already reports a missing stack
        for cid in ids:
            status = rds.describe_db_clusters(DBClusterIdentifier=cid)["DBClusters"][0]["Status"]
            res = ok if status == "available" else fail
            out.append(res(f"infra.database.{s['suffix']}", f"Aurora cluster status: {status}", service=s["suffix"], critical=True))
    return out or [skip("infra.database", "no database cluster found in the stacks")]


@check("infra.frontend", "infra", critical=True)
def frontend(ctx: Ctx):
    if not (ctx.cfg.ecs_cluster and ctx.cfg.target_group):
        return skip("infra.frontend", "services.frontend.cluster and services.frontend.targetGroup are not configured", service="frontend")
    out = []
    ecs = ctx.client("ecs")
    cluster = ctx.cfg.ecs_cluster
    try:
        arns = ecs.list_services(cluster=cluster)["serviceArns"]
        svcs = ecs.describe_services(cluster=cluster, services=arns[:10])["services"] if arns else []
        if not svcs:
            out.append(fail("infra.frontend.ecs", f"no services in cluster {cluster}", service="frontend", critical=True))
        for sv in svcs:
            good = sv["runningCount"] >= 1 and sv["runningCount"] >= sv["desiredCount"]
            res = ok if good else fail
            out.append(res("infra.frontend.ecs", f"{sv['status']}: {sv['runningCount']} running / {sv['desiredCount']} desired", service="frontend", critical=True))
    except ClientError as e:
        if is_expired_error(e) or e.response.get("Error", {}).get("Code") != "ClusterNotFoundException":
            raise
        out.append(fail("infra.frontend.ecs", f"ECS cluster {cluster} not found", service="frontend", critical=True))

    elb = ctx.client("elbv2")
    try:
        tg = elb.describe_target_groups(Names=[ctx.cfg.target_group])["TargetGroups"][0]
        health = elb.describe_target_health(TargetGroupArn=tg["TargetGroupArn"])["TargetHealthDescriptions"]
        states = [h["TargetHealth"]["State"] for h in health]
        broken = {"unhealthy", "unused", "unavailable"}
        if "healthy" not in states or any(x in broken for x in states):
            out.append(fail("infra.frontend.alb", f"targets: {states or 'none registered'}", service="frontend", critical=True))
        elif any(x != "healthy" for x in states):
            # Healthy capacity exists; the rest are old tasks draining or new ones starting (a deployment).
            out.append(warn("infra.frontend.alb", f"{states.count('healthy')} healthy; others {sorted(set(states) - {'healthy'})} (a deployment just finished or is running)", service="frontend", critical=True))
        else:
            out.append(ok("infra.frontend.alb", f"{len(states)} target(s) healthy", service="frontend", critical=True))
    except ClientError as e:
        if is_expired_error(e) or e.response.get("Error", {}).get("Code") != "TargetGroupNotFound":
            raise
        out.append(fail("infra.frontend.alb", f"target group {ctx.cfg.target_group} not found", service="frontend", critical=True))
    return out


@check("infra.frontend.errors", "infra")
def frontend_errors(ctx: Ctx):
    """Errors the LOAD BALANCER itself generated for the frontend over the last 24 hours.

    An ELB-generated 502/504 means the ALB got no valid answer from a task (a closed or reset connection, a task that
    is restarting). It is separate from errors the app returns. A page whose JavaScript chunk gets a 502 never renders,
    which looks like a flaky UI test and is really a flaky load balancer path. Reads CloudWatch metrics only.
    """
    if not ctx.cfg.target_group:
        return skip("infra.frontend.errors", "services.frontend.targetGroup is not configured", service="frontend")
    elb = ctx.client("elbv2")
    cw = ctx.client("cloudwatch")
    try:
        tg = elb.describe_target_groups(Names=[ctx.cfg.target_group])["TargetGroups"][0]
    except ClientError as e:
        if is_expired_error(e) or e.response.get("Error", {}).get("Code") != "TargetGroupNotFound":
            raise
        return fail("infra.frontend.errors", f"target group {ctx.cfg.target_group} not found", service="frontend")
    arns = tg.get("LoadBalancerArns") or []
    if not arns:
        return warn("infra.frontend.errors", "the target group is not attached to a load balancer, so its errors cannot be read", service="frontend")
    dimension = arns[0].split("loadbalancer/", 1)[-1]
    end = datetime.now(timezone.utc)

    def total(metric: str) -> int:
        points = cw.get_metric_statistics(
            Namespace="AWS/ApplicationELB", MetricName=metric, Dimensions=[{"Name": "LoadBalancer", "Value": dimension}],
            StartTime=end - timedelta(hours=24), EndTime=end, Period=3600, Statistics=["Sum"],
        )["Datapoints"]
        return int(sum(p["Sum"] for p in points))

    requests, e502, e504, e5xx = total("RequestCount"), total("HTTPCode_ELB_502_Count"), total("HTTPCode_ELB_504_Count"), total("HTTPCode_ELB_5XX_Count")
    if requests == 0:
        return warn("infra.frontend.errors", "the load balancer reported no requests in the last 24 hours, so there is no error rate to judge", service="frontend")
    rate = e5xx / requests
    detail = f"{e5xx} load-balancer-generated 5xx in 24h ({e502} x 502, {e504} x 504) out of {requests} requests ({rate:.3%})"
    if rate > 0.01:
        return fail("infra.frontend.errors", detail + ": more than 1% of requests", service="frontend")
    if e5xx:
        return warn("infra.frontend.errors", detail + ". The ALB got no valid answer from a task for these; a 502 on a static file leaves the page blank", service="frontend")
    return ok("infra.frontend.errors", f"no load-balancer-generated 5xx in 24h out of {requests} requests", service="frontend")


# Scale-in alarms ("...AlarmLow...", "low-cpu-utilization") are in ALARM whenever load is low, which is
# their normal, healthy state. Reporting them would be noise.
SCALE_IN_ALARM = re.compile(r"AlarmLow|(^|[-_ ])low([-_ ]|$)", re.I)


@check("infra.alarms", "infra")
def alarms(ctx: Ctx):
    cw = ctx.client("cloudwatch")
    names = [a["AlarmName"] for a in cw.describe_alarms(StateValue="ALARM", MaxRecords=100)["MetricAlarms"]]
    ignore = [re.compile(p) for p in ctx.cfg.extra.get("alarmIgnore", [])]
    firing = [n for n in names if not SCALE_IN_ALARM.search(n) and not any(r.search(n) for r in ignore)]
    quiet = len(names) - len(firing)
    note = f" ({quiet} scale-in/ignored alarm(s) not counted)" if quiet else ""
    if firing:
        return warn("infra.alarms", f"{len(firing)} alarm(s) in ALARM: " + ", ".join(firing[:6]) + note, service="monitoring")
    return ok("infra.alarms", "no alarms in ALARM" + note, service="monitoring")


@check("infra.cognito", "infra", critical=True)
def cognito(ctx: Ctx):
    if not ctx.cfg.user_pool_id:
        return skip("infra.cognito", "services.userPoolId is not configured", service="cognito")
    idp = ctx.client("cognito-idp")
    try:
        pool = idp.describe_user_pool(UserPoolId=ctx.cfg.user_pool_id)["UserPool"]
    except ClientError as e:
        if is_expired_error(e) or e.response.get("Error", {}).get("Code") != "ResourceNotFoundException":
            raise
        return fail("infra.cognito", "user pool not found", service="cognito", critical=True)
    has_domain = bool(pool.get("Domain") or pool.get("CustomDomain"))
    detail = f"user pool present, hosted domain {'configured' if has_domain else 'MISSING'}"
    # list_user_pool_clients returns ids and names only. describe_user_pool_client would hand the client
    # SECRET to this process, so it is deliberately not used.
    if ctx.cfg.app_client_id:
        clients = idp.list_user_pool_clients(UserPoolId=ctx.cfg.user_pool_id, MaxResults=60)["UserPoolClients"]
        present = any(c["ClientId"] == ctx.cfg.app_client_id for c in clients)
        detail += f"; app client {'present' if present else 'MISSING'}"
        has_domain = has_domain and present
    res = ok if has_domain else fail
    return res("infra.cognito", detail, service="cognito", critical=True)
