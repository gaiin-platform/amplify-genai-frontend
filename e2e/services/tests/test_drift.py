"""Drift tier: the git helper against real temporary repositories, and every check against fakes.
Each check must go FAIL when it should: those cases are the mutation checks (an old stack time, an old layer,
an old image all have to turn red)."""
import json
import os
import subprocess
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

from botocore.exceptions import ClientError

import checks  # noqa: F401
from checks import drift
from lib.config import Config
from lib.gitinfo import Commit, Git, parse_log
from lib.results import FAIL, PASS, SKIP, WARN, Ctx, run_checks

NOW = datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc)
HOURS = lambda h: NOW - timedelta(hours=h)  # noqa: E731
CONFIG = {
    "services": ["amplify-lambda", "chat-billing", "embedding"],
    "manual_services": {},
    "shared_paths": ["lambda_layers/", "package.json"],
    "ignored_suffixes": [".md"],
    "ignored_dirs": ["docs"],
}
MANIFEST_STACKS = [{"folder": "amplify-lambda", "suffix": "lambda"}, {"folder": "chat-billing", "suffix": "chat-billing"}, {"folder": "embedding", "suffix": "embedding"}]
SHA_A, SHA_B = "a" * 40, "b" * 40


def commit(sha, hours_ago, files, subject="change"):
    return Commit(sha=sha * 40 if len(sha) == 1 else sha, when=HOURS(hours_ago), subject=subject, files=files)


class FakeGit:
    """Just enough of lib.gitinfo.Git. `log` is newest first."""

    def __init__(self, files=None, log=None, refs=None, ancestors=None, fetch_error=None):
        self.files, self.log, self.refs = files or {}, log or [], refs or {}
        self.ancestors, self.fetch_error, self.fetched = ancestors or set(), fetch_error, []

    def fetch(self, *refs):
        self.fetched.append(refs)
        return self.fetch_error

    def resolve(self, ref):
        return self.refs.get(ref)

    def show(self, ref, path):
        return self.files.get(path)

    def is_ancestor(self, a, b):
        return (a, b) in self.ancestors

    def commits_since(self, ref, since):
        return [c for c in self.log if c.when > since]

    def between(self, base, head):
        return self.log


class FakeCF:
    def __init__(self, updated, status=None, change_sets=None, missing=()):
        self.updated, self.status, self.change_sets, self.missing = updated, status or {}, change_sets or {}, missing

    def describe_stacks(self, StackName):
        suffix = StackName.split("-v6-")[1].rsplit("-dev", 1)[0]
        if suffix in self.missing:
            raise ClientError({"Error": {"Code": "ValidationError", "Message": f"Stack with id {StackName} does not exist"}}, "DescribeStacks")
        return {"Stacks": [{"StackStatus": self.status.get(suffix, "UPDATE_COMPLETE"), "LastUpdatedTime": self.updated[suffix], "CreationTime": HOURS(9999)}]}

    def get_paginator(self, name):
        cf = self

        class P:
            def paginate(self, StackName):
                suffix = StackName.split("-v6-")[1].rsplit("-dev", 1)[0]
                return [{"Summaries": [{"ChangeSetName": n, "ExecutionStatus": s} for n, s in cf.change_sets.get(suffix, [])]}]

        return P()


class Fake:
    def __init__(self, **methods):
        self.__dict__.update(methods)


class Session:
    def __init__(self, **clients):
        self.clients = clients

    def client(self, name):
        return self.clients[name]


def ctx_for(session=None, git=None, resources=None, **extra):
    cfg = Config(allowed_account_ids=["1"], region="r-1", stage="dev", stack_prefix="example-v6", ecs_cluster="cl")
    ctx = Ctx(cfg=cfg, manifest={"stacks": MANIFEST_STACKS, "routes": [], "scheduled": [], "externalHosts": []}, session=session, git=git or {})
    if resources:
        ctx._resources.update(resources)
    return ctx


def backend_git(log):
    return FakeGit(files={".github/scripts/deploy-config.json": json.dumps(CONFIG)}, log=log, refs={"origin/dev": SHA_A})


def run_backend(updated, log, **cf_kw):
    ctx = ctx_for(Session(cloudformation=FakeCF(updated, **cf_kw)), {"backend": backend_git(log)})
    with mock.patch.object(drift, "now", lambda: NOW):
        rep = run_checks(ctx, ["drift"], only=["drift.backend"])
    return {r.id: r for r in rep.results}


