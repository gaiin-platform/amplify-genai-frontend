"""Read-only tripwire for every AWS call the services half makes.

Installed on the boto3 session's `before-call` event, so it runs BEFORE any request is signed or
sent. Only the exact (service, operation) pairs the checks use are allowed; everything else raises
ReadOnlyViolation. A name-prefix rule ("Describe*", "Get*", ...) is NOT enough: many reads return
secrets or data (lambda GetFunctionConfiguration returns the functions' environment variables, cognito
DescribeUserPoolClient returns a client secret, logs GetLogEvents returns log lines, ...).

Three layers:
  1. before-call: only the exact pairs in ALLOWED_OPERATIONS may be sent.
  2. after-call: fields known to carry plaintext secrets inside an allowed response (Lambda `Environment`, ECS container
     `environment`) are removed before any check sees them.
  3. generate_presigned_url / generate_presigned_post raise: they sign a URL without making a call, so layer 1 never sees them.

To add a check that needs a new AWS call, add its exact pair here, and say in the comment what the response can contain.
"""
from __future__ import annotations

import boto3

# (botocore service name, operation name). Keep this list as short as the checks allow.
ALLOWED_OPERATIONS: frozenset[tuple[str, str]] = frozenset(
    {
        ("sts", "GetCallerIdentity"),
        ("cloudformation", "DescribeStacks"),  # stack parameters and outputs: names and ids only in this deployment
        ("cloudformation", "ListStackResources"),
        ("cloudformation", "ListChangeSets"),
        ("lambda", "GetFunctionConfiguration"),  # `Environment` is stripped by layer 2
        ("dynamodb", "DescribeTable"),
        ("sqs", "GetQueueAttributes"),
        ("events", "DescribeRule"),
        ("rds", "DescribeDBClusters"),
        ("ecs", "ListServices"),
        ("ecs", "DescribeServices"),
        ("ecs", "ListTasks"),
        ("ecs", "DescribeTasks"),  # container environment in overrides is stripped by layer 2
        ("elbv2", "DescribeTargetGroups"),
        ("elbv2", "DescribeTargetHealth"),
        ("cloudwatch", "GetMetricStatistics"),
        ("cloudwatch", "DescribeAlarms"),
        ("cognito-idp", "DescribeUserPool"),
        ("cognito-idp", "ListUserPoolClients"),  # lists ids and names; DescribeUserPoolClient (client secret) is NOT allowed
        ("logs", "DescribeLogGroups"),
        ("logs", "FilterLogEvents"),  # log lines are data: only diagnose_logs.py reads them, and it redacts before printing
        ("ecr", "DescribeImages"),
    }
)

# Response keys that hold plaintext secrets, per service. Removed (recursively) from every response of that service.
_SECRET_KEYS: dict[str, frozenset[str]] = {
    "lambda": frozenset({"Environment"}),
    "ecs": frozenset({"environment", "secrets", "repositoryCredentials"}),
}


class ReadOnlyViolation(RuntimeError):
    """Raised when code tries to call an AWS operation that is not on the allow-list."""


def is_allowed(service_name: str, operation_name: str) -> bool:
    return (service_name, operation_name) in ALLOWED_OPERATIONS


def strip_secret_fields(service_name: str, value):
    """Remove the keys in _SECRET_KEYS for this service from a parsed response (in place) and return it."""
    keys = _SECRET_KEYS.get(service_name)
    if not keys:
        return value
    if isinstance(value, dict):
        for k in [k for k in value if k in keys]:
            del value[k]
        for v in value.values():
            strip_secret_fields(service_name, v)
    elif isinstance(value, list):
        for v in value:
            strip_secret_fields(service_name, v)
    return value


def _before_call(model, **_kwargs):  # botocore passes `model` (OperationModel), `params`, ...
    service = model.service_model.service_name
    if not is_allowed(service, model.name):
        raise ReadOnlyViolation(f"Blocked AWS operation {service}:{model.name} (read-only run, not on the allow-list)")


def _after_call(model, parsed=None, **_kwargs):
    strip_secret_fields(model.service_model.service_name, parsed)


def _no_presign(*_args, **_kwargs):
    raise ReadOnlyViolation("Presigned URLs are not allowed in a read-only run (they sign a request without calling AWS)")


def _block_presign(class_attributes, **_kwargs):
    class_attributes["generate_presigned_url"] = _no_presign
    class_attributes["generate_presigned_post"] = _no_presign


def make_session(region: str, profile: str | None = None) -> boto3.session.Session:
    """The only way the services half should obtain a boto3 session."""
    session = boto3.session.Session(region_name=region, profile_name=profile)
    session.events.register("before-call", _before_call)
    session.events.register("after-call", _after_call)
    session.events.register("creating-client-class", _block_presign)
    return session
