"""Edge tier: credential-free probes of the deployed site and every API route.

Authentication is enforced inside each Lambda, so an UNAUTHENTICATED request tells us a lot:
  401 + JSON error        route deployed, Lambda booted, auth code ran            -> PASS
  403 "Missing Authentication Token"   API Gateway has no such route/method      -> FAIL (not deployed)
  404                      route missing                                          -> FAIL
  2xx                      answered a request that carried no credentials        -> FAIL (unexpected)
  5xx / timeout / refused  broken or unreachable                                  -> FAIL
It cannot tell whether a service works for a signed-in user. That is the authenticated tier's job.

Nothing is sent but an empty JSON body, and never a token. NOTE: that includes POST/PUT/PATCH/DELETE to routes that
would change data if one of them wrongly accepted an unauthenticated call (that is exactly what this tier looks for), so
on a production environment those routes are not probed unless the named override is set.
"""
from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor

from lib.results import PASS, FAIL, WARN, Result, check, fail, ok, skip, warn

TIMEOUT_S = 20
USER_AGENT = "amplify-e2e-edge-probe"


UNAUTHORIZED_IN_BODY = re.compile(r"unauthori[sz]ed|no access token", re.I)


def classify(status: int | None, body: str, expect: tuple[int, ...] = ()) -> tuple[str, str]:
    """(PASS|FAIL|WARN, reason) for an unauthenticated probe. status None = no HTTP answer.

    `expect` lists statuses that are correct for a specific route (e.g. a pre-auth OAuth callback
    that answers 400 when called without a code).
    """
    if status is None:
        return FAIL, f"no response ({body})"
    if status in expect:
        return PASS, f"{status}, expected for this route"
    if status == 401:
        return PASS, "401 unauthenticated, as expected"
    if status == 403:
        if "Missing Authentication Token" in body:
            return FAIL, "403 Missing Authentication Token: API Gateway has no such route/method (not deployed?)"
        return WARN, "403 forbidden (WAF or authorizer?), expected 401"
    if status == 404:
        return FAIL, "404: route not found"
    if 200 <= status < 300:
        # A streaming endpoint has already sent "200" before it can reject the caller, so the refusal
        # arrives in the body. Accept that, and nothing else, as a refusal.
        if UNAUTHORIZED_IN_BODY.search(body):
            return PASS, f"{status} with Unauthorized in the stream body (streaming endpoint)"
        return FAIL, f"{status}: answered a request that carried no credentials"
    if status == 429:
        return WARN, "429: throttled"
    if status == 400:
        return WARN, "400: rejected the empty body before authenticating"
    if status >= 500:
        return FAIL, f"{status}: server error"
    return WARN, f"unexpected status {status}"


def probe(method: str, url: str) -> tuple[int | None, str]:
    data = b"{}" if method in ("POST", "PUT", "PATCH", "DELETE") else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json", "User-Agent": USER_AGENT})
    def body_of(resp) -> str:
        # The STATUS is what the caller needs. A body that is cut off or reset mid-read (a gateway dropping the
        # connection after sending the headers) must not throw the status away, or one flaky route loses every result.
        try:
            return resp.read(2000).decode("utf-8", "replace")
        except Exception:  # noqa: BLE001
            return ""

    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as r:
            return r.status, body_of(r)
    except urllib.error.HTTPError as e:
        try:
            return e.code, body_of(e)
        finally:
            e.close()
    except Exception as e:  # noqa: BLE001  (DNS failure, refused, timeout, TLS)
        return None, type(e).__name__


SAFE_METHODS = ("GET", "HEAD", "OPTIONS")


def method_allowed(cfg, method: str, environ=None) -> bool:
    """May this probe be sent? Production is read-only: only GET/HEAD/OPTIONS, unless the named override is set
    (E2E_ALLOW_PROD_WRITES=<this environment's name>, the same rule as the browser half)."""
    environ = os.environ if environ is None else environ
    if method in SAFE_METHODS or not cfg.is_prod:
        return True
    return environ.get("E2E_ALLOW_PROD_WRITES") == cfg.env_name


