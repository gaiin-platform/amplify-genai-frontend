#!/usr/bin/env python3
"""Scrub run artifacts of credentials, then prove none are left.

    python3 services/tools/artifacts.py scrub DIR        # mask credentials in every text file and inside every .zip (traces)
    python3 services/tools/artifacts.py leak-check DIR   # exit 1 if a real secret is still anywhere under DIR

The REAL secret values (session cookie values, the password, AWS secret values) are passed as a JSON list on
stdin, never on the command line or in the environment, e.g. {"secrets": ["...", "..."]}. They are only ever
compared against file contents. Output names files and counts and NEVER prints a secret or what surrounded it.

What this cannot do: read pixels. Screenshots show the page as the account sees it (no cookies or headers
appear on screen); they are left as they are and are the one artifact kind this does not inspect.
"""
from __future__ import annotations

import base64
import json
import re
import shutil
import sys
import tempfile
import urllib.parse
import zipfile
from pathlib import Path

MASK = "[REDACTED]"
MIN_SECRET_LEN = 8  # shorter values (e.g. a cookie that is just "new") would mask ordinary words
TEXT_SUFFIXES = {".json", ".md", ".txt", ".log", ".html", ".htm", ".network", ".trace", ".har", ".yml", ".yaml", ".jsonl", ".js", ".css", ".csv", ".xml", ".stacks", ".stack"}

_GENERIC: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*"), "[JWT]"),
    (re.compile(r"(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}", re.I), r"\1" + MASK),
    # A whole Cookie / Set-Cookie value, in header form, JSON form ("name":"cookie","value":...) is handled below.
    (re.compile(r"(\b(?:set-)?cookie[\"']?\s*[:=]\s*[\"']?)[^\r\n\"']+", re.I), r"\1" + MASK),
    (re.compile(r"(authorization[\"']?\s*[:=]\s*[\"']?)(?:(?:bearer|basic|digest|token)\s+)?[^\s\"',;]+", re.I), r"\1" + MASK),
    (re.compile(r"((?:x-amz-security-token|x-api-key|x-auth-token|x-csrf-token|proxy-authorization)[\"']?\s*[:=]\s*[\"']?)[^\s\"',;]+", re.I), r"\1" + MASK),
    (re.compile(r"((?:access|refresh|id|session|auth|api)[_-]?(?:token|key)|client[_-]?secret)([\"']?\s*[:=]\s*[\"']?)[A-Za-z0-9._~+/=-]{12,}", re.I), r"\1\2" + MASK),
    (re.compile(r"((?:__Secure-|__Host-)?next-auth\.[A-Za-z0-9._-]*=)[^;\s\"']+", re.I), r"\1" + MASK),
    (re.compile(r"\bamp-v1-[A-Za-z0-9-]{8,}"), "amp-v1-" + MASK),
    (re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"), "[AWS_KEY_ID]"),
    # AWS secret keys / session tokens next to their names (env dumps, JSON, ini).
    (re.compile(r"(secret_?access_?key|session_?token|SecretAccessKey|SessionToken)([\"']?\s*[:=]\s*[\"']?)[A-Za-z0-9/+=]{16,}", re.I), r"\1\2" + MASK),
    (re.compile(r"(\bpassword[\"']?\s*[:=]\s*[\"']?)[^\s\"',;]+", re.I), r"\1" + MASK),
]
# {"name":"cookie","value":"..."} style entries used in traces and storage state dumps.
_JSON_HEADER = re.compile(r'("name"\s*:\s*"(?:cookie|set-cookie|authorization)"\s*,\s*"value"\s*:\s*")[^"]*(")', re.I)
_JSON_COOKIE_OBJ = re.compile(r'("name"\s*:\s*"[^"]*(?:session-token|csrf-token)[^"]*"\s*,\s*"value"\s*:\s*")[^"]*(")', re.I)


# Shapes that are secrets whatever their value, searched for by leak_check() in addition to the known values. A
# NARROWER set than what scrub() masks, on purpose: a finding fails the run, so a false alarm must be rare.
_LEAK_SHAPES: list[tuple[str, re.Pattern[bytes]]] = [
    ("JWT", re.compile(rb"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}")),
    ("AWS access key id", re.compile(rb"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")),
    ("bearer authorization header", re.compile(rb"authorization[\"']?\s*[:=]\s*[\"']?bearer\s+[A-Za-z0-9._~+/=-]{20,}", re.I)),
    ("session cookie value", re.compile(rb"next-auth\.session-token[A-Za-z0-9._-]*=[A-Za-z0-9._%~+/=-]{16,}", re.I)),
    ("AWS secret next to its name", re.compile(rb"(?:secret_?access_?key|session_?token)[\"']?\s*[:=]\s*[\"']?[A-Za-z0-9/+=]{24,}", re.I)),
    ("basic authorization header", re.compile(rb"authorization[\"']?\s*[:=]\s*[\"']?basic\s+[A-Za-z0-9+/=]{16,}", re.I)),
    ("AWS security-token header", re.compile(rb"x-amz-security-token[\"']?\s*[:=]\s*[\"']?[A-Za-z0-9/+=]{40,}", re.I)),
    ("API key header", re.compile(rb"x-api-key[\"']?\s*[:=]\s*[\"']?[A-Za-z0-9._-]{20,}", re.I)),
    ("token field", re.compile(rb"[\"'](?:access|refresh|id)_token[\"']\s*:\s*[\"'][A-Za-z0-9._~+/=-]{24,}[\"']", re.I)),
]


def shapes_in(data: bytes) -> list[str]:
    """Names of the secret shapes found in `data` (never the matched text)."""
    return [name for name, rx in _LEAK_SHAPES if rx.search(data)]


