"""AWS preflight: are the credentials valid, and are they for an account on this environment's allowlist?

Exit codes used by every services entry point:
  0 ok   1 checks failed   2 refused (no/invalid credentials, wrong account, bad config)
  3 credentials expired mid-run (partial results)
"""
from __future__ import annotations

from dataclasses import dataclass

from botocore.exceptions import BotoCoreError, ClientError

from .config import Config
from .guard import make_session

EXIT_OK, EXIT_FAILED, EXIT_REFUSED, EXIT_EXPIRED = 0, 1, 2, 3

EXPIRED_CODES = {"ExpiredToken", "ExpiredTokenException", "RequestExpired", "InvalidClientTokenId", "UnrecognizedClientException", "AuthFailure"}


class Refused(RuntimeError):
    """The run must not continue. Message is safe to print."""


@dataclass
class Identity:
    account: str
    arn: str

    @property
    def principal(self) -> str:
        """Role or user name only. The trailing session name (often an email) is dropped."""
        tail = self.arn.split(":", 5)[-1]  # assumed-role/ROLE/SESSION  |  user/NAME
        parts = tail.split("/")
        return "/".join(parts[:2]) if len(parts) >= 2 else tail


def is_expired_error(err: BaseException) -> bool:
    return isinstance(err, ClientError) and err.response.get("Error", {}).get("Code") in EXPIRED_CODES


def check_allowlist(account: str, cfg: Config) -> None:
    if account not in cfg.allowed_account_ids:
        raise Refused(
            f"Refusing to continue: AWS account {account} is not on the allowlist of environment {cfg.env_name!r}. "
            "These credentials look like they belong to a different environment."
        )


def preflight(cfg: Config, session=None) -> tuple[Identity, object]:
    """Returns (identity, session). Raises Refused with a clear message on any problem."""
    session = session or make_session(cfg.region, cfg.profile)
    try:
        ident = session.client("sts").get_caller_identity()
    except ClientError as e:
        if is_expired_error(e):
            raise Refused("AWS credentials are expired or invalid. Paste fresh ones: source scripts/aws-env.sh") from None
        code = e.response.get("Error", {}).get("Code", "error")
        raise Refused(f"AWS rejected the credentials ({code}).") from None
    except BotoCoreError as e:
        name = type(e).__name__
        if name == "NoCredentialsError":
            raise Refused("No AWS credentials found. Run: source scripts/aws-env.sh   (or set AWS_PROFILE)") from None
        raise Refused(f"Could not reach AWS STS ({name}).") from None
    identity = Identity(account=ident["Account"], arn=ident["Arn"])
    check_allowlist(identity.account, cfg)  # BEFORE doing anything else with these credentials
    return identity, session