class RulesTests(unittest.TestCase):
    def test_same_rules_as_the_deploy_pipeline(self):
        t = lambda files: drift.services_touched(files, CONFIG)  # noqa: E731
        self.assertEqual(t(["chat-billing/handler.py"]), {"chat-billing"})
        self.assertEqual(t(["chat-billing/README.md"]), set())  # *.md
        self.assertEqual(t(["docs/x.txt"]), set())  # docs at the root
        self.assertEqual(t(["chat-billing/docs/x.txt"]), set())  # docs inside a service
        self.assertEqual(t(["lambda_layers/a.py"]), set(CONFIG["services"]))  # shared path -> every service
        self.assertEqual(t(["package.json"]), set(CONFIG["services"]))
        self.assertEqual(t(["not-a-service/x.py", "top-level-file.py"]), set())


class BackendTests(unittest.TestCase):
    def test_current_is_labelled_inferred_never_a_plain_pass(self):
        res = run_backend({"lambda": HOURS(5), "chat-billing": HOURS(5), "embedding": HOURS(5)}, [commit("1", 10, ["chat-billing/a.py"])])
        self.assertEqual({r.status for r in res.values()}, {WARN})
        self.assertIn("INFERRED", res["drift.backend.chat-billing"].detail)

    def test_behind_fails_and_names_the_commit(self):
        # MUTATION CHECK: the stack time is older than a commit that touches the service -> must be red.
        res = run_backend({"lambda": HOURS(500), "chat-billing": HOURS(500), "embedding": HOURS(500)}, [commit("1", 10, ["chat-billing/a.py"], "fix billing")])
        self.assertEqual(res["drift.backend.chat-billing"].status, FAIL)
        self.assertIn("1 commit(s)", res["drift.backend.chat-billing"].detail)
        self.assertIn("fix billing", res["drift.backend.chat-billing"].detail)
        self.assertNotEqual(res["drift.backend.embedding"].status, FAIL)  # untouched service is not behind

    def test_stack_updated_shortly_before_the_merge_is_possibly_behind_not_failed(self):
        # Seen on real dev: stack updated 12 minutes before the merge (deployed from the PR branch).
        stack = HOURS(10)
        res = run_backend({"lambda": stack, "chat-billing": stack, "embedding": stack}, [commit("1", 9.8, ["chat-billing/requirements.txt"])])
        self.assertEqual(res["drift.backend.chat-billing"].status, WARN)
        self.assertIn("POSSIBLY BEHIND", res["drift.backend.chat-billing"].detail)

    def test_a_commit_long_after_the_stack_update_still_fails(self):
        res = run_backend({"lambda": HOURS(500), "chat-billing": HOURS(500), "embedding": HOURS(500)}, [commit("1", 10, ["chat-billing/a.py"])])
        self.assertEqual(res["drift.backend.chat-billing"].status, FAIL)

    def test_the_same_commit_is_not_behind_once_the_stack_is_newer(self):
        res = run_backend({"lambda": HOURS(5), "chat-billing": HOURS(5), "embedding": HOURS(5)}, [commit("1", 10, ["chat-billing/a.py"])])
        self.assertNotEqual(res["drift.backend.chat-billing"].status, FAIL)

    def test_young_commit_is_pending_not_failed(self):
        res = run_backend({"lambda": HOURS(500), "chat-billing": HOURS(500), "embedding": HOURS(500)}, [commit("1", 0.2, ["chat-billing/a.py"])])
        self.assertEqual(res["drift.backend.chat-billing"].status, WARN)
        self.assertIn("PENDING", res["drift.backend.chat-billing"].detail)

    def test_docs_only_commit_is_not_drift(self):
        res = run_backend({"lambda": HOURS(500), "chat-billing": HOURS(500), "embedding": HOURS(500)}, [commit("1", 10, ["chat-billing/README.md", "docs/a.md"])])
        self.assertNotIn(FAIL, {r.status for r in res.values()})

    def test_shared_path_puts_every_service_behind(self):
        res = run_backend({"lambda": HOURS(500), "chat-billing": HOURS(500), "embedding": HOURS(500)}, [commit("1", 10, ["lambda_layers/x.py"])])
        self.assertEqual({r.status for r in res.values()}, {FAIL})

    def test_waiting_change_set_is_reported(self):
        res = run_backend({"lambda": HOURS(500), "chat-billing": HOURS(500), "embedding": HOURS(500)}, [commit("1", 10, ["embedding/a.py"])], change_sets={"embedding": [("gha-9-1-abc1234", "AVAILABLE"), ("gha-test-9-1-abc", "AVAILABLE")]})
        self.assertEqual(res["drift.backend.embedding"].status, FAIL)
        self.assertIn("gha-9-1-abc1234", res["drift.backend.embedding"].detail)
        self.assertNotIn("gha-test", res["drift.backend.embedding"].detail)

    def test_waiting_change_set_without_newer_commit_is_a_warning(self):
        res = run_backend({"lambda": HOURS(5), "chat-billing": HOURS(5), "embedding": HOURS(5)}, [], change_sets={"embedding": [("gha-9-1-abc1234", "AVAILABLE")]})
        self.assertEqual(res["drift.backend.embedding"].status, WARN)
        self.assertIn("waiting", res["drift.backend.embedding"].detail)

    def test_missing_stack_fails(self):
        res = run_backend({"lambda": HOURS(5), "chat-billing": HOURS(5), "embedding": HOURS(5)}, [], missing=("embedding",))
        self.assertEqual(res["drift.backend.embedding"].status, FAIL)

    def test_stack_mid_update_is_not_judged(self):
        res = run_backend({"lambda": HOURS(500), "chat-billing": HOURS(500), "embedding": HOURS(500)}, [commit("1", 10, ["embedding/a.py"])], status={"embedding": "UPDATE_IN_PROGRESS"})
        self.assertEqual(res["drift.backend.embedding"].status, WARN)

    def test_unconfigured_checkout_skips_with_the_reason(self):
        ctx = ctx_for(Session(cloudformation=FakeCF({})))
        rep = run_checks(ctx, ["drift"], only=["drift.backend"])
        self.assertEqual(rep.results[0].status, SKIP)
        self.assertIn("services.repos.backend", rep.results[0].detail)

    def test_service_missing_from_the_manifest_is_said_out_loud(self):
        git = backend_git([])
        git.files[".github/scripts/deploy-config.json"] = json.dumps({**CONFIG, "services": CONFIG["services"] + ["brand-new"]})
        ctx = ctx_for(Session(cloudformation=FakeCF({"lambda": HOURS(5), "chat-billing": HOURS(5), "embedding": HOURS(5)})), {"backend": git})
        with mock.patch.object(drift, "now", lambda: NOW):
            res = {r.id: r for r in run_checks(ctx, ["drift"], only=["drift.backend"]).results}
        self.assertEqual(res["drift.backend.brand-new"].status, WARN)
        self.assertIn("NOT checked", res["drift.backend.brand-new"].detail)

    def test_without_aws_the_tier_is_skipped_not_passed(self):
        rep = run_checks(ctx_for(None, {"backend": backend_git([])}), ["drift"])
        self.assertEqual({r.status for r in rep.results}, {SKIP})


