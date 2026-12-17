"""Check registry, result model and the run engine for the services half.

A check is a function `fn(ctx) -> Result | list[Result]` registered with @check(...). The engine
runs the selected tiers, turns exceptions into FAIL results (never a crash), treats credential
expiry as "partial run" (the remaining AWS checks become SKIP, exit code 3), and redacts every
message before it can be printed or written.
"""
from __future__ import annotations

import threading
import time
from dataclasses import asdict, dataclass, field
from typing import Any, Callable

from botocore.exceptions import BotoCoreError, ClientError

from .config import Config
from .guard import ReadOnlyViolation
from .preflight import is_expired_error
from .redact import redact

PASS, FAIL, WARN, SKIP = "PASS", "FAIL", "WARN", "SKIP"

# Tiers that need AWS credentials; the rest run with none.
AWS_TIERS = {"infra", "schedules", "drift"}
ALL_TIERS = ["edge", "external", "infra", "schedules", "drift"]


@dataclass
class Result:
    id: str
    status: str
    detail: str
    service: str = "-"
    tier: str = ""
    critical: bool = False
    duration_ms: int = 0


def ok(id: str, detail: str, **kw) -> Result:
    return Result(id=id, status=PASS, detail=detail, **kw)


def fail(id: str, detail: str, **kw) -> Result:
    return Result(id=id, status=FAIL, detail=detail, **kw)


def warn(id: str, detail: str, **kw) -> Result:
    return Result(id=id, status=WARN, detail=detail, **kw)


def skip(id: str, detail: str, **kw) -> Result:
    return Result(id=id, status=SKIP, detail=detail, **kw)


@dataclass
class CheckDef:
    id: str
    tier: str
    fn: Callable[["Ctx"], "Result | list[Result]"]
    critical: bool = False


REGISTRY: list[CheckDef] = []


def check(id: str, tier: str, critical: bool = False):
    def deco(fn):
        REGISTRY.append(CheckDef(id=id, tier=tier, fn=fn, critical=critical))
        return fn

    return deco


@dataclass
class Ctx:
    cfg: Config
    manifest: dict
    session: Any = None  # boto3 session behind the read-only guard; None when running without AWS
    git: dict = field(default_factory=dict)  # repo name ("backend", "frontend", "pycommon") -> lib.gitinfo.Git, for the drift tier
    _resources: dict = field(default_factory=dict)
    _lock: threading.Lock = field(default_factory=threading.Lock)

    def client(self, name: str):
        return self.session.client(name)

    def stack_name(self, suffix: str) -> str:
        return f"{self.cfg.stack_prefix}-{suffix}-{self.cfg.stage}"

    def function_name(self, suffix: str, key: str) -> str:
        return f"{self.stack_name(suffix)}-{key}"

    def resources(self, suffix: str) -> list[dict]:
        """CloudFormation resources of one stack (cached). Raises ClientError if the stack is missing."""
        with self._lock:
            if suffix in self._resources:
                return self._resources[suffix]
        cf = self.client("cloudformation")
        found: list[dict] = []
        for page in cf.get_paginator("list_stack_resources").paginate(StackName=self.stack_name(suffix)):
            found += page["StackResourceSummaries"]
        with self._lock:
            self._resources[suffix] = found
        return found

    def resources_of(self, suffix: str, type_: str) -> list[str]:
        return [r["PhysicalResourceId"] for r in self.resources(suffix) if r["ResourceType"] == type_ and r.get("PhysicalResourceId")]


@dataclass
class RunReport:
    results: list[Result] = field(default_factory=list)
    partial: bool = False  # credentials expired mid-run

    def counts(self) -> dict:
        c = {PASS: 0, FAIL: 0, WARN: 0, SKIP: 0}
        for r in self.results:
            c[r.status] += 1
        return c

    def to_json(self) -> list[dict]:
        return [asdict(r) for r in self.results]


def _explain(e: BaseException) -> str:
    if isinstance(e, ReadOnlyViolation):
        return f"read-only guard tripped (a bug in this check): {e}"
    if isinstance(e, ClientError):
        code = e.response.get("Error", {}).get("Code", "ClientError")
        op = e.operation_name
        if code in ("AccessDenied", "AccessDeniedException", "UnauthorizedOperation"):
            return f"permission missing for {op} ({code}); the read-only role needs it"
        return f"AWS {op} failed: {code}"
    if isinstance(e, BotoCoreError):
        return f"AWS client error: {type(e).__name__}"
    return f"{type(e).__name__}: {e}"


def run_checks(ctx: Ctx, tiers: list[str], only: list[str] | None = None, now: Callable[[], float] = time.monotonic) -> RunReport:
    report = RunReport()
    for c in REGISTRY:
        if c.tier not in tiers or (only and not any(c.id == o or c.id.startswith(o + ".") for o in only)):
            continue
        needs_aws = c.tier in AWS_TIERS
        if needs_aws and ctx.session is None:
            report.results.append(skip(c.id, "no AWS credentials (use --no-aws to skip these on purpose)", tier=c.tier, critical=c.critical))
            continue
        if needs_aws and report.partial:
            report.results.append(skip(c.id, "credentials expired earlier in this run", tier=c.tier, critical=c.critical))
            continue
        started = now()
        try:
            out = c.fn(ctx)
            results = out if isinstance(out, list) else [out]
        except Exception as e:  # noqa: BLE001 (a check must never take the run down)
            if is_expired_error(e):
                report.partial = True
                results = [skip(c.id, "AWS credentials expired during the run; results are partial")]
            else:
                results = [fail(c.id, redact(_explain(e))[:300])]
        ms = int((now() - started) * 1000)
        for r in results:
            r.tier = r.tier or c.tier
            r.critical = r.critical or c.critical
            r.duration_ms = r.duration_ms or ms
            r.detail = redact(r.detail)
            report.results.append(r)
    return report
