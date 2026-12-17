/**
 * Call the Amplify backend the same way the browser does: through the app's own /api/requestOp
 * proxy, using only the signed-in session cookies.
 *
 * The app's Next server looks the user's access token up from the session and attaches it, so this
 * needs NO token or API key of its own, and it exercises the real path (browser -> app server ->
 * backend). The browser-side "obfuscation" is plain base64 of JSON (see utils/app/data.ts
 * `transformPayload`), reproduced below. Responses come back the same way.
 *
 * When the backend rejects a call the proxy answers HTTP 500 with { error, backendStatus }, which
 * we surface so a failure says exactly which backend operation and what status.
 */
import type { APIRequestContext } from '@playwright/test';
import { getPolicyEnvironment, resolveEnvironment, writesAllowed } from '../config.ts';

export interface OpCall {
  method: 'GET' | 'POST' | 'DELETE' | 'PUT';
  /** e.g. "/state/settings" */
  path: string;
  /** e.g. "/get". Use "" when the whole route is in `path` (e.g. "/available_models"). */
  op?: string;
  data?: unknown;
  queryParams?: Record<string, string>;
  /** Informational (which backend service owns this route). Not sent on deployed environments. */
  service?: string;
  /**
   * The caller's declaration that this POST only READS (the app's proxy carries every call as a POST, so the method says
   * nothing). Needed to send a POST on a read-only environment, and still checked against the route's name (see
   * assertReadOnlyCall), so a typo or a copy-paste cannot turn a write into a "read".
   */
  reads?: boolean;
}

export interface OpResult {
  /** HTTP status of the call to the app's proxy. */
  httpStatus: number;
  /** True when the proxy returned 200 and a decodable body. */
  ok: boolean;
  /** Status the BACKEND answered with, when the proxy reports one. */
  backendStatus?: number;
  /** Proxy/backend error text, when given. */
  message?: string;
  /** Decoded backend response, when ok. */
  body?: any;
}

export const encodePayload = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64');
export const decodePayload = (encoded: string): any => JSON.parse(Buffer.from(encoded, 'base64').toString());

/** Describe a call the way the backend sees it, for failure messages. */
export const describeCall = (c: OpCall): string => `${c.method} ${c.path}${c.op ?? ''}`;

/**
 * Words a read-only route's last segment starts with (`/get`, `/list_all`, `/mtd-cost` ...). A segment that does not start with
 * one of these is never sent on a read-only environment, whatever the caller declared. Add a word here only for a verb that
 * cannot change anything.
 */
export const READ_VERBS = ['get', 'list', 'read', 'search', 'query', 'find', 'describe', 'view', 'fetch', 'check', 'status', 'count', 'usage', 'cost', 'mtd'] as const;
const READ_SEGMENT = new RegExp(`^(?:${READ_VERBS.join('|')})(?:[-_.].*)?$`, 'i');

/**
 * Words that make a route a write even when it starts with a read verb (`get_and_delete`, `list-and-remove`, `get_or_create`,
 * `usage-reset`). The last segment is split on `-`, `_`, `.` and capital letters and none of its words may be one of these.
 * A route that is refused here by mistake costs one skipped read on production; a write let through costs data, so when in doubt add the word.
 */
export const WRITE_WORDS: ReadonlySet<string> = new Set([
  'delete', 'remove', 'create', 'update', 'set', 'add', 'save', 'put', 'post', 'replace', 'reset', 'revoke', 'share', 'send', 'run', 'start', 'stop',
  'execute', 'invoke', 'register', 'upload', 'write', 'clear', 'cancel', 'publish', 'import', 'approve', 'grant', 'rename', 'move', 'copy', 'sync',
  'activate', 'deactivate', 'enable', 'disable', 'apply', 'submit', 'purge', 'drop', 'insert', 'edit', 'modify', 'change', 'assign', 'attach',
  'detach', 'trigger', 'generate', 'build', 'restore', 'rollback', 'merge', 'invite', 'subscribe', 'unsubscribe', 'mark', 'patch', 'truncate',
]);

/** Is this last route segment a read? It starts with a read verb and holds no write word. */
export function isReadRoute(segment: string): boolean {
  if (!READ_SEGMENT.test(segment)) return false;
  const words = segment.split(/[-_.]|(?<=[a-z0-9])(?=[A-Z])/).map((w) => w.toLowerCase());
  return !words.some((w) => WRITE_WORDS.has(w));
}

/**
 * On an environment that is read-only (production without the override) callOp sends a GET, or a POST that BOTH declares
 * `reads: true` AND has a read-looking route name. Two independent signals have to agree; a test tag is only a promise, this
 * is the check. Everything else is refused before anything goes on the wire.
 */
export function assertReadOnlyCall(call: OpCall): void {
  if (call.method === 'GET') return;
  const last = `${call.path}${call.op ?? ''}`.split('/').filter(Boolean).pop() ?? '';
  if (call.method === 'POST' && call.reads === true && isReadRoute(last)) return;
  throw new Error(
    `Refusing ${describeCall(call)} on a read-only environment: only GET, or a POST that sets reads: true and whose route ends in a read verb ` +
      `(${READ_VERBS.join(', ')}) with no write word in it (delete, create, set, reset ...), may be sent.`,
  );
}

/**
 * Is this process pointed at an environment that may not be written to? Follows the fixture guard's decision for the running test
 * (which looks at the URL the test opens) and otherwise the selected environment. Fails closed if the environment cannot be resolved.
 */
export function readOnlyEnvironment(): boolean {
  try {
    return !writesAllowed(getPolicyEnvironment() ?? resolveEnvironment());
  } catch {
    return true;
  }
}

export async function callOp(request: Pick<APIRequestContext, 'post'>, call: OpCall, opts: { readOnly?: boolean } = {}): Promise<OpResult> {
  if (opts.readOnly ?? readOnlyEnvironment()) assertReadOnlyCall(call);
  const encodedQuery = call.queryParams
    ? Object.fromEntries(Object.entries(call.queryParams).map(([k, v]) => [k, encodePayload(v)]))
    : undefined;

  const res = await request.post('/api/requestOp', {
    data: {
      data: {
        method: call.method,
        path: call.path,
        op: call.op ?? '',
        service: call.service,
        ...(call.data !== undefined ? { data: encodePayload(call.data) } : {}),
        ...(encodedQuery ? { queryParams: encodedQuery } : {}),
      },
    },
    timeout: 60_000,
    failOnStatusCode: false,
  });

  const httpStatus = res.status();
  let json: any;
  try {
    json = await res.json();
  } catch {
    return { httpStatus, ok: false, message: 'non-JSON response from the app server' };
  }

  if (httpStatus !== 200) {
    return {
      httpStatus,
      ok: false,
      backendStatus: typeof json?.backendStatus === 'number' ? json.backendStatus : undefined,
      message: typeof json?.message === 'string' ? json.message : typeof json?.error === 'string' ? json.error : undefined,
    };
  }
  try {
    return { httpStatus, ok: true, body: decodePayload(json.data) };
  } catch {
    return { httpStatus, ok: false, message: 'response body could not be decoded' };
  }
}
