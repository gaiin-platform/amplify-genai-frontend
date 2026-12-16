#!/usr/bin/env node
/**
 * Automated, non-interactive sign-in as the test account of ONE environment (E2E_ENV, or the default environment).
 * Writes the same kind of session file as `npm run login`, but to ~/.amplify-e2e/<environment>-resource.json
 * (never your personal <environment>.json).
 *
 *   npm run login:resource             headless
 *   E2E_HEADED=1 npm run login:resource    watch it happen
 *
 * Credentials come from the store configured by E2E_CRED_SOURCE (default: macOS Keychain; see
 * scripts/store-credentials.sh; elsewhere use E2E_CRED_SOURCE=env). They stay in memory. This script runs in plain
 * Chromium with NO tracing, video or screenshots, because those would record the typed password.
 *
 * The page-by-page part is the environment's login adapter (lib/auth/adapters). If there is none for your identity
 * provider, sign in by hand instead: npm run login -- <environment> --test-account
 */
import { chromium } from '@playwright/test';
import { rmSync } from 'node:fs';
import { assertEnvUrl, assertIdentityGuard, automationSessionFile, maskIdentity, printBannerOnce, resolveEnvironment } from '../lib/config.ts';
import { assertNotLockedOut, claimLoginAttempt, clearLockout } from '../lib/auth/lockout.ts';
import { CredentialError, loadCredentials } from '../lib/credentials.ts';
import { getAdapter } from '../lib/auth/adapters/index.ts';
import { LoginError, signIn } from '../lib/auth/login.ts';
import { identityMatches, probeSession, saveSession, sessionCookieRemainingMs } from '../lib/auth/session.ts';
import { childEnv } from '../lib/childEnv.ts';
import { createRedactor } from '../lib/redact.ts';

let env;
try { env = resolveEnvironment(); assertIdentityGuard(env); } catch (e) { console.error(`FAILED: ${e.message}`); process.exit(1); }
printBannerOnce(env);
if (env.kind === 'local') { console.error('FAILED: "local" has no test account; configure an environment first (see config.example.json).'); process.exit(1); }
assertEnvUrl(env.url, env);
const file = automationSessionFile(env);
const adapter = getAdapter(env.loginAdapter);
if (!adapter) { console.error(`FAILED: environment "${env.name}" has login.adapter "manual". Sign in by hand: npm run login -- ${env.name} --test-account`); process.exit(1); }

try { assertNotLockedOut(env); } catch (e) { console.error(`FAILED: ${e.message}`); process.exit(1); }
let creds;
try {
  creds = loadCredentials({ environmentName: env.name });
} catch (err) {
  console.error(err instanceof CredentialError ? `FAILED: ${err.message}` : 'FAILED: could not read credentials');
  process.exit(1);
}
const redact = createRedactor([creds.password, creds.username]);
const say = (line) => console.log(redact(line));

const browser = await chromium.launch({ headless: process.env.E2E_HEADED !== '1', env: childEnv('browser') });
let exitCode = 0;
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage(); // no tracing started on this context, by design
  say(`Signing in to ${new URL(env.url).host} with login adapter "${adapter.name}" ...`);
  // The marker is taken right before the password is typed (atomically) and is kept unless the sign-in succeeds.
  await signIn(page, creds, { appUrl: env.url, adapter, log: (l) => say(`  ${l}`), onPasswordSubmitted: () => claimLoginAttempt(env) });
  clearLockout(env);

  // The app shell is up. Give the session cookie a moment to be issued/settled before saving.
  await page.waitForTimeout(3000);
  const state = await saveSession(context, file);

  // What did this account land on? Names and flags only, no content.
  const shell = await page.evaluate(() => ({
    path: location.pathname,
    newUiShell: !!document.querySelector('[data-new-ui-shell="true"]'),
    newUi: !!document.querySelector('[data-new-ui="true"]'),
    accountMenu: !!document.querySelector('button[aria-controls="account-menu"]'),
    loadingStatus: [...document.querySelectorAll('[role="status"]')].map((e) => (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 60))
  }));
  say(`shell: ${JSON.stringify(shell)}`);

  const identity = await probeSession(state, env.url);
  const remaining = sessionCookieRemainingMs(state);
  say(`Saved session -> ${file} (mode 600)`);
  say(`cookies: ${state.cookies.length}, origins with localStorage: ${state.origins.length}`);
  say(
    `session cookie lifetime: ${
      remaining === undefined ? 'no session cookie found' : Number.isFinite(remaining) ? `${Math.round(remaining / 60000)} min` : 'browser-session cookie (no fixed expiry)'
    }`,
  );
  if (!identity) {
    say('WARNING: the app did not accept the saved session on a cookie-only probe.');
    exitCode = 1;
  } else if (env.expectedUser && !identityMatches(identity, env.expectedUser)) {
    rmSync(file, { force: true });
    say(`FAILED: signed in as ${maskIdentity(identity.email ?? identity.username ?? identity.name)}, but this environment expects ${maskIdentity(env.expectedUser)}. The session was NOT kept.`);
    exitCode = 1;
  } else {
    say(`app reports signed-in user: ${maskIdentity(identity.email ?? identity.username ?? identity.name)}`);
    say(`app session expires: ${identity.expires}`);
  }
} catch (err) {
  // withRedaction already scrubbed LoginError; scrub anything else too.
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`FAILED: ${redact(err instanceof LoginError ? msg : `unexpected: ${msg}`)}`);
  exitCode = 1;
} finally {
  await browser.close();
}
process.exit(exitCode);
