/**
 * ensureSession(): make sure ~/.amplify-e2e/<environment>-resource.json holds a live, correct session.
 *
 * Reuse the saved session when it is still good, otherwise sign in once with the environment's login adapter (or, when
 * the adapter is "manual", ask a person to sign in). Called at the start of a pipeline run (Playwright globalSetup), so
 * tests always begin signed in as the right user.
 *
 * Reuse requires ALL of: the file exists, the session cookie has >30 min left, the app itself still
 * accepts the cookies, and the user the app reports is the expected test account. On reuse the
 * saved `amplify:lastActivity` timestamp is refreshed, otherwise the app's 1-hour inactivity rule
 * signs a perfectly valid session out as soon as it loads.
 */
import { chmodSync, rmSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { assertEnvUrl, assertIdentityGuard, assertNotPersonalSession, automationSessionFile, maskIdentity, type Environment } from '../config.ts';
import { loadCredentials } from '../credentials.ts';
import { childEnv } from '../childEnv.ts';
import { createRedactor } from '../redact.ts';
import { getAdapter } from './adapters/index.ts';
import { assertNotLockedOut, claimLoginAttempt, clearLockout } from './lockout.ts';
import { signIn } from './login.ts';
import {
  decideReuse,
  identityMatches,
  probeSession,
  readSession,
  saveSession,
  withFreshActivity,
  type SessionIdentity,
} from './session.ts';

export interface EnsureOptions {
  env: Environment;
  /** Defaults to the environment's automation session file. */
  file?: string;
  log?: (line: string) => void;
}

export interface EnsureResult {
  identity: SessionIdentity;
  reused: boolean;
  /** Why we signed in again (absent when reused). */
  reason?: string;
}

export async function ensureSession(opts: EnsureOptions): Promise<EnsureResult> {
  const log = opts.log ?? (() => {});
  const { env } = opts;
  const file = opts.file ?? automationSessionFile(env);
  const appUrl = env.url;
  assertEnvUrl(appUrl, env);
  assertNotPersonalSession(file);
  assertIdentityGuard(env);
  const expectedUser = env.expectedUser;

  const state = readSession(file);
  const identity = state ? await probeSession(state, appUrl).catch(() => undefined) : undefined;
  const decision = decideReuse({ state, identity, expectedUser });

  if (decision.reuse && state && identity) {
    writeFileSync(file, JSON.stringify(withFreshActivity(state)), { mode: 0o600 });
    chmodSync(file, 0o600);
    log(`session: reusing the saved session for the test account on "${env.name}"`);
    return { identity, reused: true };
  }

  const adapter = getAdapter(env.loginAdapter);
  if (!adapter) {
    throw new Error(
      `The saved session for "${env.name}" cannot be used (${decision.reuse ? '' : decision.reason}) and automated sign-in is off ` +
        `(login.adapter is "manual"). Sign in once as the test account: npm run login -- ${env.name} --test-account`,
    );
  }
  assertNotLockedOut(env); // a recent attempt typed the password and failed: do not type it again from a new process
  log(`session: signing in again (${decision.reuse ? '' : decision.reason}) with login adapter "${adapter.name}"`);
  const creds = loadCredentials({ environmentName: env.name });
  const redact = createRedactor([creds.password, creds.username]);
  const browser = await chromium.launch({ headless: process.env.E2E_HEADED !== '1', env: childEnv('browser') });
  try {
    // A plain context: NO tracing/video/screenshots, they would record the typed password.
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    // The marker is taken right before the password is typed (atomically: a second process at the same moment is stopped) and is
    // kept unless the sign-in succeeds.
    await signIn(page, creds, { appUrl, adapter, log: (l) => log(redact(`  ${l}`)), onPasswordSubmitted: () => claimLoginAttempt(env) });
    clearLockout(env);
    await page.waitForTimeout(3000);
    // Check who this is BEFORE keeping anything: a session of the wrong account must not be left on disk.
    const state = await context.storageState();
    const fresh = await probeSession(state as never, appUrl);
    if (!fresh) throw new Error('Signed in, but the app did not accept the saved session on a cookie-only probe.');
    if (expectedUser && !identityMatches(fresh, expectedUser)) {
      rmSync(file, { force: true });
      throw new Error(
        `Signed in as an unexpected user. The app reports ${JSON.stringify(maskIdentity(fresh.email ?? fresh.name))} but ` +
          `expectedUser is ${JSON.stringify(maskIdentity(expectedUser))}. Refusing to continue.`,
      );
    }
    await saveSession(context, file);
    if (!expectedUser) {
      log(`session: no expectedUser configured for "${env.name}", so the identity guard is OFF. Set it in ~/.amplify-e2e/config.json.`);
    }
    return { identity: fresh, reused: false, reason: decision.reuse ? undefined : decision.reason };
  } catch (err) {
    throw err instanceof Error ? new Error(redact(err.message)) : err;
  } finally {
    await browser.close();
  }
}