def ecs_ecr(digests, tags, image="1.dkr.ecr.us-east-1.amazonaws.com/team/app:latest"):
    ecs = Fake(
        list_tasks=lambda **kw: {"taskArns": [f"t{i}" for i in range(len(digests))]},
        describe_tasks=lambda **kw: {"tasks": [{"containers": [{"image": image, "imageDigest": d}]} for d in digests]},
    )
    ecr = Fake(describe_images=lambda repositoryName, imageIds: {"imageDetails": [{"imageTags": tags}]})
    return Session(ecs=ecs, ecr=ecr)


def run_frontend(session, git):
    with mock.patch.object(drift, "now", lambda: NOW):
        return {r.id: r for r in run_checks(ctx_for(session, {"frontend": git}), ["drift"], only=["drift.frontend"]).results}["drift.frontend"]


class FrontendTests(unittest.TestCase):
    def test_exact_match_passes(self):
        r = run_frontend(ecs_ecr(["sha256:1"], ["latest", SHA_A]), FakeGit(refs={"origin/dev": SHA_A}))
        self.assertEqual(r.status, PASS)
        self.assertIn("exact", r.detail)

    def test_old_image_fails(self):
        # MUTATION CHECK: running image is an older commit of dev.
        git = FakeGit(refs={"origin/dev": SHA_A, SHA_B: SHA_B}, ancestors={(SHA_B, SHA_A)}, log=[commit("c", 20, ["x"], "newer work"), commit("d", 30, ["y"])])
        r = run_frontend(ecs_ecr(["sha256:1"], ["latest", SHA_B]), git)
        self.assertEqual(r.status, FAIL)
        self.assertIn("2 commit(s) behind", r.detail)
        self.assertIn("newer work", r.detail)

    def test_young_commits_are_pending(self):
        git = FakeGit(refs={"origin/dev": SHA_A, SHA_B: SHA_B}, ancestors={(SHA_B, SHA_A)}, log=[commit("c", 0.1, ["x"])])
        self.assertEqual(run_frontend(ecs_ecr(["sha256:1"], [SHA_B]), git).status, WARN)

    def test_unknown_sha_is_a_warning(self):
        r = run_frontend(ecs_ecr(["sha256:1"], [SHA_B]), FakeGit(refs={"origin/dev": SHA_A}))
        self.assertEqual(r.status, WARN)

    def test_no_sha_tag_is_unknown_not_a_pass(self):
        r = run_frontend(ecs_ecr(["sha256:1"], ["latest"]), FakeGit(refs={"origin/dev": SHA_A}))
        self.assertEqual(r.status, WARN)
        self.assertIn("UNKNOWN", r.detail)

    def test_two_images_means_a_deployment_is_in_progress(self):
        r = run_frontend(ecs_ecr(["sha256:1", "sha256:2"], [SHA_A]), FakeGit(refs={"origin/dev": SHA_A}))
        self.assertEqual(r.status, WARN)

    def test_fetch_failure_is_disclosed(self):
        r = run_frontend(ecs_ecr(["sha256:1"], [SHA_A]), FakeGit(refs={"origin/dev": SHA_A}, fetch_error="no network"))
        self.assertIn("may be stale", r.detail)


