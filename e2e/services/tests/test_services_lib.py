"""Unit checks for the services half's safety rails. No AWS access needed: run with
    python3 -m unittest discover -s services/tests -t services
"""
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import boto3
from botocore.exceptions import ClientError

from lib import guard
from lib.config import Config, ConfigError, load_config
from lib.guard import ReadOnlyViolation, is_allowed, make_session
from lib.preflight import Identity, Refused, check_allowlist, is_expired_error, preflight
from lib.redact import redact


def cfg(ids=("111111111111",)):
    return Config(allowed_account_ids=list(ids), region="r-1", stage="dev", stack_prefix="example-v6", env_name="dev")


class GuardTests(unittest.TestCase):
    def test_only_the_exact_pairs_the_checks_use_are_allowed(self):
        for service, op in (("sts", "GetCallerIdentity"), ("cloudformation", "DescribeStacks"), ("lambda", "GetFunctionConfiguration"),
                            ("logs", "FilterLogEvents"), ("ecs", "DescribeTasks"), ("cognito-idp", "ListUserPoolClients")):
            self.assertTrue(is_allowed(service, op), (service, op))
        # Mutations, and the reads that return secrets or data, including ones a "Get*/Describe*/List*" prefix rule would let through.
        for service, op in (("sqs", "SendMessage"), ("sqs", "DeleteQueue"), ("dynamodb", "PutItem"), ("lambda", "Invoke"), ("dynamodb", "Scan"),
                            ("secretsmanager", "GetSecretValue"), ("s3", "GetObject"), ("ssm", "GetParameter"), ("sts", "GetSessionToken"),
                            ("lambda", "GetFunction"), ("lambda", "ListFunctions"), ("lambda", "ListVersionsByFunction"),
                            ("ecs", "DescribeTaskDefinition"), ("cognito-idp", "DescribeUserPoolClient"), ("cognito-idp", "ListUsers"),
                            ("cloudformation", "GetTemplate"), ("logs", "GetLogEvents"), ("logs", "GetQueryResults"),
                            ("apigateway", "GetApiKey"), ("ecr", "BatchGetImage"), ("ecr", "GetAuthorizationToken"),
                            ("sts", "GetWebIdentityToken"), ("ssm", "GetDocument"), ("ec2", "GetConsoleOutput"), ("iam", "ListAccessKeys")):
            self.assertFalse(is_allowed(service, op), (service, op))
        # The same operation name under another service is not allowed.
        self.assertFalse(is_allowed("sqs", "GetFunctionConfiguration"))

    def test_every_aws_call_in_the_checks_is_on_the_allow_list_and_nothing_else_is(self):
        """Derive the calls the code makes from its source, so a new call cannot be added without a decision about it."""
        import re
        from pathlib import Path
        root = Path(__file__).resolve().parents[1]
        used_ops, used_services = set(), set()
        for f in list(root.glob("checks/*.py")) + [root / "lib/results.py", root / "lib/preflight.py", root / "diagnose_logs.py"]:
            src = f.read_text()
            used_services |= set(re.findall(r"client\([\"']([a-z0-9-]+)[\"']\)", src))
            for name in re.findall(r"\.((?:describe|get|list|filter|batch_get)_[a-z0-9_]+)\(", src):
                if name != "get_paginator":
                    used_ops.add(name.replace("_", "").lower())
            used_ops |= {n.replace("_", "").lower() for n in re.findall(r"get_paginator\([\"']([a-z_]+)[\"']\)", src)}
        allowed_ops = {op.lower() for _service, op in guard.ALLOWED_OPERATIONS}
        allowed_services = {service for service, _op in guard.ALLOWED_OPERATIONS}
        self.assertTrue(used_ops and used_services, "found the AWS calls the checks make")
        self.assertEqual(sorted(used_ops - allowed_ops), [], "a call is made that is not on the allow-list")
        self.assertEqual(sorted(allowed_ops - used_ops), [], "the allow-list holds an operation no check uses: remove it")
        self.assertEqual(sorted(used_services - allowed_services), [])
        self.assertEqual(sorted(allowed_services - used_services - {"sts"}), [])

    def test_secret_fields_in_allowed_responses_are_removed(self):
        lam = {"FunctionName": "f", "Environment": {"Variables": {"K": "plaintext"}}, "State": "Active"}
        self.assertEqual(guard.strip_secret_fields("lambda", lam), {"FunctionName": "f", "State": "Active"})
        ecs = {"tasks": [{"overrides": {"containerOverrides": [{"name": "c", "environment": [{"name": "K", "value": "v"}]}]}, "containers": [{"name": "c"}]}]}
        out = guard.strip_secret_fields("ecs", ecs)
        self.assertNotIn("environment", str(out))
        self.assertEqual(out["tasks"][0]["containers"], [{"name": "c"}])
        self.assertEqual(guard.strip_secret_fields("sqs", {"Environment": 1}), {"Environment": 1}, "only the services that carry secrets are touched")

    def test_the_after_call_hook_strips_a_real_botocore_response(self):
        from botocore.stub import Stubber
        s = make_session("us-east-1")
        lam = s.client("lambda", aws_access_key_id="x", aws_secret_access_key="y")
        with Stubber(lam) as st:
            st.add_response("get_function_configuration", {"FunctionName": "f", "State": "Active", "Environment": {"Variables": {"K": "plaintext-secret"}}})
            out = lam.get_function_configuration(FunctionName="f")
        self.assertEqual(out["State"], "Active")
        self.assertNotIn("Environment", out)

    def test_presigned_urls_are_refused(self):
        s = make_session("us-east-1")
        s3 = s.client("s3", aws_access_key_id="x", aws_secret_access_key="y")
        with self.assertRaises(ReadOnlyViolation):
            s3.generate_presigned_url("get_object", Params={"Bucket": "b", "Key": "k"})
        with self.assertRaises(ReadOnlyViolation):
            s3.generate_presigned_post("b", "k")

    def test_hook_blocks_before_any_network_call(self):
        # Fake creds + an unroutable endpoint: if the hook did not fire first we'd see a connection error.
        s = make_session("us-east-1")
        sqs = s.client("sqs", aws_access_key_id="x", aws_secret_access_key="y", endpoint_url="http://127.0.0.1:9")
        with self.assertRaises(ReadOnlyViolation):
            sqs.delete_queue(QueueUrl="http://127.0.0.1:9/000000000000/q")
        with self.assertRaises(ReadOnlyViolation):
            sqs.send_message(QueueUrl="http://127.0.0.1:9/000000000000/q", MessageBody="x")

    def test_a_plain_session_without_the_hook_would_not_be_blocked(self):
        """Proves the test above is meaningful: without the guard the call proceeds to the network."""
        plain = boto3.session.Session(region_name="us-east-1")
        sqs = plain.client("sqs", aws_access_key_id="x", aws_secret_access_key="y", endpoint_url="http://127.0.0.1:9")
        with self.assertRaises(Exception) as cm:
            sqs.delete_queue(QueueUrl="http://127.0.0.1:9/000000000000/q")
        self.assertNotIsInstance(cm.exception, ReadOnlyViolation)