def variants(secret: str) -> list[str]:
    raw = secret.encode()
    out = {
        secret,
        urllib.parse.quote(secret, safe=""),
        urllib.parse.quote(urllib.parse.quote(secret, safe=""), safe=""),
        json.dumps(secret)[1:-1],
        base64.b64encode(raw).decode(),
        base64.urlsafe_b64encode(raw).decode(),
        raw.hex(),
    }
    return sorted((v for v in out if v), key=len, reverse=True)


def usable(secrets: list[str]) -> list[str]:
    return sorted({s for s in secrets if isinstance(s, str) and len(s) >= MIN_SECRET_LEN}, key=len, reverse=True)


def scrub_text(text: str, secrets: list[str]) -> str:
    out = text
    for s in usable(secrets):
        for v in variants(s):
            out = out.replace(v, MASK)
    out = _JSON_HEADER.sub(lambda m: m.group(1) + MASK + m.group(2), out)
    out = _JSON_COOKIE_OBJ.sub(lambda m: m.group(1) + MASK + m.group(2), out)
    for pattern, repl in _GENERIC:
        out = pattern.sub(repl, out)
    return out


def _is_text(path: Path) -> bool:
    return path.suffix.lower() in TEXT_SUFFIXES


def _decode(data: bytes) -> str | None:
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return None


def scrub_zip(path: Path, secrets: list[str]) -> int:
    """Rewrite a zip (a Playwright trace) with every text member scrubbed. Returns how many members changed."""
    changed = 0
    with tempfile.NamedTemporaryFile(delete=False, suffix=".zip", dir=path.parent) as tmp:
        tmp_path = Path(tmp.name)
    try:
        with zipfile.ZipFile(path) as zin, zipfile.ZipFile(tmp_path, "w", zipfile.ZIP_DEFLATED) as zout:
            for item in zin.infolist():
                data = zin.read(item.filename)
                text = _decode(data) if not item.is_dir() else None
                if text is not None:
                    cleaned = scrub_text(text, secrets)
                    if cleaned != text:
                        changed += 1
                        data = cleaned.encode("utf-8")
                zout.writestr(item, data)
        shutil.move(str(tmp_path), path)
    finally:
        tmp_path.unlink(missing_ok=True)
    return changed


def scrub_tree(root: Path, secrets: list[str]) -> dict[str, int]:
    counts = {"files": 0, "changed": 0, "zips": 0}
    for f in sorted(p for p in root.rglob("*") if p.is_file()):
        if f.suffix.lower() == ".zip":
            counts["zips"] += 1
            counts["changed"] += scrub_zip(f, secrets)
        elif _is_text(f):
            counts["files"] += 1
            text = _decode(f.read_bytes())
            if text is None:
                continue
            cleaned = scrub_text(text, secrets)
            if cleaned != text:
                f.write_text(cleaned, encoding="utf-8")
                counts["changed"] += 1
    return counts


def _contains(data: bytes, secrets: list[str]) -> bool:
    for s in usable(secrets):
        for v in variants(s):
            if v.encode("utf-8") in data:
                return True
        if s.encode("utf-16-le") in data:  # a UTF-16 file or member holds the secret with a NUL after every character
            return True
    return False


def _why(data: bytes, secrets: list[str]) -> str | None:
    """None when clean; else a short reason that never contains the secret."""
    if _contains(data, secrets):
        return ""
    shapes = shapes_in(data)
    return f" (pattern: {', '.join(shapes)})" if shapes else None


def leak_check(root: Path, secrets: list[str]) -> list[str]:
    """Paths (relative to root, with zip member where relevant) that still hold a real secret. Never the value.

    Two kinds of finding: one of the KNOWN secret values (cookie values, the password, AWS secrets; plain, URL-encoded,
    JSON-escaped or base64), or text that has the SHAPE of a secret (a JWT, an AWS key id, a bearer header, a session
    cookie, an AWS secret next to its name), which catches a secret nobody told us about.
    """
    hits: list[str] = []
    for f in sorted(p for p in root.rglob("*") if p.is_file()):
        rel = str(f.relative_to(root))
        if f.suffix.lower() == ".zip":
            try:
                with zipfile.ZipFile(f) as z:
                    for item in z.infolist():
                        if item.is_dir():
                            continue
                        why = _why(z.read(item.filename), secrets)
                        if why is not None:
                            hits.append(f"{rel}!{item.filename}{why}")
            except zipfile.BadZipFile:
                hits.append(f"{rel} (unreadable zip: cannot prove it is clean)")
        else:
            why = _why(f.read_bytes(), secrets)
            if why is not None:
                hits.append(f"{rel}{why}")
    return hits


def main(argv: list[str]) -> int:
    if len(argv) != 3 or argv[1] not in ("scrub", "leak-check"):
        print(__doc__, file=sys.stderr)
        return 2
    root = Path(argv[2])
    if not root.is_dir():
        print(f"not a directory: {root}", file=sys.stderr)
        return 2
    try:
        secrets = list(json.loads(sys.stdin.read() or "{}").get("secrets", []))
    except (ValueError, AttributeError):
        print("stdin must be JSON like {\"secrets\": [...]}", file=sys.stderr)
        return 2
    if argv[1] == "scrub":
        c = scrub_tree(root, secrets)
        print(f"scrubbed: {c['files']} text file(s) and {c['zips']} zip(s) inspected, {c['changed']} changed")
        return 0
    hits = leak_check(root, secrets)
    if hits:
        print(f"LEAK: {len(hits)} artifact(s) still contain a real secret:")
        for h in hits:
            print(f"  {h}")
        return 1
    print(f"leak check: clean ({len(usable(secrets))} secret value(s) searched for, in plain, URL-encoded, JSON-escaped and base64 form; plus {len(_LEAK_SHAPES)} secret shapes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
