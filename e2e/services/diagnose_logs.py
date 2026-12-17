#!/usr/bin/env python3
"""Find recent errors in the backend's Lambda logs of one environment. Read-only; output is redacted and trimmed.

    python3 services/diagnose_logs.py                 # last 20 minutes, all of the stack prefix's lambdas
    python3 services/diagnose_logs.py --since 60 --only chat-billing,object-access,admin

Dev logs run at DEBUG and can contain tokens or people's emails, so every line printed here is
passed through redact() and cut to a short length. Nothing is written to disk.
"""
from __future__ import annotations

import argparse
import re
import sys
import time
from collections import OrderedDict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from lib.config import ConfigError, load_config  # noqa: E402
from lib.preflight import EXIT_EXPIRED, EXIT_OK, EXIT_REFUSED, Refused, is_expired_error, preflight  # noqa: E402
from lib.redact import redact  # noqa: E402

PATTERN = '?ERROR ?Exception ?Traceback ?"Task timed out" ?"Unable to import" ?"Runtime.ImportModuleError"'
MAX_LINE = 360
MAX_PAGES = 40  # FilterLogEvents scans a bounded amount per call and can return an empty page with a nextToken: keep asking, but not forever


def short(line: str) -> str:
    return redact(re.sub(r"\s+", " ", line).strip())[:MAX_LINE]


def collect_events(logs, group: str, start_ms: int, pattern: str, limit: int, max_pages: int = MAX_PAGES) -> tuple[list[dict], bool]:
    """Up to `limit` matching events of one log group, following `nextToken`. Returns (events, exhausted_page_budget).

    One call is not enough: CloudWatch can answer a page with no events and a `nextToken` because it only scans part of the group per
    call, so reading a single page makes a busy group look clean.
    """
    events: list[dict] = []
    token = None
    for _ in range(max_pages):
        kwargs = {"logGroupName": group, "startTime": start_ms, "filterPattern": pattern, "limit": limit - len(events)}
        if token:
            kwargs["nextToken"] = token
        resp = logs.filter_log_events(**kwargs)
        events += resp.get("events") or []
        token = resp.get("nextToken")
        if len(events) >= limit:
            return events[:limit], False
        if not token:
            return events, False
    return events, True


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--since", type=int, default=20, help="minutes of history (default 20)")
    ap.add_argument("--only", default="", help="comma list of service-name substrings, e.g. chat-billing,admin")
    ap.add_argument("--per-group", type=int, default=4, help="max events shown per log group")
    ap.add_argument("--max-groups", type=int, default=25, help="max log groups shown")
    ap.add_argument("--pattern", default=PATTERN, help="CloudWatch filter pattern (default: ERROR/Exception/Traceback/timeouts). For JSON logs e.g. '{ $.level >= 50 }'")
    args = ap.parse_args()

    try:
        cfg = load_config()
        identity, session = preflight(cfg)
    except (ConfigError, Refused) as e:
        print(f"REFUSED: {e}", file=sys.stderr)
        return EXIT_REFUSED
    print(f"AWS account {identity.account} ({identity.principal}), looking back {args.since} min")

    logs = session.client("logs")
    only = [s for s in args.only.split(",") if s]
    start_ms = int((time.time() - args.since * 60) * 1000)
    groups: list[str] = []
    try:
        for page in logs.get_paginator("describe_log_groups").paginate(logGroupNamePrefix=cfg.log_group_prefix()):
            groups += [g["logGroupName"] for g in page["logGroups"]]
        groups = [g for g in groups if f"-{cfg.stage}-" in g and (not only or any(o in g for o in only))]
        print(f"scanning {len(groups)} Lambda log groups for the {cfg.stage} stage")

        found: "OrderedDict[str, list[tuple[int, str]]]" = OrderedDict()
        incomplete: list[str] = []
        for g in groups:
            events, gave_up = collect_events(logs, g, start_ms, args.pattern, args.per_group)
            if gave_up:
                incomplete.append(g)
            if events:
                found[g] = [(e["timestamp"], e["message"]) for e in events]
        if incomplete:
            print(f"note: {len(incomplete)} log group(s) were not read to the end (stopped after {MAX_PAGES} pages); a quiet result for them is not proof.", file=sys.stderr)
    except Exception as e:  # noqa: BLE001
        if is_expired_error(e):
            print("CREDENTIALS EXPIRED mid-run: results are partial. Paste fresh credentials and re-run.", file=sys.stderr)
            return EXIT_EXPIRED
        print(f"FAILED: {type(e).__name__}: {redact(e)[:200]}", file=sys.stderr)
        return 1

    if not found:
        print("No error-looking log events in that window.")
        return EXIT_OK
    print(f"\n{len(found)} log group(s) with errors (showing up to {args.max_groups}):\n")
    prefix = cfg.log_group_prefix()
    for g, events in list(found.items())[: args.max_groups]:
        print(f"== {g.removeprefix(prefix)}")
        for ts, msg in events:
            print(f"   {time.strftime('%H:%M:%S', time.gmtime(ts / 1000))}Z  {short(msg)}")
    return EXIT_OK


if __name__ == "__main__":
    raise SystemExit(main())
