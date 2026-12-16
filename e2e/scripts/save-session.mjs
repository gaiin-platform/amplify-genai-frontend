/**
 * Sign in BY HAND and save the session. Works with any identity provider (SSO, MFA, anything), because a person does
 * the signing in; this script only saves what the browser holds afterwards. It is the IdP-agnostic path.
 *
 *   npm run login -- <environment>                  your own session   -> ~/.amplify-e2e/<environment>.json
 *   npm run login -- <environment> --test-account   the test account   -> ~/.amplify-e2e/<environment>-resource.json
 *                                                   (what the automated runs use; sign in AS THE TEST ACCOUNT)
 *
 * Opens a visible Chromium window. Sign in the normal way, wait until the app has loaded, then come back to this
 * terminal and press Enter. Cookies + localStorage are saved (override the folder with E2E_SESSION_DIR).
 * With --test-account the script then asks the app who it is and refuses to keep a session that is not the
 * environment's expectedUser.
 *
 * That file is a live credential: it is written outside the repo with mode 600. Never commit it.
 */
import { chromium } from '@playwright/test';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { SESSION_DIR, assertIdentityGuard, automationSessionFile, maskIdentity, personalSessionFile, printBannerOnce, resolveEnvironment } from '../lib/config.ts';
import { identityMatches, probeSession } from '../lib/auth/session.ts';
import { childEnv } from '../lib/childEnv.ts';

const args = process.argv.slice(2);
const testAccount = args.includes('--test-account');
const name = args.find((a) => !a.startsWith('--'));

let env;
try {
  env = resolveEnvironment(name);
} catch (e) {
  console.error(`${e.message}\nUsage: npm run login -- <environment> [--test-account]`);
  process.exit(1);
}
printBannerOnce(env);
const appUrl = env.url;
if (testAccount && env.kind === 'local') { console.error('"local" has no test account.'); process.exit(1); }
if (testAccount) assertIdentityGuard(env);

const dir = SESSION_DIR;
const file = testAccount ? automationSessionFile(env) : personalSessionFile(env);
if (mkdirSync(dir, { recursive: true, mode: 0o700 })) chmodSync(dir, 0o700); // only a folder created here is locked down

const browser = await chromium.launch({ headless: false, env: childEnv('browser') });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
await page.goto(appUrl);

console.log(`\nSign in to ${appUrl} in the browser window${testAccount ? ', AS THE TEST ACCOUNT' : ''}.`);
console.log('When the app has fully loaded (you can see the chat UI), press Enter here to save the session.');
const rl = createInterface({ input: process.stdin, output: process.stdout });
await rl.question('');
rl.close();

const state = await context.storageState({ path: file });
chmodSync(file, 0o600);

const host = new URL(appUrl).hostname;
const sessionCookie = state.cookies.find(
  (c) => /next-auth\.session-token/.test(c.name) && host.endsWith(c.domain.replace(/^\./, '')),
);
console.log(`\nSaved ${state.cookies.length} cookies + ${state.origins.length} origin(s) of localStorage -> ${file}`);
if (!sessionCookie) {
  console.warn(
    'WARNING: no NextAuth session cookie found. You may not have finished signing in; re-run and wait for the app to load.',
  );
}
if (testAccount) {
  const identity = await probeSession(state, appUrl).catch(() => undefined);
  if (!identity) {
    rmSync(file, { force: true });
    console.error('The app did not accept the session you just signed in with, so it was NOT kept. Re-run and wait until the app has loaded.');
    await browser.close();
    process.exit(1);
  }
  if (env.expectedUser && !identityMatches(identity, env.expectedUser)) {
    rmSync(file, { force: true });
    console.error(`Signed in as ${maskIdentity(identity.email ?? identity.username ?? identity.name)}, but this environment expects ${maskIdentity(env.expectedUser)}. The session was NOT kept.`);
    await browser.close();
    process.exit(1);
  }
  console.log(`App reports the signed-in user as ${maskIdentity(identity.email ?? identity.username ?? identity.name)}${env.expectedUser ? ' (matches expectedUser)' : ' (no expectedUser configured: the identity check is OFF)'}.`);
}
await browser.close();