def pycommon_ctx(built, newer_commits, pin="v0.1.2", refs=None, layer_present=True):
    be = FakeGit(files={".github/scripts/deploy-config.json": json.dumps(CONFIG), "chat-billing/requirements.txt": f"git+https://example.invalid/pycommon.git@{pin}\nboto3\n", "amplify-lambda/requirements.txt": "boto3\n"}, refs={"origin/dev": SHA_A})
    pc = FakeGit(log=newer_commits, refs=refs if refs is not None else {f"origin/{pin}": SHA_A})
    layer = [{"ResourceType": "AWS::Lambda::LayerVersion", "LogicalResourceId": "PythonRequirementsLambdaLayer", "LastUpdatedTimestamp": built, "PhysicalResourceId": "arn"}]
    return ctx_for(Session(cloudformation=FakeCF({"chat-billing": built})), {"backend": be, "pycommon": pc}, resources={"chat-billing": layer if layer_present else []})


class PycommonTests(unittest.TestCase):
    def run_it(self, ctx):
        with mock.patch.object(drift, "now", lambda: NOW):
            return {r.id: r for r in run_checks(ctx, ["drift"], only=["drift.pycommon"]).results}

    def test_layer_older_than_a_pycommon_merge_fails(self):
        # MUTATION CHECK: the layer was built before the pycommon fix landed.
        res = self.run_it(pycommon_ctx(HOURS(200), [commit("1", 100, ["pycommon/accounts.py"], "isDefault fix")]))
        r = res["drift.pycommon.chat-billing"]
        self.assertEqual(r.status, FAIL)
        self.assertIn("isDefault fix", r.detail)
        self.assertIn("does NOT redeploy", r.detail)

    def test_no_layer_falls_back_to_the_stack_update_time(self):
        old = self.run_it(pycommon_ctx(HOURS(200), [commit("1", 100, ["pycommon/a.py"], "fix")], layer_present=False))["drift.pycommon.chat-billing"]
        self.assertEqual(old.status, FAIL)
        self.assertIn("dated from the stack", old.detail)
        new = self.run_it(pycommon_ctx(HOURS(10), [commit("1", 100, ["pycommon/a.py"])], layer_present=False))["drift.pycommon.chat-billing"]
        self.assertEqual(new.status, WARN)
        self.assertIn("INFERRED", new.detail)

    def test_layer_without_a_timestamp_also_falls_back(self):
        ctx = pycommon_ctx(HOURS(200), [commit("1", 100, ["pycommon/a.py"])])
        ctx._resources["chat-billing"][0].pop("LastUpdatedTimestamp")
        self.assertIn("dated from the stack", self.run_it(ctx)["drift.pycommon.chat-billing"].detail)

    def test_only_services_that_pin_pycommon_are_reported(self):
        res = self.run_it(pycommon_ctx(HOURS(200), []))
        self.assertEqual(list(res), ["drift.pycommon.chat-billing"])

    def test_layer_newer_than_every_commit_is_inferred_current(self):
        r = self.run_it(pycommon_ctx(HOURS(10), [commit("1", 100, ["pycommon/a.py"])]))["drift.pycommon.chat-billing"]
        self.assertEqual(r.status, WARN)
        self.assertIn("INFERRED", r.detail)

    def test_docs_only_pycommon_commit_is_not_drift(self):
        r = self.run_it(pycommon_ctx(HOURS(200), [commit("1", 100, ["README.md"])]))["drift.pycommon.chat-billing"]
        self.assertNotEqual(r.status, FAIL)

    def test_tag_pin_cannot_drift(self):
        r = self.run_it(pycommon_ctx(HOURS(200), [], pin="v0.0.1", refs={"v0.0.1": SHA_A}))["drift.pycommon.chat-billing"]
        self.assertEqual(r.status, WARN)
        self.assertIn("tag", r.detail)

    def test_unknown_ref_is_said_out_loud(self):
        r = self.run_it(pycommon_ctx(HOURS(200), [], refs={}))["drift.pycommon.chat-billing"]
        self.assertEqual(r.status, WARN)
        self.assertIn("neither", r.detail)


