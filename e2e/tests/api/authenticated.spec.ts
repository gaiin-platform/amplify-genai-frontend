import { request as playwrightRequest } from '@playwright/test';
import { expect, test } from '../../fixtures/test.ts';
import { resolveEnvironment } from '../../lib/config.ts';
import { callOp, describeCall, type OpCall } from '../../lib/api/requestOp.ts';
import { identityMatches } from '../../lib/auth/session.ts';
import { covers } from '../../lib/coverage/annotate.ts';

/**
 * Authenticated, READ-ONLY checks of the backend services, made the way the browser makes them:
 * through the app's /api/requestOp proxy with the signed-in test account's cookies. This is
 * "Tier 3" of the services half: it finds failures that credential-free probes cannot, such as a
 * service that boots (401 without a token) but crashes once a real user's token reaches it.
 *
 * Every check is a GET (or equivalent read), creates nothing, and is tagged with the backend
 * service that owns the route so a failure points at that service.
 *
 * Run:  npm run test:api
 */

interface Check {
  svc: string;
  /** Features this call proves a read of, "id@depth". */
  features: string[];
  call: OpCall;
  /** Extra assertion on the decoded body, beyond "the call worked and success is not false". */
  verify?: (body: any) => void;
}

const get = (path: string, op = ''): OpCall => ({ method: 'GET', path, op });

/** Backend handlers put the reason under `message` or `error` depending on the service. */
const reasonOf = (body: any): string => String(body?.message ?? body?.error ?? '(no reason given)').slice(0, 200);

const CHECKS: Check[] = [
  {
    svc: 'chat-billing',
    features: ['models.picker@reads'],
    call: get('/available_models'),
    verify: (b) => {
      const models = b?.data?.models;
      expect(Array.isArray(models) && models.length > 0, 'the available-models list is empty').toBe(true);
    },
  },
  { svc: 'admin', features: ['platform.feature-flags@reads'], call: get('/amplifymin', '/feature_flags') },
  { svc: 'admin', features: ['platform.feature-flags@reads'], call: get('/amplifymin', '/user_app_configs') },
  { svc: 'lambda', features: ['platform.state@reads'], call: get('/state/settings', '/get') },
  { svc: 'lambda', features: ['settings.billing-accounts@reads'], call: get('/state/accounts', '/get') },
  { svc: 'artifacts', features: ['library.artifacts@reads'], call: get('/artifacts', '/get_all') },
  { svc: 'data-disclosure', features: ['compliance.data-disclosure@reads'], call: get('/data-disclosure', '/check') },
  { svc: 'data-disclosure', features: ['compliance.data-disclosure@reads'], call: get('/data-disclosure', '/latest') },
  { svc: 'api', features: ['settings.api-keys@reads'], call: get('/apiKeys', '/keys/get') },
  { svc: 'assistants', features: ['assistants.list@reads'], call: get('/assistant', '/list') },
  { svc: 'assistants', features: ['assistants.list@reads'], call: get('/assistant', '/layered/list') },
  { svc: 'object-access', features: ['assistants.groups@reads'], call: get('/groups', '/list') },
  // The app's own call for a regular user (POST with an optional tag filter).
  { svc: 'lambda-ops', features: ['admin.panel@reads'], call: { method: 'POST', path: '/ops', op: '/get', data: {}, reads: true } },
  { svc: 'agent-loop', features: ['workflows.page@reads'], call: get('/vu-agent', '/tools') },
  { svc: 'assistants-api', features: ['connectors.list@reads'], call: get('/integrations', '/list_supported') },
];

test.describe('authenticated backend checks (read-only, via the app proxy)', () => {
  test('the saved session is the expected test account', { tag: ['@api', '@readonly'], annotation: covers('auth.identity@reads') }, async ({ request }) => {
    const res = await request.get('/api/auth/session');
    expect(res.ok()).toBe(true);
    const body = await res.json();
    expect(body.user, 'the app reports no signed-in user').toBeTruthy();
    expect(body.error, 'the app reports a session error').toBeUndefined();
    const { expectedUser } = resolveEnvironment();
    test.skip(!expectedUser, 'no expectedUser configured in ~/.amplify-e2e/config.json');
    expect(identityMatches(body.user, expectedUser!), 'signed in as someone other than the test account').toBe(true);
  });

  test(
    'negative control: the proxy refuses a request that carries no session',
    { tag: ['@api', '@readonly'], annotation: covers('auth.api-requires-session@flow') },
    async ({ baseURL }) => {
      // If this returned 200 the checks below could pass without proving anything about the backend.
      const anon = await playwrightRequest.newContext({ baseURL, storageState: undefined });
      try {
        const r = await callOp(anon, get('/available_models'));
        expect(r.ok).toBe(false);
        expect(r.httpStatus).toBe(401);
      } finally {
        await anon.dispose();
      }
    },
  );

  // Authorization, both directions. /ops/get_all is admin-only: a regular user must be refused, and an
  // admin must be allowed. Exactly one of these two runs, depending on `role` in the local config.
  test(
    'authorization: a regular user is refused the admin-only system ops list',
    { tag: ['@api', '@readonly', '@role-user'], annotation: [{ type: 'svc', description: 'lambda-ops' }, ...covers('auth.admin-boundary@flow')] },
    async ({ request }) => {
      test.skip(resolveEnvironment().role === 'admin', 'account is configured as admin');
      const r = await callOp(request, get('/ops', '/get_all'));
      expect(r.ok, `[service: lambda-ops] GET /ops/get_all: app proxy HTTP ${r.httpStatus}, backend ${r.backendStatus}`).toBe(true);
      expect(r.body?.success, 'a regular user was NOT refused an admin-only route').toBe(false);
      expect(reasonOf(r.body)).toMatch(/admin/i);
    },
  );

  test(
    'admin: the system ops list is readable',
    { tag: ['@api', '@readonly', '@admin'], annotation: [{ type: 'svc', description: 'lambda-ops' }, ...covers('admin.panel@reads')] },
    async ({ request }) => {
      test.skip(resolveEnvironment().role !== 'admin', 'admin-only: account is not configured as admin');
      const r = await callOp(request, get('/ops', '/get_all'));
      expect(r.ok, `[service: lambda-ops] GET /ops/get_all: app proxy HTTP ${r.httpStatus}, backend ${r.backendStatus}`).toBe(true);
      expect(r.body?.success, `admin call refused: ${reasonOf(r.body)}`).toBe(true);
    },
  );

  for (const check of CHECKS) {
    test(
      `${check.svc}: ${describeCall(check.call)}`,
      { tag: ['@api', '@readonly'], annotation: [{ type: 'svc', description: check.svc }, ...covers(...check.features)] },
      async ({ request }) => {
        const where = `[service: ${check.svc}] ${describeCall(check.call)}`;
        const r = await callOp(request, check.call);

        expect(
          r.ok,
          `${where} failed: app proxy HTTP ${r.httpStatus}` +
            (r.backendStatus ? `, backend answered ${r.backendStatus}` : '') +
            (r.message ? ` (${r.message})` : ''),
        ).toBe(true);

        // Backend handlers answer HTTP 200 with { success: false, message } for logical failures.
        if (r.body && typeof r.body === 'object' && 'success' in r.body) {
          expect(r.body.success, `${where} returned success=false: ${reasonOf(r.body)}`).toBe(true);
        }
        check.verify?.(r.body);
      },
    );
  }
});
