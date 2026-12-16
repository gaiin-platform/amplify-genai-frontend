#!/usr/bin/env python3
"""Run the services half: read-only checks of one deployed environment (E2E_ENV=<name>).

    python3 services/run.py                  # everything (needs AWS credentials)
    python3 services/run.py --no-aws         # only the credential-free tiers (edge, external)
    python3 services/run.py --tier infra,schedules
    python3 services/run.py --only edge.api.chat-billing,infra.stack

Exit codes: 0 ok (warnings allowed)   1 a check failed   2 refused (no/invalid credentials, wrong
account, bad config)   3 credentials expired mid-run (results are partial).
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from lib.config import Config, ConfigError, load_config  # noqa: E402
from lib.gitinfo import Git  # noqa: E402
from lib.guard import make_session  # noqa: E402
from lib.preflight import EXIT_EXPIRED, EXIT_FAILED, EXIT_OK, EXIT_REFUSED, Refused, preflight  # noqa: E402
from lib.results import ALL_TIERS, AWS_TIERS, FAIL, PASS, SKIP, WARN, Ctx, run_checks  # noqa: E402
import checks  # noqa: E402,F401  (registers every check)

MARK = {PASS: "PASS", FAIL: "FAIL", WARN: "WARN", SKIP: "SKIP"}


def load_manifest() -> dict:
    return json.loads((Path(__file__).resolve().parent / "manifest.json").read_text())


def run_dir(run_id: str) -> Path:
    base = os.environ.get("E2E_SESSION_DIR") or str(Path.home() / ".amplify-e2e")
    d = Path(base) / "runs" / run_id
    d.mkdir(parents=True, exist_ok=True, mode=0o700)
    return d


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--tier", default=",".join(ALL_TIERS), help=f"comma list of: {', '.join(ALL_TIERS)}")
    ap.add_argument("--no-aws", action="store_true", help="skip the tiers that need AWS credentials")
    ap.add_argument("--only", default="", help="comma list of check ids/prefixes to run")
    ap.add_argument("--json", default="", help="write the results here (default: the run directory)")
    ap.add_argument("--quiet", action="store_true", help="only print problems and the summary")
    args = ap.parse_args(argv)

    tiers = [t for t in args.tier.split(",") if t]
    unknown = [t for t in tiers if t not in ALL_TIERS]
    if unknown:
        print(f"REFUSED: unknown tier(s): {', '.join(unknown)}", file=sys.stderr)
        return EXIT_REFUSED
    if args.no_aws:
        tiers = [t for t in tiers if t not in AWS_TIERS]
    if not tiers:
        # `--tier ""`, or only AWS tiers together with --no-aws: a run that checks nothing must not look like a green one.
        print("REFUSED: no tier is selected (--tier was empty, or every selected tier needs AWS credentials and --no-aws was given).", file=sys.stderr)
        return EXIT_REFUSED

    try:
        cfg: Config = load_config()
        manifest = load_manifest()
    except (ConfigError, OSError, ValueError) as e:
        print(f"REFUSED: {e}", file=sys.stderr)
        return EXIT_REFUSED

    session, identity = None, None
    if any(t in AWS_TIERS for t in tiers):
        try:
            identity, session = preflight(cfg)  # refuses unless the account is on this environment's allowlist
        except Refused as e:
            print(f"REFUSED: {e}", file=sys.stderr)
            return EXIT_REFUSED
        print(f"Environment {cfg.env_name!r} (kind {cfg.env_kind}). AWS account {identity.account} ({identity.principal}) is on its allowlist. Region {cfg.region}, stage {cfg.stage}.")
    else:
        print("No AWS credentials used (credential-free tiers only).")

    started = time.time()
    repos = {k: Git(v) for k, v in (cfg.extra.get("repos") or {}).items() if isinstance(v, str) and (Path(v) / ".git").exists()}
    ctx = Ctx(cfg=cfg, manifest=manifest, session=session, git=repos)
    only = [o for o in args.only.split(",") if o]
    report = run_checks(ctx, tiers, only=only or None)
    elapsed = time.time() - started
    if not report.results:
        # A selection that matched nothing (a typo in --only, say) has to be loud: "0 passed, 0 failed" is not a pass.
        what = f"--only {args.only!r} matched no check in the tier(s) {', '.join(tiers)}" if only else f"the tier(s) {', '.join(tiers)} produced no check"
        print(f"REFUSED: {what}. Nothing was checked.", file=sys.stderr)
        return EXIT_REFUSED

    for r in report.results:
        if args.quiet and r.status in (PASS, SKIP):
            continue
        crit = " [critical]" if r.critical and r.status == FAIL else ""
        print(f"{MARK[r.status]}  {r.id:<44} {r.detail}{crit}")

    c = report.counts()
    summary = f"{c[PASS]} passed, {c[FAIL]} failed, {c[WARN]} warnings, {c[SKIP]} skipped in {elapsed:.0f}s"
    if report.partial:
        summary += "  (PARTIAL: credentials expired mid-run)"
    print("\n" + summary)

    run_id = os.environ.get("E2E_RUN_ID") or time.strftime("services-%Y%m%d-%H%M%S")
    out_path = Path(args.json) if args.json else run_dir(run_id) / "services.json"
    out_path.write_text(
        json.dumps(
            {
                "meta": {
                    "runId": run_id,
                    "startedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(started)),
                    "durationSec": round(elapsed, 1),
                    "awsAccount": identity.account if identity else None,
                    "principal": identity.principal if identity else None,
                    "region": cfg.region,
                    "stage": cfg.stage,
                    "tiers": tiers,
                    "partial": report.partial,
                    "counts": c,
                },
                "results": report.to_json(),
            },
            indent=2,
        )
    )
    os.chmod(out_path, 0o600)
    print(f"results: {out_path}")

    if report.partial:
        return EXIT_EXPIRED
    return EXIT_FAILED if c[FAIL] else EXIT_OK


if __name__ == "__main__":
    raise SystemExit(main())
