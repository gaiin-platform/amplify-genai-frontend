"""External tier: can we resolve and open a TLS connection to services the platform depends on?

Reachability only. No keys are read or sent. A failure is a WARN (a third party, or a laptop network
issue), never a FAIL of our own services.
"""
from __future__ import annotations

import socket
import ssl
from concurrent.futures import ThreadPoolExecutor

from lib.results import Result, WARN, PASS, check

TIMEOUT_S = 6


def reachable(host: str, port: int = 443) -> tuple[bool, str]:
    try:
        with socket.create_connection((host, port), timeout=TIMEOUT_S) as sock:
            with ssl.create_default_context().wrap_socket(sock, server_hostname=host):
                return True, "DNS + TLS ok"
    except Exception as e:  # noqa: BLE001
        return False, type(e).__name__


@check("external.reachability", "external")
def external(ctx):
    hosts = ctx.manifest.get("externalHosts", [])
    with ThreadPoolExecutor(max_workers=8) as pool:
        outcomes = list(pool.map(reachable, hosts))
    out = []
    for host, (good, why) in zip(hosts, outcomes):
        out.append(Result(id=f"external.{host}", status=PASS if good else WARN, detail=why, service="external"))
    return out