class AllowlistTests(unittest.TestCase):
    def test_wrong_account_refused(self):
        with self.assertRaises(Refused) as cm:
            check_allowlist("999999999999", cfg())
        self.assertIn("not on the allowlist of environment 'dev'", str(cm.exception))

    def test_right_account_passes(self):
        check_allowlist("111111111111", cfg())

    def test_preflight_refuses_wrong_account_and_never_returns_a_session(self):
        fake = mock.Mock()
        fake.client.return_value.get_caller_identity.return_value = {"Account": "999999999999", "Arn": "arn:aws:sts::999999999999:assumed-role/R/me"}
        with self.assertRaises(Refused):
            preflight(cfg(), session=fake)

    def test_preflight_ok_and_principal_drops_session_name(self):
        fake = mock.Mock()
        fake.client.return_value.get_caller_identity.return_value = {
            "Account": "111111111111",
            "Arn": "arn:aws:sts::111111111111:assumed-role/ReadOnly/someone@example.org",
        }
        ident, _ = preflight(cfg(), session=fake)
        self.assertEqual(ident.principal, "assumed-role/ReadOnly")
        self.assertNotIn("someone", ident.principal)

    def test_expired_credentials_give_a_clear_refusal(self):
        fake = mock.Mock()
        err = ClientError({"Error": {"Code": "ExpiredToken", "Message": "x"}}, "GetCallerIdentity")
        fake.client.return_value.get_caller_identity.side_effect = err
        self.assertTrue(is_expired_error(err))
        with self.assertRaises(Refused) as cm:
            preflight(cfg(), session=fake)
        self.assertIn("expired", str(cm.exception))

    def test_iam_user_principal(self):
        self.assertEqual(Identity("1", "arn:aws:iam::1:user/alice").principal, "user/alice")