def concrete_path(path: str) -> str:
    """Fill API Gateway path templates ({proxy+}, {id}) with a harmless value."""
    return re.sub(r"\{[^}]+\}", "probe", path)


@check("edge.frontend", "edge", critical=True)
def frontend(ctx):
    if not ctx.cfg.frontend_url:
        return skip("edge.frontend", "frontendUrl is not configured")
    out = []
    status, body = probe("GET", ctx.cfg.frontend_url + "/")
    out.append(
        ok("edge.frontend.home", f"GET / -> {status}", service="frontend", critical=True)
        if status in (200, 301, 302)
        else fail("edge.frontend.home", f"GET / -> {status if status else body}", service="frontend", critical=True)
    )
    status, body = probe("GET", ctx.cfg.frontend_url + "/api/auth/session")
    anon_ok = status == 200 and body.strip() in ("{}", "null", "")
    out.append(
        ok("edge.frontend.session", "GET /api/auth/session -> 200, no session for an anonymous caller", service="frontend", critical=True)
        if anon_ok
        else fail("edge.frontend.session", f"GET /api/auth/session -> {status if status else body} (expected an empty anonymous session)", service="frontend", critical=True)
    )
    return out


@check("edge.api", "edge")
def api_routes(ctx):
    if not ctx.cfg.api_base:
        return skip("edge.api", "services.apiBase is not configured")
    all_routes = ctx.manifest.get("routes", [])
    routes = [r for r in all_routes if method_allowed(ctx.cfg, r["method"])]
    held_back = len(all_routes) - len(routes)
    base = ctx.cfg.api_base
    if not routes:
        return skip("edge.api.mutating-probes", f"no route could be probed: {held_back} route(s) use POST/PUT/PATCH/DELETE and this environment is production (read-only unless E2E_ALLOW_PROD_WRITES={ctx.cfg.env_name})", service="api-gateway")

    def run(r):
        url = base + concrete_path(r["path"])
        status, body = probe(r["method"], url)
        verdict, why = classify(status, body, tuple(r.get('expect', ())))
        return r, verdict, why

    with ThreadPoolExecutor(max_workers=8) as pool:
        probed = list(pool.map(run, routes))

    by_service: dict[str, list] = defaultdict(list)
    for r, verdict, why in probed:
        by_service[r["service"]].append((r, verdict, why))

    out = []
    if held_back:
        out.append(skip("edge.api.mutating-probes", f"{held_back} route(s) with POST/PUT/PATCH/DELETE were not probed: this environment is production, which is read-only unless E2E_ALLOW_PROD_WRITES={ctx.cfg.env_name} is set. Only GET routes were probed.", service="api-gateway"))
    # The one critical signal: did the API domain answer at all? (No answer anywhere = DNS/TLS/gateway down.)
    answered = sum(1 for _, _, why in probed if not why.startswith("no response"))
    out.append(
        ok("edge.api.domain", f"the API answered {answered}/{len(probed)} probes", service="api-gateway", critical=True)
        if answered
        else fail("edge.api.domain", "the API domain did not answer any probe (DNS, TLS or gateway down?)", service="api-gateway", critical=True)
    )
    for svc in sorted(by_service):
        items = by_service[svc]
        bad = [(r, v, w) for r, v, w in items if v != PASS]
        worst = FAIL if any(v == FAIL for _, v, _ in bad) else WARN if bad else PASS
        if not bad:
            detail = f"{len(items)}/{len(items)} routes answered 401 unauthenticated"
        else:
            shown = "; ".join(f"{r['method']} {r['path']}: {w}" for r, _, w in bad[:4])
            more = f" (+{len(bad) - 4} more)" if len(bad) > 4 else ""
            detail = f"{len(items) - len(bad)}/{len(items)} ok. {shown}{more}"
        out.append(Result(id=f"edge.api.{svc}", status=worst, detail=detail, service=svc, critical=False))
    return out
