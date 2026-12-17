#!/usr/bin/env python3
"""Check the pasted/profile AWS credentials work and belong to an account on the chosen environment's allowlist. Read-only.

    python3 services/preflight.py
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from lib.config import ConfigError, load_config  # noqa: E402
from lib.preflight import EXIT_OK, EXIT_REFUSED, Refused, preflight  # noqa: E402


def main() -> int:
    try:
        cfg = load_config()
        identity, _ = preflight(cfg)
    except (ConfigError, Refused) as e:
        print(f"REFUSED: {e}", file=sys.stderr)
        return EXIT_REFUSED
    print(f"AWS account : {identity.account}  (on the allowlist of {cfg.env_name!r})")
    print(f"Principal   : {identity.principal}")
    print(f"Environment : {cfg.env_name} (kind {cfg.env_kind})")
    print(f"Region      : {cfg.region}   stage: {cfg.stage}   stack prefix: {cfg.stack_prefix}")
    return EXIT_OK


if __name__ == "__main__":
    raise SystemExit(main())