SERVICES = {"allowedAccountIds": ["123"], "region": "r-1", "stage": "dev", "stackPrefix": "x-v1"}


def load(raw, env=None, os_env=None):
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "config.json"
        p.write_text(json.dumps(raw))
        with mock.patch.dict("os.environ", os_env or {}, clear=False):
            return load_config(p, env)


class ConfigTests(unittest.TestCase):
    def test_missing_config_and_empty_allowlist_are_refused(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(ConfigError):
                load_config(Path(d) / "nope.json")
        with self.assertRaises(ConfigError):
            load({"environments": {"dev": {"url": "https://dev.example.org", "services": {**SERVICES, "allowedAccountIds": []}}}})

    def test_no_deployment_default_exists_and_the_error_names_keys_not_values(self):
        raw = {"environments": {"dev": {"url": "https://dev.example.org", "services": {"allowedAccountIds": ["000000000042"]}}}}
        with self.assertRaises(ConfigError) as cm:
            load(raw)
        msg = str(cm.exception)
        self.assertIn("services.region", msg)
        self.assertIn("services.stage", msg)
        self.assertIn("services.stackPrefix", msg)
        self.assertNotIn("000000000042", msg)

    def test_loads_values_and_optional_frontend_names_default_to_none(self):
        c = load({"environments": {"dev": {"url": "https://dev.example.org/", "services": SERVICES}}})
        self.assertEqual((c.allowed_account_ids, c.stack_prefix, c.region, c.stage), (["123"], "x-v1", "r-1", "dev"))
        self.assertEqual((c.ecs_cluster, c.target_group, c.env_name, c.env_kind, c.frontend_url), (None, None, "dev", "dev", "https://dev.example.org"))
        self.assertEqual(c.branch, "dev")  # deploy branch defaults to the stage

    def test_environments_are_chosen_by_name_and_never_guessed(self):
        raw = {"environments": {"dev": {"url": "https://d.example.org", "services": SERVICES},
                                "prod": {"url": "https://p.example.org", "kind": "prod", "services": {**SERVICES, "stage": "prod", "deployBranch": "main"}}}}
        self.assertEqual(load(raw, "prod").branch, "main")
        self.assertTrue(load(raw, "prod").is_prod)
        self.assertEqual(load(raw, os_env={"E2E_ENV": "dev"}).env_name, "dev")
        with mock.patch.dict("os.environ", {}, clear=False):
            os_env_cleared = {k: v for k, v in __import__("os").environ.items() if k != "E2E_ENV"}
        with self.assertRaises(ConfigError) as cm:
            with mock.patch.dict("os.environ", os_env_cleared, clear=True):
                load(raw)
        self.assertIn("E2E_ENV", str(cm.exception))
        with self.assertRaises(ConfigError):
            load(raw, "nope")
        with self.assertRaises(ConfigError):  # an unrecognised name must say its kind
            load({"environments": {"live": {"url": "https://l.example.org", "services": SERVICES}}})

    def test_the_retired_top_level_layout_is_refused_with_key_names_only(self):
        for key in ("devUrl", "prodUrl", "expectedUser", "role", "services"):
            with self.assertRaises(ConfigError) as cm:
                load({key: "secret-looking-value" if key != "services" else dict(SERVICES, region="secret-looking-value")})
            msg = str(cm.exception)
            self.assertIn(repr(key), msg)
            self.assertIn("environments", msg)
            self.assertIn("config.example.json", msg)
            self.assertNotIn("secret-looking-value", msg)
        with self.assertRaises(ConfigError) as cm:  # all of them, in one message
            load({"devUrl": "https://dev.example.org", "prodUrl": "https://p.example.org", "services": SERVICES, "role": "user", "expectedUser": "x"})
        for key in ("devUrl", "prodUrl", "services", "role", "expectedUser"):
            self.assertIn(repr(key), str(cm.exception))
        with self.assertRaises(ConfigError):  # an `environments` block next to them does not make the file acceptable
            load({"devUrl": "https://old.example.org", "environments": {"dev": {"url": "https://new.example.org", "services": SERVICES}}})


class RedactTests(unittest.TestCase):
    def test_hides_tokens_keys_emails_passwords(self):
        jwt = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl"
        text = f"tok {jwt} Authorization: Bearer abcdefghijkl AKIA" "ABCDEFGHIJKLMNOP user bob@example.org password=hunter22 amp-v1-abcd1234efgh"
        out = redact(text)
        for leak in (jwt, "abcdefghijkl", "AKIA" + "ABCDEFGHIJKLMNOP", "bob@example.org", "hunter22", "abcd1234efgh"):
            self.assertNotIn(leak, out)

    def test_known_secret_removed(self):
        self.assertNotIn("s3cr3t-value", redact("x s3cr3t-value y", ["s3cr3t-value"]))


if __name__ == "__main__":
    unittest.main()


class ExampleConfigTests(unittest.TestCase):
    def test_the_committed_example_loads_for_both_environments_once_placeholders_are_filled(self):
        raw = json.loads((Path(__file__).resolve().parents[2] / "config.example.json").read_text())
        for env in raw["environments"].values():
            self.assertTrue(env["url"].endswith(".example.org") or ".example.org" in env["url"])
        dev = raw["environments"]["dev"]["services"]
        for key in ("allowedAccountIds", "region", "stage", "stackPrefix"):
            self.assertIn(key, dev)
        c = load(raw, "dev")
        self.assertEqual((c.env_name, c.env_kind), ("dev", "dev"))
        # prod carries no services block in the example, so the services tier refuses it until one is added.
        with self.assertRaises(ConfigError):
            load(raw, "prod")

    def test_every_example_is_in_the_one_layout_and_the_services_ones_load(self):
        here = Path(__file__).resolve().parents[2]
        names = sorted(p.name for p in here.glob("config*.example.json"))
        self.assertEqual(names, ["config.example.json", "config.minimal.example.json", "config.multi-environment.example.json"])
        for name in names:
            raw = json.loads((here / name).read_text())
            self.assertFalse(set(raw) & {"devUrl", "prodUrl", "expectedUser", "role", "services"}, name)
            for env_name, env in raw["environments"].items():
                self.assertIn(".example.org", env["url"], f"{name}: {env_name}")
        multi = json.loads((here / "config.multi-environment.example.json").read_text())
        self.assertEqual((load(multi, "dev").env_kind, load(multi, "staging").env_kind), ("dev", "staging"))
        self.assertEqual(load(multi, "dev").branch, "dev")  # no deployBranch: defaults to the stage
        self.assertIn("deployBranch", load(multi, "staging").extra)  # the optional key is shown in the example
        with self.assertRaises(ConfigError):  # the production environment has no services block, so the AWS tiers refuse it
            load(multi, "campus-live")
        # the minimal example is for the browser half only: it has no services, so the services half says what is missing
        minimal = json.loads((here / "config.minimal.example.json").read_text())
        with self.assertRaises(ConfigError) as cm:
            load(minimal)
        self.assertIn("services.allowedAccountIds", str(cm.exception))
