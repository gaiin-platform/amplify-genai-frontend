"""Schedules tier: did each scheduled Lambda actually run recently?

A rule can be ENABLED and a function Active while nothing runs (broken permission, deleted target).
CloudWatch's Invocations metric is the evidence that the whole chain works. The look-back window is
derived from each function's schedule in its serverless.yml (see manifest.json).
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from botocore.exceptions import ClientError

from lib.preflight import is_expired_error
from lib.results import Ctx, check, fail, ok, warn


@check("schedules.liveness", "schedules")
def liveness(ctx: Ctx):
    cw = ctx.client("cloudwatch")
    now = datetime.now(timezone.utc)
    out = []
    for s in ctx.manifest.get("scheduled", []):
        fn = ctx.function_name(s["service"], s["function"])
        window = int(s["windowMinutes"])
        # CloudWatch returns at most 1440 data points per call: 5 min up to 3 h, 1 h up to 50 days, 1 day beyond that (yearly jobs).
        period = 300 if window <= 180 else 3600 if window <= 50 * 1440 else 86400
        try:
            points = cw.get_metric_statistics(
                Namespace="AWS/Lambda",
                MetricName="Invocations",
                Dimensions=[{"Name": "FunctionName", "Value": fn}],
                StartTime=now - timedelta(minutes=window),
                EndTime=now,
                Period=period,
                Statistics=["Sum"],
            )["Datapoints"]
        except ClientError as e:
            if is_expired_error(e):
                raise
            out.append(fail(f"schedules.{s['service']}.{s['function']}", f"could not read metrics: {e.response.get('Error', {}).get('Code')}", service=s["service"]))
            continue
        total = int(sum(p["Sum"] for p in points))
        label = f"{s['service']}.{s['function']} ({s['rate']})"
        hours = f"{window // 60}h" if window >= 120 else f"{window}m"
        if total > 0:
            out.append(ok(f"schedules.{s['service']}.{s['function']}", f"{total} invocation(s) in the last {hours}", service=s["service"]))
        elif window >= 1440:
            # Daily/weekly jobs are only checked loosely: a quiet day can be a recent deploy.
            out.append(warn(f"schedules.{s['service']}.{s['function']}", f"no invocation in the last {hours} for {label}", service=s["service"]))
        else:
            out.append(fail(f"schedules.{s['service']}.{s['function']}", f"NO invocations in the last {hours}: scheduled job {label} is not running", service=s["service"]))
    return out
