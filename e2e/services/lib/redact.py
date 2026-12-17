"""Redaction for anything printed or written by the services half (mirrors e2e/lib/redact.ts).

Backend logs on a non-production environment can run at DEBUG and can contain tokens, keys and people's emails, so everything we
echo from them goes through `redact` first.
"""
from __future__ import annotations

import re

MASK = "[REDACTED]"

_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*"), "[JWT]"),
    (re.compile(r"(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}", re.I), r"\1[REDACTED]"),
    (re.compile(r"(\bcookie[\"']?\s*[:=]\s*[\"']?)[^\r\n\"']+", re.I), r"\1[REDACTED]"),
    (re.compile(r"(set-cookie[\"']?\s*[:=]\s*[\"']?)[^\r\n\"']+", re.I), r"\1[REDACTED]"),
    (re.compile(r"(authorization[\"']?\s*[:=]\s*[\"']?)(?:(?:bearer|basic|digest|token)\s+)?[^\s\"',;]+", re.I), r"\1[REDACTED]"),
    (re.compile(r"((?:x-amz-security-token|x-api-key|x-auth-token|x-csrf-token|proxy-authorization)[\"']?\s*[:=]\s*[\"']?)[^\s\"',;]+", re.I), r"\1[REDACTED]"),
    (re.compile(r"((?:access|refresh|id|session|auth|api)[_-]?(?:token|key)|client[_-]?secret)([\"']?\s*[:=]\s*[\"']?)[A-Za-z0-9._~+/=-]{12,}", re.I), r"\1\2[REDACTED]"),
    (re.compile(r"\bamp-v1-[A-Za-z0-9-]{8,}"), "amp-v1-[REDACTED]"),
    (re.compile(r"\b(AKIA|ASIA)[0-9A-Z]{16}\b"), "[AWS_KEY_ID]"),
    # AWS secret keys / session tokens that appear next to their names in dumps.
    (re.compile(r"(secret_?access_?key|session_?token|SecretAccessKey|SessionToken)([\"']?\s*[:=]\s*[\"']?)[A-Za-z0-9/+=]{16,}", re.I), r"\1\2[REDACTED]"),
    (re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"), "[email]"),
    (re.compile(r"\bpassword[\"']?\s*[:=]\s*[\"']?[^\s\"',;]+", re.I), "password=[REDACTED]"),
]


def redact(text: object, secrets: list[str] | None = None) -> str:
    out = str(text)
    for s in sorted({s for s in (secrets or []) if s}, key=len, reverse=True):
        out = out.replace(s, MASK)
    for pattern, repl in _PATTERNS:
        out = pattern.sub(repl, out)
    return out
