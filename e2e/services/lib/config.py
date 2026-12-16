"""Local (non-secret) configuration for the services half, one environment at a time.

Read from ~/.amplify-e2e/config.json (override the folder with E2E_SESSION_DIR). Nothing deployment-specific is
committed or defaulted in code: see e2e/config.example.json for the shape. The environment is chosen the same way as
for the browser half: E2E_ENV=<name>, else "defaultEnvironment", else the only environment configured.

There is one layout: everything about a deployment lives under environments.<name>. A file that still has the retired
top-level keys (devUrl, prodUrl, expectedUser, role, services) is refused with a message that says how to move them.
"""
from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from pathlib import Path

REQUIRED = ("allowedAccountIds", "region", "stage", "stackPrefix")
KINDS = ("local", "dev", "staging", "prod")
# Top-level keys of the layout that predates `environments`. Not read any more; their presence is an error.
RETIRED_TOP_LEVEL_KEYS = ("devUrl", "prodUrl", "expectedUser", "role", "services")


def refuse_retired_keys(raw: dict, where) -> None:
    """Raise ConfigError (key names only, never values) if the file still uses the retired top-level layout."""
    found = [k for k in RETIRED_TOP_LEVEL_KEYS if k in raw]
    if found:
        raise ConfigError(
            f"{where}: the top-level key(s) {', '.join(repr(k) for k in found)} are no longer read. Describe each deployment under "
            "\"environments\" instead: {\"environments\": {\"<name>\": {\"url\", \"kind\", \"expectedUser\", \"role\", \"services\"}}} "
            "(see e2e/config.example.json)."
        )


class ConfigError(RuntimeError):
    pass


@dataclass
class Config:
    allowed_account_ids: list[str]
    region: str
    stage: str
    stack_prefix: str
    env_name: str = "default"
    env_kind: str = "dev"
    profile: str | None = None
    api_base: str | None = None  # the backend's custom API domain
    frontend_url: str | None = None
    user_pool_id: str | None = None
    app_client_id: str | None = None
    # The frontend's ECS cluster and ALB target group. Optional: the checks that need them are skipped when unset.
    ecs_cluster: str | None = None
    target_group: str | None = None
    # The git branch the drift tier compares against. Defaults to the stage name.
    deploy_branch: str | None = None
    extra: dict = field(default_factory=dict)

    def log_group_prefix(self) -> str:
        return f"/aws/lambda/{self.stack_prefix}-"

    @property
    def branch(self) -> str:
        return self.deploy_branch or self.stage

    @property
    def is_prod(self) -> bool:
        return self.env_kind == "prod"


def config_path() -> Path:
    base = os.environ.get("E2E_SESSION_DIR") or str(Path.home() / ".amplify-e2e")
    return Path(base) / "config.json"


def _environments(raw: dict, p: Path) -> tuple[dict[str, dict], str | None]:
    """name -> {url, kind, services}, plus the default name."""
    refuse_retired_keys(raw, p)
    envs: dict[str, dict] = {}
    default = raw.get("defaultEnvironment")
    if default is not None and not isinstance(default, str):
        raise ConfigError(f"{p}: \"defaultEnvironment\" must be a name.")
    listed = raw.get("environments") or {}
    if not isinstance(listed, dict):
        raise ConfigError(f"{p}: \"environments\" must be an object of name -> settings.")
    for name, e in listed.items():
        if not isinstance(e, dict):
            raise ConfigError(f"{p}: environment {name!r} must be an object.")
        kind = e.get("kind") or (name if name in KINDS else None)
        if kind not in KINDS:
            raise ConfigError(f"{p}: environment {name!r} needs a \"kind\" of {', '.join(KINDS)}.")
        url = e.get("url")
        if url is not None and not isinstance(url, str):
            raise ConfigError(f"{p}: environment {name!r}: \"url\" must be a text.")
        svc = e.get("services") or {}
        if not isinstance(svc, dict):
            raise ConfigError(f"{p}: environment {name!r}: \"services\" must be an object.")
        envs[name] = {"url": (url or "").rstrip("/") or None, "kind": kind, "services": svc}
    return envs, default


def load_config(path: Path | None = None, env_name: str | None = None) -> Config:
    p = path or config_path()
    if not p.exists():
        raise ConfigError(f"No config at {p}. Copy e2e/config.example.json there and edit it.")
    try:
        raw = json.loads(p.read_text())
    except ValueError:
        raise ConfigError(f"{p} is not valid JSON.") from None
    if not isinstance(raw, dict):
        raise ConfigError(f"{p} must contain a JSON object.")
    envs, default = _environments(raw, p)
    if not envs:
        raise ConfigError(f"{p}: no environments are defined (see e2e/config.example.json).")
    name = env_name or os.environ.get("E2E_ENV") or default or (next(iter(envs)) if len(envs) == 1 else None)
    if not name:
        raise ConfigError(f"{p}: several environments are configured ({', '.join(envs)}); set E2E_ENV=<name>.")
    if name not in envs:
        raise ConfigError(f"{p}: unknown environment {name!r}. Configured: {', '.join(envs)}.")
    env = envs[name]
    s = env["services"]
    missing = [k for k in REQUIRED if not s.get(k)]
    if missing:
        # Names only, never values.
        raise ConfigError(f"{p}: environment {name!r} is missing services.{', services.'.join(missing)}. "
                          "allowedAccountIds is the allowlist the AWS calls are refused without.")
    listed_ids = s["allowedAccountIds"]
    if not isinstance(listed_ids, list) or not all(isinstance(i, (str, int)) and not isinstance(i, bool) for i in listed_ids):
        raise ConfigError(f"{p}: environment {name!r}: services.allowedAccountIds must be a list of account ids.")
    ids = [str(i) for i in listed_ids]
    fe = s.get("frontend") or {}
    return Config(
        allowed_account_ids=ids,
        region=s["region"],
        stage=s["stage"],
        stack_prefix=s["stackPrefix"],
        env_name=name,
        env_kind=env["kind"],
        profile=os.environ.get("AWS_PROFILE") or s.get("profile"),
        api_base=(s.get("apiBase") or "").rstrip("/") or None,
        frontend_url=env["url"],
        user_pool_id=s.get("userPoolId"),
        app_client_id=s.get("appClientId"),
        ecs_cluster=fe.get("cluster"),
        target_group=fe.get("targetGroup"),
        deploy_branch=s.get("deployBranch"),
        extra=s,
    )
