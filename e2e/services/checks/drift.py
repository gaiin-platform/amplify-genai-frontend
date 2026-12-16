"""Drift tier: is what runs on this environment older than what is on its deploy branch (services.deployBranch, default: the stage name)?

Three questions, answered with read-only AWS calls and read-only git:

  backend    each service's CloudFormation stack records WHEN it last changed, but not WHICH commit. So a
             service is "behind" when a commit on origin/dev that touches it (same rules as the deploy
             pipeline's deploy-config.json) is newer than the stack's last update. That is an inference, and
             a service that looks current is reported as such ("inferred"), never as proven.
  frontend   exact: the running ECS task's image digest -> its ECR sha tag -> compared with origin/dev.
  pycommon   each Lambda layer was built from `pycommon.git@<ref>` on the day the layer version was created. A
             pycommon merge touches no backend file, so the deploy pipeline never redeploys for it.

Needs the repo checkouts named under services.repos in ~/.amplify-e2e/config.json; without them the check
is SKIPPED with that reason. Fetching only updates remote-tracking refs inside those clones.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timedelta, timezone

from botocore.exceptions import ClientError

from lib.gitinfo import Commit, GitError
from lib.preflight import is_expired_error
from lib.results import Ctx, Result, check, fail, ok, skip, warn

# A commit this young may simply not have been deployed yet.
GRACE = timedelta(minutes=60)
# A stack updated shortly BEFORE a commit was merged was probably deployed from the pull request's branch.
PRE_MERGE = timedelta(hours=2)
GOOD_STACK = {"CREATE_COMPLETE", "UPDATE_COMPLETE", "IMPORT_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"}
SHA_TAG = re.compile(r"^[0-9a-f]{40}$")
PIN = re.compile(r"pycommon\.git@([\w./-]+)")


def now() -> datetime:  # a function so tests can pin it
    return datetime.now(timezone.utc)


# ----------------------------------------------------------------------------- the deploy pipeline's rules
def is_ignored(path: str, config: dict) -> bool:
    lowered = path.lower()
    if any(lowered.endswith(s) for s in config.get("ignored_suffixes", [])):
        return True
    parts = path.split("/")
    dirs = config.get("ignored_dirs", [])
    if parts[0] in dirs and len(parts) > 1:
        return True
    return len(parts) > 2 and parts[1] in dirs


def is_shared(path: str, config: dict) -> bool:
    return any(path.startswith(s) if s.endswith("/") else path == s for s in config.get("shared_paths", []))


def services_touched(files: list[str], config: dict) -> set[str]:
    """Same answer as .github/scripts/detect_services.py select_from_changes (ported, not imported)."""
    relevant = [f for f in files if not is_ignored(f, config)]
    if any(is_shared(f, config) for f in relevant):
        return set(config["services"])
    return {f.split("/", 1)[0] for f in relevant if "/" in f} & set(config["services"])


# ----------------------------------------------------------------------------- helpers
def _when(t) -> datetime:
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


def _fmt(t: datetime) -> str:
    return t.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")


def _list(commits: list[Commit], n: int = 3) -> str:
    shown = "; ".join(f"{c.sha[:7]} {c.subject[:60]}" for c in commits[:n])
    return shown + (f"; and {len(commits) - n} more" if len(commits) > n else "")


def _behind_result(id: str, commits: list[Commit], since: datetime, what: str, extra: str = "", **kw) -> Result:
    """FAIL when any commit is old enough that a finished deploy should have picked it up; WARN while all are young."""
    stale = [c for c in commits if now() - c.when > GRACE]
    n = len(commits)
    body = f"BEHIND: {n} commit(s) on the deploy branch {what} since {_fmt(since)}: {_list(commits)}.{(' ' + extra) if extra else ''}"
    if stale and all(c.when - since <= PRE_MERGE for c in stale):
        # Cannot be told apart from "deployed from the PR branch just before it was merged" using times alone.
        return warn(id, body.replace("BEHIND:", "POSSIBLY BEHIND:", 1) + f" The stack was updated less than {int(PRE_MERGE.total_seconds() // 3600)}h before the merge, so it may have been deployed from the pull request branch first. Times alone cannot tell.", **kw)
    if stale:
        return fail(id, body, **kw)
    return warn(id, f"PENDING: {body} All are under {int(GRACE.total_seconds() // 60)} minutes old, so a deploy may be on its way.", **kw)


def _repo(ctx: Ctx, name: str, id: str):
    g = ctx.git.get(name)
    if g is None:
        return None, skip(id, f"the {name} checkout is not configured or is not a git checkout (services.repos.{name} in ~/.amplify-e2e/config.json)")
    return g, None


def _fetch_note(g, *refs: str) -> str:
    err = g.fetch(*refs)
    return f" (git fetch failed, so the local clone may be stale: {err})" if err else ""


# ----------------------------------------------------------------------------- backend
def _pending_change_sets(cf, stack: str):
    """(names of this pipeline's change sets that are still waiting, or None if unreadable)."""
    try:
        out = []
        for page in cf.get_paginator("list_change_sets").paginate(StackName=stack):
            out += page.get("Summaries", [])
    except ClientError as e:
        if is_expired_error(e):
            raise
        return None
    return [s["ChangeSetName"] for s in out if s["ChangeSetName"].startswith("gha-") and not s["ChangeSetName"].startswith("gha-test-") and s.get("ExecutionStatus") == "AVAILABLE"]


@check("drift.backend", "drift")
def backend(ctx: Ctx):
    DEV_REF = f"origin/{ctx.cfg.branch}"
    g, skipped = _repo(ctx, "backend", "drift.backend")
    if skipped:
        return skipped
    note = _fetch_note(g, ctx.cfg.branch)
    raw = g.show(DEV_REF, ".github/scripts/deploy-config.json")
    if raw is None:
        return fail("drift.backend", f"{DEV_REF} has no .github/scripts/deploy-config.json in the backend checkout")
    config = json.loads(raw)
    suffix_of = {s["folder"]: s["suffix"] for s in ctx.manifest["stacks"]}
    cf = ctx.client("cloudformation")

    updated: dict[str, datetime] = {}
    status: dict[str, str] = {}
    out: list[Result] = []
    for folder in config["services"]:
        suffix = suffix_of.get(folder)
        rid = f"drift.backend.{suffix or folder}"
        if suffix is None:
            out.append(warn(rid, f"{folder} is in deploy-config.json but not in services/manifest.json, so it was NOT checked (run npm run gen:manifest)", service=folder))
            continue
        try:
            st = cf.describe_stacks(StackName=ctx.stack_name(suffix))["Stacks"][0]
        except ClientError as e:
            if is_expired_error(e) or "does not exist" not in str(e):
                raise
            out.append(fail(rid, f"stack {ctx.stack_name(suffix)} does not exist, so nothing from {folder} is deployed", service=suffix))
            continue
        updated[folder] = _when(st.get("LastUpdatedTime") or st["CreationTime"])
        status[folder] = st["StackStatus"]

    if not updated:
        return out
    try:
        commits = g.commits_since(DEV_REF, min(updated.values()) - timedelta(hours=1))
    except GitError as e:
        return out + [fail("drift.backend", f"could not read the history of {DEV_REF}: {e}")]
    if not commits and not g.resolve(DEV_REF):
        return out + [fail("drift.backend", f"{DEV_REF} does not exist in the backend checkout")]
    touched = [(c, services_touched(c.files, config)) for c in commits]

    for folder, when in updated.items():
        suffix = suffix_of[folder]
        rid = f"drift.backend.{suffix}"
        behind = [c for c, svcs in touched if folder in svcs and c.when > when]
        waiting = _pending_change_sets(cf, ctx.stack_name(suffix))
        wait_txt = f" A pipeline change set is waiting to be executed ({', '.join(waiting)})." if waiting else ""
        manual = f" {folder} is deployed by hand: {config['manual_services'][folder]}" if folder in config.get("manual_services", {}) else ""
        if not status[folder] in GOOD_STACK:
            out.append(warn(rid, f"stack is {status[folder]}; drift cannot be judged while it is changing or broken{wait_txt}", service=suffix))
        elif behind:
            out.append(_behind_result(rid, behind, when, f"change {folder}", (wait_txt + manual).strip(), service=suffix))
        elif waiting:
            out.append(warn(rid, f"no newer commit, but a pipeline change set is waiting to be executed ({', '.join(waiting)}); it was created from older changes that nobody executed", service=suffix))
        else:
            # The stack says when it changed, not what it contains. Say so rather than claim a match.
            tail = "" if waiting is not None else " Change sets could not be listed."
            out.append(warn(rid, f"no commit touching {folder} is newer than its last stack update ({_fmt(when)}). INFERRED from the update time: the stack does not record which commit it was built from.{tail}{note}", service=suffix))
    return out


# ----------------------------------------------------------------------------- frontend
def _repo_name(image: str) -> str | None:
    """'123.dkr.ecr.us-east-1.amazonaws.com/team/app:latest' -> 'team/app'."""
    m = re.match(r"^[^/]+/([^:@]+)", image)
    return m.group(1) if m else None


@check("drift.frontend", "drift")
def frontend(ctx: Ctx):
    DEV_REF = f"origin/{ctx.cfg.branch}"
    g, skipped = _repo(ctx, "frontend", "drift.frontend")
    if skipped:
        return skipped
    note = _fetch_note(g, ctx.cfg.branch)
    head = g.resolve(DEV_REF)
    if not head:
        return fail("drift.frontend", f"{DEV_REF} does not exist in the frontend checkout", service="frontend")
    if not ctx.cfg.ecs_cluster:
        return skip("drift.frontend", "services.frontend.cluster is not configured", service="frontend")
    ecs, ecr = ctx.client("ecs"), ctx.client("ecr")
    cluster = ctx.cfg.ecs_cluster
    try:
        arns = ecs.list_tasks(cluster=cluster, desiredStatus="RUNNING")["taskArns"]
        tasks = ecs.describe_tasks(cluster=cluster, tasks=arns[:100])["tasks"] if arns else []
    except ClientError as e:
        if is_expired_error(e) or e.response.get("Error", {}).get("Code") != "ClusterNotFoundException":
            raise
        return fail("drift.frontend", f"ECS cluster {cluster} not found", service="frontend")
    images = {(c.get("image", ""), c.get("imageDigest")) for t in tasks for c in t.get("containers", []) if c.get("imageDigest")}
    if not images:
        return fail("drift.frontend", f"no running task with an image digest in {cluster}", service="frontend")

    digests = {d for _, d in images}
    shas: set[str] = set()
    for image, digest in images:
        repo = _repo_name(image)
        try:
            tags = ecr.describe_images(repositoryName=repo, imageIds=[{"imageDigest": digest}])["imageDetails"][0].get("imageTags", [])
        except (ClientError, IndexError, TypeError) as e:
            if isinstance(e, ClientError) and is_expired_error(e):
                raise
            return warn("drift.frontend", f"could not read the ECR tags of the running image ({type(e).__name__}); frontend drift is UNKNOWN", service="frontend")
        shas |= {t for t in tags if SHA_TAG.match(t)}
    if not shas:
        return warn("drift.frontend", "the running image has no commit-sha tag in ECR, so its commit is UNKNOWN", service="frontend")
    if len(digests) > 1:
        return warn("drift.frontend", f"{len(digests)} different images are running (a deployment is in progress); drift is judged once it settles", service="frontend")

    if head in shas:
        return ok("drift.frontend", f"running {head[:7]}, which is the head of {DEV_REF} (exact: image digest -> ECR sha tag){note}", service="frontend")
    ancestors = [s for s in shas if g.resolve(s) and g.is_ancestor(s, head)]
    if not ancestors:
        return warn("drift.frontend", f"running {', '.join(s[:7] for s in sorted(shas))}, which is not in {DEV_REF} of the local clone (a branch build, or the clone is stale){note}", service="frontend")
    sha = ancestors[0]
    commits = g.between(sha, head)
    stale = [c for c in commits if now() - c.when > GRACE]
    body = f"running {sha[:7]}, {len(commits)} commit(s) behind {DEV_REF} ({head[:7]}): {_list(commits)}.{note}"
    return fail("drift.frontend", f"BEHIND: {body}", service="frontend") if stale else warn("drift.frontend", f"PENDING: {body} All are under {int(GRACE.total_seconds() // 60)} minutes old.", service="frontend")


# ----------------------------------------------------------------------------- pycommon
@check("drift.pycommon", "drift")
def pycommon(ctx: Ctx):
    DEV_REF = f"origin/{ctx.cfg.branch}"
    be, skipped = _repo(ctx, "backend", "drift.pycommon")
    if skipped:
        return skipped
    pc, skipped = _repo(ctx, "pycommon", "drift.pycommon")
    if skipped:
        return skipped
    be.fetch(ctx.cfg.branch)
    raw = be.show(DEV_REF, ".github/scripts/deploy-config.json")
    if raw is None:
        return fail("drift.pycommon", f"{DEV_REF} has no deploy-config.json in the backend checkout")
    suffix_of = {s["folder"]: s["suffix"] for s in ctx.manifest["stacks"]}
    out: list[Result] = []
    pins: dict[str, list[str]] = {}
    for folder in json.loads(raw)["services"]:
        m = PIN.search(be.show(DEV_REF, f"{folder}/requirements.txt") or "")
        if m and folder in suffix_of:
            pins.setdefault(m.group(1), []).append(folder)
    if not pins:
        return warn("drift.pycommon", "no service pins pycommon in its requirements.txt; nothing to compare")

    for ref, folders in pins.items():
        err = pc.fetch(ref)
        remote = f"origin/{ref}"
        is_branch = bool(pc.resolve(remote))
        for folder in folders:
            suffix = suffix_of[folder]
            rid = f"drift.pycommon.{suffix}"
            layers = [r for r in ctx.resources(suffix) if r["ResourceType"] == "AWS::Lambda::LayerVersion" and r["LogicalResourceId"] == "PythonRequirementsLambdaLayer"]
            if layers and layers[0].get("LastUpdatedTimestamp"):
                built, source = _when(layers[0]["LastUpdatedTimestamp"]), "layer"
            else:
                # No layer: pycommon is bundled into each function's package, built when the stack last deployed.
                # (Where a layer exists its creation time matches the stack update time to the minute.)
                try:
                    st = ctx.client("cloudformation").describe_stacks(StackName=ctx.stack_name(suffix))["Stacks"][0]
                except ClientError as e:
                    if is_expired_error(e):
                        raise
                    out.append(warn(rid, f"{folder} has no layer and its stack could not be read, so pycommon could not be dated", service=suffix))
                    continue
                built, source = _when(st.get("LastUpdatedTime") or st["CreationTime"]), "stack"
            if not is_branch:
                if pc.resolve(ref):
                    out.append(warn(rid, f"pinned to the tag {ref}, which cannot move; built {_fmt(built)} (INFERRED: nothing records the source)", service=suffix))
                else:
                    out.append(warn(rid, f"pycommon ref {ref} exists neither as origin/{ref} nor as a tag in the pycommon checkout{(' (fetch failed: ' + err + ')') if err else ''}", service=suffix))
                continue
            newer = [c for c in pc.commits_since(remote, built - timedelta(hours=1)) if c.when > built and any(not f.lower().endswith(".md") for f in c.files)]
            if newer:
                out.append(_behind_result(rid, newer, built, f"change pycommon ({ref}); dated from the {source}", "A pycommon merge touches no backend file, so the deploy pipeline does NOT redeploy for it; it reaches this service only when the service next deploys.", service=suffix))
            else:
                out.append(warn(rid, f"no pycommon@{ref} commit is newer than this service's {source} ({_fmt(built)}). INFERRED from the {source}'s {'creation' if source == 'layer' else 'last update'} time.{(' git fetch failed: ' + err) if err else ''}", service=suffix))
    return out
