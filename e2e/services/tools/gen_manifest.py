#!/usr/bin/env python3
"""Generate services/manifest.json from a checkout of the backend repo.

    python3 services/tools/gen_manifest.py                        # backend path = services.repos.backend in your local config
    python3 services/tools/gen_manifest.py --backend PATH         # or name a checkout of the backend explicitly
    python3 services/tools/gen_manifest.py --ref origin/main      # read the files as they are in a git ref, not your working tree
    python3 services/tools/gen_manifest.py --check                # exit 1 if the committed manifest.json is stale

Without --ref the files are read from the working tree, so uncommitted edits in your backend checkout end up in the manifest; the tool
says so when the checkout has any. Use --ref (for example the branch that is deployed) when the manifest should describe what is deployed.

Reads .github/scripts/deploy-config.json (which services are deployed) and each service's
serverless.yml (its name, HTTP routes, and scheduled functions). Only names and route paths go into
the manifest: no values, account ids or secrets. Re-run it when the backend adds or removes routes.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import yaml


class _Loader(yaml.SafeLoader):
    """Serverless files use ${...} variables and custom tags; treat unknown tags as plain data."""


_Loader.add_multi_constructor("!", lambda loader, suffix, node: None)

# Routes that exist outside `events: - http:` (defined by hand in the CloudFormation resources).
MANUAL_ROUTES = [
    {"service": "amplify-js", "method": "POST", "path": "/chat_stream", "note": "streaming chat, manual API Gateway resource"},
]


# Routes that are correct to answer something other than 401 when called with no credentials: these are
# browser redirect targets of OAuth flows, which reject a call that has no `code`/`state`.
EXPECTED_STATUS = {
    ("GET", "/integrations/oauth/callback"): [400],
    ("GET", "/integrations/mcp/server/oauth/callback"): [400],
}


def service_suffix(raw: str) -> str:
    """'amplify-${self:custom.depName}-lambda' -> 'lambda'"""
    return re.sub(r"^amplify-\$\{[^}]+\}-", "", str(raw).strip())


def schedule_window_minutes(rate: str) -> int | None:
    """How far back to look for evidence that a scheduled function ran at least once."""
    m = re.match(r"rate\(\s*(\d+)\s+(minute|minutes|hour|hours|day|days)\s*\)", rate)
    if m:
        n, unit = int(m.group(1)), m.group(2)
        per = {"minute": 1, "hour": 60, "day": 1440}[unit.rstrip("s")]
        return max(10, 5 * n * per) if per == 1 else 3 * n * per
    m = re.match(r"cron\(([^)]*)\)", rate)
    if m:
        f = m.group(1).split()
        if len(f) == 6:
            minute, hour, dom, month, dow, _ = f
            if dow not in ("*", "?"):  # weekly
                return 8 * 1440
            if dom not in ("*", "?"):  # a given day of the month: monthly (every month) or yearly (a given month)
                return 367 * 1440 if month not in ("*", "?") else 32 * 1440
            if hour != "*":  # daily
                return 26 * 60
            return 3 * 60
    return None


def http_events(events: list) -> list[tuple[str, str]]:
    out = []
    for ev in events or []:
        if not isinstance(ev, dict) or "http" not in ev:
            continue
        h = ev["http"]
        if isinstance(h, str):  # "GET /path"
            method, _, path = h.partition(" ")
        elif isinstance(h, dict):
            method, path = h.get("method", ""), h.get("path", "")
        else:
            continue
        if method and path:
            out.append((str(method).upper(), "/" + str(path).lstrip("/")))
    return out


def schedule_events(events: list) -> list[str]:
    out = []
    for ev in events or []:
        if not isinstance(ev, dict) or "schedule" not in ev:
            continue
        s = ev["schedule"]
        if isinstance(s, dict):
            if s.get("enabled") is False:
                continue
            s = s.get("rate")
        if isinstance(s, str):
            out.append(s)
    return out


class WorkingTree:
    """Files as they are on disk in the backend checkout (uncommitted edits included)."""

    def __init__(self, root: Path):
        self.root = root

    def read(self, rel: str) -> str | None:
        f = self.root / rel
        return f.read_text() if f.exists() else None


class GitRef:
    """Files as they are in a commit, branch or tag of the backend checkout (`git show REF:path`); the working tree is not looked at."""

    def __init__(self, root: Path, ref: str):
        self.root, self.ref = root, ref

    def read(self, rel: str) -> str | None:
        r = subprocess.run(["git", "-C", str(self.root), "show", f"{self.ref}:{rel}"], capture_output=True, text=True)
        return r.stdout if r.returncode == 0 else None


def working_tree_changes(root: Path) -> list[str]:
    """Uncommitted changes to the two kinds of file the manifest is built from (empty if it is not a git checkout)."""
    r = subprocess.run(["git", "-C", str(root), "status", "--porcelain", "--", ".github/scripts/deploy-config.json", "*/serverless.yml", "serverless.yml"], capture_output=True, text=True)
    return [l for l in r.stdout.splitlines() if l.strip()] if r.returncode == 0 else []


def build_manifest(backend: "Path | WorkingTree | GitRef") -> tuple[dict, list[str]]:
    """The manifest for a backend checkout (or a git ref of it), plus notes about anything that was skipped. Pure: writes nothing."""
    src = backend if isinstance(backend, (WorkingTree, GitRef)) else WorkingTree(backend)
    deploy = src.read(".github/scripts/deploy-config.json")
    if deploy is None:
        raise FileNotFoundError(".github/scripts/deploy-config.json")
    cfg = json.loads(deploy)

    stacks, routes, scheduled, skipped = [], [], [], []
    for folder in cfg["services"]:
        text = src.read(f"{folder}/serverless.yml")
        if text is None:
            skipped.append(f"{folder}: no serverless.yml")
            continue
        doc = yaml.load(text, Loader=_Loader)
        suffix = service_suffix(doc["service"])
        stacks.append({"folder": folder, "suffix": suffix})
        for key, fn in (doc.get("functions") or {}).items():
            if not isinstance(fn, dict):
                continue
            for method, path in http_events(fn.get("events", [])):
                routes.append({"service": suffix, "method": method, "path": path, "function": key})
            for rate in schedule_events(fn.get("events", [])):
                window = schedule_window_minutes(rate)
                if window:
                    scheduled.append({"service": suffix, "function": key, "rate": rate, "windowMinutes": window})
                else:
                    skipped.append(f"{suffix}.{key}: unrecognised schedule {rate!r}")

    routes += MANUAL_ROUTES
    # De-duplicate (some functions share a route across methods).
    seen, unique = set(), []
    for r in routes:
        k = (r["method"], r["path"])
        if k not in seen:
            seen.add(k)
            unique.append(r)

    for r in unique:
        if (r["method"], r["path"]) in EXPECTED_STATUS:
            r["expect"] = EXPECTED_STATUS[(r["method"], r["path"])]

    manifest = {
        "generatedFrom": "amplify-genai-backend .github/scripts/deploy-config.json + each service's serverless.yml",
        "stacks": stacks,
        "routes": sorted(unique, key=lambda r: (r["service"], r["path"], r["method"])),
        "scheduled": scheduled,
        "externalHosts": [
            "generativelanguage.googleapis.com",
            "oauth2.googleapis.com",
            "accounts.google.com",
            "login.microsoftonline.com",
            "graph.microsoft.com",
        ],
    }
    return manifest, skipped


def backend_from_config() -> Path | None:
    """services.repos.backend from the local config (any environment; it is the same checkout)."""
    base = os.environ.get("E2E_SESSION_DIR") or str(Path.home() / ".amplify-e2e")
    f = Path(base) / "config.json"
    if not f.exists():
        return None
    try:
        raw = json.loads(f.read_text())
    except ValueError:
        return None
    if not isinstance(raw, dict):
        return None
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    from lib.config import refuse_retired_keys  # lazy: the rest of this tool needs nothing from lib

    refuse_retired_keys(raw, f)  # a file in the retired layout gets the clear message, not "no backend checkout found"
    blocks = [e.get("services") or {} for e in (raw.get("environments") or {}).values() if isinstance(e, dict)]
    for b in blocks:
        path = (b.get("repos") or {}).get("backend")
        if isinstance(path, str) and path:
            return Path(path).expanduser()
    return None


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--backend", help="path to a checkout of the backend (default: services.repos.backend in ~/.amplify-e2e/config.json)")
    ap.add_argument("--ref", help="read the backend as it is in this git ref (branch, tag or commit), not from the working tree")
    ap.add_argument("--out", default=str(Path(__file__).resolve().parent.parent / "manifest.json"))
    ap.add_argument("--check", action="store_true", help="write nothing; exit 1 if --out differs from what the backend would generate")
    args = ap.parse_args(argv)

    try:
        backend = Path(args.backend).resolve() if args.backend else backend_from_config()
    except RuntimeError as e:  # lib.config.ConfigError: the config file is in the retired layout
        print(str(e), file=sys.stderr)
        return 2
    if not backend or not backend.is_dir():
        print("No backend checkout found. Pass --backend PATH, or set services.repos.backend in ~/.amplify-e2e/config.json.", file=sys.stderr)
        return 2
    backend = backend.resolve()
    if args.ref:
        source: "WorkingTree | GitRef" = GitRef(backend, args.ref)
    else:
        source = WorkingTree(backend)
        changes = working_tree_changes(backend)
        if changes:
            print(f"note: the backend working tree has {len(changes)} uncommitted change(s) to deploy-config.json / serverless.yml; they are included. Use --ref to read a branch instead.", file=sys.stderr)
    try:
        manifest, skipped = build_manifest(source)
    except FileNotFoundError:
        where = f"ref {args.ref!r} of {backend}" if args.ref else str(backend)
        print(f"No backend found in {where}: .github/scripts/deploy-config.json is missing. Pass --backend PATH (and a valid --ref).", file=sys.stderr)
        return 2

    if args.check:
        try:
            committed = json.loads(Path(args.out).read_text())
        except (OSError, ValueError):
            committed = None
        if committed != manifest:
            print(f"STALE: {args.out} differs from the backend checkout. Run: npm run gen:manifest", file=sys.stderr)
            return 1
        print(f"manifest.json is current ({len(manifest['stacks'])} stacks, {len(manifest['routes'])} routes)")
        return 0

    Path(args.out).write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"{len(manifest['stacks'])} stacks, {len(manifest['routes'])} routes, {len(manifest['scheduled'])} scheduled functions -> {args.out}")
    for n in skipped:
        print(f"  note: {n}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
