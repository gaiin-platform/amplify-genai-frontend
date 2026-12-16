/**
 * Session-file handling for the test account: save, probe, patch, and the reuse decision.
 *
 * A session file is a Playwright storageState (cookies + localStorage). It is a LIVE credential:
 * written mode 600 inside a mode 700 directory, outside the repo, never printed.
 */
import { request, type BrowserContext } from '@playwright/test';
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface StorageState {
  cookies: Array<{ name: string; value: string; domain: string; path: string; expires: number }>;
  origins: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>;
}

export interface SessionIdentity {
  /** Everything the app reports about the user that is safe to display. */
  name?: string;
  email?: string;
  username?: string;
  expires?: string;
}

export const LAST_ACTIVITY_KEY = 'amplify:lastActivity';
/** Reuse a saved session only if its session cookie has at least this long left. */
export const MIN_REMAINING_MS = 30 * 60 * 1000;

export async function saveSession(context: BrowserContext, file: string): Promise<StorageState> {
  // Only a folder created here is locked down: a folder that already existed (E2E_SESSION_DIR pointed somewhere shared)
  // keeps its mode.
  if (mkdirSync(dirname(file), { recursive: true, mode: 0o700 })) chmodSync(dirname(file), 0o700);
  const state = (await context.storageState({ path: file })) as StorageState;
  chmodSync(file, 0o600);
  return state;
}

export function readSession(file: string): StorageState | undefined {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as StorageState;
  } catch {
    return undefined;
  }
}

const isSessionCookie = (name: string) => /next-auth\.session-token/.test(name);

/** Milliseconds until the NextAuth session cookie expires; undefined when absent. Session cookies (-1) count as unknown. */
export function sessionCookieRemainingMs(state: StorageState, now = Date.now()): number | undefined {
  const cookies = state.cookies.filter((c) => isSessionCookie(c.name));
  if (!cookies.length) return undefined;
  const expiries = cookies.map((c) => (c.expires > 0 ? c.expires * 1000 : Number.POSITIVE_INFINITY));
  return Math.min(...expiries) - now;
}

/**
 * The app signs a user out after 1h without activity, judged from this localStorage key. A saved
 * state carries the old timestamp, so refresh it (in memory) before handing the state to a browser.
 */
export function withFreshActivity(state: StorageState, now = Date.now()): StorageState {
  return {
    ...state,
    origins: state.origins.map((o) => {
      const has = o.localStorage.some((e) => e.name === LAST_ACTIVITY_KEY);
      return has
        ? { ...o, localStorage: o.localStorage.map((e) => (e.name === LAST_ACTIVITY_KEY ? { ...e, value: String(now) } : e)) }
        : o;
    }),
  };
}

/** Ask the app who the stored cookies belong to. Returns undefined when the session is not valid. */
export async function probeSession(state: StorageState, appUrl: string): Promise<SessionIdentity | undefined> {
  const ctx = await request.newContext({ baseURL: appUrl, storageState: state as never });
  try {
    const res = await ctx.get('/api/auth/session', { timeout: 20_000 });
    if (!res.ok()) return undefined;
    const body = (await res.json()) as { user?: Record<string, string>; expires?: string; error?: string };
    if (!body?.user || body.error) return undefined;
    return { name: body.user.name, email: body.user.email, username: body.user.username, expires: body.expires };
  } finally {
    await ctx.dispose();
  }
}

/** Does the identity the app reports match what we expect? Matches on email, username or name. */
export function identityMatches(identity: SessionIdentity, expected: string): boolean {
  const want = expected.trim().toLowerCase();
  return [identity.email, identity.username, identity.name].some((v) => v && v.trim().toLowerCase() === want);
}

export type ReuseDecision = { reuse: true } | { reuse: false; reason: string };

/** Pure decision, so it is unit-testable: should we reuse this saved session, or log in again? */
export function decideReuse(args: {
  state: StorageState | undefined;
  identity: SessionIdentity | undefined;
  expectedUser?: string;
  now?: number;
}): ReuseDecision {
  const { state, identity, expectedUser, now } = args;
  if (!state) return { reuse: false, reason: 'no saved session' };
  const remaining = sessionCookieRemainingMs(state, now);
  if (remaining === undefined) return { reuse: false, reason: 'no session cookie in saved file' };
  if (remaining < MIN_REMAINING_MS) return { reuse: false, reason: 'session cookie expires within 30 minutes' };
  if (!identity) return { reuse: false, reason: 'the app no longer accepts the saved session' };
  if (expectedUser && !identityMatches(identity, expectedUser)) {
    return { reuse: false, reason: 'saved session belongs to a different user than expected' };
  }
  return { reuse: true };
}