def git(cwd, *args, date=None):
    env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid"}
    if date:
        env["GIT_COMMITTER_DATE"] = env["GIT_AUTHOR_DATE"] = date
    subprocess.run(["git", *args], cwd=cwd, env=env, check=True, capture_output=True)


class GitInfoTests(unittest.TestCase):
    """The real git helper against a throwaway repository with controlled dates."""

    def test_parse_log(self):
        text = "\x01" + "a" * 40 + "\t2026-12-14T10:00:00+00:00\tMerge pull request #1\nsvc/a.py\nsvc/b.py\n\x01" + "b" * 40 + "\t2026-12-13T10:00:00-06:00\tdocs only\n"
        c = parse_log(text)
        self.assertEqual([x.files for x in c], [["svc/a.py", "svc/b.py"], []])
        self.assertEqual(c[1].when.utcoffset(), timedelta(hours=-6))

    def test_first_parent_history_with_merge_and_files(self):
        with tempfile.TemporaryDirectory() as d:
            remote, clone = Path(d) / "remote.git", Path(d) / "clone"
            git(d, "init", "--bare", "-b", "dev", str(remote))
            git(d, "clone", "-q", str(remote), str(clone))
            git(clone, "checkout", "-q", "-b", "dev")
            (clone / "svc").mkdir()
            (clone / "svc" / "a.py").write_text("1")
            git(clone, "add", "."); git(clone, "commit", "-qm", "base", date="2026-12-01T10:00:00+00:00")
            git(clone, "checkout", "-q", "-b", "feature")
            (clone / "svc" / "b.py").write_text("2")
            git(clone, "add", "."); git(clone, "commit", "-qm", "inside the feature branch", date="2026-12-02T10:00:00+00:00")
            git(clone, "checkout", "-q", "dev")
            git(clone, "merge", "--no-ff", "-qm", "Merge pull request #7", "feature", date="2026-12-10T10:00:00+00:00")
            git(clone, "push", "-q", "origin", "dev")
            g = Git(str(clone))
            self.assertIsNone(g.fetch("dev"))
            commits = g.commits_since("origin/dev", datetime(2026, 12, 5, tzinfo=timezone.utc))
            self.assertEqual([c.subject for c in commits], ["Merge pull request #7"])  # one entry per merged PR
            self.assertEqual(commits[0].files, ["svc/b.py"])
            self.assertEqual(commits[0].when, datetime(2026, 12, 10, 10, tzinfo=timezone.utc))
            self.assertEqual(g.show("origin/dev", "svc/a.py"), "1")
            self.assertIsNone(g.show("origin/dev", "nope"))
            self.assertIsNone(g.resolve("origin/missing"))
            self.assertTrue(g.is_ancestor(g.resolve("origin/dev~1"), g.resolve("origin/dev")))
            self.assertEqual(len(g.between(g.resolve("origin/dev~1"), "origin/dev")), 1)

    def test_fetch_failure_is_returned_not_raised(self):
        with tempfile.TemporaryDirectory() as d:
            git(d, "init", "-q")
            git(d, "remote", "add", "origin", str(Path(d) / "does-not-exist"))
            self.assertIn("fetch failed", Git(d).fetch("dev"))


if __name__ == "__main__":
    unittest.main()
